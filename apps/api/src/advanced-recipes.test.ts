import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { BadRequestException, ConflictException } from "@nestjs/common";
import { AdvancedRecipesController } from "./modules/inventory/advanced-recipes.controller.js";
import { AdvancedRecipesService } from "./modules/inventory/advanced-recipes.service.js";
import { Permissions } from "@saas/permissions";
import { AuthGuard } from "./core/guards/auth.guard.js";
import { TenantGuard } from "./core/guards/tenant.guard.js";
import { StoreGuard } from "./core/guards/store.guard.js";
import { EntitlementsGuard } from "./core/guards/entitlements.guard.js";
import { PermissionsGuard } from "./core/guards/permissions.guard.js";
import { InventoryService } from './modules/inventory/inventory.service.js';

test('Recipe costs include leaves beyond the PostgREST default page and require a store', async () => {
  const seen: number[] = [];
  const client: any = {
    from: (table: string) => {
      const query: any = { select: () => query, eq: () => query, order: () => query, range: async () => ({ data: table === 'inventory_recipes' ? [{ id: 'sheet', target_type: 'variant', variant_id: 'variant' }] : table === 'inventory_ingredients' ? [{ id: ingredientId, unit: 'g' }] : table === 'inventory_store_balances' ? [{ ingredient_id: ingredientId, current_qty_milli: 1000, known_cost_qty_milli: 1000, known_value_cents: 100 }] : table === 'catalog_variants' ? [{ id: 'variant', product_id: 'product', name: 'Única', price_cents: 1000 }] : [], error: null }) };
      return query;
    },
    rpc: () => {
      const query: any = { order: () => query, range: async (offset: number) => { seen.push(offset); return { data: Array.from({ length: Math.min(500, 1001 - offset) }, () => ({ recipe_id: 'sheet', ingredient_id: ingredientId, quantity_milli: 1, unit: 'g' })), error: null }; } };
      return query;
    },
  };
  const service = new InventoryService({ getAdminClient: () => client } as any);
  await assert.rejects(service.listRecipes('tenant'), BadRequestException);
  const result = await service.listRecipes('tenant', 'store');
  assert.deepEqual(seen, [0, 500, 1000]);
  assert.equal(result.variants[0].recipe?.totalCostCents, 100);
  assert.equal(result.variants[0].recipe?.hasUnknownCost, false);
});

const ingredientId = "11111111-1111-4111-8111-111111111111";
test('Legacy write reports a clear conflict when the sheet contains preparations', async () => {
  const service = new InventoryService({ getAdminClient: () => ({ rpc: async (name: string) => {
    assert.equal(name, 'save_inventory_legacy_sheet');
    return { data: null, error: { message: 'legacy_sheet_requires_advanced_editor' } };
  } }) } as any);
  await assert.rejects(service.upsertRecipe('tenant', { targetType: 'variant', variantId: ingredientId, items: [{ ingredientId, quantity: 1, unit: 'g' }] }), (error: unknown) => error instanceof ConflictException && error.message.includes('editor avançado'));
});
const input = {
  active: true,
  name: "Creme",
  yieldQuantity: 1000,
  yieldUnit: "g" as const,
  components: [{ ingredientId, quantity: 600, unit: "g" as const }],
};

test("Advanced recipe routes require authenticated tenant/store, inventory entitlement and read/write permissions", () => {
  assert.deepEqual(
    Reflect.getMetadata("__guards__", AdvancedRecipesController),
    [AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard],
  );
  assert.equal(
    Reflect.getMetadata("required_module", AdvancedRecipesController),
    "inventory",
  );
  for (const method of ["library", "quote", "sheets"] as const)
    assert.deepEqual(
      Reflect.getMetadata(
        "required_permissions",
        AdvancedRecipesController.prototype[method],
      ),
      [Permissions.INVENTORY_VIEW],
    );
  for (const method of ["save", "saveSheet"] as const)
    assert.deepEqual(
      Reflect.getMetadata(
        "required_permissions",
        AdvancedRecipesController.prototype[method],
      ),
      [Permissions.INVENTORY_MANAGE],
    );
});

test("Advanced recipes controller derives tenant/store from guarded context and rejects scope injection", async () => {
  const calls: unknown[][] = [];
  const controller = new AdvancedRecipesController({
    save: async (...args: unknown[]) => {
      calls.push(args);
      return {};
    },
    quote: async (...args: unknown[]) => {
      calls.push(args);
      return {};
    },
  } as any);
  const request = {
    tenant: { id: "tenant-context" },
    store: { id: "store-context" },
  };
  await controller.save(request, input);
  await controller.quote(request, { components: input.components });
  assert.equal(calls[0][0], request.tenant.id);
  assert.deepEqual(calls[1], [
    request.tenant.id,
    request.store.id,
    input.components,
  ]);
  assert.throws(
    () => controller.save(request, { ...input, tenantId: ingredientId }),
    BadRequestException,
  );
  assert.throws(
    () =>
      controller.quote(request, {
        components: input.components,
        storeId: ingredientId,
      }),
    BadRequestException,
  );
});

test("Advanced recipes service maps optimistic conflicts and sanitizes database errors", async () => {
  let message = "preparation_version_conflict";
  const service = new AdvancedRecipesService({
    getAdminClient: () => ({
      rpc: async () => ({ data: null, error: { message } }),
    }),
  } as any);
  await assert.rejects(service.save("tenant", input), ConflictException);
  message = "private SQL detail with credentials";
  await assert.rejects(
    service.save("tenant", input),
    (error) =>
      error instanceof BadRequestException &&
      !error.message.includes("private"),
  );
});

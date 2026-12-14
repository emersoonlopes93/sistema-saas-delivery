import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { InventoryService } from './modules/inventory/inventory.service.js';
import { EntitlementsGuard } from './core/guards/entitlements.guard.js';

function createSupabaseMock(overrides: {
  rpc?: (fn: string, args: any) => Promise<{ data: any; error: any }>;
  from?: (table: string) => any;
}) {
  return {
    getAdminClient: () => ({
      rpc: overrides.rpc ?? (async () => ({ data: {}, error: null })),
      from:
        overrides.from ??
        (() => ({
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: null, error: null }),
              }),
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
        })),
    }),
  } as any;
}

test('store stock list hides prepared items in virtual or unconfigured stores, without false zero alerts', async () => {
  const rows: Record<string, any[]> = {
    inventory_ingredients: [
      { id: 'raw', name: 'Insumo', unit: 'g', unit_family: 'mass', active: true, item_kind: 'raw' },
      { id: 'prepared', name: 'Preparo', unit: 'g', unit_family: 'mass', active: true, item_kind: 'prepared' },
    ],
    inventory_preparation_stock_items: [{ preparation_id: 'recipe', ingredient_id: 'prepared' }],
    inventory_preparation_store_modes: [{ preparation_id: 'recipe', store_id: 'A', mode: 'physical' }],
    inventory_store_balances: [], inventory_ingredient_presentations: [], inventory_openings: [],
  };
  const from = (table: string) => {
    const filters: Array<[string, unknown]> = [];
    const q: any = {
      select: () => q, eq: (field: string, value: unknown) => { filters.push([field, value]); return q; },
      order: () => q,
      maybeSingle: async () => ({ data: null, error: null }),
      then: (resolve: (v: any) => void) => resolve({ data: (rows[table] ?? []).filter(row => filters.every(([k,v]) => row[k] === undefined || row[k] === v)), error: null }),
    };
    return q;
  };
  const service = new InventoryService(createSupabaseMock({ from }));
  const a = await service.listIngredients('tenant', 'A');
  const b = await service.listIngredients('tenant', 'B');
  assert.deepEqual(a.items.map((i: any) => i.id), ['raw', 'prepared']);
  assert.deepEqual(b.items.map((i: any) => i.id), ['raw']);
  assert.equal(b.items.some((i: any) => i.id === 'prepared' && i.isOutOfStock), false);
});

test('InventoryService.recordMovement converts compatible units and negates loss/manual_out', async () => {
  const rpcCalls: Array<{ fn: string; args: any }> = [];
  const supabase = createSupabaseMock({
    from: (table: string) => {
      if (table === 'inventory_ingredients') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: 'ing-1', unit: 'kg', active: true },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
    rpc: async (fn, args) => {
      rpcCalls.push({ fn, args });
      return { data: { movementId: 'mov-1', balanceAfterMilli: 500_000 }, error: null };
    },
  });

  const service = new InventoryService(supabase);

  // Entry of 500g on a kg ingredient -> +500_000 mg
  await service.recordMovement('t-1', 's-1', 'u-1', {
    ingredientId: '11111111-1111-4111-8111-111111111111',
    movementType: 'entry',
    quantity: 500,
    unit: 'g',
    totalCostCents: 1500,
  });

  assert.equal(rpcCalls[0].fn, 'record_inventory_movement');
  assert.equal(rpcCalls[0].args.p_qty_delta_milli, 500_000);

  // Loss of 0.15 kg -> -150_000 mg
  await service.recordMovement('t-1', 's-1', 'u-1', {
    ingredientId: '11111111-1111-4111-8111-111111111111',
    movementType: 'loss',
    quantity: 0.15,
    unit: 'kg',
    reason: 'Vencimento',
  });

  assert.equal(rpcCalls[1].args.p_qty_delta_milli, -150_000);
  assert.equal(rpcCalls[1].args.p_movement_type, 'loss');
});

test('InventoryService.recordMovement rejects incompatible units (e.g., ml for kg)', async () => {
  const supabase = createSupabaseMock({
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { id: 'ing-1', unit: 'kg', active: true },
              error: null,
            }),
          }),
        }),
      }),
    }),
  });

  const service = new InventoryService(supabase);
  await assert.rejects(
    () =>
      service.recordMovement('t-1', 's-1', 'u-1', {
        ingredientId: '11111111-1111-4111-8111-111111111111',
        movementType: 'entry',
        quantity: 200,
        unit: 'ml',
      }),
    BadRequestException,
  );
});

test('InventoryService.recordMovement maps idempotency conflict to ConflictException', async () => {
  const supabase = createSupabaseMock({
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { id: 'ing-1', unit: 'unit', active: true },
              error: null,
            }),
          }),
        }),
      }),
    }),
    rpc: async () => ({
      data: null,
      error: { message: 'idempotency_key_reused' },
    }),
  });

  const service = new InventoryService(supabase);
  await assert.rejects(
    () =>
      service.recordMovement('t-1', 's-1', 'u-1', {
        ingredientId: '11111111-1111-4111-8111-111111111111',
        movementType: 'entry',
        quantity: 5,
        idempotencyKey: '22222222-2222-4222-8222-222222222222',
      }),
    ConflictException,
  );
});

test('InventoryService.updateIngredient blocks changing unit family when ingredient is in use', async () => {
  const supabase = createSupabaseMock({
    from: (table: string) => {
      if (table === 'inventory_ingredients') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: { id: 'ing-1', unit: 'kg', unit_family: 'mass' },
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      if (table === 'inventory_recipe_items') {
        return {
          select: () => ({
            eq: () => ({
              eq: async () => ({ count: 2 }),
            }),
          }),
        };
      }
      if (table === 'inventory_movements') {
        return {
          select: () => ({
            eq: () => ({
              eq: async () => ({ count: 0 }),
            }),
          }),
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
  });

  const service = new InventoryService(supabase);
  await assert.rejects(
    () =>
      service.updateIngredient('t-1', 's-1', 'ing-1', {
        unit: 'l',
      }),
    BadRequestException,
  );
});

test('EntitlementsGuard enforces catalog dependency for inventory module', async () => {
  const reflector = {
    getAllAndOverride: () => 'inventory',
  } as any;

  const makeGuard = (activeModules: string[]) =>
    new EntitlementsGuard(
      reflector,
      createSupabaseMock({
        from: (table: string) => {
          if (table === 'subscription_addons') {
            return {
              select: () => ({
                eq: () => ({
                  eq: async () => ({ data: [], error: null }),
                }),
              }),
            };
          }
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  single: async () => ({
                    data: {
                      id: 'sub-1',
                      status: 'active',
                      plans: {
                        code: 'enterprise',
                        plan_entitlements: activeModules.map((key) => ({ modules: { key } })),
                      },
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          };
        },
      }),
    );

  const ctx = {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => ({
        tenant: { id: 't-1' },
      }),
    }),
  } as any;

  await assert.rejects(
    () => makeGuard(['inventory']).canActivate(ctx),
    ForbiddenException,
  );
  assert.equal(await makeGuard(['inventory', 'catalog']).canActivate(ctx), true);
});

test('InventoryService.recordMovement includes minQty in requestHash for idempotency', async () => {
  const hashes: string[] = [];
  const supabase = createSupabaseMock({
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { id: 'ing-1', unit: 'kg', active: true },
              error: null,
            }),
          }),
        }),
      }),
    }),
    rpc: async (_fn, args) => {
      hashes.push(args.p_request_hash);
      return { data: { movementId: 'mov-1', balanceAfterMilli: 1_000_000 }, error: null };
    },
  });

  const service = new InventoryService(supabase);
  await service.recordMovement('t-1', 's-1', 'u-1', {
    ingredientId: '11111111-1111-4111-8111-111111111111',
    movementType: 'entry',
    quantity: 1,
    minQty: 2,
    idempotencyKey: '33333333-3333-4333-8333-333333333333',
  });
  await service.recordMovement('t-1', 's-1', 'u-1', {
    ingredientId: '11111111-1111-4111-8111-111111111111',
    movementType: 'entry',
    quantity: 1,
    minQty: 5,
    idempotencyKey: '33333333-3333-4333-8333-333333333333',
  });

  assert.notEqual(hashes[0], hashes[1]);
});

test('InventoryService.openStock sends canonical milli and maps opening_already_exists to ConflictException', async () => {
  let calledArgs: any = null;
  let shouldConflict = false;
  const supabase = createSupabaseMock({
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { id: 'ing-1', unit: 'kg', active: true },
              error: null,
            }),
          }),
        }),
      }),
    }),
    rpc: async (fn, args) => {
      assert.equal(fn, 'open_inventory_stock');
      calledArgs = args;
      if (shouldConflict) {
        return { data: null, error: { message: 'opening_already_exists' } };
      }
      return { data: { movementId: 'mov-open', balanceAfterMilli: 6_500_000 }, error: null };
    },
  });

  const service = new InventoryService(supabase);
  await service.openStock('t-1', 's-1', 'ing-1', 'u-1', {
    quantity: 6.5,
    costKnown: true,
    totalCostCents: 7800,
    idempotencyKey: '44444444-4444-4444-8444-444444444444',
  });
  assert.equal(calledArgs.p_qty_milli, 6_500_000);
  assert.equal(calledArgs.p_total_cost_cents, 7800);
  assert.equal(calledArgs.p_cost_known, true);

  shouldConflict = true;
  await assert.rejects(
    () =>
      service.openStock('t-1', 's-1', 'ing-1', 'u-1', {
        quantity: 6.5,
        costKnown: true,
        totalCostCents: 7800,
        idempotencyKey: '55555555-5555-4555-8555-555555555555',
      }),
    ConflictException,
  );
});

test('InventoryService.closeCountSession maps count_conflict to ConflictException', async () => {
  const supabase = createSupabaseMock({
    rpc: async () => ({
      data: null,
      error: { message: 'count_conflict:ing-1' },
    }),
  });
  const service = new InventoryService(supabase);
  await assert.rejects(
    () =>
      service.closeCountSession('t-1', 's-1', 'sess-1', 'u-1', {
        idempotencyKey: '66666666-6666-4666-8666-666666666666',
      }),
    ConflictException,
  );
});


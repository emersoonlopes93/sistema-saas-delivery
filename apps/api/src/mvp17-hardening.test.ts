import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestException, ForbiddenException, UnprocessableEntityException } from '@nestjs/common';
import { z } from 'zod';
import { checkoutInputSchema, publicConversionEventsBatchSchema } from '@saas/contracts';
import { CatalogService } from './modules/catalog/catalog.service.js';
import { CombosService } from './modules/catalog/combos.service.js';
import { CommercialScopeService } from './modules/catalog/commercial-scope.js';
import { PublicCatalogService } from './modules/catalog/public-catalog.service.js';
import { ConversionService } from './modules/conversion/conversion.service.js';

const T = '11111111-1111-4111-8111-111111111111';
const S = '22222222-2222-4222-8222-222222222222';
const P_COMBO = '55555555-5555-4555-8555-555555555551';
const P_SIMPLE = '55555555-5555-4555-8555-555555555552';
const V_SIMPLE = '66666666-6666-4666-8666-666666666662';
const RULE_1 = '77777777-7777-4777-8777-777777777771';
const SC_1 = '88888888-8888-4888-8888-888888888881';

function createTableMock(tables: Record<string, any[]>, errors: Record<string, any> = {}) {
  return {
    from(table: string) {
      const filters: Array<(r: any) => boolean> = [];
      let singleMode: 'none' | 'single' | 'maybeSingle' = 'none';
      const builder: any = {
        select() { return builder; },
        eq(col: string, val: any) { filters.push((r) => r[col] === val); return builder; },
        in(col: string, vals: any[]) { const s = new Set(vals); filters.push((r) => s.has(r[col])); return builder; },
        order() { return builder; },
        limit() { return builder; },
        range() { return builder; },
        upsert: async () => ({ error: errors[table] ?? null }),
        single() { singleMode = 'single'; return builder; },
        maybeSingle() { singleMode = 'maybeSingle'; return builder; },
        then(resolve: any) {
          if (errors[table]) return resolve({ data: null, error: errors[table] });
          const rows = (tables[table] ?? []).filter((r) => filters.every((fn) => fn(r)));
          if (singleMode === 'maybeSingle') return resolve({ data: rows[0] ?? null, error: null });
          if (singleMode === 'single') return resolve({ data: rows[0] ?? null, error: rows[0] ? null : { code: 'PGRST116' } });
          return resolve({ data: rows, error: null });
        },
      };
      return builder;
    },
    rpc: async (fn: string) => {
      if (errors[fn]) return { data: null, error: errors[fn] };
      return { data: [], error: null };
    },
    storage: {
      from: () => ({
        createSignedUrls: async () => ({ data: [], error: null }),
      }),
    },
  };
}

test('Compatibility Matrix: strict 31ef2a64 checkout schema accepts storefront payload when conversionSupported=false', () => {
  // Simulates strict schema from 31ef2a64 (without `conversion` or `itemKind`)
  const legacyStrictOrderSchema = z.object({
    idempotencyKey: z.string().uuid(),
    expectedSubtotalCents: z.number().int().min(0),
    customer: z.object({ name: z.string().min(2), phone: z.string().min(8) }).strict(),
    fulfillmentType: z.enum(['delivery', 'pickup']),
    paymentMethod: z.enum(['cash', 'card', 'pix']),
    items: z.array(z.object({
      productId: z.string().uuid(),
      variantId: z.string().uuid(),
      quantity: z.number().int().min(1),
      selections: z.array(z.object({ optionId: z.string().uuid(), quantity: z.number().int().min(1) }).strict()),
    }).strict()).min(1),
  }).strict();

  const payloadWithoutConversion = {
    idempotencyKey: '99999999-9999-4999-8999-999999999991',
    expectedSubtotalCents: 2500,
    customer: { name: 'Cliente Teste', phone: '11999998888' },
    fulfillmentType: 'pickup' as const,
    paymentMethod: 'pix' as const,
    items: [{ productId: P_SIMPLE, variantId: V_SIMPLE, quantity: 1, selections: [] }],
  };

  assert.equal(legacyStrictOrderSchema.safeParse(payloadWithoutConversion).success, true);
  assert.equal(checkoutInputSchema.safeParse(payloadWithoutConversion).success, true);

  // If `conversion` is sent blindly, legacy 31ef2a64 rejects it
  assert.equal(
    legacyStrictOrderSchema.safeParse({
      ...payloadWithoutConversion,
      conversion: { sessionHash: 'a'.repeat(32) },
    }).success,
    false,
  );
});

test('Compatibility Matrix: PublicCatalogService.menu degrades gracefully on pre-56 schema with capabilities=false', async () => {
  const db = createTableMock(
    {
      tenants: [{ id: T, name: 'Grill', slug: 'grill', status: 'active' }],
      stores: [{ id: S, tenant_id: T, name: 'Matriz', slug: 'matriz', status: 'active', phone: null, address: null }],
      catalog_categories: [{ id: '44444444-4444-4444-8444-444444444444', tenant_id: T, name: 'Burgers', description: null, active: true, position: 0 }],
      catalog_products: [{ id: P_SIMPLE, tenant_id: T, name: 'X-Burger', description: null, category_id: '44444444-4444-4444-8444-444444444444', status: 'active', image_path: null, position: 0 }],
      catalog_store_variants: [{ tenant_id: T, store_id: S, product_id: P_SIMPLE, variant_id: V_SIMPLE, available: true, price_override_cents: null }],
      catalog_variants: [{ id: V_SIMPLE, tenant_id: T, product_id: P_SIMPLE, price_cents: 2500, active: true }],
    },
    {
      combo_storefront_summary: { code: '42883', message: 'function public.combo_storefront_summary does not exist' },
      catalog_showcases: { code: '42P01', message: 'relation "public.catalog_showcases" does not exist' },
      catalog_product_labels: { code: '42P01', message: 'relation "public.catalog_product_labels" does not exist' },
    },
  );
  const service = new PublicCatalogService(
    { getAdminClient: () => db } as any,
    { getEntitlements: async () => ({ activeModules: ['catalog'] }) } as any,
    {} as any,
    undefined,
    { list: async () => ({}) } as any,
    { resolveShowcasesForStore: async () => { throw { code: '42P01' }; } } as any,
    { getLabelsByProducts: async () => { throw { code: '42P01' }; } } as any,
  );
  const menu = await service.menu('grill', 'matriz', 0);
  assert.equal(menu.products.length, 1);
  assert.deepEqual(menu.capabilities, { combos: false, showcases: false, conversion: false });
});

test('Negative Auth: CatalogService blocks combo image upload/remove and CombosService enforces tenant-wide scope', async () => {
  const db = createTableMock({
    catalog_products: [{ id: P_COMBO, tenant_id: T, product_kind: 'combo', image_path: `${T}/${P_COMBO}/x.webp` }],
    stores: [
      { id: S, tenant_id: T, status: 'active' },
      { id: '22222222-2222-4222-8222-222222222223', tenant_id: T, status: 'active' },
    ],
    store_memberships: [{ tenant_id: T, user_id: 'user-store-only', store_id: S, status: 'active' }],
  });
  const catalog = new CatalogService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => catalog.uploadImage(T, P_COMBO, { buffer: Buffer.from('x'), originalname: 'a.png', mimetype: 'image/png' }),
    UnprocessableEntityException,
  );
  await assert.rejects(() => catalog.removeImage(T, P_COMBO), UnprocessableEntityException);

  const scope = new CommercialScopeService({ getAdminClient: () => db } as any);
  const combos = new CombosService({ getAdminClient: () => db } as any, scope, catalog);
  await assert.rejects(
    () => combos.uploadImage({ tenantId: T, storeId: S, userId: 'user-store-only', role: 'manager' }, P_COMBO),
    ForbiddenException,
  );
  await assert.rejects(
    () => combos.removeImage({ tenantId: T, storeId: S, userId: 'user-store-only', role: 'manager' }, P_COMBO),
    ForbiddenException,
  );
});

test('Event Integrity: ConversionService.ingestPublicEvents rejects forged rule, mismatched product/variant, and inactive showcase', async () => {
  const db = createTableMock({
    conversion_rules: [
      { id: RULE_1, tenant_id: T, status: 'active', placement: 'cart', target_product_id: P_SIMPLE, target_variant_id: V_SIMPLE },
    ],
    conversion_rule_stores: [], // NOT linked to S!
    catalog_showcases: [{ id: SC_1, tenant_id: T, status: 'paused' }],
    catalog_showcase_stores: [{ tenant_id: T, showcase_id: SC_1, store_id: S }],
    catalog_products: [
      { id: P_SIMPLE, tenant_id: T, product_kind: 'simple', status: 'active' },
      { id: P_COMBO, tenant_id: T, product_kind: 'combo', status: 'draft' },
    ],
    catalog_variants: [{ id: V_SIMPLE, tenant_id: T, product_id: P_SIMPLE, active: true }],
    catalog_store_variants: [{ tenant_id: T, store_id: S, variant_id: V_SIMPLE, available: false }],
  });
  const service = new ConversionService(
    { getAdminClient: () => db } as any,
    { resolve: async () => ({ tenant: { id: T }, store: { id: S } }) } as any,
    {} as any,
    {} as any,
  );

  // Forged rule not applicable to store S
  await assert.rejects(
    () =>
      service.ingestPublicEvents('t', 's', publicConversionEventsBatchSchema.parse({
        events: [{
          eventKey: 'acc-forged-rule-1',
          eventType: 'recommendation_accept',
          sessionHash: 'a'.repeat(32),
          attributionToken: 'b'.repeat(32),
          placement: 'cart',
          sourceKind: 'manual_rule',
          ruleId: RULE_1,
          productId: P_SIMPLE,
        }],
      })),
    BadRequestException,
  );

  // Variant unavailable in store S
  await assert.rejects(
    () =>
      service.ingestPublicEvents('t', 's', publicConversionEventsBatchSchema.parse({
        events: [{
          eventKey: 'add-unavail-var-1',
          eventType: 'cart_add',
          sessionHash: 'a'.repeat(32),
          productId: P_SIMPLE,
          variantId: V_SIMPLE,
        }],
      })),
    BadRequestException,
  );

  // Paused showcase
  await assert.rejects(
    () =>
      service.ingestPublicEvents('t', 's', publicConversionEventsBatchSchema.parse({
        events: [{
          eventKey: 'sc-paused-1234',
          eventType: 'showcase_view',
          sessionHash: 'a'.repeat(32),
          placement: 'menu',
          sourceKind: 'showcase',
          showcaseId: SC_1,
        }],
      })),
    BadRequestException,
  );
});

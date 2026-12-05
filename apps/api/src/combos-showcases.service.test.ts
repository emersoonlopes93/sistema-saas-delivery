import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { CatalogService } from './modules/catalog/catalog.service.js';
import { CommercialScopeService, mapComboError } from './modules/catalog/commercial-scope.js';
import { LabelsService } from './modules/catalog/labels.service.js';
import { ShowcasesService } from './modules/catalog/showcases.service.js';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const STORE_A = '22222222-2222-4222-8222-222222222222';
const STORE_B = '33333333-3333-4333-8333-333333333333';
const USER_ID = '44444444-4444-4444-8444-444444444444';
const CAT_ID = '55555555-5555-4555-8555-555555555555';
const PROD_1 = '66666666-6666-4666-8666-666666666661';
const PROD_2 = '66666666-6666-4666-8666-666666666662';
const PROD_3 = '66666666-6666-4666-8666-666666666663';
const COMBO_ID = '77777777-7777-4777-8777-777777777777';
const VAR_1 = '88888888-8888-4888-8888-888888888881';
const VAR_2 = '88888888-8888-4888-8888-888888888882';
const VAR_3 = '88888888-8888-4888-8888-888888888883';
const COMBO_VAR = '99999999-9999-4999-8999-999999999999';

function makeScopeDb(activeStores: string[], memberStores: string[]) {
  return {
    from(table: string) {
      const filters: Record<string, any> = {};
      const q: any = {
        select() { return this; },
        eq(col: string, val: any) { filters[col] = val; return this; },
        in(col: string, val: any) { filters[col] = val; return this; },
        then(resolve: (res: any) => any) {
          if (table === 'stores') {
            return Promise.resolve({ data: activeStores.map((id) => ({ id })), error: null }).then(resolve);
          }
          if (table === 'store_memberships') {
            const allowed = memberStores.filter((id) => (filters.store_id ?? []).includes(id));
            return Promise.resolve({ data: allowed.map((store_id) => ({ store_id })), error: null }).then(resolve);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
      return q;
    },
  };
}

test('CommercialScopeService separates tenant-wide vs active-store scope', async () => {
  // Owner and admin always have tenant-wide scope
  const ownerScope = new CommercialScopeService({ getAdminClient: () => makeScopeDb([STORE_A, STORE_B], []) } as any);
  await ownerScope.assertTenantWide({ tenantId: TENANT_ID, storeId: STORE_A, userId: USER_ID, role: 'owner' });
  await ownerScope.assertStoreScope({ tenantId: TENANT_ID, storeId: STORE_A, userId: USER_ID, role: 'admin' }, STORE_B);

  // Manager covering 2/2 active stores has tenant-wide scope
  const fullManager = new CommercialScopeService({ getAdminClient: () => makeScopeDb([STORE_A, STORE_B], [STORE_A, STORE_B]) } as any);
  await fullManager.assertTenantWide({ tenantId: TENANT_ID, storeId: STORE_A, userId: USER_ID, role: 'manager' });

  // Manager covering only 1/2 active stores is blocked from tenant-wide definitions and other stores
  const restrictedManager = new CommercialScopeService({ getAdminClient: () => makeScopeDb([STORE_A, STORE_B], [STORE_A]) } as any);
  await assert.rejects(
    () => restrictedManager.assertTenantWide({ tenantId: TENANT_ID, storeId: STORE_A, userId: USER_ID, role: 'manager' }),
    (err: any) => err instanceof ForbiddenException,
  );
  await restrictedManager.assertStoreScope({ tenantId: TENANT_ID, storeId: STORE_A, userId: USER_ID, role: 'manager' }, STORE_A);
  await assert.rejects(
    () => restrictedManager.assertStoreScope({ tenantId: TENANT_ID, storeId: STORE_A, userId: USER_ID, role: 'manager' }, STORE_B),
    (err: any) => err instanceof ForbiddenException,
  );
});

test('mapComboError maps domain PG errors and masks unexpected internal messages', () => {
  assert.ok(mapComboError({ message: 'combo_revision_conflict' }) instanceof ConflictException);
  assert.ok(mapComboError({ message: 'combo_not_found' }) instanceof NotFoundException);
  assert.ok(mapComboError({ message: 'combo_nested_not_allowed' }) instanceof UnprocessableEntityException);
  assert.ok(mapComboError({ message: 'combo_invalid_selection' }) instanceof BadRequestException);
  const internal = mapComboError({ code: 'XX000', message: 'secret connection string leak' });
  assert.ok(internal instanceof InternalServerErrorException);
  assert.equal(internal.message.includes('secret'), false);
});

test('ShowcasesService enforces real offers only, best_sellers minEvidence, and manual eligibility/dedup', async () => {
  const createdAt = new Date().toISOString();
  const showcases = [
    { id: 'sc-offers', name: 'Ofertas', kind: 'offers', status: 'active', max_items: 10, sort_mode: 'manual', period_days: 30, min_evidence: 5, label_id: null },
    { id: 'sc-best', name: 'Mais pedidos', kind: 'best_sellers', status: 'active', max_items: 10, sort_mode: 'manual', period_days: 30, min_evidence: 10, label_id: null },
    { id: 'sc-manual', name: 'Destaques', kind: 'manual', status: 'active', max_items: 10, sort_mode: 'manual', period_days: 30, min_evidence: 5, label_id: null },
  ];

  const db = {
    storage: { from: () => ({ createSignedUrls: async () => ({ data: [], error: null }) }) },
    rpc: async (fn: string) => {
      if (fn === 'catalog_public_price_summaries') return { data: [{ id: PROD_1, minPriceCents: 1800, priceFrom: false }, { id: PROD_2, minPriceCents: 2500, priceFrom: false }], error: null };
      if (fn === 'showcases_for_store') return { data: showcases, error: null };
      if (fn === 'combo_storefront_summary') {
        return { data: [{ productId: COMBO_ID, variantId: COMBO_VAR, version: 1, minPriceCents: 3500, referenceCents: 4200, savingsCents: 700 }], error: null };
      }
      if (fn === 'showcase_best_sellers') {
        // Below min_evidence -> DB returns empty set
        return { data: [], error: null };
      }
      return { data: null, error: null };
    },
    from(table: string) {
      let inCol: string | null = null;
      let inIds: string[] | null = null;
      const eqs: Record<string, any> = {};
      const q: any = {
        select() { return this; },
        eq(col: string, val: any) { eqs[col] = val; return this; },
        in(col: string, vals: string[]) { inCol = col; inIds = vals; return this; },
        order() { return this; },
        async maybeSingle() {
          if (table === 'catalog_showcases') {
            return { data: showcases.find((s) => s.id === eqs.id) ?? null, error: null };
          }
          return { data: null, error: null };
        },
        then(resolve: (r: any) => any) {
          if (table === 'catalog_categories') return Promise.resolve({ data: [{ id: CAT_ID }], error: null }).then(resolve);
          if (table === 'catalog_products') {
            const all = [
              { id: PROD_1, name: 'X-Burguer Promo', description: null, category_id: CAT_ID, image_path: null, created_at: createdAt },
              { id: PROD_2, name: 'X-Salada Regular', description: null, category_id: CAT_ID, image_path: null, created_at: createdAt },
              { id: COMBO_ID, name: 'Combo Real', description: null, category_id: CAT_ID, image_path: null, created_at: createdAt },
            ];
            const filtered = inIds
              ? all.filter((r: any) => inIds!.includes(inCol === 'category_id' ? r.category_id : r.id))
              : all;
            return Promise.resolve({ data: filtered, error: null }).then(resolve);
          }
          if (table === 'catalog_store_variants') {
            return Promise.resolve({
              data: [
                { product_id: PROD_1, variant_id: VAR_1, price_override_cents: 1800 }, // real discount vs 2200
                { product_id: PROD_2, variant_id: VAR_2, price_override_cents: 2500 }, // NOT a discount vs 2500
              ],
              error: null,
            }).then(resolve);
          }
          if (table === 'catalog_variants') {
            return Promise.resolve({
              data: [
                { id: VAR_1, product_id: PROD_1, price_cents: 2200 },
                { id: VAR_2, product_id: PROD_2, price_cents: 2500 },
              ],
              error: null,
            }).then(resolve);
          }
          if (table === 'catalog_showcase_items') {
            // Includes duplicate PROD_1 and ineligible PROD_3 (not available)
            return Promise.resolve({
              data: [
                { showcase_id: 'sc-manual', product_id: PROD_1, position: 0 },
                { showcase_id: 'sc-manual', product_id: PROD_1, position: 1 },
                { showcase_id: 'sc-manual', product_id: PROD_3, position: 2 },
                { showcase_id: 'sc-manual', product_id: COMBO_ID, position: 3 },
              ],
              error: null,
            }).then(resolve);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
      return q;
    },
  };

  const scope = new CommercialScopeService({ getAdminClient: () => db } as any);
  const labels = new LabelsService({ getAdminClient: () => db } as any, scope);
  const service = new ShowcasesService({ getAdminClient: () => db } as any, scope, labels);

  const resolved = await service.resolveShowcasesForStore(TENANT_ID, STORE_A);
  // sc-best had no evidence so it is omitted from public list
  assert.deepEqual(resolved.map((s) => s.id), ['sc-offers', 'sc-manual']);

  // Offers includes ONLY PROD_1 (real override discount) and COMBO_ID (real savings), never PROD_2
  const offers = resolved[0]!;
  assert.deepEqual(offers.items.map((i) => i.id), [PROD_1, COMBO_ID]);
  assert.equal(offers.items[0]!.originalPriceCents, 2200);
  assert.equal(offers.items[0]!.minPriceCents, 1800);

  // Manual showcase deduplicates PROD_1 and drops ineligible PROD_3
  const manual = resolved[1]!;
  assert.deepEqual(manual.items.map((i) => i.id), [PROD_1, COMBO_ID]);

  // Preview of best_sellers exposes emptyReason
  const bestPreview = await service.preview(TENANT_ID, STORE_A, 'sc-best');
  assert.equal(bestPreview.items.length, 0);
  assert.ok(bestPreview.emptyReason?.includes('10 unid.'));
});

test('CatalogService blocks editing/publishing/pricing combo products through simple-product routes', async () => {
  const comboProduct = {
    id: COMBO_ID,
    tenant_id: TENANT_ID,
    category_id: CAT_ID,
    name: 'Combo',
    status: 'draft',
    product_kind: 'combo',
    updated_at: '2026-12-03T00:00:00Z',
  };
  const db = {
    from(table: string) {
      const q: any = {
        select() { return this; },
        eq() { return this; },
        maybeSingle: async () => {
          if (table === 'catalog_products') return { data: comboProduct, error: null };
          if (table === 'catalog_variants') return { data: { id: COMBO_VAR, product_id: COMBO_ID }, error: null };
          return { data: null, error: null };
        },
      };
      return q;
    },
  };
  const service = new CatalogService({ getAdminClient: () => db } as any);

  await assert.rejects(
    () => service.updateProduct(TENANT_ID, STORE_A, COMBO_ID, { name: 'X', category_id: CAT_ID }),
    (err: any) => err instanceof UnprocessableEntityException,
  );
  await assert.rejects(
    () => service.publishProduct(TENANT_ID, STORE_A, COMBO_ID),
    (err: any) => err instanceof UnprocessableEntityException,
  );
  await assert.rejects(
    () => service.createVariant(TENANT_ID, COMBO_ID, { name: 'G', price_cents: 1000, active: true, position: 0 }),
    (err: any) => err instanceof UnprocessableEntityException,
  );
  await assert.rejects(
    () => service.availability(TENANT_ID, STORE_A, COMBO_ID, COMBO_VAR, { available: true }),
    (err: any) => err instanceof UnprocessableEntityException,
  );
  await assert.rejects(
    () => service.associate(TENANT_ID, COMBO_ID, VAR_1),
    (err: any) => err instanceof UnprocessableEntityException,
  );
  await assert.rejects(
    () => service.price(TENANT_ID, STORE_A, COMBO_ID, COMBO_VAR, []),
    (err: any) => err instanceof UnprocessableEntityException,
  );
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { ConflictException } from '@nestjs/common';
import { CatalogService } from './modules/catalog/catalog.service.js';

const tenantA = '11111111-1111-4111-8111-111111111111';
const tenantB = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const productA = '22222222-2222-4222-8222-222222222222';
const productB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const variantId = '33333333-3333-4333-8333-333333333333';

type Variant = {
  id: string;
  tenant_id: string;
  product_id: string;
  name: string;
  sku: string | null;
  price_cents: number;
  active: boolean;
  position: number;
};

function harness(onInsert?: () => Promise<void>, afterInsert?: () => Promise<void>) {
  const products = new Map([
    [`${tenantA}:${productA}`, { id: productA, tenant_id: tenantA, product_kind: 'simple' }],
    [`${tenantA}:${productB}`, { id: productB, tenant_id: tenantA, product_kind: 'simple' }],
    [`${tenantB}:${productB}`, { id: productB, tenant_id: tenantB, product_kind: 'simple' }],
  ]);
  const variants = new Map<string, Variant>();
  let generated = 0;
  const db = {
    from(table: string) {
      const filters: Record<string, string> = {};
      let payload: Record<string, unknown> | undefined;
      const query = {
        select() { return this; },
        eq(key: string, value: string) { filters[key] = value; return this; },
        insert(value: Record<string, unknown>) { payload = value; return this; },
        async maybeSingle() {
          if (table === 'catalog_products') {
            const product = products.get(`${filters.tenant_id}:${filters.id}`);
            return { data: product ?? null, error: null };
          }
          const variant = variants.get(filters.id);
          return { data: variant ?? null, error: null };
        },
        async single() {
          if (onInsert) await onInsert();
          const value = payload!;
          const id = String(value.id ?? `44444444-4444-4444-8444-${String(++generated).padStart(12, '0')}`);
          if (variants.has(id)) return { data: null, error: { code: '23505' } };
          const created = {
            ...value,
            id,
            sku: value.sku ?? null,
          } as Variant;
          variants.set(id, created);
          if (afterInsert) await afterInsert();
          return { data: created, error: null };
        },
      };
      return query;
    },
  };
  const service = new CatalogService({ getAdminClient: () => db } as never);
  return { service, variants };
}

const payload = (over: Partial<Variant> = {}) => ({
  id: variantId,
  name: 'Pequena',
  sku: 'PQ',
  price_cents: 3000,
  active: true,
  position: 0,
  ...over,
});

test('variant creation replays only the same tenant, product, and content', async () => {
  const { service, variants } = harness();
  const first = await service.createVariant(tenantA, productA, payload());
  const replay = await service.createVariant(tenantA, productA, payload());
  assert.equal(first.id, replay.id);
  assert.equal(variants.size, 1);
});

test('variant creation rejects an identity reused with divergent content', async () => {
  const { service, variants } = harness();
  await service.createVariant(tenantA, productA, payload());
  await assert.rejects(
    service.createVariant(tenantA, productA, payload({ price_cents: 3100 })),
    ConflictException,
  );
  assert.equal(variants.size, 1);
});

test('variant creation rejects an identity owned by another tenant or product', async () => {
  const { service, variants } = harness();
  await service.createVariant(tenantA, productA, payload());
  await assert.rejects(service.createVariant(tenantA, productB, payload()), ConflictException);
  await assert.rejects(service.createVariant(tenantB, productB, payload()), ConflictException);
  assert.equal(variants.size, 1);
});

test('concurrent retries with one UUID converge to the committed variant', async () => {
  let arrivals = 0;
  let release!: () => void;
  const bothInserts = new Promise<void>(resolve => { release = resolve; });
  const { service, variants } = harness(async () => {
    arrivals += 1;
    if (arrivals === 2) release();
    await bothInserts;
  });
  const [first, second] = await Promise.all([
    service.createVariant(tenantA, productA, payload()),
    service.createVariant(tenantA, productA, payload()),
  ]);
  assert.equal(first.id, variantId);
  assert.equal(second.id, variantId);
  assert.equal(variants.size, 1);
});

test('retry returns the committed variant while the first response is still pending', async () => {
  let markCommitted!: () => void;
  let releaseResponse!: () => void;
  const committed = new Promise<void>(resolve => { markCommitted = resolve; });
  const pendingResponse = new Promise<void>(resolve => { releaseResponse = resolve; });
  const { service, variants } = harness(undefined, async () => {
    markCommitted();
    await pendingResponse;
  });
  const firstRequest = service.createVariant(tenantA, productA, payload());
  await committed;
  const retry = await service.createVariant(tenantA, productA, payload());
  releaseResponse();
  const first = await firstRequest;
  assert.equal(first.id, retry.id);
  assert.equal(variants.size, 1);
});

test('legacy variant creation without an ID remains supported', async () => {
  const { service, variants } = harness();
  const legacy = { name: 'Padrão', price_cents: 1000, active: true, position: 0 };
  const first = await service.createVariant(tenantA, productA, legacy);
  const second = await service.createVariant(tenantA, productA, legacy);
  assert.notEqual(first.id, second.id);
  assert.equal(variants.size, 2);
});

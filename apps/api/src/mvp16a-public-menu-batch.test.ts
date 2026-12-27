import assert from 'node:assert/strict';
import test from 'node:test';
import { PublicCatalogService } from './modules/catalog/public-catalog.service.js';

const T = '11111111-1111-4111-8111-111111111111';
const S = '22222222-2222-4222-8222-222222222222';

/** Minimal chainable PostgREST double; every terminal await resolves to the table fixture. */
function builder(result: unknown) {
  const b: any = new Proxy({}, {
    get: (_t, prop) => {
      if (prop === 'then') return (resolve: (v: unknown) => void) => resolve(result);
      if (prop === 'maybeSingle') return () => Promise.resolve(result);
      return () => b;
    },
  });
  return b;
}

function fixture(productCount: number) {
  const products = Array.from({ length: productCount }, (_, i) => ({
    id: `p${i}`, name: `P${i}`, description: null, category_id: 'c1', position: i,
    image_path: i % 2 === 0 ? `${T}/p${i}/img.webp` : null,
  }));
  const calls = { single: 0, batch: 0, prices: 0, batchPaths: [] as string[] };
  const tables: Record<string, unknown> = {
    tenants: { data: { id: T, name: 'Biz' }, error: null },
    stores: { data: { id: S, name: 'Store' }, error: null },
    catalog_categories: { data: [{ id: 'c1', name: 'Cat', description: null }], error: null },
    catalog_products: { data: products, error: null },
    catalog_store_variants: { data: products.map((p, i) => ({ product_id: p.id, variant_id: `v${i}`, price_override_cents: i === 1 ? 900 : null })), error: null },
    catalog_variants: { data: products.map((p, i) => ({ id: `v${i}`, product_id: p.id, price_cents: 1000 + i })), error: null },
  };
  const db = {
    rpc: async (name: string, args: any) => {
      assert.equal(name, 'catalog_public_price_summaries');
      assert.equal(args.p_tenant_id, T); assert.equal(args.p_store_id, S);
      assert.deepEqual(args.p_product_ids, products.map(p => p.id));
      calls.prices++;
      return { data: products.map((p,i) => ({ id: p.id, minPriceCents: i === 1 ? 900 : 1000+i, priceFrom: false })), error: null };
    },
    from: (name: string) => builder(tables[name]),
    storage: { from: () => ({
      createSignedUrl: async () => { calls.single++; return { data: { signedUrl: 'x' }, error: null }; },
      createSignedUrls: async (paths: string[]) => { calls.batch++; calls.batchPaths = paths; return { data: paths.map((path) => ({ path, signedUrl: `https://signed.test/${path}`, error: null })), error: null }; },
    }) },
  };
  const service = new PublicCatalogService({ getAdminClient: () => db } as never, { getEntitlements: async () => ({ activeModules: ['catalog'] }) } as never, {} as never);
  return { service, calls };
}

test('public menu signs all product images in a single Storage call and keeps the response contract', async () => {
  const { service, calls } = fixture(50);
  const menu = await service.menu('biz', 'store', 0);
  assert.equal(calls.single, 0, 'no per-product signing calls');
  assert.equal(calls.batch, 1, 'exactly one batch call for the page');
  assert.equal(calls.prices, 1, 'one authoritative price query per page, never per product');
  assert.equal(calls.batchPaths.length, 25, 'only products that have an owned image path');
  assert.equal(menu.products.length, 50);
  assert.equal(menu.products[0]!.imageUrl, `https://signed.test/${T}/p0/img.webp`);
  assert.equal(menu.products[1]!.imageUrl, null);
  assert.equal(menu.products[1]!.minPriceCents, 900, 'price override wins');
  assert.equal(menu.products[2]!.minPriceCents, 1002);
  assert.equal(menu.nextOffset, 50);
  assert.deepEqual(Object.keys(menu.products[0]!).sort(), ['available', 'categoryId', 'description', 'id', 'imageUrl', 'minPriceCents', 'name', 'position', 'priceFrom']);
  assert.equal(menu.products[2]!.position, 2);
});

test('public menu skips signing entirely when no image is eligible', async () => {
  const { service, calls } = fixture(1);
  const menu = await service.menu('biz', 'store', 0);
  assert.equal(calls.batch, 1);
  const { service: s2, calls: c2 } = fixture(0);
  const empty = await s2.menu('biz', 'store', 0);
  assert.equal(c2.batch, 0);
  assert.equal(empty.products.length, 0);
  assert.equal(menu.products.length, 1);
});

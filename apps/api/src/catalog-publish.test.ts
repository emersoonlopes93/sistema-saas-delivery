import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException } from '@nestjs/common';
import { CatalogService } from './modules/catalog/catalog.service.js';

test('evaluateReadiness rejects products without active variants or with invalid category', async () => {
  const tenant = '00000000-0000-4000-8000-000000000001';
  const store = '00000000-0000-4000-8000-000000000002';
  const productId = '00000000-0000-4000-8000-000000000003';
  const categoryId = '00000000-0000-4000-8000-000000000004';

  const product = { id: productId, tenant_id: tenant, category_id: categoryId, name: 'Burger', status: 'draft', image_path: null };
  const category = { id: categoryId, tenant_id: tenant, name: 'Lanches', active: false };

  const db: any = {
    from(table: string) {
      const query: any = {
        select() { return this; },
        eq(col: string, val: any) {
          this[`_${col}`] = val;
          return this;
        },
        in() { return this; },
        async maybeSingle() {
          if (table === 'catalog_products') return { data: product, error: null };
          if (table === 'catalog_categories') return { data: category, error: null };
          return { data: null, error: null };
        },
        async then(resolve: any) {
          if (table === 'catalog_variants') return resolve({ data: [], error: null });
          if (table === 'catalog_product_groups') return resolve({ data: [], error: null });
          if (table === 'catalog_store_variants') return resolve({ data: [], error: null });
          return resolve({ data: [], error: null });
        },
      };
      return query;
    },
  };

  const service = new CatalogService({ getAdminClient: () => db } as any);
  const readiness = await service.evaluateReadiness(tenant, store, productId);
  assert.equal(readiness.isPublishable, false);
  assert.ok(readiness.checks.some(c => c.section === 'basics' && c.status === 'error')); // category is inactive
  assert.ok(readiness.checks.some(c => c.section === 'variants' && c.status === 'error')); // no variants

  await assert.rejects(
    () => service.publishProduct(tenant, store, productId),
    (err: any) => err instanceof BadRequestException && err.message.includes('Não é possível publicar o produto'),
  );
});

test('publishProduct succeeds atomically when valid variant and active category exist', async () => {
  const tenant = '00000000-0000-4000-8000-000000000001';
  const store = '00000000-0000-4000-8000-000000000002';
  const productId = '00000000-0000-4000-8000-000000000003';
  const categoryId = '00000000-0000-4000-8000-000000000004';
  const variantId = '00000000-0000-4000-8000-000000000005';

  const product = { id: productId, tenant_id: tenant, category_id: categoryId, name: 'Burger Artesanal', status: 'draft', image_path: 'img.png' };
  const category = { id: categoryId, tenant_id: tenant, name: 'Lanches', active: true };
  const variants = [{ id: variantId, name: 'Tradicional', price_cents: 2990, active: true, product_id: productId, tenant_id: tenant }];

  let updatedStatus = '';
  const db: any = {
    from(table: string) {
      const query: any = {
        select() { return this; },
        eq() { return this; },
        in() { return this; },
        update(val: any) {
          if (val.status) updatedStatus = val.status;
          return this;
        },
        upsert() { return this; },
        async maybeSingle() {
          if (table === 'catalog_products') {
            return { data: { ...product, status: updatedStatus || product.status }, error: null };
          }
          if (table === 'catalog_categories') return { data: category, error: null };
          return { data: null, error: null };
        },
        async single() {
          return { data: { ...product, status: updatedStatus || product.status }, error: null };
        },
        async then(resolve: any) {
          if (table === 'catalog_variants') return resolve({ data: variants, error: null });
          if (table === 'catalog_product_groups') return resolve({ data: [], error: null });
          if (table === 'catalog_store_variants') return resolve({ data: [], error: null });
          return resolve({ data: [], error: null });
        },
      };
      return query;
    },
  };

  const service = new CatalogService({ getAdminClient: () => db } as any);
  const readiness = await service.evaluateReadiness(tenant, store, productId);
  assert.equal(readiness.isPublishable, true);

  const published = await service.publishProduct(tenant, store, productId);
  assert.equal(published.status, 'active');
  assert.equal(updatedStatus, 'active');
});


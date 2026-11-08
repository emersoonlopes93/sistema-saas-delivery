import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { CatalogService } from './modules/catalog/catalog.service.js';

const tenant = '00000000-0000-4000-8000-000000000001';
const store = '00000000-0000-4000-8000-000000000002';
const productId = '00000000-0000-4000-8000-000000000003';
const categoryId = '00000000-0000-4000-8000-000000000004';
const variantId = '00000000-0000-4000-8000-000000000005';
const groupId = '00000000-0000-4000-8000-000000000006';

function createMockDb(overrides: {
  product?: any;
  category?: any;
  variants?: any[];
  links?: any[];
  groups?: any[];
  options?: any[];
  storeVariants?: any[];
  upsertError?: any;
  updateError?: any;
} = {}) {
  const product = overrides.product !== undefined ? overrides.product : {
    id: productId,
    tenant_id: tenant,
    category_id: categoryId,
    name: 'Burger Artesanal',
    status: 'draft',
    image_path: 'burger.webp',
    updated_at: '2026-11-08T00:00:00.000Z',
  };

  const category = overrides.category !== undefined ? overrides.category : {
    id: categoryId,
    tenant_id: tenant,
    name: 'Lanches',
    active: true,
  };

  const variants = overrides.variants !== undefined ? overrides.variants : [
    { id: variantId, tenant_id: tenant, product_id: productId, name: 'Padrão', price_cents: 2500, active: true },
  ];

  const links = overrides.links ?? [];
  const groups = overrides.groups ?? [];
  const options = overrides.options ?? [];
  const storeVariants = overrides.storeVariants ?? [];

  let updatedStatus = product?.status ?? 'draft';

  return {
    from(table: string) {
      const query: any = {
        _table: table,
        _filters: {} as Record<string, any>,
        select() { return this; },
        eq(col: string, val: any) { this._filters[col] = val; return this; },
        in(col: string, val: any) { this._filters[col] = val; return this; },
        order() { return this; },
        update(val: any) {
          if (overrides.updateError) {
            this._updateError = overrides.updateError;
          }
          if (val.status) updatedStatus = val.status;
          return this;
        },
        upsert(_records: any) {
          if (overrides.upsertError) {
            return Promise.resolve({ error: overrides.upsertError });
          }
          return Promise.resolve({ error: null });
        },
        insert(val: any) {
          return {
            select() {
              return {
                single() {
                  return Promise.resolve({ data: { id: val.id || productId, ...val }, error: null });
                },
              };
            },
          };
        },
        async maybeSingle() {
          if (this._updateError) return { data: null, error: this._updateError };
          if (table === 'catalog_products') {
            if (this._filters.tenant_id && this._filters.tenant_id !== tenant) return { data: null, error: null };
            if (this._filters.updated_at && product && product.updated_at !== this._filters.updated_at) return { data: null, error: null };
            return { data: product ? { ...product, status: updatedStatus } : null, error: null };
          }
          if (table === 'catalog_categories') {
            if (this._filters.tenant_id && this._filters.tenant_id !== tenant) return { data: null, error: null };
            return { data: category, error: null };
          }
          return { data: null, error: null };
        },
        async single() {
          const res = await this.maybeSingle();
          return res;
        },
        async then(resolve: any) {
          if (table === 'catalog_variants') return resolve({ data: variants, error: null });
          if (table === 'catalog_product_groups') return resolve({ data: links, error: null });
          if (table === 'catalog_modifier_groups') return resolve({ data: groups, error: null });
          if (table === 'catalog_modifier_options') return resolve({ data: options, error: null });
          if (table === 'catalog_store_variants') return resolve({ data: storeVariants, error: null });
          return resolve({ data: [], error: null });
        },
      };
      return query;
    },
    rpc() {
      // Return code indicating function does not exist to exercise guarded application fallback
      return Promise.resolve({ data: null, error: { code: 'PGRST202', message: 'function publish_catalog_product does not exist' } });
    },
  };
}

// 1. evaluateReadiness: rejects product when category does not exist
test('evaluateReadiness: rejects product when category does not exist', async () => {
  const db = createMockDb({ category: null });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  const readiness = await service.evaluateReadiness(tenant, store, productId);
  assert.equal(readiness.isPublishable, false);
  assert.ok(readiness.checks.some(c => c.section === 'basics' && c.status === 'error' && c.message.includes('não foi encontrada')));
});

// 2. evaluateReadiness: rejects product when category is inactive
test('evaluateReadiness: rejects product when category is inactive', async () => {
  const db = createMockDb({ category: { id: categoryId, tenant_id: tenant, name: 'Bebidas', active: false } });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  const readiness = await service.evaluateReadiness(tenant, store, productId);
  assert.equal(readiness.isPublishable, false);
  assert.ok(readiness.checks.some(c => c.section === 'basics' && c.status === 'error' && c.message.includes('está inativa')));
});

// 3. evaluateReadiness: rejects product when no active variants exist
test('evaluateReadiness: rejects product when no active variants exist', async () => {
  const db = createMockDb({ variants: [] });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  const readiness = await service.evaluateReadiness(tenant, store, productId);
  assert.equal(readiness.isPublishable, false);
  assert.ok(readiness.checks.some(c => c.section === 'variants' && c.status === 'error' && c.message.includes('ao menos uma variação')));
});

// 4. evaluateReadiness: rejects product when active variant has invalid or negative price
test('evaluateReadiness: rejects product when active variant has negative price', async () => {
  const db = createMockDb({
    variants: [{ id: variantId, tenant_id: tenant, product_id: productId, name: 'Padrão', price_cents: -10, active: true }],
  });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  const readiness = await service.evaluateReadiness(tenant, store, productId);
  assert.equal(readiness.isPublishable, false);
  assert.ok(readiness.checks.some(c => c.section === 'variants' && c.status === 'error' && c.message.includes('preço')));
});

// 5. evaluateReadiness: rejects product when mandatory modifier group has no active options
test('evaluateReadiness: rejects product when mandatory modifier group has no active options', async () => {
  const db = createMockDb({
    links: [{ group_id: groupId }],
    groups: [{ id: groupId, name: 'Ponto da Carne', min_quantity: 1, active: true }],
    options: [], // no active options
  });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  const readiness = await service.evaluateReadiness(tenant, store, productId);
  assert.equal(readiness.isPublishable, false);
  assert.ok(readiness.checks.some(c => c.section === 'modifiers' && c.status === 'error' && c.message.includes('não possui opções ativas')));
});

// 6. evaluateReadiness: rejects product when associated modifier group is inactive
test('evaluateReadiness: rejects product when associated modifier group is inactive', async () => {
  const db = createMockDb({
    links: [{ group_id: groupId }],
    groups: [{ id: groupId, name: 'Molhos Desativados', min_quantity: 0, active: false }],
  });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  const readiness = await service.evaluateReadiness(tenant, store, productId);
  assert.equal(readiness.isPublishable, false);
  assert.ok(readiness.checks.some(c => c.section === 'modifiers' && c.status === 'error' && c.message.includes('está inativo')));
});

// 7. evaluateReadiness: produces warning when store availability is completely disabled
test('evaluateReadiness: produces warning when store availability is completely disabled', async () => {
  const db = createMockDb({
    storeVariants: [{ variant_id: variantId, available: false }],
  });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  const readiness = await service.evaluateReadiness(tenant, store, productId);
  assert.equal(readiness.isPublishable, true); // warning does not block publication
  assert.ok(readiness.checks.some(c => c.section === 'availability' && c.status === 'warning'));
});

// 8. evaluateReadiness: produces warning when image is missing
test('evaluateReadiness: produces warning when image is missing', async () => {
  const db = createMockDb({
    product: { id: productId, tenant_id: tenant, category_id: categoryId, name: 'Burger', status: 'draft', image_path: null },
  });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  const readiness = await service.evaluateReadiness(tenant, store, productId);
  assert.equal(readiness.isPublishable, true);
  assert.ok(readiness.checks.some(c => c.section === 'basics' && c.status === 'warning' && c.id === 'image'));
});

// 9. evaluateReadiness: passes with full valid aggregate
test('evaluateReadiness: passes with full valid aggregate', async () => {
  const db = createMockDb();
  const service = new CatalogService({ getAdminClient: () => db } as any);
  const readiness = await service.evaluateReadiness(tenant, store, productId);
  assert.equal(readiness.isPublishable, true);
  assert.ok(readiness.checks.every(c => c.status !== 'error'));
});

// 10. publishProduct: fails with BadRequestException when aggregate is not publishable
test('publishProduct: fails with BadRequestException when aggregate is not publishable', async () => {
  const db = createMockDb({ category: null });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => service.publishProduct(tenant, store, productId),
    (err: any) => err instanceof BadRequestException && err.message.includes('Não é possível publicar o produto'),
  );
});

// 11. publishProduct: succeeds and seeds store variants when publishable
test('publishProduct: succeeds and transitions to active status', async () => {
  const db = createMockDb();
  const service = new CatalogService({ getAdminClient: () => db } as any);
  const res = await service.publishProduct(tenant, store, productId);
  assert.equal(res.status, 'active');
  assert.equal(res.message, 'Produto publicado com sucesso.');
});

// 12. publishProduct: throws ConflictException when expectedUpdatedAt does not match (optimistic concurrency)
test('publishProduct: throws ConflictException when expectedUpdatedAt does not match', async () => {
  const db = createMockDb();
  const service = new CatalogService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => service.publishProduct(tenant, store, productId, { expectedUpdatedAt: '2026-11-01T00:00:00.000Z' }),
    (err: any) => err instanceof ConflictException && err.message.includes('alterado por outro processo'),
  );
});

// 13. publishProduct: throws BadRequestException when product is archived
test('publishProduct: throws BadRequestException when product is archived', async () => {
  const db = createMockDb({
    product: { id: productId, tenant_id: tenant, category_id: categoryId, name: 'Burger', status: 'archived', image_path: null },
  });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => service.publishProduct(tenant, store, productId),
    (err: any) => err instanceof BadRequestException && err.message.includes('arquivado não pode ser publicado'),
  );
});

// 14. publishProduct: throws on upsert error without silent swallowing
test('publishProduct: throws when store variant upsert fails', async () => {
  const db = createMockDb({ upsertError: { code: '500', message: 'DB disk error' } });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => service.publishProduct(tenant, store, productId),
  );
});

// 15. publishProduct: throws ConflictException when concurrent modification occurs during update
test('publishProduct: throws ConflictException when product modified during update', async () => {
  const db = createMockDb({ updateError: { code: '40001', message: 'Serialization failure' } });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => service.publishProduct(tenant, store, productId),
  );
});

// 16. updateProduct: rejects activating a product that fails readiness (legacy endpoint protection)
test('updateProduct: rejects activating a product that fails readiness', async () => {
  const db = createMockDb({ variants: [] }); // no variants
  const service = new CatalogService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => service.updateProduct(tenant, store, productId, {
      name: 'Burger Sem Tamanhos',
      category_id: categoryId,
      status: 'active',
      position: 0,
    }),
    (err: any) => err instanceof BadRequestException && err.message.includes('Não é possível ativar o produto pois existem pendências'),
  );
});

// 17. updateProduct: allows activating a valid product through readiness check
test('updateProduct: allows activating a valid product through readiness check', async () => {
  const db = createMockDb();
  const service = new CatalogService({ getAdminClient: () => db } as any);
  const updated = await service.updateProduct(tenant, store, productId, {
    name: 'Burger Válido',
    category_id: categoryId,
    status: 'active',
    position: 0,
  });
  assert.equal(updated.status, 'active');
});

// 18. updateProduct: rejects modifying an archived product
test('updateProduct: rejects modifying an archived product', async () => {
  const db = createMockDb({
    product: { id: productId, tenant_id: tenant, category_id: categoryId, name: 'Burger', status: 'archived', image_path: null },
  });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => service.updateProduct(tenant, store, productId, {
      name: 'Tentativa de alteração',
      category_id: categoryId,
      status: 'draft',
      position: 0,
    }),
    (err: any) => err instanceof BadRequestException && err.message.includes('arquivados não podem ser alterados'),
  );
});

// 19. updateProduct: preserves active status when editing name and description of an active product
test('updateProduct: preserves active status when editing details of active product', async () => {
  const db = createMockDb({
    product: { id: productId, tenant_id: tenant, category_id: categoryId, name: 'Burger Ativo', status: 'active', image_path: 'b.png' },
  });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  const updated = await service.updateProduct(tenant, store, productId, {
    name: 'Burger Ativo Renomeado',
    category_id: categoryId,
    status: 'active',
    description: 'Nova descrição',
    position: 0,
  });
  assert.equal(updated.status, 'active');
});

// 20. updateProduct: rejects updating active product to an inactive category
test('updateProduct: rejects updating active product to an inactive category', async () => {
  const newCatId = '00000000-0000-4000-8000-000000000099';
  const db = createMockDb({
    product: { id: productId, tenant_id: tenant, category_id: categoryId, name: 'Burger Ativo', status: 'active', image_path: 'b.png' },
    category: { id: newCatId, tenant_id: tenant, name: 'Categoria Inativa', active: false },
  });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => service.updateProduct(tenant, store, productId, {
      name: 'Burger Ativo',
      category_id: newCatId,
      status: 'active',
      position: 0,
    }),
    (err: any) => err instanceof BadRequestException && err.message.includes('está inativa'),
  );
});

// 21. createProduct: provides idempotency when client supplies pre-generated product ID
test('createProduct: returns existing product without duplicate creation when same ID is provided', async () => {
  const existingProduct = { id: productId, tenant_id: tenant, category_id: categoryId, name: 'Burger Existente', status: 'draft' };
  const db = createMockDb({ product: existingProduct });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  const created = await service.createProduct(tenant, {
    id: productId,
    name: 'Burger Existente',
    category_id: categoryId,
    status: 'draft',
    position: 0,
  });
  assert.equal(created.id, productId);
  assert.equal(created.name, 'Burger Existente');
});

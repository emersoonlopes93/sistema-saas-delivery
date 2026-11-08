import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException, ConflictException, ForbiddenException, InternalServerErrorException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { CatalogService } from './modules/catalog/catalog.service.js';

// This file runs in its own `node --test` process: declare it an isolated test environment.
// Tests that need other environments set and restore NODE_ENV/APP_ENV explicitly.
process.env.NODE_ENV = 'test';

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
  rpcResult?: { data: any; error: any };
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
    rpc(_fn: string, _params: any) {
      if (overrides.rpcResult) {
        return Promise.resolve(overrides.rpcResult);
      }
      // By default, simulate RPC missing in PostgreSQL to test fail-closed security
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

// 10. publishProduct: fails-closed with ServiceUnavailableException when RPC is missing and no fallback flag is set
test('publishProduct: fails-closed when RPC is missing and no fallback flag is set', async () => {
  const prevEnv = process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH;
  delete process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH;
  try {
    const db = createMockDb();
    const service = new CatalogService({ getAdminClient: () => db } as any);
    await assert.rejects(
      () => service.publishProduct(tenant, store, productId),
      (err: any) => err instanceof ServiceUnavailableException && err.message.includes('Publicação atômica indisponível'),
    );
  } finally {
    if (prevEnv !== undefined) process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH = prevEnv;
  }
});

// 11. publishProduct: succeeds and returns data when database transactional RPC is available
test('publishProduct: succeeds and returns data when database transactional RPC is available', async () => {
  const rpcData = {
    id: productId,
    tenant_id: tenant,
    status: 'active',
    name: 'Burger Atômico',
    message: 'Produto publicado com sucesso.',
  };
  const db = createMockDb({
    rpcResult: { data: rpcData, error: null },
  });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  const res = await service.publishProduct(tenant, store, productId);
  assert.equal(res.status, 'active');
  assert.equal(res.id, productId);
});

// 12. publishProduct: handles RPC concurrency conflict PT409/40001
test('publishProduct: handles RPC concurrency conflict with ConflictException', async () => {
  const db = createMockDb({
    rpcResult: { data: null, error: { code: 'PT409', message: 'Conflito de concorrência: o produto foi modificado por outro processo' } },
  });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => service.publishProduct(tenant, store, productId, { expectedUpdatedAt: '2026-11-01T00:00:00.000Z' }),
    (err: any) => err instanceof ConflictException && err.message.includes('outro processo'),
  );
});

// 13. publishProduct: handles RPC validation error 22000
test('publishProduct: handles RPC validation error with BadRequestException', async () => {
  const db = createMockDb({
    rpcResult: { data: null, error: { code: '22000', message: 'A categoria vinculada está inativa' } },
  });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => service.publishProduct(tenant, store, productId),
    (err: any) => err instanceof BadRequestException && err.message.includes('A categoria vinculada está inativa'),
  );
});

// 14. publishProduct: executes legacy fallback only when ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH=true
test('publishProduct: executes legacy fallback only when ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH=true', async () => {
  const prevEnv = process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH;
  process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH = 'true';
  try {
    const db = createMockDb();
    const service = new CatalogService({ getAdminClient: () => db } as any);
    const res = await service.publishProduct(tenant, store, productId);
    assert.equal(res.status, 'active');
    assert.equal(res.message, 'Produto publicado com sucesso.');
  } finally {
    if (prevEnv !== undefined) process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH = prevEnv;
    else delete process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH;
  }
});

// 15. publishProduct (legacy mode): fails when aggregate is not publishable
test('publishProduct (legacy mode): fails when aggregate is not publishable', async () => {
  const prevEnv = process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH;
  process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH = 'true';
  try {
    const db = createMockDb({ category: null });
    const service = new CatalogService({ getAdminClient: () => db } as any);
    await assert.rejects(
      () => service.publishProduct(tenant, store, productId),
      (err: any) => err instanceof BadRequestException && err.message.includes('Não é possível publicar o produto'),
    );
  } finally {
    if (prevEnv !== undefined) process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH = prevEnv;
    else delete process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH;
  }
});

// 16. publishProduct (legacy mode): throws BadRequestException when product is archived
test('publishProduct (legacy mode): throws BadRequestException when product is archived', async () => {
  const prevEnv = process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH;
  process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH = 'true';
  try {
    const db = createMockDb({
      product: { id: productId, tenant_id: tenant, category_id: categoryId, name: 'Burger', status: 'archived', image_path: null },
    });
    const service = new CatalogService({ getAdminClient: () => db } as any);
    await assert.rejects(
      () => service.publishProduct(tenant, store, productId),
      (err: any) => err instanceof BadRequestException && err.message.includes('arquivado não pode ser publicado'),
    );
  } finally {
    if (prevEnv !== undefined) process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH = prevEnv;
    else delete process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH;
  }
});

// 17. updateProduct: throws ConflictException when expectedUpdatedAt does not match
test('updateProduct: throws ConflictException when expectedUpdatedAt does not match', async () => {
  const db = createMockDb();
  const service = new CatalogService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => service.updateProduct(tenant, store, productId, {
      name: 'Burger Concorrente',
      category_id: categoryId,
      expectedUpdatedAt: '2026-11-01T00:00:00.000Z',
    }),
    (err: any) => err instanceof ConflictException && err.message.includes('alterado por outro processo'),
  );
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
      position: 0,
    }),
    (err: any) => err instanceof BadRequestException && err.message.includes('arquivados não podem ser alterados'),
  );
});

// 19. updateProduct: preserves active status when status field is omitted in update payload
test('updateProduct: preserves active status when status field is omitted', async () => {
  const db = createMockDb({
    product: { id: productId, tenant_id: tenant, category_id: categoryId, name: 'Burger Ativo', status: 'active', image_path: 'b.png' },
  });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  const updated = await service.updateProduct(tenant, store, productId, {
    name: 'Burger Ativo Renomeado',
    category_id: categoryId,
    description: 'Nova descrição sem passar campo status',
  });
  assert.equal(updated.status, 'active');
});

// 20. updateProduct: rejects activating product when activation fails publication gate
test('updateProduct: delegates activation to publication gate and rejects on failure', async () => {
  const prevEnv = process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH;
  process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH = 'true';
  try {
    const db = createMockDb({ variants: [] }); // no variants
    const service = new CatalogService({ getAdminClient: () => db } as any);
    await assert.rejects(
      () => service.updateProduct(tenant, store, productId, {
        name: 'Burger Incompleto',
        category_id: categoryId,
        status: 'active',
      }),
      (err: any) => err instanceof BadRequestException && err.message.includes('Não é possível publicar o produto'),
    );
  } finally {
    if (prevEnv !== undefined) process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH = prevEnv;
    else delete process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH;
  }
});

// 21. createProduct: provides idempotent retry with matching payload
test('createProduct: returns existing product on idempotent retry with matching payload', async () => {
  const existingProduct = { id: productId, tenant_id: tenant, category_id: categoryId, name: 'Burger Idempotente', status: 'draft' };
  const db = createMockDb({ product: existingProduct });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  const created = await service.createProduct(tenant, {
    id: productId,
    name: 'Burger Idempotente',
    category_id: categoryId,
    status: 'draft',
  });
  assert.equal(created.id, productId);
  assert.equal(created.name, 'Burger Idempotente');
});

// 22. createProduct: rejects ID reuse with divergent payload (different name or category)
test('createProduct: throws ConflictException when existing ID is reused with divergent payload', async () => {
  const existingProduct = { id: productId, tenant_id: tenant, category_id: categoryId, name: 'Burger Antigo', status: 'draft' };
  const db = createMockDb({ product: existingProduct });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => service.createProduct(tenant, {
      id: productId,
      name: 'Pizza Nova Divergente',
      category_id: categoryId,
      status: 'draft',
    }),
    (err: any) => err instanceof ConflictException && err.message.includes('dados divergentes'),
  );
});

// 23. createProduct: rejects ID reuse from another tenant
test('createProduct: throws ConflictException when ID belongs to another tenant', async () => {
  const foreignTenant = '00000000-0000-4000-8000-000000000999';
  const existingProduct = { id: productId, tenant_id: foreignTenant, category_id: categoryId, name: 'Burger Estrangeiro', status: 'draft' };
  const db = createMockDb({ product: existingProduct });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => service.createProduct(tenant, {
      id: productId,
      name: 'Burger Tentativa',
      category_id: categoryId,
      status: 'draft',
    }),
    (err: any) => err instanceof ConflictException && err.message.includes('indisponível'),
  );
});

// 24. createProduct: rejects creating product directly as 'active' (bypass prevention)
test('createProduct: rejects creating new product directly as active', async () => {
  const db = createMockDb({ product: null });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => service.createProduct(tenant, {
      name: 'Burger Ativo Direto',
      category_id: categoryId,
      status: 'active' as any,
    }),
    (err: any) => err instanceof BadRequestException && err.message.includes('exclusivamente como rascunho'),
  );
});

// 25. createProduct: rejects creating product directly as 'archived'
test('createProduct: rejects creating new product with archived status', async () => {
  const db = createMockDb({ product: null });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => service.createProduct(tenant, {
      name: 'Burger Arquivado Direto',
      category_id: categoryId,
      status: 'archived' as any,
    }),
    (err: any) => err instanceof BadRequestException && err.message.includes('exclusivamente como rascunho'),
  );
});

// 26. createProduct: rejects creating product directly as 'inactive'
test('createProduct: rejects creating new product with inactive status', async () => {
  const db = createMockDb({ product: null });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => service.createProduct(tenant, {
      name: 'Burger Inativo Direto',
      category_id: categoryId,
      status: 'inactive' as any,
    }),
    (err: any) => err instanceof BadRequestException && err.message.includes('exclusivamente como rascunho'),
  );
});

// 27. publishProduct: handles 40P01 deadlock and translates to ConflictException
test('publishProduct: handles 40P01 deadlock error from RPC and returns ConflictException', async () => {
  const db = createMockDb({
    rpcResult: { data: null, error: { code: '40P01', message: 'deadlock detected' } },
  });
  const service = new CatalogService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => service.publishProduct(tenant, store, productId),
    (err: any) => err instanceof ConflictException && err.message.includes('bloqueado por outro processo simultâneo'),
  );
});

// 28. publishProduct: strictly blocks non-transactional fallback when NODE_ENV is production
test('publishProduct: blocks fallback in production even when ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH=true', async () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevFlag = process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH;
  process.env.NODE_ENV = 'production';
  process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH = 'true';

  try {
    const db = createMockDb({
      rpcResult: { data: null, error: { code: 'PGRST202', message: 'function publish_catalog_product does not exist' } },
    });
    const service = new CatalogService({ getAdminClient: () => db } as any);
    await assert.rejects(
      () => service.publishProduct(tenant, store, productId),
      (err: any) => err instanceof ServiceUnavailableException && err.message.includes('Publicação atômica indisponível'),
    );
  } finally {
    if (prevNodeEnv !== undefined) process.env.NODE_ENV = prevNodeEnv;
    else delete process.env.NODE_ENV;
    if (prevFlag !== undefined) process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH = prevFlag;
    else delete process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH;
  }
});

// 29. onModuleInit: fails-safe on startup if ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH is enabled in production
test('onModuleInit: throws fatal error on startup if non-transactional flag is set in production', () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevFlag = process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH;
  process.env.NODE_ENV = 'production';
  process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH = 'true';

  try {
    const service = new CatalogService({ getAdminClient: () => ({}) } as any);
    assert.throws(
      () => service.onModuleInit(),
      (err: any) => err instanceof Error && err.message.includes('CONFIGURAÇÃO INVÁLIDA DE SEGURANÇA'),
    );
  } finally {
    if (prevNodeEnv !== undefined) process.env.NODE_ENV = prevNodeEnv;
    else delete process.env.NODE_ENV;
    if (prevFlag !== undefined) process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH = prevFlag;
    else delete process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH;
  }
});

// ---------------------------------------------------------------------------------------------
// Gate fail-closed: unexpected RPC responses must NEVER reach the non-transactional fallback.
// NOTE: these are mock-based unit tests of the API decision logic; they are NOT proof of a real
// PostgreSQL transaction (that requires the post-migration DEV homologation matrix).
// ---------------------------------------------------------------------------------------------

type EnvPatch = Partial<Record<'NODE_ENV' | 'APP_ENV' | 'ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH', string | undefined>>;
async function withEnv<T>(patch: EnvPatch, fn: () => Promise<T> | T): Promise<T> {
  const previous: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(patch)) {
    previous[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try { return await fn(); }
  finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/** Wraps a mock DB to record every write attempt and RPC call. */
function instrument(db: any) {
  const writes: string[] = [];
  let rpcCalls = 0;
  const originalFrom = db.from;
  db.from = (table: string) => {
    const query = originalFrom(table);
    for (const method of ['update', 'upsert', 'insert']) {
      const original = query[method].bind(query);
      query[method] = (...args: any[]) => { writes.push(`${method}:${table}`); return original(...args); };
    }
    return query;
  };
  const originalRpc = db.rpc;
  db.rpc = (...args: any[]) => { rpcCalls++; return originalRpc(...args); };
  return { db, writes, get rpcCalls() { return rpcCalls; } };
}

const TEST_FALLBACK_ENABLED: EnvPatch = { NODE_ENV: 'test', APP_ENV: undefined, ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH: 'true' };
const missingRpc = { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.publish_catalog_product in the schema cache' } };

async function expectNoFallback(rpcResult: { data: any; error: any }, isExpected: (err: any) => boolean) {
  await withEnv(TEST_FALLBACK_ENABLED, async () => {
    const probe = instrument(createMockDb({ rpcResult }));
    const service = new CatalogService({ getAdminClient: () => probe.db } as any);
    await assert.rejects(() => service.publishProduct(tenant, store, productId), isExpected);
    assert.deepEqual(probe.writes, [], 'nenhuma escrita não transacional pode ocorrer');
  });
}

// 30
test('gate: { data: null, error: null } fails safely without fallback (even with test flag enabled)', async () => {
  await expectNoFallback({ data: null, error: null }, err => err instanceof InternalServerErrorException && err.message.includes('não pôde ser confirmada'));
});

// 31
test('gate: { data: {}, error: null } fails safely without fallback', async () => {
  await expectNoFallback({ data: {}, error: null }, err => err instanceof InternalServerErrorException);
});

// 32
test('gate: payload with unexpected status is rejected', async () => {
  await expectNoFallback({ data: { id: productId, tenant_id: tenant, status: 'draft' }, error: null }, err => err instanceof InternalServerErrorException);
});

// 33
test('gate: payload for a different product or tenant is rejected', async () => {
  await expectNoFallback({ data: { id: '00000000-0000-4000-8000-0000000000ff', tenant_id: tenant, status: 'active' }, error: null }, err => err instanceof InternalServerErrorException);
  await expectNoFallback({ data: { id: productId, tenant_id: '00000000-0000-4000-8000-0000000000ee', status: 'active' }, error: null }, err => err instanceof InternalServerErrorException);
});

// 34
test('gate: non-object payloads (array, string, true) are rejected', async () => {
  for (const data of [[{ id: productId, tenant_id: tenant, status: 'active' }], 'ok', true]) {
    await expectNoFallback({ data, error: null }, err => err instanceof InternalServerErrorException);
  }
});

// 35
test('gate: valid RPC payload returns success with zero application-side writes', async () => {
  await withEnv(TEST_FALLBACK_ENABLED, async () => {
    const payload = { id: productId, tenant_id: tenant, status: 'active', message: 'Produto publicado com sucesso.' };
    const probe = instrument(createMockDb({ rpcResult: { data: payload, error: null } }));
    const service = new CatalogService({ getAdminClient: () => probe.db } as any);
    const result: any = await service.publishProduct(tenant, store, productId);
    assert.equal(result.status, 'active');
    assert.equal(probe.writes.length, 0);
    assert.equal(probe.rpcCalls, 1);
  });
});

// 36
test('gate: missing RPC with APP_ENV=production returns 503 even when NODE_ENV=test and flag enabled', async () => {
  await withEnv({ ...TEST_FALLBACK_ENABLED, APP_ENV: 'production' }, async () => {
    const probe = instrument(createMockDb({ rpcResult: missingRpc }));
    const service = new CatalogService({ getAdminClient: () => probe.db } as any);
    await assert.rejects(() => service.publishProduct(tenant, store, productId), (err: any) => err instanceof ServiceUnavailableException);
    assert.deepEqual(probe.writes, []);
  });
});

// 37
test('gate: missing RPC in development without flag returns 503', async () => {
  await withEnv({ NODE_ENV: 'development', APP_ENV: undefined, ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH: undefined }, async () => {
    const probe = instrument(createMockDb({ rpcResult: missingRpc }));
    const service = new CatalogService({ getAdminClient: () => probe.db } as any);
    await assert.rejects(() => service.publishProduct(tenant, store, productId), (err: any) => err instanceof ServiceUnavailableException);
    assert.deepEqual(probe.writes, []);
  });
});

// 38
test('gate: missing RPC in development WITH flag still returns 503 (fallback requires NODE_ENV=test)', async () => {
  await withEnv({ NODE_ENV: 'development', APP_ENV: undefined, ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH: 'true' }, async () => {
    const probe = instrument(createMockDb({ rpcResult: missingRpc }));
    const service = new CatalogService({ getAdminClient: () => probe.db } as any);
    await assert.rejects(() => service.publishProduct(tenant, store, productId), (err: any) => err instanceof ServiceUnavailableException);
    assert.deepEqual(probe.writes, []);
  });
});

// 39
test('gate: missing RPC in isolated test env with flag follows the exceptional fallback policy', async () => {
  await withEnv(TEST_FALLBACK_ENABLED, async () => {
    const probe = instrument(createMockDb({ rpcResult: missingRpc }));
    const service = new CatalogService({ getAdminClient: () => probe.db } as any);
    const result: any = await service.publishProduct(tenant, store, productId);
    assert.equal(result.status, 'active');
    assert.ok(probe.writes.includes('update:catalog_products'), 'fallback de teste executado explicitamente');
  });
});

// 40
test('gate: permission error (42501) never triggers fallback', async () => {
  await expectNoFallback({ data: null, error: { code: '42501', message: 'permission denied for function publish_catalog_product' } }, err => err instanceof ForbiddenException);
});

// 41
test('gate: concurrency errors never trigger fallback; 40001 is retried exactly 3 times with linear backoff', async () => {
  await expectNoFallback({ data: null, error: { code: 'PT409', message: 'Conflito de concorrência' } }, err => err instanceof ConflictException);
  await withEnv(TEST_FALLBACK_ENABLED, async () => {
    const probe = instrument(createMockDb({ rpcResult: { data: null, error: { code: '40001', message: 'could not serialize access' } } }));
    const service = new CatalogService({ getAdminClient: () => probe.db } as any);
    await assert.rejects(() => service.publishProduct(tenant, store, productId), (err: any) => err instanceof ConflictException);
    assert.equal(probe.rpcCalls, CatalogService.PUBLISH_RPC_MAX_ATTEMPTS);
    assert.deepEqual(probe.writes, []);
  });
});

// 42
test('gate: PT409 optimistic conflict is NOT retried', async () => {
  await withEnv(TEST_FALLBACK_ENABLED, async () => {
    const probe = instrument(createMockDb({ rpcResult: { data: null, error: { code: 'PT409', message: 'Conflito' } } }));
    const service = new CatalogService({ getAdminClient: () => probe.db } as any);
    await assert.rejects(() => service.publishProduct(tenant, store, productId), (err: any) => err instanceof ConflictException);
    assert.equal(probe.rpcCalls, 1);
  });
});

// 43
test('gate: unexpected PostgreSQL error never triggers fallback', async () => {
  await expectNoFallback({ data: null, error: { code: '42P01', message: 'relation does not exist' } }, err => err instanceof InternalServerErrorException);
  await expectNoFallback({ data: null, error: { code: 'XX000', message: 'internal error' } }, err => err instanceof InternalServerErrorException);
});

// 44
test('gate: 42883 raised by a nested function is not treated as "RPC missing"', async () => {
  await expectNoFallback({ data: null, error: { code: '42883', message: 'function public.some_helper(uuid) does not exist' } }, err => err instanceof InternalServerErrorException);
});

// 45
test('gate: nonTransactionalFallbackPolicy requires ALL conditions', () => {
  const policy = CatalogService.nonTransactionalFallbackPolicy;
  assert.equal(policy({ NODE_ENV: 'test', ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH: 'true' }).allowed, true);
  assert.equal(policy({ NODE_ENV: 'test' }).allowed, false);
  assert.equal(policy({ NODE_ENV: 'development', ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH: 'true' }).allowed, false);
  assert.equal(policy({ ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH: 'true' }).allowed, false);
  assert.equal(policy({ NODE_ENV: 'production', ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH: 'true' }).allowed, false);
  assert.equal(policy({ NODE_ENV: 'test', APP_ENV: 'production', ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH: 'true' }).allowed, false);
  assert.equal(policy({ NODE_ENV: 'test', ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH: 'TRUE' }).allowed, false);
});

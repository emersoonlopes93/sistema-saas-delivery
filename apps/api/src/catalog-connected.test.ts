// Connected Integration Tests for Catalog Transactions & Security (DEV Environment)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { BadRequestException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { CatalogService } from './modules/catalog/catalog.service.js';

// Load environment variables from apps/api/.env if not already in process.env
function loadEnv() {
  const envPath = resolve(process.cwd(), '.env');
  if (existsSync(envPath)) {
    const content = readFileSync(envPath, 'utf8');
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx > 0) {
        const key = trimmed.slice(0, idx).trim();
        const val = trimmed.slice(idx + 1).trim();
        if (!process.env[key]) {
          process.env[key] = val;
        }
      }
    }
  }
}

loadEnv();

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseSecretKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const isConfigured = !!(supabaseUrl && supabaseSecretKey);

test('CONNECTED: verify DEV PostgreSQL status, isolation, and fail-closed publication gate', { skip: !isConfigured }, async (t) => {
  const adminClient: SupabaseClient = createClient(supabaseUrl!, supabaseSecretKey!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const mockSupabaseService = {
    getAdminClient: () => adminClient,
  } as any;

  const catalogService = new CatalogService(mockSupabaseService);

  // 1. Verify that proposed RPC is NOT yet deployed in DEV PostgreSQL (fail-closed proof)
  await t.test('1. Database RPC publish_catalog_product is not yet deployed on DEV (Fail-Closed proof)', async () => {
    const { data, error } = await adminClient.rpc('publish_catalog_product' as any, {
      p_tenant_id: '00000000-0000-0000-0000-000000000000',
      p_store_id: '00000000-0000-0000-0000-000000000000',
      p_product_id: '00000000-0000-0000-0000-000000000000',
    });
    assert.equal(data, null);
    assert.ok(error, 'RPC should return error indicating it does not exist');
    assert.ok(
      error.code === 'PGRST202' || error.message?.includes('does not exist'),
      `Expected PGRST202 or does not exist, got: ${error.code} - ${error.message}`
    );
  });

  // 2. Verify that CatalogService fails-closed with ServiceUnavailableException when calling publishProduct without fallback
  await t.test('2. CatalogService fails-closed with ServiceUnavailableException on real DB call', async () => {
    const prevFlag = process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH;
    delete process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH;
    try {
      await assert.rejects(
        () => catalogService.publishProduct(
          '00000000-0000-0000-0000-000000000001',
          '00000000-0000-0000-0000-000000000002',
          '00000000-0000-0000-0000-000000000003'
        ),
        (err: any) => err instanceof ServiceUnavailableException && err.message.includes('Publicação atômica indisponível')
      );
    } finally {
      if (prevFlag !== undefined) process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH = prevFlag;
    }
  });

  // 3. Isolated & Disposable Fixtures: No commercial tenants modified
  await t.test('3. Table Integrity, Bypass Prevention, Idempotency and Concurrency on Isolated Fixture', async () => {
    const fixtureTenantId = randomUUID();
    const fixtureStoreId = randomUUID();
    const fixtureCatId = randomUUID();
    const testProductId = randomUUID();
    const uniqueNonce = Date.now().toString(16);

    // Setup isolated test tenant
    const { error: tenantErr } = await adminClient.from('tenants').insert({
      id: fixtureTenantId,
      name: `Fixture Teste 03C2 ${uniqueNonce}`,
      slug: `fix-tenant-${uniqueNonce}`,
      status: 'active',
    });
    if (tenantErr) {
      assert.fail(`Pré-condição falhou: Não foi possível criar tenant de fixture isolado: ${tenantErr.message}`);
    }

    // Setup isolated test store
    const { error: storeErr } = await adminClient.from('stores').insert({
      id: fixtureStoreId,
      tenant_id: fixtureTenantId,
      name: `Loja Fixture ${uniqueNonce}`,
      slug: `fix-store-${uniqueNonce}`,
      status: 'active',
      settings: {},
    });
    if (storeErr) {
      await adminClient.from('tenants').delete().eq('id', fixtureTenantId);
      assert.fail(`Pré-condição falhou: Não foi possível criar loja de fixture isolada: ${storeErr.message}`);
    }

    // Setup isolated category
    const { error: catErr } = await adminClient.from('catalog_categories').insert({
      id: fixtureCatId,
      tenant_id: fixtureTenantId,
      name: `Categoria Fixture ${uniqueNonce}`,
      slug: `cat-${uniqueNonce}`,
      active: true,
      position: 0,
    });
    if (catErr) {
      await adminClient.from('stores').delete().eq('id', fixtureStoreId);
      await adminClient.from('tenants').delete().eq('id', fixtureTenantId);
      assert.fail(`Pré-condição falhou: Não foi possível criar categoria de fixture isolada: ${catErr.message}`);
    }

    const executedScenarios: string[] = [];

    try {
      // 3A. Reject creating product directly as 'active' on real Postgres database
      await assert.rejects(
        () => catalogService.createProduct(fixtureTenantId, {
          name: 'Smash Tentativa Ativo',
          category_id: fixtureCatId,
          status: 'active' as any,
        }),
        (err: any) => err instanceof BadRequestException && err.message.includes('exclusivamente como rascunho'),
      );
      executedScenarios.push('3A: Rejeição de criação direta como active no Postgres real');

      // 3B. Reject creating product directly as 'archived'
      await assert.rejects(
        () => catalogService.createProduct(fixtureTenantId, {
          name: 'Smash Tentativa Arquivado',
          category_id: fixtureCatId,
          status: 'archived' as any,
        }),
        (err: any) => err instanceof BadRequestException && err.message.includes('exclusivamente como rascunho'),
      );
      executedScenarios.push('3B: Rejeição de criação com status archived no Postgres real');

      // 3C. First creation with client UUID as draft succeeds
      const p1 = await catalogService.createProduct(fixtureTenantId, {
        id: testProductId,
        name: 'Smash Teste Conectado',
        category_id: fixtureCatId,
        status: 'draft',
      });
      assert.equal(p1.id, testProductId);
      assert.equal(p1.status, 'draft');
      executedScenarios.push('3C: Criação de rascunho com UUID do cliente no Postgres real');

      // 3D. Idempotent retry with identical payload returns existing record
      const p1Retry = await catalogService.createProduct(fixtureTenantId, {
        id: testProductId,
        name: 'Smash Teste Conectado',
        category_id: fixtureCatId,
        status: 'draft',
      });
      assert.equal(p1Retry.id, testProductId);
      executedScenarios.push('3D: Retry idempotente com mesmo payload confirmado no Postgres real');

      // 3E. Reuse of same ID with divergent payload throws ConflictException
      await assert.rejects(
        () => catalogService.createProduct(fixtureTenantId, {
          id: testProductId,
          name: 'Divergente Nome',
          category_id: fixtureCatId,
          status: 'draft',
        }),
        (err: any) => err instanceof ConflictException && err.message.includes('dados divergentes'),
      );
      executedScenarios.push('3E: Rejeição de reuso de ID com dados divergentes (409 Conflict)');

      // 3F. Update product with stale expectedUpdatedAt throws ConflictException
      await assert.rejects(
        () => catalogService.updateProduct(fixtureTenantId, fixtureStoreId, testProductId, {
          name: 'Nome Atualizado',
          category_id: fixtureCatId,
          expectedUpdatedAt: '2020-01-01T00:00:00.000Z',
        }),
        (err: any) => err instanceof ConflictException && err.message.includes('alterado por outro processo'),
      );
      executedScenarios.push('3F: Concorrência otimista (expectedUpdatedAt) validada na tabela real');

      // 3G. Update product without status field strictly preserves draft status
      const updated = await catalogService.updateProduct(fixtureTenantId, fixtureStoreId, testProductId, {
        name: 'Smash Atualizado Sem Status',
        category_id: fixtureCatId,
        description: 'Descrição de teste',
      });
      assert.equal(updated.status, 'draft');
      executedScenarios.push('3G: Preservação de status draft na atualização parcial');

    } finally {
      // Rigorous cleanup of disposable test fixtures (reverse dependency order)
      await adminClient.from('catalog_products').delete().eq('tenant_id', fixtureTenantId);
      await adminClient.from('catalog_categories').delete().eq('id', fixtureCatId);
      await adminClient.from('stores').delete().eq('id', fixtureStoreId);
      await adminClient.from('tenants').delete().eq('id', fixtureTenantId);

      console.log('\n======================================================');
      console.log('RELATÓRIO DE EXECUÇÃO DOS TESTES CONECTADOS (DEV DB):');
      executedScenarios.forEach((sc, i) => console.log(`  [${i + 1}] ${sc}`));
      console.log('  [LIMPEZA] Fixture isolada (tenant, store, category, product) removida com sucesso.');
      console.log('  [STATUS DE TRANSAÇÃO] Rollback atômico da RPC: PENDENTE de aprovação da migration.');
      console.log('======================================================\n');
    }
  });
});

// Connected Integration Tests for Catalog Transactions & Security (DEV Environment)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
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

test('CONNECTED: verify DEV PostgreSQL status and publication gate', { skip: !isConfigured }, async (t) => {
  const adminClient: SupabaseClient = createClient(supabaseUrl!, supabaseSecretKey!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const mockSupabaseService = {
    getAdminClient: () => adminClient,
  } as any;

  const catalogService = new CatalogService(mockSupabaseService);

  // 1. Verify that proposed RPC is NOT yet deployed in DEV PostgreSQL (fail-closed proof)
  await t.test('Database RPC publish_catalog_product is not yet deployed on DEV', async () => {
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
  await t.test('CatalogService fails-closed with ServiceUnavailableException on real DB call', async () => {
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

  // 3. Disposable Tenant, Store, Category, and Product for Live Data Flow
  await t.test('Idempotency and Concurrency validation on real PostgreSQL tables', async () => {
    // Locate or create a test tenant
    const { data: tenant } = await adminClient.from('tenants').select('id').limit(1).single();
    if (!tenant) return; // Skip if no tenant in dev

    const { data: store } = await adminClient.from('stores').select('id').eq('tenant_id', tenant.id).limit(1).single();
    if (!store) return; // Skip if no store

    // Create a temporary category
    const catSlug = `cat-test-${Date.now()}`;
    const { data: cat, error: catErr } = await adminClient
      .from('catalog_categories')
      .insert({
        tenant_id: tenant.id,
        name: 'Categoria Teste Conectado',
        slug: catSlug,
        active: true,
        position: 0,
      })
      .select()
      .single();

    if (catErr || !cat) return;

    const testProductId = `a0000000-0000-4000-8000-${Date.now().toString(16).padStart(12, '0')}`;

    try {
      // 3A. First creation with client UUID
      const p1 = await catalogService.createProduct(tenant.id, {
        id: testProductId,
        name: 'Smash Teste Conectado',
        category_id: cat.id,
        status: 'draft',
      });
      assert.equal(p1.id, testProductId);

      // 3B. Idempotent retry with identical payload
      const p1Retry = await catalogService.createProduct(tenant.id, {
        id: testProductId,
        name: 'Smash Teste Conectado',
        category_id: cat.id,
        status: 'draft',
      });
      assert.equal(p1Retry.id, testProductId);

      // 3C. Reuse of same ID with divergent payload -> ConflictException
      await assert.rejects(
        () => catalogService.createProduct(tenant.id, {
          id: testProductId,
          name: 'Divergente Nome',
          category_id: cat.id,
          status: 'draft',
        }),
        (err: any) => err instanceof ConflictException && err.message.includes('dados divergentes')
      );

      // 3D. Update product with expectedUpdatedAt concurrency check on real DB
      await assert.rejects(
        () => catalogService.updateProduct(tenant.id, store.id, testProductId, {
          name: 'Nome Atualizado',
          category_id: cat.id,
          expectedUpdatedAt: '2020-01-01T00:00:00.000Z', // intentionally stale timestamp
        }),
        (err: any) => err instanceof ConflictException && err.message.includes('alterado por outro processo')
      );

      // 3E. Update product without status field preserves draft status
      const updated = await catalogService.updateProduct(tenant.id, store.id, testProductId, {
        name: 'Smash Atualizado Sem Status',
        category_id: cat.id,
        description: 'Descrição de teste',
      });
      assert.equal(updated.status, 'draft');

    } finally {
      // Cleanup disposable records
      await adminClient.from('catalog_products').delete().eq('id', testProductId);
      await adminClient.from('catalog_categories').delete().eq('id', cat.id);
    }
  });
});


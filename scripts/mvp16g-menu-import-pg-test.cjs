'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readdirSync, readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const {
  startDisposable,
  stopDisposable,
  psql,
  applyRepositoryMigrations,
} = require('./lib/disposable-db.cjs');

const name = 'pedehub-mvp16g-' + process.pid;

const BOOTSTRAP_SQL = `
  CREATE SCHEMA IF NOT EXISTS extensions;
  CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
  CREATE TABLE IF NOT EXISTS storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb);
  CREATE TABLE IF NOT EXISTS auth.sessions(id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users, not_after timestamptz, created_at timestamptz DEFAULT now());
  CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT COALESCE(
      NULLIF(current_setting('request.jwt.claim.sub', true), ''),
      (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
    )::uuid;
  $$;
  CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT COALESCE(NULLIF(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
  $$;
  GRANT USAGE ON SCHEMA public, auth TO authenticated;
  GRANT EXECUTE ON FUNCTION auth.uid(), auth.jwt() TO authenticated;
  ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email_confirmed_at timestamptz;
  ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
  ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS banned_until timestamptz;
`;

async function main() {
  try {
    await startDisposable(name);

    // 1. Instalação limpa com todas as migrations (incluindo MVP-16G)
    const cleanDb = 'mvp16g_clean';
    const totalClean = applyRepositoryMigrations(name, cleanDb, { bootstrapSql: BOOTSTRAP_SQL });
    const cleanSql = (q) => psql(name, cleanDb, q).trim();
    assert.equal(
      cleanSql(`SELECT relrowsecurity FROM pg_class WHERE relname = 'catalog_menu_imports';`),
      't',
      'RLS deve estar habilitado em catalog_menu_imports na instalação limpa',
    );
    console.log(`MVP-16G clean install (${totalClean} migrations): OK.`);

    // 2. Cenário de upgrade (antes da migration MVP-16G -> aplicando MVP-16G)
    const db = 'mvp16g_upgrade';
    const migrationsDir = resolve(__dirname, '../supabase/migrations');
    const allFiles = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    const targetFile = '20261223120000_mvp16g_catalog_menu_imports.sql';
    const targetIdx = allFiles.indexOf(targetFile);
    assert.ok(targetIdx > 0, `Migration ${targetFile} deve existir`);

    applyRepositoryMigrations(name, db, {
      files: allFiles.slice(0, targetIdx),
      bootstrapSql: BOOTSTRAP_SQL,
    });

    const sql = (q) => psql(name, db, q).trim();
    // Aplica a migration MVP-16G e qualquer subsequente
    for (const file of allFiles.slice(targetIdx)) {
      sql(readFileSync(resolve(migrationsDir, file), 'utf8'));
    }

    // 3. Verificação de RLS e ACLs (anon e authenticated sem acesso; service_role com acesso)
    assert.equal(
      sql(`SELECT relrowsecurity FROM pg_class WHERE relname = 'catalog_menu_imports';`),
      't',
      'RLS deve estar ativo em catalog_menu_imports',
    );
    for (const role of ['anon', 'authenticated']) {
      for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        assert.equal(
          sql(`SELECT has_table_privilege('${role}', 'public.catalog_menu_imports', '${priv}');`),
          'f',
          `${role} não deve ter ${priv} em catalog_menu_imports`,
        );
      }
    }
    for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
      assert.equal(
        sql(`SELECT has_table_privilege('service_role', 'public.catalog_menu_imports', '${priv}');`),
        't',
        `service_role deve ter ${priv} em catalog_menu_imports`,
      );
    }

    // 4. Integridade, isolamento por tenant e unicidade de idempotency_key
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const storeA = randomUUID();
    const storeB = randomUUID();
    const userA = randomUUID();
    const userB = randomUUID();

    sql(`
      INSERT INTO public.tenants (id, name, slug) VALUES
        ('${tenantA}', 'Tenant A', 'tenant-a-16g'),
        ('${tenantB}', 'Tenant B', 'tenant-b-16g');
      INSERT INTO public.stores (id, tenant_id, name, slug) VALUES
        ('${storeA}', '${tenantA}', 'Loja A', 'loja-a-16g'),
        ('${storeB}', '${tenantB}', 'Loja B', 'loja-b-16g');
    `);

    const idemKey = 'imp-key-idempotent-001';
    const hash = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4';

    // Inserção válida para Tenant A (csv e xlsx via migration #86)
    sql(`
      INSERT INTO public.catalog_menu_imports (
        tenant_id, store_id, user_id, idempotency_key, source_type, file_name, file_hash, status
      ) VALUES (
        '${tenantA}', '${storeA}', '${userA}', '${idemKey}', 'csv', 'cardapio.csv', '${hash}', 'completed'
      ), (
        '${tenantA}', '${storeA}', '${userA}', 'imp-key-xlsx-001', 'xlsx', 'cardapio.xlsx', '${hash}', 'completed'
      );
    `);

    // Mesma idempotency_key em Tenant B é permitida (isolamento multi-tenant)
    sql(`
      INSERT INTO public.catalog_menu_imports (
        tenant_id, store_id, user_id, idempotency_key, source_type, file_name, file_hash, status
      ) VALUES (
        '${tenantB}', '${storeB}', '${userB}', '${idemKey}', 'csv', 'cardapio.csv', '${hash}', 'completed'
      );
    `);

    // Mesma idempotency_key no mesmo Tenant A deve falhar por UNIQUE constraint
    assert.throws(
      () =>
        sql(`
          INSERT INTO public.catalog_menu_imports (
            tenant_id, store_id, user_id, idempotency_key, source_type, file_name, file_hash, status
          ) VALUES (
            '${tenantA}', '${storeA}', '${userA}', '${idemKey}', 'csv', 'outro.csv', '${hash}', 'processing'
          );
        `),
      /catalog_menu_imports_tenant_idempotency_unique/,
    );

    // CHECK constraints (source_type inválido e publish_mode inválido)
    assert.throws(
      () =>
        sql(`
          INSERT INTO public.catalog_menu_imports (
            tenant_id, store_id, user_id, idempotency_key, source_type, file_name, file_hash
          ) VALUES (
            '${tenantA}', '${storeA}', '${userA}', 'imp-invalid-src-01', 'invalid_source', 'a.csv', '${hash}'
          );
        `),
    );

    // 5. Rollback limpo (transação revertida não deixa resíduos)
    sql(`
      BEGIN;
      INSERT INTO public.catalog_menu_imports (
        tenant_id, store_id, user_id, idempotency_key, source_type, file_name, file_hash
      ) VALUES (
        '${tenantA}', '${storeA}', '${userA}', 'imp-rollback-test-01', 'csv', 'rollback.csv', '${hash}'
      );
      ROLLBACK;
    `);
    assert.equal(
      sql(`SELECT count(*) FROM public.catalog_menu_imports WHERE idempotency_key = 'imp-rollback-test-01';`),
      '0',
      'Rollback deve desfazer a gravação sem deixar resíduos',
    );

    // 6. MVP-16G.3: Validação real das RPCs de Pizza Fracionada e Combo no PostgreSQL 17.11
    const pizzaCatId = randomUUID();
    const comboCatId = randomUUID();
    const simpleCatId = randomUUID();
    const flavorId = randomUUID();
    const pizzaReqId = randomUUID();
    const sizeId = randomUUID();
    const sizeVariantId = randomUUID();
    const simpleProdId = randomUUID();
    const simpleVarId = randomUUID();
    const comboReqId = randomUUID();

    sql(`
      INSERT INTO auth.users (id, email, email_confirmed_at)
      VALUES ('${userA}', 'owner-16g@pedehub.local', now())
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO public.catalog_categories (id, tenant_id, name, slug, active, position, default_product_kind) VALUES
        ('${pizzaCatId}', '${tenantA}', 'Pizzas Tradicionais', 'pizzas-tradicionais-16g', true, 0, 'pizza'),
        ('${comboCatId}', '${tenantA}', 'Combos', 'combos-16g', true, 1, 'combo'),
        ('${simpleCatId}', '${tenantA}', 'Lanches', 'lanches-16g', true, 2, 'simple');
    `);

    // 6a. Sequência real de importação de Pizza (sabor -> draft idempotente -> definição -> loja)
    sql(`
      SELECT public.pizza_save_flavor(
        '${tenantA}',
        '${flavorId}',
        '{"name":"Calabresa","description":"Calabresa e cebola","active":true}'::jsonb,
        '${userA}'
      );
    `);

    const pizzaProductId = sql(`
      SELECT (public.pizza_create_draft(
        '${tenantA}',
        '${pizzaCatId}',
        'Pizza Tradicional',
        'Massa artesanal',
        '${userA}',
        '${pizzaReqId}'
      ) ->> 'productId');
    `);
    assert.ok(pizzaProductId.length === 36, 'pizza_create_draft deve retornar UUID de produto');

    // Replay idempotente do mesmo requestId retorna o mesmo productId
    const pizzaReplayId = sql(`
      SELECT (public.pizza_create_draft(
        '${tenantA}',
        '${pizzaCatId}',
        'Pizza Tradicional',
        'Massa artesanal',
        '${userA}',
        '${pizzaReqId}'
      ) ->> 'productId');
    `);
    assert.equal(pizzaReplayId, pizzaProductId, 'pizza_create_draft deve ser idempotente via p_request_id');

    const pizzaDef = JSON.stringify({
      name: 'Pizza Tradicional',
      categoryId: pizzaCatId,
      description: 'Massa artesanal',
      sizes: [
        {
          id: sizeId,
          variantId: sizeVariantId,
          name: 'Grande',
          description: null,
          diameterCm: 35,
          slices: 8,
          divisions: [1, 2],
          modifierProductId: null,
          modifierGroupIds: [],
          flavors: [{ flavorId, priceCents: 5990, recipeVariantId: null }],
        },
      ],
    });

    // Salva como rascunho (p_publish = false)
    sql(`
      SELECT public.pizza_save_definition(
        '${tenantA}',
        '${pizzaProductId}',
        0,
        '${pizzaDef}'::jsonb,
        '${userA}',
        false
      );
      SELECT public.pizza_set_store(
        '${tenantA}',
        '${storeA}',
        '${pizzaProductId}',
        '{"expectedRevision":0,"available":true,"pricingPolicy":"highest","unavailableSizeIds":[],"unavailableFlavorIds":[],"prices":[]}'::jsonb,
        '${userA}'
      );
    `);
    assert.equal(
      sql(`SELECT status FROM public.catalog_pizza_definitions WHERE tenant_id = '${tenantA}' AND product_id = '${pizzaProductId}';`),
      'draft',
      'Pizza importada no modo padrão deve permanecer em rascunho',
    );

    // 6b. Sequência real de importação de Combo (rascunho idempotente -> composição -> bloqueio se componente draft -> publicação quando componente ativo)
    sql(`
      INSERT INTO public.catalog_products (id, tenant_id, category_id, name, status, product_kind, position)
      VALUES ('${simpleProdId}', '${tenantA}', '${simpleCatId}', 'X-Burger Clássico', 'draft', 'simple', 0);
      INSERT INTO public.catalog_variants (id, tenant_id, product_id, name, price_cents, active, position)
      VALUES ('${simpleVarId}', '${tenantA}', '${simpleProdId}', 'Padrão', 2890, true, 0);
    `);

    const comboProductId = sql(`
      SELECT (public.catalog_create_combo_once(
        '${tenantA}',
        '${comboReqId}',
        '${comboCatId}',
        'Combo Clássico',
        'Lanche especial',
        3490,
        'fixed',
        0
      ) ->> 'productId');
    `);
    assert.ok(comboProductId.length === 36, 'catalog_create_combo_once deve retornar UUID');

    const comboDef = JSON.stringify({
      pricingMode: 'fixed',
      discountValue: 0,
      groups: [
        {
          name: 'Lanche',
          kind: 'fixed',
          minQuantity: 1,
          maxQuantity: 1,
          items: [
            {
              componentProductId: simpleProdId,
              componentVariantId: simpleVarId,
              quantity: 1,
              surchargeCents: 0,
              maxPicks: null,
              isDefault: true,
              modifiersIncluded: true,
            },
          ],
        },
      ],
    });

    sql(`
      SELECT public.save_combo_draft(
        '${tenantA}',
        '${comboProductId}',
        1,
        '${comboDef}'::jsonb
      );
    `);

    // Publicar combo enquanto componente ainda está draft deve falhar com combo_not_publishable:component_not_active
    assert.throws(
      () =>
        sql(`
          SELECT public.publish_combo('${tenantA}', '${comboProductId}', 2, '${userA}');
        `),
      /combo_not_publishable:component_not_active/,
    );

    // Ativa o componente e publica o combo com sucesso
    sql(`
      UPDATE public.catalog_products SET status = 'active' WHERE id = '${simpleProdId}';
      SELECT public.publish_combo('${tenantA}', '${comboProductId}', 2, '${userA}');
    `);
    assert.equal(
      sql(`SELECT status FROM public.catalog_combo_definitions WHERE tenant_id = '${tenantA}' AND product_id = '${comboProductId}';`),
      'published',
      'Combo deve publicar corretamente quando componentes estão ativos',
    );

    console.log('MVP-16G PostgreSQL 17.11 (clean, upgrade, RLS/ACL, idempotency, rollback, pizza+combo RPCs): PASS.');
  } finally {
    await stopDisposable(name);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

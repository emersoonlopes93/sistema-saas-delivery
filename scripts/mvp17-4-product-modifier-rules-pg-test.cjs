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

const name = 'pedehub-mvp174-' + process.pid;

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

    // 1. Clean install (all 87 migrations)
    const cleanDb = 'mvp174_clean';
    const totalClean = applyRepositoryMigrations(name, cleanDb, { bootstrapSql: BOOTSTRAP_SQL });
    const cleanSql = (q) => psql(name, cleanDb, q).trim();
    assert.equal(
      cleanSql(`SELECT relrowsecurity FROM pg_class WHERE relname = 'catalog_product_group_options';`),
      't',
      'RLS deve estar ativo em catalog_product_group_options',
    );
    console.log(`MVP-17.4 clean install (${totalClean} migrations): OK.`);

    // 2. Explicit upgrade (86 -> 87)
    const db = 'mvp174_upgrade';
    const migrationsDir = resolve(__dirname, '../supabase/migrations');
    const allFiles = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
    const targetFile = '20261224180000_mvp17_4_product_modifier_rules.sql';
    const targetIdx = allFiles.indexOf(targetFile);
    assert.ok(targetIdx > 0, `Migration ${targetFile} deve existir`);

    applyRepositoryMigrations(name, db, {
      files: allFiles.slice(0, targetIdx),
      bootstrapSql: BOOTSTRAP_SQL,
    });
    const sql = (q) => psql(name, db, q).trim();
    for (const f of allFiles.slice(targetIdx)) {
      sql(readFileSync(resolve(migrationsDir, f), 'utf8'));
    }

    // 3. ACLs & RLS verification
    for (const role of ['anon', 'authenticated']) {
      for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        assert.equal(
          sql(`SELECT has_table_privilege('${role}', 'public.catalog_product_group_options', '${priv}');`),
          'f',
          `${role} não pode ter ${priv} em catalog_product_group_options`,
        );
      }
      assert.equal(
        sql(`SELECT has_function_privilege('${role}', 'public.publish_catalog_product(uuid,uuid,uuid,timestamptz,uuid)', 'EXECUTE');`),
        'f',
      );
      assert.equal(
        sql(`SELECT has_function_privilege('${role}', 'public.price_component_modifiers(uuid,uuid,jsonb,boolean)', 'EXECUTE');`),
        'f',
      );
    }
    assert.equal(
      sql(`SELECT has_table_privilege('service_role', 'public.catalog_product_group_options', 'INSERT');`),
      't',
    );

    // 4. Functional scenario: 1 shared group ("Complementos para açaí") reused across Açaí 330ml (max 3, 2 free) and Açaí 550ml (max 5, 3 free)
    const tenantId = randomUUID();
    const storeId = randomUUID();
    const userId = randomUUID();
    const catId = randomUUID();
    const acai330Id = randomUUID();
    const acai550Id = randomUUID();
    const var330Id = randomUUID();
    const var550Id = randomUUID();
    const groupId = randomUUID();
    const optLeiteId = randomUUID();
    const optGranolaId = randomUUID();
    const optNutellaId = randomUUID();

    sql(`
      INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('${userId}', 'acai@pedehub.local', now());
      INSERT INTO public.profiles (id, full_name, email) VALUES ('${userId}', 'Lojista Açaí', 'acai@pedehub.local') ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.tenants (id, name, slug, status) VALUES ('${tenantId}', 'Açaí Teste', 'acai-teste-174', 'active');
      INSERT INTO public.stores (id, tenant_id, name, slug, status) VALUES ('${storeId}', '${tenantId}', 'Loja Centro', 'loja-centro-174', 'active');
      INSERT INTO public.catalog_categories (id, tenant_id, name, slug, active, position) VALUES ('${catId}', '${tenantId}', 'Açaí', 'acai-174', true, 0);

      INSERT INTO public.catalog_products (id, tenant_id, category_id, name, status, product_kind, position) VALUES
        ('${acai330Id}', '${tenantId}', '${catId}', 'Açaí 330 ml', 'draft', 'simple', 0),
        ('${acai550Id}', '${tenantId}', '${catId}', 'Açaí 550 ml', 'draft', 'simple', 1);

      INSERT INTO public.catalog_variants (id, tenant_id, product_id, name, price_cents, active, position) VALUES
        ('${var330Id}', '${tenantId}', '${acai330Id}', 'Padrão', 1600, true, 0),
        ('${var550Id}', '${tenantId}', '${acai550Id}', 'Padrão', 2200, true, 0);

      INSERT INTO public.catalog_modifier_groups (id, tenant_id, name, min_quantity, max_quantity, free_quantity, max_per_option, active, position)
      VALUES ('${groupId}', '${tenantId}', 'Complementos para açaí', 0, 3, 0, 1, true, 0);

      INSERT INTO public.catalog_modifier_options (id, tenant_id, group_id, name, price_cents, active, position) VALUES
        ('${optLeiteId}', '${tenantId}', '${groupId}', 'Leite em pó', 300, true, 0),
        ('${optGranolaId}', '${tenantId}', '${groupId}', 'Granola', 200, true, 1),
        ('${optNutellaId}', '${tenantId}', '${groupId}', 'Nutella', 600, true, 2);

      -- Açaí 330 ml: até 2 escolhas, 1 grátis, pode repetir até 2x; Nutella pausada só no 330ml; Leite em pó R$ 2,50 só no 330ml
      INSERT INTO public.catalog_product_groups (tenant_id, product_id, group_id, position, min_quantity, max_quantity, free_quantity, max_per_option, active)
      VALUES ('${tenantId}', '${acai330Id}', '${groupId}', 0, 1, 2, 1, 2, true);

      INSERT INTO public.catalog_product_group_options (tenant_id, product_id, group_id, option_id, price_cents, active, position) VALUES
        ('${tenantId}', '${acai330Id}', '${groupId}', '${optLeiteId}', 250, true, 0),
        ('${tenantId}', '${acai330Id}', '${groupId}', '${optNutellaId}', NULL, false, 2);

      -- Açaí 550 ml: até 5 escolhas, 2 grátis, Nutella ativa com preço padrão R$ 6,00
      INSERT INTO public.catalog_product_groups (tenant_id, product_id, group_id, position, min_quantity, max_quantity, free_quantity, max_per_option, active)
      VALUES ('${tenantId}', '${acai550Id}', '${groupId}', 0, 0, 5, 2, 2, true);
    `);

    // 4a. Publish both products using effective rules
    sql(`SELECT public.publish_catalog_product('${tenantId}', '${storeId}', '${acai330Id}');`);
    sql(`SELECT public.publish_catalog_product('${tenantId}', '${storeId}', '${acai550Id}');`);
    assert.equal(
      sql(`SELECT status FROM public.catalog_products WHERE id = '${acai330Id}';`),
      'active',
    );

    // 4b. price_component_modifiers on Açaí 330ml:
    // - 2x Leite em pó (override R$ 2,50) with 1 free => charged 1 * 250 = 250
    const quote330 = JSON.parse(
      sql(`SELECT public.price_component_modifiers('${tenantId}', '${acai330Id}', '[{"optionId":"${optLeiteId}","quantity":2}]'::jsonb, false);`),
    );
    assert.equal(quote330.extrasCents, 250, 'Açaí 330ml deve aplicar override R$ 2,50 e 1 grátis');

    // - Nutella is paused ONLY on Açaí 330ml => rejected
    assert.throws(
      () =>
        sql(`SELECT public.price_component_modifiers('${tenantId}', '${acai330Id}', '[{"optionId":"${optNutellaId}","quantity":1}]'::jsonb, false);`),
      /modifier_option_unavailable/,
    );

    // - 3 items on Açaí 330ml exceeds per-product max_quantity=2 => rejected
    assert.throws(
      () =>
        sql(`SELECT public.price_component_modifiers('${tenantId}', '${acai330Id}', '[{"optionId":"${optLeiteId}","quantity":2},{"optionId":"${optGranolaId}","quantity":1}]'::jsonb, false);`),
      /modifier_group_limits/,
    );

    // 4c. price_component_modifiers on Açaí 550ml:
    // - 1x Granola (200) + 1x Leite em pó (default 300) + 1x Nutella (600, active!) with 2 free (cheapest 200+300) => charged 600
    const quote550 = JSON.parse(
      sql(`SELECT public.price_component_modifiers('${tenantId}', '${acai550Id}', '[{"optionId":"${optGranolaId}","quantity":1},{"optionId":"${optLeiteId}","quantity":1},{"optionId":"${optNutellaId}","quantity":1}]'::jsonb, false);`),
    );
    assert.equal(quote550.extrasCents, 600, 'Açaí 550ml deve usar preço padrão, Nutella ativa e 2 grátis');

    // 4d. catalog_duplicate_product preserves per-product rules & option overrides
    const dupId = randomUUID();
    const dupReqId = randomUUID();
    sql(`SELECT public.catalog_duplicate_product('${tenantId}', '${storeId}', '${acai330Id}', '${dupReqId}', '${dupId}', NULL, '${userId}');`);
    assert.equal(
      sql(`SELECT max_quantity FROM public.catalog_product_groups WHERE tenant_id = '${tenantId}' AND product_id = '${dupId}' AND group_id = '${groupId}';`),
      '2',
      'Duplicação deve preservar max_quantity por produto',
    );
    assert.equal(
      sql(`SELECT price_cents FROM public.catalog_product_group_options WHERE tenant_id = '${tenantId}' AND product_id = '${dupId}' AND option_id = '${optLeiteId}';`),
      '250',
      'Duplicação deve preservar override de preço por opção',
    );

    // 5. Rollback safety
    sql(`
      BEGIN;
      UPDATE public.catalog_product_groups SET max_quantity = 9 WHERE tenant_id = '${tenantId}' AND product_id = '${acai330Id}' AND group_id = '${groupId}';
      ROLLBACK;
    `);
    assert.equal(
      sql(`SELECT max_quantity FROM public.catalog_product_groups WHERE tenant_id = '${tenantId}' AND product_id = '${acai330Id}' AND group_id = '${groupId}';`),
      '2',
    );

    console.log('MVP-17.4 PostgreSQL 17.11 (clean, upgrade, RLS/ACL, effective rules, publish, pricing, duplicate, rollback): PASS.');
  } finally {
    await stopDisposable(name);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

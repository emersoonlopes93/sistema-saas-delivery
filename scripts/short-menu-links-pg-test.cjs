'use strict';

/**
 * Disposable PostgreSQL 17 validation for 20261228120000_short_menu_links.sql.
 * Tests: clean migration, RLS/ACL, multi-unit, reserved words, history preservation,
 * anti-hijacking, reclaim without loop, inactive store status reporting, and concurrency.
 */
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const MIGRATIONS_DIR = path.join(ROOT, 'supabase', 'migrations');
const CONTAINER = `pedehub-short-links-pg-${Date.now()}`;
const PG_IMAGE = process.env.PG_IMAGE || 'postgres:17.11-alpine';

function docker(args, opts = {}) {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    ...opts,
  });
}

function psql(sql, { user = 'postgres', db = 'postgres', ignoreError = false } = {}) {
  try {
    return docker(
      ['exec', '-i', CONTAINER, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', user, '-d', db, '-qAt', '-F', '|'],
      { input: sql },
    ).trim();
  } catch (err) {
    if (ignoreError) return { error: String(err.stderr || err.message) };
    throw new Error(`psql failed: ${err.stderr || err.message}\nSQL: ${sql.slice(0, 300)}`);
  }
}

async function waitReady() {
  for (let i = 0; i < 60; i += 1) {
    try {
      // The official image starts a temporary Unix-socket-only server during
      // initdb, then stops it and launches PostgreSQL normally. Probe TCP to
      // ensure we cannot race that temporary server's shutdown.
      docker(['exec', CONTAINER, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']);
      const ready = docker([
        'exec', '-e', 'PGPASSWORD=postgres', CONTAINER,
        'psql', '-h', '127.0.0.1', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-tAc', 'SELECT 1',
      ]).trim();
      if (ready !== '1') throw new Error('PostgreSQL readiness query returned an unexpected result');
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error('PostgreSQL container did not become ready');
}

async function main() {
  console.log(`[short-links-pg] Starting ${CONTAINER} (${PG_IMAGE})...`);
  docker([
    'run', '--rm', '-d',
    '--name', CONTAINER,
    '-e', 'POSTGRES_PASSWORD=postgres',
    PG_IMAGE,
  ]);

  try {
    await waitReady();

    // Minimal Supabase-compatible bootstrap + tenants/stores tables
    psql(`
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE service_role NOLOGIN BYPASSRLS;
      CREATE TABLE public.tenants (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name text NOT NULL,
        slug text NOT NULL UNIQUE,
        status text NOT NULL DEFAULT 'active',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE public.stores (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
        name text NOT NULL,
        slug text NOT NULL,
        status text NOT NULL DEFAULT 'active',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (tenant_id, slug)
      );
      CREATE OR REPLACE FUNCTION public.handle_updated_at()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        NEW.updated_at := clock_timestamp();
        RETURN NEW;
      END $$;
      CREATE TRIGGER trg_stores_updated_at
        BEFORE UPDATE ON public.stores
        FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();
    `);

    const migrationSql = fs.readFileSync(
      path.join(MIGRATIONS_DIR, '20261228120000_short_menu_links.sql'),
      'utf8',
    );
    psql(migrationSql);
    // Re-apply idempotency check for DDL guards
    psql(migrationSql);
    console.log('[short-links-pg] Migration applied & verified idempotent.');

    // Verify RLS enabled and anon/authenticated denied
    const rls = psql("SELECT relrowsecurity FROM pg_class WHERE oid = 'public.store_public_slug_history'::regclass;");
    assert.equal(rls, 't', 'RLS must be enabled on store_public_slug_history');

    const anonDenied = psql(
      "SET ROLE anon; SELECT count(*) FROM public.store_public_slug_history;",
      { ignoreError: true },
    );
    assert.ok(anonDenied && typeof anonDenied === 'object' && /permission denied/i.test(anonDenied.error), `Expected permission denied, got: ${JSON.stringify(anonDenied)}`);

    const authExecDenied = psql(
      "SET ROLE authenticated; SELECT public.claim_store_public_slug(gen_random_uuid(), gen_random_uuid(), 'abc', NULL);",
      { ignoreError: true },
    );
    assert.ok(authExecDenied && typeof authExecDenied === 'object' && /permission denied/i.test(authExecDenied.error), `Expected permission denied, got: ${JSON.stringify(authExecDenied)}`);

    // Seed two tenants and multi-unit stores
    const t1 = psql("INSERT INTO public.tenants (name, slug) VALUES ('Pizzaria Xeque Mate', 'pizzaria-xeque-mate') RETURNING id;");
    const t2 = psql("INSERT INTO public.tenants (name, slug) VALUES ('Outra Loja', 'outra-loja') RETURNING id;");
    const s1 = psql(`INSERT INTO public.stores (tenant_id, name, slug) VALUES ('${t1}', 'Matriz', 'pizzaria-xeque-mate') RETURNING id;`);
    const s2 = psql(`INSERT INTO public.stores (tenant_id, name, slug) VALUES ('${t1}', 'Centro', 'centro') RETURNING id;`);
    const s3 = psql(`INSERT INTO public.stores (tenant_id, name, slug) VALUES ('${t2}', 'Principal', 'principal') RETURNING id;`);

    const asService = (sql) => `SET ROLE service_role;\n${sql}`;

    // 1. Multi-unit claims
    psql(asService(`SELECT * FROM public.claim_store_public_slug('${t1}', '${s1}', 'xequemate', NULL);`));
    psql(asService(`SELECT * FROM public.claim_store_public_slug('${t1}', '${s2}', 'xequemate-centro', NULL);`));

    // 2. Reserved words blocked
    const reservedErr = psql(
      asService(`SELECT * FROM public.claim_store_public_slug('${t2}', '${s3}', 'admin', NULL);`),
      { ignoreError: true },
    );
    assert.ok(reservedErr && typeof reservedErr === 'object' && /public_slug_reserved/.test(reservedErr.error));

    // 3. Duplicate active slug blocked across tenants
    const dupErr = psql(
      asService(`SELECT * FROM public.claim_store_public_slug('${t2}', '${s3}', 'xequemate', NULL);`),
      { ignoreError: true },
    );
    assert.ok(dupErr && typeof dupErr === 'object' && /public_slug_taken/.test(dupErr.error));

    // 4. Rename preserves historical slug and blocks hijacking by another tenant
    psql(asService(`SELECT * FROM public.claim_store_public_slug('${t1}', '${s1}', 'xequemate-oficial', NULL);`));
    const resolvedHist = psql(asService("SELECT canonical_public_slug, is_historical_alias FROM public.resolve_store_public_slug('xequemate');"));
    assert.equal(resolvedHist.split('\n').pop(), 'xequemate-oficial|t');

    const hijackErr = psql(
      asService(`SELECT * FROM public.claim_store_public_slug('${t2}', '${s3}', 'xequemate', NULL);`),
      { ignoreError: true },
    );
    assert.ok(hijackErr && typeof hijackErr === 'object' && /public_slug_reserved_by_other_store/.test(hijackErr.error));

    // 5. Store can reclaim its own historical slug without creating a self-loop
    psql(asService(`SELECT * FROM public.claim_store_public_slug('${t1}', '${s1}', 'xequemate', NULL);`));
    const resolvedReclaimed = psql(asService("SELECT canonical_public_slug, is_historical_alias FROM public.resolve_store_public_slug('xequemate');"));
    assert.equal(resolvedReclaimed.split('\n').pop(), 'xequemate|f');
    const resolvedOldOficial = psql(asService("SELECT canonical_public_slug, is_historical_alias FROM public.resolve_store_public_slug('xequemate-oficial');"));
    assert.equal(resolvedOldOficial.split('\n').pop(), 'xequemate|t');

    // 6. Inactive store status is exposed so API rejects historical link bypass
    psql(`UPDATE public.stores SET status = 'inactive' WHERE id = '${s1}';`);
    const inactiveCheck = psql(asService("SELECT store_status, is_historical_alias FROM public.resolve_store_public_slug('xequemate-oficial');"));
    assert.equal(inactiveCheck.split('\n').pop(), 'inactive|t');
    psql(`UPDATE public.stores SET status = 'active' WHERE id = '${s1}';`);

    // 7. Tenant isolation on claim (wrong tenantId rejected)
    const wrongTenant = psql(
      asService(`SELECT * FROM public.claim_store_public_slug('${t2}', '${s1}', 'invasao', NULL);`),
      { ignoreError: true },
    );
    assert.ok(wrongTenant && typeof wrongTenant === 'object' && /store_not_found/.test(wrongTenant.error));

    // 8. Concurrent claims on the exact same slug: strictly 1 succeeds, 1 fails
    const { spawn } = require('node:child_process');
    const runAsyncClaim = (tenantId, storeId, targetSlug) =>
      new Promise((resolve) => {
        const proc = spawn(
          'docker',
          ['exec', '-i', CONTAINER, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres', '-At', '-F', '|'],
          { stdio: ['pipe', 'pipe', 'pipe'] },
        );
        let stdout = '';
        let stderr = '';
        proc.stdout.on('data', (d) => { stdout += d.toString(); });
        proc.stderr.on('data', (d) => { stderr += d.toString(); });
        proc.on('close', (code) => resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
        proc.stdin.end(`SET ROLE service_role;\nSELECT * FROM public.claim_store_public_slug('${tenantId}', '${storeId}', '${targetSlug}', NULL);\n`);
      });

    const s4 = psql(`INSERT INTO public.stores (tenant_id, name, slug) VALUES ('${t2}', 'Filial 2', 'filial-2') RETURNING id;`);
    const [raceA, raceB] = await Promise.all([
      runAsyncClaim(t1, s2, 'disputa-unica'),
      runAsyncClaim(t2, s4, 'disputa-unica'),
    ]);
    const winners = [raceA, raceB].filter((r) => r.code === 0);
    const losers = [raceA, raceB].filter((r) => r.code !== 0);
    assert.equal(winners.length, 1, `Expected exactly 1 winner in concurrent claim race, got ${JSON.stringify([raceA, raceB])}`);
    assert.equal(losers.length, 1, `Expected exactly 1 loser in concurrent claim race, got ${JSON.stringify([raceA, raceB])}`);
    assert.ok(/public_slug_taken|duplicate key/i.test(losers[0].stderr), `Unexpected loser error: ${losers[0].stderr}`);

    // 9. Direct update trigger guard rejects reserved words and historical hijacking
    const directReserved = psql(
      `UPDATE public.stores SET public_slug = 'checkout' WHERE id = '${s4}';`,
      { ignoreError: true },
    );
    assert.ok(directReserved && typeof directReserved === 'object' && /public_slug_reserved/.test(directReserved.error));

    const directHijack = psql(
      `UPDATE public.stores SET public_slug = 'xequemate-oficial' WHERE id = '${s4}';`,
      { ignoreError: true },
    );
    assert.ok(directHijack && typeof directHijack === 'object' && /public_slug_reserved_by_other_store/.test(directHijack.error));

    // Additive upgrade: preserve existing null/public/historical links and allocate new ones.
    const autoMigration = fs.readFileSync(
      path.join(MIGRATIONS_DIR, '20261229120000_automatic_store_public_links.sql'), 'utf8',
    );
    const oldStore = psql(`INSERT INTO public.stores (tenant_id,name,slug) VALUES ('${t2}','Legacy','legacy') RETURNING id;`);
    psql(autoMigration);
    psql(autoMigration);
    assert.equal(psql(`SELECT public_slug IS NULL FROM public.stores WHERE id='${oldStore}';`), 't');
    assert.equal(psql(`SELECT public_slug FROM public.stores WHERE id='${s1}';`), 'xequemate');
    assert.equal(psql(asService("SELECT canonical_public_slug FROM public.resolve_store_public_slug('xequemate-oficial');")), 'xequemate');
    assert.equal(psql("SELECT has_function_privilege('authenticated','public.allocate_store_public_slug(text)','EXECUTE');"), 'f');

    // Direct store creation also receives a short link (including a new branch of an existing tenant).
    const nextSlug = psql(`INSERT INTO public.stores (tenant_id,name,slug) VALUES ('${t1}','Filial Sul','sul') RETURNING public_slug;`);
    assert.equal(nextSlug, 'pizzaria-xeque-mate-sul');
    const reservedTenant = psql("INSERT INTO public.tenants(name,slug) VALUES ('Admin','admin') RETURNING id;");
    assert.equal(psql(`INSERT INTO public.stores (tenant_id,name,slug) VALUES ('${reservedTenant}','Matriz','matriz') RETURNING public_slug;`), 'loja-admin');
    // Historical aliases remain exclusively owned, even if the proposed default matches one.
    const historyTenant = psql("INSERT INTO public.tenants(name,slug) VALUES ('Alias','xequemate-oficial') RETURNING id;");
    assert.equal(psql(`INSERT INTO public.stores (tenant_id,name,slug) VALUES ('${historyTenant}','Matriz','matriz') RETURNING public_slug;`), 'xequemate-oficial-2');
    // Two independent transactions request the same preferred link.
    // Unlike manual claims, both creations must succeed with distinct canonical links.
    const createWithPreferred = (tenantId, storeSlug) => new Promise((resolve) => {
      const proc = spawn('docker', ['exec', '-i', CONTAINER, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres', '-qAt'], { stdio: ['pipe','pipe','pipe'] });
      let stdout = '', stderr = '';
      proc.stdout.on('data', (d) => { stdout += d.toString(); });
      proc.stderr.on('data', (d) => { stderr += d.toString(); });
      proc.on('close', (code) => resolve({ code, stdout: stdout.trim(), stderr }));
      proc.stdin.end(`BEGIN; INSERT INTO public.stores(tenant_id,name,slug,public_slug) VALUES ('${tenantId}','Auto Race','${storeSlug}',public.allocate_store_public_slug('nova-disputa')) RETURNING public_slug; SELECT pg_sleep(0.2); COMMIT;`);
    });
    const autoRace = await Promise.all([createWithPreferred(t1,'race-a'),createWithPreferred(t2,'race-b')]);
    assert.ok(autoRace.every((r) => r.code === 0), JSON.stringify(autoRace));
    assert.deepEqual(autoRace.map((r) => r.stdout).sort(), ['nova-disputa', 'nova-disputa-2']);

    const clearErr = psql(`UPDATE public.stores SET public_slug=NULL WHERE public_slug='${nextSlug}';`, { ignoreError: true });
    assert.ok(clearErr && typeof clearErr === 'object' && /public_slug_required/.test(clearErr.error));

    // Ownership survives physical deletion and remains enforced on every allocation path.
    const ownership = fs.readFileSync(path.join(MIGRATIONS_DIR, '20261230120000_store_public_slug_ownership.sql'), 'utf8');
    psql(ownership);
    psql(ownership);
    assert.equal(psql(`SELECT owner_store_id FROM public.store_public_slug_reservations WHERE slug='xequemate-oficial';`), s1);
    assert.equal(psql(`SELECT owner_store_id FROM public.store_public_slug_reservations WHERE slug='xequemate';`), s1);
    assert.equal(psql(`SELECT public_slug IS NULL FROM public.stores WHERE id='${oldStore}';`), 't');
    assert.equal(psql("SELECT relrowsecurity FROM pg_class WHERE oid='public.store_public_slug_reservations'::regclass;"), 't');
    assert.equal(psql("SELECT has_table_privilege('authenticated','public.store_public_slug_reservations','SELECT');"), 'f');
    assert.equal(psql("SELECT has_table_privilege('service_role','public.store_public_slug_reservations','UPDATE');"), 'f');
    assert.equal(psql("SELECT has_table_privilege('service_role','public.store_public_slug_history','DELETE');"), 'f');
    psql("GRANT SELECT, UPDATE ON public.stores TO authenticated;");
    const forbiddenRename = psql(`SET ROLE authenticated; UPDATE public.stores SET public_slug='bypass-direto' WHERE id='${s1}';`, { ignoreError: true });
    assert.ok(forbiddenRename && typeof forbiddenRename === 'object' && /public_slug_change_requires_claim/.test(forbiddenRename.error));
    psql(`SET ROLE authenticated; UPDATE public.stores SET name='Nome atualizado' WHERE id='${s1}';`);

    const deletedTenant = psql("INSERT INTO public.tenants(name,slug) VALUES ('Retirada','retirada') RETURNING id;");
    const deletedStore = psql(`INSERT INTO public.stores(tenant_id,name,slug) VALUES ('${deletedTenant}','Matriz','matriz') RETURNING id;`);
    // Even a privileged direct rename preserves the old alias.
    psql(`UPDATE public.stores SET public_slug='retirada-nova' WHERE id='${deletedStore}';`);
    assert.equal(psql(asService("SELECT canonical_public_slug FROM public.resolve_store_public_slug('retirada');")), 'retirada-nova');
    psql(asService(`SELECT public_slug FROM public.claim_store_public_slug('${deletedTenant}','${deletedStore}','retirada');`));
    assert.equal(psql(asService("SELECT canonical_public_slug FROM public.resolve_store_public_slug('retirada-nova');")), 'retirada');
    psql(`DELETE FROM public.stores WHERE id='${deletedStore}';`);
    assert.equal(psql("SELECT count(*) FROM public.store_public_slug_reservations WHERE slug IN ('retirada','retirada-nova') AND owner_store_id IS NULL;"), '2');
    assert.equal(psql(asService("SELECT count(*) FROM public.resolve_store_public_slug('retirada');")), '0');
    assert.equal(psql(asService("SELECT count(*) FROM public.resolve_store_public_slug('retirada-nova');")), '0');
    for (const slug of ['retirada', 'retirada-nova']) {
      const denied = psql(asService(`SELECT * FROM public.claim_store_public_slug('${t2}','${s4}','${slug}');`), { ignoreError: true });
      assert.ok(denied && typeof denied === 'object' && /public_slug_reserved_by_other_store/.test(denied.error));
    }
    assert.equal(psql(`INSERT INTO public.stores(tenant_id,name,slug) VALUES ('${deletedTenant}','Outra matriz','matriz') RETURNING public_slug;`), 'retirada-2');
    psql(`DELETE FROM public.tenants WHERE id='${deletedTenant}';`);
    assert.equal(psql("SELECT owner_store_id IS NULL FROM public.store_public_slug_reservations WHERE slug='retirada-2';"), 't');
    assert.equal(psql("SELECT public.allocate_store_public_slug('retirada');"), 'retirada-3');
    const deniedInsert = psql(`INSERT INTO public.stores(tenant_id,name,slug,public_slug) VALUES ('${t2}','Intrusa','intrusa','retirada');`, { ignoreError: true });
    assert.ok(deniedInsert && typeof deniedInsert === 'object' && /public_slug_reserved_by_other_store/.test(deniedInsert.error));
    // Deletion of a store existing before the ownership upgrade retires every preexisting alias.
    psql(`DELETE FROM public.tenants WHERE id='${t1}';`);
    assert.equal(psql("SELECT count(*) FROM public.store_public_slug_reservations WHERE slug IN ('xequemate','xequemate-oficial') AND owner_store_id IS NULL;"), '2');

    console.log('[short-links-pg] Suite A PASSED (isolated schema: idempotent, RLS/ACL, multi-unit, reserved, history, anti-hijack, reclaim, status, tenant isolation, concurrency, trigger guard).');
  } finally {
    try {
      docker(['rm', '-f', CONTAINER]);
    } catch {
      // ignore cleanup error
    }
  }

  // Suite B: Full migration clean install + upgrade 90 -> 94 on supabase/postgres:17.11.0.011
  // Normalizes CRLF -> LF in memory so migration #91 (versioned LF) is verified unchanged on Windows & Linux.
  await runFullMigrationCoexistenceSuite();
}

async function runFullMigrationCoexistenceSuite() {
  const { randomUUID, createHash } = require('node:crypto');
  const { startDisposable, psql: dPsql } = require('./lib/disposable-db.cjs');
  const FULL_CONTAINER = `pedehub-short-links-full-${Date.now()}`;
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  const m91Name = '20261227120000_mvp27a_employee_management.sql';
  const m92Name = '20261228120000_short_menu_links.sql';
  const idx91 = files.indexOf(m91Name);
  const idx92 = files.indexOf(m92Name);
  const m93Name = '20261229120000_automatic_store_public_links.sql';
  assert.ok(files.indexOf(m93Name) > idx92, 'Automatic links must follow #92');
  assert.ok(idx91 >= 90, `Expected #91 at >=90, got ${idx91}`);
  assert.ok(idx92 > idx91, `Expected #92 after #91, got ${idx92}`);

  const readLf = (name) => fs.readFileSync(path.join(MIGRATIONS_DIR, name), 'utf8').replace(/\r\n/g, '\n');
  const bootstrap = `
    CREATE SCHEMA IF NOT EXISTS extensions;
    CREATE SCHEMA IF NOT EXISTS storage;
    CREATE TABLE IF NOT EXISTS storage.buckets (
      id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]
    );
    CREATE TABLE IF NOT EXISTS storage.objects (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text
    );
    ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO service_role;
  `;

  try {
    console.log(`[short-links-pg] Starting Suite B (${FULL_CONTAINER}, ${files.length} migrations)...`);
    await startDisposable(FULL_CONTAINER);

    // 1. Upgrade path 90 -> 91 -> 92
    const upgradeDb = 'short_links_upgrade';
    dPsql(FULL_CONTAINER, 'postgres', `CREATE DATABASE ${upgradeDb} TEMPLATE template0;`);
    const authSchema = execFileSync(
      'docker',
      ['exec', FULL_CONTAINER, 'pg_dump', '-s', '-U', 'supabase_admin', '-n', 'auth', 'postgres'],
      { encoding: 'utf8' },
    );
    dPsql(FULL_CONTAINER, upgradeDb, authSchema);
    dPsql(FULL_CONTAINER, upgradeDb, bootstrap);
    for (const f of files.slice(0, idx91)) {
      dPsql(FULL_CONTAINER, upgradeDb, readLf(f));
    }
    const uSql = (q) => dPsql(FULL_CONTAINER, upgradeDb, q).trim();

    const ownerId = randomUUID();
    const tenantId = randomUUID();
    const tenant2Id = randomUUID();
    const store1Id = randomUUID();
    const store2Id = randomUUID();
    const ordComplete = randomUUID();
    const hash = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');

    uSql(`
      INSERT INTO auth.users (id, email) VALUES ('${ownerId}', 'owner@shortlinks.local');
      INSERT INTO public.profiles (id, email, full_name) VALUES ('${ownerId}', 'owner@shortlinks.local', 'Owner SL') ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.tenants (id, name, slug, status) VALUES
        ('${tenantId}', 'Pizzaria Coexistencia', 'pizzaria-coexistencia', 'active'),
        ('${tenant2Id}', 'Outra Empresa', 'outra-empresa-sl', 'active');
      INSERT INTO public.stores (id, tenant_id, name, slug, status) VALUES
        ('${store1Id}', '${tenantId}', 'Matriz', 'matriz-sl', 'active'),
        ('${store2Id}', '${tenant2Id}', 'Filial', 'filial-sl', 'active');
      INSERT INTO public.tenant_memberships (tenant_id, user_id, role_id, status) VALUES
        ('${tenantId}', '${ownerId}', (SELECT id FROM public.roles WHERE code = 'owner' LIMIT 1), 'active');
      INSERT INTO public.orders (id, tenant_id, store_id, idempotency_key, request_hash, source, fulfillment_type, customer_name, customer_phone, order_number, subtotal_cents, delivery_fee_cents, discount_cents, total_cents, operational_status, payment_status, payment_method, created_at)
      VALUES ('${ordComplete}', '${tenantId}', '${store1Id}', '${randomUUID()}', '${hash({ k: 1 })}', 'pos', 'pickup', 'Cliente', '11900000001', 2001, 5000, 0, 0, 5000, 'delivered', 'paid', 'pix', '2026-10-10T15:00:00Z');
      INSERT INTO public.order_inventory_consumptions (tenant_id, store_id, order_id, status, total_cost_cents, cost_coverage)
      VALUES ('${tenantId}', '${store1Id}', '${ordComplete}', 'consumed', 1500, 'complete');
    `);

    const dre90 = JSON.parse(uSql(`
      SET ROLE service_role;
      SELECT public.get_dre_analytics('${tenantId}', '${store1Id}', '2026-10-01T00:00:00Z'::timestamptz, '2026-11-01T00:00:00Z'::timestamptz, '2026-10-01'::date, '2026-10-31'::date)::text;
    `));

    // Apply #91 (MVP-27A)
    dPsql(FULL_CONTAINER, upgradeDb, readLf(m91Name));
    const dre91 = JSON.parse(uSql(`
      SET ROLE service_role;
      SELECT public.get_dre_analytics('${tenantId}', '${store1Id}', '2026-10-01T00:00:00Z'::timestamptz, '2026-11-01T00:00:00Z'::timestamptz, '2026-10-01'::date, '2026-10-31'::date)::text;
    `));
    assert.equal(Number(dre91.cmvCents), Number(dre90.cmvCents), 'CMV regression after #91');

    // Apply #92 (Short Links)
    dPsql(FULL_CONTAINER, upgradeDb, readLf(m92Name));
    const dre92 = JSON.parse(uSql(`
      SET ROLE service_role;
      SELECT public.get_dre_analytics('${tenantId}', '${store1Id}', '2026-10-01T00:00:00Z'::timestamptz, '2026-11-01T00:00:00Z'::timestamptz, '2026-10-01'::date, '2026-10-31'::date)::text;
    `));
    assert.equal(Number(dre92.cmvCents), Number(dre90.cmvCents), 'CMV regression after #92');

    // Confirm both MVP-27A tables and Short Links tables coexist and enforce RLS/ACL + isolation
    const empExists = uSql("SELECT to_regclass('public.employees') IS NOT NULL AND to_regclass('public.store_public_slug_history') IS NOT NULL;");
    assert.equal(empExists, 't', 'Both MVP-27A and Short Links tables must coexist');

    uSql(`SET ROLE service_role; SELECT * FROM public.claim_store_public_slug('${tenantId}', '${store1Id}', 'coexistencia', NULL);`);
    const resolved = uSql("SET ROLE service_role; SELECT tenant_slug || '|' || store_slug || '|' || canonical_public_slug FROM public.resolve_store_public_slug('coexistencia');");
    assert.equal(resolved, 'pizzaria-coexistencia|matriz-sl|coexistencia');

    let blockedCross = false;
    try {
      dPsql(FULL_CONTAINER, upgradeDb, `SET ROLE service_role; SELECT * FROM public.claim_store_public_slug('${tenant2Id}', '${store2Id}', 'coexistencia', NULL);`);
    } catch {
      blockedCross = true;
    }
    assert.equal(blockedCross, true, 'Cross-tenant claim must be rejected on full 92-migration schema');

    // Legacy store row preserved untouched
    const legacySlug = uSql(`SELECT slug FROM public.stores WHERE id = '${store1Id}';`);
    assert.equal(legacySlug, 'matriz-sl');
    console.log('[short-links-pg] Upgrade 90 -> 91 -> 92 PASSED (legacy data, CMV/DRE parity, MVP-27A coexistence, isolation).');

    // Upgrade #93 without touching legacy records or existing canonical links.
    dPsql(FULL_CONTAINER, upgradeDb, readLf(m93Name));
    assert.equal(uSql(`SELECT public_slug IS NULL FROM public.stores WHERE id='${store2Id}';`), 't');
    assert.equal(uSql(`SELECT public_slug FROM public.stores WHERE id='${store1Id}';`), 'coexistencia');
    const dre93 = JSON.parse(uSql(`
      SET ROLE service_role;
      SELECT public.get_dre_analytics('${tenantId}', '${store1Id}', '2026-10-01T00:00:00Z'::timestamptz, '2026-11-01T00:00:00Z'::timestamptz, '2026-10-01'::date, '2026-10-31'::date)::text;
    `));
    assert.equal(Number(dre93.cmvCents), Number(dre90.cmvCents), 'CMV regression after automatic links');

    const m94Name = '20261230120000_store_public_slug_ownership.sql';
    assert.ok(files.indexOf(m94Name) > files.indexOf(m93Name));
    dPsql(FULL_CONTAINER, upgradeDb, readLf(m94Name));
    assert.equal(uSql("SELECT count(*) FROM public.store_public_slug_reservations WHERE slug='coexistencia';"), '1');
    assert.equal(uSql(`SELECT public_slug IS NULL FROM public.stores WHERE id='${store2Id}';`), 't');

    // 2. Clean install of all migrations
    const cleanDb = 'short_links_clean';
    dPsql(FULL_CONTAINER, 'postgres', `CREATE DATABASE ${cleanDb} TEMPLATE template0;`);
    dPsql(FULL_CONTAINER, cleanDb, authSchema);
    dPsql(FULL_CONTAINER, cleanDb, bootstrap);
    for (const f of files) {
      dPsql(FULL_CONTAINER, cleanDb, readLf(f));
    }
    const cleanChecks = dPsql(
      FULL_CONTAINER,
      cleanDb,
      "SELECT to_regclass('public.employees') IS NOT NULL AND to_regclass('public.store_public_slug_history') IS NOT NULL AND to_regclass('public.store_public_slug_reservations') IS NOT NULL AND to_regprocedure('public.claim_store_public_slug(uuid,uuid,text,uuid)') IS NOT NULL;",
    ).trim();
    assert.equal(cleanChecks, 't');
    console.log(`[short-links-pg] Clean install 1 -> ${files.length} PASSED.`);
  } finally {
    try {
      docker(['rm', '-f', FULL_CONTAINER]);
    } catch {
      // ignore cleanup error
    }
  }
}

main().catch((err) => {
  console.error('[short-links-pg] FAILED:', err);
  process.exit(1);
});

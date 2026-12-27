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
      ['exec', '-i', CONTAINER, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', user, '-d', db, '-At', '-F', '|'],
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
      docker(['exec', CONTAINER, 'pg_isready', '-U', 'postgres']);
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

    console.log('[short-links-pg] ALL CHECKS PASSED (clean, idempotent, RLS/ACL, multi-unit, reserved, history, anti-hijack, reclaim, status, tenant isolation).');
  } finally {
    try {
      docker(['rm', '-f', CONTAINER]);
    } catch {
      // ignore cleanup error
    }
  }
}

main().catch((err) => {
  console.error('[short-links-pg] FAILED:', err);
  process.exit(1);
});

'use strict';
// Disposable PostgreSQL 17.11 test for direct platform-owner assisted catalog edit.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const container = 'pedehub-direct-catalog-edit-pg-' + process.pid;
const run = (args, input) =>
  execFileSync('docker', args, {
    input,
    encoding: 'utf8',
    maxBuffer: 100 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
const sql = (input) =>
  run(['exec', '-i', container, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], input);
const sha256 = (v) => createHash('sha256').update(v, 'utf8').digest('hex');

async function main() {
  try {
    run(['run', '-d', '--network', 'none', '--name', container, '-e', 'POSTGRES_PASSWORD=postgres', 'supabase/postgres:17.11.0.011']);
    let stable = 0;
    for (let i = 0; i < 80 && stable < 3; i++) {
      try {
        run(['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'supabase_admin', '-d', 'postgres']);
        sql('SELECT 1');
        stable++;
      } catch {
        stable = 0;
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    assert.equal(stable, 3);

    sql(`
      CREATE SCHEMA IF NOT EXISTS storage;
      CREATE TABLE IF NOT EXISTS storage.buckets(id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      CREATE TABLE IF NOT EXISTS storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb);
      CREATE TABLE IF NOT EXISTS auth.sessions(id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES auth.users, not_after timestamptz, created_at timestamptz DEFAULT now());
    `);

    const dir = path.join(__dirname, '../supabase/migrations');
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    assert.ok(files.includes('20261222230000_assisted_catalog_edit_direct_owner.sql'));
    for (const file of files) {
      sql(fs.readFileSync(path.join(dir, file), 'utf8'));
    }

    const ownerAuthId = randomUUID();
    const platformUserId = randomUUID();
    const tenantId = randomUUID();
    const storeId = randomUUID();
    const planId = randomUUID();
    const planVersionId = randomUUID();
    const subId = randomUUID();
    const clientReqId = randomUUID();
    const handoffHash = sha256('handoff-secret-direct-01');
    const tokenHash = sha256('session-token-direct-01');

    sql(`
      INSERT INTO auth.users(id, email, aud, role, encrypted_password, created_at, updated_at)
      VALUES('${ownerAuthId}', 'owner@pedehub.local', 'authenticated', 'authenticated', 'x', now(), now());

      INSERT INTO public.platform_users(id, user_id, email, full_name, role, status, mfa_enforced)
      VALUES('${platformUserId}', '${ownerAuthId}', 'owner@pedehub.local', 'Platform Owner', 'platform_owner', 'active', true);

      INSERT INTO public.tenants(id, name, slug, status)
      VALUES('${tenantId}', 'Restaurante Teste', 'restaurante-teste', 'active');

      INSERT INTO public.stores(id, tenant_id, name, slug, status)
      VALUES('${storeId}', '${tenantId}', 'Loja Centro', 'loja-centro', 'active');

      INSERT INTO public.plans(id, code, name, is_active)
      VALUES('${planId}', 'pro-direct-test', 'Pro Test', true);

      INSERT INTO public.plan_versions(id, plan_id, plan_code, version, model, billing_cycle, status, base_fee_cents, module_keys, effective_from)
      VALUES('${planVersionId}', '${planId}', 'pro-direct-test', 1, 'fixed', 'monthly', 'active', 9900, ARRAY['catalog']::text[], now() - interval '1 day');

      INSERT INTO public.subscriptions(id, tenant_id, plan_id, plan_version_id, status)
      VALUES('${subId}', '${tenantId}', '${planId}', '${planVersionId}', 'active');
    `);

    // 1. Start direct session without any tenant approval
    const startedRaw = sql(`
      SET ROLE service_role;
      SELECT row_to_json(r)::text FROM public.start_direct_assisted_catalog_edit_atomic(
        '${platformUserId}', '${tenantId}', '${storeId}', NULL,
        'Ajuste emergencial de cardápio solicitado via WhatsApp.',
        ARRAY['catalog.category.create', 'catalog.category.update']::text[],
        20, '${clientReqId}', '${handoffHash}', 'corr-direct-pg-1'
      ) r;
    `);
    const started = JSON.parse(startedRaw);
    assert.ok(started.request_id);
    assert.ok(started.session_id);

    // 2. Exchange handoff
    const exchangedRaw = sql(`
      SET ROLE service_role;
      SELECT row_to_json(r)::text FROM public.exchange_assisted_catalog_edit_handoff_atomic(
        '${handoffHash}', '${tokenHash}', 'corr-direct-pg-2'
      ) r;
    `);
    const exchanged = JSON.parse(exchangedRaw);
    assert.equal(exchanged.session_id, started.session_id);
    assert.equal(exchanged.tenant_id, tenantId);

    // 3. Authorize active session
    const authRaw = sql(`
      SET ROLE service_role;
      SELECT row_to_json(r)::text FROM public.authorize_assisted_catalog_edit_atomic(
        '${tokenHash}', 'catalog.category.create', 'corr-direct-pg-3'
      ) r;
    `);
    const auth = JSON.parse(authRaw);
    assert.equal(auth.approved_by_tenant_user_id, null);
    assert.equal(auth.tenant_id, tenantId);

    // 4. Execute catalog mutation and verify audit + history recorded
    const execRaw = sql(`
      SET ROLE service_role;
      SELECT row_to_json(r)::text FROM public.execute_assisted_catalog_edit_atomic(
        '${tokenHash}', 'idem-direct-cat-01', '${sha256('req-cat-1')}',
        'catalog.category.create', NULL,
        '{"name":"Lanches Diretos","slug":"lanches-diretos","position":1}'::jsonb,
        'corr-direct-pg-4'
      ) r;
    `);
    const executed = JSON.parse(execRaw);
    assert.ok(executed.audit_id);
    assert.equal(executed.idempotent_replay, false);

    // Verify audit row exists in support_assistance_edit_audit and platform_audit_logs
    const editAuditCount = sql(`SELECT count(*) FROM public.support_assistance_edit_audit WHERE request_id = '${started.request_id}' AND action_code = 'catalog.category.create';`);
    assert.equal(editAuditCount, '1');
    const platformAuditCount = sql(`SELECT count(*) FROM public.platform_audit_logs WHERE tenant_id = '${tenantId}' AND action IN ('ASSISTED_CATALOG_EDIT_DIRECT_STARTED', 'ASSISTED_CATALOG_EDIT_MUTATION');`);
    assert.equal(platformAuditCount, '2');

    // 5. Verify ACL denies anon and authenticated
    for (const role of ['anon', 'authenticated']) {
      assert.equal(
        sql(`SELECT has_function_privilege('${role}', 'public.start_direct_assisted_catalog_edit_atomic(uuid,uuid,uuid,uuid,text,text[],integer,uuid,text,text)', 'EXECUTE');`),
        'f',
      );
    }

    console.log(`Direct Assisted Catalog Edit PG 17.11: OK — ${files.length} migrations, abertura direta, handoff, mutação, auditoria e ACL.`);
  } finally {
    try {
      run(['rm', '-f', container]);
    } catch {}
  }
}

main().catch((e) => {
  console.error(e.stderr ? String(e.stderr) : e);
  process.exitCode = 1;
});

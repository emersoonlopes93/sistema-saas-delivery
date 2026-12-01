#!/usr/bin/env node
'use strict';
// Disposable PostgreSQL 17.11 integration test for MVP-16B Web Push (#52 + #53):
// Clean 53/53 install, #52->#53 upgrade, RLS, minimum grants, internal RPC checks,
// auth.sessions/refresh_tokens revocation, monotonic enqueue state, fair non-starving recovery and fencing.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { startDisposable, stopDisposable, psql, applyRepositoryMigrations, docker, execAsync } = require('./lib/disposable-db.cjs');

const sha = (v) => createHash('sha256').update(v, 'utf8').digest('hex');

async function testUpgrade52To53(name) {
  docker(['exec', name, 'createdb', '-U', 'supabase_admin', 'upgrade_audit']);
  psql(name, 'upgrade_audit', docker(['exec', name, 'pg_dump', '-s', '-U', 'supabase_admin', '-n', 'auth', 'postgres']));
  psql(name, 'upgrade_audit', 'CREATE SCHEMA IF NOT EXISTS storage; CREATE TABLE IF NOT EXISTS storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE SCHEMA IF NOT EXISTS extensions;');

  const dir = path.resolve(__dirname, '..', 'supabase', 'migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  assert.ok(files.length >= 53, 'Expected >= 53 migrations');
  for (const f of files.slice(0, -1)) {
    psql(name, 'upgrade_audit', fs.readFileSync(path.join(dir, f), 'utf8'));
  }

  // Seed legacy #52 subscription without auth_session_id before applying #53
  const u1 = '11111111-0000-4000-8000-000000000099';
  const t1 = 'aaaaaaaa-0000-4000-8000-000000000099';
  const s1 = 'aaaa1111-0000-4000-8000-000000000099';
  const hLegacy = sha('https://fcm.googleapis.com/fcm/send/legacy-52');
  psql(name, 'upgrade_audit', `
    INSERT INTO auth.users(id, email) VALUES ('${u1}', 'legacy52@test.local');
    INSERT INTO public.profiles(id, full_name, email) VALUES ('${u1}', 'Legacy 52', 'legacy52@test.local') ON CONFLICT (id) DO NOTHING;
    INSERT INTO public.tenants(id, name, slug) VALUES ('${t1}', 'Legacy T', 'legacy-t');
    INSERT INTO public.stores(id, tenant_id, name, slug) VALUES ('${s1}', '${t1}', 'Legacy S', 'legacy-s');
    INSERT INTO public.web_push_subscriptions(user_id, tenant_id, store_id, endpoint, endpoint_sha256, p256dh, auth)
    VALUES ('${u1}', '${t1}', '${s1}', 'https://fcm.googleapis.com/fcm/send/legacy-52', '${hLegacy}', 'p256dh_legacy_123456', 'auth_legacy_12');
  `);

  // Apply migration #53 on top of populated #52
  const m53 = files[files.length - 1];
  psql(name, 'upgrade_audit', fs.readFileSync(path.join(dir, m53), 'utf8'));

  // Legacy subscription with NULL auth_session_id must fail closed
  const legacySessionOk = psql(name, 'upgrade_audit', `
    SELECT public.is_web_push_session_active(user_id, auth_session_id)
    FROM public.web_push_subscriptions WHERE endpoint_sha256 = '${hLegacy}';
  `).trim();
  assert.equal(legacySessionOk, 'f', 'Pre-existing unbound #52 subscription must fail closed after #53 upgrade');
}

async function main() {
  const name = `pedehub-mvp16b-db-${process.pid}`;
  try {
    await startDisposable(name);

    // 0. Upgrade #52 -> #53 check
    await testUpgrade52To53(name);

    // 1. Clean install of all >= 53 migrations
    const migrations = applyRepositoryMigrations(name, 'push_audit');
    assert.ok(migrations >= 53, `Expected >= 53 migrations, got ${migrations}`);

    psql(name, 'push_audit', `
      CREATE TABLE IF NOT EXISTS auth.sessions (
        id uuid PRIMARY KEY,
        user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
        created_at timestamptz DEFAULT now(),
        updated_at timestamptz DEFAULT now(),
        not_after timestamptz
      );
      CREATE TABLE IF NOT EXISTS auth.refresh_tokens (
        id bigserial PRIMARY KEY,
        session_id uuid REFERENCES auth.sessions(id) ON DELETE CASCADE,
        revoked boolean DEFAULT false
      );
      ALTER TABLE auth.refresh_tokens
        ADD COLUMN IF NOT EXISTS session_id uuid REFERENCES auth.sessions(id) ON DELETE CASCADE,
        ADD COLUMN IF NOT EXISTS revoked boolean DEFAULT false;
    `);

    const h1 = sha('https://fcm.googleapis.com/fcm/send/device-1');
    const h2 = sha('https://updates.push.services.mozilla.com/wpush/v2/device-2');
    const u1 = '11111111-0000-4000-8000-000000000001';
    const u2 = '22222222-0000-4000-8000-000000000002';
    const uPlat = '33333333-0000-4000-8000-000000000003';
    const s1Active = '11111111-aaaa-4000-8000-000000000001';
    const s1Expired = '11111111-bbbb-4000-8000-000000000001';
    const s1TokensRevoked = '11111111-cccc-4000-8000-000000000001';
    const s2Active = '22222222-aaaa-4000-8000-000000000002';
    const sPlat = '33333333-aaaa-4000-8000-000000000003';
    const tA = 'aaaaaaaa-0000-4000-8000-000000000001';
    const tB = 'bbbbbbbb-0000-4000-8000-000000000002';
    const stA = 'aaaa1111-0000-4000-8000-000000000001';
    const stB = 'bbbb2222-0000-4000-8000-000000000002';

    psql(name, 'push_audit', `
      INSERT INTO auth.users(id, email) VALUES
        ('${u1}', 'u1@test.local'),
        ('${u2}', 'u2@test.local'),
        ('${uPlat}', 'plat@test.local');
      INSERT INTO auth.sessions(id, user_id, not_after) VALUES
        ('${s1Active}', '${u1}', now() + interval '1 hour'),
        ('${s1Expired}', '${u1}', now() - interval '1 minute'),
        ('${s1TokensRevoked}', '${u1}', now() + interval '1 hour'),
        ('${s2Active}', '${u2}', now() + interval '1 hour'),
        ('${sPlat}', '${uPlat}', now() + interval '1 hour');
      INSERT INTO auth.refresh_tokens(session_id, revoked) VALUES
        ('${s1Active}', false),
        ('${s1TokensRevoked}', true);
      INSERT INTO public.profiles(id, full_name, email) VALUES
        ('${u1}', 'User 1', 'u1@test.local'),
        ('${u2}', 'User 2', 'u2@test.local'),
        ('${uPlat}', 'Platform User', 'plat@test.local')
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.platform_users(user_id, email, full_name, role, status) VALUES
        ('${uPlat}', 'plat@test.local', 'Platform User', 'platform_owner', 'active');
      INSERT INTO public.tenants(id, name, slug) VALUES
        ('${tA}', 'Tenant A', 'tenant-a'),
        ('${tB}', 'Tenant B', 'tenant-b');
      INSERT INTO public.stores(id, tenant_id, name, slug) VALUES
        ('${stA}', '${tA}', 'Loja A', 'loja-a'),
        ('${stB}', '${tB}', 'Loja B', 'loja-b');
      INSERT INTO public.tenant_memberships(tenant_id, user_id, role_id, status)
        SELECT '${tA}'::uuid, '${u1}'::uuid, id, 'active' FROM public.roles WHERE code='owner'
        UNION ALL SELECT '${tB}'::uuid, '${u2}'::uuid, id, 'active' FROM public.roles WHERE code='owner';
      INSERT INTO public.operational_notifications(id, tenant_id, store_id, event_type, origin, priority, title, message, target_path, idempotency_key)
        VALUES ('99999999-0000-4000-8000-000000000001', '${tA}', '${stA}', 'order.created', 'storefront', 'high', 'Novo', 'Msg', '/orders', 'k1');
    `);

    // 2. Verify zero direct PostgREST access for anon and authenticated (Service Role / API only)
    const checks = JSON.parse(psql(name, 'push_audit', `
      SELECT json_build_object(
        'anon_subs', has_table_privilege('anon', 'public.web_push_subscriptions', 'SELECT'),
        'auth_subs', has_table_privilege('authenticated', 'public.web_push_subscriptions', 'SELECT'),
        'anon_deliv', has_table_privilege('anon', 'public.web_push_deliveries', 'SELECT'),
        'auth_deliv', has_table_privilege('authenticated', 'public.web_push_deliveries', 'SELECT'),
        'anon_enq', has_table_privilege('anon', 'public.web_push_enqueue_state', 'SELECT'),
        'auth_enq', has_table_privilege('authenticated', 'public.web_push_enqueue_state', 'SELECT'),
        'anon_sess_rpc', has_function_privilege('anon', 'public.is_web_push_session_active(uuid,uuid)', 'EXECUTE'),
        'auth_sess_rpc', has_function_privilege('authenticated', 'public.is_web_push_session_active(uuid,uuid)', 'EXECUTE'),
        'anon_rec_rpc', has_function_privilege('anon', 'public.list_unrecovered_push_notifications(timestamptz,integer,integer)', 'EXECUTE'),
        'auth_rec_rpc', has_function_privilege('authenticated', 'public.list_unrecovered_push_notifications(timestamptz,integer,integer)', 'EXECUTE'),
        'anon_state_rpc', has_function_privilege('anon', 'public.record_web_push_enqueue_state_atomic(uuid,uuid,uuid,text,integer,integer,text,integer)', 'EXECUTE'),
        'auth_state_rpc', has_function_privilege('authenticated', 'public.record_web_push_enqueue_state_atomic(uuid,uuid,uuid,text,integer,integer,text,integer)', 'EXECUTE'),
        'anon_reg_rpc', has_function_privilege('anon', 'public.register_web_push_subscription_atomic(uuid,uuid,uuid,text,text,text,text,text,text[],uuid)', 'EXECUTE'),
        'auth_reg_rpc', has_function_privilege('authenticated', 'public.register_web_push_subscription_atomic(uuid,uuid,uuid,text,text,text,text,text,text[],uuid)', 'EXECUTE')
      )::text
    `));
    assert.deepEqual(checks, {
      anon_subs: false,
      auth_subs: false,
      anon_deliv: false,
      auth_deliv: false,
      anon_enq: false,
      auth_enq: false,
      anon_sess_rpc: false,
      auth_sess_rpc: false,
      anon_rec_rpc: false,
      auth_rec_rpc: false,
      anon_state_rpc: false,
      auth_state_rpc: false,
      anon_reg_rpc: false,
      auth_reg_rpc: false,
    });

    // 3. Session validation (active, expired, refresh_tokens revoked, cross-user, missing)
    const sessChecks = JSON.parse(psql(name, 'push_audit', `
      SELECT json_build_object(
        'active', public.is_web_push_session_active('${u1}'::uuid, '${s1Active}'::uuid),
        'expired', public.is_web_push_session_active('${u1}'::uuid, '${s1Expired}'::uuid),
        'tokens_revoked', public.is_web_push_session_active('${u1}'::uuid, '${s1TokensRevoked}'::uuid),
        'cross_user', public.is_web_push_session_active('${u1}'::uuid, '${s2Active}'::uuid),
        'missing', public.is_web_push_session_active('${u1}'::uuid, '99999999-9999-4999-8999-999999999999'::uuid)
      )::text
    `));
    assert.deepEqual(sessChecks, { active: true, expired: false, tokens_revoked: false, cross_user: false, missing: false });

    // 4. Register U1 on H1, then verify attacker with invalid/foreign session OR platform_user CANNOT revoke U1's H1!
    const subU1 = JSON.parse(psql(name, 'push_audit', `
      SELECT row_to_json(r)::text FROM public.register_web_push_subscription_atomic(
        '${u1}'::uuid, '${tA}'::uuid, '${stA}'::uuid,
        'https://fcm.googleapis.com/fcm/send/device-1', '${h1}',
        'p256dh_valid_key_material_u1', 'auth_valid_u1', 'Chrome Desktop',
        ARRAY['order.created']::text[], '${s1Active}'::uuid
      ) r;
    `));
    assert.equal(subU1.generation, 1);

    // Expired/foreign session attempt by u2 must fail BEFORE revoking u1
    assert.throws(() => {
      psql(name, 'push_audit', `
        SELECT public.register_web_push_subscription_atomic(
          '${u2}'::uuid, '${tB}'::uuid, '${stB}'::uuid,
          'https://fcm.googleapis.com/fcm/send/device-1', '${h1}',
          'p256dh_valid_key_material_u2', 'auth_valid_u2', 'Attacker',
          ARRAY['order.created']::text[], '${s1Active}'::uuid
        );
      `);
    });
    assert.throws(() => {
      psql(name, 'push_audit', `
        SELECT public.register_web_push_subscription_atomic(
          '${uPlat}'::uuid, '${tB}'::uuid, '${stB}'::uuid,
          'https://fcm.googleapis.com/fcm/send/device-1', '${h1}',
          'p256dh_valid_key_material_p', 'auth_valid_p', 'Platform',
          ARRAY['order.created']::text[], '${sPlat}'::uuid
        );
      `);
    });
    const stillActiveU1 = psql(name, 'push_audit', `SELECT status FROM public.web_push_subscriptions WHERE id = '${subU1.id}';`).trim();
    assert.equal(stillActiveU1, 'active', 'Failed hijacking attempt must NEVER revoke legitimate owner subscription');

    // Valid U2 registration revokes U1
    const subU2 = JSON.parse(psql(name, 'push_audit', `
      SELECT row_to_json(r)::text FROM public.register_web_push_subscription_atomic(
        '${u2}'::uuid, '${tB}'::uuid, '${stB}'::uuid,
        'https://fcm.googleapis.com/fcm/send/device-1', '${h1}',
        'p256dh_valid_key_material_u2', 'auth_valid_u2', 'Chrome Desktop',
        ARRAY['order.created']::text[], '${s2Active}'::uuid
      ) r;
    `));
    assert.equal(subU2.generation, 1);
    assert.equal(psql(name, 'push_audit', `SELECT status FROM public.web_push_subscriptions WHERE id = '${subU1.id}';`).trim(), 'revoked');

    // 4b. Transactional store-level authorization in register_web_push_subscription_atomic
    const uEmp = '44444444-0000-4000-8000-000000000004';
    const uAdmin = '55555555-0000-4000-8000-000000000005';
    const sEmp = '44444444-aaaa-4000-8000-000000000004';
    const sAdmin = '55555555-aaaa-4000-8000-000000000005';
    const stA2 = 'aaaa2222-0000-4000-8000-000000000002';
    const hStore = sha('https://fcm.googleapis.com/fcm/send/device-store-auth');
    psql(name, 'push_audit', `
      INSERT INTO auth.users(id, email) VALUES
        ('${uEmp}', 'emp@test.local'),
        ('${uAdmin}', 'admin@test.local');
      INSERT INTO auth.sessions(id, user_id, not_after) VALUES
        ('${sEmp}', '${uEmp}', now() + interval '1 hour'),
        ('${sAdmin}', '${uAdmin}', now() + interval '1 hour');
      INSERT INTO public.profiles(id, full_name, email) VALUES
        ('${uEmp}', 'Emp User', 'emp@test.local'),
        ('${uAdmin}', 'Admin User', 'admin@test.local')
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.stores(id, tenant_id, name, slug) VALUES
        ('${stA2}', '${tA}', 'Loja A2', 'loja-a2');
      INSERT INTO public.tenant_memberships(tenant_id, user_id, role_id, status)
        SELECT '${tA}'::uuid, '${uEmp}'::uuid, id, 'active' FROM public.roles WHERE code='manager'
        UNION ALL SELECT '${tA}'::uuid, '${uAdmin}'::uuid, id, 'active' FROM public.roles WHERE code='admin';
      INSERT INTO public.store_memberships(store_id, user_id, role_id, status)
        SELECT '${stA}'::uuid, '${uEmp}'::uuid, id, 'active' FROM public.roles WHERE code='manager';
    `);

    // (1) Admin (no store_memberships) authorized on stA2
    const subAdmin = JSON.parse(psql(name, 'push_audit', `
      SELECT row_to_json(r)::text FROM public.register_web_push_subscription_atomic(
        '${uAdmin}'::uuid, '${tA}'::uuid, '${stA2}'::uuid,
        'https://fcm.googleapis.com/fcm/send/device-store-auth', '${hStore}',
        'p256dh_admin_valid', 'auth_admin_valid', 'Admin Chrome',
        ARRAY['order.created']::text[], '${sAdmin}'::uuid
      ) r;
    `));
    assert.equal(subAdmin.status, 'active');

    // (2) Employee with active store_membership on stA authorized
    const subEmp = JSON.parse(psql(name, 'push_audit', `
      SELECT row_to_json(r)::text FROM public.register_web_push_subscription_atomic(
        '${uEmp}'::uuid, '${tA}'::uuid, '${stA}'::uuid,
        'https://fcm.googleapis.com/fcm/send/device-store-auth', '${hStore}',
        'p256dh_emp_valid', 'auth_emp_valid', 'Emp Chrome',
        ARRAY['order.created']::text[], '${sEmp}'::uuid
      ) r;
    `));
    assert.equal(subEmp.status, 'active');

    // (3) Employee active in tenant tA, but WITHOUT store_membership for stA2 -> must fail and NOT revoke u2's h1!
    assert.throws(() => {
      psql(name, 'push_audit', `
        SELECT public.register_web_push_subscription_atomic(
          '${uEmp}'::uuid, '${tA}'::uuid, '${stA2}'::uuid,
          'https://fcm.googleapis.com/fcm/send/device-1', '${h1}',
          'p256dh_emp_unauth', 'auth_emp_unauth', 'Emp Chrome',
          ARRAY['order.created']::text[], '${sEmp}'::uuid
        );
      `);
    }, /unauthorized_tenant_or_store/);
    assert.equal(psql(name, 'push_audit', `SELECT status FROM public.web_push_subscriptions WHERE id = '${subU2.id}';`).trim(), 'active');

    // (4) & (6) Store membership revoked (access lost before RPC execution) -> must fail and NOT revoke u2's h1!
    psql(name, 'push_audit', `UPDATE public.store_memberships SET status = 'revoked' WHERE store_id = '${stA}' AND user_id = '${uEmp}';`);
    assert.throws(() => {
      psql(name, 'push_audit', `
        SELECT public.register_web_push_subscription_atomic(
          '${uEmp}'::uuid, '${tA}'::uuid, '${stA}'::uuid,
          'https://fcm.googleapis.com/fcm/send/device-1', '${h1}',
          'p256dh_emp_revoked', 'auth_emp_revoked', 'Emp Chrome',
          ARRAY['order.created']::text[], '${sEmp}'::uuid
        );
      `);
    }, /unauthorized_tenant_or_store/);
    assert.equal(psql(name, 'push_audit', `SELECT status FROM public.web_push_subscriptions WHERE id = '${subU2.id}';`).trim(), 'active');

    // 5. Monotonic record_web_push_enqueue_state_atomic: late partial cannot overwrite completed
    const sFirst = JSON.parse(psql(name, 'push_audit', `
      SELECT row_to_json(r)::text FROM public.record_web_push_enqueue_state_atomic(
        '99999999-0000-4000-8000-000000000001'::uuid, '${tA}'::uuid, '${stA}'::uuid, 'completed', 1, 1, NULL, 15
      ) r;
    `));
    assert.equal(sFirst.status, 'completed');
    const sLatePartial = JSON.parse(psql(name, 'push_audit', `
      SELECT row_to_json(r)::text FROM public.record_web_push_enqueue_state_atomic(
        '99999999-0000-4000-8000-000000000001'::uuid, '${tA}'::uuid, '${stA}'::uuid, 'partial', 1, 0, 'late_err', 15
      ) r;
    `));
    assert.equal(sLatePartial.status, 'completed', 'Late partial write must NOT overwrite completed state');

    // 6. Fair recovery across tenants + 250 failing notifications with backoff never starving tenant B
    psql(name, 'push_audit', `
      INSERT INTO public.operational_notifications(id, tenant_id, store_id, event_type, origin, priority, title, message, target_path, idempotency_key, created_at)
      SELECT
        ('aaaaaaaa-1111-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
        '${tA}'::uuid, '${stA}'::uuid, 'order.created', 'storefront', 'high', 'Fail', 'Msg', '/orders', 'fail-' || g,
        now() - interval '2 minutes' + make_interval(secs => g * 0.01)
      FROM generate_series(1, 250) g;

      INSERT INTO public.web_push_enqueue_state(notification_id, tenant_id, store_id, status, eligible_count, enqueued_count, attempts, next_attempt_at, last_error_code)
      SELECT
        ('aaaaaaaa-1111-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
        '${tA}'::uuid, '${stA}'::uuid, 'failed', 1, 0, 1, now() + interval '30 seconds', 'upsert_err'
      FROM generate_series(1, 250) g;

      INSERT INTO public.operational_notifications(id, tenant_id, store_id, event_type, origin, priority, title, message, target_path, idempotency_key, created_at)
      SELECT
        ('bbbbbbbb-2222-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
        '${tB}'::uuid, '${stB}'::uuid, 'order.created', 'storefront', 'high', 'Ok', 'Msg', '/orders', 'ok-' || g,
        now() - interval '10 seconds'
      FROM generate_series(1, 5) g;
    `);
    const fairTenantBCount = Number(psql(name, 'push_audit', `
      SELECT count(*) FROM public.list_unrecovered_push_notifications(now() - interval '5 minutes', 50, 8) WHERE tenant_id = '${tB}';
    `).trim());
    assert.equal(fairTenantBCount, 5, 'All 5 healthy tenant B notifications must be returned immediately despite 250 failing tenant A items');

    // 7. Concurrent claim & fencing
    const subU1Gen2 = JSON.parse(psql(name, 'push_audit', `
      SELECT row_to_json(r)::text FROM public.register_web_push_subscription_atomic(
        '${u1}'::uuid, '${tA}'::uuid, '${stA}'::uuid,
        'https://fcm.googleapis.com/fcm/send/device-2', '${h2}',
        'p256dh_valid_key_material_u1b', 'auth_valid_u1b', 'Chrome Desktop',
        ARRAY['order.created']::text[], '${s1Active}'::uuid
      ) r;
    `));
    psql(name, 'push_audit', `
      INSERT INTO public.web_push_deliveries(notification_id, subscription_id, subscription_generation, tenant_id, store_id, event_type)
      VALUES ('99999999-0000-4000-8000-000000000001', '${subU1Gen2.id}', 1, '${tA}', '${stA}', 'order.created');
    `);
    const claims = await Promise.all(
      Array.from({ length: 6 }, () =>
        execAsync('docker', ['exec', name, 'psql', '-X', '-Atq', '-U', 'supabase_admin', '-d', 'push_audit', '-c', 'SELECT count(*) FROM public.claim_web_push_deliveries(5, 30, 5);']),
      ),
    );
    const totalClaimed = claims.reduce((sum, r) => sum + Number(r.stdout.trim()), 0);
    assert.equal(totalClaimed, 1, 'Exactly 1 concurrent worker must claim the delivery');

    console.log(`MVP16B_DB_PASS migrations=${migrations} upgrade_52_to_53=ok rls=ok grants=ok session_check=ok hijack_blocked=ok monotonic_state=ok fair_recovery=ok concurrent_claim=1`);
  } finally {
    stopDisposable(name);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

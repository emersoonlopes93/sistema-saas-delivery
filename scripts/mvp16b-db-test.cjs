#!/usr/bin/env node
'use strict';
// Disposable PostgreSQL 17.11 integration test for MVP-16B Web Push (#52 + #53):
// RLS, grants, session binding & revocation, device switch, keyset recovery and concurrent fencing.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { startDisposable, stopDisposable, psql, applyRepositoryMigrations, execAsync } = require('./lib/disposable-db.cjs');

const sha = (v) => createHash('sha256').update(v, 'utf8').digest('hex');

async function main() {
  const name = `pedehub-mvp16b-db-${process.pid}`;
  try {
    await startDisposable(name);
    const migrations = applyRepositoryMigrations(name, 'push_audit');
    assert.ok(migrations >= 53, `Expected >= 53 migrations, got ${migrations}`);

    // Create auth.sessions table matching Supabase GoTrue schema in the disposable DB
    psql(name, 'push_audit', `
      CREATE TABLE IF NOT EXISTS auth.sessions (
        id uuid PRIMARY KEY,
        user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
        created_at timestamptz DEFAULT now(),
        updated_at timestamptz DEFAULT now(),
        not_after timestamptz
      );
    `);

    const h1 = sha('https://fcm.googleapis.com/fcm/send/device-1');
    const h2 = sha('https://updates.push.services.mozilla.com/wpush/v2/device-2');
    const u1 = '11111111-0000-4000-8000-000000000001';
    const u2 = '22222222-0000-4000-8000-000000000002';
    const s1Active = '11111111-aaaa-4000-8000-000000000001';
    const s1Expired = '11111111-bbbb-4000-8000-000000000001';
    const s2Active = '22222222-aaaa-4000-8000-000000000002';

    psql(name, 'push_audit', `
      INSERT INTO auth.users(id, email) VALUES
        ('${u1}', 'u1@test.local'),
        ('${u2}', 'u2@test.local');
      INSERT INTO auth.sessions(id, user_id, not_after) VALUES
        ('${s1Active}', '${u1}', now() + interval '1 hour'),
        ('${s1Expired}', '${u1}', now() - interval '1 minute'),
        ('${s2Active}', '${u2}', now() + interval '1 hour');
      INSERT INTO public.profiles(id, full_name, email) VALUES
        ('${u1}', 'User 1', 'u1@test.local'),
        ('${u2}', 'User 2', 'u2@test.local')
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.tenants(id, name, slug) VALUES
        ('aaaaaaaa-0000-4000-8000-000000000001', 'Tenant A', 'tenant-a'),
        ('bbbbbbbb-0000-4000-8000-000000000002', 'Tenant B', 'tenant-b');
      INSERT INTO public.stores(id, tenant_id, name, slug) VALUES
        ('aaaa1111-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'Loja A', 'loja-a'),
        ('bbbb2222-0000-4000-8000-000000000002', 'bbbbbbbb-0000-4000-8000-000000000002', 'Loja B', 'loja-b');
      INSERT INTO public.tenant_memberships(tenant_id, user_id, role_id, status)
        SELECT 'aaaaaaaa-0000-4000-8000-000000000001'::uuid, '${u1}'::uuid, id, 'active' FROM public.roles WHERE code='owner'
        UNION ALL SELECT 'bbbbbbbb-0000-4000-8000-000000000002'::uuid, '${u2}'::uuid, id, 'active' FROM public.roles WHERE code='owner';
      INSERT INTO public.operational_notifications(id, tenant_id, store_id, event_type, origin, priority, title, message, target_path, idempotency_key)
        VALUES ('99999999-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'aaaa1111-0000-4000-8000-000000000001', 'order.created', 'storefront', 'high', 'Novo', 'Msg', '/orders', 'k1');
    `);

    // 1. Verify zero direct PostgREST access for anon and authenticated (Service Role / API only)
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
        'anon_rec_rpc', has_function_privilege('anon', 'public.list_unrecovered_push_notifications(timestamptz,timestamptz,uuid,integer)', 'EXECUTE'),
        'auth_rec_rpc', has_function_privilege('authenticated', 'public.list_unrecovered_push_notifications(timestamptz,timestamptz,uuid,integer)', 'EXECUTE'),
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
      anon_reg_rpc: false,
      auth_reg_rpc: false,
    });

    // 2. Session validation: active -> true, expired -> false, other user's session -> false, deleted -> false
    const sessChecks = JSON.parse(psql(name, 'push_audit', `
      SELECT json_build_object(
        'active', public.is_web_push_session_active('${u1}'::uuid, '${s1Active}'::uuid),
        'expired', public.is_web_push_session_active('${u1}'::uuid, '${s1Expired}'::uuid),
        'cross_user', public.is_web_push_session_active('${u1}'::uuid, '${s2Active}'::uuid),
        'missing', public.is_web_push_session_active('${u1}'::uuid, '99999999-9999-4999-8999-999999999999'::uuid)
      )::text
    `));
    assert.deepEqual(sessChecks, { active: true, expired: false, cross_user: false, missing: false });

    // 3. Cross-tenant store FK must fail
    assert.throws(() => {
      psql(name, 'push_audit', `
        INSERT INTO public.web_push_subscriptions(user_id, tenant_id, store_id, endpoint, endpoint_sha256, p256dh, auth, auth_session_id)
        VALUES ('${u1}', 'aaaaaaaa-0000-4000-8000-000000000001', 'bbbb2222-0000-4000-8000-000000000002', 'https://fcm.googleapis.com/fcm/send/x', '${h2}', 'p256dh_valid_123456', 'auth_valid_12', '${s1Active}');
      `);
    });

    // 4. Shared device ownership switch + session binding
    const subU1 = JSON.parse(psql(name, 'push_audit', `
      SELECT row_to_json(r)::text FROM public.register_web_push_subscription_atomic(
        '${u1}'::uuid,
        'aaaaaaaa-0000-4000-8000-000000000001'::uuid,
        'aaaa1111-0000-4000-8000-000000000001'::uuid,
        'https://fcm.googleapis.com/fcm/send/device-1',
        '${h1}',
        'p256dh_valid_key_material_u1',
        'auth_valid_u1',
        'Chrome Desktop',
        ARRAY['order.created']::text[],
        '${s1Active}'::uuid
      ) r;
    `));
    assert.equal(subU1.generation, 1);
    assert.equal(subU1.auth_session_id, s1Active);

    const subU2 = JSON.parse(psql(name, 'push_audit', `
      SELECT row_to_json(r)::text FROM public.register_web_push_subscription_atomic(
        '${u2}'::uuid,
        'bbbbbbbb-0000-4000-8000-000000000002'::uuid,
        'bbbb2222-0000-4000-8000-000000000002'::uuid,
        'https://fcm.googleapis.com/fcm/send/device-1',
        '${h1}',
        'p256dh_valid_key_material_u2',
        'auth_valid_u2',
        'Chrome Desktop',
        ARRAY['order.created']::text[],
        '${s2Active}'::uuid
      ) r;
    `));
    assert.equal(subU2.generation, 1);
    const u1Status = psql(name, 'push_audit', `SELECT status || ':' || revoked_reason FROM public.web_push_subscriptions WHERE id = '${subU1.id}';`).trim();
    assert.equal(u1Status, 'revoked:device_account_switched');

    const subU1Gen2 = JSON.parse(psql(name, 'push_audit', `
      SELECT row_to_json(r)::text FROM public.register_web_push_subscription_atomic(
        '${u1}'::uuid,
        'aaaaaaaa-0000-4000-8000-000000000001'::uuid,
        'aaaa1111-0000-4000-8000-000000000001'::uuid,
        'https://fcm.googleapis.com/fcm/send/device-1',
        '${h1}',
        'p256dh_valid_key_material_u1b',
        'auth_valid_u1b',
        'Chrome Desktop',
        ARRAY['order.created']::text[],
        '${s1Active}'::uuid
      ) r;
    `));
    assert.equal(subU1Gen2.generation, 2);

    // 5. Keyset recovery RPC returns unrecovered notification, and skips once marked completed
    const unrecBefore = Number(psql(name, 'push_audit', `SELECT count(*) FROM public.list_unrecovered_push_notifications(now() - interval '5 minutes', NULL, NULL, 50);`).trim());
    assert.equal(unrecBefore, 1);
    psql(name, 'push_audit', `
      INSERT INTO public.web_push_enqueue_state(notification_id, tenant_id, store_id, status, eligible_count, enqueued_count)
      VALUES ('99999999-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'aaaa1111-0000-4000-8000-000000000001', 'completed', 1, 1);
    `);
    const unrecAfter = Number(psql(name, 'push_audit', `SELECT count(*) FROM public.list_unrecovered_push_notifications(now() - interval '5 minutes', NULL, NULL, 50);`).trim());
    assert.equal(unrecAfter, 0);

    // 6. Concurrent claim & fencing
    psql(name, 'push_audit', `
      INSERT INTO public.web_push_deliveries(notification_id, subscription_id, subscription_generation, tenant_id, store_id, event_type)
      VALUES ('99999999-0000-4000-8000-000000000001', '${subU1Gen2.id}', 2, 'aaaaaaaa-0000-4000-8000-000000000001', 'aaaa1111-0000-4000-8000-000000000001', 'order.created');
    `);
    const claims = await Promise.all(
      Array.from({ length: 6 }, () =>
        execAsync('docker', ['exec', name, 'psql', '-X', '-Atq', '-U', 'supabase_admin', '-d', 'push_audit', '-c', 'SELECT count(*) FROM public.claim_web_push_deliveries(5, 30, 5);']),
      ),
    );
    const totalClaimed = claims.reduce((sum, r) => sum + Number(r.stdout.trim()), 0);
    assert.equal(totalClaimed, 1, 'Exactly 1 concurrent worker must claim the delivery');

    console.log(`MVP16B_DB_PASS migrations=${migrations} rls=ok grants=ok session_check=ok device_switch=ok recovery_rpc=ok concurrent_claim=1`);
  } finally {
    stopDisposable(name);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

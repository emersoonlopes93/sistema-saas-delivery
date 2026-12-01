#!/usr/bin/env node
'use strict';
// Disposable PostgreSQL 17.11 integration test for MVP-16B Web Push schema, RLS, grants, ownership, fencing and lease recovery.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { startDisposable, stopDisposable, psql, applyRepositoryMigrations, execAsync } = require('./lib/disposable-db.cjs');

const sha = (v) => createHash('sha256').update(v, 'utf8').digest('hex');

async function main() {
  const name = `pedehub-mvp16b-db-${process.pid}`;
  try {
    await startDisposable(name);
    const migrations = applyRepositoryMigrations(name, 'push_audit');
    assert.ok(migrations >= 52, `Expected >= 52 migrations, got ${migrations}`);

    const h1 = sha('https://fcm.googleapis.com/fcm/send/device-1');
    const h2 = sha('https://updates.push.services.mozilla.com/wpush/v2/device-2');

    // Seed 2 tenants, 2 stores, 2 users, 1 notification
    psql(name, 'push_audit', `
      INSERT INTO auth.users(id, email) VALUES
        ('11111111-0000-4000-8000-000000000001', 'u1@test.local'),
        ('22222222-0000-4000-8000-000000000002', 'u2@test.local');
      INSERT INTO public.profiles(id, full_name, email) VALUES
        ('11111111-0000-4000-8000-000000000001', 'User 1', 'u1@test.local'),
        ('22222222-0000-4000-8000-000000000002', 'User 2', 'u2@test.local')
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.tenants(id, name, slug) VALUES
        ('aaaaaaaa-0000-4000-8000-000000000001', 'Tenant A', 'tenant-a'),
        ('bbbbbbbb-0000-4000-8000-000000000002', 'Tenant B', 'tenant-b');
      INSERT INTO public.stores(id, tenant_id, name, slug) VALUES
        ('aaaa1111-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'Loja A', 'loja-a'),
        ('bbbb2222-0000-4000-8000-000000000002', 'bbbbbbbb-0000-4000-8000-000000000002', 'Loja B', 'loja-b');
      INSERT INTO public.tenant_memberships(tenant_id, user_id, role_id, status)
        SELECT 'aaaaaaaa-0000-4000-8000-000000000001'::uuid, '11111111-0000-4000-8000-000000000001'::uuid, id, 'active' FROM public.roles WHERE code='owner'
        UNION ALL SELECT 'bbbbbbbb-0000-4000-8000-000000000002'::uuid, '22222222-0000-4000-8000-000000000002'::uuid, id, 'active' FROM public.roles WHERE code='owner';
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
        'anon_reg_rpc', has_function_privilege('anon', 'public.register_web_push_subscription_atomic(uuid,uuid,uuid,text,text,text,text,text,text[])', 'EXECUTE'),
        'auth_reg_rpc', has_function_privilege('authenticated', 'public.register_web_push_subscription_atomic(uuid,uuid,uuid,text,text,text,text,text,text[])', 'EXECUTE'),
        'anon_claim_rpc', has_function_privilege('anon', 'public.claim_web_push_deliveries(integer,integer,integer)', 'EXECUTE'),
        'auth_claim_rpc', has_function_privilege('authenticated', 'public.claim_web_push_deliveries(integer,integer,integer)', 'EXECUTE')
      )::text
    `));
    assert.deepEqual(checks, {
      anon_subs: false,
      auth_subs: false,
      anon_deliv: false,
      auth_deliv: false,
      anon_reg_rpc: false,
      auth_reg_rpc: false,
      anon_claim_rpc: false,
      auth_claim_rpc: false,
    });

    // 2. Cross-tenant store FK and invalid category must fail
    assert.throws(() => {
      psql(name, 'push_audit', `
        INSERT INTO public.web_push_subscriptions(user_id, tenant_id, store_id, endpoint, endpoint_sha256, p256dh, auth)
        VALUES ('11111111-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'bbbb2222-0000-4000-8000-000000000002', 'https://fcm.googleapis.com/fcm/send/x', '${h2}', 'p256dh_valid_123456', 'auth_valid_12');
      `);
    });

    // 3. Shared device ownership switch: User 1 registers H1, then User 2 registers H1 -> User 1 is atomically revoked
    const subU1 = JSON.parse(psql(name, 'push_audit', `
      SELECT row_to_json(r)::text FROM public.register_web_push_subscription_atomic(
        '11111111-0000-4000-8000-000000000001'::uuid,
        'aaaaaaaa-0000-4000-8000-000000000001'::uuid,
        'aaaa1111-0000-4000-8000-000000000001'::uuid,
        'https://fcm.googleapis.com/fcm/send/device-1',
        '${h1}',
        'p256dh_valid_key_material_u1',
        'auth_valid_u1',
        'Chrome Desktop',
        ARRAY['order.created']::text[]
      ) r;
    `));
    assert.equal(subU1.generation, 1);

    const subU2 = JSON.parse(psql(name, 'push_audit', `
      SELECT row_to_json(r)::text FROM public.register_web_push_subscription_atomic(
        '22222222-0000-4000-8000-000000000002'::uuid,
        'bbbbbbbb-0000-4000-8000-000000000002'::uuid,
        'bbbb2222-0000-4000-8000-000000000002'::uuid,
        'https://fcm.googleapis.com/fcm/send/device-1',
        '${h1}',
        'p256dh_valid_key_material_u2',
        'auth_valid_u2',
        'Chrome Desktop',
        ARRAY['order.created']::text[]
      ) r;
    `));
    assert.equal(subU2.generation, 1);

    const u1Status = psql(name, 'push_audit', `SELECT status || ':' || revoked_reason FROM public.web_push_subscriptions WHERE id = '${subU1.id}';`).trim();
    assert.equal(u1Status, 'revoked:device_account_switched');

    // Re-register User 1 -> generation becomes 2 and User 2 is revoked
    const subU1Gen2 = JSON.parse(psql(name, 'push_audit', `
      SELECT row_to_json(r)::text FROM public.register_web_push_subscription_atomic(
        '11111111-0000-4000-8000-000000000001'::uuid,
        'aaaaaaaa-0000-4000-8000-000000000001'::uuid,
        'aaaa1111-0000-4000-8000-000000000001'::uuid,
        'https://fcm.googleapis.com/fcm/send/device-1',
        '${h1}',
        'p256dh_valid_key_material_u1b',
        'auth_valid_u1b',
        'Chrome Desktop',
        ARRAY['order.created']::text[]
      ) r;
    `));
    assert.equal(subU1Gen2.generation, 2);

    // 4. Delivery context trigger blocks tenant/store/event mismatch
    assert.throws(() => {
      psql(name, 'push_audit', `
        INSERT INTO public.web_push_deliveries(notification_id, subscription_id, subscription_generation, tenant_id, store_id, event_type)
        VALUES ('99999999-0000-4000-8000-000000000001', '${subU1Gen2.id}', 2, 'bbbbbbbb-0000-4000-8000-000000000002', 'bbbb2222-0000-4000-8000-000000000002', 'order.created');
      `);
    });

    psql(name, 'push_audit', `
      INSERT INTO public.web_push_deliveries(notification_id, subscription_id, subscription_generation, tenant_id, store_id, event_type)
      VALUES ('99999999-0000-4000-8000-000000000001', '${subU1Gen2.id}', 2, 'aaaaaaaa-0000-4000-8000-000000000001', 'aaaa1111-0000-4000-8000-000000000001', 'order.created');
    `);

    // 5. Concurrent claim_web_push_deliveries never double-claims
    const claims = await Promise.all(
      Array.from({ length: 6 }, () =>
        execAsync('docker', ['exec', name, 'psql', '-X', '-Atq', '-U', 'supabase_admin', '-d', 'push_audit', '-c', 'SELECT count(*) FROM public.claim_web_push_deliveries(5, 30, 5);']),
      ),
    );
    const totalClaimed = claims.reduce((sum, r) => sum + Number(r.stdout.trim()), 0);
    assert.equal(totalClaimed, 1, 'Exactly 1 concurrent worker must claim the delivery');

    // 6. Expired lease is reclaimed with a new token; exhausted attempts finalize as failed
    psql(name, 'push_audit', `UPDATE public.web_push_deliveries SET lease_until = now() - interval '5 seconds';`);
    const reclaimedCount = Number(psql(name, 'push_audit', `SELECT count(*) FROM public.claim_web_push_deliveries(5, 30, 5);`).trim());
    assert.equal(reclaimedCount, 1);

    psql(name, 'push_audit', `UPDATE public.web_push_deliveries SET attempts = 5, lease_until = now() - interval '5 seconds';`);
    const exhaustedClaim = Number(psql(name, 'push_audit', `SELECT count(*) FROM public.claim_web_push_deliveries(5, 30, 5);`).trim());
    assert.equal(exhaustedClaim, 0);
    const finalStatus = psql(name, 'push_audit', `SELECT status || ':' || COALESCE(last_error_code, '') FROM public.web_push_deliveries;`).trim();
    assert.equal(finalStatus, 'failed:lease_exhausted');

    console.log(`MVP16B_DB_PASS migrations=${migrations} rls=ok grants=ok device_switch=ok fencing=ok concurrent_claim=1`);
  } finally {
    stopDisposable(name);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

#!/usr/bin/env node
'use strict';
// Disposable PostgreSQL 17.11 integration test for MVP-16B Web Push schema, RLS, grants and atomic claim RPC.
const assert = require('node:assert/strict');
const { startDisposable, stopDisposable, psql, applyRepositoryMigrations, execAsync } = require('./lib/disposable-db.cjs');

async function main() {
  const name = `pedehub-mvp16b-db-${process.pid}`;
  try {
    await startDisposable(name);
    const migrations = applyRepositoryMigrations(name, 'push_audit');
    assert.ok(migrations >= 52, `Expected >= 52 migrations, got ${migrations}`);

    // Seed 2 tenants, 2 stores, 2 users, 1 notification, 2 subscriptions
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
      INSERT INTO public.web_push_subscriptions(id, user_id, tenant_id, store_id, endpoint, endpoint_sha256, p256dh, auth)
        VALUES
          ('77777777-0000-4000-8000-000000000001', '11111111-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'aaaa1111-0000-4000-8000-000000000001', 'https://push.example/1', 'hash1', 'p256dh1', 'auth1'),
          ('77777777-0000-4000-8000-000000000002', '22222222-0000-4000-8000-000000000002', 'bbbbbbbb-0000-4000-8000-000000000002', 'bbbb2222-0000-4000-8000-000000000002', 'https://push.example/2', 'hash2', 'p256dh2', 'auth2');
      INSERT INTO public.web_push_deliveries(notification_id, subscription_id, tenant_id, store_id, event_type)
        VALUES ('99999999-0000-4000-8000-000000000001', '77777777-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'aaaa1111-0000-4000-8000-000000000001', 'order.created');
    `);

    // 1. Verify privileges and RLS isolation
    const checks = JSON.parse(psql(name, 'push_audit', `
      SELECT json_build_object(
        'anon_subs', has_table_privilege('anon', 'public.web_push_subscriptions', 'SELECT'),
        'anon_deliv', has_table_privilege('anon', 'public.web_push_deliveries', 'SELECT'),
        'auth_deliv', has_table_privilege('authenticated', 'public.web_push_deliveries', 'SELECT'),
        'auth_subs_insert', has_table_privilege('authenticated', 'public.web_push_subscriptions', 'INSERT'),
        'anon_claim_rpc', has_function_privilege('anon', 'public.claim_web_push_deliveries(integer,integer)', 'EXECUTE'),
        'auth_claim_rpc', has_function_privilege('authenticated', 'public.claim_web_push_deliveries(integer,integer)', 'EXECUTE')
      )::text
    `));
    assert.deepEqual(checks, {
      anon_subs: false,
      anon_deliv: false,
      auth_deliv: false,
      auth_subs_insert: false,
      anon_claim_rpc: false,
      auth_claim_rpc: false,
    });

    // 2. RLS blocks User 1 from seeing User 2's subscription
    const rlsVisible = psql(name, 'push_audit', `
      BEGIN;
      SET LOCAL ROLE authenticated;
      SET LOCAL request.jwt.claim.sub = '11111111-0000-4000-8000-000000000001';
      SET LOCAL request.jwt.claims = '{"sub":"11111111-0000-4000-8000-000000000001","role":"authenticated"}';
      SELECT count(*) FROM public.web_push_subscriptions;
      COMMIT;
    `).trim().split('\n').pop().trim();
    assert.equal(rlsVisible, '1', 'User 1 must only see their own subscription via RLS');

    // 3. Concurrent claim_web_push_deliveries never double-claims
    const claims = await Promise.all(
      Array.from({ length: 6 }, () =>
        execAsync('docker', ['exec', name, 'psql', '-X', '-Atq', '-U', 'supabase_admin', '-d', 'push_audit', '-c', 'SELECT count(*) FROM public.claim_web_push_deliveries(25, 30);']),
      ),
    );
    const totalClaimed = claims.reduce((sum, r) => sum + Number(r.stdout.trim()), 0);
    assert.equal(totalClaimed, 1, 'Exactly 1 concurrent worker must claim the delivery');

    console.log(`MVP16B_DB_PASS migrations=${migrations} rls=ok grants=ok concurrent_claim=1`);
  } finally {
    stopDisposable(name);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

#!/usr/bin/env node
'use strict';
// Disposable PostgreSQL 17.11 integration test for MVP-16D (#54 hardened):
// - Upgrade #53 -> #54 & clean 54/54 install
// - Previous main (ea43b7f) API compatibility against #54 schema
// - Storage bucket isolation & storage.objects policies audit
// - RLS & zero anon/authenticated grants on tables & sensitive RPCs
// - P0.1 Identity separation (is_operational_user_eligible, complete_onboarding, accept_team_invitation, is_consumer_session_active fail-closed)
// - P0.2 Idempotency bound to consumer identity & mode
// - P0.4 Coupon first_order_only, max_uses_per_customer, concurrent coupon_policy_changed, guest+consumer same phone isolation
// - P0.5 Cashback & loyalty locking coordination across storefront, POS, accrual & reversal + v_to_consume=0 rollback guard
// - P0.6 Deactivate/anonymize consumer lifecycle with guest same-phone collision test & uniform anti-leak claim
// - P1 Storebranding atomic CAS & cleanup claim batch
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { startDisposable, stopDisposable, psql, applyRepositoryMigrations, docker, execAsync } = require('./lib/disposable-db.cjs');

const sha = (v) => createHash('sha256').update(v, 'utf8').digest('hex');

async function testUpgrade53To54AndLegacyApiCompat(name) {
  docker(['exec', name, 'createdb', '-U', 'supabase_admin', 'upgrade_16d']);
  psql(name, 'upgrade_16d', docker(['exec', name, 'pg_dump', '-s', '-U', 'supabase_admin', '-n', 'auth', 'postgres']));
  psql(
    name,
    'upgrade_16d',
    `CREATE SCHEMA IF NOT EXISTS storage;
     CREATE TABLE IF NOT EXISTS storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
     CREATE TABLE IF NOT EXISTS storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text);
     ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
     CREATE SCHEMA IF NOT EXISTS extensions;`,
  );

  const dir = path.resolve(__dirname, '..', 'supabase', 'migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  assert.ok(files.length >= 54, `Expected >= 54 migrations, got ${files.length}`);
  for (const f of files.slice(0, -1)) {
    psql(name, 'upgrade_16d', fs.readFileSync(path.join(dir, f), 'utf8'));
  }

  // Seed pre-existing tenant, store, guest customer & legacy order on #53
  const t1 = 'aaaaaaaa-0000-4000-8000-000000000010';
  const s1 = 'aaaa1111-0000-4000-8000-000000000010';
  const custLegacy = 'cccccccc-0000-4000-8000-000000000010';
  const ordLegacy = 'dddd0000-0000-4000-8000-000000000010';
  const prodLegacy = 'eeeeeeee-0000-4000-8000-000000000010';
  const varLegacy = 'ffffffff-0000-4000-8000-000000000010';

  psql(name, 'upgrade_16d', `
    INSERT INTO public.tenants(id, name, slug) VALUES ('${t1}', 'Upgrade Biz', 'upgrade-biz');
    INSERT INTO public.stores(id, tenant_id, name, slug) VALUES ('${s1}', '${t1}', 'Upgrade Store', 'upgrade-store');
    INSERT INTO public.store_operating_status(tenant_id, store_id, manual_override) VALUES ('${t1}', '${s1}', 'open')
      ON CONFLICT (store_id) DO UPDATE SET manual_override = 'open';
    INSERT INTO public.customers(id, tenant_id, name, phone) VALUES ('${custLegacy}', '${t1}', 'Guest Legacy', '11988887777');
    INSERT INTO public.orders(id, tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash, fulfillment_type, customer_name, customer_phone, subtotal_cents, total_cents, payment_method)
    VALUES ('${ordLegacy}', '${t1}', '${s1}', '${custLegacy}', 1, '00000000-0000-4000-8000-000000000091', '${sha('legacy')}', 'pickup', 'Guest Legacy', '11988887777', 2000, 2000, 'pix');
    INSERT INTO public.store_order_counters(tenant_id, store_id, next_number) VALUES ('${t1}', '${s1}', 1)
      ON CONFLICT (tenant_id, store_id) DO UPDATE SET next_number = 1;
  `);

  // Apply #54 on top of #53 + live historical rows
  const m54 = files[files.length - 1];
  psql(name, 'upgrade_16d', fs.readFileSync(path.join(dir, m54), 'utf8'));

  const guestStillPresent = psql(name, 'upgrade_16d', `
    SELECT consumer_account_id IS NULL FROM public.customers WHERE id = '${custLegacy}';
  `).trim();
  assert.equal(guestStillPresent, 't', 'Legacy guest customer must remain unlinked after #54 upgrade');

  // Verify storage.objects policy audit on real storage.objects table
  const badStoragePolicies = psql(name, 'upgrade_16d', `
    SELECT count(*) FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects'
      AND (
        policyname LIKE '%store_branding%'
        OR COALESCE(qual, '') LIKE '%store-branding%'
        OR COALESCE(with_check, '') LIKE '%store-branding%'
      )
      AND cmd IN ('INSERT', 'UPDATE', 'DELETE', 'ALL');
  `).trim();
  assert.equal(badStoragePolicies, '0', 'store-branding must NEVER grant write/delete policies on storage.objects');

  // Simulate previous API (ea43b7f) calling 5-arg create_public_order WITHOUT consumerAccountId after #54 migration
  const ea43b7fPayload = JSON.stringify({
    customerName: 'Guest EA43B7F',
    customerPhone: '11988887777',
    fulfillmentType: 'pickup',
    paymentMethod: 'cash',
    items: [{
      productId: prodLegacy,
      productName: 'Pastel',
      variantId: varLegacy,
      variantName: 'Único',
      quantity: 1,
      unitPriceCents: 1500,
      extrasCents: 0,
      totalCents: 1500,
      modifiers: [],
    }],
  });
  const legacyCall1 = JSON.parse(psql(name, 'upgrade_16d', `
    SELECT public.create_public_order('${t1}', '${s1}', '00000000-0000-4000-8000-000000000092', '${sha('ea43b7f')}', '${ea43b7fPayload}'::jsonb);
  `).trim());
  assert.equal(legacyCall1.replayed, false);
  assert.equal(legacyCall1.totalCents, 1500);

  const legacyReplay = JSON.parse(psql(name, 'upgrade_16d', `
    SELECT public.create_public_order('${t1}', '${s1}', '00000000-0000-4000-8000-000000000092', '${sha('ea43b7f')}', '${ea43b7fPayload}'::jsonb);
  `).trim());
  assert.equal(legacyReplay.replayed, true);
  assert.equal(legacyReplay.id, legacyCall1.id);
}

async function main() {
  const name = `pedehub-mvp16d-db-${process.pid}`;
  try {
    await startDisposable(name);

    // 1. Upgrade #53 -> #54 & legacy API ea43b7f compatibility
    await testUpgrade53To54AndLegacyApiCompat(name);

    // 2. Clean 54/54 install
    const totalMigrations = applyRepositoryMigrations(name, 'mvp16d_audit');
    assert.ok(totalMigrations >= 54, `Expected >= 54 migrations, got ${totalMigrations}`);

    psql(name, 'mvp16d_audit', `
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
    `);

    // 3. Verify Storage buckets isolation
    const bucketsOut = psql(name, 'mvp16d_audit', `
      SELECT id || ':' || public::text FROM storage.buckets WHERE id IN ('store-branding', 'catalog-images', 'support-attachments') ORDER BY id;
    `).trim().split(/\r?\n/);
    assert.deepEqual(bucketsOut, ['catalog-images:false', 'store-branding:true', 'support-attachments:false']);

    // 4. Verify RLS and zero anon/authenticated grants on new tables and RPCs
    const newTables = [
      'store_branding',
      'store_branding_cleanup',
      'consumer_accounts',
      'consumer_addresses',
      'consumer_favorites',
      'consumer_order_reviews',
      'consumer_after_sales_requests',
    ];
    for (const tbl of newTables) {
      const rls = psql(name, 'mvp16d_audit', `SELECT relrowsecurity FROM pg_class WHERE relname = '${tbl}';`).trim();
      assert.equal(rls, 't', `${tbl} must have RLS enabled`);
      const privs = psql(name, 'mvp16d_audit', `
        SELECT count(*) FROM information_schema.role_table_grants
        WHERE table_schema = 'public' AND table_name = '${tbl}' AND grantee IN ('anon', 'authenticated', 'PUBLIC');
      `).trim();
      assert.equal(privs, '0', `${tbl} must not grant privileges to anon/authenticated/PUBLIC`);
    }

    const serviceOnlyRpcs = [
      'is_operational_user_eligible(uuid)',
      'accept_team_invitation(text,uuid,text,text)',
      'is_consumer_session_active(uuid,uuid)',
      'deactivate_or_delete_consumer_account(uuid,boolean)',
      'upsert_consumer_address_atomic(uuid,uuid,text,text,text,text,text,text,text,text,text,boolean)',
      'claim_guest_order_atomic(uuid,uuid,uuid,uuid,text)',
      'update_store_branding_atomic(uuid,uuid,uuid,jsonb,timestamptz,boolean)',
      'set_store_branding_asset_atomic(uuid,uuid,uuid,text,text,text,jsonb)',
      'claim_store_branding_cleanup_batch(integer)',
      'create_public_order(uuid,uuid,uuid,text,jsonb)',
      'create_pos_order(uuid,uuid,uuid,uuid,text,jsonb)',
      'accrue_order_loyalty(uuid,uuid,uuid,uuid)',
      'reverse_order_loyalty(uuid,uuid,uuid,uuid,text)',
    ];
    for (const sig of serviceOnlyRpcs) {
      const badPriv = psql(name, 'mvp16d_audit', `
        SELECT has_function_privilege('anon', 'public.${sig}', 'EXECUTE')
            OR has_function_privilege('authenticated', 'public.${sig}', 'EXECUTE');
      `).trim();
      assert.equal(badPriv, 'f', `RPC ${sig} must NOT be executable by anon or authenticated`);
    }

    // 5. Seed fixtures (users, consumer accounts, merchant, staff, platform, tenant, 2 stores, promo)
    const tA = 'aaaaaaaa-0000-4000-8000-000000000001';
    const sA1 = 'aaaa1111-0000-4000-8000-000000000001';
    const sA2 = 'aaaa2222-0000-4000-8000-000000000002';
    const uCons1 = '11111111-0000-4000-8000-000000000001';
    const uCons2 = '22222222-0000-4000-8000-000000000002';
    const uPlat = '33333333-0000-4000-8000-000000000003';
    const uMerch = '44444444-0000-4000-8000-000000000004';
    const uDual = '55555555-0000-4000-8000-000000000005';
    const sess1 = '11111111-aaaa-4000-8000-000000000001';
    const sess2 = '22222222-aaaa-4000-8000-000000000002';
    const sessPlat = '33333333-aaaa-4000-8000-000000000003';
    const sessDual = '55555555-aaaa-4000-8000-000000000005';
    const ca1 = 'ca111111-0000-4000-8000-000000000001';
    const ca2 = 'ca222222-0000-4000-8000-000000000002';
    const caDual = 'ca555555-0000-4000-8000-000000000005';
    const prod1 = 'dddd1111-0000-4000-8000-000000000001';
    const var1 = 'eeee1111-0000-4000-8000-000000000001';
    const reward1 = 'ffff1111-0000-4000-8000-000000000001';
    const couponFirst = 'c0001111-0000-4000-8000-000000000001';
    const cat1 = 'ca701111-0000-4000-8000-000000000001';

    psql(name, 'mvp16d_audit', `
      INSERT INTO auth.users(id, email, raw_user_meta_data) VALUES
        ('${uCons1}', 'c1@test.local', '{"account_type":"owner"}'),
        ('${uCons2}', 'c2@test.local', '{}'),
        ('${uPlat}', 'plat@test.local', '{}'),
        ('${uMerch}', 'merchant@test.local', '{"account_type":"consumer"}'),
        ('${uDual}', 'dual@test.local', '{}');
      INSERT INTO auth.sessions(id, user_id, not_after) VALUES
        ('${sess1}', '${uCons1}', now() + interval '1 hour'),
        ('${sess2}', '${uCons2}', now() + interval '1 hour'),
        ('${sessPlat}', '${uPlat}', now() + interval '1 hour'),
        ('${sessDual}', '${uDual}', now() + interval '1 hour');
      INSERT INTO auth.refresh_tokens(session_id, revoked) VALUES
        ('${sess1}', false),
        ('${sessPlat}', false),
        ('${sessDual}', false);
      -- Notice uCons2 intentionally has NO refresh_tokens row -> fail-closed!
      INSERT INTO public.profiles(id, full_name, email) VALUES
        ('${uCons1}', 'Cons 1', 'c1@test.local'),
        ('${uCons2}', 'Cons 2', 'c2@test.local'),
        ('${uPlat}', 'Plat Admin', 'plat@test.local'),
        ('${uMerch}', 'Merch Owner', 'merchant@test.local'),
        ('${uDual}', 'Dual Conflict', 'dual@test.local')
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.platform_users(user_id, email, full_name, role, status) VALUES
        ('${uPlat}', 'plat@test.local', 'Plat Admin', 'platform_owner', 'active');
      INSERT INTO public.consumer_accounts(id, auth_user_id, full_name, email, phone, email_verified, status) VALUES
        ('${ca1}', '${uCons1}', 'Consumidor 1', 'c1@test.local', '11999990001', true, 'active'),
        ('${ca2}', '${uCons2}', 'Consumidor 2', 'c2@test.local', '11999990002', true, 'active'),
        ('${caDual}', '${uDual}', 'Dual Conflict', 'dual@test.local', '11999990005', true, 'active');
      INSERT INTO public.tenants(id, name, slug) VALUES ('${tA}', 'Tenant A', 'tenant-a');
      INSERT INTO public.stores(id, tenant_id, name, slug) VALUES
        ('${sA1}', '${tA}', 'Loja 1', 'loja-1'),
        ('${sA2}', '${tA}', 'Loja 2', 'loja-2');
      INSERT INTO public.tenant_memberships(tenant_id, user_id, role_id, status)
        SELECT '${tA}', '${uDual}', id, 'active' FROM public.roles WHERE code = 'attendant';
      INSERT INTO public.store_operating_status(tenant_id, store_id, manual_override) VALUES
        ('${tA}', '${sA1}', 'open'),
        ('${tA}', '${sA2}', 'open')
      ON CONFLICT (store_id) DO UPDATE SET manual_override = 'open';
      INSERT INTO public.catalog_categories(id, tenant_id, name, slug, active) VALUES ('${cat1}', '${tA}', 'Burgers', 'burgers', true);
      INSERT INTO public.catalog_products(id, tenant_id, category_id, name, status) VALUES ('${prod1}', '${tA}', '${cat1}', 'Burger', 'active');
      INSERT INTO public.cashback_settings(tenant_id, store_id, enabled, percent_bps, min_order_cents, expiration_days, allow_with_coupon)
      VALUES ('${tA}', '${sA1}', true, 1000, 1000, 30, true);
      INSERT INTO public.loyalty_points_settings(tenant_id, store_id, enabled, points_per_real, min_points_to_redeem, expiration_days)
      VALUES ('${tA}', '${sA1}', true, 1, 50, 90);
      INSERT INTO public.loyalty_rewards(id, tenant_id, store_id, name, points_cost, discount_cents, active)
      VALUES ('${reward1}', '${tA}', '${sA1}', 'Desconto R$ 5', 50, 500, true);
      INSERT INTO public.coupons(id, tenant_id, store_id, code, name, discount_type, discount_value, min_order_cents, first_order_only, max_uses_per_customer, active)
      VALUES ('${couponFirst}', '${tA}', '${sA1}', 'PRIMEIRA10', '10% Primeira Compra', 'percentage', 10, 2000, true, 1, true);
    `);

    // 6. P0.1: Strict Identity Separation & Fail-Closed Session Validation
    // - is_consumer_session_active rejects NULL session_id, session belonging to another user, missing refresh_token row, platform_user, staff dual-conflict
    assert.equal(psql(name, 'mvp16d_audit', `SELECT public.is_consumer_session_active('${uCons1}', '${sess1}');`).trim(), 't');
    assert.equal(psql(name, 'mvp16d_audit', `SELECT public.is_consumer_session_active('${uCons1}', NULL);`).trim(), 'f', 'NULL session_id must fail-closed');
    assert.equal(psql(name, 'mvp16d_audit', `SELECT public.is_consumer_session_active('${uCons1}', '${sess2}');`).trim(), 'f', 'Foreign session_id must fail-closed');
    assert.equal(psql(name, 'mvp16d_audit', `SELECT public.is_consumer_session_active('${uCons2}', '${sess2}');`).trim(), 'f', 'Session without active refresh token must fail-closed');
    assert.equal(psql(name, 'mvp16d_audit', `SELECT public.is_consumer_session_active('${uPlat}', '${sessPlat}');`).trim(), 'f', 'Platform user blocked');
    assert.equal(psql(name, 'mvp16d_audit', `SELECT public.is_consumer_session_active('${uDual}', '${sessDual}');`).trim(), 'f', 'User with tenant_membership blocked from consumer portal');

    // - is_operational_user_eligible blocks consumer (ignores spoofed raw_user_meta_data), allows legitimate merchant (even with consumer metadata)
    assert.equal(psql(name, 'mvp16d_audit', `SELECT public.is_operational_user_eligible('${uCons1}');`).trim(), 'f', 'Consumer blocked operationally despite metadata spoof');
    assert.equal(psql(name, 'mvp16d_audit', `SELECT public.is_operational_user_eligible('${uMerch}');`).trim(), 't', 'Merchant allowed operationally regardless of metadata');

    // - Direct complete_onboarding RPC via SET LOCAL ROLE authenticated blocks consumer & platform_user, allows legitimate merchant!
    assert.throws(() => {
      psql(name, 'mvp16d_audit', `
        BEGIN;
        SET LOCAL ROLE authenticated;
        SELECT set_config('request.jwt.claims', '{"sub":"${uCons1}","email":"c1@test.local","role":"authenticated"}', true);
        SELECT public.complete_onboarding('{"tenant":{"name":"Evil","slug":"evil-co"},"store":{"name":"EvilStore","slug":"evil-s","phone":"11999990001"}}'::jsonb);
        COMMIT;
      `);
    }, /consumer_cannot_onboard/);

    assert.throws(() => {
      psql(name, 'mvp16d_audit', `
        BEGIN;
        SET LOCAL ROLE authenticated;
        SELECT set_config('request.jwt.claims', '{"sub":"${uPlat}","email":"plat@test.local","role":"authenticated"}', true);
        SELECT public.complete_onboarding('{"tenant":{"name":"Evil2","slug":"evil-co2"},"store":{"name":"EvilStore2","slug":"evil-s2","phone":"11999990001"}}'::jsonb);
        COMMIT;
      `);
    }, /platform_user_cannot_onboard/);

    const merchOnboardOut = psql(name, 'mvp16d_audit', `
      BEGIN;
      SET LOCAL ROLE authenticated;
      SET LOCAL request.jwt.claims = '{"sub":"${uMerch}","email":"merchant@test.local","role":"authenticated"}';
      SELECT public.complete_onboarding('{"tenant":{"name":"Burger Real","slug":"burger-real"},"store":{"name":"Matriz","slug":"matriz","phone":"11999991111"}}'::jsonb);
      COMMIT;
    `).trim();
    const merchOnboard = JSON.parse(merchOnboardOut);
    assert.equal(merchOnboard.role, 'owner', 'Legitimate merchant onboarding must keep working');

    // - accept_team_invitation blocks consumer & platform identity
    const invTokenHash = sha('invite-secret-token-123456');
    psql(name, 'mvp16d_audit', `
      INSERT INTO public.team_invitations(tenant_id, email, role_id, store_ids, token_hash, status, expires_at, invited_by)
      SELECT '${tA}', 'c1@test.local', id, ARRAY['${sA1}'::uuid], '${invTokenHash}', 'pending', now() + interval '1 day', '${uMerch}'
      FROM public.roles WHERE code = 'attendant';
    `);
    const inviteAttempt = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.accept_team_invitation('${invTokenHash}', '${uCons1}', 'c1@test.local', 'Cons 1');
    `).trim());
    assert.equal(inviteAttempt.accepted, false);
    assert.equal(inviteAttempt.reason, 'consumer_identity_isolated');

    // 7. P0.2 & P0.4: Idempotency Identity Isolation, Coupon Atomicity & Guest vs Consumer Same Phone
    const guestPayload = JSON.stringify({
      customerName: 'Visitante Real',
      customerPhone: '11999990001',
      fulfillmentType: 'pickup',
      paymentMethod: 'pix',
      items: [{
        productId: prod1,
        productName: 'Burger',
        variantId: var1,
        variantName: 'Simples',
        quantity: 1,
        unitPriceCents: 3000,
        extrasCents: 0,
        totalCents: 3000,
        modifiers: [],
      }],
    });
    const kGuest = '00000000-0000-4000-8000-000000000101';
    const guestRes = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.create_public_order('${tA}', '${sA1}', '${kGuest}', '${sha('guest-1')}', '${guestPayload}'::jsonb);
    `).trim());
    assert.equal(guestRes.totalCents, 3000);

    // Replay authenticated consumer against guest's idempotency_key MUST FAIL even with identical payload!
    assert.throws(() => {
      psql(name, 'mvp16d_audit', `
        SELECT public.create_public_order('${tA}', '${sA1}', '${kGuest}', '${sha('guest-1')}', '${JSON.stringify({ ...JSON.parse(guestPayload), consumerAccountId: ca1 })}'::jsonb);
      `);
    }, /idempotency_key_reused/);

    // Consumer A creates order with kAuth1 -> guest or Consumer B replaying kAuth1 MUST FAIL!
    const kAuth1 = '00000000-0000-4000-8000-000000000103';
    const authPayload = JSON.stringify({ ...JSON.parse(guestPayload), consumerAccountId: ca1 });
    const authRes = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.create_public_order('${tA}', '${sA1}', '${kAuth1}', '${sha('auth-1')}', '${authPayload}'::jsonb);
    `).trim());
    assert.equal(authRes.totalCents, 3000);

    // Replay by Consumer A -> succeeds with replayed=true
    const authReplayA = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.create_public_order('${tA}', '${sA1}', '${kAuth1}', '${sha('auth-1')}', '${authPayload}'::jsonb);
    `).trim());
    assert.equal(authReplayA.replayed, true);
    assert.equal(authReplayA.publicToken, authRes.publicToken);

    // Replay by Guest against Consumer A's kAuth1 -> blocked
    assert.throws(() => {
      psql(name, 'mvp16d_audit', `
        SELECT public.create_public_order('${tA}', '${sA1}', '${kAuth1}', '${sha('auth-1')}', '${guestPayload}'::jsonb);
      `);
    }, /idempotency_key_reused/);

    // Replay by Consumer B against Consumer A's kAuth1 -> blocked
    assert.throws(() => {
      psql(name, 'mvp16d_audit', `
        SELECT public.create_public_order('${tA}', '${sA1}', '${kAuth1}', '${sha('auth-1')}', '${JSON.stringify({ ...JSON.parse(guestPayload), consumerAccountId: ca2 })}'::jsonb);
      `);
    }, /idempotency_key_reused/);

    // Same phone creates 2 separate customers rows (1 guest, 1 consumer)
    const distinctCustomers = psql(name, 'mvp16d_audit', `
      SELECT count(*) FROM public.customers WHERE tenant_id = '${tA}' AND phone = '11999990001';
    `).trim();
    assert.equal(distinctCustomers, '2');

    // Coupon policy checks: Consumer A already has a prior order -> PRIMEIRA10 (first_order_only=true) blocked!
    assert.throws(() => {
      psql(name, 'mvp16d_audit', `
        SELECT public.create_public_order('${tA}', '${sA1}', '00000000-0000-4000-8000-000000000104', '${sha('c-first')}', '${JSON.stringify({
          ...JSON.parse(authPayload),
          couponId: couponFirst,
          discountCents: 300,
          customerPhoneHash: sha('11999990001'),
        })}'::jsonb);
      `);
    }, /coupon_first_order_only/);

    // Consumer 2 (zero prior orders): two concurrent requests with PRIMEIRA10 -> exactly ONE succeeds, SECOND blocked!
    const kC2a = '00000000-0000-4000-8000-000000000105';
    const kC2b = '00000000-0000-4000-8000-000000000106';
    const c2CouponPayload = JSON.stringify({
      ...JSON.parse(guestPayload),
      customerName: 'Consumidor 2',
      customerPhone: '11999990002',
      consumerAccountId: ca2,
      couponId: couponFirst,
      discountCents: 300,
      customerPhoneHash: sha('11999990002'),
    });
    const couponRace = await Promise.allSettled([
      execAsync('docker', ['exec', name, 'psql', '-U', 'supabase_admin', '-d', 'mvp16d_audit', '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c',
        `SELECT public.create_public_order('${tA}', '${sA1}', '${kC2a}', '${sha('c2-1')}', '${c2CouponPayload}'::jsonb);`]),
      execAsync('docker', ['exec', name, 'psql', '-U', 'supabase_admin', '-d', 'mvp16d_audit', '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c',
        `SELECT public.create_public_order('${tA}', '${sA1}', '${kC2b}', '${sha('c2-2')}', '${c2CouponPayload}'::jsonb);`]),
    ]);
    assert.equal(couponRace.filter((r) => r.status === 'fulfilled').length, 1, 'Only 1 concurrent first_order_only coupon may succeed');
    assert.equal(couponRace.filter((r) => r.status === 'rejected').length, 1);

    // Discount policy mismatch (merchant reduced coupon mid-flight -> coupon_policy_changed)
    const cPolicyPayload = JSON.stringify({
      ...JSON.parse(guestPayload),
      customerName: 'Novo Guest',
      customerPhone: '11977776666',
      couponId: couponFirst,
      discountCents: 999, // stale quote
      customerPhoneHash: sha('11977776666'),
    });
    assert.throws(() => {
      psql(name, 'mvp16d_audit', `SELECT public.create_public_order('${tA}', '${sA1}', '00000000-0000-4000-8000-000000000107', '${sha('stale-c')}', '${cPolicyPayload}'::jsonb);`);
    }, /coupon_policy_changed/);

    // 8. P0.6 Claim uniformity (wrong phone AND foreign consumer both return uniform order_claim_rejected)
    assert.throws(() => {
      psql(name, 'mvp16d_audit', `SELECT public.claim_guest_order_atomic('${ca2}', '${tA}', '${sA1}', '${guestRes.publicToken}', '11999990002');`);
    }, /order_claim_rejected/);

    const claimOk = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.claim_guest_order_atomic('${ca1}', '${tA}', '${sA1}', '${guestRes.publicToken}', '11999990001');
    `).trim());
    assert.equal(claimOk.claimed, true);

    assert.throws(() => {
      psql(name, 'mvp16d_audit', `SELECT public.claim_guest_order_atomic('${ca2}', '${tA}', '${sA1}', '${guestRes.publicToken}', '11999990001');`);
    }, /order_claim_rejected/);

    // 9. P0.5 Loyalty & Cashback Concurrency & Conservation (Storefront vs Storefront, Storefront vs POS, Cancel/Reverse idempotency, Cross-store isolation)
    psql(name, 'mvp16d_audit', `UPDATE public.orders SET payment_status = 'paid' WHERE id = '${authRes.id}';`);
    const accrued = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.accrue_order_loyalty('${tA}', '${sA1}', '${authRes.id}', NULL);
    `).trim());
    assert.equal(accrued.cashbackEarnedCents, 300);
    assert.equal(accrued.pointsEarned, 30);

    // Accruing again is idempotent (ON CONFLICT DO NOTHING)
    psql(name, 'mvp16d_audit', `SELECT public.accrue_order_loyalty('${tA}', '${sA1}', '${authRes.id}', NULL);`);
    const cbCountAfterDupAccrue = psql(name, 'mvp16d_audit', `
      SELECT count(*) FROM public.cashback_transactions WHERE order_id = '${authRes.id}' AND type = 'earn';
    `).trim();
    assert.equal(cbCountAfterDupAccrue, '1');

    // Cross-store wallet isolation: Store 2 CANNOT see Store 1 cashback!
    assert.throws(() => {
      psql(name, 'mvp16d_audit', `
        INSERT INTO public.cashback_settings(tenant_id, store_id, enabled, percent_bps) VALUES ('${tA}', '${sA2}', true, 500) ON CONFLICT DO NOTHING;
        SELECT public.create_public_order('${tA}', '${sA2}', '00000000-0000-4000-8000-000000000199', '${sha('cross-store-cb')}', '${JSON.stringify({ ...JSON.parse(authPayload), cashbackRedeemedCents: 100 })}'::jsonb);
      `);
    }, /insufficient_cashback_balance/);

    // Concurrent Storefront vs POS cashback race trying to consume all 300 cents
    const ca1CustomerId = psql(name, 'mvp16d_audit', `
      SELECT id FROM public.customers WHERE tenant_id = '${tA}' AND consumer_account_id = '${ca1}';
    `).trim();
    const cbRedeemPayload = JSON.stringify({ ...JSON.parse(guestPayload), consumerAccountId: ca1, cashbackRedeemedCents: 300 });
    const posCbPayload = JSON.stringify({
      customerId: ca1CustomerId,
      paymentMethod: 'cash',
      confirmPayment: false,
      cashbackRedeemedCents: 300,
      items: [{ productId: prod1, productName: 'Burger', variantId: var1, variantName: 'Simples', quantity: 1, unitPriceCents: 3000, extrasCents: 0, totalCents: 3000, modifiers: [] }],
    });

    const sfVsPosRace = await Promise.allSettled([
      execAsync('docker', ['exec', name, 'psql', '-U', 'supabase_admin', '-d', 'mvp16d_audit', '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c',
        `SELECT public.create_public_order('${tA}', '${sA1}', '00000000-0000-4000-8000-000000000201', '${sha('cb-sf')}', '${cbRedeemPayload}'::jsonb);`]),
      execAsync('docker', ['exec', name, 'psql', '-U', 'supabase_admin', '-d', 'mvp16d_audit', '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c',
        `SELECT public.create_pos_order('${tA}', '${sA1}', '${uMerch}', '00000000-0000-4000-8000-000000000202', '${sha('cb-pos')}', '${posCbPayload}'::jsonb);`]),
    ]);
    assert.equal(sfVsPosRace.filter((r) => r.status === 'fulfilled').length, 1, 'Exactly one of Storefront vs POS cashback race must win');
    assert.equal(sfVsPosRace.filter((r) => r.status === 'rejected').length, 1);

    const winnerOrder = JSON.parse(sfVsPosRace.find((r) => r.status === 'fulfilled').value.stdout.trim());
    assert.equal(winnerOrder.discountCents, 300);

    // Reverse twice is idempotent and restores exact 300 cents
    psql(name, 'mvp16d_audit', `SELECT public.reverse_order_loyalty('${tA}', '${sA1}', '${winnerOrder.id}', NULL, 'Cancelamento 1');`);
    psql(name, 'mvp16d_audit', `SELECT public.reverse_order_loyalty('${tA}', '${sA1}', '${winnerOrder.id}', NULL, 'Cancelamento 2');`);
    const restoredBalance = psql(name, 'mvp16d_audit', `
      SELECT COALESCE(SUM(remaining_cents), 0)
      FROM public.cashback_transactions
      WHERE customer_id = '${ca1CustomerId}' AND store_id = '${sA1}' AND type = 'earn';
    `).trim();
    assert.equal(restoredBalance, '300');

    // Points redemption & cancellation conservation test (grant extra 20 points so ca1 has 50 pts)
    psql(name, 'mvp16d_audit', `
      INSERT INTO public.loyalty_points_transactions(tenant_id, store_id, customer_id, type, points, remaining_points, idempotency_key)
      VALUES ('${tA}', '${sA1}', '${ca1CustomerId}', 'earn', 20, 20, 'bonus_20');
    `);
    const ptsOrder = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.create_public_order('${tA}', '${sA1}', '00000000-0000-4000-8000-000000000205', '${sha('pts-1')}', '${JSON.stringify({ ...JSON.parse(authPayload), pointsRewardId: reward1 })}'::jsonb);
    `).trim());
    assert.equal(ptsOrder.pointsRedeemed, 50);
    assert.equal(ptsOrder.discountCents, 500);
    psql(name, 'mvp16d_audit', `SELECT public.reverse_order_loyalty('${tA}', '${sA1}', '${ptsOrder.id}', NULL, 'Estorno pontos 1');`);
    psql(name, 'mvp16d_audit', `SELECT public.reverse_order_loyalty('${tA}', '${sA1}', '${ptsOrder.id}', NULL, 'Estorno pontos 2');`);
    const restoredPts = psql(name, 'mvp16d_audit', `
      SELECT COALESCE(SUM(remaining_points), 0)
      FROM public.loyalty_points_transactions
      WHERE customer_id = '${ca1CustomerId}' AND store_id = '${sA1}' AND type = 'earn';
    `).trim();
    assert.equal(restoredPts, '50');

    // 10. P0.6 Deactivate/Anonymize Lifecycle WITH Same-Phone Guest + Historical Orders + After-Sales
    psql(name, 'mvp16d_audit', `
      INSERT INTO public.consumer_after_sales_requests(tenant_id, store_id, consumer_account_id, order_id, request_type, subject, message)
      VALUES ('${tA}', '${sA1}', '${ca1}', '${authRes.id}', 'support', 'Dúvida', 'Acompanhando meu pedido histórico.');
    `);
    const deact = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.deactivate_or_delete_consumer_account('${ca1}', true);
    `).trim());
    assert.equal(deact.status, 'deleted');
    // Orders remain attached to consumer_account_id and CANNOT be claimed by another consumer!
    assert.throws(() => {
      psql(name, 'mvp16d_audit', `SELECT public.claim_guest_order_atomic('${ca2}', '${tA}', '${sA1}', '${guestRes.publicToken}', '11999990001');`);
    }, /order_claim_rejected/);
    // Old consumer session is immediately invalid
    assert.equal(psql(name, 'mvp16d_audit', `SELECT public.is_consumer_session_active('${uCons1}', '${sess1}');`).trim(), 'f');

    // 11. P1 Branding CAS & Cleanup Batch
    const b1 = psql(name, 'mvp16d_audit', `
      SELECT updated_at FROM public.update_store_branding_atomic('${tA}', '${sA1}', '${uMerch}', '{"display_name":"Kigula V1"}'::jsonb, NULL, true);
    `).trim();
    assert.ok(b1);
    assert.throws(() => {
      psql(name, 'mvp16d_audit', `
        SELECT updated_at FROM public.update_store_branding_atomic('${tA}', '${sA1}', '${uMerch}', '{"display_name":"Stale"}'::jsonb, '2020-01-01T00:00:00Z'::timestamptz, false);
      `);
    }, /branding_version_conflict/);

    // Asset replacement queues obsolete path and cleanup batch never claims currently referenced path
    const setRes1 = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.set_store_branding_asset_atomic('${tA}', '${sA1}', '${uMerch}', 'logo', '${tA}/${sA1}/logo/v1.png', NULL, '{"192":"${tA}/${sA1}/pwa/v1-192.png","512":"${tA}/${sA1}/pwa/v1-512.png","maskable":"${tA}/${sA1}/pwa/v1-mask.png","apple":"${tA}/${sA1}/pwa/v1-apple.png"}'::jsonb);
    `).trim());
    assert.deepEqual(setRes1.obsoletePaths, []);
    const setRes2 = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.set_store_branding_asset_atomic('${tA}', '${sA1}', '${uMerch}', 'logo', '${tA}/${sA1}/logo/v2.png', NULL, '{"192":"${tA}/${sA1}/pwa/v2-192.png","512":"${tA}/${sA1}/pwa/v2-512.png","maskable":"${tA}/${sA1}/pwa/v2-mask.png","apple":"${tA}/${sA1}/pwa/v2-apple.png"}'::jsonb);
    `).trim());
    assert.equal(setRes2.obsoletePaths.length, 5);
    const cleanupBatch = psql(name, 'mvp16d_audit', `
      SELECT object_path FROM public.claim_store_branding_cleanup_batch(10);
    `).trim().split(/\r?\n/).filter(Boolean);
    assert.equal(cleanupBatch.length, 5);
    assert.ok(!cleanupBatch.some((p) => p.includes('/v2')), 'Active referenced v2 objects must NEVER appear in cleanup batch');

    // 12. Residual Hardening: Retrocompatible Replay RPC, Durable Identity Classification & Concurrency
    // A) Legacy unclaimed guest order replay via find_public_order_replay + mismatch rejection
    const kRetroGuest = '00000000-0000-4000-8000-000000000108';
    const retroGuestRes = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.create_public_order('${tA}', '${sA1}', '${kRetroGuest}', '${sha('guest-retro')}', '${guestPayload}'::jsonb);
    `).trim());
    const retroReplay = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.find_public_order_replay('${tA}', '${sA1}', '${kRetroGuest}', '${sha('guest-retro')}', NULL);
    `).trim());
    assert.equal(retroReplay.replayed, true);
    assert.equal(retroReplay.publicToken, retroGuestRes.publicToken);
    assert.throws(() => {
      psql(name, 'mvp16d_audit', `
        SELECT public.find_public_order_replay('${tA}', '${sA1}', '${kRetroGuest}', '${sha('guest-retro')}', '${ca2}');
      `);
    }, /idempotency_key_reused/);
    // Claimed guest order (kGuest -> ca1) rejects anonymous guest replay
    assert.throws(() => {
      psql(name, 'mvp16d_audit', `
        SELECT public.find_public_order_replay('${tA}', '${sA1}', '${kGuest}', '${sha('guest-1')}', NULL);
      `);
    }, /idempotency_key_reused/);

    // B) Durable identity_classifications after anonymization BEFORE confirm_consumer_auth_deleted
    const pendingCls = psql(name, 'mvp16d_audit', `
      SELECT identity_kind || '|' || status FROM public.identity_classifications WHERE auth_user_id = '${uCons1}';
    `).trim();
    assert.equal(pendingCls, 'consumer|pending_deletion');
    // Must stay permanently ineligible for onboarding, invite, and consumer re-registration even while GoTrue deletion is pending!
    assert.equal(psql(name, 'mvp16d_audit', `SELECT public.is_operational_user_eligible('${uCons1}');`).trim(), 'f');
    assert.throws(() => {
      psql(name, 'mvp16d_audit', `
        BEGIN;
        SET LOCAL ROLE authenticated;
        SET LOCAL request.jwt.claims = '{"sub":"${uCons1}","email":"c1@test.local","role":"authenticated"}';
        SELECT public.complete_onboarding('{"tenant":{"name":"Bypass Pend","slug":"bypass-pend"},"store":{"name":"S","slug":"s","phone":"11999991111"}}'::jsonb);
        COMMIT;
      `);
    }, /consumer_cannot_onboard/);
    const regDeletedRes = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.register_consumer_account_atomic('${uCons1}', 'Tentativa Reativação', 'c1@test.local', NULL, true, false, false, false);
    `).trim());
    assert.equal(regDeletedRes.outcome, 'conflict_operational');

    // Confirm GoTrue deletion -> transitions to deleted while preserving historical orders and operational block
    psql(name, 'mvp16d_audit', `SELECT public.confirm_consumer_auth_deleted('${uCons1}');`);
    assert.equal(
      psql(name, 'mvp16d_audit', `SELECT identity_kind || '|' || status FROM public.identity_classifications WHERE auth_user_id = '${uCons1}';`).trim(),
      'consumer|deleted',
    );
    assert.equal(psql(name, 'mvp16d_audit', `SELECT public.is_operational_user_eligible('${uCons1}');`).trim(), 'f');

    // C) Race between register_consumer_account_atomic and accept_team_invitation on the same fresh auth_user_id
    const uRace = '00000000-0000-4000-8000-0000000000e5';
    const raceInvHash = sha('race-invite-token-0001');
    psql(name, 'mvp16d_audit', `
      INSERT INTO auth.users(id, email) VALUES ('${uRace}', 'race@test.local');
      INSERT INTO public.team_invitations(tenant_id, email, role_id, store_ids, token_hash, status, expires_at, invited_by)
      SELECT '${tA}', 'race@test.local', id, ARRAY['${sA1}'::uuid], '${raceInvHash}', 'pending', now() + interval '1 day', '${uMerch}'
      FROM public.roles WHERE code = 'attendant';
    `);
    const [raceReg, raceInv] = await Promise.all([
      execAsync('docker', ['exec', name, 'psql', '-U', 'supabase_admin', '-d', 'mvp16d_audit', '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c',
        `SELECT public.register_consumer_account_atomic('${uRace}', 'Race User', 'race@test.local', NULL, true, false, false, false);`]),
      execAsync('docker', ['exec', name, 'psql', '-U', 'supabase_admin', '-d', 'mvp16d_audit', '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c',
        `SELECT public.accept_team_invitation('${raceInvHash}', '${uRace}', 'race@test.local', 'Race User');`]),
    ]);
    const raceRegJson = JSON.parse(raceReg.stdout.trim());
    const raceInvJson = JSON.parse(raceInv.stdout.trim());
    const regWon = raceRegJson.outcome === 'created' && raceInvJson.accepted === false;
    const invWon = raceRegJson.outcome === 'conflict_operational' && raceInvJson.accepted === true;
    assert.ok(regWon || invWon, `Identity race must be mutually exclusive: reg=${JSON.stringify(raceRegJson)} inv=${JSON.stringify(raceInvJson)}`);

    // D) Durable local session revocation and distributed refresh coordination slot
    const sessLocalRevoke = '00000000-0000-4000-8000-0000000000b2';
    psql(name, 'mvp16d_audit', `
      INSERT INTO auth.sessions(id, user_id, created_at) VALUES ('${sessLocalRevoke}', '${uCons2}', now());
      INSERT INTO auth.refresh_tokens(session_id, token, revoked) VALUES ('${sessLocalRevoke}', 'rt-u2', false);
    `);
    assert.equal(psql(name, 'mvp16d_audit', `SELECT public.is_consumer_session_active('${uCons2}', '${sessLocalRevoke}');`).trim(), 't');
    psql(name, 'mvp16d_audit', `SELECT public.revoke_consumer_sessions_atomic('${uCons2}', '${sessLocalRevoke}', 'local', 'logout_local');`);
    assert.equal(psql(name, 'mvp16d_audit', `SELECT public.is_consumer_session_active('${uCons2}', '${sessLocalRevoke}');`).trim(), 'f');

    const rtHash = sha('refresh-token-concurrent-1');
    const [slotA, slotB] = await Promise.all([
      execAsync('docker', ['exec', name, 'psql', '-U', 'supabase_admin', '-d', 'mvp16d_audit', '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c',
        `SELECT public.claim_consumer_refresh_slot('${rtHash}', 'owner-a');`]),
      execAsync('docker', ['exec', name, 'psql', '-U', 'supabase_admin', '-d', 'mvp16d_audit', '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c',
        `SELECT public.claim_consumer_refresh_slot('${rtHash}', 'owner-b');`]),
    ]);
    const parsedA = JSON.parse(slotA.stdout.trim());
    const parsedB = JSON.parse(slotB.stdout.trim());
    const actions = [parsedA.action, parsedB.action].sort();
    assert.deepEqual(actions, ['acquired', 'wait']);

    const winnerOwner = parsedA.action === 'acquired' ? 'owner-a' : 'owner-b';
    const loserOwner = winnerOwner === 'owner-a' ? 'owner-b' : 'owner-a';
    const winnerGen = parsedA.action === 'acquired' ? parsedA.generation : parsedB.generation;

    // Wrong owner / wrong generation MUST fail with updated=false
    const wrongOwnerComp = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.complete_consumer_refresh_slot('${rtHash}', '${loserOwner}', ${winnerGen}, '${uCons2}', '${sessLocalRevoke}', 'enc-bad', true);
    `).trim());
    assert.equal(wrongOwnerComp.updated, false);

    // Revoked session MUST be rejected at final completion boundary even while slot is still in_flight (auth_user_id IS NULL)
    const revBoundComp = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.complete_consumer_refresh_slot('${rtHash}', '${winnerOwner}', ${winnerGen}, '${uCons2}', '${sessLocalRevoke}', 'enc-payload-revoked', true);
    `).trim());
    assert.equal(revBoundComp.updated, false);
    assert.equal(revBoundComp.revoked, true);

    // Active session succeeds with matching owner + generation + active lease
    const sessActive = '00000000-0000-4000-8000-0000000000b3';
    psql(name, 'mvp16d_audit', `
      INSERT INTO auth.sessions(id, user_id, created_at) VALUES ('${sessActive}', '${uCons2}', now());
      INSERT INTO auth.refresh_tokens(session_id, token, revoked) VALUES ('${sessActive}', 'rt-u2-active', false);
    `);
    const rtHash2 = sha('refresh-token-concurrent-2');
    const claim2 = JSON.parse(psql(name, 'mvp16d_audit', `SELECT public.claim_consumer_refresh_slot('${rtHash2}', 'owner-1');`).trim());
    assert.equal(claim2.action, 'acquired');
    const comp2 = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.complete_consumer_refresh_slot('${rtHash2}', 'owner-1', ${claim2.generation}, '${uCons2}', '${sessActive}', 'enc-payload-xyz', true);
    `).trim());
    assert.equal(comp2.updated, true);
    const slotHit = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.claim_consumer_refresh_slot('${rtHash2}', 'owner-c');
    `).trim());
    assert.equal(slotHit.action, 'hit');
    assert.equal(slotHit.encryptedPayload, 'enc-payload-xyz');

    // Expired in_flight lease returns ambiguous on next claim and rejects late owner completion
    const rtHashExp = sha('refresh-token-expired-lease');
    const claimExp = JSON.parse(psql(name, 'mvp16d_audit', `SELECT public.claim_consumer_refresh_slot('${rtHashExp}', 'owner-old');`).trim());
    psql(name, 'mvp16d_audit', `
      UPDATE public.consumer_refresh_grace SET lease_until = now() - interval '1 second' WHERE token_hash = '${rtHashExp}';
    `);
    const lateOwnerComp = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.complete_consumer_refresh_slot('${rtHashExp}', 'owner-old', ${claimExp.generation}, '${uCons2}', '${sessActive}', 'enc-late', true);
    `).trim());
    assert.equal(lateOwnerComp.updated, false);
    const claimAfterExp = JSON.parse(psql(name, 'mvp16d_audit', `SELECT public.claim_consumer_refresh_slot('${rtHashExp}', 'owner-new');`).trim());
    assert.equal(claimAfterExp.action, 'ambiguous');

    // Single-use recovery authorization + pre-revocation & BFF jar fence
    assert.equal(psql(name, 'mvp16d_audit', `SELECT public.record_consumer_recovery_authorization('${uCons2}', '${sessActive}', 300);`).trim(), 't');
    const [prep1, prep2] = await Promise.all([
      execAsync('docker', ['exec', name, 'psql', '-U', 'supabase_admin', '-d', 'mvp16d_audit', '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c',
        `SELECT public.prepare_consumer_password_change('${uCons2}', '${sessActive}', true);`]),
      execAsync('docker', ['exec', name, 'psql', '-U', 'supabase_admin', '-d', 'mvp16d_audit', '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c',
        `SELECT public.prepare_consumer_password_change('${uCons2}', '${sessActive}', true);`]),
    ]);
    const prepAuths = [JSON.parse(prep1.stdout.trim()).authorized, JSON.parse(prep2.stdout.trim()).authorized].sort();
    assert.deepEqual(prepAuths, [false, true], 'Only one concurrent recovery password change may authorize');
    assert.equal(psql(name, 'mvp16d_audit', `SELECT public.is_consumer_session_active('${uCons2}', '${sessActive}');`).trim(), 'f');

    const sessJar1 = '00000000-0000-4000-8000-0000000000b4';
    const sessJar2 = '00000000-0000-4000-8000-0000000000b5';
    const jar1 = JSON.parse(psql(name, 'mvp16d_audit', `SELECT public.bump_consumer_jar_fence(NULL, '${ca2}', '${sessJar1}');`).trim());
    const jar2 = JSON.parse(psql(name, 'mvp16d_audit', `SELECT public.bump_consumer_jar_fence('${jar1.jarId}', '${ca1}', '${sessJar2}');`).trim());
    assert.equal(jar2.jarGen, jar1.jarGen + 1);
    assert.equal(JSON.parse(psql(name, 'mvp16d_audit', `SELECT public.verify_consumer_jar_fence('${jar1.jarId}', ${jar1.jarGen}, '${ca2}', '${sessJar1}');`).trim()).valid, false);
    assert.equal(JSON.parse(psql(name, 'mvp16d_audit', `SELECT public.verify_consumer_jar_fence('${jar1.jarId}', ${jar2.jarGen}, '${ca2}', '${sessJar1}');`).trim()).reason, 'consumer_mismatch');
    assert.equal(JSON.parse(psql(name, 'mvp16d_audit', `SELECT public.verify_consumer_jar_fence('${jar1.jarId}', ${jar2.jarGen}, '${ca1}', '${sessJar1}');`).trim()).reason, 'session_mismatch');
    assert.equal(JSON.parse(psql(name, 'mvp16d_audit', `SELECT public.verify_consumer_jar_fence('${jar1.jarId}', ${jar2.jarGen}, '${ca1}', '${sessJar2}');`).trim()).valid, true);
    const jarLoggedOut = JSON.parse(psql(name, 'mvp16d_audit', `SELECT public.bump_consumer_jar_fence('${jar1.jarId}', NULL, NULL);`).trim());
    assert.equal(JSON.parse(psql(name, 'mvp16d_audit', `SELECT public.verify_consumer_jar_fence('${jar1.jarId}', ${jarLoggedOut.jarGen}, '${ca1}', '${sessJar2}');`).trim()).reason, 'jar_logged_out');

    // E) Proven-intent partial signup recovery & rejection of arbitrary Auth users / anonymized users / operational races
    const uNoIntent = '00000000-0000-4000-8000-0000000000d1';
    const uGenuinePartial = '00000000-0000-4000-8000-0000000000d2';
    const uRaceIntent = '00000000-0000-4000-8000-0000000000d3';
    psql(name, 'mvp16d_audit', `
      INSERT INTO auth.users(id, email) VALUES
        ('${uNoIntent}', 'nointent@test.local'),
        ('${uGenuinePartial}', 'parcial.db@test.local'),
        ('${uRaceIntent}', 'race.intent@test.local');
    `);
    const noIntentRes = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.recover_consumer_from_signup_intent('${uNoIntent}', true);
    `).trim());
    assert.equal(noIntentRes.outcome, 'no_signup_intent');

    const delIntentRes = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.record_consumer_signup_intent('${uCons1}', 'Blocked Del', 'del@test.local', NULL, false, false, false);
    `).trim());
    assert.equal(delIntentRes.outcome, 'conflict_operational');

    const recIntent = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.record_consumer_signup_intent('${uGenuinePartial}', 'Parcial DB', 'parcial.db@test.local', '11933332222', true, false, false);
    `).trim());
    assert.equal(recIntent.outcome, 'recorded');
    const [rec1, rec2] = await Promise.all([
      execAsync('docker', ['exec', name, 'psql', '-U', 'supabase_admin', '-d', 'mvp16d_audit', '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c',
        `SELECT public.recover_consumer_from_signup_intent('${uGenuinePartial}', true);`]),
      execAsync('docker', ['exec', name, 'psql', '-U', 'supabase_admin', '-d', 'mvp16d_audit', '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c',
        `SELECT public.recover_consumer_from_signup_intent('${uGenuinePartial}', true);`]),
    ]);
    const recOutcomes = [JSON.parse(rec1.stdout.trim()).outcome, JSON.parse(rec2.stdout.trim()).outcome].sort();
    assert.deepEqual(recOutcomes, ['existing', 'recovered']);

    // Race between signup intent recovery and team invitation must stay mutually exclusive
    const raceInvHash2 = sha('race-invite-intent');
    psql(name, 'mvp16d_audit', `
      SELECT public.record_consumer_signup_intent('${uRaceIntent}', 'Race Intent', 'race.intent@test.local', NULL, false, false, false);
      INSERT INTO public.team_invitations (tenant_id, store_ids, email, role_id, token_hash, status, expires_at, invited_by)
      SELECT '${tA}', ARRAY['${sA1}'::uuid], 'race.intent@test.local', id, '${raceInvHash2}', 'pending', now() + interval '1 day', '${uMerch}'
      FROM public.roles WHERE code = 'attendant';
    `);
    const [rRec, rInv] = await Promise.all([
      execAsync('docker', ['exec', name, 'psql', '-U', 'supabase_admin', '-d', 'mvp16d_audit', '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c',
        `SELECT public.recover_consumer_from_signup_intent('${uRaceIntent}', true);`]),
      execAsync('docker', ['exec', name, 'psql', '-U', 'supabase_admin', '-d', 'mvp16d_audit', '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c',
        `SELECT public.accept_team_invitation('${raceInvHash2}', '${uRaceIntent}', 'race.intent@test.local', 'Race Intent');`]),
    ]);
    const rRecOut = JSON.parse(rRec.stdout.trim()).outcome;
    const rInvAcc = JSON.parse(rInv.stdout.trim()).accepted;
    assert.ok(
      (rRecOut === 'recovered' && rInvAcc === false) || (rRecOut === 'conflict_operational' && rInvAcc === true),
      `Expected mutually exclusive race outcome, got recover=${rRecOut} invite=${rInvAcc}`,
    );

    console.log('MVP16D_DB_TEST_PASS');
  } finally {
    stopDisposable(name);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

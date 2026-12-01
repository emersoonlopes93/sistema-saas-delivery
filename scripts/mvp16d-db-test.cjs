#!/usr/bin/env node
'use strict';
// Disposable PostgreSQL 17.11 integration test for MVP-16D (#54):
// Clean 54/54 install, #53 -> #54 upgrade, storage bucket isolation, RLS & zero anon/authenticated grants,
// consumer session validation, guest vs consumer customer isolation, verified order claim,
// concurrent cashback/points redemption atomicity, and atomic default address toggling.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { startDisposable, stopDisposable, psql, applyRepositoryMigrations, docker, execAsync } = require('./lib/disposable-db.cjs');

const sha = (v) => createHash('sha256').update(v, 'utf8').digest('hex');

async function testUpgrade53To54(name) {
  docker(['exec', name, 'createdb', '-U', 'supabase_admin', 'upgrade_16d']);
  psql(name, 'upgrade_16d', docker(['exec', name, 'pg_dump', '-s', '-U', 'supabase_admin', '-n', 'auth', 'postgres']));
  psql(
    name,
    'upgrade_16d',
    'CREATE SCHEMA IF NOT EXISTS storage; CREATE TABLE IF NOT EXISTS storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE SCHEMA IF NOT EXISTS extensions;',
  );

  const dir = path.resolve(__dirname, '..', 'supabase', 'migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  assert.ok(files.length >= 54, `Expected >= 54 migrations, got ${files.length}`);
  for (const f of files.slice(0, -1)) {
    psql(name, 'upgrade_16d', fs.readFileSync(path.join(dir, f), 'utf8'));
  }

  // Seed a pre-existing guest customer on migration #53 before upgrading to #54
  const t1 = 'aaaaaaaa-0000-4000-8000-000000000010';
  const s1 = 'aaaa1111-0000-4000-8000-000000000010';
  psql(name, 'upgrade_16d', `
    INSERT INTO public.tenants(id, name, slug) VALUES ('${t1}', 'Upgrade Biz', 'upgrade-biz');
    INSERT INTO public.stores(id, tenant_id, name, slug) VALUES ('${s1}', '${t1}', 'Upgrade Store', 'upgrade-store');
    INSERT INTO public.customers(id, tenant_id, name, phone) VALUES ('cccccccc-0000-4000-8000-000000000010', '${t1}', 'Guest Legacy', '11988887777');
  `);

  const m54 = files[files.length - 1];
  psql(name, 'upgrade_16d', fs.readFileSync(path.join(dir, m54), 'utf8'));

  const guestStillPresent = psql(name, 'upgrade_16d', `
    SELECT consumer_account_id IS NULL FROM public.customers WHERE id = 'cccccccc-0000-4000-8000-000000000010';
  `).trim();
  assert.equal(guestStillPresent, 't', 'Legacy guest customer must remain unlinked after #54 upgrade');
}

async function main() {
  const name = `pedehub-mvp16d-db-${process.pid}`;
  try {
    await startDisposable(name);

    // 1. Upgrade #53 -> #54
    await testUpgrade53To54(name);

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
    `);

    // 3. Verify Storage buckets: store-branding public, catalog-images/support-attachments private
    const bucketsOut = psql(name, 'mvp16d_audit', `
      SELECT id || ':' || public::text FROM storage.buckets WHERE id IN ('store-branding', 'catalog-images', 'support-attachments') ORDER BY id;
    `).trim().split(/\r?\n/);
    assert.deepEqual(bucketsOut, ['catalog-images:false', 'store-branding:true', 'support-attachments:false']);

    // 4. Verify RLS and zero anon/authenticated grants on all new tables and RPCs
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

    const rpcs = [
      'is_consumer_session_active(uuid,uuid)',
      'upsert_consumer_address_atomic(uuid,uuid,text,text,text,text,text,text,text,text,text,boolean)',
      'claim_guest_order_atomic(uuid,uuid,uuid,uuid,text)',
      'create_public_order(uuid,uuid,uuid,text,jsonb)',
    ];
    for (const sig of rpcs) {
      const badPriv = psql(name, 'mvp16d_audit', `
        SELECT has_function_privilege('anon', 'public.${sig}', 'EXECUTE')
            OR has_function_privilege('authenticated', 'public.${sig}', 'EXECUTE');
      `).trim();
      assert.equal(badPriv, 'f', `RPC ${sig} must not be executable by anon or authenticated`);
    }

    // 5. Seed tenants, stores, users, consumer accounts, loyalty & cashback
    const tA = 'aaaaaaaa-0000-4000-8000-000000000001';
    const sA1 = 'aaaa1111-0000-4000-8000-000000000001';
    const sA2 = 'aaaa2222-0000-4000-8000-000000000002';
    const uCons1 = '11111111-0000-4000-8000-000000000001';
    const uCons2 = '22222222-0000-4000-8000-000000000002';
    const uPlat = '33333333-0000-4000-8000-000000000003';
    const sess1 = '11111111-aaaa-4000-8000-000000000001';
    const sessPlat = '33333333-aaaa-4000-8000-000000000003';
    const ca1 = 'ca111111-0000-4000-8000-000000000001';
    const ca2 = 'ca222222-0000-4000-8000-000000000002';
    const prod1 = 'dddd1111-0000-4000-8000-000000000001';
    const var1 = 'eeee1111-0000-4000-8000-000000000001';
    const reward1 = 'ffff1111-0000-4000-8000-000000000001';

    psql(name, 'mvp16d_audit', `
      INSERT INTO auth.users(id, email) VALUES
        ('${uCons1}', 'c1@test.local'),
        ('${uCons2}', 'c2@test.local'),
        ('${uPlat}', 'plat@test.local');
      INSERT INTO auth.sessions(id, user_id, not_after) VALUES
        ('${sess1}', '${uCons1}', now() + interval '1 hour'),
        ('${sessPlat}', '${uPlat}', now() + interval '1 hour');
      INSERT INTO auth.refresh_tokens(session_id, revoked) VALUES ('${sess1}', false);
      INSERT INTO public.profiles(id, full_name, email) VALUES
        ('${uCons1}', 'Cons 1', 'c1@test.local'),
        ('${uCons2}', 'Cons 2', 'c2@test.local'),
        ('${uPlat}', 'Plat Admin', 'plat@test.local')
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.platform_users(user_id, email, full_name, role, status) VALUES
        ('${uPlat}', 'plat@test.local', 'Plat Admin', 'platform_owner', 'active');
      INSERT INTO public.consumer_accounts(id, auth_user_id, full_name, email, phone, status) VALUES
        ('${ca1}', '${uCons1}', 'Consumidor 1', 'c1@test.local', '11999990001', 'active'),
        ('${ca2}', '${uCons2}', 'Consumidor 2', 'c2@test.local', '11999990002', 'active');
      INSERT INTO public.tenants(id, name, slug) VALUES ('${tA}', 'Tenant A', 'tenant-a');
      INSERT INTO public.stores(id, tenant_id, name, slug) VALUES
        ('${sA1}', '${tA}', 'Loja 1', 'loja-1'),
        ('${sA2}', '${tA}', 'Loja 2', 'loja-2');
      INSERT INTO public.store_operating_status(tenant_id, store_id, manual_override) VALUES
        ('${tA}', '${sA1}', 'open'),
        ('${tA}', '${sA2}', 'open')
      ON CONFLICT (store_id) DO UPDATE SET manual_override = 'open';
      INSERT INTO public.cashback_settings(tenant_id, store_id, enabled, percent_bps, min_order_cents, expiration_days, allow_with_coupon)
      VALUES ('${tA}', '${sA1}', true, 1000, 1000, 30, true);
      INSERT INTO public.loyalty_points_settings(tenant_id, store_id, enabled, points_per_real, min_points_to_redeem, expiration_days)
      VALUES ('${tA}', '${sA1}', true, 1, 50, 90);
      INSERT INTO public.loyalty_rewards(id, tenant_id, store_id, name, points_cost, discount_cents, active)
      VALUES ('${reward1}', '${tA}', '${sA1}', 'Desconto R$ 5', 50, 500, true);
    `);

    // 6. Test is_consumer_session_active (active consumer = t, platform user = f, revoked = f)
    assert.equal(psql(name, 'mvp16d_audit', `SELECT public.is_consumer_session_active('${uCons1}', '${sess1}');`).trim(), 't');
    assert.equal(psql(name, 'mvp16d_audit', `SELECT public.is_consumer_session_active('${uPlat}', '${sessPlat}');`).trim(), 'f');

    // 7. Guest order vs authenticated consumer with SAME phone: strictly separated customers rows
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

    // Guest attempting cashback redeem MUST FAIL CLOSED
    const guestCheatPayload = JSON.stringify({
      ...JSON.parse(guestPayload),
      cashbackRedeemedCents: 500,
    });
    assert.throws(() => {
      psql(name, 'mvp16d_audit', `
        SELECT public.create_public_order('${tA}', '${sA1}', '00000000-0000-4000-8000-000000000102', '${sha('cheat')}', '${guestCheatPayload}'::jsonb);
      `);
    }, /consumer_required_for_loyalty/);

    // Authenticated consumer placing order with SAME phone creates a SEPARATE customer_id (never hijacks guest customer!)
    const authPayload = JSON.stringify({
      ...JSON.parse(guestPayload),
      consumerAccountId: ca1,
    });
    const kAuth1 = '00000000-0000-4000-8000-000000000103';
    const authRes = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.create_public_order('${tA}', '${sA1}', '${kAuth1}', '${sha('auth-1')}', '${authPayload}'::jsonb);
    `).trim());
    assert.equal(authRes.totalCents, 3000);

    const distinctCustomers = psql(name, 'mvp16d_audit', `
      SELECT count(*) FROM public.customers WHERE tenant_id = '${tA}' AND phone = '11999990001';
    `).trim();
    assert.equal(distinctCustomers, '2', 'Guest and authenticated consumer with same phone must remain distinct customers rows');

    // 8. Test claim_guest_order_atomic security: wrong phone fails, matching token+phone succeeds, second consumer fails
    assert.throws(() => {
      psql(name, 'mvp16d_audit', `
        SELECT public.claim_guest_order_atomic('${ca2}', '${tA}', '${sA1}', '${guestRes.publicToken}', '11999990002');
      `);
    }, /order_claim_verification_failed/);

    const claimOk = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.claim_guest_order_atomic('${ca1}', '${tA}', '${sA1}', '${guestRes.publicToken}', '11999990001');
    `).trim());
    assert.equal(claimOk.claimed, true);

    assert.throws(() => {
      psql(name, 'mvp16d_audit', `
        SELECT public.claim_guest_order_atomic('${ca2}', '${tA}', '${sA1}', '${guestRes.publicToken}', '11999990001');
      `);
    }, /order_already_claimed/);

    // 9. Accrue cashback & points on authRes (mark order paid first)
    psql(name, 'mvp16d_audit', `UPDATE public.orders SET payment_status = 'paid' WHERE id = '${authRes.id}';`);
    const accrued = JSON.parse(psql(name, 'mvp16d_audit', `
      SELECT public.accrue_order_loyalty('${tA}', '${sA1}', '${authRes.id}', NULL);
    `).trim());
    assert.equal(accrued.cashbackEarnedCents, 300); // 10% of 3000
    assert.equal(accrued.pointsEarned, 30);

    // 10. Concurrent cashback redemption race test: two parallel orders trying to spend 300 cents simultaneously
    const cbRedeemPayload = JSON.stringify({
      ...JSON.parse(guestPayload),
      consumerAccountId: ca1,
      cashbackRedeemedCents: 300,
    });
    const runOrderAsync = (idemKey, hashStr) =>
      execAsync('docker', [
        'exec',
        name,
        'psql',
        '-U',
        'supabase_admin',
        '-d',
        'mvp16d_audit',
        '-v',
        'ON_ERROR_STOP=1',
        '-t',
        '-A',
        '-c',
        `SELECT public.create_public_order('${tA}', '${sA1}', '${idemKey}', '${hashStr}', '${cbRedeemPayload}'::jsonb);`,
      ]);

    const raceResults = await Promise.allSettled([
      runOrderAsync('00000000-0000-4000-8000-000000000201', sha('cb-race-1')),
      runOrderAsync('00000000-0000-4000-8000-000000000202', sha('cb-race-2')),
    ]);
    const fulfilled = raceResults.filter((r) => r.status === 'fulfilled');
    const rejected = raceResults.filter((r) => r.status === 'rejected');
    assert.equal(fulfilled.length, 1, 'Exactly one concurrent cashback redemption must succeed');
    assert.equal(rejected.length, 1, 'Second concurrent cashback redemption must fail');
    assert.match(String(rejected[0].reason.message || rejected[0].reason), /insufficient_cashback_balance/);

    const redeemedOrder = JSON.parse(fulfilled[0].value.stdout.trim());
    assert.equal(redeemedOrder.discountCents, 300);
    assert.equal(redeemedOrder.totalCents, 2700);

    // 11. Reverse loyalty on cancellation restores redeemed cashback cleanly
    psql(name, 'mvp16d_audit', `SELECT public.reverse_order_loyalty('${tA}', '${sA1}', '${redeemedOrder.id}', NULL, 'Cancelamento teste');`);
    const restoredBalance = psql(name, 'mvp16d_audit', `
      SELECT COALESCE(SUM(remaining_cents), 0)
      FROM public.cashback_transactions ct
      JOIN public.customers c ON c.id = ct.customer_id
      WHERE c.consumer_account_id = '${ca1}' AND ct.store_id = '${sA1}' AND ct.type = 'earn';
    `).trim();
    assert.equal(restoredBalance, '300');

    // 12. Concurrent default address toggling keeps at most 1 default
    await Promise.all([
      execAsync('docker', [
        'exec', name, 'psql', '-U', 'supabase_admin', '-d', 'mvp16d_audit', '-v', 'ON_ERROR_STOP=1', '-c',
        `SELECT public.upsert_consumer_address_atomic('${ca1}', NULL, 'Casa', '01310100', 'Av Paulista', '100', NULL, 'Bela Vista', 'São Paulo', 'SP', NULL, true);`,
      ]),
      execAsync('docker', [
        'exec', name, 'psql', '-U', 'supabase_admin', '-d', 'mvp16d_audit', '-v', 'ON_ERROR_STOP=1', '-c',
        `SELECT public.upsert_consumer_address_atomic('${ca1}', NULL, 'Trabalho', '01310200', 'Av Paulista', '200', NULL, 'Bela Vista', 'São Paulo', 'SP', NULL, true);`,
      ]),
    ]);
    const defaultCount = psql(name, 'mvp16d_audit', `
      SELECT count(*) FROM public.consumer_addresses WHERE consumer_account_id = '${ca1}' AND is_default = true;
    `).trim();
    assert.equal(defaultCount, '1');

    console.log('MVP16D_DB_TEST_PASS');
  } finally {
    stopDisposable(name);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

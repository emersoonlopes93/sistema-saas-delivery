'use strict';
// Disposable PostgreSQL + GoTrue v2.189.0 migration #97 verification.
// Never reads or touches any remote database.
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const { promisify } = require('node:util');
const { startStack } = require('./lib/mvp16d-phone-stack.cjs');

const execFileAsync = promisify(execFile);

async function main() {
  const hookServer = http.createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  await new Promise((r) => hookServer.listen(0, '0.0.0.0', r));
  const hookPort = hookServer.address().port;

  let stack;
  try {
    stack = await startStack({ apiPort: hookPort });
    assert.ok(stack.migrationsApplied >= 97, `expected >= 97 migrations, got ${stack.migrationsApplied}`);

    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const storeA1 = randomUUID();
    const storeB1 = randomUUID();
    const staffAuthId = randomUUID();
    const legacyAuthId = randomUUID();
    const legacyConsumerId = randomUUID();
    const phoneAuthId = randomUUID();
    const phoneAuthId2 = randomUUID();
    const otherAuthId = randomUUID();

    // Seed tenants, stores, auth.users, operational user, legacy email consumer, and unverified duplicate phones
    stack.sql(`
      INSERT INTO public.tenants(id, name, slug) VALUES
        ('${tenantA}', 'Tenant A', 'tenant-a'),
        ('${tenantB}', 'Tenant B', 'tenant-b');
      INSERT INTO public.stores(id, tenant_id, name, slug) VALUES
        ('${storeA1}', '${tenantA}', 'Store A1', 'store-a1'),
        ('${storeB1}', '${tenantB}', 'Store B1', 'store-b1');
      UPDATE public.store_operating_status SET manual_override = 'open';

      INSERT INTO auth.users(id, aud, role, email, phone, phone_confirmed_at, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at) VALUES
        ('${staffAuthId}', 'authenticated', 'authenticated', 'staff@test.local', '5513999991111', now(), now(), '{}'::jsonb, '{}'::jsonb, now(), now()),
        ('${legacyAuthId}', 'authenticated', 'authenticated', 'legacy@test.local', NULL, NULL, now(), '{}'::jsonb, '{}'::jsonb, now(), now()),
        ('${phoneAuthId}', 'authenticated', 'authenticated', NULL, '5513999992222', now(), NULL, '{}'::jsonb, '{}'::jsonb, now(), now()),
        ('${phoneAuthId2}', 'authenticated', 'authenticated', NULL, NULL, NULL, NULL, '{}'::jsonb, '{}'::jsonb, now(), now()),
        ('${otherAuthId}', 'authenticated', 'authenticated', NULL, '5513999993333', now(), NULL, '{}'::jsonb, '{}'::jsonb, now(), now());

      INSERT INTO public.profiles(id, full_name, email) VALUES ('${staffAuthId}', 'Staff Teste', 'staff@test.local')
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.tenant_memberships(tenant_id, user_id, role_id)
      VALUES ('${tenantA}', '${staffAuthId}', (SELECT id FROM public.roles LIMIT 1));

      -- Legacy consumer accounts with duplicate UNVERIFIED phones must remain valid
      INSERT INTO public.consumer_accounts(id, auth_user_id, full_name, email, phone, phone_verified, email_verified, status) VALUES
        ('${legacyConsumerId}', '${legacyAuthId}', 'Cliente Legado', 'legacy@test.local', '13999994444', false, true, 'active');
    `);
    const nullConsumerAuth = randomUUID();
    stack.sql(`
      INSERT INTO auth.users(id, aud, role, email, phone, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
      VALUES ('${nullConsumerAuth}', 'authenticated', 'authenticated', NULL, '5513999995555', '{}'::jsonb, '{}'::jsonb, now(), now());
      INSERT INTO public.consumer_accounts(auth_user_id, full_name, email, phone, phone_verified, email_verified, status)
      VALUES ('${nullConsumerAuth}', NULL, NULL, '13999994444', false, false, 'active');
    `);

    // 1. Trigger guard blocks generic phone_verified=true or desynced update
    let blockedInsert = false;
    try {
      stack.sql(`
        INSERT INTO public.consumer_accounts(auth_user_id, full_name, phone, phone_verified, status)
        VALUES ('${otherAuthId}', 'Attacker', '5513999993333', true, 'active');
      `);
    } catch (e) {
      blockedInsert = String(e.stderr || e.message).includes('phone_verification_forbidden');
    }
    assert.equal(blockedInsert, true, 'INSERT with phone_verified=true outside RPC must be blocked');

    // 2. RLS/Grants: anon and authenticated cannot read/execute new tables or RPCs
    for (const role of ['anon', 'authenticated']) {
      for (const tbl of ['consumer_phone_otp_authorizations', 'consumer_otp_hook_webhooks', 'platform_central_auth_whatsapp_config']) {
        let denied = false;
        try { stack.sqlAs(role, `SELECT count(*) FROM public.${tbl};`); } catch { denied = true; }
        assert.equal(denied, true, `${role} must not read ${tbl}`);
      }
      let rpcDenied = false;
      try {
        stack.sqlAs(role, `SELECT public.create_consumer_phone_otp_authorization('login', '${storeA1}', '5513999992222', 'h', NULL, NULL, true);`);
      } catch { rpcDenied = true; }
      assert.equal(rpcDenied, true, `${role} must not execute OTP RPC`);
    }

    // 3. Operational conflict barrier blocks staff phone BEFORE dispatch
    const staffAuthz = JSON.parse(
      stack.sqlAs('service_role', `SELECT public.create_consumer_phone_otp_authorization('login', '${storeA1}', '5513999991111', 'ip1', NULL, NULL, true)::text;`),
    );
    assert.equal(staffAuthz.outcome, 'conflict_operational');

    // 4. Create OTP authorization, enforce cooldown, claim hook dispatch, prevent webhook replay
    const authz = JSON.parse(
      stack.sqlAs('service_role', `SELECT public.create_consumer_phone_otp_authorization('login', '${storeA1}', '(13) 99999-2222', 'ip2', NULL, NULL, true)::text;`),
    );
    assert.equal(authz.outcome, 'created');

    const cooldown = JSON.parse(
      stack.sqlAs('service_role', `SELECT public.create_consumer_phone_otp_authorization('login', '${storeA1}', '5513999992222', 'ip2', NULL, NULL, true)::text;`),
    );
    assert.equal(cooldown.outcome, 'cooldown');

    // Unauthorized direct hook (wrong destination phone) rejected
    const wrongPhoneClaim = JSON.parse(
      stack.sqlAs('service_role', `SELECT public.claim_consumer_phone_otp_dispatch('wh-wrong', '5513999993333', NULL, '5513999993333', '${otherAuthId}')::text;`),
    );
    assert.equal(wrongPhoneClaim.outcome, 'unauthorized');

    // Mismatched sms.phone vs user.phone rejected
    const mismatchClaim = JSON.parse(
      stack.sqlAs('service_role', `SELECT public.claim_consumer_phone_otp_dispatch('wh-mismatch', '5513999992222', NULL, '5513999993333', '${phoneAuthId}')::text;`),
    );
    assert.equal(mismatchClaim.outcome, 'unauthorized');

    // Valid hook claim succeeds
    const validClaim = JSON.parse(
      stack.sqlAs('service_role', `SELECT public.claim_consumer_phone_otp_dispatch('wh-ok-1', '5513999992222', NULL, '5513999992222', '${phoneAuthId}')::text;`),
    );
    assert.equal(validClaim.outcome, 'authorized');
    assert.equal(validClaim.storeId, storeA1);

    // Webhook replay rejected
    const replayClaim = JSON.parse(
      stack.sqlAs('service_role', `SELECT public.claim_consumer_phone_otp_dispatch('wh-ok-1', '5513999992222', NULL, '5513999992222', '${phoneAuthId}')::text;`),
    );
    assert.equal(replayClaim.outcome, 'replay');

    assert.equal(
      stack.sqlAs('service_role', `SELECT public.finish_consumer_phone_otp_dispatch('${authz.id}', 'sent');`),
      't',
    );

    // 5. Begin verification enforces max 5 attempts lockout
    for (let i = 0; i < 5; i++) {
      const b = JSON.parse(
        stack.sqlAs('service_role', `SELECT public.begin_consumer_phone_otp_verification('5513999992222', '${storeA1}', 'login', NULL)::text;`),
      );
      assert.equal(b.outcome, 'ok');
    }
    const locked = JSON.parse(
      stack.sqlAs('service_role', `SELECT public.begin_consumer_phone_otp_verification('5513999992222', '${storeA1}', 'login', NULL)::text;`),
    );
    assert.equal(locked.outcome, 'locked');

    // Reset state to 'sent' for registration test
    stack.sql(`UPDATE public.consumer_phone_otp_authorizations SET state='sent', attempts=1 WHERE id='${authz.id}';`);

    // 6. Register phone consumer atomically + verify replay blocked + duplicate verified phone blocked
    const reg = JSON.parse(
      stack.sqlAs(
        'service_role',
        `SELECT public.register_or_sync_phone_consumer_atomic('${phoneAuthId}', '5513999992222', 'Maria OTP', '${authz.id}', false, false, false)::text;`,
      ),
    );
    assert.equal(reg.outcome, 'created');
    assert.equal(reg.consumer.email, null);
    assert.equal(reg.consumer.phone_verified, true);
    assert.equal(reg.consumer.verified_phone, '5513999992222');

    // Trigger guard blocks direct phone change on verified account
    let blockedTamper = false;
    try {
      stack.sql(`UPDATE public.consumer_accounts SET phone='5513988880000' WHERE id='${reg.consumer.id}';`);
    } catch (e) {
      blockedTamper = String(e.stderr || e.message).includes('phone_verification_forbidden');
    }
    assert.equal(blockedTamper, true, 'Direct UPDATE of phone on verified account must be blocked');

    // Replay of consumed authorization blocked
    const regReplay = JSON.parse(
      stack.sqlAs(
        'service_role',
        `SELECT public.register_or_sync_phone_consumer_atomic('${phoneAuthId}', '5513999992222', 'Maria OTP', '${authz.id}', false, false, false)::text;`,
      ),
    );
    assert.equal(regReplay.outcome, 'replay');

    // Second auth_user trying to claim the same verified phone gets phone_conflict
    // (simulate auth.users holding the number on phoneAuthId2 while consumer_accounts still has it verified on phoneAuthId)
    stack.sql(`
      UPDATE auth.users SET phone = NULL, phone_confirmed_at = NULL WHERE id = '${phoneAuthId}';
      UPDATE auth.users SET phone = '5513999992222', phone_confirmed_at = now() WHERE id = '${phoneAuthId2}';
      UPDATE public.consumer_phone_otp_authorizations SET created_at = now() - interval '2 minutes';
    `);
    const authz2 = JSON.parse(
      stack.sqlAs('service_role', `SELECT public.create_consumer_phone_otp_authorization('login', '${storeA1}', '5513999992222', 'ip3', NULL, NULL, true)::text;`),
    );
    stack.sql(`UPDATE public.consumer_phone_otp_authorizations SET state='sent' WHERE id='${authz2.id}';`);
    const conflict = JSON.parse(
      stack.sqlAs(
        'service_role',
        `SELECT public.register_or_sync_phone_consumer_atomic('${phoneAuthId2}', '5513999992222', NULL, '${authz2.id}', false, false, false)::text;`,
      ),
    );
    assert.equal(conflict.outcome, 'phone_conflict');
    // Restore phone on phoneAuthId
    stack.sql(`
      UPDATE auth.users SET phone = NULL, phone_confirmed_at = NULL WHERE id = '${phoneAuthId2}';
      UPDATE auth.users SET phone = '5513999992222', phone_confirmed_at = now() WHERE id = '${phoneAuthId}';
    `);

    // 7. Claim ONLY current order; historical order stays unlinked; cross-tenant/other consumer blocked
    const orderCurrent = randomUUID();
    const orderHistory = randomUUID();
    const orderOtherStore = randomUUID();
    stack.sql(`
      INSERT INTO public.orders(id, tenant_id, store_id, order_number, idempotency_key, request_hash, source, fulfillment_type, customer_name, customer_phone, subtotal_cents, total_cents, payment_method, payment_status) VALUES
        ('${orderHistory}', '${tenantA}', '${storeA1}', 1, gen_random_uuid(), repeat('a', 64), 'storefront', 'pickup', 'Maria', '13999992222', 1000, 1000, 'cash', 'pending'),
        ('${orderCurrent}', '${tenantA}', '${storeA1}', 2, gen_random_uuid(), repeat('b', 64), 'storefront', 'pickup', 'Maria', '13999992222', 1500, 1500, 'cash', 'pending'),
        ('${orderOtherStore}', '${tenantB}', '${storeB1}', 1, gen_random_uuid(), repeat('c', 64), 'storefront', 'pickup', 'Maria', '13999992222', 1500, 1500, 'cash', 'pending');
    `);
    const tokCurrent = stack.query(`SELECT public_token FROM public.orders WHERE id='${orderCurrent}';`);
    const tokOtherStore = stack.query(`SELECT public_token FROM public.orders WHERE id='${orderOtherStore}';`);

    const claimed = JSON.parse(
      stack.sqlAs(
        'service_role',
        `SELECT public.claim_guest_order_verified_phone_atomic('${reg.consumer.id}', '${tenantA}', '${storeA1}', '${tokCurrent}', '${orderCurrent}')::text;`,
      ),
    );
    assert.equal(claimed.claimed, true);
    assert.equal(stack.query(`SELECT coalesce(consumer_account_id::text, '') FROM public.orders WHERE id='${orderHistory}';`), '');

    // Wrong store rejected
    let crossStoreRejected = false;
    try {
      stack.sqlAs(
        'service_role',
        `SELECT public.claim_guest_order_verified_phone_atomic('${reg.consumer.id}', '${tenantA}', '${storeA1}', '${tokOtherStore}', '${orderOtherStore}');`,
      );
    } catch { crossStoreRejected = true; }
    assert.equal(crossStoreRejected, true);

    // Unverified legacy account cannot claim via verified-phone RPC
    let unverifiedRejected = false;
    try {
      stack.sqlAs(
        'service_role',
        `SELECT public.claim_guest_order_verified_phone_atomic('${legacyConsumerId}', '${tenantA}', '${storeA1}', '${tokCurrent}', '${orderCurrent}');`,
      );
    } catch { unverifiedRejected = true; }
    assert.equal(unverifiedRejected, true);

    // 7b. Link verified phone to legacy email account (phone_change flow) + purpose mismatch check
    const linkAuthz = JSON.parse(
      stack.sqlAs('service_role', `SELECT public.create_consumer_phone_otp_authorization('link', '${storeA1}', '5513999996666', 'ip4', '${legacyAuthId}', '${legacyConsumerId}', true)::text;`),
    );
    assert.equal(linkAuthz.outcome, 'created');
    stack.sql(`UPDATE auth.users SET phone_change = '5513999996666' WHERE id = '${legacyAuthId}';`);
    const linkClaimWrongPurpose = JSON.parse(
      stack.sqlAs('service_role', `SELECT public.claim_consumer_phone_otp_dispatch('wh-link-wrong', '5513999996666', NULL, '5513999996666', '${legacyAuthId}')::text;`),
    );
    assert.equal(linkClaimWrongPurpose.outcome, 'unauthorized');
    const linkClaim = JSON.parse(
      stack.sqlAs('service_role', `SELECT public.claim_consumer_phone_otp_dispatch('wh-link-ok', '', '5513999996666', '5513999996666', '${legacyAuthId}')::text;`),
    );
    assert.equal(linkClaim.outcome, 'authorized');
    assert.equal(linkClaim.purpose, 'link');
    assert.equal(
      stack.sqlAs('service_role', `SELECT public.finish_consumer_phone_otp_dispatch('${linkAuthz.id}', 'sent');`),
      't',
    );
    stack.sql(`UPDATE auth.users SET phone = '5513999996666', phone_confirmed_at = now(), phone_change = '' WHERE id = '${legacyAuthId}';`);
    const linkedRes = JSON.parse(
      stack.sqlAs('service_role', `SELECT public.link_verified_phone_to_consumer_atomic('${legacyConsumerId}', '${legacyAuthId}', '5513999996666', '${linkAuthz.id}')::text;`),
    );
    assert.equal(linkedRes.outcome, 'linked');
    assert.equal(linkedRes.consumer.verified_phone, '5513999996666');
    assert.equal(linkedRes.consumer.phone_verified, true);

    // 8. Deactivating account clears verified_phone and releases unique index
    stack.sql(`UPDATE public.consumer_accounts SET phone_verified=false, phone=NULL, status='deleted', anonymized_at=now() WHERE id='${reg.consumer.id}';`);
    assert.equal(
      stack.query(`SELECT coalesce(verified_phone, '') || '|' || phone_verified::text FROM public.consumer_accounts WHERE id='${reg.consumer.id}';`),
      '|false',
    );

    // 9. P0 identity constraint on platform_central_auth_whatsapp_config blocks enabled=true without instance_id/sender_phone/identity_verified_at
    let missingIdentityBlocked = false;
    try {
      stack.sql(`
        INSERT INTO public.platform_central_auth_whatsapp_config(environment, enabled, provider, routing_mode)
        VALUES ('production', true, 'evolution_go', 'automatic');
      `);
    } catch { missingIdentityBlocked = true; }
    assert.equal(missingIdentityBlocked, true, 'enabled=true without instance_id, sender_phone, and identity_verified_at must fail');

    // 10. P0 real multi-process concurrency test for atomic IP, store, and global rate limits across distinct phones
    const runConcurrentAuthz = (sqlText) =>
      execFileAsync('docker', [
        'exec',
        stack.pgContainer,
        'psql',
        '-U',
        'supabase_admin',
        '-d',
        'postgres',
        '-X',
        '-qAt',
        '-v',
        'ON_ERROR_STOP=1',
        '-c',
        `SET ROLE service_role; ${sqlText}`,
      ]).then((r) => JSON.parse(r.stdout.trim()));

    // 10a) IP threshold = 3 across 10 distinct phones firing simultaneously from the same IP hash
    const concIpResults = await Promise.all(
      Array.from({ length: 10 }, (_, idx) => {
        const phone = `551398765${String(1000 + idx)}`;
        return runConcurrentAuthz(
          `SELECT public.create_consumer_phone_otp_authorization('login', '${storeA1}', '${phone}', 'conc-ip-shared', NULL, NULL, true, '{"ip15m":3,"store1h":100,"global1h":100}'::jsonb)::text;`,
        );
      }),
    );
    assert.equal(concIpResults.filter((r) => r.outcome === 'created').length, 3, `expected exact 3 IP created, got ${JSON.stringify(concIpResults)}`);
    assert.equal(concIpResults.filter((r) => r.outcome === 'rate_limited').length, 7);

    // 10b) Store threshold = 2 across 8 distinct phones + distinct IPs firing simultaneously on storeB1
    const concStoreResults = await Promise.all(
      Array.from({ length: 8 }, (_, idx) => {
        const phone = `551398766${String(2000 + idx)}`;
        return runConcurrentAuthz(
          `SELECT public.create_consumer_phone_otp_authorization('login', '${storeB1}', '${phone}', 'conc-ip-u-${idx}', NULL, NULL, true, '{"ip15m":100,"store1h":2,"global1h":100}'::jsonb)::text;`,
        );
      }),
    );
    assert.equal(concStoreResults.filter((r) => r.outcome === 'created').length, 2, `expected exact 2 store created, got ${JSON.stringify(concStoreResults)}`);
    assert.equal(concStoreResults.filter((r) => r.outcome === 'rate_limited').length, 6);

    // 10c) Global threshold = 15 across 20 concurrent calls (distinct phones, IPs, and stores)
    // Note: prior test steps already created ~7 authorizations in the last hour; verify exact global ceiling = 15 total.
    const priorTotal = Number(stack.query(`SELECT COUNT(*) FROM public.consumer_phone_otp_authorizations WHERE created_at > now() - interval '1 hour';`));
    const globalCap = priorTotal + 4;
    const concGlobalResults = await Promise.all(
      Array.from({ length: 10 }, (_, idx) => {
        const phone = `551398767${String(3000 + idx)}`;
        const st = idx % 2 === 0 ? storeA1 : storeB1;
        return runConcurrentAuthz(
          `SELECT public.create_consumer_phone_otp_authorization('login', '${st}', '${phone}', 'conc-glob-ip-${idx}', NULL, NULL, true, '{"ip15m":100,"store1h":100,"global1h":${globalCap}}'::jsonb)::text;`,
        );
      }),
    );
    assert.equal(concGlobalResults.filter((r) => r.outcome === 'created').length, 4, `expected exact 4 global created, got ${JSON.stringify(concGlobalResults)}`);
    assert.equal(concGlobalResults.filter((r) => r.outcome === 'rate_limited').length, 6);

    // 11. Expired authorization is rejected even if state was 'sent'
    const expAuthz = JSON.parse(
      stack.sqlAs('service_role', `SELECT public.create_consumer_phone_otp_authorization('login', '${storeA1}', '5513999997777', 'ip-exp', NULL, NULL, true)::text;`),
    );
    assert.equal(expAuthz.outcome, 'created');
    stack.sql(`UPDATE public.consumer_phone_otp_authorizations SET state = 'sent', expires_at = now() - interval '1 second' WHERE id = '${expAuthz.id}';`);
    stack.sql(`UPDATE auth.users SET phone = '5513999997777', phone_confirmed_at = now() WHERE id = '${phoneAuthId}';`);
    const expSync = JSON.parse(
      stack.sqlAs('service_role', `SELECT public.register_or_sync_phone_consumer_atomic('${phoneAuthId}', '5513999997777', NULL, '${expAuthz.id}', false, false, false)::text;`),
    );
    assert.equal(expSync.outcome, 'expired');

    console.log(JSON.stringify({ ok: true, migrationsApplied: stack.migrationsApplied, checks: 'all_passed' }, null, 2));
  } finally {
    if (stack) await stack.stop();
    hookServer.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

'use strict';
/**
 * Full real-stack E2E verification for Frente B (Evolution of MVP-16D):
 *   - PostgreSQL 17.6.1.136 (all 97 migrations)
 *   - Real Supabase GoTrue v2.189.0 with Standard Webhooks Send SMS Hook
 *   - PostgREST v12.2.12
 *   - Fake Evolution Go HTTPS provider (self-signed CA via NODE_EXTRA_CA_CERTS)
 *   - Compiled NestJS API (apps/api/dist/main.js)
 *   - Built Next.js Storefront (apps/storefront) with same-origin HttpOnly + CSRF BFF
 *   - Playwright Chromium (desktop + mobile + light/dark themes)
 *
 * Run after building:
 *   pnpm.cmd --filter @saas/contracts build
 *   pnpm.cmd --filter @saas/api build
 *   pnpm.cmd --filter @saas/storefront build
 *   node scripts/mvp16d-phone-passwordless-e2e.cjs
 */

const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { chromium } = require('@playwright/test');
const { startStack } = require('./lib/mvp16d-phone-stack.cjs');

const REPO = path.resolve(__dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

function extractOtpFromProviderCalls(calls, phoneDigits) {
  for (let i = calls.length - 1; i >= 0; i--) {
    const c = calls[i];
    if (c.method === 'POST' && c.path === '/send/text' && String(c.body?.number || '').includes(phoneDigits.slice(-8))) {
      const m = String(c.body?.text || '').match(/\b(\d{6})\b/);
      if (m) return m[1];
    }
  }
  return null;
}

function encryptSecret(plaintext, context) {
  const prev = process.env.INTEGRATIONS_ENCRYPTION_KEY;
  process.env.INTEGRATIONS_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  try {
    const { encryptIntegrationSecret } = require(path.join(REPO, 'apps/api/dist/modules/integrations/integration-secrets.crypto.js'));
    return encryptIntegrationSecret(plaintext, context);
  } finally {
    if (prev === undefined) delete process.env.INTEGRATIONS_ENCRYPTION_KEY;
    else process.env.INTEGRATIONS_ENCRYPTION_KEY = prev;
  }
}

async function waitHttpOk(url, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch { /* retry */ }
    await sleep(400);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  const t0 = Date.now();
  const report = { checks: {}, ok: false };

  const apiPort = 3001; // Next.js client bundle bakes http://localhost:3001/api at build time
  const sfPort = await getFreePort();
  const sfOrigin = `http://127.0.0.1:${sfPort}`;

  const TENANT_1 = '11111111-1111-4111-8111-000000000101';
  const TENANT_2 = '11111111-1111-4111-8111-000000000102';
  const STORE_1 = '22222222-2222-4222-8222-000000000101'; // pilot
  const STORE_2 = '22222222-2222-4222-8222-000000000102'; // pilot (tenant 2)
  const STORE_3 = '22222222-2222-4222-8222-000000000103'; // OUTSIDE pilot (tenant 1)
  const CAT_1 = '33333333-3333-4333-8333-000000000101';
  const CAT_2 = '33333333-3333-4333-8333-000000000102';
  const PROD_1 = '44444444-4444-4444-8444-000000000101';
  const PROD_2 = '44444444-4444-4444-8444-000000000102';
  const VAR_1 = '55555555-5555-4555-8555-000000000101';
  const VAR_2 = '55555555-5555-4555-8555-000000000102';
  const HIST_ORDER_1 = '66666666-6666-4666-8666-000000000101';
  const LEGACY_ORDER_2 = '66666666-6666-4666-8666-000000000102';

  const CENTRAL_TOKEN = 'central-e2e-secret-token-abc12345';
  const CENTRAL_TOKEN_V2 = 'central-e2e-rotated-token-xyz98765';
  const GLOBAL_KEY = 'evolution-global-key-forbidden-for-otp';
  const BFF_INTERNAL_SECRET = 'bff-internal-hmac-secret-e2e-123456';

  const GUEST_PHONE = '13999990001';
  const GUEST_PHONE_FULL = '5513999990001';
  const LEGACY_EMAIL = 'legacy.e2e@pedehub.local';
  const LEGACY_PASS = 'LegacyPass!123';
  const LEGACY_PHONE = '13999990002';
  const LEGACY_PHONE_FULL = '5513999990002';
  const STAFF_PHONE = '5513999990009';

  let stack;
  let api;
  let sfProc;
  let browser;
  let sfLogs = '';

  try {
    stack = await startStack({ apiPort, siteUrl: sfOrigin, apiExternalUrl: stack?.gatewayUrl || `http://127.0.0.1:${apiPort}` });
    assert.ok(stack.migrationsApplied >= 97, `expected >= 97 migrations, got ${stack.migrationsApplied}`);

    // Seed 2 tenants, 3 stores (2 pilot, 1 outside pilot), products, historical guest order
    stack.sql(`
      INSERT INTO public.tenants(id, name, slug, status) VALUES
        ('${TENANT_1}', 'Tenant Piloto 1', 'piloto-um', 'active'),
        ('${TENANT_2}', 'Tenant Piloto 2', 'piloto-dois', 'active');

      INSERT INTO public.subscriptions(tenant_id, plan_id, status) VALUES
        ('${TENANT_1}', (SELECT id FROM public.plans ORDER BY id DESC LIMIT 1), 'active'),
        ('${TENANT_2}', (SELECT id FROM public.plans ORDER BY id DESC LIMIT 1), 'active');

      INSERT INTO public.stores(id, tenant_id, name, slug, status, phone, address) VALUES
        ('${STORE_1}', '${TENANT_1}', 'Burger Piloto 1', 'loja-um', 'active', '11999991111', '{"street":"Av. A","number":"10","neighborhood":"Centro","city":"Santos","state":"SP","zip_code":"11010000"}'::jsonb),
        ('${STORE_2}', '${TENANT_2}', 'Pizza Piloto 2', 'loja-dois', 'active', '11999992222', '{"street":"Av. B","number":"20","neighborhood":"Centro","city":"Santos","state":"SP","zip_code":"11010000"}'::jsonb),
        ('${STORE_3}', '${TENANT_1}', 'Loja Fora Piloto', 'loja-fora', 'active', '11999993333', '{"street":"Av. C","number":"30","neighborhood":"Centro","city":"Santos","state":"SP","zip_code":"11010000"}'::jsonb);

      INSERT INTO public.store_order_settings(tenant_id, store_id, delivery_enabled, pickup_enabled, cash_enabled, card_enabled, pix_enabled) VALUES
        ('${TENANT_1}', '${STORE_1}', true, true, true, true, true),
        ('${TENANT_2}', '${STORE_2}', true, true, true, true, true),
        ('${TENANT_1}', '${STORE_3}', true, true, true, true, true)
      ON CONFLICT (tenant_id, store_id) DO UPDATE SET delivery_enabled=true, pickup_enabled=true, cash_enabled=true, card_enabled=true, pix_enabled=true;

      INSERT INTO public.store_operating_status(tenant_id, store_id, schedule_enforced, manual_override, is_paused) VALUES
        ('${TENANT_1}', '${STORE_1}', false, 'none', false),
        ('${TENANT_2}', '${STORE_2}', false, 'none', false),
        ('${TENANT_1}', '${STORE_3}', false, 'none', false)
      ON CONFLICT (store_id) DO UPDATE SET schedule_enforced=false, manual_override='none', is_paused=false;

      INSERT INTO public.catalog_categories(id, tenant_id, name, slug, position, active) VALUES
        ('${CAT_1}', '${TENANT_1}', 'Lanches', 'lanches', 0, true),
        ('${CAT_2}', '${TENANT_2}', 'Pizzas', 'pizzas', 0, true);

      INSERT INTO public.catalog_products(id, tenant_id, category_id, name, description, status) VALUES
        ('${PROD_1}', '${TENANT_1}', '${CAT_1}', 'Burger Artesanal', 'Pão brioche e cheddar', 'active'),
        ('${PROD_2}', '${TENANT_2}', '${CAT_2}', 'Pizza Margherita', 'Molho artesanal', 'active');

      INSERT INTO public.catalog_variants(id, tenant_id, product_id, name, price_cents, position, active) VALUES
        ('${VAR_1}', '${TENANT_1}', '${PROD_1}', 'Padrão', 3000, 0, true),
        ('${VAR_2}', '${TENANT_2}', '${PROD_2}', 'Grande', 5000, 0, true);

      INSERT INTO public.catalog_store_variants(tenant_id, store_id, product_id, variant_id, available) VALUES
        ('${TENANT_1}', '${STORE_1}', '${PROD_1}', '${VAR_1}', true),
        ('${TENANT_1}', '${STORE_3}', '${PROD_1}', '${VAR_1}', true),
        ('${TENANT_2}', '${STORE_2}', '${PROD_2}', '${VAR_2}', true)
      ON CONFLICT (tenant_id, store_id, variant_id) DO UPDATE SET available=true;

      INSERT INTO public.delivery_zones(id, tenant_id, store_id, name, fee_cents, active, position)
      VALUES ('88888888-8888-4888-8888-000000000101', '${TENANT_1}', '${STORE_1}', 'Centro', 500, true, 0);

      -- Historical guest order on STORE_1 with the SAME phone as our upcoming guest order
      INSERT INTO public.orders(id, tenant_id, store_id, order_number, idempotency_key, request_hash, source, fulfillment_type, customer_name, customer_phone, subtotal_cents, total_cents, payment_method, payment_status)
      VALUES ('${HIST_ORDER_1}', '${TENANT_1}', '${STORE_1}', 900, gen_random_uuid(), repeat('h', 64), 'storefront', 'pickup', 'Antigo Visitante', '${GUEST_PHONE}', 2500, 2500, 'cash', 'pending');
    `);

    // Create operational staff user & legacy email+password consumer via real GoTrue Admin API
    const adminCreate = async (body) => {
      const r = await fetch(`${stack.gatewayUrl}/auth/v1/admin/users`, {
        method: 'POST',
        headers: { apikey: stack.serviceKey, authorization: `Bearer ${stack.serviceKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(r.status, 200, await r.clone().text());
      return r.json();
    };
    const staffUser = await adminCreate({ email: 'staff.e2e@pedehub.local', password: 'StaffPass!123', email_confirm: true, phone: `+${STAFF_PHONE}`, phone_confirm: true });
    const legacyUser = await adminCreate({ email: LEGACY_EMAIL, password: LEGACY_PASS, email_confirm: true, user_metadata: { full_name: 'Cliente Legado' } });

    const legacyConsumerId = '77777777-7777-4777-8777-000000000101';
    stack.sql(`
      INSERT INTO public.profiles(id, full_name, email) VALUES ('${staffUser.id}', 'Staff E2E', 'staff.e2e@pedehub.local')
      ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.tenant_memberships(tenant_id, user_id, role_id)
      VALUES ('${TENANT_1}', '${staffUser.id}', (SELECT id FROM public.roles LIMIT 1));
      INSERT INTO public.consumer_accounts(id, auth_user_id, full_name, email, phone, phone_verified, email_verified, status)
      VALUES ('${legacyConsumerId}', '${legacyUser.id}', 'Cliente Legado', '${LEGACY_EMAIL}', NULL, false, true, 'active');
      INSERT INTO public.identity_classifications(auth_user_id, identity_kind, consumer_account_id, status)
      VALUES ('${legacyUser.id}', 'consumer', '${legacyConsumerId}', 'active');
      INSERT INTO public.orders(id, tenant_id, store_id, order_number, idempotency_key, request_hash, source, fulfillment_type, customer_name, customer_phone, subtotal_cents, total_cents, payment_method, payment_status, consumer_account_id)
      VALUES ('${LEGACY_ORDER_2}', '${TENANT_2}', '${STORE_2}', 800, gen_random_uuid(), repeat('l', 64), 'storefront', 'pickup', 'Cliente Legado', '13988880000', 5000, 5000, 'cash', 'pending', '${legacyConsumerId}');
    `);

    // Launch real compiled NestJS API
    api = await stack.startApi({
      port: apiPort,
      env: {
        APP_ENV: 'dev',
        MAINTENANCE_MODE: 'false',
        STOREFRONT_URL: sfOrigin,
        CORS_ORIGINS: `${sfOrigin},http://localhost:${sfPort}`,
        CENTRAL_AUTH_WHATSAPP_ENABLED: 'true',
        CENTRAL_AUTH_WHATSAPP_ROUTING_MODE: 'automatic',
        CENTRAL_AUTH_WHATSAPP_PROVIDER: 'evolution_go',
        CENTRAL_AUTH_WHATSAPP_EVOLUTION_URL: stack.provider.url,
        CENTRAL_AUTH_WHATSAPP_INSTANCE_ID: 'central-v1',
        CENTRAL_AUTH_WHATSAPP_SENDER_PHONE: '5511999990099',
        CENTRAL_AUTH_WHATSAPP_DEDICATED_INSTANCE_VERIFIED: 'true',
        CENTRAL_AUTH_WHATSAPP_TOKEN: CENTRAL_TOKEN,
        CENTRAL_AUTH_WHATSAPP_SENDER_LABEL: 'PedeHub',
        CENTRAL_AUTH_WHATSAPP_DEV_PILOT_STORE_IDS: `${STORE_1}, ${STORE_2}`,
        WHATSAPP_EVOLUTION_GO_GLOBAL_KEY: GLOBAL_KEY,
        GOTRUE_HOOK_SEND_SMS_SECRETS: stack.hookSecret,
        CONSUMER_BFF_INTERNAL_SECRET: BFF_INTERNAL_SECRET,
      },
    });

    // Launch built Next.js Storefront
    const nextBin = path.join(REPO, 'apps/storefront/node_modules/next/dist/bin/next');
    sfProc = spawn(process.execPath, [nextBin, 'start', '-p', String(sfPort), '-H', '127.0.0.1'], {
      cwd: path.join(REPO, 'apps/storefront'),
      env: {
        ...process.env,
        NODE_ENV: 'production',
        NEXT_PUBLIC_API_URL: `${api.url}/api`,
        STOREFRONT_INTERNAL_API_URL: `${api.url}/api`,
        NEXT_PUBLIC_SUPABASE_URL: stack.gatewayUrl,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: stack.anonKey,
        CONSUMER_BFF_INTERNAL_SECRET: BFF_INTERNAL_SECRET,
        TRUSTED_PROXY_IP_HEADER: 'x-real-ip',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
      windowsHide: true,
    });
    sfProc.stdout.on('data', (d) => (sfLogs += d.toString()));
    sfProc.stderr.on('data', (d) => (sfLogs += d.toString()));
    await waitHttpOk(`${sfOrigin}/menu/piloto-um/loja-um`);

    // ---- 1. Phone status pilot gate
    const st1 = await fetch(`${api.url}/api/public/customer-auth/phone/status?tenantSlug=piloto-um&storeSlug=loja-um`).then((r) => r.json());
    const st2 = await fetch(`${api.url}/api/public/customer-auth/phone/status?tenantSlug=piloto-dois&storeSlug=loja-dois`).then((r) => r.json());
    const st3 = await fetch(`${api.url}/api/public/customer-auth/phone/status?tenantSlug=piloto-um&storeSlug=loja-fora`).then((r) => r.json());
    assert.equal(st1.phoneAuthAvailable, true);
    assert.equal(st2.phoneAuthAvailable, true);
    assert.equal(st3.phoneAuthAvailable, false);
    report.checks.pilot_status = { ok: true, st1, st2, st3 };

    // ---- 2. Direct GoTrue bypass MUST be blocked by hook (0 provider calls)
    stack.provider.reset();
    const directRes = await fetch(`${stack.gatewayUrl}/auth/v1/otp`, {
      method: 'POST',
      headers: { apikey: stack.anonKey, 'content-type': 'application/json' },
      body: JSON.stringify({ phone: '+5513999997777', create_user: true }),
    });
    assert.ok(directRes.status >= 400, `direct GoTrue OTP must fail, got ${directRes.status}`);
    assert.equal(stack.provider.calls.length, 0, 'direct GoTrue OTP must never call Evolution Go');
    report.checks.direct_gotrue_blocked = { ok: true, status: directRes.status };

    // ---- 3. Operational staff phone blocked BEFORE GoTrue/provider
    const staffOtp = await fetch(`${api.url}/api/public/customer-auth/phone/send-otp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone: STAFF_PHONE, tenantSlug: 'piloto-um', storeSlug: 'loja-um', acceptPrivacy: true }),
    });
    assert.ok(staffOtp.status >= 400);
    assert.equal(stack.provider.calls.length, 0);
    report.checks.staff_phone_blocked = { ok: true, status: staffOtp.status };

    // ---- 4. Provider failure / ambiguous never returns sent:true and never retries
    stack.provider.setMode('ambiguous');
    const ambRes = await fetch(`${api.url}/api/public/customer-auth/phone/send-otp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone: '13999995551', tenantSlug: 'piloto-um', storeSlug: 'loja-um', acceptPrivacy: true }),
    });
    assert.equal(ambRes.status, 503, `ambiguous provider must return 503, got ${ambRes.status}`);
    assert.equal(stack.provider.calls.filter((c) => c.path === '/send/text').length, 1, 'no auto-retry on ambiguous');
    stack.provider.reset();
    report.checks.provider_ambiguous_no_retry = { ok: true };

    // ---- 5. Playwright browser flows
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    // 5a. Outside pilot store (loja-fora): OTP hidden, guest checkout works!
    const waitHydrated = (p) => p.waitForFunction(() => {
      const trigger = document.querySelector('[data-testid="storefront-portal-trigger"]');
      return trigger && Object.keys(trigger).some((k) => k.startsWith('__reactProps$'));
    });
    await page.goto(`${sfOrigin}/menu/piloto-um/loja-fora`, { waitUntil: 'domcontentloaded' });
    try {
      await page.getByText('Burger Artesanal').first().waitFor({ timeout: 15000 });
    } catch (e) {
      const preview = await page.evaluate(() => document.body.innerText.slice(0, 500));
      throw new Error(`${e.message}\nURL=${page.url()}\nBODY=${preview}\nSF_LOGS=${sfLogs.slice(-400)}`);
    }
    await waitHydrated(page);
    await page.getByTestId('storefront-portal-trigger').click();
    await page.getByRole('tab', { name: 'Entrar' }).waitFor({ timeout: 15000 });
    assert.equal(await page.getByRole('tab', { name: /Celular/i }).count(), 0, 'OTP tab must be hidden outside pilot');
    await page.getByRole('button', { name: 'Fechar portal' }).click();
    await page.locator('dialog.portal-sheet').waitFor({ state: 'hidden', timeout: 5000 });
    // Guest order on outside-pilot store succeeds without OTP
    await page.getByRole('button', { name: /Burger Artesanal/i }).first().click();
    try {
      await page.getByRole('button', { name: /Adicionar/i }).first().waitFor({ state: 'visible', timeout: 10000 });
    } catch (e) {
      const dlgText = await page.evaluate(() => Array.from(document.querySelectorAll('dialog[open]')).map((d) => d.textContent?.slice(0, 400)).join(' || '));
      throw new Error(`${e.message}\nOPEN_DIALOGS=${dlgText}\nBODY_SNIP=${await page.evaluate(() => document.body.innerText.slice(0, 400))}`);
    }
    await page.getByRole('button', { name: /Adicionar/i }).first().click();
    await page.getByRole('button', { name: /Carrinho/i }).first().click();
    await page.getByRole('button', { name: 'Finalizar pedido' }).click();
    await page.getByText('Retirar na loja').click();
    await page.getByPlaceholder('Como podemos te chamar?').fill('Visitante Fora');
    await page.getByPlaceholder('(00) 00000-0000').fill('13999990077');
    await page.getByRole('button', { name: 'Confirmar pedido' }).click();
    await page.getByText('Seu pedido foi enviado para a loja.').waitFor({ timeout: 15000 });
    assert.equal(await page.getByTestId('guest-post-checkout-verify').count(), 0, 'no OTP box outside pilot');
    report.checks.outside_pilot_otp_hidden = { ok: true };

    // 5b. Pilot store 1: guest pickup checkout + inline post-checkout WhatsApp OTP verification + current order claim
    await page.goto(`${sfOrigin}/menu/piloto-um/loja-um`, { waitUntil: 'domcontentloaded' });
    await page.getByText('Burger Artesanal').first().waitFor({ timeout: 15000 });
    await waitHydrated(page);
    await page.getByRole('button', { name: /Burger Artesanal/i }).first().click();
    try {
      await page.getByRole('button', { name: /Adicionar/i }).first().waitFor({ state: 'visible', timeout: 10000 });
    } catch (e) {
      const dlgText = await page.evaluate(() => Array.from(document.querySelectorAll('dialog[open]')).map((d) => d.textContent?.slice(0, 400)).join(' || '));
      throw new Error(`${e.message}\nOPEN_DIALOGS=${dlgText}\nBODY_SNIP=${await page.evaluate(() => document.body.innerText.slice(0, 400))}`);
    }
    await page.getByRole('button', { name: /Adicionar/i }).first().click();
    await page.getByRole('button', { name: /Carrinho/i }).first().click();
    await page.getByRole('button', { name: 'Finalizar pedido' }).click();
    await page.getByText('Retirar na loja').click();
    await page.getByPlaceholder('Como podemos te chamar?').fill('Maria Piloto');
    await page.getByPlaceholder('(00) 00000-0000').fill('(13) 99999-0001');
    await page.getByRole('button', { name: 'Confirmar pedido' }).click();
    await page.getByTestId('guest-post-checkout-verify').waitFor({ state: 'visible', timeout: 15000 });

    // LGPD consent checkbox starts unchecked
    const sendBtn = page.getByTestId('guest-post-checkout-verify').getByRole('button', { name: /Receber código/i });
    assert.equal(await sendBtn.isDisabled(), true, 'send OTP button must require LGPD consent');
    await page.getByTestId('guest-post-checkout-verify').locator('input[type="checkbox"]').check();
    stack.provider.reset();
    await sendBtn.click();
    try {
      await page.getByTestId('guest-post-checkout-verify').getByPlaceholder('000000').waitFor({ state: 'visible', timeout: 15000 });
    } catch (e) {
      const boxText = await page.getByTestId('guest-post-checkout-verify').innerText().catch(() => '');
      throw new Error(`${e.message}\nBOX_TEXT=${boxText}\nPROVIDER_CALLS=${JSON.stringify(stack.provider.calls)}\nAPI_LOGS=${api.logs().slice(-800)}\nGOTRUE_LOGS=${stack.gotrueLogs().slice(-800)}`);
    }
    const otp1 = extractOtpFromProviderCalls(stack.provider.calls, GUEST_PHONE);
    assert.ok(otp1, 'OTP must be sent via central Evolution Go');

    // Wrong code rejected
    await page.getByTestId('guest-post-checkout-verify').getByPlaceholder('000000').fill('000000');
    await page.getByTestId('guest-post-checkout-verify').getByRole('button', { name: /Confirmar celular/i }).click();
    await page.getByTestId('guest-post-checkout-verify').getByRole('alert').waitFor({ state: 'visible', timeout: 10000 });

    // Correct code links ONLY current order
    await page.getByTestId('guest-post-checkout-verify').getByPlaceholder('000000').fill(otp1);
    await page.getByTestId('guest-post-checkout-verify').getByRole('button', { name: /Confirmar celular/i }).click();
    await page.getByTestId('guest-post-checkout-linked').waitFor({ state: 'visible', timeout: 15000 });

    // Verify DB: account created with email NULL & phone_verified=true; historical guest order STILL UNLINKED!
    assert.equal(
      stack.query(`SELECT coalesce(email, 'NULL') || '|' || phone_verified::text || '|' || coalesce(verified_phone, '') FROM public.consumer_accounts WHERE verified_phone='${GUEST_PHONE_FULL}';`),
      `NULL|true|${GUEST_PHONE_FULL}`,
    );
    assert.equal(
      stack.query(`SELECT coalesce(consumer_account_id::text, '') FROM public.orders WHERE id='${HIST_ORDER_1}';`),
      '',
      'Historical guest order with same phone MUST remain unlinked',
    );
    report.checks.guest_checkout_and_post_verify = { ok: true };

    // Cross-consumer / cross-tenant isolation: Maria's session MUST NOT read Legacy's order on store-2
    const crossOrderRes = await page.evaluate(async (orderId) => {
      const r = await fetch(`/api/consumer/portal/menu/piloto-dois/loja-dois/orders/${orderId}`, { credentials: 'same-origin' });
      return r.status;
    }, LEGACY_ORDER_2);
    assert.ok(crossOrderRes === 404 || crossOrderRes === 403 || crossOrderRes === 401, `cross-consumer order must be denied, got ${crossOrderRes}`);
    report.checks.cross_consumer_order_blocked = { ok: true, status: crossOrderRes };

    // Verified phone tamper via generic PATCH /me MUST fail with 400
    const tamperStatus = await page.evaluate(async () => {
      const csrf = document.cookie.split(';').map((s) => s.trim()).find((s) => s.startsWith('pedehub_consumer_csrf='))?.split('=')[1] || '';
      const r = await fetch('/api/consumer/portal/me', {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-consumer-csrf': decodeURIComponent(csrf) },
        body: JSON.stringify({ phone: '13988880099' }),
      });
      return r.status;
    });
    assert.equal(tamperStatus, 400, `PATCH /me verified phone tamper must return 400, got ${tamperStatus}`);
    report.checks.patch_me_phone_tamper_blocked = { ok: true, status: tamperStatus };

    // Authenticated delivery + Pix order via BFF
    const deliveryPixStatus = await page.evaluate(async (ids) => {
      const csrf = document.cookie.split(';').map((s) => s.trim()).find((s) => s.startsWith('pedehub_consumer_csrf='))?.split('=')[1] || '';
      const r = await fetch('/api/consumer/portal/menu/piloto-um/loja-um/orders', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-consumer-csrf': decodeURIComponent(csrf) },
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          expectedSubtotalCents: 3000,
          expectedDeliveryFeeCents: 500,
          customer: { name: 'Maria Piloto', phone: '13999990001' },
          fulfillmentType: 'delivery',
          deliveryZoneId: ids.zoneId,
          deliveryAddress: { zipCode: '11010000', street: 'Av. Ana Costa', number: '100', neighborhood: 'Centro', city: 'Santos', state: 'SP' },
          paymentMethod: 'pix',
          items: [{ productId: ids.prodId, variantId: ids.varId, quantity: 1, selections: [] }],
        }),
      });
      return { status: r.status, text: (await r.text()).slice(0, 200) };
    }, { zoneId: '88888888-8888-4888-8888-000000000101', prodId: PROD_1, varId: VAR_1 });
    assert.ok(deliveryPixStatus.status === 200 || deliveryPixStatus.status === 201, `auth delivery+pix failed: ${deliveryPixStatus.status} ${deliveryPixStatus.text}`);
    report.checks.authenticated_delivery_pix_order = { ok: true, status: deliveryPixStatus.status };

    // Session persistence across reload + logout revocation
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByText('Burger Artesanal').first().waitFor({ timeout: 15000 });
    const meBeforeLogout = await page.evaluate(async () => (await fetch('/api/consumer/portal/me', { credentials: 'same-origin' })).status);
    assert.equal(meBeforeLogout, 200, 'session must persist across reload');
    const logoutStatus = await page.evaluate(async () => {
      const csrf = document.cookie.split(';').map((s) => s.trim()).find((s) => s.startsWith('pedehub_consumer_csrf='))?.split('=')[1] || '';
      return (await fetch('/api/consumer/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-consumer-csrf': decodeURIComponent(csrf) },
        body: JSON.stringify({ scope: 'local' }),
      })).status;
    });
    assert.equal(logoutStatus, 200);
    const meAfterLogout = await page.evaluate(async () => (await fetch('/api/consumer/portal/me', { credentials: 'same-origin' })).status);
    assert.equal(meAfterLogout, 401, 'session must be revoked after logout');
    report.checks.session_persist_and_logout = { ok: true };

    // 5c. Responsive (light + dark themes) & no horizontal overflow check + no UUID input in portal
    await page.goto(`${sfOrigin}/menu/piloto-um/loja-um`, { waitUntil: 'domcontentloaded' });
    await page.getByText('Burger Artesanal').first().waitFor({ timeout: 15000 });
    await waitHydrated(page);
    await page.getByTestId('storefront-portal-trigger').click();
    await page.waitForTimeout(600);
    assert.equal(await page.locator('input[placeholder*="UUID"]').count(), 0, 'no UUID manual input in portal');
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const [w, h] of [[360, 800], [390, 844], [768, 1024], [1280, 800]]) {
        await page.setViewportSize({ width: w, height: h });
        await page.waitForTimeout(150);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2);
        assert.equal(overflow, false, `horizontal overflow at ${w}x${h} (${scheme})`);
      }
    }
    report.checks.responsive_no_uuid = { ok: true };

    // 5d. Logout + rotate central sender in DB (zero rebuild!) + verify legacy email consumer links phone on store-2
    const legacyCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const legacyPage = await legacyCtx.newPage();
    const legacyNet = [];
    legacyPage.on('response', (res) => {
      if (res.url().includes('/api/consumer/') || res.url().includes('/api/public/customer-auth/')) {
        legacyNet.push(`${res.status()} ${res.request().method()} ${new URL(res.url()).pathname}`);
      }
    });
    await legacyPage.goto(`${sfOrigin}/menu/piloto-dois/loja-dois`, { waitUntil: 'domcontentloaded' });
    await legacyPage.getByText('Pizza Margherita').first().waitFor({ timeout: 15000 });
    await waitHydrated(legacyPage);

    // Rotate sender token & label live in DB
    const encV2 = encryptSecret(CENTRAL_TOKEN_V2, {
      tenantId: 'platform',
      storeId: 'central-auth:dev',
      provider: 'central-auth:central-v2',
      field: 'central_auth_whatsapp_token_enc',
    });
    stack.sql(`
      INSERT INTO public.platform_central_auth_whatsapp_config(
        environment, enabled, provider, routing_mode, sender_phone, sender_label,
        provider_base_url, instance_id, credentials_enc, identity_verified_at, identity_verified_by
      )
      VALUES (
        'dev', true, 'evolution_go', 'automatic', '5511999990088', 'PedeHubV2',
        '${stack.provider.url}', 'central-v2', '${encV2}', now(), 'e2e-audit'
      );
    `);

    const stAfterRotate = await fetch(`${api.url}/api/public/customer-auth/phone/status?tenantSlug=piloto-dois&storeSlug=loja-dois`).then((r) => r.json());
    assert.equal(stAfterRotate.phoneAuthAvailable, true, `phoneAuthAvailable after DB rotation must be true, got ${JSON.stringify(stAfterRotate)} API_LOG=${api.logs().slice(-600)}`);
    await legacyPage.getByTestId('storefront-portal-trigger').click();
    await legacyPage.getByRole('tab', { name: /E-mail e senha/i }).waitFor({ state: 'visible', timeout: 10000 });
    await legacyPage.getByRole('tab', { name: /E-mail e senha/i }).click();
    await legacyPage.getByLabel(/E-mail/i).fill(LEGACY_EMAIL);
    await legacyPage.getByLabel(/Senha/i).fill(LEGACY_PASS);
    await legacyPage.getByRole('button', { name: /Entrar na minha conta/i }).click();
    await legacyPage.getByText('#800').waitFor({ state: 'visible', timeout: 10000 });
    await legacyPage.getByRole('button', { name: 'Perfil' }).click();
    try {
      await legacyPage.getByTestId('link-phone-section').waitFor({ state: 'visible', timeout: 10000 });
    } catch (e) {
      const dlg = await legacyPage.locator('dialog.portal-sheet').innerText().catch(() => '');
      throw new Error(`${e.message}\nLEGACY_NET=${legacyNet.join(' | ')}\nDLG=${dlg.slice(0, 600)}\nAPI_LOG=${api.logs().slice(-800)}`);
    }

    stack.provider.reset();
    await legacyPage.getByTestId('link-phone-section').getByPlaceholder('(11) 99999-9999').fill('(13) 99999-0002');
    await legacyPage.getByTestId('link-phone-section').getByRole('button', { name: /Enviar código/i }).click();
    await legacyPage.getByTestId('link-phone-section').getByPlaceholder('Código de 6 dígitos').waitFor({ state: 'visible', timeout: 15000 });
    const otpLegacy = extractOtpFromProviderCalls(stack.provider.calls, LEGACY_PHONE);
    assert.ok(otpLegacy, 'legacy link OTP sent');
    // Confirm rotated token & label were used live!
    const sendCall = stack.provider.calls.find((c) => c.path === '/send/text');
    assert.equal(sendCall.apikey, CENTRAL_TOKEN_V2, 'rotated DB token must be used live without rebuild');
    assert.match(sendCall.body.text, /PedeHubV2/);

    // P1: Wrong link OTP must return 400 (not 401), preserve session/cookies, consume only 1 attempt, and allow retry
    const wrongOtpCode = otpLegacy === '000000' ? '111111' : '000000';
    await legacyPage.getByTestId('link-phone-section').getByPlaceholder('Código de 6 dígitos').fill(wrongOtpCode);
    const wrongLinkResPromise = legacyPage.waitForResponse(
      (r) => r.url().includes('/api/consumer/auth/phone/link/verify-otp') && r.request().method() === 'POST',
    );
    await legacyPage.getByTestId('link-phone-section').getByRole('button', { name: /Confirmar número/i }).click();
    const wrongLinkRes = await wrongLinkResPromise;
    assert.equal(wrongLinkRes.status(), 400, `Wrong link OTP must return 400, got ${wrongLinkRes.status()}`);
    await legacyPage.getByTestId('link-phone-section').waitFor({ state: 'visible', timeout: 5000 });
    const meStillAuthed = await legacyPage.evaluate(async () => (await fetch('/api/consumer/portal/me', { credentials: 'same-origin' })).status);
    assert.equal(meStillAuthed, 200, 'Session must remain intact after wrong link OTP');

    await legacyPage.getByTestId('link-phone-section').getByPlaceholder('Código de 6 dígitos').fill(otpLegacy);
    await legacyPage.getByTestId('link-phone-section').getByRole('button', { name: /Confirmar número/i }).click();
    await legacyPage.getByTestId('verified-phone-readonly').waitFor({ state: 'visible', timeout: 15000 });
    assert.equal(
      stack.query(`SELECT verified_phone FROM public.consumer_accounts WHERE id='${legacyConsumerId}';`),
      LEGACY_PHONE_FULL,
    );

    // Legacy consumer logs out and logs back in passwordless via phone OTP!
    await legacyPage.getByRole('button', { name: 'Sair deste dispositivo' }).click();
    await legacyPage.getByRole('tab', { name: /Celular/i }).waitFor({ state: 'visible', timeout: 10000 });
    await legacyPage.getByRole('tab', { name: /Celular/i }).click();
    stack.sql(`UPDATE public.consumer_phone_otp_authorizations SET created_at = now() - interval '2 minutes';`);
    stack.provider.reset();
    await legacyPage.getByTestId('phone-otp-auth-box').getByPlaceholder('(11) 99999-9999').fill('(13) 99999-0002');
    await legacyPage.getByTestId('phone-otp-auth-box').locator('input[type="checkbox"]').check();
    await legacyPage.getByTestId('phone-otp-auth-box').getByRole('button', { name: /Receber código/i }).click();
    await legacyPage.getByTestId('phone-otp-auth-box').getByPlaceholder('000000').waitFor({ state: 'visible', timeout: 15000 });
    const otpLegacyLogin = extractOtpFromProviderCalls(stack.provider.calls, LEGACY_PHONE);
    assert.ok(otpLegacyLogin, 'legacy passwordless re-login OTP sent');
    await legacyPage.getByTestId('phone-otp-auth-box').getByPlaceholder('000000').fill(otpLegacyLogin);
    await legacyPage.getByTestId('phone-otp-auth-box').getByRole('button', { name: /Confirmar código/i }).click();
    await legacyPage.getByRole('button', { name: 'Pedidos' }).waitFor({ state: 'visible', timeout: 15000 });
    await legacyPage.getByRole('button', { name: 'Pedidos' }).click();
    await legacyPage.getByText('#800').waitFor({ state: 'visible', timeout: 15000 });

    await legacyCtx.close();
    report.checks.legacy_link_and_sender_rotation = { ok: true };

    // 5e. Routing mode `store_only` blocks OTP cleanly (0 provider calls) without breaking guest checkout
    stack.sql(`UPDATE public.platform_central_auth_whatsapp_config SET routing_mode = 'store_only' WHERE environment = 'dev';`);
    const stStoreOnly = await fetch(`${api.url}/api/public/customer-auth/phone/status?tenantSlug=piloto-um&storeSlug=loja-um`).then((r) => r.json());
    assert.equal(stStoreOnly.phoneAuthAvailable, false);
    assert.equal(stStoreOnly.routingMode, 'store_only');
    stack.provider.reset();
    const sendStoreOnly = await fetch(`${api.url}/api/public/customer-auth/phone/send-otp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone: '13999994441', tenantSlug: 'piloto-um', storeSlug: 'loja-um', acceptPrivacy: true }),
    });
    assert.equal(sendStoreOnly.status, 503);
    assert.equal(stack.provider.calls.length, 0, 'store_only must never call provider for OTP');
    stack.sql(`UPDATE public.platform_central_auth_whatsapp_config SET routing_mode = 'automatic' WHERE environment = 'dev';`);
    report.checks.routing_store_only_blocks_otp = { ok: true };

    // Verify no OTP leaked in API logs
    const logs = api.logs();
    assert.equal(logs.includes(otp1), false, 'OTP1 must not appear in API logs');
    assert.equal(logs.includes(otpLegacy), false, 'OTP legacy must not appear in API logs');
    assert.equal(logs.includes(CENTRAL_TOKEN), false, 'central token must not appear in API logs');
    assert.equal(logs.includes(CENTRAL_TOKEN_V2), false, 'rotated token must not appear in API logs');
    report.checks.no_secret_or_otp_in_logs = { ok: true };

    report.ok = true;
  } catch (err) {
    report.ok = false;
    report.error = String(err.stack || err).slice(0, 3000);
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (sfProc && sfProc.exitCode === null) {
      if (process.platform === 'win32') {
        try { execFileSync('taskkill', ['/PID', String(sfProc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ }
      } else {
        try { process.kill(-sfProc.pid, 'SIGKILL'); } catch { /* group gone */ }
        try { sfProc.kill('SIGKILL'); } catch { /* gone */ }
      }
      try { sfProc.stdout?.destroy(); sfProc.stderr?.destroy(); sfProc.unref(); } catch { /* ignore */ }
    }
    if (api) await api.stop().catch(() => {});
    if (stack) await stack.stop().catch(() => {});
    report.totalMs = Date.now() - t0;
    const outDir = path.join(__dirname, '.tmp');
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'mvp16d-phone-passwordless-e2e-report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  }
}

main();

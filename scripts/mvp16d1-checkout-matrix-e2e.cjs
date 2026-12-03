#!/usr/bin/env node
'use strict';
/**
 * MVP-16D.1 P0 Checkout Matrix E2E:
 * PostgreSQL 17.11 (54 migrations) + PostgREST + Real NestJS API + Real Storefront + Playwright.
 * Covers all 16 scenarios from the MVP-16D.1 P0 checkout addendum.
 */
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { chromium } = require('@playwright/test');

const root = path.resolve(__dirname, '..');
const JWT_SECRET = 'mvp16d1-checkout-matrix-jwt-secret-32chars';

function exec(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024, ...opts });
}

function signJwt(payload) {
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const h = b64({ alg: 'HS256', typ: 'JWT' });
  const p = b64(payload);
  const s = crypto.createHmac('sha256', JWT_SECRET).update(`${h}.${p}`).digest('base64url');
  return `${h}.${p}.${s}`;
}

async function waitReady(fn, label, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return;
    } catch { }
    await new Promise((r) => setTimeout(r, 400));
  }
  const resolvedLabel = typeof label === 'function' ? label() : label;
  throw new Error(`Timeout waiting for ${resolvedLabel}`);
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function main() {
  const pgContainer = `mvp16d1-chk-pg-${process.pid}`;
  const pgrstContainer = `mvp16d1-chk-pgrst-${process.pid}`;
  const netName = `mvp16d1-chk-net-${process.pid}`;
  const dbName = 'postgres';
  const PORT_PGRST = await getFreePort();
  const PORT_PROXY = await getFreePort();
  const PORT_API = await getFreePort();
  const PORT_SF = await getFreePort();

  let proxyServer;
  let apiProc;
  let sfProc;
  let browser;

  try {
    exec('docker', ['network', 'create', netName]);
    exec('docker', [
      'run', '-d', '--name', pgContainer, '--network', netName,
      '-e', 'POSTGRES_PASSWORD=postgres',
      '-e', 'POSTGRES_DB=postgres',
      'supabase/postgres:17.11.0.011',
    ]);

    const psql = (sql, db = dbName) =>
      exec('docker', ['exec', '-i', pgContainer, 'psql', '-U', 'supabase_admin', '-d', db, '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
        input: sql,
      }).trim();

    let stable = 0;
    for (let i = 0; i < 60; i++) {
      try {
        const res = exec('docker', ['exec', pgContainer, 'pg_isready', '-U', 'supabase_admin', '-d', 'postgres']);
        if (res.includes('accepting connections') && psql('SELECT 1;', 'postgres') === '1') {
          stable += 1;
          if (stable >= 3) break;
        }
      } catch {
        stable = 0;
      }
      await new Promise((r) => setTimeout(r, 1500));
    }

    psql(`
      CREATE SCHEMA IF NOT EXISTS storage;
      CREATE TABLE IF NOT EXISTS storage.buckets (
        id text PRIMARY KEY,
        name text NOT NULL,
        public boolean DEFAULT false,
        file_size_limit bigint,
        allowed_mime_types text[]
      );
      CREATE TABLE IF NOT EXISTS storage.objects (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        bucket_id text,
        name text,
        owner uuid,
        created_at timestamptz DEFAULT now(),
        metadata jsonb
      );
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    `);
    const migDir = path.join(root, 'supabase', 'migrations');
    const migFiles = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
    assert.ok(migFiles.length >= 55, `Expected at least 55 migrations, got ${migFiles.length}`);
    for (const f of migFiles) {
      psql(fs.readFileSync(path.join(migDir, f), 'utf8'));
    }
    psql(`ALTER ROLE authenticator WITH LOGIN PASSWORD 'postgres';`, 'postgres');

    exec('docker', [
      'run', '-d', '--name', pgrstContainer, '--network', netName,
      '-p', `127.0.0.1:${PORT_PGRST}:3000`,
      '-e', `PGRST_DB_URI=postgres://authenticator:postgres@${pgContainer}:5432/${dbName}`,
      '-e', 'PGRST_DB_SCHEMAS=public,storage',
      '-e', 'PGRST_DB_ANON_ROLE=anon',
      '-e', `PGRST_JWT_SECRET=${JWT_SECRET}`,
      'postgrest/postgrest:v14.18',
    ]);
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_PGRST}/`)).ok, 'PostgREST');

    // Seed 2 stores: Store 1 (Legacy zones), Store 2 (Geographic areas + Online Pix)
    const tId = 'aaaaaaaa-0000-4000-8000-000000000001';
    const sZoneId = 'aaaaaaaa-0000-4000-8000-000000000002';
    const sGeoId = 'aaaaaaaa-0000-4000-8000-000000000003';
    const ownerId = 'aaaaaaaa-0000-4000-8000-000000000004';
    const consAuthId = 'aaaaaaaa-0000-4000-8000-000000000005';
    const consId = 'aaaaaaaa-0000-4000-8000-000000000006';
    const catId = 'aaaaaaaa-0000-4000-8000-000000000007';
    const prodId = 'aaaaaaaa-0000-4000-8000-000000000008';
    const varId = 'aaaaaaaa-0000-4000-8000-000000000009';
    const grpId = 'aaaaaaaa-0000-4000-8000-000000000010';
    const optId = 'aaaaaaaa-0000-4000-8000-000000000011';
    const zoneId = 'aaaaaaaa-0000-4000-8000-000000000012';
    const areaId = 'aaaaaaaa-0000-4000-8000-000000000013';
    const quoteId = 'aaaaaaaa-0000-4000-8000-000000000014';
    const rewardId = 'aaaaaaaa-0000-4000-8000-000000000015';
    const histCustId = 'aaaaaaaa-0000-4000-8000-000000000016';
    const consCustId = 'aaaaaaaa-0000-4000-8000-000000000017';

    psql(`
      INSERT INTO auth.users(id, email) VALUES
        ('${ownerId}', 'owner@matrix.local'),
        ('${consAuthId}', 'cons@matrix.local');
      INSERT INTO public.profiles(id, full_name, email) VALUES ('${ownerId}', 'Owner Matrix', 'owner@matrix.local');
      INSERT INTO public.tenants(id, name, slug, status) VALUES ('${tId}', 'Matrix Biz', 'matrix-biz', 'active');
      INSERT INTO public.subscriptions(tenant_id, plan_id, status)
      VALUES ('${tId}', 'c0000000-0000-0000-0000-000000000003', 'active');
      INSERT INTO public.stores(id, tenant_id, name, slug, status) VALUES
        ('${sZoneId}', '${tId}', 'Loja Zona', 'loja-zona', 'active'),
        ('${sGeoId}', '${tId}', 'Loja Geo', 'loja-geo', 'active');
      INSERT INTO public.tenant_memberships(tenant_id, user_id, role_id, status)
      SELECT '${tId}', '${ownerId}', id, 'active' FROM public.roles WHERE code = 'owner';
      INSERT INTO public.store_order_settings(tenant_id, store_id, delivery_enabled, pickup_enabled, cash_enabled, card_enabled, pix_enabled) VALUES
        ('${tId}', '${sZoneId}', true, true, true, true, true),
        ('${tId}', '${sGeoId}', true, true, true, true, true)
      ON CONFLICT (tenant_id, store_id) DO UPDATE SET delivery_enabled = true, pickup_enabled = true, cash_enabled = true, card_enabled = true, pix_enabled = true;
      INSERT INTO public.store_operating_status(tenant_id, store_id, schedule_enforced, manual_override, is_paused) VALUES
        ('${tId}', '${sZoneId}', false, 'none', false),
        ('${tId}', '${sGeoId}', false, 'none', false)
      ON CONFLICT (store_id) DO UPDATE SET schedule_enforced = false, manual_override = 'none', is_paused = false;
      INSERT INTO public.delivery_zones(id, tenant_id, store_id, name, fee_cents, active) VALUES
        ('${zoneId}', '${tId}', '${sZoneId}', 'Centro', 500, true);
      INSERT INTO public.delivery_area_modes(tenant_id, store_id, mode) VALUES ('${tId}', '${sGeoId}', 'SHADOW');
      INSERT INTO public.delivery_areas(id, tenant_id, store_id, name, effect, kind, center, radius_meters, geometry, priority, fee_cents, active, version, created_by)
      VALUES (
        '${areaId}', '${tId}', '${sGeoId}', 'Raio Centro', 'allow', 'radius',
        extensions.ST_SetSRID(extensions.ST_MakePoint(-46.6565, -23.5614), 4326),
        5000,
        NULL,
        1, 700, true, 1, '${ownerId}'
      );
      INSERT INTO public.delivery_quotes(
        id, tenant_id, store_id, mode, address_hash, normalized_address,
        geocoded_longitude, geocoded_latitude, geocode_provider, geocode_precision,
        covered, decision, area_id, area_name, rule_kind, rule_version, priority, fee_cents, expires_at
      ) VALUES (
        '${quoteId}', '${tId}', '${sGeoId}', 'SHADOW',
        '${crypto.createHash('sha256').update(JSON.stringify({ city: 'são paulo', complement: '', neighborhood: 'bela vista', number: '100', state: 'sp', street: 'av paulista', zipCode: '01310100' })).digest('hex')}',
        '{"city":"são paulo","complement":"","neighborhood":"bela vista","number":"100","state":"sp","street":"av paulista","zipCode":"01310100"}'::jsonb,
        -46.6565, -23.5614, 'geoapify', 'rooftop',
        true, 'allowed', '${areaId}', 'Raio Centro', 'radius', 1, 1, 700, now() + interval '10 minutes'
      );

      INSERT INTO public.catalog_categories(id, tenant_id, name, slug, position, active) VALUES ('${catId}', '${tId}', 'Lanches', 'lanches', 0, true);
      INSERT INTO public.catalog_products(id, tenant_id, category_id, name, description, status) VALUES ('${prodId}', '${tId}', '${catId}', 'Burger Matrix', 'Blend 180g', 'active');
      INSERT INTO public.catalog_variants(id, tenant_id, product_id, name, price_cents, position, active) VALUES ('${varId}', '${tId}', '${prodId}', 'Padrão', 2500, 0, true);
      INSERT INTO public.catalog_store_variants(tenant_id, store_id, product_id, variant_id, available) VALUES
        ('${tId}', '${sZoneId}', '${prodId}', '${varId}', true),
        ('${tId}', '${sGeoId}', '${prodId}', '${varId}', true);
      INSERT INTO public.catalog_modifier_groups(id, tenant_id, name, min_quantity, max_quantity, free_quantity, max_per_option, position, active) VALUES ('${grpId}', '${tId}', 'Adicionais', 0, 2, 0, 1, 0, true);
      INSERT INTO public.catalog_modifier_options(id, tenant_id, group_id, name, price_cents, active) VALUES ('${optId}', '${tId}', '${grpId}', 'Bacon Extra', 400, true);
      INSERT INTO public.catalog_product_groups(tenant_id, product_id, group_id) VALUES ('${tId}', '${prodId}', '${grpId}');

      INSERT INTO public.coupons(tenant_id, store_id, code, name, discount_type, discount_value, min_order_cents, applies_to_fulfillment, first_order_only, max_total_uses, max_uses_per_customer, active)
      VALUES ('${tId}', '${sZoneId}', 'MATRIX10', '10% Matrix', 'percentage', 10, 1000, 'both', false, 50, 10, true);

      -- Historical guest customer
      INSERT INTO public.customers(id, tenant_id, name, phone) VALUES ('${histCustId}', '${tId}', 'Histórico Antigo', '11911112222');

      -- Authenticated consumer + GoTrue session row for ConsumerAuthGuard + cashback + loyalty points
      CREATE TABLE IF NOT EXISTS auth.sessions (
        id uuid PRIMARY KEY,
        user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
        created_at timestamptz NOT NULL DEFAULT now(),
        not_after timestamptz
      );
      CREATE TABLE IF NOT EXISTS auth.refresh_tokens (
        id bigserial PRIMARY KEY,
        session_id uuid REFERENCES auth.sessions(id) ON DELETE CASCADE,
        token text,
        revoked boolean NOT NULL DEFAULT false
      );
      ALTER TABLE auth.refresh_tokens
        ADD COLUMN IF NOT EXISTS session_id uuid REFERENCES auth.sessions(id) ON DELETE CASCADE;
      INSERT INTO auth.users(id, email) VALUES ('${consAuthId}', 'cons@matrix.local') ON CONFLICT (id) DO NOTHING;
      INSERT INTO auth.sessions(id, user_id, created_at) VALUES ('bbbbbbbb-0000-4000-8000-000000000001', '${consAuthId}', now()) ON CONFLICT (id) DO NOTHING;
      INSERT INTO auth.refresh_tokens(session_id, token, revoked) VALUES ('bbbbbbbb-0000-4000-8000-000000000001', 'rt-cons-matrix', false);
      INSERT INTO public.consumer_accounts(id, auth_user_id, full_name, email, phone, email_verified, privacy_accepted_at, status)
      VALUES ('${consId}', '${consAuthId}', 'Consumidor Matrix', 'cons@matrix.local', '11922223333', true, now(), 'active');
      INSERT INTO public.identity_classifications(auth_user_id, identity_kind, status)
      VALUES ('${consAuthId}', 'consumer', 'active');
      INSERT INTO public.customers(id, tenant_id, consumer_account_id, name, phone)
      VALUES ('${consCustId}', '${tId}', '${consId}', 'Consumidor Matrix', '11922223333');
      INSERT INTO public.cashback_settings(tenant_id, store_id, enabled, percent_bps, min_order_cents, max_cashback_per_order_cents, allow_with_coupon)
      VALUES ('${tId}', '${sZoneId}', true, 500, 1000, 5000, true);
      INSERT INTO public.cashback_transactions(tenant_id, store_id, customer_id, type, amount_cents, remaining_cents, idempotency_key, description)
      VALUES ('${tId}', '${sZoneId}', '${consCustId}', 'earn', 500, 500, 'seed-cb-1', 'Saldo inicial');
      INSERT INTO public.loyalty_points_settings(tenant_id, store_id, enabled, points_per_real, min_points_to_redeem)
      VALUES ('${tId}', '${sZoneId}', true, 1, 10);
      INSERT INTO public.loyalty_rewards(id, tenant_id, store_id, name, points_cost, discount_cents, active)
      VALUES ('${rewardId}', '${tId}', '${sZoneId}', 'Desconto R$ 3', 10, 300, true);
      INSERT INTO public.loyalty_points_transactions(tenant_id, store_id, customer_id, type, points, remaining_points, idempotency_key, description)
      VALUES ('${tId}', '${sZoneId}', '${consCustId}', 'earn', 20, 20, 'seed-pts-1', 'Pontos iniciais');
    `);

    const serviceJwt = signJwt({ role: 'service_role', iss: 'supabase', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 });
    const ownerJwt = signJwt({ sub: ownerId, aud: 'authenticated', role: 'authenticated', email: 'owner@matrix.local', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 });
    const consJwt = signJwt({ sub: consAuthId, session_id: 'bbbbbbbb-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated', email: 'cons@matrix.local', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 });

    proxyServer = http.createServer(async (req, res) => {
      const url = new URL(req.url, `http://127.0.0.1:${PORT_PROXY}`);
      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      const body = Buffer.concat(chunks);

      if (url.pathname.startsWith('/rest/v1/')) {
        const target = `http://127.0.0.1:${PORT_PGRST}/${url.pathname.slice('/rest/v1/'.length)}${url.search}`;
        const headers = { ...req.headers };
        delete headers.host;
        const pRes = await fetch(target, { method: req.method, headers, body: body.length ? body : undefined });
        const pBuf = Buffer.from(await pRes.arrayBuffer());
        res.statusCode = pRes.status;
        pRes.headers.forEach((v, k) => {
          if (k.toLowerCase() !== 'content-encoding' && k.toLowerCase() !== 'transfer-encoding') res.setHeader(k, v);
        });
        return res.end(pBuf);
      }

      if (url.pathname === '/auth/v1/user' && req.method === 'GET') {
        const auth = String(req.headers.authorization || '');
        const token = auth.replace(/^Bearer\s+/i, '');
        const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ id: payload.sub, email: payload.email, email_confirmed_at: new Date().toISOString(), role: 'authenticated', aud: 'authenticated' }));
      }

      if (url.pathname.startsWith('/geoapify/')) {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({
          type: 'FeatureCollection',
          features: [{
            geometry: { type: 'Point', coordinates: [-46.6565, -23.5614] },
            properties: {
              result_type: 'building',
              rank: { confidence: 1 },
              postcode: '01310100',
              street: 'Avenida Paulista',
              housenumber: '100',
              suburb: 'Bela Vista',
              city: 'São Paulo',
              state_code: 'SP',
            },
          }],
        }));
      }

      if (url.pathname === '/mp/oauth/token' && req.method === 'POST') {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({
          access_token: 'APP_USR-matrix-token',
          token_type: 'Bearer',
          expires_in: 21600,
          scope: 'read write',
          user_id: 777001,
          refresh_token: 'TG-matrix-refresh',
          live_mode: false,
        }));
      }

      if (url.pathname === '/mp/users/me' && req.method === 'GET') {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ id: 777001, tags: ['test_user'] }));
      }

      if (url.pathname === '/mp/v1/payments' && req.method === 'POST') {
        const parsed = JSON.parse(body.toString('utf8') || '{}');
        res.statusCode = 201;
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({
          id: 900123,
          status: 'pending',
          status_detail: 'pending_waiting_transfer',
          transaction_amount: parsed.transaction_amount ?? 32,
          currency_id: 'BRL',
          payment_method_id: 'pix',
          external_reference: parsed.external_reference,
          collector_id: 777001,
          live_mode: false,
          date_of_expiration: parsed.date_of_expiration,
          point_of_interaction: {
            transaction_data: {
              qr_code: '00020126580014br.gov.bcb.pix0136matrix-sim-pix',
              qr_code_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
              ticket_url: 'https://www.mercadopago.com.br/payments/900123/ticket',
            },
          },
        }));
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'not_found' }));
    });
    await new Promise((r) => proxyServer.listen(PORT_PROXY, '127.0.0.1', r));

    apiProc = spawn('node', ['apps/api/dist/main.js'], {
      cwd: root,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        APP_ENV: 'test',
        PORT: String(PORT_API),
        CORS_ORIGINS: `http://127.0.0.1:${PORT_SF}`,
        SUPABASE_URL: `http://127.0.0.1:${PORT_PROXY}`,
        SUPABASE_ANON_KEY: serviceJwt,
        SUPABASE_PUBLISHABLE_KEY: serviceJwt,
        SUPABASE_SERVICE_ROLE_KEY: serviceJwt,
        SUPABASE_SECRET_KEY: serviceJwt,
        SUPABASE_JWT_SECRET: JWT_SECRET,
        GEOAPIFY_API_KEY: 'test-geo-key',
        GEOAPIFY_BASE_URL: `http://127.0.0.1:${PORT_PROXY}/geoapify`,
        PAYMENTS_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        MERCADO_PAGO_CLIENT_ID: 'mp-client-matrix',
        MERCADO_PAGO_CLIENT_SECRET: 'mp-secret-matrix',
        MERCADO_PAGO_REDIRECT_URI: 'https://pedehub.vercel.app/integrations/mercadopago/callback',
        MERCADO_PAGO_WEBHOOK_SECRET: 'mp-webhook-matrix-secret',
        MERCADO_PAGO_API_BASE_URL: `http://127.0.0.1:${PORT_PROXY}/mp`,
        ONLINE_PIX_CHECKOUT_ENABLED: 'true',
        ONLINE_PIX_ENVIRONMENT: 'sandbox',
        WEB_PUSH_ENABLED: 'false',
        WEB_PUSH_WORKER_ENABLED: 'false',
        FINANCE_LEDGER_POSTING_ENABLED: 'false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let apiLogs = '';
    apiProc.stdout.on('data', (c) => (apiLogs += c.toString()));
    apiProc.stderr.on('data', (c) => (apiLogs += c.toString()));
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_API}/api/health/ready`)).ok, () => `API (${apiLogs.slice(-800)})`, 60000);

    const base = `http://127.0.0.1:${PORT_API}/api`;
    const postGuestOrder = async (storeSlug, payload) => {
      const r = await fetch(`${base}/public/menu/matrix-biz/${storeSlug}/orders`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return { status: r.status, body: await r.json().catch(() => null) };
    };

    // 1. Regression: invalid changeForCents ("null" / < total) returns specific error message
    const badChange = await postGuestOrder('loja-zona', {
      idempotencyKey: crypto.randomUUID(),
      expectedSubtotalCents: 2500,
      customer: { name: 'Teste', phone: '11900001111' },
      fulfillmentType: 'pickup',
      paymentMethod: 'cash',
      changeForCents: 1000,
      items: [{ productId: prodId, variantId: varId, quantity: 1, selections: [] }],
    });
    assert.equal(badChange.status, 400);
    assert.match(badChange.body.message, /troco/i, 'invalid_change_amount must return specific message');

    // 2. Regression: invalid Zod field returns specific field label
    const badPhone = await postGuestOrder('loja-zona', {
      idempotencyKey: crypto.randomUUID(),
      expectedSubtotalCents: 2500,
      customer: { name: 'Teste', phone: '123' },
      fulfillmentType: 'pickup',
      paymentMethod: 'cash',
      items: [{ productId: prodId, variantId: varId, quantity: 1, selections: [] }],
    });
    assert.equal(badPhone.status, 400);
    assert.match(badPhone.body.message, /Telefone/i, 'Zod error must identify the failing field');

    // 3. Guest pickup + cash without change + idempotent replay + concurrent double click
    const idemPickup = crypto.randomUUID();
    const pickupPayload = {
      idempotencyKey: idemPickup,
      expectedSubtotalCents: 2500,
      customer: { name: 'Visitante Retirada', phone: '11933334444' },
      fulfillmentType: 'pickup',
      paymentMethod: 'cash',
      items: [{ productId: prodId, variantId: varId, quantity: 1, selections: [] }],
    };
    const [p1, p2] = await Promise.all([postGuestOrder('loja-zona', pickupPayload), postGuestOrder('loja-zona', pickupPayload)]);
    assert.equal(p1.status, 201);
    assert.equal(p2.status, 201);
    assert.equal(p1.body.id, p2.body.id, 'Double-click concurrent requests must return same order ID');

    // 4. Guest delivery by legacy zone + card + modifiers + coupon + historical customer phone
    const delivZone = await postGuestOrder('loja-zona', {
      idempotencyKey: crypto.randomUUID(),
      expectedSubtotalCents: 2900,
      customer: { name: 'Histórico Atualizado', phone: '11911112222' },
      fulfillmentType: 'delivery',
      deliveryZoneId: zoneId,
      deliveryAddress: { zipCode: '01310100', street: 'Av Paulista', number: '100', neighborhood: 'Bela Vista', city: 'São Paulo', state: 'SP' },
      paymentMethod: 'card',
      couponCode: 'MATRIX10',
      items: [{ productId: prodId, variantId: varId, quantity: 1, selections: [{ optionId: optId, quantity: 1 }] }],
    });
    assert.equal(delivZone.status, 201, `Delivery zone failed: ${JSON.stringify(delivZone.body)}`);
    assert.equal(delivZone.body.deliveryFeeCents, 500);
    assert.equal(delivZone.body.discountCents, 290);

    // 5. Guest pickup + cash WITH change + pix at delivery
    const cashWithChange = await postGuestOrder('loja-zona', {
      idempotencyKey: crypto.randomUUID(),
      expectedSubtotalCents: 2500,
      customer: { name: 'Dinheiro Troco', phone: '11944445555' },
      fulfillmentType: 'pickup',
      paymentMethod: 'cash',
      changeForCents: 5000,
      items: [{ productId: prodId, variantId: varId, quantity: 1, selections: [] }],
    });
    assert.equal(cashWithChange.status, 201);

    const pixOffline = await postGuestOrder('loja-zona', {
      idempotencyKey: crypto.randomUUID(),
      expectedSubtotalCents: 2500,
      customer: { name: 'Pix Offline', phone: '11955556666' },
      fulfillmentType: 'pickup',
      paymentMethod: 'pix',
      items: [{ productId: prodId, variantId: varId, quantity: 1, selections: [] }],
    });
    assert.equal(pixOffline.status, 201);

    // 5b. Geographic delivery checkout via real HTTP /delivery-quote + /orders + simulated Online Pix charge
    const quoteRes = await fetch(`${base}/public/menu/matrix-biz/loja-geo/delivery-quote`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        address: { zipCode: '01310100', street: 'Av Paulista', number: '100', neighborhood: 'Bela Vista', city: 'São Paulo', state: 'SP' },
      }),
    });
    assert.equal(quoteRes.status, 201);
    const quoteBody = await quoteRes.json();
    assert.equal(quoteBody.covered, true);
    assert.equal(quoteBody.feeCents, 700);

    // Enable online Pix via simulated Mercado Pago OAuth for loja-geo
    const oauthStartRes = await fetch(`${base}/payments/online/providers/mercado_pago/oauth/start`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerJwt}`, 'x-tenant-id': tId, 'x-store-id': sGeoId, 'content-type': 'application/json' },
      body: JSON.stringify({ environment: 'sandbox' }),
    });
    assert.equal(oauthStartRes.status, 201);
    const { state: mpState } = await oauthStartRes.json();
    const oauthDoneRes = await fetch(`${base}/payments/online/providers/mercado_pago/oauth/complete`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerJwt}`, 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'MP-MATRIX', state: mpState }),
    });
    const oauthDoneBody = await oauthDoneRes.json().catch(() => null);
    assert.equal(oauthDoneRes.status, 201, `oauthDone failed: ${JSON.stringify(oauthDoneBody)}`);
    const mpCfgRes = await fetch(`${base}/payments/online/providers/mercado_pago/configure`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerJwt}`, 'x-tenant-id': tId, 'x-store-id': sGeoId, 'content-type': 'application/json' },
      body: JSON.stringify({ environment: 'sandbox', pixEnabled: true }),
    });
    assert.equal(mpCfgRes.status, 201);

    const geoOrder = await postGuestOrder('loja-geo', {
      idempotencyKey: crypto.randomUUID(),
      expectedSubtotalCents: 2500,
      customer: { name: 'Geo Visitante', phone: '11977778888' },
      fulfillmentType: 'delivery',
      deliveryQuoteId: quoteBody.quoteId,
      expectedDeliveryFeeCents: quoteBody.feeCents,
      deliveryAddress: { zipCode: '01310100', street: 'Av Paulista', number: '100', neighborhood: 'Bela Vista', city: 'São Paulo', state: 'SP' },
      paymentMethod: 'pix',
      items: [{ productId: prodId, variantId: varId, quantity: 1, selections: [] }],
    });
    assert.equal(geoOrder.status, 201, `Geo order HTTP failed: ${JSON.stringify(geoOrder.body)}`);
    assert.equal(geoOrder.body.deliveryFeeCents, 700);
    assert.equal(geoOrder.body.totalCents, 3200);

    const pixChargeRes = await fetch(`${base}/public/orders/${geoOrder.body.publicToken}/pix-charge`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ payerEmail: 'geo@matrix.local' }),
    });
    assert.equal(pixChargeRes.status, 201);
    const pixChargeBody = await pixChargeRes.json();
    assert.ok(pixChargeBody.charge?.qrCodePayload && pixChargeBody.charge.qrCodePayload.includes('matrix-sim-pix'));

    // 6. Verify order tracking & merchant admin visibility
    const trackRes = await fetch(`${base}/public/orders/${delivZone.body.publicToken}`);
    assert.equal(trackRes.status, 200);
    const adminOrdersRes = await fetch(`${base}/orders`, {
      headers: { authorization: `Bearer ${ownerJwt}`, 'x-tenant-id': tId, 'x-store-id': sZoneId },
    });
    assert.equal(adminOrdersRes.status, 200);
    const adminOrders = await adminOrdersRes.json();
    assert.ok(adminOrders.items.some((o) => o.id === delivZone.body.id), 'Order must be visible in merchant manager');

    // 7. Authenticated consumer checkout with cashback & loyalty points via real HTTP /customer-portal route
    const postConsumerOrder = async (payload) => {
      const r = await fetch(`${base}/customer-portal/menu/matrix-biz/loja-zona/orders`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${consJwt}` },
        body: JSON.stringify(payload),
      });
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    const cbOrder = await postConsumerOrder({
      idempotencyKey: crypto.randomUUID(),
      expectedSubtotalCents: 2500,
      customer: { name: 'Consumidor Matrix', phone: '11922223333' },
      fulfillmentType: 'pickup',
      paymentMethod: 'pix',
      cashbackRedeemedCents: 500,
      items: [{ productId: prodId, variantId: varId, quantity: 1, selections: [] }],
    });
    assert.equal(cbOrder.status, 201, `Auth cashback order failed: ${JSON.stringify(cbOrder.body)}`);
    assert.equal(cbOrder.body.cashbackRedeemedCents, 500);
    assert.equal(cbOrder.body.totalCents, 2000);

    const ptsOrder = await postConsumerOrder({
      idempotencyKey: crypto.randomUUID(),
      expectedSubtotalCents: 2500,
      customer: { name: 'Consumidor Matrix', phone: '11922223333' },
      fulfillmentType: 'pickup',
      paymentMethod: 'card',
      pointsRewardId: rewardId,
      items: [{ productId: prodId, variantId: varId, quantity: 1, selections: [] }],
    });
    assert.equal(ptsOrder.status, 201, `Auth points order failed: ${JSON.stringify(ptsOrder.body)}`);
    assert.equal(ptsOrder.body.pointsRedeemed, 10);
    assert.equal(ptsOrder.body.totalCents, 2200);

    // 8. Start real Storefront & run Playwright full UI flow:
    // Cart -> Checkout -> Invalid change ("50,00" -> wait, "50,00" is valid R$ 50 = 5000 cents! Test "1,00" < total -> error, cart preserved -> fix to "50,00" -> Confirmed -> Tracking!)
    const sfNextBin = path.join(root, 'apps', 'storefront', 'node_modules', 'next', 'dist', 'bin', 'next');
    sfProc = spawn('node', [sfNextBin, 'start', '-H', '127.0.0.1', '-p', String(PORT_SF)], {
      cwd: path.join(root, 'apps', 'storefront'),
      env: {
        ...process.env,
        NODE_ENV: 'production',
        NEXT_PUBLIC_API_URL: base,
        STOREFRONT_INTERNAL_API_URL: base,
        NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${PORT_PROXY}`,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: serviceJwt,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_SF}/menu/matrix-biz/loja-zona`)).status === 200, 'Storefront');

    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.route('http://localhost:3001/api/**', async (route) => {
      const req = route.request();
      const targetUrl = req.url().replace('http://localhost:3001/api', base);
      const headers = { ...req.headers() };
      delete headers.host;
      const upstream = await fetch(targetUrl, {
        method: req.method(),
        headers,
        body: req.postDataBuffer() ?? undefined,
      });
      const buf = Buffer.from(await upstream.arrayBuffer());
      const resHeaders = {};
      upstream.headers.forEach((v, k) => {
        if (k.toLowerCase() !== 'content-encoding' && k.toLowerCase() !== 'transfer-encoding') {
          resHeaders[k] = v;
        }
      });
      await route.fulfill({ status: upstream.status, headers: resHeaders, body: buf });
    });
    await page.goto(`http://127.0.0.1:${PORT_SF}/menu/matrix-biz/loja-zona`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.locator('button.product', { hasText: 'Burger Matrix' }).click({ timeout: 60000 });
    await page.getByRole('button', { name: /Adicionar/i }).click();
    await page.getByRole('button', { name: /Sacola \(1\)/i }).click();
    await page.getByRole('button', { name: 'Finalizar pedido' }).click();
    await page.locator('input[name="name"]').fill('Playwright Checkout');
    await page.locator('input[name="phone"]').fill('11966667777');
    // Regression: "1,00" (< total) fails with specific message, cart and form preserved
    await page.locator('input[name="changeForCents"]').fill('1,00');
    await page.getByRole('button', { name: 'Confirmar pedido' }).click();
    await page.getByText(/maior ou igual ao total/i).first().waitFor();
    assert.equal(await page.locator('input[name="name"]').inputValue(), 'Playwright Checkout');

    // Regression: "50,00" (R$ 50,00 -> 5000 cents) displays calculated change R$ 25,00 and confirms order
    await page.locator('input[name="changeForCents"]').fill('50,00');
    await page.getByTestId('calculated-change').waitFor();
    const changeText = await page.getByTestId('calculated-change').textContent();
    assert.match(changeText || '', /25,00/);
    await page.getByRole('button', { name: 'Confirmar pedido' }).click();
    await page.getByText('Seu pedido foi enviado para a loja.').waitFor();
    const orderLink = await page.getByRole('link', { name: /Acompanhar pedido/i }).getAttribute('href');
    assert.ok(orderLink && orderLink.includes('/order/'));
    await page.goto(`http://127.0.0.1:${PORT_SF}${orderLink}`, { waitUntil: 'networkidle' });
    await page.getByText('Burger Matrix').waitFor();

    console.log('MVP16D1_CHECKOUT_MATRIX_E2E_PASS');
  } finally {
    if (browser) await browser.close();
    if (sfProc) sfProc.kill();
    if (apiProc) apiProc.kill();
    if (proxyServer) proxyServer.close();
    try { exec('docker', ['rm', '-f', pgrstContainer], { stdio: 'ignore' }); } catch { }
    try { exec('docker', ['rm', '-f', pgContainer], { stdio: 'ignore' }); } catch { }
    try { exec('docker', ['network', 'rm', netName], { stdio: 'ignore' }); } catch { }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

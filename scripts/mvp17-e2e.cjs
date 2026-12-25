#!/usr/bin/env node
'use strict';
/**
 * MVP-17 Dedicated Playwright E2E Suite:
 * PostgreSQL 17.11 (56 migrations) + PostgREST + Auth/Storage Proxy + Real NestJS API
 * + Real Next.js Merchant Web + Real Next.js Storefront + Playwright Chromium.
 */
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('@playwright/test');

const root = path.resolve(__dirname, '..');
const evidenceDir = process.env.MVP17_E2E_EVIDENCE_DIR || path.join(os.tmpdir(), `mvp17-e2e-${process.pid}`);
const JWT_SECRET = 'mvp17-e2e-jwt-secret-minimum-32-characters';
const { publicKey: rsaPub, privateKey: rsaPriv } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwkPub = { ...rsaPub.export({ format: 'jwk' }), kid: 'e2e-key', alg: 'RS256', use: 'sig' };
const MW_NEXT_BIN = path.join(root, 'apps', 'merchant-web', 'node_modules', 'next', 'dist', 'bin', 'next');
const SF_NEXT_BIN = path.join(root, 'apps', 'storefront', 'node_modules', 'next', 'dist', 'bin', 'next');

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

function signRsJwt(payload) {
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const signingInput = `${b64({ alg: 'RS256', typ: 'JWT', kid: 'e2e-key' })}.${b64(payload)}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(signingInput), rsaPriv).toString('base64url');
  return `${signingInput}.${sig}`;
}

async function waitReady(fn, label, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  const msg = typeof label === 'function' ? label() : label;
  throw new Error(`Timeout waiting for ${msg}`);
}

async function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function main() {
  const PORT_PGRST = await getFreePort();
  const PORT_PROXY = await getFreePort();
  const PORT_API = await getFreePort();
  const PORT_MW = await getFreePort();
  const PORT_SF = await getFreePort();
  const PORT_MOBILE = await getFreePort();

  const netName = `mvp17-e2e-net-${process.pid}`;
  const pgContainer = `mvp17-e2e-pg-${process.pid}`;
  const pgrstContainer = `mvp17-e2e-pgrst-${process.pid}`;
  const dbName = 'postgres';

  let proxyServer;
  let apiProc;
  let mwProc;
  let sfProc;
  let browser;

  const psql = (sql, db = dbName) =>
    exec(
      'docker',
      ['exec', '-i', pgContainer, 'psql', '-U', 'supabase_admin', '-d', db, '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'],
      { input: sql },
    ).trim();

  try {
    exec('docker', ['network', 'create', netName]);
    exec('docker', [
      'run', '-d', '--name', pgContainer, '--network', netName,
      '-e', 'POSTGRES_PASSWORD=postgres',
      'supabase/postgres:17.11.0.011',
    ]);

    let stable = 0;
    for (let i = 0; i < 60; i++) {
      try {
        const r = exec('docker', ['exec', pgContainer, 'pg_isready', '-U', 'supabase_admin', '-d', 'postgres']);
        const health = exec('docker', ['inspect', '--format', '{{.State.Health.Status}}', pgContainer]).trim();
        if (health === 'healthy' && r.includes('accepting connections') && psql('SELECT 1;', 'postgres').trim() === '1') {
          stable += 1;
          if (stable >= 3) break;
        }
      } catch {
        stable = 0;
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    if (stable < 3) throw new Error('Timeout waiting for PostgreSQL 17.11');

    psql(`
      CREATE SCHEMA IF NOT EXISTS storage;
      CREATE TABLE IF NOT EXISTS storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      CREATE TABLE IF NOT EXISTS storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, created_at timestamptz DEFAULT now(), metadata jsonb);
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    `);

    const migDir = path.join(root, 'supabase', 'migrations');
    const migFiles = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
    assert.ok(migFiles.length >= 56, `Expected >= 56 migrations, got ${migFiles.length}`);
    for (const f of migFiles) {
      psql(fs.readFileSync(path.join(migDir, f), 'utf8'));
    }
    psql(`
      ALTER ROLE authenticator WITH LOGIN PASSWORD 'postgres';
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT coalesce(
          nullif(pg_catalog.current_setting('request.jwt.claim.sub', true), ''),
          (nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
        )::uuid;
      $$;
    `, 'postgres');

    exec('docker', [
      'run', '-d', '--name', pgrstContainer, '--network', netName,
      '-p', `127.0.0.1:${PORT_PGRST}:3000`,
      '-e', `PGRST_DB_URI=postgres://authenticator:postgres@${pgContainer}:5432/${dbName}`,
      '-e', 'PGRST_DB_SCHEMAS=public,storage',
      '-e', 'PGRST_DB_ANON_ROLE=anon',
      '-e', `PGRST_JWT_SECRET=${JWT_SECRET}`,
      'postgrest/postgrest:v12.2.3',
    ]);
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_PGRST}/`)).ok, 'PostgREST');

    const T = '11111111-1111-4111-8111-111111111111';
    const S1 = '22222222-2222-4222-8222-222222222221';
    const S2 = '22222222-2222-4222-8222-222222222222';
    const OWNER = '33333333-3333-4333-8333-333333333333';
    const ATTENDANT = '33333333-3333-4333-8333-333333333334';
    const MOBILE_SESSION = '33333333-3333-4333-8333-333333333334';
    const CAT = '44444444-4444-4444-8444-444444444444';
    const P_CLASSIC = '55555555-5555-4555-8555-555555555551';
    const P_FRIES = '55555555-5555-4555-8555-555555555552';
    const P_PREMIUM = '55555555-5555-4555-8555-555555555553';
    const V_CLASSIC = '66666666-6666-4666-8666-666666666661';
    const V_FRIES = '66666666-6666-4666-8666-666666666662';
    const V_PREMIUM = '66666666-6666-4666-8666-666666666663';
    const MG_ADD = '77777777-7777-4777-8777-777777777771';
    const MO_BACON = '88888888-8888-4888-8888-888888888881';

    psql(`
      CREATE TABLE IF NOT EXISTS auth.sessions(id uuid PRIMARY KEY,user_id uuid NOT NULL,not_after timestamptz);
      INSERT INTO auth.users(id, email) VALUES ('${OWNER}', 'owner@e2e.local');
      INSERT INTO auth.users(id, email) VALUES ('${ATTENDANT}', 'attendant@e2e.local');
      INSERT INTO auth.sessions(id,user_id,not_after) VALUES ('${MOBILE_SESSION}','${OWNER}',now()+interval '2 hours');
      INSERT INTO public.profiles(id, full_name, email) VALUES ('${OWNER}', 'Owner E2E', 'owner@e2e.local');
      INSERT INTO public.profiles(id, full_name, email) VALUES ('${ATTENDANT}', 'Attendant E2E', 'attendant@e2e.local');
      INSERT INTO public.tenants(id, name, slug, status) VALUES ('${T}', 'E2E Grill', 'e2e-grill', 'active');
      INSERT INTO public.subscriptions(tenant_id, plan_id, status)
      VALUES ('${T}', 'c0000000-0000-0000-0000-000000000003', 'active');
      INSERT INTO public.stores(id, tenant_id, name, slug, status) VALUES
        ('${S1}', '${T}', 'Loja Centro', 'centro', 'active'),
        ('${S2}', '${T}', 'Loja Jardins', 'jardins', 'active');
      INSERT INTO public.tenant_memberships(tenant_id, user_id, role_id, status)
      SELECT '${T}', '${OWNER}', id, 'active' FROM public.roles WHERE code = 'owner';
      INSERT INTO public.tenant_memberships(tenant_id, user_id, role_id, status)
      SELECT '${T}', '${ATTENDANT}', id, 'active' FROM public.roles WHERE code = 'attendant';
      INSERT INTO public.store_memberships(store_id, user_id, role_id, status)
      SELECT '${S1}', '${ATTENDANT}', id, 'active' FROM public.roles WHERE code = 'attendant';
      INSERT INTO public.store_order_settings(tenant_id, store_id, delivery_enabled, pickup_enabled, cash_enabled, card_enabled, pix_enabled) VALUES
        ('${T}', '${S1}', false, true, true, true, true),
        ('${T}', '${S2}', false, true, true, true, true)
      ON CONFLICT (tenant_id, store_id) DO UPDATE SET pickup_enabled = true, cash_enabled = true;
      INSERT INTO public.store_operating_status(tenant_id, store_id, schedule_enforced, manual_override, is_paused) VALUES
        ('${T}', '${S1}', false, 'open', false),
        ('${T}', '${S2}', false, 'open', false)
      ON CONFLICT (store_id) DO UPDATE SET schedule_enforced = false, manual_override = 'open', is_paused = false;

      INSERT INTO public.catalog_categories(id, tenant_id, name, slug, position, active) VALUES
        ('${CAT}', '${T}', 'Burgers', 'burgers', 0, true);
      INSERT INTO public.catalog_products(id, tenant_id, category_id, name, description, status) VALUES
        ('${P_CLASSIC}', '${T}', '${CAT}', 'Burger Classico', 'Pao e carne 160g', 'active'),
        ('${P_FRIES}', '${T}', '${CAT}', 'Batata Frita', 'Crocante 200g', 'active'),
        ('${P_PREMIUM}', '${T}', '${CAT}', 'Burger Premium', 'Duplo blend 320g', 'active');
      INSERT INTO public.catalog_variants(id, tenant_id, product_id, name, price_cents, position, active) VALUES
        ('${V_CLASSIC}', '${T}', '${P_CLASSIC}', 'Padrao', 2500, 0, true),
        ('${V_FRIES}', '${T}', '${P_FRIES}', 'Media', 1200, 0, true),
        ('${V_PREMIUM}', '${T}', '${P_PREMIUM}', 'Duplo', 3500, 0, true);
      INSERT INTO public.catalog_store_variants(tenant_id, store_id, product_id, variant_id, available) VALUES
        ('${T}', '${S1}', '${P_CLASSIC}', '${V_CLASSIC}', true),
        ('${T}', '${S1}', '${P_FRIES}', '${V_FRIES}', true),
        ('${T}', '${S1}', '${P_PREMIUM}', '${V_PREMIUM}', true),
        ('${T}', '${S2}', '${P_CLASSIC}', '${V_CLASSIC}', true);
      INSERT INTO public.catalog_modifier_groups(id, tenant_id, name, min_quantity, max_quantity, free_quantity, max_per_option, position, active) VALUES
        ('${MG_ADD}', '${T}', 'Adicionais', 0, 2, 0, 1, 0, true);
      INSERT INTO public.catalog_modifier_options(id, tenant_id, group_id, name, price_cents, active) VALUES
        ('${MO_BACON}', '${T}', '${MG_ADD}', 'Bacon Extra', 400, true);
      INSERT INTO public.catalog_product_groups(tenant_id, product_id, group_id) VALUES
        ('${T}', '${P_CLASSIC}', '${MG_ADD}'),
        ('${T}', '${P_PREMIUM}', '${MG_ADD}');
    `);

    const serviceJwt = signJwt({ role: 'service_role', iss: 'supabase', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 });
    const ownerJwt = signJwt({ sub: OWNER, aud: 'authenticated', role: 'authenticated', email: 'owner@e2e.local', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 });
    const mobileJwt = signJwt({ sub: OWNER, session_id: MOBILE_SESSION, aud: 'authenticated', role: 'authenticated', email: 'owner@e2e.local', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 });
    const attendantJwt = signJwt({ sub: ATTENDANT, aud: 'authenticated', role: 'authenticated', email: 'attendant@e2e.local', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 });

    const syntheticStorage = new Map();
    proxyServer = http.createServer(async (req, res) => {
      const url = new URL(req.url, `http://127.0.0.1:${PORT_PROXY}`);
      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      const body = Buffer.concat(chunks);

      // Storage emulator is process-local; it never connects to an external service.
      if (url.pathname.startsWith('/storage/v1/object/')) {
        const key = decodeURIComponent(url.pathname.slice('/storage/v1/object/'.length));
        res.setHeader('content-type', 'application/json');
        if (req.method === 'POST' && key.startsWith('list/')) {
          const bucket = key.slice(5);
          const data = JSON.parse(body.toString('utf8'));
          const prefix = `${bucket}/${data.prefix}/`;
          const files = [...syntheticStorage.keys()].filter(item => item.startsWith(prefix)).map(item => ({name:item.slice(prefix.length)}));
          return res.end(JSON.stringify(files.filter(item => !data.search || item.name.includes(data.search))));
        }
        if (req.method === 'POST' && key.startsWith('sign/')) {
          return res.end(JSON.stringify({ signedURL: `/object/sign/${key.slice(5)}?token=synthetic` }));
        }
        if (req.method === 'POST') { syntheticStorage.set(key, body); return res.end(JSON.stringify({Key:key})); }
        if (req.method === 'DELETE') {
          const data = JSON.parse(body.toString('utf8')); for (const item of data.prefixes || []) syntheticStorage.delete(`${key}/${item}`);
          return res.end('[]');
        }
        if (req.method === 'GET') {
          const actual = key.replace(/^(?:public|authenticated|sign)\//, '');
          const content = syntheticStorage.get(actual);
          if (!content) { res.statusCode=404; return res.end('{}'); }
          res.setHeader('content-type','image/png'); return res.end(content);
        }
      }

      if (url.pathname === '/auth/v1/.well-known/jwks.json' || url.pathname === '/.well-known/jwks.json') {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ keys: [jwkPub] }));
      }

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
        res.setHeader('content-type', 'application/json');
        if (req.headers.authorization === `Bearer ${attendantJwt}`) return res.end(JSON.stringify({ id: ATTENDANT, email: 'attendant@e2e.local', email_confirmed_at: new Date().toISOString(), role: 'authenticated', aud: 'authenticated' }));
        return res.end(JSON.stringify({ id: OWNER, email: 'owner@e2e.local', email_confirmed_at: new Date().toISOString(), role: 'authenticated', aud: 'authenticated' }));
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
        CORS_ORIGINS: `http://127.0.0.1:${PORT_MW},http://127.0.0.1:${PORT_SF},http://127.0.0.1:${PORT_MOBILE}`,
        SUPABASE_URL: `http://127.0.0.1:${PORT_PROXY}`,
        SUPABASE_ANON_KEY: serviceJwt,
        SUPABASE_PUBLISHABLE_KEY: serviceJwt,
        SUPABASE_SERVICE_ROLE_KEY: serviceJwt,
        SUPABASE_SECRET_KEY: serviceJwt,
        SUPABASE_JWT_SECRET: JWT_SECRET,
        ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH: 'false',
        WEB_PUSH_ENABLED: 'false',
        WEB_PUSH_WORKER_ENABLED: 'false',
        NATIVE_PUSH_ENABLED: 'false',
        NATIVE_PUSH_WORKER_ENABLED: 'false',
        INTEGRATIONS_WORKER_ENABLED: 'false',
        FINANCE_LEDGER_POSTING_ENABLED: 'false',
        RATE_LIMIT_ONBOARDING_PER_MIN: '600',
        RATE_LIMIT_PUBLIC_ORDER_PER_MIN: '300',
        RATE_LIMIT_PUBLIC_PER_MIN: '1200',
        RATE_LIMIT_AUTHENTICATED_PER_MIN: '3000',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let apiLogs = '';
    apiProc.stdout.on('data', (c) => (apiLogs += c.toString()));
    apiProc.stderr.on('data', (c) => (apiLogs += c.toString()));
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_API}/api/health/ready`)).ok, () => `API (${apiLogs.slice(-600)})`);

    const utRes = await fetch(`http://127.0.0.1:${PORT_API}/api/onboarding/user-tenants`, {
      headers: { Authorization: `Bearer ${ownerJwt}` },
    });
    const utBody = await utRes.json().catch(() => null);
    assert.ok(utRes.ok && Array.isArray(utBody) && utBody.length === 1, `Expected 1 tenant from user-tenants, got ${utRes.status}: ${JSON.stringify(utBody)}`);

    if (process.env.MVP21B_MOBILE_ONLY === '1') {
      browser = await chromium.launch({ headless: true });
      await require('./mvp21b-mobile-real-api.cjs')({ browser, root, port: PORT_MOBILE, apiPort: PORT_API, proxyPort: PORT_PROXY, token: mobileJwt, attendantToken: attendantJwt, secondStoreId: S2, userId: OWNER, tenantId: T, storeId: S1, categoryId: CAT, productId: P_CLASSIC, variantId: V_CLASSIC, groupId: MG_ADD, psql });
      return;
    }

    const nextEnv = {
      ...process.env,
      NODE_ENV: 'test',
      API_URL: `http://127.0.0.1:${PORT_API}/api`,
      NEXT_PUBLIC_API_URL: `http://127.0.0.1:${PORT_API}/api`,
      NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${PORT_PROXY}`,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: serviceJwt,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: serviceJwt,
    };

    mwProc = spawn('node', [MW_NEXT_BIN, 'dev', '-p', String(PORT_MW), '-H', '127.0.0.1'], {
      cwd: path.join(root, 'apps', 'merchant-web'),
      env: nextEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let mwLogs = '';
    mwProc.stderr.on('data', (c) => (mwLogs += c.toString()));
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_MW}/catalog/products`, { redirect: 'manual' })).status > 0, () => `MW (${mwLogs.slice(-400)})`, 90000);

    sfProc = spawn('node', [SF_NEXT_BIN, 'dev', '-p', String(PORT_SF), '-H', '127.0.0.1'], {
      cwd: path.join(root, 'apps', 'storefront'),
      env: nextEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let sfLogs = '';
    sfProc.stderr.on('data', (c) => (sfLogs += c.toString()));
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_SF}/menu/e2e-grill/centro`, { redirect: 'manual' })).status === 200, () => `SF (${sfLogs.slice(-400)})`, 90000);

    browser = await chromium.launch({ headless: true });

    await require('./mvp21b-mobile-real-api.cjs')({
      browser, root, port: PORT_MOBILE, apiPort: PORT_API, proxyPort: PORT_PROXY, token: mobileJwt, attendantToken: attendantJwt, secondStoreId: S2,
      userId: OWNER, tenantId: T, storeId: S1, categoryId: CAT, productId: P_CLASSIC, variantId: V_CLASSIC, groupId: MG_ADD, psql,
    });

    // Helper to forward browser API/Auth calls to our local NestJS API + Proxy
    const attachProxyRouting = async (page, originToKeep) => {
      await page.route('**/*', async (route) => {
        const reqUrl = new URL(route.request().url());
        if (reqUrl.origin !== originToKeep && (reqUrl.pathname.startsWith('/api/') || reqUrl.pathname.startsWith('/auth/v1/'))) {
          const targetBase = reqUrl.pathname.startsWith('/auth/v1/') ? `http://127.0.0.1:${PORT_PROXY}` : `http://127.0.0.1:${PORT_API}`;
          const target = `${targetBase}${reqUrl.pathname}${reqUrl.search}`;
          const method = route.request().method();
          const headers = { ...route.request().headers() };
          delete headers.host;
          const postData = route.request().postDataBuffer();
          const proxied = await fetch(target, {
            method,
            headers,
            body: method === 'GET' || method === 'HEAD' ? undefined : postData ?? undefined,
          });
          const buf = Buffer.from(await proxied.arrayBuffer());
          const resHeaders = {};
          proxied.headers.forEach((v, k) => {
            resHeaders[k] = v;
          });
          return route.fulfill({ status: proxied.status, headers: resHeaders, body: buf });
        }
        return route.continue();
      });
    };

    // =========================================================================
    // PART 1: MERCHANT WEB E2E (Modals, Combos, Showcases, Labels, Rules, Context Guard)
    // =========================================================================
    const mwOrigin = `http://127.0.0.1:${PORT_MW}`;
    const mwCtx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    await mwCtx.addInitScript(
      ({ token, tId, sId }) => {
        localStorage.setItem('saas_tenant_id', tId);
        localStorage.setItem('saas_tenant_name', 'E2E Grill');
        localStorage.setItem('saas_tenant_slug', 'e2e-grill');
        localStorage.setItem('saas_store_id', sId);
        localStorage.setItem('saas_store_name', 'Loja Centro');
        localStorage.setItem('saas_store_slug', 'centro');
        const sessionPayload = JSON.stringify({
          access_token: token,
          refresh_token: 'rt-e2e',
          token_type: 'bearer',
          expires_in: 3600,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: { id: '33333333-3333-4333-8333-333333333333', email: 'owner@e2e.local', role: 'authenticated' },
        });
        localStorage.setItem('sb-127-auth-token', sessionPayload);
        localStorage.setItem('sb-zuysaglsyixtxszmrlex-auth-token', sessionPayload);
      },
      { token: ownerJwt, tId: T, sId: S1 },
    );
    const encodedSession = `base64-${Buffer.from(JSON.stringify({
      access_token: ownerJwt,
      refresh_token: 'rt-e2e',
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: OWNER, email: 'owner@e2e.local', role: 'authenticated' },
    })).toString('base64url')}`;
    await mwCtx.addCookies([
      { name: 'sb-127-auth-token', value: encodedSession, domain: '127.0.0.1', path: '/' },
      { name: 'sb-zuysaglsyixtxszmrlex-auth-token', value: encodedSession, domain: '127.0.0.1', path: '/' },
    ]);
    // Compile the protected route with the real fixture session during readiness.
    // Browser action and assertion timeouts remain unchanged.
    await waitReady(async () => (await fetch(`${mwOrigin}/catalog/products?kind=pizza`, { redirect: 'manual', headers: { cookie: `sb-127-auth-token=${encodedSession}` } })).status === 200, () => `MW pizzas (${mwLogs.slice(-400)})`, 90000);

    const mwPage = await mwCtx.newPage();
    mwPage.on('console', (m) => { if (m.type() === 'error') console.error('[MW console]', m.text()); });
    mwPage.on('pageerror', (e) => console.error('[MW pageerror]', e.message));
    await attachProxyRouting(mwPage, mwOrigin);
    if (process.argv.includes('--pizza-only')) {
      const pizzaSfOrigin=`http://127.0.0.1:${PORT_SF}`;
      const pizzaSfPage=await browser.newPage({viewport:{width:390,height:844}});
      pizzaSfPage.on('pageerror',(err)=>console.error('[PIZZA pageerror]',err.message));
      await attachProxyRouting(pizzaSfPage,pizzaSfOrigin);
      await require('./mvp17-2-browser-cases.cjs')({mwPage,sfPage:pizzaSfPage,mwOrigin,sfOrigin:pizzaSfOrigin,apiOrigin:`http://127.0.0.1:${PORT_API}`,categoryId:CAT,psql,attachProxyRouting,evidenceDir});
      return;
    }
    mwPage.on('response', (res) => {
      if (res.status() >= 400) console.error('[E2E mwPage HTTP]', res.status(), res.url());
    });
    mwPage.on('pageerror', (err) => console.error('[E2E mwPage PAGEERROR]', err.message));
    let dismissNextDialog = false;
    mwPage.on('dialog', async (d) => {
      // Aceita confirmação de descarte quando testado
      if (dismissNextDialog) { dismissNextDialog = false; await d.dismiss(); } else await d.accept();
    });

    psql(`UPDATE public.stores SET status='inactive' WHERE id='${S2}'`);
    // 1. Produtos: filtro preservado + criar e editar por modal + troca de unidade enquanto modal aberto
    await mwPage.goto(`${mwOrigin}/catalog/products`, { waitUntil: 'domcontentloaded', timeout: 150000 });
    const searchInput = mwPage.locator('#search');
    try {
      await searchInput.waitFor({ state: 'visible', timeout: 90000 });
    } catch (e) {
      console.error('MW URL on timeout:', mwPage.url(), 'BODY:', (await mwPage.locator('body').innerText().catch(() => '')).slice(0, 800));
      console.error('API LOGS:', apiLogs.slice(-2000));
      throw e;
    }
    assert.equal(await mwPage.getByText(/NaN/).count(),0);
    await mwPage.route('**/api/catalog/unified?**',async route => {
      const response=await route.fetch(); const result=await response.json();
      if(result.items?.[0]) { delete result.items[0].min_price_cents; delete result.items[0].max_price_cents; delete result.items[0].available_in_store; delete result.items[0].sellable_now; }
      await route.fulfill({response,json:result});
    },{times:1});
    await searchInput.fill('Burger');
    await mwPage.getByText('Disponibilidade não informada',{exact:false}).waitFor({state:'visible'});
    assert.ok(await mwPage.getByText('Preço indisponível',{exact:false}).count()>0);
    assert.equal(await mwPage.getByText(/NaN/).count(),0);
    await searchInput.fill('');
    await mwPage.getByText('Disponibilidade não informada',{exact:false}).waitFor({state:'hidden'});
    await searchInput.fill('Burger');
    await mwPage.waitForTimeout(300);

    await mwPage.getByRole('button', { name: /Novo produto/i }).click();
    await mwPage.getByRole('dialog').waitFor({ state: 'visible' });
    await mwPage.getByRole('dialog').locator('input:not([type="file"])').first().fill('Refrigerante Lata');
    await mwPage.locator('#product-category').selectOption(CAT);
    dismissNextDialog = true;
    const [closeConfirmation] = await Promise.all([mwPage.waitForEvent('dialog'), mwPage.getByRole('dialog').getByRole('button',{name:/Fechar/i}).first().click()]);
    assert.match(closeConfirmation.message(),/Descartar/i);
    assert.equal(await mwPage.getByRole('dialog').isVisible(),true,'canceling the exit keeps the modal open');
    assert.equal(await mwPage.getByRole('dialog').locator('input:not([type="file"])').first().inputValue(),'Refrigerante Lata','canceling exit preserves entered data');

    // Navegar livremente para Preço e opções SEM salvar rascunho antes
    await mwPage.getByRole('button', { name: /Preço e opções/i }).click();
    assert.equal(psql("SELECT count(*) FROM public.catalog_products WHERE name='Refrigerante Lata'").trim(), '0', 'must not persist draft when navigating steps');
    await mwPage.locator('#single-product-price').fill('8,00');

    // Simular falha transitória no POST /catalog/products para confirmar preservação de dados e retry sem duplicação
    let failOnce = true;
    await mwPage.route('**/api/catalog/products', async (route) => {
      if (failOnce && route.request().method() === 'POST') {
        failOnce = false;
        return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'Falha transitória simulada' }) });
      }
      return route.continue();
    });
    await mwPage.getByRole('button', { name: /Salvar produto/i }).first().click();
    await mwPage.getByText(/Falha transitória simulada/i).waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await mwPage.getByRole('dialog').isVisible(), true, 'modal stays open on failure');
    assert.equal(await mwPage.locator('#single-product-price').inputValue(), '8,00', 'price preserved on failure');
    await mwPage.unroute('**/api/catalog/products');

    // Capturar evidências desktop light e mobile dark do novo fluxo sem rascunho obrigatório
    fs.mkdirSync(path.join(evidenceDir,'mvp17d1_1'), { recursive: true });
    await mwPage.setViewportSize({ width: 1440, height: 900 });
    await mwPage.screenshot({ path: path.join(evidenceDir,'mvp17d1_1/product-create-desktop-light.png') });
    await mwPage.setViewportSize({ width: 390, height: 844 });
    await mwPage.evaluate(() => document.documentElement.classList.add('dark'));
    assert.equal(await mwPage.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2), false);
    await mwPage.screenshot({ path: path.join(evidenceDir,'mvp17d1_1/product-create-mobile-390-dark.png') });
    await mwPage.evaluate(() => document.documentElement.classList.remove('dark'));
    await mwPage.setViewportSize({ width: 1280, height: 860 });

    // Retry de Salvar produto: cria uma única vez e fecha o modal com sucesso
    await mwPage.getByRole('button', { name: /Salvar produto/i }).first().click();
    await mwPage.getByRole('dialog').waitFor({ state: 'hidden', timeout: 15000 });
    await mwPage.getByText(/Produto salvo e publicado com sucesso/i).waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(psql("SELECT count(*) FROM public.catalog_products WHERE name='Refrigerante Lata'").trim(), '1', 'retry must not duplicate product');
    assert.equal(psql("SELECT sales_mode FROM public.catalog_products WHERE name='Refrigerante Lata'").trim(), 'single');
    assert.equal(psql("SELECT price_cents FROM public.catalog_variants WHERE product_id=(SELECT id FROM public.catalog_products WHERE name='Refrigerante Lata')").trim(), '800');
    assert.equal(psql("SELECT count(*) FROM public.catalog_store_variants WHERE store_id='"+S1+"' AND product_id=(SELECT id FROM public.catalog_products WHERE name='Refrigerante Lata') AND available"),'1','a real single-store tenant needs no availability form');
    assert.equal(psql("SELECT status FROM public.catalog_products WHERE name='Refrigerante Lata'"),'active');
    assert.equal(await searchInput.inputValue(), 'Burger', 'Search filter must be preserved after closing product modal');

    psql(`UPDATE public.stores SET status='active' WHERE id='${S2}'`);
    await mwPage.reload({waitUntil:'domcontentloaded'});
    await searchInput.waitFor({state:'visible'});
    assert.equal(psql("SELECT count(*) FROM public.catalog_store_variants WHERE store_id='"+S2+"' AND product_id=(SELECT id FROM public.catalog_products WHERE name='Refrigerante Lata')"),'0','reactivating another store never publishes the existing catalog there');
    // Duplicate directly into the editor; edit options without changing the source.
    await searchInput.fill('Burger');
    await mwPage.getByLabel('Ações de Burger Classico', { exact: true }).click();
    await mwPage.getByRole('menuitem', { name: /^Duplicar produto$/i }).click();
    await mwPage.getByRole('dialog').waitFor({ state: 'visible' });
    await mwPage.waitForFunction(() => Array.from(document.querySelectorAll('[role="dialog"] input')).some(i => i.value === 'Burger Classico (cópia)'));
    assert.equal(psql("SELECT status FROM public.catalog_products WHERE name='Burger Classico (cópia)'").trim(), 'draft');
    await mwPage.getByRole('button', { name: /Preço e opções/i }).click();
    await mwPage.getByRole('button', { name: /Adicionar opção/i }).first().click();
    await mwPage.locator('#variant-name').fill('Família');
    await mwPage.locator('#variant-price').fill('49,90');
    await mwPage.getByRole('dialog').last().getByRole('button', { name: /^Salvar$/i }).click();
    await mwPage.locator('#variant-name').waitFor({ state: 'hidden' });
    assert.equal(psql("SELECT count(*) FROM public.catalog_variants WHERE product_id=(SELECT id FROM public.catalog_products WHERE name='Burger Classico (cópia)')").trim(), '2');
    assert.equal(psql(`SELECT count(*) FROM public.catalog_variants WHERE product_id='${P_CLASSIC}'`), '1');
    fs.mkdirSync(path.join(evidenceDir,'mvp17d1'), { recursive: true });
    await mwPage.screenshot({ path: path.join(evidenceDir,'mvp17d1/product-desktop.png') });
    await mwPage.setViewportSize({ width: 390, height: 844 });
    assert.equal(await mwPage.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2), false);
    await mwPage.screenshot({ path: path.join(evidenceDir,'mvp17d1/product-mobile.png') });
    await mwPage.getByRole('dialog').getByRole('button', { name: /Fechar/i }).first().click();
    await mwPage.setViewportSize({ width: 1280, height: 860 });

    // Editar produto por modal + simular troca de unidade A -> B -> A enquanto modal aberto
    await searchInput.fill('');
    await mwPage.waitForTimeout(400);
    await mwPage.getByLabel('Ações de Burger Classico', { exact: true }).click();
    await mwPage.getByRole('menuitem', { name: /^Editar produto$/i }).click();
    await mwPage.getByRole('dialog').waitFor({ state: 'visible' });
    // Simula troca de loja no cabeçalho (#shell-store) enquanto o modal permanece aberto (disparo React-compatível)
    const switchShellStore = async (targetId) => {
      await mwPage.evaluate((id) => {
        const el = document.querySelector('#shell-store');
        if (!el) throw new Error('#shell-store not found');
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
        setter.call(el, id);
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }, targetId);
    };
    await switchShellStore(S2);
    await mwPage.getByText(/unidade ou empresa ativa mudou/i).waitFor({ state: 'visible', timeout: 10000 });
    // Volta para Loja Centro (A -> B -> A): aviso de mismatch deve continuar visível
    await switchShellStore(S1);
    await mwPage.getByText(/unidade ou empresa ativa mudou/i).waitFor({ state: 'visible', timeout: 10000 });
    await mwPage.getByRole('dialog').getByRole('button', { name: /Fechar/i }).first().click();
    await mwPage.getByRole('dialog').waitFor({ state: 'hidden' });

    // Regressão MVP-17.1.1 (P1.1/P1.2/P1.3): múltiplas variantes com falha na 2ª + resposta perdida + hidratação atrasada + status active->draft e preservação de inactive
    let delayCatsOnce = true;
    await mwPage.route('**/api/catalog/categories?limit=100', async (route) => {
      if (delayCatsOnce) {
        delayCatsOnce = false;
        await new Promise((r) => setTimeout(r, 600));
      }
      return route.continue();
    });
    await mwPage.getByRole('button', { name: /Novo produto/i }).first().click();
    await mwPage.getByRole('dialog').waitFor({ state: 'visible' });
    await mwPage.locator('#product-name').fill('Pizza Artesanal E2E');
    await mwPage.waitForTimeout(700);
    assert.equal(await mwPage.locator('#product-name').inputValue(), 'Pizza Artesanal E2E', 'delayed hydration must not overwrite user edits');
    await mwPage.unroute('**/api/catalog/categories?limit=100');
    const pizzaCatVal = await mwPage.locator('#product-category option').nth(1).getAttribute('value');
    if (pizzaCatVal) await mwPage.locator('#product-category').selectOption(pizzaCatVal);
    await mwPage.getByRole('button', { name: /Preço e opções/i }).click();
    await mwPage.locator('#product-sales-mode').selectOption('options');
    for (const [vName, vPrice] of [['Broto', '29,90'], ['Grande', '49,90']]) {
      await mwPage.getByRole('button', { name: /Adicionar opção/i }).first().click();
      await mwPage.locator('#variant-name').fill(vName);
      await mwPage.locator('#variant-price').fill(vPrice);
      await mwPage.getByRole('dialog').last().getByRole('button', { name: /^Salvar$/i }).click();
      await mwPage.locator('#variant-name').waitFor({ state: 'hidden' });
    }
    await mwPage.getByRole('button', { name: /Revisão & Publicar/i }).click();
    let variantPostCount = 0;
    const variantPostIds = [];
    await mwPage.route('**/api/catalog/products/*/variants', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      variantPostCount += 1;
      variantPostIds.push(route.request().postDataJSON().id);
      if (variantPostCount === 2) {
        return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'Falha simulada na 2a variante' }) });
      }
      if (variantPostCount === 3) {
        // Resposta perdida APÓS persistência efetiva no servidor real
        await route.fetch();
        return route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ message: 'Resposta perdida apos persistencia' }) });
      }
      return route.continue();
    });
    await mwPage.getByRole('button', { name: /Salvar produto/i }).first().click();
    await mwPage.getByText(/Resposta perdida apos persistencia/i).waitFor({ state: 'visible', timeout: 10000 });
    await mwPage.getByRole('button', { name: /Salvar produto/i }).first().click();
    await mwPage.getByRole('dialog').waitFor({ state: 'hidden', timeout: 15000 });
    await mwPage.unroute('**/api/catalog/products/*/variants');
    assert.equal(variantPostCount, 4, 'ambiguous failure, lost response and user retry replay the same variant');
    assert.equal(variantPostIds[1], variantPostIds[2], 'automatic retry must preserve the variant identity');
    assert.equal(variantPostIds[1], variantPostIds[3], 'user retry must replay the same variant identity');
    assert.equal(psql("SELECT count(*) FROM public.catalog_variants WHERE product_id=(SELECT id FROM public.catalog_products WHERE name='Pizza Artesanal E2E')").trim(), '2', 'retry + lost-response must not duplicate variants');
    assert.equal(psql("SELECT status FROM public.catalog_products WHERE name='Pizza Artesanal E2E'").trim(), 'active');

    // Active -> Draft explícito + preservação de Inactive
    await searchInput.fill('Pizza Artesanal E2E');
    await mwPage.getByLabel('Ações de Pizza Artesanal E2E', { exact: true }).click();
    await mwPage.getByRole('menuitem', { name: /^Editar produto$/i }).click();
    await mwPage.getByRole('dialog').waitFor({ state: 'visible' });
    await mwPage.getByRole('button', { name: /Revisão & Publicar/i }).click();
    await mwPage.getByLabel(/Manter como rascunho/i).check();
    await mwPage.getByRole('button', { name: /Salvar produto/i }).first().click();
    await mwPage.getByRole('dialog').waitFor({ state: 'hidden', timeout: 15000 });
    assert.equal(psql("SELECT status FROM public.catalog_products WHERE name='Pizza Artesanal E2E'").trim(), 'draft', 'active product can be saved back to draft');

    psql("UPDATE public.catalog_products SET status='inactive' WHERE name='Pizza Artesanal E2E'");
    await mwPage.getByLabel('Ações de Pizza Artesanal E2E', { exact: true }).click();
    await mwPage.getByRole('menuitem', { name: /^Editar produto$/i }).click();
    await mwPage.getByRole('dialog').waitFor({ state: 'visible' });
    await mwPage.locator('#product-description').fill('Atualizado inativo');
    await mwPage.getByRole('button', { name: /Revisão & Publicar/i }).click();
    await mwPage.getByRole('button', { name: /Salvar produto/i }).first().click();
    await mwPage.getByRole('dialog').waitFor({ state: 'hidden', timeout: 15000 });
    assert.equal(psql("SELECT status FROM public.catalog_products WHERE name='Pizza Artesanal E2E'").trim(), 'inactive', 'editing inactive product without status change preserves inactive');
    assert.equal(psql("SELECT description FROM public.catalog_products WHERE name='Pizza Artesanal E2E'").trim(), 'Atualizado inativo');
    await searchInput.fill('');

    console.log('MVP17D1_E2E_PRODUCTS_PASS');
    // 2. Combos por modal (/catalog/combos): criar combo personalizável, publicar e disponibilizar
    await mwPage.goto(`${mwOrigin}/catalog/combos`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await mwPage.getByRole('button', { name: /Novo combo/i }).waitFor({ state: 'visible', timeout: 45000 });
    await mwPage.getByRole('button', { name: /Novo combo/i }).click();
    await mwPage.getByRole('dialog').waitFor({ state: 'visible' });
    await mwPage.locator('#combo-name').fill('Combo Duplo E2E');
    assert.equal(await mwPage.getByRole('button', { name: /Criar rascunho/i }).count(), 0);
    await mwPage.getByRole('button', { name: /^Continuar$/i }).click();
    await mwPage.getByRole('dialog').locator('input[id^="g-min-"]').first().fill('2');
    await mwPage.getByRole('dialog').locator('input[id^="g-max-"]').first().fill('2');
    await mwPage.getByRole('button', { name: /Adicionar produto/i }).first().click();
    const compCombobox = mwPage.getByRole('dialog').locator('button[id^="combo-product-"]').first();
    let failComboboxOnce = true;
    await mwPage.route('**/api/catalog/{products,unified}?*', async (route) => {
      if (failComboboxOnce && route.request().method() === 'GET') {
        failComboboxOnce = false;
        return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'Erro simulado no combobox' }) });
      }
      return route.continue();
    });
    await compCombobox.click();
    const comboSearchInput = mwPage.locator('input[id$="-search"]').last();
    await comboSearchInput.waitFor({ state: 'visible' });
    await comboSearchInput.fill('Burger Classico');
    await mwPage.getByRole('button', { name: /Tentar novamente/i }).waitFor({ state: 'visible', timeout: 10000 });
    await mwPage.unroute('**/api/catalog/{products,unified}?*');
    await mwPage.getByRole('button', { name: /Tentar novamente/i }).click();
    await mwPage.getByRole('option', { name: /Burger Classico/i }).filter({ hasNotText: 'cópia' }).first().click();
    // Quando variante única se chama "Padrão", exibe "Preço único (...)" sem seletor artificial
    await mwPage.getByRole('dialog').getByText(/Preço único \(R\$\s*25,00\)/i).first().waitFor({ state: 'visible', timeout: 10000 });

    // Responsividade + capturas da etapa Itens do combo (desktop/tablet/mobile, light/dark)
    for (const [w, h] of [[1440, 900], [1024, 768], [768, 900], [390, 844], [360, 800]]) {
      await mwPage.setViewportSize({ width: w, height: h });
      const overflow = await mwPage.evaluate(() => document.documentElement.scrollWidth > innerWidth + 2);
      assert.equal(overflow, false, `Combo items modal must not overflow at ${w}px`);
    }
    await mwPage.setViewportSize({ width: 1440, height: 900 });
    await mwPage.screenshot({ path: path.join(evidenceDir,'mvp17d1_1/combo-items-desktop-light.png') });
    await mwPage.evaluate(() => document.documentElement.classList.add('dark'));
    await mwPage.screenshot({ path: path.join(evidenceDir,'mvp17d1_1/combo-items-desktop-dark.png') });
    await mwPage.setViewportSize({ width: 390, height: 844 });
    await mwPage.evaluate(() => document.documentElement.classList.remove('dark'));
    await mwPage.screenshot({ path: path.join(evidenceDir,'mvp17d1_1/combo-items-mobile-390-light.png') });
    await mwPage.setViewportSize({ width: 360, height: 800 });
    await mwPage.evaluate(() => document.documentElement.classList.add('dark'));
    await mwPage.screenshot({ path: path.join(evidenceDir,'mvp17d1_1/combo-items-mobile-360-dark.png') });
    await mwPage.evaluate(() => document.documentElement.classList.remove('dark'));
    await mwPage.setViewportSize({ width: 1280, height: 860 });

    assert.equal(Number(psql(`SELECT count(*) FROM public.catalog_products WHERE name='Combo Duplo E2E'`)), 0, 'steps one and two must stay local');
    await mwPage.getByRole('button', { name: /^Continuar$/i }).click();
    await mwPage.locator('#combo-pricing-mode').selectOption('fixed_plus_surcharges');
    await mwPage.locator('#combo-base-price').fill('45,00');
    await mwPage.getByRole('button', { name: /^Continuar$/i }).evaluate(el => { el.click(); el.click(); });
    await mwPage.getByText(/Combo salvo para continuar depois/i).waitFor({ state: 'visible', timeout: 15000 });
    assert.equal(psql("SELECT count(*) FROM public.catalog_products WHERE name='Combo Duplo E2E'"),'1','rapid repeated clicks create one draft');
    assert.equal(psql("SELECT draft_revision FROM public.catalog_combo_definitions WHERE product_id=(SELECT id FROM public.catalog_products WHERE name='Combo Duplo E2E')"),'2','repeated clicks do not submit the same definition twice');
    const availCheckbox = mwPage.getByRole('dialog').getByRole('checkbox', { name: /Combo disponível/i });
    assert.equal(await availCheckbox.isChecked(),false,'multi-store availability remains explicit');
    await availCheckbox.check();

    // Falha na publicação mantém o modal aberto e preserva os dados; sucesso fecha o modal e atualiza a listagem
    let failPublishOnce = true;
    await mwPage.route('**/api/catalog/combos/*/publish', async (route) => {
      if (failPublishOnce && route.request().method() === 'POST') {
        failPublishOnce = false;
        return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ message: 'Conflito simulado de revisão' }) });
      }
      return route.continue();
    });
    await mwPage.getByRole('button', { name: /^Publicar combo$/i }).click();
    await mwPage.getByText(/Conflito simulado de revisão/i).waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await mwPage.getByRole('dialog').isVisible(), true, 'combo modal must remain open on publish failure');
    await mwPage.unroute('**/api/catalog/combos/*/publish');

    const pubBtn = mwPage.getByRole('button', { name: /^Publicar combo$/i });
    await pubBtn.waitFor({ state: 'visible', timeout: 10000 });
    await mwPage.waitForFunction(() => !Array.from(document.querySelectorAll('button')).find(b => /Publicar combo/i.test(b.textContent || ''))?.disabled);
    await pubBtn.click();
    await mwPage.getByRole('dialog').waitFor({ state: 'hidden', timeout: 30000 });
    await mwPage.getByText(/Combo publicado com sucesso no cardápio/i).waitFor({ state: 'visible', timeout: 10000 });
    await mwPage.getByText('Combo Duplo E2E').first().waitFor({ state: 'visible', timeout: 10000 });

    console.log('MVP17D1_E2E_COMBO_EDITOR_PASS');
    // 3. Criar etiqueta e vitrine (/catalog/showcases)
    await mwPage.goto(`${mwOrigin}/catalog/showcases`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await mwPage.getByRole('button', { name: /^Etiquetas$/i }).waitFor({ state: 'visible', timeout: 45000 });
    await mwPage.getByRole('button', { name: /^Etiquetas$/i }).click();
    await mwPage.getByRole('dialog').waitFor({ state: 'visible' });
    await mwPage.locator('#lbl-name').fill('Mais pedido');
    await mwPage.getByRole('button', { name: /Criar etiqueta|Salvar etiqueta/i }).click();
    await mwPage.getByText('Mais pedido').waitFor({ state: 'visible' });
    await mwPage.waitForTimeout(500);
    await mwPage.getByRole('dialog').getByRole('button', { name: /Fechar/i }).first().click();
    await mwPage.getByRole('dialog').waitFor({ state: 'hidden', timeout: 15000 });

    await mwPage.getByRole('button', { name: /Nova vitrine/i }).click();
    await mwPage.getByRole('dialog').waitFor({ state: 'visible' });
    await mwPage.locator('#sh-name').fill('Destaques E2E');
    await mwPage.locator('#sh-kind').selectOption('combos');
    await mwPage.getByRole('button', { name: /Criar vitrine/i }).click();
    await mwPage.getByRole('dialog').waitFor({ state: 'hidden' });
    await mwPage.getByText('Destaques E2E').waitFor({ state: 'visible' });
    const shActivateBtn = mwPage.getByRole('button', { name: /^Ativar$/i }).first();
    if ((await shActivateBtn.count()) > 0) {
      await shActivateBtn.click();
      await mwPage.waitForTimeout(300);
    }
    const shEnableStoreBtn = mwPage.getByRole('button', { name: /Exibir na loja/i }).first();
    if ((await shEnableStoreBtn.count()) > 0) {
      await shEnableStoreBtn.click();
      await mwPage.waitForTimeout(300);
    }

    // 4. Criar regras comerciais (/marketing/conversion): upsell replace + cross-sell add
    await mwPage.goto(`${mwOrigin}/marketing/conversion`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await mwPage.getByRole('button', { name: /Nova regra/i }).waitFor({ state: 'visible', timeout: 45000 });
    // Upsell replace no carrinho: Burger Classico -> Burger Premium
    await mwPage.getByRole('button', { name: /Nova regra/i }).click();
    await mwPage.getByRole('dialog').waitFor({ state: 'visible' });
    await mwPage.locator('#cr-name').fill('Upgrade Premium E2E');
    await mwPage.locator('#cr-kind').selectOption('upsell');
    await mwPage.locator('#cr-placement').selectOption('cart');
    await mwPage.locator('#cr-action').selectOption('replace');
    await mwPage.locator('#cr-trig-prod').selectOption(P_CLASSIC);
    await mwPage.locator('#cr-target-prod').selectOption(P_PREMIUM);
    await mwPage.getByRole('button', { name: /Criar regra/i }).click();
    await mwPage.getByRole('dialog').waitFor({ state: 'hidden' });
    // Ativar a regra criada
    await mwPage.getByRole('button', { name: /^Ativar$/i }).first().click();
    await mwPage.waitForTimeout(400);

    // Cross-sell add no carrinho: Batata Frita
    await mwPage.getByRole('button', { name: /Nova regra/i }).click();
    await mwPage.getByRole('dialog').waitFor({ state: 'visible' });
    await mwPage.locator('#cr-name').fill('Batata Cross-Sell E2E');
    await mwPage.locator('#cr-kind').selectOption('cross_sell');
    await mwPage.locator('#cr-placement').selectOption('cart');
    await mwPage.locator('#cr-target-prod').selectOption(P_FRIES);
    await mwPage.getByRole('button', { name: /Criar regra/i }).click();
    await mwPage.getByRole('dialog').waitFor({ state: 'hidden' });
    await mwPage.getByRole('button', { name: /^Ativar$/i }).first().click();
    await mwPage.waitForTimeout(400);

    // Required homologation fixture: free allowance per cup + separately paid premium.
    const ACAI='aa000000-0000-4000-8000-000000000001', ACAIV='aa000000-0000-4000-8000-000000000002';
    const FREEG='aa000000-0000-4000-8000-000000000003', PREMIUMG='aa000000-0000-4000-8000-000000000004';
    psql(`INSERT INTO public.catalog_products(id,tenant_id,category_id,name,status) VALUES('${ACAI}','${T}','${CAT}','Açaí 330 ml','active');
      INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents) VALUES('${ACAIV}','${T}','${ACAI}','330 ml',2000);
      INSERT INTO public.catalog_store_variants(tenant_id,store_id,product_id,variant_id,available) VALUES('${T}','${S1}','${ACAI}','${ACAIV}',true);
      INSERT INTO public.catalog_modifier_groups(id,tenant_id,name,min_quantity,max_quantity,free_quantity,max_per_option) VALUES
        ('${FREEG}','${T}','Complementos',0,4,4,1),('${PREMIUMG}','${T}','Adicionais premium',0,1,0,1);
      INSERT INTO public.catalog_product_groups(tenant_id,product_id,group_id) VALUES('${T}','${ACAI}','${FREEG}'),('${T}','${ACAI}','${PREMIUMG}');`);
    for(const [i,name] of ['Banana','Granola','Leite em pó','Morango','Paçoca','Creme premium'].entries()) psql(`INSERT INTO public.catalog_modifier_options(tenant_id,group_id,name,price_cents) VALUES('${T}','${i===5?PREMIUMG:FREEG}','${name}',${i===5?500:100})`);
    for(const count of [2,3]) {
      const c=JSON.parse(psql(`SELECT public.create_combo_draft('${T}','${CAT}','${count===2?'Combo Casal':'Combo Três Copos'}',NULL,${count*1500},'fixed',0)`));
      const definition={pricingMode:'fixed',discountValue:0,groups:[{name:'Açaís inclusos',kind:'fixed',minQuantity:0,maxQuantity:1,items:[{componentProductId:ACAI,componentVariantId:ACAIV,quantity:count,surchargeCents:0,modifiersIncluded:false}]}]};
      psql(`SELECT public.save_combo_draft('${T}','${c.productId}',1,'${JSON.stringify(definition)}'); SELECT public.publish_combo('${T}','${c.productId}',2,'${OWNER}'); INSERT INTO public.catalog_store_variants(tenant_id,store_id,product_id,variant_id,available) VALUES('${T}','${S1}','${c.productId}','${c.variantId}',true);`);
    }

    const simpleShowcase=JSON.parse(psql(`SELECT public.save_showcase('${T}',NULL,NULL,'{"name":"Produtos E2E","kind":"manual","maxItems":12,"sortMode":"manual","periodDays":30,"minEvidence":5,"position":1,"schedule":{}}',ARRAY['${P_CLASSIC}'::uuid,'${P_FRIES}'::uuid])`));
    psql(`INSERT INTO public.catalog_showcase_stores(tenant_id,showcase_id,store_id) VALUES('${T}','${simpleShowcase.id}','${S1}'); UPDATE public.catalog_showcases SET status='active' WHERE id='${simpleShowcase.id}';`);

    // =========================================================================
    // PART 2: STOREFRONT E2E (Mobile 390x844 + Desktop 1280x800, Combo, Replace, Checkout)
    // =========================================================================
    const sfOrigin = `http://127.0.0.1:${PORT_SF}`;
    const sfCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const sfPage = await sfCtx.newPage();
    sfPage.on('response', (res) => {
      if (res.status() >= 400) console.error('[E2E sfPage HTTP]', res.status(), res.url());
    });
    sfPage.on('pageerror', (err) => console.error('[E2E sfPage PAGEERROR]', err.message));
    await attachProxyRouting(sfPage, sfOrigin);

    await sfPage.goto(`${sfOrigin}/menu/e2e-grill/centro`, { waitUntil: 'load', timeout: 120000 });
    await sfPage.getByText('Produto Mobile Sintetico', {exact:true}).first().waitFor({state:'visible',timeout:90000});
    await sfPage.getByText('Destaques E2E').waitFor({ state: 'visible', timeout: 90000 });
    await sfPage.getByText('Combo Duplo E2E').first().waitFor({ state: 'visible' });
    await sfPage.waitForTimeout(800);

    const mobileOverflow = await sfPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
    assert.equal(mobileOverflow, false, 'Storefront mobile viewport must have no horizontal overflow');
    await require('./mvp17d1-browser-cases.cjs')({ page: sfPage, apiOrigin: `http://127.0.0.1:${PORT_API}` });

    await sfPage.locator('button.product',{hasText:'Refrigerante Lata'}).first().click();
    const singleDlg=sfPage.locator('dialog.sheet[open]');
    await singleDlg.getByRole('button',{name:/Adicionar/}).waitFor({state:'visible'});
    assert.equal(await singleDlg.locator('fieldset').filter({hasText:'Escolha o tamanho ou opção'}).isVisible(),false,'single-price products have no unnecessary option selector');
    await singleDlg.getByRole('button',{name:/Fechar/i}).first().click();

    // Two equal cups carry independent free allowances and paid premium selections.
    await sfPage.locator('button.showcase-card', { hasText: 'Combo Casal' }).first().click();
    const casalDlg=sfPage.locator('dialog[aria-label="Configurar combo"][open]');
    await casalDlg.locator('details.combo-pick-card').first().waitFor({state:'visible'});
    const cups=casalDlg.locator('details.combo-pick-card');
    assert.equal(await cups.count(),2);
    for(const name of ['Banana','Granola','Leite em pó']) await cups.nth(0).getByRole('button',{name:`Aumentar ${name}`,exact:true}).click();
    await cups.nth(1).locator('summary').click();
    for(const name of ['Morango','Paçoca']) await cups.nth(1).getByRole('button',{name:`Aumentar ${name}`,exact:true}).click();
    await cups.nth(0).getByRole('button',{name:'Aumentar Creme premium',exact:true}).click();
    await casalDlg.getByRole('button',{name:/Adicionar combo.*35,00/}).waitFor({state:'visible'});
    await casalDlg.getByTestId('combo-real-savings').filter({hasText:/45,00/}).waitFor({state:'visible'});
    assert.match(await casalDlg.getByTestId('combo-real-savings').innerText(),/10,00/);
    await sfPage.screenshot({path:path.join(evidenceDir,'mvp17d1/combo-casal.png')});
    await casalDlg.getByRole('button',{name:/Adicionar combo/}).click();
    await casalDlg.waitFor({state:'hidden'});
    // Same combo, different composition: must become another cart line.
    await sfPage.locator('button.showcase-card', { hasText: 'Combo Casal' }).first().click();
    await sfPage.locator('dialog[aria-label="Configurar combo"][open]').getByRole('button',{name:/Adicionar combo.*30,00/}).click();
    await sfPage.locator('button.showcase-card', { hasText: 'Combo Três Copos' }).first().click();
    const threeDlg=sfPage.locator('dialog[aria-label="Configurar combo"][open]');
    await threeDlg.locator('details.combo-pick-card').first().waitFor({state:'visible'});
    assert.equal(await threeDlg.locator('details.combo-pick-card').count(),3);
    await threeDlg.getByRole('button',{name:'Fechar combo',exact:true}).click();

    // 1. Configurar Combo Duplo E2E com complementos independentes
    await sfPage.locator('button.showcase-card', { hasText: 'Combo Duplo E2E' }).first().click();
    const comboDlg = sfPage.locator('dialog.sheet[aria-label="Configurar combo"][open]');
    await comboDlg.waitFor({ state: 'visible' });
    await comboDlg.locator('details.combo-pick-card').first().waitFor({ state: 'visible' });
    // Se faltar pick, garante 2 unidades; adiciona Bacon Extra apenas na unidade #1
    const addBaconButtons = comboDlg.getByRole('button', { name: /Aumentar Bacon Extra/i });
    assert.equal(await comboDlg.locator('button[aria-label="Aumentar Bacon Extra"]').count(), 2, 'both components retain independent modifiers, including the collapsed card');
    await addBaconButtons.first().click();
    assert.equal(await comboDlg.locator('.combo-pick-card').count(), 2);
    const componentCards = comboDlg.locator('details.combo-pick-card');
    assert.equal(await componentCards.first().getByText('1 escolha(s)', { exact: false }).count() > 0, true);
    await componentCards.nth(1).locator('summary').click();
    assert.equal(await componentCards.nth(1).getByText('0 escolha(s)', { exact: false }).count() > 0, true);
    await componentCards.nth(1).getByRole('button', { name: /Aumentar Bacon Extra/i }).click();
    await componentCards.nth(1).getByRole('button', { name: /Diminuir Bacon Extra/i }).click();
    await sfPage.screenshot({ path: path.join(evidenceDir,'mvp17d1/combo-mobile.png') });
    await sfPage.waitForTimeout(350);
    await comboDlg.getByRole('button', { name: /Adicionar/i }).click();
    await comboDlg.waitFor({ state: 'hidden' });

    console.log('MVP17D1_E2E_COMPONENTS_PASS');
    // 2. Adicionar Burger Classico com Bacon Extra ao carrinho
    await sfPage.getByRole('button', { name: /Burger Classico/i }).first().click();
    await sfPage.locator('dialog.sheet[open]').waitFor({ state: 'visible' });
    await sfPage.locator('dialog.sheet[open]').getByRole('button', { name: /Aumentar Bacon Extra/i }).click();
    await sfPage.waitForTimeout(300);
    await sfPage.locator('dialog.sheet[open]').getByRole('button', { name: /Adicionar/i }).click();
    await sfPage.locator('dialog.sheet[open]').waitFor({ state: 'hidden' });

    // 3. Abrir carrinho, testar cancelamento vs aceite de upsell replace + cross-sell
    await sfPage.getByRole('button', { name: /Sacola|Carrinho/i }).first().click();
    await sfPage.getByText('Upgrade Premium E2E').or(sfPage.getByText('Burger Premium')).first().waitFor({ state: 'visible' });
    await sfPage.getByRole('button', { name: /Fazer upgrade/i }).first().click();
    // Como já não há perda ou há confirmação, confirma se aparecer botão "Confirmar troca"
    const confirmSwapBtn = sfPage.getByRole('button', { name: /Confirmar troca/i });
    if ((await confirmSwapBtn.count()) > 0) {
      await confirmSwapBtn.click();
    }
    await sfPage.getByText(/Burger Premium substituído|substituído por Burger Premium/i).waitFor({ state: 'visible' });
    // Garantir que Burger Classico foi substituído (não duplicado nas linhas principais do carrinho)
    const cartLineTitles = await sfPage.locator('dialog.sheet[open] .cart-line strong').allInnerTexts();
    assert.ok(!cartLineTitles.includes('Burger Classico'), `Original item must be removed after upsell replace; got ${JSON.stringify(cartLineTitles)}`);
    assert.ok(cartLineTitles.includes('Burger Premium'), `Target item must replace original item; got ${JSON.stringify(cartLineTitles)}`);

    // Cross-sell add: Batata Frita
    await sfPage.getByRole('button', { name: /\+ Adicionar/i }).first().click();
    await sfPage.getByText(/Batata Frita adicionado ao carrinho/i).waitFor({ state: 'visible' });
    await sfPage.getByRole('button', { name: 'Fechar carrinho' }).click();
    await sfPage.locator('button.product', { hasText: 'Batata Frita' }).first().click();
    await sfPage.locator('dialog.sheet[open]').getByRole('button', { name: /Adicionar/i }).click();
    await sfPage.getByRole('button', { name: /Sacola|Carrinho/i }).first().click();
    const friesLines = sfPage.locator('dialog.sheet[open] .cart-line', { hasText: 'Batata Frita' });
    assert.equal(await friesLines.count(), 2, 'direct and recommended additions must remain separate');
    await friesLines.last().getByRole('button', { name: /Aumentar Batata Frita/i }).click();
    await friesLines.last().getByRole('button', { name: /Aumentar Batata Frita/i }).click();

    // 4. Finalizar pedido com combo + upsell + cross-sell (retirada em dinheiro)
    await sfPage.getByRole('button', { name: /Finalizar pedido/i }).click();
    const checkoutDlg = sfPage.locator('dialog.sheet[open]');
    await checkoutDlg.waitFor({ state: 'visible' });
    await checkoutDlg.locator('input[name="name"]').fill('Cliente E2E');
    await checkoutDlg.locator('input[name="phone"]').fill('11999998888');
    await checkoutDlg.getByRole('button', { name: /Confirmar pedido/i }).click();
    await checkoutDlg.getByText(/Pedido confirmado|Acompanhar pedido/i).waitFor({ state: 'visible', timeout: 15000 });

    const trackHref = await checkoutDlg.getByRole('link', { name: /Acompanhar/i }).getAttribute('href');
    assert.ok(trackHref, 'Tracking link must appear after order confirmation');
    await sfPage.goto(`${sfOrigin}${trackHref}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sfPage.getByText('Combo Duplo E2E').waitFor({ state: 'visible', timeout: 30000 });
    await sfPage.getByText('Burger Premium').first().waitFor({ state: 'visible' });
    await sfPage.getByText('Batata Frita').first().waitFor({ state: 'visible' });

    // 5. Desktop viewport check (1280x800) + pedido convencional
    await sfPage.setViewportSize({ width: 1280, height: 800 });
    await sfPage.goto(`${sfOrigin}/menu/e2e-grill/centro`, { waitUntil: 'load', timeout: 60000 });
    await sfPage.getByText('Burger Classico').first().waitFor({ state: 'visible', timeout: 30000 });
    await sfPage.waitForTimeout(800);
    const desktopOverflow = await sfPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
    assert.equal(desktopOverflow, false, 'Storefront desktop viewport must have no horizontal overflow');

    await sfPage.locator('button.product', { hasText: 'Burger Classico' }).first().click();
    await sfPage.locator('dialog.sheet[open]').waitFor({ state: 'visible' });
    await sfPage.waitForTimeout(300);
    await sfPage.locator('dialog.sheet[open]').getByRole('button', { name: /Adicionar/i }).click();
    await sfPage.getByRole('button', { name: /Sacola|Carrinho/i }).first().click();
    await sfPage.getByRole('button', { name: /\+ Adicionar/i }).first().click();
    await sfPage.getByText(/Batata Frita adicionado ao carrinho/i).waitFor({ state: 'visible' });
    await sfPage.locator('dialog.sheet[open] .cart-line', { hasText: 'Batata Frita' }).getByRole('button', { name: 'Remover' }).click();
    await sfPage.getByRole('button', { name: 'Fechar carrinho' }).click();
    await sfPage.locator('button.product', { hasText: 'Batata Frita' }).first().click();
    await sfPage.locator('dialog.sheet[open]').getByRole('button', { name: /Adicionar/i }).click();
    await sfPage.getByRole('button', { name: /Sacola|Carrinho/i }).first().click();
    await sfPage.getByRole('button', { name: /Finalizar pedido/i }).click();
    await sfPage.locator('dialog.sheet[open] input[name="name"]').fill('Cliente Simples');
    await sfPage.locator('dialog.sheet[open] input[name="phone"]').fill('11988887777');
    await sfPage.locator('dialog.sheet[open]').getByRole('button', { name: /Confirmar pedido/i }).click();
    await sfPage.locator('dialog.sheet[open]').getByText(/Pedido confirmado|Acompanhar pedido/i).waitFor({ state: 'visible', timeout: 15000 });

    // =========================================================================
    // PART 3: VERIFY ORDERS PANEL + COMMERCIAL ATTRIBUTION IN DB
    // =========================================================================
    await mwPage.goto(`${mwOrigin}/orders`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await mwPage.getByText('Combo Duplo E2E').first().waitFor({ state: 'visible', timeout: 90000 });
    await mwPage.getByText('Combo Duplo E2E').first().click();
    await mwPage.getByText('Cliente E2E').first().waitFor({ state: 'visible', timeout: 15000 });

    assert.equal(Number(psql(`SELECT count(*) FROM public.order_items oi JOIN public.orders o ON o.id=oi.order_id WHERE o.customer_name='Cliente E2E' AND oi.product_name='Combo Casal'`)),2);
    const attrCount = Number(psql(`SELECT count(*) FROM public.conversion_order_attributions WHERE tenant_id = '${T}' AND store_id = '${S1}';`).trim());
    assert.ok(attrCount >= 2, `Expected >= 2 attributed items (upsell + cross_sell), got ${attrCount}`);
    assert.equal(Number(psql(`SELECT count(*) FROM public.conversion_order_attributions a JOIN public.orders o ON o.id=a.order_id WHERE o.customer_name='Cliente Simples'`).trim()), 0);
    assert.equal(Number(psql(`SELECT sum(a.gross_item_cents) FROM public.conversion_order_attributions a JOIN public.orders o ON o.id=a.order_id WHERE o.customer_name='Cliente E2E' AND a.product_id='${P_FRIES}'`).trim()), 1200);
    const orderEventsCount = Number(psql(`SELECT count(*) FROM public.conversion_events WHERE tenant_id = '${T}' AND store_id = '${S1}' AND event_type = 'order_confirmed';`).trim());
    assert.equal(orderEventsCount, 2, `Expected 2 order_confirmed events, got ${orderEventsCount}`);

    await require('./mvp17-2-browser-cases.cjs')({mwPage,sfPage,mwOrigin,sfOrigin:`http://127.0.0.1:${PORT_SF}`,apiOrigin:`http://127.0.0.1:${PORT_API}`,categoryId:CAT,psql,attachProxyRouting,evidenceDir});
    console.log(`MVP17_PLAYWRIGHT_E2E_PASS orders=2 attributed_items=${attrCount}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (sfProc) sfProc.kill('SIGTERM');
    if (mwProc) mwProc.kill('SIGTERM');
    if (apiProc) apiProc.kill('SIGTERM');
    if (proxyServer) proxyServer.close();
    try { exec('docker', ['rm', '-f', pgrstContainer]); } catch {}
    try { exec('docker', ['rm', '-f', pgContainer]); } catch {}
    try { exec('docker', ['network', 'rm', netName]); } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

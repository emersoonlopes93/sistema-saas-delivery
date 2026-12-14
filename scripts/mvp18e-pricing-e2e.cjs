#!/usr/bin/env node
'use strict';
/**
 * MVP-18E — Playwright E2E Completo: Central de Precificação Inteligente & CMV por Canal
 * PostgreSQL 17.11 (68 migrations) + PostgREST + Auth Proxy + NestJS API + Next.js Merchant Web + Chromium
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
const JWT_SECRET = 'mvp18e-e2e-jwt-secret-minimum-32-characters';
const { publicKey: rsaPub } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwkPub = { ...rsaPub.export({ format: 'jwk' }), kid: 'e2e-key', alg: 'RS256', use: 'sig' };
const MW_NEXT_BIN = path.join(root, 'apps', 'merchant-web', 'node_modules', 'next', 'dist', 'bin', 'next');

const exec = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024, ...opts });

function signJwt(payload) {
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const h = b64({ alg: 'HS256', typ: 'JWT' });
  const p = b64(payload);
  const s = crypto.createHmac('sha256', JWT_SECRET).update(`${h}.${p}`).digest('base64url');
  return `${h}.${p}.${s}`;
}

async function waitReady(fn, label, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timeout waiting for ${typeof label === 'function' ? label() : label}`);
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

async function assertNoHorizontalOverflow(page, label) {
  const diff = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(diff <= 4, `${label}: overflow horizontal detectado (${diff}px)`);
}

async function main() {
  const args = process.argv.slice(2);
  const ssIdx = args.indexOf('--screenshot-dir');
  const screenshotDir =
    ssIdx >= 0 && args[ssIdx + 1]
      ? args[ssIdx + 1]
      : path.join(os.tmpdir(), `mvp18e-screenshots-${process.pid}`);
  fs.mkdirSync(screenshotDir, { recursive: true });

  const PORT_PGRST = await getFreePort();
  const PORT_PROXY = await getFreePort();
  const PORT_API = await getFreePort();
  const PORT_MW = await getFreePort();

  const netName = `mvp18e-e2e-net-${process.pid}`;
  const pgContainer = `mvp18e-e2e-pg-${process.pid}`;
  const pgrstContainer = `mvp18e-e2e-pgrst-${process.pid}`;

  let proxyServer;
  let apiProc;
  let mwProc;
  let browser;

  const psql = (sql) =>
    exec(
      'docker',
      ['exec', '-i', pgContainer, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'],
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
        if (
          exec('docker', ['exec', pgContainer, 'pg_isready', '-U', 'supabase_admin', '-d', 'postgres']).includes('accepting connections') &&
          psql('SELECT 1;') === '1'
        ) {
          if (++stable >= 3) break;
        }
      } catch {
        stable = 0;
      }
      await new Promise((r) => setTimeout(r, 1200));
    }
    assert.ok(stable >= 3, 'PostgreSQL 17.11 did not start');

    psql('CREATE SCHEMA IF NOT EXISTS storage; CREATE TABLE IF NOT EXISTS storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE TABLE IF NOT EXISTS storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text,name text,owner uuid,created_at timestamptz DEFAULT now(),metadata jsonb); ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;');
    const migDir = path.join(root, 'supabase', 'migrations');
    const migFiles = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
    assert.ok(migFiles.length >= 68, `Expected >= 68 migrations, found ${migFiles.length}`);
    for (const f of migFiles) psql(fs.readFileSync(path.join(migDir, f), 'utf8'));

    psql(`ALTER ROLE authenticator WITH LOGIN PASSWORD 'postgres';
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT coalesce(nullif(pg_catalog.current_setting('request.jwt.claim.sub', true), ''), (nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid;
      $$;`);

    exec('docker', [
      'run', '-d', '--name', pgrstContainer, '--network', netName,
      '-p', `127.0.0.1:${PORT_PGRST}:3000`,
      '-e', `PGRST_DB_URI=postgres://authenticator:postgres@${pgContainer}:5432/postgres`,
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

    psql(`
      INSERT INTO auth.users(id, email) VALUES ('${OWNER}', 'owner@e2e.local');
      INSERT INTO public.profiles(id, full_name, email) VALUES ('${OWNER}', 'Owner E2E', 'owner@e2e.local');
      INSERT INTO public.tenants(id, name, slug, status) VALUES ('${T}', 'E2E Burger House', 'e2e-burger', 'active');
      INSERT INTO public.subscriptions(tenant_id, plan_id, status) VALUES ('${T}', 'c0000000-0000-0000-0000-000000000003', 'active');
      INSERT INTO public.stores(id, tenant_id, name, slug, status) VALUES
        ('${S1}', '${T}', 'Loja Centro', 'centro', 'active'),
        ('${S2}', '${T}', 'Loja Jardins', 'jardins', 'active');
      INSERT INTO public.tenant_memberships(tenant_id, user_id, role_id, status)
      SELECT '${T}', '${OWNER}', id, 'active' FROM public.roles WHERE code = 'owner';
      INSERT INTO public.store_order_settings(tenant_id, store_id, delivery_enabled, pickup_enabled, cash_enabled, card_enabled, pix_enabled) VALUES
        ('${T}', '${S1}', true, true, true, true, true),
        ('${T}', '${S2}', true, true, true, true, true)
      ON CONFLICT (tenant_id, store_id) DO UPDATE SET pickup_enabled = true;
      INSERT INTO public.store_operating_status(tenant_id, store_id, schedule_enforced, manual_override, is_paused) VALUES
        ('${T}', '${S1}', false, 'open', false),
        ('${T}', '${S2}', false, 'open', false)
      ON CONFLICT (store_id) DO UPDATE SET schedule_enforced = false, manual_override = 'open', is_paused = false;
    `);

    // Insumos com abertura valorizada na Loja 1
    const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');
    const ingBeef = JSON.parse(psql(`SELECT public.create_inventory_ingredient('${T}','${S1}','${OWNER}','{"name":"Carne Bovina","unit":"kg","itemKind":"raw","minQtyMilli":2000000,"opening":{"qtyMilli":10000000,"costKnown":true,"totalCostCents":40000}}'::jsonb,'${crypto.randomUUID()}','${sha('beef')}')`)).ingredientId;
    const ingBun = JSON.parse(psql(`SELECT public.create_inventory_ingredient('${T}','${S1}','${OWNER}','{"name":"Pão Brioche","unit":"unit","itemKind":"raw","minQtyMilli":20000,"opening":{"qtyMilli":100000,"costKnown":true,"totalCostCents":20000}}'::jsonb,'${crypto.randomUUID()}','${sha('bun')}')`)).ingredientId;
    const ingBox = JSON.parse(psql(`SELECT public.create_inventory_ingredient('${T}','${S1}','${OWNER}','{"name":"Embalagem Kraft","unit":"unit","itemKind":"packaging","minQtyMilli":20000,"opening":{"qtyMilli":100000,"costKnown":true,"totalCostCents":15000}}'::jsonb,'${crypto.randomUUID()}','${sha('box')}')`)).ingredientId;

    // Catálogo + ficha técnica para X-Burger E2E (200g carne R$8 + 1 pão R$2 + 1 embalagem R$1,50 = R$11,50)
    const catId = crypto.randomUUID();
    const prodBurger = crypto.randomUUID();
    const varBurger = crypto.randomUUID();
    const prodJuice = crypto.randomUUID();
    const varJuice = crypto.randomUUID();
    const recId = crypto.randomUUID();

    psql(`
      INSERT INTO public.catalog_categories(id, tenant_id, name, slug, active) VALUES ('${catId}', '${T}', 'Burgers', 'burgers', true);
      INSERT INTO public.catalog_products(id, tenant_id, category_id, name, status) VALUES
        ('${prodBurger}', '${T}', '${catId}', 'X-Burger E2E', 'active'),
        ('${prodJuice}', '${T}', '${catId}', 'Suco Sem Ficha', 'active');
      INSERT INTO public.catalog_variants(id, tenant_id, product_id, name, price_cents, active) VALUES
        ('${varBurger}', '${T}', '${prodBurger}', 'Padrão', 2500, true),
        ('${varJuice}', '${T}', '${prodJuice}', '300ml', 1200, true);
      INSERT INTO public.inventory_recipes(id, tenant_id, target_type, variant_id)
      VALUES ('${recId}', '${T}', 'variant', '${varBurger}');
      INSERT INTO public.inventory_recipe_items(tenant_id, recipe_id, ingredient_id, quantity_milli, unit) VALUES
        ('${T}', '${recId}', '${ingBeef}', 200000, 'g'),
        ('${T}', '${recId}', '${ingBun}', 1000, 'unit'),
        ('${T}', '${recId}', '${ingBox}', 1000, 'unit');
    `);

    const serviceJwt = signJwt({ role: 'service_role', iss: 'supabase', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 });
    const ownerJwt = signJwt({ sub: OWNER, aud: 'authenticated', role: 'authenticated', email: 'owner@e2e.local', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 });

    proxyServer = http.createServer(async (req, res) => {
      const url = new URL(req.url, `http://127.0.0.1:${PORT_PROXY}`);
      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      const body = Buffer.concat(chunks);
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
        NODE_ENV: 'test', APP_ENV: 'test', PORT: String(PORT_API),
        CORS_ORIGINS: `http://127.0.0.1:${PORT_MW}`,
        SUPABASE_URL: `http://127.0.0.1:${PORT_PROXY}`,
        SUPABASE_ANON_KEY: serviceJwt, SUPABASE_PUBLISHABLE_KEY: serviceJwt,
        SUPABASE_SERVICE_ROLE_KEY: serviceJwt, SUPABASE_SECRET_KEY: serviceJwt,
        SUPABASE_JWT_SECRET: JWT_SECRET,
        WEB_PUSH_ENABLED: 'false', WEB_PUSH_WORKER_ENABLED: 'false',
        OPERATIONAL_ALERTS_WORKER_ENABLED: 'false',
        FINANCE_LEDGER_POSTING_ENABLED: 'false',
        RATE_LIMIT_AUTHENTICATED_PER_MIN: '3000',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let apiLogs = '';
    apiProc.stdout.on('data', (c) => (apiLogs += c.toString()));
    apiProc.stderr.on('data', (c) => (apiLogs += c.toString()));
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_API}/api/health/ready`)).ok, () => `API (${apiLogs.slice(-400)})`);

    mwProc = spawn('node', [MW_NEXT_BIN, 'dev', '-p', String(PORT_MW), '-H', '127.0.0.1'], {
      cwd: path.join(root, 'apps', 'merchant-web'),
      env: {
        ...process.env,
        NODE_ENV: 'test',
        API_URL: `http://127.0.0.1:${PORT_API}/api`,
        NEXT_PUBLIC_API_URL: `http://127.0.0.1:${PORT_API}/api`,
        NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${PORT_PROXY}`,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: serviceJwt,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: serviceJwt,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let mwLogs = '';
    mwProc.stderr.on('data', (c) => (mwLogs += c.toString()));
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_MW}/inventory/pricing`, { redirect: 'manual' })).status > 0, () => `MW (${mwLogs.slice(-400)})`);

    browser = await chromium.launch({ headless: true });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addInitScript(({ token, tId, sId, ownerId }) => {
      localStorage.setItem('saas_tenant_id', tId);
      localStorage.setItem('saas_store_id', sId);
      const session = {
        access_token: token,
        refresh_token: 'e2e-refresh',
        token_type: 'bearer',
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: { id: ownerId, email: 'owner@e2e.local', aud: 'authenticated', role: 'authenticated' },
      };
      localStorage.setItem('sb-127-auth-token', JSON.stringify(session));
      localStorage.setItem('sb-zuysaglsyixtxszmrlex-auth-token', JSON.stringify(session));
    }, { token: ownerJwt, tId: T, sId: S1, ownerId: OWNER });

    const encodedSession = `base64-${Buffer.from(JSON.stringify({
      access_token: ownerJwt, refresh_token: 'e2e-refresh', token_type: 'bearer',
      expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: OWNER, email: 'owner@e2e.local', role: 'authenticated', aud: 'authenticated' },
    })).toString('base64url')}`;
    await ctx.addCookies([
      { name: 'sb-127-auth-token', value: encodedSession, domain: '127.0.0.1', path: '/' },
      { name: 'sb-zuysaglsyixtxszmrlex-auth-token', value: encodedSession, domain: '127.0.0.1', path: '/' },
    ]);

    const pageOrigin = `http://127.0.0.1:${PORT_MW}`;
    const page = await ctx.newPage();
    page.on('response', async (r) => {
      if (r.status() >= 400 && !r.url().includes('favicon')) {
        const txt = await r.text().catch(() => '');
        console.error(`[HTTP ${r.status()}] ${r.url()} -> ${txt.slice(0, 200)}`);
      }
    });
    await page.route('**/*', async (route) => {
      const reqUrl = new URL(route.request().url());
      if (reqUrl.origin !== pageOrigin && (reqUrl.pathname.startsWith('/api/') || reqUrl.pathname.startsWith('/auth/v1/'))) {
        const targetBase = reqUrl.pathname.startsWith('/auth/v1/') ? `http://127.0.0.1:${PORT_PROXY}` : `http://127.0.0.1:${PORT_API}`;
        const target = `${targetBase}${reqUrl.pathname}${reqUrl.search}`;
        const method = route.request().method();
        const headers = { ...route.request().headers(), connection: 'close' };
        delete headers.host;
        const postData = route.request().postDataBuffer();
        try {
          const proxied = await fetch(target, {
            method,
            headers,
            body: method === 'GET' || method === 'HEAD' || method === 'OPTIONS' ? undefined : postData ?? undefined,
          });
          const buf = Buffer.from(await proxied.arrayBuffer());
          const resHeaders = {};
          proxied.headers.forEach((v, k) => { resHeaders[k] = v; });
          return await route.fulfill({ status: proxied.status, headers: resHeaders, body: buf });
        } catch (err) {
          console.error('[ROUTE ERR]', method, reqUrl.pathname, err && err.message);
          return await route.abort().catch(() => {});
        }
      }
      return route.continue();
    });

    await waitReady(
      async () => (await fetch(`${pageOrigin}/inventory/pricing`, { redirect: 'manual', headers: { cookie: `sb-127-auth-token=${encodedSession}` } })).status === 200,
      'MW /inventory/pricing',
      90000,
    );
    await page.goto(`${pageOrigin}/inventory/pricing`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.getByTestId('pricing-tab-overview').waitFor({ timeout: 60000 });

    // 1. Criar perfis Cardápio próprio e iFood pela UI
    await page.getByTestId('pricing-tab-profiles').click();
    await page.getByTestId('pricing-new-profile-btn').click();
    await page.getByTestId('profile-channel-select').selectOption('storefront');
    await page.getByTestId('profile-name-input').fill('Cardápio Próprio Padrão');
    await page.getByTestId('profile-commission-input').fill('0');
    await page.getByTestId('profile-payment-fee-input').fill('2');
    await page.getByTestId('profile-tax-input').fill('6');
    await page.getByTestId('profile-fixed-fee-input').fill('0');
    await page.getByTestId('profile-target-margin-input').fill('30');
    await page.getByRole('button', { name: 'Criar perfil' }).click();
    await page.getByTestId('pricing-profile-card-storefront').waitFor({ timeout: 15000 });

    await page.getByTestId('pricing-new-profile-btn').click();
    await page.getByTestId('profile-channel-select').selectOption('ifood');
    await page.getByTestId('profile-name-input').fill('iFood Entrega Parceira');
    await page.getByTestId('profile-commission-input').fill('23');
    await page.getByTestId('profile-payment-fee-input').fill('3.2');
    await page.getByTestId('profile-tax-input').fill('6');
    await page.getByTestId('profile-fixed-fee-input').fill('1');
    await page.getByTestId('profile-target-margin-input').fill('30');
    await page.getByRole('button', { name: 'Criar perfil' }).click();
    await page.getByTestId('pricing-profile-card-ifood').waitFor({ timeout: 15000 });
    await page.screenshot({ path: path.join(screenshotDir, '02-profiles-light.png'), fullPage: true });

    // 2. Visão geral
    await page.getByTestId('pricing-tab-overview').click();
    await page.getByTestId('kpi-healthy').waitFor({ timeout: 15000 });
    await assertNoHorizontalOverflow(page, 'overview desktop');
    await page.screenshot({ path: path.join(screenshotDir, '01-overview-light-desktop.png'), fullPage: true });

    // 3. Rentabilidade estimada do catálogo
    await page.getByTestId('pricing-tab-catalog').click();
    await page.getByTestId(`pricing-row-${prodBurger}`).waitFor({ timeout: 15000 });
    const burgerRowText = await page.getByTestId(`pricing-row-${prodBurger}`).textContent();
    assert.ok(burgerRowText.includes('11,50'), `Expected R$ 11,50 direct cost in row, got: ${burgerRowText}`);
    const juiceRowText = await page.getByTestId(`pricing-row-${prodJuice}`).textContent();
    assert.ok(juiceRowText.includes('Sem ficha técnica'), `Expected missing_recipe badge, got: ${juiceRowText}`);
    await page.screenshot({ path: path.join(screenshotDir, '03-catalog-profitability.png'), fullPage: true });

    // 4. Simulador unitário + persistência + aplicação voluntária segura (e bloqueio no iFood)
    await page.getByTestId('pricing-tab-simulator').click();
    await page.getByTestId('sim-product-select').selectOption(`${prodBurger}:${varBurger}`);
    await page.getByTestId('sim-channel-select').selectOption('ifood');
    await page.getByTestId('sim-run-btn').click();
    await page.getByTestId('sim-kpi-suggested').waitFor({ timeout: 15000 });
    // No iFood o botão de aplicar preço deve estar desabilitado
    const ifoodBtnDisabled = await page.getByTestId('sim-apply-price-btn').isDisabled();
    assert.equal(ifoodBtnDisabled, true, 'Apply price must be disabled on marketplace channel (iFood)');

    // Troca para Cardápio próprio, simula com arredondamento ,90, salva e aplica
    await page.getByTestId('sim-channel-select').selectOption('storefront');
    await page.getByTestId('sim-rounding-select').selectOption('ending_90');
    await page.getByTestId('sim-persist-btn').click();
    await page.getByText('Simulação salva no histórico auditável').waitFor({ timeout: 15000 });
    await page.screenshot({ path: path.join(screenshotDir, '04-simulator-unit.png'), fullPage: true });

    await page.getByTestId('sim-apply-price-btn').click();
    await page.getByTestId('apply-price-input').fill('27.90');
    await page.getByRole('button', { name: 'Confirmar aplicação de preço' }).click();
    await page.getByText('Preço aplicado ao catálogo local com registro auditável').waitFor({ timeout: 15000 });

    // Confirma persistência real no PostgreSQL
    const dbOverride = psql(`SELECT price_override_cents FROM public.catalog_store_variants WHERE tenant_id='${T}' AND store_id='${S1}' AND variant_id='${varBurger}'`);
    assert.equal(dbOverride, '2790', 'Store override must be persisted in catalog_store_variants');
    const auditCnt = psql(`SELECT count(*) FROM public.pricing_price_applications WHERE tenant_id='${T}' AND store_id='${S1}' AND applied_price_cents=2790`);
    assert.equal(auditCnt, '1', 'Immutable price application audit row must exist');

    // 5. Simulador de cesta
    await page.getByTestId('sim-mode-basket').click();
    await page.getByTestId('sim-basket-run-btn').click();
    await page.getByTestId('sim-kpi-cost').waitFor({ timeout: 15000 });
    await page.screenshot({ path: path.join(screenshotDir, '05-simulator-basket.png'), fullPage: true });

    // 6. Comparação por canal
    await page.getByTestId('pricing-tab-compare').click();
    await page.getByTestId('compare-row-storefront').waitFor({ timeout: 15000 });
    await page.getByTestId('compare-row-ifood').waitFor({ timeout: 15000 });
    await page.screenshot({ path: path.join(screenshotDir, '06-compare-channels.png'), fullPage: true });

    // 7. Tema escuro desktop + Tablet + Mobile sem overflow horizontal
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await page.getByTestId('pricing-tab-catalog').click();
    await page.waitForTimeout(300);
    await assertNoHorizontalOverflow(page, 'dark desktop');
    await page.screenshot({ path: path.join(screenshotDir, '07-pricing-dark-desktop.png'), fullPage: true });

    await page.evaluate(() => document.documentElement.classList.remove('dark'));
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.waitForTimeout(300);
    await assertNoHorizontalOverflow(page, 'tablet 768x1024');
    await page.screenshot({ path: path.join(screenshotDir, '08-pricing-tablet.png'), fullPage: true });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    await assertNoHorizontalOverflow(page, 'mobile 390x844');
    await page.screenshot({ path: path.join(screenshotDir, '09-pricing-mobile.png'), fullPage: true });

    console.log(`MVP-18E Playwright E2E PASSED! Screenshots saved to ${screenshotDir}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (mwProc) mwProc.kill();
    if (apiProc) apiProc.kill();
    if (proxyServer) proxyServer.close();
    for (const c of [pgrstContainer, pgContainer]) {
      try { exec('docker', ['rm', '-f', c]); } catch {}
    }
    try { exec('docker', ['network', 'rm', netName]); } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

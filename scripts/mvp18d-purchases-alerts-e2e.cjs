#!/usr/bin/env node
'use strict';
/**
 * MVP-18D — Playwright E2E Completo: Compras, Fornecedores, Reposição, Alertas de Estoque e Central de Notificações
 * PostgreSQL 17.11 (67 migrations) + PostgREST + Auth Proxy + NestJS API + Next.js Merchant Web + Chromium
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
const JWT_SECRET = 'mvp18d-e2e-jwt-secret-minimum-32-characters';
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
    try { if (await fn()) return; } catch {}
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
  const screenshotDir = ssIdx >= 0 && args[ssIdx + 1]
    ? args[ssIdx + 1]
    : path.join(os.tmpdir(), `mvp18d-screenshots-${process.pid}`);
  fs.mkdirSync(screenshotDir, { recursive: true });

  const PORT_PGRST = await getFreePort();
  const PORT_PROXY = await getFreePort();
  const PORT_API = await getFreePort();
  const PORT_MW = await getFreePort();

  const netName = `mvp18d-e2e-net-${process.pid}`;
  const pgContainer = `mvp18d-e2e-pg-${process.pid}`;
  const pgrstContainer = `mvp18d-e2e-pgrst-${process.pid}`;

  let proxyServer;
  let apiProc;
  let mwProc;
  let browser;

  const psql = (sql) =>
    exec('docker', ['exec', '-i', pgContainer, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql }).trim();

  try {
    exec('docker', ['network', 'create', netName]);
    exec('docker', ['run', '-d', '--name', pgContainer, '--network', netName, '-e', 'POSTGRES_PASSWORD=postgres', 'supabase/postgres:17.11.0.011']);

    let stable = 0;
    for (let i = 0; i < 60; i++) {
      try {
        if (exec('docker', ['exec', pgContainer, 'pg_isready', '-U', 'supabase_admin', '-d', 'postgres']).includes('accepting connections') && psql('SELECT 1;') === '1') {
          if (++stable >= 3) break;
        }
      } catch { stable = 0; }
      await new Promise((r) => setTimeout(r, 1200));
    }
    assert.ok(stable >= 3, 'PostgreSQL 17.11 did not start');

    psql('CREATE SCHEMA IF NOT EXISTS storage; CREATE TABLE IF NOT EXISTS storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE TABLE IF NOT EXISTS storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text,name text,owner uuid,created_at timestamptz DEFAULT now(),metadata jsonb); ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;');
    const migDir = path.join(root, 'supabase', 'migrations');
    const migFiles = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
    assert.ok(migFiles.length >= 67, `Expected >= 67 migrations, found ${migFiles.length}`);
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
      INSERT INTO public.tenants(id, name, slug, status) VALUES ('${T}', 'E2E Grill', 'e2e-grill', 'active');
      INSERT INTO public.subscriptions(tenant_id, plan_id, status) VALUES ('${T}', 'c0000000-0000-0000-0000-000000000003', 'active');
      INSERT INTO public.stores(id, tenant_id, name, slug, status) VALUES
        ('${S1}', '${T}', 'Loja Centro', 'centro', 'active'),
        ('${S2}', '${T}', 'Loja Jardins', 'jardins', 'active');
      INSERT INTO public.tenant_memberships(tenant_id, user_id, role_id, status)
      SELECT '${T}', '${OWNER}', id, 'active' FROM public.roles WHERE code = 'owner';
      INSERT INTO public.store_order_settings(tenant_id, store_id, delivery_enabled, pickup_enabled, cash_enabled, card_enabled, pix_enabled) VALUES
        ('${T}', '${S1}', false, true, true, true, true),
        ('${T}', '${S2}', false, true, true, true, true)
      ON CONFLICT (tenant_id, store_id) DO UPDATE SET pickup_enabled = true;
      INSERT INTO public.store_operating_status(tenant_id, store_id, schedule_enforced, manual_override, is_paused) VALUES
        ('${T}', '${S1}', false, 'open', false),
        ('${T}', '${S2}', false, 'open', false)
      ON CONFLICT (store_id) DO UPDATE SET schedule_enforced = false, manual_override = 'open', is_paused = false;
    `);

    const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');
    const ingCond = JSON.parse(psql(`SELECT public.create_inventory_ingredient('${T}','${S1}','${OWNER}','{"name":"Leite Condensado","unit":"kg","itemKind":"raw","minQtyMilli":20000000}'::jsonb,'${crypto.randomUUID()}','${sha('h1')}')`)).ingredientId;
    const ingAcu = JSON.parse(psql(`SELECT public.create_inventory_ingredient('${T}','${S1}','${OWNER}','{"name":"Açúcar Refinado","unit":"kg","itemKind":"raw","minQtyMilli":5000000}'::jsonb,'${crypto.randomUUID()}','${sha('h2')}')`)).ingredientId;
    psql(`INSERT INTO public.inventory_store_balances(tenant_id,store_id,ingredient_id,current_qty_milli,min_qty_milli) VALUES('${T}','${S2}','${ingCond}',0,1000000) ON CONFLICT DO NOTHING`);

    // Catálogo + Pedido atrasado + Impressão falha para testar Central de Notificações
    const catId = crypto.randomUUID(), prodId = crypto.randomUUID(), varId = crypto.randomUUID();
    psql(`INSERT INTO public.catalog_categories(id,tenant_id,name,slug,active) VALUES('${catId}','${T}','Lanches','lanches-e2e',true);
      INSERT INTO public.catalog_products(id,tenant_id,category_id,name,status) VALUES('${prodId}','${T}','${catId}','X-E2E','active');
      INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active) VALUES('${varId}','${T}','${prodId}','Único',2500,true);`);
    psql(`UPDATE public.store_operational_alert_settings SET delays_monitoring_started_at = now() - interval '30 minutes', acceptance_delay_minutes = 2 WHERE tenant_id='${T}' AND store_id='${S1}'`);
    const ordPending = JSON.parse(psql(`SELECT public.create_public_order('${T}','${S1}','${crypto.randomUUID()}','${sha('ord-delay')}','{"customerName":"Cliente Delay","customerPhone":"11999999999","fulfillmentType":"pickup","paymentMethod":"card","items":[{"productId":"${prodId}","productName":"X-E2E","variantId":"${varId}","variantName":"Único","quantity":1,"unitPriceCents":2500,"extrasCents":0,"totalCents":2500,"modifiers":[]}]}'::jsonb)`));
    psql(`UPDATE public.orders SET created_at = now() - interval '6 minutes' WHERE id='${ordPending.id}'`);
    psql(`SELECT public.evaluate_store_operational_alerts('${T}','${S1}',now(),200)`);
    const prtId = psql(`INSERT INTO public.store_printers(tenant_id,store_id,name,destination,paper_width,connection_type,connection_target) VALUES('${T}','${S1}','Cozinha','kitchen','80mm','simulator','sim://1') RETURNING id`);
    const pjId = psql(`INSERT INTO public.print_jobs(tenant_id,store_id,printer_id,order_id,destination,document_type,paper_width,trigger_source,idempotency_key,status,rendered_text,escpos_payload_base64,payload_sha256) VALUES('${T}','${S1}','${prtId}','${ordPending.id}','kitchen','kitchen_ticket','80mm','manual','pj-e2e','processing','txt','dHh0','${sha('hash1')}') RETURNING id`);
    psql(`UPDATE public.print_jobs SET status='failed', last_error_code='PAPER_OUT' WHERE id='${pjId}'`);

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
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_MW}/inventory`, { redirect: 'manual' })).status > 0, () => `MW (${mwLogs.slice(-400)})`);

    browser = await chromium.launch({ headless: true });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addInitScript(({ token, tId, sId, ownerId }) => {
      localStorage.setItem('saas_tenant_id', tId);
      localStorage.setItem('saas_tenant_name', 'E2E Grill');
      localStorage.setItem('saas_tenant_slug', 'e2e-grill');
      localStorage.setItem('saas_store_id', sId);
      localStorage.setItem('saas_store_name', 'Loja Centro');
      localStorage.setItem('saas_store_slug', 'centro');
      const sessionPayload = JSON.stringify({
        access_token: token, refresh_token: 'rt-e2e', token_type: 'bearer',
        expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
        user: { id: ownerId, email: 'owner@e2e.local', role: 'authenticated' },
      });
      localStorage.setItem('sb-127-auth-token', sessionPayload);
      localStorage.setItem('sb-zuysaglsyixtxszmrlex-auth-token', sessionPayload);
    }, { token: ownerJwt, tId: T, sId: S1, ownerId: OWNER });

    const pageOrigin = `http://127.0.0.1:${PORT_MW}`;
    const encodedSession = `base64-${Buffer.from(JSON.stringify({
      access_token: ownerJwt, refresh_token: 'rt-e2e', token_type: 'bearer',
      expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: OWNER, email: 'owner@e2e.local', role: 'authenticated' },
    })).toString('base64url')}`;
    await ctx.addCookies([
      { name: 'sb-127-auth-token', value: encodedSession, domain: '127.0.0.1', path: '/' },
      { name: 'sb-zuysaglsyixtxszmrlex-auth-token', value: encodedSession, domain: '127.0.0.1', path: '/' },
    ]);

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

    await waitReady(async () => (await fetch(`${pageOrigin}/inventory`, { redirect: 'manual', headers: { cookie: `sb-127-auth-token=${encodedSession}` } })).status === 200, 'MW /inventory', 90000);
    await page.goto(`${pageOrigin}/inventory`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.getByText('Estoque e Ficha Técnica').waitFor({ timeout: 60000 });
    await page.waitForSelector('text=Leite Condensado');

    // 1. Verificar Central de Notificações (Pendências vs Histórico vs Limites da Loja)
    await page.click('[data-testid="notification-center-trigger"]');
    await page.waitForSelector('[data-testid="notification-center-panel"]');
    await page.waitForSelector('[data-testid="notification-view-pending"]');
    const panelText = await page.textContent('[data-testid="notification-center-panel"]');
    assert.ok(panelText.includes('Estoque'), 'Alerta de estoque deve estar visível nas pendências');
    assert.ok(panelText.includes('Aceite') || panelText.includes('atraso') || panelText.includes('impress'), 'Atraso/impressão nas pendências');
    await page.screenshot({ path: path.join(screenshotDir, '01-notification-center-pending.png') });

    // Aceitar pedido no DB -> resolve order.acceptance_delayed e move para Histórico
    psql(`SELECT public.transition_order_status('${T}','${S1}','${ordPending.id}','pending','accepted','${OWNER}',NULL)`);
    await page.click('[data-testid="notification-view-history"]');
    await page.waitForTimeout(400);
    await page.click('button[aria-label="Atualizar alertas"]');
    await page.waitForTimeout(400);

    // Abrir preferências & limites da loja
    await page.click('[data-testid="notification-prefs-open"]');
    await page.waitForSelector('[data-testid="store-alert-thresholds-section"]');
    await page.screenshot({ path: path.join(screenshotDir, '02-notification-store-thresholds.png') });
    await page.fill('#store-delay-accept', '4');
    await page.click('button:has-text("Salvar preferências")');
    await page.waitForSelector('#store-delay-accept', { state: 'detached' });
    assert.equal(psql(`SELECT acceptance_delay_minutes FROM public.store_operational_alert_settings WHERE store_id='${S1}'`), '4');
    await page.click('button[aria-label="Fechar central de alertas"]');

    // 2. Fornecedores: cadastrar Distribuidora Alpha
    await page.click('button:has-text("Fornecedores")');
    await page.waitForSelector('[data-testid="btn-new-supplier"]');
    await page.click('[data-testid="btn-new-supplier"]');
    await page.fill('[data-testid="supplier-trade-name"]', 'Distribuidora Alpha');
    await page.click('button:has-text("Cadastrar fornecedor")');
    await page.waitForSelector('text=Distribuidora Alpha');
    await page.screenshot({ path: path.join(screenshotDir, '03-suppliers-list.png') });

    // 3. Cadastrar embalagem composta 27 x 395 g em Leite Condensado
    await page.click('button:has-text("Insumos")');
    await page.waitForSelector('text=Leite Condensado');
    await page.click('tr:has-text("Leite Condensado") button:has-text("Embalagens")');
    await page.fill('input[placeholder*="Balde"]', 'Caixa 27x395g');
    await page.click('label:has-text("Embalagem composta") input');
    await page.fill('input[placeholder="Qtd subunidades"]', '27');
    await page.fill('input[placeholder="Conteúdo cada"]', '395');
    await page.selectOption('form select >> nth=1', 'g');
    await page.click('button:has-text("Adicionar")');
    await page.waitForSelector('text=Caixa 27x395g');
    await page.click('button:has-text("Fechar")');

    // 4. Compras: rascunho -> saldo inalterado -> confirmar -> estoque e financeiro atualizados
    await page.click('button:has-text("Compras")');
    await page.click('[data-testid="btn-new-purchase"]');
    await page.waitForSelector('[data-testid="purchase-form-modal"]');
    await page.selectOption('[data-testid="purchase-supplier-select"]', { label: 'Distribuidora Alpha' });
    await page.selectOption('[data-testid="purchase-item-ing-0"]', ingCond);
    const boxOpt = await page.locator('[data-testid="purchase-item-pack-0"] option', { hasText: 'Caixa 27x395g' }).getAttribute('value');
    await page.selectOption('[data-testid="purchase-item-pack-0"]', boxOpt);
    await page.fill('[data-testid="purchase-item-qty-0"]', '1');
    await page.fill('[data-testid="purchase-item-price-0"]', '100,00');
    await page.fill('[data-testid="purchase-freight"]', '10,00');
    await page.selectOption('[data-testid="purchase-financial-mode"]', 'payable_open');
    await page.screenshot({ path: path.join(screenshotDir, '04-purchase-modal-light.png') });

    await page.click('[data-testid="purchase-save-draft"]');
    await page.waitForSelector('text=Rascunho salvo com sucesso');
    assert.equal(psql(`SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id='${S1}' AND ingredient_id='${ingCond}'`), '0', 'Rascunho não deve alterar saldo');

    await page.click('button:has-text("Detalhes")');
    await page.waitForSelector('button:has-text("Confirmar recebimento")');
    await page.click('button:has-text("Confirmar recebimento")');
    await page.waitForSelector('button:has-text("Confirmar recebimento")', { state: 'detached' });
    await page.waitForSelector('text=Rascunho confirmado');
    assert.equal(psql(`SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id='${S1}' AND ingredient_id='${ingCond}'`), '10665000');
    assert.equal(psql(`SELECT count(*) FROM public.finance_payables WHERE tenant_id='${T}' AND store_id='${S1}'`), '1');

    // Fechar modal detalhe & checar comparação de preços
    await page.click('button:has-text("Fechar")');
    await page.click('[data-testid="tab-price-comparison"]');
    await page.waitForSelector('text=Comparação normalizada entre fornecedores');
    await page.screenshot({ path: path.join(screenshotDir, '05-price-comparison.png') });

    // 5. Reposição: editar metas -> iniciar rascunho de compra pré-preenchido
    await page.click('button:has-text("Reposição")');
    await page.waitForSelector('text=Açúcar Refinado');
    await page.screenshot({ path: path.join(screenshotDir, '06-replenishment-light.png') });
    await page.click('tr:has-text("Açúcar Refinado") input[type="checkbox"]');
    await page.click('[data-testid="btn-replenish-to-draft"]');
    await page.waitForSelector('[data-testid="purchase-form-modal"]');
    await page.click('[data-testid="purchase-form-modal"] button:has-text("Fechar")');
    await page.click('button:has-text("Reposição")');
    await page.waitForSelector('text=Açúcar Refinado');

    // 6. Validação visual tema escuro + responsividade (Desktop, Tablet, Mobile)
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(screenshotDir, '07-replenishment-dark-desktop.png') });
    await assertNoHorizontalOverflow(page, 'desktop');

    await page.setViewportSize({ width: 768, height: 1024 });
    await page.waitForTimeout(200);
    await assertNoHorizontalOverflow(page, 'tablet');
    await page.screenshot({ path: path.join(screenshotDir, '08-replenishment-tablet.png') });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    await assertNoHorizontalOverflow(page, 'mobile');
    await page.screenshot({ path: path.join(screenshotDir, '09-replenishment-mobile.png') });

    // Confirmar isolamento da Loja S2
    const balS2 = psql(`SELECT current_qty_milli FROM public.inventory_store_balances WHERE store_id='${S2}' AND ingredient_id='${ingCond}'`);
    assert.equal(balS2, '0', 'Loja Jardins segue com saldo 0');

    console.log(JSON.stringify({ result: 'PASS', screenshotDir, screenshots: fs.readdirSync(screenshotDir).sort() }));
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (mwProc) mwProc.kill('SIGTERM');
    if (apiProc) apiProc.kill('SIGTERM');
    if (proxyServer) proxyServer.close();
    try { exec('docker', ['rm', '-f', pgrstContainer, pgContainer], { stdio: 'ignore' }); } catch {}
    try { exec('docker', ['network', 'rm', netName], { stdio: 'ignore' }); } catch {}
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

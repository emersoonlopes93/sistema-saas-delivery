#!/usr/bin/env node
'use strict';
/**
 * MVP-18A — Playwright E2E Administrativo + Validação Visual/Responsiva
 * PostgreSQL 17.11 (64 migrations) + PostgREST + Auth Proxy + NestJS API + Next.js Merchant Web + Chromium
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
const JWT_SECRET = 'mvp18a-e2e-jwt-secret-minimum-32-characters';
const { publicKey: rsaPub, privateKey: rsaPriv } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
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

async function waitReady(fn, label, timeoutMs = 60000) {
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

async function main() {
  const args = process.argv.slice(2);
  const ssIdx = args.indexOf('--screenshot-dir');
  const screenshotDir = ssIdx >= 0 && args[ssIdx + 1]
    ? args[ssIdx + 1]
    : path.join(os.tmpdir(), `mvp18a-screenshots-${process.pid}`);
  fs.mkdirSync(screenshotDir, { recursive: true });

  const PORT_PGRST = await getFreePort();
  const PORT_PROXY = await getFreePort();
  const PORT_API = await getFreePort();
  const PORT_MW = await getFreePort();

  const netName = `mvp18a-e2e-net-${process.pid}`;
  const pgContainer = `mvp18a-e2e-pg-${process.pid}`;
  const pgrstContainer = `mvp18a-e2e-pgrst-${process.pid}`;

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
    assert.ok(migFiles.length >= 64, `Expected >= 64 migrations, found ${migFiles.length}`);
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

    const recipeCategory=crypto.randomUUID(), recipeProduct=crypto.randomUUID(), recipeSmall=crypto.randomUUID(), recipeLarge=crypto.randomUUID();
    psql(`INSERT INTO public.catalog_categories(id,tenant_id,name,slug,active) VALUES('${recipeCategory}','${T}','Sobremesas','receitas-e2e',true);
      INSERT INTO public.catalog_products(id,tenant_id,category_id,name,status) VALUES('${recipeProduct}','${T}','${recipeCategory}','Taça de teste','active');
      INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active) VALUES('${recipeSmall}','${T}','${recipeProduct}','Pequena',1000,true),('${recipeLarge}','${T}','${recipeProduct}','Grande',1500,true);`);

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
    const mwOrigin = `http://127.0.0.1:${PORT_MW}`;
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
    const consoleErrors = [];
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    page.on('response', async (r) => {
      if (r.status() >= 400) {
        const txt = await r.text().catch(() => '');
        console.error(`[HTTP ${r.status()}] ${r.url()} -> ${txt}`);
      }
    });

    await page.route('**/*', async (route) => {
      const reqUrl = new URL(route.request().url());
      if (reqUrl.origin !== mwOrigin && (reqUrl.pathname.startsWith('/api/') || reqUrl.pathname.startsWith('/auth/v1/'))) {
        const targetBase = reqUrl.pathname.startsWith('/auth/v1/') ? `http://127.0.0.1:${PORT_PROXY}` : `http://127.0.0.1:${PORT_API}`;
        const target = `${targetBase}${reqUrl.pathname}${reqUrl.search}`;
        const method = route.request().method();
        const headers = { ...route.request().headers(), connection: 'close' };
        delete headers.host;
        const postData = route.request().postDataBuffer();
        try {
          let proxied;
          try {
            proxied = await fetch(target, { method, headers, body: method === 'GET' || method === 'HEAD' || method === 'OPTIONS' ? undefined : postData ?? undefined });
          } catch {
            proxied = await fetch(target, { method, headers, body: method === 'GET' || method === 'HEAD' || method === 'OPTIONS' ? undefined : postData ?? undefined });
          }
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

    // 1. Acesso autenticado ao módulo de estoque
    await waitReady(async () => (await fetch(`${mwOrigin}/inventory`, { redirect: 'manual', headers: { cookie: `sb-127-auth-token=${encodedSession}` } })).status === 200, 'MW /inventory', 90000);
    await page.goto(`${mwOrigin}/inventory`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.getByText('Estoque e Ficha Técnica').waitFor({ timeout: 60000 });
    await page.getByText('Loja: Loja Centro').waitFor();
    await page.screenshot({ path: path.join(screenshotDir, '01-overview-light-desktop.png'), fullPage: true });

    await page.getByRole('button', { name: 'Como funciona o estoque?' }).click();
    await page.getByRole('heading', { name: 'Do insumo à venda' }).waitFor();
    await page.getByRole('button', { name: 'Como funciona o estoque?' }).click();

    // 2. Cadastro de insumo com apresentação de compra
    await page.getByRole('button', { name: 'Novo insumo' }).click();
    await page.getByPlaceholder('Ex.: Farinha de trigo').fill('Farinha de trigo');
    await page.getByRole('button', { name: '+ Embalagem' }).click();
    await page.getByPlaceholder('Ex.: Balde 10 kg').fill('Balde 10 kg');
    await page.getByPlaceholder('Qtd').first().fill('10');
    await page.screenshot({ path: path.join(screenshotDir, '02-create-ingredient-modal.png') });
    await page.getByRole('button', { name: 'Salvar' }).click();
    await page.getByText('Ingrediente cadastrado com sucesso.').waitFor();

    // Ir para aba Insumos
    await page.getByRole('button', { name: 'Insumos', exact: true }).click();
    await page.getByText('Farinha de trigo').waitFor();
    await page.getByText('Balde 10 kg').waitFor();

    // Captura modal de apresentações
    await page.getByRole('button', { name: 'Embalagens' }).first().click();
    await page.getByText('Embalagens — Farinha de trigo').waitFor();
    await page.screenshot({ path: path.join(screenshotDir, '03-presentations-modal.png') });
    await page.getByRole('button', { name: 'Fechar' }).click();

    // 3 & 4 & 5. Abertura de 6,5 kg provenientes de 10 kg adquiridos por R$ 120 -> R$ 78 e custo R$ 12/kg
    await page.getByRole('button', { name: 'Abrir estoque' }).first().click();
    await page.getByText('Abertura de estoque — Farinha de trigo').waitFor();
    await page.getByLabel('Unidade ou embalagem').selectOption({label: 'Balde 10 kg (10 kg)'});
    await page.getByLabel('Quantidade disponível atualmente', { exact: true }).fill('0,65');
    await page.getByLabel('Método de cálculo').selectOption('purchase');
    const purchased = page.locator('fieldset').filter({ has: page.locator('legend', { hasText: 'Quantidade originalmente comprada' }) }).last();
    await purchased.getByLabel('Unidade ou embalagem').selectOption({label:'Balde 10 kg (10 kg)'});
    await page.getByLabel('Quantidade originalmente comprada', { exact: true }).fill('1');
    await page.getByLabel('Valor pago pela compra original (R$)').fill('120');
    await page.getByText('Valor a registrar: R$ 78,00').waitFor();
    await page.screenshot({ path: path.join(screenshotDir, '04-opening-stock-modal.png') });
    await page.getByRole('button', { name: 'Confirmar abertura' }).click();
    await page.getByText('Estoque inicial registrado com sucesso.').waitFor();

    await page.getByText('6,5 kg').waitFor();
    await page.getByText('R$ 78,00').waitFor();
    await page.getByText('R$ 12,00 / kg').waitFor();

    // 6. Cadastro + abertura de Óleo de soja com custo desconhecido
    await page.getByRole('button', { name: 'Cadastrar insumo' }).click();
    await page.getByPlaceholder('Ex.: Farinha de trigo').fill('Óleo de soja');
    await page.locator('form select').first().selectOption('l');
    await page.getByRole('button', { name: 'Salvar' }).click();
    await page.getByText('Óleo de soja').waitFor();

    const oilRow = page.locator('tr', { hasText: 'Óleo de soja' });
    await oilRow.getByRole('button', { name: 'Abrir estoque' }).click();
    await page.getByText('Abertura de estoque — Óleo de soja').waitFor();
    await page.locator('form select').first().selectOption('unknown');
    await page.getByLabel('Quantidade disponível atualmente', { exact: true }).fill('2');
    await page.getByRole('button', { name: 'Confirmar abertura' }).click();
    await page.getByText('Estoque inicial registrado com sucesso.').waitFor();
    await oilRow.getByText('Desconhecido').waitFor();

    // 7. Valorização posterior auditável do Óleo de soja
    await oilRow.getByRole('button', { name: 'Valorizar' }).click();
    await page.getByText('Valorizar saldo — Óleo de soja').waitFor();
    await page.getByLabel('Valor total do estoque restante (R$)').fill('18,00');
    await page.getByPlaceholder('Ex.: Nota fiscal anterior localizada').fill('Nota fiscal localizada');
    await page.screenshot({ path: path.join(screenshotDir, '05-valuation-modal.png') });
    await page.getByRole('button', { name: 'Confirmar valorização' }).click();
    await page.getByText('Valorização atualizada sem alteração física.').waitFor({ timeout: 30000 });
    try {
      await oilRow.getByText('R$ 18,00').waitFor({ timeout: 10000 });
    } catch (err) {
      console.error('[DEBUG oilRow]', await oilRow.innerText().catch(() => 'none'));
      console.error('[DEBUG body]', (await page.locator('main').innerText().catch(() => '')).slice(0, 600));
      throw err;
    }

    // 8, 9, 10. Inventário físico, contagens explícitas e encerramento com divergência justificada
    await page.getByRole('button', { name: 'Inventários físicos' }).click();
    await page.getByRole('button', { name: 'Novo inventário' }).click();
    await page.getByPlaceholder('Nome da contagem (opcional)').fill('Contagem E2E');
    await page.getByRole('button', { name: /Iniciar/ }).click();
    await page.getByRole('button', { name: 'Encerrar inventário' }).waitFor();

    const farinhaCountRow = page.locator('tr', { hasText: 'Farinha de trigo' });
    await farinhaCountRow.getByPlaceholder('Em kg').fill('6.2');
    await farinhaCountRow.getByPlaceholder('Obrigatório se houver diferença').fill('Quebra operacional');
    await farinhaCountRow.getByRole('button', { name: 'Salvar' }).click();
    try {
      await page.getByText('Contagem do item salva.').waitFor({ timeout: 10000 });
    } catch (err) {
      console.error('[DEBUG main]', (await page.locator('main').innerText().catch(() => '')).slice(0, 800));
      console.error('[DEBUG apiLogs]', apiLogs.slice(-800));
      throw err;
    }
    await farinhaCountRow.getByText('-0,3 kg').waitFor();

    const oilCountRow = page.locator('tr', { hasText: 'Óleo de soja' });
    await oilCountRow.getByPlaceholder('Em l').fill('2');
    await oilCountRow.getByRole('button', { name: 'Salvar' }).click();
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(screenshotDir, '06-physical-count-open.png'), fullPage: true });

    await page.getByRole('button', { name: 'Encerrar inventário' }).click();
    await page.getByText('Inventário físico encerrado e divergências ajustadas.').waitFor();
    await page.getByText('Encerrado').first().waitFor();

    // 11. Histórico de movimentações + persistência após recarregamento
    await page.getByRole('button', { name: 'Movimentações' }).click();
    await page.getByText('Inventário físico').first().waitFor();
    await page.getByText('Valorização').first().waitFor();
    await page.getByText('Abertura').first().waitFor();
    await page.screenshot({ path: path.join(screenshotDir, '07-movements-history.png'), fullPage: true });

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Insumos', exact: true }).click();
    await page.getByText('6,2 kg').waitFor();

    await page.getByRole('button', { name: 'Cadastrar insumo' }).click();
    await page.getByPlaceholder('Ex.: Farinha de trigo').fill('Tampas E2E');
    await page.locator('form select').first().selectOption('unit');
    await page.getByRole('button', { name: '+ Embalagem' }).click();
    await page.getByPlaceholder('Ex.: Balde 10 kg').fill('Caixa 1000 tampas');
    await page.getByPlaceholder('Qtd', { exact: true }).fill('1000');
    await page.getByLabel('Informar estoque inicial nesta loja agora').check();
    await page.getByLabel('Quantidade disponível atualmente', { exact: true }).fill('450');
    await page.getByLabel('Método de cálculo').selectOption('purchase');
    const original = page.locator('fieldset').filter({ has: page.locator('legend', { hasText: 'Quantidade originalmente comprada' }) }).last();
    await original.getByLabel('Unidade ou embalagem').selectOption({label:'Caixa 1000 tampas (1000 unit)'});
    await page.getByLabel('Quantidade originalmente comprada', { exact: true }).fill('1');
    await page.getByLabel('Valor pago pela compra original (R$)').fill('120');
    await page.getByText('Valor a registrar: R$ 54,00').waitFor();
    await page.getByLabel('Valor pago pela compra original (R$)').fill('-1');
    assert.equal(await page.getByText('Valor a registrar: R$ 54,00').count(), 0);
    assert.equal(await page.locator('form').evaluate(form => form.checkValidity()), false);
    await page.getByLabel('Método de cálculo').selectOption('unit');
    await page.getByLabel('Custo por unidade (R$)').fill('0,12');
    await page.getByText('Valor a registrar: R$ 54,00').waitFor();
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme);
      for (const width of [390, 768, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2));
        await page.screenshot({ path: path.join(screenshotDir, 'assistant-' + theme + '-' + width + '.png') });
      }
    }
    await page.getByRole('button', { name: 'Salvar', exact: true }).click();
    await page.getByText('Ingrediente cadastrado com sucesso.').waitFor();
    await page.locator('tr', { hasText: 'Tampas E2E' }).getByText('R$ 54,00').waitFor();
    // MVP-18B.1: a change of unit family must invalidate the old presentation unit.
    await page.getByRole('button', { name: 'Cadastrar insumo' }).click();
    await page.getByPlaceholder('Ex.: Farinha de trigo').fill('Leite Condensado E2E');
    await page.locator('#ingredient-reference-unit').selectOption('ml');
    await page.getByRole('button', { name: '+ Embalagem' }).click();
    await page.getByPlaceholder('Ex.: Balde 10 kg').first().fill('Embalagem removida');
    await page.getByPlaceholder('Qtd', { exact: true }).first().fill('10');
    await page.getByRole('button', { name: '+ Embalagem' }).click();
    await page.getByPlaceholder('Ex.: Balde 10 kg').last().fill('Mistura láctea Mococa');
    await page.getByPlaceholder('Qtd', { exact: true }).last().fill('395');
    await page.locator('#ingredient-reference-unit').selectOption('g');
    assert.equal(await page.getByLabel('Unidade da embalagem 1').inputValue(), '');
    await page.getByLabel('Informar estoque inicial nesta loja agora').check();
    const minField = page.locator('fieldset').filter({ has: page.locator('legend', { hasText: 'Estoque mínimo na loja' }) }).last();
    const availableField = page.locator('fieldset').filter({ has: page.locator('legend', { hasText: 'Quantidade disponível atualmente' }) }).last();
    assert.equal(await availableField.getByLabel('Unidade ou embalagem').locator('option', { hasText: 'Mistura láctea Mococa' }).count(), 0);
    await page.getByLabel('Unidade da embalagem 2').selectOption('g');
    await availableField.getByLabel('Unidade ou embalagem').selectOption({label:'Mistura láctea Mococa (395 g)'});
    await page.getByLabel('Quantidade disponível atualmente', { exact: true }).fill('2');
    await page.getByRole('button', { name: 'Remover apresentação' }).first().click();
    await page.getByText('Quantidade: 790 g').waitFor();
    await minField.getByLabel('Unidade ou embalagem').selectOption({label:'Mistura láctea Mococa (395 g)'});
    await page.getByLabel('Estoque mínimo na loja', { exact: true }).fill('4');
    await minField.getByText('Quantidade: 1.580 g').waitFor();
    await page.getByLabel('Método de cálculo').selectOption('purchase');
    const milkPurchase = page.locator('fieldset').filter({ has: page.locator('legend', { hasText: 'Quantidade originalmente comprada' }) }).last();
    await milkPurchase.getByLabel('Unidade ou embalagem').selectOption({label:'Mistura láctea Mococa (395 g)'});
    await page.getByLabel('Quantidade originalmente comprada', { exact: true }).fill('5');
    await page.getByText('Preencha quantidades e valores válidos, usando unidades compatíveis.').waitFor();
    assert.equal(await page.getByText('A quantidade restante não pode superar a compra original.').count(), 0);
    await page.getByLabel('Valor pago pela compra original (R$)').fill('24,95');
    await page.getByText('Valor a registrar: R$ 9,98').waitFor();
    await page.getByLabel('Quantidade disponível atualmente', { exact: true }).fill('6');
    await page.getByText('A quantidade restante não pode superar a compra original.').waitFor();
    await page.getByLabel('Quantidade disponível atualmente', { exact: true }).fill('2');
    await page.getByLabel('Valor pago pela compra original (R$)').fill('4,99');
    await page.getByText('Valor a registrar: R$ 2,00').waitFor();
    await page.getByLabel('Valor pago pela compra original (R$)').fill('24,95');
    await page.getByText('Valor a registrar: R$ 9,98').waitFor();
    await page.getByRole('button', { name: 'Ajuda: Unidade de referência' }).focus();
    await page.getByRole('tooltip').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('tooltip').count(), 0);
    await page.getByRole('button', { name: 'Ajuda: Unidade de referência' }).click();
    await page.getByRole('tooltip').waitFor();
    assert.ok(await page.getByRole('tooltip').evaluate(el => { const r=el.getBoundingClientRect(); return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight; }));
    await page.getByPlaceholder('Ex.: Farinha de trigo').click();
    assert.equal(await page.getByRole('tooltip').count(), 0);
    for (const theme of ['light', 'dark']) for (const width of [390, 1920]) {
      await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), theme);
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(350); // Let the shared card's color transition finish.
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2));
      await page.screenshot({ path: path.join(screenshotDir, `mvp18b1-ingredient-${theme}-${width}.png`) });
      if (width === 390) {
        await page.getByRole('button', { name: 'Ajuda: Unidade de referência' }).click();
        const help = page.getByRole('tooltip'); await help.waitFor();
        assert.ok(await help.evaluate(el => { const r=el.getBoundingClientRect(); return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight; }));
        await page.screenshot({ path: path.join(screenshotDir, `mvp18b1-help-${theme}-390.png`) });
        await page.getByPlaceholder('Ex.: Farinha de trigo').click();
      }
    }
    await page.getByRole('button', { name: 'Salvar', exact: true }).click();
    await page.getByText('Ingrediente cadastrado com sucesso.').waitFor();
    const milkRow = page.locator('tr', { hasText: 'Leite Condensado E2E' });
    await milkRow.getByText('R$ 9,98').waitFor();
    await milkRow.getByText('Mín: 1.580 g').waitFor();
    await milkRow.getByRole('button', { name: 'Editar', exact: true }).click();
    await page.getByLabel('Estoque mínimo na loja', { exact: true }).fill('0');
    await page.getByRole('button', { name: 'Salvar', exact: true }).click();
    await milkRow.getByText('Mín: 0 g').waitFor();
    await milkRow.getByRole('button', { name: 'Editar', exact: true }).click();
    const editMin = page.locator('fieldset').filter({ has: page.locator('legend', { hasText: 'Estoque mínimo na loja' }) }).last();
    await editMin.getByLabel('Unidade ou embalagem').selectOption({label:'Mistura láctea Mococa (395 g)'});
    await page.getByLabel('Estoque mínimo na loja', { exact: true }).fill('4');
    await editMin.getByText('Quantidade: 1.580 g').waitFor();
    await page.getByRole('button', { name: 'Salvar', exact: true }).click();
    await milkRow.getByText('Mín: 1.580 g').waitFor();
    await milkRow.getByRole('button', { name: 'Embalagens' }).click();
    await page.getByText('Mistura láctea Mococa (Caixa)', { exact: true }).locator('..').locator('..').getByRole('button', { name: 'Arquivar', exact: true }).click();
    await page.getByRole('heading', { name: 'Embalagens — Leite Condensado E2E' }).waitFor({ state: 'hidden' });
    await milkRow.getByText('Mín: 1.580 g').waitFor();
    await milkRow.getByRole('button', { name: 'Editar', exact: true }).click();
    assert.equal(await page.getByLabel('Estoque mínimo na loja', { exact: true }).inputValue(), '1580');
    await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await page.getByRole('button', { name: 'Cadastrar insumo' }).click();
    await page.getByPlaceholder('Ex.: Farinha de trigo').fill('Embalagem vazia E2E');
    await page.getByLabel('Informar estoque inicial nesta loja agora').check();
    await page.getByLabel('Custo inicial', { exact: true }).selectOption('zero');
    await page.getByRole('button', { name: 'Salvar', exact: true }).click();
    await page.getByText('Ingrediente cadastrado com sucesso.').waitFor();
    await page.setViewportSize({ width: 1440, height: 900 });

    // MVP-18B: biblioteca, sub-receitas, fichas, duplicação e arquivamento reais.
    await page.getByRole('button',{name:'Fichas técnicas',exact:true}).click();
    await page.getByRole('button',{name:'Nova receita',exact:true}).click();
    await page.getByLabel('Nome da receita').fill('Creme de teste');
    await page.getByRole('button',{name:'Adicionar componente'}).click();
    await page.getByLabel('Componente 1',{exact:true}).selectOption({label:'Farinha de trigo'});
    await page.getByLabel('Quantidade',{exact:true}).fill('600');
    await page.getByLabel('Unidade',{exact:true}).selectOption('g');
    await page.getByText('R$ 7,20',{exact:true}).first().waitFor();
    await page.getByRole('button',{name:'Salvar receita',exact:true}).click();
    await page.getByRole('region',{name:'Receita Creme de teste',exact:true}).waitFor();
    const preparationRegion=()=>page.getByRole('region',{name:'Receita Creme de teste',exact:true});
    await preparationRegion().getByRole('button',{name:'Duplicar receita',exact:true}).click();
    await page.getByLabel('Nome da receita').fill('Cópia preservada');
    await page.getByRole('button',{name:'Salvar receita',exact:true}).click();
    const copy=page.getByRole('region',{name:'Receita Cópia preservada',exact:true});await copy.waitFor();
    await copy.getByRole('button',{name:'Arquivar receita'}).click();
    await page.getByLabel('Mostrar receitas arquivadas').check();
    await copy.getByText('Arquivada',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Nova receita',exact:true}).click();
    await page.getByLabel('Nome da receita').fill('Receita composta');
    await page.getByRole('button',{name:'Adicionar componente'}).click();
    await page.getByLabel('Componente 1',{exact:true}).selectOption({label:'Receita: Creme de teste'});
    await page.getByLabel('Quantidade',{exact:true}).fill('90');
    await page.getByText('R$ 0,65',{exact:true}).first().waitFor();
    for(const theme of ['light','dark']){
      await page.evaluate(t=>document.documentElement.classList.toggle('dark',t==='dark'),theme);
      for(const width of [390,768,1440]){
        await page.setViewportSize({width,height:900});
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+2));
        await page.screenshot({path:path.join(screenshotDir,'recipes-'+theme+'-'+width+'.png')});
      }
    }
    await page.getByRole('button',{name:'Salvar receita',exact:true}).click();
    await page.getByRole('region',{name:'Receita Receita composta',exact:true}).waitFor();
    await page.getByRole('button',{name:'Fichas dos produtos',exact:true}).click();
    const small=page.getByRole('region',{name:'Ficha Taça de teste — Pequena',exact:true});
    await small.getByRole('button',{name:'Configurar ficha'}).click();
    await page.getByRole('button',{name:'Adicionar componente'}).click();
    await page.getByLabel('Componente 1',{exact:true}).selectOption({label:'Receita: Creme de teste'});
    await page.getByLabel('Quantidade',{exact:true}).fill('90');
    await page.getByText('R$ 0,65',{exact:true}).first().waitFor();
    await page.getByRole('button',{name:'Salvar ficha técnica',exact:true}).click();
    await small.getByRole('button',{name:'Duplicar ficha'}).click();
    await page.getByLabel('Destino da cópia').selectOption(recipeLarge);
    await page.getByRole('button',{name:'Salvar ficha técnica',exact:true}).click();
    await page.getByRole('region',{name:'Ficha Taça de teste — Grande',exact:true}).getByRole('button',{name:'Duplicar ficha'}).waitFor();
    await page.getByRole('button',{name:'Biblioteca de receitas',exact:true}).click();
    await preparationRegion().getByRole('button',{name:'Consultar / editar'}).click();
    await page.getByLabel('Rendimento final',{exact:true}).fill('500');
    await page.getByRole('button',{name:'Salvar receita',exact:true}).click();
    await preparationRegion().getByText('Rendimento: 500',{exact:false}).waitFor();
    assert.equal(psql('SELECT count(*) FROM public.inventory_sheet_preparations'),'2');
    await page.setViewportSize({width:1440,height:900});
    await page.getByRole('button',{name:'Insumos',exact:true}).click();

    // 12. Troca de loja pela UI e confirmação de isolamento de saldos e custos
    await page.locator('header select').first().selectOption(S2);
    await page.getByText('Loja: Loja Jardins').waitFor();
    await page.getByRole('button', { name: 'Insumos', exact: true }).click();
    const farinhaS2 = page.locator('tr', { hasText: 'Farinha de trigo' });
    await farinhaS2.getByText('0 kg', { exact: true }).waitFor();

    // 13. Ausência de compras e movimentos financeiros artificiais
    const finCounts = psql('SELECT (SELECT count(*) FROM public.finance_payables)||\'|\'||(SELECT count(*) FROM public.finance_ledger_transactions)||\'|\'||(SELECT count(*) FROM public.finance_manual_receivables)');
    assert.equal(finCounts, '0|0|0');

    // Validação visual: tema escuro + Tablet (768x1024) + Celular (390x844) sem overflow horizontal
    await page.evaluate(() => { document.documentElement.classList.add('dark'); });
    await page.getByRole('button', { name: 'Visão geral', exact: true }).click();
    await page.screenshot({ path: path.join(screenshotDir, '08-overview-dark-desktop.png'), fullPage: true });

    for (const vp of [{ name: 'tablet', width: 768, height: 1024 }, { name: 'mobile', width: 390, height: 844 }]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.waitForTimeout(200);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 2, `Horizontal overflow on ${vp.name}: ${overflow}px`);
      await page.screenshot({ path: path.join(screenshotDir, `09-overview-${vp.name}.png`), fullPage: true });
    }

    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(`${mwOrigin}/orders`, { waitUntil: 'domcontentloaded' });
    const board = page.getByTestId('orders-kanban-board');
    await board.waitFor({ timeout: 60000 });
    const hideClosed = page.getByRole('button', { name: 'Ocultar finalizados' });
    if (await hideClosed.isVisible()) await hideClosed.click();
    await page.getByRole('button', { name: 'Mostrar finalizados' }).waitFor();
    assert.ok(await board.evaluate(el => el.scrollWidth <= el.parentElement.clientWidth + 2), 'five order columns fit on Full HD');
    await page.screenshot({ path: path.join(screenshotDir, 'mvp18b1-orders-1920.png') });
    await page.getByRole('button', { name: 'Mostrar finalizados' }).click();
    await page.getByRole('button', { name: 'Ocultar finalizados' }).waitFor();
    await page.waitForFunction(() => {
      const el = document.querySelector('[data-testid="orders-kanban-board"]');
      return el && el.parentElement && el.scrollWidth > el.parentElement.clientWidth;
    }, null, { timeout: 10000 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), 'no page-wide overflow');
    await page.setViewportSize({ width: 1024, height: 800 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2), 'no page-wide overflow on smaller screens');
    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join('; ')}`);
    console.log(JSON.stringify({
      result: 'PASS',
      postgres: '17.11',
      migrations: fs.readdirSync(path.join(root, 'supabase/migrations')).filter(f=>f.endsWith('.sql')).length,
      screenshotDir,
      screenshots: fs.readdirSync(screenshotDir).sort(),
      financeRows: finCounts,
    }));
  } finally {
    try { if (browser) await browser.close(); } catch {}
    try { if (mwProc) mwProc.kill(); } catch {}
    try { if (apiProc) apiProc.kill(); } catch {}
    try { if (proxyServer) proxyServer.close(); } catch {}
    try { exec('docker', ['rm', '-f', pgrstContainer, pgContainer]); } catch {}
    try { exec('docker', ['network', 'rm', netName]); } catch {}
  }
}

main().catch((e) => { console.error(e.stack || e.message); process.exitCode = 1; });

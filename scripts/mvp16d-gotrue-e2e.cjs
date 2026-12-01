#!/usr/bin/env node
'use strict';

/**
 * Full E2E integration verification for MVP-16D hardening using REAL:
 * - PostgreSQL 17.11 (all 54 repository migrations)
 * - Supabase GoTrue (v2.197.0) with email confirmation enabled (AUTOCONFIRM=false)
 * - Mailpit SMTP + REST inbox
 * - PostgREST (v12.2.3)
 * - Compiled NestJS API (apps/api/dist/main.js)
 * - Built Next.js Storefront (apps/storefront) with same-origin HttpOnly + CSRF BFF
 * - Playwright Chromium browser
 */

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { chromium } = require('@playwright/test');
const { IMAGE, docker, applyRepositoryMigrations, psql, stopDisposable } = require('./lib/disposable-db.cjs');

const root = path.resolve(__dirname, '..');
const JWT_SECRET = 'mvp16d-gotrue-e2e-jwt-secret-32-chars-min';
const DB_NAME = 'pedehub_gotrue_e2e';

function getArg(name) {
  const idx = process.argv.indexOf(name);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  const prefix = `${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}

function getFreePort(preferredPort = 0) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(preferredPort, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function b64url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function signJwt(payload, expSeconds = 3600) {
  const now = Math.floor(Date.now() / 1000);
  const full = { iat: now, exp: now + expSeconds, ...payload };
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(full));
  const sig = b64url(crypto.createHmac('sha256', JWT_SECRET).update(`${head}.${body}`).digest());
  return `${head}.${body}.${sig}`;
}

async function waitReady(checkFn, label, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      if (await checkFn()) return;
    } catch (e) {
      if (e && e.fatal) throw e;
      lastErr = e;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`);
}

async function waitForMailpitMessage(mailpitBaseUrl, toEmail, subjectRegex, knownIds) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const listRes = await fetch(`${mailpitBaseUrl}/api/v1/messages`);
    if (listRes.ok) {
      const data = await listRes.json();
      const messages = Array.isArray(data.messages) ? data.messages : [];
      for (const summary of messages) {
        if (knownIds.has(summary.ID)) continue;
        const recipients = (summary.To || []).map((t) => String(t.Address || '').toLowerCase());
        if (!recipients.includes(toEmail.toLowerCase())) continue;
        if (subjectRegex && !subjectRegex.test(String(summary.Subject || ''))) continue;
        const msgRes = await fetch(`${mailpitBaseUrl}/api/v1/message/${summary.ID}`);
        if (msgRes.ok) {
          knownIds.add(summary.ID);
          return msgRes.json();
        }
      }
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  throw new Error(`Timed out waiting for Mailpit email to ${toEmail} (${subjectRegex})`);
}

function extractVerifyLink(msg) {
  const raw = `${msg.HTML || ''}\n${msg.Text || ''}`
    .replace(/&amp;/g, '&')
    .replace(/=\r?\n/g, '');
  const match = raw.match(/https?:\/\/127\.0\.0\.1:\d+(?:\/auth\/v1)?\/verify\?[^\s"'<>]+/i);
  assert.ok(match, `Expected GoTrue verify link in email body, got: ${raw.slice(0, 400)}`);
  return match[0];
}

async function main() {
  const suffix = crypto.randomBytes(4).toString('hex');
  const netName = `mvp16d_e2e_net_${suffix}`;
  const pgName = `mvp16d_e2e_pg_${suffix}`;
  const mailpitName = `mvp16d_e2e_mail_${suffix}`;
  const gotrueName = `mvp16d_e2e_auth_${suffix}`;
  const pgrstName = `mvp16d_e2e_pgrst_${suffix}`;

  const screenshotDirArg = getArg('--screenshot-dir');
  const screenshotDir = screenshotDirArg
    ? path.resolve(screenshotDirArg)
    : path.join(root, 'tmp', 'mvp16d-gotrue-screenshots');
  fs.mkdirSync(screenshotDir, { recursive: true });

  // Storefront client bundle defaults NEXT_PUBLIC_API_URL to http://localhost:3001/api
  const PORT_API = await getFreePort(3001).catch(() => {
    throw new Error('Port 3001 must be free to run real Storefront -> API E2E test');
  });
  const PORT_PGRST = await getFreePort();
  const PORT_GOTRUE = await getFreePort();
  const PORT_MAILPIT_HTTP = await getFreePort();
  const PORT_PROXY = await getFreePort();
  const PORT_STOREFRONT = await getFreePort();

  const procs = [];
  let proxyServer;
  let browser;

  try {
    docker(['network', 'create', netName]);

    docker([
      'run', '-d',
      '--name', pgName,
      '--network', netName,
      '--network-alias', 'pg',
      '--tmpfs', '/var/lib/postgresql/data:rw,size=768m',
      '-e', 'POSTGRES_PASSWORD=postgres',
      IMAGE,
    ]);

    await waitReady(async () => {
      try {
        return docker(['exec', pgName, 'pg_isready', '-h', '127.0.0.1', '-U', 'supabase_admin']).includes('accepting connections');
      } catch {
        return false;
      }
    }, 'Postgres 17.11');

    const migrationCount = applyRepositoryMigrations(pgName, DB_NAME);
    assert.ok(migrationCount >= 54, `Expected >= 54 migrations, got ${migrationCount}`);

    // Seed auth.schema_migrations data from template postgres DB so GoTrue knows baseline migrations ran,
    // and ensure network role passwords are predictable for GoTrue & PostgREST.
    const authMigrationsData = docker([
      'exec', pgName,
      'pg_dump', '-U', 'supabase_admin', '--data-only', '--inserts', '-t', 'auth.schema_migrations', 'postgres',
    ]);
    psql(pgName, DB_NAME, authMigrationsData);
    psql(pgName, DB_NAME, `
      ALTER USER supabase_admin WITH PASSWORD 'postgres';
      ALTER USER postgres WITH PASSWORD 'postgres';
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN
          ALTER USER authenticator WITH PASSWORD 'postgres';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN
          ALTER USER supabase_auth_admin WITH PASSWORD 'postgres';
        END IF;
      END $$;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      GRANT USAGE ON SCHEMA extensions TO anon, authenticated, service_role;
      GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO service_role;
      GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO service_role;
      GRANT ALL PRIVILEGES ON ALL ROUTINES IN SCHEMA public TO service_role;
    `);

    // Start Mailpit
    docker([
      'run', '-d',
      '--name', mailpitName,
      '--network', netName,
      '--network-alias', 'mailpit',
      '-p', `127.0.0.1:${PORT_MAILPIT_HTTP}:8025`,
      'axllent/mailpit:latest',
    ]);
    const mailpitUrl = `http://127.0.0.1:${PORT_MAILPIT_HTTP}`;
    await waitReady(async () => (await fetch(`${mailpitUrl}/api/v1/messages`)).ok, 'Mailpit');

    const storefrontOrigin = `http://127.0.0.1:${PORT_STOREFRONT}`;
    const proxyOrigin = `http://127.0.0.1:${PORT_PROXY}`;

    // Start GoTrue with confirmation required
    docker([
      'run', '-d',
      '--name', gotrueName,
      '--network', netName,
      '--network-alias', 'gotrue',
      '-p', `127.0.0.1:${PORT_GOTRUE}:9999`,
      '-e', 'GOTRUE_API_HOST=0.0.0.0',
      '-e', 'GOTRUE_API_PORT=9999',
      '-e', `API_EXTERNAL_URL=${proxyOrigin}/auth/v1`,
      '-e', `GOTRUE_SITE_URL=${storefrontOrigin}`,
      '-e', `GOTRUE_URI_ALLOW_LIST=${storefrontOrigin}/**,http://127.0.0.1:${PORT_STOREFRONT}/**`,
      '-e', 'GOTRUE_DB_DRIVER=postgres',
      '-e', `GOTRUE_DB_DATABASE_URL=postgres://supabase_auth_admin:postgres@pg:5432/${DB_NAME}?sslmode=disable&search_path=auth`,
      '-e', 'GOTRUE_DB_NAMESPACE=auth',
      '-e', `GOTRUE_JWT_SECRET=${JWT_SECRET}`,
      '-e', 'GOTRUE_JWT_EXP=3600',
      '-e', 'GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated',
      '-e', 'GOTRUE_DISABLE_SIGNUP=false',
      '-e', 'GOTRUE_MAILER_AUTOCONFIRM=false',
      '-e', 'GOTRUE_SMTP_HOST=mailpit',
      '-e', 'GOTRUE_SMTP_PORT=1025',
      '-e', 'GOTRUE_SMTP_ADMIN_EMAIL=no-reply@pedehub.local',
      '-e', 'GOTRUE_SMTP_SENDER_NAME=PedeHub',
      '-e', 'GOTRUE_SMTP_MAX_FREQUENCY=1s',
      '-e', 'GOTRUE_RATE_LIMIT_EMAIL_SENT=100',
      'supabase/gotrue:v2.197.0',
    ]);
    await waitReady(async () => {
      try {
        return (await fetch(`http://127.0.0.1:${PORT_GOTRUE}/health`)).ok;
      } catch (e) {
        const running = docker(['inspect', '-f', '{{.State.Running}}', gotrueName]).trim();
        if (running !== 'true') {
          const logsRes = spawnSync('docker', ['logs', gotrueName], { encoding: 'utf8' });
          const err = new Error(`GoTrue exited prematurely: ${logsRes.stdout}\n${logsRes.stderr}`);
          err.fatal = true;
          throw err;
        }
        throw e;
      }
    }, 'GoTrue');

    // Start PostgREST
    docker([
      'run', '-d',
      '--name', pgrstName,
      '--network', netName,
      '--network-alias', 'pgrst',
      '-p', `127.0.0.1:${PORT_PGRST}:3000`,
      '-e', `PGRST_DB_URI=postgres://authenticator:postgres@pg:5432/${DB_NAME}`,
      '-e', 'PGRST_DB_SCHEMAS=public',
      '-e', 'PGRST_DB_ANON_ROLE=anon',
      '-e', `PGRST_JWT_SECRET=${JWT_SECRET}`,
      'postgrest/postgrest:v12.2.3',
    ]);
    await waitReady(async () => {
      const r = await fetch(`http://127.0.0.1:${PORT_PGRST}/`);
      return r.ok;
    }, 'PostgREST');

    // Reverse proxy translating Supabase URL paths (/auth/v1/* -> GoTrue, /rest/v1/* -> PostgREST)
    proxyServer = http.createServer(async (req, res) => {
      const rawUrl = req.url || '/';
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks);

      if (rawUrl.startsWith('/auth/v1') || rawUrl.startsWith('/verify')) {
        const subPath = rawUrl.startsWith('/auth/v1') ? (rawUrl.slice('/auth/v1'.length) || '/') : rawUrl;
        const fwdHeaders = { ...req.headers, host: `127.0.0.1:${PORT_GOTRUE}` };
        delete fwdHeaders['content-length'];
        const upstream = await fetch(`http://127.0.0.1:${PORT_GOTRUE}${subPath}`, {
          method: req.method,
          headers: fwdHeaders,
          body: ['GET', 'HEAD'].includes(req.method || 'GET') ? undefined : body,
          redirect: 'manual',
        });
        const buf = Buffer.from(await upstream.arrayBuffer());
        res.statusCode = upstream.status;
        upstream.headers.forEach((v, k) => {
          if (!['transfer-encoding', 'content-length'].includes(k.toLowerCase())) {
            res.setHeader(k, v);
          }
        });
        return res.end(buf);
      }

      const restPath = rawUrl.startsWith('/rest/v1') ? (rawUrl.slice('/rest/v1'.length) || '/') : rawUrl;
      const fwdHeaders = { ...req.headers, host: `127.0.0.1:${PORT_PGRST}` };
      delete fwdHeaders['content-length'];
      const upstream = await fetch(`http://127.0.0.1:${PORT_PGRST}${restPath}`, {
        method: req.method,
        headers: fwdHeaders,
        body: ['GET', 'HEAD'].includes(req.method || 'GET') ? undefined : body,
      });
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (upstream.status >= 400) {
        console.error('[Proxy PGRST ERR]', upstream.status, restPath, buf.toString('utf8'));
      }
      res.statusCode = upstream.status;
      upstream.headers.forEach((v, k) => {
        if (!['transfer-encoding', 'content-length'].includes(k.toLowerCase())) {
          res.setHeader(k, v);
        }
      });
      return res.end(buf);
    });
    await new Promise((resolve) => proxyServer.listen(PORT_PROXY, '127.0.0.1', resolve));

    const serviceJwt = signJwt({ role: 'service_role' }, 7200);
    const anonJwt = signJwt({ role: 'anon' }, 7200);

    // Seed Store, Catalog, Coupon, Cashback, Roles & Platform User
    const TENANT_ID = '20000000-0000-4000-8000-00000000016d';
    const STORE_ID = '30000000-0000-4000-8000-00000000016d';
    const CAT_ID = '40000000-0000-4000-8000-00000000016d';
    const PROD_ID = '50000000-0000-4000-8000-00000000016d';
    const VAR_ID = '60000000-0000-4000-8000-00000000016d';
    const PROD2_ID = '50000000-0000-4000-8000-00000000026d';
    const VAR2_ID = '60000000-0000-4000-8000-00000000026d';

    psql(pgName, DB_NAME, `
      INSERT INTO public.roles (id, code, name, is_system)
      VALUES
        ('10000000-0000-4000-8000-000000000001', 'owner', 'Proprietário', true),
        ('10000000-0000-4000-8000-000000000002', 'admin', 'Administrador', true),
        ('10000000-0000-4000-8000-000000000003', 'manager', 'Gerente', true)
      ON CONFLICT (code) DO NOTHING;

      INSERT INTO public.tenants (id, name, slug, status)
      VALUES ('${TENANT_ID}', 'Burger House E2E', 'demo-tenant', 'active');

      INSERT INTO public.subscriptions (tenant_id, plan_id, status)
      VALUES ('${TENANT_ID}', 'c0000000-0000-0000-0000-000000000003', 'active');

      INSERT INTO public.stores (id, tenant_id, name, slug, status, phone, address)
      VALUES (
        '${STORE_ID}',
        '${TENANT_ID}',
        'Unidade Centro E2E',
        'demo-store',
        'active',
        '11999990101',
        '{"street":"Av. Paulista","number":"100","neighborhood":"Bela Vista","city":"São Paulo","state":"SP","zip_code":"01310100"}'::jsonb
      );

      INSERT INTO public.store_order_settings (tenant_id, store_id, delivery_enabled, pickup_enabled, cash_enabled, card_enabled, pix_enabled)
      VALUES ('${TENANT_ID}', '${STORE_ID}', true, true, true, true, true)
      ON CONFLICT (tenant_id, store_id) DO UPDATE SET
        delivery_enabled = true,
        pickup_enabled = true,
        pix_enabled = true;

      INSERT INTO public.store_operating_status (tenant_id, store_id, schedule_enforced, manual_override, is_paused)
      VALUES ('${TENANT_ID}', '${STORE_ID}', false, 'none', false)
      ON CONFLICT (store_id) DO UPDATE SET
        schedule_enforced = false,
        manual_override = 'none',
        is_paused = false;

      INSERT INTO public.store_branding (
        tenant_id, store_id, display_name, description,
        primary_color, accent_color, background_color, surface_color, text_color
      ) VALUES (
        '${TENANT_ID}', '${STORE_ID}',
        'Burger House Oficial',
        'Hambúrgueres artesanais e entrega rápida',
        '#B42318', '#027A48', '#FFFBF7', '#FFFFFF', '#18181B'
      );

      INSERT INTO public.catalog_categories (id, tenant_id, name, slug, position, active)
      VALUES ('${CAT_ID}', '${TENANT_ID}', 'Artesanais', 'artesanais', 0, true);

      INSERT INTO public.catalog_products (id, tenant_id, category_id, name, description, status)
      VALUES
        ('${PROD_ID}', '${TENANT_ID}', '${CAT_ID}', 'Smash Duplo E2E', 'Dois blends angus 90g e cheddar', 'active'),
        ('${PROD2_ID}', '${TENANT_ID}', '${CAT_ID}', 'Batata Rústica E2E', 'Porção individual crocante', 'active');

      INSERT INTO public.catalog_variants (id, tenant_id, product_id, name, price_cents, position, active)
      VALUES
        ('${VAR_ID}', '${TENANT_ID}', '${PROD_ID}', 'Tradicional', 3200, 0, true),
        ('${VAR2_ID}', '${TENANT_ID}', '${PROD2_ID}', 'Média', 1800, 0, true);

      INSERT INTO public.catalog_store_variants (tenant_id, store_id, product_id, variant_id, available)
      VALUES
        ('${TENANT_ID}', '${STORE_ID}', '${PROD_ID}', '${VAR_ID}', true),
        ('${TENANT_ID}', '${STORE_ID}', '${PROD2_ID}', '${VAR2_ID}', true);

      INSERT INTO public.coupons (
        tenant_id, store_id, code, name, discount_type, discount_value,
        min_order_cents, applies_to_fulfillment, first_order_only, max_total_uses, max_uses_per_customer, active
      ) VALUES (
        '${TENANT_ID}', '${STORE_ID}', 'PROMO10', '10% OFF E2E', 'percentage', 10,
        2000, 'both', false, 100, 10, true
      );

      INSERT INTO public.cashback_settings (
        tenant_id, store_id, enabled, percent_bps, min_order_cents, max_cashback_per_order_cents, allow_with_coupon
      ) VALUES (
        '${TENANT_ID}', '${STORE_ID}', true, 1000, 1000, 5000, true
      );
    `);

    // Create operational merchant user and platform user in GoTrue via admin API
    const createConfirmedAuthUser = async (email, password, fullName) => {
      const r = await fetch(`${proxyOrigin}/auth/v1/admin/users`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          apikey: serviceJwt,
          authorization: `Bearer ${serviceJwt}`,
        },
        body: JSON.stringify({
          email,
          password,
          email_confirm: true,
          user_metadata: { full_name: fullName, account_type: 'consumer' }, // intentionally adversarial claim!
        }),
      });
      assert.equal(r.status, 200, `Failed to create auth user ${email}: ${await r.clone().text()}`);
      return r.json();
    };

    const merchantUser = await createConfirmedAuthUser('lojista.e2e@pedehub.local', 'MerchantPass!123', 'Lojista Legítimo');
    const platformUser = await createConfirmedAuthUser('platform.e2e@pedehub.local', 'PlatformPass!123', 'Admin Plataforma');
    const invitedCandidateUser = await createConfirmedAuthUser('convidado.e2e@pedehub.local', 'InvitePass!123', 'Convidado');

    psql(pgName, DB_NAME, `
      INSERT INTO public.profiles (id, full_name, email)
      VALUES ('${merchantUser.id}', 'Lojista Legítimo', '${merchantUser.email}')
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO public.platform_users (user_id, email, full_name, role, status)
      VALUES ('${platformUser.id}', '${platformUser.email}', 'Admin Plataforma', 'saas_admin', 'active');
    `);

    // Launch real compiled NestJS API on PORT_API
    const apiProc = spawn(process.execPath, ['apps/api/dist/main.js'], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(PORT_API),
        NODE_ENV: 'test',
        APP_ENV: 'test',
        SUPABASE_URL: proxyOrigin,
        SUPABASE_PUBLISHABLE_KEY: anonJwt,
        SUPABASE_SECRET_KEY: serviceJwt,
        STOREFRONT_URL: storefrontOrigin,
        CORS_ORIGINS: `${storefrontOrigin},http://127.0.0.1:${PORT_STOREFRONT}`,
        RATE_LIMIT_ENABLED: 'false',
        WEB_PUSH_ENABLED: 'false',
        WEB_PUSH_WORKER_ENABLED: 'false',
        FINANCE_LEDGER_POSTING_ENABLED: 'false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    procs.push(apiProc);
    let apiLogs = '';
    apiProc.stderr.on('data', (d) => (apiLogs += d.toString()));
    apiProc.stdout.on('data', (d) => (apiLogs += d.toString()));
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_API}/api/health`)).ok, `NestJS API (${apiLogs.slice(-400)})`);

    // Launch built Next.js Storefront
    const nextBin = path.join(root, 'apps/storefront/node_modules/next/dist/bin/next');
    const storefrontProc = spawn(process.execPath, [nextBin, 'start', '-p', String(PORT_STOREFRONT), '-H', '127.0.0.1'], {
      cwd: path.join(root, 'apps/storefront'),
      env: {
        ...process.env,
        NODE_ENV: 'test',
        NEXT_PUBLIC_API_URL: `http://localhost:${PORT_API}/api`,
        STOREFRONT_INTERNAL_API_URL: `http://127.0.0.1:${PORT_API}/api`,
        NEXT_PUBLIC_SUPABASE_URL: proxyOrigin,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: anonJwt,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    procs.push(storefrontProc);
    let sfLogs = '';
    storefrontProc.stderr.on('data', (d) => (sfLogs += d.toString()));
    await waitReady(async () => (await fetch(`${storefrontOrigin}/menu/demo-tenant/demo-store`)).ok, `Next Storefront (${sfLogs.slice(-400)})`);

    // Helper for GoTrue password grant login to grab raw bearer token for real HTTP negative tests
    const signInPasswordDirect = async (email, password) => {
      const r = await fetch(`${proxyOrigin}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', apikey: anonJwt },
        body: JSON.stringify({ email, password }),
      });
      const json = await r.json();
      assert.equal(r.status, 200, `Password sign-in failed for ${email}: ${JSON.stringify(json)}`);
      return json;
    };

    // Sanity check real public API response before launching Chromium
    const menuCheckRes = await fetch(`http://127.0.0.1:${PORT_API}/api/public/menu/demo-tenant/demo-store`);
    const menuCheckBody = await menuCheckRes.text();
    assert.equal(
      menuCheckRes.status,
      200,
      `Public menu API returned ${menuCheckRes.status}: ${menuCheckBody}\n--- API LOGS ---\n${apiLogs.slice(-2500)}`,
    );

    // -------------------------------------------------------------------------
    // PART A: Real Browser Flow (Guest Order -> Register -> Mailpit Email Confirm -> HttpOnly BFF)
    // -------------------------------------------------------------------------
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const pageErrors = [];
    const server5xx = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        // Browser logs network 401/403 to console during deliberate negative CSRF/auth checks
        if (!/Failed to load resource: the server responded with a status of 40[13]/i.test(text)) {
          pageErrors.push(`[console.error] ${text}`);
        }
      }
    });
    page.on('response', (res) => {
      if (res.status() >= 500) {
        server5xx.push(`${res.status()} ${res.url()}`);
      }
    });

    const seenMailIds = new Set();
    const menuUrl = `${storefrontOrigin}/menu/demo-tenant/demo-store`;
    await page.goto(menuUrl, { waitUntil: 'domcontentloaded' });

    // Confirm white-label storefront loaded
    try {
      await page.getByRole('heading', { name: 'Burger House Oficial' }).waitFor({ timeout: 15000 });
    } catch (e) {
      const bodyPreview = await page.evaluate(() => document.body.innerText.slice(0, 800));
      throw new Error(`${e.message}\nBody preview:\n${bodyPreview}\nPageErrors: ${pageErrors.join(' | ')}\nAPI menu preview: ${menuCheckBody.slice(0, 400)}`);
    }
    await page.getByText('Smash Duplo E2E').first().waitFor();

    // 1) Guest checkout flow
    await page.getByText('Smash Duplo E2E').first().click();
    await page.getByRole('button', { name: /Adicionar/i }).first().click();
    // Open cart drawer -> open checkout
    await page.getByRole('button', { name: /Carrinho/i }).first().click();
    await page.getByRole('button', { name: 'Finalizar pedido' }).click();

    // Ensure pickup selected and submit guest order
    await page.getByText('Retirar na loja').click();
    await page.getByPlaceholder('Como podemos te chamar?').fill('Ana Visitante E2E');
    await page.getByPlaceholder('(00) 00000-0000').fill('11988887777');
    await page.getByRole('button', { name: 'Confirmar pedido' }).click();

    await page.getByText('Seu pedido foi enviado para a loja.').waitFor({ timeout: 15000 });
    const trackLink = page.getByRole('link', { name: 'Acompanhar pedido' });
    await trackLink.click();
    await page.waitForURL(/\/order\/[0-9a-f-]+/i, { timeout: 15000 });
    const guestOrderToken = new URL(page.url()).pathname.split('/').pop();
    assert.match(guestOrderToken, /^[0-9a-f-]{36}$/i, 'Guest checkout did not navigate to /order/:token');
    await page.getByText('Ana Visitante').waitFor({ timeout: 10000 }).catch(() => undefined);

    // Return to storefront menu
    await page.goto(menuUrl, { waitUntil: 'domcontentloaded' });

    // 2) Register real consumer in GoTrue (autoconfirm=false -> email confirmation required)
    const consumerEmail = 'maria.consumidora@pedehub.local';
    const consumerPass1 = 'ConsumerPass!123';
    const consumerPass2 = 'ConsumerPass!999';

    await page.getByRole('button', { name: 'Entrar', exact: true }).first().click();
    await page.getByRole('tab', { name: 'Criar conta' }).click();
    await page.getByLabel(/Nome completo/i).fill('Maria Consumidora');
    await page.getByLabel(/Telefone/i).fill('11988887777');
    await page.getByRole('textbox', { name: 'E-mail *' }).fill(consumerEmail);
    await page.getByLabel(/Senha/i).fill(consumerPass1);
    await page.locator('.portal-consents input[type="checkbox"]').first().check();
    await page.getByRole('button', { name: 'Criar minha conta' }).click();
    await page.getByText(/Se o e-mail for elegível/i).waitFor({ timeout: 10000 });

    // Verify ZERO tokens in storage prior to confirmation
    const storageBeforeConfirm = await page.evaluate(() => ({
      lsKeys: Object.keys(window.localStorage),
      ssKeys: Object.keys(window.sessionStorage),
    }));
    assert.equal(storageBeforeConfirm.lsKeys.some((k) => k.includes('token') || k.includes('consumer')), false);

    // 3) Read real confirmation email from Mailpit & follow verification link
    const confirmMsg = await waitForMailpitMessage(mailpitUrl, consumerEmail, /Confirm/i, seenMailIds);
    const confirmLink = extractVerifyLink(confirmMsg);
    await page.goto(confirmLink, { waitUntil: 'domcontentloaded' });
    // Session authenticates automatically, strips hash tokens from URL, and displays Maria in banner
    await page.waitForFunction(() => !window.location.hash.includes('access_token'), { timeout: 10000 });
    await page.getByRole('banner').getByRole('button', { name: 'Maria' }).waitFor({ timeout: 10000 });
    await page.getByRole('banner').getByRole('button', { name: 'Maria' }).click();
    await page.getByRole('button', { name: 'Pedidos', exact: true }).waitFor({ timeout: 10000 });

    // Inspect cookies & storage: HttpOnly auth cookies MUST exist; localStorage/sessionStorage MUST NOT hold tokens
    const cookiesAfterConfirm = await context.cookies();
    const atCookie = cookiesAfterConfirm.find((c) => c.name === 'pedehub_consumer_at');
    const rtCookie = cookiesAfterConfirm.find((c) => c.name === 'pedehub_consumer_rt');
    const csrfCookie = cookiesAfterConfirm.find((c) => c.name === 'pedehub_consumer_csrf');
    assert.ok(atCookie && atCookie.httpOnly, 'Expected HttpOnly pedehub_consumer_at cookie');
    assert.ok(rtCookie && rtCookie.httpOnly, 'Expected HttpOnly pedehub_consumer_rt cookie');
    assert.ok(csrfCookie && !csrfCookie.httpOnly, 'Expected readable double-submit CSRF cookie');

    const storageAfterConfirm = await page.evaluate(() => ({
      lsDump: JSON.stringify(window.localStorage),
      ssDump: JSON.stringify(window.sessionStorage),
      docCookie: document.cookie,
    }));
    assert.equal(storageAfterConfirm.lsDump.includes('access_token'), false);
    assert.equal(storageAfterConfirm.lsDump.includes('refresh_token'), false);
    assert.equal(storageAfterConfirm.docCookie.includes('pedehub_consumer_at'), false, 'HttpOnly AT must not leak to document.cookie');

    // -------------------------------------------------------------------------
    // PART B: Negative P0.1 Real HTTP & SQL Identity Separation checks using live GoTrue tokens
    // -------------------------------------------------------------------------
    // Mint a direct GoTrue consumer token for backend negative tests (in addition to browser HttpOnly cookie)
    const consumerDirectSession = await signInPasswordDirect(consumerEmail, consumerPass1);
    const merchantSession = await signInPasswordDirect(merchantUser.email, 'MerchantPass!123');
    const platformSession = await signInPasswordDirect(platformUser.email, 'PlatformPass!123');
    const invitedSession = await signInPasswordDirect(invitedCandidateUser.email, 'InvitePass!123');

    // Even if account_type='consumer' is spoofed in user_metadata on merchantUser, server MUST allow merchant
    // onboarding and MUST reject consumer onboarding based on DB tables, ignoring raw_user_meta_data!
    const callApi = async (pathname, method, token, body) => {
      const r = await fetch(`http://127.0.0.1:${PORT_API}${pathname}`, {
        method,
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    };

    // B1. Consumer MUST be blocked from operational onboarding HTTP & direct PostgREST RPC
    const cOnbCreate = await callApi('/api/onboarding', 'POST', consumerDirectSession.access_token, {
      tenant: { name: 'Loja Indevida', slug: 'loja-indevida-e2e' },
      store: { name: 'Filial Indevida', slug: 'filial-indevida-e2e', phone: '11912345678' },
    });
    assert.equal(cOnbCreate.status, 403, `Expected consumer onboarding HTTP 403, got ${cOnbCreate.status}`);

    const cOnbList = await callApi('/api/onboarding/user-tenants', 'GET', consumerDirectSession.access_token);
    assert.equal(cOnbList.status, 403, `Expected consumer user-tenants HTTP 403, got ${cOnbList.status}`);

    // Direct PostgREST RPC complete_onboarding(payload jsonb) as authenticated consumer MUST fail inside PostgreSQL
    const pgrstConsumerOnb = await fetch(`${proxyOrigin}/rest/v1/rpc/complete_onboarding`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        apikey: anonJwt,
        authorization: `Bearer ${consumerDirectSession.access_token}`,
      },
      body: JSON.stringify({
        payload: {
          tenant: { name: 'Bypass', slug: 'bypass-e2e' },
          store: { name: 'Bypass', slug: 'bypass-store-e2e', phone: '11912345678' },
        },
      }),
    });
    const pgrstConsumerOnbBody = await pgrstConsumerOnb.text();
    assert.equal(pgrstConsumerOnb.ok, false, 'Direct RPC complete_onboarding must reject consumer in SQL');
    assert.match(pgrstConsumerOnbBody, /consumer|forbidden|42501/i, `Unexpected direct RPC rejection: ${pgrstConsumerOnbBody}`);

    // Create a pending team invitation for consumerEmail and verify consumer CANNOT accept it via API or SQL
    const rawInviteToken = `inv-${suffix}`;
    const inviteTokenHash = crypto.createHash('sha256').update(rawInviteToken).digest('hex');
    psql(pgName, DB_NAME, `
      INSERT INTO public.team_invitations (tenant_id, email, role_id, token_hash, status, invited_by, expires_at)
      SELECT '${TENANT_ID}', '${consumerEmail}', r.id, '${inviteTokenHash}', 'pending', '${merchantUser.id}', now() + interval '1 day'
      FROM public.roles r WHERE r.code = 'manager';
    `);
    const cInviteHttp = await callApi('/api/team/invitations/accept', 'POST', consumerDirectSession.access_token, {
      token: rawInviteToken,
    });
    assert.equal(cInviteHttp.status, 403, `Consumer accept invitation HTTP must be 403, got ${cInviteHttp.status}`);

    const pgrstConsumerInvite = await fetch(`${proxyOrigin}/rest/v1/rpc/accept_team_invitation`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        apikey: anonJwt,
        authorization: `Bearer ${consumerDirectSession.access_token}`,
      },
      body: JSON.stringify({
        p_token_hash: inviteTokenHash,
        p_user_id: consumerDirectSession.user.id,
        p_user_email: consumerEmail,
        p_user_full_name: 'Maria Consumidora',
      }),
    });
    assert.equal(pgrstConsumerInvite.ok, false, 'Direct RPC accept_team_invitation must reject consumer in SQL');

    // B2. Legitimate merchant onboarding works EVEN WHEN user_metadata contains spoofed account_type='consumer'
    const mOnb = await callApi('/api/onboarding', 'POST', merchantSession.access_token, {
      tenant: { name: 'Pizzaria Legítima E2E', slug: 'pizzaria-legitima-e2e' },
      store: { name: 'Unidade Principal', slug: 'unidade-principal-e2e', phone: '11912345678' },
    });
    assert.equal(mOnb.status, 201, `Legitimate merchant onboarding failed: ${JSON.stringify(mOnb.body)}`);

    // B3. Operational user (merchant) and Platform user MUST be rejected from consumer portal login
    const mPortalLogin = await fetch(`http://127.0.0.1:${PORT_API}/api/public/customer-auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: merchantUser.email, password: 'MerchantPass!123' }),
    });
    assert.equal(mPortalLogin.status, 403, `Operational user consumer portal login must be 403, got ${mPortalLogin.status}`);

    const pPortalLogin = await fetch(`http://127.0.0.1:${PORT_API}/api/public/customer-auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: platformUser.email, password: 'PlatformPass!123' }),
    });
    assert.equal(pPortalLogin.status, 403, `Platform user consumer portal login must be 403, got ${pPortalLogin.status}`);

    // Clean up invitedCandidateUser variable assertion usage
    assert.ok(invitedSession.access_token);

    // -------------------------------------------------------------------------
    // PART C: Browser CSRF Fail-Closed, Claim Guest Order, Rebuy, Saved Address, Coupon + Cashback
    // -------------------------------------------------------------------------
    // 1) CSRF fail-closed without header on same-origin BFF mutation
    const csrfBlockedStatus = await page.evaluate(async () => {
      const r = await fetch('/api/consumer/portal/addresses', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          label: 'Sem CSRF',
          zipCode: '01310100',
          street: 'Av. Paulista',
          number: '1',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
          state: 'SP',
        }),
      });
      return r.status;
    });
    assert.equal(csrfBlockedStatus, 403, 'Same-origin BFF mutation without CSRF header must return 403');

    // 2) Claim verified guest order via UI
    await page.getByPlaceholder(/Código UUID do pedido/i).fill(guestOrderToken);
    await page.getByPlaceholder(/Telefone usado no pedido/i).fill('11988887777');
    await page.getByRole('button', { name: 'Vincular pedido verificado' }).click();
    await page.getByText(/Pedido vinculado à sua conta|vinculado/i).first().waitFor({ timeout: 10000 });

    const consumerRowId = psql(pgName, DB_NAME, `
      SELECT id FROM public.consumer_accounts WHERE lower(email) = lower('${consumerEmail}');
    `).trim();
    assert.ok(consumerRowId, 'Expected consumer_accounts row to exist');

    // 3) Save address via UI + reload to verify HttpOnly cookie session hydration
    await page.getByRole('button', { name: 'Endereços' }).click();
    await page.getByPlaceholder(/Casa, Trabalho/i).fill('Casa E2E');
    await page.getByPlaceholder(/CEP/i).first().fill('01310100');
    await page.getByPlaceholder(/Logradouro/i).first().fill('Av. Paulista');
    await page.getByPlaceholder('Número').first().fill('1000');
    await page.getByPlaceholder('Bairro').first().fill('Bela Vista');
    await page.getByPlaceholder('Cidade').first().fill('São Paulo');
    await page.getByPlaceholder('UF (SP)').fill('SP');
    await page.getByRole('button', { name: 'Salvar endereço' }).click();
    try {
      await page.getByText('Casa E2E').waitFor({ timeout: 10000 });
    } catch (e) {
      const dump = await page.evaluate(() => document.body.innerText.slice(0, 1000));
      throw new Error(`${e.message}\nBody:\n${dump}\nAPI logs:\n${apiLogs.slice(-1500)}`);
    }

    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('banner').getByRole('button', { name: /Maria|Portal/i }).click();
    await page.getByRole('button', { name: 'Cupons & Cashback' }).click();
    await page.getByText('PROMO10').waitFor({ timeout: 10000 });

    // 4) Rebuy guest order with live price check
    await page.getByRole('button', { name: 'Pedidos' }).click();
    await page.getByRole('button', { name: /Detalhes/i }).first().click();
    await page.getByRole('button', { name: /Pedir novamente/i }).click();
    // Rebuy opens cart drawer automatically -> open checkout & submit authenticated order with coupon PROMO10
    await page.getByRole('button', { name: 'Finalizar pedido' }).click();
    const couponInput = page.getByPlaceholder('Ex.: BEMVINDO10');
    await couponInput.fill('PROMO10');
    await page.getByRole('button', { name: 'Aplicar' }).click();
    await page.getByText(/Cupom PROMO10 aplicado/i).waitFor({ timeout: 10000 });
    await page.getByText('Retirar na loja').click();
    await page.getByRole('button', { name: 'Confirmar pedido' }).click();
    await page.getByText('Seu pedido foi enviado para a loja.').waitFor({ timeout: 15000 });
    await page.getByRole('link', { name: 'Acompanhar pedido' }).click();
    await page.waitForURL(/\/order\/[0-9a-f-]+/i, { timeout: 15000 });

    // Verify 2nd order saved with consumer_account_id and authenticated customer linked to consumerRowId
    const orderRowsCount = psql(pgName, DB_NAME, `
      SELECT count(*) FROM public.orders WHERE consumer_account_id = '${consumerRowId}';
    `).trim();
    assert.equal(orderRowsCount, '2', `Expected 2 orders linked to consumer, got ${orderRowsCount}`);

    // Credit 500 cents cashback for Maria's authenticated customer row and verify UI balance
    const insertedCb = psql(pgName, DB_NAME, `
      INSERT INTO public.cashback_transactions (
        tenant_id, store_id, customer_id, type, amount_cents, remaining_cents, idempotency_key, description
      )
      SELECT '${TENANT_ID}', '${STORE_ID}', id, 'earn', 500, 500, 'seed-e2e-cb-500', 'Bônus Boas-Vindas E2E'
      FROM public.customers
      WHERE tenant_id = '${TENANT_ID}' AND consumer_account_id = '${consumerRowId}'
      LIMIT 1
      RETURNING id;
    `).trim();
    assert.ok(insertedCb, 'Expected cashback seed to insert 1 row for authenticated consumer customer');

    // Back to menu & open portal for cashback balance check, after-sales request + viewports
    await page.goto(menuUrl, { waitUntil: 'domcontentloaded' });
    await page.getByRole('banner').getByRole('button', { name: /Maria|Portal/i }).click();
    await page.getByRole('button', { name: 'Cupons & Cashback' }).click();
    await page.getByText(/R\$\s*5,00/).first().waitFor({ timeout: 10000 });
    await page.getByRole('button', { name: 'Perfil' }).click();
    await page.getByPlaceholder('Assunto do atendimento').fill('Dúvida E2E');
    await page.getByPlaceholder('Como podemos ajudar?').fill('Solicitação de suporte E2E real');
    await page.getByRole('button', { name: 'Enviar mensagem à loja' }).click();
    await page.getByText('Dúvida E2E').waitFor({ timeout: 10000 });

    // Verify viewports (390, 768, 1280) with zero horizontal overflow & capture screenshots
    for (const [label, vp] of [
      ['desktop-1280', { width: 1280, height: 800 }],
      ['tablet-768', { width: 768, height: 1024 }],
      ['mobile-390', { width: 390, height: 844 }],
    ]) {
      await page.setViewportSize(vp);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 2, `Horizontal overflow ${overflow}px at viewport ${label}`);
      await page.screenshot({ path: path.join(screenshotDir, `${label}.png`) });
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    // Check Cache Storage NEVER caches /api/ or /api/consumer/
    const cachedApiUrls = await page.evaluate(async () => {
      if (!('caches' in window)) return [];
      const keys = await window.caches.keys();
      const found = [];
      for (const k of keys) {
        const c = await window.caches.open(k);
        const reqs = await c.keys();
        for (const req of reqs) {
          if (req.url.includes('/api/')) found.push(req.url);
        }
      }
      return found;
    });
    assert.deepEqual(cachedApiUrls, [], `Service worker must never cache /api/* responses, found: ${cachedApiUrls.join(', ')}`);

    // -------------------------------------------------------------------------
    // PART D: Local Logout -> Forgot Password -> Mailpit Recovery -> Update Password -> Global Logout -> Anonymize
    // -------------------------------------------------------------------------
    await page.getByRole('button', { name: 'Sair deste dispositivo' }).click();
    await page.getByRole('button', { name: 'Entrar na minha conta' }).waitFor({ timeout: 10000 });

    // Recovery email flow via GoTrue + Mailpit
    await page.getByRole('tab', { name: 'Recuperar senha' }).click();
    await page.getByRole('textbox', { name: 'E-mail *' }).fill(consumerEmail);
    await page.getByRole('button', { name: 'Enviar link de recuperação' }).click();
    await page.getByText(/Se o e-mail estiver cadastrado|enviamos.*instruções/i).waitFor({ timeout: 10000 });

    const recoveryMsg = await waitForMailpitMessage(mailpitUrl, consumerEmail, /Reset|Recupera/i, seenMailIds);
    const recoveryLink = extractVerifyLink(recoveryMsg);
    await page.goto(recoveryLink, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !window.location.hash.includes('access_token'), { timeout: 10000 });
    await page.getByRole('banner').getByRole('button', { name: /Maria|Portal/i }).waitFor({ timeout: 10000 });
    await page.getByRole('banner').getByRole('button', { name: /Maria|Portal/i }).click();
    await page.getByText(/Definir nova senha \(recuperação\)/i).waitFor({ timeout: 10000 });

    await page.getByPlaceholder(/Nova senha/i).fill(consumerPass2);
    await page.getByRole('button', { name: 'Atualizar senha' }).click();
    await page.getByText(/Senha atualizada com sucesso/i).waitFor({ timeout: 10000 });

    // Global logout revokes all sessions
    await page.getByRole('button', { name: 'Encerrar todas as sessões' }).click();
    await page.getByRole('button', { name: 'Entrar na minha conta' }).waitFor({ timeout: 10000 });

    // Verify previously issued bearer token fails closed after global logout
    const revokedProfileRes = await callApi('/api/customer-portal/me', 'GET', consumerDirectSession.access_token);
    assert.equal(revokedProfileRes.status, 401, `Revoked session must fail with 401, got ${revokedProfileRes.status}`);

    // Re-login with NEW password (and confirm old password fails)
    const oldPwdRes = await fetch(`http://127.0.0.1:${PORT_API}/api/public/customer-auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: consumerEmail, password: consumerPass1 }),
    });
    assert.equal(oldPwdRes.status, 401, 'Old password must be rejected after recovery update');

    await page.getByRole('textbox', { name: 'E-mail *' }).fill(consumerEmail);
    await page.getByLabel(/Senha/i).fill(consumerPass2);
    await page.getByRole('button', { name: 'Entrar na minha conta' }).click();
    await page.getByRole('button', { name: 'Perfil' }).waitFor({ timeout: 10000 });
    await page.getByRole('button', { name: 'Perfil' }).click();

    // Account anonymization / deactivation preserving historical orders cleanly
    await page.getByRole('button', { name: 'Excluir e anonimizar minha conta' }).click();
    await page.getByRole('button', { name: 'Confirmar exclusão definitiva' }).click();
    await page.getByRole('button', { name: 'Entrar na minha conta' }).waitFor({ timeout: 10000 });

    const anonCheck = psql(pgName, DB_NAME, `
      SELECT status || '|' || COALESCE(auth_user_id::text, 'NULL') || '|' || full_name
      FROM public.consumer_accounts WHERE id = '${consumerRowId}';
    `).trim();
    assert.match(anonCheck, /^deleted\|NULL\|Conta removida/, `Expected anonymized consumer row, got: ${anonCheck}`);

    const preservedOrders = psql(pgName, DB_NAME, `
      SELECT count(*) FROM public.orders WHERE consumer_account_id = '${consumerRowId}';
    `).trim();
    assert.equal(preservedOrders, '2', 'Historical orders must remain intact after consumer anonymization');

    assert.deepEqual(server5xx, [], `Unexpected HTTP 5xx responses: ${server5xx.join(' | ')}`);
    assert.deepEqual(pageErrors, [], `Unexpected browser runtime errors: ${pageErrors.join(' | ')}`);
    console.log(
      `MVP16D_GOTRUE_E2E_PASS migrations=${migrationCount} orders=${preservedOrders} screenshots=${screenshotDir}`,
    );
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    for (const p of procs) {
      try { p.kill('SIGTERM'); } catch {}
    }
    if (proxyServer) await new Promise((r) => proxyServer.close(r));
    for (const cname of [pgrstName, gotrueName, mailpitName]) {
      try { docker(['rm', '-f', cname]); } catch {}
    }
    stopDisposable(pgName);
    try { docker(['network', 'rm', netName]); } catch {}
  }
}

main().catch((err) => {
  console.error('MVP16D_GOTRUE_E2E_FAIL:', err);
  process.exit(1);
});

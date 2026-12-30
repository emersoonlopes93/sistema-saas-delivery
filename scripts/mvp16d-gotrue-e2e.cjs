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
const { IMAGE, docker, applyRepositoryMigrations, psql: rawPsql, stopDisposable } = require('./lib/disposable-db.cjs');

function psql(...args) {
  try { return rawPsql(...args); } catch (err) {
    const constraint = String(err.stderr || '').match(/violates [^\r\n]*constraint "([a-z0-9_]+)"/i)?.[1];
    if (constraint) console.error('DISPOSABLE_SQL_CONSTRAINT', constraint);
    throw err;
  }
}
const root = path.resolve(__dirname, '..');
const JWT_SECRET = 'mvp16d-gotrue-e2e-jwt-secret-32-chars-min';
const DB_NAME = 'pedehub_gotrue_e2e';

// Preserve route names for diagnosis while excluding query strings, identifiers and user data.
const SAFE_SEGMENTS = new Set('api public menu demo-tenant demo-store conversion events recommendations checkout customer-auth consumer portal auth login logout register session confirm forgot-password update-password me addresses order orders favorites products price image images branding pwa-icon 192 512 apple maskable manifest.webmanifest icons icon-192.png icon-512.png icon-maskable-512.png apple-touch-icon.png favicon.ico sw.js offline.html _next static chunks app'.split(' '));
function safeUrl(raw) {
  try {
    const u = new URL(raw);
    const host = ['localhost', '127.0.0.1', '::1'].includes(u.hostname) ? u.hostname : '<external>';
    const path = u.pathname.split('/').map((part) => SAFE_SEGMENTS.has(part) ? part : part ? '[redacted]' : '').join('/');
    return `${u.protocol}//${host}${path}${u.search ? '?[redacted]' : ''}`;
  } catch { return '[unavailable]'; }
}
function safeErrorName(name) {
  return ['Error', 'TypeError', 'ReferenceError', 'SyntaxError', 'RangeError', 'TimeoutError', 'AssertionError'].includes(name) ? name : 'Error';
}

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
  const error = new Error(`Timed out waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`);
  error.readinessService = label.split(' (')[0];
  error.readinessCode = /^[A-Z_]+$/.test(lastErr?.cause?.code || '') ? lastErr.cause.code : null;
  throw error;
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
  let diagnosticPage;
  let phase = 'setup';
  const diagnostics = [];
  const diagDir = getArg('--diagnostic-dir') || path.join(root, 'tmp', 'mvp16d-gotrue-diagnostics');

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

    let injectLogoutFailure = false;
    let injectDeleteUserFailure = false;
    let injectRefreshDelayMs = 0;

    // Reverse proxy translating Supabase URL paths (/auth/v1/* -> GoTrue, /rest/v1/* -> PostgREST)
    proxyServer = http.createServer(async (req, res) => {
      const rawUrl = req.url || '/';
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks);

      if (rawUrl.startsWith('/auth/v1') || rawUrl.startsWith('/verify')) {
        const subPath = rawUrl.startsWith('/auth/v1') ? (rawUrl.slice('/auth/v1'.length) || '/') : rawUrl;
        if (injectRefreshDelayMs > 0 && req.method === 'POST' && subPath.startsWith('/token?grant_type=refresh_token')) {
          await new Promise((r) => setTimeout(r, injectRefreshDelayMs));
        }
        if (injectLogoutFailure && req.method === 'POST' && subPath.startsWith('/logout')) {
          res.statusCode = 500;
          res.setHeader('content-type', 'application/json');
          return res.end(JSON.stringify({ message: 'injected gotrue logout failure' }));
        }
        if (injectDeleteUserFailure && req.method === 'DELETE' && subPath.startsWith('/admin/users/')) {
          res.statusCode = 500;
          res.setHeader('content-type', 'application/json');
          return res.end(JSON.stringify({ message: 'injected gotrue deleteUser failure' }));
        }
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
        console.error('[Proxy PGRST ERR]', upstream.status, safeUrl(`http://127.0.0.1${restPath}`));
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
        ('${TENANT_ID}', '${STORE_ID}', '${PROD2_ID}', '${VAR2_ID}', true)
      ON CONFLICT (tenant_id, store_id, variant_id) DO UPDATE SET available = EXCLUDED.available;

      INSERT INTO public.coupons (
        tenant_id, store_id, code, name, discount_type, discount_value,
        min_order_cents, applies_to_fulfillment, first_order_only, max_total_uses, max_uses_per_customer, active
      ) VALUES
        ('${TENANT_ID}', '${STORE_ID}', 'PROMO10', '10% OFF E2E', 'percentage', 10, 2000, 'both', false, 100, 10, true),
        ('${TENANT_ID}', '${STORE_ID}', 'PRIMEIRA10', '10% Primeira Compra', 'percentage', 10, 1000, 'both', true, 1, 1, true);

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
    diagnosticPage = page;
    const pageErrors = [];
    const server5xx = [];
    let accountDeletionConfirmed = false;
    page.on('pageerror', (err) => { pageErrors.push('JavaScript runtime error'); diagnostics.push({ phase, kind: 'pageerror', name: safeErrorName(err.name) }); });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        // A profile refresh already in flight can finish after successful anonymization.
        // Scope this expected missing account to this exact endpoint and deletion response.
        if (accountDeletionConfirmed && phase === 'anonymization' &&
            new URL(msg.location().url || 'http://invalid').pathname === '/api/consumer/portal/me' &&
            /^Failed to load resource: the server responded with a status of 404\b/i.test(text)) return;
        // Browser logs network 401/403 to console during deliberate negative CSRF/auth checks
        if (!/Failed to load resource: the server responded with a status of 40[13]/i.test(text)) {
          const location = msg.location();
          const detail = { phase, page: 'storefront', kind: 'console.error', location: safeUrl(location.url), line: location.lineNumber, column: location.columnNumber, status: text.match(/status of (\d{3})/)?.[1] || null };
          diagnostics.push(detail);
          pageErrors.push(`[console.error] ${JSON.stringify(detail)}`);
        }
      }
    });
    page.on('response', (res) => {
      if (phase === 'anonymization' && res.request().method() === 'POST' &&
          new URL(res.url()).pathname === '/api/consumer/portal/me/deactivate' && res.ok()) accountDeletionConfirmed = true;
      if (res.status() >= 400) {
        const req = res.request();
        let frame = '[unavailable]';
        try { frame = safeUrl(req.frame().url()); } catch {}
        const entry = { phase, page: 'storefront', kind: 'http', status: res.status(), method: req.method(), url: safeUrl(res.url()), resourceType: req.resourceType(), frame, serviceWorker: Boolean(res.fromServiceWorker()) };
        diagnostics.push(entry);
        if (res.status() === 404) console.error('[E2E HTTP]', JSON.stringify(entry));
      }
      if (res.status() >= 500) {
        server5xx.push(`${res.status()} ${safeUrl(res.url())}`);
      }
    });
    page.on('requestfailed', (req) => {
      let frame = '[unavailable]';
      try { frame = safeUrl(req.frame().url()); } catch {}
      const failure = req.failure()?.errorText || '';
      diagnostics.push({ phase, page: 'storefront', kind: 'requestfailed', method: req.method(), url: safeUrl(req.url()), resourceType: req.resourceType(), frame, failure: /^net::ERR_[A-Z_]+$/.test(failure) ? failure : '[redacted]' });
    });

    phase = 'menu_guest_checkout';
    const seenMailIds = new Set();
    const menuUrl = `${storefrontOrigin}/menu/demo-tenant/demo-store`;
    const waitPortalHydration = () => page.waitForFunction(() => {
      const trigger = document.querySelector('[data-testid="storefront-portal-trigger"]');
      return trigger && Object.keys(trigger).some((key) => key.startsWith('__reactProps$'));
    });
    // A telemetria keepalive pode continuar em voo após o cardápio estar utilizável.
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

    // Return to storefront menu and ensure React hydration completed before clicking portal trigger
    await page.goto(menuUrl, { waitUntil: 'domcontentloaded' });
    await page.getByText('Smash Duplo E2E').first().waitFor({ timeout: 15000 });
    // A visibilidade do HTML renderizado no servidor não garante que o clique já esteja hidratado.
    await waitPortalHydration();

    // 2) Register real consumer in GoTrue (autoconfirm=false -> email confirmation required)
    phase = 'registration';
    const consumerEmail = 'maria.consumidora@pedehub.local';
    const consumerPass1 = 'ConsumerPass!123';
    const consumerPass2 = 'ConsumerPass!999';

    // The default guest checkout remembers this device, not a verified account.
    // Wait for the profile to hydrate and use the real upgrade path before
    // exercising the legacy email registration and explicit guest-order claim.
    await page.getByTestId('storefront-portal-trigger').filter({ hasText: 'Ana' }).waitFor({ timeout: 15000 });
    await page.getByTestId('storefront-portal-trigger').click();
    const rememberedDevice = page.getByTestId('device-profile-portal');
    await rememberedDevice.waitFor({ state: 'visible', timeout: 10000 });
    assert.equal(await rememberedDevice.getByRole('link', { name: 'Acompanhar pedido' }).getAttribute('href'), `/order/${guestOrderToken}`);
    await rememberedDevice.getByRole('button', { name: /Acessar conta com e-mail|Confirmar celular ou acessar conta/i }).click();
    await page.getByRole('tab', { name: 'Criar conta' }).waitFor({ timeout: 15000 });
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
    phase = 'email_confirmation';
    const confirmMsg = await waitForMailpitMessage(mailpitUrl, consumerEmail, /Confirm/i, seenMailIds);
    const confirmLink = extractVerifyLink(confirmMsg);
    await page.goto(confirmLink, { waitUntil: 'domcontentloaded' });
    // Session authenticates automatically, strips hash tokens from URL, and displays Maria in banner
    await page.waitForFunction(() => !window.location.hash.includes('access_token'), { timeout: 10000 });
    await page.getByRole('banner').getByRole('button', { name: 'Maria' }).waitFor({ timeout: 10000 });
    const pedidosTab = page.getByRole('button', { name: 'Pedidos', exact: true });
    if (!(await pedidosTab.isVisible())) {
      await page.getByRole('banner').getByRole('button', { name: 'Maria' }).click();
    }
    await pedidosTab.waitFor({ timeout: 10000 });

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
    phase = 'identity_negative_checks';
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
    phase = 'portal_claim_rebuy';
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

    // 2) Verify manual UUID input was removed from UI and claim legacy guest order via BFF API
    assert.equal(
      await page.getByPlaceholder(/Código UUID do pedido/i).count(),
      0,
      'Manual UUID claim input must not appear in UI',
    );
    const claimResult = await page.evaluate(async (token) => {
      const sessionRes = await fetch('/api/consumer/session', { credentials: 'same-origin' });
      const sessionJson = await sessionRes.json().catch(() => null);
      const csrfToken = sessionJson?.csrfToken;
      const consumerId = sessionJson?.consumer?.id;
      if (!sessionRes.ok || !csrfToken || !consumerId) {
        return { ok: false, step: 'session', status: sessionRes.status, body: sessionJson };
      }
      const claimRes = await fetch('/api/consumer/portal/menu/demo-tenant/demo-store/orders/claim', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          'x-consumer-csrf': csrfToken,
          'x-consumer-id': consumerId,
        },
        body: JSON.stringify({ publicToken: token, confirmPhone: '11988887777' }),
      });
      const claimJson = await claimRes.json().catch(() => null);
      return { ok: claimRes.ok, step: 'claim', status: claimRes.status, body: claimJson };
    }, guestOrderToken);
    assert.ok(
      claimResult.ok && (claimResult.status === 200 || claimResult.status === 201),
      `Legacy guest order claim via BFF failed: ${JSON.stringify(claimResult)}`,
    );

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
    await page.getByText('Smash Duplo E2E').first().waitFor({ timeout: 15000 });
    await waitPortalHydration();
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
    // PART D: Real HTTP Legacy Retrocompat Idempotency, BFF Refresh/Logout Edge Cases,
    phase = 'idempotency_refresh_logout';
    //         Recovery -> Password Change Immediate Session Revocation & Durable Deletion Fault
    // -------------------------------------------------------------------------
    // D1. Real HTTP Retrocompatible Idempotency (Legacy guest fingerprint, single-use coupon & price change replay vs new order blocked)
    const normalizeVal = (v) =>
      Array.isArray(v)
        ? v.map(normalizeVal)
        : v && typeof v === 'object'
          ? Object.keys(v)
            .sort()
            .reduce((out, k) => ({ ...out, [k]: normalizeVal(v[k]) }), {})
          : v;
    const legacyFingerprint = (v) =>
      crypto.createHash('sha256').update(JSON.stringify(normalizeVal(v))).digest('hex');

    const retroInput = {
      idempotencyKey: '77777777-7777-4777-8777-777777777701',
      expectedSubtotalCents: 3200,
      customer: { name: 'Visitante Retro', phone: '11977770001' },
      fulfillmentType: 'pickup',
      paymentMethod: 'pix',
      couponCode: 'PRIMEIRA10',
      items: [{ productId: PROD_ID, variantId: VAR_ID, quantity: 1, selections: [] }],
    };

    const firstRetroRes = await fetch(`http://127.0.0.1:${PORT_API}/api/public/menu/demo-tenant/demo-store/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(retroInput),
    });
    assert.equal(
      firstRetroRes.status,
      201,
      `Initial guest order with PRIMEIRA10 must succeed: ${await firstRetroRes.clone().text()}`,
    );
    const firstRetroOrder = await firstRetroRes.json();

    // Verify stored request_hash equals legacy main@ea43b7f fingerprint(input)
    const storedRetroHash = psql(pgName, DB_NAME, `
      SELECT request_hash FROM public.orders WHERE id = '${firstRetroOrder.id}';
    `).trim();
    assert.equal(storedRetroHash, legacyFingerprint(retroInput), 'Guest order hash must match legacy ea43b7f fingerprint');

    // Mutate catalog price AND pause availability AND PRIMEIRA10 is now exhausted (max_total_uses=1)!
    psql(pgName, DB_NAME, `
      UPDATE public.catalog_variants SET price_cents = 4900 WHERE id = '${VAR_ID}';
      UPDATE public.catalog_store_variants SET available = false WHERE store_id = '${STORE_ID}' AND variant_id = '${VAR_ID}';
    `);

    // Retry SAME guest order against NEW API -> MUST return replay without failing on changed price/availability/coupon!
    const retryRetroRes = await fetch(`http://127.0.0.1:${PORT_API}/api/public/menu/demo-tenant/demo-store/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(retroInput),
    });
    assert.equal(retryRetroRes.status, 201, 'Lost-response retry must succeed via authorized replay despite price/coupon/availability changes');
    const retryRetroOrder = await retryRetroRes.json();
    assert.equal(retryRetroOrder.replayed, true);
    assert.equal(retryRetroOrder.orderNumber, firstRetroOrder.orderNumber);
    assert.equal(retryRetroOrder.publicToken, firstRetroOrder.publicToken);

    // New order with FRESH idempotencyKey MUST STILL FAIL under changed price/availability/coupon!
    const newOrderBlockedRes = await fetch(`http://127.0.0.1:${PORT_API}/api/public/menu/demo-tenant/demo-store/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...retroInput, idempotencyKey: '77777777-7777-4777-8777-777777777702' }),
    });
    assert.equal(newOrderBlockedRes.ok, false, 'Replay mutable bypass must NEVER apply to new orders');

    // Simulates a historical guest order created under migration #53 + ea43b7f API before #54 & new API, retried against NEW API
    const oldApiInput = {
      idempotencyKey: '77777777-7777-4777-8777-777777777799',
      expectedSubtotalCents: 1800,
      customer: { name: 'Cliente Historico', phone: '11966660000' },
      fulfillmentType: 'pickup',
      paymentMethod: 'cash',
      items: [{ productId: PROD2_ID, variantId: VAR2_ID, quantity: 1, selections: [] }],
    };
    const oldApiHash = legacyFingerprint(oldApiInput);
    const seededOldOrderToken = '88888888-8888-4888-8888-888888888899';
    psql(pgName, DB_NAME, `
      WITH c AS (
        INSERT INTO public.customers (tenant_id, name, phone, consumer_account_id)
        VALUES ('${TENANT_ID}', 'Cliente Historico', '11966660000', NULL)
        RETURNING id
      )
      INSERT INTO public.orders (
        id, tenant_id, store_id, customer_id, consumer_account_id, order_number, public_token,
        idempotency_key, request_hash, customer_name, customer_phone, fulfillment_type,
        subtotal_cents, delivery_fee_cents, discount_cents, total_cents, payment_method, payment_status, operational_status
      )
      SELECT
        '88888888-8888-4888-8888-888888888801', '${TENANT_ID}', '${STORE_ID}', c.id, NULL, 998, '${seededOldOrderToken}',
        '${oldApiInput.idempotencyKey}', '${oldApiHash}', 'Cliente Historico', '11966660000', 'pickup',
        1800, 0, 0, 1800, 'cash', 'pending', 'pending'
      FROM c;
    `);
    const oldApiHttpRetry = await fetch(`http://127.0.0.1:${PORT_API}/api/public/menu/demo-tenant/demo-store/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(oldApiInput),
    });
    assert.equal(oldApiHttpRetry.status, 201, 'Retry on NEW API for historical ea43b7f guest order must return 201');
    const oldApiHttpRetryJson = await oldApiHttpRetry.json();
    assert.equal(oldApiHttpRetryJson.replayed, true);
    assert.equal(oldApiHttpRetryJson.publicToken, seededOldOrderToken);
    assert.equal(oldApiHttpRetryJson.orderNumber, 998);

    // Restore product price & availability
    psql(pgName, DB_NAME, `
      UPDATE public.catalog_variants SET price_cents = 3200 WHERE id = '${VAR_ID}';
      UPDATE public.catalog_store_variants SET available = true WHERE store_id = '${STORE_ID}' AND variant_id = '${VAR_ID}';
    `);

    // Concurrent identical guest orders & identity/payload divergence checks
    const concKey = '77777777-7777-4777-8777-777777777703';
    const concPayload = { ...retroInput, idempotencyKey: concKey, couponCode: undefined };
    const [cRes1, cRes2] = await Promise.all([
      fetch(`http://127.0.0.1:${PORT_API}/api/public/menu/demo-tenant/demo-store/orders`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(concPayload),
      }),
      fetch(`http://127.0.0.1:${PORT_API}/api/public/menu/demo-tenant/demo-store/orders`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(concPayload),
      }),
    ]);
    assert.equal(cRes1.status, 201);
    assert.equal(cRes2.status, 201);
    const [cOrd1, cOrd2] = await Promise.all([cRes1.json(), cRes2.json()]);
    assert.equal(cOrd1.orderNumber, cOrd2.orderNumber);
    assert.equal([Boolean(cOrd1.replayed), Boolean(cOrd2.replayed)].filter(Boolean).length, 1);

    const divPayloadRes = await fetch(`http://127.0.0.1:${PORT_API}/api/public/menu/demo-tenant/demo-store/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...concPayload, notes: 'Payload divergente' }),
    });
    assert.equal(divPayloadRes.status, 409, 'Divergent payload on existing idempotencyKey must return 409');

    const crossIdentityReplayRes = await fetch(`http://127.0.0.1:${PORT_API}/api/customer-portal/menu/demo-tenant/demo-store/orders`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${consumerDirectSession.access_token}`,
      },
      body: JSON.stringify(concPayload),
    });
    assert.equal(crossIdentityReplayRes.status, 409, 'Authenticated consumer must not replay guest idempotencyKey');

    // D2. Real BFF Cookie Refresh Persistence, Concurrent Multi-Instance Refresh, Cross-Account Guard & Logout with Missing AT + Injected Failure
    const bffLoginRes = await fetch(`${storefrontOrigin}/api/consumer/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: storefrontOrigin,
        referer: menuUrl,
        cookie: `pedehub_consumer_csrf=${csrfCookie.value}`,
        'x-consumer-csrf': csrfCookie.value,
      },
      body: JSON.stringify({ email: consumerEmail, password: consumerPass1 }),
    });
    assert.equal(bffLoginRes.status, 200);
    const getSetCookies = (res) => (typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []);
    const parseCookieVal = (setCookies, name) => {
      const hit = setCookies.find((c) => c.startsWith(`${name}=`));
      return hit ? hit.slice(name.length + 1).split(';')[0] : '';
    };
    const bffLoginCookies = getSetCookies(bffLoginRes);
    const rt1 = parseCookieVal(bffLoginCookies, 'pedehub_consumer_rt');
    const jar1 = decodeURIComponent(parseCookieVal(bffLoginCookies, 'pedehub_consumer_jar'));
    const csrf1 = parseCookieVal(bffLoginCookies, 'pedehub_consumer_csrf') || csrfCookie.value;
    assert.ok(rt1 && jar1, 'Expected refresh and jar cookies from BFF login');

    // D2a. Initial refresh path on /api/consumer/portal/me MUST persist rotated AT2 & RT2 cookies!
    const initRefreshRes = await fetch(`${storefrontOrigin}/api/consumer/portal/me`, {
      method: 'GET',
      headers: {
        cookie: `pedehub_consumer_rt=${rt1}; pedehub_consumer_cid=${consumerRowId}; pedehub_consumer_jar=${encodeURIComponent(jar1)}`,
      },
    });
    assert.equal(initRefreshRes.status, 200, 'Portal proxy must refresh when AT missing and RT valid');
    const initRefreshCookies = getSetCookies(initRefreshRes);
    const rt2 = parseCookieVal(initRefreshCookies, 'pedehub_consumer_rt');
    const at2 = parseCookieVal(initRefreshCookies, 'pedehub_consumer_at');
    const jar2 = decodeURIComponent(parseCookieVal(initRefreshCookies, 'pedehub_consumer_jar')) || jar1;
    assert.ok(at2 && rt2 && rt2 !== rt1, 'Initial refresh path MUST return rotated Set-Cookie RT2');

    // D2b. Cross-account mismatch header x-consumer-id MUST return 409 without overwriting cookies
    const mismatchRes = await fetch(`${storefrontOrigin}/api/consumer/portal/me`, {
      method: 'GET',
      headers: {
        cookie: `pedehub_consumer_at=${at2}; pedehub_consumer_rt=${rt2}; pedehub_consumer_cid=${consumerRowId}; pedehub_consumer_jar=${encodeURIComponent(jar2)}`,
        'x-consumer-id': '00000000-0000-4000-8000-999999999999',
      },
    });
    assert.equal(mismatchRes.status, 409, 'Mismatched x-consumer-id must return 409');
    assert.equal(getSetCookies(mismatchRes).length, 0, 'Mismatch 409 must not emit Set-Cookie overwriting newer session');

    // D2c. 4 concurrent BFF /api/consumer/session refreshes with SAME RT2 must all succeed via Postgres coordination!
    const concurrentSessions = await Promise.all(
      Array.from({ length: 4 }, () =>
        fetch(`${storefrontOrigin}/api/consumer/session`, {
          method: 'GET',
          headers: { cookie: `pedehub_consumer_rt=${rt2}; pedehub_consumer_cid=${consumerRowId}; pedehub_consumer_jar=${encodeURIComponent(jar2)}` },
        }),
      ),
    );
    let rt3 = '';
    let jar3 = jar2;
    for (const r of concurrentSessions) {
      assert.equal(r.status, 200);
      const j = await r.json();
      assert.equal(j.authenticated, true, `Concurrent refresh failed: ${JSON.stringify(j)}`);
      const candidateRt = parseCookieVal(getSetCookies(r), 'pedehub_consumer_rt');
      const candidateJar = parseCookieVal(getSetCookies(r), 'pedehub_consumer_jar');
      if (candidateRt) rt3 = candidateRt;
      if (candidateJar) jar3 = decodeURIComponent(candidateJar);
    }
    assert.ok(rt3 && rt3 !== rt2, 'Expected rotated RT3 from coordinated concurrent refresh');

    // D2d. Logout with missing AT cookie & valid RT3 MUST revoke remote GoTrue session + local cookies
    const logoutWithRtRes = await fetch(`${storefrontOrigin}/api/consumer/auth/logout`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: storefrontOrigin,
        referer: menuUrl,
        cookie: `pedehub_consumer_rt=${rt3}; pedehub_consumer_cid=${consumerRowId}; pedehub_consumer_jar=${encodeURIComponent(jar3)}; pedehub_consumer_csrf=${csrf1}`,
        'x-consumer-csrf': csrf1,
      },
      body: JSON.stringify({ scope: 'local' }),
    });
    assert.equal(logoutWithRtRes.status, 200);
    const logoutWithRtBody = await logoutWithRtRes.json();
    assert.equal(logoutWithRtBody.remoteRevoked, true);
    assert.equal(logoutWithRtBody.localCleared, true);

    // Confirmed: RT3 is now revoked
    const postLogoutRefresh = await fetch(`http://127.0.0.1:${PORT_API}/api/public/customer-auth/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken: rt3 }),
    });
    assert.equal(postLogoutRefresh.status, 401, 'Refresh token must be rejected after logout with RT-only');

    // D2e. Injected remote GoTrue signOut failure -> honest 502 remoteRevoked=false while STILL clearing local cookies!
    const bffLoginRes2 = await fetch(`${storefrontOrigin}/api/consumer/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: storefrontOrigin,
        referer: menuUrl,
        cookie: `pedehub_consumer_csrf=${csrf1}`,
        'x-consumer-csrf': csrf1,
      },
      body: JSON.stringify({ email: consumerEmail, password: consumerPass1 }),
    });
    assert.equal(bffLoginRes2.status, 200);
    const bffLogin2Cookies = getSetCookies(bffLoginRes2);
    const atForFailLogout = parseCookieVal(bffLogin2Cookies, 'pedehub_consumer_at');
    const rtForFailLogout = parseCookieVal(bffLogin2Cookies, 'pedehub_consumer_rt');
    const jarForFailLogout = decodeURIComponent(parseCookieVal(bffLogin2Cookies, 'pedehub_consumer_jar'));
    injectLogoutFailure = true;
    const failedRemoteLogoutRes = await fetch(`${storefrontOrigin}/api/consumer/auth/logout`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: storefrontOrigin,
        referer: menuUrl,
        cookie: `pedehub_consumer_at=${atForFailLogout}; pedehub_consumer_rt=${rtForFailLogout}; pedehub_consumer_cid=${consumerRowId}; pedehub_consumer_jar=${encodeURIComponent(jarForFailLogout)}; pedehub_consumer_csrf=${csrf1}`,
        'x-consumer-csrf': csrf1,
      },
      body: JSON.stringify({ scope: 'local' }),
    });
    injectLogoutFailure = false;
    assert.equal(failedRemoteLogoutRes.status, 502, 'Logout must NOT falsely return 200 when GoTrue remote revocation fails');
    const failedRemoteBody = await failedRemoteLogoutRes.json();
    assert.equal(failedRemoteBody.remoteRevoked, false);
    assert.equal(failedRemoteBody.localCleared, true);
    assert.ok(getSetCookies(failedRemoteLogoutRes).some((c) => c.startsWith('pedehub_consumer_at=;') && /Max-Age=0/i.test(c)));

    // D2f. Deterministic Delayed Refresh Account A vs Account B Login & Late 401 BFF Fencing
    const accountBAuth = await createConfirmedAuthUser('joao.b@pedehub.local', 'ConsumerBPass!123', 'João B');
    const regBRes = JSON.parse(psql(pgName, DB_NAME, `
      SELECT public.register_consumer_account_atomic('${accountBAuth.id}', 'João B', 'joao.b@pedehub.local', '11955554444', true, false, false, false);
    `).trim());
    const cidB = regBRes.consumer.id;

    const loginARes = await fetch(`${storefrontOrigin}/api/consumer/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: storefrontOrigin,
        referer: menuUrl,
        cookie: `pedehub_consumer_csrf=${csrf1}`,
        'x-consumer-csrf': csrf1,
      },
      body: JSON.stringify({ email: consumerEmail, password: consumerPass1 }),
    });
    assert.equal(loginARes.status, 200);
    const loginACookies = getSetCookies(loginARes);
    const rtA = parseCookieVal(loginACookies, 'pedehub_consumer_rt');
    const jarA = parseCookieVal(loginACookies, 'pedehub_consumer_jar');
    assert.ok(jarA, 'Expected HttpOnly pedehub_consumer_jar cookie on BFF login');

    // Start delayed Account A refresh, then log in Account B while Account A is in-flight
    injectRefreshDelayMs = 900;
    const delayedRefreshPromise = fetch(`${storefrontOrigin}/api/consumer/session`, {
      method: 'GET',
      headers: {
        cookie: `pedehub_consumer_rt=${rtA}; pedehub_consumer_cid=${consumerRowId}; pedehub_consumer_jar=${jarA}`,
        'x-consumer-id': consumerRowId,
      },
    });
    await new Promise((r) => setTimeout(r, 150));

    const loginBRes = await fetch(`${storefrontOrigin}/api/consumer/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: storefrontOrigin,
        referer: menuUrl,
        cookie: `pedehub_consumer_csrf=${csrf1}; pedehub_consumer_jar=${jarA}`,
        'x-consumer-csrf': csrf1,
      },
      body: JSON.stringify({ email: 'joao.b@pedehub.local', password: 'ConsumerBPass!123' }),
    });
    assert.equal(loginBRes.status, 200);
    const loginBCookies = getSetCookies(loginBRes);
    const atB = parseCookieVal(loginBCookies, 'pedehub_consumer_at');
    const rtB = parseCookieVal(loginBCookies, 'pedehub_consumer_rt');
    const jarB = parseCookieVal(loginBCookies, 'pedehub_consumer_jar');
    assert.ok(jarB && jarB !== jarA, 'Account B login must advance jar generation');

    const delayedARes = await delayedRefreshPromise;
    injectRefreshDelayMs = 0;
    assert.equal(delayedARes.status, 409, 'Late Account A refresh after Account B login MUST fail 409');
    assert.equal(getSetCookies(delayedARes).length, 0, 'Late Account A response MUST emit ZERO Set-Cookie headers');

    // Late 401 on stale jarA MUST ALSO return 409 with ZERO Set-Cookie (never wiping Account B cookies!)
    const late401Res = await fetch(`${storefrontOrigin}/api/consumer/session`, {
      method: 'GET',
      headers: {
        cookie: `pedehub_consumer_rt=invalid-rt; pedehub_consumer_cid=${consumerRowId}; pedehub_consumer_jar=${jarA}`,
      },
    });
    assert.equal(late401Res.status, 409);
    assert.equal(getSetCookies(late401Res).length, 0, 'Late 401 must NOT emit Max-Age=0 wiping Account B');

    // Confirm Account B remains active and uncorrupted
    const verifyBRes = await fetch(`${storefrontOrigin}/api/consumer/session`, {
      method: 'GET',
      headers: {
        cookie: `pedehub_consumer_at=${atB}; pedehub_consumer_rt=${rtB}; pedehub_consumer_cid=${cidB}; pedehub_consumer_jar=${jarB}`,
      },
    });
    assert.equal(verifyBRes.status, 200);
    const verifyBJson = await verifyBRes.json();
    assert.equal(verifyBJson.authenticated, true);
    assert.equal(verifyBJson.consumer.id, cidB, 'Account B session must remain intact');

    // D2g. Critical Reordered Set-Cookie Scenario + Missing/Divergent Jar Rejection:
    // 1) Account A performs a refresh BEFORE Account B logs in, obtaining valid earlier Set-Cookie (atA_early, rtA_early)
    const loginA2Res = await fetch(`${storefrontOrigin}/api/consumer/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: storefrontOrigin,
        referer: menuUrl,
        cookie: `pedehub_consumer_csrf=${csrf1}`,
        'x-consumer-csrf': csrf1,
      },
      body: JSON.stringify({ email: consumerEmail, password: consumerPass1 }),
    });
    assert.equal(loginA2Res.status, 200);
    const loginA2Cookies = getSetCookies(loginA2Res);
    const rtA2 = parseCookieVal(loginA2Cookies, 'pedehub_consumer_rt');
    const jarA2 = parseCookieVal(loginA2Cookies, 'pedehub_consumer_jar');

    const earlyRefreshARes = await fetch(`${storefrontOrigin}/api/consumer/session`, {
      method: 'GET',
      headers: {
        cookie: `pedehub_consumer_rt=${rtA2}; pedehub_consumer_cid=${consumerRowId}; pedehub_consumer_jar=${jarA2}`,
      },
    });
    assert.equal(earlyRefreshARes.status, 200);
    const earlyACookies = getSetCookies(earlyRefreshARes);
    const atAEarly = parseCookieVal(earlyACookies, 'pedehub_consumer_at');
    const rtAEarly = parseCookieVal(earlyACookies, 'pedehub_consumer_rt');

    // 2) Account B logs in on the SAME jar, advancing jar generation to jarB2 bound to Account B
    const loginB2Res = await fetch(`${storefrontOrigin}/api/consumer/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: storefrontOrigin,
        referer: menuUrl,
        cookie: `pedehub_consumer_csrf=${csrf1}; pedehub_consumer_jar=${jarA2}`,
        'x-consumer-csrf': csrf1,
      },
      body: JSON.stringify({ email: 'joao.b@pedehub.local', password: 'ConsumerBPass!123' }),
    });
    assert.equal(loginB2Res.status, 200);
    const jarB2 = parseCookieVal(getSetCookies(loginB2Res), 'pedehub_consumer_jar');

    // 3) Browser applies Account A's earlier Set-Cookie (atAEarly, rtAEarly, cidA) on top of Account B's jarB2:
    //    MUST reject 401, clear cookies, and NEVER restore Account A using Account B's jar generation!
    const mixedPortalRes = await fetch(`${storefrontOrigin}/api/consumer/portal/me`, {
      method: 'GET',
      headers: {
        cookie: `pedehub_consumer_at=${atAEarly}; pedehub_consumer_rt=${rtAEarly}; pedehub_consumer_cid=${consumerRowId}; pedehub_consumer_jar=${jarB2}`,
      },
    });
    assert.equal(mixedPortalRes.status, 401, 'Mixed cookies (Account A tokens + Account B jarB2) MUST NEVER grant access');
    const mixedSessionRes = await fetch(`${storefrontOrigin}/api/consumer/session`, {
      method: 'GET',
      headers: {
        cookie: `pedehub_consumer_at=${atAEarly}; pedehub_consumer_rt=${rtAEarly}; pedehub_consumer_cid=${consumerRowId}; pedehub_consumer_jar=${jarB2}`,
      },
    });
    assert.equal(mixedSessionRes.status, 401, 'Mixed session cookies MUST require re-authentication');

    // Missing jar cookie on authenticated BFF request MUST fail closed 401 (no permissive fallback)
    const missingJarRes = await fetch(`${storefrontOrigin}/api/consumer/portal/me`, {
      method: 'GET',
      headers: {
        cookie: `pedehub_consumer_at=${atB}; pedehub_consumer_rt=${rtB}; pedehub_consumer_cid=${cidB}`,
      },
    });
    assert.equal(missingJarRes.status, 401, 'Missing pedehub_consumer_jar MUST fail closed 401');

    // Arbitrary confirmed Auth user WITHOUT durable signup intent MUST NOT auto-create consumer on login
    await createConfirmedAuthUser('no.intent@pedehub.local', 'NoIntentPass!123', 'Sem Intenção');
    const noIntentLoginRes = await fetch(`http://127.0.0.1:${PORT_API}/api/public/customer-auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'no.intent@pedehub.local', password: 'NoIntentPass!123' }),
    });
    assert.equal(noIntentLoginRes.status, 403, 'Confirmed Auth user without portal signup intent MUST NOT become consumer');

    // Genuine partial signup (Auth user + durable record_consumer_signup_intent without consumer_accounts row) recovers idempotently
    const partialUser = await createConfirmedAuthUser('partial.rec@pedehub.local', 'PartialPass!123', 'Parcial Recuperado');
    psql(pgName, DB_NAME, `
      SELECT public.record_consumer_signup_intent('${partialUser.id}', 'Parcial Recuperado', 'partial.rec@pedehub.local', NULL, true, false, false);
    `);
    const partialLoginRes = await fetch(`http://127.0.0.1:${PORT_API}/api/public/customer-auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'partial.rec@pedehub.local', password: 'PartialPass!123' }),
    });
    assert.equal(partialLoginRes.status, 201, 'Confirmed GoTrue consumer WITH proven signup intent must recover idempotently');
    const partialLoginJson = await partialLoginRes.json();
    assert.equal(partialLoginJson.consumer.email, 'partial.rec@pedehub.local');
    assert.ok(partialLoginJson.consumer.privacyAcceptedAt);

    // D3. Browser Logout -> Recovery Mailpit -> Update Password -> Immediate Prior Session Rejection BEFORE Any Additional Logout
    phase = 'logout_recovery';
    await page.getByRole('button', { name: 'Sair deste dispositivo' }).click();
    await page.getByRole('button', { name: 'Entrar na minha conta' }).waitFor({ timeout: 10000 });

    // Mint prior active session S_old BEFORE requesting recovery, AND verify bypasses are blocked:
    const sOldBeforeRecovery = await signInPasswordDirect(consumerEmail, consumerPass1);
    const bypassPwdRes = await callApi('/api/public/customer-auth/update-password', 'POST', sOldBeforeRecovery.access_token, {
      password: consumerPass2,
    });
    assert.equal(bypassPwdRes.status, 403, 'Normal login session without currentPassword must NOT allow update-password');

    const badCallbackRes = await fetch(`http://127.0.0.1:${PORT_API}/api/public/customer-auth/verify-callback`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        accessToken: sOldBeforeRecovery.access_token,
        refreshToken: 'invalid-or-foreign-rt',
        type: 'recovery',
      }),
    });
    assert.equal(badCallbackRes.status, 401, 'verify-callback must reject invalid/mismatched refreshToken pair');

    const spoofPwdSession = await signInPasswordDirect(consumerEmail, consumerPass1);
    const spoofCallbackRes = await fetch(`http://127.0.0.1:${PORT_API}/api/public/customer-auth/verify-callback`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        accessToken: spoofPwdSession.access_token,
        refreshToken: spoofPwdSession.refresh_token,
        type: 'recovery',
      }),
    });
    assert.equal(spoofCallbackRes.ok, true, `Expected 200/201 from verify-callback, got ${spoofCallbackRes.status}`);
    const spoofCallbackJson = await spoofCallbackRes.json();
    assert.equal(spoofCallbackJson.isRecovery, false, 'Password-authenticated session must NEVER escalate to isRecovery=true');

    // Recovery email flow via GoTrue + Mailpit
    await page.getByRole('tab', { name: 'Recuperar senha' }).click();
    await page.getByRole('textbox', { name: 'E-mail *' }).fill(consumerEmail);
    await page.getByRole('button', { name: 'Enviar link de recuperação' }).click();
    await page.getByText(/Se o e-mail estiver cadastrado|enviamos.*instruções/i).waitFor({ timeout: 10000 });

    const recoveryMsg = await waitForMailpitMessage(mailpitUrl, consumerEmail, /Reset|Recupera/i, seenMailIds);
    const recoveryLink = extractVerifyLink(recoveryMsg);
    const recoveryTokenHash = new URL(recoveryLink).searchParams.get('token');
    assert.ok(recoveryTokenHash, 'Expected token hash in GoTrue recovery email link');
    await page.goto(`${menuUrl}?token_hash=${encodeURIComponent(recoveryTokenHash)}&type=recovery`, {
      waitUntil: 'domcontentloaded',
    });
    await page.waitForFunction(() => !window.location.search.includes('token_hash'), { timeout: 10000 });
    await page.getByRole('banner').getByRole('button', { name: /Maria|Portal/i }).waitFor({ timeout: 10000 });
    await page.getByText(/Definir nova senha \(recuperação\)/i).waitFor({ timeout: 10000 });

    await page.getByPlaceholder(/Nova senha/i).fill(consumerPass2);
    await page.getByRole('button', { name: 'Atualizar senha' }).click();
    await page.getByText(/Senha atualizada e sessões anteriores encerradas/i).waitFor({ timeout: 10000 });

    // IMMEDIATELY BEFORE ANY LOGOUT CALL: ALL previous sessions (S_old & direct) MUST fail with 401!
    const sOldAfterPwdChange = await callApi('/api/customer-portal/me', 'GET', sOldBeforeRecovery.access_token);
    assert.equal(sOldAfterPwdChange.status, 401, `Prior session MUST be rejected 401 immediately after password change, got ${sOldAfterPwdChange.status}`);
    const sOldRefreshAfterPwd = await fetch(`http://127.0.0.1:${PORT_API}/api/public/customer-auth/refresh`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken: sOldBeforeRecovery.refresh_token }),
    });
    assert.equal(sOldRefreshAfterPwd.status, 401, 'Prior refresh token MUST be rejected immediately after password change');

    // Old password fails 401, new password succeeds, and logged-in password change requires Senha atual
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

    // Verify logged-in password change requires Senha atual (reauthentication)
    await page.getByPlaceholder('Senha atual').fill(consumerPass2);
    const consumerPass3 = 'ConsumerPass!333';
    await page.getByPlaceholder(/Nova senha/i).fill(consumerPass3);
    await page.getByRole('button', { name: 'Atualizar senha' }).click();
    await page.getByText(/Senha atualizada e sessões anteriores encerradas/i).waitFor({ timeout: 10000 });

    await page.getByRole('textbox', { name: 'E-mail *' }).fill(consumerEmail);
    await page.getByLabel(/Senha/i).fill(consumerPass3);
    await page.getByRole('button', { name: 'Entrar na minha conta' }).click();
    await page.getByRole('button', { name: 'Perfil' }).waitFor({ timeout: 10000 });
    await page.getByRole('button', { name: 'Perfil' }).click();

    // D4. Anonymization WITH Injected GoTrue deleteUser Failure -> Durable Operational Block & Recovery
    phase = 'anonymization';
    const preDeleteSession = await signInPasswordDirect(consumerEmail, consumerPass3);
    const consumerAuthUid = preDeleteSession.user.id;
    injectDeleteUserFailure = true;
    await page.getByRole('button', { name: 'Excluir e anonimizar minha conta' }).click();
    await page.getByRole('button', { name: 'Confirmar exclusão definitiva' }).click();
    await page.getByRole('button', { name: 'Entrar na minha conta' }).waitFor({ timeout: 10000 });
    injectDeleteUserFailure = false;

    const anonCheck = psql(pgName, DB_NAME, `
      SELECT status || '|' || COALESCE(auth_user_id::text, 'NULL') || '|' || full_name
      FROM public.consumer_accounts WHERE id = '${consumerRowId}';
    `).trim();
    assert.match(anonCheck, /^deleted\|NULL\|Conta removida/, `Expected anonymized consumer row, got: ${anonCheck}`);

    const clsPending = psql(pgName, DB_NAME, `
      SELECT identity_kind || '|' || status FROM public.identity_classifications WHERE auth_user_id = '${consumerAuthUid}';
    `).trim();
    assert.equal(clsPending, 'consumer|pending_deletion', 'Durable classification must stay pending_deletion on GoTrue deleteUser failure');

    // Surviving GoTrue user CANNOT sign in to portal OR onboard as operational merchant!
    const orphanPortalLogin = await fetch(`http://127.0.0.1:${PORT_API}/api/public/customer-auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: consumerEmail, password: consumerPass3 }),
    });
    assert.equal(orphanPortalLogin.status, 403, 'Anonymized user with failed GoTrue delete MUST stay blocked from portal');

    const orphanDirectSession = await signInPasswordDirect(consumerEmail, consumerPass3);
    const orphanOnbHttp = await callApi('/api/onboarding', 'POST', orphanDirectSession.access_token, {
      tenant: { name: 'Orphan Hijack', slug: 'orphan-hijack-e2e' },
      store: { name: 'Store', slug: 'store-e2e', phone: '11912345678' },
    });
    assert.equal(orphanOnbHttp.status, 403, 'Anonymized user with failed GoTrue delete MUST NEVER regain operational onboarding');

    // Complete deletion recovery in GoTrue & confirm classification becomes consumer|deleted
    const retryDelRes = await fetch(`${proxyOrigin}/auth/v1/admin/users/${consumerAuthUid}`, {
      method: 'DELETE',
      headers: { apikey: serviceJwt, authorization: `Bearer ${serviceJwt}` },
    });
    assert.equal(retryDelRes.ok, true, 'Retry GoTrue deleteUser must succeed once fault clears');
    psql(pgName, DB_NAME, `SELECT public.confirm_consumer_auth_deleted('${consumerAuthUid}');`);
    const clsDeleted = psql(pgName, DB_NAME, `
      SELECT identity_kind || '|' || status FROM public.identity_classifications WHERE auth_user_id = '${consumerAuthUid}';
    `).trim();
    assert.equal(clsDeleted, 'consumer|deleted');

    const preservedOrders = psql(pgName, DB_NAME, `
      SELECT count(*) FROM public.orders WHERE consumer_account_id = '${consumerRowId}';
    `).trim();
    assert.equal(preservedOrders, '2', 'Historical orders must remain intact after consumer anonymization');

    assert.deepEqual(server5xx, [], `Unexpected HTTP 5xx responses: ${server5xx.join(' | ')}`);
    assert.deepEqual(pageErrors, [], `Unexpected browser runtime errors: ${pageErrors.join(' | ')}`);
    console.log(
      `MVP16D_GOTRUE_E2E_PASS migrations=${migrationCount} orders=${preservedOrders} screenshots=${screenshotDir}`,
    );
  } catch (err) {
    fs.mkdirSync(diagDir, { recursive: true });
    const location = String(err?.stack || '').match(/mvp16d-gotrue-e2e\.cjs:\d+:\d+/)?.[0] || null;
    fs.writeFileSync(path.join(diagDir, 'diagnostics.json'), JSON.stringify({ phase, errorName: safeErrorName(err?.name), location, readinessService: err?.readinessService || null, readinessCode: err?.readinessCode || null, events: diagnostics.slice(-1000) }, null, 2));
    // Mask the entire page to avoid retaining account data, recovery tokens or other sensitive content.
    if (diagnosticPage && !diagnosticPage.isClosed()) await diagnosticPage.screenshot({ path: path.join(diagDir, 'failure-masked.png'), mask: [diagnosticPage.locator('html')], animations: 'disabled' }).catch(() => undefined);
    throw err;
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    for (const p of procs) {
      try { p.kill('SIGTERM'); } catch { }
    }
    if (proxyServer) await new Promise((r) => proxyServer.close(r));
    for (const cname of [pgrstName, gotrueName, mailpitName]) {
      try { docker(['rm', '-f', cname]); } catch { }
    }
    stopDisposable(pgName);
    try { docker(['network', 'rm', netName]); } catch { }
  }
}

main().catch((err) => {
  console.error('MVP16D_GOTRUE_E2E_FAIL:', safeErrorName(err?.name), '(details in sanitized diagnostics artifact)');
  process.exit(1);
});

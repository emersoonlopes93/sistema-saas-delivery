#!/usr/bin/env node
'use strict';
// Reproducible load test against the REAL compiled NestJS API + disposable PostgreSQL 17.11 + PostgREST.
// Safety: uses isolated Docker containers + loopback ports only; never touches DEV or production.
// Fails on ANY unexpected 4xx, 5xx, redirect or timeout.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const suffix = crypto.randomBytes(3).toString('hex');
const network = `saas-load-net-${suffix}`;
const pgName = `saas-load-pg-${suffix}`;
const pgrstName = `saas-load-pgrst-${suffix}`;

const PORT_PGRST = 3351;
const PORT_PROXY = 3353;
const PORT_API = 3354;
const JWT_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const STORE_A = '11111111-aaaa-4111-8111-000000000001';
const OWNER_A = '33333333-3333-4333-8333-000000000001';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const STORE_B = '22222222-aaaa-4222-8222-000000000002';
const OWNER_B = '33333333-3333-4333-8333-000000000002';
const CAT_A = '55555555-5555-4555-8555-000000000001';
const PROD_A = '66666666-6666-4666-8666-000000000001';
const VAR_A = '77777777-7777-4777-8777-000000000001';
const CAT_B = '55555555-5555-4555-8555-000000000002';
const PROD_B = '66666666-6666-4666-8666-000000000002';
const VAR_B = '77777777-7777-4777-8777-000000000002';

function signJwt(payload) {
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const h = b64({ alg: 'HS256', typ: 'JWT' });
  const p = b64({ iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600, ...payload });
  const s = crypto.createHmac('sha256', JWT_SECRET).update(`${h}.${p}`).digest('base64url');
  return `${h}.${p}.${s}`;
}

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
const psql = (db, input) => execFileSync('docker', ['exec', '-i', pgName, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', db], { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 }).trim();

async function waitReady(fn, label) {
  for (let i = 0; i < 60; i++) {
    try { if (await fn()) return; } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timeout waiting for ${label}`);
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return +sorted[idx].toFixed(2);
}

async function runScenario({ name, requestFactory, concurrency = 10, totalRequests = 80 }) {
  const latencies = [];
  let ok = 0; let errors4xx = 0; let errors5xx = 0; let networkErrors = 0; let nextIdx = 0; let sampleError = null;
  const started = performance.now();

  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= totalRequests) return;
      const reqSpec = requestFactory(idx);
      const t0 = performance.now();
      try {
        const res = await fetch(reqSpec.url, {
          method: reqSpec.method || 'GET',
          headers: reqSpec.headers || {},
          body: reqSpec.body ? JSON.stringify(reqSpec.body) : undefined,
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
        });
        const buf = await res.arrayBuffer();
        latencies.push(performance.now() - t0);
        if (res.status >= 500) { errors5xx++; if (!sampleError) sampleError = { status: res.status, body: Buffer.from(buf).toString('utf8').slice(0, 300) }; }
        else if (res.status >= 400) { errors4xx++; if (!sampleError) sampleError = { status: res.status, body: Buffer.from(buf).toString('utf8').slice(0, 300) }; }
        else ok++;
      } catch {
        latencies.push(performance.now() - t0);
        networkErrors++;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const elapsedSec = Math.max(0.001, (performance.now() - started) / 1000);
  latencies.sort((a, b) => a - b);
  return {
    scenario: name,
    totalRequests,
    concurrency,
    elapsedSeconds: +elapsedSec.toFixed(3),
    throughputRps: +(totalRequests / elapsedSec).toFixed(1),
    ok,
    errors4xx,
    errors5xx,
    networkErrors,
    ...(sampleError ? { sampleError } : {}),
    latencyMs: { p50: percentile(latencies, 50), p95: percentile(latencies, 95), p99: percentile(latencies, 99), max: +latencies[latencies.length - 1].toFixed(2) },
  };
}

(async () => {
  const containers = [];
  let netCreated = false;
  let proxyServer;
  let apiProc;
  try {
    docker('network', 'create', network);
    netCreated = true;
    docker('run', '-d', '--name', pgName, '--network', network, '--memory', '1g', '--tmpfs', '/var/lib/postgresql/data:rw,size=768m', '-e', 'POSTGRES_PASSWORD=disposable-load-test', 'supabase/postgres:17.11.0.011');
    containers.push(pgName);
    await waitReady(() => docker('exec', pgName, 'pg_isready', '-h', '127.0.0.1', '-U', 'supabase_admin').includes('accepting connections'), 'PostgreSQL 17.11');

    docker('exec', pgName, 'createdb', '-U', 'supabase_admin', 'load_test');
    psql('load_test', docker('exec', pgName, 'pg_dump', '-s', '-U', 'supabase_admin', '-n', 'auth', 'postgres'));
    psql('load_test', 'CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE SCHEMA extensions; CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);');
    const migFiles = fs.readdirSync(path.join(root, 'supabase/migrations')).filter((x) => x.endsWith('.sql')).sort();
    for (const f of migFiles) psql('load_test', fs.readFileSync(path.join(root, 'supabase/migrations', f), 'utf8'));
    psql('load_test', `GRANT USAGE ON SCHEMA public TO service_role, authenticated, anon; GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role; GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role; GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;`);

    psql('load_test', `
      INSERT INTO auth.users(id, email) VALUES ('${OWNER_A}', 'a@load.local'), ('${OWNER_B}', 'b@load.local');
      INSERT INTO public.profiles(id, full_name, email) VALUES ('${OWNER_A}', 'Owner A', 'a@load.local'), ('${OWNER_B}', 'Owner B', 'b@load.local');
      INSERT INTO public.tenants(id, name, slug, status) VALUES ('${TENANT_A}', 'Tenant A', 'tenant-a', 'active'), ('${TENANT_B}', 'Tenant B', 'tenant-b', 'active');
      INSERT INTO public.stores(id, tenant_id, name, slug, status) VALUES ('${STORE_A}', '${TENANT_A}', 'Loja A', 'loja-a', 'active'), ('${STORE_B}', '${TENANT_B}', 'Loja B', 'loja-b', 'active');
      INSERT INTO public.tenant_memberships(tenant_id, user_id, role_id, status)
        SELECT '${TENANT_A}'::uuid, '${OWNER_A}'::uuid, id, 'active' FROM public.roles WHERE code='owner'
        UNION ALL SELECT '${TENANT_B}'::uuid, '${OWNER_B}'::uuid, id, 'active' FROM public.roles WHERE code='owner';
      INSERT INTO public.subscriptions(tenant_id, plan_id, plan_version_id, status)
        SELECT t.id, p.id, pv.id, 'active' FROM public.tenants t CROSS JOIN (SELECT id FROM public.plans WHERE code='pro' LIMIT 1) p JOIN public.plan_versions pv ON pv.plan_id=p.id;
      INSERT INTO public.catalog_categories(id, tenant_id, name, slug, active, position) VALUES ('${CAT_A}', '${TENANT_A}', 'Lanches', 'lanches', true, 1), ('${CAT_B}', '${TENANT_B}', 'Bebidas', 'bebidas', true, 1);
      INSERT INTO public.catalog_products(id, tenant_id, category_id, name, status, position) VALUES ('${PROD_A}', '${TENANT_A}', '${CAT_A}', 'Burger A', 'active', 1), ('${PROD_B}', '${TENANT_B}', '${CAT_B}', 'Suco B', 'active', 1);
      INSERT INTO public.catalog_variants(id, tenant_id, product_id, name, price_cents, active) VALUES ('${VAR_A}', '${TENANT_A}', '${PROD_A}', 'Padrao', 2500, true), ('${VAR_B}', '${TENANT_B}', '${PROD_B}', 'Padrao', 1200, true);
      INSERT INTO public.catalog_store_variants(tenant_id, store_id, product_id, variant_id, available) VALUES ('${TENANT_A}', '${STORE_A}', '${PROD_A}', '${VAR_A}', true), ('${TENANT_B}', '${STORE_B}', '${PROD_B}', '${VAR_B}', true);
      INSERT INTO public.store_operating_hours(tenant_id, store_id, day_of_week, open_time, close_time)
        SELECT '${TENANT_A}'::uuid, '${STORE_A}'::uuid, d, '00:00'::time, '23:59'::time FROM generate_series(0,6) d
        UNION ALL SELECT '${TENANT_B}'::uuid, '${STORE_B}'::uuid, d, '00:00'::time, '23:59'::time FROM generate_series(0,6) d;
    `);

    docker('run', '-d', '--name', pgrstName, '--network', network, '-p', `127.0.0.1:${PORT_PGRST}:3000`, '-e', `PGRST_DB_URI=postgres://supabase_admin:disposable-load-test@${pgName}:5432/load_test`, '-e', 'PGRST_DB_SCHEMAS=public', '-e', 'PGRST_DB_ANON_ROLE=anon', '-e', `PGRST_JWT_SECRET=${JWT_SECRET}`, 'postgrest/postgrest:v12.2.12');
    containers.push(pgrstName);
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_PGRST}/tenants?limit=1`, { headers: { Authorization: `Bearer ${signJwt({ role: 'service_role' })}` } })).ok, 'PostgREST');

    const tokenA = signJwt({ sub: OWNER_A, email: 'a@load.local', role: 'authenticated', aud: 'authenticated' });
    const tokenB = signJwt({ sub: OWNER_B, email: 'b@load.local', role: 'authenticated', aud: 'authenticated' });

    proxyServer = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', async () => {
        const body = Buffer.concat(chunks);
        if (req.url === '/auth/v1/user') {
          const auth = req.headers.authorization || '';
          const user = auth.includes(tokenA) ? { id: OWNER_A, email: 'a@load.local', user_metadata: {} } : auth.includes(tokenB) ? { id: OWNER_B, email: 'b@load.local', user_metadata: {} } : null;
          res.writeHead(user ? 200 : 401, { 'content-type': 'application/json' });
          return res.end(JSON.stringify(user || { message: 'unauthorized' }));
        }
        if (req.url.startsWith('/rest/v1/')) {
          const upstream = await fetch(`http://127.0.0.1:${PORT_PGRST}/${req.url.slice('/rest/v1/'.length)}`, { method: req.method, headers: { ...req.headers, host: `127.0.0.1:${PORT_PGRST}` }, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body });
          const buf = Buffer.from(await upstream.arrayBuffer());
          const hdrs = {}; upstream.headers.forEach((v, k) => { if (k !== 'transfer-encoding') hdrs[k] = v; });
          res.writeHead(upstream.status, hdrs);
          return res.end(buf);
        }
        res.writeHead(404).end();
      });
    });
    await new Promise((r) => proxyServer.listen(PORT_PROXY, '127.0.0.1', r));

    const serviceJwt = signJwt({ role: 'service_role' });
    apiProc = spawn(process.execPath, [path.join(root, 'apps/api/dist/main.js')], {
      cwd: path.join(root, 'apps/api'),
      env: {
        ...process.env,
        NODE_ENV: 'production',
        APP_ENV: 'local',
        PORT: String(PORT_API),
        CORS_ORIGINS: 'http://127.0.0.1:3000',
        SUPABASE_URL: `http://127.0.0.1:${PORT_PROXY}`,
        SUPABASE_PUBLISHABLE_KEY: serviceJwt,
        SUPABASE_SECRET_KEY: serviceJwt,
        SUPABASE_ANON_KEY: serviceJwt,
        SUPABASE_SERVICE_ROLE_KEY: serviceJwt,
        RATE_LIMIT_ENABLED: 'false',
        INTEGRATIONS_WORKER_ENABLED: 'false',
        FINANCE_LEDGER_POSTING_ENABLED: 'false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let apiLogs = '';
    apiProc.stdout.on('data', (c) => (apiLogs += c.toString()));
    apiProc.stderr.on('data', (c) => (apiLogs += c.toString()));
    const baseUrl = `http://127.0.0.1:${PORT_API}/api`;
    try {
      await waitReady(async () => (await fetch(`${baseUrl}/health/ready`)).status === 200, 'Real NestJS API ready');
    } catch (e) {
      throw new Error(`${e.message}\nAPI logs:\n${apiLogs.slice(-2000)}`);
    }

    const scenarios = [
      await runScenario({
        name: 'real_public_menu_multi_tenant',
        concurrency: 10,
        totalRequests: 60,
        requestFactory: (i) => ({ url: i % 2 === 0 ? `${baseUrl}/public/menu/tenant-a/loja-a` : `${baseUrl}/public/menu/tenant-b/loja-b` }),
      }),
      await runScenario({
        name: 'real_public_order_create',
        concurrency: 8,
        totalRequests: 40,
        requestFactory: (i) => {
          const isA = i % 2 === 0;
          return {
            method: 'POST',
            url: `${baseUrl}/public/menu/${isA ? 'tenant-a/loja-a' : 'tenant-b/loja-b'}/orders`,
            headers: { 'content-type': 'application/json' },
            body: {
              idempotencyKey: crypto.randomUUID(),
              expectedSubtotalCents: isA ? 2500 : 1200,
              fulfillmentType: 'pickup',
              customer: { name: `Cliente ${i}`, phone: '11999990000' },
              paymentMethod: 'cash',
              items: [{ productId: isA ? PROD_A : PROD_B, variantId: isA ? VAR_A : VAR_B, quantity: 1, selections: [] }],
            },
          };
        },
      }),
      await runScenario({
        name: 'real_authenticated_orders_multi_tenant',
        concurrency: 10,
        totalRequests: 60,
        requestFactory: (i) => {
          const isA = i % 2 === 0;
          return {
            url: `${baseUrl}/orders?limit=20&offset=0`,
            headers: {
              Authorization: `Bearer ${isA ? tokenA : tokenB}`,
              'x-tenant-id': isA ? TENANT_A : TENANT_B,
              'x-store-id': isA ? STORE_A : STORE_B,
            },
          };
        },
      }),
    ];

    console.log(JSON.stringify({ kind: 'load-test-disposable-real-api', database: 'disposable-pg-17.11', scenarios }, null, 2));
    for (const s of scenarios) {
      assert.equal(s.errors4xx, 0, `${s.scenario} had unexpected 4xx responses (${s.errors4xx})`);
      assert.equal(s.errors5xx, 0, `${s.scenario} had 5xx responses (${s.errors5xx})`);
      assert.equal(s.networkErrors, 0, `${s.scenario} had network/timeout errors (${s.networkErrors})`);
    }
    console.log('DISPOSABLE_REAL_API_LOAD_PASS');
  } finally {
    if (apiProc) apiProc.kill('SIGTERM');
    if (proxyServer) proxyServer.close();
    for (const c of containers) try { docker('rm', '-f', c); } catch {}
    if (netCreated) try { docker('network', 'rm', network); } catch {}
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

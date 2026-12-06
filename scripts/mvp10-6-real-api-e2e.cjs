// Real local full-stack E2E for MVP-10.6 (Central Financeira, Contas, Rentabilidade & 99Food Self-Service):
// PostgreSQL 17.11 Docker (45 migrations) + GoTrue + PostgREST
// + Real NestJS API + Simulated Loopback 99Food Financial Server
// + Playwright driving merchant-web across 1280/768/390px viewports & light/dark themes.
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(path.join(__dirname, '..', 'node_modules/@playwright/test'));

const root = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'saas-mvp10-6-e2e-'));
const network = 'saas-mvp10-6-e2e-net';
const db = 'saas-mvp10-6-e2e-db';
const auth = 'saas-mvp10-6-e2e-auth';
const rest = 'saas-mvp10-6-e2e-rest';

const PORT_GOTRUE = 56451;
const PORT_REST = 56454;
const PORT_SUPA_PROXY = 56453;
const PORT_SIM_99FOOD = 56459;
const PORT_API = 3029;
const PORT_MERCHANT = 3028;

const secret = crypto.randomBytes(32).toString('hex');
const dbPass = crypto.randomBytes(20).toString('hex');
const b64u = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
const makeJwt = (role) => {
  const h = b64u({ alg: 'HS256', typ: 'JWT' });
  const p = b64u({
    role,
    iss: 'supabase',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 7200,
  });
  return `${h}.${p}.${crypto.createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url')}`;
};
const anonJwt = makeJwt('anon');
const serviceJwt = makeJwt('service_role');

function cleanEnv(overrides = {}) {
  const out = { ...process.env };
  for (const k of Object.keys(out)) {
    if (/^(SUPABASE_|NEXT_PUBLIC_|DATABASE_URL$|NINE9FOOD_|CORS_|INTEGRATIONS_|FINANCE_)/.test(k)) {
      delete out[k];
    }
  }
  return { ...out, ...overrides };
}

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    ...opts,
  });
}

const docker = (...args) => run('docker', args).trim();
const sql = (database, input) =>
  run(
    'docker',
    ['exec', '-i', db, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', database],
    { input },
  );
const sqlScalar = (database, input) =>
  run(
    'docker',
    ['exec', '-i', db, 'psql', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', database],
    { input },
  ).trim();

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitReady(check, label, maxAttempts = 120) {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      if (await check()) return;
    } catch (err) {
      if (err && err.fatal) throw err;
    }
    await wait(500);
  }
  throw new Error(`${label} did not become ready in time`);
}

function envFile(name, vars) {
  const p = path.join(tmp, name);
  fs.writeFileSync(
    p,
    Object.entries(vars)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n',
    { mode: 0o600 },
  );
  return p;
}

async function assertNoHorizontalOverflow(page, label) {
  for (const vp of [
    { width: 1280, height: 800 },
    { width: 768, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(vp);
    await wait(120);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    if (overflow) {
      throw new Error(`Horizontal overflow detected at ${vp.width}px (${label})`);
    }
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

(async () => {
  const createdContainers = [];
  let networkCreated = false;
  let supaProxy = null;
  let sim99Server = null;
  const childProcs = [];

  try {
    for (const c of [rest, auth, db]) {
      if (docker('ps', '-aq', '--filter', `name=^/${c}$`)) {
        docker('rm', '-f', c);
      }
    }
    if (docker('network', 'ls', '-q', '--filter', `name=^${network}$`)) {
      docker('network', 'rm', network);
    }

    docker('network', 'create', '--internal', network);
    networkCreated = true;

    docker(
      'run', '-d', '--name', db, '--network', network, '--memory', '1g',
      '--tmpfs', '/var/lib/postgresql/data:rw,size=768m',
      '-e', `POSTGRES_PASSWORD=${dbPass}`,
      'supabase/postgres:17.11.0.011',
    );
    createdContainers.push(db);

    let pgReadyStreak = 0;
    await waitReady(() => {
      const ok =
        docker('exec', db, 'cat', '/proc/1/comm') === '.postgres-wrapp' &&
        docker('exec', db, 'pg_isready', '-h', '127.0.0.1', '-U', 'supabase_admin', '-d', 'postgres').includes('accepting connections');
      pgReadyStreak = ok ? pgReadyStreak + 1 : 0;
      return pgReadyStreak >= 3;
    }, 'PostgreSQL');

    const dbName = 'mvp106_real_e2e';
    docker('exec', db, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', 'template1', '-c', `CREATE DATABASE ${dbName} TEMPLATE template0`);
    sql(dbName, run('docker', ['exec', db, 'pg_dump', '-s', '-U', 'supabase_admin', '-n', 'auth', 'postgres']));
    sql(
      dbName,
      `
      ALTER ROLE supabase_auth_admin PASSWORD '${dbPass}';
      CREATE ROLE e2e_authenticator LOGIN NOINHERIT PASSWORD '${dbPass}';
      GRANT anon, authenticated, service_role TO e2e_authenticator;
      CREATE SCHEMA storage;
      CREATE TABLE storage.buckets(id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
      CREATE SCHEMA extensions;
      ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO service_role;
      ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;
      `,
    );

    const migDir = path.join(root, 'supabase/migrations');
    const migFiles = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
    if (migFiles.length !== 45) {
      throw new Error(`Expected 45 migrations, found ${migFiles.length}`);
    }
    sql(dbName, 'CREATE SCHEMA IF NOT EXISTS supabase_migrations; CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations(version text PRIMARY KEY);');
    const batchedMigrations = migFiles
      .map((f) => `${fs.readFileSync(path.join(migDir, f), 'utf8').replace(/^\uFEFF/, '')}\nINSERT INTO supabase_migrations.schema_migrations(version) VALUES('${f.slice(0, f.indexOf('_'))}');`)
      .join('\n');
    sql(dbName, batchedMigrations);
    sql(dbName, fs.readFileSync(path.join(root, 'scripts/postgis/commercial-p1-local-grants.sql'), 'utf8'));

    const dbIp = docker('inspect', '-f', `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`, db);
    if (!dbIp) throw new Error('Could not resolve Postgres container IP');

    const authEnv = envFile('auth.env', {
      GOTRUE_API_HOST: '0.0.0.0',
      GOTRUE_API_PORT: '9999',
      API_EXTERNAL_URL: `http://127.0.0.1:${PORT_GOTRUE}`,
      GOTRUE_DB_DRIVER: 'postgres',
      GOTRUE_DB_DATABASE_URL: `postgres://supabase_auth_admin:${dbPass}@${dbIp}:5432/${dbName}`,
      GOTRUE_SITE_URL: `http://127.0.0.1:${PORT_MERCHANT}`,
      GOTRUE_URI_ALLOW_LIST: `http://127.0.0.1:${PORT_MERCHANT}/**`,
      GOTRUE_JWT_SECRET: secret,
      GOTRUE_JWT_AUD: 'authenticated',
      GOTRUE_JWT_DEFAULT_GROUP_NAME: 'authenticated',
      GOTRUE_EXTERNAL_EMAIL_ENABLED: 'true',
      GOTRUE_MAILER_AUTOCONFIRM: 'true',
      GOTRUE_DISABLE_SIGNUP: 'false',
    });
    docker('run', '-d', '--name', auth, '--network', network, '--env-file', authEnv, '-p', `127.0.0.1:${PORT_GOTRUE}:9999`, 'supabase/gotrue:v2.197.0');
    createdContainers.push(auth);
    docker('network', 'connect', 'bridge', auth);
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_GOTRUE}/health`)).ok, 'GoTrue');

    const restEnv = envFile('rest.env', {
      PGRST_DB_URI: `postgres://e2e_authenticator:${dbPass}@${dbIp}:5432/${dbName}`,
      PGRST_DB_SCHEMAS: 'public',
      PGRST_DB_ANON_ROLE: 'anon',
      PGRST_JWT_SECRET: secret,
    });
    docker('run', '-d', '--name', rest, '--network', network, '--env-file', restEnv, '-p', `127.0.0.1:${PORT_REST}:3000`, 'postgrest/postgrest:v14.18');
    createdContainers.push(rest);
    docker('network', 'connect', 'bridge', rest);
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_REST}/`)).ok, 'PostgREST');

    const upstreamAgent = new http.Agent({ keepAlive: true, maxSockets: 4 });
    supaProxy = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
      res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || 'authorization,apikey,content-type,x-client-info');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        return res.end();
      }
      const isAuth = req.url.startsWith('/auth/v1/');
      const isRest = req.url.startsWith('/rest/v1/');
      if (!isAuth && !isRest) {
        res.writeHead(404);
        return res.end();
      }
      const port = isAuth ? PORT_GOTRUE : PORT_REST;
      const upstreamPath = req.url.replace(isAuth ? '/auth/v1' : '/rest/v1', '');
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const bodyBuf = Buffer.concat(chunks);
        const attemptForward = (attempt) => {
          const fwdHeaders = { ...req.headers, host: `127.0.0.1:${port}` };
          delete fwdHeaders['connection'];
          delete fwdHeaders['transfer-encoding'];
          delete fwdHeaders['expect'];
          if (bodyBuf.length > 0 || req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
            fwdHeaders['content-length'] = String(bodyBuf.length);
          }
          const upstream = http.request(
            { hostname: '127.0.0.1', port, path: upstreamPath || '/', method: req.method, headers: fwdHeaders, agent: upstreamAgent },
            (r) => {
              res.writeHead(r.statusCode || 500, { ...r.headers, 'access-control-allow-origin': req.headers.origin || '*', 'access-control-allow-credentials': 'true' });
              r.pipe(res);
            },
          );
          upstream.on('error', (err) => {
            if ((req.method === 'GET' || req.method === 'HEAD') && attempt < 3) {
              return setTimeout(() => attemptForward(attempt + 1), 150 * attempt);
            }
            console.error(`[SupaProxy upstream error] ${req.method} ${req.url} -> ${err.code || ''} ${err.message}`);
            if (!res.headersSent) res.writeHead(502);
            res.end();
          });
          upstream.end(bodyBuf);
        };
        attemptForward(1);
      });
    });
    await new Promise((r) => supaProxy.listen(PORT_SUPA_PROXY, '127.0.0.1', r));
    console.log('[E2E] DB + GoTrue + PostgREST + SupaProxy ready');

    const pw = `E2e!${crypto.randomBytes(10).toString('hex')}`;
    const createUserResp = await fetch(`http://127.0.0.1:${PORT_GOTRUE}/admin/users`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${serviceJwt}` },
      body: JSON.stringify({ email: 'merchant-106@pedehub.test', password: pw, email_confirm: true }),
    });
    if (!createUserResp.ok) throw new Error(`Create user failed: ${createUserResp.status}`);
    const merchUser = { id: (await createUserResp.json()).id, email: 'merchant-106@pedehub.test', password: pw };

    const tokenSmoke = await fetch(`http://127.0.0.1:${PORT_SUPA_PROXY}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: anonJwt, authorization: `Bearer ${anonJwt}` },
      body: JSON.stringify({ email: merchUser.email, password: merchUser.password }),
    });
    if (!tokenSmoke.ok) {
      const dl = spawnSync('docker', ['logs', '--tail', '40', auth], { encoding: 'utf8' });
      throw new Error(`SupaProxy token smoke failed (${tokenSmoke.status}): ${await tokenSmoke.text()}\n[GoTrue logs]\n${dl.stdout}\n${dl.stderr}`);
    }
    console.log('[E2E] SupaProxy + GoTrue token smoke PASS');

    const tId = '11111111-1111-4111-8111-111111111106';
    const sId = '11111111-aaaa-4111-8111-000000000106';
    const cId = 'cccc1111-0000-4000-8000-000000000106';
    const custId = '22222222-2222-4222-8222-222222220106';
    const todayDate = new Date().toISOString().slice(0, 10);
    const yestMs = Date.now() - 86400 * 1000;
    const yestIso = new Date(yestMs).toISOString();

    // Seed tenant, store, Kigula-like Açaí 440ml orders (CMV 700, net 1400/1500/1700), 99food connection
    sql(
      dbName,
      `
      INSERT INTO public.tenants(id, name, slug, status)
      VALUES ('${tId}', 'Kigula E2E', 'kigula-e2e', 'active');

      INSERT INTO public.stores(id, tenant_id, name, slug, status)
      VALUES ('${sId}', '${tId}', 'Kigula Delivery', 'kigula-delivery', 'active');

      INSERT INTO public.subscriptions(tenant_id, plan_id, status)
      SELECT '${tId}', p.id, 'active' FROM public.plans p WHERE p.code = 'enterprise' LIMIT 1;

      INSERT INTO public.profiles(id, full_name, email)
      VALUES ('${merchUser.id}', 'Lojista MVP10.6', '${merchUser.email}')
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO public.tenant_memberships(tenant_id, user_id, role_id, status)
      SELECT '${tId}', '${merchUser.id}', r.id, 'active' FROM public.roles r WHERE r.code = 'owner' LIMIT 1;

      INSERT INTO public.integration_connections(
        id, tenant_id, store_id, provider, environment, external_store_id, status, enabled, polling_enabled,
        financial_api_enabled, financial_api_authorized
      ) VALUES (
        '${cId}', '${tId}', '${sId}', '99food', 'sandbox', '5001006', 'connected', true, true, false, false
      );

      INSERT INTO public.customers(id, tenant_id, name, phone)
      VALUES ('${custId}', '${tId}', 'Consumidor Açaí', '11999991111');

      -- 3 vendas de Açaí 440ml (próprio 1800, 99food anunciado 4200, líquidos 1400/1500/1700, CMV histórico 700 cada)
      INSERT INTO public.orders(
        id, tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
        source, external_provider, external_order_id, fulfillment_type, customer_name, customer_phone,
        subtotal_cents, delivery_fee_cents, discount_cents, total_cents, payment_method, payment_status, operational_status,
        platform_net_cents, created_at
      ) VALUES
        ('aaaa1111-1111-4111-8111-000000000001', '${tId}', '${sId}', '${custId}', 1001, gen_random_uuid(), repeat('a', 64), '99food', '99food', 'ACAI-99-1', 'delivery', 'Cli 1', '11999990001', 4200, 0, 0, 4200, 'pix', 'paid', 'delivered', 1400, '${yestIso}'),
        ('aaaa1111-1111-4111-8111-000000000002', '${tId}', '${sId}', '${custId}', 1002, gen_random_uuid(), repeat('b', 64), '99food', '99food', 'ACAI-99-2', 'delivery', 'Cli 2', '11999990002', 4200, 0, 0, 4200, 'pix', 'paid', 'delivered', 1500, '${yestIso}'),
        ('aaaa1111-1111-4111-8111-000000000003', '${tId}', '${sId}', '${custId}', 1003, gen_random_uuid(), repeat('c', 64), '99food', '99food', 'ACAI-99-3', 'delivery', 'Cli 3', '11999990003', 4200, 0, 0, 4200, 'pix', 'paid', 'delivered', 1700, '${yestIso}');

      INSERT INTO public.order_inventory_consumptions(tenant_id, store_id, order_id, status, snapshot_json, total_cost_cents)
      VALUES
        ('${tId}', '${sId}', 'aaaa1111-1111-4111-8111-000000000001', 'consumed', '[]'::jsonb, 700),
        ('${tId}', '${sId}', 'aaaa1111-1111-4111-8111-000000000002', 'consumed', '[]'::jsonb, 700),
        ('${tId}', '${sId}', 'aaaa1111-1111-4111-8111-000000000003', 'consumed', '[]'::jsonb, 700);
      `,
    );

    // Simulated Loopback 99Food Financial Server (GMV=4200 != orderAmount=1500, settle window ending yesterday, withdrawDate=tomorrow)
    const futureWithdrawDate = new Date(Date.now() + 2 * 86400 * 1000).toISOString().slice(0, 10);
    sim99Server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        if (req.url.endsWith('/v3/auth/authtoken/signIn')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ accessToken: 'sim_99_tok_106', expiresIn: 3600 }));
        }
        if (req.url.endsWith('/v3/finance/finance/getShopBillDetail')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({
            errno: 0,
            data: {
              total_num: 1,
              total_page: 1,
              page_no: 1,
              page_size: 200,
              data: [
                {
                  orderId: 'ACAI-99-2',
                  shopId: '5001006',
                  orderType: 1,
                  businessTime: String(yestMs),
                  dayPaymentID: 'DAY-106-1',
                  expectSettleTime: futureWithdrawDate,
                  currency: 'BRL',
                  gmv: 4200,
                  orderAmount: 1500,
                  commissionBaseAmount: 2583,
                  settlementAmount: 1500,
                  commissionAmount: -300,
                },
              ],
            },
          }));
        }
        if (req.url.endsWith('/v3/finance/finance/getShopBillWeek')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({
            errno: 0,
            data: {
              total_num: 1,
              total_page: 1,
              page_no: 1,
              page_size: 200,
              data: [
                {
                  weekPaymentId: 'WEEK-106-1',
                  shopId: '5001006',
                  withdrawAmount: 1500,
                  withdrawDate: futureWithdrawDate,
                  settleStartDate: todayDate,
                  settleEndDate: todayDate,
                  currency: 'BRL',
                  liabilityParty: '99Food',
                  dayPaymentIdList: ['DAY-106-1'],
                },
              ],
            },
          }));
        }
        res.writeHead(404);
        res.end();
      });
    });
    await new Promise((r) => sim99Server.listen(PORT_SIM_99FOOD, '127.0.0.1', r));

    const apiEnv = cleanEnv({
      PORT: String(PORT_API),
      NODE_ENV: 'test',
      APP_ENV: 'local',
      CORS_ORIGINS: `http://localhost:${PORT_MERCHANT},http://127.0.0.1:${PORT_MERCHANT}`,
      SUPABASE_URL: `http://127.0.0.1:${PORT_SUPA_PROXY}`,
      SUPABASE_PUBLISHABLE_KEY: anonJwt,
      SUPABASE_ANON_KEY: anonJwt,
      SUPABASE_SECRET_KEY: serviceJwt,
      SUPABASE_SERVICE_ROLE_KEY: serviceJwt,
      INTEGRATIONS_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
      INTEGRATIONS_WORKER_ENABLED: 'false',
      NINE9FOOD_FINANCIAL_API_ENABLED: 'true',
      NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED: 'false',
      NINE9FOOD_FINANCIAL_WORKER_ENABLED: 'false',
      NINE9FOOD_FINANCIAL_SANDBOX_BASE_URL: `http://127.0.0.1:${PORT_SIM_99FOOD}`,
      NINE9FOOD_FINANCIAL_API_BASE_URL: 'https://openapi.99food.com',
      NINE9FOOD_FINANCIAL_ALLOWED_HOSTS: `127.0.0.1:${PORT_SIM_99FOOD}`,
      NINE9FOOD_APP_ID: 'e2e-app-106',
      NINE9FOOD_CLIENT_SECRET: 'e2e-sec-106',
      FINANCE_LEDGER_POSTING_ENABLED: 'false',
    });

    const apiProc = spawn(process.execPath, [path.join(root, 'apps/api/dist/main.js')], {
      cwd: tmp,
      env: apiEnv,
      stdio: 'pipe',
    });
    childProcs.push(apiProc);
    let apiLogs = '';
    apiProc.stdout.on('data', (d) => { apiLogs += d.toString(); });
    apiProc.stderr.on('data', (d) => { apiLogs += d.toString(); });

    await waitReady(async () => {
      if (apiProc.exitCode !== null) {
        const e = new Error(`API exited early (${apiProc.exitCode}):\n${apiLogs.slice(-1500)}`);
        e.fatal = true;
        throw e;
      }
      return (await fetch(`http://127.0.0.1:${PORT_API}/api/health`)).ok;
    }, 'Real NestJS API');

    const merchProc = spawn(
      process.execPath,
      [path.join(root, 'apps/merchant-web/node_modules/next/dist/bin/next'), 'dev', '--turbo', '-p', String(PORT_MERCHANT)],
      {
        cwd: path.join(root, 'apps/merchant-web'),
        env: cleanEnv({
          NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${PORT_SUPA_PROXY}`,
          NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: anonJwt,
          NEXT_PUBLIC_SUPABASE_ANON_KEY: anonJwt,
          NEXT_PUBLIC_API_URL: `http://127.0.0.1:${PORT_API}/api`,
          ASSISTANCE_API_URL: `http://127.0.0.1:${PORT_API}/api`,
          NEXT_TELEMETRY_DISABLED: '1',
          NODE_OPTIONS: '--max-old-space-size=4096',
        }),
        stdio: 'pipe',
      },
    );
    childProcs.push(merchProc);
    let merchLogs = '';
    merchProc.stdout.on('data', (d) => { merchLogs += d.toString(); });
    merchProc.stderr.on('data', (d) => { merchLogs += d.toString(); });
    await waitReady(async () => (await fetch(`http://localhost:${PORT_MERCHANT}/login`)).ok, 'merchant-web Next dev', 240);
    console.log('[E2E] Next dev ready, pre-warming login and assistance endpoints...');
    for (const route of ['/login', '/api/assistance/session', '/api/assistance/context', '/api/assistance/edit-context']) {
      await fetch(`http://localhost:${PORT_MERCHANT}${route}`).catch(() => {});
    }
    console.log('[E2E] Routes warmed, launching Chromium...');

    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    try {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      page.on('pageerror', (err) => console.error(`[PageError] ${err.message}`));
      page.on('requestfailed', (req) => console.error(`[ReqFailed] ${req.method()} ${req.url()} -> ${req.failure()?.errorText}`));
      page.on('response', async (r) => {
        if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) {
          const txt = await r.text().catch(() => '');
          console.error(`[HTTP ${r.status()}] ${r.url()} -> ${txt.slice(0, 300)}`);
        }
      });

      await page.goto(`http://localhost:${PORT_MERCHANT}/login`, { timeout: 180000 });
      await page.locator('form[data-hydrated="true"]').waitFor({ state: 'visible', timeout: 60000 });
      await page.locator('#email').fill(merchUser.email);
      await page.locator('#password').fill(merchUser.password);
      await page.locator('button[type="submit"]').click();
      try {
        await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 240000, waitUntil: 'commit' });
      } catch (err) {
        const errUi = await page.locator('.text-destructive,[role="alert"]').allInnerTexts().catch(() => []);
        throw new Error(`Login stayed at ${page.url()} (alerts=${JSON.stringify(errUi)}): ${err.message}`);
      }
      console.log(`[E2E] Logged in cleanly -> ${page.url()}`);

      // 1. /finance/reconciliation must be lean hub (NO food99-financial-panel stacked on it!)
      await page.goto(`http://localhost:${PORT_MERCHANT}/finance/reconciliation`, { timeout: 240000 });
      await page.getByTestId('recon-hub-issues-count').waitFor({ state: 'visible', timeout: 60000 });
      const stacked99 = await page.getByTestId('food99-financial-panel').count();
      if (stacked99 !== 0) {
        throw new Error('/finance/reconciliation still stacks heavy food99 panel vertically!');
      }
      await assertNoHorizontalOverflow(page, 'reconciliation hub');
      console.log('[E2E] Step 1 PASS: /finance/reconciliation lean hub verified');

      // 2. /finance/reconciliation/marketplaces/99food -> self-authorize + sync + GMV != orderAmount + future withdrawDate visible
      await page.goto(`http://localhost:${PORT_MERCHANT}/finance/reconciliation/marketplaces/99food`, { waitUntil: 'domcontentloaded', timeout: 240000 });
      await page.getByTestId('food99-self-authorize-btn').waitFor({ state: 'visible', timeout: 120000 });
      const [selfAuthResp] = await Promise.all([
        page.waitForResponse((r) => r.url().includes('/self-authorize') && r.request().method() === 'POST', { timeout: 60000 }),
        page.getByTestId('food99-self-authorize-btn').click(),
      ]);
      console.log(`[E2E] self-authorize HTTP ${selfAuthResp.status()}`);
      if (!selfAuthResp.ok()) {
        throw new Error(`self-authorize failed: ${selfAuthResp.status()} ${await selfAuthResp.text()}`);
      }
      await page.getByTestId('food99-manual-sync-btn').waitFor({ state: 'visible', timeout: 60000 });
      try {
        await page.waitForFunction(
          () => !document.querySelector('[data-testid="food99-manual-sync-btn"]')?.hasAttribute('disabled'),
          null,
          { timeout: 90000 },
        );
      } catch (err) {
        const panelState = await page.evaluate(() => ({
          badge: document.querySelector('[data-testid="food99-auth-state-badge"]')?.textContent,
          panelText: document.querySelector('[data-testid="food99-financial-panel"]')?.textContent?.slice(0, 600),
        }));
        throw new Error(`manual-sync-btn stayed disabled: ${JSON.stringify(panelState)}: ${err.message}`);
      }
      const [syncResp] = await Promise.all([
        page.waitForResponse((r) => r.url().includes('/marketplaces/99food/sync') && r.request().method() === 'POST', { timeout: 60000 }),
        page.getByTestId('food99-manual-sync-btn').click(),
      ]);
      console.log(`[E2E] manual sync HTTP ${syncResp.status()}`);
      if (!syncResp.ok()) {
        throw new Error(`manual sync failed: ${syncResp.status()} ${await syncResp.text()}`);
      }
      try {
        await page.waitForFunction(
          () => document.querySelector('[data-testid="food99-kpi-gross"]')?.textContent?.includes('42,00'),
          null,
          { timeout: 60000 },
        );
      } catch (err) {
        const grossNow = await page.locator('[data-testid="food99-kpi-gross"]').innerText().catch(() => '<missing>');
        const alertNow = await page.locator('[role="alert"]').allInnerTexts().catch(() => []);
        throw new Error(`KPI gross did not reach 42,00 (got=${grossNow}, alerts=${JSON.stringify(alertNow)}): ${err.message}`);
      }
      const kpiGross = await page.getByTestId('food99-kpi-gross').innerText();
      if (!kpiGross.includes('42,00')) {
        throw new Error(`Expected GMV 42,00 in Bruto/GMV KPI (distinct from orderAmount 15,00), got: ${kpiGross}`);
      }
      await page.getByRole('button', { name: /^Repasses/ }).click();
      await page.getByTestId('food99-settlement-row-WEEK-106-1').waitFor({ state: 'visible', timeout: 30000 });
      await assertNoHorizontalOverflow(page, '99food workspace');
      console.log('[E2E] Step 2 PASS: 99Food self-auth, sync, GMV and future settlement verified');

      // 3. /finance/accounts -> create account, verify buckets & responsive viewports
      await page.goto(`http://localhost:${PORT_MERCHANT}/finance/accounts`, { waitUntil: 'domcontentloaded', timeout: 240000 });
      await page.getByTestId('acct-kpi-available').waitFor({ state: 'visible', timeout: 120000 });
      await page.getByTestId('btn-new-financial-account').click();
      await page.getByPlaceholder('Ex.: Caixa Balcão 01 ou Banco Inter').fill('Caixa Principal E2E');
      await page.getByPlaceholder('Ex.: CAIXA-01 ou ****1234').fill('CX-106');
      const [createAccResp] = await Promise.all([
        page.waitForResponse((r) => r.url().endsWith('/finance/accounts') && r.request().method() === 'POST', { timeout: 60000 }),
        page.getByRole('button', { name: 'Salvar' }).click(),
      ]);
      console.log(`[E2E] create account HTTP ${createAccResp.status()}`);
      if (!createAccResp.ok()) {
        throw new Error(`create account failed: ${createAccResp.status()} ${await createAccResp.text()}`);
      }
      await page.getByText('Caixa Principal E2E').waitFor({ state: 'visible', timeout: 90000 });
      await assertNoHorizontalOverflow(page, 'finance accounts');
      console.log('[E2E] Step 3 PASS: /finance/accounts verified');

      // 4. /finance/profitability -> check Açaí 440ml net/CMV/contribution
      await page.goto(`http://localhost:${PORT_MERCHANT}/finance/profitability`, { waitUntil: 'domcontentloaded', timeout: 240000 });
      await page.getByTestId('prof-kpi-net').waitFor({ state: 'visible', timeout: 120000 });
      await page.waitForFunction(
        () => document.querySelector('[data-testid="prof-kpi-net"]')?.textContent?.includes('46,00'),
        null,
        { timeout: 60000 },
      );
      const profNet = await page.getByTestId('prof-kpi-net').innerText();
      const profCmv = await page.getByTestId('prof-kpi-cmv').innerText();
      const profContrib = await page.getByTestId('prof-kpi-contribution').innerText();
      if (!profNet.includes('46,00') || !profCmv.includes('21,00') || !profContrib.includes('25,00')) {
        throw new Error(`Unexpected Açaí 440ml multichannel sum (expected net 46,00 / cmv 21,00 / contrib 25,00), got net=${profNet} cmv=${profCmv} contrib=${profContrib}`);
      }
      await assertNoHorizontalOverflow(page, 'finance profitability');
      console.log('[E2E] Step 4 PASS: /finance/profitability verified');

      await ctx.close();
      console.log('MVP10_6_REAL_API_E2E_PASS');
    } catch (err) {
      try {
        const dl = spawnSync('docker', ['logs', '--tail', '40', auth], { encoding: 'utf8' });
        console.error('[GoTrue logs]', dl.stdout, dl.stderr);
      } catch {}
      console.error('[API logs tail]', apiLogs.slice(-1500));
      console.error('[MerchDev logs tail]', merchLogs.slice(-1500));
      throw err;
    } finally {
      await browser.close().catch(() => {});
    }
  } finally {
    for (const p of childProcs) {
      try { p.kill('SIGTERM'); } catch {}
    }
    if (supaProxy) supaProxy.close();
    if (sim99Server) sim99Server.close();
    for (const c of createdContainers.reverse()) {
      try { docker('rm', '-f', c); } catch {}
    }
    if (networkCreated) {
      try { docker('network', 'rm', network); } catch {}
    }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
})();

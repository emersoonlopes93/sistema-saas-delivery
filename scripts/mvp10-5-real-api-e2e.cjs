// Real local full-stack E2E for MVP-10.5 (99Food Financial API v3):
// PostgreSQL 17.11 Docker (43 migrations) + GoTrue (MFA AAL2) + PostgREST
// + Real NestJS API + Simulated Loopback 99Food Financial Server
// + Playwright driving both platform-admin and merchant-web across 1280/768/390px viewports.
const { execFileSync, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(path.join(__dirname, '..', 'node_modules/@playwright/test'));

const root = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'saas-mvp10-5-e2e-'));
const network = 'saas-mvp10-5-e2e-net';
const db = 'saas-mvp10-5-e2e-db';
const auth = 'saas-mvp10-5-e2e-auth';
const rest = 'saas-mvp10-5-e2e-rest';

const PORT_GOTRUE = 56441;
const PORT_REST = 56444;
const PORT_SUPA_PROXY = 56443;
const PORT_SIM_99FOOD = 56449;
const PORT_API = 3019;
const PORT_PLATFORM = 3017;
const PORT_MERCHANT = 3018;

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
    if (
      /^(SUPABASE_|NEXT_PUBLIC_|DATABASE_URL$|NINE9FOOD_|CORS_|INTEGRATIONS_)/.test(k)
    ) {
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

function decodeBase32(str) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = str.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = '';
  for (const ch of clean) {
    const idx = alphabet.indexOf(ch);
    if (idx < 0) continue;
    bits += idx.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(Number.parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

function generateTotp(base32Secret, stepOffset = 0) {
  const key = decodeBase32(base32Secret);
  const counter = BigInt(Math.floor(Date.now() / 1000 / 30) + stepOffset);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(counter, 0);
  const hmac = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const bin =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(bin % 1_000_000).padStart(6, '0');
}

async function assertNoHorizontalOverflow(page, label) {
  for (const vp of [
    { width: 1280, height: 800 },
    { width: 768, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(vp);
    await wait(150);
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
    // Cleanup any leftovers from interrupted runs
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

    const dbName = 'mvp105_real_e2e';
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
    if (migFiles.length !== 43) {
      throw new Error(`Expected 43 migrations, found ${migFiles.length}`);
    }
    sql(dbName, 'CREATE SCHEMA IF NOT EXISTS supabase_migrations; CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations(version text PRIMARY KEY);');
    const batchedMigrations = migFiles
      .map((f) => `${fs.readFileSync(path.join(migDir, f), 'utf8').replace(/^\uFEFF/, '')}\nINSERT INTO supabase_migrations.schema_migrations(version) VALUES('${f.slice(0, f.indexOf('_'))}');`)
      .join('\n');
    sql(dbName, batchedMigrations);
    sql(dbName, fs.readFileSync(path.join(root, 'scripts/postgis/commercial-p1-local-grants.sql'), 'utf8'));

    // Start GoTrue with MFA TOTP enabled
    const authEnv = envFile('auth.env', {
      GOTRUE_API_HOST: '0.0.0.0',
      GOTRUE_API_PORT: '9999',
      API_EXTERNAL_URL: `http://127.0.0.1:${PORT_GOTRUE}`,
      GOTRUE_DB_DRIVER: 'postgres',
      GOTRUE_DB_DATABASE_URL: `postgres://supabase_auth_admin:${dbPass}@${db}:5432/${dbName}`,
      GOTRUE_SITE_URL: `http://127.0.0.1:${PORT_MERCHANT}`,
      GOTRUE_URI_ALLOW_LIST: `http://127.0.0.1:${PORT_MERCHANT}/**,http://127.0.0.1:${PORT_PLATFORM}/**`,
      GOTRUE_JWT_SECRET: secret,
      GOTRUE_JWT_AUD: 'authenticated',
      GOTRUE_JWT_DEFAULT_GROUP_NAME: 'authenticated',
      GOTRUE_EXTERNAL_EMAIL_ENABLED: 'true',
      GOTRUE_MAILER_AUTOCONFIRM: 'true',
      GOTRUE_DISABLE_SIGNUP: 'false',
      GOTRUE_MFA_TOTP_ENROLL_ENABLED: 'true',
      GOTRUE_MFA_TOTP_VERIFY_ENABLED: 'true',
      GOTRUE_MFA_MAX_ENROLLED_FACTORS: '10',
    });
    docker('run', '-d', '--name', auth, '--network', network, '--env-file', authEnv, '-p', `127.0.0.1:${PORT_GOTRUE}:9999`, 'supabase/gotrue:v2.197.0');
    createdContainers.push(auth);
    docker('network', 'connect', 'bridge', auth);
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_GOTRUE}/health`)).ok, 'GoTrue');

    // Start PostgREST
    const restEnv = envFile('rest.env', {
      PGRST_DB_URI: `postgres://e2e_authenticator:${dbPass}@${db}:5432/${dbName}`,
      PGRST_DB_SCHEMAS: 'public',
      PGRST_DB_ANON_ROLE: 'anon',
      PGRST_JWT_SECRET: secret,
    });
    docker('run', '-d', '--name', rest, '--network', network, '--env-file', restEnv, '-p', `127.0.0.1:${PORT_REST}:3000`, 'postgrest/postgrest:v14.18');
    createdContainers.push(rest);
    docker('network', 'connect', 'bridge', rest);
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_REST}/`)).ok, 'PostgREST');

    // Start local Supabase HTTP multiplexer (127.0.0.1:56443)
    supaProxy = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
      res.setHeader(
        'Access-Control-Allow-Headers',
        req.headers['access-control-request-headers'] || 'authorization,apikey,content-type,x-client-info',
      );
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
      const fwdHeaders = { ...req.headers, host: `127.0.0.1:${port}`, connection: 'close' };
      const upstream = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: upstreamPath || '/',
          method: req.method,
          headers: fwdHeaders,
          agent: false,
        },
        (r) => {
          if ((r.statusCode || 200) >= 400) {
            console.error(`[SupaProxy ${isAuth ? 'AUTH' : 'REST'} ${r.statusCode}] ${req.method} ${req.url}`);
          }
          res.writeHead(r.statusCode || 500, {
            ...r.headers,
            'access-control-allow-origin': req.headers.origin || '*',
            'access-control-allow-credentials': 'true',
          });
          r.pipe(res);
        },
      );
      upstream.on('error', (err) => {
        console.error(`[SupaProxy upstream error] ${req.method} ${req.url}: ${err.message}`);
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
      req.pipe(upstream);
    });
    await new Promise((r) => supaProxy.listen(PORT_SUPA_PROXY, '127.0.0.1', r));

    // Seed users via GoTrue Admin API
    const createGoTrueUser = async (email) => {
      const pw = `E2e!${crypto.randomBytes(10).toString('hex')}`;
      const r = await fetch(`http://127.0.0.1:${PORT_GOTRUE}/admin/users`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${serviceJwt}` },
        body: JSON.stringify({ email, password: pw, email_confirm: true }),
      });
      if (!r.ok) throw new Error(`Create GoTrue user failed: ${r.status}`);
      const b = await r.json();
      return { id: b.user?.id || b.id, email, password: pw };
    };

    const platUser = await createGoTrueUser('owner-e2e@pedehub.test');
    const merchUser = await createGoTrueUser('merchant-e2e@pedehub.test');

    // Enroll + verify TOTP for platform_owner so login page performs genuine MFA AAL2 elevation
    const signInAdmin = await fetch(`http://127.0.0.1:${PORT_GOTRUE}/token?grant_type=password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: anonJwt },
      body: JSON.stringify({ email: platUser.email, password: platUser.password }),
    });
    const adminSess = await signInAdmin.json();
    const factorRes = await fetch(`http://127.0.0.1:${PORT_GOTRUE}/factors`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        apikey: anonJwt,
        authorization: `Bearer ${adminSess.access_token}`,
      },
      body: JSON.stringify({ factor_type: 'totp', friendly_name: 'e2e-totp' }),
    });
    if (!factorRes.ok) throw new Error(`TOTP factor enroll failed: ${factorRes.status} ${await factorRes.text()}`);
    const factorBody = await factorRes.json();
    const totpSecret = factorBody.totp?.secret;
    const factorId = factorBody.id;
    if (!totpSecret || !factorId) throw new Error('TOTP secret/id missing from GoTrue response');

    const chRes = await fetch(`http://127.0.0.1:${PORT_GOTRUE}/factors/${factorId}/challenge`, {
      method: 'POST',
      headers: { apikey: anonJwt, authorization: `Bearer ${adminSess.access_token}` },
    });
    const chBody = await chRes.json();
    const verRes = await fetch(`http://127.0.0.1:${PORT_GOTRUE}/factors/${factorId}/verify`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        apikey: anonJwt,
        authorization: `Bearer ${adminSess.access_token}`,
      },
      body: JSON.stringify({ challenge_id: chBody.id, code: generateTotp(totpSecret, -1) }),
    });
    if (!verRes.ok) throw new Error(`TOTP initial verify failed: ${verRes.status} ${await verRes.text()}`);

    // Seed synthetic tenant, store, enterprise subscription, platform_users, 99food connection & XLSX fixture
    const tId = '11111111-1111-4111-8111-111111111111';
    const sId = '11111111-aaaa-4111-8111-000000000001';
    const cId = 'cccc1111-0000-4000-8000-000000000001';
    const stmtId = '55551111-0000-4000-8000-000000000001';
    const todayDate = new Date().toISOString().slice(0, 10);
    const yestMs = Date.now() - 86400 * 1000;
    const yestIso = new Date(yestMs).toISOString();
    const yestDate = yestIso.slice(0, 10);

    sql(
      dbName,
      `
      INSERT INTO public.tenants(id, name, slug, status)
      VALUES ('${tId}', 'Restaurante Real E2E', 'restaurante-real-e2e', 'active');

      INSERT INTO public.stores(id, tenant_id, name, slug, status)
      VALUES ('${sId}', '${tId}', 'Unidade Matriz E2E', 'matriz-e2e', 'active');

      INSERT INTO public.subscriptions(tenant_id, plan_id, status)
      SELECT '${tId}', p.id, 'active' FROM public.plans p WHERE p.code = 'enterprise' LIMIT 1;

      INSERT INTO public.profiles(id, full_name, email)
      VALUES ('${merchUser.id}', 'Lojista E2E', '${merchUser.email}')
      ON CONFLICT (id) DO NOTHING;

      INSERT INTO public.tenant_memberships(tenant_id, user_id, role_id, status)
      SELECT '${tId}', '${merchUser.id}', r.id, 'active' FROM public.roles r WHERE r.code = 'owner' LIMIT 1;

      INSERT INTO public.platform_users(user_id, email, full_name, role, status, mfa_enforced)
      VALUES ('${platUser.id}', '${platUser.email}', 'Owner Control Plane E2E', 'platform_owner', 'active', true);

      INSERT INTO public.integration_connections(
        id, tenant_id, store_id, provider, environment, external_store_id, status, enabled, polling_enabled,
        financial_api_enabled, financial_api_authorized
      ) VALUES (
        '${cId}', '${tId}', '${sId}', '99food', 'sandbox', '5001001', 'connected', true, true, false, false
      );

      INSERT INTO public.marketplace_settlement_statements (
        id, tenant_id, store_id, provider, statement_ref, document_revision, source, period_start, period_end, status
      ) VALUES (
        '${stmtId}', '${tId}', '${sId}', '99food', 'XLSX-E2E-01', 1, 'official_statement_import', '${yestDate}', '${todayDate}', 'imported'
      );

      INSERT INTO public.marketplace_settlement_entries (
        tenant_id, store_id, statement_id, provider, external_order_id, statement_ref,
        component_type, amount_cents, source, entry_trust_level, logical_entry_key, is_effective, review_status,
        idempotency_hash, document_revision, competence_at
      ) VALUES
        ('${tId}', '${sId}', '${stmtId}', '99food', '99001122334455667788', 'XLSX-E2E-01', 'gross_sale', 5000, 'official_statement_import', 'user_uploaded_validated_layout', 'e2e-k1', true, 'verified', repeat('a', 64), 1, '${yestIso}'),
        ('${tId}', '${sId}', '${stmtId}', '99food', '99001122334455667788', 'XLSX-E2E-01', 'confirmed_payout', 4000, 'official_statement_import', 'user_uploaded_validated_layout', 'e2e-k2', true, 'verified', repeat('b', 64), 1, '${yestIso}'),
        ('${tId}', '${sId}', '${stmtId}', '99food', '99001122334455667788', 'XLSX-E2E-01', 'service_fee', -1000, 'official_statement_import', 'user_uploaded_validated_layout', 'e2e-k3', true, 'verified', repeat('c', 64), 1, '${yestIso}');
      `,
    );

    // Start Simulated Loopback 99Food Financial API Server (exact JSON payload with 64-bit numeric orderId/weekPaymentId)
    const simRequests = [];
    sim99Server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        simRequests.push({ url: req.url, method: req.method });

        if (req.url.endsWith('/v3/auth/authtoken/signIn')) {
          const parsed = JSON.parse(rawBody || '{}');
          if (parsed.retailer !== 'e2e-app-1' || parsed.secret !== 'e2e-sec-1') {
            res.writeHead(401, { 'content-type': 'application/json' });
            return res.end(JSON.stringify({ errno: 401, errmsg: 'invalid credentials' }));
          }
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ accessToken: 'sim_99food_fin_tok_1', expiresIn: 3600 }));
        }

        if (req.headers.authorization !== 'Bearer sim_99food_fin_tok_1') {
          res.writeHead(401, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ errno: 401, errmsg: 'missing bearer' }));
        }

        if (req.url.endsWith('/v3/finance/finance/getShopBillDetail')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(`{
            "errno": 0,
            "data": {
              "total_num": 2,
              "total_page": 1,
              "page_no": 1,
              "page_size": 200,
              "data": [
                {
                  "orderId": 99001122334455667788,
                  "shopId": 5001001,
                  "orderType": 1,
                  "orderIndex": 1,
                  "deliveryType": 1,
                  "businessTime": "${yestMs}",
                  "dayPaymentID": 770011223344556677,
                  "expectSettleTime": "${todayDate}",
                  "currency": "BRL",
                  "orderAmount": 5000,
                  "settlementAmount": 4200,
                  "commissionAmount": -800
                },
                {
                  "orderId": 99009988776655443322,
                  "shopId": 5001001,
                  "orderType": 1,
                  "orderIndex": 2,
                  "deliveryType": 1,
                  "businessTime": "${yestMs}",
                  "dayPaymentID": 770011223344556677,
                  "expectSettleTime": "${todayDate}",
                  "currency": "BRL",
                  "orderAmount": 8000,
                  "settlementAmount": 6800,
                  "commissionAmount": -1200
                }
              ]
            }
          }`);
        }

        if (req.url.endsWith('/v3/finance/finance/getShopBillWeek')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(`{
            "errno": 0,
            "data": {
              "total_num": 1,
              "total_page": 1,
              "page_no": 1,
              "page_size": 200,
              "data": [
                {
                  "weekPaymentId": 880011223344556677,
                  "shopId": 5001001,
                  "withdrawAmount": 11000,
                  "withdrawDate": "${todayDate}",
                  "settleStartDate": "${yestDate}",
                  "settleEndDate": "${todayDate}",
                  "currency": "BRL",
                  "liabilityParty": "99Food",
                  "dayPaymentIDList": [770011223344556677]
                }
              ]
            }
          }`);
        }

        res.writeHead(404);
        res.end();
      });
    });
    await new Promise((r) => sim99Server.listen(PORT_SIM_99FOOD, '127.0.0.1', r));

    // Spawn REAL compiled NestJS API (cwd=tmp so .env/.env.local in apps/api cannot override isolated env)
    const apiEnv = cleanEnv({
      NODE_ENV: 'test',
      PORT: String(PORT_API),
      CORS_ORIGINS: `http://127.0.0.1:${PORT_PLATFORM},http://localhost:${PORT_PLATFORM},http://127.0.0.1:${PORT_MERCHANT},http://localhost:${PORT_MERCHANT}`,
      SUPABASE_URL: `http://127.0.0.1:${PORT_SUPA_PROXY}`,
      SUPABASE_PUBLISHABLE_KEY: anonJwt,
      SUPABASE_ANON_KEY: anonJwt,
      SUPABASE_SECRET_KEY: serviceJwt,
      SUPABASE_SERVICE_ROLE_KEY: serviceJwt,
      INTEGRATIONS_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
      INTEGRATIONS_WORKER_ENABLED: 'false',
      NINE9FOOD_FINANCIAL_API_ENABLED: 'true',
      NINE9FOOD_FINANCIAL_WORKER_ENABLED: 'false',
      NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED: 'false',
      NINE9FOOD_APP_ID: 'e2e-app-1',
      NINE9FOOD_CLIENT_SECRET: 'e2e-sec-1',
      NINE9FOOD_FINANCIAL_SANDBOX_BASE_URL: `http://127.0.0.1:${PORT_SIM_99FOOD}`,
      NINE9FOOD_FINANCIAL_API_BASE_URL: 'https://openapi.99food.com',
    });
    const apiProc = spawn(
      process.execPath,
      [path.join(root, 'apps/api/dist/main.js')],
      { cwd: tmp, env: apiEnv, stdio: 'pipe' },
    );
    childProcs.push(apiProc);
    let apiLogs = '';
    apiProc.stdout.on('data', (d) => { apiLogs += d.toString(); });
    apiProc.stderr.on('data', (d) => { const s = d.toString(); apiLogs += s; process.stderr.write(`[API] ${s}`); });

    await waitReady(
      async () => {
        if (apiProc.exitCode !== null) {
          const e = new Error(`Real NestJS API exited early with code ${apiProc.exitCode}:\n${apiLogs.slice(-2000)}`);
          e.fatal = true;
          throw e;
        }
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 1500);
        try {
          return (await fetch(`http://127.0.0.1:${PORT_API}/api/health`, { signal: ctrl.signal })).ok;
        } finally {
          clearTimeout(t);
        }
      },
      'Real NestJS API',
    );

    const webSharedEnv = {
      NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${PORT_SUPA_PROXY}`,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: anonJwt,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: anonJwt,
      NEXT_PUBLIC_API_URL: `http://127.0.0.1:${PORT_API}/api`,
      NEXT_TELEMETRY_DISABLED: '1',
    };

    const platProc = spawn(
      process.execPath,
      [path.join(root, 'apps/platform-admin/node_modules/next/dist/bin/next'), 'dev', '-p', String(PORT_PLATFORM), '-H', '127.0.0.1'],
      { cwd: path.join(root, 'apps/platform-admin'), env: cleanEnv(webSharedEnv), stdio: 'pipe' },
    );
    childProcs.push(platProc);

    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_PLATFORM}/login`)).ok, 'platform-admin Next dev', 240);
    // Pre-compile Next.js routes before Playwright clicks so router.push never hits cold-compile timeouts
    await Promise.all([
      fetch(`http://127.0.0.1:${PORT_PLATFORM}/dashboard`).catch(() => {}),
      fetch(`http://127.0.0.1:${PORT_PLATFORM}/tenants/${tId}`).catch(() => {}),
    ]);

    const browser = await chromium.launch({ channel: 'msedge', headless: true });
    try {
      // Flow A: Super Admin login with real MFA AAL2 -> authorize 99Food Financial connection on sandbox
      const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const adminPage = await adminCtx.newPage();
      adminPage.on('response', async (r) => {
        if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) {
          const txt = await r.text().catch(() => '');
          console.error(`[AdminPage HTTP ${r.status()}] ${r.url()} -> ${txt.slice(0, 300)}`);
        }
      });
      await adminPage.goto(`http://127.0.0.1:${PORT_PLATFORM}/login`, { timeout: 120000 });
      await adminPage.locator('#platform-email').fill(platUser.email);
      await adminPage.locator('#platform-password').fill(platUser.password);
      await adminPage.getByRole('button', { name: 'Entrar no Control Plane' }).click();
      try {
        await adminPage.locator('#mfa-code').waitFor({ state: 'visible', timeout: 45000 });
      } catch (err) {
        const alertText = await adminPage.locator('[role="alert"]').allInnerTexts().catch(() => []);
        throw new Error(`MFA prompt missing (url=${adminPage.url()}, alerts=${JSON.stringify(alertText)}): ${err.message}`);
      }
      await adminPage.locator('#mfa-code').fill(generateTotp(totpSecret));
      await adminPage.getByRole('button', { name: 'Verificar MFA e Acessar' }).click();
      try {
        await adminPage.waitForURL('**/dashboard', { timeout: 120000, waitUntil: 'commit' });
      } catch (err) {
        const alertText = await adminPage.locator('[role="alert"]').allInnerTexts().catch(() => []);
        throw new Error(`Platform dashboard timeout (url=${adminPage.url()}, alerts=${JSON.stringify(alertText)}): ${err.message}`);
      }

      await adminPage.goto(`http://127.0.0.1:${PORT_PLATFORM}/tenants/${tId}`, { timeout: 120000 });
      await adminPage.getByRole('button', { name: 'Autorizar Financial API' }).waitFor({ state: 'visible', timeout: 120000 });
      await assertNoHorizontalOverflow(adminPage, 'platform-admin tenant detail');

      await adminPage.getByRole('button', { name: 'Autorizar Financial API' }).click();
      await adminPage.locator('#f99-auth-evidence').fill('CHAMADO-E2E-REAL-01');
      await adminPage.locator('#f99-auth-shopid').fill('5001001');
      await adminPage.locator('#f99-auth-reason').fill('Homologação real sandbox E2E com AAL2 e Postgres');
      await adminPage.getByRole('button', { name: 'Confirmar Autorização' }).click();
      await adminPage.getByText('Autorizada (Control Plane)').waitFor({ state: 'visible', timeout: 25000 });
      await adminPage.getByText('app e2e-app-1').waitFor({ state: 'visible', timeout: 15000 });
      await adminCtx.close();

      // Stop platform-admin Next dev before starting merchant-web Next dev so webpack builds never compete for CPU
      try {
        platProc.kill('SIGTERM');
      } catch {}

      // Verify PostgreSQL state immediately after Super Admin UI authorization
      const authDbCheck = sqlScalar(
        dbName,
        `SELECT financial_api_authorized::text || '|' || COALESCE(financial_authorized_environment,'') || '|' || COALESCE(financial_authorized_app_id,'')
           FROM public.integration_connections WHERE id = '${cId}';`,
      );
      if (authDbCheck !== 'true|sandbox|e2e-app-1') {
        throw new Error(`Unexpected DB auth state after UI authorization: ${authDbCheck}`);
      }

      const merchProc = spawn(
        process.execPath,
        [path.join(root, 'apps/merchant-web/node_modules/next/dist/bin/next'), 'dev', '-p', String(PORT_MERCHANT)],
        { cwd: path.join(root, 'apps/merchant-web'), env: cleanEnv(webSharedEnv), stdio: 'pipe' },
      );
      childProcs.push(merchProc);
      await waitReady(async () => (await fetch(`http://localhost:${PORT_MERCHANT}/login`)).ok, 'merchant-web Next dev', 240);
      await Promise.all([
        fetch(`http://localhost:${PORT_MERCHANT}/api/assistance/session`).catch(() => {}),
        fetch(`http://localhost:${PORT_MERCHANT}/api/assistance/context`).catch(() => {}),
        fetch(`http://localhost:${PORT_MERCHANT}/api/assistance/edit-context`).catch(() => {}),
        fetch(`http://localhost:${PORT_MERCHANT}/dashboard`).catch(() => {}),
        fetch(`http://localhost:${PORT_MERCHANT}/finance/reconciliation`).catch(() => {}),
      ]);

      // Flow B: Merchant Owner login -> /finance/reconciliation -> enable pref -> inline manual sync -> KPIs + comparison + bank account + manual confirmation
      const merchCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const merchPage = await merchCtx.newPage();
      merchPage.on('pageerror', (err) => {
        console.error(`[MerchPage pageerror] ${err.message}`);
      });
      merchPage.on('requestfailed', (req) => {
        console.error(`[MerchPage requestfailed] ${req.method()} ${req.url()} -> ${req.failure()?.errorText}`);
      });
      merchPage.on('console', (msg) => {
        if (msg.type() === 'error') console.error(`[MerchPage console.error] ${msg.text()}`);
      });
      merchPage.on('response', async (r) => {
        if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) {
          const txt = await r.text().catch(() => '');
          console.error(`[MerchPage HTTP ${r.status()}] ${r.url()} -> ${txt.slice(0, 300)}`);
        }
      });
      await merchPage.goto(`http://localhost:${PORT_MERCHANT}/login`, { timeout: 120000 });
      await merchPage.locator('form[data-hydrated="true"]').waitFor({ state: 'visible', timeout: 45000 });
      await merchPage.locator('#email').fill(merchUser.email);
      await merchPage.locator('#password').fill(merchUser.password);
      await merchPage.locator('button[type="submit"]').click();
      try {
        await merchPage.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 120000, waitUntil: 'commit' });
      } catch (err) {
        const cookies = await merchCtx.cookies();
        const errUi = await merchPage.locator('.text-destructive').allInnerTexts().catch(() => []);
        throw new Error(`Merchant login did not leave /login (url=${merchPage.url()}, cookies=${JSON.stringify(cookies.map((c) => c.name))}, errUi=${JSON.stringify(errUi)}): ${err.message}`);
      }

      await merchPage.goto(`http://localhost:${PORT_MERCHANT}/finance/reconciliation`, { timeout: 120000 });
      const panel = merchPage.getByTestId('food99-financial-panel');
      await panel.waitFor({ state: 'visible', timeout: 120000 });

      // Enable merchant financial API toggle & wait until preference PUT + status refresh complete
      const toggleBtn = merchPage.getByTestId('food99-toggle-pref-btn');
      await toggleBtn.waitFor({ state: 'visible', timeout: 30000 });
      await merchPage.waitForFunction(
        () => {
          const btn = document.querySelector('[data-testid="food99-toggle-pref-btn"]');
          return Boolean(btn && !btn.hasAttribute('disabled'));
        },
        null,
        { timeout: 30000 },
      );
      await Promise.all([
        merchPage.waitForResponse((r) => r.url().includes('/financial-preference') && r.request().method() === 'PUT', { timeout: 30000 }),
        toggleBtn.click(),
      ]);
      try {
        await merchPage.waitForFunction(
          () => {
            const btn = document.querySelector('[data-testid="food99-manual-sync-btn"]');
            return Boolean(btn && !btn.hasAttribute('disabled'));
          },
          null,
          { timeout: 30000 },
        );
      } catch (err) {
        const pTxt = await panel.innerText().catch(() => '');
        throw new Error(`Sync button remained disabled: ${err.message}\nPANEL:\n${pTxt.slice(0, 1200)}`);
      }

      // Run manual sync (executes inline against loopback mock 99Food -> writes to PostgreSQL)
      const [syncResp] = await Promise.all([
        merchPage.waitForResponse((r) => r.url().includes('/marketplaces/99food/sync') && r.request().method() === 'POST', { timeout: 60000 }),
        merchPage.getByTestId('food99-manual-sync-btn').click(),
      ]);
      const syncJson = await syncResp.json().catch(() => null);
      if (!syncResp.ok() || syncJson?.status !== 'completed') {
        const dbRun = sqlScalar(dbName, `SELECT status || '|' || COALESCE(last_error_code,'') || '|' || COALESCE(last_error_message,'') FROM public.marketplace_financial_sync_runs ORDER BY created_at DESC LIMIT 1;`);
        throw new Error(`Manual sync did not complete cleanly: http=${syncResp.status()} body=${JSON.stringify(syncJson)} dbRun=${dbRun} simRequests=${JSON.stringify(simRequests)}`);
      }
      try {
        await merchPage.getByTestId('food99-settlement-row-880011223344556677').waitFor({ state: 'visible', timeout: 45000 });
      } catch (err) {
        const pTxt = await panel.innerText().catch(() => '');
        const dbRows = sqlScalar(dbName, `SELECT (SELECT count(*) FROM public.marketplace_financial_settlements)::text || '|' || (SELECT count(*) FROM public.marketplace_financial_bill_entries)::text;`);
        throw new Error(`Settlement row missing (dbRows=${dbRows}): ${err.message}\nPANEL:\n${pTxt.slice(0, 1200)}`);
      }
      await merchPage.getByTestId('food99-bill-row-99001122334455667788').waitFor({ state: 'visible', timeout: 15000 });
      await merchPage.getByTestId('food99-bill-row-99009988776655443322').waitFor({ state: 'visible', timeout: 15000 });

      const grossText = await merchPage.getByTestId('food99-kpi-gross').innerText();
      const procText = await merchPage.getByTestId('food99-kpi-processed').innerText();
      if (!grossText.includes('130,00') || !procText.includes('110,00')) {
        throw new Error(`Unexpected real synced KPIs: gross=${grossText}, processed=${procText}`);
      }

      // Check settlement composition detail
      await merchPage.getByTestId('food99-detail-btn-880011223344556677').click();
      const detailBox = merchPage.getByTestId('food99-settlement-detail');
      await detailBox.waitFor({ state: 'visible', timeout: 10000 });
      const detailTxt = await detailBox.innerText();
      if (!detailTxt.includes('770011223344556677') || !detailTxt.includes('99001122334455667788')) {
        throw new Error(`Settlement composition missing expected items: ${detailTxt}`);
      }

      // Check real API x XLSX comparison tab
      await merchPage.getByTestId('food99-tab-comparison').click();
      const cmpSection = merchPage.getByTestId('food99-comparison-section');
      await cmpSection.waitFor({ state: 'visible', timeout: 10000 });
      const cmpTxt = await cmpSection.innerText();
      if (!cmpTxt.includes('99001122334455667788') || !cmpTxt.includes('Divergência de valor')) {
        throw new Error(`API vs XLSX comparison missing expected divergence: ${cmpTxt}`);
      }
      await assertNoHorizontalOverflow(merchPage, 'merchant food99 comparison');
      await merchPage.getByTestId('food99-tab-overview').click();

      // Create bank account & submit manual declared bank confirmation
      await merchPage.getByTestId('food99-confirm-bank-btn-880011223344556677').click();
      await merchPage.getByRole('button', { name: '+ Nova conta' }).click();
      await merchPage.locator('#f99-bank-name').fill('Itaú E2E Real');
      await merchPage.locator('#f99-bank-code').fill('341');
      await merchPage.locator('#f99-bank-mask').fill('****4321');
      await merchPage.getByRole('button', { name: 'Salvar Conta' }).click();
      await merchPage.locator('#f99-conf-account').selectOption({ index: 1 });
      await merchPage.locator('#f99-conf-ref').fill('OFX-REAL-E2E-001');
      await merchPage.getByRole('button', { name: 'Confirmar Recebimento' }).click();
      await merchPage.getByTestId('food99-kpi-bank').waitFor({ state: 'visible' });
      await merchPage.waitForFunction(
        () => (document.querySelector('[data-testid="food99-kpi-bank"]')?.textContent || '').includes('110,00'),
        null,
        { timeout: 15000 },
      );

      await assertNoHorizontalOverflow(merchPage, 'merchant food99 overview');
      await merchCtx.close();

      // Verify PostgreSQL final durable state
      const dbSummary = sqlScalar(
        dbName,
        `SELECT (SELECT count(*) FROM public.marketplace_financial_bill_entries WHERE tenant_id='${tId}')
             || '|' || (SELECT count(*) FROM public.marketplace_financial_settlements WHERE tenant_id='${tId}')
             || '|' || (SELECT status FROM public.marketplace_financial_sync_runs WHERE connection_id='${cId}' ORDER BY created_at DESC LIMIT 1)
             || '|' || (SELECT COALESCE(confirmed_amount_cents::text,'') FROM public.marketplace_financial_settlement_confirmations WHERE tenant_id='${tId}' LIMIT 1)
             || '|' || (SELECT count(*) FROM public.marketplace_financial_settlement_confirmation_audits WHERE tenant_id='${tId}');`,
      );
      if (dbSummary !== '2|1|completed|11000|1') {
        throw new Error(`Unexpected DB state after real UI E2E: ${dbSummary}`);
      }
      if (!simRequests.some((r) => r.url.endsWith('/v3/finance/finance/getShopBillDetail')) || !simRequests.some((r) => r.url.endsWith('/v3/finance/finance/getShopBillWeek'))) {
        throw new Error(`Simulated 99Food server did not receive expected requests: ${JSON.stringify(simRequests)}`);
      }

      console.log('MVP10_5_REAL_API_E2E_PASS');
    } finally {
      await browser.close().catch(() => {});
    }
  } finally {
    for (const p of childProcs) {
      try {
        p.kill('SIGTERM');
      } catch {}
    }
    if (supaProxy) supaProxy.close();
    if (sim99Server) sim99Server.close();
    for (const c of createdContainers.reverse()) {
      try {
        docker('rm', '-f', c);
      } catch {}
    }
    if (networkCreated) {
      try {
        docker('network', 'rm', network);
      } catch {}
    }
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {}
  }
})();

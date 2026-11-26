// Targeted real NestJS API + PostgREST + PostgreSQL 17.11 + Simulated Mercado Pago OAuth test (H1)
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const suffix = crypto.randomBytes(3).toString('hex');
const network = `saas-oauth-net-${suffix}`;
const pgName = `saas-oauth-pg-${suffix}`;
const pgrstName = `saas-oauth-pgrst-${suffix}`;

const PORT_PGRST = 3241;
const PORT_SIM_MP = 3242;
const PORT_PROXY = 3243;
const PORT_API = 3244;

const JWT_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TENANT_1 = '11111111-1111-4111-8111-111111111111';
const TENANT_SUSP = '22222222-2222-4222-8222-222222222222';
const STORE_1 = '11111111-aaaa-4111-8111-000000000001';
const STORE_2 = '11111111-aaaa-4111-8111-000000000002';
const OWNER_ID = '33333333-3333-4333-8333-000000000001';
const MANAGER_ID = '33333333-3333-4333-8333-000000000002';
const SUSP_OWNER_ID = '33333333-3333-4333-8333-000000000003';

function signJwt(payload) {
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const h = b64({ alg: 'HS256', typ: 'JWT' });
  const p = b64({ iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600, ...payload });
  const s = crypto.createHmac('sha256', JWT_SECRET).update(`${h}.${p}`).digest('base64url');
  return `${h}.${p}.${s}`;
}

function docker(...args) {
  return execFileSync('docker', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
}

function psql(db, input) {
  return execFileSync(
    'docker',
    ['exec', '-i', pgName, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', db],
    { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024 },
  ).trim();
}

function sqlScalar(db, query) {
  return execFileSync(
    'docker',
    ['exec', '-i', pgName, 'psql', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', db],
    { encoding: 'utf8', input: query },
  ).trim();
}

async function waitReady(fn, label) {
  for (let i = 0; i < 60; i++) {
    try {
      if (await fn()) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Timeout waiting for ${label}`);
}

(async () => {
  const containers = [];
  const procs = [];
  let netCreated = false;
  let simServer;
  let proxyServer;

  const mpHook = { onTokenRequest: null };

  try {
    docker('network', 'create', network);
    netCreated = true;
    docker(
      'run', '-d', '--name', pgName, '--network', network, '--memory', '1g',
      '--tmpfs', '/var/lib/postgresql/data:rw,size=768m',
      '-e', 'POSTGRES_PASSWORD=disposable-oauth-test',
      'supabase/postgres:17.11.0.011',
    );
    containers.push(pgName);

    await waitReady(
      () => docker('exec', pgName, 'pg_isready', '-h', '127.0.0.1', '-U', 'supabase_admin').includes('accepting connections'),
      'PostgreSQL 17.11',
    );

    docker('exec', pgName, 'createdb', '-U', 'supabase_admin', 'oauth_test');
    psql('oauth_test', docker('exec', pgName, 'pg_dump', '-s', '-U', 'supabase_admin', '-n', 'auth', 'postgres'));
    psql(
      'oauth_test',
      'CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE SCHEMA extensions; CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);',
    );

    const migFiles = fs.readdirSync(path.join(root, 'supabase/migrations')).filter((x) => x.endsWith('.sql')).sort();
    assert.equal(migFiles.length, 48, `Expected 48 migrations, got ${migFiles.length}`);
    const batched = migFiles
      .map((f) => `${fs.readFileSync(path.join(root, 'supabase/migrations', f), 'utf8').replace(/^\uFEFF/, '')}\nINSERT INTO supabase_migrations.schema_migrations(version) VALUES('${f.slice(0, f.indexOf('_'))}');`)
      .join('\n');
    psql('oauth_test', batched);
    psql(
      'oauth_test',
      `GRANT USAGE ON SCHEMA public TO service_role, authenticated, anon;
       GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
       GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
       GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;`,
    );

    // Verify Migration #48 RLS and RPC grants
    const mig48Check = sqlScalar(
      'oauth_test',
      `SELECT (SELECT relrowsecurity FROM pg_class WHERE oid='public.payment_oauth_attempts'::regclass)::text || '|' ||
              has_table_privilege('anon','public.payment_oauth_attempts','SELECT')::text || '|' ||
              has_table_privilege('authenticated','public.payment_oauth_attempts','SELECT')::text || '|' ||
              has_function_privilege('anon','public.start_mercado_pago_oauth_attempt(uuid,uuid,uuid,text,text,text,text,text,timestamptz)','EXECUTE')::text || '|' ||
              has_function_privilege('authenticated','public.fail_mercado_pago_oauth_attempt(uuid,text,text,text)','EXECUTE')::text || '|' ||
              has_function_privilege('anon','public.expire_mercado_pago_oauth_attempt(uuid)','EXECUTE')::text || '|' ||
              has_function_privilege('authenticated','public.complete_mercado_pago_oauth_attempt(uuid,text,boolean,text,text,text,text,timestamptz,timestamptz,text[])','EXECUTE')::text;`,
    );
    assert.equal(mig48Check, 'true|false|false|false|false|false|false', `Unexpected migration #48 security check: ${mig48Check}`);

    // Seed tenants, stores, users, memberships (real schema!), plans & subscriptions
    psql(
      'oauth_test',
      `
      INSERT INTO auth.users(id, email) VALUES
        ('${OWNER_ID}', 'owner@t1.local'),
        ('${MANAGER_ID}', 'mgr@t1.local'),
        ('${SUSP_OWNER_ID}', 'owner@t2.local');

      INSERT INTO public.profiles(id, full_name, email) VALUES
        ('${OWNER_ID}', 'Owner T1', 'owner@t1.local'),
        ('${MANAGER_ID}', 'Manager T1', 'mgr@t1.local'),
        ('${SUSP_OWNER_ID}', 'Owner T2', 'owner@t2.local');

      INSERT INTO public.tenants(id, name, slug, status) VALUES
        ('${TENANT_1}', 'Tenant Ativo', 'tenant-ativo', 'active'),
        ('${TENANT_SUSP}', 'Tenant Suspenso', 'tenant-suspenso', 'suspended');

      INSERT INTO public.stores(id, tenant_id, name, slug, status) VALUES
        ('${STORE_1}', '${TENANT_1}', 'Loja 1', 'loja-1', 'active'),
        ('${STORE_2}', '${TENANT_1}', 'Loja 2', 'loja-2', 'active');

      INSERT INTO public.tenant_memberships(tenant_id, user_id, role_id, status)
      SELECT '${TENANT_1}'::uuid, '${OWNER_ID}'::uuid, id, 'active' FROM public.roles WHERE code = 'owner'
      UNION ALL
      SELECT '${TENANT_1}'::uuid, '${MANAGER_ID}'::uuid, id, 'active' FROM public.roles WHERE code = 'manager'
      UNION ALL
      SELECT '${TENANT_SUSP}'::uuid, '${SUSP_OWNER_ID}'::uuid, id, 'active' FROM public.roles WHERE code = 'owner';

      -- Manager only has access to STORE_2 (NOT STORE_1)
      INSERT INTO public.store_memberships(store_id, user_id, role_id, status)
      SELECT '${STORE_2}'::uuid, '${MANAGER_ID}'::uuid, id, 'active' FROM public.roles WHERE code = 'manager';

      INSERT INTO public.subscriptions(tenant_id, plan_id, plan_version_id, status)
      SELECT '${TENANT_1}'::uuid, p.id, pv.id, 'active'
      FROM public.plans p
      JOIN public.plan_versions pv ON pv.plan_id = p.id
      WHERE p.code = 'pro'
      LIMIT 1;
      `,
    );

    docker(
      'run', '-d', '--name', pgrstName, '--network', network,
      '-p', `${PORT_PGRST}:3000`,
      '-e', `PGRST_DB_URI=postgres://supabase_admin:disposable-oauth-test@${pgName}:5432/oauth_test`,
      '-e', 'PGRST_DB_SCHEMAS=public',
      '-e', 'PGRST_DB_ANON_ROLE=anon',
      '-e', `PGRST_JWT_SECRET=${JWT_SECRET}`,
      'postgrest/postgrest:v12.2.3',
    );
    containers.push(pgrstName);
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_PGRST}/`)).ok, 'PostgREST');

    // Simulated Mercado Pago OAuth + /users/me server
    simServer = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks).toString('utf8');
      res.setHeader('content-type', 'application/json');

      if (req.method === 'POST' && req.url === '/oauth/token') {
        if (mpHook.onTokenRequest) {
          await mpHook.onTokenRequest(raw);
        }
        return res.end(
          JSON.stringify({
            access_token: 'APP_USR-e2e-prod-token',
            refresh_token: 'TG-e2e-prod-refresh',
            expires_in: 21600,
            scope: 'read write offline_access',
            user_id: 987654,
            public_key: 'APP_USR-e2e-pub',
            live_mode: true,
          }),
        );
      }

      if (req.method === 'GET' && req.url === '/users/me') {
        return res.end(JSON.stringify({ id: 987654, tags: [] }));
      }

      res.statusCode = 404;
      return res.end(JSON.stringify({ message: 'not found' }));
    });
    await new Promise((resolve) => simServer.listen(PORT_SIM_MP, '127.0.0.1', resolve));

    // Auth + PostgREST proxy
    proxyServer = http.createServer(async (req, res) => {
      if (req.url && req.url.startsWith('/auth/v1/user')) {
        const auth = req.headers.authorization || '';
        const token = auth.replace(/^Bearer\s+/i, '');
        const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ id: payload.sub, email: `${payload.sub}@local` }));
      }
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks);
      const fwdHeaders = { ...req.headers, host: `127.0.0.1:${PORT_PGRST}` };
      delete fwdHeaders['content-length'];
      const rawUrl = req.url || '/';
      const restPath = rawUrl.startsWith('/rest/v1') ? (rawUrl.slice('/rest/v1'.length) || '/') : rawUrl;
      const upstream = await fetch(`http://127.0.0.1:${PORT_PGRST}${restPath}`, {
        method: req.method,
        headers: fwdHeaders,
        body: ['GET', 'HEAD'].includes(req.method || 'GET') ? undefined : body,
      });
      const respBuf = Buffer.from(await upstream.arrayBuffer());
      if (upstream.status >= 400) {
        console.error('[Proxy ERR]', upstream.status, restPath, respBuf.toString('utf8'));
      }
      res.statusCode = upstream.status;
      upstream.headers.forEach((v, k) => {
        if (k.toLowerCase() !== 'transfer-encoding') res.setHeader(k, v);
      });
      return res.end(respBuf);
    });
    await new Promise((resolve) => proxyServer.listen(PORT_PROXY, '127.0.0.1', resolve));

    const serviceJwt = signJwt({ role: 'service_role' });
    const ownerJwt = signJwt({ sub: OWNER_ID, role: 'authenticated', aal: 'aal1' });
    const mgrJwt = signJwt({ sub: MANAGER_ID, role: 'authenticated', aal: 'aal1' });
    const suspJwt = signJwt({ sub: SUSP_OWNER_ID, role: 'authenticated', aal: 'aal1' });

    const apiProc = spawn(process.execPath, ['apps/api/dist/main.js'], {
      cwd: root,
      env: {
        ...process.env,
        PORT: String(PORT_API),
        NODE_ENV: 'test',
        SUPABASE_URL: `http://127.0.0.1:${PORT_PROXY}`,
        SUPABASE_PUBLISHABLE_KEY: signJwt({ role: 'anon' }),
        SUPABASE_SECRET_KEY: serviceJwt,
        SUPABASE_ANON_KEY: signJwt({ role: 'anon' }),
        SUPABASE_SERVICE_ROLE_KEY: serviceJwt,
        PAYMENTS_ENCRYPTION_KEY: JWT_SECRET,
        MERCADO_PAGO_CLIENT_ID: 'mp-client-e2e',
        MERCADO_PAGO_CLIENT_SECRET: 'mp-secret-e2e',
        MERCADO_PAGO_REDIRECT_URI: 'https://pedehub.vercel.app/integrations/mercadopago/callback',
        MERCADO_PAGO_API_BASE_URL: `http://127.0.0.1:${PORT_SIM_MP}`,
        MERCADO_PAGO_AUTH_BASE_URL: 'https://auth.mercadopago.com.br',
        FINANCE_LEDGER_POSTING_ENABLED: 'false',
        ONLINE_PIX_CHECKOUT_ENABLED: 'false',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    procs.push(apiProc);
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_API}/api/health`)).ok, 'NestJS API');

    const callApi = async (urlPath, { method = 'POST', jwt, tenantId, storeId, body }) => {
      const headers = { 'content-type': 'application/json', authorization: `Bearer ${jwt}` };
      if (tenantId) headers['x-tenant-id'] = tenantId;
      if (storeId) headers['x-store-id'] = storeId;
      const r = await fetch(`http://127.0.0.1:${PORT_API}${urlPath}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: r.status, json: await r.json().catch(() => ({})) };
    };

    // 1) Owner starts production OAuth and completes callback WITHOUT environment or x-store-id header
    const s1 = await callApi('/api/payments/online/providers/mercado_pago/oauth/start', {
      jwt: ownerJwt,
      tenantId: TENANT_1,
      storeId: STORE_1,
      body: { environment: 'production' },
    });
    assert.equal(s1.status, 201, `Expected 201 for s1, got ${s1.status}: ${JSON.stringify(s1.json)}`);
    assert.equal(s1.json.environment, 'production');

    const c1 = await callApi('/api/payments/online/providers/mercado_pago/oauth/complete', {
      jwt: ownerJwt,
      body: { code: 'MP-CODE-1', state: s1.json.state },
    });
    assert.equal(c1.status, 201, `Expected 201 for c1, got ${c1.status}: ${JSON.stringify(c1.json)}`);
    assert.equal(c1.json.ok, true);
    assert.equal(c1.json.environment, 'production');
    assert.equal(c1.json.externalAccountId, '987654');

    // Verify PKCE wiped + pix_enabled stays false
    const dbCheck1 = sqlScalar(
      'oauth_test',
      `SELECT (SELECT status || '|' || (code_verifier_enc IS NULL)::text FROM public.payment_oauth_attempts WHERE id='${c1.json.diagnosticId}') || '|' ||
              (SELECT auth_status || '|' || pix_enabled::text FROM public.payment_provider_accounts WHERE tenant_id='${TENANT_1}' AND store_id='${STORE_1}' AND environment='production');`,
    );
    assert.equal(dbCheck1, 'succeeded|true|authorized|false');

    // 2) Replay returns idempotentReplay: true
    const replay = await callApi('/api/payments/online/providers/mercado_pago/oauth/complete', {
      jwt: ownerJwt,
      body: { code: 'MP-CODE-1', state: s1.json.state },
    });
    assert.equal(replay.status, 201);
    assert.equal(replay.json.idempotentReplay, true);

    // 3) Manager WITHOUT access to STORE_1 is blocked (StoreGuard -> 403)
    const mgrDenied = await callApi('/api/payments/online/providers/mercado_pago/oauth/start', {
      jwt: mgrJwt,
      tenantId: TENANT_1,
      storeId: STORE_1,
      body: { environment: 'production' },
    });
    assert.equal(mgrDenied.status, 403);

    // 4) Suspended tenant is blocked (TenantGuard -> 403)
    const suspDenied = await callApi('/api/payments/online/providers/mercado_pago/oauth/start', {
      jwt: suspJwt,
      tenantId: TENANT_SUSP,
      storeId: STORE_1,
      body: { environment: 'production' },
    });
    assert.equal(suspDenied.status, 403);

    // 5) Fencing: start attempt A, then start attempt B while A is in-flight -> A is superseded and cannot overwrite B, and B still succeeds
    const a1 = await callApi('/api/payments/online/providers/mercado_pago/oauth/start', {
      jwt: ownerJwt,
      tenantId: TENANT_1,
      storeId: STORE_1,
      body: { environment: 'production' },
    });
    let b1 = null;
    mpHook.onTokenRequest = async () => {
      b1 = await callApi('/api/payments/online/providers/mercado_pago/oauth/start', {
        jwt: ownerJwt,
        tenantId: TENANT_1,
        storeId: STORE_1,
        body: { environment: 'production' },
      });
      mpHook.onTokenRequest = null;
    };
    const a1Res = await callApi('/api/payments/online/providers/mercado_pago/oauth/complete', {
      jwt: ownerJwt,
      body: { code: 'MP-CODE-OLD', state: a1.json.state },
    });
    assert.equal(a1Res.status, 400);
    assert.equal(a1Res.json.errorCategory, 'superseded');
    assert.ok(b1 && b1.status === 201);
    const b1Res = await callApi('/api/payments/online/providers/mercado_pago/oauth/complete', {
      jwt: ownerJwt,
      body: { code: 'MP-CODE-NEW', state: b1.json.state },
    });
    assert.equal(b1Res.status, 201);
    assert.equal(b1Res.json.ok, true);

    // 5b) Late fail_mercado_pago_oauth_attempt on succeeded attempt cannot overwrite terminal state
    const lateFailRes = sqlScalar(
      'oauth_test',
      `SELECT public.fail_mercado_pago_oauth_attempt('${b1Res.json.diagnosticId}'::uuid, 'token_exchange', 'late_err', 'late')::text;`,
    );
    assert.equal(JSON.parse(lateFailRes).updated, false);
    assert.equal(JSON.parse(lateFailRes).status, 'succeeded');

    // 6) Revocation during processing: revoke account while OAuth exchange is in-flight -> must fail with 'revoked' and keep account revoked
    const a2 = await callApi('/api/payments/online/providers/mercado_pago/oauth/start', {
      jwt: ownerJwt,
      tenantId: TENANT_1,
      storeId: STORE_1,
      body: { environment: 'production' },
    });
    mpHook.onTokenRequest = async () => {
      await callApi('/api/payments/online/providers/mercado_pago/revoke', {
        jwt: ownerJwt,
        tenantId: TENANT_1,
        storeId: STORE_1,
        body: { environment: 'production' },
      });
      mpHook.onTokenRequest = null;
    };
    const a2Res = await callApi('/api/payments/online/providers/mercado_pago/oauth/complete', {
      jwt: ownerJwt,
      body: { code: 'MP-CODE-REV', state: a2.json.state },
    });
    assert.equal(a2Res.status, 403);
    assert.equal(a2Res.json.errorCategory, 'revoked');
    const postRevStatus = sqlScalar(
      'oauth_test',
      `SELECT auth_status FROM public.payment_provider_accounts WHERE tenant_id='${TENANT_1}' AND store_id='${STORE_1}' AND environment='production';`,
    );
    assert.equal(postRevStatus, 'revoked');

    console.log('MVP13B_OAUTH_REAL_API_TEST_PASS');
  } finally {
    for (const p of procs) {
      try { p.kill('SIGTERM'); } catch {}
    }
    if (simServer) try { simServer.close(); } catch {}
    if (proxyServer) try { proxyServer.close(); } catch {}
    for (const c of containers) {
      try { docker('rm', '-f', c); } catch {}
    }
    if (netCreated) {
      try { docker('network', 'rm', network); } catch {}
    }
  }
})();

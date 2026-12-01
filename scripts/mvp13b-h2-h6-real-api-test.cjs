// Targeted real NestJS API + PostgREST + PostgreSQL 17.11 + Simulated Mercado Pago H2-H6 readiness test
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const suffix = crypto.randomBytes(3).toString('hex');
const network = `saas-h2h6-net-${suffix}`;
const pgName = `saas-h2h6-pg-${suffix}`;
const pgrstName = `saas-h2h6-pgrst-${suffix}`;

const PORT_PGRST = 3251;
const PORT_SIM_MP = 3252;
const PORT_PROXY = 3253;
const PORT_API = 3254;

const JWT_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const WEBHOOK_SECRET = 'mp-webhook-secret-h2h6-test';
const KIGULA_TENANT = 'bcef8278-6f97-4771-9aca-eca443e956c7';
const KIGULA_STORE = '0fb3ab67-2203-46b8-96d6-4b066506bfcc';
const OTHER_TENANT = '22222222-2222-4222-8222-222222222222';
const OTHER_STORE = '22222222-aaaa-4222-8222-000000000002';

const KIGULA_OWNER_ID = '33333333-3333-4333-8333-000000000001';
const OTHER_OWNER_ID = '33333333-3333-4333-8333-000000000002';

const KIGULA_ORDER_1 = '44444444-4444-4444-8444-000000000001';
const KIGULA_ORDER_2 = '44444444-4444-4444-8444-000000000002';
const OTHER_ORDER_1 = '44444444-4444-4444-8444-000000000003';

function signJwt(payload) {
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const h = b64({ alg: 'HS256', typ: 'JWT' });
  const p = b64({ iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600, ...payload });
  const s = crypto.createHmac('sha256', JWT_SECRET).update(`${h}.${p}`).digest('base64url');
  return `${h}.${p}.${s}`;
}

function signMpWebhook(dataId, requestId, ts) {
  const manifest = `id:${dataId};request-id:${requestId};ts:${ts};`;
  const v1 = crypto.createHmac('sha256', WEBHOOK_SECRET).update(manifest).digest('hex');
  return `ts=${ts},v1=${v1}`;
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

  let mpPaymentCreateCount = 0;
  let mpRefundCount = 0;
  const mpRefundsList = [];
  let mpPaymentStatus = 'pending';
  let lastExternalRef = KIGULA_ORDER_1;

  try {
    docker('network', 'create', network);
    netCreated = true;
    docker(
      'run', '-d', '--name', pgName, '--network', network, '--memory', '1g',
      '--tmpfs', '/var/lib/postgresql/data:rw,size=768m',
      '-e', 'POSTGRES_PASSWORD=disposable-h2h6-test',
      'supabase/postgres:17.11.0.011',
    );
    containers.push(pgName);

    await waitReady(
      () => docker('exec', pgName, 'pg_isready', '-h', '127.0.0.1', '-U', 'supabase_admin').includes('accepting connections'),
      'PostgreSQL 17.11',
    );

    docker('exec', pgName, 'createdb', '-U', 'supabase_admin', 'h2h6_test');
    psql('h2h6_test', docker('exec', pgName, 'pg_dump', '-s', '-U', 'supabase_admin', '-n', 'auth', 'postgres'));
    psql(
      'h2h6_test',
      'CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE SCHEMA extensions; CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);',
    );

    const migFiles = fs.readdirSync(path.join(root, 'supabase/migrations')).filter((x) => x.endsWith('.sql')).sort();
    assert.ok(migFiles.length >= 51, `Expected at least 51 migrations, got ${migFiles.length}`);
    const batched = migFiles
      .map((f) => `${fs.readFileSync(path.join(root, 'supabase/migrations', f), 'utf8').replace(/^\uFEFF/, '')}\nINSERT INTO supabase_migrations.schema_migrations(version) VALUES('${f.slice(0, f.indexOf('_'))}');`)
      .join('\n');
    psql('h2h6_test', batched);
    psql(
      'h2h6_test',
      `GRANT USAGE ON SCHEMA public TO service_role, authenticated, anon;
       GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
       GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
       GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;`,
    );

    // Seed Kigula + Other tenant, stores, users, plans, subscriptions, orders, and pending sandbox account on Kigula
    psql(
      'h2h6_test',
      `
      INSERT INTO auth.users(id, email) VALUES
        ('${KIGULA_OWNER_ID}', 'owner@kigula.local'),
        ('${OTHER_OWNER_ID}', 'owner@other.local');

      INSERT INTO public.profiles(id, full_name, email) VALUES
        ('${KIGULA_OWNER_ID}', 'Owner Kigula', 'owner@kigula.local'),
        ('${OTHER_OWNER_ID}', 'Owner Other', 'owner@other.local');

      INSERT INTO public.tenants(id, name, slug, status) VALUES
        ('${KIGULA_TENANT}', 'Kigula Delivery', 'kigula', 'active'),
        ('${OTHER_TENANT}', 'Outra Empresa', 'outra-empresa', 'active');

      INSERT INTO public.stores(id, tenant_id, name, slug, status) VALUES
        ('${KIGULA_STORE}', '${KIGULA_TENANT}', 'Kigula Matriz', 'matriz', 'active'),
        ('${OTHER_STORE}', '${OTHER_TENANT}', 'Outra Loja', 'loja-2', 'active');

      INSERT INTO public.tenant_memberships(tenant_id, user_id, role_id, status)
      SELECT '${KIGULA_TENANT}'::uuid, '${KIGULA_OWNER_ID}'::uuid, id, 'active' FROM public.roles WHERE code = 'owner'
      UNION ALL
      SELECT '${OTHER_TENANT}'::uuid, '${OTHER_OWNER_ID}'::uuid, id, 'active' FROM public.roles WHERE code = 'owner';

      INSERT INTO public.subscriptions(tenant_id, plan_id, plan_version_id, status)
      SELECT '${KIGULA_TENANT}'::uuid, p.id, pv.id, 'active'
      FROM public.plans p
      JOIN public.plan_versions pv ON pv.plan_id = p.id
      WHERE p.code = 'pro'
      LIMIT 1;

      INSERT INTO public.subscriptions(tenant_id, plan_id, plan_version_id, status)
      SELECT '${OTHER_TENANT}'::uuid, p.id, pv.id, 'active'
      FROM public.plans p
      JOIN public.plan_versions pv ON pv.plan_id = p.id
      WHERE p.code = 'pro'
      LIMIT 1;

      -- Kigula has a pending sandbox account alongside production
      INSERT INTO public.payment_provider_accounts(
        tenant_id, store_id, provider_code, environment, auth_status, verified_live_mode
      ) VALUES (
        '${KIGULA_TENANT}', '${KIGULA_STORE}', 'mercado_pago', 'sandbox', 'pending', false
      );

      INSERT INTO public.customers(id, tenant_id, name, phone) VALUES
        ('55555555-5555-4555-8555-000000000001', '${KIGULA_TENANT}', 'Cliente Kigula', '11999990001'),
        ('55555555-5555-4555-8555-000000000002', '${OTHER_TENANT}', 'Cliente Outro', '11999990003');

      INSERT INTO public.orders(
        id, tenant_id, store_id, customer_id, order_number, idempotency_key, request_hash,
        fulfillment_type, operational_status, payment_method, payment_status,
        subtotal_cents, delivery_fee_cents, discount_cents, total_cents,
        customer_name, customer_phone
      ) VALUES
        ('${KIGULA_ORDER_1}', '${KIGULA_TENANT}', '${KIGULA_STORE}', '55555555-5555-4555-8555-000000000001', 1001, '66666666-6666-4666-8666-000000000001', repeat('a', 64), 'pickup', 'pending', 'pix', 'pending', 5000, 0, 0, 5000, 'Cliente Kigula', '11999990001'),
        ('${KIGULA_ORDER_2}', '${KIGULA_TENANT}', '${KIGULA_STORE}', '55555555-5555-4555-8555-000000000001', 1002, '66666666-6666-4666-8666-000000000002', repeat('b', 64), 'pickup', 'pending', 'pix', 'pending', 4000, 0, 0, 4000, 'Cliente Kigula 2', '11999990002'),
        ('${OTHER_ORDER_1}', '${OTHER_TENANT}', '${OTHER_STORE}', '55555555-5555-4555-8555-000000000002', 2001, '66666666-6666-4666-8666-000000000003', repeat('c', 64), 'pickup', 'pending', 'pix', 'pending', 5000, 0, 0, 5000, 'Cliente Outro', '11999990003');
      `,
    );

    docker(
      'run', '-d', '--name', pgrstName, '--network', network,
      '-p', `${PORT_PGRST}:3000`,
      '-e', `PGRST_DB_URI=postgres://supabase_admin:disposable-h2h6-test@${pgName}:5432/h2h6_test`,
      '-e', 'PGRST_DB_SCHEMAS=public',
      '-e', 'PGRST_DB_ANON_ROLE=anon',
      '-e', `PGRST_JWT_SECRET=${JWT_SECRET}`,
      'postgrest/postgrest:v12.2.3',
    );
    containers.push(pgrstName);
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_PGRST}/`)).ok, 'PostgREST');

    simServer = http.createServer(async (req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks).toString('utf8');
      res.setHeader('content-type', 'application/json');

      if (req.method === 'POST' && reqPath === '/oauth/token') {
        const otherSeller = new URLSearchParams(raw).get('code') === 'MP-OTHER-PROD';
        return res.end(
          JSON.stringify({
            access_token: otherSeller ? 'APP_USR-h2h6-other-token' : 'APP_USR-h2h6-prod-token',
            refresh_token: otherSeller ? 'TG-h2h6-other-refresh' : 'TG-h2h6-prod-refresh',
            expires_in: 21600,
            scope: 'read write offline_access',
            user_id: otherSeller ? 777002 : 777001,
            public_key: 'APP_USR-h2h6-pub',
            live_mode: true,
          }),
        );
      }

      if (req.method === 'GET' && reqPath === '/users/me') {
        const otherSeller = req.headers.authorization === 'Bearer APP_USR-h2h6-other-token';
        return res.end(JSON.stringify({ id: otherSeller ? 777002 : 777001, tags: [] }));
      }

      if (req.method === 'POST' && reqPath === '/v1/payments') {
        mpPaymentCreateCount++;
        const parsed = JSON.parse(raw || '{}');
        const expiresAt = Date.parse(parsed.date_of_expiration);
        if (parsed.payer?.email !== 'cliente@kigula.com.br' || !(expiresAt > Date.now() + 30 * 60_000)) {
          res.statusCode = 400;
          return res.end(JSON.stringify({ message: 'Invalid Pix payer or expiration' }));
        }
        lastExternalRef = parsed.external_reference || KIGULA_ORDER_1;
        res.statusCode = 201;
        return res.end(
          JSON.stringify({
            id: 900001,
            status: 'pending',
            status_detail: 'pending_waiting_transfer',
            transaction_amount: parsed.transaction_amount ?? 50,
            currency_id: 'BRL',
            payment_method_id: 'pix',
            external_reference: lastExternalRef,
            collector_id: 777001,
            live_mode: true,
            date_of_expiration: parsed.date_of_expiration,
            point_of_interaction: {
              transaction_data: {
                qr_code: '00020126580014br.gov.bcb.pix0136h2h6-test',
                qr_code_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
                ticket_url: 'https://www.mercadopago.com.br/payments/900001/ticket',
              },
            },
          }),
        );
      }

      if (req.method === 'GET' && reqPath === '/v1/payments/900001') {
        return res.end(
          JSON.stringify({
            id: 900001,
            status: mpPaymentStatus,
            status_detail: mpPaymentStatus === 'approved' ? 'accredited' : 'pending_waiting_transfer',
            transaction_amount: 50,
            currency_id: 'BRL',
            payment_method_id: 'pix',
            external_reference: lastExternalRef,
            collector_id: 777001,
            live_mode: true,
            date_approved: mpPaymentStatus === 'approved' ? new Date().toISOString() : null,
            transaction_details: mpPaymentStatus === 'approved' ? { net_received_amount: 49.5 } : undefined,
            fee_details: mpPaymentStatus === 'approved'
              ? [{ type: 'mercadopago_fee', amount: 0.5, fee_payer: 'collector' }]
              : [],
          }),
        );
      }

      if (req.method === 'GET' && reqPath === '/v1/payments/900001/refunds') {
        return res.end(JSON.stringify(mpRefundsList));
      }

      if (req.method === 'POST' && reqPath === '/v1/payments/900001/refunds') {
        mpRefundCount++;
        const parsed = JSON.parse(raw || '{}');
        const refundObj = {
          id: 880000 + mpRefundCount,
          payment_id: 900001,
          amount: parsed.amount ?? 50,
          status: 'approved',
          date_created: new Date().toISOString(),
        };
        mpRefundsList.push(refundObj);
        res.statusCode = 201;
        return res.end(JSON.stringify(refundObj));
      }

      res.statusCode = 404;
      return res.end(JSON.stringify({ message: 'not found' }));
    });
    await new Promise((resolve) => simServer.listen(PORT_SIM_MP, '127.0.0.1', resolve));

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
    const kigulaOwnerJwt = signJwt({ sub: KIGULA_OWNER_ID, role: 'authenticated', aal: 'aal1' });
    const otherOwnerJwt = signJwt({ sub: OTHER_OWNER_ID, role: 'authenticated', aal: 'aal1' });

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
        MERCADO_PAGO_CLIENT_ID: 'mp-client-h2h6',
        MERCADO_PAGO_CLIENT_SECRET: 'mp-secret-h2h6',
        MERCADO_PAGO_REDIRECT_URI: 'https://pedehub.vercel.app/integrations/mercadopago/callback',
        MERCADO_PAGO_WEBHOOK_SECRET: WEBHOOK_SECRET,
        MERCADO_PAGO_API_BASE_URL: `http://127.0.0.1:${PORT_SIM_MP}`,
        MERCADO_PAGO_AUTH_BASE_URL: 'https://auth.mercadopago.com.br',
        FINANCE_LEDGER_POSTING_ENABLED: 'false',
        ONLINE_PIX_CHECKOUT_ENABLED: 'true',
        ONLINE_PIX_ENVIRONMENT: 'production',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    procs.push(apiProc);
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_API}/api/health`)).ok, 'NestJS API');

    const callApi = async (urlPath, { method = 'POST', jwt, tenantId, storeId, body, headers: extraHeaders } = {}) => {
      const headers = { 'content-type': 'application/json', ...(extraHeaders || {}) };
      if (jwt) headers.authorization = `Bearer ${jwt}`;
      if (tenantId) headers['x-tenant-id'] = tenantId;
      if (storeId) headers['x-store-id'] = storeId;
      const r = await fetch(`http://127.0.0.1:${PORT_API}${urlPath}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: r.status, json: await r.json().catch(() => ({})) };
    };

    // 1) Kigula completes production OAuth (coexisting with pending sandbox account)
    const oauthStart = await callApi('/api/payments/online/providers/mercado_pago/oauth/start', {
      jwt: kigulaOwnerJwt,
      tenantId: KIGULA_TENANT,
      storeId: KIGULA_STORE,
      body: { environment: 'production' },
    });
    assert.equal(oauthStart.status, 201);
    const oauthDone = await callApi('/api/payments/online/providers/mercado_pago/oauth/complete', {
      jwt: kigulaOwnerJwt,
      body: { code: 'MP-KIGULA-PROD', state: oauthStart.json.state },
    });
    assert.equal(oauthDone.status, 201);
    assert.equal(oauthDone.json.environment, 'production');

    const kigulaProdAccountId = sqlScalar(
      'h2h6_test',
      `SELECT id FROM public.payment_provider_accounts WHERE tenant_id='${KIGULA_TENANT}' AND store_id='${KIGULA_STORE}' AND environment='production';`,
    );
    assert.ok(kigulaProdAccountId);
    const configurePix = '/api/payments/online/providers/mercado_pago/configure';
    const wrongEnvironment = await callApi(configurePix, {
      jwt: kigulaOwnerJwt,
      tenantId: KIGULA_TENANT,
      storeId: KIGULA_STORE,
      body: { environment: 'sandbox', pixEnabled: true },
    });
    assert.equal(wrongEnvironment.status, 403);

    // 2) The store offers online Pix once the merchant enables it.
    const chkBefore = await callApi('/api/public/menu/kigula/matriz/checkout', { method: 'GET' });
    assert.equal(chkBefore.status, 200);
    assert.equal(chkBefore.json.onlinePixEnabled, false);

    const chgBefore = await callApi('/api/payments/online/pix/charges', {
      jwt: kigulaOwnerJwt,
      tenantId: KIGULA_TENANT,
      storeId: KIGULA_STORE,
      body: { orderId: KIGULA_ORDER_1, payerEmail: 'cliente@kigula.com.br' },
    });
    assert.equal(chgBefore.status, 403);

    const cfgPix = await callApi(configurePix, {
      jwt: kigulaOwnerJwt,
      tenantId: KIGULA_TENANT,
      storeId: KIGULA_STORE,
      body: { environment: 'production', pixEnabled: true },
    });
    assert.equal(cfgPix.status, 201, `Expected 201 for configure, got ${cfgPix.status}: ${JSON.stringify(cfgPix.json)}`);
    assert.equal(cfgPix.json.activation?.pixEnabled, true);

    // 3) Both tenants can enable Pix independently after OAuth.
    const chkKigula = await callApi('/api/public/menu/kigula/matriz/checkout', { method: 'GET' });
    assert.equal(chkKigula.status, 200);
    assert.equal(chkKigula.json.onlinePixEnabled, true);

    const chkOther = await callApi('/api/public/menu/outra-empresa/loja-2/checkout', { method: 'GET' });
    assert.equal(chkOther.status, 200);
    assert.equal(chkOther.json.onlinePixEnabled, false);

    const otherOAuth = await callApi('/api/payments/online/providers/mercado_pago/oauth/start', {
      jwt: otherOwnerJwt,
      tenantId: OTHER_TENANT,
      storeId: OTHER_STORE,
      body: { environment: 'production' },
    });
    assert.equal(otherOAuth.status, 201);
    const otherOAuthDone = await callApi('/api/payments/online/providers/mercado_pago/oauth/complete', {
      jwt: otherOwnerJwt,
      body: { code: 'MP-OTHER-PROD', state: otherOAuth.json.state },
    });
    assert.equal(otherOAuthDone.status, 201);
    const otherPix = await callApi(configurePix, {
      jwt: otherOwnerJwt,
      tenantId: OTHER_TENANT,
      storeId: OTHER_STORE,
      body: { environment: 'production', pixEnabled: true },
    });
    assert.equal(otherPix.status, 201);
    assert.equal(otherPix.json.activation?.pixEnabled, true);
    const otherEnabled = await callApi('/api/public/menu/outra-empresa/loja-2/checkout', { method: 'GET' });
    assert.equal(otherEnabled.json.onlinePixEnabled, true);

    // 4) Generate and recover the same Pix used by the public menu.
    const publicToken = sqlScalar(
      'h2h6_test',
      `SELECT public_token FROM public.orders WHERE id='${KIGULA_ORDER_1}';`,
    );
    const pixPath = `/api/public/orders/${publicToken}/pix-charge`;
    const withoutEmail = await callApi(pixPath, { body: {} });
    assert.equal(withoutEmail.status, 400);
    assert.equal(mpPaymentCreateCount, 0);
    const chg1 = await callApi(pixPath, { body: { payerEmail: 'cliente@kigula.com.br' } });
    assert.equal(chg1.status, 201, `Expected 201 for charge, got ${chg1.status}: ${JSON.stringify(chg1.json)}`);
    assert.ok(chg1.json.charge?.qrCodePayload);
    assert.ok(chg1.json.charge?.qrCodeBase64);
    const chargeId = chg1.json.charge.chargeId;
    assert.equal(sqlScalar('h2h6_test', `
      SELECT provider_account_id::text || '|' || split_strategy || '|' || commission_cents::text
      FROM public.payment_charges WHERE id='${chargeId}';
    `), `${kigulaProdAccountId}|none|0`);
    assert.equal(mpPaymentCreateCount, 1);

    const chgReplay = await callApi('/api/payments/online/pix/charges', {
      jwt: kigulaOwnerJwt,
      tenantId: KIGULA_TENANT,
      storeId: KIGULA_STORE,
      body: { orderId: KIGULA_ORDER_1, payerEmail: 'cliente@kigula.com.br' },
    });
    assert.equal(chgReplay.status, 201);
    assert.equal(chgReplay.json.id, chargeId);
    assert.equal(mpPaymentCreateCount, 1);

    const crossTenantCharge = await callApi('/api/payments/online/pix/charges', {
      jwt: otherOwnerJwt,
      tenantId: OTHER_TENANT,
      storeId: OTHER_STORE,
      body: { orderId: KIGULA_ORDER_1, payerEmail: 'cliente@other.com.br' },
    });
    assert.equal(crossTenantCharge.status, 404);

    // 5) The merchant pauses the store while the first payment is pending.
    const actOff = await callApi(configurePix, {
      jwt: kigulaOwnerJwt,
      tenantId: KIGULA_TENANT,
      storeId: KIGULA_STORE,
      body: { environment: 'production', pixEnabled: false },
    });
    assert.equal(actOff.status, 201);
    assert.equal(actOff.json.activation?.pixEnabled, false);
    const otherAfterPause = await callApi('/api/public/menu/outra-empresa/loja-2/checkout', { method: 'GET' });
    assert.equal(otherAfterPause.json.onlinePixEnabled, true);

    const chkAfterOff = await callApi('/api/public/menu/kigula/matriz/checkout', { method: 'GET' });
    assert.equal(chkAfterOff.json.onlinePixEnabled, false);
    assert.equal(chkAfterOff.json.payments.pix, true);

    const chgAfterOff = await callApi('/api/payments/online/pix/charges', {
      jwt: kigulaOwnerJwt,
      tenantId: KIGULA_TENANT,
      storeId: KIGULA_STORE,
      body: { orderId: KIGULA_ORDER_2, payerEmail: 'cliente2@kigula.com.br' },
    });
    assert.equal(chgAfterOff.status, 403);

    const existing = await callApi(pixPath, { method: 'GET' });
    assert.equal(existing.status, 200);
    assert.equal(existing.json.charge?.chargeId, chargeId);
    const nextPublicToken = sqlScalar(
      'h2h6_test',
      `SELECT public_token FROM public.orders WHERE id='${KIGULA_ORDER_2}';`,
    );
    const publicAfterOff = await callApi(`/api/public/orders/${nextPublicToken}/pix-charge`, { body: {} });
    assert.equal(publicAfterOff.status, 403);
    assert.equal(mpPaymentCreateCount, 1);

    // 6) Webhook confirmation on the original production account after pausing new charges.
    mpPaymentStatus = 'approved';
    const ts = String(Math.floor(Date.now() / 1000));
    const reqId = 'req-h2h6-1';
    const sig = signMpWebhook('900001', reqId, ts);
    const wh = await callApi('/api/public/payments/webhooks/mercado-pago?data.id=900001&type=payment', {
      headers: { 'x-signature': sig, 'x-request-id': reqId },
      body: { action: 'payment.updated', data: { id: '900001' }, type: 'payment' },
    });
    assert.equal(wh.status, 200, `Expected 200 for webhook, got ${wh.status}: ${JSON.stringify(wh.json)}`);
    assert.equal(wh.json.status, 'processed', `Expected processed webhook, got ${JSON.stringify(wh.json)}`);

    const confirmedCheck = sqlScalar(
      'h2h6_test',
      `SELECT (SELECT status FROM public.payment_charges WHERE id='${chargeId}') || '|' ||
              (SELECT payment_status FROM public.orders WHERE id='${KIGULA_ORDER_1}') || '|' ||
              (SELECT count(*)::text FROM public.finance_ledger_entries);`,
    );
    assert.equal(confirmedCheck, 'confirmed|paid|0');

    // 7) Partial (2000) + Total remaining (3000) refund on original production account
    const ref1 = await callApi(`/api/payments/online/pix/charges/${chargeId}/refund`, {
      jwt: kigulaOwnerJwt,
      tenantId: KIGULA_TENANT,
      storeId: KIGULA_STORE,
      body: { amountCents: 2000, reason: 'Estorno parcial H4', idempotencyKey: 'refund-kigula-partial-1' },
    });
    assert.equal(ref1.status, 201, `Expected 201 for partial refund, got ${ref1.status}: ${JSON.stringify(ref1.json)}`);

    const ref2 = await callApi(`/api/payments/online/pix/charges/${chargeId}/refund`, {
      jwt: kigulaOwnerJwt,
      tenantId: KIGULA_TENANT,
      storeId: KIGULA_STORE,
      body: { amountCents: 3000, reason: 'Estorno saldo restante H4', idempotencyKey: 'refund-kigula-remaining-2' },
    });
    assert.equal(ref2.status, 201, `Expected 201 for remaining refund, got ${ref2.status}: ${JSON.stringify(ref2.json)}`);
    assert.equal(mpRefundCount, 2);

    const refundCheck = sqlScalar(
      'h2h6_test',
      `SELECT (SELECT status FROM public.payment_charges WHERE id='${chargeId}') || '|' ||
              (SELECT count(*)::text FROM public.payment_refund_receipts WHERE charge_id='${chargeId}');`,
    );
    assert.equal(refundCheck, 'refunded|2');

    console.log('MVP13B_H2_H6_REAL_API_TEST_PASS');
  } finally {
    for (const p of procs) {
      try { p.kill('SIGKILL'); } catch {}
    }
    if (simServer) try { simServer.close(); } catch {}
    if (proxyServer) try { proxyServer.close(); } catch {}
    for (const c of containers.reverse()) {
      try { docker('rm', '-f', c); } catch {}
    }
    if (netCreated) {
      try { docker('network', 'rm', network); } catch {}
    }
  }
})();

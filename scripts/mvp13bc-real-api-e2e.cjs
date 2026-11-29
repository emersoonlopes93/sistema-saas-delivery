// Full-stack local E2E for MVP-13B/C (Mercado Pago, Pix, Split, Ledger & Reconciliation):
// PostgreSQL 17.11 Docker (all migrations) + PostgREST + Real NestJS API + Simulated Mercado Pago Loopback
// + Playwright driving merchant-web across 1280 / 768 / 390px viewports.
const { execFileSync, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require(path.join(__dirname, '..', 'node_modules/@playwright/test'));

const root = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'saas-mvp13bc-e2e-'));
const network = 'saas-mvp13bc-e2e-net';
const db = 'saas-mvp13bc-e2e-db';
const rest = 'saas-mvp13bc-e2e-rest';

const PORT_REST = 56654;
const PORT_SUPA_PROXY = 56653;
const PORT_SIM_MP = 56659;
const PORT_API = 3039;
const PORT_MERCHANT = 3038;

const secret = crypto.randomBytes(32).toString('hex');
const dbPass = crypto.randomBytes(20).toString('hex');
const paymentEncKey = crypto.randomBytes(32).toString('hex');
const mpWebhookSecret = 'mp-e2e-webhook-secret-123';

const b64u = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
const makeJwt = (role, sub = null) => {
  const h = b64u({ alg: 'HS256', typ: 'JWT' });
  const p = b64u({
    role,
    ...(sub ? { sub, email: 'owner@t1.local' } : {}),
    iss: 'supabase',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 7200,
  });
  return `${h}.${p}.${crypto.createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url')}`;
};
const anonJwt = makeJwt('anon');
const serviceJwt = makeJwt('service_role');

const TENANT_1 = '11111111-1111-4111-8111-111111111111';
const TENANT_2 = '22222222-2222-4222-8222-222222222222';
const STORE_1 = '11111111-aaaa-4111-8111-000000000001';
const STORE_2 = '11111111-aaaa-4111-8111-000000000002';
const OWNER_ID = '33333333-3333-4333-8333-000000000001';
const ACC_REC = 'aaaa1111-0000-4000-8000-000000000001';
const ACC_WALLET = 'aaaa2222-0000-4000-8000-000000000002';
const ACC_BANK = 'aaaa3333-0000-4000-8000-000000000003';
const ownerJwt = makeJwt('authenticated', OWNER_ID);

function cleanEnv(overrides = {}) {
  const out = { ...process.env };
  for (const k of Object.keys(out)) {
    if (/^(SUPABASE_|NEXT_PUBLIC_|DATABASE_URL$|MERCADO_PAGO_|PAYMENTS_ENCRYPTION_|INTEGRATIONS_|FINANCE_|ONLINE_PIX_)/.test(k)) {
      delete out[k];
    }
  }
  return { ...out, ...overrides };
}

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { cwd: root, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...opts });
}
const docker = (...args) => run('docker', args).trim();
const sql = (database, input) =>
  run('docker', ['exec', '-i', db, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', database], { input });
const sqlScalar = (database, input) =>
  run('docker', ['exec', '-i', db, 'psql', '-X', '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-U', 'supabase_admin', '-d', database], { input }).trim();

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitReady(check, label, maxAttempts = 120) {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      if (await check()) return;
    } catch {}
    await wait(500);
  }
  throw new Error(`${label} did not become ready in time`);
}

function envFile(name, vars) {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, Object.entries(vars).map(([k, v]) => `${k}=${v}`).join('\n'));
  return p;
}

const simMpState = {
  oauthExchanges:0,
  reportPeriod:null,
  reportCreates:0,
  paymentsCreated: 0,
  paymentById: new Map(),
  refundsByPaymentId: new Map(),
  refundSeq: 1,
};

function startSimulatedMercadoPago() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const urlPath = (req.url || '/').split('?')[0];
        res.setHeader('content-type', 'application/json');
        if(req.method==='GET' && urlPath==='/v1/account/release_report/config') {
          return res.end(JSON.stringify({columns:['DATE','SOURCE_ID','EXTERNAL_REFERENCE','RECORD_TYPE','DESCRIPTION','CURRENCY','GROSS_AMOUNT','NET_CREDIT_AMOUNT','NET_DEBIT_AMOUNT','MP_FEE_AMOUNT'].map(key=>({key})),separator:';',display_timezone:'GMT-03',report_translation:'en',frequency:{hour:0,type:'daily',value:1},file_name_prefix:'release-h6'}));
        }
        if(req.method==='POST' && urlPath==='/v1/account/release_report') {
          simMpState.reportCreates++;
          simMpState.reportPeriod=JSON.parse(raw);
          res.statusCode=202;return res.end(JSON.stringify({id:123,account_id:778899}));
        }
        if(req.method==='GET' && urlPath==='/v1/account/release_report/task/123') {
          return res.end(JSON.stringify({id:123,report_id:98765,sub_type:'release',account_id:778899,currency_id:'BRL',is_test:true,format:'CSV',...simMpState.reportPeriod,status:'processed',file_name:null}));
        }
        if(req.method==='GET' && urlPath==='/v1/account/release_report/search') {
          return res.end(JSON.stringify({paging:{total:1,limit:100,offset:0},results:[{id:98765,sub_type:'release',model:'release',account_id:778899,currency_id:'BRL',format:'CSV',...simMpState.reportPeriod,status:'enabled',file_name:'release-h6.csv'}]}));
        }
        if(req.method==='GET' && urlPath==='/v1/account/release_report/release-h6.csv') {
          const payment=[...simMpState.paymentById.values()][0].payload;
          res.setHeader('content-type','text/csv');
          return res.end(`DATE;TRANSACTION_DATE;SOURCE_ID;EXTERNAL_REFERENCE;RECORD_TYPE;DESCRIPTION;CURRENCY;GROSS_AMOUNT;SELLER_AMOUNT;MP_FEE_AMOUNT;NET_CREDIT_AMOUNT;NET_DEBIT_AMOUNT;USER_ID\n2026-11-27T12:00:00Z;2026-11-27T11:00:00Z;${payment.id};${payment.external_reference};release;payment;BRL;50.00;50.00;-0.50;49.50;0.00;778899\n`);
        }

        if (req.method === 'POST' && urlPath === '/oauth/token') {
          simMpState.oauthExchanges++;
          return res.end(JSON.stringify({
            access_token: 'APP_USR-sandbox-seller-token',
            refresh_token: 'TG-sandbox-refresh-token',
            expires_in: 21600,
            scope: 'offline_access read write',
            user_id: 778899,
            public_key: 'TEST-pub-key',
            live_mode: false,
          }));
        }

        if (req.method === 'GET' && urlPath === '/users/me') {
          return res.end(JSON.stringify({ id: 778899, tags: ['test_user'] }));
        }

        if (req.method === 'POST' && urlPath === '/v1/payments') {
          const body = JSON.parse(raw || '{}');
          const idempotencyKey = req.headers['x-idempotency-key'];
          for (const existing of simMpState.paymentById.values()) {
            if (existing.idempotencyKey === idempotencyKey) {
              return res.end(JSON.stringify(existing.payload));
            }
          }
          simMpState.paymentsCreated += 1;
          const pid = String(900000 + simMpState.paymentsCreated);
          const payload = {
            id: pid,
            status: 'pending',
            status_detail: 'pending_waiting_transfer',
            transaction_amount: body.transaction_amount,
            currency_id: 'BRL',
            payment_method_id: 'pix',
            external_reference: body.external_reference,
            collector_id: 778899,
            live_mode: false,
            date_of_expiration: body.date_of_expiration,
            point_of_interaction: {
              transaction_data: {
                qr_code: `00020126580014BR.GOV.BCB.PIX0136e2e-${pid}5204000053039865802BR5910PEDEHUB6009SAOPAULO6304ABCD`,
                qr_code_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
                ticket_url: `https://mp.local/tickets/${pid}`,
              },
            },
          };
          simMpState.paymentById.set(pid, { idempotencyKey, payload });
          simMpState.refundsByPaymentId.set(pid, []);
          return res.end(JSON.stringify(payload));
        }

        const payMatch = urlPath.match(/^\/v1\/payments\/([^/]+)$/);
        if (req.method === 'GET' && payMatch) {
          const pid = payMatch[1];
          const found = simMpState.paymentById.get(pid);
          if (!found) {
            res.statusCode = 404;
            return res.end(JSON.stringify({ message: 'not found' }));
          }
          return res.end(JSON.stringify(found.payload));
        }

        const refListMatch = urlPath.match(/^\/v1\/payments\/([^/]+)\/refunds$/);
        if (req.method === 'GET' && refListMatch) {
          return res.end(JSON.stringify(simMpState.refundsByPaymentId.get(refListMatch[1]) || []));
        }

        if (req.method === 'POST' && refListMatch) {
          const pid = refListMatch[1];
          const found = simMpState.paymentById.get(pid);
          if (!found) {
            res.statusCode = 404;
            return res.end(JSON.stringify({ message: 'not found' }));
          }
          const body = JSON.parse(raw || '{}');
          const currentRefs = simMpState.refundsByPaymentId.get(pid) || [];
          const prevRefunded = currentRefs.reduce((s, r) => s + r.amount, 0);
          const reqAmount = typeof body.amount === 'number' ? body.amount : Number((found.payload.transaction_amount - prevRefunded).toFixed(2));
          const refId = `ref-${simMpState.refundSeq++}`;
          const refObj = { id: refId, payment_id: pid, amount: reqAmount, status: 'approved' };
          currentRefs.push(refObj);
          simMpState.refundsByPaymentId.set(pid, currentRefs);
          const totalRefunded = Number((prevRefunded + reqAmount).toFixed(2));
          found.payload.transaction_amount_refunded = totalRefunded;
          if (totalRefunded >= found.payload.transaction_amount) {
            found.payload.status = 'refunded';
          }
          return res.end(JSON.stringify(refObj));
        }

        res.statusCode = 404;
        res.end(JSON.stringify({ message: 'not found' }));
      });
    });
    server.listen(PORT_SIM_MP, '127.0.0.1', () => resolve(server));
  });
}

function startSupabaseProxy() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.setHeader('access-control-allow-origin',`http://127.0.0.1:${PORT_MERCHANT}`);
      res.setHeader('access-control-allow-headers','authorization,apikey,content-type,x-client-info');
      res.setHeader('access-control-allow-methods','GET,POST,OPTIONS');
      if(req.method==='OPTIONS'){res.statusCode=204;return res.end();}
      const url = req.url || '/';
      if (url.startsWith('/auth/v1/user')) {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ id: OWNER_ID, email: 'owner@t1.local', user_metadata: { full_name: 'Owner E2E' } }));
      }
      const targetPath = url.replace(/^\/rest\/v1/, '') || '/';
      const upstream = http.request(
        { hostname: '127.0.0.1', port: PORT_REST, path: targetPath, method: req.method, headers: req.headers },
        (upRes) => {
          if ((upRes.statusCode || 200) >= 400) {
            console.error(`[SupaProxy ${upRes.statusCode}] ${req.method} ${targetPath}`);
          }
          res.writeHead(upRes.statusCode || 500, upRes.headers);
          upRes.pipe(res);
        },
      );
      upstream.on('error', () => {
        res.statusCode = 502;
        res.end();
      });
      req.pipe(upstream);
    });
    server.listen(PORT_SUPA_PROXY, '127.0.0.1', () => resolve(server));
  });
}

function signWebhook(dataId, requestId) {
  const ts = String(Math.floor(Date.now() / 1000));
  const manifest = `id:${dataId.toLowerCase()};request-id:${requestId};ts:${ts};`;
  const v1 = crypto.createHmac('sha256', mpWebhookSecret).update(manifest, 'utf8').digest('hex');
  return `ts=${ts},v1=${v1}`;
}

async function apiReq(pathname, { method = 'GET', token = ownerJwt, tenantId = TENANT_1, storeId = STORE_1, body, headers = {} } = {}) {
  const res = await fetch(`http://127.0.0.1:${PORT_API}${pathname}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(tenantId ? { 'x-tenant-id': tenantId } : {}),
      ...(storeId ? { 'x-store-id': storeId } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

(async () => {
  const containers = [];
  const procs = [];
  let simServer;
  let proxyServer;
  let netCreated = false;
  try {
    for (const c of [db, rest]) {
      if (docker('ps', '-aq', '--filter', `name=^/${c}$`)) docker('rm', '-f', c);
    }
    if (docker('network', 'ls', '-q', '--filter', `name=^${network}$`)) docker('network', 'rm', network);
    docker('network', 'create', '--internal', network);
    netCreated = true;

    docker('run', '-d', '--name', db, '--network', network, '--memory', '1g', '--tmpfs', '/var/lib/postgresql/data:rw,size=768m', '-e', `POSTGRES_PASSWORD=${dbPass}`, 'supabase/postgres:17.11.0.011');
    containers.push(db);
    await waitReady(() => docker('exec', db, 'pg_isready', '-h', '127.0.0.1', '-U', 'supabase_admin').includes('accepting connections'), 'PG');

    docker('exec', db, 'createdb', '-U', 'supabase_admin', 'e2e');
    sql('e2e', run('docker', ['exec', db, 'pg_dump', '-s', '-U', 'supabase_admin', '-n', 'auth', 'postgres']));
    sql('e2e', `CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE SCHEMA extensions; CREATE ROLE e2e_auth LOGIN NOINHERIT PASSWORD '${dbPass}'; GRANT anon, authenticated, service_role TO e2e_auth;`);

    const migrations = fs.readdirSync(path.join(root, 'supabase/migrations')).filter((x) => x.endsWith('.sql')).sort();
    for (const m of migrations) sql('e2e', fs.readFileSync(path.join(root, 'supabase/migrations', m), 'utf8'));

    sql('e2e', `
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT COALESCE(
          NULLIF(current_setting('request.jwt.claim.sub', true), ''),
          (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
        )::uuid;
      $$;
      GRANT USAGE ON SCHEMA public, auth, private TO anon, authenticated, service_role;
      GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;
      GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth, private TO authenticated, service_role;
      GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
      GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
      GRANT ALL ON ALL FUNCTIONS IN SCHEMA public TO service_role;
      ALTER ROLE service_role BYPASSRLS;
    `);

    sql('e2e', `
      INSERT INTO auth.users(id,email,encrypted_password,created_at,updated_at)
      VALUES ('${OWNER_ID}','owner@t1.local','x',now(),now());
      INSERT INTO public.tenants(id,name,slug,status) VALUES ('${TENANT_1}','Restaurante T1','restaurante-t1','active'),('${TENANT_2}','Restaurante T2','restaurante-t2','active');
      INSERT INTO public.stores(id,tenant_id,name,slug,status) VALUES ('${STORE_1}','${TENANT_1}','Loja Matriz','loja-matriz','active'),('${STORE_2}','${TENANT_1}','Loja Filial','loja-filial','active');
      INSERT INTO public.subscriptions(tenant_id,plan_id,status) SELECT '${TENANT_1}', p.id, 'active' FROM public.plans p WHERE p.code = 'enterprise' LIMIT 1;
      INSERT INTO public.profiles(id,full_name,email) VALUES ('${OWNER_ID}','Owner E2E','owner@t1.local') ON CONFLICT (id) DO NOTHING;
      INSERT INTO public.tenant_memberships(tenant_id,user_id,role_id,status) SELECT '${TENANT_1}','${OWNER_ID}', r.id, 'active' FROM public.roles r WHERE r.code = 'owner' LIMIT 1;
      INSERT INTO public.store_order_settings(tenant_id,store_id,delivery_enabled,pickup_enabled,cash_enabled,card_enabled,pix_enabled) VALUES ('${TENANT_1}','${STORE_1}',false,true,true,true,true) ON CONFLICT (tenant_id,store_id) DO UPDATE SET delivery_enabled=false,pickup_enabled=true,cash_enabled=true,card_enabled=true,pix_enabled=true;
      INSERT INTO public.catalog_categories(id,tenant_id,name,slug,position,active) VALUES ('44444444-0000-4000-8000-000000000001','${TENANT_1}','Lanches','lanches',1,true);
      INSERT INTO public.catalog_products(id,tenant_id,category_id,name,status,position) VALUES ('55555555-0000-4000-8000-000000000001','${TENANT_1}','44444444-0000-4000-8000-000000000001','X-Burger','active',1);
      INSERT INTO public.catalog_variants(id,tenant_id,product_id,name,price_cents,active,position) VALUES ('66666666-0000-4000-8000-000000000001','${TENANT_1}','55555555-0000-4000-8000-000000000001','Padrão',5000,true,1);
      INSERT INTO public.catalog_store_variants(tenant_id,store_id,product_id,variant_id,available) VALUES ('${TENANT_1}','${STORE_1}','55555555-0000-4000-8000-000000000001','66666666-0000-4000-8000-000000000001',true);
      INSERT INTO public.finance_bank_accounts(id,tenant_id,store_id,name,account_type,canonical_type,account_subtype,account_masked,provider_code,active) VALUES
        ('${ACC_REC}','${TENANT_1}','${STORE_1}','MP Recebíveis','other','gateway_receivable','gateway','MP-REC','mercado_pago',true),
        ('${ACC_WALLET}','${TENANT_1}','${STORE_1}','MP Carteira','payment','digital_wallet','payment','MP-WAL','mercado_pago',true),
        ('${ACC_BANK}','${TENANT_1}','${STORE_1}','Banco Principal','checking','bank_account','checking','0001-9',NULL,true);
      INSERT INTO public.finance_receipt_routing_rules(tenant_id,store_id,name,sales_channel,payment_method,provider_code,collection_responsibility,receipt_modality,destination_account_id,destination_bucket,priority,active) VALUES
        ('${TENANT_1}','${STORE_1}','Pix MP Recebível','storefront','pix','mercado_pago','gateway','deferred','${ACC_REC}','projected',10,true),
        ('${TENANT_1}','${STORE_1}','Pix MP Carteira','storefront','pix','mercado_pago','gateway','settlement','${ACC_WALLET}','available',10,true);
    `);

    const restEnv = envFile('rest.env', {
      PGRST_DB_URI: `postgres://e2e_auth:${dbPass}@${db}:5432/e2e`,
      PGRST_DB_SCHEMAS: 'public',
      PGRST_DB_ANON_ROLE: 'anon',
      PGRST_JWT_SECRET: secret,
    });
    docker('run', '-d', '--name', rest, '--network', network, '--env-file', restEnv, '-p', `127.0.0.1:${PORT_REST}:3000`, 'postgrest/postgrest:v14.18');
    containers.push(rest);
    docker('network', 'connect', 'bridge', rest);

    simServer = await startSimulatedMercadoPago();
    proxyServer = await startSupabaseProxy();
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_REST}/`)).ok, 'PostgREST');

    const apiProc = spawn(process.execPath, ['apps/api/dist/main.js'], {
      cwd: root,
      env: cleanEnv({
        NODE_ENV: 'test',
        PORT: String(PORT_API),
        CORS_ORIGINS: `http://127.0.0.1:${PORT_MERCHANT}`,
        SUPABASE_URL: `http://127.0.0.1:${PORT_SUPA_PROXY}`,
        SUPABASE_PUBLISHABLE_KEY: anonJwt,
        SUPABASE_SECRET_KEY: serviceJwt,
        PAYMENTS_ENCRYPTION_KEY: paymentEncKey,
        MERCADO_PAGO_CLIENT_ID: 'mp-e2e-client',
        MERCADO_PAGO_CLIENT_SECRET: 'mp-e2e-secret',
        MERCADO_PAGO_REDIRECT_URI: `http://127.0.0.1:${PORT_MERCHANT}/integrations/mercadopago/callback`,
        MERCADO_PAGO_WEBHOOK_SECRET: mpWebhookSecret,
        MERCADO_PAGO_API_BASE_URL: `http://127.0.0.1:${PORT_SIM_MP}`,
        MERCADO_PAGO_AUTH_BASE_URL: `http://127.0.0.1:${PORT_SIM_MP}`,
        ONLINE_PIX_CHECKOUT_ENABLED: 'true',
        ONLINE_PIX_ENVIRONMENT: 'sandbox',
        MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED:'true',
        FINANCE_LEDGER_POSTING_ENABLED: 'false',
      }),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    procs.push(apiProc);
    apiProc.stdout.on('data',()=>{});
    apiProc.stderr.on('data',chunk=>{ if(String(chunk).includes('Error:')) console.error('[API E2E]',String(chunk).slice(-1200)); });
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_API}/api/health`)).ok, 'NestJS API');

    // 1. OAuth self-service + replay check + enable Pix
    const oauthStart = await apiReq('/api/payments/online/providers/mercado_pago/oauth/start', { method: 'POST', body: { environment: 'sandbox' } });
    if (oauthStart.status !== 201 && oauthStart.status !== 200) throw new Error(`OAuth start failed: ${JSON.stringify(oauthStart)}`);
    const oauthDone = await apiReq('/api/payments/online/providers/mercado_pago/oauth/complete', { method: 'POST', body: { code: 'e2e-code-1', state: oauthStart.json.state, environment: 'sandbox' } });
    if (!oauthDone.json.ok) throw new Error(`OAuth complete failed: ${JSON.stringify(oauthDone)}`);
    const oauthReplay = await apiReq('/api/payments/online/providers/mercado_pago/oauth/complete', { method: 'POST', body: { code: 'e2e-code-1', state: oauthStart.json.state, environment: 'sandbox' } });
    if (!oauthReplay.json.ok || simMpState.oauthExchanges!==1) throw new Error('OAuth callback replay must reuse completed authorization without another exchange');

    // Plataforma libera provedor (não split!) e lojista ativa Pix
    sql('e2e', `UPDATE public.payment_provider_accounts SET provider_enabled = true WHERE tenant_id = '${TENANT_1}' AND store_id = '${STORE_1}';`);
    const cfgPix = await apiReq('/api/payments/online/providers/mercado_pago/configure', { method: 'POST', body: { environment: 'sandbox', pixEnabled: true } });
    if (!cfgPix.json?.activation?.pixEnabled) throw new Error('Self-service Pix enable failed');

    // 2. Checkout público + criação de cobrança Pix + recuperação após refresh + idempotência
    const chk = await apiReq('/api/public/menu/restaurante-t1/loja-matriz/checkout', { token: null, tenantId: null, storeId: null });
    if (!chk.json.onlinePixEnabled) throw new Error('onlinePixEnabled should be true');

    const orderRes = await apiReq('/api/public/menu/restaurante-t1/loja-matriz/orders', {
      method: 'POST',
      token: null,
      tenantId: null,
      storeId: null,
      body: {
        idempotencyKey: crypto.randomUUID(),
        expectedSubtotalCents: 5000,
        fulfillmentType: 'pickup',
        customer: { name: 'Cliente Pix', phone: '11999998888' },
        paymentMethod: 'pix',
        items: [{ productId: '55555555-0000-4000-8000-000000000001', variantId: '66666666-0000-4000-8000-000000000001', quantity: 1, selections: [] }],
      },
    });
    if (orderRes.status !== 201 && orderRes.status !== 200) throw new Error(`Order create failed: ${JSON.stringify(orderRes)}`);
    const publicToken = orderRes.json.publicToken;

    const pixCreate1 = await apiReq(`/api/public/orders/${publicToken}/pix-charge`, { method: 'POST', token: null, tenantId: null, storeId: null, body: {payerEmail:'buyer@example.com'} });
    const pixCreate2 = await apiReq(`/api/public/orders/${publicToken}/pix-charge`, { method: 'POST', token: null, tenantId: null, storeId: null, body: {payerEmail:'buyer@example.com'} });
    const pixGet = await apiReq(`/api/public/orders/${publicToken}/pix-charge`, { token: null, tenantId: null, storeId: null });
    if (simMpState.paymentsCreated !== 1 || !pixGet.json?.charge?.qrCodePayload || pixCreate1.json.charge.chargeId !== pixCreate2.json.charge.chargeId) {
      throw new Error('Pix creation idempotency or QR recovery failed');
    }
    const chargeId = pixCreate1.json.charge.chargeId;
    const mpChargeId = sqlScalar('e2e', `SELECT provider_charge_id FROM public.payment_charges WHERE id = '${chargeId}';`);

    // 3. Webhook inválido -> 401; webhook válido -> confirma pedido + task durável (shadow mode = 0 lançamentos no ledger)
    const badWh = await apiReq('/api/public/payments/webhooks/mercado-pago', {
      method: 'POST', token: null, tenantId: null, storeId: null,
      headers: { 'x-signature': 'ts=1,v1=' + '0'.repeat(64), 'x-request-id': 'req-bad' },
      body: { id: 'evt-bad', type: 'payment', action: 'payment.updated', data: { id: mpChargeId } },
    });
    if (badWh.status !== 401) throw new Error(`Invalid webhook should be 401, got ${badWh.status}`);

    simMpState.paymentById.get(mpChargeId).payload.status = 'approved';
    simMpState.paymentById.get(mpChargeId).payload.date_approved = new Date().toISOString();
    const whRes = await apiReq('/api/public/payments/webhooks/mercado-pago', {
      method: 'POST', token: null, tenantId: null, storeId: null,
      headers: { 'x-signature': signWebhook(mpChargeId, 'req-1'), 'x-request-id': 'req-1' },
      body: { id: 'evt-1', type: 'payment', action: 'payment.updated', data: { id: mpChargeId } },
    });
    if (whRes.status !== 200 || whRes.json.status !== 'processed') throw new Error(`Webhook failed: ${JSON.stringify(whRes)}`);
    const ledgerCountShadow = Number(sqlScalar('e2e', `SELECT count(*) FROM public.finance_ledger_transactions WHERE tenant_id = '${TENANT_1}';`));
    const syncTasksCount = Number(sqlScalar('e2e', `SELECT count(*) FROM public.payment_financial_sync_tasks WHERE charge_id = '${chargeId}';`));
    if (ledgerCountShadow !== 0 || syncTasksCount !== 1) throw new Error(`Shadow mode violated: ledger=${ledgerCountShadow}, tasks=${syncTasksCount}`);

    // H6: real HTTP -> durable worker -> authenticated simulated report -> PostgreSQL.
    const reportPath='/api/payments/online/pix/reconciliation/reports/jobs';
    const requested=await apiReq(reportPath,{method:'POST',body:{from:'2026-11-26T00:00:00Z',to:'2026-11-27T23:59:59Z'}});
    if(requested.status!==201)throw Error(`Report request failed: ${JSON.stringify(requested)}`);
    const requestedAgain=await apiReq(reportPath,{method:'POST',body:{from:'2026-11-26T00:00:00Z',to:'2026-11-27T23:59:59Z'}});
    if(requestedAgain.status!==201)throw Error('Report request replay failed');
    await waitReady(async()=>{
      sql('e2e',"UPDATE public.payment_release_report_jobs SET next_attempt_at=clock_timestamp() WHERE status IN ('queued','processing');");
      const jobs=await apiReq(reportPath);
      return jobs.json.jobs?.some(j=>j.status==='completed');
    },'official release report',180);
    if(simMpState.reportCreates!==1)throw Error('Duplicate report generation');
    const financial=sqlScalar('e2e',`SELECT gateway_fee_cents::text||'|'||settled_merchant_net_cents::text||'|'||reconciliation_status FROM public.payment_charges WHERE id='${chargeId}';`);
    if(financial!=='50|4950|reconciled')throw Error(`Report financial persistence failed: ${financial}`);
    if(sqlScalar('e2e',`SELECT count(*) FROM public.finance_ledger_transactions WHERE tenant_id='${TENANT_1}';`)!=='0')throw Error('Report bypassed shadow mode');

    // 4. Isolamento multi-tenant / loja
    const crossTenant = await apiReq(`/api/payments/online/pix/charges/${chargeId}/reconciliation`, { tenantId: TENANT_2, storeId: STORE_2 });
    if (crossTenant.status !== 403 && crossTenant.status !== 404) throw new Error(`Cross-tenant should fail: ${crossTenant.status}`);

    // 5. Estorno parcial (2000) + total (3000)
    const refPartial = await apiReq(`/api/payments/online/pix/charges/${chargeId}/refund`, { method: 'POST', body: { amountCents: 2000, reason: 'Parcial E2E', idempotencyKey: 'e2e-ref-1' } });
    if (refPartial.status !== 201 && refPartial.status !== 200) throw new Error(`Partial refund failed: ${JSON.stringify(refPartial)}`);
    const refFull = await apiReq(`/api/payments/online/pix/charges/${chargeId}/refund`, { method: 'POST', body: { reason: 'Total E2E', idempotencyKey: 'e2e-ref-2' } });
    if (refFull.status !== 201 && refFull.status !== 200) throw new Error(`Full refund failed: ${JSON.stringify(refFull)}`);
    const finalRefunded = Number(sqlScalar('e2e', `SELECT refunded_cents FROM public.payment_charges WHERE id = '${chargeId}';`));
    if (finalRefunded !== 5000) throw new Error(`Expected 5000 refunded, got ${finalRefunded}`);

    // Authorized isolated posting: real Nest bridge + canonical ledger, after proving shadow mode.
    sql('e2e',`INSERT INTO public.finance_opening_balances(tenant_id,store_id,account_id,balance_bucket,opening_balance_cents,cutoff_at,evidence_ref,confirmed_at)
      SELECT tenant_id,store_id,id,CASE WHEN canonical_type='gateway_receivable' THEN 'projected' ELSE 'available' END,0,'2026-11-20T00:00:00-03:00','H6-ISOLATED',now()
      FROM public.finance_bank_accounts WHERE tenant_id='${TENANT_1}' AND store_id='${STORE_1}';
      INSERT INTO public.finance_ledger_rollout_policies(tenant_id,store_id,ledger_posting_enabled,cutoff_at,cutoff_timezone,opening_confirmed_at,opening_evidence_ref)
      VALUES('${TENANT_1}','${STORE_1}',true,'2026-11-20T00:00:00-03:00','America/Sao_Paulo',now(),'H6-ISOLATED');`);
    const ledgerRuntime=spawn(process.execPath,['scripts/h6-ledger-runtime.cjs',TENANT_1,STORE_1,chargeId],{
      cwd:root,env:cleanEnv({NODE_ENV:'test',APP_ENV:'test',SUPABASE_URL:`http://127.0.0.1:${PORT_SUPA_PROXY}`,SUPABASE_PUBLISHABLE_KEY:anonJwt,SUPABASE_SECRET_KEY:serviceJwt,PAYMENTS_ENCRYPTION_KEY:paymentEncKey,FINANCE_LEDGER_POSTING_ENABLED:'true'}),
      stdio:['ignore','pipe','pipe'],windowsHide:true,
    });
    procs.push(ledgerRuntime);
    let ledgerOutput='';ledgerRuntime.stdout.on('data',chunk=>{ledgerOutput+=String(chunk);});ledgerRuntime.stderr.on('data',chunk=>{ledgerOutput+=String(chunk);});
    await new Promise((resolve,reject)=>ledgerRuntime.on('exit',code=>code===0?resolve():reject(Error(`Ledger runtime verification failed: ${ledgerOutput}`))));
    if(!ledgerOutput.includes('H6_REAL_LEDGER_RUNTIME_PASS'))throw Error('Missing real ledger proof');
    console.log('H6_REAL_LEDGER_RUNTIME_PASS');

    // 6. Playwright UI conectado ao merchant-web real + API real (1280, 768, 390px)
    const diagSql = sqlScalar('e2e', `BEGIN; SET LOCAL role = 'authenticated'; SET LOCAL request.jwt.claims = '{"sub":"${OWNER_ID}","role":"authenticated"}'; SELECT COALESCE(auth.uid()::text, 'NULL') || '|tm=' || (SELECT count(*) FROM public.tenant_memberships)::text || '|roles=' || (SELECT count(*) FROM public.roles)::text || '|tenants=' || (SELECT count(*) FROM public.tenants)::text; COMMIT;`);
    const utCheck = await apiReq('/api/onboarding/user-tenants', { tenantId: null, storeId: null });
    console.log('[E2E] diagSql =', diagSql, 'user-tenants =', JSON.stringify(utCheck.json));
    const merchantEnv=cleanEnv({
        NEXT_PUBLIC_API_URL: `http://127.0.0.1:${PORT_API}/api`,
        NEXT_PUBLIC_SUPABASE_URL:`http://127.0.0.1:${PORT_SUPA_PROXY}`,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:anonJwt,
        NEXT_PUBLIC_PIX_RECONCILIATION_PANEL_ENABLED: 'true',
      });
    const merchantBuild=spawn(process.execPath,['node_modules/next/dist/bin/next','build'],{
      cwd:path.join(root,'apps/merchant-web'),env:merchantEnv,stdio:['ignore','pipe','pipe'],windowsHide:true,
    });
    procs.push(merchantBuild);
    merchantBuild.stdout.on('data',()=>{});
    let buildErrors='';merchantBuild.stderr.on('data',chunk=>{buildErrors=(buildErrors+String(chunk)).slice(-4000);});
    await new Promise((resolve,reject)=>merchantBuild.on('exit',code=>code===0?resolve():reject(Error(`Merchant production build failed: ${buildErrors}`))));
    const merchantProc = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(PORT_MERCHANT), '-H', '127.0.0.1'], {
      cwd: path.join(root, 'apps/merchant-web'),env:merchantEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    procs.push(merchantProc);
    merchantProc.stdout.on('data',()=>{});
    merchantProc.stderr.on('data',chunk=>{ if(String(chunk).includes('Error:')) console.error('[Merchant E2E]',String(chunk).slice(-1200)); });
    await waitReady(async () => (await fetch(`http://127.0.0.1:${PORT_MERCHANT}/login`)).ok, 'merchant-web');

    const browser = await chromium.launch({ headless: true, channel: 'msedge' });
    const page = await browser.newPage();
    const session={access_token:ownerJwt,refresh_token:'isolated-refresh',token_type:'bearer',expires_at:Math.floor(Date.now()/1000)+3600,user:{id:OWNER_ID,email:'owner@t1.local'}};
    await page.context().addCookies([{name:'sb-127-auth-token',value:'base64-'+Buffer.from(JSON.stringify(session)).toString('base64url'),url:`http://127.0.0.1:${PORT_MERCHANT}`}]);
    page.on('response', (res) => {
      if (res.url().includes(`127.0.0.1:${PORT_API}`)) {
        console.log(`[Browser API ${res.status()}] ${res.url()}`);
      }
    });
    await page.addInitScript(({ t, s }) => {
      localStorage.setItem('saas_tenant_id', t);
      localStorage.setItem('saas_store_id', s);
    }, { t: TENANT_1, s: STORE_1 });
    await page.route('**/*', async (route) => {
      const u = new URL(route.request().url());
      if (u.hostname === '127.0.0.1' && u.port === String(PORT_API)) {
        const headers = { ...route.request().headers(), authorization: `Bearer ${ownerJwt}` };
        return route.continue({ headers });
      }
      return route.continue();
    });

    const viewports = process.env.E2E_PRIMARY_VIEWPORT_ONLY === 'true'
      ? [{ width: 1280, height: 800 }]
      : [{ width: 1280, height: 800 }, { width: 768, height: 1024 }, { width: 390, height: 844 }];
    for (const vp of viewports) {
      await page.setViewportSize(vp);
      await page.goto(`http://127.0.0.1:${PORT_MERCHANT}/finance/reconciliation/gateways/mercadopago`, {
        waitUntil: 'domcontentloaded',
        timeout: 60000,
      });
      try {
        await page.getByTestId('pix-reconciliation-panel').waitFor({ state: 'visible', timeout: 60000 });
        await page.getByTestId('pix-six-metrics-grid').waitFor({state:'visible',timeout:60000});
      } catch (err) {
        console.error('[E2E Browser URL]', page.url());
        console.error('[E2E Browser Text]', (await page.locator('body').innerText().catch(() => '')).slice(0, 500));
        throw err;
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2);
      if (overflow) throw new Error(`Horizontal overflow at ${vp.width}px`);
    }
    await page.getByRole('button',{name:'Demonstrativos',exact:true}).click();
    await page.getByRole('heading',{name:'Relatório oficial Mercado Pago',exact:true}).waitFor({state:'visible'});
    await page.getByText('Processado',{exact:true}).waitFor({state:'visible',timeout:30000});
    await page.getByRole('button',{name:'Ver linhas',exact:true}).first().click();
    await page.getByText('Linhas do demonstrativo (até 200)',{exact:true}).waitFor({state:'visible',timeout:30000});
    await browser.close();

    console.log('MVP13BC_FULLSTACK_E2E_PASS');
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
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
})();

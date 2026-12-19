'use strict';

// All infrastructure, identities, payment events and prices are disposable fixtures.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { chromium } = require('@playwright/test');
const { docker, psql } = require('./lib/disposable-db.cjs');

const root = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pedehub-real-billing-'));
const out = path.join(root, 'test-results', 'commercial-billing-real');
const prefix = 'pedehub-billing-e2e-' + process.pid;
const db = prefix + '-db';
const auth = prefix + '-auth';
const rest = prefix + '-rest';
const database = 'billing_e2e';
const ports = { auth: 56341, rest: 56342, proxy: 56343, api: 56344, merchant: 56345 };
const url = (port) => 'http://127.0.0.1:' + port;
const secret = crypto.randomBytes(32).toString('hex');
const dbPass = crypto.randomBytes(20).toString('hex');
const password = crypto.randomBytes(18).toString('hex');
const owned = [];
const children = [];
const evidence = [];
let networkCreated = false;
let proxy;
let browser;

function passed(step, details = {}) {
  console.log('[BILLING E2E] ' + step);
  evidence.push({ step, ...details });
}
const sql = (query) => psql(db, database, query).trim();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const code = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function jwt(role) {
  const value = code({ alg: 'HS256', typ: 'JWT' }) + '.' + code({
    role, iss: 'supabase', exp: Math.floor(Date.now() / 1000) + 3600,
  });
  return value + '.' + crypto.createHmac('sha256', secret).update(value).digest('base64url');
}
const anon = jwt('anon');
const service = jwt('service_role');

function envFile(name, values) {
  const filename = path.join(tmp, name);
  fs.writeFileSync(filename, Object.entries(values).map(([key, value]) => key + '=' + value).join('\n') + '\n', { mode: 0o600 });
  return filename;
}

async function ready(check, label) {
  for (let attempt = 0; attempt < 230; attempt++) {
    try { if (await check()) return; } catch {}
    await pause(500);
  }
  throw new Error(label + ' indisponível no loopback');
}
function startContainer(name, args, expose = false) {
  docker(['run', '--pull=never', '-d', '--name', name, '--network', prefix, ...args]);
  owned.push(name);
  if (expose) docker(['network', 'connect', 'bridge', name]);
}

function launch(args, cwd, overrides) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(SUPABASE_|NEXT_PUBLIC_|ASSISTANCE_|DATABASE_URL$|NINE9FOOD_|FINANCE_|INTEGRATIONS_|CORS_|MERCADO_PAGO_|VERCEL_|NODE_OPTIONS$)/i.test(key)));
  const child = spawn(process.execPath, args, { cwd, env: { ...env, ...overrides }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  children.push(child);
  let tail = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { tail = (tail + chunk).slice(-3500); });
  return { child, tail: () => tail.replaceAll(anon, '[fixture]').replaceAll(service, '[fixture]') };
}

async function api(route, token, body, status = body ? 201 : 200, tenant) {
  const response = await fetch(url(ports.api) + '/api' + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...(tenant && { 'x-tenant-id': tenant }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const data = await response.json();
  assert.equal(response.status, status, route + ' → ' + JSON.stringify(data));
  return data;
}

function totp(base32) {
  const key = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...base32.replaceAll('=', '').toUpperCase()].map((char) => key.indexOf(char).toString(2).padStart(5, '0')).join('');
  const raw = Buffer.from(bits.match(/.{8}/g).map((byte) => Number.parseInt(byte, 2)));
  const time = Buffer.alloc(8);
  time.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hash = crypto.createHmac('sha1', raw).update(time).digest();
  return String((hash.readUInt32BE(hash[hash.length - 1] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}

async function startStack() {
  docker(['network', 'create', '--internal', prefix]);
  networkCreated = true;
  startContainer(db, ['--tmpfs', '/var/lib/postgresql/data:rw,size=768m', '-e', 'POSTGRES_PASSWORD=' + dbPass, 'supabase/postgres:17.11.0.011']);
  let streak = 0;
  await ready(() => {
    try { streak = docker(['exec', db, 'pg_isready', '-h', '127.0.0.1', '-U', 'supabase_admin']).includes('accepting') ? streak + 1 : 0; }
    catch { streak = 0; }
    return streak >= 3;
  }, 'PostgreSQL');
  assert.match(psql(db, 'postgres', 'SHOW server_version;').trim(), /^17\.11/);
  docker(['exec', db, 'createdb', '-U', 'supabase_admin', database]);
  sql(docker(['exec', db, 'pg_dump', '-s', '-U', 'supabase_admin', '-n', 'auth', 'postgres']));
  sql(`ALTER ROLE supabase_auth_admin PASSWORD '${dbPass}';
    CREATE ROLE billing_e2e_auth LOGIN NOINHERIT PASSWORD '${dbPass}';
    GRANT anon, authenticated, service_role TO billing_e2e_auth;
    CREATE SCHEMA storage;
    CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text,name text,owner uuid,metadata jsonb);
    CREATE SCHEMA extensions;
    ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO service_role;
    ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;`);
  const folder = path.join(root, 'supabase/migrations');
  const migrations = fs.readdirSync(folder).filter((file) => file.endsWith('.sql')).sort();
  sql(migrations.map((file) => fs.readFileSync(path.join(folder, file), 'utf8').replace(/^\uFEFF/, '')).join('\n'));
  sql(fs.readFileSync(path.join(root, 'scripts/postgis/commercial-p1-local-grants.sql'), 'utf8'));
  startContainer(auth, ['--env-file', envFile('auth.env', {
    GOTRUE_API_HOST: '0.0.0.0', GOTRUE_API_PORT: 9999, API_EXTERNAL_URL: url(ports.proxy),
    GOTRUE_DB_DRIVER: 'postgres', GOTRUE_DB_DATABASE_URL: 'postgres://supabase_auth_admin:' + dbPass + '@' + db + ':5432/' + database,
    GOTRUE_SITE_URL: url(ports.merchant), GOTRUE_JWT_SECRET: secret, GOTRUE_JWT_AUD: 'authenticated',
    GOTRUE_JWT_DEFAULT_GROUP_NAME: 'authenticated', GOTRUE_JWT_ADMIN_ROLES: 'service_role',
    GOTRUE_EXTERNAL_EMAIL_ENABLED: 'true', GOTRUE_MAILER_AUTOCONFIRM: 'true', GOTRUE_DISABLE_SIGNUP: 'false',
    GOTRUE_MFA_TOTP_ENROLL_ENABLED: 'true', GOTRUE_MFA_TOTP_VERIFY_ENABLED: 'true',
  }), '-p', '127.0.0.1:' + ports.auth + ':9999', 'supabase/gotrue:v2.197.0'], true);
  startContainer(rest, ['--env-file', envFile('rest.env', {
    PGRST_DB_URI: 'postgres://billing_e2e_auth:' + dbPass + '@' + db + ':5432/' + database,
    PGRST_DB_SCHEMAS: 'public', PGRST_DB_ANON_ROLE: 'anon', PGRST_JWT_SECRET: secret,
  }), '-p', '127.0.0.1:' + ports.rest + ':3000', 'postgrest/postgrest:v14.18'], true);

  proxy = http.createServer((req, res) => {
    const matched = /^\/(auth|rest)\/v1(?=\/|\?|$)/.exec(req.url);
    if (!matched) { res.writeHead(404).end(); return; }
    const cors = {
      'Access-Control-Allow-Origin': url(ports.merchant),
      'Access-Control-Allow-Headers': req.headers['access-control-request-headers'] || 'authorization,apikey,content-type,x-client-info',
      'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      'Access-Control-Allow-Credentials': 'true',
      Vary: 'Origin',
    };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors).end(); return; }
    const upstream = http.request({ hostname: '127.0.0.1', port: ports[matched[1]],
      path: req.url.slice(matched[0].length) || '/', method: req.method, headers: req.headers }, (result) => {
      // GoTrue and PostgREST can supply their own CORS headers. Emit one origin for the browser.
      const headers = Object.fromEntries(Object.entries(result.headers).filter(([name]) =>
        !/^access-control-|^vary$/i.test(name)));
      res.writeHead(result.statusCode, { ...headers, ...cors });
      result.pipe(res);
    });
    upstream.on('error', () => res.writeHead(502).end());
    req.pipe(upstream);
  });
  await new Promise((resolve, reject) => proxy.once('error', reject).listen(ports.proxy, '127.0.0.1', resolve));
  await ready(async () => (await fetch(url(ports.proxy) + '/auth/v1/health')).ok, 'GoTrue');
  await ready(async () => (await fetch(url(ports.proxy) + '/rest/v1/', { headers: { authorization: 'Bearer ' + service } })).ok, 'PostgREST');

  const vars = {
    SUPABASE_URL: url(ports.proxy), SUPABASE_PUBLISHABLE_KEY: anon, SUPABASE_ANON_KEY: anon,
    SUPABASE_SECRET_KEY: service, SUPABASE_SERVICE_ROLE_KEY: service,
  };
  const server = launch([path.join(root, 'apps/api/dist/main.js')], tmp, {
    ...vars, PORT: String(ports.api), NODE_ENV: 'test', APP_ENV: 'local',
    CORS_ORIGINS: url(ports.merchant), INTEGRATIONS_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
    INTEGRATIONS_WORKER_ENABLED: 'false', FINANCE_LEDGER_POSTING_ENABLED: 'false',
  });
  try { await ready(async () => (await fetch(url(ports.api) + '/api/health')).ok, 'API NestJS'); }
  catch (error) { throw new Error(error.message + '\n' + server.tail()); }
  passed('PostgreSQL 17.11 + GoTrue + PostgREST + API NestJS', { migrations: migrations.length });
}

async function main() {
  await startStack();
  const { createClient } = require(path.join(root, 'apps/api/node_modules/@supabase/supabase-js'));
  const client = (key) => createClient(url(ports.proxy), key, { auth: { persistSession: false, autoRefreshToken: false } });
  const adminAuth = client(service);
  async function login(name) {
    const email = name + '@example.test';
    const created = await adminAuth.auth.admin.createUser({ email, password, email_confirm: true });
    assert.ifError(created.error);
    const sdk = client(anon);
    const signed = await sdk.auth.signInWithPassword({ email, password });
    assert.ifError(signed.error);
    return { sdk, id: signed.data.user.id, session: signed.data.session, email };
  }
  const staff = await login('platform-billing');
  const merchant = await login('merchant-billing');
  const outsider = await login('merchant-outside');
  sql(`INSERT INTO public.platform_users(user_id,email,full_name,role,status)
    VALUES ('${staff.id}','${staff.email}','Operador da fixture','platform_owner','active');`);
  await api('/platform/plans/simulate', staff.session.access_token, {}, 403);
  const enroll = await staff.sdk.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'Billing local' });
  assert.ifError(enroll.error);
  const verified = await staff.sdk.auth.mfa.challengeAndVerify({ factorId: enroll.data.id, code: totp(enroll.data.totp.secret) });
  assert.ifError(verified.error);
  const token = verified.data.access_token;
  passed('AAL1 rejeitado e MFA TOTP AAL2 verificado');

  const competence = (delta) => {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + delta, 1)).toISOString().slice(0,7);
  };
  const sourceMonth = competence(-3);
  const creditMonth = competence(-2);
  const nextMonth = competence(-1);
  const before = competence(-4) + '-05T12:00:00Z';
  const tiers = [300001, 600001, 1000001, 2000001, null].map((upToCents, i) =>
    ({ fromCents: [0,300001,600001,1000001,2000001][i], upToCents, monthlyFeeCents: [8000,16000,24000,32000,45000][i] }));
  const eligibleRevenueRule = { ruleVersion: 2, originSemantics: 'independent', includedOrigins: ['storefront','pos'], timezone: 'America/Sao_Paulo' };
  const terms = { model: 'revenue_tier_hybrid', tiers, eligibleRevenueRule, moduleKeys: ['core_saas','catalog','orders'],
    effectiveFrom: before, activationMode: 'draft', changeReason: 'Condições comerciais de teste' };
  const plan = await api('/platform/plans', token, { ...terms, name: 'Plano E2E cinco faixas', code: 'billing_e2e' });
  const { activationMode, changeReason, ...pricing } = terms;
  const simulation = await api('/platform/plans/simulate', token, {
    plan: { ...pricing, planCode: 'billing_e2e', version: 1 },
    amounts: [{ origin: 'storefront', subtotalCents: 300001 }, { origin: 'ifood', subtotalCents: 2000000 }],
  });
  assert.equal(simulation.invoice.subtotalCents, 16000);
  assert.equal(simulation.revenue.eligibleCents, 300001);
  await api('/platform/plans/' + plan.plan.id + '/versions/' + plan.version.id + '/activate', token, { reason: 'Publicação contratual da fixture' });
  passed('Plano de cinco faixas criado, canais independentes simulados e versão publicada');

  const registered = await api('/onboarding', merchant.session.access_token,
    { tenant: { name: 'Loja de teste billing', slug: 'loja-billing-e2e' }, store: { name: 'Loja central', slug: 'central', phone: '11955550102' } });
  const foreign = await api('/onboarding', outsider.session.access_token,
    { tenant: { name: 'Empresa sem acesso', slug: 'empresa-isolada-e2e' }, store: { name: 'Loja externa', slug: 'externa', phone: '11955550103' } });
  const tenant = registered.tenant.id;
  const storeId = registered.store.id;
  await api('/billing/subscription-overview', outsider.session.access_token, undefined, 403, tenant);
  await api('/platform/billing/reconciliation', merchant.session.access_token, undefined, 403);
  const subscriptionRoute = '/platform/tenants/' + tenant + '/subscription';
  const contract = await api(subscriptionRoute, token, {
    action: 'change_plan', planVersionId: plan.version.id, effectiveMode: 'immediate', reason: 'Contratação assistida de teste',
  });
  assert.equal(contract.plan_version_id, plan.version.id);

  // Seed the chronology of the already created contract and the historical order inputs.
  sql(`UPDATE public.subscriptions SET created_at = '${before}', current_period_start = '${before}' WHERE id = '${contract.id}';
    UPDATE public.subscription_events SET created_at = '${before}' WHERE subscription_id = '${contract.id}';
    INSERT INTO public.customers(tenant_id,name,phone) VALUES ('${tenant}','Cliente sintético','11955550101');`);
  const addOrder = (month, n, {
    origin = 'storefront', cents = 300001, orderTenant = tenant, orderStore = storeId,
  } = {}) => sql(`INSERT INTO public.orders(tenant_id,store_id,customer_id,order_number,
    idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,total_cents,
    payment_method,payment_status,operational_status,created_at)
    SELECT '${orderTenant}','${orderStore}',id,${n},gen_random_uuid(),repeat('a',64),'${origin}','pickup','Cliente sintético',
      '11955550101',${cents},${cents},'cash','paid','delivered','${month}-14T12:00:00Z'
    FROM public.customers WHERE tenant_id = '${orderTenant}' RETURNING id;`);
  const order = addOrder(sourceMonth, 1, { cents: 300000 });
  const secondOrder = addOrder(sourceMonth, 5, { cents: 100 });
  const excluded = addOrder(sourceMonth, 3, { origin: 'ifood' });
  addOrder(creditMonth, 2);
  addOrder(nextMonth, 4);
  const emit = (month, status = 201) => api('/platform/billing/generate', token, { tenantId: tenant, competence: month }, status);
  const firstPair = await Promise.all([emit(sourceMonth), emit(sourceMonth)]);
  const invoice = firstPair[0].invoiceId;
  assert.equal(firstPair[1].invoiceId, invoice);
  assert.equal(firstPair[0].totalCents, 16000);
  await api('/platform/billing/invoices/' + invoice + '/review', token, {
    action: 'set_payment_instructions', paymentInstructions: 'Procedimento aprovado para a fixture', reason: 'Instrução local verificada',
  });
  const beforePay = await api('/billing/subscription-overview', merchant.session.access_token, undefined, 200, tenant);
  assert.equal(beforePay.invoices.find((row) => row.id === invoice).payment_instructions, 'Procedimento aprovado para a fixture');
  assert.ok(!(await api('/billing/subscription-overview', outsider.session.access_token, undefined, 200, foreign.tenant.id)).invoices.some((row) => row.id === invoice));
  const manual = { action: 'mark_paid', manualReceivedCents: 16000, manualEvidenceRef: 'E2E-EXTRATO-01', reason: 'Conferido na fixture descartável' };
  const review = '/platform/billing/invoices/' + invoice + '/review';
  await api(review, token, { ...manual, manualReceivedCents: 15999 }, 409);
  const paid = await Promise.all([api(review, token, manual), api(review, token, manual)]);
  assert.equal(paid[0].paid_at, paid[1].paid_at);
  assert.equal(sql(`SELECT count(*) FROM public.platform_audit_logs WHERE entity_id = '${invoice}' AND action = 'SAAS_INVOICE_MARK_PAID';`), '1');
  const original = sql(`SELECT row_to_json(i)::text FROM public.saas_invoices i WHERE id = '${invoice}';`);
  passed('Contratação, apuração, emissão concorrente, consulta e baixa auditada', { invoice, competence: sourceMonth, totalCents: 16000 });

  sql(`INSERT INTO public.payment_records(tenant_id,order_id,method,status,amount_cents)
    VALUES ('${tenant}','${order}','cash','paid',300001), ('${tenant}','${excluded}','cash','paid',300001), ('${tenant}','${secondOrder}','cash','paid',100);`);
  const refund = sql(`INSERT INTO public.payment_events(tenant_id,store_id,order_id,action,method,amount_cents,created_at)
    VALUES ('${tenant}','${storeId}','${order}','refund','cash',30,'${creditMonth}-08T12:00:00Z') RETURNING id;`);
  const sameOrderRefund = sql(`INSERT INTO public.payment_events(tenant_id,store_id,order_id,action,method,amount_cents,created_at)
    VALUES ('${tenant}','${storeId}','${order}','refund','cash',30,'${creditMonth}-09T12:00:00Z') RETURNING id;`);
  const nextRefund = sql(`INSERT INTO public.payment_events(tenant_id,store_id,order_id,action,method,amount_cents,created_at)
    VALUES ('${tenant}','${storeId}','${secondOrder}','refund','cash',60,'${creditMonth}-10T12:00:00Z') RETURNING id;`);
  const firstAssessment = { refundEventId: refund, creditCents: 0, evidenceRef: 'E2E-REAPURACAO-01', reason: 'Apuração do primeiro estorno parcial' };
  const creditRequest = { refundEventId: nextRefund, creditCents: 8000, evidenceRef: 'E2E-REAPURACAO-01', reason: 'Estornos acumulados cruzam a faixa' };
  const creditRoute = '/platform/billing/invoices/' + invoice + '/refund-credits';
  const assessments = await Promise.all([api(creditRoute, token, firstAssessment), api(creditRoute, token, firstAssessment)]);
  assert.ok(assessments.every((item) => item.assessed && item.creditCents === 0));
  assert.equal(sql(`SELECT count(*) FROM public.saas_refund_assessments WHERE refund_event_id = '${refund}';`), '1');
  assert.equal(sql(`SELECT count(*) FROM public.saas_refund_credits WHERE refund_event_id = '${refund}';`), '0');
  const anotherAssessment = await api(creditRoute, token, { ...firstAssessment, refundEventId: sameOrderRefund });
  assert.equal(anotherAssessment.creditCents, 0);
  const excludedRefund = sql(`INSERT INTO public.payment_events(tenant_id,store_id,order_id,action,method,amount_cents,created_at)
    VALUES ('${tenant}','${storeId}','${excluded}','refund','cash',1,'${creditMonth}-08T12:00:00Z') RETURNING id;`);
  const excludedRequest = await api(creditRoute, token, { ...creditRequest, refundEventId: excludedRefund }, 409);
  assert.match(excludedRequest.message, /não contribuiu/);
  await api(creditRoute, token, { ...creditRequest, creditCents: 4000 }, 409);
  await api(creditRoute, token, { ...creditRequest, creditCents: 8001 }, 409);
  const credits = await Promise.all([api(creditRoute, token, creditRequest), api(creditRoute, token, creditRequest)]);
  assert.equal(credits[0].id, credits[1].id);
  assert.equal(credits[0].available_from, creditMonth);
  await api(creditRoute, token, { ...creditRequest, creditCents: 1 }, 409);

  sql(`INSERT INTO public.subscription_addons(subscription_id,tenant_id,addon_code,addon_name,monthly_fee_cents,
      status,activated_at,canceled_at)
    VALUES ('${contract.id}','${tenant}','additional_legacy','Adicional histórico sem trilha',1000,
      'canceled','${before}','${creditMonth}-06T12:00:00Z');`);
  const conflict = await emit(creditMonth, 409);
  assert.equal(conflict.code, 'BILLING_RECONCILIATION_REQUIRED');
  assert.equal(sql(`SELECT count(*) FROM public.saas_invoices WHERE tenant_id = '${tenant}' AND competence = '${creditMonth}';`), '0');
  const queue = await api('/platform/billing/reconciliation', token);
  assert.ok(queue.items.some((item) => item.id === conflict.reconciliationId));
  const foreignSubscription = sql(`SELECT id FROM public.subscriptions WHERE tenant_id = '${foreign.tenant.id}';`);
  const decisionRoute = '/platform/billing/reconciliation/' + conflict.reconciliationId + '/resolve';
  await api(decisionRoute, token, {
    action: 'attest', reason: 'Tentativa de vinculação cruzada da fixture', evidenceRef: 'E2E-ISOLAMENTO-01',
    snapshot: { subscriptionId: foreignSubscription, planVersionId: plan.version.id, addOnCodes: [], wholePeriodVerified: true },
  }, 409);
  await api(decisionRoute, token, {
    action: 'attest', reason: 'Contrato histórico conferido na fixture', evidenceRef: 'E2E-CONTRATO-01',
    snapshot: { subscriptionId: contract.id, planVersionId: plan.version.id, addOnCodes: [], wholePeriodVerified: true },
  });
  const absent = await api('/platform/billing/generate', token, { tenantId: foreign.tenant.id, competence: sourceMonth }, 409);
  await api('/platform/billing/reconciliation/' + absent.reconciliationId + '/resolve', token, {
    action: 'waive', evidenceRef: 'E2E-SEM-COBERTURA-01', reason: 'Cobertura histórica inexistente na fixture',
  });
  await api('/platform/billing/generate', token, { tenantId: foreign.tenant.id, competence: sourceMonth }, 409);
  assert.equal(sql(`SELECT count(*) FROM public.saas_invoices WHERE tenant_id = '${foreign.tenant.id}';`), '0');
  const second = await emit(creditMonth);
  assert.equal(second.totalCents, 8000);
  assert.equal(second.refundCreditCents, 8000);
  const initialRevision = await api('/platform/billing/generate', token, {
    tenantId: tenant, competence: creditMonth, recalculate: true, reason: 'Validar preservação do crédito da fixture',
  });

  assert.equal(initialRevision.totalCents, 8000);
  await api('/platform/billing/invoices/' + initialRevision.invoiceId + '/review', token, {
    action: 'void', reason: 'Validar anulação e liberação do crédito',
  });
  await api('/platform/billing/generate', token, {
    tenantId: tenant, competence: creditMonth, recalculate: true, reason: 'Sem autorização explícita de substituição',
  }, 409);
  const nextInvoice = await emit(nextMonth);
  assert.equal(nextInvoice.totalCents, 8000);
  assert.equal(nextInvoice.refundCreditCents, 8000);
  const replacementRequest = {
    tenantId: tenant, competence: creditMonth, replaceVoidedInvoiceId: initialRevision.invoiceId,
    reason: 'Substituir expressamente a fatura anulada da fixture',
  };
  const [newRevision, replay] = await Promise.all([
    api('/platform/billing/generate', token, replacementRequest),
    api('/platform/billing/generate', token, replacementRequest),
  ]);
  assert.equal(newRevision.invoiceId, replay.invoiceId);
  assert.equal(newRevision.revision, initialRevision.revision + 1);
  assert.equal(newRevision.totalCents, 16000);
  assert.equal(newRevision.refundCreditCents, 0);
  assert.equal(sql(`SELECT status FROM public.saas_invoices WHERE id = '${initialRevision.invoiceId}';`), 'voided');
  assert.equal(sql(`SELECT count(*) FROM public.platform_audit_logs WHERE entity_id = '${newRevision.invoiceId}' AND action = 'SAAS_VOIDED_INVOICE_REPLACED';`), '1');
  assert.equal(sql(`SELECT count(*) FROM public.saas_invoice_lines WHERE invoice_id = '${nextInvoice.invoiceId}' AND code = 'refund_credit';`), '1');
  const revised = nextInvoice;
  assert.equal(sql(`SELECT row_to_json(i)::text FROM public.saas_invoices i WHERE id = '${invoice}';`), original);
  passed('Estorno pós-fechamento, crédito único, conciliação atestada e revisão', { creditId: credits[0].id, competence: creditMonth, invoice: revised.invoiceId });

  const replacement = await api('/platform/plans/' + plan.plan.id + '/versions', token, { ...terms, activationMode: 'active' });
  await api(subscriptionRoute, token, { action: 'change_plan', planVersionId: replacement.id, effectiveMode: 'period_end', reason: 'Mudança agendada da fixture' });
  await api(subscriptionRoute, token, { action: 'apply_scheduled_change', reason: 'Aplicação antes de vencer' }, 409);
  sql(`UPDATE public.subscriptions SET scheduled_change_effective_at = now() - interval '1 minute' WHERE id = '${contract.id}';`);
  const changed = await api(subscriptionRoute, token, { action: 'apply_scheduled_change', reason: 'Aplicação na vigência ajustada da fixture' });
  assert.equal(changed.plan_version_id, replacement.id);
  assert.equal(sql(`SELECT plan_version_id FROM public.saas_invoices WHERE id = '${invoice}';`), plan.version.id);
  passed('Mudança agendada, bloqueio antecipado, preservação da versão histórica e isolamento multi-tenant');

  const foreignRoute = '/platform/tenants/' + foreign.tenant.id + '/subscription';
  const oldContract = await api(foreignRoute, token, {
    action: 'change_plan', planVersionId: replacement.id, effectiveMode: 'immediate', reason: 'Vínculo histórico local',
  });
  sql(`UPDATE public.subscriptions SET created_at = '${before}', current_period_start = '${before}' WHERE id = '${oldContract.id}';`);
  await api(foreignRoute, token, { action: 'cancel', reason: 'Cancelar a assinatura no cenário histórico' });
  await api(foreignRoute, token, { action: 'reactivate', reason: 'Reativar após período sem cobertura' });
  sql(`UPDATE public.subscription_events SET created_at = CASE event_type
      WHEN 'canceled' THEN '${sourceMonth}-15T12:00:00Z'::timestamptz ELSE '${nextMonth}-15T12:00:00Z'::timestamptz END
    WHERE subscription_id = '${oldContract.id}' AND event_type IN ('canceled','reactivated');`);
  const historicalGap = await api('/platform/billing/generate', token, {
    tenantId: foreign.tenant.id, competence: creditMonth,
  }, 409);
  assert.match(historicalGap.message, /cancelada durante toda/);
  const partial = await api('/platform/billing/generate', token, {
    tenantId: foreign.tenant.id, competence: nextMonth,
  }, 409);
  assert.equal(partial.code, 'BILLING_RECONCILIATION_REQUIRED');
  const originalEntitlements = await api('/entitlements', merchant.session.access_token, undefined, 200, tenant);
  await api('/platform/plans/' + plan.plan.id + '/versions/' + replacement.id + '/retire', token, {
    reason: 'Encerrar oferta preservando o contrato atual',
  });
  const listed = await api('/platform/plans', token);
  assert.equal(listed.plans.find((item) => item.id === plan.plan.id).is_active, false);
  const afterRetirement = await api('/entitlements', merchant.session.access_token, undefined, 200, tenant);
  assert.deepEqual(afterRetirement.activeModules, originalEntitlements.activeModules);
  assert.equal(sql(`SELECT plan_version_id FROM public.subscriptions WHERE id = '${contract.id}';`), replacement.id);
  passed('Cancelamento, reativação, lacunas auditadas e aposentadoria sem perda de entitlements');

  const legacyIdentity = await login('merchant-legacy-billing');
  const legacy = await api('/onboarding', legacyIdentity.session.access_token, {
    tenant: { name: 'Loja legada', slug: 'loja-legada-e2e' }, store: { name: 'Loja legada', slug: 'legada', phone: '11955550109' },
  });
  const legacyRule = { ...eligibleRevenueRule };
  delete legacyRule.originSemantics;
  const legacyPlan = await api('/platform/plans', token, {
    ...terms, eligibleRevenueRule: legacyRule, activationMode: 'active', name: 'Plano legado', code: 'billing_legacy_e2e',
  });
  const legacyContract = await api('/platform/tenants/' + legacy.tenant.id + '/subscription', token, {
    action: 'change_plan', planVersionId: legacyPlan.version.id, effectiveMode: 'immediate', reason: 'Vincular plano legado',
  });
  sql(`UPDATE public.subscriptions SET created_at = '${before}', current_period_start = '${before}' WHERE id = '${legacyContract.id}';
    UPDATE public.subscription_events SET created_at = '${before}' WHERE subscription_id = '${legacyContract.id}';
    INSERT INTO public.customers(tenant_id,name,phone) VALUES ('${legacy.tenant.id}','Cliente sintético','11955550101');`);
  const legacyOrder = addOrder(sourceMonth, 1, { cents: 300002, orderTenant: legacy.tenant.id, orderStore: legacy.store.id });
  const legacyRefund = sql(`INSERT INTO public.payment_records(tenant_id,order_id,method,status,amount_cents)
    VALUES ('${legacy.tenant.id}','${legacyOrder}','cash','paid',300002);
    INSERT INTO public.payment_events(tenant_id,store_id,order_id,action,method,amount_cents,created_at)
    VALUES ('${legacy.tenant.id}','${legacy.store.id}','${legacyOrder}','refund','cash',1,'${creditMonth}-08T12:00:00Z') RETURNING id;`);
  const legacyInvoice = await api('/platform/billing/generate', token, { tenantId: legacy.tenant.id, competence: sourceMonth });
  assert.equal(legacyInvoice.totalCents, 16000);
  await api('/platform/billing/invoices/' + legacyInvoice.invoiceId + '/review', token, manual);
  const duplicateRefund = await api('/platform/billing/invoices/' + legacyInvoice.invoiceId + '/refund-credits',
    token, { ...creditRequest, refundEventId: legacyRefund }, 409);
  assert.match(duplicateRefund.message, /já foi considerado/);
  passed('Estorno de canal excluído e estorno legado já apurado rejeitados');

  const merchantDir = path.join(root, 'apps/merchant-web');
  const nextCli = path.join(merchantDir, 'node_modules/next/dist/bin/next');
  const merchantEnv = {
    NEXT_PUBLIC_SUPABASE_URL: url(ports.proxy), NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: anon,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: anon, NEXT_PUBLIC_API_URL: url(ports.api) + '/api',
    ASSISTANCE_API_URL: url(ports.api) + '/api', NEXT_TELEMETRY_DISABLED: '1',
  };
  const build = launch([nextCli, 'build'], merchantDir, merchantEnv);
  await new Promise((resolve, reject) => {
    build.child.once('error', reject);
    build.child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error('Build do Merchant Web falhou.\n' + build.tail()));
    });
  });
  passed('Build de produção do Merchant Web para a fixture real');
  const website = launch([nextCli, 'start', '-H', '127.0.0.1', '-p', String(ports.merchant)], merchantDir, merchantEnv);
  try { await ready(async () => (await fetch(url(ports.merchant) + '/login')).ok, 'Merchant Web'); }
  catch (error) { throw new Error(error.message + '\n' + website.tail()); }
  try { browser = await chromium.launch({ headless: true }); }
  catch { browser = await chromium.launch({ headless: true, channel: 'msedge' }); }
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  // Load the genuine GoTrue session into the cookie storage used by Supabase SSR.
  // The Merchant middleware and API still validate this session normally.
  const cookie = 'base64-' + Buffer.from(JSON.stringify(merchant.session)).toString('base64url');
  const chunks = cookie.match(/.{1,3000}/g);
  await page.context().addCookies(chunks.map((value, index) => ({
    name: chunks.length === 1 ? 'sb-127-auth-token' : 'sb-127-auth-token.' + index,
    value, url: url(ports.merchant), sameSite: 'Lax',
  })));
  await page.addInitScript(({ tenant, storeId }) => {
    localStorage.setItem('saas_tenant_id', tenant);
    localStorage.setItem('saas_store_id', storeId);
  }, { tenant, storeId });

  const browserRequests = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && /CORS|net::ERR/.test(message.text())) browserRequests.push(message.text());
  });
  page.on('response', (result) => {
    const requestUrl = new URL(result.url());
    if ([String(ports.api), String(ports.proxy)].includes(requestUrl.port)) {
      browserRequests.push(`${result.request().method()} ${requestUrl.pathname} ${result.status()}`);
    }
  });
  page.on('requestfailed', (request) => {
    const requestUrl = new URL(request.url());
    if ([String(ports.api), String(ports.proxy)].includes(requestUrl.port)) {
      browserRequests.push(`${request.method()} ${requestUrl.pathname} ${request.failure()?.errorText}`);
    }
  });
  const commercialResponse = page.waitForResponse((response) => response.url() === url(ports.api) + '/api/billing/subscription-overview'
    && response.status() === 200, { timeout: 75_000 }).catch((error) => error);
  const loaded = await page.goto(url(ports.merchant) + '/settings/billing', { waitUntil: 'domcontentloaded', timeout: 120_000 });
  assert.equal(new URL(loaded.url()).pathname, '/settings/billing', 'Middleware deve validar a sessão real do GoTrue');
  const response = await commercialResponse;
  if (response instanceof Error) {
    const body = await page.locator('body').innerText({ timeout: 10_000 }).catch(() => '');
    throw new Error(`${response.message}\n${browserRequests.join('\n')}\n${body.slice(0, 1500)}`);
  }
  const observed = await response.json();
  assert.equal(observed.invoices.find((row) => row.id === revised.invoiceId).total_cents, 8000);
  assert.ok(!JSON.stringify(observed).includes('E2E-EXTRATO-01'));
  await page.getByRole('heading', { name: 'Meu plano e assinatura' }).waitFor({ timeout: 60_000 });
  const invoiceCard = page.locator('details').filter({ hasText: revised.invoiceNumber });
  await invoiceCard.locator('summary').click();
  await invoiceCard.getByText('Crédito por estorno', { exact: false }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2));
  fs.mkdirSync(out, { recursive: true });
  await page.screenshot({ path: path.join(out, 'merchant-390px.png'), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.screenshot({ path: path.join(out, 'merchant-desktop.png'), fullPage: true });
  passed('Merchant Web consumiu a API real e exibiu o crédito em 390 px e desktop');
  fs.writeFileSync(path.join(out, 'resultado.json'), JSON.stringify({ status: 'passed', steps: evidence }, null, 2) + '\n');
}

main().catch((error) => {
  const message = String(error.stderr || error.stack || error).replaceAll(dbPass, '[fixture]').replaceAll(secret, '[fixture]')
    .replaceAll(anon, '[fixture]').replaceAll(service, '[fixture]').replaceAll(password, '[fixture]');
  console.error(message);
  process.exitCode = 1;
}).finally(async () => {
  await browser?.close();
  for (const child of children.reverse()) {
    if (child.exitCode !== null) continue;
    if (process.platform === 'win32') spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    else child.kill();
  }
  proxy?.close();
  for (const container of owned.reverse()) docker(['rm', '-f', container]);
  if (networkCreated) docker(['network', 'rm', prefix]);
  for (const name of ['auth.env','rest.env']) fs.rmSync(path.join(tmp, name), { force: true });
  fs.rmdirSync(tmp);
});

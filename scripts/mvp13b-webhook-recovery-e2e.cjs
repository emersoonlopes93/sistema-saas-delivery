// Disposable, local-only E2E harness for the compiled webhook recovery runner.
// It deliberately starts PostgREST and a Mercado Pago simulator on loopback only.
const { execFileSync, spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '..');
const names = { db: 'saas-mvp13b-runner-db', rest: 'saas-mvp13b-runner-rest', net: 'saas-mvp13b-runner-net' };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'saas-mvp13b-runner-'));
const password = crypto.randomBytes(24).toString('hex');
const jwtSecret = crypto.randomBytes(32).toString('hex');
const paymentKey = crypto.randomBytes(32).toString('hex');
const ports = { rest: 56542, proxy: 56543, provider: 56544 };
const base64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const jwt = role => { const h = base64({ alg: 'HS256', typ: 'JWT' }); const p = base64({ role, iss: 'supabase', iat: Math.floor(Date.now()/1000), exp: Math.floor(Date.now()/1000)+3600 }); return `${h}.${p}.${crypto.createHmac('sha256', jwtSecret).update(`${h}.${p}`).digest('base64url')}`; };
const serviceJwt = jwt('service_role');
let proxy; let provider; const created = []; let networkCreated = false; const activeChildren = new Set(); const chargeOrders = new Map([['runner-charge', '00000000-0000-4000-8000-000000000004']]);
const run = (args, input) => execFileSync('docker', args, { cwd: root, encoding: 'utf8', input, stdio: ['pipe','pipe','pipe'] });
const docker = (...args) => run(args).trim();
const sql = statement => run(['exec','-i',names.db,'psql','-X','-q','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d','audit'], statement);
const sqlScalar = statement => run(['exec','-i',names.db,'psql','-X','-q','-t','-A','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d','audit'], statement).trim();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function ready(check, label) { for (let i=0;i<80;i++) { try { if (await check()) return; } catch {} await wait(250); } throw Error(`${typeof label === 'function' ? label() : label} not ready`); }
function localEnv(extra) { const env={...process.env}; for(const key of Object.keys(env)) if(/^(SUPABASE_|MERCADO_PAGO_|PAYMENTS_ENCRYPTION_|INTEGRATIONS_ENCRYPTION_)/.test(key)) delete env[key]; return {...env,...extra}; }
function startHttp(handler, port) { return new Promise(resolve => { const server=http.createServer(handler); server.listen(port, '127.0.0.1', () => resolve(server)); }); }
function requestProxy(req,res) { const target = { hostname:'127.0.0.1', port:ports.rest, path:req.url.replace(/^\/rest\/v1/, '') || '/', method:req.method, headers:req.headers }; const upstream=http.request(target, upstreamRes => { res.writeHead(upstreamRes.statusCode || 500, upstreamRes.headers); upstreamRes.pipe(res); }); upstream.on('error', () => { res.writeHead(502); res.end(); }); req.pipe(upstream); }
function providerSimulator(req,res) {
  if (req.headers.authorization !== 'Bearer synthetic-seller-token') { res.writeHead(401, {'content-type':'application/json'}); return res.end(JSON.stringify({ message:'unauthorized' })); }
  if (req.url === '/users/me') return res.end(JSON.stringify({ id:'seller-sandbox', tags:['test_user'] }));
  if (req.url === '/v1/payments/runner-charge' || /^\/v1\/payments\/charge-[a-z0-9-]+$/.test(req.url)) {
    const id = req.url.split('/').pop();
    const orderId = chargeOrders.get(id) || '00000000-0000-4000-8000-000000000004';
    return res.end(JSON.stringify({ id, status:'approved', transaction_amount:10, currency_id:'BRL', payment_method_id:'pix', external_reference:orderId, collector_id:'seller-sandbox', live_mode:false, point_of_interaction:{ transaction_data:{} } }));
  }
  if (/^\/v1\/payments\/[a-z0-9-]+\/refunds$/.test(req.url)) return res.end(JSON.stringify([]));
  res.writeHead(404, {'content-type':'application/json'}); res.end(JSON.stringify({ message:'not found' }));
}
function spawnWorker(label, hooks) {
  let resolveDone;
  const done = new Promise(resolve => { resolveDone=resolve; });
    const hookEnv=hooks ? { NODE_ENV:'test', MVP13B_TEST_HOOKS:'enabled', MVP13B_TEST_HOOK_DIR:hooks.dir, MVP13B_TEST_HOOK_NONCE:hooks.nonce, ...(hooks.point ? { MVP13B_TEST_HOOK_POINT: hooks.point } : {}) } : {};
    const child=spawn(process.execPath,['apps/api/dist/pix-webhook-recovery.runner.js'], { cwd:root, env:localEnv({ SUPABASE_URL:`http://127.0.0.1:${ports.proxy}`, SUPABASE_SECRET_KEY:serviceJwt, SUPABASE_PUBLISHABLE_KEY:serviceJwt, MERCADO_PAGO_API_BASE_URL:`http://127.0.0.1:${ports.provider}`, PAYMENTS_ENCRYPTION_KEY:paymentKey, PIX_WEBHOOK_RECOVERY_LIMIT:'10', ...hookEnv }), stdio:['ignore','pipe','pipe'], windowsHide:true });
  activeChildren.add(child);
  let out='',err=''; child.stdout.on('data', x=>out+=x); child.stderr.on('data', x=>err+=x); child.on('close', (code, signal)=>{ activeChildren.delete(child); resolveDone({ label,pid:child.pid,code,signal,out:out.trim(),err:err.trim() }); });
  return { child, done };
}
function runWorker(label, hooks) { return spawnWorker(label,hooks).done; }
async function waitHook(dir, point, nonce) {
  const file=path.join(dir,`${point}.${nonce}.reached`), deadline=Date.now()+15000;
  while(Date.now()<deadline) { if(fs.existsSync(file)) return fs.readFileSync(file,'utf8').trim(); await wait(10); }
  throw Error(`hook timeout: ${point}`);
}
function releaseHook(dir, point, nonce) { fs.writeFileSync(path.join(dir,`${point}.${nonce}.release`),'release'); }
async function main() {
 try {
  for (const n of [names.db,names.rest]) if (docker('ps','-aq','--filter',`name=^/${n}$`)) throw Error(`pre-existing fixture resource ${n}`);
  if (docker('network','ls','-q','--filter',`name=^${names.net}$`)) throw Error('pre-existing fixture network');
  docker('network','create','--internal',names.net); networkCreated=true;
  docker('run','-d','--name',names.db,'--network',names.net,'--memory','1g','--tmpfs','/var/lib/postgresql/data:rw,size=768m','-e',`POSTGRES_PASSWORD=${password}`,'supabase/postgres:17.11.0.011'); created.push(names.db);
  await ready(() => { try { return docker('exec',names.db,'pg_isready','-h','127.0.0.1','-U','supabase_admin').includes('accepting connections'); } catch { return false; } }, 'PostgreSQL');
  docker('exec',names.db,'createdb','-U','supabase_admin','audit');
  sql(run(['exec',names.db,'pg_dump','-s','-U','supabase_admin','-n','auth','postgres']));
  sql(`CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE SCHEMA extensions; CREATE ROLE mvp13b_runner_auth LOGIN NOINHERIT PASSWORD '${password}'; GRANT anon, authenticated, service_role TO mvp13b_runner_auth;`);
  const migrations=fs.readdirSync(path.join(root,'supabase/migrations')).filter(x=>x.endsWith('.sql')).sort();
  if (migrations.length!==35) throw Error(`expected 35 migrations, got ${migrations.length}`);
  for (const migration of migrations) sql(fs.readFileSync(path.join(root,'supabase/migrations',migration),'utf8'));
  // The synthetic token is encrypted with the same ephemeral key passed to
  // the independently spawned runner; no developer or remote secret is read.
  const priorPaymentKey=process.env.PAYMENTS_ENCRYPTION_KEY;
  process.env.PAYMENTS_ENCRYPTION_KEY=paymentKey;
  const cryptoMod=await import(pathToFileURL(path.join(root,'apps/api/dist/modules/payments/payment-secrets.crypto.js')).href);
  const encrypted=cryptoMod.encryptPaymentSecret('synthetic-seller-token',{tenantId:'00000000-0000-4000-8000-000000000001',storeId:'00000000-0000-4000-8000-000000000002',providerCode:'mercado_pago',field:'oauth_access_token_enc'}).ciphertext.replaceAll("'","''");
  if(priorPaymentKey===undefined) delete process.env.PAYMENTS_ENCRYPTION_KEY; else process.env.PAYMENTS_ENCRYPTION_KEY=priorPaymentKey;
  sql(`
    INSERT INTO public.tenants(id,name,slug) VALUES('00000000-0000-4000-8000-000000000001','Runner tenant','runner-tenant');
    INSERT INTO public.stores(id,tenant_id,name,slug) VALUES('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001','Runner store','runner-store');
    INSERT INTO public.customers(id,tenant_id,name,phone) VALUES('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000001','Runner customer','11999999999');
    INSERT INTO public.orders(id,tenant_id,store_id,customer_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,total_cents,payment_method,payment_status) VALUES('00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003',1,gen_random_uuid(),repeat('a',64),'storefront','pickup','Runner customer','11999999999',1000,1000,'pix','pending');
    INSERT INTO public.payment_records(id,tenant_id,order_id,method,status,amount_cents) VALUES('00000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000004','pix','pending',1000);
    INSERT INTO public.payment_provider_accounts(id,tenant_id,store_id,provider_code,environment,verified_live_mode,external_account_id,auth_status,oauth_access_token_enc,token_expires_at) VALUES('00000000-0000-4000-8000-000000000006','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','mercado_pago','sandbox',false,'seller-sandbox','authorized','${encrypted}',clock_timestamp()+interval '1 hour');
    INSERT INTO public.payment_charges(id,tenant_id,store_id,order_id,payment_record_id,provider_account_id,provider_code,idempotency_key,gross_cents,status,commission_cents,merchant_net_cents,commission_snapshot,split_strategy,creation_lease,creation_lease_until,receiving_account_id) VALUES('00000000-0000-4000-8000-000000000007','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000006','mercado_pago','runner',1000,'unknown',0,1000,'{}','none','creation-token',clock_timestamp()+interval '2 minutes','seller-sandbox');
    SELECT public.record_online_pix_event_observation('mercado_pago','runner-event',repeat('1',64),'runner-charge','charge.confirmed','{}','{}');
    SELECT public.finish_online_pix_creation('00000000-0000-4000-8000-000000000007','00000000-0000-4000-8000-000000000001','creation-token','pending',jsonb_build_object('providerChargeId','runner-charge','rawStatus','pending','expiresAt',clock_timestamp()+interval '1 hour'));
  `);
  const restEnv=path.join(tmp,'rest.env'); fs.writeFileSync(restEnv,`PGRST_DB_URI=postgres://mvp13b_runner_auth:${password}@${names.db}:5432/audit\nPGRST_DB_SCHEMAS=public\nPGRST_DB_ANON_ROLE=anon\nPGRST_JWT_SECRET=${jwtSecret}\n`);
  docker('run','-d','--name',names.rest,'--network',names.net,'--env-file',restEnv,'-e','PGRST_LOG_LEVEL=debug','-p',`127.0.0.1:${ports.rest}:3000`,'postgrest/postgrest:v14.18'); created.push(names.rest); docker('network','connect','bridge',names.rest);
  // The root endpoint deliberately runs as anon and can be RLS-denied; process
  // liveness is the readiness condition. The service-role request below is the
  // real Data API check exercised by the runner.
  await ready(() => docker('inspect','--format','{{.State.Running}}',names.rest)==='true', 'PostgREST process');
  proxy=await startHttp((req,res)=>req.url.startsWith('/rest/v1')?requestProxy(req,res):(res.writeHead(404),res.end()),ports.proxy);
  provider=await startHttp(providerSimulator,ports.provider);
  const first=await runWorker('first'); if(first.code!==0 || !/"processed":1/.test(first.out)) throw Error(`runner first failed: ${JSON.stringify(first)}`);
  const second=await runWorker('second'); if(second.code!==0 || !/"claimed":0/.test(second.out)) throw Error(`runner replay failed: ${JSON.stringify(second)}`);
  // A distinct delivery for an already confirmed charge is still recoverable;
  // two independent runners must elect exactly one claimant.
  sql(`SELECT public.record_online_pix_event_observation('mercado_pago','runner-race',repeat('2',64),'runner-charge','charge.confirmed','{}','{}'); SELECT public.resolve_online_pix_event_identity((SELECT id FROM public.payment_provider_events WHERE provider_event_id='runner-race'),'runner-charge');`);
  const [parallelA,parallelB]=await Promise.all([runWorker('parallel-A'),runWorker('parallel-B')]);
  if(parallelA.code!==0 || parallelB.code!==0) throw Error(`parallel runner failure: ${JSON.stringify([parallelA,parallelB])}`);
  if([parallelA,parallelB].filter(x=>/"claimed":1/.test(x.out)).length!==1 || [parallelA,parallelB].filter(x=>/"claimed":0/.test(x.out)).length!==1) throw Error(`parallel claim fencing failed: ${JSON.stringify([parallelA,parallelB])}`);
  const state=sql(`SELECT json_build_object('order',(SELECT payment_status FROM public.orders WHERE id='00000000-0000-4000-8000-000000000004'),'event',(SELECT processing_status FROM public.payment_provider_events WHERE provider_event_id='runner-event'),'financialEvents',(SELECT count(*) FROM public.payment_events WHERE order_id='00000000-0000-4000-8000-000000000004'),'claims',(SELECT recovery_attempts FROM public.payment_provider_events WHERE provider_event_id='runner-event'));`).trim();
  if(!state.includes('"paid"') || !state.includes('"processed"') || !state.includes('"financialEvents" : 1')) throw Error(`unexpected financial state ${state}`);
  // Deterministic P0.2-B: conflict is persisted while the real worker is held
  // at its local test barrier; release then proves the DB conflict fence wins.
  const hookDir=fs.mkdtempSync(path.join(tmp,'mvp13b-hooks-'));
  const snapshotFin = oid => sql(`SELECT COALESCE((SELECT json_agg(t ORDER BY t.id)::text FROM (SELECT id, order_id, action, amount_cents, proof_reference FROM public.payment_events WHERE order_id='${oid}') t), '[]');`).trim();
  const nonceB=crypto.randomBytes(24).toString('hex');
  const finBeforeB = snapshotFin('00000000-0000-4000-8000-000000000004');
  sql(`SELECT public.record_online_pix_event_observation('mercado_pago','p0b',repeat('3',64),'runner-charge','charge.confirmed','{}','{}'); SELECT public.resolve_online_pix_event_identity((SELECT id FROM public.payment_provider_events WHERE provider_event_id='p0b'),'runner-charge');`);
  const p0b=spawnWorker('p0b',{dir:hookDir,nonce:nonceB,point:'before-lookup'}); const p0bPid=await waitHook(hookDir,'before-lookup',nonceB);
  sql(`SELECT public.record_online_pix_event_observation('mercado_pago','p0b',repeat('4',64),'runner-charge','charge.confirmed','{}','{"conflict":true}');`);
  releaseHook(hookDir,'before-lookup',nonceB); const p0bResult=await p0b.done;
  const finAfterB = snapshotFin('00000000-0000-4000-8000-000000000004');
  const p0bState=sql(`SELECT processing_status,quarantine_reason FROM public.payment_provider_events WHERE provider_event_id='p0b';`).replace(/\s+/g,' ');
  if(!p0bState.includes('quarantined') || !p0bState.includes('conflicting_payload_same_event_id') || finBeforeB !== finAfterB) throw Error(`P0.2-B failed state=${p0bState} finChanged=${finBeforeB !== finAfterB}`);
  console.log(`MVP13B_P02_B_PASS pid=${p0bPid} exit=${p0bResult.code} state=${p0bState} finUnchanged=true`);

  // Helper to create an isolated order + payment_record + charge + event per scenario
  let seq = 10;
  function createIsolatedFixture(tag, eventStatus = 'confirmed') {
    seq += 1;
    const hex = seq.toString(16).padStart(12, '0');
    const orderId = `00000000-0000-4000-8000-${hex}`;
    const payrecId = `00000000-0000-4000-8001-${hex}`;
    const chargeId = `00000000-0000-4000-8002-${hex}`;
    const providerChargeId = `charge-${tag}`;
    const eventIdKey = `evt-${tag}`;
    chargeOrders.set(providerChargeId, orderId);
    sql(`
      INSERT INTO public.orders(id,tenant_id,store_id,customer_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,total_cents,payment_method,payment_status)
      VALUES('${orderId}','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000003',${seq},gen_random_uuid(),repeat('${seq.toString(16).slice(-1)}',64),'storefront','pickup','Runner customer','11999999999',1000,1000,'pix','pending');
      INSERT INTO public.payment_records(id,tenant_id,order_id,method,status,amount_cents)
      VALUES('${payrecId}','00000000-0000-4000-8000-000000000001','${orderId}','pix','pending',1000);
      INSERT INTO public.payment_charges(id,tenant_id,store_id,order_id,payment_record_id,provider_account_id,provider_code,idempotency_key,gross_cents,status,commission_cents,merchant_net_cents,commission_snapshot,split_strategy,creation_lease,creation_lease_until,receiving_account_id)
      VALUES('${chargeId}','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','${orderId}','${payrecId}','00000000-0000-4000-8000-000000000006','mercado_pago','idem-${tag}',1000,'unknown',0,1000,'{}','none','tok-${tag}',clock_timestamp()+interval '2 minutes','seller-sandbox');
      SELECT public.finish_online_pix_creation('${chargeId}','00000000-0000-4000-8000-000000000001','tok-${tag}','pending',jsonb_build_object('providerChargeId','${providerChargeId}','rawStatus','pending','expiresAt',clock_timestamp()+interval '1 hour'));
      SELECT public.record_online_pix_event_observation('mercado_pago','${eventIdKey}',repeat('${seq.toString(16).slice(-1)}',64),'${providerChargeId}','charge.${eventStatus}','{}','{}');
      SELECT public.resolve_online_pix_event_identity((SELECT id FROM public.payment_provider_events WHERE provider_event_id='${eventIdKey}'),'${providerChargeId}');
    `);
    return { orderId, payrecId, chargeId, providerChargeId, eventIdKey };
  }

  // P0.2-C: both serialization orders between conflict & financial completion
  // Order 1: conflict persisted before before-financial-rpc -> quarantined, no financial completion
  const fC1 = createIsolatedFixture('p0c1');
  const nonceC1 = crypto.randomBytes(24).toString('hex');
  const finBeforeC1 = snapshotFin(fC1.orderId);
  const wC1 = spawnWorker('p0c1',{dir:hookDir,nonce:nonceC1,point:'before-financial-rpc'});
  await waitHook(hookDir,'before-financial-rpc',nonceC1);
  sql(`SELECT public.record_online_pix_event_observation('mercado_pago','${fC1.eventIdKey}',repeat('f',64),'${fC1.providerChargeId}','charge.confirmed','{}','{"order1":true}');`);
  releaseHook(hookDir,'before-financial-rpc',nonceC1);
  const resC1 = await wC1.done;
  const stateC1 = sql(`SELECT processing_status, quarantine_reason FROM public.payment_provider_events WHERE provider_event_id='${fC1.eventIdKey}';`).replace(/\s+/g,' ');
  if(!stateC1.includes('quarantined') || snapshotFin(fC1.orderId) !== finBeforeC1) throw Error(`P0.2-C1 failed: ${stateC1}`);

  // Order 2: completion happens first (before any conflict), then conflicting delivery arrives -> completion preserved, conflict recorded without altering payment
  const fC2 = createIsolatedFixture('p0c2');
  const wC2 = await runWorker('p0c2');
  const finAfterPayC2 = snapshotFin(fC2.orderId);
  const evidBeforeC2 = sqlScalar(`SELECT COALESCE(processed_at::text,'') || '|' || COALESCE(provider_lookup_payload::text,'') FROM public.payment_provider_events WHERE provider_event_id='${fC2.eventIdKey}';`);
  sql(`SELECT public.record_online_pix_event_observation('mercado_pago','${fC2.eventIdKey}',repeat('e',64),'${fC2.providerChargeId}','charge.confirmed','{}','{"order2":true}');`);
  const orderPayC2 = sqlScalar(`SELECT payment_status FROM public.orders WHERE id='${fC2.orderId}';`);
  const evtStatusC2 = sqlScalar(`SELECT processing_status FROM public.payment_provider_events WHERE provider_event_id='${fC2.eventIdKey}';`);
  const evidAfterC2 = sqlScalar(`SELECT COALESCE(processed_at::text,'') || '|' || COALESCE(provider_lookup_payload::text,'') FROM public.payment_provider_events WHERE provider_event_id='${fC2.eventIdKey}';`);
  const finCountC2 = sqlScalar(`SELECT count(*) FROM public.payment_events WHERE order_id='${fC2.orderId}' AND action='confirm';`);
  const conflictCountC2 = sqlScalar(`SELECT count(*) FROM public.payment_provider_event_conflicts WHERE provider_event_id='${fC2.eventIdKey}' AND resolution_status='unresolved';`);
  if(wC2.code !== 0 || orderPayC2 !== 'paid' || evtStatusC2 !== 'processed' || evidAfterC2 !== evidBeforeC2 || !evidAfterC2.includes('|{') || finCountC2 !== '1' || conflictCountC2 !== '1' || snapshotFin(fC2.orderId) !== finAfterPayC2) throw Error(`P0.2-C2 failed: pay=${orderPayC2} evt=${evtStatusC2} finCount=${finCountC2} conflicts=${conflictCountC2}`);
  console.log(`MVP13B_P02_C_PASS order1=quarantined order2=paid/processed_preserved/finCount=1/conflict_recorded`);

  // P0.2-C-LOCK: simultaneous advisory lock contention with two open PostgreSQL transactions (both lock acquisition orders)
  function openPsqlTx(label) {
    const p = spawn('docker', ['exec','-i',names.db,'psql','-X','-tA','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d','audit'], { stdio: ['pipe','pipe','pipe'], windowsHide: true });
    activeChildren.add(p);
    let buf = '', errBuf = '';
    p.stdout.on('data', d => buf += d.toString());
    p.stderr.on('data', d => errBuf += d.toString());
    const execMarker = async (cmd, marker, timeoutMs = 15000) => {
      p.stdin.write(`${cmd}\nSELECT '${marker}';\n`);
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (buf.includes(marker)) { const out = buf; buf = ''; return out; }
        if (p.exitCode !== null) throw Error(`${label} exited(${p.exitCode}): ${errBuf}`);
        await wait(10);
      }
      throw Error(`${label} timeout waiting ${marker}: err=${errBuf}`);
    };
    const send = cmd => p.stdin.write(`${cmd}\n`);
    const waitClose = async (timeoutMs = 15000) => {
      if (p.exitCode !== null) { activeChildren.delete(p); return { code: p.exitCode, out: buf, err: errBuf }; }
      return new Promise((res, rej) => {
        const t = setTimeout(() => rej(Error(`${label} close timeout: ${errBuf}`)), timeoutMs);
        p.on('close', code => { clearTimeout(t); activeChildren.delete(p); res({ code, out: buf, err: errBuf }); });
      });
    };
    return { execMarker, send, waitClose, getErr: () => errBuf, getOut: () => buf, proc: p };
  }
  async function waitAdvisoryLockWaiter(querySubstr) {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const pid = sqlScalar(`SELECT pid FROM pg_stat_activity WHERE datname='audit' AND state='active' AND wait_event_type='Lock' AND wait_event='advisory' AND query LIKE '%${querySubstr}%' LIMIT 1;`);
      if (pid) return pid;
      await wait(15);
    }
    throw Error(`Advisory lock waiter not observed for ${querySubstr}`);
  }

  // Lock Order A: Session 1 holds advisory lock via record_online_pix_event_observation; Session 2 blocks on apply_online_pix_event
  const fLockA = createIsolatedFixture('p0clocka');
  const claimLockA = JSON.parse(sqlScalar(`SELECT public.claim_online_pix_event_recovery('mercado_pago', 1);`));
  const sA1 = openPsqlTx('lockA-s1');
  const sA2 = openPsqlTx('lockA-s2');
  await sA1.execMarker(`BEGIN; SELECT public.record_online_pix_event_observation('mercado_pago','${fLockA.eventIdKey}',repeat('1',64),'${fLockA.providerChargeId}','charge.confirmed','{}','{"lockOrder":"A"}');`, '__SA1_HELD__');
  sA2.send(`BEGIN; SELECT public.apply_online_pix_event('${claimLockA.eventId}','${claimLockA.leaseToken}','processed','{"status":"approved","amountCents":1000}'::jsonb); COMMIT;`);
  const waiterPidA = await waitAdvisoryLockWaiter('apply_online_pix_event');
  await sA1.execMarker('COMMIT;', '__SA1_COMMITTED__');
  sA1.send('\\q'); await sA1.waitClose();
  sA2.send('\\q');
  const resA2 = await sA2.waitClose();
  const payLockA = sqlScalar(`SELECT payment_status FROM public.orders WHERE id='${fLockA.orderId}';`);
  const finLockA = sqlScalar(`SELECT count(*) FROM public.payment_events WHERE order_id='${fLockA.orderId}';`);
  const confLockA = sqlScalar(`SELECT count(*) FROM public.payment_provider_event_conflicts WHERE provider_event_id='${fLockA.eventIdKey}' AND resolution_status='unresolved';`);
  if ((!resA2.err.includes('event_conflict_unresolved') && !resA2.err.includes('stale_event_attempt')) || payLockA !== 'pending' || finLockA !== '0' || confLockA !== '1') {
    throw Error(`P0.2-C-LOCK Order A failed: err=${resA2.err} pay=${payLockA} fin=${finLockA} conf=${confLockA}`);
  }

  // Lock Order B: Session 1 holds advisory lock via apply_online_pix_event; Session 2 blocks on record_online_pix_event_observation
  const fLockB = createIsolatedFixture('p0clockb');
  const claimLockB = JSON.parse(sqlScalar(`SELECT public.claim_online_pix_event_recovery('mercado_pago', 1);`));
  const sB1 = openPsqlTx('lockB-s1');
  const sB2 = openPsqlTx('lockB-s2');
  await sB1.execMarker(`BEGIN; SELECT public.apply_online_pix_event('${claimLockB.eventId}','${claimLockB.leaseToken}','processed','{"status":"approved","amountCents":1000}'::jsonb);`, '__SB1_HELD__');
  sB2.send(`BEGIN; SELECT public.record_online_pix_event_observation('mercado_pago','${fLockB.eventIdKey}',repeat('2',64),'${fLockB.providerChargeId}','charge.confirmed','{}','{"lockOrder":"B"}'); COMMIT;`);
  const waiterPidB = await waitAdvisoryLockWaiter('record_online_pix_event_observation');
  await sB1.execMarker('COMMIT;', '__SB1_COMMITTED__');
  sB1.send('\\q'); await sB1.waitClose();
  sB2.send('\\q');
  const resB2 = await sB2.waitClose();
  const payLockB = sqlScalar(`SELECT payment_status FROM public.orders WHERE id='${fLockB.orderId}';`);
  const evtLockB = sqlScalar(`SELECT processing_status FROM public.payment_provider_events WHERE provider_event_id='${fLockB.eventIdKey}';`);
  const finLockB = sqlScalar(`SELECT count(*) FROM public.payment_events WHERE order_id='${fLockB.orderId}' AND action='confirm';`);
  const confLockB = sqlScalar(`SELECT count(*) FROM public.payment_provider_event_conflicts WHERE provider_event_id='${fLockB.eventIdKey}' AND resolution_status='unresolved';`);
  if (resB2.code !== 0 || payLockB !== 'paid' || evtLockB !== 'processed' || finLockB !== '1' || confLockB !== '1') {
    throw Error(`P0.2-C-LOCK Order B failed: code=${resB2.code} err=${resB2.err} pay=${payLockB} evt=${evtLockB} fin=${finLockB} conf=${confLockB}`);
  }
  console.log(`MVP13B_P02_C_LOCK_PASS orderA_waiterPid=${waiterPidA}/blocked_on_advisory/conflict_blocks_payment orderB_waiterPid=${waiterPidB}/blocked_on_advisory/payment_preserved_and_conflict_recorded`);

  // P0.2-D: new conflicting event (evt-p0d) arriving for an already-paid order is quarantined without duplicating or reversing payment
  const finBeforeD = snapshotFin(fC2.orderId);
  sql(`SELECT public.record_online_pix_event_observation('mercado_pago','evt-p0d',repeat('d',64),'${fC2.providerChargeId}','charge.confirmed','{}','{}'); SELECT public.resolve_online_pix_event_identity((SELECT id FROM public.payment_provider_events WHERE provider_event_id='evt-p0d'),'${fC2.providerChargeId}'); SELECT public.record_online_pix_event_observation('mercado_pago','evt-p0d',repeat('c',64),'${fC2.providerChargeId}','charge.confirmed','{}','{"conflictD":true}');`);
  const wD = await runWorker('p0d');
  const stateD = sqlScalar(`SELECT processing_status FROM public.payment_provider_events WHERE provider_event_id='evt-p0d';`);
  const orderPayD = sqlScalar(`SELECT payment_status FROM public.orders WHERE id='${fC2.orderId}';`);
  if(wD.code !== 0 || stateD !== 'quarantined' || orderPayD !== 'paid' || snapshotFin(fC2.orderId) !== finBeforeD) throw Error(`P0.2-D failed: state=${stateD} pay=${orderPayD}`);
  console.log(`MVP13B_P02_D_PASS state=${stateD} paymentPreserved=paid finUnchanged=true`);

  // P0.2-E: lease recovery between 2 workers with logical conflict + stale fencing rejection
  const fE = createIsolatedFixture('p0e');
  const nonceE = crypto.randomBytes(24).toString('hex');
  const wE1 = spawnWorker('p0e-1',{dir:hookDir,nonce:nonceE,point:'before-lookup'});
  await waitHook(hookDir,'before-lookup',nonceE);
  const oldToken = sqlScalar(`SELECT lease_token FROM public.payment_provider_events WHERE provider_event_id='${fE.eventIdKey}';`);
  sql(`UPDATE public.payment_provider_events SET lease_until=clock_timestamp()-interval '1 second' WHERE provider_event_id='${fE.eventIdKey}';`);
  sql(`SELECT public.record_online_pix_event_observation('mercado_pago','${fE.eventIdKey}',repeat('b',64),'${fE.providerChargeId}','charge.confirmed','{}','{"conflictE":true}');`);
  const wE2 = await runWorker('p0e-2');
  releaseHook(hookDir,'before-lookup',nonceE);
  const resE1 = await wE1.done;
  let staleRejected = false;
  try {
    sql(`SELECT public.apply_online_pix_event((SELECT id FROM public.payment_provider_events WHERE provider_event_id='${fE.eventIdKey}'),'${oldToken}','processed','{"status":"approved","amountCents":1000}'::jsonb);`);
  } catch (err) {
    staleRejected = String(err).includes('stale_event_attempt');
  }
  const stateE = sqlScalar(`SELECT processing_status FROM public.payment_provider_events WHERE provider_event_id='${fE.eventIdKey}';`);
  const orderPayE = sqlScalar(`SELECT payment_status FROM public.orders WHERE id='${fE.orderId}';`);
  if(wE2.code !== 0 || !staleRejected || stateE !== 'quarantined' || orderPayE !== 'pending') throw Error(`P0.2-E failed: stale=${staleRejected} state=${stateE} pay=${orderPayE}`);
  console.log(`MVP13B_P02_E_PASS staleFencingRejected=true wE1Exit=${resE1.code} state=${stateE} pay=${orderPayE}`);

  // CRASH-1..4: kill worker at each of the 4 barrier points and verify recovery/idempotency in PostgreSQL
  const crashPoints = [
    { name: 'CRASH-1', point: 'after-claim' },
    { name: 'CRASH-2', point: 'before-lookup' },
    { name: 'CRASH-3', point: 'before-financial-rpc' },
    { name: 'CRASH-4', point: 'after-financial-rpc' },
  ];
  for (const cp of crashPoints) {
    const fCr = createIsolatedFixture(cp.name.toLowerCase());
    const nonceCr = crypto.randomBytes(24).toString('hex');
    const wCrash = spawnWorker(cp.name,{dir:hookDir,nonce:nonceCr,point:cp.point});
    await waitHook(hookDir,cp.point,nonceCr);
    wCrash.child.kill('SIGKILL');
    const crashRes = await wCrash.done;
    if (cp.point !== 'after-financial-rpc') {
      sql(`UPDATE public.payment_provider_events SET lease_until=clock_timestamp()-interval '1 second' WHERE provider_event_id='${fCr.eventIdKey}' AND processing_status='processing';`);
    }
    const wRec = await runWorker(`${cp.name}-recover`);
    const payStatus = sqlScalar(`SELECT payment_status FROM public.orders WHERE id='${fCr.orderId}';`);
    const evtStatus = sqlScalar(`SELECT processing_status FROM public.payment_provider_events WHERE provider_event_id='${fCr.eventIdKey}';`);
    const finCount = sqlScalar(`SELECT count(*) FROM public.payment_events WHERE order_id='${fCr.orderId}' AND action='confirm';`);
    if(wRec.code !== 0 || payStatus !== 'paid' || evtStatus !== 'processed' || finCount !== '1') {
      throw Error(`${cp.name} recovery failed: pay=${payStatus} evt=${evtStatus} fin=${finCount}`);
    }
    console.log(`MVP13B_${cp.name.replace('-','_')}_PASS point=${cp.point} killedPid=${crashRes.pid} recovered=true order=paid event=processed finCount=1`);
  }

  console.log(`MVP13B_RUNNER_E2E_PASS firstPid=${first.pid} replayPid=${second.pid} parallelPids=${parallelA.pid},${parallelB.pid} state=${state.replace(/\s+/g,' ')}`);
  console.log(`MVP13B_RUNNER_RESULTS ${JSON.stringify([first,second,parallelA,parallelB].map(x=>({label:x.label,pid:x.pid,exit:x.code,result:x.out.replace(/[a-f0-9]{32,}/gi,'[masked]')})))}`);
 } catch (error) {
  if (created.includes(names.rest)) {
   try { console.error(`MVP13B_POSTGREST_LOG ${run(['logs', names.rest]).trim()}`); } catch {}
  }
  throw error;
 } finally {
  for (const ch of activeChildren) { try { ch.kill('SIGKILL'); } catch {} }
  if(proxy) await new Promise(resolve=>proxy.close(resolve)); if(provider) await new Promise(resolve=>provider.close(resolve));
  for(const resource of created.reverse()) try { docker('rm','-f',resource); } catch {}
  if(networkCreated) try { docker('network','rm',names.net); } catch {}
  if(path.dirname(tmp)===path.resolve(os.tmpdir()) && path.basename(tmp).startsWith('saas-mvp13b-runner-')) fs.rmSync(tmp,{recursive:true,force:true});
 }
}
main().catch(error=>{ console.error(`MVP13B_RUNNER_E2E_FAIL ${error instanceof Error ? error.message : String(error)}`); process.exitCode=1; });

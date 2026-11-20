const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const execAsync = promisify(require('node:child_process').execFile);
const root = path.resolve(__dirname, '..');
const name = 'saas-mvp13b-audit';
const keepFixture = String(process.env.MVP13B_KEEP_FIXTURE || '').trim().toLowerCase() === 'true';
const run = (args, input) => execFileSync('docker', args, { encoding: 'utf8', input, stdio: ['pipe','pipe','pipe'] });
const sql = (input) => run(['exec','-i',name,'psql','-X','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d','audit'],input);
(async () => {
 let created = false;
 try {
  if (run(['ps','-aq','--filter',`name=^/${name}$`]).trim()) throw Error('Audit container already exists');
  run(['run','-d','--name',name,'--memory','1g','--tmpfs','/var/lib/postgresql/data:rw,size=768m','-e','POSTGRES_PASSWORD=disposable-audit-only','supabase/postgres:17.11.0.011']); created=true;
  let ready=0;
  // Bootstrap's temporary server accepts Unix-socket connections before shutdown.
  // TCP readiness selects the final server, preventing a false-positive fixture start.
  for(let i=0;i<90;i++) { try { ready=run(['exec',name,'pg_isready','-h','127.0.0.1','-U','supabase_admin']).includes('accepting connections') ? ready+1 : 0; if(ready>=3) break; } catch { ready=0; } await new Promise(r=>setTimeout(r,500)); }
  if(ready<3) throw Error('PostgreSQL not ready');
  run(['exec',name,'createdb','-U','supabase_admin','audit']);
  sql(run(['exec',name,'pg_dump','-s','-U','supabase_admin','-n','auth','postgres']));
  sql('CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE SCHEMA extensions; CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);');
  const files=fs.readdirSync(path.join(root,'supabase/migrations')).filter(x=>x.endsWith('.sql')).sort();
  if(files.length!==35) throw Error(`Expected 35 migrations, got ${files.length}`);
  let legacyBefore;
  const legacyDigest=()=>sql(`SELECT md5(string_agg(payload,',' ORDER BY payload)) FROM (
   SELECT row_to_json(o)::text AS payload FROM public.orders o WHERE customer_name='Pre35 Manual'
   UNION ALL SELECT row_to_json(p)::text FROM public.payment_records p JOIN public.orders o ON o.id=p.order_id WHERE o.customer_name='Pre35 Manual') s;`);
  for(const f of files) {
   if(f.startsWith('20261119120000_')) {
    sql(`DO $$ DECLARE t uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); o uuid:=gen_random_uuid(); BEGIN
     INSERT INTO public.tenants(id,name,slug) VALUES(t,'Pre35','pre35');
     INSERT INTO public.stores(id,tenant_id,name,slug) VALUES(s,t,'Pre35','pre35');
     INSERT INTO public.customers(id,tenant_id,name,phone) VALUES(c,t,'Pre35 Manual','11888888888');
     INSERT INTO public.orders(id,tenant_id,store_id,customer_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,total_cents,payment_method)
      VALUES(o,t,s,c,1,gen_random_uuid(),repeat('b',64),'storefront','pickup','Pre35 Manual','11888888888',1000,1000,'cash');
     INSERT INTO public.payment_records(tenant_id,order_id,method,status,amount_cents) VALUES(t,o,'cash','pending',1000);
    END $$;`);
    legacyBefore=legacyDigest();
   }
   sql(fs.readFileSync(path.join(root,'supabase/migrations',f),'utf8'));
   sql(`INSERT INTO supabase_migrations.schema_migrations(version) VALUES('${f.slice(0,f.indexOf('_'))}');`);
  }
  if(!legacyBefore || legacyBefore!==legacyDigest()) throw Error('Migration changed existing manual orders/payments');
  console.log('MVP13B_MANUAL_UPGRADE_PRESERVED');
  const result=sql(`DO $$ DECLARE t text; BEGIN
    FOREACH t IN ARRAY ARRAY['payment_charges','payment_provider_accounts','payment_provider_events','payment_refund_operations'] LOOP
      IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid=('public.'||t)::regclass) THEN RAISE EXCEPTION 'RLS missing'; END IF;
      IF has_table_privilege('anon','public.'||t,'INSERT') OR has_table_privilege('authenticated','public.'||t,'UPDATE') THEN RAISE EXCEPTION 'unsafe grants'; END IF;
    END LOOP;
    IF has_function_privilege('anon','public.complete_online_pix_refund(uuid,uuid,text,integer,text)','EXECUTE') THEN RAISE EXCEPTION 'public RPC'; END IF;
  END $$; SELECT 'MVP13B_SCHEMA_SECURITY_PASS';`);
  console.log(result);
  console.log(sql(fs.readFileSync(path.join(__dirname,'mvp13b-refund-audit.sql'),'utf8')));
  sql(`INSERT INTO public.payment_provider_events(provider_code,provider_event_id,event_type,content_hash,raw_payload)
    VALUES('mercado_pago','crash-recovery','unknown',repeat('a',64),'{}');`);
  const race = async (statement) => Promise.all([1,2].map(async replica => {
    const r=await execAsync('docker',['exec','-i',name,'psql','-X','-tA','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d','audit','-c',statement.replaceAll('$replica',String(replica))]);
    return r.stdout.split('\n').filter(x=>x.trim()==='claimed').length;
  }));
  const eventRace=await race(`UPDATE public.payment_provider_events SET processing_status='processing',lease_token='$replica',lease_until=now()+interval '2 minutes'
    WHERE provider_event_id='crash-recovery' AND (lease_until IS NULL OR lease_until<now()) RETURNING 'claimed';`);
  if(eventRace.reduce((a,b)=>a+b,0)!==1) throw Error('Event lease race failed');
  sql(`UPDATE public.payment_provider_events SET lease_until=now()-interval '1 second' WHERE provider_event_id='crash-recovery';`);
  const reclaim=sql(`UPDATE public.payment_provider_events SET lease_token='recovered',lease_until=now()+interval '2 minutes' WHERE provider_event_id='crash-recovery' AND lease_until<now() RETURNING 'RECOVERED';`);
  if(!reclaim.includes('RECOVERED')) throw Error('Crash lease not recoverable');
  sql(`INSERT INTO public.payment_provider_accounts(tenant_id,store_id,provider_code) SELECT tenant_id,store_id,'mercado_pago' FROM public.payment_charges LIMIT 1;`);
  const oauthRace=await race(`UPDATE public.payment_provider_accounts SET refresh_lease_token='$replica',refresh_lease_until=now()+interval '2 minutes' WHERE refresh_lease_until IS NULL OR refresh_lease_until<now() RETURNING 'claimed';`);
  if(oauthRace.reduce((a,b)=>a+b,0)!==1) throw Error('OAuth lease race failed');
  console.log('MVP13B_CONCURRENCY_PASS=event_lease,crash_reclaim,oauth_lease');
  const worker = async statement => execAsync('docker',['exec',name,'psql','-X','-tA','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d','audit','-c',statement]);
  const eventId=sql(`SELECT id FROM public.payment_provider_events WHERE provider_event_id='crash-recovery';`).match(/[0-9a-f]{8}-[0-9a-f-]{27}/)[0];
  sql(`UPDATE public.payment_provider_events SET lease_token='worker-B',lease_until=now()+interval '2 minutes',processing_status='processing' WHERE id='${eventId}';`);
  let rejected=0;
  try { await worker(`SELECT public.apply_online_pix_event('${eventId}','recovered','failed','{}');`); } catch(e) { if(!e.stderr.includes('stale_event_attempt')) throw e; rejected++; }
  await worker(`SELECT public.apply_online_pix_event('${eventId}','worker-B','failed','{}');`);
  sql(`UPDATE public.payment_provider_accounts SET refresh_state='idle',refresh_lease_token=NULL,refresh_lease_until=NULL,auth_status='authorized';`);
  const accountId=sql('SELECT id FROM public.payment_provider_accounts LIMIT 1;').match(/[0-9a-f]{8}-[0-9a-f-]{27}/)[0];
  const tenantId=sql(`SELECT tenant_id FROM public.payment_provider_accounts WHERE id='${accountId}';`).match(/[0-9a-f]{8}-[0-9a-f-]{27}/)[0];
  await worker(`SELECT public.payment_oauth_attempt('${accountId}','${tenantId}','oauth-A','claim');`);
  sql(`UPDATE public.payment_provider_accounts SET refresh_lease_until=now()-interval '1 second' WHERE id='${accountId}';`);
  const recovery=await worker(`SELECT public.payment_oauth_attempt('${accountId}','${tenantId}','oauth-B','claim');`);
  if(!recovery.stdout.includes('reauthorization_required')) throw Error('Lost OAuth response did not require reauthorization');
  try { await worker(`SELECT public.payment_oauth_attempt('${accountId}','${tenantId}','oauth-A','fail');`); } catch(e) { if(!e.stderr.includes('stale_oauth_attempt')) throw e; rejected++; }
  sql(`INSERT INTO public.payment_charges SELECT (jsonb_populate_record(NULL::public.payment_charges,to_jsonb(c)||jsonb_build_object(
   'id',gen_random_uuid(),'provider_charge_id',NULL,'idempotency_key','fencing-charge','status','unknown','refunded_cents',0,
   'creation_lease','charge-A','creation_lease_until',now()-interval '1 second'))).* FROM public.payment_charges c LIMIT 1;`);
  const chargeId=sql("SELECT id FROM public.payment_charges WHERE idempotency_key='fencing-charge';").match(/[0-9a-f]{8}-[0-9a-f-]{27}/)[0];
  await worker(`UPDATE public.payment_charges SET creation_lease='charge-B',creation_lease_until=now()+interval '2 minutes' WHERE id='${chargeId}' AND creation_lease_until<now();`);
  try { await worker(`SELECT public.finish_online_pix_creation('${chargeId}','${tenantId}','charge-A','failed','{}');`); } catch(e) { if(!e.stderr.includes('stale_creation_attempt')) throw e; rejected++; }
  await worker(`SELECT public.finish_online_pix_creation('${chargeId}','${tenantId}','charge-B','pending','{"providerChargeId":"fencing-provider"}');`);
  const opId=sql('SELECT id FROM public.payment_refund_operations WHERE idempotency_key=\'rest\';').match(/[0-9a-f]{8}-[0-9a-f-]{27}/)[0];
  sql(`UPDATE public.payment_refund_operations SET status='unknown',lease_token='refund-B',lease_until=now()+interval '2 minutes' WHERE id='${opId}';`);
  try { await worker(`SELECT public.complete_online_pix_refund('${opId}','${tenantId}','refund-c',500,'refund-A');`); } catch(e) { if(!e.stderr.includes('stale_refund_attempt')) throw e; rejected++; }
  await worker(`SELECT public.complete_online_pix_refund('${opId}','${tenantId}','refund-c',500,'refund-B');`);
  if(rejected!==4) throw Error('Fencing scenarios incomplete');
  console.log('MVP13B_INDEPENDENT_WORKER_FENCING_PASS=4/4');
  console.log('MVP13B_35_MIGRATIONS_EXIT_CODE=0');
 } catch(e) { console.error(e.stderr?.toString()||e.message); process.exitCode=1; }
 finally {
  if(created && keepFixture) {
   const id=run(['inspect','--format','{{.Id}}',name]).trim();
   console.log(`MVP13B_FIXTURE_PRESERVED name=${name} id=${id}`);
  } else if(created) {
   if(run(['inspect','--format','{{.Name}}',name]).trim()!==`/${name}`) throw Error('Wrong cleanup target');
   run(['rm','-f',name]);
  }
 }
})();

// Explicitly gated disposable-only validation. Never use an existing database.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync,spawn}=require('node:child_process');
const root=path.resolve(__dirname,'../..');
async function main(){
 if(process.env.MVP11_1_ALLOW_DISPOSABLE_MIGRATIONS!=='explicitly-authorized') throw Error('BLOCKED: applying migration #34 is not authorized');
 if(process.env.DOCKER_HOST||process.env.DOCKER_CONTEXT) throw Error('BLOCKED: external Docker contexts are forbidden');
 const context=execFileSync('docker',['context','show'],{encoding:'utf8'}).trim();
 if(!['default','desktop-linux'].includes(context))throw Error('BLOCKED: local Docker context required');
 const endpoint=execFileSync('docker',['context','inspect','--format','{{.Endpoints.docker.Host}}'],{encoding:'utf8'}).trim();
 if(!endpoint.startsWith('npipe://')&&!endpoint.startsWith('unix://'))throw Error('BLOCKED: local Docker socket required');
 const suffix=crypto.randomUUID(),container='saas-mvp111-ifood-test-'+suffix,network=container+'-net',database='saas_mvp111_ifood_disposable';
 const run=(args,input)=>{
  try{return execFileSync('docker',args,{cwd:root,input,encoding:'utf8',stdio:['pipe','pipe','pipe']});}
  catch(error){
   // This runner contains only synthetic records. Do not print Docker arguments/passwords.
   if(args.includes('psql'))console.error(String(error.stderr??'').slice(-2500));
   throw error;
  }
 };
 const sqlIn=(db,query)=>run(['exec','-i',container,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d',db],query);
 const sql=query=>sqlIn(database,query);
 const pass=name=>console.log('PASS '+name);
 const assert=(value,name)=>{if(!value)throw Error('ASSERT: '+name);pass(name);};
 const rpc=(action,version,key='NULL',tenant='11111111-1111-4111-8111-111111111111',store='22222222-2222-4222-8222-222222222222',actor='33333333-3333-4333-8333-333333333333')=>
  `public.ifood_connection_command('${tenant}','${store}','${actor}','${action}',${version},${key==='NULL'?'NULL':"'"+key+"'"},${action==='request'?"'44444444-4444-4444-8444-444444444444','Synthetic',clock_timestamp()":'NULL,NULL,NULL'})`;
 const countAssertions=source=>new Set([...source.matchAll(/ASSERT: ([^']+)/g)].map(m=>m[1])).size;
 const core=fs.readFileSync(path.join(__dirname,'mvp11-1-ifood-bindings.sql'),'utf8');
 const security=fs.readFileSync(path.join(__dirname,'mvp11-1-ifood-security.sql'),'utf8');
 const financialTables=['orders','marketplace_settlement_entries','marketplace_settlement_statements','marketplace_financial_reconciliation_audits','marketplace_payout_batches','integration_external_orders','payment_records','payment_events'];
 const financialSnapshot=()=>sql('SELECT jsonb_build_object('+financialTables.map(t=>`'${t}',(SELECT md5(coalesce(string_agg(to_jsonb(x)::text,'' ORDER BY id),'')) FROM public.${t} x)`).join(',')+');').trim();
 const connectionSnapshot=()=>sql("SELECT (to_jsonb(c)-ARRAY['ifood_authorization_version','ifood_access_verified_at','ifood_verification_expires_at','ifood_revoked_at'])::text FROM public.integration_connections c WHERE provider='99food'").trim();
 try{
  run(['network','create','--internal',network]);
  run(['run','-d','--name',container,'--network',network,'--memory','1g','--tmpfs','/var/lib/postgresql/data:rw,size=512m','-e','POSTGRES_PASSWORD='+crypto.randomBytes(24).toString('hex'),'supabase/postgres:17.11.0.011']);
  let ready=false;
  for(let attempt=0;attempt<90;attempt++){try{if(run(['exec',container,'cat','/proc/1/comm']).trim()==='.postgres-wrapp'&&run(['exec',container,'pg_isready','-U','supabase_admin']).includes('accepting connections')){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,500));}
  if(!ready)throw Error('ASSERT: disposable PostgreSQL readiness');
  run(['exec',container,'psql','-X','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d','template1','-c',`CREATE DATABASE ${database} TEMPLATE template0`]);
  sql(run(['exec',container,'pg_dump','-s','-U','supabase_admin','-n','auth','postgres']));
  sql('CREATE SCHEMA IF NOT EXISTS storage; CREATE TABLE IF NOT EXISTS storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE SCHEMA IF NOT EXISTS extensions; ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO service_role;');
  const migrations=fs.readdirSync(path.join(root,'supabase/migrations')).filter(f=>f.endsWith('.sql')).sort();
  const last='20261117180000_mvp11_1_ifood_pending_bindings.sql';
  assert(migrations.length===34&&migrations.at(-1)===last,'exact 33 predecessors plus #34');
  let beforeFinancial,beforeConnection;
  for(const file of migrations){
   const source=fs.readFileSync(path.join(root,'supabase/migrations',file),'utf8');
   if(file===last){
    sql(fs.readFileSync(path.join(__dirname,'fixtures/mvp11-1-ifood.sql'),'utf8'));
    sql("INSERT INTO public.integration_connections(tenant_id,store_id,provider,external_store_id,client_secret_enc) VALUES('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','99food','7999000000000000101','synthetic-99food-placeholder')");
    beforeFinancial=financialSnapshot();beforeConnection=connectionSnapshot();
    const legacy=database+'_preflight';
    run(['exec',container,'psql','-X','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d','template1','-c',`CREATE DATABASE ${legacy} TEMPLATE ${database}`]);
    sqlIn(legacy,"INSERT INTO public.integration_connections(tenant_id,store_id,provider,client_secret_enc) VALUES('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','ifood','synthetic-legacy-secret')");
    let rejected=false;
    try{execFileSync('docker',['exec','-i',container,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d',legacy],{input:source,encoding:'utf8',stdio:['pipe','pipe','pipe']});}
    catch(error){const message=String(error.stderr??'');rejected=message.includes('ifood_existing_connection_requires_review')&&!message.includes('synthetic-legacy-secret');}
    assert(rejected,'incompatible legacy iFood aborts without exposing row secrets');
    assert(sqlIn(legacy,"SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='integration_connections' AND column_name='ifood_authorization_version'").trim()==='0','failed upgrade rolls back DDL');
    assert(sqlIn(legacy,"SELECT count(*) FROM public.integration_connections WHERE provider='ifood' AND client_secret_enc='synthetic-legacy-secret'").trim()==='1','failed upgrade preserves existing connection');
   }
   sql(source);console.log('APPLIED '+file);
  }
  assert(financialSnapshot()===beforeFinancial,'upgrade preserves eight financial/order tables');
  assert(connectionSnapshot()===beforeConnection,'upgrade preserves non-UUID 99Food connection byte projection');
  sql(core);pass('core PostgreSQL suite: '+countAssertions(core)+' assertion templates');
  sql(security);pass('effective-role/security/atomicity suite: '+countAssertions(security)+' assertion templates');
  const request=(key,version=0)=>`BEGIN; SELECT public.ifood_connection_command('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333','request',${version},'${key}','44444444-4444-4444-8444-444444444444','Synthetic',clock_timestamp()); SELECT pg_sleep(0.2); COMMIT;`;
  const parallel=query=>new Promise(resolve=>{const p=spawn('docker',['exec','-i',container,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d',database]);let error='';p.stderr.on('data',c=>error+=c);p.stdout.resume();p.on('error',()=>resolve({code:-1,stale:false}));p.on('close',code=>resolve({code,stale:error.includes('ifood_stale_version')}));p.stdin.end(query);});
  const results=await Promise.all([parallel(request(crypto.randomUUID())),parallel(request(crypto.randomUUID()))]);
  assert(results.filter(r=>r.code===0).length===1&&results.filter(r=>r.stale).length===1,'two-session same-store CAS: one commit and one stale version');
  assert(sql("SELECT count(*) FROM public.integration_connections WHERE provider='ifood'").trim()==='1','same-store race leaves one connection');
  const rechecks=await Promise.all([parallel(request(crypto.randomUUID(),1)),parallel(request(crypto.randomUUID(),1))]);
  assert(rechecks.filter(r=>r.code===0).length===1&&rechecks.filter(r=>r.stale).length===1,'same-merchant concurrent rechecks: timestamps consume one generation');
  assert(sql("SELECT ifood_authorization_version=2 AND ifood_access_verified_at IS NOT NULL AND ifood_verification_expires_at IS NOT NULL FROM public.integration_connections WHERE provider='ifood'").trim()==='t','recheck stores fresh verification timestamps behind new generation');
  assert((await parallel(`SELECT ${rpc('disconnect',2,crypto.randomUUID())};`)).code===0,'first disconnect fences pending generation');
  const delayedRequest=parallel(`BEGIN; SELECT pg_sleep(0.3); SELECT ${rpc('request',3,crypto.randomUUID())}; COMMIT;`);
  await new Promise(resolve=>setTimeout(resolve,50));
  assert((await parallel(`SELECT ${rpc('disconnect',3,crypto.randomUUID())};`)).code===0,'repeated disconnect consumes generation while request is in flight');
  const delayedResult=await delayedRequest;
  assert(delayedResult.stale,'late verification after repeated disconnect is fenced');
  assert(sql("SELECT status='disconnected' AND ifood_authorization_version=4 FROM public.integration_connections WHERE provider='ifood'").trim()==='t','repeated disconnect leaves durable fenced state');
  const sharedKey=crypto.randomUUID();
  const idempotent=await Promise.all([parallel(`SELECT ${rpc('request',4,sharedKey)};`),parallel(`SELECT ${rpc('request',4,sharedKey)};`)]);
  assert(idempotent.every(r=>r.code===0),'two-session identical-key replay succeeds');
  assert(sql(`SELECT count(*) FROM public.integration_audit_logs WHERE details->>'idempotencyKey'='${sharedKey}'`).trim()==='1','identical-key race leaves one durable receipt');
  const crossed=await Promise.all([
   parallel(`SELECT ${rpc('request',5,crypto.randomUUID())};`),
   parallel(`SELECT ${rpc('request',0,crypto.randomUUID(),'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee')};`),
  ]);
  assert(crossed.every(r=>r.code===0),'two tenants may select same merchant without creating ownership');
  assert(sql("SELECT count(*) FROM public.integration_connections WHERE provider='ifood' AND (enabled OR status='connected')").trim()==='0','cross-tenant race activates zero connections');
  // Hold a real authority lock, observe the revoker waiting, then prove subsequent denial.
  const holder=parallel(`BEGIN; SET LOCAL application_name='mvp111-authority-holder'; SELECT ${rpc('inspect',0)}; SELECT pg_sleep(3); COMMIT;`);
  const until=async query=>{for(let i=0;i<40;i++){if(sql(query).trim()==='t')return true;await new Promise(r=>setTimeout(r,25));}return false;};
  assert(await until("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='mvp111-authority-holder' AND wait_event='PgSleep')"),'authority holder reached synchronization point');
  const revoker=parallel("BEGIN; SET LOCAL application_name='mvp111-authority-revoker'; UPDATE public.tenant_memberships SET status='revoked' WHERE tenant_id='11111111-1111-4111-8111-111111111111' AND user_id='33333333-3333-4333-8333-333333333333'; COMMIT;");
  assert(await until("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name='mvp111-authority-revoker' AND wait_event_type='Lock')"),'membership revocation waits on in-flight authorization');
  assert((await Promise.all([holder,revoker])).every(r=>r.code===0),'authorized command and revocation finish without deadlock');
  sql(`DO $$ BEGIN BEGIN PERFORM ${rpc('request',1,sharedKey)}; RAISE EXCEPTION 'ASSERT: revoked actor replayed receipt'; EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'ifood_forbidden' THEN RAISE; END IF; END; END $$;`);
  pass('revoked actor cannot replay prior receipt');
  assert(financialSnapshot()===beforeFinancial,'all tests leave financial/order tables unchanged');
  assert(connectionSnapshot()===beforeConnection,'all tests preserve 99Food connection');
  console.log(JSON.stringify({postgres:sql('SHOW server_version').trim(),migrationsApplied:migrations.length,
   coreAssertionTemplates:countAssertions(core),securityAssertionTemplates:countAssertions(security),
   concurrencyScenarios:6,migration34Sha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(root,'supabase/migrations',last))).digest('hex')}));
  console.log('ALL MVP11.1 DISPOSABLE POSTGRESQL CHECKS PASSED');
 }finally{try{run(['rm','-f',container]);}catch{}try{run(['network','rm',network]);}catch{}}
}
main().catch(error=>{console.error(error.message.startsWith('BLOCKED:')||error.message.startsWith('ASSERT:')?error.message:'Disposable PostgreSQL verification failed; provider secrets and raw SQL errors suppressed.');process.exitCode=1;});

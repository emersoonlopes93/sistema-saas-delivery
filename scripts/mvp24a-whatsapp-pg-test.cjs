'use strict';
// Disposable PostgreSQL only; never reads a remote connection string.
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const container='pedehub-mvp24a-pg-'+process.pid;
const run=(args,input)=>execFileSync('docker',args,{input,encoding:'utf8',maxBuffer:100*1024*1024,stdio:['pipe','pipe','pipe']}).trim();
const sql=input=>run(['exec','-i',container,'psql','-U','supabase_admin','-d','postgres','-X','-qAt','-v','ON_ERROR_STOP=1'],input);
const query=expr=>sql('SELECT '+expr+';');
const asService=expr=>sql('SET ROLE service_role; SELECT '+expr+';');
const claim=(store,lease)=>JSON.parse(asService("coalesce(public.whatsapp_claim_next(ARRAY['"+store+"']::uuid[],'"+lease+"'),'null'::jsonb)::text"));
const t1=randomUUID(),t2=randomUUID(),s1=randomUUID(),s2=randomUUID(),i1=randomUUID(),i2=randomUUID();
const events="ARRAY['received','accepted','ready_for_pickup','canceled']";
const prefs=(t,s,on)=>asService("public.whatsapp_set_preferences('"+t+"','"+s+"',"+on+","+events+")");
const allowed=(id,lease,s,i)=>asService("public.whatsapp_dispatch_allowed('"+id+"','"+lease+"','"+s+"','"+i+"')");
const finish=(id,lease,state,provider="NULL")=>asService("public.whatsapp_finish_message('"+id+"','"+lease+"','"+state+"',"+provider+")");
let n=0;
function seed(t,s,consent=true){
  const id=randomUUID();
  sql(`INSERT INTO public.orders(id,tenant_id,store_id,order_number,idempotency_key,request_hash,source,fulfillment_type,
        customer_name,customer_phone,subtotal_cents,total_cents,payment_method,payment_status)
      VALUES('${id}','${t}','${s}',${++n},gen_random_uuid(),repeat('a',64),'storefront','pickup',
        'Cliente fictício','11999990000',1000,1000,'cash','pending');`);
  if(consent)sql(`INSERT INTO public.order_whatsapp_consents(tenant_id,order_id,phone,policy_version) VALUES('${t}','${id}','5511999990000','order-updates-v1');
    SELECT public.whatsapp_enqueue_event('${t}','${id}','received');`);
  return id;
}
async function main(){
  try{
    run(['run','-d','--network','none','--name',container,'-e','POSTGRES_PASSWORD=postgres','supabase/postgres:17.11.0.011']);
    let stable=0;
    for(let i=0;i<80&&stable<3;i++){
      try{run(['exec',container,'pg_isready','-h','127.0.0.1','-U','supabase_admin','-d','postgres']);sql('SELECT 1');stable++;}
      catch{stable=0;}
      await new Promise(r=>setTimeout(r,1500));
    }
    assert.equal(stable,3);
    sql('CREATE SCHEMA IF NOT EXISTS storage; CREATE TABLE IF NOT EXISTS storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]); CREATE TABLE IF NOT EXISTS storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text,name text,owner uuid,metadata jsonb); CREATE TABLE IF NOT EXISTS auth.sessions(id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES auth.users,not_after timestamptz,created_at timestamptz DEFAULT now());');
    const dir=path.join(__dirname,'../supabase/migrations');
    const files=fs.readdirSync(dir).filter(f=>f.endsWith('.sql')).sort();
    assert.ok(files.includes('20261220130000_mvp24a_transactional_whatsapp_foundation.sql'));
    for(const file of files)sql(fs.readFileSync(path.join(dir,file),'utf8'));
    sql(`INSERT INTO public.tenants(id,name,slug) VALUES('${t1}','T1','whatsapp-a'),('${t2}','T2','whatsapp-b');
      INSERT INTO public.stores(id,tenant_id,name,slug) VALUES('${s1}','${t1}','A','a'),('${s2}','${t2}','B','b');
      UPDATE public.store_operating_status SET manual_override='open';
      INSERT INTO public.store_whatsapp_connections(tenant_id,store_id,instance_id,token_enc,provision_state)
       VALUES('${t1}','${s1}','${i1}',repeat('a',80),'ready'),('${t2}','${s2}','${i2}',repeat('b',80),'ready');`);
    assert.equal(prefs(t1,s1,true),'t');assert.equal(prefs(t2,s2,true),'t');
    seed(t1,s1,false);const o1=seed(t1,s1),o2=seed(t2,s2);
    const l1=randomUUID(),a=claim(s1,l1);
    assert.equal(a.tenant_id,t1);assert.equal(a.store_id,s1);assert.equal(a.instance_id,i1);
    assert.equal(claim(s1,randomUUID()),null);assert.equal(allowed(a.id,l1,s2,i2),'f');
    assert.equal(allowed(a.id,l1,s1,i1),'t');
    assert.equal(finish(a.id,randomUUID(),'accepted',"'fake_id'"),'f');
    sql(`SELECT public.whatsapp_revoke_order_consent(public_token) FROM public.orders WHERE id='${o1}';`);
    assert.equal(allowed(a.id,l1,s1,i1),'f');assert.equal(finish(a.id,l1,'suppressed'),'t');
    const l2=randomUUID(),b=claim(s2,l2);assert.equal(b.tenant_id,t2);
    sql(`UPDATE public.order_whatsapp_outbox SET lease_until=clock_timestamp()-interval '1 second' WHERE id='${b.id}';`);
    assert.equal(claim(s2,randomUUID()),null);
    assert.equal(query(`state FROM public.order_whatsapp_outbox WHERE id='${b.id}'`),'uncertain');
    assert.equal(finish(b.id,l2,'accepted',"'late_id'"),'f');
    const o3=seed(t1,s1),l3=randomUUID(),c=claim(s1,l3);
    sql(`UPDATE public.orders SET operational_status='accepted' WHERE id='${o3}';`);
    assert.equal(allowed(c.id,l3,s1,i1),'f');assert.equal(finish(c.id,l3,'suppressed'),'t');
    const l4=randomUUID(),d=claim(s1,l4);assert.equal(d.event,'accepted');
    assert.equal(finish(d.id,l4,'accepted',"'fake_accepted'"),'t');
    assert.equal(claim(s1,randomUUID()),null);
    seed(t1,s1);assert.equal(prefs(t1,s1,false),'t');assert.equal(prefs(t1,s1,true),'t');assert.equal(claim(s1,randomUUID()),null);
    for(const role of ['anon','authenticated']){
      assert.equal(query(`has_table_privilege('${role}','public.whatsapp_dispatch_eligible','SELECT')`),'f');
      assert.equal(query(`has_function_privilege('${role}','public.whatsapp_claim_next(uuid[],uuid)','EXECUTE')`),'f');
    }
    console.log('MVP-24A PostgreSQL: OK — '+files.length+' migrations, consentimento, isolamento, lease, expiração e ACL.');
  }finally{try{run(['rm','-f',container]);}catch{}}
}
main().catch(e=>{console.error(e.stderr?String(e.stderr):e);process.exitCode=1;});

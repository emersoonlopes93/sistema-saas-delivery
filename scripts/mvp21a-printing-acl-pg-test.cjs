'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {startDisposable,stopDisposable,psql,applyRepositoryMigrations}=require('./lib/disposable-db.cjs');
async function main(){
 const name=`pedehub-acl-${process.pid}`;let db='acl_clean';
 const sql=(s,extra=[])=>psql(name,db,s,extra).trim();
 const files=fs.readdirSync(path.join(__dirname,'..','supabase','migrations')).sort();
 const m61=fs.readFileSync(path.join(__dirname,'..','supabase','migrations',files.find(x=>x.includes('mvp21a_native_push_devices'))),'utf8');
 const m62=fs.readFileSync(path.join(__dirname,'..','supabase','migrations',files.find(x=>x.includes('mvp21a_printing_rpc_acl'))),'utf8');
 const funcs="'enqueue_print_job','claim_print_jobs','renew_print_job_lease','complete_print_job','fail_print_job','cancel_print_job'";
 try {
  await startDisposable(name);const count=applyRepositoryMigrations(name,db,{limit:62});assert.equal(count,62);
  db='acl_upgrade';assert.equal(applyRepositoryMigrations(name,db,{limit:60}),60);
  const grant=`DO $$ DECLARE f regprocedure; BEGIN FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN (${funcs}) LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated',f); END LOOP; END $$;`;
  const query=`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN (${funcs}) AND has_function_privilege('anon',p.oid,'EXECUTE') AND has_function_privilege('authenticated',p.oid,'EXECUTE')`;
  sql(grant);sql("GRANT ALL ON public.print_jobs,public.print_job_events,public.print_agents,public.store_printers TO anon,authenticated; GRANT SELECT (rendered_text) ON public.print_jobs TO PUBLIC;");assert.equal(sql(query),'6');
  sql(m61);assert.equal(sql(query),'6','61 preserves grants after CREATE OR REPLACE');
  sql(m62);sql(m62);assert.equal(sql(query),'0');
  assert.equal(sql(`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN (${funcs}) AND has_function_privilege('service_role',p.oid,'EXECUTE')`),'6');
  for(const role of ['anon','authenticated']) {
   assert.equal(sql(`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN (${funcs}) AND has_function_privilege('${role}',p.oid,'EXECUTE')`),'0');
   assert.equal(sql(`SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN ('print_jobs','print_job_events','print_agents','store_printers') AND (has_table_privilege('${role}',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege('${role}',c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))`),'0');
   for(const stmt of [`SELECT public.cancel_print_job(NULL,NULL,NULL,NULL,NULL)`,`SELECT * FROM public.print_jobs`]) assert.throws(()=>sql(`SET ROLE ${role}; ${stmt};`,['--set','VERBOSITY=verbose']),e=>String(e.stderr).includes('42501'));
  }
  assert.equal(sql("SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN ('print_jobs','print_job_events','print_agents','store_printers') AND has_table_privilege('service_role',c.oid,'SELECT,INSERT,UPDATE,DELETE')"),'4');
  assert.equal(sql('SET ROLE service_role; SELECT count(*) FROM public.print_jobs;'),'0');
  assert.throws(()=>sql('SET ROLE service_role; SELECT public.cancel_print_job(NULL,NULL,NULL,NULL,NULL);',['--set','VERBOSITY=verbose']),e=>!String(e.stderr).includes('42501') && /print_job_not_found/.test(String(e.stderr)));
  sql("ALTER FUNCTION public.cancel_print_job(uuid,uuid,uuid,uuid,text) RESET ALL;");
  assert.throws(()=>sql(m62),/unexpected privileged function metadata/);
  console.log(JSON.stringify({result:'PASS',postgres:'17.11',clean:count,upgrade:'60->61->62',drift:6,corrected:6,idempotent:true,denialSqlstate:'42501'}));
 }finally{stopDisposable(name);}
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});

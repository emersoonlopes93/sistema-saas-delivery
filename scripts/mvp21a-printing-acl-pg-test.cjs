'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {startDisposable,stopDisposable,psql,applyRepositoryMigrations}=require('./lib/disposable-db.cjs');
async function main(){
 const name=`pedehub-acl-${process.pid}`,db='acl_test';
 const sql=s=>psql(name,db,s).trim();
 const files=fs.readdirSync(path.join(__dirname,'..','supabase','migrations')).sort();
 const m61=fs.readFileSync(path.join(__dirname,'..','supabase','migrations',files.find(x=>x.includes('mvp21a_native_push_devices'))),'utf8');
 const m62=fs.readFileSync(path.join(__dirname,'..','supabase','migrations',files.find(x=>x.includes('mvp21a_printing_rpc_acl'))),'utf8');
 const funcs="'enqueue_print_job','claim_print_jobs','renew_print_job_lease','complete_print_job','fail_print_job','cancel_print_job'";
 try {
  await startDisposable(name);const count=applyRepositoryMigrations(name,db);assert.equal(count,62);
  const grant=`DO $$ DECLARE f regprocedure; BEGIN FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN (${funcs}) LOOP EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated',f); END LOOP; END $$;`;
  const query=`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN (${funcs}) AND has_function_privilege('anon',p.oid,'EXECUTE') AND has_function_privilege('authenticated',p.oid,'EXECUTE')`;
  sql(grant);assert.equal(sql(query),'6');
  sql(m61);assert.equal(sql(query),'6','61 preserves grants after CREATE OR REPLACE');
  sql(m62);sql(m62);assert.equal(sql(query),'0');
  assert.equal(sql(`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN (${funcs}) AND has_function_privilege('service_role',p.oid,'EXECUTE')`),'6');
  assert.throws(()=>sql("SET ROLE anon; SELECT public.cancel_print_job(NULL,NULL,NULL,NULL,NULL);"));
  console.log(JSON.stringify({result:'PASS',postgres:'17.11',migrations:count,drift:6,corrected:6,idempotent:true}));
 }finally{stopDisposable(name);}
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});

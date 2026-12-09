#!/usr/bin/env node
'use strict';
// Only a named, isolated local Docker restore; fixtures are unique and never touch real tenant/job IDs.
const assert=require('node:assert/strict'),{execFileSync,execFile}=require('node:child_process'),{promisify}=require('node:util'),{randomUUID}=require('node:crypto');
const container=process.argv[2],db='restore_audit';
if(!/^pedehub-acl176-\d+$/.test(container||''))throw Error('Refusing non-audit container');
const meta=JSON.parse(execFileSync('docker',['inspect',container],{encoding:'utf8'}))[0];
if(meta.HostConfig.NetworkMode!=='none'||Object.keys(meta.HostConfig.PortBindings||{}).length||!meta.State.Running||meta.Mounts.some(m=>m.Type!=='tmpfs'))throw Error('Restore container is not isolated');
const args=q=>['exec','-i',container,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d',db,'-c',q];
const sql=q=>execFileSync('docker',args(q),{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const service=q=>sql('SET ROLE service_role; '+q),invoke=promisify(execFile);
const [t,s,s2,c,o,p,a,t2,s3]=Array.from({length:9},randomUUID),tag=randomUUID().slice(0,12);let checks=0;
const eq=(a,b)=>{assert.deepEqual(a,b);checks++};
async function main(){
 assert.ok(['62','63'].includes(sql("SELECT count(*) FROM supabase_migrations.schema_migrations")),'Expected restored migration history 62 or 63');checks++;
 sql(`INSERT INTO public.tenants(id,name,slug) VALUES('${t}','Synthetic ACL','acl-${tag}'); INSERT INTO public.stores(id,tenant_id,name,slug) VALUES('${s}','${t}','Synthetic','acl-${tag}'),('${s2}','${t}','Synthetic B','aclb-${tag}'); INSERT INTO public.customers(id,tenant_id,name,phone) VALUES('${c}','${t}','Synthetic','11999991111'); INSERT INTO public.orders(id,tenant_id,store_id,customer_id,order_number,idempotency_key,request_hash,fulfillment_type,customer_name,customer_phone,subtotal_cents,total_cents,payment_method) VALUES('${o}','${t}','${s}','${c}',1,'${randomUUID()}','${'a'.repeat(64)}','pickup','Synthetic','11999991111',1000,1000,'pix'); INSERT INTO public.store_printers(id,tenant_id,store_id,name,destination,connection_type,connection_target) VALUES('${p}','${t}','${s}','Synthetic','counter','simulator','synthetic'); INSERT INTO public.print_agents(id,tenant_id,store_id,name,token_hash,token_prefix) VALUES('${a}','${t}','${s}','Synthetic','${randomUUID().replaceAll('-','').repeat(2)}','test-prefix');`);
 const print=(key,trigger='manual',reprint=false,original=null)=>`SELECT public.enqueue_print_job('${t}','${s}','${p}','${o}',NULL,'counter','counter_receipt','80mm','${trigger}',${reprint},${original?`'${original}'`:'NULL'},${reprint?1:0},1,'${key}',3,'synthetic','dGVzdA==','${'e'.repeat(64)}',NULL,NULL);`;
 const pair=await Promise.all([invoke('docker',args('SET ROLE service_role; '+print('mobile-'+tag))),invoke('docker',args('SET ROLE service_role; '+print('web-'+tag)))]);const jobs=pair.map(x=>JSON.parse(x.stdout.trim())),job=jobs[0].jobId;eq(jobs[1].jobId,job);
 for(const phase of ['auto_order_created','auto_order_accepted','auto_order_ready']){const x=JSON.parse(service(print(phase+'-'+tag,phase)));eq(JSON.parse(service(print(phase+'-'+tag,phase))).jobId,x.jobId);}
 const reprint=JSON.parse(service(print('reprint-'+tag,'reprint',true,job)));eq(reprint.isReprint,true);eq(JSON.parse(service(print('reprint-'+tag,'reprint',true,job))).jobId,reprint.jobId);
 assert.throws(()=>service(`SELECT public.claim_print_jobs('${t}','${s2}','${a}',1,60,NULL);`),/print_agent_unauthorized/);checks++;
 sql(`INSERT INTO public.tenants(id,name,slug) VALUES('${t2}','Synthetic ACL B','acl2-${tag}'); INSERT INTO public.stores(id,tenant_id,name,slug) VALUES('${s3}','${t2}','Synthetic C','aclc-${tag}');`);
 assert.throws(()=>service(`SELECT public.claim_print_jobs('${t2}','${s3}','${a}',1,60,NULL);`),/print_agent_unauthorized/);checks++;
 const concurrentClaims=await Promise.all([invoke('docker',args(`SET ROLE service_role; SELECT public.claim_print_jobs('${t}','${s}','${a}',1,60,NULL);`)),invoke('docker',args(`SET ROLE service_role; SELECT public.claim_print_jobs('${t}','${s}','${a}',1,60,NULL);`))]);
 const claimedJobs=concurrentClaims.flatMap(x=>JSON.parse(x.stdout.trim()).jobs);eq(claimedJobs.length,2);assert.notEqual(claimedJobs[0].id,claimedJobs[1].id);checks++;
 const claimed=claimedJobs.find(x=>x.id===job);assert.ok(claimed);checks++;
 assert.throws(()=>service(`SELECT public.renew_print_job_lease('${t}','${s}','${a}','${job}','wrong-token',60);`),/lease_mismatch/);checks++;
 eq(JSON.parse(service(`SELECT public.renew_print_job_lease('${t}','${s}','${a}','${job}','${claimed.leaseToken}',60);`)).ok,true);
 eq(JSON.parse(service(`SELECT public.fail_print_job('${t}','${s}','${a}','${job}','${claimed.leaseToken}','SYNTHETIC','test',5);`)).status,'pending');
 assert.throws(()=>service(`SELECT public.complete_print_job('${t}','${s}','${a}','${job}','${claimed.leaseToken}','device_handoff',NULL);`),/lease_mismatch/);checks++;
 service(`UPDATE public.print_jobs SET next_retry_at=now()-interval '1 second' WHERE id='${job}' AND tenant_id='${t}' AND store_id='${s}' AND status='pending';`);
 const next=JSON.parse(service(`SELECT public.claim_print_jobs('${t}','${s}','${a}',1,60,NULL);`)).jobs[0];eq(next.id,job);assert.notEqual(next.leaseToken,claimed.leaseToken);checks++;
 eq(JSON.parse(service(`SELECT public.complete_print_job('${t}','${s}','${a}','${job}','${next.leaseToken}','device_handoff',NULL);`)).status,'completed');
 eq(JSON.parse(service(`SELECT public.cancel_print_job('${t}','${s}','${reprint.jobId}',NULL,'synthetic');`)).status,'canceled');
 eq(sql(`SELECT count(*) FROM public.print_jobs WHERE tenant_id='${t}'`),'5');
 console.log(JSON.stringify({result:'PASS',kind:'restored-isolated-synthetic',postgres:'17.6',checks,container,tenant:tag}));
}
main().catch(e=>{console.error(e.message);process.exitCode=1});

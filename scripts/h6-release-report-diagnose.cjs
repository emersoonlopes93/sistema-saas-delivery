// Read-only operator diagnostic. Run inside the already authorized API container.
// No token refresh, report generation, configuration write or database mutation.
const path=require('node:path');
const fs=require('node:fs');
const root=process.cwd();
const jobId=process.argv.find(v=>v.startsWith('--job='))?.slice(6);
if(!/^[a-f0-9-]{36}$/.test(jobId||''))throw Error('Supply --job=<job UUID>');
const apiRoot=fs.existsSync(path.join(root,'dist/modules/payments/payment-secrets.crypto.js'))?root:path.join(root,'apps/api');
const {createClient}=require(path.join(apiRoot,'node_modules/@supabase/supabase-js'));
const {decryptPaymentSecret}=require(path.join(apiRoot,'dist/modules/payments/payment-secrets.crypto.js'));
if(!process.env.SUPABASE_URL?.includes('zuysaglsyixtxszmrlex'))throw Error('Only the authorized DEV project is supported');
const db=createClient(process.env.SUPABASE_URL,process.env.SUPABASE_SECRET_KEY||process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
let stage='database';
(async()=>{
 const {data:j,error}=await db.from('payment_release_report_jobs').select('id,tenant_id,store_id,provider_account_id,receiving_account_id,provider_task_id,period_start,period_end,status,last_error').eq('id',jobId).single();
 if(error||!j)throw Error();
 const {data:a,error:ae}=await db.from('payment_provider_accounts').select('*').eq('id',j.provider_account_id).eq('tenant_id',j.tenant_id).eq('store_id',j.store_id).single();
 if(ae||a.external_account_id!==j.receiving_account_id)throw Error();
 stage='decrypt';const token=decryptPaymentSecret(a.oauth_access_token_enc,{tenantId:a.tenant_id,storeId:a.store_id,providerCode:a.provider_code,field:'oauth_access_token_enc'});
 const get=async route=>{const r=await fetch('https://api.mercadopago.com'+route,{method:'GET',redirect:'error',headers:{authorization:'Bearer '+token},signal:AbortSignal.timeout(30000)});return {http:r.status,body:await r.json().catch(()=>({}))};};
 stage='identity';const me=await get('/users/me');
 if(me.http!==200||String(me.body.id)!==j.receiving_account_id){console.log(JSON.stringify({stage,http:me.http,identityMatches:false}));return;}
 const output={jobId:j.id,identityMatches:true,environment:a.environment,scope:a.oauth_scopes??a.oauth_scope??null,jobStatus:j.status,period:{from:j.period_start,to:j.period_end}};
 if(j.provider_task_id){
  stage='task';const t=await get('/v1/account/release_report/task/'+encodeURIComponent(j.provider_task_id)),x=t.body;
  const delta=(v,expected)=>Number.isFinite(Date.parse(v))?Date.parse(v)-Date.parse(expected):null;
  output.task={http:t.http,keys:Object.keys(x),taskMatches:String(x.id)===j.provider_task_id,ownerMatches:String(x.user_id)===j.receiving_account_id,accountPresent:x.account_id!=null,accountEqualsOwner:x.account_id!=null&&x.user_id!=null&&String(x.account_id)===String(x.user_id),status:x.status??null,reportId:x.report_id==null?null:String(x.report_id),subType:x.sub_type??null,reportType:x.report_type??null,isReserve:x.is_reserve??null,isTest:x.is_test??null,currency:x.currency_id??null,format:x.format??null,beginDeltaMs:delta(x.begin_date,j.period_start),endDeltaMs:delta(x.end_date,j.period_end),filePresent:typeof x.file_name==='string'&&!!x.file_name,fileSafe:typeof x.file_name==='string'&&/^[a-zA-Z0-9_.-]{1,200}\.csv$/i.test(x.file_name)&&!x.file_name.includes('..')};
 }
 stage='configuration';const config=await get('/v1/account/release_report/config'),c=config.body;
 output.configuration={http:config.http,keys:Object.keys(c),columns:Array.isArray(c.columns)?c.columns.map(v=>v.key).filter(v=>/^[A-Z_]+$/.test(v)):[],timezone:c.display_timezone,translation:c.report_translation,reportLanguage:c.report_language,headerLanguage:c.header_language,fileConfig:c.file_config?Object.fromEntries(Object.entries(c.file_config).filter(([k,v])=>['type','format','compression','compressed'].includes(k)&&['string','boolean'].includes(typeof v))):null,separator:c.separator,scheduled:c.scheduled,hasExternalIntegration:!!(c.sftp_info||c.webhook),hasNotifications:!!c.notification_email_list?.length};
 for(const name of ['search','list']){
  stage=name;const r=await get('/v1/account/release_report/'+name+(name==='search'?'?limit=100&offset=0':''));
  const rows=Array.isArray(r.body)?r.body:r.body.results;
  output[name]={http:r.http,keys:Object.keys(r.body),paging:r.body.paging,count:Array.isArray(rows)?rows.length:null,rowKeys:Array.isArray(rows)&&rows.length?Object.keys(rows[0]):[],matchingPeriodCount:Array.isArray(rows)?rows.filter(v=>String(v.user_id??v.account_id)===j.receiving_account_id&&Date.parse(v.begin_date)===Date.parse(j.period_start)&&Math.abs(Date.parse(v.end_date)-Date.parse(j.period_end))<=1000).length:null,officialCode:/^[a-z][a-z0-9_]{1,80}$/.test(r.body.error||'')?r.body.error:null};
 }
 console.log(JSON.stringify(output,null,2));
})().catch(()=>{console.error(JSON.stringify({stage,error:'read_only_diagnostic_failed_no_secrets_printed'}));process.exitCode=1;});

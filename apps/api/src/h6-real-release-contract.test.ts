import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseReportDayRange, releaseReportDateLabel } from '@saas/contracts';
import { matchesReleaseIdentity, releaseConfigAssessment, releaseConfigProposal, reportFailure, RELEASE_REQUIRED_COLUMNS } from './modules/payments/mercado-pago-report.policy.js';
import { MercadoPagoPixProvider } from './modules/payments/mercado-pago.pix.provider.js';
import { ReleaseReportService } from './modules/payments/release-report.service.js';
import { parseMercadoPagoReleaseReportCsv } from './modules/payments/pix-reconciliation.service.js';

const period=releaseReportDayRange('2026-11-28','2026-11-28','America/Sao_Paulo');
const identity={accountId:'12',test:false,beginDate:period.from,endDate:period.to};
const report={id:900,account_id:12,sub_type:'release',model:'release',currency_id:'BRL',format:'CSV',begin_date:period.from,end_date:'2026-11-29T02:59:59Z',status:'enabled',file_name:'release.csv'};
const configured={columns:RELEASE_REQUIRED_COLUMNS.map(key=>({key})),display_timezone:'GMT-03',report_translation:'en',separator:';',file_name_prefix:'seller-release',frequency:{hour:3,type:'monthly',value:5}};
const csv='DATE;TRANSACTION_APPROVAL_DATE;TRANSACTION_DATE;SOURCE_ID;EXTERNAL_REFERENCE;RECORD_TYPE;DESCRIPTION;CURRENCY;GROSS_AMOUNT;SELLER_AMOUNT;MP_FEE_AMOUNT;NET_CREDIT_AMOUNT;NET_DEBIT_AMOUNT;USER_ID;APPLICATION_ID;PAYER_EMAIL\n2026-11-28T12:00:00-03:00;2026-11-28T11:00:00-03:00;2026-11-28T10:00:00-03:00;p94;order94;release;payment;BRL;3.99;3.79;-0.04;3.75;0.00;12;app1;private@example.com';

test('H6 official report identity accepts missing is_test only for reports and bounds date normalization',()=>{
 assert.equal(matchesReleaseIdentity(report,identity,'report'),true);
 assert.equal(matchesReleaseIdentity(report,identity,'task'),false);
 for(const change of [{id:null},{account_id:99},{currency_id:'USD'},{sub_type:'account_money'},{format:'XLSX'},{is_test:true},{end_date:'2026-11-30T02:59:59Z'}])assert.equal(matchesReleaseIdentity({...report,...change},identity,'report'),false);
 assert.equal(matchesReleaseIdentity({...report,end_date:'2026-11-29T03:00:00Z'},identity,'report'),true);
});

test('H6 Brazil day selection, invalid dates and display do not depend on browser timezone',()=>{
 assert.deepEqual(period,{from:'2026-11-28T03:00:00.000Z',to:'2026-11-29T02:59:59.999Z'});
 assert.equal(releaseReportDateLabel(period.from,'America/Sao_Paulo'),'28/11/2026');
 assert.equal(releaseReportDateLabel(period.to,'America/Sao_Paulo'),'28/11/2026');
 assert.throws(()=>releaseReportDayRange('2026-02-28','2026-02-30','America/Sao_Paulo'));
});

test('H6 official CSV permits transaction dates and split seller amount without inventing platform settlement',()=>{
 const [line]=parseMercadoPagoReleaseReportCsv(csv);
 assert.equal(line.grossCents,399);assert.equal(line.sellerAmountCents,379);assert.equal(line.gatewayFeeCents,4);assert.equal(line.settledMerchantNetCents,375);
 assert.equal(line.settledPlatformCommissionCents,null);assert.equal(line.rawLine.merchantGatewayFeeCents,4);
 assert.ok(!JSON.stringify(line).includes('private@example.com'));
 const [refund]=parseMercadoPagoReleaseReportCsv(csv.replace(';release;payment;',';release;refund;').replace(';3.75;0.00;',';0.00;-3.75;'));
 assert.equal(refund.recordType,'financial_adjustment');assert.equal(refund.refundedCents,375);
 assert.throws(()=>parseMercadoPagoReleaseReportCsv(csv.replace('2026-11-28T12:00:00-03:00','2026-11-28T12:00:00')));
 assert.equal(parseMercadoPagoReleaseReportCsv(csv.replace('2026-11-28T12:00:00-03:00','2026-11-28T12:00:00'),'GMT-03')[0].settledAt,'2026-11-28T12:00:00-03:00');
});

test('H6 config proposals preserve notifications, scheduling preferences and unknown fields; shared credentials block writes',()=>{
 assert.equal(releaseConfigAssessment(null,'America/Sao_Paulo').status,'missing');
 assert.equal(releaseConfigAssessment(configured,'America/Sao_Paulo').status,'configured');
 const raw={...configured,columns:[{key:'SOURCE_ID'}],scheduled:true,notification_email_list:['owner@example.com'],custom_preference:'keep'};
 const proposal=releaseConfigProposal(raw,'America/Sao_Paulo');
 assert.deepEqual(proposal.notification_email_list,raw.notification_email_list);assert.deepEqual(proposal.frequency,raw.frequency);
 assert.equal(proposal.custom_preference,'keep');assert.ok(!('scheduled' in proposal));assert.equal(raw.columns.length,1);
 assert.throws(()=>releaseConfigProposal({...raw,sftp_info:{password:'masked'}},'America/Sao_Paulo'),/shared/);
});

test('H6 provider paginates the official report search without treating report IDs as task IDs',async()=>{
 const seen:string[]=[];
 const provider=new MercadoPagoPixProvider({fetchImpl:async input=>{
  const url=new URL(String(input));seen.push(url.pathname+url.search);
  const offset=Number(url.searchParams.get('offset'));
  return new Response(JSON.stringify({paging:{total:101,offset,limit:100},results:offset===0?Array.from({length:100},(_,i)=>({...report,id:i+1})): [{...report,id:101}]}));
 }});
 const result=await provider.searchReleaseReports(period.from,period.to,'isolated-token','12');
 assert.ok(result.ok);if(result.ok)assert.equal(result.value.length,101);
 assert.equal(seen.length,2);assert.ok(seen[1].includes('offset=100'));assert.ok(seen.every(url=>!url.includes('/task/')));
});

function harness(options:{task?:any;csv?:string;reports?:any[];tasks?:any[];config?:any;configHttp?:number;identityHttp?:number;createHttp?:number;olderConflict?:boolean}={}){
 const finishes:any[]=[],ingestions:any[]=[],requests:{path:string;method:string;body?:any}[]=[];
 let configuration=options.config===undefined?configured:options.config;
 const job={id:'job',tenant_id:'tenant',store_id:'store',provider_account_id:'account',receiving_account_id:'12',status:'unknown',creation_outcome:'unknown',period_start:period.from,period_end:period.to,period_timezone:'America/Sao_Paulo',attempts:1,lease_token:'lease'};
 const account={id:'account',tenant_id:'tenant',store_id:'store',provider_code:'mercado_pago',external_account_id:'12',environment:'production',auth_status:'authorized',verified_live_mode:true};
 const provider=new MercadoPagoPixProvider({fetchImpl:async(input,init)=>{
  const url=new URL(String(input)),method=init?.method??'GET';requests.push({path:url.pathname,method,...(init?.body?{body:JSON.parse(String(init.body))}:{})});
  if(url.pathname==='/users/me')return new Response(JSON.stringify({id:12,tags:[]}),{status:options.identityHttp??200});
  if(url.pathname.endsWith('/config')){
   if(method!=='GET'){configuration=JSON.parse(String(init!.body));return new Response(JSON.stringify(configuration));}
   return new Response(JSON.stringify(configuration??{}),{status:options.configHttp??(configuration===null?404:200)});
  }
  if(url.pathname.endsWith('/task/7'))return new Response(JSON.stringify(options.task??{}));
  if(url.pathname.endsWith('/search'))return new Response(JSON.stringify({paging:{total:(options.reports??[report]).length,limit:100,offset:0},results:options.reports??[report]}));
  if(url.pathname.endsWith('/list'))return new Response(JSON.stringify(options.tasks??[]));
  if(url.pathname.endsWith('/release.csv'))return new Response(options.csv??csv);
  if(url.pathname==='/v1/account/release_report'&&method==='POST')return new Response(JSON.stringify({error:'invalid_columns'}),{status:options.createHttp??400});
  throw Error('Unexpected provider request '+url.pathname);
 }});
 const db={from(table:string){const q:any={select(){return q},eq(){return q},in(){return q},single:async()=>({data:table==='stores'?{settings:{timezone:'America/Sao_Paulo'}}:account,error:null}),maybeSingle:async()=>({data:account,error:null}),then(resolve:any){return Promise.resolve({data:[{provider_charge_id:'p94',order_id:'order94',gateway_fee_cents:options.olderConflict?5:4,settled_merchant_net_cents:375,financial_observed_at:'2026-11-29T00:00:00Z'}],error:null}).then(resolve)}};return q;},async rpc(name:string,args:any){if(name==='claim_release_report_job')return {data:job,error:null};if(name==='finish_release_report_job_v2'){finishes.push(args);return {data:{},error:null};}throw Error('Unexpected RPC '+name);}};
 const service=new ReleaseReportService({getAdminClient:()=>db} as any,{getMercadoPagoProvider:()=>provider} as any,{getValidAccessToken:async()=> 'isolated-token'} as any,{ingestSettlementReport:async(_tenant:string,_store:string,input:any)=>{ingestions.push(input);return {reportId:'local-report'};}} as any);
 return {service,job,finishes,ingestions,requests};
}
async function enabled(fn:()=>Promise<void>){const previous=process.env.MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED;process.env.MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED='true';try{await fn();}finally{if(previous===undefined)delete process.env.MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED;else process.env.MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED=previous;}}

test('H6 unknown job recovers an enabled report without a new POST or a fabricated task ID',()=>enabled(async()=>{
 const h=harness();await h.service.process('job','tenant','store');
 assert.equal(h.finishes.at(-1).p_status,'completed');assert.equal(h.finishes.at(-1).p_details.reportId,'900');
 assert.equal(h.finishes.at(-1).p_task,undefined);assert.ok(h.requests.every(r=>r.method==='GET'&&!r.path.includes('/task/')));
 assert.equal(h.ingestions[0].lines[0].settledPlatformCommissionCents,null);assert.equal(h.ingestions[0].lines[0].settledMerchantNetCents,375);
}));

test('H6 empty/ambiguous searches remain safe and list recovers actual task IDs separately',()=>enabled(async()=>{
 const empty=harness({reports:[]});await empty.service.process('job','tenant','store');assert.equal(empty.finishes.at(-1).p_status,'unknown');assert.equal(empty.finishes.at(-1).p_details.diagnostic.category,'not_found');assert.ok(empty.requests.every(r=>r.method==='GET'));
 const ambiguous=harness({reports:[report,{...report,id:901,file_name:'other.csv'}]});await ambiguous.service.process('job','tenant','store');assert.equal(ambiguous.ingestions.length,0);assert.equal(ambiguous.finishes.at(-1).p_details.diagnostic.category,'ambiguous');
 const tasks=harness({reports:[],tasks:[{...report,id:7,report_id:900,is_test:false,status:'processing'}]});await tasks.service.process('job','tenant','store');assert.equal(tasks.finishes.at(-1).p_task,'7');assert.equal(tasks.finishes.at(-1).p_details.reportId,'900');
}));

test('H6 preserves newer Payments API evidence when an older report conflicts',()=>enabled(async()=>{
 const h=harness({olderConflict:true});await h.service.process('job','tenant','store');assert.equal(h.ingestions[0].lines[0].recordType,'financial_adjustment');assert.equal(h.ingestions[0].lines[0].rawLine.reason,'conflicts_with_newer_payment_api');
}));

test('H6 separates missing configuration, authorization, definite rejection and unknown creation',()=>enabled(async()=>{
 const missing=harness({config:null});missing.job.status='queued';missing.job.creation_outcome='not_submitted';await missing.service.process('job','tenant','store');assert.equal(missing.finishes.at(-1).p_status,'failed');assert.equal(missing.finishes.at(-1).p_details.diagnostic.category,'configuration');assert.ok(missing.requests.every(r=>r.method==='GET'));
 const identityDenied=harness({identityHttp:401});await identityDenied.service.process('job','tenant','store');assert.equal(identityDenied.finishes.at(-1).p_details.diagnostic.httpStatus,401);assert.equal(identityDenied.finishes.at(-1).p_details.diagnostic.category,'authorization');
 const unauthorized=harness({configHttp:403});await unauthorized.service.process('job','tenant','store');assert.equal(unauthorized.finishes.at(-1).p_details.diagnostic.httpStatus,403);assert.equal(unauthorized.finishes.at(-1).p_details.diagnostic.category,'authorization');
 for(const http of [400,503]){const h=harness({createHttp:http});h.job.status='queued';h.job.creation_outcome='not_submitted';await h.service.process('job','tenant','store');assert.equal(h.requests.filter(r=>r.method==='POST').length,1);assert.equal(h.finishes.at(-1).p_status,http===400?'failed':'unknown');assert.equal(h.finishes.at(-1).p_details.diagnostic.officialCode,'invalid_columns');assert.equal(h.finishes.at(-1).p_details.diagnostic.httpStatus,http);}
}));

test('H6 configuration writes require a matching version and preserve current account preferences',()=>enabled(async()=>{
 const raw={...configured,report_translation:'pt',notification_email_list:['owner@example.com']},h=harness({config:raw});
 await assert.rejects(()=>h.service.prepareConfiguration('tenant','store','stale'),/mudou/);assert.ok(h.requests.every(r=>r.method==='GET'));
 const result=await h.service.prepareConfiguration('tenant','store',releaseConfigAssessment(raw,'America/Sao_Paulo').version);
 assert.equal(result.status,'configured');const put=h.requests.find(r=>r.method==='PUT')!;assert.deepEqual(put.body.notification_email_list,raw.notification_email_list);
 const absent=harness({config:null});await absent.service.prepareConfiguration('tenant','store',releaseConfigAssessment(null,'America/Sao_Paulo').version);assert.equal(absent.requests.filter(r=>r.method==='POST').length,1);
}));

 test('H6 legacy provider normalization is restricted to whole UTC days and keeps stored periods',()=>enabled(async()=>{
 const legacy={...identity,beginDate:'2026-11-28T00:00:00Z',endDate:'2026-11-28T23:59:59Z',legacyTimezone:'America/Sao_Paulo'};
 assert.equal(matchesReleaseIdentity(report,legacy,'report'),true);
 assert.equal(matchesReleaseIdentity(report,{...legacy,legacyTimezone:undefined},'report'),false);
 assert.equal(matchesReleaseIdentity(report,{...legacy,beginDate:'2026-11-28T00:01:00Z'},'report'),false);
 const h=harness();Object.assign(h.job,{period_start:legacy.beginDate,period_end:legacy.endDate,period_timezone:null});
 await h.service.process('job','tenant','store');assert.equal(h.finishes.at(-1).p_status,'completed');
 assert.equal(h.finishes.at(-1).p_details.diagnostic.periodNormalized,true);
 assert.equal(h.ingestions[0].periodStart,period.from);assert.equal(h.job.period_start,legacy.beginDate);
 }));
 test('H6 supports observed production language keys without overwriting documented ones',()=>{
 const {report_translation,...rest}=configured;
 const actual={...rest,header_language:'en',report_language:'technical_en',file_config:{}};
 assert.equal(releaseConfigAssessment(actual,'America/Sao_Paulo').status,'configured');
 const proposal=releaseConfigProposal({...actual,header_language:'pt'},'America/Sao_Paulo');
 assert.equal(proposal.header_language,'en');assert.equal(proposal.report_language,'technical_en');assert.equal('report_translation' in proposal,false);
 });

 test('H6 timeout is distinguished from HTTP rejection and preserves unknown creation',async()=>{
 const provider=new MercadoPagoPixProvider({fetchImpl:async()=>{throw new DOMException('timed out','TimeoutError')}});
 const result=await provider.createSettlementReport({reportType:'release_report',beginDate:period.from,endDate:period.to},{sellerAccessToken:'isolated-token'});
 assert.equal(result.ok,false);if(!result.ok){const diagnostic=reportFailure('create',result.error,'unknown');assert.equal(diagnostic.category,'timeout');assert.equal(diagnostic.creationOutcome,'unknown');assert.equal(diagnostic.recoverable,true);}
 });

 test('H6 exclusive provider midnight cannot include releases from the next store day',()=>enabled(async()=>{
 const h=harness({reports:[{...report,end_date:'2026-11-29T03:00:00Z'}],csv:csv.replace('2026-11-28T12:00:00-03:00','2026-11-29T00:00:00-03:00')});
 await h.service.process('job','tenant','store');assert.equal(h.finishes.at(-1).p_status,'completed');
 assert.equal(h.ingestions[0].periodEnd,period.to);assert.equal(h.ingestions[0].lines[0].providerChargeId,null);
 }));

 test('H6 envia datas UTC sem milissegundos no POST do Mercado Pago',async()=>{
 const bodies:any[]=[];const p=new MercadoPagoPixProvider({fetchImpl:async(_url,init)=>{bodies.push(JSON.parse(String(init?.body)));return new Response(JSON.stringify({id:123,status:'pending'}),{status:202});}});
 for(const [beginDate,endDate] of [['2026-11-28 03:00:00+00','2026-11-29 02:59:59.999+00'],['2026-11-28T00:00:00-03:00','2026-11-28T23:59:59.999-03:00'],[period.from,period.to]]){
  const r=await p.createSettlementReport({reportType:'release_report',beginDate,endDate},{sellerAccessToken:'fixture'});assert.equal(r.ok,true);
 }
 for(const body of bodies)assert.deepEqual(body,{begin_date:'2026-11-28T03:00:00Z',end_date:'2026-11-29T02:59:59Z'});
 const bad=await p.createSettlementReport({reportType:'release_report',beginDate:'2026-11-28',endDate:period.to},{sellerAccessToken:'fixture'});assert.equal(bad.ok,false);assert.equal(bodies.length,3);
 });

test('H6 rejeição conhecida não vira desconhecida em nova consulta do worker',()=>enabled(async()=>{
 const h=harness({reports:[]});Object.assign(h.job,{status:'unknown',creation_outcome:'rejected',last_error:'report_create_failed',diagnostic:{stage:'create',httpStatus:400,officialCode:'invalid_begin_date',category:'validation',creationOutcome:'rejected'}});
 await h.service.process('job','tenant','store');const finish=h.finishes.at(-1);
 assert.equal(finish.p_status,'failed');assert.equal(finish.p_details.creationOutcome,'rejected');assert.equal(finish.p_details.diagnostic.officialCode,'invalid_begin_date');
 assert.ok(h.requests.every(r=>r.method==='GET'&&!r.path.endsWith('/search')&&!r.path.endsWith('/list')));
}));

test('H6 resposta real reserva correlaciona usuário, conta interna, tarefa e arquivo sem alterar liquidação',()=>enabled(async()=>{
 const task={id:7,user_id:12,account_id:55,sub_type:'release',report_type:'bank',is_reserve:true,is_test:false,currency_id:'BRL',format:'CSV',begin_date:period.from,end_date:'2026-11-29T02:59:59Z',status:'processed',report_id:900,file_name:'release.csv'};
 const reserveReport={...report,user_id:12,account_id:55,model:'reserve'};
 const h=harness({task,reports:[reserveReport],csv:csv.replace(';-0.04;3.75;', ';-0.24;3.75;')});Object.assign(h.job,{status:'processing',creation_outcome:'accepted',provider_task_id:'7'});
 await h.service.process('job','tenant','store');assert.equal(h.finishes.at(-1).p_status,'completed');
 assert.equal(h.finishes.at(-1).p_details.reportId,'900');assert.equal(h.ingestions[0].lines[0].recordType,'financial_adjustment');assert.equal(h.ingestions[0].lines[0].rawLine.reason,'reserve_report_requires_review');
 assert.ok(h.requests.some(r=>r.path.endsWith('/task/7')));assert.ok(h.requests.some(r=>r.path.endsWith('/search')));assert.ok(h.requests.every(r=>r.method==='GET'));
 for(const bad of [{...reserveReport,account_id:56},{...reserveReport,user_id:13},{...reserveReport,model:'release'},{...reserveReport,subtype:'account_money'},{...reserveReport,report_type:'other'},{...reserveReport,file_name:'other.csv'},{...reserveReport,currency_id:'USD'}]){
  const mismatch=harness({task,reports:[bad]});Object.assign(mismatch.job,{status:'processing',creation_outcome:'accepted',provider_task_id:'7'});await mismatch.service.process('job','tenant','store');assert.equal(mismatch.ingestions.length,0);assert.ok(!mismatch.requests.some(r=>r.path.endsWith('/release.csv')));
 }
 const badModel=harness({task:{...task,model:'account_money'},reports:[reserveReport]});Object.assign(badModel.job,{status:'processing',provider_task_id:'7'});await badModel.service.process('job','tenant','store');assert.equal(badModel.ingestions.length,0);
 const badTask=harness({task:{...task,user_id:13},reports:[reserveReport]});Object.assign(badTask.job,{status:'processing',provider_task_id:'7'});await badTask.service.process('job','tenant','store');assert.equal(badTask.ingestions.length,0);
}));

test('H6 CSV sanitizado de reserva reproduz cabeçalhos e valores observados da cobrança',()=>{
 const fixture=[
 'DATE;TRANSACTION_APPROVAL_DATE;SOURCE_ID;RECORD_TYPE;EXTERNAL_REFERENCE;DESCRIPTION;CURRENCY;NET_CREDIT_AMOUNT;NET_DEBIT_AMOUNT;GROSS_AMOUNT;MP_FEE_AMOUNT;SELLER_AMOUNT;PAYMENT_METHOD;PAYMENT_METHOD_TYPE;APPLICATION_ID;USER_ID',
 '2026-11-28T06:19:14.000-03:00;2026-11-28T06:19:13.000-03:00;p94;release;order94;payment;BRL;3.75;0.00;3.99;-0.24;0.00;pix;bank_transfer;app;12'
 ].join('\n');
 const [line]=parseMercadoPagoReleaseReportCsv(fixture,'GMT-03');assert.equal(line.grossCents,399);assert.equal(line.gatewayFeeCents,24);assert.equal(line.settledMerchantNetCents,375);assert.equal(line.sellerAmountCents,0);assert.equal(line.settledPlatformCommissionCents,null);
});

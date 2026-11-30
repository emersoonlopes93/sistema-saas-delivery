import test from 'node:test';
import assert from 'node:assert/strict';
import { MercadoPagoPixProvider } from './modules/payments/mercado-pago.pix.provider.js';
import { ReleaseReportService } from './modules/payments/release-report.service.js';
import { parseMercadoPagoReleaseReportCsv } from './modules/payments/pix-reconciliation.service.js';

test('H6 report task validates seller, period, currency, format and test mode before accepting processed',async()=>{
 const raw:any={id:1,report_id:900,status:'processed',sub_type:'release',account_id:12,currency_id:'BRL',format:'CSV',is_test:true,begin_date:'2026-11-01T00:00:00Z',end_date:'2026-11-02T00:00:00Z',file_name:'release.csv'};
 const p=new MercadoPagoPixProvider({fetchImpl:async()=>new Response(JSON.stringify(raw))});
 const context={sellerAccessToken:'isolated-token',reportIdentity:{accountId:'12',beginDate:raw.begin_date,endDate:raw.end_date,test:true}};
 const success=await p.getSettlementReportTask('1',context);
 assert.ok(success.ok);if(success.ok)assert.equal(success.value.status,'ready');
 for(const [key,value] of Object.entries({account_id:99,currency_id:'USD',format:'XLSX',is_test:false,begin_date:'2026-10-01T00:00:00Z'})) {
  const old=raw[key];raw[key]=value;
  assert.equal((await p.getSettlementReportTask('1',context)).ok,false);raw[key]=old;
 }
});

test('H6 download refuses arbitrary URLs and path traversal; bounds size and forbids redirects',async()=>{
 let calls=0;
 const p=new MercadoPagoPixProvider({fetchImpl:async(_url,init)=>{
  calls++;assert.equal(init?.redirect,'error');return new Response('x'.repeat(5_000_001));
 }});
 for(const name of ['https://evil.example/a.csv','../report.csv','foo.xlsx','..csv']) {
  assert.equal((await p.downloadSettlementReport(name,{sellerAccessToken:'isolated-token'})).ok,false);
 }
 assert.equal(calls,0);
 assert.equal((await p.downloadSettlementReport('release.csv',{sellerAccessToken:'isolated-token'})).ok,false);
 assert.equal(calls,1);
});

test('H6 feature flag prevents requests, retries and background database access',async()=>{
 const previous=process.env.MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED;
 process.env.MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED='false';
 const service=new ReleaseReportService({getAdminClient(){throw Error('database_must_not_be_accessed');}} as any,{} as any,{} as any,{} as any);
 try {
  await assert.rejects(()=>service.request('t','s','2026-11-01','2026-11-02'),/desativada/);
  await assert.rejects(()=>service.retry('t','s','j'),/desativada/);
  await service.recover();
 }finally{if(previous===undefined)delete process.env.MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED;else process.env.MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED=previous;}
});

test('H6 parses signed official fees without retaining unnecessary personal CSV columns',()=>{
 const lines=parseMercadoPagoReleaseReportCsv('DATE,SOURCE_ID,EXTERNAL_REFERENCE,RECORD_TYPE,GROSS_AMOUNT,MP_FEE_AMOUNT,NET_CREDIT_AMOUNT,PAYER_EMAIL\n2026-11-27T00:00:00Z,123,ref,release,50.00,-0.50,49.50,private@example.com');
 assert.equal(lines[0].gatewayFeeCents,50);
 assert.equal(lines[0].settledMerchantNetCents,4950);
 assert.ok(!JSON.stringify(lines).includes('private@example.com'));
 assert.throws(()=>parseMercadoPagoReleaseReportCsv('x'.repeat(5_000_001)),/5 MB/);
});

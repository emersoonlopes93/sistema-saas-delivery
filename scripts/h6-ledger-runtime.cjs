// Invoked only by the disposable full-stack fixture; never accepts a remote Supabase URL.
const assert=require('node:assert/strict');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
if(new URL(process.env.SUPABASE_URL||'http://invalid').hostname!=='127.0.0.1' || process.env.NODE_ENV!=='test') throw Error('Local isolated fixture required');
const {NestFactory}=require(path.join(root,'apps/api/node_modules/@nestjs/core'));
const {AppModule}=require(path.join(root,'apps/api/dist/app.module.js'));
const {MercadoPagoFinanceBridgeService}=require(path.join(root,'apps/api/dist/modules/payments/mercado-pago-finance-bridge.service.js'));
const {FinanceLedgerService}=require(path.join(root,'apps/api/dist/modules/finance/finance-ledger.service.js'));
const {SupabaseService}=require(path.join(root,'apps/api/dist/core/supabase/supabase.service.js'));
(async()=>{
 const ctx=await NestFactory.createApplicationContext(AppModule,{logger:['error']});
 try {
  const [tenant,store,charge]=process.argv.slice(2);
  for(const id of [tenant,store,charge])assert.match(id,/^[a-f0-9-]{36}$/);
  const db=ctx.get(SupabaseService).getAdminClient();
  const {data:t}=await db.from('tenants').select('slug').eq('id',tenant).single();
  assert.equal(t.slug,'restaurante-t1');
  const bridge=ctx.get(MercadoPagoFinanceBridgeService),ledger=ctx.get(FinanceLedgerService);
  const first=await bridge.processPendingSyncTasks(tenant,store,charge);
  if(first.failed){
   const {data:failures}=await db.from('finance_ledger_outbox').select('semantic_key,last_error').eq('tenant_id',tenant).eq('store_id',store).neq('status','posted');
   console.error(JSON.stringify(failures));
  }
  assert.equal(first.failed,0);
  const read=async()=>{
   const {data,error}=await db.from('finance_ledger_transactions').select('id').eq('tenant_id',tenant).eq('store_id',store);
   assert.equal(error,null);return data.length;
  };
  const count=await read();assert.equal(count,5);
  await bridge.processPendingSyncTasks(tenant,store,charge);
  await ledger.retryPendingOutbox(tenant,store);
  assert.equal(await read(),count);
  const {data:balances,error}=await db.rpc('compute_finance_account_balances',{p_tenant_id:tenant,p_store_id:store});
  assert.equal(error,null);
  assert.equal(Number(balances.find(r=>r.account_id==='aaaa1111-0000-4000-8000-000000000001').projected_cents),0);
  // Full refund returns the buyer's gross amount; the proven, non-reversed gateway fee stays as a liability.
  assert.equal(Number(balances.find(r=>r.account_id==='aaaa2222-0000-4000-8000-000000000002').available_cents),-50);
  console.log('H6_REAL_LEDGER_RUNTIME_PASS confirmed + fee + release + two refunds, replay without duplication');
 }finally{await ctx.close();}
})().catch(e=>{console.error(e.message);process.exitCode=1;});

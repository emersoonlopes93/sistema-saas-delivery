import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { amountToCents,centsToAmount,checkoutUrl,validSignature } from './modules/saas-checkout/mercado-pago-orders.js';
test('currency amounts are exact and reject malformed provider data',()=>{
  assert.equal(centsToAmount(16001),'160.01');assert.equal(amountToCents('160.01'),16001);
  for(const v of ['1.001','-1','1e3',null,1.23,'999999999999999999999'])assert.equal(amountToCents(v),null);
  assert.throws(()=>centsToAmount(0));
});
test('checkout redirect is restricted to Mercado Pago HTTPS',()=>{
  assert.ok(checkoutUrl('https://www.mercadopago.com.br/checkout/v1/redirect?order_id=ORDTEST'));
  for(const url of ['http://www.mercadopago.com.br','https://www.mercadopago.com.br.evil.example','https://user@mercadopago.com.br','javascript:alert(1)'])assert.equal(checkoutUrl(url),null);
});
test('signature binds order id and request id',()=>{
  const id='ORDTST1234567890',request='request1',ts='1797661375',secret='unit-test';
  const hash=createHmac('sha256',secret).update(`id:${id.toLowerCase()};request-id:${request};ts:${ts};`).digest('hex');
  const sig=`ts=${ts},v1=${hash}`;
  assert.equal(validSignature(secret,id,request,sig),true);
  assert.equal(validSignature(secret,id,'other',sig),false);
  assert.equal(validSignature(secret,id,request,'ts=1,v1=0'),false);
});

import { SaasCheckoutService } from './modules/saas-checkout/saas-checkout.service.js';
import type { SupabaseService } from './core/supabase/supabase.service.js';
test('invalid webhook rejected before outbound request or database use',async()=>{
  let touched=false;
  const svc=new SaasCheckoutService({getAdminClient(){touched=true;throw new Error('unexpected');}} as unknown as SupabaseService);
  await assert.rejects(svc.webhook('ORDTST1234567890','request','invalid'),/Assinatura inválida/);
  assert.equal(touched,false);
});
test('checkout disabled by default even when database flag enabled',async()=>{
  const original=process.env.SAAS_BILLING_MP_ENABLED;
  delete process.env.SAAS_BILLING_MP_ENABLED;
  try{
    const svc=new SaasCheckoutService({getAdminClient(){return {from(){return {select(){return {eq(){return {single:async()=>({data:{external_billing_enabled:true},error:null})};}};}};}};}} as unknown as SupabaseService);
    assert.equal((await svc.settings()).available,false);
    await assert.rejects(svc.create('tenant','user','invoice'),/Pagamento online ainda não está disponível/);
  }finally{if(original===undefined)delete process.env.SAAS_BILLING_MP_ENABLED;else process.env.SAAS_BILLING_MP_ENABLED=original;}
});

// Provider contract regression: no external call or real credentials.
test('checkout uses reserved amount and idempotency; approved webhook reconciles only provider data',async()=>{
  const keys=['SAAS_BILLING_MP_ACCESS_TOKEN','SAAS_BILLING_MP_WEBHOOK_SECRET','SAAS_BILLING_MP_RECEIVER_ID','SAAS_BILLING_MP_ENVIRONMENT','SAAS_BILLING_MP_RETURN_URL','SAAS_BILLING_MP_ENABLED'];
  const saved=keys.map(k=>process.env[k]);
  const originalFetch=globalThis.fetch;
  const id='f3d943c6-ec4a-4e90-9fa2-ff9cd892e60b';
  const orderId='ORDTST01KS5AJ6HTK2HRQ3XJ3C2JCKP9';
  const redirect=`https://www.mercadopago.com.br/checkout/v1/redirect?order_id=${orderId}`;
  const attempt={id,amount_cents:9900,receiver_id:'123',environment:'sandbox',created_at:new Date().toISOString(),provider_order_id:null};
  const order={id:orderId,type:'online',processing_mode:'manual',external_reference:`saas-${id}`,user_id:'123',currency:'BRL',total_amount:'99.00',total_paid_amount:'0.00',status:'created',status_detail:'created',checkout_url:redirect};
  const calls:{url:string;method:string;body?:string;key?:string}[]=[];
  const observed:Record<string,unknown>[]=[];
  const db={from(table:string){return {select(){return {eq(){return {
    single:async()=>({data:{external_billing_enabled:true},error:null}),
    maybeSingle:async()=>({data:table==='saas_invoice_checkouts'?attempt:null,error:null})
  };}};}};},async rpc(name:string,args:Record<string,unknown>){
    if(name==='reserve_saas_invoice_checkout'){assert.equal(args.p_invoice,'invoice');assert.equal(args.p_tenant,'tenant');return {data:attempt,error:null};}
    assert.equal(name,'observe_saas_invoice_checkout');observed.push(args);return {data:{state:args.p_status==='processed'?'paid':'open'},error:null};
  }};
  try{
    ['TEST-fake','test-secret','123','sandbox','https://merchant.example/settings/billing','true'].forEach((v,i)=>{process.env[keys[i]]=v;});
    let payload:Record<string,unknown>={...order};
    globalThis.fetch=async(input,init)=>{
      calls.push({url:String(input),method:init?.method??'GET',body:typeof init?.body==='string'?init.body:undefined,key:new Headers(init?.headers).get('X-Idempotency-Key')??undefined});
      return new Response(JSON.stringify(payload),{status:200});
    };
    const svc=new SaasCheckoutService({getAdminClient:()=>db} as unknown as SupabaseService);
    assert.deepEqual(await svc.create('tenant','user','invoice'),{state:'open',checkoutUrl:redirect});
    assert.equal(calls[0].method,'POST');assert.equal(calls[0].key,id);
    assert.equal(JSON.parse(calls[0].body!).total_amount,'99.00');
    assert.equal(calls[1].url,`https://api.mercadopago.com/v1/orders/${orderId}`);
    assert.equal(observed[0].p_paid,0);
    const requestId='notification1',ts='1797661375';
    const signature=`ts=${ts},v1=${createHmac('sha256','test-secret').update(`id:${orderId.toLowerCase()};request-id:${requestId};ts:${ts};`).digest('hex')}`;
    payload={...order,status:'processed',status_detail:'accredited',total_paid_amount:'99.00',user_id:'456'};
    await assert.rejects(svc.webhook(orderId,requestId,signature),/Identidade ou valor/);
    assert.equal(observed.length,1);
    payload={...payload,user_id:'123'};
    assert.deepEqual(await svc.webhook(orderId,requestId,signature),{state:'paid'});
    assert.equal(observed[1].p_paid,9900);assert.equal(observed[1].p_order,orderId);
  }finally{
    globalThis.fetch=originalFetch;
    keys.forEach((k,i)=>{if(saved[i]===undefined)delete process.env[k];else process.env[k]=saved[i];});
  }
});

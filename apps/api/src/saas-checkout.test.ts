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

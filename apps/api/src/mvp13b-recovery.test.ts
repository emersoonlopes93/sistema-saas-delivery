import test from 'node:test';
import assert from 'node:assert/strict';
import { PixPaymentsService } from './modules/payments/pix-payments.service.js';
import { MercadoPagoPixProvider } from './modules/payments/mercado-pago.pix.provider.js';
import { PaymentProviderRegistry } from './modules/payments/payment-provider.registry.js';
import { encryptPaymentSecret } from './modules/payments/payment-secrets.crypto.js';
import { createChargeCommissionSnapshot, INITIAL_GLOBAL_PIX_COMMISSION_RULE } from '@saas/contracts';

// An HTTP-boundary fault harness; database fencing is tested separately in real PostgreSQL.
for (const fault of ['before_accept', 'after_accept', 'persist_response', 'provider_conflict', 'invalid_expiration', 'real_account', 'wrong_seller', 'identity_unavailable', 'other_tenant', 'live_mode']) {
 test(`Pix charge recovery preserves original operation after ${fault}`, async () => {
  const env = {
    PAYMENTS_ENCRYPTION_KEY: `hex:${'ab'.repeat(32)}`,
    ONLINE_PIX_ENVIRONMENT: 'sandbox',
    ONLINE_PIX_CHECKOUT_ENABLED: 'true',
  };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  try {
   const account:any={id:'account',tenant_id:'tenant',store_id:'store',provider_code:'mercado_pago',
    environment:'sandbox',verified_live_mode:false,external_account_id:'seller',auth_status:'authorized',
    provider_enabled:true,tenant_enabled:true,pix_enabled:true,split_enabled:false,emergency_blocked:false,refresh_state:'idle',
    token_expires_at:new Date(Date.now()+3600000).toISOString(),
    oauth_access_token_enc:encryptPaymentSecret('simulated-token',{tenantId:'tenant',storeId:'store',providerCode:'mercado_pago',field:'oauth_access_token_enc'}).ciphertext};
   if(fault==='other_tenant')account.tenant_id='other-tenant';
   if(fault==='live_mode')account.verified_live_mode=true;
   const tables:Record<string,any[]>={payment_provider_accounts:[account],
    store_order_settings:[{tenant_id:'tenant',store_id:'store',pix_enabled:true}],orders:[{id:'order',tenant_id:'tenant',store_id:'store',
    order_number:1,total_cents:1000,payment_method:'pix',payment_status:'pending',operational_status:'pending'}],
    payment_records:[{id:'record',tenant_id:'tenant',order_id:'order',amount_cents:1000}],payment_charges:[]};
   let failPersist=fault==='persist_response';
   const db:any={from:(table:string)=>{
    let patch:any=null; let insertion:any=null; const filters:Array<(r:any)=>boolean>=[];
    const execute=()=>{
     if(insertion){
      if(table==='payment_charges' && tables[table].some(r=>['created','pending','unknown'].includes(r.status))) return {data:null,error:{message:'unique active charge'}};
      const row={id:'local-charge',...insertion}; tables[table].push(row); return {data:row,error:null};
     }
     const row=tables[table].find(r=>filters.every(f=>f(r)));
     if(patch && patch.status==='pending' && failPersist){failPersist=false; return {data:null,error:{message:'lost persistence'}};}
     if(row && patch) Object.assign(row,patch);
     return {data:row??null,error:null};
    };
    const q:any={select:()=>q,insert:(r:any)=>{insertion=r;return q;},update:(r:any)=>{patch=r;return q;},
     eq:(k:string,v:any)=>{filters.push(r=>r[k]===v);return q;},is:(k:string,v:any)=>{filters.push(r=>r[k]==v);return q;},
     neq:(k:string,v:unknown)=>{filters.push(r=>r[k]!=null && r[k]!==v);return q;},
     not:(k:string,op:string,v:unknown)=>{assert.equal(op,'is');assert.equal(v,null);filters.push(r=>r[k]!=null);return q;},
     in:(k:string,v:any[])=>{filters.push(r=>v.includes(r[k]));return q;},
     gt:(k:string,v:any)=>{filters.push(r=>r[k]>v);return q;},
     lt:(k:string,v:any)=>{filters.push(r=>r[k]!=null && r[k]<v);return q;},
     or:()=>{filters.push(r=>!r.creation_lease_until || Date.parse(r.creation_lease_until)<Date.now());return q;},
     single:async()=>execute(),maybeSingle:async()=>execute(),then:(f:any)=>Promise.resolve(execute()).then(f)};
    return q;
   }};
   db.rpc=async(fn:string,args:any)=>{
    assert.equal(fn,'finish_online_pix_creation');
    const row=tables.payment_charges.find(r=>r.id===args.p_charge_id && r.tenant_id===args.p_tenant_id);
    if(!row || row.creation_lease!==args.p_token || row.status!=='unknown') return {error:{message:'stale'}};
    if(args.p_status==='pending' && failPersist){failPersist=false;return {error:{message:'persistence lost'}};}
    Object.assign(row,{status:args.p_status,creation_lease_until:args.p_status==='pending'?row.creation_lease_until:null,
      ...(args.p_status==='pending'?{provider_charge_id:args.p_payload.providerChargeId}:{last_provider_status_detail:args.p_payload.reason})});
    return {data:row,error:null};
   };
   const accepted=new Map<string,string>(); let first=true; let creates=0; const bodies:string[]=[]; const keys:string[]=[];
   const provider=new MercadoPagoPixProvider({fetchImpl:async(url,init)=>{
    if(String(url).endsWith('/users/me'))return new Response(JSON.stringify({id:fault==='wrong_seller'?'other-seller':'seller',
      tags:fault==='real_account'?[]:['test_user']}),{status:fault==='identity_unavailable'?503:200});
    assert.equal(String(url).endsWith('/v1/payments'),true);
    const key=(init?.headers as Record<string,string>)['X-Idempotency-Key']!;
    keys.push(key);
    bodies.push(String(init?.body));
    if(first && fault==='before_accept'){first=false;throw Error('timeout before acceptance');}
    if (fault === 'invalid_expiration') return new Response(JSON.stringify({
      message: 'Provider details including test@example.invalid',
      cause: [{ code: 7523, description: 'invalid expiration' }, { code: 'test@example.invalid' }],
    }), { status: 400 });
    if(!accepted.has(key)){accepted.set(key,'provider-charge');creates++;}
    if(first && fault==='after_accept'){first=false;throw Error('response lost after acceptance');}
    if (first && fault === 'provider_conflict') {
      first = false;
      return new Response(JSON.stringify({ message: 'idempotency key conflict' }), { status: 409 });
    }
    first=false;
    return new Response(JSON.stringify({id:accepted.get(key),transaction_amount:10,status:'pending',currency_id:'BRL',
     payment_method_id:'pix',external_reference:'order',collector_id:'seller',live_mode:false}));
   }});
   const registry=new PaymentProviderRegistry();registry.register(provider);
   const service=new PixPaymentsService({getAdminClient:()=>db} as any,registry);
   service.resolveEffectiveCommissionSnapshot=async()=>createChargeCommissionSnapshot({rule:INITIAL_GLOBAL_PIX_COMMISSION_RULE,tenantId:'tenant',capturedAt:new Date().toISOString()});
   const input={orderId:'order',idempotencyKey:'original',payerEmail:'buyer@example.invalid'};
   if(['real_account','wrong_seller','identity_unavailable','other_tenant','live_mode'].includes(fault)){
    await assert.rejects(()=>service.createOnlinePixCharge('tenant','store',input));
    assert.equal(creates,0);assert.equal(bodies.length,0);return;
   }
   if (fault === 'invalid_expiration') {
    await assert.rejects(() => service.createOnlinePixCharge('tenant', 'store', input),
      { message: 'O Mercado Pago recusou a cobrança Pix. O pedido continua com pagamento pendente.' });
    assert.equal(tables.payment_charges[0].status, 'failed');
    assert.equal(tables.payment_charges[0].last_provider_status_detail, 'invalid_request:400:7523');
    await assert.rejects(() => service.createOnlinePixCharge('tenant', 'store', input), /Cobrança recusada/);
    assert.equal(keys.length, 1);
    return;
   }
   await assert.rejects(()=>service.createOnlinePixCharge('tenant','store',input));
   assert.equal(tables.payment_charges[0].status,'unknown');
   await assert.rejects(()=>service.createOnlinePixCharge('tenant','store',{...input,idempotencyKey:'new-key'}));
   tables.payment_charges[0].creation_lease_until=new Date(Date.now()-1000).toISOString();
   const recovered=await service.createOnlinePixCharge('tenant','store',input);
   assert.equal(recovered.provider_charge_id,'provider-charge');assert.equal(creates,1);
   assert.equal(new Set(bodies).size,1);
   assert.equal(new Set(keys).size,1);
   assert.equal(keys[0], tables.payment_charges[0].provider_request.idempotencyKey);
  } finally {
   for (const [key, value] of Object.entries(previous)) {
     if (value === undefined) delete process.env[key];
     else process.env[key] = value;
   }
  }
 });
}

for(const identity of [null,{id:'seller',tags:[]},{id:'other-tenant-seller',tags:['test_user']},{id:'seller',tags:['test_user']}]){
 test(`Sandbox identity fails closed: ${JSON.stringify(identity)}`,async()=>{
  const provider=new MercadoPagoPixProvider({fetchImpl:async()=>new Response(JSON.stringify(identity),{status:identity?200:503})});
  assert.equal(await provider.verifySandboxAccount('simulated-token','seller'),identity?.id==='seller'&&identity.tags.includes('test_user'));
 });
}

for(const fault of ['none','lost_response','persist_failure']) {
 test(`OAuth renewal chooses atomic completion or reauthorization: ${fault}`,async()=>{
  const previous=process.env.PAYMENTS_ENCRYPTION_KEY;process.env.PAYMENTS_ENCRYPTION_KEY=`hex:${'ac'.repeat(32)}`;
  try {
   const base={tenantId:'tenant',storeId:'store',providerCode:'mercado_pago'};
   const account:any={id:'account',tenant_id:'tenant',store_id:'store',provider_code:'mercado_pago',environment:'sandbox',
    verified_live_mode:false,external_account_id:'seller',auth_status:'authorized',refresh_state:'idle',
    token_expires_at:new Date(Date.now()-1000).toISOString(),
    oauth_access_token_enc:encryptPaymentSecret('old-access',{...base,field:'oauth_access_token_enc'}).ciphertext,
    oauth_refresh_token_enc:encryptPaymentSecret('old-refresh',{...base,field:'oauth_refresh_token_enc'}).ciphertext};
   const originalAccess=account.oauth_access_token_enc, originalRefresh=account.oauth_refresh_token_enc;
   let requests=0;let expired=false;
   const provider=new MercadoPagoPixProvider({clientId:'simulated-client',clientSecret:'simulated-secret',fetchImpl:async(url,init)=>{
    if(String(url).endsWith('/users/me'))return new Response(JSON.stringify({id:'seller',tags:['test_user']}));
    requests++;assert.equal(new URLSearchParams(String(init?.body)).get('test_token'),'true');
    if(fault==='lost_response')throw Error('response lost');
    return new Response(JSON.stringify({access_token:'new-access',refresh_token:'new-refresh',expires_in:3600,user_id:'seller',live_mode:false}));
   }});
   const registry=new PaymentProviderRegistry();registry.register(provider);
   const db:any={rpc:async(_fn:string,args:any)=>{
    if(args.p_action==='claim'){
     if(account.refresh_state==='refreshing' && expired){account.refresh_state='reauthorization_required';return {data:{state:account.refresh_state}};}
     if(account.refresh_state!=='idle')return {data:{state:account.refresh_state}};
     account.refresh_state='refreshing';return {data:{state:'claimed',refreshToken:account.oauth_refresh_token_enc}};
    }
    if(args.p_action==='fail'){account.refresh_state='reauthorization_required';return {data:{ok:true}};}
    if(fault==='persist_failure')return {error:{message:'database unavailable'}};
    account.oauth_access_token_enc=args.p_payload.access;account.oauth_refresh_token_enc=args.p_payload.refresh;
    account.token_expires_at=args.p_payload.expiresAt;account.refresh_state='idle';return {data:{ok:true}};
   }};
   const service=new PixPaymentsService({getAdminClient:()=>db} as any,registry);
   if(fault==='none'){
    assert.equal(await (service as any).getValidAccessToken(account),'new-access');
    assert.notEqual(account.oauth_access_token_enc,originalAccess);assert.notEqual(account.oauth_refresh_token_enc,originalRefresh);
   }else{
    await assert.rejects(()=>(service as any).getValidAccessToken(account));
    assert.equal(account.oauth_access_token_enc,originalAccess);assert.equal(account.oauth_refresh_token_enc,originalRefresh);
    expired=true;
    const restarted=new PixPaymentsService({getAdminClient:()=>db} as any,registry);
    await assert.rejects(()=>(restarted as any).getValidAccessToken(account));
    assert.equal(account.refresh_state,'reauthorization_required');assert.equal(requests,1);
   }
  } finally {if(previous===undefined)delete process.env.PAYMENTS_ENCRYPTION_KEY;else process.env.PAYMENTS_ENCRYPTION_KEY=previous;}
 });
}

import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ifoodConnectionOperationSchema, requestIFoodBindingSchema } from '@saas/contracts';
import { SupabaseService } from './core/supabase/supabase.service.js';
import { IFoodConnectionsController } from './modules/integrations/ifood-connections.controller.js';
import { IFoodConnectionsService } from './modules/integrations/ifood-connections.service.js';
import { IFoodApiError } from './modules/integrations/ifood-auth.client.js';

const TENANT='11111111-1111-4111-8111-111111111111', STORE='22222222-2222-4222-8222-222222222222';
const USER='33333333-3333-4333-8333-333333333333', MERCHANT='44444444-4444-4444-8444-444444444444';
const FOREIGN='55555555-5555-4555-8555-555555555555', CONNECTION='66666666-6666-4666-8666-666666666666';
const context={tenantId:TENANT,storeId:STORE,actorUserId:USER};
const secret='synthetic-not-a-real-secret';
const emptyState=()=>({ connectionId:null,provider:'ifood',status:'not_configured',version:0,merchantId:null,merchantName:null,
  accessVerifiedAt:null,verificationExpiresAt:null,revokedAt:null,enabled:false,ownershipVerified:false,remoteRevocationConfirmed:false,activationBlockedReason:'IFOOD_OWNERSHIP_NOT_VERIFIED' });
const operation=(changes:Record<string,unknown>={},more:Record<string,unknown>={})=>({state:{...emptyState(),...changes},replayed:false,appliedVersion:null,outcome:'none',...more});
const pending=()=>operation({connectionId:CONNECTION,status:'awaiting_authorization',version:1,merchantId:MERCHANT,merchantName:'Synthetic merchant'}, {appliedVersion:1,outcome:'pending_ownership'});
const ok=(data:unknown)=>({data,error:null});
const error=(message:string)=>({data:null,error:{message}});

function fixture(t: any, handler:(args:any,n:number)=>unknown|Promise<unknown> = ()=>ok(operation())) {
  const old=process.env.IFOOD_BINDINGS_ENABLED; process.env.IFOOD_BINDINGS_ENABLED='true';
  t.after(()=>{ if(old===undefined) delete process.env.IFOOD_BINDINGS_ENABLED; else process.env.IFOOD_BINDINGS_ENABLED=old; });
  const calls:any[]=[]; let remoteCalls=0;
  const rpc=async(name:string,args:any)=>{ assert.equal(name,'ifood_connection_command'); calls.push(args); return handler(args,calls.length); };
  const service=new IFoodConnectionsService({getAdminClient:()=>({rpc})} as any);
  (service as any).client=()=>({getMerchantAccess:async(id:string)=>{remoteCalls++;return{merchantId:id,name:'Synthetic merchant'};}});
  return {service,calls,get remoteCalls(){return remoteCalls;}};
}

test('iFood persistence is disabled by default before credentials, RPC or provider calls', async t=>{
  const f=fixture(t); delete process.env.IFOOD_BINDINGS_ENABLED;
  await assert.rejects(f.service.getConnection(context),ServiceUnavailableException);
  await assert.rejects(f.service.requestBinding(context,{merchantId:MERCHANT,expectedVersion:0},randomUUID()),ServiceUnavailableException);
  assert.equal(f.calls.length,0); assert.equal(f.remoteCalls,0);
});

test('iFood request checks durable context/receipt before provider and persists only server-verified identity', async t=>{
  const f=fixture(t,(args,n)=>n===1?error('ifood_verification_required'):ok(pending()));
  const result=await f.service.requestBinding(context,{merchantId:MERCHANT,expectedVersion:0},randomUUID());
  assert.equal(f.remoteCalls,1); assert.equal(f.calls.length,2);
  assert.equal(f.calls[0].p_verified_at,null);
  assert.equal(f.calls[1].p_merchant_name,'Synthetic merchant');
  assert.ok(Date.parse(f.calls[1].p_verified_at));
  for(const call of f.calls){assert.equal(call.p_tenant_id,TENANT);assert.equal(call.p_store_id,STORE);assert.equal(call.p_actor_user_id,USER);}
  assert.equal(result.state.status,'awaiting_authorization'); assert.equal(result.state.enabled,false); assert.equal(result.state.ownershipVerified,false);
});

test('iFood revoked membership/store/entitlement is rejected by RPC before accessing app credentials', async t=>{
  const f=fixture(t,()=>error('ifood_forbidden'));
  await assert.rejects(f.service.requestBinding({...context,storeId:FOREIGN},{merchantId:MERCHANT,expectedVersion:0},randomUUID()),ForbiddenException);
  assert.equal(f.remoteCalls,0);
});

test('iFood merchant linked elsewhere returns conflict without leaking tenant or store', async t=>{
  const f=fixture(t,()=>error('ifood_merchant_conflict'));
  await assert.rejects(f.service.requestBinding(context,{merchantId:MERCHANT,expectedVersion:0},randomUUID()),e=>e instanceof ConflictException&&!JSON.stringify(e).includes(FOREIGN));
  assert.equal(f.remoteCalls,0);
});

test('iFood idempotent reconnect replays after process restart without a fresh provider call', async t=>{
  const receipt={...pending(),replayed:true};
  const f=fixture(t,()=>ok(receipt));
  assert.deepEqual(await f.service.requestBinding(context,{merchantId:MERCHANT,expectedVersion:0},randomUUID()),receipt);
  assert.equal(f.remoteCalls,0); assert.equal(f.calls.length,1);
});

test('iFood request replay returns current disconnected generation, never its old pending state', async t=>{
  const receipt=operation({connectionId:CONNECTION,status:'disconnected',version:2,merchantId:MERCHANT},{replayed:true,appliedVersion:1,outcome:'pending_ownership'});
  const f=fixture(t,()=>ok(receipt));
  const result=await f.service.requestBinding(context,{merchantId:MERCHANT,expectedVersion:0},randomUUID());
  assert.equal(result.state.status,'disconnected');assert.equal(result.state.version,2);assert.equal(result.appliedVersion,1);assert.equal(f.remoteCalls,0);
});

test('iFood idempotency key reuse with changed intent is a conflict before provider calls', async t=>{
  const f=fixture(t,()=>error('ifood_idempotency_conflict'));
  await assert.rejects(f.service.requestBinding(context,{merchantId:FOREIGN,expectedVersion:0},randomUUID()),ConflictException);
  assert.equal(f.remoteCalls,0);
});

test('iFood late verification cannot commit after concurrent disconnect (persistent CAS contract mocked)', async t=>{
  let version=0; let release!:()=>void; let started!:()=>void;
  const ready=new Promise<void>(r=>{started=r;});
  const f=fixture(t,(args)=>{
    if(args.p_action==='request'&&args.p_verified_at===null)return error('ifood_verification_required');
    if(args.p_action==='disconnect'){version=1;return ok(operation({status:'disconnected',version},{appliedVersion:version,outcome:'disconnected'}));}
    return args.p_expected_version!==version?error('ifood_stale_version'):ok(pending());
  });
  (f.service as any).client=()=>({getMerchantAccess:async()=>{started();await new Promise<void>(r=>{release=r;});return{merchantId:MERCHANT,name:'Synthetic merchant'};}});
  const late=f.service.requestBinding(context,{merchantId:MERCHANT,expectedVersion:0},randomUUID());
  await ready;
  await f.service.changeConnection(context,'disconnect',0,randomUUID());
  release(); await assert.rejects(late,ConflictException);
  assert.equal(version,1);
});

test('iFood simultaneous requests honor persistence conflict results (not a PostgreSQL concurrency proof)', async t=>{
  let written=false;
  const f=fixture(t,args=>{
    if(args.p_verified_at===null)return error('ifood_verification_required');
    if(written)return error('ifood_stale_version');written=true;return ok(pending());
  });
  const results=await Promise.allSettled([1,2].map(()=>f.service.requestBinding(context,{merchantId:MERCHANT,expectedVersion:0},randomUUID())));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.filter(r=>r.status==='rejected').length,1);
});

for(const action of ['disconnect','revoke','expire'] as const){
  test(`iFood ${action} persists lifecycle via scoped/versioned RPC without requesting token`,async t=>{
    const f=fixture(t,()=>ok(operation({connectionId:CONNECTION,status:action==='expire'?'error':'disconnected',version:4,
      revokedAt:action==='revoke'?new Date().toISOString():null},{appliedVersion:4,outcome:action==='disconnect'?'disconnected':action==='revoke'?'revoked':'expired'})));
    const result=await f.service.changeConnection(context,action,3,randomUUID());
    assert.equal(f.calls[0].p_action,action);assert.equal(f.calls[0].p_expected_version,3);assert.equal(result.state.enabled,false);assert.equal(f.remoteCalls,0);
    await assert.rejects(f.service.requireOperationalConnection(context,3),ConflictException);
  });
}

test('iFood pending/expired connection never grants operational credentials even with matching generation',async t=>{
  const f=fixture(t,()=>ok(pending()));
  await assert.rejects(f.service.requireOperationalConnection(context,1),/IFOOD_OWNERSHIP_NOT_VERIFIED/);
  assert.equal(f.remoteCalls,0);
});

test('iFood merchant denial records only its attempted merchant/generation and leaves another pending selection intact',async t=>{
  const pendingA=operation({connectionId:CONNECTION,status:'awaiting_authorization',version:1,merchantId:MERCHANT,merchantName:'Merchant A'}, {appliedVersion:1,outcome:'denied'});
  const f=fixture(t,args=>args.p_action==='deny'?ok(pendingA):error('ifood_verification_required'));
  (f.service as any).client=()=>({getMerchantAccess:async()=>{throw new IFoodApiError('merchant_forbidden',403);}});
  await assert.rejects(f.service.requestBinding(context,{merchantId:FOREIGN,expectedVersion:1},randomUUID()),ServiceUnavailableException);
  assert.equal(f.calls.length,2);assert.equal(f.calls[1].p_action,'deny');assert.equal(f.calls[1].p_merchant_id,FOREIGN);
});

test('iFood application credential failure never records a merchant denial or local revocation',async t=>{
  const f=fixture(t,()=>error('ifood_verification_required'));
  (f.service as any).client=()=>({getMerchantAccess:async()=>{throw new IFoodApiError('authentication_failed',401);}});
  await assert.rejects(f.service.requestBinding(context,{merchantId:MERCHANT,expectedVersion:0},randomUUID()),ServiceUnavailableException);
  assert.equal(f.calls.length,1);assert.equal(f.calls[0].p_action,'request');
});

test('iFood denial receipt replay does not reauthenticate or masquerade as successful reconnection',async t=>{
  const f=fixture(t,()=>ok(operation({status:'error',version:1},{replayed:true,appliedVersion:1,outcome:'denied'})));
  await assert.rejects(f.service.requestBinding(context,{merchantId:MERCHANT,expectedVersion:0},randomUUID()),/IFOOD_MERCHANT_ACCESS_DENIED/);
  assert.equal(f.remoteCalls,0);
});

for(const code of ['network_error','timeout','rate_limited','provider_unavailable'] as const){
  test(`iFood ${code} leaves pending selection recoverable without a spurious revocation`,async t=>{
    const f=fixture(t,()=>error('ifood_verification_required'));
    (f.service as any).client=()=>({getMerchantAccess:async()=>{throw new IFoodApiError(code);}});
    await assert.rejects(f.service.requestBinding(context,{merchantId:MERCHANT,expectedVersion:0},randomUUID()),ServiceUnavailableException);
    assert.equal(f.calls.length,1);
  });
}

test('iFood RPC missing/failing or malformed response cannot leak raw messages, tokens or nested secret objects',async t=>{
  const f=fixture(t,()=>error(`backend failure includes ${secret}`));
  await assert.rejects(f.service.getConnection(context),e=>e instanceof ServiceUnavailableException&&!JSON.stringify(e).includes(secret));
  const bad=fixture(t,()=>ok(operation({connectionId:{token:secret}})));
  await assert.rejects(bad.service.getConnection(context),ServiceUnavailableException);
  const safe=fixture(t,()=>ok({...pending(),client_secret_enc:secret,state:{...pending().state,oauth_access_token_enc:secret}}));
  assert.equal(JSON.stringify(await safe.service.getConnection(context)).includes(secret),false);
  const thrown=fixture(t,()=>{throw Error(secret);});
  await assert.rejects(thrown.service.getConnection(context),e=>e instanceof ServiceUnavailableException&&!String(e).includes(secret)&&!JSON.stringify(e).includes(secret));
});

test('iFood connected/enabled or ownershipVerified=true response fails closed',async t=>{
  for(const changes of [{status:'connected'},{enabled:true},{ownershipVerified:true}]){
    const f=fixture(t,()=>ok(operation(changes)));
    await assert.rejects(f.service.getConnection(context),ServiceUnavailableException);
  }
});

test('iFood server state and request contracts reject spoofed tenant/ownership/secret fields and invalid versions',async t=>{
  for(const field of ['tenantId','storeId','actorUserId','clientSecret','markAuthorized','ownershipVerified']){
    assert.equal(requestIFoodBindingSchema.safeParse({merchantId:MERCHANT,expectedVersion:0,[field]:true}).success,false);
  }
  assert.equal(ifoodConnectionOperationSchema.safeParse(operation({version:-1})).success,false);
  const f=fixture(t);
  await assert.rejects(f.service.changeConnection(context,'disconnect',-1,randomUUID()),BadRequestException);
  assert.equal(f.calls.length,0);
});

test('iFood changing caller context during remote await cannot switch the persisted tenant/store/merchant',async t=>{
  const f=fixture(t,(_,n)=>n===1?error('ifood_verification_required'):ok(pending()));
  const input={...context},body={merchantId:MERCHANT,expectedVersion:0};
  (f.service as any).client=()=>({getMerchantAccess:async()=>{input.tenantId=FOREIGN;input.storeId=FOREIGN;body.merchantId=FOREIGN;return{merchantId:MERCHANT,name:'Synthetic merchant'};}});
  await f.service.requestBinding(input,body,randomUUID());
  assert.equal(f.calls[1].p_tenant_id,TENANT);assert.equal(f.calls[1].p_store_id,STORE);assert.equal(f.calls[1].p_merchant_id,MERCHANT);
});

test('iFood application credential rotation fences old client, removal clears it; no per-store token copy',async t=>{
  const f=fixture(t),originalId=process.env.IFOOD_CLIENT_ID,originalSecret=process.env.IFOOD_CLIENT_SECRET;
  t.after(()=>{if(originalId===undefined)delete process.env.IFOOD_CLIENT_ID;else process.env.IFOOD_CLIENT_ID=originalId;if(originalSecret===undefined)delete process.env.IFOOD_CLIENT_SECRET;else process.env.IFOOD_CLIENT_SECRET=originalSecret;});
  delete (f.service as any).client;
  process.env.IFOOD_CLIENT_ID='synthetic-app';process.env.IFOOD_CLIENT_SECRET=secret;
  const first=(f.service as any).client();let invalidations=0;first.invalidateToken=()=>{invalidations++;};
  assert.equal(first,(f.service as any).client());
  process.env.IFOOD_CLIENT_SECRET='synthetic-rotated';
  const second=(f.service as any).client();assert.notEqual(first,second);assert.equal(invalidations,1);
  assert.equal(JSON.stringify(f.service).includes(secret),false);
  delete process.env.IFOOD_CLIENT_SECRET;
  await assert.rejects(async()=>(f.service as any).client(),ServiceUnavailableException);
});

test('iFood HTTP uses real guards: auth, tenant/store, RBAC, entitlements and strict body; database/provider are mocked',async t=>{
  const old=process.env.IFOOD_BINDINGS_ENABLED;process.env.IFOOD_BINDINGS_ENABLED='true';
  t.after(()=>{if(old===undefined)delete process.env.IFOOD_BINDINGS_ENABLED;else process.env.IFOOD_BINDINGS_ENABLED=old;});
  let role='owner',entitled=true,storeMember=true,rpcCalls=0,remoteCalls=0;
  const admin={
    rpc:async(_:string,args:any)=>{rpcCalls++;return args.p_action==='inspect'?ok(operation()):args.p_verified_at?ok(pending()):error('ifood_verification_required');},
    from:(table:string)=>{const filters:Record<string,unknown>={};const builder:any={select:()=>builder,eq:(k:string,v:unknown)=>{filters[k]=v;return builder;},single:async()=>{
      if(table==='tenant_memberships')return ok(filters.tenant_id===TENANT?{roles:{code:role},tenants:{id:TENANT,name:'Synthetic',slug:'synthetic',status:'active'}}:null);
      if(table==='stores')return ok(filters.id===STORE&&filters.tenant_id===TENANT?{id:STORE,tenant_id:TENANT,status:'active'}:null);
      if(table==='subscriptions')return ok(entitled?{plans:{plan_entitlements:['integrations','orders'].map(key=>({modules:{key}}))}}:null);
      return ok(null);
    },maybeSingle:async()=>table==='store_memberships'?ok(storeMember?{id:STORE}:null):builder.single()};return builder;},
  };
  const supabase={getAdminClient:()=>admin,validateUserToken:async(token:string)=>token==='synthetic-session'?{id:USER,user_metadata:{role:'owner'}}:null};
  const module=await Test.createTestingModule({controllers:[IFoodConnectionsController],providers:[IFoodConnectionsService,{provide:SupabaseService,useValue:supabase}]}).compile();
  const app=module.createNestApplication({logger:false});
  const service=module.get(IFoodConnectionsService);
  (service as any).client=()=>({getMerchantAccess:async()=>{remoteCalls++;return{merchantId:MERCHANT,name:'Synthetic merchant'};}});
  await app.listen(0,'127.0.0.1');
  try{
    const url=await app.getUrl()+'/integrations/ifood/connection';
    const headers={Authorization:'Bearer synthetic-session','x-tenant-id':TENANT,'x-store-id':STORE};
    assert.equal((await fetch(url)).status,401);
    assert.equal((await fetch(url,{headers:{...headers,'x-tenant-id':FOREIGN}})).status,403);
    assert.equal((await fetch(url,{headers:{...headers,'x-store-id':FOREIGN}})).status,403);
    role='cashier';assert.equal((await fetch(url,{headers})).status,403);
    role='manager';storeMember=false;assert.equal((await fetch(url,{headers})).status,403);
    role='owner';storeMember=true;entitled=false;assert.equal((await fetch(url,{headers})).status,403);
    entitled=true;assert.equal(rpcCalls,0);assert.equal(remoteCalls,0);
    assert.equal((await fetch(url,{headers})).status,200);
    const post=(body:unknown,key?:string)=>fetch(url+'/request',{method:'POST',headers:{...headers,'Content-Type':'application/json',...(key?{'Idempotency-Key':key}:{})},body:JSON.stringify(body)});
    assert.equal((await post({merchantId:MERCHANT,expectedVersion:0})).status,400);
    assert.equal((await post({merchantId:MERCHANT,expectedVersion:0,markAuthorized:true},randomUUID())).status,400);
    const response=await post({merchantId:MERCHANT,expectedVersion:0},randomUUID());
    assert.equal(response.status,201);const result=ifoodConnectionOperationSchema.parse(await response.json());assert.equal(result.state.enabled,false);assert.equal(result.state.ownershipVerified,false);
    assert.equal(remoteCalls,1);
  }finally{await app.close();}
});

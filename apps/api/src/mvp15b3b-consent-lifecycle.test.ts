import assert from 'node:assert/strict';
import { test } from 'node:test';
import 'reflect-metadata';
import { PlatformAssistedCatalogConsentService } from './modules/platform-admin/platform-assisted-catalog-consent.service.js';
import {
  PlatformCatalogConsentController, TenantCatalogConsentController,
} from './modules/platform-admin/platform-assisted-catalog-consent.controller.js';

const T='11111111-1111-4111-8111-111111111111';
const S='22222222-2222-4222-8222-222222222222';
const OTHER='33333333-3333-4333-8333-333333333333';
const OWNER='44444444-4444-4444-8444-444444444444';
const REQ='55555555-5555-4555-8555-555555555555';
const IDKEY='66666666-6666-4666-8666-666666666666';
const ACTOR={
  platformUserId: OWNER, role:'platform_owner',aal:'aal2',isMfaVerified:true,
} as any;
const REQUEST={
  tenantId:T,storeId:S,impactScope:'tenant_shared_catalog',
  reason:'Editar o catálogo com autorização expressa do proprietário.',
  actions:['catalog.category.create','catalog.product.update'],
  durationMinutes:15,
};

function setup(response: unknown = [{
  request_id:REQ,request_state:'pending',request_created_at:'2026-11-24T08:00:00Z',
}]) {
  const calls: Array<{ name:string; args:any }> = [];
  const mock:any = {
    rpc: async (name:string,args:any) => {
      calls.push({name,args});
      return { data: name === 'revoke_assisted_catalog_edit_atomic' ? true : response, error: null };
    },
    from: (table:string) => {
      calls.push({name:'from',args:table});
      const q:any = {
        select: () => q, eq: (key:string,value:any) => {
          calls.push({ name:'eq',args:{key,value} }); return q;
        }, order: () => q, limit: async () => ({data:[{id:REQ,tenant_id:T,store_id:S,status:'pending'}],error:null}),
      };
      return q;
    },
  };
  const svc=new PlatformAssistedCatalogConsentService({getAdminClient:()=>mock} as any);
  return {
    svc,platform:new PlatformCatalogConsentController(svc),
    tenant:new TenantCatalogConsentController(svc),calls,
  };
}

test('15B.3-B: platform owner AAL2 creates pending request atomically with idempotency UUID',async()=>{
  const {platform,calls}=setup();
  const res:any=await platform.request({
    platformUser:ACTOR,headers:{'x-idempotency-key':IDKEY},correlationId:'test-correl',
  },REQUEST);
  assert.equal(res.status,'pending');
  assert.equal(res.id,REQ);
  const call=calls.find(c=>c.name==='request_assisted_catalog_edit_atomic')!;
  assert.equal(call.args.p_actor_platform_user_id,OWNER);
  assert.equal(call.args.p_client_request_id,IDKEY);
  assert.equal(call.args.p_tenant_id,T);
  assert.equal(call.args.p_store_id,S);
  assert.deepEqual(call.args.p_actions,REQUEST.actions);
  assert.equal(call.args.p_correlation_id,'test-correl');
  assert.equal(calls.some(c=>c.name.includes('session')),false);
});

test('15B.3-B: denying AAL1, non-owner and missing idempotency key is fail-closed',async()=>{
  const {svc,calls}=setup();
  for(const actor of [{...ACTOR,aal:'aal1'},{...ACTOR,role:'support'},{...ACTOR,isMfaVerified:false}]) {
    await assert.rejects(svc.request(actor,REQUEST,IDKEY),/MFA AAL2/);
  }
  await assert.rejects(svc.request(ACTOR,REQUEST,'secret'),/idempotency/);
  await assert.rejects(svc.request(ACTOR,{...REQUEST,actions:['payments.refund']},IDKEY),/inválida/);
  await assert.rejects(svc.request(ACTOR,{...REQUEST,actorPlatformUserId:OWNER},IDKEY),/inválida/);
  assert.equal(calls.length,0,'no rejected operation reached the database');
});

test('15B.3-B: tenant owner/admin identity and tenant always originate from guard context',async()=>{
  const {tenant,calls}=setup([{request_id:REQ,request_state:'approved',decision_timestamp:'2026-11-24T08:01:00Z',grant_expires_at:'2026-11-24T08:11:00Z'}]);
  const request:any={
    user:{id:OWNER},tenant:{id:T,role:'owner'},
    headers:{'x-tenant-id':OTHER,'x-store-id':OTHER},correlationId:'approve-1',
  };
  const result:any=await tenant.decide(request,REQ,{
    decision:'approve',approvedActions:['catalog.category.create'],
    tenantSharedCatalogImpactAcknowledged:true,durationMinutes:10,
  });
  assert.equal(result.status,'approved');
  const q=calls.find(c=>c.name==='decide_assisted_catalog_edit_atomic')!;
  assert.equal(q.args.p_tenant_id,T);
  assert.equal(q.args.p_actor_user_id,OWNER);
  assert.equal(q.args.p_request_id,REQ);
  assert.equal(q.args.p_duration_minutes,10);
  assert.deepEqual(q.args.p_approved_actions,['catalog.category.create']);
  assert.equal(q.args.p_acknowledged,true);
});

test('15B.3-B: cashier/manager cannot approve or revoke, rejected consent is no mutation',async()=>{
  const {svc,calls}=setup();
  for(const role of ['cashier','manager','kitchen','driver']){
    await assert.rejects(svc.decide(T,OWNER,role,REQ,{
      decision:'approve',approvedActions:['catalog.product.update'],
      tenantSharedCatalogImpactAcknowledged:true,durationMinutes:10,
    }),/proprietário/);
    await assert.rejects(svc.revoke(T,OWNER,role,REQ,{reason:'Revogar acesso'}),/proprietário/);
  }
  await assert.rejects(svc.decide(T,OWNER,'owner',REQ,{decision:'approve',approvedActions:['catalog.category.create'],durationMinutes:10}),/inválida/);
  await assert.rejects(svc.decide(T,OWNER,'owner',REQ,{decision:'approve',approvedActions:['catalog.category.create'],tenantSharedCatalogImpactAcknowledged:true}),/inválida/);
  assert.equal(calls.length,0);
});

test('15B.3-B: explicit rejection and revocation go through separate atomic RPCs',async()=>{
  const {svc,calls}=setup();
  await svc.decide(T,OWNER,'admin',REQ,{decision:'reject',reason:'Não autorizado por mim'});
  const reject=calls.find(c=>c.name==='decide_assisted_catalog_edit_atomic')!;
  assert.equal(reject.args.p_approved_actions,null);
  assert.equal(reject.args.p_acknowledged,null);
  const revoked = await svc.revoke(T,OWNER,'owner',REQ,{reason:'Encerrar o consentimento'});
  assert.deepEqual(revoked, { revoked: true });
  const revoke = calls.find(c=>c.name==='revoke_assisted_catalog_edit_atomic')!;
  assert.equal(revoke.args.p_request_id, REQ);
  assert.equal(revoke.args.p_tenant_id, T);
  assert.equal(revoke.args.p_actor_user_id, OWNER);
});

test('15B.3-B: backend refuses to substitute RPC or DB errors with success',async()=>{
  const response:any = {rpc:async()=>({data:null,error:{code:'PGRST202'}})};
  const svc=new PlatformAssistedCatalogConsentService({getAdminClient:()=>response} as any);
  await assert.rejects(svc.request(ACTOR,REQUEST,IDKEY),/ainda não habilitado/);
  const denied:any={rpc:async()=>({data:null,error:{code:'42501'}})};
  const blocked=new PlatformAssistedCatalogConsentService({getAdminClient:()=>denied} as any);
  await assert.rejects(blocked.decide(T,OWNER,'owner',REQ,{
    decision:'approve',approvedActions:['catalog.product.update'],
    tenantSharedCatalogImpactAcknowledged:true,durationMinutes:10,
  }),/não autorizada/);
});

test('15B.3-B: revocation rejects false, null and malformed RPC confirmations', async () => {
  for (const data of [false, null, [], [{ revoked: true }], 'true']) {
    const mock: any = { rpc: async () => ({ data, error: null }) };
    const svc = new PlatformAssistedCatalogConsentService({ getAdminClient: () => mock } as any);
    await assert.rejects(
      svc.revoke(T, OWNER, 'owner', REQ, { reason: 'Encerrar o consentimento' }),
      /Revogação não confirmada/,
    );
  }
});

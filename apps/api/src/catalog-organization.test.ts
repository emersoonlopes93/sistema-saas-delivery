import assert from 'node:assert/strict';
import test from 'node:test';
import { CatalogOrganizationController } from './modules/catalog/catalog-organization.controller.js';

const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222',c='33333333-3333-4333-8333-333333333333';
const time='2026-12-26T12:00:00.000Z';
function harness(role='owner',wide=true) {
  const calls:any[]=[];
  const req={tenant:{id:a,role},store:{id:b},user:{id:c}};
  const supabase={getAdminClient:()=>({rpc:async(name:string,args:any)=>{calls.push({name,args});return {data: name==='catalog_organization_snapshot'?{items:[]}:1,error:null};}})};
  const scope={hasTenantWideScope:async()=>wide,assertTenantWide:async()=>{if(!wide)throw new Error('scope denied');}};
  const catalog={get:async(_table:string,tenant:string,id:string)=>{assert.equal(tenant,a);return {id,product_kind:'simple',status:'archived',updated_at:time};},publishProduct:async()=>{throw Error('must not publish');}};
  const controller=new CatalogOrganizationController(supabase as any,scope as any,catalog as any,{} as any,{} as any);
  return {controller,req,calls};
}
test('organization reorder derives tenant from guarded request and rejects duplicate/partial permutations',async()=>{
  const {controller,req,calls}=harness();
  await assert.rejects(()=>controller.reorder(req,{section:'categories',expected:[b,c],order:[b,b]}));
  await assert.rejects(()=>controller.reorder(req,{section:'categories',expected:[b,c],order:[b]}));
  await assert.rejects(()=>controller.reorder(req,{section:'categories',expected:[b],order:[b],tenantId:c}));
  assert.equal(calls.length,0);
  await controller.reorder(req,{section:'categories',expected:[b,c],order:[c,b]});
  assert.deepEqual(calls,[{name:'catalog_organization_reorder',args:{p_tenant_id:a,p_section:'categories',p_parent_id:null,p_expected:[b,c],p_order:[c,b]}}]);
});
test('organization blocks reorder without full category or commercial/tenant-wide permission',async()=>{
  const owner=harness();
  await assert.rejects(()=>owner.controller.reorder(owner.req,{section:'products',expected:[b],order:[b]}));
  const manager=harness('manager');
  await assert.rejects(()=>manager.controller.reorder(manager.req,{section:'products',parentId:b,expected:[c],order:[c]}));
  const limited=harness('owner',false);
  await assert.rejects(()=>limited.controller.reorder(limited.req,{section:'categories',expected:[b],order:[b]}),/scope denied/);
  assert.equal(owner.calls.length+manager.calls.length+limited.calls.length,0);
});
test('archived product restoration uses guarded RPC and does not publish; stale state rejected',async()=>{
  const {controller,req,calls}=harness();
  const body={section:'products',id:b,action:'restore',expectedStatus:'archived',expectedUpdatedAt:time};
  await assert.rejects(()=>controller.action(req,{...body,expectedStatus:'paused'}));
  await assert.rejects(()=>controller.action(req,{...body,expectedUpdatedAt:'2026-12-25T09:00:00.000Z'}));
  await controller.action(req,body);
  assert.deepEqual(calls,[{name:'catalog_organization_restore',args:{p_tenant_id:a,p_product_id:b,p_expected:time,p_actor_id:c}}]);
});
test('bulk operations are bounded, duplicate-safe, and report each result separately',async()=>{
  const {controller,req,calls}=harness();
  const entry={section:'products',id:b,action:'restore',expectedStatus:'archived',expectedUpdatedAt:time};
  await assert.rejects(()=>controller.actions(req,{items:[entry,entry]}));
  const result=await controller.actions(req,{items:[entry,{...entry,id:c,expectedStatus:'paused'}]});
  assert.equal(result.results[0]?.ok,true);
  assert.equal(result.results[1]?.ok,false);
  assert.equal(calls.length,1);
});

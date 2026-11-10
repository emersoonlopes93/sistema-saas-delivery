import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer,request as httpRequest } from 'node:http';
import { Test } from '@nestjs/testing';
import { createClient } from '@supabase/supabase-js';
import { Geometry } from 'wkx';
import { randomUUID } from 'node:crypto';
import { DeliveryAreasController,DeliveryPointRateGuard } from './modules/delivery-areas/delivery-areas.controller.js';
import { DeliveryAreasService,decodeSpatial,toDatabaseArea,fromDatabaseArea } from './modules/delivery-areas/delivery-areas.service.js';
import { SupabaseService } from './core/supabase/supabase.service.js';
import { AuthGuard } from './core/guards/auth.guard.js';
import { TenantGuard } from './core/guards/tenant.guard.js';
import { StoreGuard } from './core/guards/store.guard.js';
import { PermissionsGuard } from './core/guards/permissions.guard.js';
import { EntitlementsGuard } from './core/guards/entitlements.guard.js';

const scope={tenantId:'20000000-0000-4000-8000-000000000001',storeId:'30000000-0000-4000-8000-000000000001',actorId:process.env.GEO_OWNER_ID||'10000000-0000-4000-8000-000000000001'};
const restPort=Number(process.env.GEO_ISOLATED_REST_PORT||55440);
const polygon={type:'Polygon',coordinates:[[[0,0],[0.02,0],[0.02,0.02],[0,0.02],[0,0]],[[0.005,0.005],[0.005,0.01],[0.01,0.01],[0.01,0.005],[0.005,0.005]]]};
test('EWKB 4326 round trip preserves polygon holes, multipolygon and radial shapes',()=>{
  for(const geometry of [polygon,{type:'MultiPolygon',coordinates:[polygon.coordinates,[[[1,1],[1.01,1],[1.01,1.01],[1,1]]]]}]){
    const parsed=Geometry.parseGeoJSON(geometry);parsed.srid=4326;
    assert.deepEqual(decodeSpatial(parsed.toEwkb().toString('hex')).toGeoJSON(),geometry);
  }
  assert.throws(()=>decodeSpatial('garbage'));
  assert.deepEqual(decodeSpatial({...polygon,crs:{type:'name',properties:{name:'EPSG:4326'}}}).toGeoJSON(),polygon);
  assert.throws(()=>decodeSpatial({...polygon,crs:{type:'name',properties:{name:'EPSG:3857'}}}));
  const invalid=Geometry.parseGeoJSON(polygon);invalid.srid=3857;assert.throws(()=>decodeSpatial(invalid.toEwkb().toString('hex')));
  const area:any={name:'Radius',effect:'allow',shape:{kind:'radius',center:{longitude:-46.5,latitude:-23.5},radiusMeters:1000},priority:5,feeCents:500,active:true};
  const data=toDatabaseArea(area,scope);assert.equal(data.center,'SRID=4326;POINT(-46.5 -23.5)');assert.equal(data.geometry,null);assert.equal(data.updated_by,scope.actorId);
  const ewkb=Geometry.parse(data.center!).toEwkb().toString('hex');const row={...data,id:'d0000000-0000-4000-8000-000000000001',center:ewkb,version:1,created_at:'2026-11-09T00:00:00+00:00',updated_at:'2026-11-09T00:00:00+00:00'};
  assert.deepEqual(fromDatabaseArea(row).area.shape,area.shape);
});

test('HTTP guards and PostgREST/PostGIS against isolated fixtures', {skip:process.env.GEO_ISOLATED_TEST!=='1'},async()=>{
  const jwt=process.env.GEO_ISOLATED_JWT;if(!jwt)throw Error('Missing disposable local test JWT');
  const proxy=createServer((req,res)=>{const upstream=httpRequest({hostname:'127.0.0.1',port:restPort,method:req.method,path:(req.url||'').replace(/^\/rest\/v1/,''),headers:req.headers},r=>{res.writeHead(r.statusCode||500,r.headers);r.pipe(res)});upstream.on('error',()=>{res.statusCode=502;res.end()});req.pipe(upstream)});
  await new Promise<void>(resolve=>proxy.listen(0,'127.0.0.1',resolve));const address=proxy.address();if(!address||typeof address==='string')throw Error('Proxy unavailable');
  const admin=createClient(`http://127.0.0.1:${address.port}`,jwt,{auth:{persistSession:false,autoRefreshToken:false}});
  const mockSupabase={getAdminClient:()=>admin,validateUserToken:async(token:string)=>token==='owner'?{id:scope.actorId}:token==='attendant'?{id:process.env.GEO_ATTENDANT_ID||'10000000-0000-4000-8000-000000000002'}:null};
  const module=await Test.createTestingModule({controllers:[DeliveryAreasController],providers:[DeliveryAreasService,DeliveryPointRateGuard,AuthGuard,TenantGuard,StoreGuard,PermissionsGuard,EntitlementsGuard,{provide:SupabaseService,useValue:mockSupabase}]}).compile();
  const app=module.createNestApplication();await app.listen(0,'127.0.0.1');const base=await app.getUrl();
  const call=(url:string,options:RequestInit={},tenant=scope.tenantId,store=scope.storeId,token='owner')=>fetch(base+'/delivery-areas'+url,{...options,headers:{'content-type':'application/json','x-tenant-id':tenant,'x-store-id':store,'idempotency-key':randomUUID(),...(token?{authorization:`Bearer ${token}`}:{}) ,...(options.headers||{})}});
  const make=(name:string,shape:any,other:any={})=>({name,effect:'allow',shape,priority:5,feeCents:500,active:true,...other});
  try {
    const origin=20+Math.floor(Math.random()*1000)/10;
    const testPolygon={...polygon,coordinates:polygon.coordinates.map(ring=>ring.map(([x,y])=>[x+origin,y]))};
    assert.equal((await call('',{},scope.tenantId,scope.storeId,'')).status,401);
    assert.equal((await call('',{},scope.tenantId,scope.storeId,'invalid')).status,401);
    assert.equal((await call('',{},scope.tenantId,scope.storeId,'attendant')).status,403);
    assert.equal((await call('',{},scope.tenantId,'30000000-0000-4000-8000-000000000004')).status,403);
    assert.equal((await call('',{},'20000000-0000-4000-8000-000000000003',scope.storeId)).status,403);
    assert.equal((await call('',{},'20000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000003')).status,403);
    assert.equal((await call('?limit=101')).status,400);
    assert.equal((await call('',{method:'POST',headers:{'idempotency-key':'invalid'},body:'{}'})).status,400);
    assert.equal((await call('/not-a-uuid')).status,400);
    assert.equal((await call('',{method:'POST',body:JSON.stringify({...make('Bad',{kind:'radius',center:{longitude:0,latitude:0},radiusMeters:1000}),tenant_id:scope.tenantId})})).status,400);
    assert.equal((await call('',{method:'POST',body:JSON.stringify(make('Sem confirmação',{kind:'radius',center:{longitude:origin,latitude:0},radiusMeters:1000},{effect:'exclude',feeCents:0}))})).status,400);
    const invalidHole={type:'Polygon',coordinates:[[[origin,0],[origin+0.02,0],[origin+0.02,0.02],[origin,0.02],[origin,0]],[[origin+0.1,0.1],[origin+0.1,0.11],[origin+0.11,0.11],[origin+0.1,0.1]]]};
    const invalidKey=randomUUID();assert.equal((await call('',{method:'POST',headers:{'idempotency-key':invalidKey},body:JSON.stringify(make('Invalid hole',{kind:'polygon',geometry:invalidHole}))})).status,400);
    const invalidRequest=await admin.from('delivery_area_creation_requests').select('area_id').eq('tenant_id',scope.tenantId).eq('store_id',scope.storeId).eq('request_key',invalidKey);assert.equal(invalidRequest.error,null);assert.equal(invalidRequest.data?.length,0);
    const shapes=[{kind:'polygon',geometry:testPolygon},{kind:'multipolygon',geometry:{type:'MultiPolygon',coordinates:[[[[1,1],[1.01,1],[1.01,1.01],[1,1]]]]}},{kind:'radius',center:{longitude:origin,latitude:0},radiusMeters:3000},{kind:'distance_band',center:{longitude:4,latitude:4},minDistanceMeters:100,maxDistanceMeters:3000}];
    const created:any[]=[];
    for(let i=0;i<shapes.length;i++){const r=await call('',{method:'POST',body:JSON.stringify(make('Isolated '+i,shapes[i]))});assert.equal(r.status,201,`Create ${i}: ${await r.clone().text()}`);const body:any=await r.json();assert.deepEqual(body.area.shape,shapes[i]);assert.equal(body.version,1);created.push(body);}
    const idemKey=randomUUID(),idemArea=make('Idempotent',shapes[2]),idemOptions={method:'POST',headers:{'idempotency-key':idemKey},body:JSON.stringify(idemArea)};
    const simultaneous=await Promise.all([call('',idemOptions),call('',idemOptions)]);assert.deepEqual(simultaneous.map(r=>r.status),[201,201]);const idemRows=await Promise.all(simultaneous.map(r=>r.json() as Promise<any>));assert.equal(idemRows[0].id,idemRows[1].id);
    assert.equal((await (await call('',idemOptions)).json() as any).id,idemRows[0].id);
    assert.equal((await call('',{...idemOptions,body:JSON.stringify({...idemArea,name:'Different payload'})})).status,409);
    const idemAudit=await admin.from('delivery_area_audit').select('id').eq('area_id',idemRows[0].id);assert.equal(idemAudit.data?.length,1);
    const edited=await call('/'+idemRows[0].id,{method:'PATCH',body:JSON.stringify({expectedVersion:1,area:{...idemArea,priority:6}})});assert.equal(edited.status,200);
    const afterEdit:any=await (await call('',idemOptions)).json();assert.equal(afterEdit.id,idemRows[0].id);assert.equal(afterEdit.version,2);
    const otherScope=await call('',idemOptions,scope.tenantId,'30000000-0000-4000-8000-000000000002');assert.equal(otherScope.status,201);assert.notEqual((await otherScope.json() as any).id,idemRows[0].id);
    const list=await call('?limit=2&offset=0');assert.equal(list.status,200);const page:any=await list.json();assert.equal(page.items.length,2);assert(page.total>=4);
    const reread:any=await (await call('/'+created[0].id)).json();assert.deepEqual(reread.area.shape,shapes[0]);
    assert.equal((await call('/'+created[0].id,{},scope.tenantId,'30000000-0000-4000-8000-000000000002')).status,404);
    assert.equal((await call('/mode',{method:'PUT',body:JSON.stringify({mode:'LEGACY'})})).status,200);
    const disabled=await call('/test-point',{method:'POST',body:JSON.stringify({longitude:0,latitude:0})});assert.equal((await disabled.json() as any).decision,'disabled');
    assert.equal((await call('/mode',{method:'PUT',body:JSON.stringify({mode:'SHADOW'})})).status,400);
    assert.equal((await call('/mode',{method:'PUT',body:JSON.stringify({mode:'SHADOW',confirmed:true})})).status,200);
    const covered=await call('/test-point',{method:'POST',body:JSON.stringify({longitude:origin,latitude:0})});assert.equal((await covered.json() as any).decision,'allowed');
    const center={longitude:origin+0.3,latitude:0};
    const expensive=await call('',{method:'POST',body:JSON.stringify(make('Priority expensive',{kind:'radius',center,radiusMeters:1000},{priority:8,feeCents:900}))});assert.equal(expensive.status,201);
    const cheap=await call('',{method:'POST',body:JSON.stringify(make('Priority cheap',{kind:'radius',center,radiusMeters:1000},{priority:8,feeCents:200}))});assert.equal(cheap.status,201);const cheapArea:any=await cheap.json();
    const tie:any=await (await call('/test-point',{method:'POST',body:JSON.stringify(center)})).json();assert.equal(tie.areaId,cheapArea.id);assert.equal(tie.feeCents,200);
    const boundaryShape={kind:'polygon',geometry:{type:'Polygon',coordinates:[[[origin+0.29,-0.01],[origin+0.31,-0.01],[origin+0.31,0.01],[origin+0.29,0.01],[origin+0.29,-0.01]]]}};
    const boundary=await call('',{method:'POST',body:JSON.stringify(make('Boundary priority',boundaryShape,{priority:9,feeCents:1000}))});assert.equal(boundary.status,201);const boundaryArea:any=await boundary.json();
    const edge:any=await (await call('/test-point',{method:'POST',body:JSON.stringify({longitude:origin+0.29,latitude:0})})).json();assert.equal(edge.areaId,boundaryArea.id);assert.equal(edge.priority,9);
    const patch={expectedVersion:1,area:make('Edited',shapes[2])};const responses=await Promise.all([call('/'+created[2].id,{method:'PATCH',body:JSON.stringify(patch)}),call('/'+created[2].id,{method:'PATCH',body:JSON.stringify(patch)})]);assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
    const {data:audits,error}=await admin.from('delivery_area_audit').select('actor_id,previous_version,new_version').eq('area_id',created[2].id).order('new_version');assert.equal(error,null);assert.equal(audits?.length,2);assert.equal(audits?.[1]?.new_version,2);assert.equal(audits?.[1]?.actor_id,scope.actorId);
    const blocked=await call('',{method:'POST',body:JSON.stringify(make('Excluded',{kind:'radius',center:{longitude:origin,latitude:0},radiusMeters:1000},{effect:'exclude',feeCents:0,exclusionConfirmed:true}))});assert.equal(blocked.status,201);
    assert.equal((await (await call('/test-point',{method:'POST',body:JSON.stringify({longitude:origin,latitude:0})})).json() as any).decision,'excluded');
    assert.equal((await (await call('/test-point',{method:'POST',body:JSON.stringify({longitude:-170,latitude:0})})).json() as any).decision,'outside');
    const anonJwt=process.env.GEO_ISOLATED_ANON_JWT;if(!anonJwt)throw Error('Missing local anon JWT');
    const direct=await fetch(`http://127.0.0.1:${restPort}/delivery_areas?select=id`,{headers:{Authorization:`Bearer ${anonJwt}`}});assert([401,403].includes(direct.status));
    let limited=false;for(let i=0;i<31;i++){const r=await call('/test-point',{method:'POST',body:JSON.stringify({longitude:origin,latitude:0})});if(r.status===429){limited=true;break;}assert.equal(r.status,201);}assert(limited);
  } finally { await app.close();await new Promise<void>(resolve=>proxy.close(()=>resolve())); }
});

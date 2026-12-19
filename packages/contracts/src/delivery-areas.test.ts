import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDeliveryAreaInputSchema as create, updateDeliveryAreaInputSchema as update, deliveryAreaGeometrySchema as geometry, deliveryPointSchema as point, deliveryCoverageDecisionSchema as decision, deliveryModeSchema as mode } from './delivery-areas.js';
import { deliveryAreaDraftBundleSchema as bundle } from './delivery-areas.js';

const area = { name:'Centro',effect:'allow',shape:{kind:'radius',center:{longitude:-46,latitude:-23},radiusMeters:1000},feeCents:500,priority:10,active:true };
test('point coordinates have explicit named longitude/latitude and finite bounds',()=>{
  assert(point.safeParse({longitude:150,latitude:-23}).success);
  for (const p of [{longitude:-23,latitude:150},{longitude:181,latitude:0},{longitude:0,latitude:NaN},{longitude:Infinity,latitude:0},{longitude:0,latitude:0,tenant_id:'bad'}]) assert(!point.safeParse(p).success);
});
test('polygon requires closed distinct vertices and rejects basic crossing',()=>{
  assert(geometry.safeParse({type:'Polygon',coordinates:[[[0,0],[1,0],[1,1],[0,0]]]}).success);
  for (const coordinates of [[],[[]],[[[0,0],[1,0],[1,1],[0,1]]],[[[0,0],[0,0],[0,0],[0,0]]],[[[0,0],[1,1],[0,1],[1,0],[0,0]]]]) assert(!geometry.safeParse({type:'Polygon',coordinates}).success);
});
test('geometries reject unsupported dimensions, types, unknown fields and vertex excess',()=>{
  assert(!geometry.safeParse({type:'Point',coordinates:[0,0]}).success);
  assert(!geometry.safeParse({type:'Polygon',coordinates:[[[0,0,1],[1,0],[1,1],[0,0]]]}).success);
  assert(!geometry.safeParse({type:'Polygon',coordinates:[Array(501).fill([0,0])]}).success);
  assert(!geometry.safeParse({type:'Polygon',coordinates:[[[0,0],[1,0],[1,1],[0,0]]],crs:4326}).success);
});
test('multipolygon contract and aggregate geometry complexity',()=>{
  assert(geometry.safeParse({type:'MultiPolygon',coordinates:[[[[0,0],[1,0],[1,1],[0,0]]]]}).success);
  assert(!geometry.safeParse({type:'MultiPolygon',coordinates:[]}).success);
  const triangle=[[0,0],[1,0],[1,1],[0,0]];
  assert(!geometry.safeParse({type:'MultiPolygon',coordinates:[Array(11).fill(triangle),Array(10).fill(triangle)]}).success);
});
test('radius and band boundaries are bounded integers',()=>{
  assert(create.safeParse(area).success);
  for(const radiusMeters of [-1,0,100001,1.1])assert(!create.safeParse({...area,shape:{...area.shape,radiusMeters}}).success);
  assert(create.safeParse({...area,shape:{kind:'distance_band',center:area.shape.center,minDistanceMeters:0,maxDistanceMeters:1000}}).success);
  assert(!create.safeParse({...area,shape:{kind:'distance_band',center:area.shape.center,minDistanceMeters:1000,maxDistanceMeters:1000}}).success);
});
test('write contracts reject scopes, audit, version injection and invalid fee/priority',()=>{
  for(const key of ['tenant_id','store_id','created_by','version','id']) assert(!create.safeParse({...area,[key]:'untrusted'}).success);
  for(const feeCents of [-1,1.1,100000001])assert(!create.safeParse({...area,feeCents}).success);
  for(const priority of [10001,-10001,0.5])assert(!create.safeParse({...area,priority}).success);
});
test('exclusion activation requires explicit confirmation and no fee',()=>{
  const exclusion={...area,effect:'exclude',feeCents:0};
  assert(!create.safeParse(exclusion).success);
  assert(create.safeParse({...exclusion,exclusionConfirmed:true}).success);
  assert(create.safeParse({...exclusion,active:false}).success);
  assert(!create.safeParse({...exclusion,feeCents:1,exclusionConfirmed:true}).success);
});
test('aggregate replacement requires expectedVersion and complete valid area',()=>{
  assert(update.safeParse({expectedVersion:1,area}).success);
  for(const payload of [{area},{expectedVersion:0,area},{expectedVersion:1,area:{name:'Novo'}},{expectedVersion:1,area,tenant_id:'bad'}])assert(!update.safeParse(payload).success);
});
test('coverage decisions cannot misrepresent unavailable as covered',()=>{
  assert(decision.safeParse({decision:'unavailable',covered:false}).success);
  assert(!decision.safeParse({decision:'unavailable',covered:true}).success);
  assert(!decision.safeParse({decision:'allowed',covered:true,feeCents:0}).success);
  assert(mode.safeParse('LEGACY').success);assert(mode.safeParse('SHADOW').success);assert(!mode.safeParse('GEOGRAPHIC').success);
});

test('import revokes exclusion activation/confirmation while preserving all other drafts and properties',()=>{
  const exclusion={...area,name:'Bloqueio importado',effect:'exclude',feeCents:0,exclusionConfirmed:true};
  const result=bundle.parse({format:'03c4-local-drafts-v1',drafts:[area,exclusion]});
  assert.equal(result.drafts.length,2);
  assert.deepEqual(result.drafts[0],area);
  const imported=result.drafts[1]!;
  assert.deepEqual(imported,{...exclusion,active:false,exclusionConfirmed:false});
  assert(create.safeParse(imported).success);
  assert(!create.safeParse({...imported,active:true}).success);
  assert(create.safeParse({...imported,active:true,exclusionConfirmed:true}).success);
  assert.equal(exclusion.active,true); // Never mutate parsed caller data.
});

test('import accepts an unconfirmed exclusion safely and rejects malformed bundles atomically',()=>{
  assert.equal(bundle.parse({format:'03c4-local-drafts-v1',drafts:[{...area,effect:'exclude',feeCents:0}]}).drafts[0]?.active,false);
  for(const payload of [null,{}, {format:'wrong',drafts:[]},{format:'03c4-local-drafts-v1',drafts:[area,{...area,feeCents:-1}]},{format:'03c4-local-drafts-v1',drafts:Array(51).fill(area)}])assert(!bundle.safeParse(payload).success);
});

test('distance band guidance identifies gaps and overlaps, ignoring inactive and excluded areas', async () => {
  const { distanceBandWarnings } = await import('./delivery-areas.js');
  const band = (minDistanceMeters: number, maxDistanceMeters: number, active = true, effect: 'allow'|'exclude' = 'allow') => ({
    active, effect, shape: { kind: 'distance_band' as const, center: area.shape.center, minDistanceMeters, maxDistanceMeters },
  });
  assert.deepEqual(distanceBandWarnings([band(0,2000),band(3000,5000),band(2000,3000,false),band(2000,3000,true,'exclude')]), [{kind:'gap',from:2000,to:3000}]);
  assert.deepEqual(distanceBandWarnings([band(0,2000),band(1500,3000)]), [{kind:'overlap',from:1500,to:2000}]);
  assert.deepEqual(distanceBandWarnings([band(0,2000),band(2000,5000)]), []);
});

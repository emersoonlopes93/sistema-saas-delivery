import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDeliveryAreaInputSchema as create, updateDeliveryAreaInputSchema as update, deliveryAreaGeometrySchema as geometry, deliveryPointSchema as point, deliveryCoverageDecisionSchema as decision, deliveryModeSchema as mode } from './delivery-areas.js';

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

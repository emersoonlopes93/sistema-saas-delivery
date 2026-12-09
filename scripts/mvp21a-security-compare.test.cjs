'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {parse,cmp,groupObjects}=require('./mvp21a-security-compare.cjs');
const {classify}=require('./mvp21a-classify-comparison.cjs');
test('classification refuses security changes and unexpected client grants',()=>{
 const base={kind:'function',id:'public.f()',owner:'supabase_admin',acl:'a',definer:false};
 assert.equal(classify({id:'function:public.f()',status:'unclassified_metadata_difference',reference:base,remote:{...base,owner:'postgres',acl:'b'}}),'reference_owner_and_acl_representation');
 assert.equal(classify({id:'function:public.f()',status:'unclassified_metadata_difference',reference:base,remote:{...base,definer:true}}),'requires_review');
 assert.equal(classify({id:'function:public.f()',status:'unclassified_metadata_difference',reference:base,remote:{...base,owner:'anon'}}),'requires_review');
 assert.equal(classify({id:'function_execute:public.f():anon',status:'additional_effective_privilege',additional:['effective']}),'requires_review');
});
test('comparison is deterministic, detects additions, removals and metadata differences without allowing them',()=>{
 const ref=parse('{"kind":"function_execute","id":"public.f():anon","effective":false,"direct":false}\n{"kind":"policy","id":"public.t.p","qual":"x"}');
 const live=parse('{"kind":"policy","id":"public.t.p","qual":"y"}\n{"kind":"function_execute","id":"public.f():anon","effective":true,"direct":true}');
 assert.deepEqual(cmp(ref,live).map(x=>x.status),['additional_effective_privilege','unclassified_metadata_difference']);
 assert.deepEqual(cmp(ref,live),cmp([...ref].reverse(),[...live].reverse()));
 assert.equal(cmp(ref,[])[0].status,'unclassified_object_presence');
});
test('an effective revocation is reported as missing, not equivalent',()=>{
 const row={kind:'column_privilege',id:'public.x.y:anon:SELECT',effective:true,direct:false};
 assert.equal(cmp([row],[{...row,effective:false}])[0].status,'missing_effective_privilege');
});
test('grant option changes and object grouping remain visible',()=>{
 const ref=parse('{"kind":"function_execute","id":"public.f():anon","effective":true,"direct":false,"grantable":false}');
 const live=parse('{"kind":"function_execute","id":"public.f():anon","effective":true,"direct":false,"grantable":true}');
 assert.equal(ref[0].indirect_or_public,true);
 const rows=cmp(ref,live);assert.deepEqual(rows[0].additional,['grantable']);
 const groups=groupObjects(rows);assert.equal(groups[0].id,'function:public.f()');assert.equal(groups[0].scope,'application_or_shared');
 assert.equal(groupObjects([{id:'relation:storage.objects',status:'equivalent'}])[0].scope,'supabase_infrastructure');
});

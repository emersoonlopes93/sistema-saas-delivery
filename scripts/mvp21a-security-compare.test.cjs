'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {parse,cmp}=require('./mvp21a-security-compare.cjs');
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

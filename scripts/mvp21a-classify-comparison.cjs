'use strict';
const fs=require('node:fs');
const {groupObjects}=require('./mvp21a-security-compare.cjs');
const strip=x=>Object.fromEntries(Object.entries(x||{}).filter(([k])=>!['owner','acl'].includes(k)));
function classify(row){
 if(row.status==='equivalent')return 'equivalent';
 const [kind,identity]=row.id.split(':');
 if(/^(storage|graphql_public)(\.|$)/.test(identity)||['role','membership','default_acl'].includes(kind))return 'supabase_infrastructure_separate_scope';
 if(row.status==='additional_effective_privilege'&&((row.additional||[]).every(x=>x==='service_role')||/:service_role(:|$)/.test(row.id)))return 'service_role_preserved_by_scope';
 if(row.status==='unclassified_metadata_difference'&&['function','relation','sequence'].includes(kind)&&/^(public|private)\./.test(identity)&&row.reference?.owner==='supabase_admin'&&['supabase_admin','postgres'].includes(row.remote?.owner)&&JSON.stringify(strip(row.reference))===JSON.stringify(strip(row.remote)))return 'reference_owner_and_acl_representation';
 if(kind==='schema_privilege'&&row.reference?.effective===row.remote?.effective&&row.reference?.grantable===row.remote?.grantable&&row.reference?.effective_grantable===row.remote?.effective_grantable)return 'same_schema_privilege_different_grant_path';
 return 'requires_review';
}
if(require.main===module){
const input=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const rows=input.rows.map(row=>({id:row.id,classification:classify(row),status:row.status}));
const counts={};for(const r of rows)counts[r.classification]=(counts[r.classification]||0)+1;
const output={source:process.argv[2],referenceMigrations:input.referenceMigrations,counts,scopeNotes:{supabase_infrastructure_separate_scope:'Storage/GraphQL versions are not reproduced by the application reference; no infrastructure remediation or security approval is implied.',service_role_preserved_by_scope:'Retained under the explicit requirement to preserve administrative/service grants. This is a documented residual, not a claim that every extra grant is necessary.',reference_owner_and_acl_representation:'Reference migrations execute as supabase_admin; restored application objects are owned by postgres. All other captured metadata is equal. Privileges are independently compared.',same_schema_privilege_different_grant_path:'Effective usage and grant option match, with direct vs PUBLIC grants represented differently.'},objects:groupObjects(input.rows),differences:rows.filter(x=>x.classification!=='equivalent')};
const objectStatusCounts={equivalentOnly:0,withAdditionalPrivileges:0,withMissingPrivileges:0,withClassifiedDifferences:0,unclassified:0};
for(const o of output.objects){if(o.differences.length===0)objectStatusCounts.equivalentOnly++;else objectStatusCounts.withClassifiedDifferences++;if(o.statuses.includes('additional_effective_privilege'))objectStatusCounts.withAdditionalPrivileges++;if(o.statuses.includes('missing_effective_privilege'))objectStatusCounts.withMissingPrivileges++;if(o.differences.some(id=>rows.find(r=>r.id===id)?.classification==='requires_review'))objectStatusCounts.unclassified++;}
output.objectStatusCounts=objectStatusCounts;
fs.writeFileSync(process.argv[3],'{\n'+Object.entries(output).map(([k,v])=>JSON.stringify(k)+':'+(Array.isArray(v)?'[\n'+v.map(x=>JSON.stringify(x)).join(',\n')+'\n]':JSON.stringify(v))).join(',\n')+'\n}\n');
console.log(JSON.stringify({counts,objects:output.objects.length}));
if(counts.requires_review)process.exitCode=1;

}
module.exports={classify};

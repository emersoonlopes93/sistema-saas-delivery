#!/usr/bin/env node
'use strict';
// Catalog-only comparison. Remote target is fixed and queried in a READ ONLY transaction.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const {startDisposable,stopDisposable,psql,applyRepositoryMigrations}=require('./lib/disposable-db.cjs');
const schemas="('public','private','storage','graphql_public')";
const query=`
SELECT json_build_object('kind','history','id','migrations','count',count(*),'latest',max(version))::text FROM supabase_migrations.schema_migrations
UNION ALL
SELECT json_build_object('kind','function','id',n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')',
 'owner',pg_get_userbyid(p.proowner),'definer',p.prosecdef,'config',p.proconfig,'acl',coalesce(p.proacl::text,'<default>'),
 'public',EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE'),
 'anon',has_function_privilege('anon',p.oid,'EXECUTE'),'authenticated',has_function_privilege('authenticated',p.oid,'EXECUTE'),'service_role',has_function_privilege('service_role',p.oid,'EXECUTE'))::text
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ${schemas} AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e')
UNION ALL
SELECT json_build_object('kind','function_execute','id',n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||'):'||r.role_name,
 'effective',CASE WHEN r.role_name='PUBLIC' THEN EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') ELSE has_function_privilege(r.role_name,p.oid,'EXECUTE') END,
 'direct',EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=CASE WHEN r.role_name='PUBLIC' THEN 0 ELSE (SELECT oid FROM pg_roles WHERE rolname=r.role_name) END AND a.privilege_type='EXECUTE'))::text
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace CROSS JOIN (VALUES ('PUBLIC'),('anon'),('authenticated'),('service_role')) r(role_name) WHERE n.nspname IN ${schemas} AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e')
UNION ALL
SELECT json_build_object('kind','relation_privilege','id',n.nspname||'.'||c.relname||':'||r.role_name||':'||v.privilege,
 'effective',CASE WHEN r.role_name='PUBLIC' THEN EXISTS(SELECT 1 FROM aclexplode(coalesce(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 'S'::"char" ELSE 'r'::"char" END,c.relowner))) a WHERE a.grantee=0 AND a.privilege_type=v.privilege) WHEN c.relkind='S' THEN has_sequence_privilege(r.role_name,c.oid,v.privilege) ELSE has_table_privilege(r.role_name,c.oid,v.privilege) END,
 'direct',EXISTS(SELECT 1 FROM aclexplode(coalesce(c.relacl,acldefault(CASE WHEN c.relkind='S' THEN 'S'::"char" ELSE 'r'::"char" END,c.relowner))) a WHERE a.grantee=CASE WHEN r.role_name='PUBLIC' THEN 0 ELSE (SELECT oid FROM pg_roles WHERE rolname=r.role_name) END AND a.privilege_type=v.privilege))::text
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN (VALUES ('PUBLIC'),('anon'),('authenticated'),('service_role')) r(role_name) CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER'),('USAGE')) v(privilege)
WHERE n.nspname IN ${schemas} AND ((c.relkind='S' AND v.privilege IN ('SELECT','UPDATE','USAGE')) OR (c.relkind IN ('r','p','v','m','f') AND v.privilege<>'USAGE')) AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.deptype='e')
UNION ALL
SELECT json_build_object('kind','column_privilege','id',n.nspname||'.'||c.relname||'.'||a.attname||':'||r.role_name||':'||v.privilege,
 'effective',CASE WHEN r.role_name='PUBLIC' THEN EXISTS(SELECT 1 FROM aclexplode(a.attacl) x WHERE x.grantee=0 AND x.privilege_type=v.privilege) OR EXISTS(SELECT 1 FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) x WHERE x.grantee=0 AND x.privilege_type=v.privilege) ELSE has_column_privilege(r.role_name,c.oid,a.attnum,v.privilege) END,
 'direct',EXISTS(SELECT 1 FROM aclexplode(a.attacl) x WHERE x.grantee=CASE WHEN r.role_name='PUBLIC' THEN 0 ELSE (SELECT oid FROM pg_roles WHERE rolname=r.role_name) END AND x.privilege_type=v.privilege))::text
FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN (VALUES ('PUBLIC'),('anon'),('authenticated'),('service_role')) r(role_name) CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) v(privilege)
WHERE n.nspname IN ${schemas} AND c.relkind IN ('r','p','v','m','f') AND a.attnum>0 AND NOT a.attisdropped AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.deptype='e')
UNION ALL
SELECT json_build_object('kind','relation','id',n.nspname||'.'||c.relname,'type',c.relkind,'owner',pg_get_userbyid(c.relowner),'rls',c.relrowsecurity,'force_rls',c.relforcerowsecurity,'acl',coalesce(c.relacl::text,'<default>'),
 'anon',has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'),'authenticated',has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'),'service_role',has_table_privilege('service_role',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))::text
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ${schemas} AND c.relkind IN ('r','p','v','m','f') AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.deptype='e')
UNION ALL
SELECT json_build_object('kind','sequence','id',n.nspname||'.'||c.relname,'owner',pg_get_userbyid(c.relowner),'acl',coalesce(c.relacl::text,'<default>'),'anon',has_sequence_privilege('anon',c.oid,'USAGE,SELECT,UPDATE'),'authenticated',has_sequence_privilege('authenticated',c.oid,'USAGE,SELECT,UPDATE'),'service_role',has_sequence_privilege('service_role',c.oid,'USAGE,SELECT,UPDATE'))::text
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ${schemas} AND c.relkind='S' AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.deptype='e')
UNION ALL
SELECT json_build_object('kind','column','id',n.nspname||'.'||c.relname||'.'||a.attname,'acl',a.attacl::text,'anon',has_column_privilege('anon',c.oid,a.attnum,'SELECT,INSERT,UPDATE,REFERENCES'),'authenticated',has_column_privilege('authenticated',c.oid,a.attnum,'SELECT,INSERT,UPDATE,REFERENCES'),'service_role',has_column_privilege('service_role',c.oid,a.attnum,'SELECT,INSERT,UPDATE,REFERENCES'))::text
FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ${schemas} AND c.relkind IN ('r','p','v','m','f') AND a.attnum>0 AND NOT a.attisdropped AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.deptype='e')
UNION ALL
SELECT json_build_object('kind','policy','id',schemaname||'.'||tablename||'.'||policyname,'permissive',permissive,'roles',roles,'cmd',cmd,'qual',qual,'check',with_check)::text FROM pg_policies WHERE schemaname IN ${schemas}
UNION ALL
SELECT json_build_object('kind','membership','id',m.rolname||'->'||r.rolname,'admin',a.admin_option,'inherit',a.inherit_option,'set',a.set_option)::text FROM pg_auth_members a JOIN pg_roles m ON m.oid=a.member JOIN pg_roles r ON r.oid=a.roleid WHERE m.rolname NOT LIKE 'pg_%' AND r.rolname NOT LIKE 'pg_%'
UNION ALL
SELECT json_build_object('kind','role','id',r.rolname,'superuser',r.rolsuper,'inherit',r.rolinherit,'createrole',r.rolcreaterole,'createdb',r.rolcreatedb,'login',r.rolcanlogin,'replication',r.rolreplication,'bypassrls',r.rolbypassrls,'connection_limit',r.rolconnlimit)::text FROM pg_roles r WHERE r.rolname NOT LIKE 'pg_%'
UNION ALL
SELECT json_build_object('kind','default_acl','id',pg_get_userbyid(d.defaclrole)||':'||coalesce(n.nspname,'*')||':'||d.defaclobjtype::text,'acl',d.defaclacl::text)::text FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace WHERE n.nspname IN ${schemas} OR n.oid IS NULL;
`;
function remote(){
 const key=process.env.PEDEHUB_SSH_KEY||path.join(os.homedir(),'.ssh','pedehub_dev'),hosts=process.env.PEDEHUB_SSH_KNOWN_HOSTS||path.join(os.homedir(),'.ssh','pedehub_known_hosts');
 const args=['-i',key,'-o',`UserKnownHostsFile=${hosts}`,'-o','StrictHostKeyChecking=yes','-o','BatchMode=yes','-o','ConnectTimeout=15','root@dokploy.kigula.dpdns.org','bash -s'];
 const cmd=`set -euo pipefail\ntest "$(hostname)" = cp-net\nc=projeto-saas-delivery-dev-supabase-swbhsd-db-1\ntest "$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$c")" = /etc/dokploy/compose/projeto-saas-delivery-dev-supabase-swbhsd/code\ndocker exec -i "$c" psql -U postgres -d postgres -X -qAt -v ON_ERROR_STOP=1 <<'SQL'\nBEGIN READ ONLY;\n${query}\nCOMMIT;\nSQL\n`;
 const r=spawnSync('ssh',args,{input:cmd,encoding:'utf8',timeout:60000,maxBuffer:64*1024*1024});if(r.status!==0)throw Error('Remote read-only catalog query failed');return r.stdout;
}
function parse(s){return s.split(/\r?\n/).filter(x=>x.startsWith('{')).map(JSON.parse).sort((a,b)=>(a.kind+':'+a.id).localeCompare(b.kind+':'+b.id,'en'));}
function cmp(ref,actual){const a=new Map(ref.map(x=>[x.kind+':'+x.id,x])),b=new Map(actual.map(x=>[x.kind+':'+x.id,x]));return [...new Set([...a.keys(),...b.keys()])].sort().map(id=>{const before=a.get(id),after=b.get(id);if(!before||!after)return{id,status:'unclassified_object_presence',reference:before??null,remote:after??null};if(JSON.stringify(before)===JSON.stringify(after))return{id,status:'equivalent'};const add=['effective','public','anon','authenticated','service_role'].filter(k=>before[k]===false&&after[k]===true),missing=['effective','public','anon','authenticated','service_role'].filter(k=>before[k]===true&&after[k]===false);return{id,status:add.length?'additional_effective_privilege':missing.length?'missing_effective_privilege':'unclassified_metadata_difference',additional:add,missing,reference:before,remote:after};});}
async function main(){const name=`pedehub-compare-${process.pid}`;try{await startDisposable(name);if(applyRepositoryMigrations(name,'reference',{limit:60})!==60)throw Error('Reference must contain 60 migrations');const refQuery=query.replace(/SELECT json_build_object\('kind','history'[^\n]*\nUNION ALL\n/,'');const ref=parse(psql(name,'reference',refQuery));const actual=parse(remote());const hist=actual.find(x=>x.kind==='history');if(hist?.count!==60)throw Error('Remote migration history must contain exactly 60 versions');const reference=ref.filter(x=>x.kind!=='history'),live=actual.filter(x=>x.kind!=='history');const rows=cmp(reference,live);const counts={};for(const row of rows)counts[row.status]=(counts[row.status]||0)+1;const result={scope:'public/private/storage/graphql_public, excludes extension members',referenceMigrations:60,remoteMigrations:hist.count,remoteLatest:hist.latest,remoteTarget:'self-hosted-dev',counts,rows,limitations:['Direct ACL grant-option is not separately classified','PostgREST public,storage,graphql_public observed independently; reference storage is a stub and graphql infrastructure may differ','Owners and infrastructure differences remain unclassified','No vulnerability inferred from ACL difference']};const out=process.argv[2]||'acl-security-comparison.json';fs.writeFileSync(out,JSON.stringify(result,null,2)+'\n',{mode:0o600});console.log(JSON.stringify({out,counts,limitations:result.limitations}));}finally{stopDisposable(name);}}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1});
module.exports={parse,cmp};

const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const container='saas-03c4-backup-restore',database=process.argv[3]||'saas_03c4_restore';
function main(){
  const dir=fs.realpathSync(process.argv[2]),root=fs.realpathSync(path.join(process.env.USERPROFILE,'Supabase-Backups'));
  if(!dir.toLowerCase().startsWith(root.toLowerCase()+path.sep))throw Error('Invalid private backup directory');
  if(!['saas_03c4_restore','saas_03c4_restore_2'].includes(database))throw Error('Invalid local database name');
  const inspect=JSON.parse(execFileSync('docker',['inspect',container],{encoding:'utf8'}))[0];
  if(inspect.Name!==`/${container}`||inspect.Config.Hostname!==inspect.Id.slice(0,12)||inspect.HostConfig.NetworkMode!=='none'||Object.keys(inspect.HostConfig.PortBindings||{}).length||!inspect.State.Running||inspect.Mounts.length)throw Error('Unsafe destination container');
  const sql="SELECT current_database()||'|'||coalesce(inet_server_addr()::text,'unix-socket'); SELECT json_build_object('tenants',(SELECT count(*) FROM public.tenants),'stores',(SELECT count(*) FROM public.stores),'zones',(SELECT count(*) FROM public.delivery_zones),'orders',(SELECT count(*) FROM public.orders),'users',(SELECT count(*) FROM auth.users),'migrations',(SELECT count(*) FROM supabase_migrations.schema_migrations),'foreign_keys',(SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname IN ('public','private','auth') AND c.contype='f'),'constraints',(SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname IN ('public','private','auth')),'rls_tables',(SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','private','auth') AND c.relrowsecurity),'functions',(SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','private','auth')),'triggers',(SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','private','auth') AND NOT t.tgisinternal),'policies',(SELECT count(*) FROM pg_policies WHERE schemaname IN ('public','private','auth','storage')),'unvalidated_fks',(SELECT count(*) FROM pg_constraint WHERE contype='f' AND NOT convalidated))::text";
  const output=execFileSync('docker',['exec','-u','postgres',container,'psql','-X','-At','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d',database,'-c',sql],{encoding:'utf8'}).trim().split(/\r?\n/);
  if(output[0]!==`${database}|unix-socket`)throw Error('Wrong target database');
  const restored=JSON.parse(output[1]),snapshot=JSON.parse(fs.readFileSync(path.join(dir,'source-snapshot.json'),'utf8'));
  const mismatches=Object.keys(snapshot.counts).filter(k=>snapshot.counts[k]!==restored[k]);
  const archivePolicies=fs.readFileSync(path.join(dir,'database-contents.list'),'utf8').split(/\r?\n/).filter(s=>/ POLICY (public|private|auth|storage) /.test(s)).length;
  if(restored.policies!==archivePolicies)mismatches.push('policies');
  if(restored.unvalidated_fks!==0)mismatches.push('unvalidated_fks');
  const files=['database.dump','roles.sql','source-snapshot.json','database-contents.list','roles.restore-local.sql','restore-roles.log','restore-database.log'].map(name=>{const bytes=fs.readFileSync(path.join(dir,name));return{name,bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')}});
  const report={validated_at:new Date().toISOString(),source_snapshot_at:snapshot.collected_at,source_counts:snapshot.counts,restored_counts:restored,archive_policies:archivePolicies,mismatches,files};
  fs.writeFileSync(path.join(dir,database==='saas_03c4_restore'?'validation-report.json':'validation-report-second.json'),JSON.stringify(report,null,2),{flag:'wx'});
  console.log(JSON.stringify({source_counts:snapshot.counts,restored_counts:restored,archive_policies:archivePolicies,mismatches,files}));
  if(mismatches.length)process.exitCode=1;
}
try{main()}catch(e){console.error(e.message);process.exitCode=1}

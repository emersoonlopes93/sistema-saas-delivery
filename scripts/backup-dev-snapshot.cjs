const fs = require('node:fs');
const {spawn} = require('node:child_process');
const {pipeline} = require('node:stream/promises');
const path = require('node:path');

async function main() {
  const directory = fs.realpathSync(process.argv[2]);
  const allowedRoot = fs.realpathSync(path.join(process.env.USERPROFILE,'Supabase-Backups'));
  if (!directory.toLowerCase().startsWith(allowedRoot.toLowerCase()+path.sep)) throw new Error('Backup directory must be a private Supabase-Backups subdirectory');
  for (const name of ['database.dump','database.dump.partial','roles.sql','roles.sql.partial','source-snapshot.json']) {
    if (fs.existsSync(path.join(directory,name))) throw new Error('Use a new empty backup directory; existing backup files are never overwritten');
  }
  const input = fs.readFileSync('apps/api/.env','utf8').match(/^SUPABASE_DB_URL=(.*)$/m);
  if (!input) throw new Error('Missing local database connection');
  const url = new URL(input[1].trim().replace(/^['"]|['"]$/g,''));
  const user=decodeURIComponent(url.username), password=decodeURIComponent(url.password);
  if (url.protocol !== 'postgresql:' || !url.hostname.endsWith('.pooler.supabase.com') || url.port !== '5432' || url.pathname !== '/postgres' || user !== 'postgres.zuysaglsyixtxszmrlex' || !password || /[\r\n]/.test(password)) throw new Error('Connection does not match authorized project/session pooler');
  const ca=path.join(directory,'supabase-ca.crt');
  if (!fs.existsSync(ca)) throw new Error('Missing official Supabase database CA certificate');
  const opts=['run','--rm','-i','--mount',`type=bind,source=${ca},target=/run/supabase-ca.crt,readonly`,'-e',`PGHOST=${url.hostname}`,'-e','PGPORT=5432','-e',`PGUSER=${user}`,'-e','PGDATABASE=postgres','-e','PGSSLMODE=verify-full','-e','PGSSLROOTCERT=/run/supabase-ca.crt','postgres:17.11-bookworm','bash','-c','IFS= read -r PGPASSWORD; export PGPASSWORD; exec "$@"','_',];
  const create=(args)=>{const p=spawn('docker',[...opts,...args],{stdio:['pipe','pipe','pipe']});p.stdin.write(password+'\n');return p;};
  const stop=(p)=>p.exitCode!==null?Promise.resolve(p.exitCode):new Promise((resolve,reject)=>{p.once('error',reject);p.once('close',code=>resolve(code));});
  const p=create(['psql','-X','-qAt','-v','ON_ERROR_STOP=1']);
  let error='';p.stderr.on('data',c=>error+=c.toString());
  let output='';
  const info=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Snapshot handshake timeout')),45000);p.stdout.on('data',chunk=>{output+=chunk.toString();const id=output.match(/SNAP:([^\r\n]+)/);const data=output.match(/COUNTS:(\{[^\r\n]+\})/);if(id&&data){clearTimeout(timer);resolve({id:id[1],counts:JSON.parse(data[1])});}});p.once('close',code=>{clearTimeout(timer);reject(new Error(`Source snapshot ended with exit ${code}`));});});
  p.stdin.write("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT 'SNAP:'||pg_export_snapshot(); SELECT 'COUNTS:'||json_build_object('tenants',(SELECT count(*) FROM public.tenants),'stores',(SELECT count(*) FROM public.stores),'zones',(SELECT count(*) FROM public.delivery_zones),'orders',(SELECT count(*) FROM public.orders),'users',(SELECT count(*) FROM auth.users),'migrations',(SELECT count(*) FROM supabase_migrations.schema_migrations),'foreign_keys',(SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname IN ('public','private','auth') AND c.contype='f'),'constraints',(SELECT count(*) FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname IN ('public','private','auth')),'rls_tables',(SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','private','auth') AND c.relrowsecurity),'functions',(SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('public','private','auth')),'triggers',(SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','private','auth') AND NOT t.tgisinternal))::text;\n");
  try {
    const snapshot=await info;
    fs.writeFileSync(path.join(directory,'source-snapshot.json'),JSON.stringify({collected_at:new Date().toISOString(),counts:snapshot.counts},null,2));
    console.log('SOURCE_SNAPSHOT='+JSON.stringify(snapshot.counts));
    const d=create(['pg_dump','--format=custom',`--snapshot=${snapshot.id}`,'--dbname=postgres']);
    d.stdin.end();let stderr='';d.stderr.on('data',c=>stderr+=c.toString());const done=stop(d);await pipeline(d.stdout,fs.createWriteStream(path.join(directory,'database.dump.partial'),{flags:'wx'}));const code=await done;
    fs.writeFileSync(path.join(directory,'database-dump.stderr.log'),stderr.split(password).join('[REDACTED]'));
    console.log('DATABASE_DUMP_EXIT_CODE='+code);if(code!==0)throw new Error('pg_dump failed; see private log');
    fs.renameSync(path.join(directory,'database.dump.partial'),path.join(directory,'database.dump'));
    const roles=create(['pg_dumpall','--roles-only','--no-role-passwords']);roles.stdin.end();let roleErr='';roles.stderr.on('data',c=>roleErr+=c.toString());const rolesDone=stop(roles);await pipeline(roles.stdout,fs.createWriteStream(path.join(directory,'roles.sql.partial'),{flags:'wx'}));const roleCode=await rolesDone;
    fs.writeFileSync(path.join(directory,'roles-dump.stderr.log'),roleErr.split(password).join('[REDACTED]'));console.log('ROLES_DUMP_EXIT_CODE='+roleCode);
    if(roleCode!==0)throw new Error('Roles dump failed; see private log');
    fs.renameSync(path.join(directory,'roles.sql.partial'),path.join(directory,'roles.sql'));
  } finally {p.stdin.end('ROLLBACK;\n\\q\n');await stop(p).catch(()=>{});fs.writeFileSync(path.join(directory,'snapshot.stderr.log'),error.split(password).join('[REDACTED]'));}
}
main().catch(e=>{console.error(e.message);process.exitCode=1});

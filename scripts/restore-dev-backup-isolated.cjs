const fs=require('node:fs');
const path=require('node:path');
const {spawn,spawnSync}=require('node:child_process');
const {pipeline}=require('node:stream/promises');
const container='saas-03c4-backup-restore', target='saas_03c4_restore';

function checkedDocker(args) {
  const result=spawnSync('docker',args,{encoding:'utf8'});
  if(result.status!==0)throw new Error('Docker/local PostgreSQL validation failed');
  return result.stdout.trim();
}
function psql(db,sql){return checkedDocker(['exec','-u','postgres',container,'psql','-X','-At','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d',db,'-c',sql]);}
async function runInput(args,input,logFile){
  const p=spawn('docker',args,{stdio:['pipe','pipe','pipe']});let log='';p.stdout.on('data',c=>log+=c);p.stderr.on('data',c=>log+=c);
  const result=new Promise((resolve,reject)=>{p.once('error',reject);p.once('close',resolve)});
  if(typeof input==='string')p.stdin.end(input);else await pipeline(input,p.stdin);
  const code=await result;fs.writeFileSync(logFile,log);return code;
}
async function main(){
  const dir=fs.realpathSync(process.argv[2]), root=fs.realpathSync(path.join(process.env.USERPROFILE,'Supabase-Backups'));
  if(!dir.toLowerCase().startsWith(root.toLowerCase()+path.sep))throw Error('Destination files must be in the private backup directory');
  const inspect=JSON.parse(checkedDocker(['inspect',container]))[0];
  if(inspect.Name!==`/${container}`||inspect.Config.Hostname!==inspect.Id.slice(0,12)||inspect.HostConfig.NetworkMode!=='none'||Object.keys(inspect.HostConfig.PortBindings||{}).length||!inspect.State.Running||inspect.Mounts.length)throw Error('Container is not the expected isolated destination');
  if(psql('postgres',"SELECT current_database()||'|'||coalesce(inet_server_addr()::text,'unix-socket')||'|'||current_user")!=='postgres|unix-socket|supabase_admin')throw Error('Wrong local connection');
  if(psql('postgres',`SELECT count(*) FROM pg_database WHERE datname='${target}'`)!=='0')throw Error('Destination database already exists; refusing overwrite');
  const roles=fs.readFileSync(path.join(dir,'roles.sql'),'utf8');
  const existing=new Set(psql('postgres','SELECT rolname FROM pg_roles').split(/\r?\n/));let preserved=0;
  const adjusted=roles.replace(/^CREATE ROLE\s+"?([^";\s]+)"?;\s*$/gm,(line,name)=>{if(existing.has(name)){preserved++;return `-- Existing local role ${name}; ALTER and GRANT entries are retained.`}return line});
  fs.writeFileSync(path.join(dir,'roles.restore-local.sql'),adjusted,{flag:'wx'});
  const roleCode=await runInput(['exec','-i','-u','postgres',container,'psql','-X','--single-transaction','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d','postgres','-f','-'],adjusted,path.join(dir,'restore-roles.log'));
  console.log(`ROLES_RESTORE_EXIT_CODE=${roleCode}; PREEXISTING_ROLES=${preserved}`);if(roleCode!==0)throw Error('Role restore stopped; inspect private log');
  psql('postgres',`CREATE DATABASE ${target} TEMPLATE template0`);
  if(psql(target,"SELECT current_database()||'|'||coalesce(inet_server_addr()::text,'unix-socket')")!==`${target}|unix-socket`)throw Error('Destination database identity mismatch');
  const result=await runInput(['exec','-i','-u','postgres',container,'pg_restore','--single-transaction','--exit-on-error','-U','supabase_admin','-d',target],fs.createReadStream(path.join(dir,'database.dump')),path.join(dir,'restore-database.log'));
  console.log(`DATABASE_RESTORE_EXIT_CODE=${result}`);if(result!==0)throw Error('Database restore stopped and transaction rolled back; inspect private log');
}
main().catch(e=>{console.error(e.message);process.exitCode=1});

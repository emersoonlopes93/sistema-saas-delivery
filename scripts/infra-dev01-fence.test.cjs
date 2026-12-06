const {test}=require('node:test'),assert=require('node:assert/strict'),{execFileSync,spawn}=require('node:child_process'),crypto=require('node:crypto');
const name='infra-fence-'+crypto.randomBytes(5).toString('hex');
function docker(args,options={}){return execFileSync('docker',args,{encoding:'utf8',stdio:['pipe','pipe','pipe'],...options})}
function sql(query){return docker(['exec','-i',name,'psql','-XAt','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d','postgres'],{input:query}).trim()}
test('PostgreSQL 17.11 SHARE fence blocks ordinary and privileged DML, preserves reads and exported snapshot, releases reversibly',async()=>{
 let keeper;try{
 docker(['run','-d','--name',name,'--network','none','-e','POSTGRES_PASSWORD=isolated-test-only','supabase/postgres:17.11.0.011']);
 let stable=0;for(let i=0;i<60;i++){try{docker(['exec',name,'pg_isready','-h','127.0.0.1','-U','supabase_admin']);stable=sql('SELECT 1')==='1'?stable+1:0;if(stable>=3)break}catch{stable=0}await new Promise(r=>setTimeout(r,1500));}assert.ok(stable>=3,'PostgreSQL startup did not stabilize');
 assert.match(sql('SHOW server_version'),/^17\.11/);
 sql("CREATE TABLE public.fence_fixture(id int PRIMARY KEY,value text); INSERT INTO public.fence_fixture VALUES(1,'before'); CREATE ROLE fence_client; GRANT SELECT,INSERT,UPDATE,DELETE ON public.fence_fixture TO fence_client;");
 keeper=spawn('docker',['exec','-i',name,'psql','-XAt','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d','postgres'],{stdio:['pipe','pipe','pipe']});
 let output='',diagnostics='';keeper.stdout.on('data',b=>output+=b.toString());keeper.stderr.on('data',b=>diagnostics+=b.toString());keeper.stdin.write("BEGIN; LOCK TABLE public.fence_fixture IN SHARE MODE; SELECT 'keeper='||pg_backend_pid(); SELECT pg_export_snapshot();\n");
 for(let i=0;i<600&&!/[0-9A-F]+-[0-9A-F]+-\d+/.test(output)&&keeper.exitCode===null;i++)await new Promise(r=>setTimeout(r,100));
 const snapshot=output.match(/[0-9A-F]+-[0-9A-F]+-\d+/)?.[0];assert.ok(snapshot,diagnostics);
 const pid=Number(output.match(/keeper=(\d+)/)[1]);
 sql('CREATE ROLE fence_operator; GRANT pg_signal_backend TO fence_operator;');
 assert.throws(()=>sql(`SET ROLE fence_operator; SELECT pg_terminate_backend(${pid});`),/superuser|permission/i,'non-superuser cannot terminate managed superuser writers');
 for(const role of ['supabase_admin','fence_client']){
  assert.throws(()=>sql(`SET ROLE ${role}; SET statement_timeout='300ms'; UPDATE public.fence_fixture SET value='bad' WHERE id=1;`));
  assert.equal(sql(`SET ROLE ${role}; SELECT value FROM public.fence_fixture WHERE id=1;`),'SET\nbefore');
 }
 assert.equal(sql(`BEGIN ISOLATION LEVEL REPEATABLE READ; SET TRANSACTION SNAPSHOT '${snapshot}'; SELECT value FROM public.fence_fixture WHERE id=1; ROLLBACK;`),'BEGIN\nSET\nbefore\nROLLBACK');
 keeper.stdin.end('ROLLBACK;\n');await new Promise(r=>keeper.once('exit',r));keeper=null;
 assert.equal(sql("UPDATE public.fence_fixture SET value='after' WHERE id=1; SELECT value FROM public.fence_fixture"),'UPDATE 1\nafter');
 sql('CREATE ROLE managed_owner; CREATE TABLE public.managed_fixture(id int); ALTER TABLE public.managed_fixture OWNER TO managed_owner; GRANT SELECT ON public.managed_fixture TO fence_operator;');
 assert.throws(()=>sql('SET ROLE fence_operator; BEGIN; LOCK TABLE public.managed_fixture IN SHARE MODE;'),/permission/i);
 // Exercise the actual prepared psql file, including its catalog-driven table
 // inventory and explicit release prompt, without touching any remote database.
 const fs=require('node:fs'),path=require('node:path');
 docker(['exec','-i',name,'sh','-c','cat > /tmp/infra-fence.sql'],{input:fs.readFileSync(path.resolve(__dirname,'infra-dev01-cloud-fence.sql'),'utf8')});
 keeper=spawn('docker',['exec','-i',name,'psql','-XAt','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d','postgres','-f','/tmp/infra-fence.sql'],{stdio:['pipe','pipe','pipe']});output='';keeper.stdout.on('data',b=>output+=b.toString());
 for(let i=0;i<600&&!/[0-9A-F]+-[0-9A-F]+-\d+/.test(output)&&keeper.exitCode===null;i++)await new Promise(r=>setTimeout(r,100));
 assert.match(output,/[0-9A-F]+-[0-9A-F]+-\d+/);
 assert.throws(()=>sql("SET statement_timeout='300ms'; DELETE FROM public.fence_fixture;"));
 keeper.stdin.end('release\n');assert.equal(await new Promise(r=>keeper.once('exit',r)),0);keeper=null;
 }finally{if(keeper){keeper.stdin.destroy();keeper.kill();}try{docker(['rm','-f',name])}catch{}}
});

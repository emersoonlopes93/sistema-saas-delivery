'use strict';
// Real HTTP services share the restored database's network namespace (network none).
// No Docker ports or external transports are published. Host access is through curl/stdio.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {execFileSync,spawn}=require('node:child_process'),{randomBytes,createHmac}=require('node:crypto');
const db=process.argv[2];
if(!/^pedehub-acl176-\d+$/.test(db||''))throw Error('Expected isolated restore');
const docker=(args,input)=>execFileSync('docker',args,{input,encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
const meta=JSON.parse(docker(['inspect',db]))[0];
if(meta.HostConfig.NetworkMode!=='none'||Object.keys(meta.HostConfig.PortBindings||{}).length)throw Error('Database is not isolated');
const secret=randomBytes(32).toString('hex'),prefix=`pedehub-http-${process.pid}`,children=[],services=[];
const jwt=role=>{let h=Buffer.from(JSON.stringify({alg:'HS256',typ:'JWT'})).toString('base64url'),p=Buffer.from(JSON.stringify({role,iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+3600})).toString('base64url');return h+'.'+p+'.'+createHmac('sha256',secret).update(h+'.'+p).digest('base64url')};
const wait=async f=>{for(let i=0;i<90;i++){try{if(await f())return}catch{}await new Promise(r=>setTimeout(r,400))}throw Error('Isolated HTTP service readiness timeout')};
let proxy;
async function main(){
 try{
  for(const [suffix,image,env] of [
   ['rest','postgrest/postgrest:v14.18',{PGRST_DB_URI:'postgres://authenticator@127.0.0.1:5432/restore_audit',PGRST_DB_SCHEMAS:'public',PGRST_DB_ANON_ROLE:'anon',PGRST_JWT_SECRET:secret}],
   ['auth','supabase/gotrue:v2.197.0',{GOTRUE_API_HOST:'127.0.0.1',GOTRUE_API_PORT:'9999',API_EXTERNAL_URL:'http://127.0.0.1:9999',GOTRUE_SITE_URL:'http://127.0.0.1',GOTRUE_DB_DRIVER:'postgres',GOTRUE_DB_DATABASE_URL:'postgres://supabase_auth_admin@127.0.0.1:5432/restore_audit?sslmode=disable&search_path=auth',GOTRUE_DB_NAMESPACE:'auth',GOTRUE_JWT_SECRET:secret,GOTRUE_DISABLE_SIGNUP:'true',GOTRUE_EXTERNAL_EMAIL_ENABLED:'true'}]
  ]){const name=prefix+'-'+suffix;docker(['run','-d','--name',name,'--network','container:'+db,...Object.entries(env).flatMap(([k,v])=>['-e',k+'='+v]),image]);services.push(name)}
  proxy=http.createServer((req,res)=>{const auth=req.url.startsWith('/auth/v1/'),port=auth?9999:3000,url=auth?req.url.slice('/auth/v1'.length):req.url.replace(/^\/rest\/v1/,'');const args=['exec','-i',db,'curl','--silent','--show-error','--max-time','15','--include','-X',req.method,'http://127.0.0.1:'+port+(url||'/')];for(const [k,v] of Object.entries(req.headers))if(!['host','connection','content-length'].includes(k)&&v)args.push('-H',k+': '+v);if(!['GET','HEAD'].includes(req.method))args.push('--data-binary','@-');const cp=spawn('docker',args);const chunks=[];cp.stdout.on('data',x=>chunks.push(x));cp.stderr.resume();req.pipe(cp.stdin);cp.on('close',code=>{if(code){res.writeHead(502);return res.end()}const b=Buffer.concat(chunks),i=b.indexOf('\r\n\r\n');if(i<0){res.writeHead(502);return res.end()}const lines=b.subarray(0,i).toString().split('\r\n'),status=Number(lines.shift().split(' ')[1]);for(const l of lines){let p=l.indexOf(':');if(p>0&&!/^(transfer-encoding|connection|content-length)$/i.test(l.slice(0,p)))res.setHeader(l.slice(0,p),l.slice(p+1).trim())}res.statusCode=status;res.end(b.subarray(i+4))})});
  await new Promise(r=>proxy.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+proxy.address().port;
  await wait(async()=> (await fetch(origin+'/auth/v1/health')).ok);
  await wait(async()=> (await fetch(origin+'/rest/v1/',{headers:{authorization:'Bearer '+jwt('service_role')}})).ok);
  const root=path.resolve(__dirname,'..'),runDir=path.join(root,'tmp',prefix);fs.mkdirSync(runDir,{recursive:true});
  const policy=path.join(runDir,'egress.json');fs.writeFileSync(policy,JSON.stringify({destinations:[{host:'127.0.0.1',ip:'127.0.0.1',port:proxy.address().port}]}));
  const adminHeaders={'content-type':'application/json',authorization:'Bearer '+jwt('service_role'),apikey:jwt('service_role')};
  const email=prefix+'@example.invalid',password=randomBytes(24).toString('hex');
  const created=await fetch(origin+'/auth/v1/admin/users',{method:'POST',headers:adminHeaders,body:JSON.stringify({email,password,email_confirm:true,user_metadata:{full_name:'Synthetic HTTP'}})});assert.equal(created.status,200,'Synthetic GoTrue user creation');const user=await created.json();
  const sql=q=>docker(['exec','-i',db,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','supabase_admin','-d','restore_audit'],q);
  const fixture=JSON.parse(sql("SELECT json_build_object('tenant',t.id,'store',j.store_id,'job',j.id) FROM public.print_jobs j JOIN public.tenants t ON t.id=j.tenant_id WHERE t.name='Synthetic ACL' AND t.slug LIKE 'acl-%' AND j.is_reprint=false ORDER BY j.created_at DESC LIMIT 1"));
  sql(`INSERT INTO public.profiles(id,full_name,email) VALUES('${user.id}','Synthetic HTTP','${email}') ON CONFLICT DO NOTHING; INSERT INTO public.tenant_memberships(tenant_id,user_id,role_id,status) SELECT '${fixture.tenant}','${user.id}',id,'active' FROM public.roles WHERE code='owner'; INSERT INTO public.store_memberships(store_id,user_id,role_id,status) SELECT '${fixture.store}','${user.id}',id,'active' FROM public.roles WHERE code='owner'; INSERT INTO public.subscriptions(tenant_id,plan_id,status) VALUES('${fixture.tenant}','c0000000-0000-0000-0000-000000000003','active');`);
  const login=await fetch(origin+'/auth/v1/token?grant_type=password',{method:'POST',headers:adminHeaders,body:JSON.stringify({email,password})});assert.equal(login.status,200,'Synthetic GoTrue login');const session=await login.json();
  const apiTrees=['origin/main','HEAD'].map(ref=>execFileSync('git',['rev-parse',ref+':apps/api'],{cwd:root,encoding:'utf8'}).trim());assert.equal(apiTrees[0],apiTrees[1],'Published and proposed API source trees must match for shared build');
  let checks=0;
  for(const version of ['published-main','proposed-pr']){
   const probe=http.createServer();await new Promise(r=>probe.listen(0,'127.0.0.1',r));const port=probe.address().port;await new Promise(r=>probe.close(r));
   const env={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP,PORT:String(port),NODE_ENV:'test',APP_ENV:'test',SUPABASE_URL:origin,SUPABASE_PUBLISHABLE_KEY:jwt('anon'),SUPABASE_SECRET_KEY:jwt('service_role'),CORS_ORIGINS:'http://127.0.0.1',RATE_LIMIT_ENABLED:'false',PEDEHUB_EGRESS_POLICY_FILE:policy,WEB_PUSH_ENABLED:'false',WEB_PUSH_WORKER_ENABLED:'false',NATIVE_PUSH_ENABLED:'false',NATIVE_PUSH_WORKER_ENABLED:'false',FINANCE_LEDGER_POSTING_ENABLED:'false',INTEGRATIONS_WORKER_ENABLED:'false'};
   const child=spawn(process.execPath,['--require',path.join(root,'scripts','infra-dev01-egress.cjs'),path.join(root,'apps','api','dist','main.js')],{cwd:runDir,env,stdio:['ignore','pipe','pipe'],windowsHide:true});children.push(child);let logs='';child.stdout.on('data',b=>logs+=b);child.stderr.on('data',b=>logs+=b);
   try{await wait(async()=>{if(child.exitCode!==null)throw Error('API exited');return(await fetch('http://127.0.0.1:'+port+'/api/health')).ok});}catch{throw Error('Isolated API startup failed '+version+' '+logs.slice(-300).replace(/https?:\/\/\S+/g,'[url]'))}
   const headers={'content-type':'application/json',authorization:'Bearer '+session.access_token,'x-tenant-id':fixture.tenant,'x-store-id':fixture.store};
   sql(`UPDATE public.print_jobs SET status='failed',lease_token=NULL,lease_expires_at=NULL WHERE id='${fixture.job}' AND tenant_id='${fixture.tenant}';`);
   const retry=await fetch(`http://127.0.0.1:${port}/api/printing/jobs/${fixture.job}/retry`,{method:'POST',headers});if(retry.status!==201)throw Error('HTTP retry failed '+version+' status='+retry.status+' '+(await retry.text()).slice(0,250));checks++;
   assert.equal(sql(`SELECT status FROM public.print_jobs WHERE id='${fixture.job}'`),'pending');checks++;
   const repeated=await fetch(`http://127.0.0.1:${port}/api/printing/jobs/${fixture.job}/retry`,{method:'POST',headers});assert.equal(repeated.status,409);checks++;
   const reprint=await fetch(`http://127.0.0.1:${port}/api/printing/jobs/${fixture.job}/reprint`,{method:'POST',headers,body:JSON.stringify({idempotencyKey:prefix+'-'+version})});if(reprint.status!==201)throw Error('HTTP reprint failed '+version+' status='+reprint.status+' '+(await reprint.text()).slice(0,200));checks++;
   const invalidContext=await fetch(`http://127.0.0.1:${port}/api/printing/jobs/${fixture.job}/retry`,{method:'POST',headers:{...headers,'x-tenant-id':'ffffffff-ffff-4fff-8fff-ffffffffffff'}});assert.equal(invalidContext.status,403);checks++;
   child.kill();
  }
  console.log(JSON.stringify({result:'PASS',isolated:true,apiTrees,versions:2,checks}));
 }finally{if(proxy)await new Promise(r=>proxy.close(r));for(const p of children)p.kill();for(const name of services)docker(['stop',name]);}
}
main().catch(e=>{console.error(e.message);process.exitCode=1});

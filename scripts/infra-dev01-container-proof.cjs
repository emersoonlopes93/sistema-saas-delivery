// Local disposable containers only. No Dokploy/Vercel API and no remote database.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const image=process.argv[2];if(!image)throw Error('Reviewed local image required');
const suffix=crypto.randomBytes(5).toString('hex'),name='infra-dev01-inbox-proof-'+suffix,volume=name+'-volume',dir=fs.mkdtempSync(path.join(os.tmpdir(),'infra-container-'));
const run=(args,options={})=>execFileSync('docker',args,{encoding:'utf8',stdio:['pipe','pipe','pipe'],...options}).trim();
const config={directory:'/inbox',keyFile:'/config/key',foodPlatformSecret:'isolated-simulator-secret',port:3482,host:'0.0.0.0'};
fs.writeFileSync(path.join(dir,'config.json'),JSON.stringify(config));fs.writeFileSync(path.join(dir,'key'),crypto.randomBytes(32));fs.writeFileSync(path.join(dir,'deny.json'),JSON.stringify({denyAll:true,destinations:[]}));
const mounts=['--mount',`type=bind,source=${dir},target=/config,readonly`,'--mount',`type=volume,source=${volume},target=/inbox`];
const env=['-e','PEDEHUB_EGRESS_POLICY_FILE=/config/deny.json'];
async function waitReady(){for(let i=0;i<60;i++){if(run(['logs',name]).includes('INBOX_READY'))return;await new Promise(r=>setTimeout(r,500))}throw Error('Receiver not ready')}
async function main(){
 try{
  const cmd=JSON.parse(run(['image','inspect',image,'--format','{{json .Config.Cmd}}']));if(!cmd.includes('./maintenance/infra-dev01-egress-loader.cjs'))throw Error('Entrypoint does not load policy');
  run(['volume','create',volume]);run(['run','--rm','--network','none','--user','0',...mounts,'--entrypoint','sh',image,'-c','chown 1000:1000 /inbox && chmod 700 /inbox']);
  for(let iteration=0;iteration<2;iteration++){
   run(['run','-d','--name',name,'--network','none','--no-healthcheck',...mounts,...env,image,'node','--require','/app/maintenance/infra-dev01-egress.cjs','/app/maintenance/infra-dev01-inbox.cjs','/config/config.json']);await waitReady();
   const capture=`(async()=>{const body='{"event_id":"container-event"}',signature=require('crypto').createHash('md5').update(body+'isolated-simulator-secret').digest('hex');if((await fetch('http://127.0.0.1:3482/health')).status!==200)throw Error('health');const r=await fetch('http://127.0.0.1:3482/api/public/integrations/99food/webhook',{method:'POST',body,headers:{'didi-header-sign':signature}}),v=await r.json();if(r.status!==200||v.errno!==0||v.errmsg!=='ok'||v.received!==true)throw Error('capture')})().catch(()=>process.exit(2))`;
   run(['exec',name,'node','-e',capture]);
   const status=JSON.parse(run(['exec',name,'node','/app/maintenance/infra-dev01-inbox-admin.cjs','/config/config.json','status']));
   if(status.states.length!==1||status.states[0].status!=='pending'||status.states[0].count!==1)throw Error('Volume or deduplication failed');
   run(['exec',name,'node','-e',"const fs=require('fs'),{Inbox}=require('/app/maintenance/infra-dev01-inbox.cjs'),c=JSON.parse(fs.readFileSync('/config/config.json'));const q=new Inbox(c.directory,fs.readFileSync(c.keyFile),c),r=q.db.prepare('SELECT id,payload FROM events').get();if(q.open(r).rawBody!=='{\"event_id\":\"container-event\"}')process.exit(2);q.close()"]);
   run(['exec',name,'node','--require','/app/maintenance/infra-dev01-egress.cjs','-e',"let blocked=false;try{require('net').connect({host:'api.mercadopago.com',port:443})}catch{blocked=true}if(!blocked)process.exit(2)"]);
   run(['rm','-f',name]);
  }
  console.log(JSON.stringify({containerReplacement:'pass',encryptedPersistentVolume:'pass',deduplication:'pass',socketRestrictionAfterReplacement:'pass',entrypointPolicy:'pass'}));
 }finally{
  try{run(['rm','-f',name])}catch{}try{run(['volume','rm',volume])}catch{}
  if(path.dirname(path.resolve(dir))!==path.resolve(os.tmpdir()))throw Error('Temporary directory scope mismatch');fs.rmSync(dir,{recursive:true,force:true});
 }
}
main().catch(()=>{process.stderr.write('ISOLATED_CONTAINER_PROOF_FAILED\n');process.exitCode=1});

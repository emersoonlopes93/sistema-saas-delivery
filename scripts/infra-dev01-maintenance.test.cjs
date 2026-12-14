const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {Inbox,serve,MP,foodReplayInput}=require('./infra-dev01-inbox.cjs');
const food='/api/public/integrations/99food/webhook';
function fixture(){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'infra-inbox-'));const key=crypto.randomBytes(32),config={mercadoPagoSecret:'test-mp',foodPlatformSecret:'test-food'};return {dir,key,config,open(){return new Inbox(dir,key,config)},clean(){fs.rmSync(dir,{recursive:true,force:true})}};}
function event(id='1',resource='same-payment'){
  const body=JSON.stringify({id,action:'payment.updated',data:{id:resource,status:'approved'}}),ts=Math.floor(Date.now()/1000),request='request';
  return {body,query:{'data.id':resource},headers:{'x-request-id':request,'x-signature':`ts=${ts},v1=${crypto.createHmac('sha256','test-mp').update(`id:${resource};request-id:${request};ts:${ts};`).digest('hex')}`}};
}
test('99Food HTTP receipt survives restart and duplicates; external detail remains for reconciliation',async()=>{
 const f=fixture();let q=f.open(),server=serve(q,0);
 const signed=body=>({'didi-header-sign':crypto.createHash('md5').update(body+'test-food').digest('hex')});
 try{
  await new Promise(r=>server.once('listening',r));let url=`http://127.0.0.1:${server.address().port}${food}`;
  const body=JSON.stringify({type:'orderNew',data:{order_id:'123'}});
  let r=await fetch(url,{method:'POST',body,headers:signed(body)});assert.equal(r.status,200);const receipt=await r.json();
  assert.equal(receipt.errno,0);assert.equal(receipt.errmsg,'ok');assert.equal(receipt.received,true);
  r=await fetch(url,{method:'POST',body,headers:signed(body)});assert.equal((await r.json()).receipt,receipt.receipt);
  r=await fetch(url,{method:'POST',body,headers:{'didi-header-sign':'bad'}});assert.equal(r.status,503);assert.equal((await r.json()).errno,undefined);
  const heartbeat=JSON.stringify({type:'heartbeat'});r=await fetch(url,{method:'POST',body:heartbeat,headers:signed(heartbeat)});assert.equal((await r.json()).heartbeat,true);
  const mp=event('mp-contract');const mpUrl=new URL(`http://127.0.0.1:${server.address().port}${MP}`);for(const[k,v]of Object.entries(mp.query))mpUrl.searchParams.set(k,v);
  r=await fetch(mpUrl,{method:'POST',body:mp.body,headers:mp.headers});const mpResponse=await r.json();assert.equal(r.status,200);assert.equal(mpResponse.received,true);assert.equal(mpResponse.errno,undefined);
  await new Promise(resolve=>server.close(resolve));server=null;q.close();q=f.open();
  assert.equal(q.db.prepare('SELECT count(*) n FROM events').get().n,3);
  let called=0;await q.replay(async e=>{if(e.provider==='99food')foodReplayInput(e);called++;return {errno:0}},true);
  assert.equal(called,2);assert.equal(q.db.prepare('SELECT status FROM events WHERE id=?').get(receipt.receipt).status,'failed');
  assert.equal(q.db.prepare("SELECT count(*) n FROM events WHERE status='processed'").get().n,2);
 }finally{if(server)await new Promise(r=>server.close(r));q.close();f.clean()}
});
test('durable receipt survives restart, preserves distinct events of the same resource and encrypts payload',async()=>{
  const f=fixture();let q=f.open();try{
    const a=event('1'),b=event('2');assert.equal(q.capture(MP,a.body,a.headers,a.query).accepted,true);q.capture(MP,a.body,a.headers,a.query);q.capture(MP,b.body,b.headers,b.query);
    q.capture(food,'{"event_id":"food-1"}',{'didi-header-sign':crypto.createHash('md5').update('{"event_id":"food-1"}test-food').digest('hex')},{});
    assert.equal(q.db.prepare('SELECT count(*) n FROM events').get().n,3);
    assert.throws(()=>new Inbox(f.dir,crypto.randomBytes(32),f.config),/escrow key/,'wrong escrow key must stop startup before accepting more events');
    q.close();q=f.open();const seen=new Set();await q.replay(async(e,id)=>{seen.add(id)},true);assert.equal(seen.size,3);await q.replay(async()=>{throw Error('duplicate')},true);
    assert.equal(q.db.prepare("SELECT count(*) n FROM events WHERE status='processed'").get().n,3);
    const raw=JSON.stringify({type:'payment',data:{id:'resource'}}),ts=Math.floor(Date.now()/1000);
    for(const request of ['distinct-a','distinct-b']){
      const headers={'x-request-id':request,'x-signature':`ts=${ts},v1=${crypto.createHmac('sha256','test-mp').update(`id:resource;request-id:${request};ts:${ts};`).digest('hex')}`};
      assert.equal(q.capture(MP,raw,headers,{'data.id':'resource'}).accepted,true);
    }
    assert.equal(q.db.prepare("SELECT count(*) n FROM events WHERE status='pending'").get().n,2,'request-ID fallback must not collapse distinct events of one resource');
    await q.replay(async()=>({ok:true,status:'ignored',reason:'unsupported_notification_topic'}),true);
    assert.equal(q.db.prepare("SELECT count(*) n FROM events WHERE status='failed'").get().n,2,'unsupported topics remain for reconciliation, never reported processed');
    await q.replay(async()=>({ok:true,status:'ignored_duplicate'}),true);
    assert.equal(q.db.prepare("SELECT count(*) n FROM events WHERE status='processed'").get().n,5,'confirmed idempotent duplicates can complete the handoff');
    const bytes=fs.readFileSync(path.join(f.dir,'inbox.sqlite'));assert.equal(bytes.includes(Buffer.from('same-payment')),false);
  }finally{q.close();f.clean()}
});
test('lost processing response retries unchanged ID against idempotent destination; concurrent runner excluded',async()=>{
 const f=fixture(),q=f.open(),other=f.open();try{const a=event();q.capture(MP,a.body,a.headers,a.query);const destination=new Set();let release;const gate=new Promise(r=>release=r);
 const replay=q.replay(async(e,id)=>{destination.add(id);await gate;throw Error('response lost')},true);
 await assert.rejects(other.replay(async()=>{},true));release();await replay;
 await q.replay(async(e,id)=>{destination.add(id)},true);assert.equal(destination.size,1);
 await assert.rejects(q.replay(async()=>{}));
 }finally{q.close();other.close();f.clean()}
});
test('invalid signature quarantines durably; invalid JSON/persistence failures never return success',async()=>{
 const f=fixture(),q=f.open();const server=serve(q,0);try{await new Promise(r=>server.once('listening',r));const base=`http://127.0.0.1:${server.address().port}`;
 const a=event();let response=await fetch(base+MP,{method:'POST',body:a.body,headers:{'Content-Type':'application/json'}});assert.equal(response.status,503);assert.equal(q.db.prepare("SELECT count(*) n FROM events WHERE status='quarantine'").get().n,1);
 response=await fetch(base+MP,{method:'POST',body:'not-json'});assert.equal(response.status,503);
 q.close();response=await fetch(base+MP,{method:'POST',body:a.body,headers:a.headers});assert.equal(response.status,503);
 }finally{await new Promise(r=>server.close(r));f.clean()}
});
test('99Food signed events never receive success when durable storage fails',async()=>{
 const f=fixture(),q=f.open(),server=serve(q,0);try{
  await new Promise(r=>server.once('listening',r));q.close();
  const body=JSON.stringify({type:'heartbeat'}),signature=crypto.createHash('md5').update(body+'test-food').digest('hex');
  const r=await fetch(`http://127.0.0.1:${server.address().port}${food}`,{method:'POST',body,headers:{'didi-header-sign':signature}});
  assert.equal(r.status,503);
 }finally{await new Promise(r=>server.close(r));f.clean()}
});
test('socket policy blocks direct provider IPs, arbitrary hosts and Unix sockets after restart',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'infra-egress-'));try{const policy=path.join(dir,'policy.json');fs.writeFileSync(policy,JSON.stringify({destinations:[{host:'supabase.test',ip:'127.0.0.1',port:45678}]}));
 const script=`const n=require('net');for(const x of [{host:'api.mercadopago.com',port:443},{host:'8.8.8.8',port:443},{path:'/var/run/docker.sock'}]){let blocked=false;try{n.connect(x)}catch{blocked=true}if(!blocked)process.exit(2)}`;
 for(let i=0;i<2;i++){const r=spawnSync(process.execPath,['--require',path.resolve(__dirname,'infra-dev01-egress.cjs'),'-e',script],{env:{...process.env,PEDEHUB_EGRESS_POLICY_FILE:policy}});assert.equal(r.status,0,r.stderr.toString());}
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
test('allowed dependency remains reachable but its redirect to a financial host is blocked',async()=>{
 const http=require('node:http'),server=http.createServer((req,res)=>{if(req.url==='/redirect'){res.writeHead(302,{Location:'http://financial.invalid/payment'});res.end()}else res.end('dependency-ok')});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'infra-egress-http-'));
 try{const policy=path.join(dir,'policy.json'),port=server.address().port;
 fs.writeFileSync(policy,JSON.stringify({destinations:[{host:'dependency.test',ip:'127.0.0.1',port}]}));
 const script=`(async()=>{if(await(await fetch('http://dependency.test:${port}/')).text()!=='dependency-ok')throw Error('dependency');let blocked=false;try{await fetch('http://dependency.test:${port}/redirect')}catch{blocked=true}if(!blocked)throw Error('redirect escaped')})().catch(()=>process.exit(2))`;
 const child=require('node:child_process').spawn(process.execPath,['--require',path.resolve(__dirname,'infra-dev01-egress.cjs'),'-e',script],{env:{...process.env,PEDEHUB_EGRESS_POLICY_FILE:policy},stdio:'pipe'});
 assert.equal(await new Promise(r=>child.once('exit',r)),0);
 }finally{await new Promise(r=>server.close(r));fs.rmSync(dir,{recursive:true,force:true})}
});
test('receiver process survives abrupt restart and database switch; authorized simulated replay is idempotent after lost response',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'infra-cutover-')),key=crypto.randomBytes(32),config={directory:path.join(dir,'volume'),keyFile:path.join(dir,'key'),port:0,host:'127.0.0.1',mercadoPagoSecret:'test-mp',foodPlatformSecret:'test-food'};
 fs.writeFileSync(config.keyFile,key);const configFile=path.join(dir,'config.json');fs.writeFileSync(configFile,JSON.stringify(config));let child,server,q,targetBefore,targetAfter;
 async function start(){child=require('node:child_process').spawn(process.execPath,[path.resolve(__dirname,'infra-dev01-inbox.cjs'),configFile],{stdio:'pipe'});return new Promise((resolve,reject)=>{let text='';child.stdout.on('data',b=>{text+=b;const m=text.match(/INBOX_READY (\d+)/);if(m)resolve(Number(m[1]))});child.once('exit',()=>reject(Error('receiver exited before ready')));setTimeout(()=>reject(Error('receiver startup timeout')),10000).unref();});}
 async function stop(){const c=child;child=null;const stopped=new Promise(r=>c.once('exit',r));c.kill('SIGKILL');await stopped;}
 try{
 targetBefore=new (require('node:sqlite').DatabaseSync)(path.join(dir,'target-before.sqlite'));targetBefore.exec('CREATE TABLE applied(receipt TEXT PRIMARY KEY)');
 let port=await start();const events=[event('event-1'),event('event-2')];
 for(const a of events){const u=new URL(`http://127.0.0.1:${port}${MP}`);for(const[k,v]of Object.entries(a.query))u.searchParams.set(k,v);assert.equal((await fetch(u,{method:'POST',body:a.body,headers:a.headers})).status,200)}
 const foodBody='{"event_id":"food-restart-1"}';assert.equal((await fetch(`http://127.0.0.1:${port}${food}`,{method:'POST',body:foodBody,headers:{'didi-header-sign':crypto.createHash('md5').update(foodBody+'test-food').digest('hex')}})).status,200);
 await stop();port=await start();await stop();q=new Inbox(config.directory,key,config);
 assert.equal(targetBefore.prepare('SELECT count(*) n FROM applied').get().n,0);
 targetAfter=new (require('node:sqlite').DatabaseSync)(path.join(dir,'target-after.sqlite'));targetAfter.exec('PRAGMA synchronous=FULL; CREATE TABLE applied(receipt TEXT PRIMARY KEY)');let requests=0,loseResponse=true;
 server=require('node:http').createServer((req,res)=>{let body='';req.on('data',c=>body+=c);req.on('end',()=>{const e=JSON.parse(body);targetAfter.prepare('INSERT INTO applied VALUES(?) ON CONFLICT DO NOTHING').run(e.receipt);requests++;if(loseResponse){loseResponse=false;res.destroy();return}res.end('ok')})});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const switchedTarget=`http://127.0.0.1:${server.address().port}`;
 const handler=async(e,id)=>{const r=await fetch(switchedTarget,{method:'POST',body:JSON.stringify({receipt:id,event:e})});if(!r.ok)throw Error('simulation failure')};
 await q.replay(handler,true);await q.replay(handler,true);await q.replay(handler,true);
 assert.equal(targetAfter.prepare('SELECT count(*) n FROM applied').get().n,3);assert.equal(requests,4);assert.equal(q.db.prepare("SELECT count(*) n FROM events WHERE status='processed'").get().n,3);
 targetAfter.close();targetAfter=new (require('node:sqlite').DatabaseSync)(path.join(dir,'target-after.sqlite'));assert.equal(targetAfter.prepare('SELECT count(*) n FROM applied').get().n,3);
 }finally{if(child)await stop();if(server)await new Promise(r=>server.close(r));if(q)q.close();targetBefore?.close();targetAfter?.close();fs.rmSync(dir,{recursive:true,force:true})}
});
test('receiver limits, encrypted snapshot and explicit stale lock recovery preserve pending records',async()=>{
 const f=fixture(),q=f.open(),a=event();let server;try{
 q.capture(MP,a.body,a.headers,a.query);assert.throws(()=>q.capture(MP,'x'.repeat(262145),{},{}));
 server=serve(q,0);await new Promise(r=>server.once('listening',r));const url=`http://127.0.0.1:${server.address().port}${MP}?data.id=${encodeURIComponent(a.query['data.id'])}`;
 for(let i=0;i<120;i++)await fetch(url,{method:'POST',body:a.body,headers:a.headers});
 assert.equal((await fetch(url,{method:'POST',body:a.body,headers:a.headers})).status,429);
 const configFile=path.join(f.dir,'config.json'),keyFile=path.join(f.dir,'escrow-key');fs.writeFileSync(keyFile,f.key);fs.writeFileSync(configFile,JSON.stringify({...f.config,directory:f.dir,keyFile}));
 const admin=path.resolve(__dirname,'infra-dev01-inbox-admin.cjs'),snapshot=path.join(f.dir,'recovery.sqlite');
 let r=spawnSync(process.execPath,[admin,configFile,'snapshot',snapshot]);assert.equal(r.status,0,r.stderr.toString());assert.ok(fs.statSync(snapshot).size>0);
 q.db.prepare("INSERT INTO replay_lock VALUES(1,'stopped-runner')").run();r=spawnSync(process.execPath,[admin,configFile,'unlock','--confirm-all-runners-stopped','wrong-owner']);assert.equal(r.status,1);
 r=spawnSync(process.execPath,[admin,configFile,'unlock','--confirm-all-runners-stopped','stopped-runner']);assert.equal(r.status,0,r.stderr.toString());assert.equal(q.db.prepare("SELECT count(*) n FROM events WHERE status='pending'").get().n,1);
 const receipt=q.db.prepare("SELECT id FROM events WHERE status='pending'").get().id;
 q.db.prepare("UPDATE events SET status='failed',attempts=5 WHERE id=?").run(receipt);
 r=spawnSync(process.execPath,[admin,configFile,'retry','--authorize-reconciliation',receipt]);assert.equal(r.status,0,r.stderr.toString());assert.equal(q.db.prepare('SELECT attempts FROM events WHERE id=?').get(receipt).attempts,0);
 const bad=q.capture(MP,a.body,{},{}).id;
 r=spawnSync(process.execPath,[admin,configFile,'retry','--authorize-reconciliation',bad]);assert.equal(r.status,1,'cannot promote an unauthenticated receipt');
 }finally{if(server)await new Promise(r=>server.close(r));q.close();f.clean()}
});
test('aged timestamp is validated at durable capture time, never disabled or re-signed',async()=>{
 const f=fixture(),q=f.open(),a=event();const original=Date.now;
 try{q.capture(MP,a.body,a.headers,a.query);Date.now=()=>original()+600000;const {MercadoPagoPixProvider}=require('../apps/api/dist/modules/payments/mercado-pago.pix.provider.js');
 assert.equal(new MercadoPagoPixProvider().verifyWebhookSignature({rawBody:a.body,headers:a.headers,query:a.query},{secret:'test-mp'}),false);
 let replayed=false;await q.replay(async e=>{assert.equal(e.headers['x-signature'],a.headers['x-signature']);assert.equal(new MercadoPagoPixProvider().verifyWebhookSignature(e,{secret:'test-mp'}),true);replayed=true},true);assert.equal(replayed,true);
 }finally{Date.now=original;q.close();f.clean()}
});

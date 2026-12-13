// Independent maintenance receiver. Node >=22.13, private persistent local volume.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { createRequire } = require('node:module');
const packageFile=path.resolve(__dirname, '../apps/api/package.json');
const load = createRequire(fs.existsSync(packageFile)?packageFile:path.resolve(__dirname,'../package.json'));
const { MercadoPagoPixProvider } = load('./dist/modules/payments/mercado-pago.pix.provider.js');
const { Nine9FoodAdapter } = load('./dist/modules/integrations/nine9food.adapter.js');
const { withCapturedWebhookTime } = load('./dist/core/security/webhook-replay-context.js');
const MP = '/api/public/payments/webhooks/mercado-pago';
const FOOD = /^\/api\/public\/integrations\/99food\/webhook(?:\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$/i;
function provider(route) { if (route === MP) return 'mercado_pago'; if (FOOD.test(route)) return '99food'; throw Error('Unknown route'); }
function foodReplayInput(event) {
  const body=JSON.parse(event.rawBody);
  const parsed=new Nine9FoodAdapter().parseWebhookOrPollingPayload(body,event.rawBody);
  // A failed external detail lookup can otherwise fall back to a partial order
  // for some event types. Keep the receipt for explicit reconciliation instead.
  if(parsed?.needsOrderDetailFetch)throw Error('External order detail requires reconciliation');
  return {rawBody:event.rawBody,body,signatureHeader:event.headers['x-99food-signature']||event.headers['x-signature'],didiSignatureHeader:event.headers['didi-header-sign'],timestampHeader:event.headers['x-99food-timestamp']||event.headers['x-timestamp']};
}
function validate(event, config) {
  try {
    const body=JSON.parse(event.rawBody);if(!body||typeof body!=='object'||Array.isArray(body))return false;
    return withCapturedWebhookTime(event.receivedAt, () => {
    if (event.provider === 'mercado_pago') return Boolean(config.mercadoPagoSecret) && new MercadoPagoPixProvider().verifyWebhookSignature({rawBody:event.rawBody,headers:event.headers,query:event.query}, {secret:config.mercadoPagoSecret});
    const id = event.route.split('/')[6];
    const secret = id ? config.foodConnectionSecrets?.[id] : config.foodPlatformSecret;
    return new Nine9FoodAdapter().verifyWebhookSignature({rawBody:event.rawBody, secret, signatureHeader:event.headers['x-99food-signature'] || event.headers['x-signature'], didiSignatureHeader:event.headers['didi-header-sign'], timestampHeader:event.headers['x-99food-timestamp'] || event.headers['x-timestamp']}).valid;
    });
  }catch{return false}
}
class Inbox {
  constructor(directory, key, config) {
    if (!Buffer.isBuffer(key) || key.length !== 32) throw Error('32 byte escrow key required');
    process.umask(0o077);
    fs.mkdirSync(directory, {recursive:true,mode:0o700}); fs.chmodSync(directory,0o700);
    this.key=key; this.config=config; this.db=new DatabaseSync(path.join(directory,'inbox.sqlite'));
    fs.chmodSync(path.join(directory,'inbox.sqlite'),0o600);
    try{this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY,payload BLOB NOT NULL,status TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,error TEXT);
      CREATE TABLE IF NOT EXISTS replay_lock (id INTEGER PRIMARY KEY CHECK(id=1),owner TEXT NOT NULL);`);
    if(this.db.prepare('PRAGMA journal_mode').get().journal_mode!=='wal'||this.db.prepare('PRAGMA synchronous').get().synchronous!==2)throw Error('Durable SQLite mode unavailable');
    const existing=this.db.prepare('SELECT id,payload FROM events LIMIT 1').get();if(existing)this.open(existing);
    }catch{this.db.close();throw Error('Inbox storage or escrow key authentication failed')}
  }
  seal(event,id) {const iv=crypto.randomBytes(12), c=crypto.createCipheriv('aes-256-gcm',this.key,iv);c.setAAD(Buffer.from(id));return Buffer.concat([iv,c.update(JSON.stringify(event)),c.final(),c.getAuthTag()]);}
  open(row) {const b=Buffer.from(row.payload),d=crypto.createDecipheriv('aes-256-gcm',this.key,b.subarray(0,12));d.setAAD(Buffer.from(row.id));d.setAuthTag(b.subarray(-16));return JSON.parse(Buffer.concat([d.update(b.subarray(12,-16)),d.final()]).toString());}
  capture(route, rawBody, headers, query, originalUrl=route) {
    if(Buffer.byteLength(rawBody)>262144)throw Error('Payload too large');
    if(this.db.prepare('SELECT coalesce(sum(length(payload)),0) bytes FROM events').get().bytes>1024*1024*1024)throw Error('Inbox capacity exceeded; operator intervention required');
    const event={provider:provider(route),route,originalUrl,rawBody,headers,query,receivedAt:Math.floor(Date.now()/1000)};
    let body;try{body=JSON.parse(rawBody)}catch{}
    // MP's existing parser falls back to x-request-id when the body has no event
    // ID. Preserve those distinct notifications even when the resource is equal.
    event.externalEventId=String(event.provider==='mercado_pago'?(body?.id||headers['x-request-id']||''):(body?.event_id||body?.eventId||headers['x-request-id']||body?.id||''));
    const valid=validate(event,this.config), id=crypto.createHash('sha256').update(JSON.stringify([event.provider,route,rawBody,Object.entries(query).sort(),event.externalEventId])).digest('hex');
    const status=valid?'pending':'quarantine';
    // A valid retry may replace an untrusted quarantine record, never the inverse.
    this.db.prepare(`INSERT INTO events(id,payload,status) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,status=excluded.status WHERE events.status='quarantine' AND excluded.status='pending'`).run(id,this.seal(event,id),status);
    return {id,accepted:valid};
  }
  async replay(handler, authorized=false) {
    if(!authorized)throw Error('Explicit replay authorization required');
    const owner=crypto.randomUUID();
    this.db.prepare('INSERT INTO replay_lock VALUES(1,?)').run(owner);
    try {
      for(const row of this.db.prepare("SELECT * FROM events WHERE status IN ('pending','failed') AND attempts<5 ORDER BY rowid").all()) {
        const event=this.open(row);
        if(!validate(event,this.config)) {this.db.prepare("UPDATE events SET status='quarantine',error='signature_invalid' WHERE id=?").run(row.id);continue;}
        this.db.prepare("UPDATE events SET attempts=attempts+1,status='pending' WHERE id=?").run(row.id);
        try {
          const result=await withCapturedWebhookTime(event.receivedAt,()=>handler(event,row.id));
          if(result?.ok===false||['failed','quarantined','conflicting_duplicate','ignored'].includes(result?.status)||(result?.errno!==undefined&&result.errno!==0))throw Error('Event requires reconciliation');
          this.db.prepare("UPDATE events SET status='processed',error=NULL WHERE id=?").run(row.id);
        }
        catch {this.db.prepare("UPDATE events SET status='failed',error='processing_failed' WHERE id=?").run(row.id);}
      }
    } finally {this.db.prepare('DELETE FROM replay_lock WHERE owner=?').run(owner);}
  }
  authorizeRetry(id) {
    if(!/^[0-9a-f]{64}$/.test(id))throw Error('Invalid receipt ID');
    this.db.exec('BEGIN IMMEDIATE');
    try{
      if(this.db.prepare('SELECT owner FROM replay_lock').get())throw Error('Stop all replay runners first');
      const row=this.db.prepare('SELECT id,payload FROM events WHERE id=?').get(id);
      if(!row||!validate(this.open(row),this.config))throw Error('Receipt authentication failed');
      this.db.prepare("UPDATE events SET status='pending',attempts=0,error=NULL WHERE id=?").run(id);
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error}
  }
  // After a crashed runner, clear the lock only with every runner stopped. Pending
  // records replay with unchanged IDs; the destination's existing idempotency is mandatory.
  close(){this.db.close();}
}
function serve(inbox,port=3482,host='127.0.0.1') {
  let window=Date.now(),count=0;
  return require('node:http').createServer((req,res)=>{
    if(req.method==='GET'&&req.url==='/health'){
      try{inbox.db.prepare('SELECT 1').get();res.writeHead(200);res.end('ok')}catch{res.writeHead(503);res.end()}return;
    }
    if(Date.now()-window>60000){window=Date.now();count=0;}
    if(++count>120){res.writeHead(429);res.end();return;}
    let u;try{u=new URL(req.url,'http://localhost');provider(u.pathname);}catch{res.writeHead(404);res.end();return;}
    if(req.method!=='POST'){res.writeHead(405);res.end();return;}
    let size=0,chunks=[];req.on('data',chunk=>{size+=chunk.length;if(size>262144){res.writeHead(413);res.end();req.destroy();}else chunks.push(chunk);});
    req.on('end',()=>{try{
      const headers={};for(const name of ['x-signature','x-request-id','x-99food-signature','didi-header-sign','x-99food-timestamp','x-timestamp'])if(typeof req.headers[name]==='string')headers[name]=req.headers[name];
      const query=Object.fromEntries(u.searchParams);if([...u.searchParams.keys()].some(k=>u.searchParams.getAll(k).length>1))throw Error('Ambiguous query');
      const result=inbox.capture(u.pathname,Buffer.concat(chunks).toString('utf8'),headers,query,req.url);
      let response={received:result.accepted,receipt:result.id};
      if(result.accepted&&provider(u.pathname)==='99food'){
        let heartbeat=false;
        try{heartbeat=new Nine9FoodAdapter().parseWebhookOrPollingPayload(JSON.parse(Buffer.concat(chunks).toString('utf8')),Buffer.concat(chunks).toString('utf8'))?.kind==='heartbeat'}catch{}
        response={errno:0,errmsg:'ok',...response,...(heartbeat?{heartbeat:true}:{})};
      }
      res.writeHead(result.accepted?200:503,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(response));
    }catch{res.writeHead(503);res.end();}});
    req.on('error',()=>{});
  }).listen(port,host);
}
module.exports={Inbox,serve,MP,foodReplayInput};
if(require.main===module){
  try{
    process.umask(0o077);
    const config=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
    const inbox=new Inbox(config.directory,fs.readFileSync(config.keyFile),config);
    const server=serve(inbox,config.port,config.host);
    server.requestTimeout=15000;server.headersTimeout=10000;server.maxConnections=32;server.maxHeadersCount=64;
    server.once('listening',()=>console.log('INBOX_READY '+server.address().port));
    server.on('error',()=>{process.stderr.write('INBOX_LISTENER_FAILED\n');process.exitCode=1});
  }catch{process.stderr.write('INBOX_BOOTSTRAP_FAILED\n');process.exitCode=1}
}

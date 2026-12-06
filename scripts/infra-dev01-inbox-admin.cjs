// Private operator interface, never expose this program as an API endpoint.
const fs=require('node:fs'),{Inbox}=require('./infra-dev01-inbox.cjs');
let q;try{
 const config=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
 q=new Inbox(config.directory,fs.readFileSync(config.keyFile),config);
 const command=process.argv[3];
 if(command==='status')console.log(JSON.stringify({states:q.db.prepare('SELECT status,count(*) count FROM events GROUP BY status').all(),lock:q.db.prepare('SELECT owner FROM replay_lock').get()||null}));
 else if(command==='snapshot'){
  const file=process.argv[4];if(!file||fs.existsSync(file))throw Error('New private destination required');
  process.umask(0o077);q.db.prepare('VACUUM INTO ?').run(file);fs.chmodSync(file,0o600);console.log('INBOX_SNAPSHOT_COMPLETE');
 }else if(command==='retry'&&process.argv[4]==='--authorize-reconciliation'&&process.argv[5]){
  q.authorizeRetry(process.argv[5]);console.log('INBOX_RETRY_AUTHORIZED');
 }else if(command==='unlock'&&process.argv[4]==='--confirm-all-runners-stopped'&&process.argv[5]){
  // Verify escrow key against every record before permitting administrative recovery.
  for(const row of q.db.prepare('SELECT id,payload FROM events').all())q.open(row);
  const result=q.db.prepare('DELETE FROM replay_lock WHERE owner=?').run(process.argv[5]);
  if(result.changes!==1)throw Error('Lock owner mismatch');console.log('INBOX_REPLAY_UNLOCKED');
 }else throw Error('Invalid command');
}catch{process.stderr.write('INBOX_ADMIN_FAILED\n');process.exitCode=1}finally{q?.close()}

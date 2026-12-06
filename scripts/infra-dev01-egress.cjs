// Load with NODE_OPTIONS=--require=<absolute path>. Policy belongs to this API
// service only; it survives task replacement through the service's launch config.
// This is a process socket restriction, not a replacement for host isolation.
const fs=require('node:fs'),net=require('node:net');
const file=process.env.PEDEHUB_EGRESS_POLICY_FILE;
if(!file)throw Error('EGRESS_POLICY_REQUIRED');
const policy=JSON.parse(fs.readFileSync(file,'utf8'));
if(!Array.isArray(policy.destinations)||(!policy.destinations.length&&policy.denyAll!==true))throw Error('EGRESS_POLICY_EMPTY');
for(const d of policy.destinations)if(!d.host||!net.isIP(d.ip)||!Number.isInteger(d.port)||d.port<1||d.port>65535)throw Error('EGRESS_POLICY_INVALID');
const original=net.Socket.prototype.connect;
let allowed=0,blocked=0;
globalThis[Symbol.for('pedehub.egress.snapshot')]=()=>({allowed,blocked});
net.Socket.prototype.connect=function(...args){
  // Node internally passes a normalized [options, callback] tuple as well.
  const tuple=Array.isArray(args[0])?args[0]:args;
  const input=tuple[0];let options;
  if(input&&typeof input==='object')options={...input};
  else if(typeof input==='number')options={port:input,host:typeof tuple[1]==='string'?tuple[1]:'localhost'};
  else {blocked++;throw Error('EGRESS_UNIX_SOCKET_BLOCKED');}
  if(options.path){blocked++;throw Error('EGRESS_UNIX_SOCKET_BLOCKED');}
  const host=options.host||options.hostname||'localhost',port=Number(options.port);
  const destination=policy.destinations.find(d=>d.port===port&&(d.host===host||d.ip===host));
  if(!destination){blocked++;throw Error('EGRESS_DESTINATION_BLOCKED');}
  // Pin resolution, ignoring caller-provided DNS/lookup overrides.
  options.host=destination.ip;delete options.hostname;delete options.lookup;
  allowed++;
  const callback=typeof tuple[tuple.length-1]==='function'?tuple[tuple.length-1]:undefined;
  return callback?original.call(this,options,callback):original.call(this,options);
};

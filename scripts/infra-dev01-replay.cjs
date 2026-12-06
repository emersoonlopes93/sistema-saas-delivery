// Offline operator command. Never exposed by an HTTP route.
const fs=require('node:fs'),path=require('node:path'),{createRequire}=require('node:module');
if(process.argv[2]!=='--authorize-replay'||!process.argv[3])throw Error('Explicit replay authorization and private config required');
function privateJson(file){try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch{throw Error('Private replay configuration unreadable')}}
const config=privateJson(process.argv[3]);
Object.assign(process.env,privateJson(config.environmentFile));
if(!process.env.PEDEHUB_EGRESS_POLICY_FILE)throw Error('Replay requires restricted socket policy');
require('./infra-dev01-egress.cjs');
const packageFile=path.resolve(__dirname,'../apps/api/package.json');
const load=createRequire(fs.existsSync(packageFile)?packageFile:path.resolve(__dirname,'../package.json'));
load('reflect-metadata');
load('./dist/core/security/environment-guard.js').assertEnvironmentSafety(process.env);
load('./dist/core/security/maintenance.js').assertMaintenanceConfiguration(process.env);
if(process.env.MAINTENANCE_MODE!=='true'||process.env.SUPABASE_HOSTING!=='self-hosted')throw Error('Replay requires DEV maintenance target');
if(process.env.SUPABASE_URL!=='https://supabase-dev.kigula.dpdns.org'||process.env.EXPECTED_SUPABASE_URL!==process.env.SUPABASE_URL||process.env.ENV_GUARD_STRICT!=='true'||process.env.EXPECTED_SUPABASE_PROJECT_REF)throw Error('Replay target pin mismatch');
const {Inbox}=require('./infra-dev01-inbox.cjs');
const {NestFactory}=load('@nestjs/core'),{AppModule}=load('./dist/app.module.js');
(async()=>{
 const inbox=new Inbox(config.directory,fs.readFileSync(config.keyFile),config);
 const app=await NestFactory.createApplicationContext(AppModule,{logger:false});
 try{await inbox.replay(async event=>{
  if(event.provider==='mercado_pago'){
    const result=await app.get(load('./dist/modules/payments/pix-payments.service.js').PixPaymentsService).ingestMercadoPagoWebhook(event);
    if(result?.ok===false||['quarantined','failed','conflicting_duplicate'].includes(result?.status))throw Error('Event requires reconciliation');
    return result;
  }
  const service=app.get(load('./dist/modules/integrations/integrations.service.js').IntegrationsService);
  const input={rawBody:event.rawBody,body:JSON.parse(event.rawBody),signatureHeader:event.headers['x-99food-signature']||event.headers['x-signature'],didiSignatureHeader:event.headers['didi-header-sign'],timestampHeader:event.headers['x-99food-timestamp']||event.headers['x-timestamp']};
  const connectionId=event.route.split('/')[6];
  return connectionId?service.ingest99FoodWebhook({...input,connectionId}):service.ingest99FoodGlobalWebhook(input);
 },true);}finally{await app.close();inbox.close();}
})().catch(()=>{process.stderr.write('REPLAY_FAILED; inspect protected inbox state\n');process.exitCode=1});

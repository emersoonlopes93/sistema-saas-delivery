import assert from 'node:assert/strict';
import { test } from 'node:test';
import { currentWhatsappEvent, normalizeBrazilianWhatsappPhone, renderWhatsappMessage } from './modules/transactional-whatsapp/policy.js';
import { whatsappPreferencesSchema, whatsappConsentSchema } from '@saas/contracts';

test('normaliza apenas telefone brasileiro completo; não adivinha DDD', () => {
  assert.equal(normalizeBrazilianWhatsappPhone('(13) 99999-0000'), '5513999990000');
  assert.equal(normalizeBrazilianWhatsappPhone('+55 13 99999-0000'), '5513999990000');
  assert.equal(normalizeBrazilianWhatsappPhone('99999-0000'), null);
  assert.equal(normalizeBrazilianWhatsappPhone('+1 999 999 0000'), null);
});
test('eventos respeitam modalidade e status autoritativo', () => {
  assert.equal(currentWhatsappEvent('ready', 'delivery'), null);
  assert.equal(currentWhatsappEvent('ready', 'pickup'), 'ready_for_pickup');
  assert.equal(currentWhatsappEvent('dispatched', 'pickup'), null);
  assert.equal(currentWhatsappEvent('dispatched', 'delivery'), 'dispatched');
  assert.equal(currentWhatsappEvent('canceled', 'delivery'), 'canceled');
});
test('consentimento opcional versionado e eventos sem duplicidade', () => {
  assert.equal(whatsappConsentSchema.safeParse(undefined).success, true);
  assert.equal(whatsappConsentSchema.safeParse(true).success, false);
  assert.equal(whatsappPreferencesSchema.safeParse({ enabled: true, events: ['received','received'] }).success, false);
});
test('mensagem não inventa prazo e usa link HTTPS do pedido', () => {
  const url = 'https://cardapio.example.com/order/12345678-1234-1234-1234-123456789012';
  const msg = renderWhatsappMessage('dispatched', 42, 'Loja', url);
  assert.match(msg, /saiu para entrega/);
  assert.match(msg, /desative as atualizações/);
  assert.throws(() => renderWhatsappMessage('received', 42, 'Loja', 'http://example.com/order/123'));
});

import { processWhatsappMessage, type WhatsappOutboxRepository } from './modules/transactional-whatsapp/transport.js';
test('revogação antes do envio suprime a mensagem sem consultar o provedor', async () => {
  let finished = '';
  let sent = 0;
  const repository: WhatsappOutboxRepository = {
    claim: async () => ({id:'1',lease:'fence',storeId:'store',phone:'5513999990000',text:'pedido'}),
    maySend: async () => false,
    finish: async (_id, lease, result) => { assert.equal(lease, 'fence'); finished=result.state; },
  };
  await processWhatsappMessage(repository, {sendText: async () => {sent++; return {state:'accepted',providerMessageId:'x'};}});
  assert.equal(sent, 0);
  assert.equal(finished, 'suppressed');
});
test('timeout após tentativa fica incerto, sem reenvio automático', async () => {
  let attempts = 0, finished = '';
  const repository: WhatsappOutboxRepository = {
    claim: async () => ({id:'1',lease:'fence',storeId:'store',phone:'5513999990000',text:'pedido'}),
    maySend: async () => true,
    finish: async (_id, lease, result) => { assert.equal(lease,'fence'); finished=result.state; },
  };
  await processWhatsappMessage(repository, {sendText: async () => {attempts++; throw new Error('timeout');}});
  assert.equal(attempts,1);
  assert.equal(finished,'uncertain');
});

import { EvolutionGoAdapter } from './modules/transactional-whatsapp/evolution-go.adapter.js';

test('Evolution Go usa rota da instalação, credencial por loja e não segue redirects', async () => {
  const calls: Array<{url:string;options?:RequestInit}> = [];
  const adapter = new EvolutionGoAdapter('https://evo.example.test/', async store => store === 'a' ? 'fake-instance-a' : null,
    async (input, options) => {
      calls.push({url:String(input),options});
      return Response.json({message:'success',data:String(input).endsWith('/instance/status')?{Connected:true,LoggedIn:true}:{Info:{ID:'FAKE_123'}}});
    });
  assert.deepEqual(await adapter.sendText({storeId:'a',phone:'5513999990000',text:'Teste fictício'}), {state:'accepted',providerMessageId:'FAKE_123'});
  assert.equal(calls[0].url,'https://evo.example.test/instance/status');
  assert.equal(calls[1].url,'https://evo.example.test/send/text');
  assert.equal(new Headers(calls[1].options?.headers).get('apikey'),'fake-instance-a');
  assert.equal(calls[1].options?.redirect,'error');
  assert.deepEqual(JSON.parse(String(calls[1].options?.body)),{number:'5513999990000',text:'Teste fictício',formatJid:true});
  assert.deepEqual(await adapter.sendText({storeId:'b',phone:'5513999990000',text:'Teste fictício'}),{state:'failed',reason:'not_connected'});
  assert.equal(calls.length,2);
  assert.throws(()=>new EvolutionGoAdapter('http://evo.example.test/',async()=>null));
  assert.throws(()=>new EvolutionGoAdapter('https://evo.example.test/path',async()=>null));
});

test('Evolution Go não confunde sessão conectando com sessão autenticada', async () => {
  let data: unknown = { Connected:true,LoggedIn:false };
  const adapter = new EvolutionGoAdapter('https://evo.example.test/',async()=> 'fake',async()=>Response.json({message:'success',data}));
  assert.equal(await adapter.status('a'),'connecting');
  data = {Connected:true,LoggedIn:true};
  assert.equal(await adapter.status('a'),'connected');
  data = {connected:false,loggedIn:true};
  assert.equal(await adapter.status('a'),'disconnected');
  data = {Connected:true,connected:false,LoggedIn:true};
  assert.equal(await adapter.status('a'),'unavailable');
  data = {connected:true};
  assert.equal(await adapter.status('a'),'unavailable');
});

test('Evolution Go resultado ambíguo nunca vira enviado nem dispara retry', async () => {
  let attempts=0;
  const adapter = new EvolutionGoAdapter('https://evo.example.test/',async()=> 'fake',async input=>{
    if (String(input).endsWith('/instance/status')) return Response.json({message:'success',data:{Connected:true,LoggedIn:true}});
    attempts++;
    return Response.json({message:'success',data:{}});
  });
  assert.deepEqual(await adapter.sendText({storeId:'a',phone:'5513999990000',text:'Teste fictício'}),{state:'uncertain'});
  assert.equal(attempts,1);
});

test('Evolution Go bloqueia QR com URL externa ou conteúdo não PNG', async () => {
  let value='https://untrusted.example.test/qr.png';
  const adapter = new EvolutionGoAdapter('https://evo.example.test/',async()=> 'fake',async input=>Response.json({message:'success',data:String(input).endsWith('/instance/status')?{Connected:true,LoggedIn:false}:{Qrcode:value}}));
  assert.equal(await adapter.qr('a'),null);
  value='data:image/svg+xml;base64,PHN2Zz4=';
  assert.equal(await adapter.qr('a'),null);
  value='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/D0sAAAAASUVORK5CYII=';
  assert.equal(await adapter.qr('a'),'data:image/png;base64,'+value);
});

test('Evolution Go não pede QR para sessão já autenticada, mesmo offline', async () => {
  const paths:string[]=[];
  const adapter = new EvolutionGoAdapter('https://evo.example.test/',async()=> 'fake',async input=>{
    paths.push(String(input));
    return Response.json({message:'success',data:{Connected:false,LoggedIn:true}});
  });
  assert.equal(await adapter.qr('a'),null);
  assert.deepEqual(paths,['https://evo.example.test/instance/status']);
});
test('Evolution Go desconectar/logout aceitam envelope de sucesso sem data', async () => {
  const paths:string[]=[];
  const adapter = new EvolutionGoAdapter('https://evo.example.test/',async()=> 'fake',async (input,options)=>{
    paths.push(options?.method+' '+String(input));
    return Response.json({message:'success'});
  });
  await adapter.disconnect('a');
  await adapter.logout('a');
  assert.deepEqual(paths,['POST https://evo.example.test/instance/disconnect','DELETE https://evo.example.test/instance/logout']);
});
test('Evolution Go provisionamento usa chave global apenas na criação; conexão usa token da loja', async () => {
  const calls:Array<{url:string;opts?:RequestInit}>=[];
  const adapter = new EvolutionGoAdapter('https://evo.example.test/',async store=>store==='a'?'fake-a':null,async (input,opts)=>{
    calls.push({url:String(input),opts});
    return Response.json({message:'success',data:{}});
  });
  const token='a'.repeat(40);
  await adapter.createInstance('fake-global',{instanceId:'fake-id',name:'pedehub-fake-store',token});
  await adapter.connect('a');
  assert.equal(calls[0].url,'https://evo.example.test/instance/create');
  assert.equal(new Headers(calls[0].opts?.headers).get('apikey'),'fake-global');
  assert.equal(JSON.parse(String(calls[0].opts?.body)).token,token);
  assert.equal(calls[1].url,'https://evo.example.test/instance/connect');
  assert.equal(new Headers(calls[1].opts?.headers).get('apikey'),'fake-a');
  assert.deepEqual(JSON.parse(String(calls[1].opts?.body)),{subscribe:['CONNECTION','QRCODE']});
});

test('Evolution Go 0.7.3 bloqueia envio quando sessão não está ativa e autenticada', async () => {
  const calls:string[]=[];
  const adapter = new EvolutionGoAdapter('https://evo.example.test/',async()=> 'fake',async input=>{
    calls.push(String(input));
    return Response.json({message:'success',data:{Connected:false,LoggedIn:true}});
  });
  assert.deepEqual(await adapter.sendText({storeId:'a',phone:'5513999990000',text:'Teste fictício'}),{state:'failed',reason:'not_connected'});
  assert.deepEqual(calls,['https://evo.example.test/instance/status']);
});
test('Evolution Go 0.7.3 reconhece passkey sem expor URL ou código de autenticação', async () => {
  const adapter = new EvolutionGoAdapter('https://evo.example.test/',async()=> 'fake',async input=>Response.json({message:'success',data:String(input).endsWith('/instance/status')?{Connected:true,LoggedIn:false}:{passkeyStage:'pending',passkeyOpenUrl:'https://example.test/#fake-secret',passkeyCode:'fake-secret'}}));
  await assert.rejects(()=>adapter.qr('a'),(error:unknown)=>{
    assert.ok(error instanceof Error);
    assert.equal((error as Error & {kind:string}).kind,'pairing_requires_passkey');
    assert.doesNotMatch(error.message,/fake-secret/);
    return true;
  });
});

import { WhatsappConnectionCoordinator, sealConnectionToken, openConnectionToken, connectionConfig, type ConnectionRepository, type ConnectionScope, type ConnectionRow } from './modules/transactional-whatsapp/connection.js';

const scopeA:ConnectionScope={tenantId:'tenant-a',storeId:'store-a'};
const scopeB:ConnectionScope={tenantId:'tenant-b',storeId:'store-b'};
function fakeConnectionRepository() {
  const rows=new Map<string,ConnectionRow>();
  const leases=new Map<string,string>();
  const key=(scope:ConnectionScope)=>scope.tenantId+'/'+scope.storeId;
  const repository:ConnectionRepository={
    read: async scope=>rows.get(key(scope))??null,
    claim: async (scope,operation,lease,proposed)=>{
      const k=key(scope);
      if(leases.has(k))return null;
      let row=rows.get(k);
      const should_create=!row;
      if(!row){
        if(operation!=='connect')return null;
        row={instance_id:proposed.instanceId,token_enc:proposed.tokenEnc,provision_state:'reserved'};
        rows.set(k,row);
      }
      if(operation!=='connect'&&row.provision_state!=='ready')return null;
      leases.set(k,lease);
      return {...row,should_create};
    },
    finish:async(scope,lease,state)=>{
      const k=key(scope);
      const row=rows.get(k);
      if(!row||leases.get(k)!==lease)return false;
      rows.set(k,{...row,provision_state:state});leases.delete(k);return true;
    },
  };
  return {repository,rows,leases};
}
async function withWhatsappCrypto<T>(run:()=>Promise<T>|T):Promise<T>{
  const prev=process.env.INTEGRATIONS_ENCRYPTION_KEY;
  process.env.INTEGRATIONS_ENCRYPTION_KEY='cd'.repeat(32);
  try{return await run();}finally{if(prev===undefined)delete process.env.INTEGRATIONS_ENCRYPTION_KEY;else process.env.INTEGRATIONS_ENCRYPTION_KEY=prev;}
}
const fakeConfig=()=>({baseUrl:'https://evo.example.test/',globalKey:'fake-global'});
test('credencial de WhatsApp cifrada e vinculada ao tenant, loja e instância',async()=>withWhatsappCrypto(()=>{
  const ciphertext=sealConnectionToken(scopeA,'id-a','fake-unique-secret');
  const row:ConnectionRow={instance_id:'id-a',token_enc:ciphertext,provision_state:'ready'};
  assert.doesNotMatch(ciphertext,/fake-unique-secret/);
  assert.equal(openConnectionToken(scopeA,row),'fake-unique-secret');
  assert.throws(()=>openConnectionToken(scopeB,row));
  assert.throws(()=>openConnectionToken(scopeA,{...row,instance_id:'id-b'}));
}));
test('gate de conexão exige ambiente autorizado, configuração e allowlist do ambiente; sem consulta externa quando bloqueado',async()=>withWhatsappCrypto(async()=>{
  const env={WHATSAPP_CONNECTIONS_ENABLED:'true',APP_ENV:'dev',WHATSAPP_DEV_PILOT_STORE_IDS:'store-a',WHATSAPP_EVOLUTION_GO_URL:'https://evo.example.test/',WHATSAPP_EVOLUTION_GO_GLOBAL_KEY:'fake-global',INTEGRATIONS_ENCRYPTION_KEY:'cd'.repeat(32)};
  assert.ok(connectionConfig('store-a',env));
  assert.equal(connectionConfig('store-b',env),null);
  // DEV and PROD pilots use independent allowlists.
  assert.equal(connectionConfig('store-a',{...env,APP_ENV:'production'}),null,'PROD must not reuse the DEV allowlist');
  const prod={...env,APP_ENV:'production',WHATSAPP_DEV_PILOT_STORE_IDS:'store-a',WHATSAPP_PROD_PILOT_STORE_IDS:'store-p'};
  assert.ok(connectionConfig('store-p',prod));
  assert.equal(connectionConfig('store-a',prod),null);
  assert.equal(connectionConfig('store-b',prod),null);
  assert.equal(connectionConfig('store-p',{...env,WHATSAPP_PROD_PILOT_STORE_IDS:'store-p'}),null,'DEV must not read the PROD allowlist');
  assert.equal(connectionConfig('store-p',{...prod,APP_ENV:'staging'}),null);
  assert.equal(connectionConfig('store-p',{...prod,WHATSAPP_CONNECTIONS_ENABLED:'false'}),null);
  assert.equal(connectionConfig('store-p',{...prod,WHATSAPP_PROD_PILOT_STORE_IDS:''}),null);
  assert.equal(connectionConfig('store-a',{...env,MAINTENANCE_MODE:'true'}),null);
  const {repository}=fakeConnectionRepository();
  const coordinator=new WhatsappConnectionCoordinator(repository,()=>null,async()=>{throw new Error('must not reach provider');});
  assert.deepEqual(await coordinator.perform(scopeA,'connect'),{connection:'unavailable'});
  assert.equal(await repository.read(scopeA),null);
}));
test('criação incerta preserva a reserva; nova tentativa nunca cria outra instância',async()=>withWhatsappCrypto(async()=>{
  const {repository}=fakeConnectionRepository();
  const calls:string[]=[];
  const coordinator=new WhatsappConnectionCoordinator(repository,fakeConfig,async input=>{
    calls.push(String(input));
    throw new Error('network lost');
  });
  assert.equal((await coordinator.perform(scopeA,'connect')).connection,'needs_attention');
  const reserved=await repository.read(scopeA);
  assert.equal(reserved?.provision_state,'uncertain');
  assert.equal((await coordinator.perform(scopeA,'connect')).connection,'needs_attention');
  assert.equal((await repository.read(scopeA))?.instance_id,reserved?.instance_id);
  assert.equal(calls.filter(p=>p.endsWith('/instance/create')).length,1);
  assert.equal(calls.filter(p=>p.endsWith('/instance/status')).length,1);
}));
test('reserva persistida antecede provisionamento e token da loja nunca é global',async()=>withWhatsappCrypto(async()=>{
  const {repository}=fakeConnectionRepository();
  const calls:string[]=[];
  let createdToken='';
  const coordinator=new WhatsappConnectionCoordinator(repository,fakeConfig,async (input,opts)=>{
    const path=String(input);calls.push(path);
    const key=new Headers(opts?.headers).get('apikey');
    if(path.endsWith('/instance/create')){
      const saved=await repository.read(scopeA);
      assert.ok(saved);createdToken=JSON.parse(String(opts?.body)).token;
      assert.equal(openConnectionToken(scopeA,saved),createdToken);
      assert.equal(key,'fake-global');
      return Response.json({message:'success',data:{}});
    }
    assert.equal(key,createdToken);
    return Response.json({message:'success',data:{Connected:true,LoggedIn:true}});
  });
  assert.deepEqual(await coordinator.perform(scopeA,'connect'),{connection:'connected'});
  assert.equal((await repository.read(scopeA))?.provision_state,'ready');
  assert.equal(await repository.read(scopeB),null);
  assert.equal(calls.length,2);
}));
test('resultado de operação que perdeu lease não retorna QR nem afirma conexão',async()=>withWhatsappCrypto(async()=>{
  const {repository}=fakeConnectionRepository();
  const coordinator=new WhatsappConnectionCoordinator({...repository,finish:async()=>false},fakeConfig,async input=>
    Response.json({message:'success',data:String(input).endsWith('/instance/create')?{}:{Connected:true,LoggedIn:true}}));
  assert.equal((await coordinator.perform(scopeA,'connect')).connection,'needs_attention');
}));

test('revogação durante consulta de sessão não permite POST de envio',async()=>{
  const calls:string[]=[];
  let consent=true;
  const adapter=new EvolutionGoAdapter('https://evo.example.test/',async()=> 'fake',async input=>{
    calls.push(String(input));consent=false;
    return Response.json({message:'success',data:{Connected:true,LoggedIn:true}});
  });
  assert.deepEqual(await adapter.sendText({storeId:'a',phone:'5513999990000',text:'Teste fictício',beforeDispatch:async()=>consent}),{state:'suppressed'});
  assert.deepEqual(calls,['https://evo.example.test/instance/status']);
});
test('falha na revalidação final não envia mensagem',async()=>{
  const calls:string[]=[];
  const adapter=new EvolutionGoAdapter('https://evo.example.test/',async()=> 'fake',async input=>{
    calls.push(String(input));return Response.json({message:'success',data:{Connected:true,LoggedIn:true}});
  });
  assert.deepEqual(await adapter.sendText({storeId:'a',phone:'5513999990000',text:'Teste fictício',beforeDispatch:async()=>{throw new Error('database unavailable');}}),{state:'suppressed'});
  assert.equal(calls.length,1);
});

import { sendConfig, whatsappCheckoutAvailable } from './modules/transactional-whatsapp/activation.js';
import { pilotStoreIds, WhatsappOutboxWorker } from './modules/transactional-whatsapp/outbox.worker.js';
import { SupabaseService } from './core/supabase/supabase.service.js';

test('checkout sem flags nunca consulta tabela opcional nem oferece consentimento',async()=>{
  const fake={getAdminClient:()=>{throw new Error('unexpected DB access');}} as unknown as SupabaseService;
  assert.equal(await whatsappCheckoutAvailable(fake,'tenant-a','store-a'),false);
});
test('envio depende de gates independentes, origem segura e loja piloto por ambiente',async()=>withWhatsappCrypto(()=>{
  const env={WHATSAPP_CONNECTIONS_ENABLED:'true',WHATSAPP_WORKER_ENABLED:'true',WHATSAPP_SEND_ENABLED:'true',
    APP_ENV:'dev',WHATSAPP_DEV_PILOT_STORE_IDS:'store-a',WHATSAPP_PROD_PILOT_STORE_IDS:'store-p',
    WHATSAPP_EVOLUTION_GO_URL:'https://evo.example.test/',
    WHATSAPP_EVOLUTION_GO_GLOBAL_KEY:'fake-global',STOREFRONT_URL:'https://menu.example.test/',MAINTENANCE_MODE:'false'};
  const saved=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  try{
    Object.assign(process.env,env);
    assert.ok(sendConfig('store-a'));
    assert.equal(sendConfig('store-p'),null);
    assert.equal(sendConfig('store-b'),null);
    process.env.APP_ENV='production';
    assert.ok(sendConfig('store-p'));
    assert.equal(sendConfig('store-a'),null);
    assert.equal(sendConfig('store-b'),null);
    process.env.APP_ENV='staging';assert.equal(sendConfig('store-p'),null);
    process.env.APP_ENV='production';process.env.MAINTENANCE_MODE='true';assert.equal(sendConfig('store-p'),null);
    process.env.MAINTENANCE_MODE='false';process.env.WHATSAPP_CONNECTIONS_ENABLED='false';assert.equal(sendConfig('store-p'),null);
    process.env.WHATSAPP_CONNECTIONS_ENABLED='true';process.env.WHATSAPP_SEND_ENABLED='false';assert.equal(sendConfig('store-p'),null);
    process.env.WHATSAPP_SEND_ENABLED='true';process.env.WHATSAPP_WORKER_ENABLED='false';assert.equal(sendConfig('store-p'),null);
    process.env.WHATSAPP_WORKER_ENABLED='true';process.env.STOREFRONT_URL='https://menu.example.test/path';assert.equal(sendConfig('store-p'),null);
  }finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
}));
test('pilotStoreIds filtra UUIDs válidos, deduplica e isola DEV/PROD no worker sem acessar DB ou provedor quando bloqueado',async()=>withWhatsappCrypto(async()=>{
  const devId1='11111111-1111-4111-8111-111111111111';
  const devId2='22222222-2222-4222-8222-222222222222';
  const prodId1='33333333-3333-4333-8333-333333333333';
  const prodId2='44444444-4444-4444-8444-444444444444';
  const env={WHATSAPP_CONNECTIONS_ENABLED:'true',WHATSAPP_WORKER_ENABLED:'true',WHATSAPP_SEND_ENABLED:'true',
    APP_ENV:'production',
    WHATSAPP_DEV_PILOT_STORE_IDS:[devId1,'invalid-uuid',devId2,devId1].join(', '),
    WHATSAPP_PROD_PILOT_STORE_IDS:[prodId1,'not-a-uuid',prodId2,prodId1].join(', '),
    WHATSAPP_EVOLUTION_GO_URL:'https://evo.example.test/',
    WHATSAPP_EVOLUTION_GO_GLOBAL_KEY:'fake-global',STOREFRONT_URL:'https://menu.example.test/',MAINTENANCE_MODE:'false'};
  const saved=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  const noDb={getAdminClient:()=>{throw new Error('unexpected DB access');}} as unknown as SupabaseService;
  const worker=new WhatsappOutboxWorker(noDb);
  try{
    Object.assign(process.env,env);
    assert.deepEqual(pilotStoreIds(),[prodId1,prodId2]);
    process.env.APP_ENV='dev';
    assert.deepEqual(pilotStoreIds(),[devId1,devId2]);
    process.env.APP_ENV='staging';
    assert.deepEqual(pilotStoreIds(),[]);
    await worker.tick();
    process.env.APP_ENV='production';
    process.env.WHATSAPP_PROD_PILOT_STORE_IDS='';
    assert.deepEqual(pilotStoreIds(),[]);
    await worker.tick();
    process.env.WHATSAPP_PROD_PILOT_STORE_IDS=prodId1;
    process.env.WHATSAPP_SEND_ENABLED='false';
    assert.deepEqual(pilotStoreIds(),[]);
    await worker.tick();
    process.env.WHATSAPP_SEND_ENABLED='true';
    process.env.WHATSAPP_WORKER_ENABLED='false';
    assert.deepEqual(pilotStoreIds(),[]);
    await worker.tick();
    process.env.WHATSAPP_WORKER_ENABLED='true';
    process.env.WHATSAPP_CONNECTIONS_ENABLED='false';
    assert.deepEqual(pilotStoreIds(),[]);
    await worker.tick();
    process.env.WHATSAPP_CONNECTIONS_ENABLED='true';
    process.env.MAINTENANCE_MODE='true';
    assert.deepEqual(pilotStoreIds(),[]);
    await worker.tick();
  }finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
}));

test('Evolution Go pairing code uses scoped credential and validates provider response', async () => {
  let pairCalls=0;
  let code:unknown='ABCD1234';
  const adapter=new EvolutionGoAdapter('https://evo.example.test/',async store=>store==='a'?'fake-a':null,async(input,options)=>{
    if(String(input).endsWith('/instance/status')) return Response.json({message:'success',data:{Connected:true,LoggedIn:false}});
    assert.equal(String(input),'https://evo.example.test/instance/pair');
    assert.equal(new Headers(options?.headers).get('apikey'),'fake-a');
    assert.equal(options?.method,'POST');
    assert.deepEqual(JSON.parse(String(options?.body)),{phone:'5513999990000'});
    pairCalls++;
    return Response.json({message:'success',data:{PairingCode:code}});
  });
  assert.equal(await adapter.pair('a','(13) 99999-0000'),'ABCD1234');
  await assert.rejects(adapter.pair('b','13999990000'));
  await assert.rejects(adapter.pair('a','123'));
  assert.equal(pairCalls,1);
  code='https://malicious.example';
  await assert.rejects(adapter.pair('a','13999990000'));
});

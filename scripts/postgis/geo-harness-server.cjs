// Local-only test server: real Nest guards/services, local Auth and local PostgREST.
const path=require('node:path');const http=require('node:http');
const root=path.resolve(__dirname,'../..'),api=path.join(root,'apps/api');
require(path.join(api,'node_modules/reflect-metadata'));
const {Test}=require(path.join(api,'node_modules/@nestjs/testing'));
const {ConfigService}=require(path.join(api,'node_modules/@nestjs/config'));
const file=p=>require(path.join(api,'dist',p));
const {SupabaseService}=file('core/supabase/supabase.service.js');
const {AuthGuard}=file('core/guards/auth.guard.js'),{TenantGuard}=file('core/guards/tenant.guard.js'),{StoreGuard}=file('core/guards/store.guard.js'),{PermissionsGuard}=file('core/guards/permissions.guard.js'),{EntitlementsGuard}=file('core/guards/entitlements.guard.js');
const {DeliveryAreasController,DeliveryPointRateGuard}=file('modules/delivery-areas/delivery-areas.controller.js'),{DeliveryAreasService}=file('modules/delivery-areas/delivery-areas.service.js');
const {OnboardingController}=file('modules/onboarding/onboarding.controller.js'),{OnboardingService}=file('modules/onboarding/onboarding.service.js');
const {EntitlementsController}=file('modules/entitlements/entitlements.controller.js'),{EntitlementsService}=file('modules/entitlements/entitlements.service.js');
const {CatalogService}=file('modules/catalog/catalog.service.js'),{PublicCatalogService}=file('modules/catalog/public-catalog.service.js');
const {CatalogController}=file('modules/catalog/catalog.controller.js');
const {PublicCatalogController,PublicRateGuard}=file('modules/catalog/public-catalog.controller.js');
const {StoresController}=file('modules/stores/stores.controller.js'),{StoresService}=file('modules/stores/stores.service.js');
const {OrdersController,PublicOrdersController,PublicOrderTrackingController}=file('modules/orders/orders.controller.js'),{OrdersService}=file('modules/orders/orders.service.js');
const {TeamController}=file('modules/team/team.controller.js'),{TeamService}=file('modules/team/team.service.js'),{TeamMailerService}=file('modules/team/team-mailer.js');
const {DeliveriesController}=file('modules/deliveries/deliveries.controller.js'),{DeliveriesService}=file('modules/deliveries/deliveries.service.js');
const {CustomersController}=file('modules/customers/customers.controller.js'),{CustomersService}=file('modules/customers/customers.service.js');
const {PaymentsController}=file('modules/payments/payments.controller.js'),{PaymentsService}=file('modules/payments/payments.service.js');
const {CashController}=file('modules/cash/cash.controller.js'),{CashService}=file('modules/cash/cash.service.js');
const {PosController}=file('modules/pos/pos.controller.js'),{PosService}=file('modules/pos/pos.service.js');
const {KdsController}=file('modules/kds/kds.controller.js'),{KdsService}=file('modules/kds/kds.service.js');
const {InventoryController}=file('modules/inventory/inventory.controller.js'),{InventoryService}=file('modules/inventory/inventory.service.js');
const {FinanceController}=file('modules/finance/finance.controller.js'),{FinanceService}=file('modules/finance/finance.service.js'),{MarketplaceStatementsService}=file('modules/finance/marketplace-statements.service.js');
const {MarketingController}=file('modules/marketing/marketing.controller.js'),{MarketingService}=file('modules/marketing/marketing.service.js');
const {IntegrationsController}=file('modules/integrations/integrations.controller.js'),{IntegrationsWebhookController}=file('modules/integrations/integrations-webhook.controller.js'),{IntegrationsService}=file('modules/integrations/integrations.service.js'),{Nine9FoodAdapter}=file('modules/integrations/nine9food.adapter.js');
const {OperatingHoursController}=file('modules/operating-hours/operating-hours.controller.js'),{OperatingHoursService}=file('modules/operating-hours/operating-hours.service.js');
const {NotificationsController}=file('modules/notifications/notifications.controller.js'),{NotificationsService}=file('modules/notifications/notifications.service.js');
if(process.env.GEO_HARNESS!=='1')throw Error('Standalone isolated harness only');
// Keep postal lookups deterministic and offline in the geographic checkout fixture.
if(process.env.GEO_HARNESS_DETERMINISTIC_GEOCODER==='1'){
  const originalFetch=global.fetch;
  global.fetch=async(input,init)=>{
    const url=new URL(typeof input==='string'?input:input instanceof URL?input.href:input.url);
    if(url.hostname==='viacep.com.br'){
      const cep=url.pathname.match(/^\/ws\/(\d{8})\/json\/$/)?.[1];
      if(cep==='01310999')return Response.json({cep:'01310-999',logradouro:'Rua Apenas-CEP',bairro:'Bela Vista',localidade:'São Paulo',uf:'SP'});
      if(cep==='01310100')return Response.json({cep:'01310-100',logradouro:'Avenida Paulista',bairro:'Bela Vista',localidade:'São Paulo',uf:'SP'});
      return Response.json(cep?{erro:true}:[]);
    }
    if(url.hostname==='brasilapi.com.br')return Response.json({message:'fixture not found'},{status:404});
    return originalFetch(input,init);
  };
}

function handleSimulatedGeoapify(req,res){
  const u=new URL(req.url,'http://127.0.0.1:55443');
  const key=u.searchParams.get('apiKey')||'';
  if(!key||key!==process.env.GEOAPIFY_API_KEY||u.searchParams.get('filter')!=='countrycode:br'){
    res.writeHead(401,{'content-type':'application/json'});
    return res.end(JSON.stringify({error:'Unauthorized or missing countrycode:br filter'}));
  }
  const text=(u.searchParams.get('text')||'').toLowerCase();
  const street=(u.searchParams.get('street')||'').toLowerCase();
  const num=u.searchParams.get('housenumber')||'1000';
  const sub=(u.searchParams.get('suburb')||'Bela Vista');
  const subLower=sub.toLowerCase();
  const zip=(u.searchParams.get('postcode')||'01310-100').replace(/\D/g,'');
  const q=`${text} ${street}`;
  if(q.includes('timeout')){
    const t=setTimeout(()=>{if(!res.writableEnded){res.writeHead(504);res.end();}},1500);
    req.on('close',()=>clearTimeout(t));
    return;
  }
  if(q.includes('rate-limit')||q.includes('http-429')){
    res.writeHead(429,{'content-type':'application/json'});
    return res.end(JSON.stringify({message:'Too Many Requests'}));
  }
  if(q.includes('indisponivel')||q.includes('falha-geocoder')||q.includes('http-500')){
    res.writeHead(503,{'content-type':'application/json'});
    return res.end(JSON.stringify({message:'Upstream Geoapify Unavailable'}));
  }
  if(u.pathname==='/v1/geocode/reverse'){
    res.writeHead(200,{'content-type':'application/json'});
    return res.end(JSON.stringify({results:[{place_id:'fixture-confirmed-street',country_code:'br',state_code:'SP',city:'São Paulo',suburb:'Bela Vista',street:'Rua Apenas-CEP',lat:-23.55,lon:-46.64,result_type:'street',rank:{confidence:.95}}]}));
  }
  if(u.pathname==='/v1/geocode/autocomplete'){
    if(q.includes('inexistente')||q.includes('nao-encontrada')){
      res.writeHead(200,{'content-type':'application/json'});
      return res.end(JSON.stringify({results:[]}));
    }
    res.writeHead(200,{'content-type':'application/json'});
    return res.end(JSON.stringify({
      results:[
        {
          place_id:'geoapify-paulista-1000',
          formatted:'Avenida Paulista, 1000 - Bela Vista, São Paulo - SP, 01310-100, Brasil',
          country_code:'br',
          state:'São Paulo',
          state_code:'SP',
          city:'São Paulo',
          suburb:'Bela Vista',
          street:'Avenida Paulista',
          housenumber:'1000',
          postcode:'01310-100',
          lon:-46.64,
          lat:-23.55,
          result_type:'building',
          rank:{confidence:0.97,confidence_building_level:0.95,match_type:'full_match'}
        },
        {
          place_id:'geoapify-paulista-approx',
          formatted:'Avenida Paulista - Bela Vista, São Paulo - SP, 01310-100, Brasil',
          country_code:'br',
          state:'São Paulo',
          state_code:'SP',
          city:'São Paulo',
          suburb:'Bela Vista',
          street:'Avenida Paulista',
          postcode:'01310-100',
          lon:-46.641,
          lat:-23.551,
          result_type:'street',
          rank:{confidence:0.82,confidence_building_level:0,match_type:'match_by_street'}
        }
      ]
    }));
  }
  if(q.includes('inexistente')||q.includes('nao-encontrada')){
    res.writeHead(200,{'content-type':'application/json'});
    return res.end(JSON.stringify({results:[]}));
  }
  if(q.includes('apenas-cep')||q.includes('cep-only')||q.includes('aproximad')){
    res.writeHead(200,{'content-type':'application/json'});
    return res.end(JSON.stringify({
      results:[{
        place_id:'geoapify-approx-postcode',
        formatted:'01310-100, São Paulo - SP',
        country_code:'br',
        state_code:'SP',
        city:'São Paulo',
        suburb:'Bela Vista',
        postcode:'01310-100',
        lon:-46.64,
        lat:-23.55,
        result_type:'postcode',
        rank:{confidence:0.88,confidence_building_level:0,match_type:'match_by_postcode'}
      }]
    }));
  }
  if(q.includes('ambiguo')||q.includes('ambigua')){
    res.writeHead(200,{'content-type':'application/json'});
    return res.end(JSON.stringify({
      results:[
        {
          place_id:'geoapify-amb-1',
          formatted:`${u.searchParams.get('street')||'Rua Ambígua'}, ${num} - Centro, São Paulo - SP`,
          country_code:'br',
          state_code:'SP',
          city:'São Paulo',
          suburb:'Centro',
          street:u.searchParams.get('street')||'Rua Ambígua',
          housenumber:num,
          postcode:'01001-000',
          lon:-46.64,
          lat:-23.55,
          result_type:'building',
          rank:{confidence:0.91,confidence_building_level:0.9,match_type:'full_match'}
        },
        {
          place_id:'geoapify-amb-2',
          formatted:`${u.searchParams.get('street')||'Rua Ambígua'}, ${num} - Santo Amaro, São Paulo - SP`,
          country_code:'br',
          state_code:'SP',
          city:'São Paulo',
          suburb:'Santo Amaro',
          street:u.searchParams.get('street')||'Rua Ambígua',
          housenumber:num,
          postcode:'04745-000',
          lon:-46.71,
          lat:-23.65,
          result_type:'building',
          rank:{confidence:0.89,confidence_building_level:0.88,match_type:'full_match'}
        }
      ]
    }));
  }
  let lon=-46.64,lat=-23.55;
  if(street.includes('fronteira')||street.includes('limite')){lon=-46.63;lat=-23.55;}
  else if(street.includes('bloqueada')||street.includes('exclusao')||subLower.includes('bloqueado')){lon=-46.642;lat=-23.552;}
  else if(street.includes('fora')||street.includes('distante')||zip==='99999000'){lon=-46.85;lat=-23.75;}
  else if(street.includes('secundaria')||street.includes('faixa-2')||zip==='01311000'){lon=-46.625;lat=-23.55;}
  res.writeHead(200,{'content-type':'application/json'});
  return res.end(JSON.stringify({
    results:[{
      place_id:'geoapify-building-match',
      formatted:`${u.searchParams.get('street')||'Avenida Paulista'}, ${num} - ${sub}, ${u.searchParams.get('city')||'São Paulo'} - SP`,
      country_code:'br',
      state:'São Paulo',
      state_code:'SP',
      city:u.searchParams.get('city')||'São Paulo',
      suburb:sub,
      street:u.searchParams.get('street')||'Avenida Paulista',
      housenumber:num,
      postcode:zip.length===8?`${zip.slice(0,5)}-${zip.slice(5)}`:'01310-100',
      lon,
      lat,
      result_type:'building',
      rank:{confidence:0.96,confidence_building_level:0.94,match_type:'full_match'}
    }]
  }));
}
const proxy=http.createServer((req,res)=>{res.setHeader('Access-Control-Allow-Origin',req.headers.origin||'*');res.setHeader('Access-Control-Allow-Headers',req.headers['access-control-request-headers']||'authorization,apikey,content-type,x-client-info');res.setHeader('Access-Control-Allow-Methods','GET,POST,PATCH,PUT,DELETE,OPTIONS');if(req.method==='OPTIONS'){res.writeHead(204);return res.end();}if(req.url.startsWith('/v1/geocode/'))return handleSimulatedGeoapify(req,res);const auth=req.url.startsWith('/auth/v1/'),rest=req.url.startsWith('/rest/v1/');if(!auth&&!rest){res.writeHead(404);return res.end();}const port=auth?55441:Number(process.env.GEO_REST_PORT||55442);const upstream=http.request({hostname:'127.0.0.1',port,path:req.url.replace(auth?'/auth/v1':'/rest/v1',''),method:req.method,headers:{...req.headers,host:`127.0.0.1:${port}`}},r=>{res.writeHead(r.statusCode||500,{...r.headers,'access-control-allow-origin':req.headers.origin||'*','access-control-allow-credentials':'true'});r.pipe(res)});upstream.on('error',()=>{res.writeHead(502);res.end()});req.pipe(upstream)});
(async()=>{await new Promise(r=>proxy.listen(55443,'127.0.0.1',r));const config={get:key=>({SUPABASE_URL:'http://127.0.0.1:55443',SUPABASE_PUBLISHABLE_KEY:process.env.GEO_ANON,SUPABASE_SECRET_KEY:process.env.GEO_SERVICE,SMTP_HOST:process.env.SMTP_HOST,SMTP_PORT:process.env.SMTP_PORT,SMTP_FROM:process.env.SMTP_FROM,TEAM_INVITE_BASE_URL:process.env.TEAM_INVITE_BASE_URL}[key])};const commercial=process.env.GEO_COMMERCIAL==='1';const mod=await Test.createTestingModule({controllers:[DeliveryAreasController,OnboardingController,EntitlementsController,StoresController,...(commercial?[CatalogController,PublicCatalogController,PublicOrdersController,PublicOrderTrackingController,OrdersController,TeamController,DeliveriesController,CustomersController,PaymentsController,CashController,PosController,KdsController,InventoryController,FinanceController,MarketingController,IntegrationsController,IntegrationsWebhookController,OperatingHoursController,NotificationsController]:[])],providers:[DeliveryAreasService,DeliveryPointRateGuard,OnboardingService,EntitlementsService,AuthGuard,TenantGuard,StoreGuard,PermissionsGuard,EntitlementsGuard,SupabaseService,StoresService,...(commercial?[CatalogService,PublicCatalogService,OrdersService,PublicRateGuard,TeamService,TeamMailerService,DeliveriesService,CustomersService,PaymentsService,CashService,PosService,KdsService,InventoryService,FinanceService,MarketplaceStatementsService,MarketingService,Nine9FoodAdapter,IntegrationsService,OperatingHoursService,NotificationsService]:[]),{provide:ConfigService,useValue:config}]}).compile();const app=mod.createNestApplication({rawBody:true});app.setGlobalPrefix('api');app.enableCors({origin:true,credentials:true});await app.listen(3001,'127.0.0.1');console.log('GEO_LOCAL_SERVER_READY');})().catch(()=>{console.error('Isolated server failed to start');process.exit(1)});

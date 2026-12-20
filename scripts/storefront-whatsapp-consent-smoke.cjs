// Local-only checkout consent regression. Build storefront with NEXT_PUBLIC_API_URL=http://127.0.0.1:3101/api first.
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { chromium } = require('@playwright/test');
const path = require('node:path');
const image = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const operating = {status:'open',reason:'manual_open',timezone:'America/Sao_Paulo',scheduleEnforced:false,deliveryOutsideHoursPolicy:'reject',pickupOutsideHoursPolicy:'reject',version:1,manualOverride:'open',isPaused:false};
const receivedOrders = [];
const api = http.createServer((req,res)=>{
  const url = new URL(req.url,'http://127.0.0.1:3101');
  const slug = url.pathname.split('/')[5] || 'auto';
  const presentation = {showCover:slug !== 'hidden',showcaseLayout:['carousel','grid','list'].includes(slug)?slug:'auto'};
  const store = {id:'30000000-0000-4000-8000-000000000001',name:'Loja teste',businessName:'Loja teste',slug,tenantSlug:'fixture',phone:null,addressSummary:'Rua de teste, 1'};
  const branding = {displayName:'Loja teste',description:'Cardápio para teste local',primaryColor:'#c84b31',accentColor:'#1f513f',backgroundColor:'#f7f4ef',surfaceColor:'#ffffff',textColor:'#171411',logoUrl:image,coverUrl:['hidden','cover'].includes(slug)?image:null,appIconUrl:null,appIconMime:null,shareImageUrl:null,hasCustomBranding:true,updatedAt:null};
  const items = Array.from({length:4},(_,i)=>({id:'p'+i,productKind:'simple',name:'Produto '+i,description:'Descrição',categoryId:'c',minPriceCents:1500,originalPriceCents:null,savingsCents:0,comboVersion:null,imageUrl:image,labels:[]}));
  const identity = {store,branding,presentation};
  res.setHeader('Access-Control-Allow-Origin','*');
  res.setHeader('Access-Control-Allow-Methods','GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers','content-type,authorization');
  res.setHeader('Content-Type','application/json');
  if(req.method==='OPTIONS') return res.end();
  if(url.pathname.endsWith('/branding')) return res.end(JSON.stringify(identity));
  if(url.pathname.endsWith('/checkout')) return res.end(JSON.stringify({deliveryEnabled:true,pickupEnabled:true,deliveryCheckoutMode:'geographic',zones:[],operating,payments:{cash:true,card:false,pix:false},whatsappUpdatesAvailable:true}));
  if(url.pathname.endsWith('/products/p0')) return res.end(JSON.stringify({id:'p0',name:'Produto 0',variants:[{id:'v0',name:'Padrão',priceCents:1500}],groups:[]}));
  if(url.pathname.endsWith('/products/p0/price')) return res.end(JSON.stringify({totalCents:1500}));
  if(url.pathname.includes('/cep/')) return res.end(JSON.stringify({}));
  if(url.pathname.endsWith('/address-autocomplete')) return res.end(JSON.stringify({suggestions:[{suggestionId:'s1',label:'Rua de teste, 10 - Centro',zipCode:'11000000',street:'Rua de teste',number:'10',neighborhood:'Centro',city:'Santos',state:'SP',resultType:'building',confidence:1,precision:'rooftop',isConfirmableBuildingLevel:true}]}));
  if(url.pathname.endsWith('/delivery-quote')) return res.end(JSON.stringify({quoteId:'quote-fixture',covered:true,decision:'allowed',areaName:'Centro',feeCents:500,expiresAt:new Date(Date.now()+600000).toISOString()}));
  if(req.method==='POST' && url.pathname.endsWith('/orders')) {
    let body='';req.on('data',chunk=>body+=chunk);req.on('end',()=>{receivedOrders.push(JSON.parse(body));res.end(JSON.stringify({orderNumber:1,totalCents:2000,publicToken:'fixture'}));});return;
  }
  if(/^\/api\/public\/menu\/fixture\/[^/]+$/.test(url.pathname)) return res.end(JSON.stringify({...identity,categories:[{id:'c',name:'Categoria'}],products:items,showcases:[{id:'s',name:'Destaques',kind:'manual',items}],nextOffset:null}));
  res.statusCode=404;res.end('{}');
});
(async()=>{
  await new Promise(resolve=>api.listen(3101,'127.0.0.1',resolve));
  const app = path.resolve(__dirname,'../apps/storefront');
  const next = spawn(process.execPath,[path.join(app,'node_modules/next/dist/bin/next'),'start','-H','127.0.0.1','-p','3102'],{cwd:app,env:{...process.env,STOREFRONT_INTERNAL_API_URL:'http://127.0.0.1:3101/api'},stdio:'ignore'});
  let browser;
  try {
    for(let i=0;i<80;i++){try{await fetch('http://127.0.0.1:3102/menu/fixture/auto');break;}catch{await new Promise(r=>setTimeout(r,250));}}
    browser = await chromium.launch({...(process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{}),args:['--no-sandbox']});
    const page = await browser.newPage();
    await page.route('**/*',r=>['127.0.0.1','localhost'].includes(new URL(r.request().url()).hostname)?r.continue():r.abort());
    await page.setViewportSize({width:390,height:844});
    const begin = async () => {
      await page.goto('http://127.0.0.1:3102/menu/fixture/auto');
      await page.locator('.showcase-card').first().click();
      await page.getByRole('button',{name:/Adicionar/i}).click();
      await page.getByRole('button',{name:/Sacola \(1\)/i}).click();
      await page.getByRole('button',{name:'Finalizar pedido'}).click();
      await page.locator('input[name="name"]').fill('Cliente fixture');
      await page.locator('input[name="phone"]').fill('13999990000');
    };
    await begin();
    const consent=page.getByRole('checkbox',{name:/Receber atualizações pelo WhatsApp/});
    assert.equal(await consent.isChecked(),false);
    await consent.check();
    await page.getByText('Entrega',{exact:true}).click();
    await page.getByTestId('address-autocomplete-input').fill('Rua de teste, 10');
    await page.getByTestId('address-autocomplete-btn').click();
    await page.getByTestId('address-suggestion-s1').click();
    assert.equal(await consent.isChecked(),true,'Selecting address must preserve explicit consent');
    await page.getByRole('button',{name:/calcular|consultar.*frete/i}).click();
    await page.getByText(/Área atendida: Centro/).waitFor();
    await page.locator('input[name="number"]').fill('11');
    assert.equal(await consent.isChecked(),true,'Editing a quoted address must preserve explicit consent');
    await page.getByRole('button',{name:/calcular|consultar.*frete/i}).click();
    await page.getByText(/Área atendida: Centro/).waitFor();
    await page.getByRole('button',{name:'Confirmar pedido'}).click();
    await page.getByText('Seu pedido foi enviado para a loja.').waitFor();
    assert.equal(receivedOrders[0].whatsappConsent,'order-updates-v1');
    await begin();
    assert.equal(await consent.isChecked(),false,'New checkout must never inherit consent');
    await consent.check();
    await consent.uncheck();
    await page.getByRole('button',{name:'Confirmar pedido'}).click();
    await page.getByText('Seu pedido foi enviado para a loja.').waitFor();
    assert.equal(Object.hasOwn(receivedOrders[1],'whatsappConsent'),false);
    console.log('PASS: consent preserved after address selection and quote invalidation; new checkout and explicit opt-out send no consent');
  }finally{await browser?.close();next.kill();api.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});

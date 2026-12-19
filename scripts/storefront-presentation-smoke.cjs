// Local-only browser smoke. Build storefront with NEXT_PUBLIC_API_URL=http://127.0.0.1:3101/api first.
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { chromium } = require('@playwright/test');
const path = require('node:path');
const image = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const operating = {status:'open',reason:'manual_open',timezone:'America/Sao_Paulo',scheduleEnforced:false,deliveryOutsideHoursPolicy:'reject',pickupOutsideHoursPolicy:'reject',version:1,manualOverride:'open',isPaused:false};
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
  if(url.pathname.endsWith('/checkout')) return res.end(JSON.stringify({deliveryEnabled:true,pickupEnabled:true,deliveryCheckoutMode:'geographic',zones:[],operating}));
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
    const inspect = async(width,slug='auto')=>{
      await page.setViewportSize({width,height:900});
      await page.goto('http://127.0.0.1:3102/menu/fixture/'+slug);
      await page.locator('.showcase-card').first().waitFor();
      const info = await page.evaluate(()=>{
        const row=document.querySelector('.showcase-row');
        const cards=[...row.querySelectorAll('.showcase-card')].map(el=>el.getBoundingClientRect());
        return {logo:document.querySelectorAll('.brand-logo-thumb').length,h1:document.querySelectorAll('h1').length,cover:document.querySelectorAll('.store-intro-cover').length,overflow:document.documentElement.scrollWidth>innerWidth+1,horizontal:row.scrollWidth>row.clientWidth+1,sameRow:Math.abs(cards[0].top-cards[1].top)<1};
      });
      assert.equal(info.logo,1);assert.equal(info.h1,1);assert.equal(info.overflow,false,JSON.stringify({width,slug,info}));
      assert.equal(info.cover,slug==='cover'?1:0);
      if(slug==='list') assert.equal(info.sameRow,false);
      else assert.equal(info.sameRow,true);
      if(slug==='carousel'||(slug==='auto'&&width<=430)) assert.equal(info.horizontal,true);
      if(slug==='grid'||slug==='list'||(slug==='auto'&&width>=1024)) assert.equal(info.horizontal,false);
      console.log('PASS',width,slug,info);
    };
    for(const w of [320,360,390,430,768,1024,1440]) await inspect(w);
    for(const slug of ['carousel','grid','list','cover','hidden']) await inspect(390,slug);
  }finally{await browser?.close();next.kill();api.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});

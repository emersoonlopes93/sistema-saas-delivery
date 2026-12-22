// Offline fixture test; no real tenants, credentials or prices.
const { chromium } = require('playwright');
const { createServer } = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const path = require('node:path');
const { DEFAULT_ELIGIBLE_REVENUE_RULE } = require('../packages/contracts/dist');
const terms = {
  planCode:'fixture',version:1,model:'revenue_tier_hybrid',currency:'BRL',billingCycle:'monthly',baseFeeCents:0,
  tiers:[{fromCents:0,upToCents:100000,monthlyFeeCents:9900},{fromCents:100000,upToCents:null,monthlyFeeCents:19900}],
  addOns:[],usageRules:[],moduleKeys:['orders','catalog','storefront'],limits:{stores:1},eligibleRevenueRule:{...DEFAULT_ELIGIBLE_REVENUE_RULE,originSemantics:'independent'},trialDays:null,graceDays:null,isPublic:true,effectiveFrom:'2020-01-01T00:00:00Z',
};
(async()=>{
  let mode='plans';
  const fixture=createServer((req,res)=>{
    if(req.url!=='/api/public/commercial/plans'){res.writeHead(404);return res.end();}
    res.writeHead(mode==='error'?503:200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({plans:mode==='plans'?[{name:'Plano de teste',description:'Dados fictícios para homologação',terms}]:[]}));
  });
  fixture.listen(4310,'127.0.0.1');await once(fixture,'listening');
  const child=spawn(process.execPath,['node_modules/next/dist/bin/next','start','-p','4311','-H','127.0.0.1'],{
    cwd:path.resolve(__dirname,'../apps/merchant-web'),env:{...process.env,NEXT_PUBLIC_API_URL:'http://127.0.0.1:4310/api',NEXT_PUBLIC_SUPABASE_URL:'',NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:'',NEXT_PUBLIC_SUPABASE_ANON_KEY:'',PEDEHUB_CANONICAL_DOMAINS_ENABLED:'false'},stdio:'inherit',
  });
  let browser;
  try {
    for(let i=0;i<60;i++){try{if((await fetch('http://127.0.0.1:4311')).ok)break;}catch{}await new Promise(r=>setTimeout(r,500));}
    const html=async()=>{const response=await fetch('http://127.0.0.1:4311');assert.equal(response.status,200);return response.text();};
    assert.match(await html(),/Plano de teste/);
    mode='empty'; assert.match(await html(),/Ainda não há planos públicos disponíveis/);
    mode='error'; assert.match(await html(),/Não foi possível consultar os planos agora/);
    mode='plans';
    console.log('MVP16E: SSR fixture, empty and failure PASS');
    if(process.env.MVP16E_HTTP_ONLY==='true') return;
    browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
    const page=await browser.newPage({viewport:{width:390,height:844}});
    await page.goto('http://127.0.0.1:4311');
    await page.getByRole('heading',{name:'Plano de teste',exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true,'mobile overflow');
    await page.getByRole('button',{name:'Simular plano'}).click();
    await page.getByLabel('Cardápio digital (R$)',{exact:true}).fill('1000,00');
    await page.getByLabel('99Food (R$)',{exact:true}).fill('5000');
    await page.getByRole('button',{name:'Calcular mensalidade'}).click();
    await page.locator('[aria-live=polite]').getByText('R$ 199,00',{exact:true}).waitFor();
    await page.setViewportSize({width:1440,height:900});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true,'desktop overflow');
    if(process.env.MVP16E_SCREENSHOT) await page.screenshot({path:process.env.MVP16E_SCREENSHOT,fullPage:true});
    mode='empty'; await page.reload(); await page.getByText('Ainda não há planos públicos disponíveis.').waitFor();
    mode='error'; await page.reload(); await page.getByText('Não foi possível consultar os planos agora.').waitFor();
    assert.ok(await page.getByRole('link',{name:'Criar conta',exact:true}).count());
    console.log('MVP16E: responsive, fixture, simulation, empty and failure PASS');
  } finally {await browser?.close();child.kill();fixture.close();}
})().catch(e=>{console.error(e);process.exitCode=1});

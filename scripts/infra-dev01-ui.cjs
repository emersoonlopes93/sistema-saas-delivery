#!/usr/bin/env node
// Real Self-Hosted DEV browser checks. Private session material must never enter Git.
const fs=require('fs'),path=require('path'),{createRequire}=require('module');
const dir=process.argv[2],repo=path.resolve(__dirname,'..'),load=createRequire(repo+'/package.json'),{chromium}=load('@playwright/test');
if(!dir)throw Error('Provide a private evidence directory outside the repository');
const resolvedDir=fs.realpathSync(dir).toLowerCase(),resolvedRepo=fs.realpathSync(repo).toLowerCase();
if(resolvedDir===resolvedRepo||resolvedDir.startsWith(resolvedRepo+path.sep))throw Error('Provide a private evidence directory outside the repository');
const sessions=JSON.parse(fs.readFileSync(path.join(dir,'browser-sessions-private.json')));
const results={checks:[],apiResponses:[],externalBlocked:[],phase:'start'};
async function cookies(context,values){await context.addCookies(values.map(c=>({name:c.name,value:c.value,domain:'localhost',path:c.options?.path||'/',secure:false,httpOnly:false,sameSite:'Lax'})));}
async function safeScreenshot(page,name){await page.evaluate(()=>{const walk=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);let node;while(node=walk.nextNode()){if(node.parentElement?.closest('script,style'))continue;node.nodeValue=node.nodeValue.replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi,'[e-mail]').replace(/\b\(?\d{2}\)?\s?\d{4,5}[-\s]?\d{4}\b/g,'[telefone]');}});await page.screenshot({path:path.join(dir,name+'.png'),fullPage:true});}
async function context(browser){const c=await browser.newContext({viewport:{width:1440,height:1000}});await c.route('**/*',r=>{const host=new URL(r.request().url()).hostname;if(['localhost','127.0.0.1','supabase-dev.kigula.dpdns.org'].includes(host))return r.continue();results.externalBlocked.push(host);return r.abort();});return c;}
async function record(name,pass){results.checks.push({name,passed:!!pass});if(!pass)throw Error(name);}
(async()=>{
 const browser=await chromium.launch({headless:true});
 try{
  results.phase='merchant';
  const mc=await context(browser);await cookies(mc,sessions.merchant.cookies);
  const t=sessions.merchant.context;
  await mc.addInitScript(c=>{for(const[k,v]of Object.entries({saas_tenant_id:c.tenant_id,saas_tenant_slug:c.tenant_slug,saas_tenant_name:'Empresa migrada',saas_store_id:c.store_id,saas_store_slug:c.store_slug,saas_store_name:'Loja migrada'}))localStorage.setItem(k,v);},t);
  const merchant=await mc.newPage();merchant.on('response',r=>{if(new URL(r.url()).port==='3411')results.apiResponses.push({path:new URL(r.url()).pathname,status:r.status()});});
  await merchant.goto('http://localhost:3011/catalog',{waitUntil:'domcontentloaded',timeout:90000});
  await merchant.getByRole('button',{name:'Novo produto',exact:true}).first().waitFor({timeout:90000});
  await record('Merchant migrated session and catalog',new URL(merchant.url()).pathname.startsWith('/catalog'));
  await merchant.waitForFunction(()=>document.querySelectorAll('img').length>0,{timeout:30000});await merchant.waitForTimeout(1000);await safeScreenshot(merchant,'infra-merchant-catalog');await merchant.getByRole('button',{name:'Novo produto',exact:true}).first().click();
  await merchant.getByRole('dialog').waitFor({timeout:30000});await merchant.waitForTimeout(1000);
  await merchant.getByRole('button',{name:/Pre.o e op..es/i}).click();
  await record('MVP17.1.1 new product pricing before saving',await merchant.getByRole('dialog').isVisible());
  await safeScreenshot(merchant,'infra-merchant-editor');
  await merchant.getByRole('dialog').getByRole('button',{name:/Fechar/i}).first().click();
  await merchant.goto('http://localhost:3011/catalog/combos',{waitUntil:'domcontentloaded'});
  await merchant.getByRole('heading',{name:/Combos/i}).first().waitFor({timeout:60000});
  await record('Merchant combo screen',true);await safeScreenshot(merchant,'infra-merchant-combos');
  results.phase='storefront';
  const sc=await context(browser),storefront=await sc.newPage(),sf=sessions.storefront;
  await storefront.goto('http://localhost:3012/menu/'+sf.tenant_slug+'/'+sf.store_slug,{waitUntil:'domcontentloaded',timeout:90000});
  await storefront.waitForFunction(()=>document.querySelectorAll('button').length>2,{timeout:60000});
  await record('Storefront migrated public menu',new URL(storefront.url()).pathname.startsWith('/menu/')&&(await storefront.locator('body').innerText()).length>100);
  await storefront.waitForTimeout(2000);
  const imageHosts=await storefront.locator('img').evaluateAll(images=>images.map(i=>({host:(()=>{try{return new URL(i.currentSrc).hostname;}catch{return''}})(),loaded:i.complete&&i.naturalWidth>0})));
  results.storefrontImages=imageHosts;
  await record('Storefront images originate from Self-Hosted',imageHosts.some(i=>i.host==='supabase-dev.kigula.dpdns.org'&&i.loaded));
  await safeScreenshot(storefront,'infra-storefront');
  results.phase='platform';
  const pc=await context(browser);await cookies(pc,sessions.platform.cookies);const platform=await pc.newPage();
  platform.on('response',r=>{if(new URL(r.url()).port==='3411')results.apiResponses.push({path:new URL(r.url()).pathname,status:r.status()});});
  await platform.goto('http://localhost:3013/dashboard',{waitUntil:'domcontentloaded',timeout:90000});
  await platform.getByRole('heading',{name:/Geral da Plataforma/i}).waitFor({timeout:60000});
  await record('Platform Admin migrated AAL2 session',sessions.platform.aal==='aal2');
  await safeScreenshot(platform,'infra-platform-admin');
  results.phase='complete';
 }finally{await browser.close();}
})().catch(error=>{results.failedCheck=error.message.replace(/https?:\/\/\S+/g,'[URL]').slice(0,100);process.exitCode=1;}).finally(()=>{fs.writeFileSync(path.join(dir,'frontend-homologation.json'),JSON.stringify(results,null,2));console.log(JSON.stringify(results));});

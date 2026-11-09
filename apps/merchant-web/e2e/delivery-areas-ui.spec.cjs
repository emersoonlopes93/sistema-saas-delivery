const {test,expect}=require('@playwright/test');
const fs=require('node:fs/promises');

test('03C.4 UI isolada: importação segura, exportação, mapa, faixa e contexto (sem banco/Auth)',async({page})=>{
  const tenant='10000000-0000-4000-8000-000000000001';
  const stores=[{storeId:'20000000-0000-4000-8000-000000000001',storeName:'Unidade UI A',storeSlug:'ui-a'},{storeId:'20000000-0000-4000-8000-000000000002',storeName:'Unidade UI B',storeSlug:'ui-b'}];
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
  // Browser-only shell fixture. All external requests, including Supabase, are blocked.
  // No API server is started; these responses make no claim about auth or DB behavior.
  await page.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(!['localhost','127.0.0.1'].includes(url.hostname))return route.abort('blockedbyclient');
    if(url.pathname==='/api/onboarding/user-tenants')return route.fulfill({json:[{tenantId:tenant,tenantName:'Empresa UI isolada',tenantSlug:'ui-test',tenantStatus:'active',role:'owner',stores}]});
    if(url.pathname==='/api/entitlements')return route.fulfill({json:{activeModules:['catalog']}});
    if(url.pathname==='/api/delivery-areas')return route.fulfill({json:{items:[],total:0,limit:20,offset:0}});
    if(url.pathname==='/api/delivery-areas/mode')return route.fulfill({json:{mode:'LEGACY'}});
    if(url.port==='3001')return route.abort('blockedbyclient');
    return route.continue();
  });
  await page.goto('http://localhost:3000/settings/delivery-areas');
  await expect(page.getByLabel('Nome da área',{exact:true})).toBeVisible();
  const allowed={name:'Raio importado',effect:'allow',shape:{kind:'radius',center:{longitude:0,latitude:0},radiusMeters:1000},feeCents:525,priority:7,active:true};
  const excluded={...allowed,name:'Bloqueio importado',effect:'exclude',feeCents:0,active:true,exclusionConfirmed:true};
  await page.getByLabel('Recuperar arquivo de rascunhos').setInputFiles({name:'drafts.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({format:'03c4-local-drafts-v1',drafts:[allowed,excluded]}))});
  await expect(page.getByRole('button',{name:/Entrega · Raio importado · Ativa proposta/})).toBeVisible();
  await expect(page.getByRole('button',{name:/Bloqueio · Bloqueio importado · Inativa/})).toBeVisible();
  await page.getByRole('button',{name:/Bloqueio · Bloqueio importado/}).click();
  await expect(page.getByLabel('Propor área ativa',{exact:true})).not.toBeChecked();
  await page.getByLabel('Propor área ativa',{exact:true}).check();
  await expect(page.getByLabel('Confirmo que esta região deve bloquear qualquer entrega da unidade.',{exact:true})).not.toBeChecked();
  await page.getByRole('button',{name:'Validar rascunho local',exact:true}).click();
  await expect(page.getByRole('alert').filter({hasText:'Confirme o bloqueio'})).toBeVisible();
  await page.getByLabel('Confirmo que esta região deve bloquear qualquer entrega da unidade.',{exact:true}).check();
  await page.getByRole('button',{name:'Validar rascunho local',exact:true}).click();
  await expect(page.getByRole('button',{name:/Bloqueio · Bloqueio importado · Ativa proposta/})).toBeVisible();
  // A round trip through export/import must revoke confirmation again.
  const downloadPromise=page.waitForEvent('download');await page.getByRole('button',{name:'Exportar rascunhos',exact:true}).click();
  const downloaded=await downloadPromise;const bytes=await fs.readFile(await downloaded.path());
  const exported=JSON.parse(bytes.toString());expect(exported.drafts).toHaveLength(2);expect(exported.drafts[0]).toEqual(allowed);
  page.once('dialog',dialog=>dialog.accept());
  await page.getByLabel('Recuperar arquivo de rascunhos').setInputFiles({name:'roundtrip.json',mimeType:'application/json',buffer:bytes});
  await expect(page.getByRole('button',{name:/Bloqueio · Bloqueio importado · Inativa/})).toBeVisible();
  await page.getByRole('button',{name:/Entrega · Raio importado/}).click();
  await expect(page.getByLabel('Formato',{exact:true})).toHaveValue('radius');
  await page.getByLabel('Raio em metros',{exact:true}).fill('1500');
  await page.getByRole('button',{name:'Validar rascunho local',exact:true}).click();
  await expect(page.getByRole('button',{name:/Entrega · Raio importado · Ativa proposta/})).toBeVisible();
  await page.getByRole('button',{name:'Nova área',exact:true}).click();
  await page.getByLabel('Nome da área',{exact:true}).fill('Faixa UI');
  await page.getByLabel('Formato',{exact:true}).selectOption('distance_band');
  await page.getByLabel('Longitude do centro',{exact:true}).fill('0');await page.getByLabel('Latitude do centro',{exact:true}).fill('0');
  await page.getByLabel('Distância mínima (m)',{exact:true}).fill('500');await page.getByLabel('Distância máxima (m)',{exact:true}).fill('2000');
  await page.getByRole('button',{name:'Validar rascunho local',exact:true}).click();
  await expect(page.getByRole('button',{name:/Faixa UI/})).toBeVisible();
  await expect(page.getByRole('button',{name:'Desenhar área',exact:true})).toBeEnabled();
  await page.getByRole('button',{name:'Desenhar área',exact:true}).click();
  const canvas=page.locator('.maplibregl-canvas');await canvas.scrollIntoViewIfNeeded();const b=await canvas.boundingBox();expect(b).toBeTruthy();
  for(const [x,y] of [[.25,.3],[.65,.3],[.65,.65],[.25,.3]])await page.mouse.click(b.x+b.width*x,b.y+b.height*y);
  await expect(page.getByLabel('Vértices GeoJSON [longitude, latitude]',{exact:true})).not.toHaveValue('');
  await page.getByRole('button',{name:'Navegar pelo mapa',exact:true}).click();
  for(const width of [390,768,1280]){
    await page.setViewportSize({width,height:900});await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    const theme=await page.locator('html').getAttribute('class');await page.getByRole('button',{name:'Alternar tema claro/escuro'}).click();await expect.poll(()=>page.locator('html').getAttribute('class')).not.toBe(theme);
  }
  await expect(page.getByRole('button',{name:'Salvar na unidade',exact:true})).toBeEnabled();await expect(page.getByRole('button',{name:'Testar cobertura',exact:true})).toBeDisabled();
  page.once('dialog',dialog=>dialog.accept());
  await page.getByLabel('Loja ativa',{exact:true}).selectOption(stores[1].storeId);
  await expect(page.getByLabel('Nome da área',{exact:true})).toHaveValue('');await expect(page.getByRole('button',{name:/Raio importado|Bloqueio importado|Faixa UI/})).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('resposta atrasada da loja anterior não substitui a loja atual',async({page})=>{
  const tenant='10000000-0000-4000-8000-000000000001';const a='20000000-0000-4000-8000-000000000001',b='20000000-0000-4000-8000-000000000002';
  const stores=[{storeId:a,storeName:'Unidade A',storeSlug:'a'},{storeId:b,storeName:'Unidade B',storeSlug:'b'}];
  let release;const blocked=new Promise(resolve=>{release=resolve});let observed;const started=new Promise(resolve=>{observed=resolve});let finished;const completed=new Promise(resolve=>{finished=resolve});
  const item={id:'30000000-0000-4000-8000-000000000001',version:1,createdAt:'2026-11-09T00:00:00Z',updatedAt:'2026-11-09T00:00:00Z',area:{name:'Área antiga A',description:null,effect:'allow',shape:{kind:'radius',center:{longitude:0,latitude:0},radiusMeters:1000},feeCents:500,priority:1,active:true}};
  await page.route('**/*',async route=>{const url=new URL(route.request().url());if(!['localhost','127.0.0.1'].includes(url.hostname))return route.abort();
    if(url.pathname==='/api/onboarding/user-tenants')return route.fulfill({json:[{tenantId:tenant,tenantName:'Empresa isolada',tenantSlug:'t',tenantStatus:'active',role:'owner',stores}]});
    if(url.pathname==='/api/entitlements')return route.fulfill({json:{activeModules:['catalog']}});
    if(url.pathname==='/api/delivery-areas/mode')return route.fulfill({json:{mode:'LEGACY'}});
    if(url.pathname==='/api/delivery-areas'){if(route.request().headers()['x-store-id']===a){observed();await blocked;await route.fulfill({json:{items:[item],total:1}}).catch(()=>{});finished();return;}return route.fulfill({json:{items:[],total:0}});}
    if(url.port==='3001')return route.abort();return route.continue();});
  await page.goto('http://localhost:3000/settings/delivery-areas');await started;await page.getByLabel('Loja ativa').selectOption(b);await expect(page.getByText('Nenhuma área salva nesta unidade.')).toBeVisible();release();await completed;
  await expect(page.getByRole('button',{name:/Área antiga A/})).toHaveCount(0);await expect(page.getByLabel('Loja ativa')).toHaveValue(b);
});

test('salvamento atrasado preserva edição, recarga cancelada e nova área segura',async({page})=>{
  const tenant='10000000-0000-4000-8000-000000000001',store='20000000-0000-4000-8000-000000000001',id='30000000-0000-4000-8000-000000000001';
  const excluded={name:'Bloqueio anterior',description:'Anterior',effect:'exclude',shape:{kind:'radius',center:{longitude:0,latitude:0},radiusMeters:7000},feeCents:0,priority:88,active:true};
  let record={id,tenantId:tenant,storeId:store,version:1,createdAt:'2026-11-09T00:00:00Z',updatedAt:'2026-11-09T00:00:00Z',area:excluded};let release;let sent;const waiting=new Promise(r=>sent=r),blocked=new Promise(r=>release=r);let releasePatch,patchSent;const patchWaiting=new Promise(r=>patchSent=r),patchBlocked=new Promise(r=>releasePatch=r);let writes=0;
  await page.route('**/*',async route=>{const u=new URL(route.request().url());if(!['localhost','127.0.0.1'].includes(u.hostname))return route.abort();
    if(u.pathname==='/api/onboarding/user-tenants')return route.fulfill({json:[{tenantId:tenant,tenantName:'Teste isolado',tenantSlug:'test',tenantStatus:'active',role:'owner',stores:[{storeId:store,storeName:'Loja',storeSlug:'loja'}]}]});
    if(u.pathname==='/api/entitlements')return route.fulfill({json:{activeModules:['catalog']}});
    if(u.pathname==='/api/delivery-areas/mode')return route.fulfill({json:{mode:'SHADOW'}});
    if(u.pathname==='/api/delivery-areas/test-point')return route.fulfill({json:{decision:'outside',covered:false}});
    if(u.pathname==='/api/delivery-areas'&&route.request().method()==='GET')return route.fulfill({json:{items:[record],total:1}});
    if(u.pathname===`/api/delivery-areas/${id}`&&route.request().method()==='GET')return route.fulfill({json:record});
    if(u.pathname===`/api/delivery-areas/${id}`&&route.request().method()==='PATCH'){const input=route.request().postDataJSON();expect(input.expectedVersion).toBe(1);expect(input.area.name).toBe('Edição posterior');patchSent();await patchBlocked;const {exclusionConfirmed,...area}=input.area;record={...record,version:2,area};return route.fulfill({json:record});}
    if(u.pathname==='/api/delivery-areas'&&route.request().method()==='POST'){writes++;const input=route.request().postDataJSON();sent();await blocked;const {exclusionConfirmed,...area}=input;record={...record,version:1,area};return route.fulfill({status:201,json:record});}
    if(u.port==='3001')return route.abort();return route.continue();});
  await page.goto('http://localhost:3000/settings/delivery-areas');await page.getByRole('button',{name:/Bloqueio anterior/}).click();
  await page.getByRole('button',{name:'Nova área'}).click();await expect(page.getByLabel('Finalidade')).toHaveValue('allow');await expect(page.getByLabel('Formato')).toHaveValue('radius');await expect(page.getByLabel('Raio em metros')).toHaveValue('1000');await expect(page.getByLabel('Prioridade (maior valor vence)')).toHaveValue('0');await expect(page.getByLabel('Propor área ativa')).not.toBeChecked();
  await page.getByLabel('Nome da área').fill('Primeira versão');await page.getByLabel('Longitude do centro').fill('0');await page.getByLabel('Latitude do centro').fill('0');
  await page.getByRole('button',{name:'Salvar na unidade'}).click();await waiting;await page.getByLabel('Nome da área').fill('Edição posterior');await expect(page.getByRole('button',{name:'Nova área'})).toBeDisabled();release();
  await expect(page.getByText(/alterações posteriores continuam pendentes/)).toBeVisible();await expect(page.getByLabel('Nome da área')).toHaveValue('Edição posterior');expect(writes).toBe(1);
  page.once('dialog',dialog=>dialog.dismiss());await page.getByRole('button',{name:'Recarregar versão salva'}).click();await expect(page.getByLabel('Nome da área')).toHaveValue('Edição posterior');await expect(page.getByText('Versão salva recarregada.')).toHaveCount(0);
  await page.getByRole('button',{name:'Salvar na unidade'}).click();await patchWaiting;await page.getByLabel('Nome da área').fill('Edição após PATCH');releasePatch();await expect(page.getByText(/Versão 2 salva. As alterações posteriores continuam pendentes/)).toBeVisible();await expect(page.getByLabel('Nome da área')).toHaveValue('Edição após PATCH');
  await page.getByRole('button',{name:'Desenhar área'}).click();await page.getByRole('button',{name:'Selecionar ponto no mapa'}).click();await expect(page.getByText('Clique no mapa para selecionar o ponto de teste.')).toBeVisible();
  const canvas=page.locator('.maplibregl-canvas');await canvas.click({position:{x:100,y:100}});await expect(page.getByLabel('Longitude do teste')).not.toHaveValue('');await page.getByRole('button',{name:'Testar cobertura'}).click();await expect(page.getByText('Fora da cobertura')).toBeVisible();await page.getByLabel('Latitude do teste').fill('1');await expect(page.getByText('Fora da cobertura')).toHaveCount(0);
});

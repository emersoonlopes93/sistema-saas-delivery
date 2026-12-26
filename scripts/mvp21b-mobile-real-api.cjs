'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

/** Runs the Mobile UI against the already isolated real Nest/PostgREST fixture. */
module.exports = async function mobileRealApi({ browser, root, port, apiPort, proxyPort, token, attendantToken, secondStoreId, userId, tenantId, storeId, categoryId, productId, variantId, groupId, psql }) {
  const fixtureOrigin = `http://127.0.0.1:${port}`;
  const apiHost = 'api.mobile-fixture.invalid';
  const authHost = 'auth.mobile-fixture.invalid';
  const blockedExternalRequests = [];
  const vite = spawn(process.execPath, [path.join(root, 'apps/merchant-mobile/node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(port), '--strictPort', '--bypass-lock'], {
    cwd: path.join(root, 'apps/merchant-mobile'),
    env: { ...process.env, VITE_MOBILE_BROWSER_TEST: 'true', VITE_SUPABASE_PUBLISHABLE_KEY: 'synthetic-public-key', VITE_API_URL: `https://${apiHost}/api`, VITE_SUPABASE_URL: `https://${authHost}` },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    for (let i=0; i<100; i++) {
      try { if ((await fetch(fixtureOrigin)).ok) break; } catch {}
      if (i === 99) throw new Error('Mobile Vite unavailable');
      await new Promise(r => setTimeout(r, 300));
    }
    const page = await ctx.newPage();
    page.on('pageerror', error => console.error('Mobile fixture page error:', error.message));
    page.on('request', request => { const u = new URL(request.url()); if ([apiHost, authHost].includes(u.hostname)) console.log('Mobile fixture request:', request.method(), u.pathname); });
    page.on('requestfailed', request => console.error('Mobile fixture request failed:', new URL(request.url()).pathname, request.failure()?.errorText));
    page.on('console', message => { if (message.type() === 'error') console.error('Mobile fixture browser:', message.text().slice(0, 400)); });
    await page.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin === fixtureOrigin && url.pathname === '/') {
        const response = await route.fetch();
        const body = (await response.text())
          .replaceAll('https://api2.kigula.dpdns.org', `https://${apiHost}`)
          .replaceAll('https://supabase-dev.kigula.dpdns.org', `https://${authHost}`);
        return route.fulfill({ response, body });
      }
      if (url.hostname === authHost) {
        if (url.pathname.startsWith('/storage/v1/object/')) {
          const response = await fetch(`http://127.0.0.1:${proxyPort}${url.pathname}${url.search}`);
          return route.fulfill({status:response.status,contentType:response.headers.get('content-type') || 'application/octet-stream',body:Buffer.from(await response.arrayBuffer())});
        }
        const user = { id: userId, email: 'owner@e2e.local', aud: 'authenticated', role: 'authenticated' };
        const headers = { 'access-control-allow-origin': fixtureOrigin, 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': req.headers()['access-control-request-headers'] || '*' };
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        return route.fulfill({ headers, json: url.pathname.endsWith('/user') ? user : { access_token: token, refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now()/1000)+3600, user } });
      }
      if (url.hostname === apiHost) {
        const headers = { ...req.headers() }; delete headers.host;
        const method = req.method();
        let response;
        try { response = await fetch(`http://127.0.0.1:${apiPort}${url.pathname}${url.search}`, { method, headers, body: ['GET','HEAD'].includes(method) ? undefined : req.postDataBuffer() }); }
        catch (error) { console.error('Mobile fixture API forwarding failed:', error.message); throw error; }
        let body = Buffer.from(await response.arrayBuffer());
        if ((response.headers.get('content-type') || '').includes('application/json'))
          body = Buffer.from(body.toString('utf8').replaceAll(`http://127.0.0.1:${proxyPort}/storage/v1/object/`, `https://${authHost}/storage/v1/object/`));
        const out = {}; response.headers.forEach((v,k) => { if (!['content-encoding','content-length','transfer-encoding'].includes(k)) out[k]=v; });
        return route.fulfill({ status: response.status, headers: out, body });
      }
      if (url.origin === fixtureOrigin) return route.continue();
      if (['api2.kigula.dpdns.org', 'supabase-dev.kigula.dpdns.org'].includes(url.hostname)) {
        blockedExternalRequests.push(`${url.hostname}${url.pathname}`);
        return route.abort();
      }
      return route.abort();
    });
    await page.goto(fixtureOrigin, {waitUntil:'domcontentloaded'});
    await page.locator('input[type="email"]').fill('owner@e2e.local');
    await page.locator('input[type="password"]').fill('synthetic-password');
    // First login selects an authorized unit automatically. Verify real API scope,
    // then explicitly switch if the fixture's target unit was not first.
    const validatedUnit = (expectedStoreId) => page.waitForResponse(r => {
      const url = new URL(r.url());
      const headers = r.request().headers();
      const selected = headers['x-store-id'];
      return url.hostname === apiHost &&
        r.request().method() === 'GET' &&
        url.pathname === `/api/stores/${selected}` &&
        headers['x-tenant-id'] === tenantId &&
        (expectedStoreId ? selected === expectedStoreId : [storeId, secondStoreId].includes(selected)) &&
        r.ok();
    });
    const initialUnit = validatedUnit();
    await page.getByRole('button', {name:'Entrar',exact:true}).click();
    try {
      const initialResponse = await initialUnit;
      await page.getByRole('heading', {name:'Visão da operação'}).waitFor();
      if (initialResponse.request().headers()['x-store-id'] !== storeId) {
        await page.getByRole('button', {name:'Selecionar unidade',exact:true}).click();
        const targetUnit = validatedUnit(storeId);
        await page.getByRole('button', {name:'Loja Centro',exact:true}).click();
        await targetUnit;
      }
      await page.locator('.unit-pill').getByText('Loja Centro', {exact:true}).waitFor();
    } catch (error) { console.error('Mobile fixture context:', (await page.locator('body').innerText()).slice(0, 1000)); throw error; }
    await page.locator('.bottom-nav a[href="#/catalog"]').click();
    const organizationRead = page.waitForResponse(r => {
      const url = new URL(r.url());
      return url.hostname === apiHost && r.request().method() === 'GET' &&
        url.pathname === '/api/catalog/organization' && url.searchParams.get('section') === 'categories';
    });
    await page.getByRole('button', {name:'Categorias',exact:true}).click();
    const organizationResponse = await organizationRead;
    assert.equal(organizationResponse.status(), 200, 'real API category organization read');
    assert.equal(organizationResponse.request().headers()['x-tenant-id'], tenantId);
    assert.equal(organizationResponse.request().headers()['x-store-id'], storeId);
    const organization = await organizationResponse.json();
    assert.equal(organization.canManage, true, 'owner can edit categories');
    assert.ok(organization.items.some(item => item.id === categoryId && item.name === 'Burgers'), 'organization contains the real fixture category');
    const categoryRow = page.locator(`[data-org-item="${categoryId}"]`);
    await categoryRow.getByText('Burgers', {exact:true}).waitFor();
    await categoryRow.getByRole('button', {name:'Editar',exact:true}).click();
    await page.getByRole('dialog').getByLabel('Nome', {exact:true}).fill('Burgers Mobile');
    const write = page.waitForResponse(r => r.url().includes(`/catalog/categories/${categoryId}`) && r.request().method() === 'PUT');
    await page.getByRole('dialog').getByRole('button', {name:'Salvar',exact:true}).click();
    const response = await write;
    assert.equal(response.status(), 200, `real API category update HTTP ${response.status()}`);
    assert.equal(response.request().headers()['x-tenant-id'], tenantId);
    assert.equal(response.request().headers()['x-store-id'], storeId);
    assert.equal(psql(`SELECT name FROM public.catalog_categories WHERE tenant_id='${tenantId}' AND id='${categoryId}'`), 'Burgers Mobile');
    psql(`UPDATE public.catalog_categories SET name='Burgers' WHERE tenant_id='${tenantId}' AND id='${categoryId}'`);
    const categoryPayload = JSON.parse(response.request().postData());
    const categoryHeaders = { 'content-type':'application/json', authorization:`Bearer ${token}`, 'x-tenant-id':tenantId, 'x-store-id':storeId };
    for (const [field,value] of [['x-tenant-id','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'], ['x-store-id','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']]) {
      const denied = await fetch(`http://127.0.0.1:${apiPort}/api/catalog/categories/${categoryId}`, {method:'PUT', headers:{...categoryHeaders,[field]:value}, body:JSON.stringify(categoryPayload)});
      assert.ok([403,404].includes(denied.status), `invalid ${field} must be denied, got ${denied.status}`);
    }
    const invalid = await fetch(`http://127.0.0.1:${apiPort}/api/catalog/categories/${categoryId}`, {method:'PUT',headers:categoryHeaders,body:JSON.stringify({...categoryPayload,unexpectedField:true})});
    assert.equal(invalid.status,400,'strict category contract rejects extra fields');
    const attendantHeaders = {...categoryHeaders,authorization:`Bearer ${attendantToken}`};
    const attendantRead = await fetch(`http://127.0.0.1:${apiPort}/api/catalog/categories/overview`, {headers:attendantHeaders});
    assert.equal(attendantRead.status,200,'assigned attendant can view catalog');
    const attendantWrite = await fetch(`http://127.0.0.1:${apiPort}/api/catalog/categories/${categoryId}`, {method:'PUT',headers:attendantHeaders,body:JSON.stringify(categoryPayload)});
    assert.equal(attendantWrite.status,403,'attendant cannot edit catalog categories');
    const otherStoreRead = await fetch(`http://127.0.0.1:${apiPort}/api/catalog/categories/overview`, {headers:{...attendantHeaders,'x-store-id':secondStoreId}});
    assert.equal(otherStoreRead.status,403,'attendant cannot view a store without membership');
    psql(`UPDATE public.subscriptions SET status='suspended' WHERE tenant_id='${tenantId}' AND status='active'`);
    try {
      const noEntitlement = await fetch(`http://127.0.0.1:${apiPort}/api/catalog/categories/overview`, {headers:categoryHeaders});
      assert.equal(noEntitlement.status,403,'suspended subscription cannot use catalog');
    } finally {
      psql(`UPDATE public.subscriptions SET status='active' WHERE tenant_id='${tenantId}' AND status='suspended'`);
    }
    assert.equal(psql(`SELECT name FROM public.catalog_categories WHERE tenant_id='${tenantId}' AND id='${categoryId}'`), 'Burgers');
    await page.evaluate(() => { window.location.hash = '/catalog/products/new'; });
    await page.getByLabel('Nome do produto').fill('Produto Mobile Sintetico');
    await page.getByLabel('Categoria').selectOption(categoryId);
    const createProduct = page.waitForResponse(r => r.url().endsWith('/catalog/products') && r.request().method() === 'POST');
    await page.getByRole('button', {name:'Criar rascunho'}).click();
    const createdResponse = await createProduct;
    assert.equal(createdResponse.status(), 201);
    const createdProduct = await createdResponse.json();
    const newId = createdProduct.id;
    await page.waitForURL(new RegExp(`/catalog/products/${newId}$`));
    const imageSection = page.locator('section', {hasText:'Foto do produto'});
    const { PNG } = require('../apps/merchant-mobile/node_modules/pngjs');
    const picture = new PNG({width:320,height:320});
    picture.data.fill(180);
    await imageSection.locator('input[type=file]').first().setInputFiles({name:'produto.png',mimeType:'image/png',buffer:PNG.sync.write(picture)});
    const imageUpload = page.waitForResponse(r => r.url().endsWith(`/catalog/products/${newId}/image`) && r.request().method() === 'POST');
    await imageSection.getByRole('button', {name:'Salvar imagem'}).click();
    assert.ok((await imageUpload).ok(), 'synthetic product image upload');
    await imageSection.getByRole('button', {name:'Remover'}).waitFor();
    await page.waitForFunction((host) => [...document.querySelectorAll('.image-upload-preview')].some(img => img instanceof HTMLImageElement && img.naturalWidth > 0 && img.src.startsWith(`https://${host}/`)), authHost);
    const imageDelete = page.waitForResponse(r => r.url().endsWith(`/catalog/products/${newId}/image`) && r.request().method() === 'DELETE');
    await imageSection.getByRole('button', {name:'Remover'}).click();
    assert.ok((await imageDelete).ok(), 'synthetic product image removal');
    await page.getByRole('button', {name:'Variação',exact:true}).click();
    const newVariation = page.getByRole('dialog', {name:'Nova variação'});
    await newVariation.getByLabel('Nome da variação').fill('Padrao Mobile');
    await newVariation.getByLabel('Preço base (R$)').fill('25,00');
    const createVariation = page.waitForResponse(r => r.url().includes(`/catalog/products/${newId}/variants`) && r.request().method() === 'POST');
    await newVariation.getByRole('button', {name:'Salvar',exact:true}).click();
    assert.equal((await createVariation).status(), 201);
    await page.getByText('Variação salva.', {exact:true}).waitFor();
    assert.equal(psql(`SELECT count(*) FROM public.catalog_variants WHERE tenant_id='${tenantId}' AND product_id='${newId}'`), '1');
    const newVariants = page.locator('section', {hasText:'Variações e disponibilidade na unidade'});
    await newVariants.getByRole('button', {name:'Disponibilidade / Preço loja'}).first().click();
    const newAvailability = page.getByRole('dialog', {name:/Unidade:/});
    await newAvailability.getByLabel('Disponível nesta loja').check();
    const newAvailabilityWrite = page.waitForResponse(r => r.url().includes(`/catalog/products/${newId}/variants/`) && r.url().endsWith('/availability') && r.request().method() === 'PUT');
    await newAvailability.getByRole('button', {name:'Salvar na unidade'}).click();
    assert.equal((await newAvailabilityWrite).status(), 200);
    const publish = page.getByRole('button', {name:'Publicar produto'});
    await publish.waitFor({state:'visible'});
    const publication = page.waitForResponse(r => r.url().endsWith(`/catalog/products/${newId}/publish`) && r.request().method() === 'POST');
    await publish.click();
    assert.equal((await publication).status(), 201);
    assert.equal(psql(`SELECT status FROM public.catalog_products WHERE tenant_id='${tenantId}' AND id='${newId}'`), 'active');
    await page.evaluate(() => { window.location.hash = '/catalog/combos/new'; });
    await page.getByLabel('Nome do combo').fill('Combo Mobile Sintetico');
    await page.getByLabel('Categoria').selectOption(categoryId);
    await page.getByRole('tab', {name:'2. Itens'}).click();
    await page.getByRole('button', {name:'Adicionar item ao grupo'}).click();
    try { await page.locator('label.field').filter({has:page.locator('span:text-is("Produto")')}).locator('select').selectOption(productId); }
    catch (error) { console.error('Combo fixture view:', (await page.locator('main').innerText()).slice(0, 1800)); throw error; }
    await page.locator('label.field').filter({has:page.locator('span:text-is("Variação")')}).locator('select').selectOption(variantId);
    await page.getByRole('tab', {name:'3. Preço e unidade'}).click();
    await page.getByLabel('Preço base global (R$)').fill('30,00');
    await page.getByRole('tab', {name:'4. Publicação'}).click();
    const comboPublication = page.waitForResponse(r => /\/catalog\/combos\/[^/]+\/publish$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST');
    await page.getByRole('button', {name:'Publicar combo'}).click();
    assert.equal((await comboPublication).status(), 201);
    await page.getByText('Combo publicado com sucesso.', {exact:true}).waitFor();
    await page.waitForURL(/\/catalog\/combos\/[0-9a-f-]+$/);
    assert.equal(psql(`SELECT count(*) FROM public.catalog_products p JOIN public.catalog_combo_definitions d ON d.tenant_id=p.tenant_id AND d.product_id=p.id WHERE p.tenant_id='${tenantId}' AND p.name='Combo Mobile Sintetico' AND d.status='published'`), '1');
    await page.getByRole('tab', {name:'1. Informações'}).click();
    await page.waitForFunction(() => [...document.querySelectorAll('input')].some(input => input.value === 'Combo Mobile Sintetico'));
    await page.getByLabel('Nome do combo').fill('Combo Mobile Editado');
    await page.getByRole('tab', {name:'4. Publicação'}).click();
    const comboUpdate = page.waitForResponse(r => /\/catalog\/combos\/[^/]+\/definition$/.test(new URL(r.url()).pathname) && r.request().method() === 'PUT').catch(async error => { console.error('Combo edit view:', (await page.locator('main').innerText()).slice(0, 2500)); throw error; });
    await page.getByRole('button', {name:'Publicar combo'}).click();
    assert.equal((await comboUpdate).status(), 200);
    await page.getByText('Combo publicado com sucesso.', {exact:true}).waitFor();
    assert.equal(psql(`SELECT count(*) FROM public.catalog_products WHERE tenant_id='${tenantId}' AND name='Combo Mobile Editado'`), '1');
    await page.evaluate(() => { window.location.hash = '/catalog/pizzas/new'; });
    await page.getByLabel('Nome da pizza').fill('Pizza Mobile Sintetica');
    await page.getByLabel('Categoria').selectOption(categoryId);
    await page.getByRole('tab', {name:'2. Tamanhos e sabores'}).click();
    await page.getByRole('button', {name:'+ Grande (35cm)'}).click();
    await page.getByRole('button', {name:'Novo sabor',exact:true}).click();
    const quickFlavor = page.getByRole('dialog', {name:'Novo sabor rápido'});
    await quickFlavor.getByLabel('Nome do sabor').fill('Sabor Mobile Sintetico');
    const flavorWrite = page.waitForResponse(r => /\/catalog\/pizzas\/flavors\/[^/]+$/.test(new URL(r.url()).pathname) && r.request().method() === 'PUT');
    await quickFlavor.getByRole('button', {name:'Criar sabor'}).click();
    assert.equal((await flavorWrite).status(), 200);
    await page.locator('.adv-matrix-mobile').getByLabel('Sabor Mobile Sintetico').check();
    await page.getByLabel('Preço em Grande (R$)').fill('40,00');
    await page.getByRole('tab', {name:'4. Unidade e publicação'}).click();
    const pizzaPublication = page.waitForResponse(r => /\/catalog\/pizzas\/[^/]+\/publish$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST');
    await page.getByRole('button', {name:'Publicar pizza'}).click();
    assert.equal((await pizzaPublication).status(), 201);
    await page.getByText('Pizza publicada com sucesso.', {exact:true}).waitFor();
    assert.equal(psql(`SELECT count(*) FROM public.catalog_products p JOIN public.catalog_pizza_definitions d ON d.tenant_id=p.tenant_id AND d.product_id=p.id WHERE p.tenant_id='${tenantId}' AND p.name='Pizza Mobile Sintetica' AND d.status='published'`), '1');
    await page.waitForURL(/\/catalog\/pizzas\/[0-9a-f-]+$/);
    await page.getByRole('tab', {name:'1. Informações'}).click();
    await page.waitForFunction(() => [...document.querySelectorAll('input')].some(input => input.value === 'Pizza Mobile Sintetica'));
    await page.getByLabel('Nome da pizza').fill('Pizza Mobile Editada');
    await page.getByRole('tab', {name:'4. Unidade e publicação'}).click();
    const pizzaUpdate = page.waitForResponse(r => /\/catalog\/pizzas\/[^/]+\/publish$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST').catch(async error => { console.error('Pizza edit view:', (await page.locator('main').innerText()).slice(0, 2500)); throw error; });
    await page.getByRole('button', {name:'Publicar pizza'}).click();
    assert.equal((await pizzaUpdate).status(), 201);
    await page.getByText('Pizza publicada com sucesso.', {exact:true}).waitFor();
    assert.equal(psql(`SELECT count(*) FROM public.catalog_products WHERE tenant_id='${tenantId}' AND name='Pizza Mobile Editada'`), '1');
    await page.evaluate((id) => { window.location.hash = `/catalog/products/${id}`; }, productId);
    const variants = page.locator('section', {hasText:'Variações e disponibilidade na unidade'});
    await variants.getByRole('button', {name:'Editar',exact:true}).first().click();
    const variation = page.getByRole('dialog', {name:'Editar variação'});
    await variation.getByLabel('Nome da variação').fill('Padrao Mobile');
    const variantWrite = page.waitForResponse(r => r.url().includes(`/catalog/variants/${variantId}`) && r.request().method() === 'PUT');
    await variation.getByRole('button', {name:'Salvar',exact:true}).click();
    assert.equal((await variantWrite).status(), 200);
    assert.equal(psql(`SELECT name FROM public.catalog_variants WHERE tenant_id='${tenantId}' AND id='${variantId}'`), 'Padrao Mobile');
    psql(`UPDATE public.catalog_variants SET name='Padrao' WHERE tenant_id='${tenantId}' AND id='${variantId}'`);
    await variants.getByRole('button', {name:'Disponibilidade / Preço loja'}).first().click();
    const availability = page.getByRole('dialog', {name:/Unidade:/});
    await availability.getByLabel('Disponível nesta loja').uncheck();
    const availabilityWrite = page.waitForResponse(r => r.url().includes(`/variants/${variantId}/availability`) && r.request().method() === 'PUT');
    await availability.getByRole('button', {name:'Salvar na unidade'}).click();
    assert.equal((await availabilityWrite).status(), 200);
    assert.equal(psql(`SELECT available FROM public.catalog_store_variants WHERE tenant_id='${tenantId}' AND store_id='${storeId}' AND variant_id='${variantId}'`), 'f');
    psql(`UPDATE public.catalog_store_variants SET available=true WHERE tenant_id='${tenantId}' AND store_id='${storeId}' AND variant_id='${variantId}'`);
    await page.evaluate(() => { window.location.hash = '/catalog/modifiers'; });
    await page.locator('.section-card', {hasText:'Adicionais'}).getByRole('button', {name:'Editar grupo'}).click();
    const group = page.getByRole('dialog', {name:'Editar grupo'});
    await group.getByLabel('Nome do grupo').fill('Adicionais Mobile');
    const groupWrite = page.waitForResponse(r => r.url().includes(`/catalog/modifier-groups/${groupId}`) && r.request().method() === 'PUT');
    await group.getByRole('button', {name:/^Salvar/}).click();
    assert.equal((await groupWrite).status(), 200);
    assert.equal(psql(`SELECT name FROM public.catalog_modifier_groups WHERE tenant_id='${tenantId}' AND id='${groupId}'`), 'Adicionais Mobile');
    psql(`UPDATE public.catalog_modifier_groups SET name='Adicionais' WHERE tenant_id='${tenantId}' AND id='${groupId}'`);
    const square = (x,y,d) => [[x,y],[x+d,y],[x+d,y+d],[x,y+d],[x,y]];
    const shapes = [
      {kind:'multipolygon',geometry:{type:'MultiPolygon',coordinates:[[square(-46.60,-23.50,.01)],[square(-46.57,-23.50,.01)]]}},
      {kind:'polygon',geometry:{type:'Polygon',coordinates:[square(-46.54,-23.50,.01),square(-46.538,-23.498,.003)]}},
    ];
    const areaHeaders = {'content-type':'application/json', authorization:`Bearer ${token}`, 'x-tenant-id':tenantId, 'x-store-id':storeId};
    const areas = [];
    for (const [index,shape] of shapes.entries()) {
      const res = await fetch(`http://127.0.0.1:${apiPort}/api/delivery-areas`, {method:'POST',headers:{...areaHeaders,'idempotency-key':require('node:crypto').randomUUID()},body:JSON.stringify({name:`Area Mobile ${index}`,description:null,effect:'allow',shape,feeCents:500,priority:10,active:true})});
      assert.equal(res.status, 201, `area fixture HTTP ${res.status}`); areas.push(await res.json());
    }
    await page.evaluate(() => { window.location.hash = '/settings/delivery-areas'; });
    for (const [index,area] of areas.entries()) {
      await page.getByRole('button', {name:new RegExp(`Area Mobile ${index}`)}).click();
      const areaDialog = page.getByRole('dialog', {name:/Editar área/});
      await areaDialog.getByText(/Geometria complexa preservada/).waitFor();
      if (index === 0) await areaDialog.getByLabel('Nome da área').fill('Area Mobile Alterada');
      else await areaDialog.getByLabel('Taxa de entrega (R$)').fill('6,00');
      const areaWrite = page.waitForResponse(r => r.url().endsWith(`/delivery-areas/${area.id}`) && r.request().method() === 'PATCH');
      await areaDialog.getByRole('button', {name:/Salvar/}).click();
      assert.equal((await areaWrite).status(), 200);
      const reread = await fetch(`http://127.0.0.1:${apiPort}/api/delivery-areas/${area.id}`, {headers:areaHeaders});
      assert.equal(reread.status,200); assert.deepEqual((await reread.json()).area.shape, shapes[index]);
    }
    await page.locator('.bottom-nav a[href="#/more"]').click();
    await page.getByText('Configurações da loja', {exact:true}).click();
    await page.getByText('Dados da unidade', {exact:true}).click();
    await page.getByLabel('Pedido mínimo em reais (zero desativa)').fill('40');
    await page.getByLabel('Tempo padrão de preparo (minutos)').fill('45');
    const settingWrite = page.waitForResponse(r => r.url().includes(`/stores/${storeId}`) && r.request().method() === 'PATCH');
    await page.getByRole('button', {name:'Salvar unidade'}).click();
    const settingResponse = await settingWrite;
    assert.equal(settingResponse.status(), 200, `real API store update HTTP ${settingResponse.status()}`);
    const checkout = await fetch(`http://127.0.0.1:${apiPort}/api/public/menu/e2e-grill/centro/checkout`);
    assert.equal(checkout.status, 200);
    const config = await checkout.json();
    assert.equal(config.minOrderCents, 4000);
    assert.equal(config.defaultPrepTimeMinutes, 45);
    assert.equal(psql(`SELECT settings->>'minOrderAmount' FROM public.stores WHERE tenant_id='${tenantId}' AND id='${storeId}'`), '40');
    const rejected = await fetch(`http://127.0.0.1:${apiPort}/api/public/menu/e2e-grill/centro/orders`, {
      method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify({
        idempotencyKey: require('node:crypto').randomUUID(), expectedSubtotalCents:2500,
        customer:{name:'Cliente teste',phone:'11999999999'}, fulfillmentType:'pickup', paymentMethod:'cash',
        items:[{productId,variantId,quantity:1,selections:[]}],
      }),
    });
    assert.equal(rejected.status, 400, `minimum should reject checkout: HTTP ${rejected.status}`);
    assert.match(JSON.stringify(await rejected.json()), /mínimo/i);
    // Exercise the real order RPC and its idempotency lock with every trigger enabled.
    psql(`UPDATE public.stores SET settings=jsonb_set(settings,'{minOrderAmount}','20'::jsonb) WHERE tenant_id='${tenantId}' AND id='${storeId}'`);
    const idempotencyKey = require('node:crypto').randomUUID();
    const order = {
      idempotencyKey, expectedSubtotalCents:2500,
      customer:{name:'Cliente concorrente sintetico',phone:'11999999999'}, fulfillmentType:'pickup', paymentMethod:'cash',
      items:[{productId,variantId,quantity:1,selections:[]}],
    };
    const submit = () => fetch(`http://127.0.0.1:${apiPort}/api/public/menu/e2e-grill/centro/orders`, {
      method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(order),
    });
    const concurrent = await Promise.all([submit(), submit()]);
    assert.ok(concurrent.every(r => r.ok), `idempotent orders: ${concurrent.map(r => r.status).join(', ')}`);
    const results = await Promise.all(concurrent.map(r => r.json()));
    assert.equal(typeof results[0].id, 'string', 'the order response includes its identifier');
    assert.equal(results[0].id, results[1].id, 'concurrent replay returns the same order');
    assert.equal(psql(`SELECT count(*) FROM public.orders WHERE tenant_id='${tenantId}' AND store_id='${storeId}' AND idempotency_key='${idempotencyKey}'`), '1');
    const couponId = require('node:crypto').randomUUID();
    psql(`INSERT INTO public.coupons(id,tenant_id,store_id,code,name,discount_type,discount_value) VALUES('${couponId}','${tenantId}','${storeId}','MINUS6','Cupom sintetico','fixed',600)`);
    const couponKey = require('node:crypto').randomUUID();
    const couponOrder = await fetch(`http://127.0.0.1:${apiPort}/api/public/menu/e2e-grill/centro/orders`, {
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...order,idempotencyKey:couponKey,couponCode:'MINUS6'}),
    });
    assert.equal(couponOrder.status,400,'commercial discount below minimum must be rejected');
    assert.match(JSON.stringify(await couponOrder.json()),/mínimo/i);
    assert.equal(psql(`SELECT count(*) FROM public.orders WHERE tenant_id='${tenantId}' AND idempotency_key='${couponKey}'`),'0');
    assert.equal(psql(`SELECT count(*) FROM public.coupon_redemptions WHERE tenant_id='${tenantId}' AND coupon_id='${couponId}'`),'0');
    const makeId = () => require('node:crypto').randomUUID();
    const consumerUser = makeId(), consumer = makeId(), customer = makeId(), reward = makeId(), zone = makeId();
    psql(`
      INSERT INTO auth.users(id,email) VALUES('${consumerUser}','consumer-synthetic@example.invalid');
      INSERT INTO public.consumer_accounts(id,auth_user_id,full_name,email,phone,email_verified,status) VALUES('${consumer}','${consumerUser}','Consumer synthetic','consumer-synthetic@example.invalid','11988887777',true,'active');
      INSERT INTO public.customers(id,tenant_id,consumer_account_id,name,phone) VALUES('${customer}','${tenantId}','${consumer}','Consumer synthetic','11988887777');
      INSERT INTO public.cashback_settings(tenant_id,store_id,enabled,percent_bps) VALUES('${tenantId}','${storeId}',true,0) ON CONFLICT(tenant_id,store_id) DO UPDATE SET enabled=true;
      INSERT INTO public.cashback_transactions(tenant_id,store_id,customer_id,type,amount_cents,remaining_cents,idempotency_key) VALUES('${tenantId}','${storeId}','${customer}','earn',1500,1500,'synthetic-credit');
      INSERT INTO public.loyalty_points_settings(tenant_id,store_id,enabled,min_points_to_redeem) VALUES('${tenantId}','${storeId}',true,50) ON CONFLICT(tenant_id,store_id) DO UPDATE SET enabled=true,min_points_to_redeem=50;
      INSERT INTO public.loyalty_rewards(id,tenant_id,store_id,name,points_cost,discount_cents) VALUES('${reward}','${tenantId}','${storeId}','Recompensa sintetica',50,1000);
      INSERT INTO public.loyalty_points_transactions(tenant_id,store_id,customer_id,type,points,remaining_points,idempotency_key) VALUES('${tenantId}','${storeId}','${customer}','earn',100,100,'synthetic-points');
      UPDATE public.store_order_settings SET delivery_enabled=true WHERE tenant_id='${tenantId}' AND store_id='${storeId}';
      INSERT INTO public.delivery_zones(id,tenant_id,store_id,name,fee_cents) VALUES('${zone}','${tenantId}','${storeId}','Regiao sintetica',1000);
    `);
    const rpcPayload = {customerName:'Consumer synthetic',customerPhone:'11988887777',consumerAccountId:consumer,fulfillmentType:'pickup',paymentMethod:'cash',items:[{productId,productName:'Burger Classico',variantId,variantName:'Padrao',quantity:1,unitPriceCents:2500,extrasCents:0,totalCents:2500,modifiers:[]}]};
    const callRpc = payload => JSON.parse(psql(`SELECT public.create_public_order('${tenantId}','${storeId}','${makeId()}','${require('node:crypto').randomBytes(32).toString('hex')}','${JSON.stringify(payload)}'::jsonb)`));
    const cashback = callRpc({...rpcPayload,cashbackRedeemedCents:1000});
    assert.equal(cashback.cashbackRedeemedCents,1000,'cashback is payment credit and must not reduce the minimum base');
    assert.equal(cashback.totalCents,1500);
    const points = callRpc({...rpcPayload,pointsRewardId:reward});
    assert.equal(points.pointsRedeemed,50,'points credit must not reduce the minimum base');
    assert.equal(points.totalCents,1500);
    const deliveryPayload = {...rpcPayload,fulfillmentType:'delivery',deliveryAddress:{street:'Rua sintetica',number:'1'},deliveryZoneId:zone,expectedDeliveryFeeCents:1000};
    psql(`UPDATE public.stores SET settings=jsonb_set(settings,'{minOrderAmount}','30'::jsonb) WHERE tenant_id='${tenantId}' AND id='${storeId}'`);
    psql(`DO $body$ BEGIN BEGIN PERFORM public.create_public_order('${tenantId}','${storeId}','${makeId()}','${require('node:crypto').randomBytes(32).toString('hex')}','${JSON.stringify(deliveryPayload)}'::jsonb); RAISE EXCEPTION 'test_delivery_fee_incorrectly_counted'; EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'store_minimum_order_not_met' THEN RAISE; END IF; END; END $body$`);
    const posPayload = {...rpcPayload, consumerAccountId:undefined, confirmPayment:false};
    const pos = JSON.parse(psql(`SELECT public.create_pos_order('${tenantId}','${storeId}','${userId}','${makeId()}','${require('node:crypto').randomBytes(32).toString('hex')}','${JSON.stringify(posPayload)}'::jsonb)`));
    assert.equal(pos.totalCents,2500,'storefront minimum must not block POS');
    for (const [index, source] of ['ifood','99food'].entries()) {
      const externalId = makeId();
      psql(`INSERT INTO public.orders(tenant_id,store_id,customer_id,order_number,idempotency_key,request_hash,source,fulfillment_type,customer_name,customer_phone,subtotal_cents,discount_cents,total_cents,payment_method) VALUES('${tenantId}','${storeId}','${customer}',${900001+index},'${externalId}',repeat('a',64),'${source}','pickup','Cliente sintetico','11988887777',100,0,100,'cash')`);
      assert.equal(psql(`SELECT source FROM public.orders WHERE tenant_id='${tenantId}' AND idempotency_key='${externalId}'`),source);
    }
    psql(`UPDATE public.stores SET settings=jsonb_set(settings,'{minOrderAmount}','20'::jsonb) WHERE tenant_id='${tenantId}' AND id='${storeId}'`);
    const delivery = callRpc(deliveryPayload);
    assert.equal(delivery.deliveryFeeCents,1000);
    assert.equal(delivery.totalCents,3500);
    psql(`UPDATE public.stores SET settings=settings-'minOrderAmount'-'defaultPrepTimeMinutes' WHERE tenant_id='${tenantId}' AND id='${storeId}'`);
    await page.evaluate(() => { window.location.hash = '/settings/branding'; });
    const logoSection = page.locator('section', {hasText:'Logo da loja'});
    await logoSection.locator('input[type=file]').first().setInputFiles({name:'logo.png',mimeType:'image/png',buffer:PNG.sync.write(picture)});
    const logoUpload = page.waitForResponse(r => r.url().endsWith(`/stores/${storeId}/branding/assets/logo`) && r.request().method() === 'POST');
    await logoSection.getByRole('button', {name:'Salvar imagem'}).click();
    assert.ok((await logoUpload).ok(), 'synthetic branding upload');
    await logoSection.getByRole('button', {name:'Remover'}).waitFor();
    await page.waitForFunction((host) => [...document.querySelectorAll('.image-upload-preview')].some(img => img instanceof HTMLImageElement && img.naturalWidth > 0 && img.src.startsWith(`https://${host}/`)), authHost);
    const logoDelete = page.waitForResponse(r => r.url().endsWith(`/stores/${storeId}/branding/assets/logo`) && r.request().method() === 'DELETE');
    await logoSection.getByRole('button', {name:'Remover'}).click();
    assert.ok((await logoDelete).ok(), 'synthetic branding removal');
    console.log('MVP21B_MOBILE_REAL_API_PASS category_product_images_combo_pizza_areas_variant_availability_modifier_settings_checkout_branding_rbac_entitlements_coupon_credit_delivery_replay_pos_marketplace');
    assert.deepEqual(blockedExternalRequests, [], 'Mobile fixture must not access official API or Supabase hosts');
  } finally {
    await ctx.close();
    vite.kill();
  }
};

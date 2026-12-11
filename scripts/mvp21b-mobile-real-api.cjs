'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

/** Runs the Mobile UI against the already isolated real Nest/PostgREST fixture. */
module.exports = async function mobileRealApi({ browser, root, port, apiPort, token, userId, tenantId, storeId, categoryId, productId, variantId, groupId, psql }) {
  const vite = spawn(process.execPath, [path.join(root, 'apps/merchant-mobile/node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(port), '--strictPort', '--bypass-lock'], {
    cwd: path.join(root, 'apps/merchant-mobile'),
    env: { ...process.env, VITE_MOBILE_BROWSER_TEST: 'true', VITE_SUPABASE_PUBLISHABLE_KEY: 'synthetic-public-key', VITE_API_URL: 'https://api2.kigula.dpdns.org/api', VITE_SUPABASE_URL: 'https://supabase-dev.kigula.dpdns.org' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const origin = `http://127.0.0.1:${port}`;
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    for (let i=0; i<100; i++) {
      try { if ((await fetch(origin)).ok) break; } catch {}
      if (i === 99) throw new Error('Mobile Vite unavailable');
      await new Promise(r => setTimeout(r, 300));
    }
    const page = await ctx.newPage();
    page.on('pageerror', error => console.error('Mobile fixture page error:', error.message));
    page.on('request', request => { const u = new URL(request.url()); if (['api2.kigula.dpdns.org','supabase-dev.kigula.dpdns.org'].includes(u.hostname)) console.log('Mobile fixture request:', request.method(), u.pathname); });
    page.on('requestfailed', request => console.error('Mobile fixture request failed:', new URL(request.url()).pathname, request.failure()?.errorText));
    page.on('console', message => { if (message.type() === 'error') console.error('Mobile fixture browser:', message.text().slice(0, 400)); });
    await page.route('**/*', async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin === origin) return route.continue();
      if (url.hostname === 'supabase-dev.kigula.dpdns.org') {
        const user = { id: userId, email: 'owner@e2e.local', aud: 'authenticated', role: 'authenticated' };
        const headers = { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': req.headers()['access-control-request-headers'] || '*' };
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        return route.fulfill({ headers, json: url.pathname.endsWith('/user') ? user : { access_token: token, refresh_token: 'synthetic-refresh', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now()/1000)+3600, user } });
      }
      if (url.hostname === 'api2.kigula.dpdns.org') {
        const headers = { ...req.headers() }; delete headers.host;
        const method = req.method();
        let response;
        try { response = await fetch(`http://127.0.0.1:${apiPort}${url.pathname}${url.search}`, { method, headers, body: ['GET','HEAD'].includes(method) ? undefined : req.postDataBuffer() }); }
        catch (error) { console.error('Mobile fixture API forwarding failed:', error.message); throw error; }
        const body = Buffer.from(await response.arrayBuffer());
        const out = {}; response.headers.forEach((v,k) => { if (!['content-encoding','transfer-encoding'].includes(k)) out[k]=v; });
        return route.fulfill({ status: response.status, headers: out, body });
      }
      return route.abort();
    });
    await page.goto(origin, {waitUntil:'domcontentloaded'});
    await page.locator('input[type="email"]').fill('owner@e2e.local');
    await page.locator('input[type="password"]').fill('synthetic-password');
    await page.getByRole('button', {name:'Entrar na minha conta'}).click();
    try { await page.getByRole('button', {name:'Loja Centro'}).click(); }
    catch (error) { console.error('Mobile fixture context:', (await page.locator('body').innerText()).slice(0, 1000)); throw error; }
    await page.locator('.bottom-nav a[href="#/catalog"]').click();
    await page.getByRole('button', {name:'Categorias',exact:true}).click();
    await page.locator('.section-card', {hasText:'Burgers'}).getByRole('button', {name:'Editar',exact:true}).click();
    await page.getByRole('dialog').getByLabel('Nome', {exact:true}).fill('Burgers Mobile');
    const write = page.waitForResponse(r => r.url().includes(`/catalog/categories/${categoryId}`) && r.request().method() === 'PUT');
    await page.getByRole('dialog').getByRole('button', {name:'Salvar',exact:true}).click();
    const response = await write;
    assert.equal(response.status(), 200, `real API category update HTTP ${response.status()}`);
    assert.equal(psql(`SELECT name FROM public.catalog_categories WHERE tenant_id='${tenantId}' AND id='${categoryId}'`), 'Burgers Mobile');
    psql(`UPDATE public.catalog_categories SET name='Burgers' WHERE tenant_id='${tenantId}' AND id='${categoryId}'`);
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
    await group.getByRole('button', {name:'Salvar',exact:true}).click();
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
    psql(`UPDATE public.stores SET settings=settings-'minOrderAmount'-'defaultPrepTimeMinutes' WHERE tenant_id='${tenantId}' AND id='${storeId}'`);
    await page.evaluate(() => { window.location.hash = '/settings/branding'; });
    const logoSection = page.locator('section', {hasText:'Logo da loja'});
    await logoSection.locator('input[type=file]').first().setInputFiles({name:'logo.png',mimeType:'image/png',buffer:PNG.sync.write(picture)});
    const logoUpload = page.waitForResponse(r => r.url().endsWith(`/stores/${storeId}/branding/assets/logo`) && r.request().method() === 'POST');
    await logoSection.getByRole('button', {name:'Salvar imagem'}).click();
    assert.ok((await logoUpload).ok(), 'synthetic branding upload');
    await logoSection.getByRole('button', {name:'Remover'}).waitFor();
    const logoDelete = page.waitForResponse(r => r.url().endsWith(`/stores/${storeId}/branding/assets/logo`) && r.request().method() === 'DELETE');
    await logoSection.getByRole('button', {name:'Remover'}).click();
    assert.ok((await logoDelete).ok(), 'synthetic branding removal');
    console.log('MVP21B_MOBILE_REAL_API_PASS category_product_images_combo_pizza_areas_variant_availability_modifier_settings_checkout_branding');
  } finally {
    await ctx.close();
    vite.kill();
  }
};

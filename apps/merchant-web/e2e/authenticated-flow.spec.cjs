const { test, expect: baseExpect } = require('@playwright/test');
const expect = baseExpect.configure({ timeout: 20000 });
const { createClient } = require('../../api/node_modules/@supabase/supabase-js');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

async function retryRestore(action) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await action(); if (!result.error) return;
    if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 2000));
  }
  throw new Error('Temporary test plan could not be restored; inspect the test tenant and plan');
}

test('login, onboarding, navegação administrativa e catálogo real', async ({ page }, testInfo) => {
  test.setTimeout(300000);
  const settings = {};
  for (const line of fs.readFileSync(path.join(__dirname, '../../api/.env'), 'utf8').split(/\r?\n/)) {
    const i = line.indexOf('='); if (i > 0) settings[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^["']|["']$/g, '');
  }
  expect(new URL(settings.SUPABASE_URL).hostname).toBe('zuysaglsyixtxszmrlex.supabase.co');
  const unique = crypto.randomBytes(6).toString('hex'); const email = `fase02a2-browser-${unique}@example.invalid`;
  const password = crypto.randomBytes(24).toString('base64url') + 'Aa1!';
  const admin = createClient(settings.SUPABASE_URL, settings.SUPABASE_SECRET_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const createdUser = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: 'Usuário de teste' } });
  expect(createdUser.error).toBeNull();
  const browserErrors = []; const serverErrors = [];
  page.on('pageerror', err => browserErrors.push(`${new URL(page.url()).pathname}: ${err.message}`));
  page.on('console', message => { if (message.type() === 'error' && !message.text().startsWith('Failed to load resource:')) browserErrors.push(`${new URL(page.url()).pathname}: console error`); });
  page.on('response', response => { if (response.status() >= 500 && new URL(response.url()).hostname === 'localhost') serverErrors.push(`${response.status()} ${new URL(response.url()).pathname}`); });
  const navigate = async name => {
    const mobile = page.viewportSize().width < 768;
    if (mobile) await page.getByRole('button', { name: 'Abrir navegação' }).click();
    await page.getByRole('link', { name, exact: true }).click();
    const destination = { Produtos: '/catalog/products', Categorias: '/catalog/categories', Complementos: '/catalog/modifiers', 'Vis\u00e3o geral': '/dashboard', Configurações: '/settings', 'Central de pedidos': '/orders' }[name];
    if (destination) await expect(page).toHaveURL('http://localhost:3000' + destination);
    if (mobile) await expect(page.getByRole('dialog')).toHaveCount(0);
  };
  const actions = async (name, action) => { await page.getByLabel(`Ações de ${name}`).click(); await page.getByRole('button', { name: action, exact: true }).click(); };
  await page.goto('http://localhost:3000/login');
  await page.locator('#email').fill(email); await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Entrar no Sistema' }).click();
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 30000 });
  await page.locator('#tenantName').fill(`Empresa Teste ${unique}`); await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.locator('#storeName').fill('Matriz Teste'); await page.locator('#storePhone').fill('11999999999');
  await page.locator('#storeCity').fill('São Paulo'); await page.locator('#storeState').fill('SP');
  await page.locator('#cep').fill('01001000');
    await page.locator('#street').fill('Praça da Sé');
    await page.locator('#number').fill('10');
    await page.locator('#neighborhood').fill('Sé');
    await page.getByRole('button', { name: 'Continuar', exact: true }).click();
    await page.getByRole('button', { name: 'Criar loja e acessar painel' }).click();
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 30000 });
  await expect(page.getByRole('heading', { name: 'Matriz Teste' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Visualizar card/ })).toHaveAttribute('href', /localhost:3002\/menu\//);
  await expect(page.getByRole('link', { name: 'Central de pedidos', exact: true })).not.toHaveAttribute('aria-current', 'page');
  await expect(page.locator('aside nav a[aria-current="page"]:visible')).toHaveCount(1);
  await expect(page.getByRole('banner').getByText('Visão geral')).toBeVisible();

  // 1 & 2 & 3: Navegação determinística e breadcrumb em Configurações e Atendimento
  await navigate('Configurações');
  await expect(page).toHaveURL('http://localhost:3000/settings');
  await expect(page.getByRole('heading', { name: 'Configurações da loja' })).toBeVisible();
  await expect(page.locator('aside nav a[aria-current="page"]:visible')).toHaveCount(1);
  await expect(page.locator('aside nav a[aria-current="page"]:visible')).toHaveText('Configurações');
  await expect(page.getByRole('banner').getByText('Configurações')).toBeVisible();

  await page.getByRole('link', { name: 'Atendimento e entrega' }).click();
  await expect(page).toHaveURL(/\/settings\/orders/);
  await expect(page.getByRole('heading', { name: 'Atendimento e entrega' })).toBeVisible();
  await expect(page.locator('aside nav a[aria-current="page"]:visible')).toHaveCount(1);
  await expect(page.locator('aside nav a[aria-current="page"]:visible')).toHaveText('Configurações');
  await expect(page.getByRole('banner').getByText('Atendimento e entrega')).toBeVisible();

  // 8: Recarregar subrota preserva exatamente 1 opção ativa e breadcrumb
  await page.reload();
  await expect(page).toHaveURL(/\/settings\/orders/);
  await expect(page.getByRole('heading', { name: 'Atendimento e entrega' })).toBeVisible();
  await expect(page.locator('aside nav a[aria-current="page"]:visible')).toHaveCount(1);
  await expect(page.locator('aside nav a[aria-current="page"]:visible')).toHaveText('Configurações');
  await expect(page.getByRole('banner').getByText('Atendimento e entrega')).toBeVisible();

  // Central de pedidos com breadcrumb e exatamente 1 opção ativa
  await navigate('Central de pedidos');
  await expect(page).toHaveURL('http://localhost:3000/orders');
  await expect(page.locator('aside nav a[aria-current="page"]:visible')).toHaveCount(1);
  await expect(page.locator('aside nav a[aria-current="page"]:visible')).toHaveText('Central de pedidos');
  await expect(page.getByRole('banner').getByText('Central de pedidos')).toBeVisible();

  // 5 & 6: Drawer mobile com Escape e fechamento após navegação
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Abrir navegação' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Abrir navegação' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByRole('link', { name: 'Visão geral' }).click();
  await expect(page).toHaveURL('http://localhost:3000/dashboard');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // 7: Sidebar recolhida mantém links acessíveis
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole('button', { name: 'Recolher menu' }).click();
  await expect(page.getByRole('button', { name: 'Expandir menu' })).toBeVisible();
  await page.locator('aside nav a[title="Central de pedidos"]:visible').click();
  await expect(page).toHaveURL('http://localhost:3000/orders');
  await page.getByRole('button', { name: 'Expandir menu' }).click();
  await expect(page.getByRole('button', { name: 'Recolher menu' })).toBeVisible();

  // 9: Trocar de loja atualiza o contexto visual
  await navigate('Visão geral');
  await page.getByRole('button', { name: 'Nova Loja' }).click();
  await page.locator('#modalStoreName').fill('Filial Teste');
  await page.locator('#modalStorePhone').fill('11999999999');
  await page.getByRole('button', { name: 'Criar Loja' }).click();
  await expect(page.getByRole('heading', { name: 'Filial Teste' })).toBeVisible();
  await page.locator('#shell-store').selectOption({ label: 'Matriz Teste' });
  await expect(page.getByRole('heading', { name: 'Matriz Teste' })).toBeVisible();
  await navigate('Categorias'); await expect(page).toHaveURL(/\/catalog\/categories/);
  const themeBefore = await page.locator('html').getAttribute('class');
  await page.getByRole('button', { name: 'Alternar tema claro/escuro' }).click();
  await expect.poll(() => page.locator('html').getAttribute('class')).not.toBe(themeBefore);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { name: 'Categorias', exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Nova categoria' }).click();
  await page.locator('#cat-modal-name').fill('Bebidas Teste');
  page.once('dialog', dialog => dialog.dismiss()); await page.getByRole('button', { name: 'Cancelar' }).click();
  await expect(page.locator('#cat-modal-name')).toHaveValue('Bebidas Teste'); await page.getByRole('button', { name: 'Salvar' }).dblclick();
  await expect(page.getByText('Bebidas Teste', { exact: true })).toBeVisible();
  await page.locator('[data-org-item]').filter({ hasText: 'Bebidas Teste' }).getByRole('button', { name: 'Editar', exact: true }).click();
  await page.locator('#cat-modal-desc').fill('Categoria atualizada');
  await page.getByRole('button', { name: 'Salvar' }).click(); await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 900 });
  await navigate('Produtos'); await expect(page).toHaveURL(/\/catalog\/products/);
  await page.getByRole('button', { name: 'Novo produto' }).click();
  await expect(page).toHaveURL(/\/catalog\/products\/new/);
  await page.locator('#product-name').fill('Suco Editado');
  await page.locator('#product-category').selectOption({ label: 'Bebidas Teste' });
  await page.getByRole('button', { name: 'Próxima etapa' }).click();
  await page.getByRole('button', { name: 'Criar primeiro tamanho' }).click();
  await page.locator('#variant-name').fill('Grande');
  await page.locator('#variant-price').fill('12,50');
  await page.getByRole('dialog').getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.locator('ol[aria-label="Etapas do cadastro"] button').nth(4).click();
  await page.getByRole('button', { name: 'Publicar produto' }).first().click();
  await expect(page).toHaveURL('http://localhost:3000/catalog/products', { timeout: 15000 });
  await expect(page.getByText('Suco Editado', { exact: true })).toBeVisible();
  await expect(page.getByText('Suco Editado', { exact: true }).locator('../..')).toContainText('Disponível na loja');
  await navigate('Complementos'); await expect(page).toHaveURL(/\/catalog\/modifiers/);
  await page.getByRole('button', { name: 'Novo grupo' }).click(); await page.locator('#catalog-name').fill('Extras Teste');
  await page.getByRole('button', { name: 'Salvar' }).click(); await expect(page.getByText('Extras Teste', { exact: true })).toBeVisible();
  await actions('Extras Teste', 'Ver opções'); await page.getByRole('button', { name: 'Editar grupo' }).click();
  await page.locator('[id="edit-Mínimo"]').fill('1'); await page.getByRole('button', { name: 'Salvar' }).click();
  await page.getByRole('button', { name: 'Adicionar complemento' }).click();
  await page.locator('#catalog-name').fill('Gelo Teste'); await page.locator('#price').fill('1,50');
  await page.getByRole('button', { name: 'Salvar' }).click();
  await page.getByRole('button', { name: 'Editar complemento' }).click(); await page.locator('#manage-name').fill('Gelo Editado');
  await page.locator('#manage-option-limit').fill('1'); await page.locator('#manage-position').fill('3');
  await page.getByRole('button', { name: 'Salvar' }).click(); await expect(page.getByText(/Gelo Editado · R\$ 1,50/)).toBeVisible();
  await navigate('Produtos'); await actions('Suco Editado', 'Tamanhos e complementos');
  await page.getByRole('button', { name: 'Editar variação' }).click(); await page.locator('#manage-name').fill('Grande Editado');
  await page.locator('#manage-price').fill('13,00'); await page.locator('#manage-position').fill('2');
  await page.getByRole('button', { name: 'Salvar' }).click(); await expect(page.getByText(/Grande Editado · R\$ 13,00/)).toBeVisible();
  await page.getByRole('button', { name: 'Fechar' }).click();
  await page.setViewportSize({ width: 1280, height: 900 });

  // Validação do grupo Cardápio recolhido e indicação de seção ativa
  const catalogToggle = page.locator('aside').getByRole('button', { name: /cardápio/i }).first();
  await expect(catalogToggle).toHaveAttribute('aria-expanded', 'true');
  await catalogToggle.click();
  await expect(catalogToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(catalogToggle).toHaveAttribute('data-active-section', 'true');
  await expect(catalogToggle).toHaveAttribute('aria-label', /seção ativa recolhida/i);
  await catalogToggle.click();
  await expect(catalogToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('aside nav a[aria-current="page"]:visible')).toHaveText('Produtos');

  await page.goto('http://localhost:3000/catalog/products');
  await page.setViewportSize({ width: 390, height: 844 }); await page.locator('#search').fill('Suco Editado');
  await page.locator('#shell-store').selectOption({ label: 'Filial Teste' }); await actions('Suco Editado', 'Tamanhos e complementos');
  await expect(page.getByText(/Grande Editado.*Indisponível/)).toBeVisible();
  await page.locator('#shell-store').selectOption({ label: 'Matriz Teste' }); await actions('Suco Editado', 'Gerenciar imagem');
  await page.locator('#image').setInputFiles({ name: 'teste.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/a9sAAAAASUVORK5CYII=', 'base64') });
  await expect(page.getByAltText('Prévia da imagem selecionada')).toBeVisible(); await page.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByRole('status')).toContainText('Imagem salva');
  const sessionClient = createClient(settings.SUPABASE_URL, settings.SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const session = await sessionClient.auth.signInWithPassword({ email, password }); expect(session.error).toBeNull();
  const context = await page.evaluate(() => ({ tenant: localStorage.getItem('saas_tenant_id'), store: localStorage.getItem('saas_store_id') }));
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${session.data.session.access_token}`, 'x-tenant-id': context.tenant, 'x-store-id': context.store };
  const created = await Promise.all(Array.from({ length: 21 }, (_, i) => fetch('http://localhost:3001/api/catalog/categories', { method: 'POST', headers, body: JSON.stringify({ name: `Categoria Paginação ${i}`, slug: `paginacao-${unique}-${i}` }) })));
  expect(created.every(response => response.status === 201)).toBe(true);
  await navigate('Categorias'); await page.reload();
  await expect(page.locator('[data-org-item]')).toHaveCount(22);
  await expect(page.getByRole('checkbox', { name: 'Selecionar 22 exibidos' })).toBeVisible();
  await page.getByPlaceholder('Buscar pelo nome').fill('Bebidas Teste');
  await expect(page.locator('[data-org-item]')).toHaveCount(1);
  await expect(page.getByText('Bebidas Teste', { exact: true })).toBeVisible();
  await navigate('Produtos'); await page.getByRole('button', { name: 'Novo produto' }).click();
  await expect(page).toHaveURL(/\/catalog\/products\/new/);
  await page.locator('#product-category').selectOption({ label: 'Bebidas Teste' });
  const categoryId = await page.locator('#product-category').inputValue();
  await page.getByRole('link', { name: 'Voltar para a lista de produtos' }).click();
  await expect(page).toHaveURL(/\/catalog\/products/);
  for (let start = 0; start < 21; start += 5) {
    const batch = await Promise.all(Array.from({ length: Math.min(5, 21 - start) }, (_, i) => fetch('http://localhost:3001/api/catalog/products', { method: 'POST', headers, body: JSON.stringify({ name: `Produto Paginação ${start + i}`, category_id: categoryId, status: 'draft', position: start + i + 10 }) })));
    expect(batch.every(response => response.status === 201)).toBe(true);
  }
  await page.reload(); await expect(page.getByText('1–20 de 22').last()).toBeVisible();
  await page.getByRole('button', { name: 'Próxima', exact: true }).last().click(); await expect(page.getByText('21–22 de 22')).toBeVisible();
  const callApi = async (route, method = 'GET', body) => {
    const response = await fetch(`http://localhost:3001/api${route}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const data = await response.json().catch(() => null);
    expect(response.ok, `${method} ${route}: ${response.status}`).toBeTruthy();
    return data;
  };
  await callApi('/orders/delivery-zones', 'POST', { name: 'Zona Evidência', feeCents: 700 });
  const productsForEvidence = await callApi('/catalog/products?search=Suco%20Editado');
  const productForEvidence = productsForEvidence.items.find(item => item.name === 'Suco Editado');
  expect(productForEvidence).toBeTruthy();
  const variantsForEvidence = await callApi(`/catalog/products/${productForEvidence.id}/variants?limit=20&offset=0`);
  const variantForEvidence = variantsForEvidence.items.find(item => item.name === 'Grande Editado');
  expect(variantForEvidence).toBeTruthy();
  const tenantForEvidence = await admin.from('tenants').select('slug').eq('id', context.tenant).single();
  const storeForEvidence = await admin.from('stores').select('slug').eq('id', context.store).single();
  expect(tenantForEvidence.error).toBeNull();
  expect(storeForEvidence.error).toBeNull();
  const publicOrder = await fetch(`http://localhost:3001/api/public/menu/${tenantForEvidence.data.slug}/${storeForEvidence.data.slug}/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      idempotencyKey: crypto.randomUUID(),
      expectedSubtotalCents: 1300,
      customer: { name: 'Cliente Evidência', phone: '11999999999' },
      fulfillmentType: 'pickup',
      paymentMethod: 'cash',
      items: [{ productId: productForEvidence.id, variantId: variantForEvidence.id, quantity: 1, selections: [] }],
    }),
  });
  expect(publicOrder.status).toBe(201);

  const evidenceRoot = process.env.EVIDENCE_DIR || path.resolve(__dirname, '../../../../Evidencias-03C1');
  const evidenceDir = path.join(evidenceRoot, 'capturas');
  const extraEvidenceDir = path.join(evidenceRoot, 'estados-adicionais');
  fs.mkdirSync(evidenceDir, { recursive: true });
  fs.mkdirSync(extraEvidenceDir, { recursive: true });
  const screensToCapture = [
    { name: '01-dashboard', path: '/dashboard', label: 'Visão geral', ready: () => expect(page.getByText('Unidades', { exact: true })).toBeVisible() },
    { name: '02-products', path: '/catalog/products', label: 'Produtos', ready: () => expect(page.getByText('Suco Editado', { exact: true })).toBeVisible() },
    { name: '03-categories', path: '/catalog/categories', label: 'Categorias', ready: () => expect(page.locator('[data-org-item]')).toHaveCount(22) },
    { name: '04-modifiers', path: '/catalog/modifiers', label: 'Complementos', ready: () => expect(page.getByText('Extras Teste', { exact: true })).toBeVisible() },
    { name: '05-orders', path: '/orders', label: 'Central de pedidos', ready: () => expect(page.locator('p:visible').filter({ hasText: /^Cliente\s*·\s*Retirada$/ })).toHaveCount(1) },
    { name: '06-settings', path: '/settings', label: 'Configurações', ready: () => expect(page.getByRole('link', { name: 'Atendimento e entrega' })).toBeVisible() },
    { name: '07-settings-orders', path: '/settings/orders', label: 'Atendimento e entrega', ready: () => expect(page.getByText('Zona Evidência', { exact: true })).toBeVisible() },
  ];
  const loadingText = /Carregando (seu painel|catálogo|pedidos|configurações)/i;
  const waitForScreen = async screen => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`http://localhost:3000${screen.path}`);
    await expect(page.getByRole('banner').getByText(screen.label)).toBeVisible();
    await screen.ready();
    await expect(page.getByText(loadingText)).toHaveCount(0);
    await expect.poll(async () => (await page.getByRole('alert').allTextContents()).filter(text => text.trim())).toEqual([]);
  };
  for (const screen of screensToCapture) {
    await waitForScreen(screen);
    for (const theme of ['light', 'dark']) {
      const isDark = await page.locator('html').evaluate(el => el.classList.contains('dark'));
      if ((theme === 'dark') !== isDark) {
        await page.getByRole('button', { name: 'Alternar tema claro/escuro' }).click();
        await expect.poll(() => page.locator('html').evaluate(el => el.classList.contains('dark'))).toBe(theme === 'dark');
      }
      for (const width of [390, 768, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await screen.ready();
        await expect(page.getByText(loadingText)).toHaveCount(0);
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await page.screenshot({ path: path.join(evidenceDir, `${screen.name}-${width}px-${theme}.png`), fullPage: true, animations: 'disabled' });
      }
    }
  }
  await waitForScreen(screensToCapture[1]);
  await page.setViewportSize({ width: 1280, height: 900 });
  await actions('Suco Editado', 'Editar produto');
  await expect(page).toHaveURL(/\/catalog\/products\/.*\/edit/);
  await expect(page.locator('#product-name')).toHaveValue('Suco Editado');
  await page.screenshot({ path: path.join(extraEvidenceDir, 'modal-produto-1280px.png'), fullPage: true, animations: 'disabled' });
  await page.getByRole('link', { name: 'Voltar para a lista de produtos' }).click();
  await waitForScreen(screensToCapture[6]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Adicionar zona' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.screenshot({ path: path.join(extraEvidenceDir, 'modal-zona-390px.png'), fullPage: true, animations: 'disabled' });
  await page.keyboard.press('Escape');
  await page.goto('http://localhost:3000/catalog/products');
  await expect(page.getByRole('button', { name: 'Novo produto' })).toBeVisible();
  const subscription = await admin.from('subscriptions').select('id,plan_id').eq('tenant_id', context.tenant).eq('status', 'active').single(); expect(subscription.error).toBeNull();
  const core = await admin.from('modules').select('id').eq('key', 'core_saas').single(); expect(core.error).toBeNull();
  const tempPlan = await admin.from('plans').insert({ code: `browser-no-catalog-${unique}`, name: 'Plano temporário de teste' }).select('id').single(); expect(tempPlan.error).toBeNull();
  try {
    expect((await admin.from('plan_entitlements').insert({ plan_id: tempPlan.data.id, module_id: core.data.id })).error).toBeNull();
    expect((await admin.from('subscriptions').update({ plan_id: tempPlan.data.id }).eq('id', subscription.data.id)).error).toBeNull();
    await page.reload(); await expect(page.getByText('O módulo de catálogo não está disponível para esta empresa.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Novo produto' })).toHaveCount(0);
  } finally {
    await retryRestore(() => admin.from('subscriptions').update({ plan_id: subscription.data.plan_id }).eq('id', subscription.data.id));
    await retryRestore(() => admin.from('plans').delete().eq('id', tempPlan.data.id));
  }
  await page.reload(); await expect(page.getByRole('button', { name: 'Novo produto' })).toBeVisible();
  await navigate('Visão geral'); await expect(page).toHaveURL(/\/dashboard/);
  await page.getByRole('button', { name: 'Menu do usuário' }).click(); await page.getByTitle('Sair do sistema').click();
  await expect(page).toHaveURL(/\/login/); await page.goto('http://localhost:3000/dashboard'); await expect(page).toHaveURL(/\/login/);
  expect(browserErrors).toEqual([]); expect(serverErrors).toEqual([]);
});

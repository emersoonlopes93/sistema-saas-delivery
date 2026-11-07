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
    const destination = { Produtos: '/catalog/products', Categorias: '/catalog/categories', Complementos: '/catalog/modifiers', 'Vis\u00e3o geral': '/dashboard', Configurações: '/settings', Atendimento: '/settings/orders', 'Central de pedidos': '/orders' }[name];
    if (destination) await expect(page).toHaveURL('http://localhost:3000' + destination);
    if (mobile) await expect(page.getByRole('dialog')).toHaveCount(0);
  };
  const actions = async (name, action) => { await page.getByLabel(`Ações de ${name}`).click(); await page.getByRole('button', { name: action, exact: true }).click(); };
  await page.goto('http://localhost:3000/login');
  await page.locator('#email').fill(email); await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Entrar no Sistema' }).click();
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 30000 });
  await page.locator('#tenantName').fill(`Empresa Teste ${unique}`); await page.getByRole('button', { name: /Próximo/ }).click();
  await page.locator('#storeName').fill('Matriz Teste'); await page.locator('#storePhone').fill('11999999999');
  await page.locator('#storeCity').fill('São Paulo'); await page.locator('#storeState').fill('SP');
  await page.getByRole('button', { name: 'Concluir e Acessar Painel' }).click();
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 30000 });
  await expect(page.getByRole('heading', { name: 'Matriz Teste' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Visualizar card/ })).toHaveAttribute('href', /localhost:3002\/menu\//);
  await expect(page.getByRole('link', { name: 'Central de pedidos', exact: true })).toHaveAttribute('aria-current', null);
  await navigate('Configurações'); await expect(page.getByRole('heading', { name: 'Configurações da loja' })).toBeVisible();
  await page.getByRole('link', { name: 'Atendimento e entrega' }).click(); await expect(page).toHaveURL(/\/settings\/orders/);
  await expect(page.getByRole('heading', { name: 'Atendimento e entrega' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 }); await page.getByRole('button', { name: 'Abrir navegação' }).click();
  await expect(page.getByRole('dialog')).toBeVisible(); await page.keyboard.press('Escape'); await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 900 }); await page.getByRole('button', { name: 'Recolher menu' }).click(); await expect(page.getByRole('button', { name: 'Expandir menu' })).toBeVisible(); await page.getByRole('button', { name: 'Expandir menu' }).click();
  await page.reload(); await expect(page.getByRole('heading', { name: 'Matriz Teste' })).toBeVisible();
  await page.getByRole('button', { name: 'Nova Loja' }).click();
  await page.locator('#modalStoreName').fill('Filial Teste'); await page.locator('#modalStorePhone').fill('11999999999');
  await page.getByRole('button', { name: 'Criar Loja' }).click();
  await expect(page.getByRole('heading', { name: 'Filial Teste' })).toBeVisible();
  await page.locator('#shell-store').selectOption({ label: 'Matriz Teste' });
  await expect(page.getByRole('heading', { name: 'Matriz Teste' })).toBeVisible();
  await navigate('Categorias'); await expect(page).toHaveURL(/\/catalog\/categories/);
  const themeBefore = await page.locator('html').getAttribute('class');
  await page.getByRole('button', { name: 'Alternar tema claro/escuro' }).click();
  await expect.poll(() => page.locator('html').getAttribute('class')).not.toBe(themeBefore);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { name: 'Categorias' })).toBeVisible();
  await page.getByRole('button', { name: 'Nova categoria' }).click();
  await page.locator('#catalog-name').fill('Bebidas Teste');
  page.once('dialog', dialog => dialog.dismiss()); await page.getByRole('button', { name: 'Cancelar' }).click();
  await expect(page.locator('#catalog-name')).toHaveValue('Bebidas Teste'); await page.getByRole('button', { name: 'Salvar' }).dblclick();
  await expect(page.getByText('Bebidas Teste', { exact: true })).toBeVisible();
  await actions('Bebidas Teste', 'Editar categoria');
  await page.locator('#catalog-description').fill('Categoria atualizada'); await page.locator('#catalog-position').fill('2');
  await page.getByRole('button', { name: 'Salvar' }).click(); await expect(page.getByRole('dialog')).toHaveCount(0);
  await navigate('Produtos'); await expect(page).toHaveURL(/\/catalog\/products/);
  await page.getByRole('button', { name: 'Novo produto' }).click();
  await page.locator('#catalog-name').fill('Suco Teste'); await page.locator('#category').selectOption({ label: 'Bebidas Teste' });
  await page.locator('#status').selectOption('active'); await page.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByText('Suco Teste', { exact: true })).toBeVisible();
  await actions('Suco Teste', 'Editar produto'); await page.locator('#catalog-name').fill('Suco Editado');
  await page.getByRole('button', { name: 'Salvar' }).click(); await expect(page.getByText('Suco Editado', { exact: true })).toBeVisible();
  await actions('Suco Editado', 'Adicionar tamanho'); await page.locator('#catalog-name').fill('Grande');
  await page.locator('#price').fill('12,50'); await page.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByRole('status')).toContainText('Alteração salva');
  await actions('Suco Editado', 'Disponibilidade na loja');
  await page.locator('#variant').selectOption({ label: 'Grande' }); await page.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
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
  for (const width of [390, 768, 1280]) { await page.setViewportSize({ width, height: 900 }); await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true); if (width >= 768) await expect.poll(() => page.evaluate(() => document.querySelector('main').getBoundingClientRect().left >= document.querySelector('aside').getBoundingClientRect().right)).toBe(true); await page.screenshot({ path: testInfo.outputPath(`catalog-${width}.png`), fullPage: true, animations: 'disabled' }); }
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
  await expect(page.getByText('1–20 de 22')).toBeVisible(); await page.getByRole('button', { name: 'Próxima', exact: true }).click();
  await expect(page.getByText('21–22 de 22')).toBeVisible(); await page.locator('#category-search').fill('Bebidas Teste');
  await expect(page.getByText('Bebidas Teste', { exact: true })).toBeVisible();
  await navigate('Produtos'); await page.getByRole('button', { name: 'Novo produto' }).click();
  await page.locator('#category-lookup').fill('Bebidas Teste'); await page.locator('#category').selectOption({ label: 'Bebidas Teste' });
  const categoryId = await page.locator('#category').inputValue(); page.once('dialog', dialog => dialog.accept()); await page.getByRole('button', { name: 'Cancelar' }).click();
  for (let start = 0; start < 21; start += 5) {
    const batch = await Promise.all(Array.from({ length: Math.min(5, 21 - start) }, (_, i) => fetch('http://localhost:3001/api/catalog/products', { method: 'POST', headers, body: JSON.stringify({ name: `Produto Paginação ${start + i}`, category_id: categoryId, status: 'draft' }) })));
    expect(batch.every(response => response.status === 201)).toBe(true);
  }
  await page.reload(); await expect(page.getByText('1–20 de 22').last()).toBeVisible();
  await page.getByRole('button', { name: 'Próxima', exact: true }).last().click(); await expect(page.getByText('21–22 de 22')).toBeVisible();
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

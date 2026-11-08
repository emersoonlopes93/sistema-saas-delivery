const { test, expect } = require('@playwright/test');
const { createClient } = require('../../api/node_modules/@supabase/supabase-js');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const apiBase = 'http://localhost:3001/api';

function env() {
  const result = {};
  for (const line of fs.readFileSync(path.join(__dirname, '../../api/.env'), 'utf8').split(/\r?\n/)) {
    const equals = line.indexOf('=');
    if (equals > 0) result[line.slice(0, equals).trim()] = line.slice(equals + 1).trim().replace(/^["']|["']$/g, '');
  }
  expect(new URL(result.SUPABASE_URL).hostname).toBe('zuysaglsyixtxszmrlex.supabase.co');
  return result;
}

async function provision(label) {
  const vars = env(), suffix = `${label}-${crypto.randomBytes(5).toString('hex')}`;
  const password = `${crypto.randomBytes(20).toString('base64url')}Aa1!`;
  const email = `operations-${suffix}@example.invalid`;
  const options = { auth: { persistSession: false, autoRefreshToken: false } };
  const admin = createClient(vars.SUPABASE_URL, vars.SUPABASE_SECRET_KEY, options);
  const createdUser = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  expect(createdUser.error).toBeNull();
  const client = createClient(vars.SUPABASE_URL, vars.SUPABASE_PUBLISHABLE_KEY, options);
  const signedIn = await client.auth.signInWithPassword({ email, password });
  expect(signedIn.error).toBeNull();
  const token = signedIn.data.session.access_token;
  async function api(route, method = 'GET', body, headers = {}) {
    const response = await fetch(`${apiBase}${route}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const data = await response.json().catch(() => null);
    expect(response.ok, `${method} ${route}: ${response.status} ${JSON.stringify(data)}`).toBeTruthy();
    return data;
  }
  const onboarded = await api('/onboarding', 'POST', { tenant: { name: `Operações ${suffix}`, slug: `operations-${suffix}` }, store: { name: 'Loja A', slug: 'loja-a', phone: '11999999999', address: { city: 'São Paulo', state: 'SP' } } });
  const tenantHeaders = { 'x-tenant-id': onboarded.tenant.id };
  const storeB = await api('/stores', 'POST', { name: 'Loja B', slug: 'loja-b', phone: '11999999999' }, tenantHeaders);
  const headersA = { ...tenantHeaders, 'x-store-id': onboarded.store.id };
  const headersB = { ...tenantHeaders, 'x-store-id': storeB.id };
  const category = await api('/catalog/categories', 'POST', { name: 'Operações', slug: `operacoes-${suffix}` }, headersA);
  const product = await api('/catalog/products', 'POST', { name: 'Pedido operacional', category_id: category.id, status: 'active' }, headersA);
  const variant = await api(`/catalog/products/${product.id}/variants`, 'POST', { name: 'Único', price_cents: 1500 }, headersA);
  await api(`/catalog/products/${product.id}/variants/${variant.id}/availability`, 'PUT', { available: true }, headersA);
  const group = await api('/catalog/modifier-groups', 'POST', { name: 'Extras', min_quantity: 0, max_quantity: 2, max_per_option: 2, free_quantity: 0 }, headersA);
  await api(`/catalog/products/${product.id}/modifier-groups/${group.id}`, 'POST', undefined, headersA);
  const option = await api(`/catalog/modifier-groups/${group.id}/options`, 'POST', { name: 'Extra operacional', price_cents: 200 }, headersA);
  const zone = await api('/orders/delivery-zones', 'POST', { name: 'Zona operacional', feeCents: 500 }, headersA);
  await api(`/catalog/products/${product.id}/variants/${variant.id}/availability`, 'PUT', { available: true }, headersB);
  return { suffix, email, password, token, api, admin, userId: createdUser.data.user.id, tenant: onboarded.tenant, storeA: onboarded.store, storeB, headersA, headersB, product, variant, option, zone };
}

async function createOrder(fixture, fulfillment = 'pickup', store = fixture.storeA, suffix = fixture.suffix) {
  const payload = {
    idempotencyKey: crypto.randomUUID(), expectedSubtotalCents: 1700,
    customer: { name: `${suffix} Cliente`, phone: '11999999999' }, fulfillmentType: fulfillment,
    paymentMethod: 'cash', items: [{ productId: fixture.product.id, variantId: fixture.variant.id, quantity: 1, selections: [{ optionId: fixture.option.id, quantity: 1 }] }],
  };
  if (fulfillment === 'delivery') Object.assign(payload, { deliveryZoneId: fixture.zone.id, deliveryAddress: { zipCode: '01001-000', street: 'Rua E2E', number: '1', neighborhood: 'Centro', city: 'São Paulo' } });
  const response = await fetch(`${apiBase}/public/menu/${fixture.tenant.slug}/${store.slug}/orders`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  expect(response.status).toBe(201);
  return response.json();
}

async function login(browser, fixture, viewport = { width: 1280, height: 900 }) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  await page.goto('http://localhost:3000/login');
  await page.getByLabel('E-mail').fill(fixture.email);
  await page.getByLabel('Senha').fill(fixture.password);
  await page.getByRole('button', { name: 'Entrar no Sistema' }).click();
  await page.waitForURL(/\/dashboard/);
  await page.goto('http://localhost:3000/orders');
  await expect(page.getByRole('heading', { name: 'Central de pedidos' })).toBeVisible();
  await page.getByLabel('Loja ativa').selectOption(fixture.storeA.id);
  return { context, page };
}

async function secondOperator(fixture) {
  const email = `operator-${fixture.suffix}-${crypto.randomBytes(4).toString('hex')}@example.invalid`, password = `${crypto.randomBytes(20).toString('base64url')}Aa1!`;
  const created = await fixture.admin.auth.admin.createUser({ email, password, email_confirm: true }); expect(created.error).toBeNull();
  expect((await fixture.admin.from('profiles').insert({ id: created.data.user.id, full_name: 'Operador E2E', email })).error).toBeNull();
  const owner = await fixture.admin.from('tenant_memberships').select('role_id').eq('tenant_id', fixture.tenant.id).eq('user_id', fixture.userId).single(); expect(owner.error).toBeNull();
  expect((await fixture.admin.from('tenant_memberships').insert({ tenant_id: fixture.tenant.id, user_id: created.data.user.id, role_id: owner.data.role_id })).error).toBeNull();
  expect((await fixture.admin.from('store_memberships').insert({ store_id: fixture.storeA.id, user_id: created.data.user.id, role_id: owner.data.role_id })).error).toBeNull();
  return { email, password, storeA: fixture.storeA };
}

function orderNumber(page, number) { return page.locator('b:visible', { hasText: new RegExp(`^#${number}$`) }); }
function customerCard(page, customer) { return page.locator('div.space-y-3.p-4:visible').filter({ hasText: customer }); }
async function orderCard(page, number) { const result = page.locator('div.space-y-3.p-4:visible').filter({ has: orderNumber(page, number) }); await expect(result).toBeVisible({ timeout: 30000 }); return result; }
async function details(page, number) {
  const c = await orderCard(page, number);
  await c.getByRole('button', { name: 'Detalhes' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible({ timeout: 30000 });
  return dialog;
}
async function advance(page, number, action) { const c = await orderCard(page, number); const response = page.waitForResponse(r => r.url().includes('/status') && r.request().method() === 'PATCH'); await c.getByRole('button', { name: action }).click(); expect((await response).status()).toBe(200); }
async function tracking(token) { const r = await fetch(`${apiBase}/public/orders/${token}`); expect(r.status).toBe(200); return r.json(); }

test('A — polling: pedido novo, aviso visual e áudio sem duplicação', async ({ browser }) => {
  const f = await provision('arrival'); const { context, page } = await login(browser, f);
  try {
    await page.getByRole('button', { name: 'Ativar som' }).click();
    await expect(page.getByRole('button', { name: 'Som ligado' })).toBeVisible();
    await page.evaluate(() => { window.__oscillators = 0; const original = AudioContext.prototype.createOscillator; AudioContext.prototype.createOscillator = function () { window.__oscillators += 1; return original.call(this); }; });
    const created = await createOrder(f);
    await expect(orderNumber(page, created.orderNumber)).toBeVisible({ timeout: 20000 });
    await expect(page.getByRole('status')).toContainText('novo(s) pedido(s) recebido(s)');
    await expect.poll(() => page.evaluate(() => window.__oscillators)).toBeGreaterThan(0);
    const before = await page.evaluate(() => window.__oscillators);
    await page.waitForResponse(r => r.url().includes('/api/orders?') && r.request().method() === 'GET', { timeout: 15000 });
    expect(await page.evaluate(() => window.__oscillators)).toBe(before);
  } finally { await context.close(); }
});

test('B — retirada: Kanban completo, rastreio e pagamento pendente', async ({ browser }) => {
  const f = await provision('pickup'); const created = await createOrder(f, 'pickup'); const { context, page } = await login(browser, f);
  try {
    await advance(page, created.orderNumber, 'Aceitar'); await advance(page, created.orderNumber, 'Iniciar preparo'); await advance(page, created.orderNumber, 'Marcar pronto');
    await expect(orderNumber(page, created.orderNumber)).toBeVisible();
    const publicReady = await tracking(created.publicToken); expect(publicReady.operationalStatus).toBe('ready'); expect(JSON.stringify(publicReady)).toContain('pickup');
    const trackingPage = await context.newPage(); await trackingPage.goto(`http://localhost:3002/order/${created.publicToken}`); await expect(trackingPage.getByText('Pronto para retirada')).toBeVisible(); await trackingPage.close();
    await advance(page, created.orderNumber, 'Finalizar retirada');
    const dialog = await details(page, created.orderNumber); await expect(dialog).toContainText('Concluído'); await expect(dialog).toContainText('cash'); await expect(dialog).toContainText('pending');
    await expect(dialog.getByText(/Criado/)).toBeVisible();
    expect((await tracking(created.publicToken)).operationalStatus).toBe('delivered');
  } finally { await context.close(); }
});

test('C — entrega: Kanban completo e ausência de ação após conclusão', async ({ browser }) => {
  const f = await provision('delivery'); const created = await createOrder(f, 'delivery'); const { context, page } = await login(browser, f);
  try {
    for (const action of ['Aceitar', 'Iniciar preparo', 'Marcar pronto']) await advance(page, created.orderNumber, action);
    expect((await tracking(created.publicToken)).operationalStatus).toBe('ready');
    await advance(page, created.orderNumber, 'Saiu para entrega');
    const dispatched = await tracking(created.publicToken); expect(dispatched.operationalStatus).toBe('dispatched');
    const trackingPage = await context.newPage(); await trackingPage.goto(`http://localhost:3002/order/${created.publicToken}`); await expect(trackingPage.getByText('Saiu para entrega')).toBeVisible(); await trackingPage.close();
    await advance(page, created.orderNumber, 'Confirmar entrega');
    await page.getByRole('button', { name: 'Histórico' }).click(); await page.getByPlaceholder('Número ou cliente').fill(String(created.orderNumber)); await page.getByRole('button', { name: 'Buscar' }).click();
    const c = await orderCard(page, created.orderNumber); await expect(c.getByRole('button', { name: /Aceitar|preparo|pronto|entrega/i })).toHaveCount(0);
  } finally { await context.close(); }
});

test('D — cancelamento: modal exige justificativa e sincroniza rastreio', async ({ browser }) => {
  const f = await provision('cancel'); const created = await createOrder(f); const { context, page } = await login(browser, f);
  try {
    const c = await orderCard(page, created.orderNumber); await c.getByRole('button', { name: 'Recusar' }).click();
    const modal = page.getByRole('dialog'); await expect(modal).toContainText('Recusar pedido'); await modal.getByRole('button', { name: 'Confirmar recusa' }).click();
    await expect(modal).toBeVisible();
    await modal.getByLabel('Justificativa').fill('Produto indisponível');
    const response = page.waitForResponse(r => r.url().includes('/cancel') && r.request().method() === 'PATCH'); await modal.getByRole('button', { name: 'Confirmar recusa' }).click(); expect((await response).status()).toBe(200);
    expect((await tracking(created.publicToken)).operationalStatus).toBe('canceled');
    const trackingPage = await context.newPage(); await trackingPage.goto(`http://localhost:3002/order/${created.publicToken}`); await expect(trackingPage.getByText('Pedido cancelado')).toBeVisible(); await trackingPage.close();
    await page.getByRole('button', { name: 'Histórico' }).click(); await page.getByPlaceholder('Número ou cliente').fill(String(created.orderNumber)); await page.getByRole('button', { name: 'Buscar' }).click();
    const detail = await details(page, created.orderNumber); await expect(detail).toContainText('Produto indisponível'); await expect(detail).toContainText('Cancelado');
  } finally { await context.close(); }
});

test('E — concorrência visual: um operador vence e outro recebe conflito', async ({ browser }) => {
  const f = await provision('concurrency'); const created = await createOrder(f); const second = await secondOperator(f); const one = await login(browser, f), two = await login(browser, second);
  try {
    const a = await orderCard(one.page, created.orderNumber), b = await orderCard(two.page, created.orderNumber);
    const ra = one.page.waitForResponse(r => r.url().includes('/status') && r.request().method() === 'PATCH'); const rb = two.page.waitForResponse(r => r.url().includes('/status') && r.request().method() === 'PATCH');
    await Promise.all([a.getByRole('button', { name: 'Aceitar' }).click(), b.getByRole('button', { name: 'Aceitar' }).click()]);
    const statuses = [(await ra).status(), (await rb).status()].sort(); expect(statuses).toEqual([200, 409]);
    await expect.poll(async () => (await one.page.getByRole('alert').count()) + (await two.page.getByRole('alert').count()), { timeout: 30000 }).toBeGreaterThan(0);
    const detail = await f.api(`/orders/${created.id}`, 'GET', undefined, f.headersA); expect(detail.operational_status).toBe('accepted'); expect(detail.order_status_history.filter(h => h.new_status === 'accepted')).toHaveLength(1);
  } finally { await one.context.close(); await two.context.close(); }
});

test('F — reconexão: polling retoma sem duplicar cartões', async ({ browser }) => {
  const f = await provision('reconnect'); const { context, page } = await login(browser, f);
  try {
    await context.setOffline(true); const created = await createOrder(f); await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(orderNumber(page, created.orderNumber)).toBeVisible({ timeout: 20000 });
    expect(await orderNumber(page, created.orderNumber).count()).toBe(1);
  } finally { await context.close(); }
});

test('G — multiloja: seletor descarta dados e mantém pedidos isolados', async ({ browser }) => {
  const f = await provision('stores'); const orderA = await createOrder(f, 'pickup', f.storeA, 'LojaACliente'); const orderB = await createOrder(f, 'pickup', f.storeB, 'LojaBCliente'); const { context, page } = await login(browser, f);
  try {
    await expect(customerCard(page, 'LojaACliente')).toBeVisible({ timeout: 30000 }); await expect(customerCard(page, 'LojaBCliente')).toHaveCount(0);
    await page.getByLabel('Loja ativa').selectOption(f.storeB.id);
    await expect(customerCard(page, 'LojaBCliente')).toBeVisible({ timeout: 30000 }); await expect(customerCard(page, 'LojaACliente')).toHaveCount(0);
  } finally { await context.close(); }
});

test('H — histórico, filtros, detalhe, complemento, temas e larguras', async ({ browser }, testInfo) => {
  const f = await provision('history'); const created = await createOrder(f); const { context, page } = await login(browser, f, { width: 390, height: 844 });
  try {
    for (const width of [390, 768, 1280]) { await page.setViewportSize({ width, height: 900 }); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy(); }
    await page.getByLabel('Alternar tema').click(); await page.getByRole('button', { name: 'Histórico' }).click();
    await page.getByLabel('Status').selectOption('pending'); await page.getByPlaceholder('Número ou cliente').fill(String(created.orderNumber)); await page.getByRole('button', { name: 'Buscar' }).click();
    const dialog = await details(page, created.orderNumber); await expect(dialog).toContainText('Pedido operacional'); await expect(dialog).toContainText('Extra operacional'); await expect(dialog).toContainText('R$ 17,00'); await expect(dialog).toContainText('cash'); await expect(dialog).toContainText('pending');
    await page.screenshot({ path: testInfo.outputPath('orders-history-dark.png'), fullPage: true });
  } finally { await context.close(); }
});

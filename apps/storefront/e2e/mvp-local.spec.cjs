// P1: full commercial journey against the disposable local Supabase stack only.
const { test, expect } = require('@playwright/test');
const crypto = require('node:crypto');
const fs = require('node:fs');
const api = 'http://127.0.0.1:3001/api', auth = 'http://127.0.0.1:55443/auth/v1';
const unique = prefix => `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
const localOnly = route => ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort('blockedbyclient');
const h = (token, tenant, store) => ({ authorization: `Bearer ${token}`, 'x-tenant-id': tenant, 'x-store-id': store });

async function login(request, email, password) {
  const login = await request.post(`${auth}/token?grant_type=password`, { headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY }, data: { email, password } });
  expect(login.status()).toBe(200); return (await login.json()).access_token;
}
async function create(request, token, tenant, store, url, data) { const r = await request.post(`${api}${url}`, { headers: h(token, tenant, store), data }); if (r.status() >= 300) throw Error(`POST ${url} returned ${r.status()}: ${JSON.stringify(await r.json().catch(() => ({})))}`); return r.json(); }
async function update(request, token, tenant, store, url, data) { const r = await request.put(`${api}${url}`, { headers: h(token, tenant, store), data }); if (r.status() >= 300) throw Error(`PUT ${url} returned ${r.status()}: ${JSON.stringify(await r.json().catch(() => ({})))}`); return r.json(); }

test('P1 jornada comercial completa usa IDs persistidos e mantém tenants isolados', async ({ page, request, browser }) => {
  await page.route('**/*', localOnly);
  // The harness signs these users up through local GoTrue before cloning auth into the commercial test database.
  const [ownerUser,,otherUser] = JSON.parse(fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'));
  const ownerEmail = ownerUser.email, otherEmail = otherUser.email, password = ownerUser.password;
  const owner = await login(request, ownerEmail, ownerUser.password), other = await login(request, otherEmail, otherUser.password);
  const tenantSlug = unique('p1-tenant'), storeSlug = unique('p1-store');
  const onboard = { tenant: { name: 'Empresa P1 Local', slug: tenantSlug }, store: { name: 'Loja P1 Local', slug: storeSlug, phone: '11999999999', address: { city: 'Sao Paulo', state: 'SP' } } };
  const one = await request.post(`${api}/onboarding`, { headers: { authorization: `Bearer ${owner}` }, data: onboard }); expect(one.status()).toBe(201); const ctx = await one.json();
  const replay = await request.post(`${api}/onboarding`, { headers: { authorization: `Bearer ${owner}` }, data: onboard }); expect(replay.status()).toBe(201); expect((await replay.json()).tenant.id).toBe(ctx.tenant.id);
  const memberships = await request.get(`${api}/onboarding/user-tenants`, { headers: { authorization: `Bearer ${owner}` } }); expect(memberships.status()).toBe(200); expect((await memberships.json()).some(item => item.tenantId === ctx.tenant.id)).toBe(true);
  const two = await request.post(`${api}/onboarding`, { headers: { authorization: `Bearer ${other}` }, data: { tenant: { name: 'Empresa P1 Isolada', slug: unique('p1-other') }, store: { name: 'Loja P1 Isolada', slug: unique('p1-other-store'), phone: '11988888888', address: { city: 'Sao Paulo', state: 'SP' } } } }); expect(two.status()).toBe(201); const otherCtx = await two.json();
  const { tenant, store } = ctx;
  await update(request, owner, tenant.id, store.id, '/orders/settings', { deliveryEnabled: true, pickupEnabled: true, cashEnabled: true, cardEnabled: true, pixEnabled: true });
  const zone = await create(request, owner, tenant.id, store.id, '/orders/delivery-zones', { name: 'Zona P1 Local', feeCents: 700, position: 0 });
  const category = await create(request, owner, tenant.id, store.id, '/catalog/categories', { name: 'Pizzas P1', slug: unique('pizzas'), position: 0, active: true });
  const product = await create(request, owner, tenant.id, store.id, '/catalog/products', { name: 'Pizza P1 Local', category_id: category.id, description: 'Produto local descartavel', status: 'draft', position: 0 });
  await create(request, owner, tenant.id, store.id, `/catalog/products/${product.id}/variants`, { name: 'Media', sku: null, price_cents: 2500, active: true, position: 0 });
  const group = await create(request, owner, tenant.id, store.id, '/catalog/modifier-groups', { name: 'Borda P1', description: null, min_quantity: 1, max_quantity: 1, free_quantity: 0, max_per_option: 1, active: true, position: 0 });
  const option = await create(request, owner, tenant.id, store.id, `/catalog/modifier-groups/${group.id}/options`, { name: 'Catupiry', description: null, price_cents: 300, max_quantity: 1, active: true, position: 0 });
  await create(request, owner, tenant.id, store.id, `/catalog/products/${product.id}/modifier-groups/${group.id}`, {});
  const published = await request.post(`${api}/catalog/products/${product.id}/publish`, { headers: h(owner, tenant.id, store.id), data: {} }); expect(published.status()).toBe(201);
  const menu = await request.get(`${api}/public/menu/${tenantSlug}/${storeSlug}`); expect(menu.status()).toBe(200); expect(JSON.stringify(await menu.json())).toContain(product.id);
  const forbidden = await request.get(`${api}/orders`, { headers: h(other, tenant.id, store.id) }); expect(forbidden.status()).toBeGreaterThanOrEqual(400);

  await page.goto(`http://localhost:3002/menu/${tenantSlug}/${storeSlug}`); await page.getByRole('button', { name: /Pizza P1 Local/ }).click(); await page.getByRole('button', { name: 'Aumentar Catupiry' }).click(); await expect(page.locator('.sheet-footer .primary')).toBeEnabled(); await page.locator('.sheet-footer .primary').click(); await page.getByRole('button', { name: /Ver carrinho/ }).click(); await page.getByRole('button', { name: 'Finalizar pedido' }).click();
  await page.getByLabel('Nome', { exact: true }).fill('Consumidor P1'); await page.getByLabel('Telefone').fill('11999999999'); await page.getByLabel('Entrega', { exact: true }).check(); await page.getByLabel('Região atendida').selectOption(zone.id); await page.getByLabel('CEP', { exact: true }).fill('01001000'); await page.getByLabel('Número', { exact: true }).fill('1'); await page.getByLabel('Rua', { exact: true }).fill('Rua P1'); await page.getByLabel('Bairro', { exact: true }).fill('Centro'); await page.getByLabel('Cidade', { exact: true }).fill('Sao Paulo');
  const pending = page.waitForResponse(r => r.url().endsWith('/orders') && r.request().method() === 'POST'); await page.getByRole('button', { name: 'Confirmar pedido' }).click(); const order = await (await pending).json(); await expect(page.getByText(/Seu pedido foi enviado/)).toBeVisible();
  const detail = await request.get(`${api}/orders/${order.id}`, { headers: h(owner, tenant.id, store.id) }); expect(detail.status()).toBe(200); const saved = await detail.json(); expect(saved.id).toBe(order.id); expect(saved.total_cents).toBe(3500); expect(saved.delivery_fee_cents).toBe(700); expect(saved.order_items[0].order_item_modifiers[0].option_name).toBe(option.name);
  const transition = await request.patch(`${api}/orders/${order.id}/status`, { headers: h(owner, tenant.id, store.id), data: { expectedStatus: 'pending', nextStatus: 'accepted' } }); expect(transition.status()).toBe(200);
  const tracking = await request.get(`${api}/public/orders/${order.publicToken}`); expect(tracking.status()).toBe(200); expect((await tracking.json()).operationalStatus).toBe('accepted');
  const admin = await browser.newPage();
  await admin.route('**/*', localOnly);
  try {
    await admin.goto('http://localhost:3000/login');
    await admin.waitForFunction(() => { const f = document.querySelector('form'); return !!f && Object.keys(f).some(k => k.startsWith('__reactProps') || k.startsWith('__reactFiber')); });
    await admin.getByLabel('E-mail').fill(ownerEmail);
    await admin.getByLabel(/^Senha/).fill(password);
    await admin.getByRole('button', { name: 'Entrar no Sistema' }).click();
    await expect(admin).toHaveURL(/dashboard/);
    await admin.goto('http://localhost:3000/orders');
    await expect(admin.getByRole('heading', { name: 'Central de pedidos' })).toBeVisible();
    await expect(admin.getByText(`#${order.orderNumber}`, { exact: true })).toBeVisible();

    for (const columnName of [
      'Coluna Novos',
      'Coluna Confirmados',
      'Coluna Em preparo',
      'Coluna Prontos',
      'Coluna Em entrega',
      'Coluna Concluídos',
      'Coluna Cancelados',
    ]) {
      await expect(admin.getByRole('region', { name: columnName })).toBeVisible();
    }

    await admin.getByRole('button', { name: /Ativar som/ }).click();
    await expect(admin.getByRole('button', { name: /Som ligado|Liberar som/ })).toBeVisible();

    const acceptedCol = admin.getByRole('region', { name: 'Coluna Confirmados' });
    const preparingCol = admin.getByRole('region', { name: 'Coluna Em preparo' });
    await acceptedCol.getByRole('button', { name: 'Iniciar preparo' }).click();
    await expect(preparingCol.getByText(`#${order.orderNumber}`, { exact: true })).toBeVisible();

    await admin.reload();
    await expect(admin.getByRole('region', { name: 'Coluna Em preparo' }).getByText(`#${order.orderNumber}`, { exact: true })).toBeVisible();

    // Create a second order and verify automatic polling detects, renders and highlights it without reload.
    const secondRes = await request.post(`${api}/public/menu/${tenantSlug}/${storeSlug}/orders`, {
      data: {
        idempotencyKey: crypto.randomUUID(),
        expectedSubtotalCents: 2800,
        customer: { name: 'Novo Pedido Kanban', phone: '11999990002' },
        fulfillmentType: 'pickup',
        paymentMethod: 'pix',
        items: [{ productId: product.id, variantId: saved.order_items[0].variant_id, quantity: 1, selections: [{ optionId: option.id, quantity: 1 }] }],
      },
    });
    expect(secondRes.status()).toBe(201);
    const secondOrder = await secondRes.json();

    const newCol = admin.getByRole('region', { name: 'Coluna Novos' });
    await expect(newCol.getByText(`#${secondOrder.orderNumber}`, { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(newCol.getByText('Novo pedido', { exact: true })).toBeVisible();
    await expect(admin.getByRole('status')).toContainText('novo(s) pedido(s) recebido(s)');

    // Cancel pending order with reason and verify it moves to Cancelados.
    await newCol.locator('div.space-y-3.p-4:visible').filter({ hasText: `#${secondOrder.orderNumber}` }).getByRole('button', { name: 'Recusar' }).click();
    const dialog = admin.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Justificativa').fill('Fora de estoque');
    await dialog.getByRole('button', { name: 'Confirmar cancelamento' }).click();
    await expect(admin.getByRole('region', { name: 'Coluna Cancelados' }).getByText(`#${secondOrder.orderNumber}`, { exact: true })).toBeVisible();

    // Switch to Lista / Histórico and verify search by #orderNumber.
    await admin.getByRole('button', { name: 'Lista / Histórico' }).click();
    await admin.getByLabel('Buscar pedido por número ou cliente').fill(`#${order.orderNumber}`);
    await admin.getByRole('button', { name: 'Buscar' }).click();
    await expect(admin.getByText(`#${order.orderNumber}`, { exact: true })).toBeVisible();
  } finally {
    await admin.close();
  }
  expect(otherCtx.tenant.id).not.toBe(tenant.id);
});

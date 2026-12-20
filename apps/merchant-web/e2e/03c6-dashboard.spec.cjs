const { test, expect } = require('@playwright/test');
const crypto = require('node:crypto');
const fs = require('node:fs');

const api = 'http://127.0.0.1:3001/api';
const authProxy = 'http://127.0.0.1:55443/auth/v1';
const restCommercial = `http://127.0.0.1:${process.env.GEO_REST_PORT || '55444'}`;

const localOnly = (route) =>
  ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname)
    ? route.continue()
    : route.abort('blockedbyclient');

const unique = (prefix) => `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
const normalizeSpace = (text) => String(text || '').replace(/\u00a0/g, ' ').trim();

const authHeaders = (token, tenant, store) => ({
  authorization: `Bearer ${token}`,
  'x-tenant-id': tenant,
  ...(store ? { 'x-store-id': store } : {}),
});

async function passwordLogin(request, email, password) {
  const res = await request.post(`${authProxy}/token?grant_type=password`, {
    headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY },
    data: { email, password },
  });
  expect(res.status()).toBe(200);
  return (await res.json()).access_token;
}

async function setupStoreCatalog(request, token, tenantId, tenantSlug, storeId, storeSlug) {
  const headers = authHeaders(token, tenantId, storeId);
  const s = await request.put(`${api}/orders/settings`, {
    headers,
    data: {
      deliveryEnabled: true,
      pickupEnabled: true,
      cashEnabled: true,
      cardEnabled: true,
      pixEnabled: true,
    },
  });
  expect(s.status()).toBe(200);

  const zoneRes = await request.post(`${api}/orders/delivery-zones`, {
    headers,
    data: { name: `Zona ${storeSlug}`, feeCents: 600, position: 0 },
  });
  expect(zoneRes.status()).toBe(201);
  const zone = await zoneRes.json();

  const cat = await (
    await request.post(`${api}/catalog/categories`, {
      headers,
      data: { name: `Cat ${storeSlug}`, slug: unique('cat'), position: 0, active: true },
    })
  ).json();

  const prod = await (
    await request.post(`${api}/catalog/products`, {
      headers,
      data: {
        name: `Combo ${storeSlug}`,
        category_id: cat.id,
        description: 'Produto 03C.6',
        status: 'draft',
        position: 0,
      },
    })
  ).json();

  const variant = await (
    await request.post(`${api}/catalog/products/${prod.id}/variants`, {
      headers,
      data: { name: 'Padrão', sku: null, price_cents: 2500, active: true, position: 0 },
    })
  ).json();

  const pub = await request.post(`${api}/catalog/products/${prod.id}/publish`, { headers });
  expect(pub.status()).toBe(201);

  return { zone, product: prod, variant };
}

async function createPublicOrder(request, tenantSlug, storeSlug, setup, opts) {
  const res = await request.post(`${api}/public/menu/${tenantSlug}/${storeSlug}/orders`, {
    data: {
      idempotencyKey: crypto.randomUUID(),
      fulfillmentType: opts.fulfillmentType,
      deliveryZoneId: opts.fulfillmentType === 'delivery' ? setup.zone.id : undefined,
      deliveryAddress:
        opts.fulfillmentType === 'delivery'
          ? {
              zipCode: '01310-100',
              street: 'Rua Comercial',
              number: '120',
              neighborhood: 'Centro',
              city: 'São Paulo',
            }
          : undefined,
      paymentMethod: opts.paymentMethod || 'pix',
      customer: { name: opts.customerName, phone: '11999990001' },
      expectedSubtotalCents: 2500,
      items: [
        {
          productId: setup.product.id,
          variantId: setup.variant.id,
          quantity: 1,
          selections: [],
        },
      ],
    },
  });
  expect(res.status()).toBe(201);
  return await res.json();
}

async function uiLogin(page, email, password) {
  await page.goto('http://127.0.0.1:3000/login', { waitUntil: 'networkidle' });
  await page.fill('#email', email);
  await page.fill('#password', password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/dashboard', { timeout: 30000 });
}

test('03C.6 Dashboard comercial com indicadores reais, filtros, isolamento multiloja, RBAC e responsividade', async ({
  page,
  request,
}) => {
  await page.route('**/*', localOnly);
  const users = JSON.parse(fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'));
  const owner = users[0];
  const driverUser = users[1];

  const ownerToken = await passwordLogin(request, owner.email, owner.password);

  // 1) Onboard Tenant A + Store A1
  const tenantSlug = unique('dash-t');
  const store1Slug = unique('loja-1');
  const onboardRes = await request.post(`${api}/onboarding`, {
    headers: { authorization: `Bearer ${ownerToken}` },
    data: {
      tenant: { name: 'Empresa Dashboard', slug: tenantSlug },
      store: {
        name: 'Loja Principal',
        slug: store1Slug,
        phone: '11999990000',
        address: { city: 'São Paulo', state: 'SP' },
      },
    },
  });
  expect(onboardRes.status()).toBe(201);
  const onboard = await onboardRes.json();
  const tenantId = onboard.tenant.id;
  const store1Id = onboard.store.id;

  // Create Store A2 (same tenant, 1 order) and Store A3 (empty store)
  const store2Slug = unique('loja-2');
  const store2Res = await request.post(`${api}/stores`, {
    headers: authHeaders(ownerToken, tenantId),
    data: { name: 'Loja Filial', slug: store2Slug, phone: '11999990002' },
  });
  expect(store2Res.status()).toBe(201);
  const store2 = await store2Res.json();

  const store3Slug = unique('loja-3');
  const store3Res = await request.post(`${api}/stores`, {
    headers: authHeaders(ownerToken, tenantId),
    data: { name: 'Loja Vazia', slug: store3Slug, phone: '11999990003' },
  });
  expect(store3Res.status()).toBe(201);
  const store3 = await store3Res.json();

  // Setup catalog & delivery zones in Store A1 and Store A2
  const setup1 = await setupStoreCatalog(request, ownerToken, tenantId, tenantSlug, store1Id, store1Slug);
  const setup2 = await setupStoreCatalog(request, ownerToken, tenantId, tenantSlug, store2.id, store2Slug);

  // 2) Create real orders in Store A1:
  // Order 1: delivery (3100 cents), stays pending
  await createPublicOrder(request, tenantSlug, store1Slug, setup1, {
    fulfillmentType: 'delivery',
    customerName: 'Cliente Pendente',
    paymentMethod: 'pix',
  });

  // Order 2: pickup (2500 cents), delivered
  const order2 = await createPublicOrder(request, tenantSlug, store1Slug, setup1, {
    fulfillmentType: 'pickup',
    customerName: 'Cliente Entregue',
    paymentMethod: 'card',
  });
  for (const [expectedStatus, nextStatus] of [
    ['pending', 'accepted'],
    ['accepted', 'preparing'],
    ['preparing', 'ready'],
    ['ready', 'delivered'],
  ]) {
    const t = await request.patch(`${api}/orders/${order2.id}/status`, {
      headers: authHeaders(ownerToken, tenantId, store1Id),
      data: { expectedStatus, nextStatus },
    });
    expect(t.status()).toBe(200);
  }

  // Order 3: delivery (3100 cents), canceled
  const order3 = await createPublicOrder(request, tenantSlug, store1Slug, setup1, {
    fulfillmentType: 'delivery',
    customerName: 'Cliente Cancelado',
    paymentMethod: 'cash',
  });
  const cancelRes = await request.patch(`${api}/orders/${order3.id}/cancel`, {
    headers: authHeaders(ownerToken, tenantId, store1Id),
    data: { expectedStatus: 'pending', nextStatus: 'canceled', reason: 'Cliente desistiu' },
  });
  expect(cancelRes.status()).toBe(200);

  // Order 4: historical delivery order in Store A1 backdated 4 days ago via PostgREST service role
  const order4 = await createPublicOrder(request, tenantSlug, store1Slug, setup1, {
    fulfillmentType: 'delivery',
    customerName: 'Cliente Historico',
    paymentMethod: 'pix',
  });
  const fourDaysAgo = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString();
  const patchHist = await request.patch(`${restCommercial}/orders?id=eq.${order4.id}`, {
    headers: {
      authorization: `Bearer ${process.env.GEO_SERVICE}`,
      apikey: process.env.GEO_SERVICE,
      'content-type': 'application/json',
    },
    data: { created_at: fourDaysAgo, updated_at: fourDaysAgo },
  });
  expect(patchHist.ok()).toBe(true);

  // Order in Store A2 (delivery, 3100 cents) -> must stay isolated to Store A2
  await createPublicOrder(request, tenantSlug, store2Slug, setup2, {
    fulfillmentType: 'delivery',
    customerName: 'Cliente Filial',
    paymentMethod: 'pix',
  });

  // 3) Grant driverUser 'driver' role on Store A1 to verify RBAC blocking later
  const serviceJwt = process.env.GEO_SERVICE;
  const driverRolesRes = await request.get(`${restCommercial}/roles?code=eq.driver&select=id`, {
    headers: { authorization: `Bearer ${serviceJwt}`, apikey: serviceJwt },
  });
  expect(driverRolesRes.ok()).toBe(true);
  const driverRoleId = (await driverRolesRes.json())[0].id;
  await request.post(`${restCommercial}/profiles`, {
    headers: { authorization: `Bearer ${serviceJwt}`, apikey: serviceJwt, Prefer: 'return=minimal' },
    data: { id: driverUser.id, email: driverUser.email, full_name: 'Entregador Teste' },
  });
  const tmRes = await request.post(`${restCommercial}/tenant_memberships`, {
    headers: { authorization: `Bearer ${serviceJwt}`, apikey: serviceJwt, Prefer: 'return=minimal' },
    data: {
      id: crypto.randomUUID(),
      tenant_id: tenantId,
      user_id: driverUser.id,
      role_id: driverRoleId,
      status: 'active',
    },
  });
  expect(tmRes.status()).toBe(201);
  const smRes = await request.post(`${restCommercial}/store_memberships`, {
    headers: { authorization: `Bearer ${serviceJwt}`, apikey: serviceJwt, Prefer: 'return=minimal' },
    data: {
      store_id: store1Id,
      user_id: driverUser.id,
      role_id: driverRoleId,
      status: 'active',
    },
  });
  expect(smRes.status()).toBe(201);
  const driverToken = await passwordLogin(request, driverUser.email, driverUser.password);

  // Direct API RBAC check: driver lacks orders:view -> 403
  const driverDashApi = await request.get(`${api}/orders/dashboard?period=7d`, {
    headers: authHeaders(driverToken, tenantId, store1Id),
  });
  expect(driverDashApi.status()).toBe(403);

  // 4) Owner UI flow on /dashboard (desktop 1280x800)
  await page.setViewportSize({ width: 1280, height: 800 });
  await uiLogin(page, owner.email, owner.password);
  await page.getByRole('button', { name: /Loja Principal/ }).click();

  // Ensure Store A1 is selected (default 7d): 4 total (2 eligible today + 1 historical + 1 canceled)
  // Eligible total = 3100 + 2500 + 3100 = 8700 -> R$ 87,00; avg = 8700 / 3 = 2900 -> R$ 29,00
  await expect(page.getByTestId('kpi-total-orders')).toHaveText('4');
  expect(normalizeSpace(await page.getByTestId('kpi-eligible-total').textContent())).toBe('R$ 87,00');
  expect(normalizeSpace(await page.getByTestId('kpi-average-ticket').textContent())).toBe('R$ 29,00');
  expect(normalizeSpace(await page.getByTestId('kpi-fulfillment').textContent())).toBe('3 / 1');
  expect(normalizeSpace(await page.getByTestId('financial-pending').textContent())).toBe('R$ 87,00');
  expect(normalizeSpace(await page.getByTestId('financial-paid').textContent())).toBe('R$ 0,00');
  expect(normalizeSpace(await page.getByTestId('financial-canceled').textContent())).toBe('R$ 31,00');
  await expect(page.getByText(/permanecem com pagamento pendente/i)).toBeVisible();

  // Switch period to 'Hoje': 3 orders (Order 1 pending 3100, Order 2 delivered 2500, Order 3 canceled 3100)
  // Eligible = 5600 -> R$ 56,00; avg = 2800 -> R$ 28,00
  await page.getByRole('button', { name: 'Hoje', exact: true }).click();
  await expect(page.getByTestId('kpi-total-orders')).toHaveText('3');
  expect(normalizeSpace(await page.getByTestId('kpi-eligible-total').textContent())).toBe('R$ 56,00');
  expect(normalizeSpace(await page.getByTestId('kpi-average-ticket').textContent())).toBe('R$ 28,00');

  // Switch period to '30 dias': 4 orders
  await page.getByRole('button', { name: '30 dias', exact: true }).click();
  await expect(page.getByTestId('kpi-total-orders')).toHaveText('4');

  // 5) Error & recovery test
  let failOnce = true;
  await page.route('**/api/orders/dashboard*', async (route) => {
    if (failOnce) {
      failOnce = false;
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Falha simulada no servidor' }),
      });
      return;
    }
    await route.continue();
  });
  await expect(page.getByRole('button', { name: 'Atualizar', exact:true })).toHaveCount(0);
  await expect(
    page.getByRole('alert').filter({ hasText: 'Falha simulada no servidor' }),
  ).toBeVisible({ timeout: 30000 });
  await page.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(page.getByTestId('kpi-total-orders')).toHaveText('4');
  await page.unroute('**/api/orders/dashboard*');
  await page.route('**/*', localOnly);

  // 6) Switch to Store A2 -> isolated metrics (1 order, R$ 31,00)
  await page.getByRole('button', { name: /Loja Filial/ }).click();
  await expect(page.getByTestId('kpi-total-orders')).toHaveText('1');
  expect(normalizeSpace(await page.getByTestId('kpi-eligible-total').textContent())).toBe('R$ 31,00');
  expect(normalizeSpace(await page.getByTestId('kpi-average-ticket').textContent())).toBe('R$ 31,00');

  // 7) Switch to Store A3 (empty) -> empty state shown cleanly
  await page.getByRole('button', { name: /Loja Vazia/ }).click();
  await expect(page.getByTestId('kpi-total-orders')).toHaveText('0');
  await expect(
    page.getByText('Nenhum pedido registrado neste período para esta loja.'),
  ).toBeVisible();

  // 8) Mobile responsiveness check (390x844)
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: /Loja Principal/ }).click();
  await expect(page.getByTestId('kpi-total-orders')).toHaveText('4');
  const hasHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth,
  );
  expect(hasHorizontalOverflow).toBe(false);

  // 9) Driver UI RBAC check: sign out and login as driver -> commercial dashboard hidden + notice shown
  await page.context().clearCookies();
  await page.evaluate(async () => {
    localStorage.clear();
  });
  await uiLogin(page, driverUser.email, driverUser.password);
  await expect(page.getByTestId('kpi-total-orders')).toHaveCount(0);
  await expect(
    page.getByText(/disponíveis apenas para perfis com permissão gerencial/i),
  ).toBeVisible();
});

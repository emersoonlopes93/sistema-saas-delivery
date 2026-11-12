const { test, expect } = require('@playwright/test');
const crypto = require('node:crypto');
const fs = require('node:fs');

const api = 'http://127.0.0.1:3001/api';
const authProxy = 'http://127.0.0.1:55443/auth/v1';
const authDirect = process.env.GEO_GOTRUE_DIRECT_URL || 'http://127.0.0.1:55441';
const restCommercial = `http://127.0.0.1:${process.env.GEO_REST_PORT || '55444'}`;

const localOnly = (route) =>
  ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname)
    ? route.continue()
    : route.abort('blockedbyclient');

const unique = (prefix) => `${prefix}-${crypto.randomBytes(4).toString('hex')}`;

const authHeaders = (token, tenant, store) => ({
  authorization: `Bearer ${token}`,
  'x-tenant-id': tenant,
  'x-store-id': store,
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
        description: 'Produto P3C',
        status: 'draft',
        position: 0,
      },
    })
  ).json();

  const variant = await (
    await request.post(`${api}/catalog/products/${prod.id}/variants`, {
      headers,
      data: { name: 'Especial', sku: null, price_cents: 2900, active: true, position: 0 },
    })
  ).json();

  const pub = await request.post(`${api}/catalog/products/${prod.id}/publish`, {
    headers,
    data: {},
  });
  expect(pub.status()).toBe(201);

  const placeDeliveryOrder = async (customerName) => {
    const res = await request.post(`${api}/public/menu/${tenantSlug}/${storeSlug}/orders`, {
      data: {
        idempotencyKey: crypto.randomUUID(),
        expectedSubtotalCents: 2900,
        customer: { name: customerName, phone: '11999990000' },
        fulfillmentType: 'delivery',
        deliveryZoneId: zone.id,
        deliveryAddress: {
          zipCode: '01310-100',
          street: 'Av. Paulista',
          number: '1000',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
        },
        paymentMethod: 'pix',
        items: [{ productId: prod.id, variantId: variant.id, quantity: 1, selections: [] }],
      },
    });
    expect(res.status()).toBe(201);
    return res.json();
  };

  const placePickupOrder = async (customerName) => {
    const res = await request.post(`${api}/public/menu/${tenantSlug}/${storeSlug}/orders`, {
      data: {
        idempotencyKey: crypto.randomUUID(),
        expectedSubtotalCents: 2900,
        customer: { name: customerName, phone: '11999990000' },
        fulfillmentType: 'pickup',
        paymentMethod: 'card',
        items: [{ productId: prod.id, variantId: variant.id, quantity: 1, selections: [] }],
      },
    });
    expect(res.status()).toBe(201);
    return res.json();
  };

  return { placeDeliveryOrder, placePickupOrder };
}

test('P3C Acompanhamento de Entrega e Experiência do Cliente: timeline, eventos P3B sem PII, entrega e retirada, 404 vs falha transitória, isolamento e atualização sem reload', async ({
  request,
  browser,
}) => {
  const [ownerAUser, , ownerBUser] = JSON.parse(
    fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'),
  );
  const ownerAToken = await passwordLogin(request, ownerAUser.email, ownerAUser.password);
  const ownerBToken = await passwordLogin(request, ownerBUser.email, ownerBUser.password);

  // 1. Setup Tenant A and Tenant B
  const tenantASlug = unique('p3c-ta');
  const storeA1Slug = unique('p3c-a1');
  const onboardA = await (
    await request.post(`${api}/onboarding`, {
      headers: { authorization: `Bearer ${ownerAToken}` },
      data: {
        tenant: { name: 'Empresa Tracking A', slug: tenantASlug },
        store: {
          name: 'Pizzaria A1 Centro',
          slug: storeA1Slug,
          phone: '11999991111',
          address: { city: 'São Paulo', state: 'SP' },
        },
      },
    })
  ).json();

  const tenantBSlug = unique('p3c-tb');
  const storeB1Slug = unique('p3c-b1');
  const onboardB = await (
    await request.post(`${api}/onboarding`, {
      headers: { authorization: `Bearer ${ownerBToken}` },
      data: {
        tenant: { name: 'Empresa Tracking B', slug: tenantBSlug },
        store: {
          name: 'Hamburgueria B1',
          slug: storeB1Slug,
          phone: '11999993333',
          address: { city: 'Santos', state: 'SP' },
        },
      },
    })
  ).json();

  // Create two drivers on Store A1
  const serviceJwt = process.env.GEO_SERVICE;
  const ROLE_DRIVER = 'a0000000-0000-0000-0000-000000000008';

  const createDriver = async (prefix, fullName) => {
    const userEmail = `${unique(prefix)}@example.invalid`;
    const userPw = 'DriverPass!123';
    const uRes = await request.post(`${authDirect}/admin/users`, {
      headers: { authorization: `Bearer ${serviceJwt}` },
      data: { email: userEmail, password: userPw, email_confirm: true },
    });
    expect(uRes.status()).toBe(200);
    const created = await uRes.json();
    const userId = created.user?.id || created.id;

    await request.post(`${restCommercial}/profiles`, {
      headers: { authorization: `Bearer ${serviceJwt}`, Prefer: 'return=minimal' },
      data: { id: userId, email: userEmail, full_name: fullName },
    });
    await request.post(`${restCommercial}/tenant_memberships`, {
      headers: { authorization: `Bearer ${serviceJwt}`, Prefer: 'return=minimal' },
      data: {
        id: crypto.randomUUID(),
        tenant_id: onboardA.tenant.id,
        user_id: userId,
        role_id: ROLE_DRIVER,
        status: 'active',
      },
    });
    await request.post(`${restCommercial}/store_memberships`, {
      headers: { authorization: `Bearer ${serviceJwt}`, Prefer: 'return=minimal' },
      data: {
        store_id: onboardA.store.id,
        user_id: userId,
        role_id: ROLE_DRIVER,
        status: 'active',
      },
    });

    return {
      userId,
      fullName,
      email: userEmail,
      token: await passwordLogin(request, userEmail, userPw),
    };
  };

  const driver1 = await createDriver('drv1-p3c', 'Carlos Eduardo Motorista');
  const driver2 = await createDriver('drv2-p3c', 'Mariana Souza Entregadora');

  // 2. Create catalog and orders in Store A1 and Store B1
  const catalogA1 = await setupStoreCatalog(
    request,
    ownerAToken,
    onboardA.tenant.id,
    tenantASlug,
    onboardA.store.id,
    storeA1Slug,
  );
  const catalogB1 = await setupStoreCatalog(
    request,
    ownerBToken,
    onboardB.tenant.id,
    tenantBSlug,
    onboardB.store.id,
    storeB1Slug,
  );

  const deliveryOrder = await catalogA1.placeDeliveryOrder('ClienteDeliveryP3C');
  const pickupOrder = await catalogA1.placePickupOrder('ClientePickupP3C');
  const canceledOrder = await catalogA1.placeDeliveryOrder('ClienteCancelP3C');
  const otherTenantOrder = await catalogB1.placeDeliveryOrder('ClienteTenantBP3C');

  const ownerHeadersA1 = authHeaders(ownerAToken, onboardA.tenant.id, onboardA.store.id);

  // 3. API security & isolation checks
  expect((await request.get(`${api}/public/orders/not-a-uuid`)).status()).toBe(400);
  expect(
    (await request.get(`${api}/public/orders/00000000-0000-4000-8000-999999999999`)).status(),
  ).toBe(404);

  const publicResA = await request.get(`${api}/public/orders/${deliveryOrder.publicToken}`);
  expect(publicResA.status()).toBe(200);
  const publicBodyA = await publicResA.json();
  expect(publicBodyA.publicToken).toBe(deliveryOrder.publicToken);
  expect(publicBodyA.storeName).toBe('Pizzaria A1 Centro');
  expect(JSON.stringify(publicBodyA)).not.toContain(otherTenantOrder.publicToken);
  expect(JSON.stringify(publicBodyA)).not.toContain('Hamburgueria B1');
  expect(JSON.stringify(publicBodyA)).not.toContain('ClienteDeliveryP3C');
  expect(JSON.stringify(publicBodyA)).not.toContain('11999990000');
  expect(JSON.stringify(publicBodyA)).not.toContain('Av. Paulista');
  expect(JSON.stringify(publicBodyA)).not.toContain(onboardA.tenant.id);

  // 4. Browser Test: 404 Non-existent Token vs Transient Failure (503) & Recovery
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.route('**/*', localOnly);

  try {
    // 4a. Non-existent token shows 404 error and does NOT poll
    let notFoundHits = 0;
    await page.route('**/api/public/orders/00000000-0000-4000-8000-999999999999', async (route) => {
      notFoundHits += 1;
      await route.continue();
    });

    await page.goto('http://localhost:3002/order/00000000-0000-4000-8000-999999999999');
    await expect(page.getByTestId('tracking-not-found-error')).toBeVisible();
    await expect(page.getByText('Link de pedido não localizado')).toBeVisible();
    await page.waitForTimeout(3800);
    expect(notFoundHits).toBe(1);

    // 4b. Transient 503 failure on initial load triggers bounded retries, shows transient error, then recovers on retry
    let failInitialPickup = true;
    let pickupTransientHits = 0;
    await page.route(`**/api/public/orders/${pickupOrder.publicToken}`, async (route) => {
      if (failInitialPickup) {
        pickupTransientHits += 1;
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'Service Unavailable' }),
        });
        return;
      }
      await route.continue();
    });

    await page.goto(`http://localhost:3002/order/${pickupOrder.publicToken}`);
    await expect(page.getByTestId('tracking-transient-error')).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Conexão temporariamente indisponível')).toBeVisible();
    expect(pickupTransientHits).toBe(3); // 1 initial + 2 bounded retries

    failInitialPickup = false;
    await page.getByTestId('tracking-retry-button').click();

    // 5. Pickup Order Flow: 5 steps, no driver section, automatic updates without reload, stops polling on delivered
    await expect(page.getByRole('heading', { name: `Pedido #${pickupOrder.orderNumber}` })).toBeVisible();
    await expect(page.getByText('Retirada no balcão', { exact: true })).toBeVisible();
    await expect(page.getByTestId('tracking-delivery-status')).toHaveCount(0);
    await expect(page.getByTestId('timeline-step-dispatched')).toHaveCount(0);
    await expect(page.getByTestId('timeline-step-ready')).toBeVisible();

    for (const [expectedStatus, nextStatus] of [
      ['pending', 'accepted'],
      ['accepted', 'preparing'],
      ['preparing', 'ready'],
    ]) {
      const r = await request.patch(`${api}/orders/${pickupOrder.id}/status`, {
        headers: ownerHeadersA1,
        data: { expectedStatus, nextStatus },
      });
      expect(r.status()).toBe(200);
    }

    await expect(page.getByTestId('tracking-headline')).toHaveText('Pronto para retirada na loja!', {
      timeout: 10000,
    });
    await expect(page.getByTestId('tracking-status-badge')).toHaveText('Pronto para retirada');

    const completePickup = await request.patch(`${api}/orders/${pickupOrder.id}/status`, {
      headers: ownerHeadersA1,
      data: { expectedStatus: 'ready', nextStatus: 'delivered' },
    });
    expect(completePickup.status()).toBe(200);

    await expect(page.getByTestId('tracking-headline')).toHaveText('Pedido retirado com sucesso', {
      timeout: 10000,
    });
    await expect(page.getByTestId('tracking-auto-refresh-badge')).toHaveText('Pedido finalizado');

    // 6. Delivery Order Flow + P3B Driver Assignment, Reassignment & Mid-Flight Transient Warning
    await page.goto(`http://localhost:3002/order/${deliveryOrder.publicToken}`);
    await expect(
      page.getByRole('heading', { name: `Pedido #${deliveryOrder.orderNumber}` }),
    ).toBeVisible();
    await expect(page.getByText('Entrega a domicílio', { exact: true })).toBeVisible();
    await expect(page.getByTestId('tracking-delivery-status')).toContainText(
      'Aguardando atribuição de entregador',
    );
    await expect(page.getByTestId('timeline-step-dispatched')).toBeVisible();

    // Advance deliveryOrder to ready
    for (const [expectedStatus, nextStatus] of [
      ['pending', 'accepted'],
      ['accepted', 'preparing'],
      ['preparing', 'ready'],
    ]) {
      const r = await request.patch(`${api}/orders/${deliveryOrder.id}/status`, {
        headers: ownerHeadersA1,
        data: { expectedStatus, nextStatus },
      });
      expect(r.status()).toBe(200);
    }

    await expect(page.getByTestId('tracking-headline')).toHaveText('Pedido pronto para envio', {
      timeout: 10000,
    });

    // Assign driver1 (Carlos Eduardo Motorista) -> customer sees ONLY 'Carlos' without reload
    const assign1 = await request.post(`${api}/deliveries/orders/${deliveryOrder.id}/assign`, {
      headers: ownerHeadersA1,
      data: { driverId: driver1.userId, expectedAssignmentVersion: 0 },
    });
    expect(assign1.status()).toBe(201);

    await expect(page.getByTestId('tracking-delivery-status')).toContainText('Entregador: Carlos', {
      timeout: 10000,
    });
    await expect(page.getByTestId('tracking-delivery-status')).not.toContainText('Motorista');
    await expect(page.getByTestId('tracking-delivery-status')).not.toContainText(driver1.email);
    await expect(page.getByTestId('tracking-history-driver-assigned')).toContainText(
      'Entregador vinculado (Carlos)',
    );

    // Reassign to driver2 (Mariana Souza Entregadora) -> customer sees 'Mariana' without reload, no internal reassignment log leaked
    const assign2 = await request.post(`${api}/deliveries/orders/${deliveryOrder.id}/assign`, {
      headers: ownerHeadersA1,
      data: {
        driverId: driver2.userId,
        expectedAssignmentVersion: 1,
        reason: 'Reatribuição interna confidencial',
      },
    });
    expect(assign2.status()).toBe(201);

    await expect(page.getByTestId('tracking-delivery-status')).toContainText(
      'Entregador: Mariana',
      { timeout: 10000 },
    );
    await expect(page.locator('body')).not.toContainText('Reatribuição interna confidencial');
    await expect(page.locator('body')).not.toContainText('Entregadora');

    // Simulate transient network drop while order is already displayed -> keeps order on screen & shows warning banner
    let failMidFlight = true;
    await page.route(`**/api/public/orders/${deliveryOrder.publicToken}`, async (route) => {
      if (failMidFlight) {
        await route.fulfill({ status: 502, body: 'Bad Gateway' });
        return;
      }
      await route.continue();
    });

    await expect(page.getByTestId('tracking-connection-warning')).toBeVisible({ timeout: 15000 });
    await expect(
      page.getByRole('heading', { name: `Pedido #${deliveryOrder.orderNumber}` }),
    ).toBeVisible();
    await expect(page.getByTestId('tracking-delivery-status')).toContainText('Entregador: Mariana');

    failMidFlight = false;
    await expect(page.getByTestId('tracking-connection-warning')).toHaveCount(0, {
      timeout: 10000,
    });

    // Driver 2 progresses ready -> dispatched
    const dispatchRes = await request.patch(
      `${api}/deliveries/orders/${deliveryOrder.id}/status`,
      {
        headers: authHeaders(driver2.token, onboardA.tenant.id, onboardA.store.id),
        data: { expectedStatus: 'ready', nextStatus: 'dispatched' },
      },
    );
    expect(dispatchRes.status()).toBe(200);

    await expect(page.getByTestId('tracking-headline')).toHaveText(
      'Seu pedido saiu para entrega!',
      { timeout: 10000 },
    );
    await expect(page.getByTestId('tracking-status-badge')).toHaveText('Saiu para entrega');
    await expect(page.getByTestId('tracking-description')).toContainText('Entregador: Mariana');

    // Driver 2 progresses dispatched -> delivered
    const deliverRes = await request.patch(
      `${api}/deliveries/orders/${deliveryOrder.id}/status`,
      {
        headers: authHeaders(driver2.token, onboardA.tenant.id, onboardA.store.id),
        data: { expectedStatus: 'dispatched', nextStatus: 'delivered' },
      },
    );
    expect(deliverRes.status()).toBe(200);

    await expect(page.getByTestId('tracking-headline')).toHaveText('Pedido entregue com sucesso', {
      timeout: 10000,
    });
    await expect(page.getByTestId('tracking-auto-refresh-badge')).toHaveText('Pedido finalizado');

    // Verify polling stops once order is delivered
    let postDeliveredHits = 0;
    await page.unroute(`**/api/public/orders/${deliveryOrder.publicToken}`);
    await page.route(`**/api/public/orders/${deliveryOrder.publicToken}`, async (route) => {
      postDeliveredHits += 1;
      await route.continue();
    });
    await page.waitForTimeout(4000);
    expect(postDeliveredHits).toBe(0);

    // 7. Canceled Order Flow: displays cancellation reason and stops polling
    const cancelRes = await request.patch(`${api}/orders/${canceledOrder.id}/cancel`, {
      headers: ownerHeadersA1,
      data: {
        expectedStatus: 'pending',
        nextStatus: 'canceled',
        reason: 'Forno em manutenção',
      },
    });
    expect(cancelRes.status()).toBe(200);

    await page.goto(`http://localhost:3002/order/${canceledOrder.publicToken}`);
    await expect(page.getByTestId('tracking-headline')).toHaveText('Pedido cancelado');
    await expect(page.getByTestId('tracking-description')).toContainText(
      'Motivo: Forno em manutenção',
    );
    await expect(page.getByTestId('tracking-auto-refresh-badge')).toHaveText('Pedido finalizado');
  } finally {
    await context.close();
  }
});


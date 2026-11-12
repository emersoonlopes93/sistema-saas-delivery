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
        description: 'Produto P3B',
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

  const pub = await request.post(`${api}/catalog/products/${prod.id}/publish`, {
    headers,
    data: {},
  });
  expect(pub.status()).toBe(201);

  const placeDeliveryOrder = async (customerName) => {
    const res = await request.post(`${api}/public/menu/${tenantSlug}/${storeSlug}/orders`, {
      data: {
        idempotencyKey: crypto.randomUUID(),
        expectedSubtotalCents: 2500,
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
        expectedSubtotalCents: 2500,
        customer: { name: customerName, phone: '11999990000' },
        fulfillmentType: 'pickup',
        paymentMethod: 'pix',
        items: [{ productId: prod.id, variantId: variant.id, quantity: 1, selections: [] }],
      },
    });
    expect(res.status()).toBe(201);
    return res.json();
  };

  return { placeDeliveryOrder, placePickupOrder };
}

test('P3B Gestão de Entregadores e Atribuição de Pedidos: atribuição, reatribuição, concorrência, RBAC, isolamento multiloja/multitenant e fluxo do entregador', async ({
  request,
  browser,
}) => {
  const [ownerAUser, , ownerBUser] = JSON.parse(
    fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'),
  );
  const ownerAToken = await passwordLogin(request, ownerAUser.email, ownerAUser.password);
  const ownerBToken = await passwordLogin(request, ownerBUser.email, ownerBUser.password);

  // 1. Setup Tenant A (Loja 1 + Loja 2) and Tenant B (Loja B1)
  const tenantASlug = unique('p3b-ta');
  const storeA1Slug = unique('p3b-a1');
  const onboardA = await (
    await request.post(`${api}/onboarding`, {
      headers: { authorization: `Bearer ${ownerAToken}` },
      data: {
        tenant: { name: 'Empresa Delivery A', slug: tenantASlug },
        store: {
          name: 'Loja A1 Centro',
          slug: storeA1Slug,
          phone: '11999991111',
          address: { city: 'São Paulo', state: 'SP' },
        },
      },
    })
  ).json();

  const storeA2Slug = unique('p3b-a2');
  const storeA2Res = await request.post(`${api}/stores`, {
    headers: { authorization: `Bearer ${ownerAToken}`, 'x-tenant-id': onboardA.tenant.id },
    data: {
      name: 'Loja A2 Jardins',
      slug: storeA2Slug,
      phone: '11999992222',
      address: { city: 'São Paulo', state: 'SP' },
    },
  });
  expect(storeA2Res.status()).toBe(201);
  const storeA2 = await storeA2Res.json();

  const tenantBSlug = unique('p3b-tb');
  const storeB1Slug = unique('p3b-b1');
  const onboardB = await (
    await request.post(`${api}/onboarding`, {
      headers: { authorization: `Bearer ${ownerBToken}` },
      data: {
        tenant: { name: 'Empresa Delivery B', slug: tenantBSlug },
        store: {
          name: 'Loja B1 Santos',
          slug: storeB1Slug,
          phone: '11999993333',
          address: { city: 'Santos', state: 'SP' },
        },
      },
    })
  ).json();

  // Create scoped users (driver1 & driver2 & kitchen1 on Store A1, driverA2 on Store A2, driverB1 on Store B1)
  const serviceJwt = process.env.GEO_SERVICE;
  const createScopedUser = async (prefix, fullName, tenantId, storeId, roleId) => {
    const userEmail = `${unique(prefix)}@example.invalid`;
    const userPw = 'DriverPass!123';
    const uRes = await request.post(`${authDirect}/admin/users`, {
      headers: { authorization: `Bearer ${serviceJwt}` },
      data: { email: userEmail, password: userPw, email_confirm: true },
    });
    expect(uRes.status()).toBe(200);
    const created = await uRes.json();
    const userId = created.user?.id || created.id;

    const pRes = await request.post(`${restCommercial}/profiles`, {
      headers: { authorization: `Bearer ${serviceJwt}`, Prefer: 'return=minimal' },
      data: { id: userId, email: userEmail, full_name: fullName },
    });
    expect(pRes.status()).toBe(201);

    const membershipId = crypto.randomUUID();
    const tmRes = await request.post(`${restCommercial}/tenant_memberships`, {
      headers: { authorization: `Bearer ${serviceJwt}`, Prefer: 'return=minimal' },
      data: {
        id: membershipId,
        tenant_id: tenantId,
        user_id: userId,
        role_id: roleId,
        status: 'active',
      },
    });
    expect(tmRes.status()).toBe(201);

    const smRes = await request.post(`${restCommercial}/store_memberships`, {
      headers: { authorization: `Bearer ${serviceJwt}`, Prefer: 'return=minimal' },
      data: { store_id: storeId, user_id: userId, role_id: roleId, status: 'active' },
    });
    expect(smRes.status()).toBe(201);

    return {
      userId,
      membershipId,
      fullName,
      email: userEmail,
      password: userPw,
      token: await passwordLogin(request, userEmail, userPw),
    };
  };

  const ROLE_KITCHEN = 'a0000000-0000-0000-0000-000000000007';
  const ROLE_DRIVER = 'a0000000-0000-0000-0000-000000000008';

  const driver1 = await createScopedUser(
    'drv1-a1',
    'Motorista 1 A1',
    onboardA.tenant.id,
    onboardA.store.id,
    ROLE_DRIVER,
  );
  const driver2 = await createScopedUser(
    'drv2-a1',
    'Motorista 2 A1',
    onboardA.tenant.id,
    onboardA.store.id,
    ROLE_DRIVER,
  );
  const driverA2 = await createScopedUser(
    'drv-a2',
    'Motorista Loja A2',
    onboardA.tenant.id,
    storeA2.id,
    ROLE_DRIVER,
  );
  const driverB1 = await createScopedUser(
    'drv-b1',
    'Motorista Tenant B',
    onboardB.tenant.id,
    onboardB.store.id,
    ROLE_DRIVER,
  );
  const kitchen1 = await createScopedUser(
    'kit-a1',
    'Cozinha A1',
    onboardA.tenant.id,
    onboardA.store.id,
    ROLE_KITCHEN,
  );

  // 2. Create catalog and orders in Store A1
  const catalogA1 = await setupStoreCatalog(
    request,
    ownerAToken,
    onboardA.tenant.id,
    tenantASlug,
    onboardA.store.id,
    storeA1Slug,
  );
  const deliveryOrder1 = await catalogA1.placeDeliveryOrder('ClienteDelivery1');
  const pickupOrder1 = await catalogA1.placePickupOrder('ClientePickup1');
  const deliveryOrder2 = await catalogA1.placeDeliveryOrder('ClienteDelivery2');

  const ownerHeadersA1 = authHeaders(ownerAToken, onboardA.tenant.id, onboardA.store.id);

  // 3. Security & validation checks before advancing orders
  // Pending delivery order cannot be assigned yet (409)
  expect(
    (
      await request.post(`${api}/deliveries/orders/${deliveryOrder1.id}/assign`, {
        headers: ownerHeadersA1,
        data: { driverId: driver1.userId, expectedAssignmentVersion: 0 },
      })
    ).status(),
  ).toBe(409);

  // Advance deliveryOrder1, pickupOrder1, deliveryOrder2 to 'ready'
  for (const ord of [deliveryOrder1, pickupOrder1, deliveryOrder2]) {
    for (const [expectedStatus, nextStatus] of [
      ['pending', 'accepted'],
      ['accepted', 'preparing'],
      ['preparing', 'ready'],
    ]) {
      const r = await request.patch(`${api}/orders/${ord.id}/status`, {
        headers: ownerHeadersA1,
        data: { expectedStatus, nextStatus },
      });
      expect(r.status()).toBe(200);
    }
  }

  // Pickup order cannot receive driver (400)
  expect(
    (
      await request.post(`${api}/deliveries/orders/${pickupOrder1.id}/assign`, {
        headers: ownerHeadersA1,
        data: { driverId: driver1.userId, expectedAssignmentVersion: 0 },
      })
    ).status(),
  ).toBe(400);

  // Delivery order in 'ready' without assigned driver cannot transition to 'dispatched' (400)
  expect(
    (
      await request.patch(`${api}/deliveries/orders/${deliveryOrder1.id}/status`, {
        headers: ownerHeadersA1,
        data: { expectedStatus: 'ready', nextStatus: 'dispatched' },
      })
    ).status(),
  ).toBe(400);

  // Kitchen user blocked from /deliveries/overview and /deliveries/orders/:id/assign (403)
  expect(
    (
      await request.get(`${api}/deliveries/overview`, {
        headers: authHeaders(kitchen1.token, onboardA.tenant.id, onboardA.store.id),
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.post(`${api}/deliveries/orders/${deliveryOrder1.id}/assign`, {
        headers: authHeaders(kitchen1.token, onboardA.tenant.id, onboardA.store.id),
        data: { driverId: driver1.userId, expectedAssignmentVersion: 0 },
      })
    ).status(),
  ).toBe(403);

  // Driver cannot assign orders or list all store drivers (403)
  expect(
    (
      await request.post(`${api}/deliveries/orders/${deliveryOrder1.id}/assign`, {
        headers: authHeaders(driver1.token, onboardA.tenant.id, onboardA.store.id),
        data: { driverId: driver1.userId, expectedAssignmentVersion: 0 },
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.get(`${api}/deliveries/drivers`, {
        headers: authHeaders(driver1.token, onboardA.tenant.id, onboardA.store.id),
      })
    ).status(),
  ).toBe(403);

  // Cross-store driver (driverA2) and cross-tenant driver (driverB1) rejected on assignment in Store A1 (403)
  expect(
    (
      await request.post(`${api}/deliveries/orders/${deliveryOrder1.id}/assign`, {
        headers: ownerHeadersA1,
        data: { driverId: driverA2.userId, expectedAssignmentVersion: 0 },
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.post(`${api}/deliveries/orders/${deliveryOrder1.id}/assign`, {
        headers: ownerHeadersA1,
        data: { driverId: driverB1.userId, expectedAssignmentVersion: 0 },
      })
    ).status(),
  ).toBe(403);

  // Cross-store driver (driverA2) cannot access Store A1 overview (403)
  expect(
    (
      await request.get(`${api}/deliveries/overview`, {
        headers: authHeaders(driverA2.token, onboardA.tenant.id, onboardA.store.id),
      })
    ).status(),
  ).toBe(403);

  // 4. Owner UI: Assign driver1 directly from /orders Kanban, then verify & reassign to driver2 in /deliveries
  const ownerContext = await browser.newContext();
  const ownerPage = await ownerContext.newPage();
  await ownerPage.route('**/*', localOnly);
  try {
    await ownerPage.goto('http://localhost:3000/login');
    await ownerPage.waitForFunction(
      () => document.querySelector('form[data-hydrated="true"]') !== null,
    );
    await ownerPage.getByLabel('E-mail').fill(ownerAUser.email);
    await ownerPage.getByLabel(/^Senha/).fill(ownerAUser.password);
    await ownerPage.getByRole('button', { name: 'Entrar no Sistema' }).click();
    await expect(ownerPage).toHaveURL(/\/dashboard/);

    await ownerPage.goto('http://localhost:3000/orders');
    await expect(ownerPage.locator('#shell-store')).toHaveValue(onboardA.store.id);

    // Pickup card must NOT show 'Atribuir entregador'
    const pickupCard = ownerPage
      .locator('div.space-y-3.p-4:visible')
      .filter({ hasText: 'ClientePickup1 · Retirada' });
    await expect(pickupCard).toBeVisible();
    await expect(pickupCard.getByRole('button', { name: /Atribuir entregador|Reatribuir/ })).toHaveCount(0);

    // Delivery 1 card shows 'Sem entregador' and 'Atribuir entregador'
    const delivery1Card = ownerPage
      .locator('div.space-y-3.p-4:visible')
      .filter({ hasText: 'ClienteDelivery1 · Entrega' });
    await expect(delivery1Card).toBeVisible();
    await expect(delivery1Card.getByText('Sem entregador')).toBeVisible();

    await delivery1Card.getByRole('button', { name: 'Atribuir entregador' }).click();
    const assignDialog = ownerPage.getByRole('dialog');
    await expect(assignDialog).toBeVisible();

    // Only Store A1 drivers (Motorista 1 A1, Motorista 2 A1) appear in select; Store A2 driver does not
    const driverOptions = await assignDialog.locator('#assign-driver-select option').allTextContents();
    expect(driverOptions.join(' | ')).toContain('Motorista 1 A1');
    expect(driverOptions.join(' | ')).toContain('Motorista 2 A1');
    expect(driverOptions.join(' | ')).not.toContain('Motorista Loja A2');

    await assignDialog.locator('#assign-driver-select').selectOption(driver1.userId);
    await assignDialog.getByRole('button', { name: 'Confirmar atribuição' }).click();
    await expect(assignDialog).toHaveCount(0);

    // Verify badge on /orders and persistence after reload
    await expect(delivery1Card.getByText('Entregador: Motorista 1 A1')).toBeVisible();
    await ownerPage.reload();
    const reloadedCard = ownerPage
      .locator('div.space-y-3.p-4:visible')
      .filter({ hasText: 'ClienteDelivery1 · Entrega' });
    await expect(reloadedCard.getByText('Entregador: Motorista 1 A1')).toBeVisible();

    // Concurrency check: stale expectedAssignmentVersion: 0 must return 409
    const staleConflict = await request.post(
      `${api}/deliveries/orders/${deliveryOrder1.id}/assign`,
      {
        headers: ownerHeadersA1,
        data: { driverId: driver2.userId, expectedAssignmentVersion: 0 },
      },
    );
    expect(staleConflict.status()).toBe(409);

    // Navigate to /deliveries
    await ownerPage.goto('http://localhost:3000/deliveries');
    await expect(ownerPage.getByTestId(`driver-card-${driver1.userId}`)).toBeVisible();
    await expect(ownerPage.getByTestId(`driver-card-${driver2.userId}`)).toBeVisible();

    // Delivery 2 is in 'Aguardando atribuição'; assign it to driver1
    const awaitingDel2 = ownerPage.getByTestId(`awaiting-order-${deliveryOrder2.id}`);
    await expect(awaitingDel2).toBeVisible();
    await awaitingDel2.getByRole('button', { name: 'Atribuir entregador' }).click();
    await ownerPage.locator('#assign-driver-select').selectOption(driver1.userId);
    await ownerPage.getByRole('button', { name: 'Confirmar atribuição' }).click();
    await expect(ownerPage.getByTestId(`active-delivery-${deliveryOrder2.id}`)).toBeVisible();

    // Delivery 1 is in 'Entregas em andamento'; reassign from driver1 to driver2 with reason
    const activeDel1 = ownerPage.getByTestId(`active-delivery-${deliveryOrder1.id}`);
    await expect(activeDel1).toContainText('Entregador: Motorista 1 A1');
    await activeDel1.getByRole('button', { name: 'Reatribuir' }).click();
    await ownerPage.locator('#assign-driver-select').selectOption(driver2.userId);
    await ownerPage.locator('#assign-driver-reason').fill('Troca operacional de rota');
    await ownerPage.getByRole('button', { name: 'Confirmar reatribuição' }).click();

    await expect(activeDel1).toContainText('Entregador: Motorista 2 A1');
    await expect(ownerPage.getByText('Motorista 1 A1 → Motorista 2 A1')).toBeVisible();
    await expect(ownerPage.getByText('Motivo: Troca operacional de rota')).toBeVisible();
  } finally {
    await ownerContext.close();
  }

  // 5. Driver2 UI & Isolation: sees ONLY deliveryOrder1, progresses ready -> dispatched -> delivered
  // Backend check: driver2 cannot access deliveryOrder2 (assigned to driver1) -> 403
  expect(
    (
      await request.get(`${api}/deliveries/orders/${deliveryOrder2.id}`, {
        headers: authHeaders(driver2.token, onboardA.tenant.id, onboardA.store.id),
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.patch(`${api}/deliveries/orders/${deliveryOrder2.id}/status`, {
        headers: authHeaders(driver2.token, onboardA.tenant.id, onboardA.store.id),
        data: { expectedStatus: 'ready', nextStatus: 'dispatched' },
      })
    ).status(),
  ).toBe(403);

  const driver2Context = await browser.newContext();
  const driver2Page = await driver2Context.newPage();
  await driver2Page.route('**/*', localOnly);
  try {
    await driver2Page.goto('http://localhost:3000/login');
    await driver2Page.waitForFunction(
      () => document.querySelector('form[data-hydrated="true"]') !== null,
    );
    await driver2Page.getByLabel('E-mail').fill(driver2.email);
    await driver2Page.getByLabel(/^Senha/).fill(driver2.password);
    await driver2Page.getByRole('button', { name: 'Entrar no Sistema' }).click();
    await expect(driver2Page).toHaveURL(/\/dashboard/);

    await driver2Page.goto('http://localhost:3000/deliveries');
    const selfCard = driver2Page.getByTestId(`driver-card-${driver2.userId}`);
    await expect(selfCard).toBeVisible();
    await expect(selfCard.getByText('Disponível')).toBeVisible();

    // Driver 2 sees deliveryOrder1, does NOT see deliveryOrder2
    const myDel1 = driver2Page.getByTestId(`active-delivery-${deliveryOrder1.id}`);
    await expect(myDel1).toBeVisible();
    await expect(myDel1).toContainText('ClienteDelivery1');
    await expect(driver2Page.getByTestId(`active-delivery-${deliveryOrder2.id}`)).toHaveCount(0);

    // Step A: Advance ready -> dispatched ('Saiu para entrega')
    await myDel1.getByRole('button', { name: 'Saiu para entrega' }).click();
    await expect(myDel1.getByText('Em entrega')).toBeVisible();
    await expect(selfCard.getByText('Em rota')).toBeVisible();

    // Reload and verify persistence
    await driver2Page.reload();
    await expect(
      driver2Page.getByTestId(`active-delivery-${deliveryOrder1.id}`).getByText('Em entrega'),
    ).toBeVisible();
    await expect(
      driver2Page.getByTestId(`driver-card-${driver2.userId}`).getByText('Em rota'),
    ).toBeVisible();

    // Step B: Advance dispatched -> delivered ('Confirmar entrega')
    await driver2Page
      .getByTestId(`active-delivery-${deliveryOrder1.id}`)
      .getByRole('button', { name: 'Confirmar entrega' })
      .click();

    await expect(driver2Page.getByTestId(`completed-delivery-${deliveryOrder1.id}`)).toBeVisible();
    await expect(
      driver2Page.getByTestId(`driver-card-${driver2.userId}`).getByText('Disponível'),
    ).toBeVisible();

    // Reload and verify completed state persists
    await driver2Page.reload();
    await expect(driver2Page.getByTestId(`completed-delivery-${deliveryOrder1.id}`)).toBeVisible();
  } finally {
    await driver2Context.close();
  }

  // 6. Revocation enforcement: revoke driver1 via P3A Team endpoint -> immediate 403 on deliveries
  const revokeRes = await request.patch(`${api}/team/members/${driver1.userId}`, {
    headers: { authorization: `Bearer ${ownerAToken}`, 'x-tenant-id': onboardA.tenant.id },
    data: { roleCode: 'driver', storeIds: [], status: 'revoked' },
  });
  expect(revokeRes.status()).toBe(200);

  expect(
    (
      await request.get(`${api}/deliveries/my-orders`, {
        headers: authHeaders(driver1.token, onboardA.tenant.id, onboardA.store.id),
      })
    ).status(),
  ).toBe(403);
  expect(
    (
      await request.patch(`${api}/deliveries/orders/${deliveryOrder2.id}/status`, {
        headers: authHeaders(driver1.token, onboardA.tenant.id, onboardA.store.id),
        data: { expectedStatus: 'ready', nextStatus: 'dispatched' },
      })
    ).status(),
  ).toBe(403);
});


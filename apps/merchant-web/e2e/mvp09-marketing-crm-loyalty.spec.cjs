const { test, expect } = require('@playwright/test');
const crypto = require('node:crypto');
const fs = require('node:fs');

const api = 'http://127.0.0.1:3001/api';
const authProxy = 'http://127.0.0.1:55443/auth/v1';
const commercialRest = 'http://127.0.0.1:55444';

const PLAN_IDS = {
  enterprise: 'c0000000-0000-0000-0000-000000000003',
};

const localOnly = (route) =>
  ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname)
    ? route.continue()
    : route.abort('blockedbyclient');

const unique = (prefix) => `${prefix}-${crypto.randomBytes(4).toString('hex')}`;

const authHeaders = (token, tenant, store) => ({
  authorization: `Bearer ${token}`,
  'x-tenant-id': tenant,
  ...(store ? { 'x-store-id': store } : {}),
});

function serviceHeaders(extra = {}) {
  const key = process.env.GEO_SERVICE;
  if (!key) throw new Error('GEO_SERVICE env var required');
  return {
    apikey: key,
    authorization: `Bearer ${key}`,
    'content-type': 'application/json',
    ...extra,
  };
}

async function passwordLogin(request, email, password) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await request.post(`${authProxy}/token?grant_type=password`, {
      headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY },
      data: { email, password },
      timeout: 60000,
    });
    if (res.status() === 200) {
      return (await res.json()).access_token;
    }
    if (attempt < 2 && res.status() >= 500) {
      await new Promise((r) => setTimeout(r, 1500));
      continue;
    }
    expect(res.status()).toBe(200);
  }
}

async function upgradeTenantPlanToEnterprise(request, tenantId) {
  const res = await request.patch(
    `${commercialRest}/subscriptions?tenant_id=eq.${tenantId}`,
    {
      headers: serviceHeaders({ Prefer: 'return=representation' }),
      data: { plan_id: PLAN_IDS.enterprise },
    },
  );
  expect(res.ok()).toBe(true);
}

test('MVP-09: Cupons -> Cashback/Pontos -> Pedido público com cupom -> Pagamento credita -> Resgate no PDV -> CRM e UI', async ({
  page,
  request,
}) => {
  await page.route('**/*', localOnly);
  const users = JSON.parse(fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'));
  const owner = users[0];

  const ownerToken = await passwordLogin(request, owner.email, owner.password);

  // 1. Onboarding + Enterprise plan
  const slug = unique('mkt-loja');
  const storeSlug = unique('matriz');
  const obRes = await request.post(`${api}/onboarding`, {
    headers: { authorization: `Bearer ${ownerToken}` },
    data: {
      tenant: { name: 'Marketing Gourmet LTDA', slug },
      store: {
        name: 'Matriz Centro',
        slug: storeSlug,
        phone: '11988887777',
        address: { city: 'São Paulo', state: 'SP' },
      },
    },
  });
  expect(obRes.status()).toBe(201);
  const ob = await obRes.json();
  const tenantId = ob.tenant.id;
  const storeId = ob.store.id;

  await upgradeTenantPlanToEnterprise(request, tenantId);

  // 2. Configurar loja e criar produto publicado (R$ 100,00)
  const settingsRes = await request.put(`${api}/orders/settings`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      pickupEnabled: true,
      deliveryEnabled: false,
      cashEnabled: true,
      cardEnabled: true,
      pixEnabled: true,
      minOrderCents: 0,
      minDeliveryTimeMinutes: 20,
      maxDeliveryTimeMinutes: 40,
      deliveryFeeCents: 0,
    },
  });
  expect(settingsRes.ok()).toBe(true);

  const catRes = await request.post(`${api}/catalog/categories`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: { name: 'Combos', slug: unique('combos'), position: 0, active: true },
  });
  expect(catRes.status()).toBe(201);
  const cat = await catRes.json();

  const prodRes = await request.post(`${api}/catalog/products`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      category_id: cat.id,
      name: 'Combo Especial',
      description: 'Combo',
      status: 'draft',
      position: 0,
    },
  });
  expect(prodRes.status()).toBe(201);
  const prod = await prodRes.json();

  const varRes = await request.post(`${api}/catalog/products/${prod.id}/variants`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: { name: 'Padrão', sku: 'CMB-01', price_cents: 10000, active: true, position: 0 },
  });
  expect(varRes.status()).toBe(201);
  const variant = await varRes.json();

  const pubRes = await request.post(`${api}/catalog/products/${prod.id}/publish`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
  });
  expect(pubRes.status()).toBe(201);

  // 3. Configurar Cashback (10%, allowWithCoupon: true), Pontos (2 pts/R$, min 50) e Recompensa (100 pts = R$ 10,00)
  const cbPut = await request.put(`${api}/marketing/loyalty/cashback/settings`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      enabled: true,
      percentBps: 1000,
      maxCashbackPerOrderCents: null,
      minOrderCents: 0,
      expirationDays: 90,
      allowWithCoupon: true,
    },
  });
  expect(cbPut.status()).toBe(200);

  const ptsPut = await request.put(`${api}/marketing/loyalty/points/settings`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      enabled: true,
      pointsPerReal: 2,
      minPointsToRedeem: 50,
      expirationDays: 180,
    },
  });
  expect(ptsPut.status()).toBe(200);

  const rwRes = await request.post(`${api}/marketing/loyalty/rewards`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      name: 'Vale R$ 10,00',
      description: 'Desconto por 100 pontos',
      pointsCost: 100,
      discountCents: 1000,
      active: true,
    },
  });
  expect(rwRes.status()).toBe(201);
  const reward = await rwRes.json();

  // 4. Criar cupom PROMO20 (20%, max 2500 cents, min 5000 cents)
  const cpRes = await request.post(`${api}/marketing/coupons`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      code: 'PROMO20',
      name: 'Desconto 20%',
      discountType: 'percentage',
      discountValue: 20,
      maxDiscountCents: 2500,
      minOrderCents: 5000,
      appliesToFulfillment: 'both',
      firstOrderOnly: false,
      active: true,
    },
  });
  expect(cpRes.status()).toBe(201);

  // 5. Pedido público de retirada (pickup) com cupom PROMO20 -> subtotal 10000, desconto 2000, total 8000
  const pubOrderRes = await request.post(`${api}/public/menu/${slug}/${storeSlug}/orders`, {
    data: {
      fulfillmentType: 'pickup',
      paymentMethod: 'pix',
      expectedSubtotalCents: 10000,
      customer: { name: 'Maria Fidelidade', phone: '11999991234' },
      couponCode: 'PROMO20',
      items: [{ productId: prod.id, variantId: variant.id, quantity: 1, selections: [] }],
      idempotencyKey: crypto.randomUUID(),
    },
  });
  if (pubOrderRes.status() !== 201) {
    throw new Error(`Public order failed (${pubOrderRes.status()}): ${await pubOrderRes.text()}`);
  }
  expect(pubOrderRes.status()).toBe(201);
  const pubOrder = await pubOrderRes.json();
  const pubOrderId = pubOrder.orderId ?? pubOrder.id;
  expect(pubOrder.discountCents).toBe(2000);
  expect(pubOrder.totalCents).toBe(8000);

  // Buscar customerId criado
  const segBeforeRes = await request.get(`${api}/marketing/segments?segment=all&search=Maria`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
  });
  expect(segBeforeRes.status()).toBe(200);
  const segBefore = await segBeforeRes.json();
  expect(segBefore.items.length).toBe(1);
  const customerId = segBefore.items[0].customerId;

  // Pedido ainda pendente de pagamento -> ZERO cashback e ZERO pontos
  const walletPendingRes = await request.get(`${api}/marketing/customers/${customerId}/wallet`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
  });
  expect(walletPendingRes.status()).toBe(200);
  const walletPending = await walletPendingRes.json();
  expect(walletPending.cashbackBalanceCents).toBe(0);
  expect(walletPending.pointsBalance).toBe(0);

  // 6. Confirmar pagamento -> deve creditar 10% de 8000 = 800 cents e 80 * 2 = 160 pts
  const confirmPayRes = await request.post(`${api}/payments/${pubOrderId}/confirm`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: { idempotencyKey: crypto.randomUUID(), proofReference: 'PIX-MKT-001' },
  });
  expect(confirmPayRes.status()).toBe(201);

  const walletAfterPayRes = await request.get(`${api}/marketing/customers/${customerId}/wallet`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
  });
  expect(walletAfterPayRes.status()).toBe(200);
  const walletAfterPay = await walletAfterPayRes.json();
  expect(walletAfterPay.cashbackBalanceCents).toBe(800);
  expect(walletAfterPay.pointsBalance).toBe(160);

  // 7a. Pedido no PDV resgatando 500 cents de cashback -> desconto 500, total 9500
  const posQuoteCbRes = await request.post(`${api}/pos/quote`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      customerId,
      cashbackRedeemedCents: 500,
      items: [{ productId: prod.id, variantId: variant.id, quantity: 1, selections: [] }],
    },
  });
  expect(posQuoteCbRes.status()).toBe(201);
  const posQuoteCb = await posQuoteCbRes.json();
  expect(posQuoteCb.discountCents).toBe(500);
  expect(posQuoteCb.totalCents).toBe(9500);

  const posOrderCbRes = await request.post(`${api}/pos/orders`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      customerId,
      paymentMethod: 'pix',
      confirmPayment: true,
      cashbackRedeemedCents: 500,
      expectedTotalCents: 9500,
      items: [{ productId: prod.id, variantId: variant.id, quantity: 1, selections: [] }],
      idempotencyKey: crypto.randomUUID(),
    },
  });
  if (posOrderCbRes.status() !== 201) {
    throw new Error(`POS CB order failed (${posOrderCbRes.status()}): ${await posOrderCbRes.text()}`);
  }
  expect(posOrderCbRes.status()).toBe(201);

  // 7b. Pedido no PDV resgatando recompensa de 100 pts (R$ 10,00) -> desconto 1000, total 9000
  const posQuotePtsRes = await request.post(`${api}/pos/quote`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      customerId,
      pointsRewardId: reward.id,
      items: [{ productId: prod.id, variantId: variant.id, quantity: 1, selections: [] }],
    },
  });
  expect(posQuotePtsRes.status()).toBe(201);
  const posQuotePts = await posQuotePtsRes.json();
  expect(posQuotePts.discountCents).toBe(1000);
  expect(posQuotePts.totalCents).toBe(9000);

  const posOrderPtsRes = await request.post(`${api}/pos/orders`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      customerId,
      paymentMethod: 'pix',
      confirmPayment: true,
      pointsRewardId: reward.id,
      expectedTotalCents: 9000,
      items: [{ productId: prod.id, variantId: variant.id, quantity: 1, selections: [] }],
      idempotencyKey: crypto.randomUUID(),
    },
  });
  if (posOrderPtsRes.status() !== 201) {
    throw new Error(`POS Pts order failed (${posOrderPtsRes.status()}): ${await posOrderPtsRes.text()}`);
  }
  expect(posOrderPtsRes.status()).toBe(201);

  // Saldo final esperado:
  // Após 7a: Cashback = 800 - 500 + 950 = 1250; Pontos = 160 + 190 = 350
  // Após 7b: Cashback = 1250 + 900 = 2150; Pontos = 350 - 100 + 180 = 430
  const walletFinalRes = await request.get(`${api}/marketing/customers/${customerId}/wallet`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
  });
  expect(walletFinalRes.status()).toBe(200);
  const walletFinal = await walletFinalRes.json();
  expect(walletFinal.cashbackBalanceCents).toBe(2150);
  expect(walletFinal.pointsBalance).toBe(430);

  // 8. Validar CRM (recorrente) + campanha promocional
  const segRecRes = await request.get(`${api}/marketing/segments?segment=recurring`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
  });
  expect(segRecRes.status()).toBe(200);
  const segRec = await segRecRes.json();
  expect(segRec.items.some((i) => i.customerId === customerId && i.validOrders === 3)).toBe(true);

  const campRes = await request.post(`${api}/marketing/campaigns`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      name: 'Campanha VIP',
      segmentType: 'recurring',
      status: 'active',
    },
  });
  expect(campRes.status()).toBe(201);

  // 9. Validar UI do Painel Administrativo (/login -> /marketing -> /marketing/coupons -> /marketing/loyalty -> /marketing/segments)
  await page.goto('http://127.0.0.1:3000/login');
  await page.getByLabel('E-mail').fill(owner.email);
  await page.getByLabel('Senha').fill(owner.password);
  await page.getByRole('button', { name: /Entrar/i }).click();
  await page.waitForURL('**/dashboard', { timeout: 90000 });

  await page.goto('http://127.0.0.1:3000/marketing');
  await expect(page.locator('h1')).toContainText('Visão geral', { timeout: 60000 });

  await page.goto('http://127.0.0.1:3000/marketing/coupons');
  await expect(page.locator('text=PROMO20').first()).toBeVisible({ timeout: 60000 });

  await page.goto('http://127.0.0.1:3000/marketing/loyalty');
  await expect(page.locator('text=Vale R$ 10,00').first()).toBeVisible({ timeout: 60000 });

  await page.goto('http://127.0.0.1:3000/marketing/segments');
  await expect(page.locator('text=Maria Fidelidade').first()).toBeVisible({ timeout: 60000 });
  await expect(page.locator('text=Campanha VIP').first()).toBeVisible({ timeout: 60000 });
});


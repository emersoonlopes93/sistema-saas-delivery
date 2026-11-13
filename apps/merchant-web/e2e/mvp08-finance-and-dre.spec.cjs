const { test, expect } = require('@playwright/test');
const crypto = require('node:crypto');
const fs = require('node:fs');

const api = 'http://127.0.0.1:3001/api';
const authProxy = 'http://127.0.0.1:55443/auth/v1';
const commercialRest = 'http://127.0.0.1:55444';

const ROLE_IDS = {
  cashier: 'a0000000-0000-0000-0000-000000000005',
};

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

test('MVP-08: Despesa -> baixa parcial/quitação -> pedido com ficha técnica -> recebimento -> conciliação -> DRE e UI', async ({
  page,
  request,
}) => {
  await page.route('**/*', localOnly);
  const users = JSON.parse(fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'));
  const owner = users[0];
  const cashierUser = users[1];

  const ownerToken = await passwordLogin(request, owner.email, owner.password);
  const cashierToken = await passwordLogin(request, cashierUser.email, cashierUser.password);

  // 1. Onboarding + Enterprise plan (habilita finance, inventory, pos, orders, catalog)
  const slug = unique('fin-loja');
  const storeSlug = unique('matriz');
  const obRes = await request.post(`${api}/onboarding`, {
    headers: { authorization: `Bearer ${ownerToken}` },
    data: {
      tenant: { name: 'Financeiro Gourmet LTDA', slug },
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

  // 2. Vincular cashier e confirmar bloqueio RBAC no módulo financeiro
  await request.post(`${commercialRest}/profiles?on_conflict=id`, {
    headers: serviceHeaders({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
    data: {
      id: cashierUser.id,
      email: cashierUser.email,
      full_name: cashierUser.email.split('@')[0],
    },
  });
  const memRes = await request.post(`${commercialRest}/tenant_memberships`, {
    headers: serviceHeaders({ Prefer: 'return=representation' }),
    data: {
      tenant_id: tenantId,
      user_id: cashierUser.id,
      role_id: ROLE_IDS.cashier,
      status: 'active',
    },
  });
  expect(memRes.ok()).toBe(true);
  await request.post(`${commercialRest}/store_memberships`, {
    headers: serviceHeaders(),
    data: {
      store_id: storeId,
      user_id: cashierUser.id,
      role_id: ROLE_IDS.cashier,
      status: 'active',
    },
  });

  const cashierFinRes = await request.get(`${api}/finance/overview?period=30d`, {
    headers: authHeaders(cashierToken, tenantId, storeId),
  });
  expect(cashierFinRes.status()).toBe(403);

  // 3. Cadastrar despesa (Aluguel R$ 40,00 = 4000 cents) e compra de insumos (R$ 60,00 = 6000 cents)
  const catsRes = await request.get(`${api}/finance/categories`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
  });
  expect(catsRes.status()).toBe(200);
  const categories = await catsRes.json();
  const rentCat = categories.find((c) => c.code === 'rent');
  const stockCat = categories.find((c) => c.code === 'inventory_purchase');
  expect(rentCat).toBeTruthy();
  expect(stockCat).toBeTruthy();

  const todayStr = new Date().toISOString().slice(0, 10);
  const payableRes = await request.post(`${api}/finance/payables`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      categoryId: rentCat.id,
      supplierName: 'Imobiliária Central',
      description: 'Aluguel mensal',
      amountCents: 4000,
      competenceDate: todayStr,
      dueDate: todayStr,
      idempotencyKey: crypto.randomUUID(),
    },
  });
  expect(payableRes.status()).toBe(201);
  const payable = await payableRes.json();

  // Compra de insumos (não deve duplicar CMV no DRE)
  const stockPayRes = await request.post(`${api}/finance/payables`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      categoryId: stockCat.id,
      supplierName: 'Distribuidora Carne',
      description: 'Compra de carne',
      amountCents: 6000,
      competenceDate: todayStr,
      dueDate: todayStr,
      idempotencyKey: crypto.randomUUID(),
    },
  });
  expect(stockPayRes.status()).toBe(201);

  // Baixa parcial R$ 15,00 + quitação R$ 25,00 (com replay idempotente)
  const settleKey1 = crypto.randomUUID();
  const settle1 = await request.post(`${api}/finance/payables/${payable.id}/settle`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: { amountCents: 1500, paymentMethod: 'pix', idempotencyKey: settleKey1 },
  });
  expect(settle1.status()).toBe(201);
  expect((await settle1.json()).status).toBe('partially_paid');

  const settle1Replay = await request.post(`${api}/finance/payables/${payable.id}/settle`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: { amountCents: 1500, paymentMethod: 'pix', idempotencyKey: settleKey1 },
  });
  expect(settle1Replay.status()).toBe(201);
  expect((await settle1Replay.json()).replayed).toBe(true);

  const settle2 = await request.post(`${api}/finance/payables/${payable.id}/settle`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: { amountCents: 2500, paymentMethod: 'pix', idempotencyKey: crypto.randomUUID() },
  });
  expect(settle2.status()).toBe(201);
  expect((await settle2.json()).status).toBe('paid');

  // 4. Configurar loja, criar produto + variação + insumo + ficha técnica + entrada de estoque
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
    data: { name: 'Lanches', slug: unique('lanches'), position: 0, active: true },
  });
  expect(catRes.status()).toBe(201);
  const cat = await catRes.json();

  const prodRes = await request.post(`${api}/catalog/products`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      category_id: cat.id,
      name: 'Burger Artesanal',
      description: 'Burger com ficha técnica',
      status: 'draft',
      position: 0,
    },
  });
  expect(prodRes.status()).toBe(201);
  const prod = await prodRes.json();

  const varRes = await request.post(`${api}/catalog/products/${prod.id}/variants`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: { name: 'Padrão', sku: 'BG-FIN-01', price_cents: 10000, active: true, position: 0 },
  });
  expect(varRes.status()).toBe(201);
  const variant = await varRes.json();
  const variantId = variant.id;

  const pubRes = await request.post(`${api}/catalog/products/${prod.id}/publish`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
  });
  expect(pubRes.status()).toBe(201);

  const ingRes = await request.post(`${api}/inventory/ingredients`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: { name: 'Carne Bovina', unit: 'kg', unitCostCents: 3500 },
  });
  expect(ingRes.status()).toBe(201);
  const ing = await ingRes.json();

  const recRes = await request.put(`${api}/inventory/recipes`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      targetType: 'variant',
      variantId,
      items: [{ ingredientId: ing.id, quantity: 1, unit: 'kg' }],
    },
  });
  expect(recRes.status()).toBe(200);

  const entryRes = await request.post(`${api}/inventory/movements`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      ingredientId: ing.id,
      movementType: 'entry',
      quantity: 10,
      unit: 'kg',
      unitCostCents: 3500,
      reason: 'Estoque inicial',
      idempotencyKey: crypto.randomUUID(),
    },
  });
  expect(entryRes.status()).toBe(201);

  // 5. Criar pedido no PDV (R$ 100,00 Pix pendente) -> confirmar pagamento -> validar recebimento & conciliação
  const posOrderRes = await request.post(`${api}/pos/orders`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      paymentMethod: 'pix',
      confirmPayment: false,
      expectedTotalCents: 10000,
      items: [{ productId: prod.id, variantId, quantity: 1, selections: [] }],
      idempotencyKey: crypto.randomUUID(),
    },
  });
  expect(posOrderRes.status()).toBe(201);
  const posOrder = await posOrderRes.json();
  const orderId = posOrder.orderId ?? posOrder.id;

  const confirmPayRes = await request.post(`${api}/payments/${orderId}/confirm`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: { idempotencyKey: crypto.randomUUID(), proofReference: 'PIX-E2E-001' },
  });
  expect(confirmPayRes.status()).toBe(201);

  const reconcileRes = await request.post(
    `${api}/finance/reconciliation/orders/${orderId}`,
    {
      headers: authHeaders(ownerToken, tenantId, storeId),
      data: {
        informedCents: 10000,
        notes: 'Conferido extrato Pix',
        idempotencyKey: crypto.randomUUID(),
      },
    },
  );
  expect(reconcileRes.status()).toBe(201);
  expect((await reconcileRes.json()).status).toBe('reconciled');

  // 6. Consultar DRE via API: Receita Líquida 10000, CMV 3500, Lucro Bruto 6500, Despesas 4000, Resultado 2500
  const dreRes = await request.get(`${api}/finance/dre?period=current_month`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
  });
  expect(dreRes.status()).toBe(200);
  const dreBody = await dreRes.json();
  expect(dreBody.dre.netRevenueCents).toBe(10000);
  expect(dreBody.dre.cmvCents).toBe(3500);
  expect(dreBody.dre.grossProfitCents).toBe(6500);
  expect(dreBody.dre.operatingExpensesCents).toBe(4000);
  expect(dreBody.dre.inventoryPurchasesExcludedCents).toBe(6000);
  expect(dreBody.dre.operatingResultCents).toBe(2500);
  expect(dreBody.cmvCoverage.coveragePercent).toBe(100);

  // 7. Validar interface administrativa (/login -> /finance -> /finance/dre)
  await page.goto('http://127.0.0.1:3000/login');
  await page.getByLabel('E-mail').fill(owner.email);
  await page.getByLabel('Senha').fill(owner.password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/dashboard', { timeout: 30000 });

  await page.goto('http://127.0.0.1:3000/finance');
  await expect(page.locator('h1')).toContainText('Gestão Financeira');
  await expect(page.locator('text=R$ 100,00').first()).toBeVisible();

  await page.goto('http://127.0.0.1:3000/finance/dre');
  await expect(page.locator('h1')).toContainText('DRE Operacional');
  await expect(page.locator('text=R$ 25,00').first()).toBeVisible();
});

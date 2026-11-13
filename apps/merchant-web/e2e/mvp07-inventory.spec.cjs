const { test, expect } = require('@playwright/test');
const crypto = require('node:crypto');
const fs = require('node:fs');

const api = 'http://127.0.0.1:3001/api';
const authProxy = 'http://127.0.0.1:55443/auth/v1';
const commercialRest = 'http://127.0.0.1:55444';

const ROLE_IDS = {
  owner: 'a0000000-0000-0000-0000-000000000001',
  cashier: 'a0000000-0000-0000-0000-000000000005',
  kitchen: 'a0000000-0000-0000-0000-000000000007',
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
  const res = await request.post(`${authProxy}/token?grant_type=password`, {
    headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY },
    data: { email, password },
    timeout: 60000,
  });
  expect(res.status()).toBe(200);
  return (await res.json()).access_token;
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

test('MVP-07: Estoque, ficha técnica, baixa automática em pedidos/PDV, estorno e bloqueio', async ({
  page,
  request,
}) => {
  await page.route('**/*', localOnly);
  const users = JSON.parse(fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'));
  const owner = users[0];
  const cashierUser = users[1];

  const ownerToken = await passwordLogin(request, owner.email, owner.password);
  const cashierToken = await passwordLogin(request, cashierUser.email, cashierUser.password);

  // 1. Onboarding do tenant e loja + plano Enterprise (inclui inventory)
  const slug = unique('inv-loja');
  const storeSlug = unique('matriz');
  const obRes = await request.post(`${api}/onboarding`, {
    headers: { authorization: `Bearer ${ownerToken}` },
    data: {
      tenant: { name: 'Hamburgueria Estoque Ltda', slug },
      store: {
        name: 'Matriz',
        slug: storeSlug,
        phone: '11999991234',
        address: { city: 'São Paulo', state: 'SP' },
      },
    },
  });
  expect(obRes.status()).toBe(201);
  const ob = await obRes.json();
  const tenantId = ob.tenant.id;
  const storeId = ob.store.id;

  await upgradeTenantPlanToEnterprise(request, tenantId);

  // Vincular cashier para teste de RBAC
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

  // RBAC: cashier não acessa /inventory
  const cashierInvRes = await request.get(`${api}/inventory/overview`, {
    headers: authHeaders(cashierToken, tenantId, storeId),
  });
  expect(cashierInvRes.status()).toBe(403);

  // 2. Configurar checkout e catálogo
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
    data: { name: 'Burgers', slug: unique('burgers'), position: 0, active: true },
  });
  expect(catRes.status()).toBe(201);
  const category = await catRes.json();

  const prodRes = await request.post(`${api}/catalog/products`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      category_id: category.id,
      name: 'Burger Clássico',
      description: 'Burger artesanal',
      status: 'draft',
      position: 0,
    },
  });
  expect(prodRes.status()).toBe(201);
  const product = await prodRes.json();

  const varRes = await request.post(`${api}/catalog/products/${product.id}/variants`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: { name: 'Padrão', sku: 'BG-01', price_cents: 3500, active: true, position: 0 },
  });
  expect(varRes.status()).toBe(201);
  const variant = await varRes.json();
  const variantId = variant.id;

  const grpRes = await request.post(`${api}/catalog/modifier-groups`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      name: 'Extras',
      min_quantity: 0,
      max_quantity: 3,
      free_quantity: 0,
      max_per_option: 1,
      active: true,
      position: 0,
    },
  });
  expect(grpRes.status()).toBe(201);
  const modGroup = await grpRes.json();

  const optRes = await request.post(`${api}/catalog/modifier-groups/${modGroup.id}/options`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: { name: 'Queijo Extra', price_cents: 500, max_quantity: 1, active: true, position: 0 },
  });
  expect(optRes.status()).toBe(201);
  const modOption = await optRes.json();

  const linkRes = await request.post(
    `${api}/catalog/products/${product.id}/modifier-groups/${modGroup.id}`,
    { headers: authHeaders(ownerToken, tenantId, storeId) },
  );
  expect(linkRes.status()).toBe(201);

  const pubProdRes = await request.post(`${api}/catalog/products/${product.id}/publish`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
  });
  expect(pubProdRes.status()).toBe(201);

  // 3. Login no merchant-web e cadastro via UI
  await page.goto('http://127.0.0.1:3000/login');
  await page.getByLabel('E-mail').fill(owner.email);
  await page.getByLabel('Senha').fill(owner.password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/dashboard');

  await page.getByRole('link', { name: 'Estoque', exact: true }).click();
  await page.waitForURL('**/inventory');
  await expect(page.getByRole('heading', { name: 'Estoque e Ficha Técnica' })).toBeVisible();

  // Cadastrar ingrediente Carne Bovina (kg) pela UI
  await page.getByRole('button', { name: 'Novo ingrediente' }).click();
  await page.getByPlaceholder('Ex.: Carne bovina blend').fill('Carne Bovina');
  await page.getByPlaceholder('0.00').fill('40.00');
  await page.getByPlaceholder('0', { exact: true }).fill('1');
  await page.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByText('Ingrediente cadastrado com sucesso.')).toBeVisible();

  // Dar entrada de 5 kg pela UI
  await page.getByRole('button', { name: 'Movimentar estoque' }).click();
  await page.getByPlaceholder('Ex.: 5').fill('5');
  await page.getByPlaceholder('Ex.: 120.00').fill('200.00');
  await page.getByRole('button', { name: 'Confirmar' }).click();
  await expect(page.getByText('Movimentação registrada com sucesso.')).toBeVisible();

  // Cadastrar segundo ingrediente (Queijo Cheddar em g) e entrada via API
  const cheeseRes = await request.post(`${api}/inventory/ingredients`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: { name: 'Queijo Cheddar', unit: 'g', unitCostCents: 6, minQty: 100 },
  });
  expect(cheeseRes.status()).toBe(201);
  const cheese = await cheeseRes.json();

  const cheeseEntry = await request.post(`${api}/inventory/movements`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      ingredientId: cheese.id,
      movementType: 'entry',
      quantity: 500,
      unit: 'g',
      totalCostCents: 3000,
      idempotencyKey: crypto.randomUUID(),
    },
  });
  expect(cheeseEntry.status()).toBe(201);

  // Buscar ID da Carne Bovina
  const ingListRes = await request.get(`${api}/inventory/ingredients`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
  });
  const ingList = await ingListRes.json();
  const beef = ingList.items.find((i) => i.name === 'Carne Bovina');
  expect(beef).toBeTruthy();
  expect(beef.currentQty).toBe(5);

  // 4. Criar fichas técnicas (200 g de carne por Burger, 50 g de queijo por adicional)
  const recVarRes = await request.put(`${api}/inventory/recipes`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      targetType: 'variant',
      variantId,
      items: [{ ingredientId: beef.id, quantity: 200, unit: 'g' }],
    },
  });
  expect(recVarRes.ok()).toBe(true);

  const recOptRes = await request.put(`${api}/inventory/recipes`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      targetType: 'modifier_option',
      modifierOptionId: modOption.id,
      items: [{ ingredientId: cheese.id, quantity: 50, unit: 'g' }],
    },
  });
  expect(recOptRes.ok()).toBe(true);

  // 5. Criar pedido público (qty 2 + 1 adicional por burger) e aceitar -> baixa 0.4 kg carne e 100 g queijo
  const pubOrderRes = await request.post(`${api}/public/menu/${slug}/${storeSlug}/orders`, {
    data: {
      idempotencyKey: crypto.randomUUID(),
      expectedSubtotalCents: 8000,
      customer: { name: 'Cliente Teste Estoque', phone: '11999990000' },
      fulfillmentType: 'pickup',
      paymentMethod: 'pix',
      items: [
        {
          productId: product.id,
          variantId,
          quantity: 2,
          selections: [{ optionId: modOption.id, quantity: 1 }],
        },
      ],
    },
  });
  expect(pubOrderRes.status()).toBe(201);
  const pubOrder = await pubOrderRes.json();

  const acceptRes = await request.patch(`${api}/orders/${pubOrder.id}/status`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: { expectedStatus: 'pending', nextStatus: 'accepted' },
  });
  expect(acceptRes.ok()).toBe(true);

  // Validar saldo restante após baixa
  const afterAcceptRes = await request.get(`${api}/inventory/ingredients`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
  });
  const afterAccept = await afterAcceptRes.json();
  expect(afterAccept.items.find((i) => i.id === beef.id).currentQty).toBe(4.6);
  expect(afterAccept.items.find((i) => i.id === cheese.id).currentQty).toBe(400);

  // Validar movimentação na UI
  await page.getByRole('button', { name: 'Atualizar' }).click();
  await page.getByRole('button', { name: 'Estoque & Movimentações' }).click();
  await expect(page.getByText('Baixa pedido').first()).toBeVisible();

  // 6. Cancelar pedido aceito (antes de preparing) -> estorno automático
  const cancelRes = await request.patch(`${api}/orders/${pubOrder.id}/cancel`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      expectedStatus: 'accepted',
      nextStatus: 'canceled',
      reason: 'Cliente desistiu',
    },
  });
  expect(cancelRes.ok()).toBe(true);

  const afterCancelRes = await request.get(`${api}/inventory/ingredients`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
  });
  const afterCancel = await afterCancelRes.json();
  expect(afterCancel.items.find((i) => i.id === beef.id).currentQty).toBe(5);
  expect(afterCancel.items.find((i) => i.id === cheese.id).currentQty).toBe(500);

  // 7. Pedido PDV (nasce accepted -> baixa imediata)
  const posRes = await request.post(`${api}/pos/orders`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      idempotencyKey: crypto.randomUUID(),
      expectedTotalCents: 3500,
      paymentMethod: 'pix',
      confirmPayment: true,
      items: [{ productId: product.id, variantId, quantity: 1, selections: [] }],
    },
  });
  expect(posRes.status()).toBe(201);

  const afterPosRes = await request.get(`${api}/inventory/ingredients`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
  });
  const afterPos = await afterPosRes.json();
  expect(afterPos.items.find((i) => i.id === beef.id).currentQty).toBe(4.8);

  // 8. Ativar bloqueio por estoque insuficiente e tentar vender acima do saldo (50 * 0.2kg = 10kg > 4.8kg)
  const blockRes = await request.patch(`${api}/inventory/settings`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: { blockOnInsufficientStock: true },
  });
  expect(blockRes.ok()).toBe(true);

  const blockedPosRes = await request.post(`${api}/pos/orders`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      idempotencyKey: crypto.randomUUID(),
      expectedTotalCents: 175000,
      paymentMethod: 'pix',
      confirmPayment: true,
      items: [{ productId: product.id, variantId, quantity: 50, selections: [] }],
    },
  });
  expect(blockedPosRes.status()).toBe(409);
});


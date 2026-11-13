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
  driver: 'a0000000-0000-0000-0000-000000000008',
};

const PLAN_IDS = {
  pro: 'c0000000-0000-0000-0000-000000000002',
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
  if (!key) {
    throw new Error('GEO_SERVICE env var required for E2E PostgREST fixture helper');
  }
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

async function upgradeTenantPlanToPro(request, tenantId) {
  const res = await request.patch(
    `${commercialRest}/subscriptions?tenant_id=eq.${tenantId}`,
    {
      headers: serviceHeaders({ Prefer: 'return=representation' }),
      data: { plan_id: PLAN_IDS.pro, status: 'active' },
    },
  );
  expect(res.status()).toBe(200);
  const rows = await res.json();
  expect(rows.length).toBe(1);
}

async function setUserMemberRole(request, tenantId, storeId, user, roleId) {
  const profRes = await request.post(`${commercialRest}/profiles?on_conflict=id`, {
    headers: serviceHeaders({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
    data: {
      id: user.id,
      email: user.email,
      full_name: user.email.split('@')[0],
    },
  });
  expect([200, 201, 204]).toContain(profRes.status());

  const tmRes = await request.post(
    `${commercialRest}/tenant_memberships?on_conflict=tenant_id,user_id`,
    {
      headers: serviceHeaders({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
      data: {
        tenant_id: tenantId,
        user_id: user.id,
        role_id: roleId,
        status: 'active',
      },
    },
  );
  expect([200, 201, 204]).toContain(tmRes.status());

  const smRes = await request.post(
    `${commercialRest}/store_memberships?on_conflict=store_id,user_id`,
    {
      headers: serviceHeaders({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
      data: {
        store_id: storeId,
        user_id: user.id,
        role_id: roleId,
        status: 'active',
      },
    },
  );
  expect([200, 201, 204]).toContain(smRes.status());
}

async function setupPosCatalog(request, token, tenantId, storeId, storeSlug) {
  const headers = authHeaders(token, tenantId, storeId);

  const settingsRes = await request.put(`${api}/orders/settings`, {
    headers,
    data: {
      deliveryEnabled: true,
      pickupEnabled: true,
      cashEnabled: true,
      cardEnabled: true,
      pixEnabled: true,
    },
  });
  expect(settingsRes.status()).toBe(200);

  const catRes = await request.post(`${api}/catalog/categories`, {
    headers,
    data: { name: `Lanches ${storeSlug}`, slug: unique('cat'), position: 0, active: true },
  });
  expect(catRes.status()).toBe(201);
  const category = await catRes.json();

  // Product 1: with modifier group (+500 cents)
  const modProdRes = await request.post(`${api}/catalog/products`, {
    headers,
    data: {
      name: `Pizza Especial PDV ${storeSlug}`,
      category_id: category.id,
      description: 'Pizza com borda opcional',
      status: 'draft',
      position: 0,
    },
  });
  expect(modProdRes.status()).toBe(201);
  const modProduct = await modProdRes.json();

  const modVariantRes = await request.post(
    `${api}/catalog/products/${modProduct.id}/variants`,
    {
      headers,
      data: { name: 'Grande', sku: 'PZ-GRD', price_cents: 3500, active: true, position: 0 },
    },
  );
  expect(modVariantRes.status()).toBe(201);
  const modVariant = await modVariantRes.json();

  const modGroupRes = await request.post(`${api}/catalog/modifier-groups`, {
    headers,
    data: {
      name: 'Adicionais',
      min_quantity: 0,
      max_quantity: 2,
      free_quantity: 0,
      max_per_option: 1,
      active: true,
      position: 0,
    },
  });
  expect(modGroupRes.status()).toBe(201);
  const modGroup = await modGroupRes.json();

  const modOptRes = await request.post(
    `${api}/catalog/modifier-groups/${modGroup.id}/options`,
    {
      headers,
      data: {
        name: 'Borda Catupiry',
        price_cents: 500,
        max_quantity: 1,
        active: true,
        position: 0,
      },
    },
  );
  expect(modOptRes.status()).toBe(201);
  const modOption = await modOptRes.json();

  const linkGroupRes = await request.post(
    `${api}/catalog/products/${modProduct.id}/modifier-groups/${modGroup.id}`,
    { headers },
  );
  expect(linkGroupRes.status()).toBe(201);

  const pubModRes = await request.post(`${api}/catalog/products/${modProduct.id}/publish`, {
    headers,
  });
  expect(pubModRes.status()).toBe(201);

  // Product 2: simple unavailable variant test product
  const draftProdRes = await request.post(`${api}/catalog/products`, {
    headers,
    data: {
      name: `Item Indisponível ${storeSlug}`,
      category_id: category.id,
      description: 'Produto não publicado',
      status: 'draft',
      position: 1,
    },
  });
  expect(draftProdRes.status()).toBe(201);
  const draftProduct = await draftProdRes.json();

  const draftVariantRes = await request.post(
    `${api}/catalog/products/${draftProduct.id}/variants`,
    {
      headers,
      data: { name: 'Única', sku: null, price_cents: 1500, active: true, position: 0 },
    },
  );
  expect(draftVariantRes.status()).toBe(201);
  const draftVariant = await draftVariantRes.json();

  // Registered customer for search/linking
  const custRes = await request.post(`${commercialRest}/customers`, {
    headers: serviceHeaders({ Prefer: 'return=representation' }),
    data: {
      tenant_id: tenantId,
      name: 'Marina Cliente PDV',
      phone: '11977776666',
    },
  });
  expect(custRes.status()).toBe(201);
  const [customer] = await custRes.json();

  return {
    category,
    modProduct,
    modVariant,
    modGroup,
    modOption,
    draftProduct,
    draftVariant,
    customer,
  };
}

async function uiLogin(page, email, password) {
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto('http://127.0.0.1:3000/login', { waitUntil: 'networkidle' });
  await page.fill('#email', email);
  await page.fill('#password', password);
  await page.getByRole('button', { name: /entrar/i }).click();
  await page.waitForURL('**/dashboard', { timeout: 30000 });
}

test('MVP-06: PDV de Balcão, KDS em Tempo Real, RBAC, Entitlements e Caixa Integrados', async ({
  page,
  request,
}) => {
  await page.route('**/*', localOnly);

  const users = JSON.parse(fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'));
  const owner = users[0];
  const staff = users[1];

  const ownerToken = await passwordLogin(request, owner.email, owner.password);
  const staffToken = await passwordLogin(request, staff.email, staff.password);

  // 1. Onboarding cria Tenant + Loja 1 no plano Starter (sem POS/KDS)
  const tenantSlug = unique('ops-tenant');
  const storeSlug = unique('ops-store1');
  const onbRes = await request.post(`${api}/onboarding`, {
    headers: { authorization: `Bearer ${ownerToken}` },
    data: {
      tenant: { name: `Operações ${tenantSlug}`, slug: tenantSlug },
      store: {
        name: `Unidade Centro ${storeSlug}`,
        slug: storeSlug,
        phone: '11999991234',
        address: { city: 'São Paulo', state: 'SP' },
      },
    },
  });
  expect(onbRes.status()).toBe(201);
  const onb = await onbRes.json();
  const tenantId = onb.tenant.id;
  const store1Id = onb.store.id;

  // Criar Loja 2 para testar isolamento multi-unidade
  const store2Res = await request.post(`${api}/stores`, {
    headers: authHeaders(ownerToken, tenantId),
    data: { name: `Unidade Sul ${storeSlug}`, slug: unique('ops-store2'), phone: '11999995678' },
  });
  expect(store2Res.status()).toBe(201);
  const store2Id = (await store2Res.json()).id;

  const ownerH1 = authHeaders(ownerToken, tenantId, store1Id);
  const ownerH2 = authHeaders(ownerToken, tenantId, store2Id);
  const staffH1 = authHeaders(staffToken, tenantId, store1Id);

  // 2. EntitlementsGate: Plano Starter deve bloquear POS e KDS com 403
  const starterPosRes = await request.get(`${api}/pos/catalog`, { headers: ownerH1 });
  expect(starterPosRes.status()).toBe(403);
  const starterKdsRes = await request.get(`${api}/kds/orders`, { headers: ownerH1 });
  expect(starterKdsRes.status()).toBe(403);

  // Upgrade para plano Pro (habilita pos, kds, cash_control, etc.)
  await upgradeTenantPlanToPro(request, tenantId);

  const setup = await setupPosCatalog(request, ownerToken, tenantId, store1Id, storeSlug);

  // 3. Regras de segurança & validação no PDV (via API antes da abertura do caixa)
  // 3a. Dinheiro com confirmação e caixa FECHADO -> 400 (cash_session_required)
  const cashClosedRes = await request.post(`${api}/pos/orders`, {
    headers: ownerH1,
    data: {
      idempotencyKey: crypto.randomUUID(),
      paymentMethod: 'cash',
      confirmPayment: true,
      customerName: 'Cliente Sem Caixa',
      items: [{ productId: setup.modProduct.id, variantId: setup.modVariant.id, quantity: 1 }],
    },
  });
  expect(cashClosedRes.status()).toBe(400);
  const cashClosedErr = await cashClosedRes.json();
  expect(cashClosedErr.message).toMatch(/caixa/i);

  // 3b. Item indisponível / não publicado -> rejeitado (400)
  const unavailRes = await request.post(`${api}/pos/orders`, {
    headers: ownerH1,
    data: {
      idempotencyKey: crypto.randomUUID(),
      paymentMethod: 'pix',
      confirmPayment: false,
      items: [{ productId: setup.draftProduct.id, variantId: setup.draftVariant.id, quantity: 1 }],
    },
  });
  expect(unavailRes.status()).toBe(400);
  const unavailErr = await unavailRes.json();
  expect(unavailErr.message).toMatch(/indispon[ií]vel/i);

  // 3c. Adulteração de total esperado (cliente envia valor errado) -> rejeitado (409)
  const tamperedRes = await request.post(`${api}/pos/orders`, {
    headers: ownerH1,
    data: {
      idempotencyKey: crypto.randomUUID(),
      paymentMethod: 'pix',
      confirmPayment: false,
      expectedTotalCents: 100,
      items: [{ productId: setup.modProduct.id, variantId: setup.modVariant.id, quantity: 1 }],
    },
  });
  expect(tamperedRes.status()).toBe(409);

  // 3d. Pedido avulso (walk-in) sem customerId NÃO cria cliente falso na base e Pix sem autorização fica pending
  const walkInIdem = crypto.randomUUID();
  const walkInRes = await request.post(`${api}/pos/orders`, {
    headers: ownerH1,
    data: {
      idempotencyKey: walkInIdem,
      paymentMethod: 'pix',
      confirmPayment: false,
      customerName: 'Walk-in Anônimo',
      items: [
        {
          productId: setup.modProduct.id,
          variantId: setup.modVariant.id,
          quantity: 1,
          notes: 'Sem orégano',
        },
      ],
    },
  });
  expect(walkInRes.status()).toBe(201);
  const walkInOrder = await walkInRes.json();
  expect(walkInOrder.customerId).toBe(null);
  expect(walkInOrder.paymentStatus).toBe('pending');
  expect(walkInOrder.operationalStatus).toBe('accepted');
  expect(walkInOrder.totalCents).toBe(3500);

  // Verificar na tabela real customers (via PostgREST) que o walk-in NÃO criou cliente falso
  const dbCustRes = await request.get(
    `${commercialRest}/customers?tenant_id=eq.${tenantId}`,
    { headers: serviceHeaders() },
  );
  expect(dbCustRes.status()).toBe(200);
  const dbCustRows = await dbCustRes.json();
  expect(dbCustRows.length).toBe(1);
  expect(dbCustRows[0].id).toBe(setup.customer.id);

  // E /api/customers não lista o pedido walk-in como cliente
  const custListRes = await request.get(`${api}/customers`, { headers: ownerH1 });
  expect(custListRes.status()).toBe(200);
  const custList = await custListRes.json();
  expect(custList.data.length).toBe(0);

  // 3e. Idempotency replay idêntico -> 201 com replayed: true, e divergência -> 409
  const replayRes = await request.post(`${api}/pos/orders`, {
    headers: ownerH1,
    data: {
      idempotencyKey: walkInIdem,
      paymentMethod: 'pix',
      confirmPayment: false,
      customerName: 'Walk-in Anônimo',
      items: [
        {
          productId: setup.modProduct.id,
          variantId: setup.modVariant.id,
          quantity: 1,
          notes: 'Sem orégano',
        },
      ],
    },
  });
  expect(replayRes.status()).toBe(201);
  const replayBody = await replayRes.json();
  expect(replayBody.id).toBe(walkInOrder.id);
  expect(replayBody.replayed).toBe(true);

  const mismatchRes = await request.post(`${api}/pos/orders`, {
    headers: ownerH1,
    data: {
      idempotencyKey: walkInIdem,
      paymentMethod: 'card',
      confirmPayment: true,
      items: [{ productId: setup.modProduct.id, variantId: setup.modVariant.id, quantity: 1 }],
    },
  });
  expect(mismatchRes.status()).toBe(409);

  // 4. RBAC operacional: Cashier, Kitchen e Driver
  // 4a. Cashier: acessa POS e cria pedido com cliente vinculado + Pix autorizado; bloqueado no KDS (403)
  await setUserMemberRole(request, tenantId, store1Id, staff, ROLE_IDS.cashier);

  const cashierPosCatalog = await request.get(`${api}/pos/catalog`, { headers: staffH1 });
  expect(cashierPosCatalog.status()).toBe(200);

  const cashierSearchCust = await request.get(`${api}/pos/customers?q=Marina`, {
    headers: staffH1,
  });
  expect(cashierSearchCust.status()).toBe(200);
  const foundCustomers = await cashierSearchCust.json();
  expect(foundCustomers.items.some((c) => c.id === setup.customer.id)).toBe(true);

  const cashierKdsBlocked = await request.get(`${api}/kds/orders`, { headers: staffH1 });
  expect(cashierKdsBlocked.status()).toBe(403);

  const cashierPaidOrderRes = await request.post(`${api}/pos/orders`, {
    headers: staffH1,
    data: {
      idempotencyKey: crypto.randomUUID(),
      customerId: setup.customer.id,
      paymentMethod: 'pix',
      confirmPayment: true,
      proofReference: 'PIX-AUTH-CAIXA-01',
      items: [{ productId: setup.modProduct.id, variantId: setup.modVariant.id, quantity: 1 }],
    },
  });
  expect(cashierPaidOrderRes.status()).toBe(201);
  const cashierPaidOrder = await cashierPaidOrderRes.json();
  expect(cashierPaidOrder.paymentStatus).toBe('paid');
  expect(cashierPaidOrder.customerId).toBe(setup.customer.id);

  // 4b. Kitchen: acessa KDS e avança Walk-in para preparing; bloqueado no POS (403)
  await setUserMemberRole(request, tenantId, store1Id, staff, ROLE_IDS.kitchen);

  const kitchenPosBlocked = await request.get(`${api}/pos/catalog`, { headers: staffH1 });
  expect(kitchenPosBlocked.status()).toBe(403);
  const kitchenKdsOk = await request.get(`${api}/kds/orders`, { headers: staffH1 });
  expect(kitchenKdsOk.status()).toBe(200);

  const kitchenStartWalkIn = await request.patch(
    `${api}/kds/orders/${walkInOrder.id}/status`,
    {
      headers: staffH1,
      data: { expectedStatus: 'accepted', nextStatus: 'preparing' },
    },
  );
  expect(kitchenStartWalkIn.status()).toBe(200);
  expect((await kitchenStartWalkIn.json()).operationalStatus).toBe('preparing');

  // Concorrência / status obsoleto no KDS -> 409 ConflictException
  const staleKdsTransition = await request.patch(
    `${api}/kds/orders/${walkInOrder.id}/status`,
    {
      headers: staffH1,
      data: { expectedStatus: 'accepted', nextStatus: 'preparing' },
    },
  );
  expect(staleKdsTransition.status()).toBe(409);

  // Cancelar o pedido cashierPaidOrder e garantir que o KDS bloqueia transição de pedido cancelado (409)
  const cancelRes = await request.patch(`${api}/orders/${cashierPaidOrder.id}/cancel`, {
    headers: ownerH1,
    data: { expectedStatus: 'accepted', nextStatus: 'canceled', reason: 'Teste bloqueio KDS' },
  });
  expect(cancelRes.status()).toBe(200);

  const canceledKdsTransition = await request.patch(
    `${api}/kds/orders/${cashierPaidOrder.id}/status`,
    {
      headers: staffH1,
      data: { expectedStatus: 'accepted', nextStatus: 'preparing' },
    },
  );
  expect(canceledKdsTransition.status()).toBe(409);

  // 4c. Driver: bloqueado tanto no POS quanto no KDS (403)
  await setUserMemberRole(request, tenantId, store1Id, staff, ROLE_IDS.driver);
  expect((await request.get(`${api}/pos/catalog`, { headers: staffH1 })).status()).toBe(403);
  expect((await request.get(`${api}/kds/orders`, { headers: staffH1 })).status()).toBe(403);

  // 5. Abrir Sessão de Caixa na Loja 1 antes do fluxo UI no PDV
  const openCashRes = await request.post(`${api}/cash/open`, {
    headers: ownerH1,
    data: { openingBalanceCents: 10000, notes: 'Caixa PDV Turno Principal' },
  });
  expect(openCashRes.status()).toBe(201);

  // 6. Fluxo E2E na Interface Web: PDV -> KDS -> Central de Pedidos -> Caixa
  await uiLogin(page, owner.email, owner.password);
  await page.evaluate(
    ({ tId, sId }) => {
      localStorage.setItem('saas_tenant_id', tId);
      localStorage.setItem('saas_store_id', sId);
    },
    { tId: tenantId, sId: store1Id },
  );

  // 6a. /pos: Montar pedido com adicional (+ R$ 5,00), observação por item e troco em dinheiro
  await page.goto('http://127.0.0.1:3000/pos', { waitUntil: 'networkidle' });
  await expect(page.locator('h1')).toContainText('PDV de Balcão');

  await page.locator(`[data-testid="pos-product-${setup.modProduct.id}"]`).click();

  // Selecionar adicional "Borda Catupiry" clicando no botão "+" dentro da linha do adicional
  const modifierRow = page.getByText('Borda Catupiry').locator('xpath=ancestor::div[2]');
  await modifierRow.locator('button').nth(1).click();

  await page
    .getByPlaceholder('Observações deste item (ex: sem cebola, ponto da carne)')
    .fill('Sem cebola e bem assada');
  await page.getByRole('button', { name: 'Adicionar ao pedido' }).click();

  // Total recalculado: 35,00 + 5,00 = R$ 40,00
  await expect(page.locator('[data-testid="pos-cart-total"]')).toContainText('R$');
  await expect(page.locator('[data-testid="pos-cart-total"]')).toContainText('40,00');

  await page.getByLabel('Nome de identificação no balcão').fill('Mesa 12 Balcão');
  await page.getByRole('button', { name: 'Dinheiro' }).click();
  await page.getByLabel('Confirmar recebimento no caixa agora').check();
  await page.fill('#pos-change-for', '50,00');
  await expect(page.getByText(/Troco a devolver:.*10,00/)).toBeVisible();

  await page.locator('[data-testid="pos-submit-order"]').click();
  const successBanner = page.getByText(/Pedido #\d+ registrado com sucesso!/);
  await expect(successBanner).toBeVisible({ timeout: 15000 });
  const bannerText = await successBanner.innerText();
  const orderNumberMatch = bannerText.match(/Pedido #(\d+)/);
  expect(orderNumberMatch).not.toBeNull();
  const createdOrderNumber = orderNumberMatch[1];

  // 6b. /kds: Pedido deve aparecer automaticamente na fila Aceitos com detalhes de cozinha
  await page.goto('http://127.0.0.1:3000/kds', { waitUntil: 'networkidle' });
  await expect(page.locator('h1')).toContainText('KDS — Monitor de Preparo');

  const kdsCard = page.locator(`[data-testid="kds-order-${createdOrderNumber}"]`);
  await expect(kdsCard).toBeVisible({ timeout: 15000 });
  await expect(kdsCard).toContainText(/PDV/);
  await expect(kdsCard).toContainText('Mesa 12 Balcão');
  await expect(kdsCard).toContainText(/1×?\s*Borda Catupiry/);
  await expect(kdsCard).toContainText('Sem cebola e bem assada');

  // Transição: Iniciar Preparo -> Marcar como Pronto
  await page.locator(`[data-testid="kds-start-${createdOrderNumber}"]`).click();
  const readyBtn = page.locator(`[data-testid="kds-ready-${createdOrderNumber}"]`);
  await expect(readyBtn).toBeVisible({ timeout: 15000 });

  await readyBtn.click();
  await expect(kdsCard).toContainText('Pronto', { timeout: 15000 });

  // 6c. /orders: Pedido sincronizado na coluna Prontos da Central de Pedidos (com observação por item no modal)
  await page.goto('http://127.0.0.1:3000/orders', { waitUntil: 'networkidle' });
  await expect(page.locator('h1')).toContainText(/Central de pedidos/i);
  const prontosCol = page.getByRole('region', { name: 'Coluna Prontos' });
  await expect(prontosCol).toContainText(`#${createdOrderNumber}`, { timeout: 15000 });
  await expect(prontosCol).toContainText('Pago');
  await expect(prontosCol).toContainText('40,00');
  await prontosCol.getByRole('button', { name: 'Detalhes' }).click();
  await expect(page.getByText('Mesa 12 Balcão')).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('Sem cebola e bem assada')).toBeVisible();

  // 7. Verificar Caixa + Isolamento Multi-Loja
  const cashCurrentRes = await request.get(`${api}/cash/current`, { headers: ownerH1 });
  expect(cashCurrentRes.status()).toBe(200);
  const cashCurrent = await cashCurrentRes.json();
  expect(cashCurrent.session.cashSalesCents).toBe(4000);
  expect(cashCurrent.session.currentBalanceCents).toBe(14000);

  // Loja 2 não enxerga nenhum pedido da Loja 1 no KDS nem consegue transicionar
  const store2KdsRes = await request.get(`${api}/kds/orders`, { headers: ownerH2 });
  expect(store2KdsRes.status()).toBe(200);
  const store2Kds = await store2KdsRes.json();
  expect(store2Kds.items.length).toBe(0);

  const crossStoreTransition = await request.patch(
    `${api}/kds/orders/${walkInOrder.id}/status`,
    {
      headers: ownerH2,
      data: { expectedStatus: 'preparing', nextStatus: 'ready' },
    },
  );
  expect(crossStoreTransition.status()).toBe(404);
});


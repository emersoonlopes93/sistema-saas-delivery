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

test('MVP-10 E2E: Hub de Integrações 99Food -> Webhook HMAC -> Idempotência -> Central Kanban -> KDS -> Outbound Sync', async ({
  page,
  request,
}) => {
  test.setTimeout(420000);
  const users = JSON.parse(fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'));
  const owner = users[0];
  const secondOwner = users[2];

  const ownerToken = await passwordLogin(request, owner.email, owner.password);
  const secondOwnerToken = await passwordLogin(request, secondOwner.email, secondOwner.password);

  // 1. Onboarding Tenant A + Tenant B e upgrade Enterprise para liberar 'integrations'
  const slugA = unique('loja-99food');
  const obARes = await request.post(`${api}/onboarding`, {
    headers: { authorization: `Bearer ${ownerToken}` },
    data: {
      tenant: { name: 'Pizzaria 99Food E2E', slug: slugA },
      store: {
        name: 'Matriz 99Food',
        slug: unique('matriz'),
        phone: '11988887777',
        address: { city: 'São Paulo', state: 'SP' },
      },
    },
  });
  expect(obARes.status()).toBe(201);
  const obA = await obARes.json();
  const tenantId = obA.tenant.id;
  const storeId = obA.store.id;

  await upgradeTenantPlanToEnterprise(request, tenantId);

  const slugB = unique('outra-loja');
  const obBRes = await request.post(`${api}/onboarding`, {
    headers: { authorization: `Bearer ${secondOwnerToken}` },
    data: {
      tenant: { name: 'Outra Loja Isolada', slug: slugB },
      store: {
        name: 'Filial B',
        slug: unique('filial-b'),
        phone: '11977776666',
        address: { city: 'São Paulo', state: 'SP' },
      },
    },
  });
  expect(obBRes.status()).toBe(201);
  const obB = await obBRes.json();

  // Isolamento multi-tenant
  const crossTenantRes = await request.get(`${api}/integrations/overview`, {
    headers: authHeaders(secondOwnerToken, tenantId, storeId),
  });
  expect(crossTenantRes.status()).toBe(403);

  // 2. Criar categoria, produto e variação com SKU único e PUBLICAR (sem mapping manual prévio)
  const catRes = await request.post(`${api}/catalog/categories`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: { name: 'Pizzas 99Food', slug: unique('pizzas-99food'), position: 0, active: true },
  });
  expect(catRes.status()).toBe(201);
  const cat = await catRes.json();

  const prodRes = await request.post(`${api}/catalog/products`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      category_id: cat.id,
      name: 'Pizza Calabresa 99Food',
      description: 'Pizza padrão E2E',
      internal_code: 'PROD-CALABRESA-E2E',
      status: 'draft',
      position: 0,
    },
  });
  expect(prodRes.status()).toBe(201);
  const prod = await prodRes.json();

  const varRes = await request.post(`${api}/catalog/products/${prod.id}/variants`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: { name: 'Grande', sku: '99F-PIZZA-CAL-G', price_cents: 4990, active: true, position: 0 },
  });
  expect(varRes.status()).toBe(201);
  const variant = await varRes.json();
  const variantId = variant.id;

  // Unicidade: outro produto com mesmo internal_code deve falhar com 409
  const dupProdRes = await request.post(`${api}/catalog/products`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      category_id: cat.id,
      name: 'Produto Duplicado',
      internal_code: 'prod-calabresa-e2e',
      status: 'draft',
      position: 1,
    },
  });
  expect(dupProdRes.status()).toBe(409);

  // Publicar produto para ficar ativo e disponível na loja
  const pubRes = await request.post(`${api}/catalog/products/${prod.id}/publish`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {},
  });
  expect(pubRes.status()).toBe(201);
  expect(variantId).toBeTruthy();

  // 3. Configurar conexão 99Food (garantindo que secrets nunca vazem)
  const webhookSecret = 'wh-secret-99food-e2e-2026';
  const externalStoreId = `ext-store-${unique('99f')}`;
  const connRes = await request.put(`${api}/integrations/99food/connection`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      enabled: true,
      environment: 'sandbox',
      mode: 'sandbox_simulation',
      externalStoreId,
      externalStoreName: 'Pizzaria 99Food Oficial',
      clientSecret: 'client-secret-masked-test',
      webhookSecret,
      autoAcceptOrders: false,
      pollingEnabled: true,
      syncMenuAvailability: true,
      defaultDeliveryFeeCents: 600,
      providerFeeRateBps: 1200,
      markAuthorized: true,
    },
  });
  expect(connRes.status()).toBe(200);
  const conn = await connRes.json();
  expect(conn.status).toBe('connected');
  expect(conn.hasWebhookSecret).toBe(true);
  expect(JSON.stringify(conn)).not.toContain(webhookSecret);
  expect(JSON.stringify(conn)).not.toContain('client-secret-masked-test');

  // 4. Sem cadastro prévio em /integrations/mappings: pedido com SKU conhecido deve resolver automaticamente

  // 5. Webhook sem assinatura deve ser rejeitado (401)
  const extEventId = `evt-99f-${unique('e2e')}`;
  const extOrderId = `99F-ORD-${unique('e2e')}`;
  const webhookBody = {
    eventId: extEventId,
    eventType: 'ORDER_CREATED',
    externalStoreId,
    occurredAt: new Date().toISOString(),
    order: {
      externalOrderId: extOrderId,
      displayId: '99F-001',
      fulfillmentType: 'delivery',
      deliveryOwnership: 'marketplace',
      paymentType: 'platform_online',
      paymentMethod: 'pix',
      customerName: 'Cliente Teste 99Food',
      deliveryAddressText: 'Av. Brasil, 500 - Centro',
      subtotalCents: 4990,
      deliveryFeeCents: 600,
      discountCents: 0,
      totalCents: 5590,
      items: [
        {
          externalProductId: '99F-PIZZA-CAL-G',
          name: 'Calabresa Especial (99Food)',
          quantity: 1,
          unitPriceCents: 4990,
          totalCents: 4990,
          modifiers: [],
        },
      ],
    },
  };
  const rawWebhookBody = JSON.stringify(webhookBody);

  const unauthRes = await request.post(`${api}/public/integrations/99food/webhook/${conn.id}`, {
    headers: { 'content-type': 'application/json' },
    data: rawWebhookBody,
  });
  expect(unauthRes.status()).toBe(401);

  // 6. Webhook assinado HMAC-SHA256 importa pedido com sucesso E identifica item automaticamente pelo SKU
  const ts = String(Math.floor(Date.now() / 1000));
  const sig =
    'sha256=' +
    crypto.createHmac('sha256', webhookSecret).update(`${ts}.${rawWebhookBody}`, 'utf8').digest('hex');

  const hookRes = await request.post(`${api}/public/integrations/99food/webhook/${conn.id}`, {
    headers: {
      'content-type': 'application/json',
      'x-99food-timestamp': ts,
      'x-99food-signature': sig,
    },
    data: rawWebhookBody,
  });
  expect(hookRes.status()).toBe(200);
  const hookJson = await hookRes.json();
  expect(hookJson.status).toBe('processed');
  expect(hookJson.idempotentHit).toBe(false);
  expect(hookJson.hasUnmappedItems).toBe(false);
  const importedOrderNumber = hookJson.orderNumber;
  expect(importedOrderNumber).toBeGreaterThan(0);

  // 6b. Segundo pedido com SKU desconhecido entra preservado (hasUnmappedItems=true) para resolução em modal
  const unknownEventId = `evt-99f-unk-${unique('e2e')}`;
  const unknownWebhookBody = JSON.stringify({
    eventId: unknownEventId,
    eventType: 'ORDER_CREATED',
    externalStoreId,
    occurredAt: new Date().toISOString(),
    order: {
      externalOrderId: `99F-UNK-${unique('e2e')}`,
      displayId: '99F-UNK',
      fulfillmentType: 'delivery',
      paymentType: 'platform_online',
      paymentMethod: 'pix',
      customerName: 'Cliente Item Desconhecido',
      deliveryAddressText: 'Rua das Flores, 99',
      subtotalCents: 3500,
      deliveryFeeCents: 0,
      discountCents: 0,
      totalCents: 3500,
      items: [
        {
          externalProductId: 'SKU-NAO-CADASTRADO-99F',
          name: 'Pizza Surpresa Sem Vínculo',
          quantity: 1,
          unitPriceCents: 3500,
          totalCents: 3500,
          modifiers: [],
        },
      ],
    },
  });
  const tsUnk = String(Math.floor(Date.now() / 1000));
  const sigUnk =
    'sha256=' +
    crypto.createHmac('sha256', webhookSecret).update(`${tsUnk}.${unknownWebhookBody}`, 'utf8').digest('hex');
  const hookUnkRes = await request.post(`${api}/public/integrations/99food/webhook/${conn.id}`, {
    headers: {
      'content-type': 'application/json',
      'x-99food-timestamp': tsUnk,
      'x-99food-signature': sigUnk,
    },
    data: unknownWebhookBody,
  });
  expect(hookUnkRes.status()).toBe(200);
  const hookUnkJson = await hookUnkRes.json();
  expect(hookUnkJson.hasUnmappedItems).toBe(true);
  const unmappedOrderNumber = hookUnkJson.orderNumber;

  // 7. Reenvio duplicado -> duplicate_ignored sem duplicar pedido
  const replayRes = await request.post(`${api}/public/integrations/99food/webhook/${conn.id}`, {
    headers: {
      'content-type': 'application/json',
      'x-99food-timestamp': ts,
      'x-99food-signature': sig,
    },
    data: rawWebhookBody,
  });
  expect(replayRes.status()).toBe(200);
  const replayJson = await replayRes.json();
  expect(replayJson.status).toBe('duplicate_ignored');
  expect(replayJson.idempotentHit).toBe(true);

  // 8. Autenticar na UI Merchant Web e validar alerta em /orders + /integrations
  await page.route('**/*', localOnly);
  await page.goto('http://127.0.0.1:3000/login');
  await page.getByLabel('E-mail').fill(owner.email);
  await page.getByLabel('Senha').fill(owner.password);
  await page.getByRole('button', { name: /Entrar/i }).click();
  await page.waitForURL('**/dashboard', { timeout: 90000 });

  await page.evaluate(
    ([t, s]) => {
      localStorage.setItem('saas_tenant_id', t);
      localStorage.setItem('saas_store_id', s);
    },
    [tenantId, storeId],
  );

  // 8a-0. Confirmar alerta contextual no card da Central de Pedidos antes da resolução
  await page.goto('http://127.0.0.1:3000/orders');
  await expect(
    page.getByTestId(`order-card-${unmappedOrderNumber}`).getByText('Produto não encontrado no cardápio'),
  ).toBeVisible({ timeout: 60000 });
  await expect(
    page.getByTestId(`order-card-${unmappedOrderNumber}`).getByRole('button', { name: 'Resolver produto' }),
  ).toBeVisible();
  await expect(
    page.getByTestId(`order-card-${importedOrderNumber}`).getByText('Produto não encontrado no cardápio'),
  ).toHaveCount(0);

  // 8a. Hub Redesenhado + Sidebar organizada + Resolução de produto não encontrado + Modal 99Food
  await page.goto('http://127.0.0.1:3000/integrations');
  await expect(page.getByRole('heading', { name: 'Hub de Integrações' })).toBeVisible({ timeout: 60000 });
  await expect(page.getByRole('heading', { name: '99Food' })).toBeVisible({ timeout: 60000 });
  await expect(page.getByRole('heading', { name: 'iFood' })).toBeVisible({ timeout: 60000 });
  await expect(page.getByRole('button', { name: 'Em breve' }).first()).toBeDisabled();

  // Validar organização da sidebar (Cardápio logo após Visão geral e Integrações apenas com Hub de Integrações)
  const sidebarGroupIds = await page
    .locator('aside nav [data-sidebar-group]:visible')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-sidebar-group')).filter(Boolean));
  expect(sidebarGroupIds.indexOf('catalog')).toBe(1);
  expect(sidebarGroupIds.indexOf('operations')).toBeGreaterThan(sidebarGroupIds.indexOf('catalog'));
  await expect(page.locator('aside nav a[href="/integrations"]:visible')).toHaveText('Hub de Integrações');
  await expect(page.locator('aside nav a[href="/integrations/mappings"]')).toHaveCount(0);

  // Exceção de produto não encontrado -> Resolver produto pelo modal sem sair do Hub
  await expect(page.getByText('Produto não encontrado no cardápio')).toBeVisible({ timeout: 20000 });
  await page.getByRole('button', { name: 'Resolver produto' }).first().click();
  const resolveDialog = page.getByRole('dialog');
  await expect(resolveDialog).toBeVisible({ timeout: 15000 });
  await expect(resolveDialog.getByText('Pizza Surpresa Sem Vínculo')).toBeVisible();
  await resolveDialog.getByRole('button', { name: 'Vincular item' }).click();
  await expect(resolveDialog).toBeHidden({ timeout: 20000 });
  await expect(page.getByText('Produto não encontrado no cardápio')).toHaveCount(0);

  await page.getByRole('button', { name: 'Gerenciar' }).click();
  const modal = page.getByRole('dialog');
  await expect(modal).toBeVisible({ timeout: 15000 });
  await expect(modal.getByText('Pizzaria 99Food Oficial')).toBeVisible();
  await expect(modal.getByText('Recebimento de pedidos')).toBeVisible();
  await expect(modal.getByText('Sincronização de status')).toBeVisible();
  await expect(modal.getByText(/Client Secret/i)).toHaveCount(0);
  await expect(modal.getByText(/Webhook Secret/i)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden({ timeout: 15000 });

  // Responsividade mobile do Hub (390px) — aguarda transition-[padding] do shell concluir após resize
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: 'Gerenciar' })).toBeVisible();
  const readOverflow = () =>
    page.evaluate(() => {
      const offenders = Array.from(document.querySelectorAll('body *'))
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.right > window.innerWidth + 2;
        })
        .slice(0, 5)
        .map((el) => `${el.tagName}.${el.className}`);
      return {
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        offenders,
      };
    });
  await expect
    .poll(async () => (await readOverflow()).scrollWidth, { timeout: 3000 })
    .toBeLessThanOrEqual(392);
  const overflowCheck = await readOverflow();
  expect(overflowCheck.offenders, `Overflow elements at 390px: ${JSON.stringify(overflowCheck)}`).toEqual([]);
  expect(overflowCheck.scrollWidth).toBeLessThanOrEqual(overflowCheck.clientWidth + 2);
  await page.setViewportSize({ width: 1280, height: 900 });

  // 8a-2. Self-service 1 clique (Tenant B) + bloqueio cross-tenant do shopId do Tenant A
  await upgradeTenantPlanToEnterprise(request, obB.tenant.id);
  const startB = await request.post(`${api}/integrations/99food/self-service/start`, {
    headers: authHeaders(secondOwnerToken, obB.tenant.id, obB.store.id),
    data: { environment: 'sandbox' },
  });
  expect(startB.status()).toBe(201);
  const startBJson = await startB.json();
  expect(startBJson.authorizationUrl).toMatch(/99food|99app/);
  expect(startBJson.state).toBeTruthy();

  const crossTenantBindRes = await request.post(`${api}/integrations/99food/self-service/bind`, {
    headers: authHeaders(secondOwnerToken, obB.tenant.id, obB.store.id),
    data: { shopId: externalStoreId, state: startBJson.state },
  });
  expect(crossTenantBindRes.status()).toBe(409);

  const verifyMultiB = await request.post(`${api}/integrations/99food/self-service/verify`, {
    headers: authHeaders(secondOwnerToken, obB.tenant.id, obB.store.id),
    data: { state: startBJson.state, simulatedOutcome: 'multiple_shops' },
  });
  expect(verifyMultiB.status()).toBe(201);
  const multiBJson = await verifyMultiB.json();
  expect(multiBJson.state).toBe('AUTHORIZED_SHOP_SELECTION_REQUIRED');
  expect(multiBJson.candidates.length).toBe(2);

  const bindOwnB = await request.post(`${api}/integrations/99food/self-service/bind`, {
    headers: authHeaders(secondOwnerToken, obB.tenant.id, obB.store.id),
    data: {
      shopId: multiBJson.candidates[1].shopId,
      shopName: multiBJson.candidates[1].shopName,
      state: startBJson.state,
    },
  });
  expect(bindOwnB.status()).toBe(201);
  const bindOwnBJson = await bindOwnB.json();
  expect(bindOwnBJson.state).toBe('CONNECTED');
  expect(bindOwnBJson.connection.status).toBe('connected');

  // 8b. Central Kanban -> Badge 99Food, Logística 99Food, Card clicável + teclado, botões isolados e Aceitar
  await page.goto('http://127.0.0.1:3000/orders');
  await expect(page.getByTestId(`order-source-99food-${importedOrderNumber}`)).toBeVisible({ timeout: 60000 });
  const importedCard = page.getByTestId(`order-card-${importedOrderNumber}`);
  await expect(page.getByTestId(`order-platform-delivery-${importedOrderNumber}`)).toHaveText('Logística 99Food');
  await expect(importedCard.getByRole('button', { name: /Atribuir entregador|Reatribuir/ })).toHaveCount(0);

  // Clique no corpo do card abre detalhe exibindo logística da plataforma
  await importedCard.getByText('1× Pizza Calabresa 99Food').click();
  const detailDialog = page.getByRole('dialog');
  await expect(detailDialog).toBeVisible({ timeout: 15000 });
  await expect(detailDialog.getByText('Entrega parceira 99Food')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(detailDialog).toBeHidden({ timeout: 15000 });

  // Pedido sem definição logística automática mostra "Logística não identificada"
  await expect(page.getByTestId(`order-unknown-delivery-${unmappedOrderNumber}`)).toHaveText(
    'Logística não identificada',
  );

  // Teclado (Enter) no card focado também abre o detalhe
  await importedCard.focus();
  await page.keyboard.press('Enter');
  await expect(detailDialog).toBeVisible({ timeout: 15000 });
  await page.keyboard.press('Escape');
  await expect(detailDialog).toBeHidden({ timeout: 15000 });

  // Botão de ação no card não deve abrir modal indevidamente
  await importedCard.getByRole('button', { name: 'Aceitar' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // 8c. KDS Cozinha -> Badge 99Food + Iniciar preparo -> Pronto
  await page.goto('http://127.0.0.1:3000/kds');
  await expect(page.getByTestId(`kds-source-99food-${importedOrderNumber}`)).toBeVisible({ timeout: 60000 });
  await page.getByTestId(`kds-start-${importedOrderNumber}`).click();
  await expect(page.getByTestId(`kds-ready-${importedOrderNumber}`)).toBeVisible({ timeout: 60000 });
  await page.getByTestId(`kds-ready-${importedOrderNumber}`).click();
  await expect(page.getByTestId(`kds-order-${importedOrderNumber}`)).toContainText('Pronto', { timeout: 60000 });

  // 9. Confirmar fila de sincronização de saída gravada e eventos auditados
  const syncJobsRes = await request.get(`${api}/integrations/sync-jobs?provider=99food`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
  });
  expect(syncJobsRes.status()).toBe(200);
  const syncJobs = await syncJobsRes.json();
  const actions = (syncJobs.items || []).map((j) => j.targetExternalStatus);
  expect(actions).toContain('confirm');
  expect(actions).toContain('preparing');
  expect(actions).toContain('readyForPickup');

  // 10. Verificar /integrations/events na UI
  await page.goto('http://127.0.0.1:3000/integrations/events');
  await expect(page.getByText(extEventId)).toBeVisible({ timeout: 60000 });

  // 11. MVP-10.2: Persistência de preferências por loja/usuário + isolamento + salto accepted -> delivered via webhook
  const secondStoreRes = await request.post(`${api}/stores`, {
    headers: authHeaders(ownerToken, tenantId),
    data: {
      name: 'Filial E2E Orders',
      slug: unique('filial-e2e'),
      phone: '11977776666',
      address: { city: 'São Paulo', state: 'SP' },
    },
  });
  expect(secondStoreRes.status()).toBe(201);
  const secondStore = await secondStoreRes.json();

  await page.goto('http://127.0.0.1:3000/orders');
  await expect(page.getByTestId('orders-sound-test')).toBeVisible({ timeout: 60000 });

  await page.getByRole('button', { name: 'Lista' }).click();
  await page.getByRole('button', { name: 'Ocultar finalizados' }).click();
  await page.getByTestId('orders-auto-refresh-toggle').click();
  await expect(page.getByTestId('orders-auto-refresh-toggle')).toHaveText(/Auto pausado/);
  await page.getByTestId('orders-sound-volume').fill('0.45');
  await page.getByTestId('orders-sound-test').click();
  await page.getByTestId('orders-sound-toggle').click();

  await page.reload();
  await expect(page.getByRole('button', { name: 'Mostrar finalizados' })).toBeVisible({ timeout: 60000 });
  await expect(page.getByTestId('orders-auto-refresh-toggle')).toHaveText(/Auto pausado/);
  await expect(page.getByTestId('orders-sound-volume')).toHaveValue('0.45');
  await expect(page.getByTestId('orders-sound-toggle')).not.toHaveText(/Ativar som/);

  // Trocar para Filial não vaza preferências da Matriz
  await page.locator('#shell-store').selectOption(secondStore.id);
  await expect(page.getByRole('button', { name: 'Ocultar finalizados' })).toBeVisible({ timeout: 60000 });
  await expect(page.getByTestId('orders-auto-refresh-toggle')).toHaveText(/Auto 5s/);
  await expect(page.getByTestId('orders-sound-volume')).toHaveValue('0.8');
  await expect(page.getByTestId('orders-sound-toggle')).toHaveText(/Ativar som/);

  // Voltar para Matriz e reexibir Kanban com finalizados
  await page.locator('#shell-store').selectOption(storeId);
  await expect(page.getByRole('button', { name: 'Mostrar finalizados' })).toBeVisible({ timeout: 60000 });
  await page.getByRole('button', { name: 'Kanban' }).click();
  await page.getByRole('button', { name: 'Mostrar finalizados' }).click();

  // Simular ciclo real 99Food: ORDER_CREATED -> ORDER_CONFIRMED (accepted) -> ORDER_DELIVERED (delivered)
  const postSignedWebhook = async (payload) => {
    const body = JSON.stringify(payload);
    const stamp = String(Math.floor(Date.now() / 1000));
    const hmac =
      'sha256=' +
      crypto.createHmac('sha256', webhookSecret).update(`${stamp}.${body}`, 'utf8').digest('hex');
    const resp = await request.post(`${api}/public/integrations/99food/webhook/${conn.id}`, {
      headers: {
        'content-type': 'application/json',
        'x-99food-timestamp': stamp,
        'x-99food-signature': hmac,
      },
      data: body,
    });
    expect(resp.status()).toBe(200);
    return resp.json();
  };

  const jumpExtOrderId = `99F-JUMP-${unique('e2e')}`;
  const createdJump = await postSignedWebhook({
    eventId: `evt-jump-created-${unique('e2e')}`,
    eventType: 'ORDER_CREATED',
    externalStoreId,
    occurredAt: new Date().toISOString(),
    order: {
      externalOrderId: jumpExtOrderId,
      displayId: '99F-JMP',
      fulfillmentType: 'delivery',
      deliveryOwnership: 'marketplace',
      paymentType: 'platform_online',
      paymentMethod: 'pix',
      customerName: 'Cliente Salto Entregue',
      deliveryAddressText: 'Rua Salto Direto, 10',
      subtotalCents: 4990,
      deliveryFeeCents: 600,
      discountCents: 0,
      totalCents: 5590,
      items: [
        {
          externalProductId: '99F-PIZZA-CAL-G',
          name: 'Calabresa Especial (99Food)',
          quantity: 1,
          unitPriceCents: 4990,
          totalCents: 4990,
          modifiers: [],
        },
      ],
    },
  });
  expect(createdJump.status).toBe('processed');
  const jumpOrderNumber = createdJump.orderNumber;

  const confirmedJump = await postSignedWebhook({
    eventId: `evt-jump-conf-${unique('e2e')}`,
    eventType: 'ORDER_CONFIRMED',
    externalStoreId,
    externalOrderId: jumpExtOrderId,
    occurredAt: new Date(Date.now() + 1000).toISOString(),
  });
  expect(confirmedJump.status).toBe('processed');

  const deliveredJump = await postSignedWebhook({
    eventId: `evt-jump-deliv-${unique('e2e')}`,
    eventType: 'ORDER_DELIVERED',
    externalStoreId,
    externalOrderId: jumpExtOrderId,
    occurredAt: new Date(Date.now() + 2000).toISOString(),
  });
  expect(deliveredJump.status).toBe('processed');

  await page.getByRole('button', { name: 'Atualizar' }).click();
  const deliveredColumn = page.getByRole('region', { name: 'Coluna Concluídos' });
  await expect(deliveredColumn.getByTestId(`order-card-${jumpOrderNumber}`)).toBeVisible({
    timeout: 60000,
  });

  // Silenciar variável obB se não usada além de isolamento
  expect(obB.tenant.id).not.toBe(tenantId);
});

test('MVP-10.1 E2E: Modal 99Food preserva estado AUTHORIZED_SHOP_SELECTION_REQUIRED durante refresh em segundo plano e conclui /bind no Hub e em /integrations/99food', async ({
  page,
  request,
}) => {
  test.setTimeout(300000);
  const users = JSON.parse(fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'));
  const owner = users[0];
  const ownerToken = await passwordLogin(request, owner.email, owner.password);

  const createTenantAndEnterprise = async (prefix) => {
    const obRes = await request.post(`${api}/onboarding`, {
      headers: { authorization: `Bearer ${ownerToken}` },
      data: {
        tenant: { name: `Loja Modal ${prefix}`, slug: unique(prefix) },
        store: {
          name: `Matriz ${prefix}`,
          slug: unique(`matriz-${prefix}`),
          phone: '11988887777',
          address: { city: 'São Paulo', state: 'SP' },
        },
      },
    });
    expect(obRes.status()).toBe(201);
    const ob = await obRes.json();
    await upgradeTenantPlanToEnterprise(request, ob.tenant.id);
    return { tenantId: ob.tenant.id, storeId: ob.store.id };
  };

  const storeHub = await createTenantAndEnterprise('hub-modal');
  const storeDedicated = await createTenantAndEnterprise('page-modal');

  await page.route('**/*', localOnly);
  await page.goto('http://127.0.0.1:3000/login');
  await page.getByLabel('E-mail').fill(owner.email);
  await page.getByLabel('Senha').fill(owner.password);
  await page.getByRole('button', { name: /Entrar/i }).click();
  await page.waitForURL('**/dashboard', { timeout: 90000 });

  const runModalFlow = async ({ targetUrl, openButtonName, tenantId, storeId, shopId }) => {
    await page.evaluate(
      ([t, s]) => {
        localStorage.setItem('saas_tenant_id', t);
        localStorage.setItem('saas_store_id', s);
      },
      [tenantId, storeId],
    );

    let overviewCalls = 0;
    let connCalls = 0;
    let verifyIntercepted = false;

    const overviewHandler = async (route) => {
      overviewCalls += 1;
      if (overviewCalls > 1) {
        await new Promise((r) => setTimeout(r, 2500));
      }
      await route.continue();
    };
    const connHandler = async (route) => {
      connCalls += 1;
      if (connCalls > 1) {
        await new Promise((r) => setTimeout(r, 2500));
      }
      await route.continue();
    };
    const verifyHandler = async (route) => {
      if (!verifyIntercepted) {
        verifyIntercepted = true;
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            authorized: false,
            state: 'AUTHORIZED_SHOP_SELECTION_REQUIRED',
            requiresShopIdConfirmation: true,
            candidates: [],
            connection: {
              id: '00000000-0000-4000-8000-000000000001',
              provider: '99food',
              status: 'awaiting_authorization',
              environment: 'sandbox',
              mode: 'sandbox_simulation',
              externalStoreId: null,
              externalStoreName: null,
              autoAcceptOrders: false,
              syncMenuAvailability: true,
              lastSyncAt: null,
              lastError: null,
            },
            message:
              'A API da 99Food não vincula automaticamente a sessão ao estabelecimento. Informe o shop_id da sua loja para comprovar e vincular.',
            simulated: true,
          }),
        });
        return;
      }
      await route.continue();
    };

    await page.route('**/api/integrations/overview', overviewHandler);
    await page.route('**/api/integrations/99food/connection', connHandler);
    await page.route('**/api/integrations/99food/self-service/verify', verifyHandler);

    try {
      await page.goto(targetUrl);
      await page.getByRole('button', { name: openButtonName }).click();
      const modal = page.getByRole('dialog');
      await expect(modal).toBeVisible({ timeout: 15000 });

      // Inicia autorização (chama /self-service/start real -> onUpdated com latência simulada de 2.5s)
      await modal.getByRole('button', { name: 'Conectar com 99Food' }).click();
      await expect(modal.getByRole('button', { name: 'Confirmar autorização' })).toBeVisible({
        timeout: 15000,
      });

      // Executa Confirmar autorização -> recebe AUTHORIZED_SHOP_SELECTION_REQUIRED
      await modal.getByRole('button', { name: 'Confirmar autorização' }).click();
      const shopInput = modal.locator('#nine9food-confirm-shop-id');
      await expect(shopInput).toBeVisible({ timeout: 15000 });

      // Dispara refresh em segundo plano (2.5s) e confirma que o modal não desmonta nem perde o campo
      await page.evaluate(() => {
        window.dispatchEvent(new Event('saas:store-change'));
      });
      await page.waitForTimeout(1200);
      await expect(modal).toBeVisible();
      await expect(shopInput).toBeVisible();
      await page.waitForTimeout(1600);
      await expect(modal).toBeVisible();
      await expect(shopInput).toBeVisible();

      // Preenche shop_id, executa /self-service/bind real e confirma persistência
      await shopInput.fill(shopId);
      const bindPromise = page.waitForResponse(
        (res) =>
          res.url().includes('/api/integrations/99food/self-service/bind') &&
          res.request().method() === 'POST',
      );
      await modal.getByRole('button', { name: 'Comprovar e vincular loja' }).click();
      const bindRes = await bindPromise;
      expect(bindRes.status()).toBe(201);

      await expect(modal.getByText('Conectado', { exact: true })).toBeVisible({ timeout: 15000 });

      // Fecha e reabre o modal para confirmar persistência da loja conectada
      await modal.getByRole('button', { name: 'Fechar janela' }).click();
      await expect(modal).toBeHidden({ timeout: 15000 });

      const reopenBtn =
        targetUrl.endsWith('/integrations/99food')
          ? page.getByRole('button', { name: 'Gerenciar conexão' })
          : page.getByRole('button', { name: 'Gerenciar' });
      await expect(reopenBtn).toBeVisible({ timeout: 15000 });
      await reopenBtn.click();
      await expect(modal).toBeVisible({ timeout: 15000 });
      await expect(modal.getByText('Conectado', { exact: true })).toBeVisible({ timeout: 15000 });
      await modal.getByRole('button', { name: 'Fechar janela' }).click();
    } finally {
      await page.unroute('**/api/integrations/overview', overviewHandler);
      await page.unroute('**/api/integrations/99food/connection', connHandler);
      await page.unroute('**/api/integrations/99food/self-service/verify', verifyHandler);
    }
  };

  // 1. Fluxo no Hub principal (/integrations)
  await runModalFlow({
    targetUrl: 'http://127.0.0.1:3000/integrations',
    openButtonName: 'Conectar',
    tenantId: storeHub.tenantId,
    storeId: storeHub.storeId,
    shopId: `72057594037${crypto.randomInt(100000, 999999)}`,
  });

  // 2. Fluxo na página dedicada (/integrations/99food)
  await runModalFlow({
    targetUrl: 'http://127.0.0.1:3000/integrations/99food',
    openButtonName: 'Conectar 99Food',
    tenantId: storeDedicated.tenantId,
    storeId: storeDedicated.storeId,
    shopId: `72057594038${crypto.randomInt(100000, 999999)}`,
  });
});



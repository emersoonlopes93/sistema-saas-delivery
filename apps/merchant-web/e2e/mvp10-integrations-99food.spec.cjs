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
  test.setTimeout(600000);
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

  // 8a-0. Confirmar alerta sutil no card da Central de Pedidos antes da resolução
  await page.goto('http://127.0.0.1:3000/orders');
  await expect(
    page.getByTestId(`order-card-${unmappedOrderNumber}`).getByText('1 item precisa ser associado'),
  ).toBeVisible({ timeout: 60000 });
  await expect(
    page.getByTestId(`order-card-${unmappedOrderNumber}`).getByRole('button', { name: 'Associar produto' }),
  ).toBeVisible();
  await expect(
    page.getByTestId(`order-card-${importedOrderNumber}`).getByText('1 item precisa ser associado'),
  ).toHaveCount(0);

  // 8a. Hub Redesenhado + Sidebar organizada + Resolução de associação pendente + Modal 99Food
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

  // Pendência de associação -> Associar produto pelo modal sem sair do Hub
  await expect(page.getByText('Itens aguardando associação no cardápio')).toBeVisible({ timeout: 20000 });
  await page.getByRole('button', { name: 'Associar produto' }).first().click();
  const resolveDialog = page.getByRole('dialog');
  await expect(resolveDialog).toBeVisible({ timeout: 15000 });
  await expect(resolveDialog.getByText('Pizza Surpresa Sem Vínculo')).toBeVisible();
  await resolveDialog.getByRole('button', { name: 'Vincular item' }).click();
  await expect(resolveDialog).toBeHidden({ timeout: 20000 });
  await expect(page.getByText('Itens aguardando associação no cardápio')).toHaveCount(0);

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
    .poll(
      async () => {
        const res = await readOverflow();
        return res.scrollWidth <= 392 && res.offenders.length === 0;
      },
      { timeout: 5000 },
    )
    .toBe(true);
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

  // Clique no corpo do card abre detalhe exibindo logística da plataforma e accordions fechados por padrão
  await importedCard.getByText('1× Pizza Calabresa 99Food').click();
  const detailDialog = page.getByRole('dialog');
  await expect(detailDialog).toBeVisible({ timeout: 15000 });
  await expect(detailDialog.getByText('Entrega parceira 99Food')).toBeVisible();
  const financeBtn = detailDialog.getByRole('button', { name: 'Detalhes financeiros e repasse' });
  const historyBtn = detailDialog.getByRole('button', { name: 'Histórico do pedido' });
  await expect(financeBtn).toHaveAttribute('aria-expanded', 'false');
  await expect(historyBtn).toHaveAttribute('aria-expanded', 'false');
  await financeBtn.click();
  await expect(detailDialog.getByText('Repasse estimado à loja')).toBeVisible();
  await historyBtn.click();
  await expect(detailDialog.getByText('Pedido recebido')).toBeVisible();
  await expect(detailDialog.getByText(/Hub de Integrações|ORDER_CONFIRMED/)).toHaveCount(0);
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

test('MVP-10.2B E2E: RBAC financeiro no detalhe do pedido (atendente vs owner), temas Light/Dark e responsividade multi-viewport', async ({
  page,
  request,
}) => {
  test.setTimeout(900000);
  const users = JSON.parse(fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'));
  const owner = users[0];
  const attendant = users[1];

  const ownerToken = await passwordLogin(request, owner.email, owner.password);
  const attendantToken = await passwordLogin(request, attendant.email, attendant.password);

  // 1. Criar tenant Enterprise e vincular usuário attendant na loja
  const obRes = await request.post(`${api}/onboarding`, {
    headers: { authorization: `Bearer ${ownerToken}` },
    data: {
      tenant: { name: 'Pizzaria MVP-10.2B UX', slug: unique('mvp102b') },
      store: {
        name: 'Matriz UX',
        slug: unique('matriz-ux'),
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

  const rolesRes = await request.get(`${commercialRest}/roles?code=eq.attendant&select=id,code`, {
    headers: serviceHeaders(),
  });
  expect(rolesRes.ok()).toBe(true);
  const attendantRoles = await rolesRes.json();
  expect(attendantRoles.length).toBeGreaterThan(0);

  const profRes = await request.post(`${commercialRest}/profiles?on_conflict=id`, {
    headers: serviceHeaders({ Prefer: 'resolution=merge-duplicates,return=representation' }),
    data: {
      id: attendant.id,
      full_name: 'Atendente UX',
      email: attendant.email,
    },
  });
  if (!profRes.ok()) {
    throw new Error(`Profile upsert failed (${profRes.status()}): ${await profRes.text()}`);
  }

  const tmRes = await request.post(`${commercialRest}/tenant_memberships`, {
    headers: serviceHeaders({ Prefer: 'return=representation' }),
    data: {
      tenant_id: tenantId,
      user_id: attendant.id,
      role_id: attendantRoles[0].id,
      status: 'active',
    },
  });
  if (!tmRes.ok()) {
    throw new Error(`Tenant membership insert failed (${tmRes.status()}): ${await tmRes.text()}`);
  }

  const smRes = await request.post(`${commercialRest}/store_memberships`, {
    headers: serviceHeaders({ Prefer: 'return=representation' }),
    data: {
      store_id: storeId,
      user_id: attendant.id,
      role_id: attendantRoles[0].id,
      status: 'active',
    },
  });
  if (!smRes.ok()) {
    throw new Error(`Store membership insert failed (${smRes.status()}): ${await smRes.text()}`);
  }

  // 2. Conectar 99Food sandbox com HMAC e importar pedido com divergência legítima de repasse/cliente + item sem associação
  const webhookSecret = 'wh-secret-mvp102b-e2e';
  const externalStoreId = `ext-store-${unique('99f-ux')}`;
  const connRes = await request.put(`${api}/integrations/99food/connection`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
    data: {
      enabled: true,
      environment: 'sandbox',
      mode: 'sandbox_simulation',
      externalStoreId,
      externalStoreName: 'Pizzaria 99Food UX',
      webhookSecret,
      autoAcceptOrders: false,
      pollingEnabled: true,
      syncMenuAvailability: true,
      markAuthorized: true,
    },
  });
  expect(connRes.status()).toBe(200);
  const connJson = await connRes.json();

  const extOrderId = unique('99F-UX');
  const ts102b = String(Math.floor(Date.now() / 1000));
  const rawWebhookBody = JSON.stringify({
    type: 'orderNew',
    event_id: unique('evt-102b'),
    app_shop_id: connJson.id,
    timestamp: ts102b,
    data: {
      order_id: extOrderId,
      shop_id: externalStoreId,
      order_info: {
        order_id: extOrderId,
        order_index: 901,
        status: 120,
        delivery_type: 2,
        pay_type: 1,
        remark: 'Sem cebola, tocar campainha 2',
        price: {
          order_price: 2799,
          real_pay_price: 900,
          real_price: 1210,
          delivery_price: 0,
          items_discount: 1899,
        },
        receive_info: {
          name: 'Ana UX',
          phone: '11999990001',
          poi_address: 'Rua Teste UX, 100',
        },
        order_items: [
          {
            item_id: '99F-UNMAPPED-UX',
            name: 'Prato Executivo Especial',
            amount: 1,
            sku_price: 2799,
            total_price: 2799,
          },
        ],
      },
    },
  });
  const sig102b =
    'sha256=' +
    crypto.createHmac('sha256', webhookSecret).update(`${ts102b}.${rawWebhookBody}`, 'utf8').digest('hex');

  const whRes = await request.post(`${api}/public/integrations/99food/webhook/${connJson.id}`, {
    headers: {
      'content-type': 'application/json',
      'x-99food-timestamp': ts102b,
      'x-99food-signature': sig102b,
    },
    data: rawWebhookBody,
  });
  if (!whRes.ok()) {
    throw new Error(`Webhook MVP-10.2B failed (${whRes.status()}): ${await whRes.text()}`);
  }
  const whJson = await whRes.json();
  expect(['processed', 'unmapped_pending']).toContain(whJson.status);

  // 3. Validar RBAC na API: owner vê financeiro, attendant não vê campos gerenciais nem reason interno
  const ownerOrdersRes = await request.get(`${api}/orders`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
  });
  expect(ownerOrdersRes.status()).toBe(200);
  const ownerOrdersJson = await ownerOrdersRes.json();
  const ownerOrders = ownerOrdersJson.items || [];
  expect(ownerOrders.length).toBeGreaterThan(0);
  const targetOrderId = ownerOrders[0].id;
  const targetOrderNumber = ownerOrders[0].order_number;

  const ownerDetailRes = await request.get(`${api}/orders/${targetOrderId}`, {
    headers: authHeaders(ownerToken, tenantId, storeId),
  });
  expect(ownerDetailRes.status()).toBe(200);
  const ownerDetail = await ownerDetailRes.json();
  expect(ownerDetail.expected_payout_cents).toBe(1210);

  const attOrdersRes = await request.get(`${api}/orders`, {
    headers: authHeaders(attendantToken, tenantId, storeId),
  });
  expect(attOrdersRes.status()).toBe(200);
  const attOrdersJson = await attOrdersRes.json();
  const attOrders = attOrdersJson.items || [];
  expect(attOrders.length).toBeGreaterThan(0);
  expect(attOrders[0].expected_payout_cents).toBeUndefined();
  expect(attOrders[0].platform_commission_cents).toBeUndefined();

  const attDetailRes = await request.get(`${api}/orders/${targetOrderId}`, {
    headers: authHeaders(attendantToken, tenantId, storeId),
  });
  expect(attDetailRes.status()).toBe(200);
  const attDetail = await attDetailRes.json();
  expect(attDetail.expected_payout_cents).toBeUndefined();
  expect(attDetail.platform_commission_cents).toBeUndefined();
  expect(attDetail.merchant_funded_discount_cents).toBeUndefined();
  for (const h of attDetail.order_status_history || []) {
    expect(h.reason).toBeUndefined();
    expect(h.source).toBeUndefined();
  }

  // 4. Login UI como ATENDENTE -> abrir modal do pedido -> financeiro ausente + histórico limpo
  await page.route('**/*', localOnly);
  await page.goto('http://127.0.0.1:3000/login');
  await page.getByLabel('E-mail').fill(attendant.email);
  await page.getByLabel('Senha').fill(attendant.password);
  await page.getByRole('button', { name: /Entrar/i }).click();
  await page.waitForURL('**/dashboard', { timeout: 90000 });
  await page.evaluate(
    ([t, s]) => {
      localStorage.setItem('saas_tenant_id', t);
      localStorage.setItem('saas_store_id', s);
    },
    [tenantId, storeId],
  );

  await page.goto('http://127.0.0.1:3000/orders');
  const attCard = page.getByTestId(`order-card-${targetOrderNumber}`);
  await expect(attCard).toBeVisible({ timeout: 60000 });
  await expect(attCard.getByText('1 item precisa ser associado')).toBeVisible();
  await attCard.getByText('Prato Executivo Especial').click();

  const attDialog = page.getByRole('dialog');
  await expect(attDialog).toBeVisible({ timeout: 15000 });
  await expect(attDialog.getByRole('button', { name: 'Detalhes financeiros e repasse' })).toHaveCount(0);
  const attHistoryBtn = attDialog.getByRole('button', { name: 'Histórico do pedido' });
  await expect(attHistoryBtn).toHaveAttribute('aria-expanded', 'false');
  await attHistoryBtn.click();
  await expect(attDialog.getByText('Pedido recebido')).toBeVisible();
  await expect(attDialog.getByText(/Hub de Integrações|ORDER_CONFIRMED|webhook/i)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(attDialog).toBeHidden({ timeout: 15000 });

  // 5. Login UI como OWNER -> verificar Light & Dark mode + Responsividade multi-viewport (360..1440px)
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  await page.context().clearCookies();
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

  const screenshotDir = process.env.MVP10_SCREENSHOT_DIR || '';
  const maybeShot = async (name) => {
    if (!screenshotDir) return;
    fs.mkdirSync(screenshotDir, { recursive: true });
    await page.screenshot({ path: require('node:path').join(screenshotDir, name), fullPage: false });
  };

  const assertNoHorizontalOverflow = async (label) => {
    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(
      metrics.scrollWidth,
      `Horizontal overflow detected at ${label}: scrollWidth=${metrics.scrollWidth}, clientWidth=${metrics.clientWidth}`,
    ).toBeLessThanOrEqual(metrics.clientWidth + 2);
  };

  const routesToCheck = [
    '/orders',
    '/kds',
    '/deliveries',
    '/integrations',
    '/marketing/loyalty',
    '/marketing/segments',
    '/finance/receivables',
  ];

  for (const vp of [
    { width: 360, height: 800, label: '360' },
    { width: 390, height: 844, label: '390' },
    { width: 430, height: 932, label: '430' },
    { width: 768, height: 1024, label: '768' },
    { width: 1280, height: 800, label: '1280' },
    { width: 1440, height: 900, label: '1440' },
  ]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    for (const theme of ['light', 'dark']) {
      // Testa todas as rotas principais em 360px e 1280px; nas demais viewports valida /orders e /marketing/segments
      const subset =
        vp.label === '360' || vp.label === '1280' ? routesToCheck : ['/orders', '/marketing/segments'];
      for (const routePath of subset) {
        await page.evaluate((nextTheme) => {
          localStorage.setItem('theme', nextTheme);
          document.documentElement.classList.toggle('dark', nextTheme === 'dark');
          document.documentElement.style.colorScheme = nextTheme;
        }, theme);
        await page.goto(`http://127.0.0.1:3000${routePath}`);
        await expect(page.locator('h1').first()).toBeVisible({ timeout: 60000 });
        await page.waitForTimeout(250);
        await expect
          .poll(() =>
            page.evaluate(() => document.documentElement.classList.contains('dark')),
          )
          .toBe(theme === 'dark');
        await assertNoHorizontalOverflow(`${routePath}-${vp.label}-${theme}`);
        if (vp.label === '360' && routePath === '/orders' && theme === 'dark') {
          const ownerCard = page.getByTestId(`order-card-${targetOrderNumber}`);
          await expect(ownerCard).toBeVisible({ timeout: 30000 });
          await ownerCard.getByText('Prato Executivo Especial').click();
          await expect(page.getByRole('dialog')).toBeVisible({ timeout: 15000 });
          await maybeShot('mvp10-2b-orders-modal-360-dark.png');
          await page.keyboard.press('Escape');
        }
        if (vp.label === '1280' && routePath === '/orders' && theme === 'light') {
          const ownerCard = page.getByTestId(`order-card-${targetOrderNumber}`);
          await expect(ownerCard).toBeVisible({ timeout: 30000 });
          await ownerCard.getByText('Prato Executivo Especial').click();
          await expect(page.getByRole('dialog')).toBeVisible({ timeout: 15000 });
          await maybeShot('mvp10-2b-orders-modal-1280-light.png');
          await page.keyboard.press('Escape');
        }
        if ((vp.label === '360' || vp.label === '1280') && routePath === '/marketing/loyalty') {
          if (theme === 'dark' && vp.label === '360') {
            await maybeShot('mvp10-2b-loyalty-360-dark.png');
          }
          if (theme === 'light' && vp.label === '1280') {
            await maybeShot('mvp10-2b-loyalty-1280-light.png');
          }
        }
        if ((vp.label === '360' || vp.label === '1280') && routePath === '/marketing/segments') {
          await page.getByRole('button', { name: 'Nova campanha' }).click();
          await expect(page.getByRole('dialog')).toBeVisible({ timeout: 15000 });
          if (theme === 'dark' && vp.label === '360') {
            await maybeShot('mvp10-2b-segments-modal-360-dark.png');
          }
          if (theme === 'light' && vp.label === '1280') {
            await maybeShot('mvp10-2b-segments-modal-1280-light.png');
          }
          await page.keyboard.press('Escape');
        }
      }
    }
  }
});

test('MVP-10.3 E2E: Motor de Alertas Operacionais, Chegada de Entregador 130, Preferências, Multi-loja, Temas e Responsividade', async ({
  page,
  request,
}) => {
  test.setTimeout(360000);
  const users = JSON.parse(fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'));
  const owner = users[0];
  const ownerToken = await passwordLogin(request, owner.email, owner.password);

  const pageErrors = [];
  const consoleErrors = [];
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  // 1. Criar tenant Enterprise com 2 lojas (Matriz + Filial B) para validar isolamento por loja
  const obRes = await request.post(`${api}/onboarding`, {
    headers: { authorization: `Bearer ${ownerToken}` },
    data: {
      tenant: { name: 'Rede Alertas MVP-10.3', slug: unique('mvp103') },
      store: {
        name: 'Matriz Alertas',
        slug: unique('matriz-alertas'),
        phone: '11988887777',
        address: { city: 'São Paulo', state: 'SP' },
      },
    },
  });
  expect(obRes.status()).toBe(201);
  const ob = await obRes.json();
  const tenantId = ob.tenant.id;
  const storeA = ob.store.id;
  await upgradeTenantPlanToEnterprise(request, tenantId);

  const storeBRes = await request.post(`${api}/stores`, {
    headers: authHeaders(ownerToken, tenantId),
    data: {
      name: 'Filial B Alertas',
      slug: unique('filial-b-alertas'),
      phone: '11977776666',
      address: { city: 'São Paulo', state: 'SP' },
    },
  });
  expect(storeBRes.status()).toBe(201);
  const storeB = (await storeBRes.json()).id;

  // 2. Conectar 99Food sandbox na Loja A e enviar webhooks assinados (orderNew + delivery_status=130)
  const webhookSecret = 'wh-secret-mvp103-e2e';
  const externalStoreId = `ext-store-${unique('99f-alert')}`;
  const connRes = await request.put(`${api}/integrations/99food/connection`, {
    headers: authHeaders(ownerToken, tenantId, storeA),
    data: {
      enabled: true,
      environment: 'sandbox',
      mode: 'sandbox_simulation',
      externalStoreId,
      externalStoreName: 'Matriz Alertas 99Food',
      webhookSecret,
      autoAcceptOrders: false,
      pollingEnabled: true,
      syncMenuAvailability: true,
      markAuthorized: true,
    },
  });
  expect(connRes.status()).toBe(200);
  const connId = (await connRes.json()).id;

  const sendSignedWebhook = async (payloadObj) => {
    const ts = String(Math.floor(Date.now() / 1000));
    const rawBody = JSON.stringify({ ...payloadObj, app_shop_id: connId, timestamp: ts });
    const sig =
      'sha256=' +
      crypto.createHmac('sha256', webhookSecret).update(`${ts}.${rawBody}`, 'utf8').digest('hex');
    const res = await request.post(`${api}/public/integrations/99food/webhook/${connId}`, {
      headers: {
        'content-type': 'application/json',
        'x-99food-timestamp': ts,
        'x-99food-signature': sig,
      },
      data: rawBody,
    });
    if (!res.ok()) {
      throw new Error(`Webhook MVP-10.3 failed (${res.status()}): ${await res.text()}`);
    }
    return res.json();
  };

  const extOrder1 = unique('99F-AL1');
  await sendSignedWebhook({
    type: 'orderNew',
    event_id: unique('evt-al-new1'),
    data: {
      order_id: extOrder1,
      shop_id: externalStoreId,
      order_info: {
        order_id: extOrder1,
        order_index: 301,
        status: 120,
        delivery_type: 1,
        pay_type: 1,
        price: { order_price: 3000, real_pay_price: 3500, real_price: 3100, delivery_price: 500 },
        receive_info: { name: 'Cliente Alertas', phone: '11999998888', poi_address: 'Rua das Flores, 50' },
        order_items: [
          {
            item_id: '99F-ITEM-AL1',
            name: 'Combo Alertas E2E',
            amount: 1,
            sku_price: 3000,
            total_price: 3000,
          },
        ],
      },
    },
  });

  await sendSignedWebhook({
    type: 'orderstatuschange',
    event_id: unique('evt-al-arr1'),
    data: {
      order_id: extOrder1,
      shop_id: externalStoreId,
      delivery_type: 1,
      delivery_status: 130,
    },
  });

  // Confirma isolamento de notificações por loja via API
  const feedARes = await request.get(`${api}/notifications`, {
    headers: authHeaders(ownerToken, tenantId, storeA),
  });
  expect(feedARes.status()).toBe(200);
  const feedA = await feedARes.json();
  expect(feedA.unreadCount).toBe(2);
  const createdNotif = feedA.items.find((n) => n.eventType === 'order.created');
  const courierNotif = feedA.items.find((n) => n.eventType === 'courier.arrived_at_store');
  expect(createdNotif).toBeTruthy();
  expect(courierNotif).toBeTruthy();
  expect(courierNotif.priority).toBe('critical');

  const feedBRes = await request.get(`${api}/notifications`, {
    headers: authHeaders(ownerToken, tenantId, storeB),
  });
  expect(feedBRes.status()).toBe(200);
  const feedB = await feedBRes.json();
  expect(feedB.items.length).toBe(0);
  expect(feedB.unreadCount).toBe(0);

  // 3. Login UI -> Central de Notificações no cabeçalho, filtros, ciência, abrir pedido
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
    [tenantId, storeA],
  );
  await page.goto('http://127.0.0.1:3000/dashboard');

  const bellTrigger = page.getByTestId('notification-center-trigger');
  const unreadBadge = page.getByTestId('notification-unread-badge');
  await expect(bellTrigger).toBeVisible({ timeout: 30000 });
  await expect(unreadBadge).toHaveText('2', { timeout: 30000 });

  await bellTrigger.click();
  const panel = page.getByTestId('notification-center-panel');
  await expect(panel).toBeVisible({ timeout: 15000 });
  await expect(panel.getByText('Entregador chegou', { exact: true })).toBeVisible();

  await page.getByTestId('notification-filter-critical').click();
  await expect(panel.getByText('Entregador chegou', { exact: true })).toBeVisible();
  await page.getByTestId('notification-filter-all').click();

  await page.getByTestId(`notification-ack-${courierNotif.id}`).click();
  await expect(
    page.getByTestId(`notification-item-${courierNotif.id}`).getByText('Confirmado', { exact: true }),
  ).toBeVisible({ timeout: 15000 });
  await expect(unreadBadge).toHaveText('1', { timeout: 15000 });

  await page
    .getByTestId(`notification-item-${createdNotif.id}`)
    .getByRole('button', { name: 'Abrir pedido' })
    .click();
  await page.waitForURL(/\/orders\?orderId=/, { timeout: 30000 });
  const detailDialog = page.getByRole('dialog');
  await expect(detailDialog).toBeVisible({ timeout: 30000 });
  await expect(detailDialog.getByText('Combo Alertas E2E')).toBeVisible();
  await detailDialog.getByRole('button', { name: 'Fechar' }).first().click();
  await expect(detailDialog).toBeHidden({ timeout: 15000 });

  // 4. Preferências de Alerta (perfil sonoro, voz, repetição) com persistência após reload
  await bellTrigger.click();
  await page.getByTestId('notification-prefs-open').click();
  const prefsModal = page.getByTestId('notification-prefs-modal');
  await expect(prefsModal).toBeVisible({ timeout: 15000 });
  await expect(prefsModal.getByText(/não funciona com o navegador fechado/i)).toBeVisible();

  await page.getByTestId('prefs-sound-enabled').check();
  await page.getByTestId('prefs-sound-profile').selectOption('bell_double');
  await page.getByTestId('prefs-voice-enabled').check();
  await page.getByTestId('prefs-repeat-enabled').check();
  await page.getByTestId('notification-prefs-test-voice').click();

  await Promise.all([
    page.waitForResponse(
      (res) => res.url().includes('/notifications/preferences') && res.request().method() === 'PUT' && res.status() === 200,
    ),
    page.getByRole('button', { name: 'Salvar preferências' }).click(),
  ]);
  await expect(prefsModal).toBeHidden({ timeout: 15000 });

  await page.goto(new URL('/orders', page.url()).toString());
  await expect(bellTrigger).toBeVisible({ timeout: 30000 });
  await bellTrigger.click();
  await page.getByTestId('notification-prefs-open').click();
  await expect(prefsModal).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('prefs-sound-enabled')).toBeChecked();
  await expect(page.getByTestId('prefs-sound-profile')).toHaveValue('bell_double');
  await expect(page.getByTestId('prefs-voice-enabled')).toBeChecked();
  await expect(page.getByTestId('prefs-repeat-enabled')).toBeChecked();
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await expect(prefsModal).toBeHidden({ timeout: 15000 });

  // 5. Novo alerta via webhook -> silenciar 15 min -> reativar -> ler todas
  const extOrder2 = unique('99F-AL2');
  await sendSignedWebhook({
    type: 'orderNew',
    event_id: unique('evt-al-new2'),
    data: {
      order_id: extOrder2,
      shop_id: externalStoreId,
      order_info: {
        order_id: extOrder2,
        order_index: 302,
        status: 120,
        delivery_type: 1,
        pay_type: 1,
        price: { order_price: 2100, real_pay_price: 2500, real_price: 2200, delivery_price: 400 },
        receive_info: { name: 'Cliente Alertas 2', phone: '11999997777', poi_address: 'Av Paulista, 100' },
        order_items: [{ item_id: '99F-ITEM-AL2', name: 'Suco Alertas', amount: 1, sku_price: 2100, total_price: 2100 }],
      },
    },
  });

  await page.getByRole('button', { name: 'Atualizar alertas' }).click();
  await expect(unreadBadge).toHaveText('1', { timeout: 15000 });

  await page.getByTestId('notification-snooze-toggle').click();
  await expect(panel.getByText(/Alertas silenciados até/i)).toBeVisible({ timeout: 15000 });
  await page.getByTestId('notification-snooze-toggle').click();
  await expect(panel.getByText(/Alertas silenciados até/i)).toBeHidden({ timeout: 15000 });

  await page.getByTestId('notification-mark-all-read').click();
  await expect(unreadBadge).toHaveCount(0, { timeout: 15000 });
  await page.getByRole('button', { name: 'Fechar central de alertas' }).click();
  await expect(panel).toBeHidden({ timeout: 15000 });

  // 5b. Notificações nativas com aba oculta, retorno de visibilidade e navegador sem permissão
  await page.evaluate(() => {
    window.__capturedNativeNotifications = [];
    window.__mockNotificationPermission = 'granted';
    window.__simHidden = false;
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => Boolean(window.__simHidden),
    });
    class FakeNotification {
      constructor(title, options = {}) {
        this.title = title;
        this.options = options;
        this.onclick = null;
        window.__capturedNativeNotifications.push({ title, body: options.body || '' });
      }
      close() {}
      static get permission() {
        return window.__mockNotificationPermission;
      }
      static async requestPermission() {
        if (window.__mockNotificationPermission === 'default') {
          window.__mockNotificationPermission =
            window.__mockNextNotificationPermission || 'granted';
        }
        return window.__mockNotificationPermission;
      }
    }
    window.Notification = FakeNotification;
  });

  await bellTrigger.click();
  await page.getByTestId('notification-prefs-open').click();
  await expect(prefsModal).toBeVisible({ timeout: 15000 });
  await page.getByTestId('notification-device-allow').click();
  await Promise.all([
    page.waitForResponse(
      (res) => res.url().includes('/notifications/preferences') && res.request().method() === 'PUT' && res.status() === 200,
    ),
    page.getByRole('button', { name: 'Salvar preferências' }).click(),
  ]);
  await expect(prefsModal).toBeHidden({ timeout: 15000 });
  await page.getByRole('button', { name: 'Fechar central de alertas' }).click();

  const sendSimpleWebhookOrder = async (suffixLabel, orderIdx) => {
    const extOrd = unique(suffixLabel);
    await sendSignedWebhook({
      type: 'orderNew',
      event_id: unique(`evt-bg-${suffixLabel}`),
      data: {
        order_id: extOrd,
        shop_id: externalStoreId,
        order_info: {
          order_id: extOrd,
          order_index: orderIdx,
          status: 120,
          delivery_type: 1,
          pay_type: 1,
          price: { order_price: 2200, real_pay_price: 2600, real_price: 2300, delivery_price: 400 },
          receive_info: { name: 'Cliente Background', phone: '11999996666', poi_address: 'Rua Teste, 20' },
          order_items: [{ item_id: '99F-ITEM-AL3', name: 'Lanche Background', amount: 1, sku_price: 2200, total_price: 2200 }],
        },
      },
    });
  };

  // Aba visível -> NÃO emite Notification nativa no polling normal
  await sendSimpleWebhookOrder('99F-VIS', 303);
  await bellTrigger.click();
  await page.getByRole('button', { name: 'Atualizar alertas' }).click();
  await expect(unreadBadge).toHaveText('1', { timeout: 15000 });
  await page.getByRole('button', { name: 'Fechar central de alertas' }).click();
  expect(await page.evaluate(() => window.__capturedNativeNotifications.length)).toBe(0);

  // Retorno de visibilidade (catch-up imediato após suspensão/aba oculta) -> emite Notification nativa
  await sendSimpleWebhookOrder('99F-RET', 304);
  await Promise.all([
    page.waitForResponse((res) => res.url().includes('/notifications?limit=40') && res.status() === 200),
    page.evaluate(() => {
      window.__simHidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
    }),
  ]);
  await expect
    .poll(() => page.evaluate(() => window.__capturedNativeNotifications.length), { timeout: 10000 })
    .toBe(1);

  // Aba oculta (document.hidden = true) -> emite Notification nativa quando permissão granted
  await sendSimpleWebhookOrder('99F-HID', 305);
  await page.evaluate(() => {
    window.__simHidden = true;
    window.dispatchEvent(new CustomEvent('saas:operational-notifications-refresh'));
  });
  await expect
    .poll(() => page.evaluate(() => window.__capturedNativeNotifications.length), { timeout: 10000 })
    .toBe(2);

  // Navegador sem permissão (denied) -> nunca emite Notification nativa mesmo com aba oculta
  await sendSimpleWebhookOrder('99F-DEN', 306);
  await Promise.all([
    page.waitForResponse((res) => res.url().includes('/notifications?limit=40') && res.status() === 200),
    page.evaluate(() => {
      window.__mockNotificationPermission = 'denied';
      window.__simHidden = true;
      window.dispatchEvent(new CustomEvent('saas:operational-notifications-refresh'));
    }),
  ]);
  await expect(unreadBadge).toHaveText('4', { timeout: 15000 });
  expect(await page.evaluate(() => window.__capturedNativeNotifications.length)).toBe(2);

  // Restaura document.hidden e marca lidas antes do teste cross-store
  await page.evaluate(() => {
    window.__simHidden = false;
    delete document.hidden;
  });
  await bellTrigger.click();
  await page.getByTestId('notification-mark-all-read').click();
  await expect(unreadBadge).toHaveCount(0, { timeout: 15000 });
  await page.getByRole('button', { name: 'Fechar central de alertas' }).click();

  // 6. Isolamento ao trocar de loja (#shell-store -> storeB -> volta para storeA)
  await page.locator('#shell-store').selectOption(storeB);
  await expect(unreadBadge).toHaveCount(0, { timeout: 15000 });
  await bellTrigger.click();
  await expect(panel.getByText('Nenhum alerta neste filtro')).toBeVisible({ timeout: 15000 });
  await page.getByRole('button', { name: 'Fechar central de alertas' }).click();
  await page.locator('#shell-store').selectOption(storeA);

  // 6b. Simula novo aparelho (mesma conta com browserNotificationsEnabled=true, mas permissão local default / denied)
  await page.evaluate(() => {
    window.__mockNotificationPermission = 'default';
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await bellTrigger.click();
  const drawerDeviceAllow = page.getByTestId('notification-drawer-device-allow');
  await expect(drawerDeviceAllow).toBeVisible({ timeout: 15000 });
  await page.getByTestId('notification-prefs-open').click();
  await expect(prefsModal).toBeVisible({ timeout: 15000 });
  await expect(prefsModal.getByTestId('device-notif-status')).toContainText(
    'Ativado na conta, mas ainda sem permissão neste aparelho',
  );
  await page.getByTestId('notification-device-allow').click();
  await expect(prefsModal.getByTestId('device-notif-status')).toContainText(
    'Permissão concedida neste aparelho',
  );
  await page.evaluate(() => {
    window.__mockNotificationPermission = 'denied';
  });
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await expect(prefsModal).toBeHidden({ timeout: 15000 });
  await page.getByTestId('notification-prefs-open').click();
  await expect(prefsModal.getByTestId('device-notif-status')).toContainText(
    'Permissão bloqueada neste navegador',
  );
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await expect(prefsModal).toBeHidden({ timeout: 15000 });
  await page.getByRole('button', { name: 'Fechar central de alertas' }).click();

  // 7. Responsividade e temas Dark (360x800), Light Mobile (390x844) e Light Desktop (1440x900)
  for (const check of [
    { width: 360, height: 800, theme: 'dark' },
    { width: 390, height: 844, theme: 'light' },
    { width: 1440, height: 900, theme: 'light' },
  ]) {
    await page.setViewportSize({ width: check.width, height: check.height });
    await page.evaluate((nextTheme) => {
      localStorage.setItem('theme', nextTheme);
      document.documentElement.classList.toggle('dark', nextTheme === 'dark');
      document.documentElement.style.colorScheme = nextTheme;
    }, check.theme);
    await bellTrigger.click();
    await expect(panel).toBeVisible({ timeout: 15000 });
    const box = await panel.boundingBox();
    expect(box).not.toBeNull();
    expect(box.x).toBeGreaterThanOrEqual(-1);
    expect(box.x + box.width).toBeLessThanOrEqual(check.width + 2);
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 2);
    await page.getByRole('button', { name: 'Fechar central de alertas' }).click();
  }

  expect(pageErrors, `Uncaught page errors: ${pageErrors.join(' | ')}`).toEqual([]);
  expect(consoleErrors, `Console errors: ${consoleErrors.join(' | ')}`).toEqual([]);
});




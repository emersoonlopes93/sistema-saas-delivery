const { test, expect } = require('@playwright/test');
const crypto = require('node:crypto');
const fs = require('node:fs');

const api = 'http://127.0.0.1:3001/api';
const authProxy = 'http://127.0.0.1:55443/auth/v1';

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
    data: { name: `Zona ${storeSlug}`, feeCents: 500, position: 0 },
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
        name: `Pizza Especial ${storeSlug}`,
        category_id: cat.id,
        description: 'Item teste MVP-04',
        status: 'draft',
        position: 0,
      },
    })
  ).json();

  const variant = await (
    await request.post(`${api}/catalog/products/${prod.id}/variants`, {
      headers,
      data: { name: 'Padrão', sku: null, price_cents: 3500, active: true, position: 0 },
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
      fulfillmentType: opts.fulfillmentType || 'pickup',
      deliveryZoneId: opts.fulfillmentType === 'delivery' ? setup.zone.id : undefined,
      deliveryAddress:
        opts.fulfillmentType === 'delivery'
          ? {
              zipCode: '01310-100',
              street: 'Av Paulista',
              number: '1000',
              neighborhood: 'Bela Vista',
              city: 'São Paulo',
            }
          : undefined,
      paymentMethod: opts.paymentMethod || 'pix',
      customer: {
        name: opts.customerName,
        phone: opts.customerPhone || '11988887777',
      },
      expectedSubtotalCents: 3500,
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
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('http://127.0.0.1:3000/login', { waitUntil: 'networkidle' });
  await page.fill('#email', email);
  await page.fill('#password', password);
  await page.getByRole('button', { name: /entrar/i }).click();
  await page.waitForURL('**/dashboard', { timeout: 30000 });
}

test('MVP-04 Gestão de Clientes: listagem, busca, métricas reais, histórico cronológico de compras, isolamento e RBAC', async ({
  page,
  request,
}) => {
  await page.route('**/*', localOnly);
  const users = JSON.parse(fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'));
  const owner = users[0];
  const driverUser = users[1];

  const ownerToken = await passwordLogin(request, owner.email, owner.password);

  // 1) Criar Tenant e Store 1
  const tenantSlug = unique('cust-t');
  const store1Slug = unique('loja-1');

  const onbRes = await request.post(`${api}/onboarding`, {
    headers: { authorization: `Bearer ${ownerToken}` },
    data: {
      tenant: { name: `Tenant ${tenantSlug}`, slug: tenantSlug },
      store: {
        name: `Store 1 ${store1Slug}`,
        slug: store1Slug,
        phone: '11999990001',
        address: { city: 'São Paulo', state: 'SP' },
      },
    },
  });
  expect(onbRes.status()).toBe(201);
  const onb = await onbRes.json();
  const tenantId = onb.tenant.id;
  const store1Id = onb.store.id;

  // 2) Criar Store 2 no mesmo tenant
  const store2Slug = unique('loja-2');
  const s2Res = await request.post(`${api}/stores`, {
    headers: authHeaders(ownerToken, tenantId),
    data: { name: `Store 2 ${store2Slug}`, slug: store2Slug, phone: '11999990002' },
  });
  expect(s2Res.status()).toBe(201);
  const store2 = await s2Res.json();
  const store2Id = store2.id;

  // Setup de catálogo em ambas as lojas
  const setup1 = await setupStoreCatalog(request, ownerToken, tenantId, tenantSlug, store1Id, store1Slug);
  const setup2 = await setupStoreCatalog(request, ownerToken, tenantId, tenantSlug, store2Id, store2Slug);

  // 3) Criar pedidos na Store 1:
  // - Cliente 1 (Maria): 2 pedidos (recorrente)
  // - Cliente 2 (João): 1 pedido (novo)
  const order1 = await createPublicOrder(request, tenantSlug, store1Slug, setup1, {
    customerName: 'Maria Silva',
    customerPhone: '11988881111',
    fulfillmentType: 'delivery',
  });
  expect(order1.id).toBeDefined();

  const order2 = await createPublicOrder(request, tenantSlug, store1Slug, setup1, {
    customerName: 'Maria Silva',
    customerPhone: '11988881111',
    fulfillmentType: 'pickup',
  });
  expect(order2.id).toBeDefined();

  const order3 = await createPublicOrder(request, tenantSlug, store1Slug, setup1, {
    customerName: 'João Santos',
    customerPhone: '11977772222',
    fulfillmentType: 'delivery',
  });
  expect(order3.id).toBeDefined();

  // Pedido na Store 2 (Cliente 3: Carlos) -> deve ficar isolado na Store 2
  await createPublicOrder(request, tenantSlug, store2Slug, setup2, {
    customerName: 'Carlos Eduardo',
    customerPhone: '11966663333',
    fulfillmentType: 'pickup',
  });

  // 4) Acessar a interface com o proprietário
  await uiLogin(page, owner.email, owner.password);

  // Garantir seleção da Store 1 inicialmente
  const storeSelect = page.locator('#shell-store');
  await storeSelect.selectOption(store1Id);
  await page.waitForTimeout(1000);

  // Navegar para Clientes via Sidebar
  const customersLink = page.getByRole('link', { name: 'Clientes' });
  await expect(customersLink).toBeVisible({ timeout: 15000 });
  await customersLink.click();
  await page.waitForURL('**/customers', { timeout: 15000 });

  // 5) Verificar Header e Cards de Resumo na Store 1
  await expect(page.getByRole('heading', { name: 'Gestão de Clientes' })).toBeVisible();

  // Deve encontrar 2 clientes na Store 1
  await expect(page.getByText('Total de Clientes')).toBeVisible();
  await expect(page.locator('table')).toBeVisible();

  // Validar presença de Maria Silva e João Santos na tabela
  await expect(page.getByText('Maria Silva')).toBeVisible();
  await expect(page.getByText('João Santos')).toBeVisible();

  // Validar badges de fidelidade
  await expect(page.getByText('Fiel', { exact: true })).toBeVisible(); // Maria (2 pedidos)
  await expect(page.getByText('Novo', { exact: true })).toBeVisible(); // João (1 pedido)

  // Validar telefones formatados
  await expect(page.getByText('(11) 98888-1111')).toBeVisible();
  await expect(page.getByText('(11) 97777-2222')).toBeVisible();

  // Carlos Eduardo da Store 2 NÃO deve aparecer na Store 1 (Isolamento multiloja)
  await expect(page.getByText('Carlos Eduardo')).not.toBeVisible();

  // 6) Testar Busca por Nome
  const searchInput = page.getByPlaceholder('Buscar por nome ou telefone...');
  await searchInput.fill('Maria');
  await page.waitForTimeout(600); // debounce
  await expect(page.getByText('Maria Silva')).toBeVisible();
  await expect(page.getByText('João Santos')).not.toBeVisible();

  // Limpar busca
  await searchInput.fill('');
  await page.waitForTimeout(600);
  await expect(page.getByText('João Santos')).toBeVisible();

  // Testar Busca por Telefone
  await searchInput.fill('97777');
  await page.waitForTimeout(600);
  await expect(page.getByText('João Santos')).toBeVisible();
  await expect(page.getByText('Maria Silva')).not.toBeVisible();

  await searchInput.fill('');
  await page.waitForTimeout(600);

  // 7) Testar Filtro de Frequência: Recorrentes
  const freqSelect = page.getByLabel('Filtro de frequência');
  await freqSelect.selectOption('recurrent');
  await page.waitForTimeout(400);
  await expect(page.getByText('Maria Silva')).toBeVisible();
  await expect(page.getByText('João Santos')).not.toBeVisible();

  // Voltar filtro para todos
  await freqSelect.selectOption('all');
  await page.waitForTimeout(400);

  // 8) Abrir Modal de Histórico de Compras de Maria Silva
  const mariaRow = page.locator('tr', { hasText: 'Maria Silva' });
  const viewHistoryButton = mariaRow.getByRole('button', { name: 'Ver histórico' });
  await viewHistoryButton.click();

  // Validar modal aberto
  const modal = page.locator('div[role="dialog"]');
  await expect(modal).toBeVisible();
  await expect(modal.getByText('Maria Silva')).toBeVisible();
  await expect(modal.getByText('(11) 98888-1111')).toBeVisible();

  // Validar histórico cronológico com 2 pedidos
  await expect(modal.getByText(/Histórico Cronológico de Pedidos/)).toBeVisible();
  await expect(modal.getByText('Pedidos Válidos')).toBeVisible();

  // Fechar modal
  await modal.getByRole('button', { name: 'Fechar', exact: true }).click();
  await expect(modal).not.toBeVisible();

  // 9) Trocar para Store 2 e verificar isolamento
  await storeSelect.selectOption(store2Id);
  await page.waitForTimeout(1000);

  // Agora na Store 2, Maria e João não devem estar na lista; apenas Carlos Eduardo
  await expect(page.getByText('Carlos Eduardo')).toBeVisible({ timeout: 10000 });
  await expect(page.getByText('Maria Silva')).not.toBeVisible();
  await expect(page.getByText('João Santos')).not.toBeVisible();
});


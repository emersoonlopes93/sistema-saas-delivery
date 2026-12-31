const { test, expect } = require('@playwright/test');

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const STORE_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';

const U = (n) => `44444444-4444-4444-8444-${String(n).padStart(12, '0')}`;
const ORD_OWN = U(1);
const ORD_MKT = U(2);
const ITEM_GUARANA = U(10);
const ITEM_UNMAPPED = U(11);
const ITEM_CONCURRENT = U(12);
const PROD_GUARANA = U(20);
const VAR_GUARANA = U(21);
const PROD_COCA = U(22);
const VAR_COCA = U(23);
const PROD_PEPSI = U(24);
const VAR_PEPSI = U(25);
const PROD_COMBO = U(30);
const VAR_COMBO = U(31);
const COMBO_GRP = U(32);
const COMBO_ITEM_COCA = U(33);
const PROD_PIZZA = U(40);
const VAR_PIZZA = U(41);
const PIZZA_SIZE = U(42);
const FLAV_MUC = U(43);
const FLAV_CAL = U(44);

async function setupHarness(page) {
  page.on('pageerror', (err) => console.error('WEB_PAGEERROR:', err.message, err.stack));
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const mockToken = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({
    sub: USER_ID,
    aud: 'authenticated',
    role: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.sig`;
  const sessionObj = {
    access_token: mockToken,
    refresh_token: 'mock-refresh',
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    expires_in: 3600,
    token_type: 'bearer',
    user: { id: USER_ID, email: 'gestor@pedehub.local' },
  };

  await page.context().addCookies([
    {
      name: 'sb-127-auth-token',
      value: 'base64-' + Buffer.from(JSON.stringify(sessionObj)).toString('base64url'),
      domain: '127.0.0.1',
      path: '/',
    },
  ]);

  await page.addInitScript(
    ({ tenantId, storeId, sessionJson }) => {
      try {
        localStorage.setItem('saas_tenant_id', tenantId);
        localStorage.setItem('saas_tenant_name', 'Pizzaria & Burger PedeHub');
        localStorage.setItem('saas_tenant_slug', 'pizzaria-pedehub');
        localStorage.setItem('saas_store_id', storeId);
        localStorage.setItem('saas_store_name', 'Matriz Centro');
        localStorage.setItem('saas_store_slug', 'matriz-centro');
        localStorage.setItem('sb-127-auth-token', sessionJson);
      } catch {}
    },
    { tenantId: TENANT_ID, storeId: STORE_ID, sessionJson: JSON.stringify(sessionObj) },
  );

  const state = {
    ownOrder: {
      id: ORD_OWN,
      order_number: 218,
      commercial_version: 1,
      source: 'storefront',
      external_provider: null,
      external_order_id: null,
      external_display_id: null,
      has_unmapped_items: false,
      customer_name: 'Ana Souza',
      customer_phone: '11988887777',
      fulfillment_type: 'pickup',
      operational_status: 'pending',
      payment_method: 'pix',
      payment_status: 'pending',
      subtotal_cents: 1000,
      delivery_fee_cents: 0,
      discount_cents: 0,
      total_cents: 1000,
      created_at: new Date().toISOString(),
      order_items: [
        {
          id: ITEM_GUARANA,
          product_id: PROD_GUARANA,
          variant_id: VAR_GUARANA,
          item_kind: 'simple',
          product_name: 'Guaraná 2 L',
          variant_name: '2 L',
          quantity: 1,
          unit_price_cents: 1000,
          extras_cents: 0,
          total_cents: 1000,
          notes: null,
          order_item_modifiers: [],
        },
      ],
      order_status_history: [],
    },
    mktOrder: {
      id: ORD_MKT,
      order_number: 153,
      commercial_version: 1,
      source: '99food',
      external_provider: '99food',
      external_order_id: '5764607523034234880123456',
      external_display_id: '07284',
      has_unmapped_items: true,
      customer_name: 'Carlos Lima',
      customer_phone: '11999990000;012345',
      fulfillment_type: 'delivery',
      delivery_ownership: 'marketplace',
      operational_status: 'accepted',
      payment_method: 'card',
      payment_status: 'paid',
      external_payment_status: 'paid',
      collection_responsibility: 'marketplace',
      subtotal_cents: 3200,
      delivery_fee_cents: 0,
      discount_cents: 0,
      total_cents: 3200,
      created_at: new Date().toISOString(),
      order_items: [
        {
          id: ITEM_UNMAPPED,
          product_id: null,
          variant_id: null,
          external_item_id: 'SKU-99-COCA',
          is_unmapped: true,
          item_kind: 'simple',
          product_name: 'Coca 2L Promo 99',
          variant_name: '2 L',
          quantity: 1,
          unit_price_cents: 3200,
          extras_cents: 0,
          total_cents: 3200,
          order_item_modifiers: [],
        },
      ],
      order_status_history: [],
    },
    ordersListCalls: 0,
    unmappedLoadCalls: 0,
    previewCalls: [],
    editCalls: [],
    reprintCalls: [],
    searchQueries: [],
  };

  const priceByProduct = {
    [PROD_GUARANA]: { name: 'Guaraná 2 L', variantId: VAR_GUARANA, variantName: '2 L', cents: 1000 },
    [PROD_COCA]: { name: 'Coca-Cola 2 L', variantId: VAR_COCA, variantName: '2 L', cents: 1300 },
    [PROD_PEPSI]: { name: 'Pepsi 2 L', variantId: VAR_PEPSI, variantName: '2 L', cents: 1300 },
  };

  await page.route('**/auth/v1/user**', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: USER_ID, email: 'gestor@pedehub.local' }) }),
  );

  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    const p = u.pathname.replace(/^\/api/, '');

    if (p.startsWith('/assistance/')) {
      return route.fulfill({ status: 204, body: '' });
    }
    if (p === '/onboarding/user-tenants') {
      return route.fulfill({
        json: [
          {
            tenantId: TENANT_ID,
            tenantName: 'Pizzaria & Burger PedeHub',
            tenantSlug: 'pizzaria-pedehub',
            tenantStatus: 'active',
            role: 'owner',
            stores: [{ storeId: STORE_ID, storeName: 'Matriz Centro', storeSlug: 'matriz-centro' }],
          },
        ],
      });
    }
    if (p === '/entitlements') {
      return route.fulfill({
        json: {
          planCode: 'pro',
          activeModules: ['catalog', 'orders', 'pos', 'deliveries', 'printing', 'integrations', 'finance'],
        },
      });
    }
    if (p.startsWith('/stores/')) {
      return route.fulfill({ json: { id: STORE_ID, name: 'Matriz Centro', status: 'active' } });
    }

    if (p === '/notifications' || p.startsWith('/notifications/')) {
      return route.fulfill({ json: { items: [], unreadCount: 0, soundEnabled: false, soundVolume: 0.5 } });
    }
    if (p === '/orders/after-sales' || p === '/orders/reviews' || p === '/deliveries/drivers') {
      return route.fulfill({ json: { items: [] } });
    }
    if (p === '/printing/printers') {
      return route.fulfill({ json: { items: [] } });
    }
    if (p === '/operating-hours/status') {
      return route.fulfill({ json: { isOpen: true, mode: 'auto' } });
    }

    if (p === '/orders' && req.method() === 'GET') {
      state.ordersListCalls += 1;
      const q = u.searchParams.get('search') || '';
      if (q) state.searchQueries.push(q);
      const all = [state.ownOrder, state.mktOrder];
      const filtered = q
        ? all.filter(
            (o) =>
              String(o.order_number) === q.replace(/^#/, '') ||
              (o.external_display_id && o.external_display_id.includes(q.replace(/^#/, ''))) ||
              o.customer_name.toLowerCase().includes(q.toLowerCase()),
          )
        : all;
      return route.fulfill({ json: { items: filtered, total: filtered.length } });
    }

    if (p === '/orders/edit-catalog' && req.method() === 'GET') {
      return route.fulfill({
        json: {
          items: [
            { id: PROD_GUARANA, name: 'Guaraná 2 L', product_kind: 'simple', minPriceCents: 1000 },
            { id: PROD_COCA, name: 'Coca-Cola 2 L', product_kind: 'simple', minPriceCents: 1300 },
            { id: PROD_PEPSI, name: 'Pepsi 2 L', product_kind: 'simple', minPriceCents: 1300 },
            { id: PROD_COMBO, name: 'Combo Família', product_kind: 'combo', minPriceCents: 2400 },
            { id: PROD_PIZZA, name: 'Pizza Grande Artesanal', product_kind: 'pizza', minPriceCents: 4800 },
          ],
        },
      });
    }

    if (p === `/orders/edit-catalog/combos/${PROD_COMBO}` && req.method() === 'GET') {
      return route.fulfill({
        json: {
          id: PROD_COMBO,
          name: 'Combo Família',
          comboVariantId: VAR_COMBO,
          version: 1,
          pricingMode: 'fixed_plus_surcharges',
          minPriceCents: 2400,
          groups: [
            {
              id: COMBO_GRP,
              name: 'Bebida do Combo',
              kind: 'choice',
              minQuantity: 1,
              maxQuantity: 1,
              position: 0,
              items: [
                {
                  id: COMBO_ITEM_COCA,
                  componentKind: 'simple',
                  componentProductId: PROD_COCA,
                  componentVariantId: VAR_COCA,
                  componentName: 'Coca-Cola 2 L',
                  variantName: '2 L',
                  quantity: 1,
                  surchargeCents: 200,
                  maxPicks: 1,
                  isDefault: true,
                  modifiersIncluded: true,
                  available: true,
                  unitPriceCents: 1300,
                  modifierGroups: [],
                },
              ],
            },
          ],
        },
      });
    }

    if (p === `/orders/edit-catalog/combos/${PROD_COMBO}/quote` && req.method() === 'POST') {
      return route.fulfill({
        json: {
          comboProductId: PROD_COMBO,
          comboName: 'Combo Família',
          comboVariantId: VAR_COMBO,
          comboVariantName: 'Combo',
          baseCents: 2200,
          extrasCents: 200,
          unitTotalCents: 2400,
        },
      });
    }

    if (p === `/orders/edit-catalog/pizzas/${PROD_PIZZA}` && req.method() === 'GET') {
      return route.fulfill({
        json: {
          id: PROD_PIZZA,
          name: 'Pizza Grande Artesanal',
          description: 'Massa longa fermentação',
          version: 1,
          pricingPolicy: 'proportional',
          minPriceCents: 4800,
          priceFrom: true,
          sizes: [
            {
              id: PIZZA_SIZE,
              variantId: VAR_PIZZA,
              name: 'Grande 8 fatias',
              slices: 8,
              divisions: [1, 2],
              minPriceCents: 4800,
              flavors: [
                { id: FLAV_MUC, name: 'Muçarela', description: 'Queijo muçarela', priceCents: 4800 },
                { id: FLAV_CAL, name: 'Calabresa', description: 'Calabresa artesanal', priceCents: 5600 },
              ],
              modifierGroups: [],
            },
          ],
        },
      });
    }

    if (p === `/orders/edit-catalog/pizzas/${PROD_PIZZA}/quote` && req.method() === 'POST') {
      const body = req.postDataJSON();
      const isHalf = body.parts === 2 && body.flavorIds.length === 2;
      const baseCents = isHalf ? 5200 : 4800;
      return route.fulfill({
        json: {
          pizzaProductId: PROD_PIZZA,
          pizzaName: 'Pizza Grande Artesanal',
          pizzaVersion: 1,
          pricingPolicy: 'proportional',
          sizeId: PIZZA_SIZE,
          variantId: VAR_PIZZA,
          sizeName: 'Grande 8 fatias',
          parts: body.parts,
          flavors: body.flavorIds.map((fid) => ({
            flavorId: fid,
            name: fid === FLAV_CAL ? 'Calabresa' : 'Muçarela',
            numerator: 1,
            denominator: body.parts,
            priceCents: fid === FLAV_CAL ? 5600 : 4800,
          })),
          modifiers: [],
          baseCents,
          extrasCents: 0,
          unitTotalCents: baseCents,
        },
      });
    }    if (p.startsWith('/catalog/products/') && p.endsWith('/variants')) {
      const prodId = p.split('/')[3];
      const meta = priceByProduct[prodId];
      return route.fulfill({
        json: meta
          ? [{ id: meta.variantId, name: meta.variantName, price_cents: meta.cents, active: true, availability: { available: true } }]
          : [],
      });
    }
    if (p.startsWith('/catalog/products/') && p.endsWith('/modifiers')) {
      return route.fulfill({ status: 404, json: { message: 'Rota /modifiers não existe na API real; use /complements' } });
    }
    if (p.startsWith('/catalog/products/') && p.endsWith('/complements')) {
      const prodId = p.split('/')[3];
      return route.fulfill({
        json: {
          productId: prodId,
          productKind: 'simple',
          scope: 'global_tenant',
          scopeNotice: '',
          groups: [],
        },
      });
    }
    if (p === '/catalog/products' && req.method() === 'GET') {
      return route.fulfill({
        json: {
          items: [
            { id: PROD_GUARANA, name: 'Guaraná 2 L', internal_code: 'BEB-01' },
            { id: PROD_COCA, name: 'Coca-Cola 2 L', internal_code: 'BEB-02' },
          ],
        },
      });
    }

    if (p === '/integrations/unmapped-items' && req.method() === 'GET') {
      state.unmappedLoadCalls += 1;
      return route.fulfill({
        json: state.mktOrder.has_unmapped_items
          ? [
              {
                orderItemId: ITEM_UNMAPPED,
                orderId: ORD_MKT,
                orderNumber: 153,
                provider: '99food',
                externalItemId: 'SKU-99-COCA',
                productName: 'Coca 2L Promo 99',
                variantName: '2 L',
                quantity: 1,
                totalCents: 3200,
              },
            ]
          : [],
      });
    }
    if (p === '/integrations/unmapped-items/resolve' && req.method() === 'POST') {
      state.mktOrder.has_unmapped_items = false;
      state.mktOrder.order_items[0].is_unmapped = false;
      state.mktOrder.order_items[0].product_id = PROD_COCA;
      state.mktOrder.order_items[0].variant_id = VAR_COCA;
      return route.fulfill({ json: { resolved: true } });
    }

    if (p === `/orders/${ORD_OWN}` && req.method() === 'GET') {
      return route.fulfill({ json: state.ownOrder });
    }
    if (p === `/orders/${ORD_MKT}` && req.method() === 'GET') {
      return route.fulfill({ json: state.mktOrder });
    }

    if (p === `/orders/${ORD_OWN}/edit/preview` && req.method() === 'POST') {
      const body = req.postDataJSON();
      state.previewCalls.push(body);
      const blockers = [];
      if (
        body.expectedVersion !== state.ownOrder.commercial_version ||
        body.expectedStatus !== state.ownOrder.operational_status
      ) {
        blockers.push({
          code: 'stale_order_version',
          message: 'O pedido foi alterado por outra pessoa ou mudou de status. Atualize e revise novamente.',
        });
      }
      let newSub = 0;
      const lines = [];
      for (const it of body.items) {
        if (it.kind === 'keep') {
          const ex = state.ownOrder.order_items.find((x) => x.id === it.orderItemId);
          const unit = ex ? ex.unit_price_cents : 1000;
          newSub += unit * it.quantity;
          lines.push({
            orderItemId: it.orderItemId,
            productName: ex ? ex.product_name : 'Item',
            variantName: ex ? ex.variant_name : null,
            quantity: it.quantity,
            modifiers: [],
            notes: it.notes ?? null,
            unitTotalCents: unit,
            totalCents: unit * it.quantity,
            isNew: false,
          });
        } else {
          let unit = 1300;
          let name = 'Item novo';
          let vName = '2 L';
          if (it.item.itemKind === 'combo') {
            unit = 2400;
            name = 'Combo Família';
            vName = 'Combo';
          } else if (it.item.itemKind === 'pizza') {
            unit = it.item.pizza.parts === 2 ? 5200 : 4800;
            name = 'Pizza Grande Artesanal';
            vName = 'Grande 8 fatias';
          } else if (priceByProduct[it.item.productId]) {
            unit = priceByProduct[it.item.productId].cents;
            name = priceByProduct[it.item.productId].name;
            vName = priceByProduct[it.item.productId].variantName;
          }
          newSub += unit * it.item.quantity;
          lines.push({
            orderItemId: null,
            productName: name,
            variantName: vName,
            quantity: it.item.quantity,
            modifiers: [],
            notes: it.notes ?? null,
            unitTotalCents: unit,
            totalCents: unit * it.item.quantity,
            isNew: true,
            replacesOrderItemId: it.replacesOrderItemId ?? null,
          });
        }
      }
      return route.fulfill({
        json: {
          orderId: ORD_OWN,
          version: state.ownOrder.commercial_version,
          operationalStatus: state.ownOrder.operational_status,
          paymentStatus: state.ownOrder.payment_status,
          previousSubtotalCents: state.ownOrder.subtotal_cents,
          newSubtotalCents: newSub,
          deliveryFeeCents: 0,
          discountCents: 0,
          previousTotalCents: state.ownOrder.total_cents,
          newTotalCents: newSub,
          differenceCents: newSub - state.ownOrder.total_cents,
          lines,
          blockers,
          warnings: [],
        },
      });
    }

    if (p === `/orders/${ORD_OWN}/edit` && req.method() === 'POST') {
      const body = req.postDataJSON();
      state.editCalls.push(body);
      const prevTotal = state.ownOrder.total_cents;
      state.ownOrder.commercial_version += 1;
      state.ownOrder.subtotal_cents = body.expectedTotalCents;
      state.ownOrder.total_cents = body.expectedTotalCents;
      return route.fulfill({
        json: {
          orderId: ORD_OWN,
          orderNumber: 218,
          revisionNumber: state.editCalls.length,
          version: state.ownOrder.commercial_version,
          previousTotalCents: prevTotal,
          newTotalCents: body.expectedTotalCents,
          differenceCents: body.expectedTotalCents - prevTotal,
          replayed: false,
        },
      });
    }

    if (p === `/orders/${ORD_OWN}/reprint-edit` && req.method() === 'POST') {
      const body = req.postDataJSON();
      state.reprintCalls.push(body);
      return route.fulfill({ json: { queued: 1, jobs: [{ jobId: 'j-1' }] } });
    }

    return route.fulfill({ json: {} });
  });

  return state;
}

test('Gestor Web: substituição Guaraná R$10 -> Coca-Cola R$13 (+R$3) e reimpressão de pedido alterado', async ({ page }) => {
  const state = await setupHarness(page);
  await page.goto('/orders');

  await expect(page.getByTestId('order-card-218')).toBeVisible();
  await page.getByTestId('order-card-218').click();

  await expect(page.getByTestId('order-edit-button')).toBeVisible();
  await page.getByTestId('order-edit-button').click();

  const dialog = page.getByRole('dialog', { name: 'Editar pedido #218' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Guaraná 2 L')).toBeVisible();

  await dialog.getByRole('button', { name: 'Substituir' }).click();
  await dialog.getByRole('button', { name: /Coca-Cola 2 L/ }).click();
  await dialog.getByRole('button', { name: 'Confirmar alteração' }).click();

  await expect(dialog.getByText('Coca-Cola 2 L')).toBeVisible();
  await expect(dialog.getByText('+R$ 3,00')).toBeVisible();

  await dialog.locator('#order-edit-reason').fill('Cliente pediu troca por Coca-Cola 2 L');
  await dialog.getByRole('button', { name: 'Revisar alteração' }).click();
  await dialog.getByRole('button', { name: 'Confirmar alteração' }).click();

  await expect(dialog.getByText(/Pedido alterado com sucesso \(Revisão #1\)/)).toBeVisible();
  expect(state.editCalls.length).toBe(1);
  expect(state.editCalls[0].expectedVersion).toBe(1);
  expect(state.editCalls[0].expectedTotalCents).toBe(1300);

  await dialog.getByRole('button', { name: /Reimprimir na cozinha/ }).click();
  await expect(dialog.getByText(/Comanda de alteração enviada para 1 impressora/)).toBeVisible();
  expect(state.reprintCalls[0].revisionNumber).toBe(1);
});

test('Gestor Web: inclusão completa de Combo e Pizza fracionada (meio a meio) no editor de pedidos', async ({ page }) => {
  const state = await setupHarness(page);
  await page.goto('/orders');

  await page.getByTestId('order-card-218').click();
  await page.getByTestId('order-edit-button').click();

  const dialog = page.getByRole('dialog', { name: 'Editar pedido #218' });
  await expect(dialog).toBeVisible();

  // 1. Adicionar Combo Família
  await dialog.getByRole('button', { name: 'Adicionar produto' }).click();
  await dialog.getByRole('button', { name: /Combo Família/ }).click();
  const comboDialog = page.getByRole('dialog', { name: /Configurar combo Combo Família/ });
  await expect(comboDialog).toBeVisible();
  await expect(comboDialog.getByText(/Total: R\$\s*24,00/)).toBeVisible();
  await comboDialog.getByRole('button', { name: 'Adicionar combo' }).click();
  await expect(dialog.getByText('Combo Família')).toBeVisible();

  // 2. Adicionar Pizza Grande Artesanal meio a meio (Muçarela + Calabresa = R$ 52,00)
  await dialog.getByRole('button', { name: 'Adicionar produto' }).click();
  await dialog.getByRole('button', { name: /Pizza Grande Artesanal/ }).click();
  const pizzaDialog = page.getByRole('dialog', { name: /Configurar Pizza Grande Artesanal/ });
  await expect(pizzaDialog).toBeVisible();
  await pizzaDialog.getByRole('radio', { name: /2 sabores/i }).click();
  await pizzaDialog.getByRole('button', { name: 'Adicionar parte de Muçarela' }).click();
  await pizzaDialog.getByRole('button', { name: 'Adicionar parte de Calabresa' }).click();
  await pizzaDialog.getByRole('button', { name: /^Adicionar · R\$/ }).click();

  await expect(dialog.getByText('Pizza Grande Artesanal')).toBeVisible();
  // Guaraná (10,00) + Combo (24,00) + Pizza 1/2 a 1/2 (52,00) = R$ 86,00 (+R$ 76,00)
  await expect(dialog.getByText('+R$ 76,00')).toBeVisible();

  await dialog.locator('#order-edit-reason').fill('Inclusão de combo e pizza meio a meio');
  await dialog.getByRole('button', { name: 'Revisar alteração' }).click();
  await dialog.getByRole('button', { name: 'Confirmar alteração' }).click();

  await expect(dialog.getByText(/Revisão #1/)).toBeVisible();
  const sentKinds = state.editCalls[0].items.map((i) => (i.kind === 'keep' ? 'keep' : i.item.itemKind));
  expect(sentKinds).toEqual(['keep', 'combo', 'pizza']);
});

test('Gestor Web: concorrência entre dois operadores bloqueia sobrescrita silenciosa e permite recarregar pedido atual', async ({ page }) => {
  const state = await setupHarness(page);
  await page.goto('/orders');

  await page.getByTestId('order-card-218').click();
  await page.getByTestId('order-edit-button').click();

  const dialog = page.getByRole('dialog', { name: 'Editar pedido #218' });
  await expect(dialog).toBeVisible();

  // Segundo operador adiciona um item concorrentemente no backend (versão sobe 1 -> 2)!
  state.ownOrder.commercial_version = 2;
  state.ownOrder.subtotal_cents = 2300;
  state.ownOrder.total_cents = 2300;
  state.ownOrder.order_items.push({
    id: ITEM_CONCURRENT,
    product_id: PROD_COCA,
    variant_id: VAR_COCA,
    item_kind: 'simple',
    product_name: 'Coca-Cola 2 L (Operador 2)',
    variant_name: '2 L',
    quantity: 1,
    unit_price_cents: 1300,
    extras_cents: 0,
    total_cents: 1300,
    notes: null,
    order_item_modifiers: [],
  });

  // Operador 1 tenta alterar a observação do rascunho antigo (v1): preview envia expectedVersion=1 e acusa conflito!
  await dialog.getByPlaceholder('Observação do item (opcional)').fill('Gelado');
  await expect(dialog.getByTestId('order-edit-conflict-banner')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Revisar alteração' })).toBeDisabled();

  // Operador 1 clica em "Recarregar pedido atual": carrega v2 com o item do Operador 2 sem perder sincronia!
  await dialog.getByRole('button', { name: 'Recarregar pedido atual' }).click();
  await expect(dialog.getByText('Coca-Cola 2 L (Operador 2)')).toBeVisible();
  await expect(dialog.getByText('Versão #2')).toBeVisible();
  await expect(dialog.getByTestId('order-edit-conflict-banner')).toHaveCount(0);
});

test('Gestor Web: marketplace (99Food · #07284 + PedeHub #153), busca, discagem tel:;ID, bloqueio de edição e estabilidade do modal durante polling', async ({ page }) => {
  const state = await setupHarness(page);
  await page.goto('/orders');

  // 1. Exibição prioritária do número comercial externo com zeros à esquerda + interno secundário
  const mktCard = page.getByTestId('order-card-153');
  await expect(mktCard).toContainText('99Food · #07284');
  await expect(mktCard).toContainText('PedeHub #153');

  // 2. Busca por número externo #07284
  const searchBox = page.getByLabel('Buscar pedido por número ou cliente');
  await searchBox.fill('#07284');
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();
  await expect(page.getByTestId('order-card-153')).toBeVisible();
  await expect(page.getByTestId('order-card-218')).toHaveCount(0);
  await searchBox.fill('');
  await page.getByRole('button', { name: 'Buscar', exact: true }).click();

  // 3. Detalhes do pedido 99Food: sem botão Editar pedido, com discagem tel:11999990000;012345 e botão Copiar
  await mktCard.click();
  await expect(page.getByTestId('order-edit-button')).toHaveCount(0);
  const dialLink = page.getByRole('link', { name: /Ligar \(com ID\)/i });
  await expect(dialLink).toHaveAttribute('href', 'tel:11999990000;012345');

  // 4. Abrir ResolveUnmappedProductModal e verificar estabilidade durante múltiplos ciclos de polling de /orders
  await page.getByRole('dialog').getByRole('button', { name: 'Associar produto' }).click();
  const resolveModal = page.getByRole('dialog', { name: 'Associar item ao cardápio' });
  await expect(resolveModal).toBeVisible();

  const productSelect = resolveModal.locator('#resolve-catalog-product');
  await productSelect.selectOption(PROD_COCA);
  await expect(productSelect).toHaveValue(PROD_COCA);
  const initialLoads = state.unmappedLoadCalls;
  const pollsBefore = state.ordersListCalls;

  // Aguarda pelo menos 2 ciclos reais de polling de pedidos (ou força visibilidade/focus + espera)
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
  });
  await page.waitForTimeout(1200);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
  });
  await page.waitForTimeout(1200);

  await expect.poll(() => state.ordersListCalls, { timeout: 20000 }).toBeGreaterThan(pollsBefore);
  // O modal NÃO recarregou unmapped-items nem resetou o produto selecionado para o primeiro da lista!
  expect(state.unmappedLoadCalls).toBe(initialLoads);
  await expect(productSelect).toHaveValue(PROD_COCA);

  await resolveModal.getByRole('button', { name: 'Vincular item' }).click();
  await expect(resolveModal).toHaveCount(0);
});
test('Gestor Web: recuperação idempotente após falha de conexão (502 pós-commit) + polling sem duplicar revisão', async ({ page }) => {
  const state = await setupHarness(page);
  let committedRevisions = 0;
  let committedKey = null;
  let attempt = 0;

  await page.route('**/api/orders/' + ORD_OWN + '/edit', async (route) => {
    const body = route.request().postDataJSON();
    state.editCalls.push(body);
    attempt += 1;
    if (attempt === 1) {
      // Simula commit real no backend antes da resposta se perder (502)!
      committedRevisions = 1;
      committedKey = body.idempotencyKey;
      state.ownOrder.commercial_version = 2;
      state.ownOrder.subtotal_cents = body.expectedTotalCents;
      state.ownOrder.total_cents = body.expectedTotalCents;
      state.ownOrder.order_items = [
        {
          id: ITEM_GUARANA,
          product_id: PROD_COCA,
          variant_id: VAR_COCA,
          item_kind: 'simple',
          product_name: 'Coca-Cola 2 L',
          variant_name: '2 L',
          quantity: 1,
          unit_price_cents: 1300,
          extras_cents: 0,
          total_cents: 1300,
          order_item_modifiers: [],
        },
      ];
      return route.fulfill({
        status: 502,
        json: { message: 'Falha de conexão após o envio' },
      });
    }
    expect(body.idempotencyKey).toBe(committedKey);
    expect(body.expectedVersion).toBe(1);
    return route.fulfill({
      json: {
        orderId: ORD_OWN,
        orderNumber: 218,
        revisionNumber: committedRevisions,
        version: 2,
        previousTotalCents: 1000,
        newTotalCents: body.expectedTotalCents,
        differenceCents: body.expectedTotalCents - 1000,
        replayed: true,
      },
    });
  });

  await page.goto('/orders');
  await page.getByTestId('order-card-218').click();
  await page.getByTestId('order-edit-button').click();

  const dialog = page.getByRole('dialog', { name: 'Editar pedido #218' });
  await expect(dialog).toBeVisible();

  await dialog.getByRole('button', { name: 'Substituir' }).click();
  await dialog.getByRole('button', { name: /Coca-Cola 2 L/ }).click();
  await dialog.getByRole('button', { name: 'Confirmar alteração' }).click();

  await dialog.locator('#order-edit-reason').fill('Troca com queda de rede');
  await dialog.getByRole('button', { name: 'Revisar alteração' }).click();
  await dialog.getByRole('button', { name: 'Confirmar alteração' }).click();

  // Resultado incerto exibido; força polling que detecta a própria versão v2!
  await expect(dialog.getByTestId('order-edit-uncertain-banner')).toBeVisible();
  await expect(dialog.getByTestId('order-edit-conflict-banner')).toHaveCount(0);
  const pollsBefore = state.ordersListCalls;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => state.ordersListCalls, { timeout: 15000 }).toBeGreaterThan(pollsBefore);

  // Banner incerto permanece ativo e controles de edição permanecem bloqueados
  await expect(dialog.getByTestId('order-edit-uncertain-banner')).toBeVisible();
  await expect(dialog.locator('#order-edit-reason')).toBeDisabled();

  // Fechar (Cancelar) e reabrir NÃO descarta a tentativa incerta!
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByTestId('order-card-218').click();
  await page.getByTestId('order-edit-button').click();
  await expect(dialog.getByTestId('order-edit-uncertain-banner')).toBeVisible();

  // Recarregar a página inteira (reload) e reabrir também preserva a mesma chave/payload!
  await page.reload();
  await page.getByTestId('order-card-218').click();
  await page.getByTestId('order-edit-button').click();
  await expect(dialog.getByTestId('order-edit-uncertain-banner')).toBeVisible();
  await expect(dialog.locator('#order-edit-reason')).toBeDisabled();

  // Reconciliação idempotente envia a MESMA chave e payload congelados -> sucesso replayed:true
  await dialog.getByRole('button', { name: 'Confirmar status da alteração' }).click();
  await expect(dialog.getByText(/Revisão #1.*já aplicada anteriormente/)).toBeVisible();
  expect(state.editCalls.length).toBe(2);
  expect(state.editCalls[1].idempotencyKey).toBe(state.editCalls[0].idempotencyKey);
  expect(committedRevisions).toBe(1);
});

test('Gestor Web: edição de Combo Casal persistido hidrata complementos grátis (2 de até 4), preserva keep no-op e permite adicionar mais 2', async ({ page }) => {
  const state = await setupHarness(page);
  const OI_CASAL = U(90);
  const P_CASAL = U(91);
  const V_CASAL = U(92);
  const G_ACAI = U(93);
  const I_ACAI = U(94);
  const COMP_P = U(95);
  const COMP_V = U(96);
  const MG_COMP = U(97);
  const OPT_LEITE = U(98);
  const OPT_GRANOLA = U(99);
  const OPT_MORANGO = U(100);
  const OPT_PACOCA = U(101);

  state.ownOrder.subtotal_cents = 3800;
  state.ownOrder.total_cents = 3800;
  state.ownOrder.order_items = [
    {
      id: OI_CASAL,
      product_id: P_CASAL,
      variant_id: V_CASAL,
      item_kind: 'combo',
      product_name: 'Combo Casal',
      variant_name: '2 Açaís 400ml',
      quantity: 1,
      unit_price_cents: 3800,
      extras_cents: 0,
      total_cents: 3800,
      combo_version: 1,
      composition_snapshot: {
        comboVersion: 1,
        pricingMode: 'fixed_plus_surcharges',
        savingsCents: 0,
        components: [
          {
            groupId: G_ACAI,
            groupName: 'Açaí',
            itemId: I_ACAI,
            componentKind: 'simple',
            productId: COMP_P,
            productName: 'Açaí 400ml',
            variantId: COMP_V,
            variantName: '400ml',
            unitPriceCents: 3800,
            surchargeCents: 0,
            modifiersIncluded: false,
            extrasCents: 0,
            waivedCents: 0,
            modifiers: [
              { groupId: MG_COMP, groupName: 'Complementos', optionId: OPT_LEITE, optionName: 'Leite Condensado', quantity: 1, unitPriceCents: 0, chargedCents: 0 },
              { groupId: MG_COMP, groupName: 'Complementos', optionId: OPT_GRANOLA, optionName: 'Granola', quantity: 1, unitPriceCents: 0, chargedCents: 0 },
            ],
          },
        ],
      },
      order_item_modifiers: [],
    },
  ];

  await page.route('**/api/orders/edit-catalog/combos/' + P_CASAL, (r) =>
    r.fulfill({
      json: {
        id: P_CASAL,
        name: 'Combo Casal',
        comboVariantId: V_CASAL,
        version: 1,
        pricingMode: 'fixed_plus_surcharges',
        minPriceCents: 3800,
        groups: [
          {
            id: G_ACAI,
            name: 'Açaí',
            kind: 'fixed',
            minQuantity: 1,
            maxQuantity: 1,
            position: 0,
            items: [
              {
                id: I_ACAI,
                componentKind: 'simple',
                componentProductId: COMP_P,
                componentVariantId: COMP_V,
                componentName: 'Açaí 400ml',
                variantName: '400ml',
                quantity: 1,
                surchargeCents: 0,
                maxPicks: 1,
                isDefault: true,
                modifiersIncluded: false,
                available: true,
                unitPriceCents: 3800,
                modifierGroups: [
                  {
                    id: MG_COMP,
                    name: 'Complementos',
                    min: 0,
                    max: 4,
                    free: 4,
                    maxPerOption: 1,
                    options: [
                      { id: OPT_LEITE, name: 'Leite Condensado', priceCents: 0 },
                      { id: OPT_GRANOLA, name: 'Granola', priceCents: 0 },
                      { id: OPT_MORANGO, name: 'Morango', priceCents: 0 },
                      { id: OPT_PACOCA, name: 'Paçoca', priceCents: 0 },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    }),
  );
  await page.route('**/api/orders/edit-catalog/combos/' + P_CASAL + '/quote', (r) =>
    r.fulfill({
      json: {
        comboProductId: P_CASAL,
        comboName: 'Combo Casal',
        comboVariantId: V_CASAL,
        comboVariantName: '2 Açaís 400ml',
        baseCents: 3800,
        extrasCents: 0,
        unitTotalCents: 3800,
      },
    }),
  );

  await page.goto('/orders');
  await page.getByTestId('order-card-218').click();
  await page.getByTestId('order-edit-button').click();

  const dialog = page.getByRole('dialog', { name: 'Editar pedido #218' });
  await expect(dialog.getByText('+ 1× Leite Condensado')).toBeVisible();
  await expect(dialog.getByText('+ 1× Granola')).toBeVisible();

  // Abre Opções: os 2 complementos grátis originais DEVEM estar hidratados (2 de até 4)!
  await dialog.getByRole('button', { name: 'Opções' }).click();
  const comboDlg = page.getByRole('dialog', { name: /Configurar combo Combo Casal/ });
  await expect(comboDlg.getByText('Complementos · 2 de até 4 (4 grátis)')).toBeVisible();

  // Confirmar SEM alterar nada mantém a linha original como keep (Revisar alteração continua desabilitado!)
  await comboDlg.getByRole('button', { name: 'Confirmar combo' }).click();
  await expect(dialog.getByRole('button', { name: 'Revisar alteração' })).toBeDisabled();
  expect(state.editCalls.length).toBe(0);

  // Reabre Opções, adiciona Morango e Paçoca preservando Leite Condensado e Granola -> 4 de até 4!
  await dialog.getByRole('button', { name: 'Opções' }).click();
  await expect(comboDlg.getByText('Complementos · 2 de até 4 (4 grátis)')).toBeVisible();
  const plusBtns = comboDlg.getByRole('button', { name: '+', exact: true });
  await plusBtns.nth(2).click();
  await plusBtns.nth(3).click();
  await expect(comboDlg.getByText('Complementos · 4 de até 4 (4 grátis)')).toBeVisible();
  await comboDlg.getByRole('button', { name: 'Confirmar combo' }).click();

  await expect(dialog.getByText('+ 1× Leite Condensado')).toBeVisible();
  await expect(dialog.getByText('+ 1× Granola')).toBeVisible();
  await expect(dialog.getByText('+ 1× Morango')).toBeVisible();
  await expect(dialog.getByText('+ 1× Paçoca')).toBeVisible();

  await dialog.locator('#order-edit-reason').fill('Completar 4 complementos grátis');
  await dialog.getByRole('button', { name: 'Revisar alteração' }).click();
  await dialog.getByRole('button', { name: 'Confirmar alteração' }).click();
  await expect(dialog.getByText(/Revisão #1/)).toBeVisible();
  expect(state.editCalls.length).toBe(1);
  const sentOpts = state.editCalls[0].items[0].item.combo.picks[0].selections.map((s) => s.optionId).sort();
  expect(sentOpts).toEqual([OPT_LEITE, OPT_GRANOLA, OPT_MORANGO, OPT_PACOCA].sort());
});

test('Gestor Web: storage indisponível bloqueia POST (zero envio) e variante removida bloqueia Opções sem fallback', async ({ page }) => {
  const state = await setupHarness(page);
  // Variante original removida do catálogo ativo -> Opções NÃO deve cair para outra variante!
  await page.route('**/api/catalog/products/' + PROD_GUARANA + '/variants**', (r) =>
    r.fulfill({ json: [{ id: VAR_COCA, name: 'Outro tamanho', price_cents: 1500, active: true, availability: { available: true } }] }),
  );
  await page.goto('/orders');
  await page.getByTestId('order-card-218').click();
  await page.getByTestId('order-edit-button').click();
  const dialog = page.getByRole('dialog', { name: 'Editar pedido #218' });
  await dialog.getByRole('button', { name: 'Opções' }).click();
  await expect(dialog.getByText(/não está mais disponível no catálogo atual/)).toBeVisible();
  expect(state.editCalls.length).toBe(0);

  // Storage bloqueado ao tentar salvar -> zero POST enviado!
  await page.evaluate(() => {
    const orig = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (String(k).startsWith('pedehub:order-edit-pending:')) throw new DOMException('QuotaExceededError');
      return orig.call(this, k, v);
    };
  });
  await dialog.getByRole('button', { name: 'Substituir' }).click();
  await dialog.getByRole('button', { name: /Coca-Cola 2 L/ }).click();
  await dialog.getByRole('button', { name: 'Confirmar alteração' }).click();
  await dialog.locator('#order-edit-reason').fill('Teste storage bloqueado');
  await dialog.getByRole('button', { name: 'Revisar alteração' }).click();
  await dialog.getByRole('button', { name: 'Confirmar alteração' }).click();
  await expect(dialog.getByText(/Armazenamento local indisponível/)).toBeVisible();
  expect(state.editCalls.length).toBe(0);
});

test('Gestor Web: produto simples com complementos usa rota real /complements, preserva IDs originais e bloqueia erro 500 sem POST', async ({ page }) => {
  const state = await setupHarness(page);
  const GRP_SIMPLES = '77777777-7777-4777-8777-000000000101';
  const OPT_GELO = '77777777-7777-4777-8777-000000000201';
  const OPT_LIMAO = '77777777-7777-4777-8777-000000000202';
  state.ownOrder.subtotal_cents = 1200;
  state.ownOrder.total_cents = 1200;
  state.ownOrder.order_items = [
    {
      id: ITEM_GUARANA,
      product_id: PROD_GUARANA,
      variant_id: VAR_GUARANA,
      item_kind: 'simple',
      product_name: 'Guaraná 2 L',
      variant_name: '2 L',
      quantity: 1,
      unit_price_cents: 1000,
      extras_cents: 200,
      total_cents: 1200,
      order_item_modifiers: [
        { option_id: OPT_GELO, option_name: 'Gelo', group_id: GRP_SIMPLES, group_name: 'Extras', quantity: 1, price_cents: 0 },
      ],
    },
  ];
  let failComplements = false;
  let modifiers404Hit = false;
  await page.route('**/api/catalog/products/' + PROD_GUARANA + '/modifiers', (r) => {
    modifiers404Hit = true;
    return r.fulfill({ status: 404, json: { message: 'Not found' } });
  });
  let priceCalls = 0;
  await page.route('**/api/catalog/products/' + PROD_GUARANA + '/price', (r) => {
    priceCalls += 1;
    const body = r.request().postDataJSON();
    // Mesma regra de catalog-pricing.ts: cota grátis (1) aplicada ao menor preço primeiro!
    const unitPrices = (body.selections || []).flatMap((s) =>
      Array.from({ length: s.quantity }, () => 200),
    );
    unitPrices.sort((a, b) => a - b);
    const extrasCents = unitPrices.slice(1).reduce((acc, v) => acc + v, 0);
    return r.fulfill({ json: { currency: 'BRL', baseCents: 1000, extrasCents, totalCents: 1000 + extrasCents } });
  });
  await page.route('**/api/orders/' + ORD_OWN + '/edit/preview', (r) => {
    const body = r.request().postDataJSON();
    const it = (body.items || [])[0];
    let unit = 1000;
    if (it && it.kind !== 'keep' && it.item && Array.isArray(it.item.selections)) {
      const prices = it.item.selections.flatMap((s) => Array.from({ length: s.quantity }, () => 200)).sort((a, b) => a - b);
      unit = 1000 + prices.slice(1).reduce((a, v) => a + v, 0);
    } else if (it && it.kind === 'keep') {
      unit = 1200;
    }
    return r.fulfill({
      json: {
        orderId: ORD_OWN,
        orderNumber: 218,
        currentVersion: 1,
        currentStatus: 'pending',
        paymentStatus: 'pending',
        previousSubtotalCents: 1200,
        previousDeliveryFeeCents: 0,
        previousDiscountCents: 0,
        previousTotalCents: 1200,
        newSubtotalCents: unit,
        newDeliveryFeeCents: 0,
        newDiscountCents: 0,
        newTotalCents: unit,
        differenceCents: unit - 1200,
        lines: [],
        blockers: [],
        warnings: [],
      },
    });
  });
  await page.route('**/api/catalog/products/' + PROD_GUARANA + '/complements', (r) => {
    if (failComplements) {
      return r.fulfill({ status: 500, json: { message: 'Falha ao consultar complementos' } });
    }
    return r.fulfill({
      json: {
        productId: PROD_GUARANA,
        productKind: 'simple',
        scope: 'global_tenant',
        scopeNotice: '',
        groups: [
          {
            id: GRP_SIMPLES,
            name: 'Extras',
            active: true,
            link_active: true,
            min_quantity: 0,
            max_quantity: 2,
            free_quantity: 1,
            max_per_option: 1,
            options: [
              { id: OPT_GELO, name: 'Gelo', price_cents: 200, active: true },
              { id: OPT_LIMAO, name: 'Limão', price_cents: 200, active: true },
            ],
          },
        ],
      },
    });
  });

  await page.goto('/orders');
  await page.getByTestId('order-card-218').click();
  await page.getByTestId('order-edit-button').click();
  const dialog = page.getByRole('dialog', { name: 'Editar pedido #218' });

  // Falha 500 em /complements -> bloqueia abertura de Opções sem tratar como lista vazia e sem POST
  failComplements = true;
  await dialog.getByRole('button', { name: 'Opções' }).click();
  await expect(dialog.getByText(/Falha ao consultar complementos/)).toBeVisible();
  expect(state.editCalls.length).toBe(0);

  // Sucesso em /complements -> hidrata Gelo original, permite adicionar Limão pago e envia ambos IDs reais
  failComplements = false;
  await dialog.getByRole('button', { name: 'Opções' }).click();
  await expect(dialog.getByText('Extras · até 2 · 1 grátis')).toBeVisible();
  await dialog.getByRole('button', { name: 'Adicionar Limão' }).click();
  await dialog.getByRole('button', { name: 'Confirmar alteração' }).click();
  await expect(dialog.getByText(/R\$\s*12,00 un\./)).toBeVisible();
  await dialog.locator('#order-edit-reason').fill('Adicionar limão mantendo gelo');
  await dialog.getByRole('button', { name: 'Revisar alteração' }).click();
  await dialog.getByRole('button', { name: 'Confirmar alteração' }).click();
  await expect(dialog.getByText(/Revisão #1/)).toBeVisible();
  expect(modifiers404Hit).toBe(false);
  expect(priceCalls).toBeGreaterThan(0);
  expect(state.editCalls.length).toBe(1);
  const sentIds = state.editCalls[0].items[0].item.selections.map((s) => s.optionId).sort();
  expect(sentIds).toEqual([OPT_GELO, OPT_LIMAO].sort());
  // Gelo R$2 coberto pela cota grátis + Limão R$2 pago => R$12,00 (não R$14,00 nominal!)
  expect(state.editCalls[0].expectedTotalCents).toBe(1200);
});
'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { chromium } = require('@playwright/test');

const root = path.resolve(__dirname, '..');
const port = 5189;
const origin = `http://127.0.0.1:${port}`;
const U = (n) => `55555555-5555-4555-8555-${String(n).padStart(12, '0')}`;
const USER_ID = U(1);
const SESSION_ID = U(2);
const TENANT_ID = U(3);
const STORE_ID = U(4);
const ORD_OWN = U(11);
const ORD_MKT = U(12);
const ITEM_GUARANA = U(20);
const ITEM_UNMAPPED = U(21);
const ITEM_CONCURRENT = U(22);
const PROD_GUARANA = U(30);
const VAR_GUARANA = U(31);
const PROD_COCA = U(32);
const VAR_COCA = U(33);
const PROD_COMBO = U(40);
const VAR_COMBO = U(41);
const COMBO_GRP = U(42);
const COMBO_ITEM_COCA = U(43);
const OPT_LEITE = U(61);
const OPT_GRANOLA = U(62);
const OPT_MORANGO = U(63);
const OPT_PACOCA = U(64);
const MOD_GRP_CASAL = U(65);
let modifiers404Hit = false;
let comboScenario = false;
const PROD_PIZZA = U(50);
const VAR_PIZZA = U(51);
const PIZZA_SIZE = U(52);
const FLAV_MUC = U(53);
const FLAV_CAL = U(54);

const token = [
  'eyJhbGciOiJIUzI1NiJ9',
  Buffer.from(
    JSON.stringify({
      sub: USER_ID,
      session_id: SESSION_ID,
      exp: Math.floor(Date.now() / 1000) + 3600,
      role: 'authenticated',
    }),
  ).toString('base64url'),
  'signature',
].join('.');

async function main() {
  let server, browser;
  try {
    server = spawn(
      process.execPath,
      [
        path.join(root, 'apps/merchant-mobile/node_modules/vite/bin/vite.js'),
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '--strictPort',
      ],
      {
        cwd: path.join(root, 'apps/merchant-mobile'),
        env: {
          ...process.env,
          VITE_MOBILE_BROWSER_TEST: 'true',
          VITE_API_URL: 'https://api2.kigula.dpdns.org/api',
          VITE_SUPABASE_URL: 'https://supabase-dev.kigula.dpdns.org',
          VITE_MERCHANT_WEB_URL: 'https://app-dev.pedehub.com.br',
          VITE_SUPABASE_PUBLISHABLE_KEY: 'test-public-key',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let output = '';
    server.stdout.on('data', (b) => (output += b));
    server.stderr.on('data', (b) => (output += b));
    for (let n = 0; n < 120; n++) {
      try {
        if ((await fetch(origin)).ok) break;
      } catch {}
      if (n === 119) throw new Error(output);
      await new Promise((r) => setTimeout(r, 500));
    }

    browser = await chromium.launch({
      headless: true,
      ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
        ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
        : process.env.CI
          ? {}
          : { channel: 'msedge' }),
    });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    const user = {
      id: USER_ID,
      email: 'gestor@example.test',
      aud: 'authenticated',
      role: 'authenticated',
      app_metadata: { provider: 'email' },
      user_metadata: {},
      created_at: new Date().toISOString(),
    };

    await page.route('https://supabase-dev.kigula.dpdns.org/**', async (route) => {
      const p = new URL(route.request().url()).pathname;
      if (p.endsWith('/logout')) return route.fulfill({ status: 204, body: '' });
      await route.fulfill({
        json: p.endsWith('/user')
          ? user
          : {
              access_token: token,
              refresh_token: 'test-refresh',
              token_type: 'bearer',
              expires_in: 3600,
              expires_at: Math.floor(Date.now() / 1000) + 3600,
              user,
            },
      });
    });

    const ownOrder = {
      id: ORD_OWN,
      order_number: 218,
      commercial_version: 1,
      customer_name: 'Ana Mobile',
      customer_phone: '11988887777',
      operational_status: 'pending',
      fulfillment_type: 'pickup',
      total_cents: 1000,
      subtotal_cents: 1000,
      discount_cents: 0,
      delivery_fee_cents: 0,
      payment_method: 'pix',
      payment_status: 'pending',
      source: 'storefront',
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
          order_item_modifiers: [],
        },
      ],
      order_status_history: [],
    };

    const mktOrder = {
      id: ORD_MKT,
      order_number: 153,
      commercial_version: 1,
      customer_name: 'Carlos 99Food',
      customer_phone: '11999990000;012345',
      source: '99food',
      external_provider: '99food',
      external_order_id: '5764607523034234880123456',
      external_display_id: '07284',
      has_unmapped_items: true,
      operational_status: 'accepted',
      fulfillment_type: 'delivery',
      delivery_ownership: 'marketplace',
      total_cents: 3200,
      subtotal_cents: 3200,
      payment_method: 'card',
      payment_status: 'paid',
      external_payment_status: 'paid',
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
    };

    let unmappedLoads = 0;
    let mktDetailPolls = 0;
    const editCalls = [];
    const reprintCalls = [];
    const priceByProd = {
      [PROD_GUARANA]: { name: 'Guaraná 2 L', variantId: VAR_GUARANA, variantName: '2 L', cents: 1000 },
      [PROD_COCA]: { name: 'Coca-Cola 2 L', variantId: VAR_COCA, variantName: '2 L', cents: 1300 },
    };    await page.route('https://api2.kigula.dpdns.org/**', async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      const p = u.pathname.replace('/api', '');

      if (p === '/onboarding/user-tenants') {
        return route.fulfill({
          json: [
            {
              tenantId: TENANT_ID,
              tenantName: 'Pizzaria Mobile PedeHub',
              tenantStatus: 'active',
              role: 'owner',
              stores: [{ storeId: STORE_ID, storeName: 'Unidade Mobile' }],
            },
          ],
        });
      }
      if (p === '/entitlements') {
        return route.fulfill({
          json: {
            planCode: 'pro',
            activeModules: ['catalog', 'orders', 'pos', 'deliveries', 'printing', 'integrations'],
          },
        });
      }
      if (p === '/notifications' || p.startsWith('/notifications/')) {
        return route.fulfill({ json: { items: [], unreadCount: 0, soundEnabled: false, soundVolume: 0.5 } });
      }
      if (p === '/orders/dashboard') {
        return route.fulfill({ json: { summary: { totalOrders: 2 } } });
      }
      if (p === '/operating-hours/status') {
        return route.fulfill({
          json: {
            status: 'open',
            reason: 'manual_open',
            version: 1,
            manualOverride: 'open',
            isPaused: false,
            deliveryOutsideHoursPolicy: 'reject',
            pickupOutsideHoursPolicy: 'reject',
          },
        });
      }
      if (p.startsWith('/stores/')) {
        return route.fulfill({ json: { id: STORE_ID, tenant_id: TENANT_ID, name: 'Unidade Mobile', slug: 'unidade-mobile', status: 'active' } });
      }
      if (p === '/printing/printers' || p === '/printing/agents' || p === '/printing/jobs' || p === '/deliveries/drivers') {
        return route.fulfill({ json: { items: [] } });
      }

      if (p === '/orders' && req.method() === 'GET') {
        const q = u.searchParams.get('search') || '';
        const all = [ownOrder, mktOrder];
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

      if (p === `/orders/${ORD_OWN}` && req.method() === 'GET') {
        return route.fulfill({ json: ownOrder });
      }
      if (p === `/orders/${ORD_MKT}` && req.method() === 'GET') {
        mktDetailPolls += 1;
        return route.fulfill({ json: mktOrder });
      }

      if (p === '/orders/edit-catalog') {
        return route.fulfill({
          json: {
            items: [
              { id: PROD_GUARANA, name: 'Guaraná 2 L', product_kind: 'simple', minPriceCents: 1000 },
              { id: PROD_COCA, name: 'Coca-Cola 2 L', product_kind: 'simple', minPriceCents: 1300 },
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
                    modifierGroups: [
                      {
                        id: MOD_GRP_CASAL,
                        name: 'Complementos Grátis',
                        minQuantity: 0,
                        maxQuantity: 4,
                        freeQuantity: 4,
                        maxPerOption: 1,
                        position: 0,
                        options: [
                          { id: OPT_LEITE, name: 'Leite Condensado', priceCents: 0, available: true },
                          { id: OPT_GRANOLA, name: 'Granola', priceCents: 0, available: true },
                          { id: OPT_MORANGO, name: 'Morango', priceCents: 0, available: true },
                          { id: OPT_PACOCA, name: 'Paçoca', priceCents: 0, available: true },
                        ],
                      },
                    ],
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
                  { id: FLAV_MUC, name: 'Muçarela', description: 'Queijo', priceCents: 4800 },
                  { id: FLAV_CAL, name: 'Calabresa', description: 'Calabresa', priceCents: 5600 },
                ],
                modifierGroups: [],
              },
            ],
          },
        });
      }

      if (p === `/orders/edit-catalog/pizzas/${PROD_PIZZA}/quote` && req.method() === 'POST') {
        const body = req.postDataJSON();
        const baseCents = body.parts === 2 && body.flavorIds.length === 2 ? 5200 : 4800;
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
      }

      if (p.startsWith('/catalog/products/') && p.endsWith('/variants')) {
        const prodId = p.split('/')[3];
        const meta = priceByProd[prodId];
        return route.fulfill({
          json: meta
            ? [{ id: meta.variantId, name: meta.variantName, price_cents: meta.cents, active: true, availability: { available: true } }]
            : [],
        });
      }
      if (p.startsWith('/catalog/products/') && p.endsWith('/modifiers')) {
        modifiers404Hit = true;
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
      if (p === '/catalog/products') {
        return route.fulfill({
          json: {
            items: [
              { id: PROD_GUARANA, name: 'Guaraná 2 L' },
              { id: PROD_COCA, name: 'Coca-Cola 2 L' },
            ],
          },
        });
      }

      if (p === '/integrations/unmapped-items') {
        unmappedLoads += 1;
        return route.fulfill({
          json: mktOrder.has_unmapped_items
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
        const resolveBody = req.postDataJSON();
        assert.equal(resolveBody.orderItemId, ITEM_UNMAPPED);
        assert.equal(resolveBody.productId, PROD_COCA);
        mktOrder.has_unmapped_items = false;
        mktOrder.order_items[0].is_unmapped = false;
        return route.fulfill({ json: { resolved: true } });
      }

      if (p === `/orders/${ORD_OWN}/edit/preview` && req.method() === 'POST') {
        const body = req.postDataJSON();
        const blockers = [];
        if (body.expectedVersion !== ownOrder.commercial_version || body.expectedStatus !== ownOrder.operational_status) {
          blockers.push({
            code: 'stale_order_version',
            message: 'O pedido foi alterado por outra pessoa ou mudou de status. Atualize e revise novamente.',
          });
        }
        let newSub = 0;
        for (const it of body.items) {
          if (it.kind === 'keep') {
            const ex = ownOrder.order_items.find((x) => x.id === it.orderItemId);
            newSub += (ex ? ex.unit_price_cents : 1000) * it.quantity;
          } else if (it.item.itemKind === 'combo') {
            newSub += 2400 * it.item.quantity;
          } else if (it.item.itemKind === 'pizza') {
            newSub += (it.item.pizza.parts === 2 ? 5200 : 4800) * it.item.quantity;
          } else {
            newSub += (priceByProd[it.item.productId]?.cents ?? 1300) * it.item.quantity;
          }
        }
        return route.fulfill({
          json: {
            orderId: ORD_OWN,
            version: ownOrder.commercial_version,
            operationalStatus: ownOrder.operational_status,
            paymentStatus: ownOrder.payment_status,
            previousSubtotalCents: ownOrder.subtotal_cents,
            newSubtotalCents: newSub,
            deliveryFeeCents: 0,
            discountCents: 0,
            previousTotalCents: ownOrder.total_cents,
            newTotalCents: newSub,
            differenceCents: newSub - ownOrder.total_cents,
            lines: [],
            blockers,
            warnings: [],
          },
        });
      }

      if (p === `/orders/${ORD_OWN}/edit` && req.method() === 'POST') {
        const body = req.postDataJSON();
        editCalls.push(body);
        if (!comboScenario && editCalls.length === 1) {
          // Simula commit real no servidor seguido de perda de resposta (502)!
          ownOrder.commercial_version += 1;
          ownOrder.subtotal_cents = body.expectedTotalCents;
          ownOrder.total_cents = body.expectedTotalCents;
          return route.fulfill({
            status: 502,
            json: { message: 'Falha de conexão após o envio' },
          });
        }
        if (!comboScenario) {
          assert.equal(body.idempotencyKey, editCalls[0].idempotencyKey, 'retry deve reutilizar a mesma idempotencyKey');
          assert.equal(body.expectedVersion, editCalls[0].expectedVersion, 'retry deve manter expectedVersion congelado');
        }
        return route.fulfill({
          json: {
            orderId: ORD_OWN,
            orderNumber: 218,
            revisionNumber: 1,
            version: ownOrder.commercial_version,
            previousTotalCents: 2300,
            newTotalCents: body.expectedTotalCents,
            differenceCents: body.expectedTotalCents - 2300,
            replayed: true,
          },
        });
      }

      if (p === `/orders/${ORD_OWN}/reprint-edit` && req.method() === 'POST') {
        reprintCalls.push(req.postDataJSON());
        return route.fulfill({ json: { queued: 1, jobs: [{ jobId: 'j-mob-1' }] } });
      }

      return route.fulfill({ json: {} });
    });

    // 1. Login no Gestor Android/WebView
    await page.goto(origin, { waitUntil: 'domcontentloaded' });
    await page.getByLabel('E-mail', { exact: true }).fill('gestor@example.test');
    await page.getByLabel('Senha', { exact: true }).fill('secret123');
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
    await page.getByRole('heading', { name: 'Visão da operação' }).waitFor({ timeout: 15000 });

    // 2. Navegar para Pedidos, verificar exibição 99Food · #07284 + PedeHub #153 e busca por #07284
    await page.locator('.bottom-nav a[href="#/orders"]').click();
    await page.getByRole('heading', { name: 'Pedidos', exact: true }).waitFor();
    await page.getByText('#218').first().waitFor();
    await page.getByRole('tab', { name: /Em andamento/i }).click();
    await page.getByText('99Food · #07284').first().waitFor();
    await page.getByText('PedeHub #153').first().waitFor();
    const searchInput = page.getByLabel('Buscar pedido ou cliente');
    await searchInput.fill('#07284');
    await page.getByText('Carlos 99Food').first().waitFor();

    // 3. Abrir pedido 99Food: sem botão Editar pedido, com discagem tel:11999990000;012345 e ResolveUnmappedSheet estável
    await page.getByText('99Food · #07284').first().click();
    const dialLink = page.getByRole('link', { name: /Ligar para Carlos 99Food com identificador/i });
    assert.equal(await dialLink.getAttribute('href'), 'tel:11999990000;012345');
    assert.equal(await page.getByRole('button', { name: /Editar pedido/i }).count(), 0, 'marketplace não exibe Editar pedido');

    await page.getByRole('button', { name: 'Associar item ao cardápio' }).click();
    const resolveDialog = page.getByRole('dialog', { name: 'Associar item ao cardápio' });
    await resolveDialog.waitFor();
    const prodSelect = resolveDialog.locator('select').first();
    await prodSelect.selectOption(PROD_COCA);
    const loadsBefore = unmappedLoads;
    const pollsBefore = mktDetailPolls;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForTimeout(1500);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForTimeout(1500);
    assert.equal(unmappedLoads, loadsBefore, 'ResolveUnmappedSheet não recarrega durante polling');
    assert.equal(await prodSelect.inputValue(), PROD_COCA, 'seleção preservada durante polling');
    assert.ok(mktDetailPolls >= pollsBefore);
    await resolveDialog.getByRole('button', { name: 'Vincular item' }).click();
    await resolveDialog.waitFor({ state: 'detached' });

    // 4. Pedido próprio #218: substituição Guaraná -> Coca (+R$ 3,00), inclusão de Combo + Pizza meio a meio e concorrência
    await page.goto(`${origin}/#/orders/${ORD_OWN}`);
    await page.getByRole('button', { name: /Editar pedido/i }).click();
    const editDialog = page.getByRole('dialog', { name: 'Editar pedido #218' });
    await editDialog.waitFor();

    // Concorrência: segundo operador atualiza o pedido para v2 enquanto sheet está aberto em v1!
    ownOrder.commercial_version = 2;
    ownOrder.order_items.push({
      id: ITEM_CONCURRENT,
      product_id: PROD_COCA,
      variant_id: VAR_COCA,
      item_kind: 'simple',
      product_name: 'Item Operador 2',
      variant_name: '2 L',
      quantity: 1,
      unit_price_cents: 1300,
      extras_cents: 0,
      total_cents: 1300,
      order_item_modifiers: [],
    });
    ownOrder.subtotal_cents = 2300;
    ownOrder.total_cents = 2300;

    await editDialog.getByPlaceholder('Observação do item').first().fill('Teste conflito');
    await editDialog.getByRole('button', { name: /Recarregar pedido atual/i }).waitFor();
    assert.equal(await editDialog.getByRole('button', { name: 'Revisar alteração' }).isDisabled(), true);

    await editDialog.getByRole('button', { name: /Recarregar pedido atual/i }).click();
    await editDialog.getByText('Item Operador 2').waitFor();
    await editDialog.getByText('Versão #2').waitFor();

    // Remove o item extra, substitui Guaraná por Coca-Cola 2 L e adiciona Combo + Pizza meio a meio!
    await editDialog.getByRole('button', { name: 'Remover' }).nth(1).click();
    await editDialog.getByRole('button', { name: 'Substituir' }).first().click();
    await editDialog.getByRole('button', { name: /Coca-Cola 2 L/ }).click();
    await editDialog.getByRole('button', { name: 'Confirmar alteração' }).click();

    // Adicionar Combo Família
    await editDialog.getByRole('button', { name: /Adicionar produto/ }).click();
    await editDialog.getByRole('button', { name: /Combo Família/ }).click();
    const comboDlg = page.getByRole('dialog', { name: /Configurar combo Combo Família/ });
    await comboDlg.waitFor();
    await comboDlg.getByText(/Total: R\$\s*24,00/).waitFor();
    await comboDlg.getByRole('button', { name: 'Adicionar combo' }).click();

    // Adicionar Pizza Grande Artesanal (2 sabores)
    await editDialog.getByRole('button', { name: /Adicionar produto/ }).click();
    await editDialog.getByRole('button', { name: /Pizza Grande Artesanal/ }).click();
    const pizzaDlg = page.getByRole('dialog', { name: /Configurar Pizza Grande Artesanal/ });
    await pizzaDlg.waitFor();
    await pizzaDlg.getByRole('radio', { name: /2 sabores/i }).click();
    await pizzaDlg.getByRole('button', { name: 'Adicionar parte de Muçarela' }).click();
    await pizzaDlg.getByRole('button', { name: 'Adicionar parte de Calabresa' }).click();
    await pizzaDlg.getByRole('button', { name: /^Adicionar · R\$/ }).click();

    // Coca (13,00) + Combo (24,00) + Pizza 2 sabores (52,00) = R$ 89,00
    await editDialog.getByPlaceholder('Motivo da alteração (obrigatório)').fill('Troca por Coca + Combo + Pizza no Android');
    await page.waitForTimeout(450);
    await editDialog.getByRole('button', { name: 'Revisar alteração' }).click();
    await editDialog.getByRole('button', { name: 'Confirmar alteração' }).click();

    // Primeira resposta 502 pós-commit: deve exibir banner de resultado incerto mesmo após polling de v3!
    await editDialog.getByTestId('order-edit-uncertain-banner').waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForTimeout(800);
    await editDialog.getByTestId('order-edit-uncertain-banner').waitFor();
    // Fechar e reabrir NÃO descarta a tentativa incerta!
    await editDialog.getByRole('button', { name: 'Fechar' }).click();
    await editDialog.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: /Editar pedido/i }).click();
    await editDialog.getByTestId('order-edit-uncertain-banner').waitFor();

    await editDialog.getByRole('button', { name: 'Confirmar status da alteração' }).click();

    await editDialog.getByText(/Pedido alterado \(Revisão #1\) · já aplicada/).waitFor();
    assert.equal(editCalls.length, 2);
    assert.equal(editCalls[1].idempotencyKey, editCalls[0].idempotencyKey);
    assert.equal(editCalls[0].expectedVersion, 2);
    assert.equal(editCalls[0].expectedTotalCents, 8900);
    assert.deepEqual(
      editCalls[0].items.map((i) => i.item.itemKind),
      ['simple', 'combo', 'pizza'],
    );

    await editDialog.getByRole('button', { name: /Reimprimir \(Pedido alterado\)/ }).click();
    await editDialog.getByText(/Comanda de alteração enviada/).waitFor();
    assert.equal(reprintCalls.length, 1);
    assert.equal(errors.length, 0, `Page errors: ${errors.join('; ')}`);

    assert.equal(modifiers404Hit, false, 'Mobile editor must never call nonexistent /modifiers route');

    // Cenário adicional: Combo Casal persistido (2 de até 4 grátis -> 4/4) validando os 4 IDs reais
    ownOrder.commercial_version = 3;
    ownOrder.subtotal_cents = 2400;
    ownOrder.total_cents = 2400;
    ownOrder.order_items = [
      {
        id: ITEM_GUARANA,
        product_id: PROD_COMBO,
        variant_id: VAR_COMBO,
        item_kind: 'combo',
        product_name: 'Combo Família',
        variant_name: 'Combo',
        quantity: 1,
        unit_price_cents: 2400,
        extras_cents: 0,
        total_cents: 2400,
        combo_version: 1,
        composition_snapshot: {
          comboVersion: 1,
          pricingMode: 'fixed_plus_surcharges',
          savingsCents: 0,
          components: [
            {
              groupId: COMBO_GRP,
              groupName: 'Bebida do Combo',
              itemId: COMBO_ITEM_COCA,
              componentKind: 'simple',
              productId: PROD_COCA,
              productName: 'Coca-Cola 2 L',
              variantId: VAR_COCA,
              variantName: '2 L',
              unitPriceCents: 2400,
              surchargeCents: 0,
              modifiersIncluded: true,
              extrasCents: 0,
              waivedCents: 0,
              modifiers: [
                { optionId: OPT_LEITE, optionName: 'Leite Condensado', groupId: MOD_GRP_CASAL, groupName: 'Complementos Grátis', quantity: 1, unitPriceCents: 0, totalCents: 0 },
                { optionId: OPT_GRANOLA, optionName: 'Granola', groupId: MOD_GRP_CASAL, groupName: 'Complementos Grátis', quantity: 1, unitPriceCents: 0, totalCents: 0 },
              ],
            },
          ],
        },
        order_item_modifiers: [],
      },
    ];
    comboScenario = true;
    editCalls.length = 0;
    await editDialog.getByRole('button', { name: 'Fechar' }).click();
    await editDialog.waitFor({ state: 'detached' });
    await page.goto(`${origin}/#/orders`);
    await page.waitForTimeout(300);
    await page.goto(`${origin}/#/orders/${ORD_OWN}`);
    await page.getByRole('button', { name: /Editar pedido/i }).click();
    await editDialog.getByText(/Combo Família/).first().waitFor();
    await editDialog.getByRole('button', { name: 'Opções' }).first().click();
    const comboCasalDlg = page.getByRole('dialog', { name: /Configurar combo Combo Família/ });
    await comboCasalDlg.waitFor();
    const casalPlus = comboCasalDlg.getByRole('button', { name: '+', exact: true });
    await casalPlus.nth(2).click();
    await casalPlus.nth(3).click();
    await comboCasalDlg.getByRole('button', { name: 'Confirmar combo' }).click();
    await editDialog.getByPlaceholder('Motivo da alteração (obrigatório)').fill('Completar 4 complementos no Combo Casal');
    await page.waitForTimeout(450);
    await editDialog.getByRole('button', { name: 'Revisar alteração' }).click();
    await editDialog.getByRole('button', { name: 'Confirmar alteração' }).click();
    await editDialog.getByText(/Pedido alterado \(Revisão #1\)/).waitFor();
    assert.equal(editCalls.length, 1);
    const comboSentIds = editCalls[0].items[0].item.combo.picks[0].selections.map((s) => s.optionId).sort();
    assert.deepEqual(comboSentIds, [OPT_LEITE, OPT_GRANOLA, OPT_MORANGO, OPT_PACOCA].sort());

    console.log('order-editing-mobile-e2e: OK');
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (server) server.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
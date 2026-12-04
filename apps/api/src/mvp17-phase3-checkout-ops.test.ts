import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { ConsumerPortalService } from './modules/consumer-portal/consumer-portal.service.js';
import { KdsService } from './modules/kds/kds.service.js';
import { OrdersService } from './modules/orders/orders.service.js';
import { PosService } from './modules/pos/pos.service.js';
import { PrintingService } from './modules/printing/printing.service.js';
import { UnconfiguredGeocodingProvider } from './modules/orders/geocoding.provider.js';

const T = '11111111-1111-4111-8111-111111111111';
const S = '22222222-2222-4222-8222-222222222222';
const COMBO_ID = '33333333-3333-4333-8333-333333333331';
const COMBO_VAR = '44444444-4444-4444-8444-444444444441';
const SIMPLE_ID = '33333333-3333-4333-8333-333333333332';
const SIMPLE_VAR = '44444444-4444-4444-8444-444444444442';
const GROUP_ID = '55555555-5555-4555-8555-555555555551';
const ITEM_ID = '66666666-6666-4666-8666-666666666661';
const OPT_ID = '77777777-7777-4777-8777-777777777771';
const IDEM_1 = '88888888-8888-4888-8888-888888888881';
const CONSUMER_A = '99999999-9999-4999-8999-999999999991';

function makeComboSaleQuote(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    comboProductId: COMBO_ID,
    comboVersion: 1,
    comboVariantId: COMBO_VAR,
    comboName: 'Combo Duplo',
    comboVariantName: 'Combo',
    storeId: S,
    pricingMode: 'fixed_plus_surcharges',
    discountValue: 0,
    baseCents: 4500,
    extrasCents: 400,
    unitTotalCents: 4900,
    referenceCents: 5800,
    savingsCents: 1300,
    waivedModifiersCents: 0,
    compositionHash: 'a'.repeat(64),
    components: [
      {
        groupId: GROUP_ID,
        groupName: 'Burgers',
        itemId: ITEM_ID,
        productId: SIMPLE_ID,
        productName: 'Smash Burger',
        variantId: SIMPLE_VAR,
        variantName: 'Duplo',
        unitPriceCents: 2500,
        surchargeCents: 0,
        modifiersIncluded: false,
        modifiers: [{ groupId: 'mg-1', groupName: 'Molhos', optionId: OPT_ID, optionName: 'Cheddar', quantity: 1, unitPriceCents: 400, chargedCents: 400 }],
        extrasCents: 400,
        waivedCents: 0,
      },
    ],
    ...overrides,
  };
}

test('OrdersService.createPublicOrder handles guest & authenticated combo checkout, preserves legacy hash and replays before mutable quote, and blocks combo-as-simple', async () => {
  const rpcCalls: Array<{ fn: string; args: any }> = [];
  let replayResult: any = null;

  const mockDb = {
    rpc: async (fn: string, args: any) => {
      rpcCalls.push({ fn, args });
      if (fn === 'find_public_order_replay') return { data: replayResult, error: null };
      if (fn === 'create_public_order') {
        return {
          data: {
            id: 'ord-combo-1',
            publicToken: 'pub-tok',
            orderNumber: 10,
            subtotalCents: 4900,
            discountCents: 0,
            totalCents: 4900,
            deliveryFeeCents: 0,
            operationalStatus: 'pending',
            paymentStatus: 'pending',
            replayed: false,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
    from: () => ({
      select() { return this; },
      eq() { return this; },
      in() { return this; },
      then: (res: any) => Promise.resolve({ data: [], error: null }).then(res),
    }),
  };

  let quoteThrow = false;
  const mockCatalog: any = {
    get: async (_t: string, _tid: string, id: string) =>
      id === COMBO_ID
        ? { id: COMBO_ID, name: 'Combo Duplo', product_kind: 'combo', status: 'draft' }
        : { id: SIMPLE_ID, name: 'Smash Burger', product_kind: 'simple', status: 'active' },
    variantsForStore: async () => ({ items: [{ id: SIMPLE_VAR, name: 'Duplo', active: true, availability: { available: true } }] }),
    price: async () => ({ baseCents: 2500, extrasCents: 0, totalCents: 2500 }),
  };
  const mockPublicCatalog: any = { resolve: async () => ({ tenant: { id: T, slug: 'biz' }, store: { id: S, slug: 's1' } }) };
  const mockCombos: any = {
    quote: async () => {
      if (quoteThrow) throw new ConflictException('Combo pausado');
      return makeComboSaleQuote();
    },
  };

  const ordersService = new OrdersService(
    { getAdminClient: () => mockDb } as any,
    mockCatalog,
    mockPublicCatalog,
    new UnconfiguredGeocodingProvider(),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    mockCombos,
  );

  const comboInput = {
    idempotencyKey: IDEM_1,
    expectedSubtotalCents: 4900,
    customer: { name: 'Ana Silva', phone: '11999990000' },
    fulfillmentType: 'pickup' as const,
    paymentMethod: 'pix' as const,
    items: [
      {
        itemKind: 'combo' as const,
        productId: COMBO_ID,
        variantId: COMBO_VAR,
        quantity: 1,
        combo: { comboVersion: 1, picks: [{ groupId: GROUP_ID, itemId: ITEM_ID, selections: [{ optionId: OPT_ID, quantity: 1 }] }] },
      },
    ],
  };

  // 1. Guest combo checkout
  const guestOrder = await ordersService.createPublicOrder('biz', 's1', comboInput);
  assert.equal(guestOrder.totalCents, 4900);
  const guestCreateCall = rpcCalls.find((c) => c.fn === 'create_public_order')!;
  assert.equal(guestCreateCall.args.p_payload.items[0].itemKind, 'combo');
  assert.equal(guestCreateCall.args.p_payload.items[0].unitPriceCents, 4500);
  assert.equal(guestCreateCall.args.p_payload.items[0].extrasCents, 400);

  // 2. Authenticated consumer combo checkout gets consumerAccountId & distinct requestHash
  await ordersService.createPublicOrder('biz', 's1', comboInput, { consumerAccountId: CONSUMER_A });
  const authCreateCall = rpcCalls.filter((c) => c.fn === 'create_public_order')[1]!;
  assert.equal(authCreateCall.args.p_payload.consumerAccountId, CONSUMER_A);
  assert.notEqual(authCreateCall.args.p_request_hash, guestCreateCall.args.p_request_hash);

  // 3. Tampered expectedSubtotalCents rejected
  await assert.rejects(
    () => ordersService.createPublicOrder('biz', 's1', { ...comboInput, expectedSubtotalCents: 100 }),
    (err: any) => err instanceof ConflictException,
  );

  // 4. Rejects combo product submitted as simple item
  await assert.rejects(
    () =>
      ordersService.createPublicOrder('biz', 's1', {
        ...comboInput,
        expectedSubtotalCents: 2500,
        items: [{ productId: COMBO_ID, variantId: COMBO_VAR, quantity: 1, selections: [] }],
      }),
    (err: any) => err instanceof BadRequestException && err.message.includes('configurados'),
  );

  // 5. Authorized replay returns BEFORE mutable quote validation (even when combo is now paused)
  quoteThrow = true;
  replayResult = { id: 'ord-combo-1', replayed: true, totalCents: 4900 };
  const replayed = await ordersService.createPublicOrder('biz', 's1', comboInput);
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.totalCents, 4900);

  // 6. Legacy simple item requestHash stays identical whether CombosService is injected or not
  replayResult = null;
  const legacyService = new OrdersService(
    { getAdminClient: () => mockDb } as any,
    mockCatalog,
    mockPublicCatalog,
    new UnconfiguredGeocodingProvider(),
  );
  const simpleInput = {
    idempotencyKey: '88888888-8888-4888-8888-888888888882',
    expectedSubtotalCents: 2500,
    customer: { name: 'Ana', phone: '11999990000' },
    fulfillmentType: 'pickup' as const,
    paymentMethod: 'pix' as const,
    items: [{ productId: SIMPLE_ID, variantId: SIMPLE_VAR, quantity: 1, selections: [] }],
  };
  await legacyService.createPublicOrder('biz', 's1', simpleInput);
  await ordersService.createPublicOrder('biz', 's1', simpleInput);
  const simpleCreateCalls = rpcCalls.filter((c) => c.fn === 'create_public_order').slice(-2);
  assert.equal(simpleCreateCalls[0]!.args.p_request_hash, simpleCreateCalls[1]!.args.p_request_hash);
});

test('PosService explicitly rejects combo items in quote and createOrder', async () => {
  const posService = new PosService(
    { getAdminClient: () => ({}) } as any,
    { get: async () => ({ id: COMBO_ID, name: 'Combo Duplo', product_kind: 'combo' }) } as any,
    {} as any,
    {} as any,
  );
  await assert.rejects(
    () =>
      posService.quoteOrder(T, S, {
        items: [{ productId: COMBO_ID, variantId: COMBO_VAR, quantity: 1, selections: [] }],
      }),
    (err: any) => err instanceof BadRequestException && err.message.includes('ainda não é suportado no PDV'),
  );
  await assert.rejects(
    () =>
      posService.createOrder(T, S, 'actor-1', {
        idempotencyKey: IDEM_1,
        expectedTotalCents: 4500,
        paymentMethod: 'pix',
        confirmPayment: false,
        items: [{ productId: COMBO_ID, variantId: COMBO_VAR, quantity: 1, selections: [] }],
      }),
    (err: any) => err instanceof BadRequestException && err.message.includes('ainda não é suportado no PDV'),
  );
});

test('KdsService and PrintingService expose combo composition without duplicating totals', async () => {
  const snap = makeComboSaleQuote();
  const mockDb = {
    from(table: string) {
      const q: any = {
        select() { return this; },
        eq() { return this; },
        in() { return this; },
        order() { return this; },
        limit() { return this; },
        maybeSingle: async () => {
          if (table === 'store_printers') {
            return {
              data: {
                id: 'prn-1', tenant_id: T, store_id: S, name: 'Cozinha', destination: 'kitchen',
                paper_width: '58mm', characters_per_line: 32, connection_type: 'tcp_raw',
                connection_target: '192.168.1.10:9100', supports_bidirectional_ack: false,
                cut_paper: true, beep_on_print: false, copies: 1,
                auto_print_on_order_created: true, auto_print_on_order_accepted: false,
                auto_print_on_order_ready: false, auto_print_on_pos_order: false,
                auto_print_on_cash_close: false, is_default_for_destination: true,
                is_active: true, template_header: null, template_footer: null,
                created_at: '2026-12-03T00:00:00Z', updated_at: '2026-12-03T00:00:00Z',
              },
              error: null,
            };
          }
          if (table === 'orders') {
            return {
              data: {
                id: 'ord-1', order_number: 88, source: 'storefront', external_display_id: null,
                fulfillment_type: 'pickup', customer_name: 'Carlos', customer_phone: null,
                delivery_address: null, delivery_zone_name: null, notes: null,
                payment_method: 'pix', payment_status: 'paid', collection_responsibility: null,
                subtotal_cents: 4900, delivery_fee_cents: 0, discount_cents: 0, total_cents: 4900,
                change_for_cents: null, created_at: '2026-12-03T00:00:00Z',
                order_items: [{
                  product_name: 'Combo Duplo', variant_name: 'Combo', quantity: 1,
                  unit_price_cents: 4500, total_cents: 4900, item_kind: 'combo',
                  composition_snapshot: snap, notes: null, order_item_modifiers: [],
                }],
              },
              error: null,
            };
          }
          if (table === 'stores') return { data: { name: 'PedeHub Grill' }, error: null };
          return { data: null, error: null };
        },
        then(res: any) {
          if (table === 'orders') {
            return Promise.resolve({
              data: [{
                id: 'ord-1', order_number: 88, source: 'storefront', external_display_id: null,
                has_unmapped_items: false, fulfillment_type: 'pickup', customer_name: 'Carlos',
                operational_status: 'accepted', payment_method: 'pix', payment_status: 'paid',
                notes: null, created_at: '2026-12-03T00:00:00Z', updated_at: '2026-12-03T00:00:00Z',
                order_status_history: [],
                order_items: [{
                  id: 'oi-1', product_name: 'Combo Duplo', variant_name: 'Combo', quantity: 1,
                  notes: null, item_kind: 'combo', composition_snapshot: snap, order_item_modifiers: [],
                }],
              }],
              error: null,
            }).then(res);
          }
          return Promise.resolve({ data: [], error: null }).then(res);
        },
      };
      return q;
    },
    rpc: async (_fn: string, args: any) => ({
      data: { replayed: false, jobId: 'job-1', status: 'pending', isReprint: false, reprintSequence: 0, text: args.p_rendered_text },
      error: null,
    }),
  };

  const kds = new KdsService({ getAdminClient: () => mockDb } as any, {} as any);
  const kdsList = await kds.listOrders(T, S, { status: 'all', fulfillment: 'all' });
  assert.equal(kdsList.items[0]!.items[0]!.itemKind, 'combo');
  assert.equal(kdsList.items[0]!.items[0]!.comboComponents![0]!.productName, 'Smash Burger');
  assert.equal(kdsList.items[0]!.items[0]!.comboComponents![0]!.modifiers[0]!.optionName, 'Cheddar');

  const printing = new PrintingService({ getAdminClient: () => mockDb } as any);
  let capturedText = '';
  const origRpc = mockDb.rpc;
  mockDb.rpc = async (fn: string, args: any) => {
    capturedText = args.p_rendered_text;
    return origRpc(fn, args);
  };
  await printing.enqueueOrderPrint(T, S, 'ord-1', 'u-1', { printerId: 'prn-1' });
  assert.ok(capturedText.includes('1x Combo Duplo (Combo)'));
  assert.ok(capturedText.includes('  - Smash Burger (Duplo)'));
  assert.ok(capturedText.includes('    + Cheddar'));
});

test('ConsumerPortalService supports published combo favorites and non-substituting combo rebuy', async () => {
  let orderVersionInDb = 1;
  let liveDetailVersion = 1;
  let liveGroupName = 'Burgers';
  let comboAvailableInStore = true;
  let livePrice = 5200; // increased from 4900

  const mockDb = {
    storage: { from: () => ({ createSignedUrls: async () => ({ data: [], error: null }) }) },
    rpc: async (fn: string) => {
      if (fn === 'combo_storefront_summary') {
        return {
          data: comboAvailableInStore
            ? [{ productId: COMBO_ID, variantId: COMBO_VAR, version: liveDetailVersion, minPriceCents: 4500, referenceCents: 5800, savingsCents: 1300 }]
            : [],
          error: null,
        };
      }
      return { data: null, error: null };
    },
    from(table: string) {
      const filters: Record<string, any> = {};
      const q: any = {
        select() { return this; },
        eq(col: string, val: any) { filters[col] = val; return this; },
        in() { return this; },
        order() { return this; },
        upsert: async () => ({ error: null }),
        maybeSingle: async () => {
          if (table === 'catalog_products') {
            return { data: { id: COMBO_ID, status: 'draft', product_kind: 'combo' }, error: null };
          }
          if (table === 'catalog_combo_definitions') {
            return { data: { status: comboAvailableInStore ? 'published' : 'draft' }, error: null };
          }
          if (table === 'orders') {
            return {
              data: {
                id: 'ord-hist-1',
                order_items: [{
                  id: 'oi-1', product_id: COMBO_ID, product_name: 'Combo Duplo',
                  variant_id: COMBO_VAR, variant_name: 'Combo', quantity: 1, total_cents: 4900,
                  item_kind: 'combo', combo_version: orderVersionInDb,
                  composition_snapshot: makeComboSaleQuote(), order_item_modifiers: [],
                }],
              },
              error: null,
            };
          }
          return { data: null, error: null };
        },
        then(res: any) {
          if (table === 'consumer_favorites') {
            return Promise.resolve({ data: [{ id: 'fav-1', product_id: COMBO_ID, created_at: '2026-12-03T00:00:00Z' }], error: null }).then(res);
          }
          if (table === 'catalog_products') {
            return Promise.resolve({ data: [{ id: COMBO_ID, name: 'Combo Duplo', description: null, category_id: 'c1', status: 'draft', product_kind: 'combo', image_path: null }], error: null }).then(res);
          }
          return Promise.resolve({ data: [], error: null }).then(res);
        },
      };
      return q;
    },
  };

  const mockCombos: any = {
    getPublicDetail: async () => {
      if (!comboAvailableInStore) throw new Error('Combo indisponível');
      return {
        id: COMBO_ID,
        name: 'Combo Duplo',
        comboVariantId: COMBO_VAR,
        version: liveDetailVersion,
        groups: [{
          id: GROUP_ID, name: liveGroupName, kind: 'choice', minQuantity: 1, maxQuantity: 1,
          items: [{ id: ITEM_ID, componentProductId: SIMPLE_ID, componentVariantId: SIMPLE_VAR, available: true }],
        }],
      };
    },
    quote: async () => makeComboSaleQuote({ comboVersion: liveDetailVersion, unitTotalCents: livePrice }),
  };

  const portal = new ConsumerPortalService(
    { getAdminClient: () => mockDb } as any,
    { resolve: async () => ({ tenant: { id: T, name: 'Biz' }, store: { id: S, name: 'Loja 1' } }) } as any,
    {} as any,
    {} as any,
    undefined,
    undefined,
    mockCombos,
  );

  // 1. Published combo can be favorited and listed as available
  const favAdd = await portal.addFavorite(CONSUMER_A, 'biz', 's1', COMBO_ID);
  assert.equal(favAdd.favorited, true);
  const favList = await portal.listFavorites(CONSUMER_A, 'biz', 's1');
  assert.equal(favList.items[0]!.available, true);
  assert.equal((favList.items[0] as any).productKind, 'combo');
  assert.equal(favList.items[0]!.minPriceCents, 4500);

  // 2. Rebuy revalidates against live price (never reuses historical 4900)
  const rebuyOk = await portal.rebuyOrder(CONSUMER_A, 'biz', 's1', 'ord-hist-1');
  assert.equal(rebuyOk.items.length, 1);
  assert.equal(rebuyOk.items[0]!.price, 5200);
  assert.equal(rebuyOk.items[0]!.previousUnitTotalCents, 4900);
  assert.equal(rebuyOk.items[0]!.priceChanged, true);

  // 3. If combo structure changed (group renamed / component replaced) -> NEVER substitutes silently, marks reconfigurable
  liveDetailVersion = 2;
  liveGroupName = 'Novos Lanches';
  const rebuyReconfig = await portal.rebuyOrder(CONSUMER_A, 'biz', 's1', 'ord-hist-1');
  assert.equal(rebuyReconfig.items.length, 0);
  assert.equal((rebuyReconfig.unavailableItems[0] as any).reconfigurable, true);

  // 4. Unpublished/paused combo cannot be favorited and rebuy marks reconfigurable: false
  comboAvailableInStore = false;
  await assert.rejects(() => portal.addFavorite(CONSUMER_A, 'biz', 's1', COMBO_ID));
  const rebuyGone = await portal.rebuyOrder(CONSUMER_A, 'biz', 's1', 'ord-hist-1');
  assert.equal((rebuyGone.unavailableItems[0] as any).reconfigurable, false);
});

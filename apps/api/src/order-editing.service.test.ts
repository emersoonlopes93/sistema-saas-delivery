import test from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { OrderEditingService } from './modules/orders/order-editing.service.js';
import { OrdersService } from './modules/orders/orders.service.js';
import { Nine9FoodAdapter } from './modules/integrations/nine9food.adapter.js';

const T = '10000000-0000-4000-8000-000000000001';
const S = '20000000-0000-4000-8000-000000000001';
const O = '30000000-0000-4000-8000-000000000001';
const ACTOR = '40000000-0000-4000-8000-000000000001';
const OI1 = '50000000-0000-4000-8000-000000000001';
const P_COCA = '60000000-0000-4000-8000-000000000001';
const V_COCA = '70000000-0000-4000-8000-000000000001';
const KEY = '80000000-0000-4000-8000-000000000001';

function createDbMock(options: {
  order?: Record<string, unknown> | null;
  runs?: unknown[];
  charges?: unknown[];
  allocations?: unknown[];
  rpcResult?: { data?: unknown; error?: { code?: string; message?: string } | null };
  revisions?: unknown[];
  capturedOr?: string[];
}) {
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const makeQuery = (table: string) => {
    const q: any = {
      select: () => q,
      eq: () => q,
      in: () => q,
      ilike: () => q,
      order: () => q,
      limit: () => q,
      range: async () => ({ data: [], error: null, count: 0 }),
      or: (expr: string) => {
        options.capturedOr?.push(expr);
        return q;
      },
      maybeSingle: async () => {
        if (table === 'orders') return { data: options.order ?? null, error: null };
        if (table === 'order_revisions') return { data: options.revisions?.[0] ?? null, error: null };
        return { data: null, error: null };
      },
      then: (resolve: (v: unknown) => void) => {
        if (table === 'order_delivery_runs') return resolve({ data: options.runs ?? [], error: null });
        if (table === 'payment_charges') return resolve({ data: options.charges ?? [], error: null });
        if (table === 'order_payment_allocations') return resolve({ data: options.allocations ?? [], error: null });
        if (table === 'catalog_product_groups') return resolve({ data: [], error: null });
        if (table === 'order_revisions') return resolve({ data: options.revisions ?? [], error: null });
        return resolve({ data: [], error: null });
      },
    };
    return q;
  };
  return {
    rpcCalls,
    supabase: {
      getAdminClient: () => ({
        from: (table: string) => makeQuery(table),
        rpc: async (fn: string, args: Record<string, unknown>) => {
          rpcCalls.push({ fn, args });
          return options.rpcResult ?? { data: { orderId: O, revisionNumber: 1, replayed: false }, error: null };
        },
      }),
    },
  };
}

function createCatalogMock() {
  return {
    get: async (_table: string, _tenant: string, id: string) => ({
      id,
      name: 'Coca-Cola 2 L',
      product_kind: 'simple',
    }),
    variantsForStore: async () => ({
      items: [{ id: V_COCA, name: '2 L', active: true, availability: { available: true } }],
    }),
    price: async () => ({ baseCents: 1300, extrasCents: 0, totalCents: 1300 }),
  };
}

const baseOrder = {
  id: O,
  order_number: 153,
  commercial_version: 2,
  source: 'storefront',
  external_provider: null,
  external_order_id: null,
  external_display_id: null,
  operational_status: 'pending',
  payment_status: 'pending',
  payment_method: 'pix',
  change_for_cents: null,
  subtotal_cents: 1000,
  delivery_fee_cents: 500,
  discount_cents: 0,
  total_cents: 1500,
  coupon_id: null,
  cashback_redeemed_cents: 0,
  points_redeemed: 0,
  order_items: [
    {
      id: OI1,
      product_id: '60000000-0000-4000-8000-000000000009',
      product_name: 'Guaraná 2 L',
      variant_id: '70000000-0000-4000-8000-000000000009',
      variant_name: '2 L',
      quantity: 1,
      unit_price_cents: 1000,
      extras_cents: 0,
      total_cents: 1000,
      notes: null,
      item_kind: 'simple',
      is_unmapped: false,
      external_item_id: null,
      order_item_modifiers: [],
    },
  ],
};

test('OrderEditingService.previewEdit calcula substituição Guaraná R$10 -> Coca R$13 com diferença +R$3', async () => {
  const { supabase } = createDbMock({ order: baseOrder });
  const svc = new OrderEditingService(supabase as any, createCatalogMock() as any);

  const preview = await svc.previewEdit(T, S, O, {
    items: [
      {
        kind: 'new',
        replacesOrderItemId: OI1,
        item: { itemKind: 'simple', productId: P_COCA, variantId: V_COCA, quantity: 1, selections: [] },
      },
    ],
  });

  assert.equal(preview.previousTotalCents, 1500);
  assert.equal(preview.newTotalCents, 1800);
  assert.equal(preview.differenceCents, 300);
  assert.equal(preview.blockers.length, 0);
  assert.equal(preview.lines[0]?.productName, 'Coca-Cola 2 L');
});

test('OrderEditingService.previewEdit bloqueia diferença em pedido pago, mas permite editar observação com diferença zero', async () => {
  const paidOrder = { ...baseOrder, payment_status: 'paid' };
  const { supabase } = createDbMock({ order: paidOrder });
  const svc = new OrderEditingService(supabase as any, createCatalogMock() as any);

  const blocked = await svc.previewEdit(T, S, O, {
    items: [
      {
        kind: 'new',
        replacesOrderItemId: OI1,
        item: { itemKind: 'simple', productId: P_COCA, variantId: V_COCA, quantity: 1, selections: [] },
      },
    ],
  });
  assert.equal(blocked.blockers.some((b) => b.code === 'paid_order_difference_unsupported'), true);

  const allowed = await svc.previewEdit(T, S, O, {
    items: [{ kind: 'keep', orderItemId: OI1, quantity: 1, notes: 'Bem gelado' }],
  });
  assert.equal(allowed.differenceCents, 0);
  assert.equal(allowed.blockers.length, 0);
});

test('OrderEditingService.previewEdit bloqueia pedido de marketplace e alerta sobre estoque em preparo', async () => {
  const mkOrder = { ...baseOrder, source: '99food', external_provider: '99food', external_order_id: 'EXT-99' };
  const mkSvc = new OrderEditingService(createDbMock({ order: mkOrder }).supabase as any, createCatalogMock() as any);
  const mkPreview = await mkSvc.previewEdit(T, S, O, {
    items: [{ kind: 'keep', orderItemId: OI1, quantity: 1 }],
  });
  assert.equal(mkPreview.blockers.some((b) => b.code === 'marketplace_order_not_editable'), true);

  const prepOrder = {
    ...baseOrder,
    operational_status: 'preparing',
    order_items: [{ ...baseOrder.order_items[0], quantity: 2, total_cents: 2000 }],
    subtotal_cents: 2000,
    total_cents: 2500,
  };
  const prepSvc = new OrderEditingService(createDbMock({ order: prepOrder }).supabase as any, createCatalogMock() as any);
  const prepPreview = await prepSvc.previewEdit(T, S, O, {
    items: [{ kind: 'keep', orderItemId: OI1, quantity: 1 }],
  });
  assert.equal(prepPreview.warnings.length > 0, true);
});

test('OrderEditingService.editOrder mapeia conflito de versão e estoque insuficiente corretamente', async () => {
  const conflictDb = createDbMock({
    order: baseOrder,
    rpcResult: { error: { code: 'PT409', message: 'stale_order_version' } },
  });
  const conflictSvc = new OrderEditingService(conflictDb.supabase as any, createCatalogMock() as any);
  await assert.rejects(
    () =>
      conflictSvc.editOrder(T, S, O, ACTOR, {
        idempotencyKey: KEY,
        expectedVersion: 2,
        expectedStatus: 'pending',
        expectedTotalCents: 1800,
        reason: 'Cliente trocou bebida',
        items: [
          {
            kind: 'new',
            replacesOrderItemId: OI1,
            item: { itemKind: 'simple', productId: P_COCA, variantId: V_COCA, quantity: 1, selections: [] },
          },
        ],
      }),
    ConflictException,
  );

  const badDb = createDbMock({
    order: baseOrder,
    rpcResult: { error: { message: 'marketplace_order_not_editable' } },
  });
  const badSvc = new OrderEditingService(badDb.supabase as any, createCatalogMock() as any);
  await assert.rejects(
    () =>
      badSvc.editOrder(T, S, O, ACTOR, {
        idempotencyKey: KEY,
        expectedVersion: 2,
        expectedStatus: 'pending',
        expectedTotalCents: 1500,
        reason: 'Tentativa indevida',
        items: [{ kind: 'keep', orderItemId: OI1, quantity: 1 }],
      }),
    BadRequestException,
  );
});

test('OrdersService.listAdmin busca por número interno e external_display_id preservando zeros e combinando filtros', async () => {
  const capturedOr: string[] = [];
  const { supabase } = createDbMock({ capturedOr });
  const svc = new OrdersService(supabase as any, {} as any, {} as any);

  await svc.listAdmin(T, S, {
    limit: 20,
    offset: 0,
    search: '#07284',
    source: '99food',
  });

  assert.equal(capturedOr.length, 1);
  assert.match(capturedOr[0]!, /order_number\.eq\.7284/);
  assert.match(capturedOr[0]!, /external_display_id\.eq\.07284/);
  assert.match(capturedOr[0]!, /external_provider\.eq\.99food/);
});

test('Nine9FoodAdapter compõe telefone virtual + identificador oficial preservando zeros à esquerda', () => {
  const adapter = new Nine9FoodAdapter();
  const parse = adapter.normalize99FoodOrderPayload.bind(adapter);

  const withExt = parse({
    order_id: '5764607523034234880123456',
    order_index: '07284',
    status: 120,
    delivery_type: 1,
    receive_address: {
      name: 'Maria',
      phone: '11999990000',
      phone_extension: '012345',
    },
    order_items: [],
    price: { order_price: 1000, real_price: 850 },
  });
  assert.equal(withExt.displayId, '07284');
  assert.equal(withExt.customerPhone, '11999990000;012345');

  // Sem identificador oficial, NUNCA inventa usando order_index
  const withoutExt = parse({
    order_id: '5764607523034234880123457',
    order_index: '07285',
    status: 120,
    delivery_type: 1,
    receive_address: {
      name: 'João',
      phone: '11988887777',
    },
    order_items: [],
    price: { order_price: 1000, real_price: 850 },
  });
  assert.equal(withoutExt.customerPhone, '11988887777');

  // Telefone protegido por privacidade permanece nulo
  const masked = parse({
    order_id: '5764607523034234880123458',
    order_index: '07286',
    status: 120,
    delivery_type: 1,
    receive_address: {
      name: 'Privacy Protection',
      phone: 'Privacy Protection',
      phone_extension: '012345',
    },
    order_items: [],
    price: { order_price: 1000, real_price: 850 },
  });
  assert.equal(masked.customerPhone, null);
});
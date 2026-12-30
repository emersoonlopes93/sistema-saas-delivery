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
  replayHandler?: (args: Record<string, unknown>) => { data?: unknown; error?: { code?: string; message?: string } | null };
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
          if (fn === 'find_order_edit_replay') {
            if (options.replayHandler) return options.replayHandler(args);
            return { data: null, error: null };
          }
          return options.rpcResult ?? { data: { orderId: O, revisionNumber: 1, replayed: false }, error: null };
        },
      }),
    },
  };
}

function createCatalogMock(opts?: { unavailable?: boolean }) {
  return {
    get: async (_table: string, _tenant: string, id: string) => {
      if (opts?.unavailable) throw new BadRequestException('Produto indisponível');
      return { id, name: 'Coca-Cola 2 L', product_kind: 'simple' };
    },
    variantsForStore: async () => ({
      items: opts?.unavailable
        ? []
        : [{ id: V_COCA, name: '2 L', active: true, availability: { available: true } }],
    }),
    price: async () => ({ baseCents: 1300, extrasCents: 0, totalCents: 1300 }),
    searchProducts: async () => ({ items: [{ id: P_COCA, name: 'Coca-Cola 2 L', product_kind: 'simple' }] }),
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

test('OrderEditingService.previewEdit calcula substituição Guaraná R$10 -> Coca R$13 (+R$3) e exige versão da abertura', async () => {
  const { supabase } = createDbMock({ order: baseOrder });
  const svc = new OrderEditingService(supabase as any, createCatalogMock() as any);

  const preview = await svc.previewEdit(T, S, O, {
    expectedVersion: 2,
    expectedStatus: 'pending',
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

  // Se outro gestor já incluiu item e a versão subiu para 3, o preview do rascunho antigo v1/v2 bloqueia com stale_order_version!
  const stalePreview = await svc.previewEdit(T, S, O, {
    expectedVersion: 1,
    expectedStatus: 'pending',
    items: [{ kind: 'keep', orderItemId: OI1, quantity: 1 }],
  });
  assert.equal(stalePreview.blockers.some((b) => b.code === 'stale_order_version'), true);
});

test('OrderEditingService.previewEdit bloqueia diferença em pedido pago, mas permite editar observação com diferença zero', async () => {
  const paidOrder = { ...baseOrder, payment_status: 'paid' };
  const { supabase } = createDbMock({ order: paidOrder });
  const svc = new OrderEditingService(supabase as any, createCatalogMock() as any);

  const blocked = await svc.previewEdit(T, S, O, {
    expectedVersion: 2,
    expectedStatus: 'pending',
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
    expectedVersion: 2,
    expectedStatus: 'pending',
    items: [{ kind: 'keep', orderItemId: OI1, quantity: 1, notes: 'Bem gelado' }],
  });
  assert.equal(allowed.differenceCents, 0);
  assert.equal(allowed.blockers.length, 0);
});

test('OrderEditingService.previewEdit bloqueia pedido de marketplace e alerta sobre estoque retido em preparo', async () => {
  const mkOrder = { ...baseOrder, source: '99food', external_provider: '99food', external_order_id: 'EXT-99' };
  const mkSvc = new OrderEditingService(createDbMock({ order: mkOrder }).supabase as any, createCatalogMock() as any);
  const mkPreview = await mkSvc.previewEdit(T, S, O, {
    expectedVersion: 2,
    expectedStatus: 'pending',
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
    expectedVersion: 2,
    expectedStatus: 'preparing',
    items: [{ kind: 'keep', orderItemId: OI1, quantity: 1 }],
  });
  assert.equal(prepPreview.warnings.length > 0, true);
});

test('OrderEditingService.editOrder suporta replay após substituição (item antigo excluído e catálogo pausado) e rejeita reuso com 409', async () => {
  let savedHash = '';
  // Pedido já está com o item antigo OI1 excluído e catálogo indisponível, mas o replay encontra a revisão!
  const postCommitOrder = { ...baseOrder, commercial_version: 3, order_items: [] };
  const db = createDbMock({
    order: postCommitOrder,
    replayHandler: (args) => {
      if (savedHash && args.p_request_hash !== savedHash) {
        return { error: { message: 'idempotency_key_reused' } };
      }
      if (!savedHash) {
        savedHash = String(args.p_request_hash);
      }
      return {
        data: {
          orderId: O,
          revisionNumber: 1,
          previousTotalCents: 1500,
          newTotalCents: 1800,
          differenceCents: 300,
          replayed: true,
        },
        error: null,
      };
    },
  });
  const svc = new OrderEditingService(db.supabase as any, createCatalogMock({ unavailable: true }) as any);

  const replayed = await svc.editOrder(T, S, O, ACTOR, {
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
  });
  assert.equal((replayed as any).replayed, true);
  assert.equal((replayed as any).newTotalCents, 1800);
  // NUNCA chamou edit_order porque find_order_edit_replay resolveu antes de revalidar o catálogo!
  assert.deepEqual(db.rpcCalls.map((c) => c.fn), ['find_order_edit_replay']);

  // Mesma chave com payload diferente -> 409 ConflictException!
  await assert.rejects(
    () =>
      svc.editOrder(T, S, O, ACTOR, {
        idempotencyKey: KEY,
        expectedVersion: 2,
        expectedStatus: 'pending',
        expectedTotalCents: 1500,
        reason: 'Outro motivo diferente',
        items: [{ kind: 'keep', orderItemId: OI1, quantity: 1 }],
      }),
    ConflictException,
  );
});

test('OrderEditingService.reprintEditedOrder usa snapshot imutável da revisão atual e bloqueia revisão superada ou destino de caixa', async () => {
  const capturedPrintCalls: any[] = [];
  const printingMock = {
    enqueueOrderEditReprint: async (params: any) => {
      capturedPrintCalls.push(params);
      return { queued: 1, jobs: [{ jobId: 'j1', printerId: 'p1', printerName: 'Cozinha', replayed: false }] };
    },
  };
  const revisions = [
    {
      revision_number: 2,
      reason: 'Adicionou sobremesa',
      item_changes: [{ type: 'added', productName: 'Pudim', quantity: 1, totalCents: 1200 }],
      new_items: [
        { productName: 'Coca-Cola 2 L', variantName: '2 L', quantity: 1, unitPriceCents: 1300, totalCents: 1300, itemKind: 'simple', modifiers: [] },
        { productName: 'Pudim', variantName: 'Fatia', quantity: 1, unitPriceCents: 1200, totalCents: 1200, itemKind: 'simple', modifiers: [] },
      ],
      new_subtotal_cents: 2500,
      new_total_cents: 3000,
    },
    {
      revision_number: 1,
      reason: 'Trocou Guaraná por Coca',
      item_changes: [{ type: 'replaced', fromProductName: 'Guaraná 2 L', toProductName: 'Coca-Cola 2 L' }],
      new_items: [
        { productName: 'Coca-Cola 2 L', variantName: '2 L', quantity: 1, unitPriceCents: 1300, totalCents: 1300, itemKind: 'simple', modifiers: [] },
      ],
      new_subtotal_cents: 1300,
      new_total_cents: 1800,
    },
  ];
  const { supabase } = createDbMock({ order: baseOrder, revisions });
  const svc = new OrderEditingService(supabase as any, createCatalogMock() as any, undefined, undefined, printingMock as any);

  // Tentar reimprimir rev1 após rev2 -> bloqueia com ConflictException (revision_superseded)!
  await assert.rejects(
    () => svc.reprintEditedOrder(T, S, O, ACTOR, { revisionNumber: 1 }),
    ConflictException,
  );

  // Tentar destino cashier / documento cash_closure -> BadRequestException!
  await assert.rejects(
    () => svc.reprintEditedOrder(T, S, O, ACTOR, { destination: 'cashier' }),
    BadRequestException,
  );
  await assert.rejects(
    () => svc.reprintEditedOrder(T, S, O, ACTOR, { documentType: 'cash_closure' }),
    BadRequestException,
  );

  // Reimprimir revisão atual (rev2) envia o snapshot imutável da rev2!
  const res = await svc.reprintEditedOrder(T, S, O, ACTOR, { revisionNumber: 2, destination: 'kitchen' });
  assert.equal(res.queued, 1);
  assert.equal(capturedPrintCalls.length, 1);
  assert.equal(capturedPrintCalls[0].revisionNumber, 2);
  assert.equal(capturedPrintCalls[0].destination, 'kitchen');
  assert.equal(capturedPrintCalls[0].revisionSnapshot.totalCents, 3000);
  assert.equal(capturedPrintCalls[0].revisionSnapshot.items.length, 2);
});

test('OrderEditingService.editOrder mapeia conflito de versão e erros de domínio corretamente', async () => {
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
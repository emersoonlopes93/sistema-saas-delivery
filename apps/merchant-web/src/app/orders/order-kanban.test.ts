import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ORDER_CENTER_PREFERENCES,
  getOrderPrefsStorageKey,
  loadOrderCenterPreferences,
  saveOrderCenterPreferences,
  type StorageLike,
} from './order-alerts.ts';
import {
  canCancelOrder,
  canMoveOrderToStage,
  countUnlinkedOrderItems,
  detectNewPendingOrderIds,
  formatAddressLine,
  formatElapsedTime,
  formatOperationalPaymentPresentation,
  formatOrderPaymentStatusLabel,
  formatPendingCatalogSummary,
  formatSimpleOrderTimeline,
  getNextActionMeta,
  ORDER_KANBAN_COLUMNS,
} from './order-kanban.ts';

test('Kanban columns map all real backend statuses and enforce RBAC/fulfillment moves', () => {
  assert.deepEqual(
    ORDER_KANBAN_COLUMNS.map((c) => c.status),
    ['pending', 'accepted', 'preparing', 'ready', 'dispatched', 'delivered', 'canceled'],
  );

  const deliveryReady = { operational_status: 'ready' as const, fulfillment_type: 'delivery' as const };
  const pickupReady = { operational_status: 'ready' as const, fulfillment_type: 'pickup' as const };
  assert.deepEqual(getNextActionMeta(deliveryReady), {
    nextStatus: 'dispatched',
    label: 'Saiu para entrega',
  });
  assert.deepEqual(getNextActionMeta(pickupReady), {
    nextStatus: 'delivered',
    label: 'Finalizar retirada',
  });

  assert.equal(canMoveOrderToStage(deliveryReady, 'dispatched', true, false), true);
  assert.equal(canMoveOrderToStage(deliveryReady, 'dispatched', false, false), false);
  assert.equal(canMoveOrderToStage(pickupReady, 'dispatched', true, false), false);
  assert.equal(canMoveOrderToStage(pickupReady, 'delivered', true, false), true);

  const pendingOrder = { operational_status: 'pending' as const, fulfillment_type: 'delivery' as const };
  assert.equal(canCancelOrder(pendingOrder), true);
  assert.equal(canMoveOrderToStage(pendingOrder, 'canceled', true, false), false);
  assert.equal(canMoveOrderToStage(pendingOrder, 'canceled', false, true), true);
});

test('detectNewPendingOrderIds avoids baseline false alerts and duplicate polling notifications', () => {
  const baseline = detectNewPendingOrderIds(null, [
    { id: 'ord-1', operational_status: 'pending' },
    { id: 'ord-2', operational_status: 'accepted' },
  ]);
  assert.deepEqual(baseline.newlyArrivedIds, []);

  const secondPoll = detectNewPendingOrderIds(baseline.nextKnownIds, [
    { id: 'ord-1', operational_status: 'pending' },
    { id: 'ord-3', operational_status: 'pending' },
    { id: 'ord-4', operational_status: 'preparing' },
  ]);
  assert.deepEqual(secondPoll.newlyArrivedIds, ['ord-3']);

  // Repeating poll with the same orders must NOT re-alert on ord-3
  const thirdPoll = detectNewPendingOrderIds(secondPoll.nextKnownIds, [
    { id: 'ord-1', operational_status: 'pending' },
    { id: 'ord-3', operational_status: 'pending' },
  ]);
  assert.deepEqual(thirdPoll.newlyArrivedIds, []);
});

test('order formatting helpers format elapsed times and addresses cleanly', () => {
  const now = Date.UTC(2026, 10, 11, 12, 30, 0);
  assert.equal(formatElapsedTime('2026-11-11T12:29:40.000Z', now), 'agora');
  assert.equal(formatElapsedTime('2026-11-11T12:25:00.000Z', now), '5 min');
  assert.equal(formatElapsedTime('2026-11-11T11:15:00.000Z', now), '1h 15m');

  assert.equal(
    formatAddressLine({
      street: 'Rua Augusta',
      number: '100',
      neighborhood: 'Consolação',
      city: 'São Paulo',
      zipCode: '01305-000',
    }),
    'Rua Augusta, 100 — Consolação · São Paulo — CEP 01305-000',
  );
});

test('getNextActionMeta differentiates marketplace dispatch, merchant delivery, and unknown ownership', () => {
  const platform99FoodReady = {
    operational_status: 'ready' as const,
    fulfillment_type: 'delivery' as const,
    source: '99food',
    delivery_ownership: 'marketplace' as const,
  };
  assert.deepEqual(getNextActionMeta(platform99FoodReady), {
    nextStatus: 'dispatched',
    label: 'Despachar 99Food',
  });

  const platformIfoodReady = {
    operational_status: 'ready' as const,
    fulfillment_type: 'delivery' as const,
    source: 'ifood',
    delivery_ownership: 'marketplace' as const,
  };
  assert.deepEqual(getNextActionMeta(platformIfoodReady), {
    nextStatus: 'dispatched',
    label: 'Despachar iFood',
  });

  const merchant99FoodReady = {
    operational_status: 'ready' as const,
    fulfillment_type: 'delivery' as const,
    source: '99food',
    delivery_ownership: 'merchant' as const,
  };
  assert.deepEqual(getNextActionMeta(merchant99FoodReady), {
    nextStatus: 'dispatched',
    label: 'Saiu para entrega',
  });

  const unknown99FoodReady = {
    operational_status: 'ready' as const,
    fulfillment_type: 'delivery' as const,
    source: '99food',
    delivery_ownership: 'unknown' as const,
    delivery_zone_name: 'Entrega 99Food',
  };
  assert.deepEqual(getNextActionMeta(unknown99FoodReady), {
    nextStatus: 'dispatched',
    label: 'Despachar entrega',
  });
});

test('order center preferences persist scoped by userId/tenantId/storeId with safe fallbacks', () => {
  const backing = new Map<string, string>();
  const mockStorage: StorageLike = {
    getItem: (key) => backing.get(key) ?? null,
    setItem: (key, value) => {
      backing.set(key, value);
    },
    removeItem: (key) => {
      backing.delete(key);
    },
  };

  assert.equal(getOrderPrefsStorageKey({ userId: 'u1', tenantId: '', storeId: 's1' }), null);
  assert.equal(
    getOrderPrefsStorageKey({ userId: 'u1', tenantId: 't1', storeId: 's1' }),
    'saas:merchant:orders:prefs:v1:u1:t1:s1',
  );

  // SSR / absent storage safely returns defaults
  assert.deepEqual(
    loadOrderCenterPreferences({ userId: 'u1', tenantId: 't1', storeId: 's1' }, null),
    DEFAULT_ORDER_CENTER_PREFERENCES,
  );

  const scopeStore1 = { userId: 'u1', tenantId: 't1', storeId: 's1' };
  const scopeStore2 = { userId: 'u1', tenantId: 't1', storeId: 's2' };
  const scopeOtherUser = { userId: 'u2', tenantId: 't1', storeId: 's1' };

  saveOrderCenterPreferences(
    scopeStore1,
    {
      viewMode: 'list',
      showClosed: false,
      autoRefresh: false,
      soundEnabled: true,
      soundVolume: 0.35,
    },
    mockStorage,
  );

  assert.deepEqual(loadOrderCenterPreferences(scopeStore1, mockStorage), {
    version: 1,
    viewMode: 'list',
    showClosed: false,
    autoRefresh: false,
    soundEnabled: true,
    soundVolume: 0.35,
  });
  // Different store or different user does NOT inherit store 1's state
  assert.deepEqual(loadOrderCenterPreferences(scopeStore2, mockStorage), DEFAULT_ORDER_CENTER_PREFERENCES);
  assert.deepEqual(loadOrderCenterPreferences(scopeOtherUser, mockStorage), DEFAULT_ORDER_CENTER_PREFERENCES);

  // Corrupt JSON or out-of-range volume falls back safely
  backing.set('saas:merchant:orders:prefs:v1:u1:t1:s1', '{invalid-json');
  assert.deepEqual(loadOrderCenterPreferences(scopeStore1, mockStorage), DEFAULT_ORDER_CENTER_PREFERENCES);

  const clamped = saveOrderCenterPreferences(scopeStore1, { soundVolume: 4.2 }, mockStorage);
  assert.equal(clamped.soundVolume, 1);
});

test('formatAddressLine and formatOrderPaymentStatusLabel expose honest fallbacks', () => {
  assert.equal(
    formatAddressLine({ privacyProtected: true }),
    'Endereço protegido pela plataforma (privacidade)',
  );
  assert.equal(
    formatAddressLine({ formatted: 'Rua B, 20', privacyProtected: true }),
    'Rua B, 20',
  );
  assert.equal(
    formatOrderPaymentStatusLabel({
      payment_status: 'pending',
      external_payment_status: 'unknown',
    }),
    'Não informado pela plataforma',
  );
  assert.equal(
    formatOrderPaymentStatusLabel({
      payment_status: 'paid',
      external_payment_status: 'paid',
    }),
    'Pago',
  );
  assert.equal(
    formatOrderPaymentStatusLabel({
      payment_status: 'pending',
    }),
    'Pendente',
  );
  assert.equal(
    formatOrderPaymentStatusLabel({
      payment_status: 'canceled',
      external_payment_status: 'refund_pending',
    }),
    'Estorno pendente',
  );
  assert.equal(
    formatOrderPaymentStatusLabel({
      payment_status: 'paid',
      external_payment_status: 'refund_pending',
      financial_reconciliation_status: 'refund_pending',
    }),
    'Pago (estorno pendente)',
  );
});

test('MVP-10.2B UX helpers format clean operational timeline, pending catalog items and collection guidance without technical jargon', () => {
  assert.equal(
    formatPendingCatalogSummary({
      has_unmapped_items: true,
      order_items: [{ quantity: 1, product_name: 'Pizza', is_unmapped: true }],
    }),
    '1 item precisa ser associado',
  );
  assert.equal(
    formatPendingCatalogSummary({
      has_unmapped_items: true,
      order_items: [
        { quantity: 1, product_name: 'Pizza', is_unmapped: true },
        { quantity: 2, product_name: 'Refri', is_unmapped: true },
      ],
    }),
    '2 itens precisam ser associados',
  );
  assert.equal(
    countUnlinkedOrderItems({
      has_unmapped_items: false,
      order_items: [{ quantity: 1, product_name: 'Pizza', is_unmapped: false }],
    }),
    0,
  );

  const timeline = formatSimpleOrderTimeline({
    created_at: '2026-11-14T19:12:00.000Z',
    fulfillment_type: 'delivery',
    order_status_history: [
      {
        id: 'hist-1',
        previous_status: null,
        new_status: 'pending',
        created_at: '2026-11-14T19:12:00.000Z',
        reason: 'Pedido importado via Hub de Integrações',
      },
      {
        id: 'hist-2',
        previous_status: 'pending',
        new_status: 'accepted',
        created_at: '2026-11-14T19:13:00.000Z',
        reason: 'Atualizado via evento ORDER_CONFIRMED',
      },
      {
        id: 'hist-3',
        previous_status: 'accepted',
        new_status: 'dispatched',
        created_at: '2026-11-14T19:28:00.000Z',
      },
    ],
  });
  assert.deepEqual(
    timeline.map((t) => t.label),
    ['Pedido recebido', 'Pedido confirmado', 'Saiu para entrega'],
  );
  const serialized = JSON.stringify(timeline);
  assert.equal(serialized.includes('Hub de Integrações'), false);
  assert.equal(serialized.includes('ORDER_CONFIRMED'), false);
  assert.equal(serialized.includes('reason'), false);

  const onlinePaid = formatOperationalPaymentPresentation({
    source: '99food',
    external_provider: '99food',
    payment_method: 'pix',
    payment_status: 'paid',
    external_payment_type: 'platform_online',
    external_payment_status: 'paid',
    collection_responsibility: 'marketplace',
    amount_to_collect_cents: 0,
    total_cents: 900,
  });
  assert.equal(onlinePaid.alreadyPaidOnline, true);
  assert.equal(onlinePaid.collectAmountCents, 0);
  assert.match(onlinePaid.collectInstruction, /Nada a cobrar.*99Food/);

  const codCollect = formatOperationalPaymentPresentation({
    source: '99food',
    external_provider: '99food',
    payment_method: 'cash',
    payment_status: 'pending',
    external_payment_type: 'store_cash',
    external_payment_status: 'pending',
    collection_responsibility: 'merchant',
    amount_to_collect_cents: 3900,
    total_cents: 3900,
  });
  assert.equal(codCollect.alreadyPaidOnline, false);
  assert.equal(codCollect.collectAmountCents, 3900);
  assert.match(codCollect.collectInstruction, /Cobrar/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canCancelOrder,
  canMoveOrderToStage,
  detectNewPendingOrderIds,
  formatAddressLine,
  formatElapsedTime,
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

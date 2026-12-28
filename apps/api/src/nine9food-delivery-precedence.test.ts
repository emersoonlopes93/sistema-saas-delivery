import test from 'node:test';
import assert from 'node:assert/strict';
import { Nine9FoodAdapter } from './modules/integrations/nine9food.adapter.js';

function parseNative(adapter: Nine9FoodAdapter, type: string, data: Record<string, unknown>, ts = 1766900000) {
  return adapter.parseWebhookOrPollingPayload({
    app_id: '123456',
    app_shop_id: 'shop-1',
    type,
    timestamp: ts,
    data: {
      order_id: '900000000000000123',
      delivery_type: 1,
      ...data,
    },
  });
}

test('99Food delivery_status 400 overrides stale order_status 130/140 to ORDER_DISPATCHED', () => {
  const adapter = new Nine9FoodAdapter();
  const ev1 = parseNative(adapter, 'orderStatusChange', { order_status: 130, delivery_status: 400 });
  assert.equal(ev1?.eventType, 'ORDER_DISPATCHED');
  assert.equal(ev1?.courierArrivedAtStore, false);

  const ev2 = parseNative(adapter, 'deliveryStatus', { order_status: 140, delivery_status: 'PICKED_UP' });
  assert.equal(ev2?.eventType, 'ORDER_DISPATCHED');
  assert.equal(ev2?.courierArrivedAtStore, false);
});

test('99Food delivery_status 600 overrides stale order_status 130 to ORDER_DELIVERED', () => {
  const adapter = new Nine9FoodAdapter();
  const ev = parseNative(adapter, 'orderStatusChange', { order_status: 130, delivery_status: 600 });
  assert.equal(ev?.eventType, 'ORDER_DELIVERED');
  assert.equal(ev?.courierArrivedAtStore, false);
});

test('99Food courier arrival (130) with ready order stays ORDER_READY and flags arrival', () => {
  const adapter = new Nine9FoodAdapter();
  const ev = parseNative(adapter, 'deliveryStatus', { order_status: 130, delivery_status: 130 });
  assert.equal(ev?.eventType, 'ORDER_READY');
  assert.equal(ev?.courierArrivedAtStore, true);
});

test('99Food cancelation overrides any delivery status and 500 does not mark delivered or store arrival', () => {
  const adapter = new Nine9FoodAdapter();
  const canceled = parseNative(adapter, 'orderStatusChange', { order_status: 170, delivery_status: 400 });
  assert.equal(canceled?.eventType, 'ORDER_CANCELLED');
  assert.equal(canceled?.courierArrivedAtStore, false);

  const atCustomer = parseNative(adapter, 'deliveryStatus', { order_status: 130, delivery_status: 500 });
  assert.equal(atCustomer?.eventType, 'ORDER_READY');
  assert.equal(atCustomer?.courierArrivedAtStore, false);
});

test('99Food deterministic eventId supports idempotency for repeated events', () => {
  const adapter = new Nine9FoodAdapter();
  const first = parseNative(adapter, 'deliveryStatus', { order_status: 130, delivery_status: 400 }, 1766900111);
  const second = parseNative(adapter, 'deliveryStatus', { order_status: 130, delivery_status: 400 }, 1766900111);
  assert.equal(first?.eventId, second?.eventId);
});

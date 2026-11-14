import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assignOrderDriverSchema,
  canAssignDriverToOrder,
  deliveryStatusTransitionSchema,
  getNextDeliveryAction,
  isMarketplacePlatformDelivery,
  isTerminalOrderStatus,
  sanitizeDriverPublicDisplayName,
} from './index.js';

const DRIVER_ID = '10000000-0000-4000-8000-000000000004';

test('deliveries contracts validate driver assignment payload and reject invalid versions or unknown keys', () => {
  const valid = assignOrderDriverSchema.safeParse({
    driverId: DRIVER_ID,
    expectedAssignmentVersion: 0,
    reason: 'Primeiro entregador da rota',
  });
  assert.equal(valid.success, true);

  assert.equal(
    assignOrderDriverSchema.safeParse({
      driverId: 'not-a-uuid',
      expectedAssignmentVersion: 0,
    }).success,
    false,
  );
  assert.equal(
    assignOrderDriverSchema.safeParse({
      driverId: DRIVER_ID,
      expectedAssignmentVersion: -1,
    }).success,
    false,
  );
  assert.equal(
    assignOrderDriverSchema.safeParse({
      driverId: DRIVER_ID,
      expectedAssignmentVersion: 1,
      extra: true,
    }).success,
    false,
  );
});

test('deliveries contracts enforce ready -> dispatched -> delivered transitions and pickup rules', () => {
  assert.equal(
    deliveryStatusTransitionSchema.safeParse({
      expectedStatus: 'ready',
      nextStatus: 'dispatched',
    }).success,
    true,
  );
  assert.equal(
    deliveryStatusTransitionSchema.safeParse({
      expectedStatus: 'dispatched',
      nextStatus: 'delivered',
    }).success,
    true,
  );
  assert.equal(
    deliveryStatusTransitionSchema.safeParse({
      expectedStatus: 'ready',
      nextStatus: 'delivered',
    }).success,
    false,
  );
  assert.equal(
    deliveryStatusTransitionSchema.safeParse({
      expectedStatus: 'pending',
      nextStatus: 'accepted',
    }).success,
    false,
  );

  assert.equal(canAssignDriverToOrder({ fulfillment_type: 'delivery', operational_status: 'ready' }), true);
  assert.equal(canAssignDriverToOrder({ fulfillment_type: 'delivery', operational_status: 'accepted' }), true);
  assert.equal(
    canAssignDriverToOrder({
      fulfillment_type: 'delivery',
      operational_status: 'ready',
      source: '99food',
      delivery_zone_name: 'Entrega 99Food',
    }),
    false,
  );
  assert.equal(
    canAssignDriverToOrder({
      fulfillment_type: 'delivery',
      operational_status: 'ready',
      source: '99food',
      delivery_zone_name: 'Entrega própria 99Food',
    }),
    true,
  );
  assert.equal(
    isMarketplacePlatformDelivery({
      fulfillment_type: 'delivery',
      source: '99food',
      delivery_zone_name: 'Entrega 99Food',
    }),
    true,
  );
  assert.equal(
    isMarketplacePlatformDelivery({
      fulfillment_type: 'delivery',
      source: '99food',
      delivery_zone_name: 'Entrega própria 99Food',
    }),
    false,
  );
  assert.equal(
    isMarketplacePlatformDelivery({
      fulfillment_type: 'pickup',
      source: '99food',
      delivery_zone_name: null,
    }),
    false,
  );
  assert.equal(canAssignDriverToOrder({ fulfillment_type: 'pickup', operational_status: 'ready' }), false);
  assert.equal(canAssignDriverToOrder({ fulfillment_type: 'delivery', operational_status: 'pending' }), false);
  assert.equal(canAssignDriverToOrder({ fulfillment_type: 'delivery', operational_status: 'delivered' }), false);

  assert.equal(getNextDeliveryAction('ready', false), null);
  assert.deepEqual(getNextDeliveryAction('ready', true), {
    nextStatus: 'dispatched',
    label: 'Saiu para entrega',
  });
  assert.deepEqual(getNextDeliveryAction('dispatched', true), {
    nextStatus: 'delivered',
    label: 'Confirmar entrega',
  });
});

test('public tracking helpers sanitize driver display name without PII and identify terminal statuses', () => {
  assert.equal(sanitizeDriverPublicDisplayName('Carlos Eduardo Silva'), 'Carlos');
  assert.equal(sanitizeDriverPublicDisplayName('  Mariana   Souza '), 'Mariana');
  assert.equal(sanitizeDriverPublicDisplayName('driver@empresa.local'), 'Entregador da loja');
  assert.equal(sanitizeDriverPublicDisplayName(''), 'Entregador da loja');
  assert.equal(sanitizeDriverPublicDisplayName(null), 'Entregador da loja');

  assert.equal(isTerminalOrderStatus('pending'), false);
  assert.equal(isTerminalOrderStatus('ready'), false);
  assert.equal(isTerminalOrderStatus('dispatched'), false);
  assert.equal(isTerminalOrderStatus('delivered'), true);
  assert.equal(isTerminalOrderStatus('canceled'), true);
});



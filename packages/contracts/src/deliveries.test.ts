import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assignOrderDriverSchema,
  canAssignDriverToOrder,
  deliveryStatusTransitionSchema,
  getNextDeliveryAction,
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


import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describeStoreOperatingState,
  evaluateStorefrontCheckoutAvailability,
  type PublicStoreOperatingState,
} from './operating-hours.js';

function makeState(
  overrides: Partial<PublicStoreOperatingState> = {},
): PublicStoreOperatingState {
  return {
    status: 'open',
    reason: 'schedule_not_enforced',
    timezone: 'America/Sao_Paulo',
    scheduleEnforced: false,
    deliveryOutsideHoursPolicy: 'reject',
    pickupOutsideHoursPolicy: 'reject',
    version: 1,
    manualOverride: 'none',
    isPaused: false,
    ...overrides,
  };
}

test('MVP-12.1 operating state presentation: open, closed, paused and unknown', () => {
  const open = describeStoreOperatingState(makeState());
  assert.equal(open.badgeLabel, 'Aberta');
  assert.equal(open.panelLabel, 'Aberta');

  const paused = describeStoreOperatingState(
    makeState({ status: 'paused', reason: 'manual_pause', isPaused: true }),
  );
  assert.equal(paused.badgeLabel, 'Em pausa');
  assert.equal(paused.panelLabel, 'Pausada');
  assert.match(paused.reasonText, /pausa/i);

  const closed = describeStoreOperatingState(
    makeState({ status: 'closed', reason: 'manual_closed', manualOverride: 'closed' }),
  );
  assert.equal(closed.badgeLabel, 'Fechada');
  assert.equal(closed.panelLabel, 'Fechada');
  assert.match(closed.reasonText, /fechada manualmente/i);

  const unknown = evaluateStorefrontCheckoutAvailability(null, 'delivery');
  assert.equal(unknown.state, 'unknown');
  assert.equal(unknown.canConfirm, false);
});

test('MVP-12.1 checkout availability: hard blocks override outside-hours accept policies', () => {
  for (const [status, reason] of [
    ['closed', 'manual_closed'],
    ['paused', 'manual_pause'],
    ['closed', 'exception_closed'],
    ['paused', 'scheduled_break'],
    ['closed', 'schedule_not_configured'],
  ] as const) {
    const state = makeState({
      status,
      reason,
      deliveryOutsideHoursPolicy: 'accept',
      pickupOutsideHoursPolicy: 'accept',
    });
    assert.equal(evaluateStorefrontCheckoutAvailability(state, 'delivery').canConfirm, false);
    assert.equal(evaluateStorefrontCheckoutAvailability(state, 'pickup').canConfirm, false);
  }
});

test('MVP-12.1 checkout availability: outside regular hours respects per-fulfillment policy', () => {
  const state = makeState({
    status: 'closed',
    reason: 'outside_hours',
    scheduleEnforced: true,
    deliveryOutsideHoursPolicy: 'accept',
    pickupOutsideHoursPolicy: 'reject',
  });

  const delivery = evaluateStorefrontCheckoutAvailability(state, 'delivery');
  assert.equal(delivery.state, 'outside_hours_accepted');
  assert.equal(delivery.canConfirm, true);

  const pickup = evaluateStorefrontCheckoutAvailability(state, 'pickup');
  assert.equal(pickup.state, 'blocked');
  assert.equal(pickup.canConfirm, false);

  const unconfigured = describeStoreOperatingState(
    makeState({ status: 'closed', reason: 'schedule_not_configured', scheduleEnforced: true }),
  );
  assert.equal(unconfigured.badgeLabel, 'Fechada');
  assert.match(unconfigured.reasonText, /não configurado/i);

  const outsideSchedule = evaluateStorefrontCheckoutAvailability(
    makeState({
      status: 'closed',
      reason: 'outside_schedule',
      scheduleEnforced: true,
      deliveryOutsideHoursPolicy: 'reject',
      pickupOutsideHoursPolicy: 'reject',
    }),
    'delivery',
  );
  assert.equal(outsideSchedule.state, 'blocked');
  assert.equal(outsideSchedule.canConfirm, false);
});

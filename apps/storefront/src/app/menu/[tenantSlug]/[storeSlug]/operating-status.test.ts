import test from "node:test";
import assert from "node:assert/strict";
import {
  describeStoreOperatingState,
  evaluateStorefrontCheckoutAvailability,
  type PublicStoreOperatingState,
} from "./operating-status.ts";

function makeState(
  overrides: Partial<PublicStoreOperatingState> = {},
): PublicStoreOperatingState {
  return {
    status: "open",
    reason: "schedule_not_enforced",
    timezone: "America/Sao_Paulo",
    scheduleEnforced: false,
    deliveryOutsideHoursPolicy: "reject",
    pickupOutsideHoursPolicy: "reject",
    version: 1,
    manualOverride: "none",
    isPaused: false,
    ...overrides,
  };
}

test("Storefront status indicator labels and friendly messages without internal codes", () => {
  const open = describeStoreOperatingState(makeState());
  assert.equal(open.badgeLabel, "Aberta");
  assert.doesNotMatch(open.reasonText, /schedule_not_enforced/);

  const paused = describeStoreOperatingState(
    makeState({ status: "paused", reason: "manual_pause", isPaused: true }),
  );
  assert.equal(paused.badgeLabel, "Em pausa");
  assert.doesNotMatch(paused.reasonText, /manual_pause/);

  const holiday = describeStoreOperatingState(
    makeState({ status: "closed", reason: "exception_closed" }),
  );
  assert.equal(holiday.badgeLabel, "Fechada");
  assert.match(holiday.reasonText, /feriado|especial/i);

  const scheduledBreak = describeStoreOperatingState(
    makeState({ status: "paused", reason: "scheduled_break" }),
  );
  assert.equal(scheduledBreak.badgeLabel, "Em pausa");
  assert.match(scheduledBreak.reasonText, /intervalo/i);
});

test("Storefront checkout respects outside-hours policies while preserving hard blocks", () => {
  const outsidePickupAccepted = makeState({
    status: "closed",
    reason: "outside_hours",
    scheduleEnforced: true,
    deliveryOutsideHoursPolicy: "reject",
    pickupOutsideHoursPolicy: "accept",
  });
  assert.equal(
    evaluateStorefrontCheckoutAvailability(outsidePickupAccepted, "delivery")
      .canConfirm,
    false,
  );
  assert.equal(
    evaluateStorefrontCheckoutAvailability(outsidePickupAccepted, "pickup")
      .canConfirm,
    true,
  );

  const manualClosed = makeState({
    status: "closed",
    reason: "manual_closed",
    deliveryOutsideHoursPolicy: "accept",
    pickupOutsideHoursPolicy: "accept",
  });
  assert.equal(
    evaluateStorefrontCheckoutAvailability(manualClosed, "pickup").canConfirm,
    false,
  );

  const unconfigured = makeState({
    status: "closed",
    reason: "schedule_not_configured",
    scheduleEnforced: true,
    deliveryOutsideHoursPolicy: "accept",
    pickupOutsideHoursPolicy: "accept",
  });
  const unconfiguredCheckout = evaluateStorefrontCheckoutAvailability(
    unconfigured,
    "delivery",
  );
  assert.equal(unconfiguredCheckout.canConfirm, false);
  assert.equal(unconfiguredCheckout.badgeLabel, "Fechada");
  assert.match(unconfiguredCheckout.reasonText, /não configurado/i);
});

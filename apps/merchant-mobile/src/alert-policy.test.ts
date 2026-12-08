import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES as prefs,
  type OperationalNotificationRecord,
} from "@saas/contracts";
import { AlertWindow, alertAllowed } from "./alert-policy.ts";
const event = (id: string, at: number) =>
  ({
    id,
    eventType: "order.created",
    createdAt: new Date(at).toISOString(),
    isRead: false,
    operationalState: "active",
    expiresAt: null,
  }) as OperationalNotificationRecord;
test("global feed skips history, alerts once for new IDs across foreground/reconnect polls", () => {
  const w = new AlertWindow(1000);
  assert.equal(w.take(event("old", 999)), false);
  assert.equal(w.take(event("new", 1001)), true);
  assert.equal(w.take(event("new", 1001)), false);
  assert.equal(
    w.take({ ...event("new", 1001), updatedAt: new Date(2000).toISOString() }),
    false,
  );
  assert.equal(w.take(event("after reconnect", 2001)), true);
});
test("feed respects category, snooze, read/resolved and expiration regardless of FCM availability", () => {
  const n = event("new", 1000);
  assert.equal(alertAllowed(n, prefs, 2000), true);
  assert.equal(
    alertAllowed(n, { ...prefs, newOrderSoundEnabled: false }, 2000),
    false,
  );
  assert.equal(
    alertAllowed(
      n,
      { ...prefs, snoozedUntil: new Date(3000).toISOString() },
      2000,
    ),
    false,
  );
  assert.equal(alertAllowed({ ...n, isRead: true }, prefs, 2000), false);
  assert.equal(
    alertAllowed({ ...n, operationalState: "resolved" }, prefs, 2000),
    false,
  );
  assert.equal(
    alertAllowed(
      { ...n, expiresAt: new Date(1500).toISOString() },
      prefs,
      2000,
    ),
    false,
  );
});

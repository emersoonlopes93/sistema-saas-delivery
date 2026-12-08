import type {
  OperationalNotificationRecord,
  UserOperationalAlertPreferences,
} from "@saas/contracts";
const categoryPreference = {
  "order.created": "newOrderSoundEnabled",
  "order.canceled": "orderCanceledSoundEnabled",
  "order.ready": "orderReadySoundEnabled",
  "courier.arrived_at_store": "courierArrivedSoundEnabled",
  "integration.degraded": "integrationDegradedSoundEnabled",
  "integration.recovered": "integrationDegradedSoundEnabled",
} as const;
export function alertAllowed(
  n: OperationalNotificationRecord,
  p: UserOperationalAlertPreferences,
  now = Date.now(),
) {
  return (
    !n.isRead &&
    n.operationalState === "active" &&
    (!n.expiresAt || Date.parse(n.expiresAt) > now) &&
    (!p.snoozedUntil || Date.parse(p.snoozedUntil) <= now) &&
    p[categoryPreference[n.eventType]] !== false
  );
}
/** Each mounted authorized context starts a fresh live window, never replays historical feed. */
export class AlertWindow {
  private seen = new Set<string>();
  private started: number;
  constructor(started = Date.now()) {
    this.started = started;
  }
  take(n: OperationalNotificationRecord) {
    if (this.seen.has(n.id)) return false;
    this.seen.add(n.id);
    if (this.seen.size > 512)
      this.seen.delete(this.seen.values().next().value!);
    return Date.parse(n.createdAt) >= this.started;
  }
}

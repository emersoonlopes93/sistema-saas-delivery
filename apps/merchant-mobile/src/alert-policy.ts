import type {
  OperationalNotificationEventType,
  OperationalNotificationRecord,
  UserOperationalAlertPreferences,
} from "@saas/contracts";
const categoryPreference: Record<
  OperationalNotificationEventType,
  keyof UserOperationalAlertPreferences
> = {
  "order.created": "newOrderSoundEnabled",
  "order.canceled": "orderCanceledSoundEnabled",
  "order.ready": "orderReadySoundEnabled",
  "order.acceptance_delayed": "orderDelaySoundEnabled",
  "order.preparation_delayed": "orderDelaySoundEnabled",
  "courier.arrived_at_store": "courierArrivedSoundEnabled",
  "courier.waiting_pickup_delayed": "orderDelaySoundEnabled",
  "integration.degraded": "integrationDegradedSoundEnabled",
  "integration.recovered": "integrationDegradedSoundEnabled",
  "inventory.low_stock": "inventorySoundEnabled",
  "inventory.out_of_stock": "inventorySoundEnabled",
  "inventory.negative_stock": "inventorySoundEnabled",
  "inventory.production_needed": "inventorySoundEnabled",
  "printing.job_failed": "printingFailedSoundEnabled",
  "pricing.margin_below_target": "pricingSoundEnabled",
  "pricing.negative_contribution": "pricingSoundEnabled",
  "delivery.assigned": "soundEnabled",
  "delivery.unassigned": "soundEnabled",
};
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

import {
  resolveEventAlertBehavior,
  type OperationalNotificationRecord,
  type UserOperationalAlertPreferences,
} from "@saas/contracts";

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
    resolveEventAlertBehavior(n.eventType, p).enabled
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
  untrack(id: string) {
    this.seen.delete(id);
  }
}

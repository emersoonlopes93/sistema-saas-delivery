import {
  DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
  getOperationalVoiceAnnouncement,
  resolveEventAlertBehavior,
  type OperationalNotificationRecord,
  type OperationalNotificationsFeedResponse,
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
  has(id: string) {
    return this.seen.has(id);
  }
}

export type ForegroundAlertNativeBridge = {
  configureAlerts: (options: {
    contextKey: string;
    enabled: boolean;
    foregroundEnabled?: boolean;
    revision: number;
  }) => Promise<{ releasedEventIds?: string[] } | void>;
  claimEvent: (options: { contextKey: string; eventId: string }) => Promise<{ claimed: boolean }>;
  releaseEventClaim?: (options: { contextKey: string; eventId: string }) => Promise<void>;
  playOperationalAlert: (options: {
    contextKey: string;
    revision: number;
    sound: boolean;
    soundVolume: number;
    phrase: string;
    voiceVolume: number;
    eventType?: string;
    eventId?: string;
    paymentCondition?: string;
  }) => Promise<{ accepted?: boolean; status?: string } | void>;
};

export async function processForegroundAlertFeed(params: {
  contextKey: string;
  capturedGeneration: number;
  getCurrentGeneration: () => number;
  isForeground: () => boolean;
  browserTest: boolean;
  prefs: { alertsEnabled: boolean; consent: boolean; sound: boolean; vibration: boolean };
  feedData: Pick<OperationalNotificationsFeedResponse, "items" | "preferences"> | undefined;
  windowState: AlertWindow;
  nativeBridge: ForegroundAlertNativeBridge;
  onBrowserPlay?: (opts: {
    sound: boolean;
    soundVolume: number;
    phrase: string | null;
    voiceVolume: number;
    eventType: OperationalNotificationRecord["eventType"];
    paymentCondition?: string | null;
  }) => void;
  onVibrate?: () => void;
}): Promise<void> {
  const cfg = params.browserTest
    ? undefined
    : await params.nativeBridge.configureAlerts({
        contextKey: params.contextKey,
        enabled: params.prefs.alertsEnabled || params.prefs.consent,
        foregroundEnabled: params.prefs.alertsEnabled && params.isForeground(),
        revision: params.capturedGeneration,
      });

  if (cfg && Array.isArray(cfg.releasedEventIds)) {
    for (const releasedId of cfg.releasedEventIds) {
      if (typeof releasedId === "string" && releasedId) {
        params.windowState.untrack(releasedId);
      }
    }
  }

  if (
    params.capturedGeneration !== params.getCurrentGeneration() ||
    !params.isForeground() ||
    !params.feedData
  ) {
    return;
  }

  const serverPrefs = {
    ...DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
    ...params.feedData.preferences,
  };

  for (const n of [...params.feedData.items].reverse()) {
    if (
      !params.windowState.take(n) ||
      !params.prefs.alertsEnabled ||
      !alertAllowed(n, serverPrefs)
    ) {
      continue;
    }
    const claimed = params.browserTest
      ? true
      : (
          await params.nativeBridge.claimEvent({
            contextKey: params.contextKey,
            eventId: n.id,
          })
        ).claimed;
    if (!claimed) continue;
    if (params.capturedGeneration !== params.getCurrentGeneration() || !params.isForeground()) {
      if (!params.browserTest) {
        await params.nativeBridge
          .releaseEventClaim?.({ contextKey: params.contextKey, eventId: n.id })
          .catch(() => undefined);
      }
      params.windowState.untrack(n.id);
      continue;
    }
    const behavior = resolveEventAlertBehavior(n.eventType, serverPrefs);
    const hasExplicitEventMode = Boolean(serverPrefs.eventModes?.[n.eventType]);
    const sound = hasExplicitEventMode ? behavior.sound : params.prefs.sound && behavior.sound;
    const phrase = behavior.voice
      ? getOperationalVoiceAnnouncement(n.eventType, n.origin)
      : null;

    if (params.browserTest) {
      params.onBrowserPlay?.({
        sound,
        soundVolume: serverPrefs.soundVolume,
        phrase,
        voiceVolume: serverPrefs.voiceVolume,
        eventType: n.eventType,
        paymentCondition: n.paymentCondition ?? null,
      });
    } else if (sound || phrase) {
      const playRes = await params.nativeBridge
        .playOperationalAlert({
          contextKey: params.contextKey,
          revision: params.capturedGeneration,
          sound,
          soundVolume: serverPrefs.soundVolume,
          phrase: phrase ?? "",
          voiceVolume: serverPrefs.voiceVolume,
          eventType: n.eventType,
          eventId: n.id,
          paymentCondition: n.paymentCondition ?? "unknown",
        })
        .catch(() => ({ accepted: false, status: "dropped" }));
      if (
        playRes &&
        !playRes.accepted &&
        (playRes.status === "full" || playRes.status === "dropped")
      ) {
        params.windowState.untrack(n.id);
        continue;
      }
    }
    if (params.prefs.vibration) {
      params.onVibrate?.();
    }
  }
}

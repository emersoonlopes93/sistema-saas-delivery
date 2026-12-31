'use client';

import {
  DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
  getOperationalVoiceAnnouncement,
  resolveEventAlertBehavior,
  type AlertSoundProfile,
  type OperationalNotificationEventType,
  type OperationalNotificationRecord,
  type UserOperationalAlertPreferences,
} from '@saas/contracts';

export type OrderAlertAudioState = 'off' | 'idle' | 'ready' | 'blocked' | 'unsupported';
export type OrderAudioState = OrderAlertAudioState;

export type OrderCenterViewMode = 'kanban' | 'list';

export type OrderCenterPreferences = {
  version: 1;
  viewMode: OrderCenterViewMode;
  showClosed: boolean;
  autoRefresh: boolean;
  soundEnabled: boolean;
  soundVolume: number;
};

export type OrderPrefsScope = {
  userId?: string | null;
  tenantId?: string | null;
  storeId?: string | null;
};

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export const DEFAULT_ORDER_CENTER_PREFERENCES: OrderCenterPreferences = {
  version: 1,
  viewMode: 'kanban',
  showClosed: true,
  autoRefresh: true,
  soundEnabled: false,
  soundVolume: 0.8,
};

export const OPERATIONAL_ALERT_PREFS_EVENT = 'saas:operational-alert-prefs-updated';
export const OPEN_ORDER_DETAIL_EVENT = 'saas:open-order-detail';
export const OPERATIONAL_NOTIFICATIONS_REFRESH_EVENT = 'saas:operational-notifications-refresh';

export type OperationalAlertPrefsSyncPayload = {
  tenantId: string;
  storeId: string;
  userId?: string | null;
  preferences: UserOperationalAlertPreferences;
};

export type OpenOrderDetailPayload = {
  orderId: string;
  tenantId?: string;
  storeId?: string;
};

const ORDER_PREFS_STORAGE_PREFIX = 'saas:merchant:orders:prefs:v1';
const OPERATIONAL_ALERT_PREFS_STORAGE_PREFIX = 'saas:merchant:alert-prefs:v1';
const ORDER_SOUND_DEDUPE_STORAGE_KEY = 'saas:orders:sound-dedupe:v1';
const BROWSER_NOTIFICATION_DEDUPE_STORAGE_KEY = 'saas:orders:browser-notif-dedupe:v1';
const ORDER_SOUND_BROADCAST_CHANNEL = 'saas_orders_audio_v1';
const SOUND_DEDUPE_WINDOW_MS = 15_000;
const BROWSER_NOTIFICATION_DEDUPE_WINDOW_MS = 30_000;
const SOUND_DEDUPE_MAX_ENTRIES = 40;
export const VISIBLE_NOTIFICATION_POLL_INTERVAL_MS = 8_000;
export const HIDDEN_NOTIFICATION_POLL_INTERVAL_MS = 30_000;
const AUDIO_RESUME_TIMEOUT_MS = 250;
const VOICE_QUEUE_MAX_LENGTH = 5;
const VOICE_SPEECH_TIMEOUT_MS = 8_000;

export type ToneWaveType = 'sine' | 'triangle' | 'square' | 'sawtooth';

export type ToneNote = {
  frequency: number;
  offsetSec: number;
  durationSec: number;
  type: ToneWaveType;
  gainScale?: number;
};

const PROFILE_ORDER_CREATED_TONES: Record<AlertSoundProfile, readonly ToneNote[]> = {
  // Sequência melódica comercial herdada do soundCatalog (Gestor-Delivery-SaaS-PRO)
  classic_chime: [
    { frequency: 659.25, offsetSec: 0, durationSec: 0.22, type: 'triangle', gainScale: 1 },
    { frequency: 783.99, offsetSec: 0.13, durationSec: 0.22, type: 'triangle', gainScale: 1 },
    { frequency: 987.77, offsetSec: 0.26, durationSec: 0.22, type: 'triangle', gainScale: 1 },
    { frequency: 783.99, offsetSec: 0.39, durationSec: 0.22, type: 'triangle', gainScale: 1 },
    { frequency: 987.77, offsetSec: 0.52, durationSec: 0.22, type: 'triangle', gainScale: 1 },
    { frequency: 1318.51, offsetSec: 0.65, durationSec: 0.34, type: 'triangle', gainScale: 1.05 },
  ],
  bell_double: [
    { frequency: 1046.5, offsetSec: 0, durationSec: 0.18, type: 'sine', gainScale: 0.95 },
    { frequency: 1318.51, offsetSec: 0.12, durationSec: 0.24, type: 'sine', gainScale: 1.05 },
    { frequency: 1046.5, offsetSec: 0.38, durationSec: 0.18, type: 'sine', gainScale: 0.95 },
    { frequency: 1318.51, offsetSec: 0.5, durationSec: 0.3, type: 'sine', gainScale: 1.05 },
  ],
  urgent_pulse: [
    { frequency: 880, offsetSec: 0, durationSec: 0.14, type: 'sawtooth', gainScale: 0.55 },
    { frequency: 1174.66, offsetSec: 0.12, durationSec: 0.14, type: 'triangle', gainScale: 0.95 },
    { frequency: 880, offsetSec: 0.28, durationSec: 0.14, type: 'sawtooth', gainScale: 0.55 },
    { frequency: 1174.66, offsetSec: 0.4, durationSec: 0.16, type: 'triangle', gainScale: 0.95 },
    { frequency: 1396.91, offsetSec: 0.56, durationSec: 0.28, type: 'triangle', gainScale: 1.05 },
  ],
  soft_marimba: [
    { frequency: 523.25, offsetSec: 0, durationSec: 0.24, type: 'sine', gainScale: 0.85 },
    { frequency: 659.25, offsetSec: 0.15, durationSec: 0.24, type: 'sine', gainScale: 0.9 },
    { frequency: 783.99, offsetSec: 0.3, durationSec: 0.26, type: 'sine', gainScale: 0.9 },
    { frequency: 1046.5, offsetSec: 0.46, durationSec: 0.34, type: 'sine', gainScale: 0.95 },
  ],
};

const EVENT_SPECIFIC_TONES: Record<
  Exclude<OperationalNotificationEventType, 'order.created'>,
  readonly ToneNote[]
> = {
  'courier.arrived_at_store': [
    { frequency: 587.33, offsetSec: 0, durationSec: 0.16, type: 'sine', gainScale: 1 },
    { frequency: 880, offsetSec: 0.14, durationSec: 0.22, type: 'sine', gainScale: 1.05 },
    { frequency: 587.33, offsetSec: 0.36, durationSec: 0.16, type: 'sine', gainScale: 1 },
    { frequency: 880, offsetSec: 0.5, durationSec: 0.28, type: 'sine', gainScale: 1.05 },
  ],
  'order.canceled': [
    { frequency: 659.25, offsetSec: 0, durationSec: 0.18, type: 'triangle', gainScale: 0.9 },
    { frequency: 493.88, offsetSec: 0.16, durationSec: 0.18, type: 'triangle', gainScale: 0.85 },
    { frequency: 392.0, offsetSec: 0.32, durationSec: 0.32, type: 'triangle', gainScale: 0.8 },
  ],
  'order.ready': [
    { frequency: 783.99, offsetSec: 0, durationSec: 0.14, type: 'sine', gainScale: 0.85 },
    { frequency: 1046.5, offsetSec: 0.12, durationSec: 0.24, type: 'sine', gainScale: 0.9 },
  ],
  'delivery.assigned': [
    { frequency: 659.25, offsetSec: 0, durationSec: 0.14, type: 'sine', gainScale: 0.85 },
    { frequency: 880.0, offsetSec: 0.12, durationSec: 0.22, type: 'sine', gainScale: 0.9 },
  ],
  'delivery.unassigned': [
    { frequency: 523.25, offsetSec: 0, durationSec: 0.14, type: 'triangle', gainScale: 0.8 },
  ],
  'integration.degraded': [
    { frequency: 440, offsetSec: 0, durationSec: 0.16, type: 'square', gainScale: 0.4 },
    { frequency: 349.23, offsetSec: 0.18, durationSec: 0.22, type: 'square', gainScale: 0.4 },
    { frequency: 440, offsetSec: 0.42, durationSec: 0.16, type: 'square', gainScale: 0.4 },
  ],
  'integration.recovered': [
    { frequency: 523.25, offsetSec: 0, durationSec: 0.14, type: 'sine', gainScale: 0.85 },
    { frequency: 659.25, offsetSec: 0.12, durationSec: 0.14, type: 'sine', gainScale: 0.9 },
    { frequency: 783.99, offsetSec: 0.24, durationSec: 0.24, type: 'sine', gainScale: 0.95 },
  ],
  'order.acceptance_delayed': [
    { frequency: 880, offsetSec: 0, durationSec: 0.16, type: 'triangle', gainScale: 1 },
    { frequency: 987.77, offsetSec: 0.18, durationSec: 0.22, type: 'triangle', gainScale: 1 },
  ],
  'order.preparation_delayed': [
    { frequency: 740, offsetSec: 0, durationSec: 0.16, type: 'triangle', gainScale: 0.95 },
    { frequency: 880, offsetSec: 0.18, durationSec: 0.22, type: 'triangle', gainScale: 0.95 },
  ],
  'courier.waiting_pickup_delayed': [
    { frequency: 659.25, offsetSec: 0, durationSec: 0.16, type: 'sine', gainScale: 0.95 },
    { frequency: 880, offsetSec: 0.16, durationSec: 0.24, type: 'sine', gainScale: 1 },
  ],
  'printing.job_failed': [
    { frequency: 392, offsetSec: 0, durationSec: 0.18, type: 'square', gainScale: 0.45 },
    { frequency: 311.13, offsetSec: 0.2, durationSec: 0.24, type: 'square', gainScale: 0.45 },
  ],
  'inventory.low_stock': [
    { frequency: 523.25, offsetSec: 0, durationSec: 0.16, type: 'sine', gainScale: 0.8 },
  ],
  'inventory.out_of_stock': [
    { frequency: 440, offsetSec: 0, durationSec: 0.16, type: 'triangle', gainScale: 0.9 },
    { frequency: 440, offsetSec: 0.2, durationSec: 0.2, type: 'triangle', gainScale: 0.9 },
  ],
  'inventory.negative_stock': [
    { frequency: 349.23, offsetSec: 0, durationSec: 0.18, type: 'square', gainScale: 0.45 },
    { frequency: 293.66, offsetSec: 0.2, durationSec: 0.24, type: 'square', gainScale: 0.45 },
  ],
  'inventory.production_needed': [
    { frequency: 587.33, offsetSec: 0, durationSec: 0.18, type: 'sine', gainScale: 0.85 },
  ],
  'pricing.margin_below_target': [
    { frequency: 523.25, offsetSec: 0, durationSec: 0.16, type: 'sine', gainScale: 0.75 },
  ],
  'pricing.negative_contribution': [
    { frequency: 392, offsetSec: 0, durationSec: 0.18, type: 'triangle', gainScale: 0.85 },
    { frequency: 329.63, offsetSec: 0.18, durationSec: 0.22, type: 'triangle', gainScale: 0.85 },
  ],
};

export function getAlertToneSequence(
  eventType: OperationalNotificationEventType,
  profile: AlertSoundProfile = 'classic_chime',
): readonly ToneNote[] {
  if (eventType === 'order.created') {
    return PROFILE_ORDER_CREATED_TONES[profile] ?? PROFILE_ORDER_CREATED_TONES.classic_chime;
  }
  return EVENT_SPECIFIC_TONES[eventType] ?? PROFILE_ORDER_CREATED_TONES.classic_chime;
}

type AudioWindow = Window & {
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
};

type SoundDedupeRecord = {
  key: string;
  tabId: string;
  ts: number;
};

export type SpeechPlaybackAdapter = {
  speak: (text: string, options: { lang: 'pt-BR'; volume: number }) => Promise<boolean>;
};

export type OrderAlertControllerOptions = {
  storage?: StorageLike | null;
  tabId?: string;
  useSharedInTabDedupe?: boolean;
  speechAdapter?: SpeechPlaybackAdapter | null;
  nowMs?: () => number;
  repeatIntervalMsOverride?: number;
};

// Coordena dedupe imediato e fila única de reprodução entre instâncias na mesma aba (OrdersPage + NotificationCenter)
const sharedInTabPlayedKeys = new Map<string, number>();
let sharedInTabPlaybackChain: Promise<void> = Promise.resolve();

export function clearSharedInTabDedupeForTesting(): void {
  sharedInTabPlayedKeys.clear();
  sharedInTabPlaybackChain = Promise.resolve();
}

export function clampSoundVolume(value: unknown, fallback = DEFAULT_ORDER_CENTER_PREFERENCES.soundVolume): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(1, Math.round(num * 100) / 100));
}

function clampIntegerRange(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

export function getOrderPrefsStorageKey(scope: OrderPrefsScope): string | null {
  const tenantId = scope.tenantId?.trim();
  const storeId = scope.storeId?.trim();
  if (!tenantId || !storeId) return null;
  const userId = scope.userId?.trim() || 'anon';
  return `${ORDER_PREFS_STORAGE_PREFIX}:${userId}:${tenantId}:${storeId}`;
}

export function getOperationalAlertPrefsStorageKey(scope: OrderPrefsScope): string | null {
  const tenantId = scope.tenantId?.trim();
  const storeId = scope.storeId?.trim();
  if (!tenantId || !storeId) return null;
  const userId = scope.userId?.trim() || 'anon';
  return `${OPERATIONAL_ALERT_PREFS_STORAGE_PREFIX}:${userId}:${tenantId}:${storeId}`;
}

function getSafeLocalStorage(override?: StorageLike | null): StorageLike | null {
  if (override !== undefined) return override;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function normalizeOrderCenterPreferences(raw: unknown): OrderCenterPreferences {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_ORDER_CENTER_PREFERENCES };
  }
  const obj = raw as Record<string, unknown>;
  return {
    version: 1,
    viewMode: obj.viewMode === 'list' ? 'list' : 'kanban',
    showClosed: typeof obj.showClosed === 'boolean' ? obj.showClosed : DEFAULT_ORDER_CENTER_PREFERENCES.showClosed,
    autoRefresh: typeof obj.autoRefresh === 'boolean' ? obj.autoRefresh : DEFAULT_ORDER_CENTER_PREFERENCES.autoRefresh,
    soundEnabled:
      typeof obj.soundEnabled === 'boolean' ? obj.soundEnabled : DEFAULT_ORDER_CENTER_PREFERENCES.soundEnabled,
    soundVolume: clampSoundVolume(obj.soundVolume, DEFAULT_ORDER_CENTER_PREFERENCES.soundVolume),
  };
}

export function loadOrderCenterPreferences(
  scope: OrderPrefsScope,
  storage?: StorageLike | null,
): OrderCenterPreferences {
  const key = getOrderPrefsStorageKey(scope);
  const store = getSafeLocalStorage(storage);
  if (!key || !store) {
    return { ...DEFAULT_ORDER_CENTER_PREFERENCES };
  }
  try {
    const raw = store.getItem(key);
    if (!raw) return { ...DEFAULT_ORDER_CENTER_PREFERENCES };
    return normalizeOrderCenterPreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_ORDER_CENTER_PREFERENCES };
  }
}

export function saveOrderCenterPreferences(
  scope: OrderPrefsScope,
  partial: Partial<OrderCenterPreferences>,
  storage?: StorageLike | null,
): OrderCenterPreferences {
  const key = getOrderPrefsStorageKey(scope);
  const store = getSafeLocalStorage(storage);
  const current = loadOrderCenterPreferences(scope, store);
  const next = normalizeOrderCenterPreferences({ ...current, ...partial });
  if (key && store) {
    try {
      store.setItem(key, JSON.stringify(next));
    } catch {
      // Ignora falhas de quota/modo privado sem quebrar a operação
    }
  }
  return next;
}

const VALID_SOUND_PROFILES = new Set<string>(['classic_chime', 'bell_double', 'urgent_pulse', 'soft_marimba']);

export function normalizeUserOperationalAlertPreferences(raw: unknown): UserOperationalAlertPreferences {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES };
  }
  const obj = raw as Record<string, unknown>;
  const rawSnooze = typeof obj.snoozedUntil === 'string' && Number.isFinite(Date.parse(obj.snoozedUntil))
    ? obj.snoozedUntil
    : null;
  const profile =
    typeof obj.soundProfile === 'string' && VALID_SOUND_PROFILES.has(obj.soundProfile)
      ? (obj.soundProfile as AlertSoundProfile)
      : DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES.soundProfile;

  return {
    soundEnabled:
      typeof obj.soundEnabled === 'boolean'
        ? obj.soundEnabled
        : DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES.soundEnabled,
    soundVolume: clampSoundVolume(obj.soundVolume, DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES.soundVolume),
    soundProfile: profile,
    newOrderSoundEnabled:
      typeof obj.newOrderSoundEnabled === 'boolean'
        ? obj.newOrderSoundEnabled
        : DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES.newOrderSoundEnabled,
    orderCanceledSoundEnabled:
      typeof obj.orderCanceledSoundEnabled === 'boolean'
        ? obj.orderCanceledSoundEnabled
        : DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES.orderCanceledSoundEnabled,
    orderReadySoundEnabled:
      typeof obj.orderReadySoundEnabled === 'boolean'
        ? obj.orderReadySoundEnabled
        : DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES.orderReadySoundEnabled,
    courierArrivedSoundEnabled:
      typeof obj.courierArrivedSoundEnabled === 'boolean'
        ? obj.courierArrivedSoundEnabled
        : DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES.courierArrivedSoundEnabled,
    integrationDegradedSoundEnabled:
      typeof obj.integrationDegradedSoundEnabled === 'boolean'
        ? obj.integrationDegradedSoundEnabled
        : DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES.integrationDegradedSoundEnabled,
    inventorySoundEnabled:
      typeof obj.inventorySoundEnabled === 'boolean'
        ? obj.inventorySoundEnabled
        : DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES.inventorySoundEnabled,
    pricingSoundEnabled:
      typeof obj.pricingSoundEnabled === 'boolean'
        ? obj.pricingSoundEnabled
        : DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES.pricingSoundEnabled,
    orderDelaySoundEnabled:
      typeof obj.orderDelaySoundEnabled === 'boolean'
        ? obj.orderDelaySoundEnabled
        : DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES.orderDelaySoundEnabled,
    printingFailedSoundEnabled:
      typeof obj.printingFailedSoundEnabled === 'boolean'
        ? obj.printingFailedSoundEnabled
        : DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES.printingFailedSoundEnabled,
    repeatNewOrderUntilAccepted:
      typeof obj.repeatNewOrderUntilAccepted === 'boolean'
        ? obj.repeatNewOrderUntilAccepted
        : DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES.repeatNewOrderUntilAccepted,
    repeatIntervalSeconds: clampIntegerRange(
      obj.repeatIntervalSeconds,
      15,
      120,
      DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES.repeatIntervalSeconds,
    ),
    maxRepeatCount: clampIntegerRange(
      obj.maxRepeatCount,
      1,
      6,
      DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES.maxRepeatCount,
    ),
    voiceEnabled:
      typeof obj.voiceEnabled === 'boolean'
        ? obj.voiceEnabled
        : DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES.voiceEnabled,
    voiceVolume: clampSoundVolume(obj.voiceVolume, DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES.voiceVolume),
    browserNotificationsEnabled:
      typeof obj.browserNotificationsEnabled === 'boolean'
        ? obj.browserNotificationsEnabled
        : DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES.browserNotificationsEnabled,
    snoozedUntil: rawSnooze,
  };
}

export function loadCachedOperationalAlertPreferences(
  scope: OrderPrefsScope,
  storage?: StorageLike | null,
): UserOperationalAlertPreferences {
  const key = getOperationalAlertPrefsStorageKey(scope);
  const store = getSafeLocalStorage(storage);
  if (!key || !store) {
    return { ...DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES };
  }
  try {
    const raw = store.getItem(key);
    if (!raw) return { ...DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES };
    return normalizeUserOperationalAlertPreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES };
  }
}

export function saveCachedOperationalAlertPreferences(
  scope: OrderPrefsScope,
  partial: Partial<UserOperationalAlertPreferences>,
  storage?: StorageLike | null,
): UserOperationalAlertPreferences {
  const key = getOperationalAlertPrefsStorageKey(scope);
  const store = getSafeLocalStorage(storage);
  const current = loadCachedOperationalAlertPreferences(scope, store);
  const next = normalizeUserOperationalAlertPreferences({ ...current, ...partial });
  if (key && store) {
    try {
      store.setItem(key, JSON.stringify(next));
    } catch {
      // noop
    }
  }
  return next;
}

export function isAlertSnoozed(snoozedUntil: string | null | undefined, nowMs = Date.now()): boolean {
  if (!snoozedUntil) return false;
  const parsed = Date.parse(snoozedUntil);
  return Number.isFinite(parsed) && parsed > nowMs;
}

export function isEventSoundEnabled(
  prefs: Pick<
    UserOperationalAlertPreferences,
    | 'newOrderSoundEnabled'
    | 'orderCanceledSoundEnabled'
    | 'orderReadySoundEnabled'
    | 'courierArrivedSoundEnabled'
    | 'integrationDegradedSoundEnabled'
    | 'inventorySoundEnabled'
    | 'pricingSoundEnabled'
    | 'orderDelaySoundEnabled'
    | 'printingFailedSoundEnabled'
  >,
  eventType: OperationalNotificationEventType,
): boolean {
  switch (eventType) {
    case 'order.created':
      return prefs.newOrderSoundEnabled;
    case 'order.canceled':
      return prefs.orderCanceledSoundEnabled;
    case 'order.ready':
      return prefs.orderReadySoundEnabled;
    case 'courier.arrived_at_store':
      return prefs.courierArrivedSoundEnabled;
    case 'integration.degraded':
    case 'integration.recovered':
      return prefs.integrationDegradedSoundEnabled;
    case 'order.acceptance_delayed':
    case 'order.preparation_delayed':
    case 'courier.waiting_pickup_delayed':
      return prefs.orderDelaySoundEnabled;
    case 'printing.job_failed':
      return prefs.printingFailedSoundEnabled;
    case 'inventory.low_stock':
    case 'inventory.out_of_stock':
    case 'inventory.negative_stock':
    case 'inventory.production_needed':
      return prefs.inventorySoundEnabled;
    case 'pricing.margin_below_target':
    case 'pricing.negative_contribution':
      return Boolean(prefs.pricingSoundEnabled);
    default:
      return false;
  }
}

export function buildOperationalAlertDedupeKey(
  eventType: OperationalNotificationEventType,
  tenantId: string,
  storeId: string,
  entityId: string,
): string {
  return `op:${eventType}:${tenantId}:${storeId}:${entityId}`;
}

export function detectNewOperationalNotifications(
  seenIds: Set<string> | null,
  items: ReadonlyArray<OperationalNotificationRecord>,
): {
  nextSeenIds: Set<string>;
  newlyArrived: OperationalNotificationRecord[];
  isInitialLoad: boolean;
} {
  if (seenIds === null) {
    return {
      nextSeenIds: new Set(items.map((item) => item.id)),
      newlyArrived: [],
      isInitialLoad: true,
    };
  }

  const nextSeenIds = new Set(seenIds);
  const newlyArrived: OperationalNotificationRecord[] = [];
  for (const item of items) {
    const alreadySeen = nextSeenIds.has(item.id);
    nextSeenIds.add(item.id);
    if (!alreadySeen && !item.isRead && item.operationalState === 'active') {
      newlyArrived.push(item);
    }
  }

  // Ordem cronológica crescente para tocar/falar em sequência natural
  newlyArrived.sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));

  return {
    nextSeenIds,
    newlyArrived,
    isInitialLoad: false,
  };
}

export function emitOperationalAlertPrefsUpdated(payload: OperationalAlertPrefsSyncPayload): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<OperationalAlertPrefsSyncPayload>(OPERATIONAL_ALERT_PREFS_EVENT, { detail: payload }));
}

export function emitOpenOrderDetailRequest(payload: OpenOrderDetailPayload): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<OpenOrderDetailPayload>(OPEN_ORDER_DETAIL_EVENT, { detail: payload }));
}

export function emitOperationalNotificationsRefreshRequest(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(OPERATIONAL_NOTIFICATIONS_REFRESH_EVENT));
}

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const w = window as AudioWindow;
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

function createBrowserSpeechAdapter(): SpeechPlaybackAdapter | null {
  if (typeof window === 'undefined') return null;
  if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
    return null;
  }

  return {
    speak: (text: string, options: { lang: 'pt-BR'; volume: number }) =>
      new Promise<boolean>((resolve) => {
        try {
          const synth = window.speechSynthesis;
          const utterance = new SpeechSynthesisUtterance(text);
          utterance.lang = options.lang;
          utterance.volume = clampSoundVolume(options.volume, 0.9);
          utterance.rate = 1.02;

          const voices = typeof synth.getVoices === 'function' ? synth.getVoices() : [];
          const ptVoice =
            voices.find((v) => v.lang.toLowerCase() === 'pt-br') ??
            voices.find((v) => v.lang.toLowerCase().startsWith('pt'));
          if (ptVoice) {
            utterance.voice = ptVoice;
          }

          let settled = false;
          const finish = (ok: boolean) => {
            if (settled) return;
            settled = true;
            clearTimeout(safetyTimer);
            resolve(ok);
          };

          const safetyTimer = setTimeout(() => finish(true), VOICE_SPEECH_TIMEOUT_MS);
          utterance.onend = () => finish(true);
          utterance.onerror = () => finish(false);

          synth.speak(utterance);
        } catch {
          resolve(false);
        }
      }),
  };
}

function createTabId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tab-${Math.random().toString(36).slice(2, 10)}-${Date.now()}`;
}

function claimStorageDedupeKey(
  storageKey: string,
  dedupeKey: string,
  options?: {
    storage?: StorageLike | null;
    nowMs?: number;
    windowMs?: number;
    tabId?: string;
  },
): boolean {
  const storage = getSafeLocalStorage(options?.storage);
  if (!storage) return true;
  const now = options?.nowMs ?? Date.now();
  const windowMs = options?.windowMs ?? SOUND_DEDUPE_WINDOW_MS;
  const tabId = options?.tabId ?? 'tab-default';
  try {
    const raw = storage.getItem(storageKey);
    const entries: SoundDedupeRecord[] = [];
    if (raw) {
      const parsed = JSON.parse(raw) as
        | { entries?: Array<Partial<SoundDedupeRecord>> }
        | Partial<SoundDedupeRecord>;
      const rawList = Array.isArray((parsed as { entries?: unknown[] }).entries)
        ? (parsed as { entries: Array<Partial<SoundDedupeRecord>> }).entries
        : [parsed as Partial<SoundDedupeRecord>];
      for (const item of rawList) {
        if (
          item &&
          typeof item.key === 'string' &&
          typeof item.ts === 'number' &&
          now - item.ts < windowMs
        ) {
          entries.push({
            key: item.key,
            tabId: typeof item.tabId === 'string' ? item.tabId : 'unknown',
            ts: item.ts,
          });
        }
      }
    }
    if (entries.some((entry) => entry.key === dedupeKey)) {
      return false;
    }
    const nextEntries = [...entries, { key: dedupeKey, tabId, ts: now }].slice(
      -SOUND_DEDUPE_MAX_ENTRIES,
    );
    storage.setItem(storageKey, JSON.stringify({ entries: nextEntries }));
  } catch {
    // Ignora erro de localStorage
  }
  return true;
}

export function claimOperationalSoundDedupeKey(
  dedupeKey: string,
  options?: {
    storage?: StorageLike | null;
    inTabKeys?: Map<string, number> | null;
    remoteKeys?: Map<string, number>;
    tabId?: string;
    nowMs?: number;
    windowMs?: number;
  },
): boolean {
  if (!dedupeKey) return true;
  const now = options?.nowMs ?? Date.now();
  const windowMs = options?.windowMs ?? SOUND_DEDUPE_WINDOW_MS;

  const pruneMap = (map: Map<string, number>) => {
    for (const [k, ts] of map.entries()) {
      if (now - ts > windowMs) {
        map.delete(k);
      }
    }
  };

  if (options?.inTabKeys) {
    pruneMap(options.inTabKeys);
    const localTs = options.inTabKeys.get(dedupeKey);
    if (typeof localTs === 'number' && now - localTs < windowMs) {
      return false;
    }
  }

  if (options?.remoteKeys) {
    pruneMap(options.remoteKeys);
    const remoteTs = options.remoteKeys.get(dedupeKey);
    if (typeof remoteTs === 'number' && now - remoteTs < windowMs) {
      return false;
    }
  }

  const claimed = claimStorageDedupeKey(ORDER_SOUND_DEDUPE_STORAGE_KEY, dedupeKey, {
    storage: options?.storage,
    nowMs: now,
    windowMs,
    tabId: options?.tabId,
  });
  if (!claimed) {
    return false;
  }

  options?.inTabKeys?.set(dedupeKey, now);
  options?.remoteKeys?.set(dedupeKey, now);
  return true;
}

export type NotificationPollDecisionInput = {
  documentHidden: boolean;
  elapsedSinceLastPollMs: number;
  preferences: Pick<
    UserOperationalAlertPreferences,
    'browserNotificationsEnabled' | 'soundEnabled' | 'voiceEnabled' | 'snoozedUntil'
  >;
  notificationPermission: 'unsupported' | NotificationPermission;
  nowMs?: number;
};

export type NotificationPollDecision = {
  shouldPoll: boolean;
  effectiveIntervalMs: number | null;
  mode: 'visible' | 'hidden_throttled' | 'hidden_suspended';
};

/**
 * Decide o ritmo de polling conforme visibilidade da aba, permissões do navegador e consumo controlado.
 * Em segundo plano, mantém polling cadenciado apenas quando algum alerta em background está apto.
 */
export function getNotificationPollDecision(
  input: NotificationPollDecisionInput,
): NotificationPollDecision {
  if (!input.documentHidden) {
    return {
      shouldPoll: input.elapsedSinceLastPollMs >= VISIBLE_NOTIFICATION_POLL_INTERVAL_MS,
      effectiveIntervalMs: VISIBLE_NOTIFICATION_POLL_INTERVAL_MS,
      mode: 'visible',
    };
  }

  const snoozed = isAlertSnoozed(input.preferences.snoozedUntil, input.nowMs);
  const canEmitBrowserNotification =
    Boolean(input.preferences.browserNotificationsEnabled) &&
    input.notificationPermission === 'granted';
  const canEmitAudioInBackground =
    Boolean(input.preferences.soundEnabled) || Boolean(input.preferences.voiceEnabled);

  if (!snoozed && (canEmitBrowserNotification || canEmitAudioInBackground)) {
    return {
      shouldPoll: input.elapsedSinceLastPollMs >= HIDDEN_NOTIFICATION_POLL_INTERVAL_MS,
      effectiveIntervalMs: HIDDEN_NOTIFICATION_POLL_INTERVAL_MS,
      mode: 'hidden_throttled',
    };
  }

  return {
    shouldPoll: false,
    effectiveIntervalMs: null,
    mode: 'hidden_suspended',
  };
}

export type NativeBrowserNotificationDecisionInput = {
  preferences: Pick<UserOperationalAlertPreferences, 'browserNotificationsEnabled' | 'snoozedUntil'>;
  notificationPermission: 'unsupported' | NotificationPermission;
  documentHidden: boolean;
  isVisibilityReturnCatchUp?: boolean;
  nowMs?: number;
};

export function shouldEmitNativeBrowserNotification(
  input: NativeBrowserNotificationDecisionInput,
): boolean {
  if (!input.preferences.browserNotificationsEnabled) return false;
  if (input.notificationPermission !== 'granted') return false;
  if (isAlertSnoozed(input.preferences.snoozedUntil, input.nowMs)) return false;
  return Boolean(input.documentHidden || input.isVisibilityReturnCatchUp);
}

export type BrowserNotificationCapability = {
  supported: boolean;
  hasNotificationApi: boolean;
  hasServiceWorker: boolean;
  permission: 'unsupported' | NotificationPermission;
  deliveryMode: 'service_worker' | 'window_notification' | 'unsupported';
};

export type DeviceNotificationUiState =
  | 'account_on_device_default'
  | 'granted_account_on'
  | 'granted_account_off'
  | 'denied'
  | 'unsupported'
  | 'account_off_device_default';

export function getBrowserNotificationCapability(): BrowserNotificationCapability {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return {
      supported: false,
      hasNotificationApi: false,
      hasServiceWorker: false,
      permission: 'unsupported',
      deliveryMode: 'unsupported',
    };
  }
  const hasServiceWorker =
    typeof navigator !== 'undefined' && 'serviceWorker' in navigator && Boolean(navigator.serviceWorker);
  const permission = Notification.permission;
  return {
    supported: true,
    hasNotificationApi: true,
    hasServiceWorker,
    permission,
    deliveryMode: hasServiceWorker ? 'service_worker' : 'window_notification',
  };
}

export function resolveDeviceNotificationUiState(params: {
  accountEnabled: boolean;
  permission: 'unsupported' | NotificationPermission;
}): DeviceNotificationUiState {
  if (params.permission === 'unsupported') return 'unsupported';
  if (params.permission === 'denied') return 'denied';
  if (params.permission === 'granted') {
    return params.accountEnabled ? 'granted_account_on' : 'granted_account_off';
  }
  return params.accountEnabled ? 'account_on_device_default' : 'account_off_device_default';
}

export async function ensureNotificationServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator) ||
    !navigator.serviceWorker
  ) {
    return null;
  }
  try {
    const existing = await navigator.serviceWorker.getRegistration('/sw-notifications.js');
    if (existing) return existing;
    if (typeof navigator.serviceWorker.register === 'function') {
      return await navigator.serviceWorker.register('/sw-notifications.js');
    }
    if (typeof navigator.serviceWorker.getRegistration === 'function') {
      return (await navigator.serviceWorker.getRegistration()) ?? null;
    }
    return null;
  } catch {
    return null;
  }
}

export type NativeNotificationEmitResult = {
  shown: boolean;
  mode: 'service_worker' | 'window_notification' | 'none';
  errorMessage?: string;
};

export async function showNativeBrowserNotification(params: {
  title: string;
  body: string;
  tag?: string;
  targetPath?: string;
  onNavigate?: (targetPath: string) => void;
}): Promise<NativeNotificationEmitResult> {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return {
      shown: false,
      mode: 'none',
      errorMessage: 'Notificações nativas não são suportadas neste navegador.',
    };
  }
  if (Notification.permission !== 'granted') {
    return {
      shown: false,
      mode: 'none',
      errorMessage: 'Permissão de notificação não concedida neste dispositivo.',
    };
  }

  const targetPath = params.targetPath || '/orders';
  const swReg = await ensureNotificationServiceWorkerRegistration();
  if (swReg && typeof swReg.showNotification === 'function') {
    try {
      await swReg.showNotification(params.title, {
        body: params.body,
        tag: params.tag,
        data: { targetPath },
      });
      return { shown: true, mode: 'service_worker' };
    } catch (err) {
      // Continua para fallback desktop apenas se Notification construtor estiver disponível
      if (typeof Notification !== 'function') {
        return {
          shown: false,
          mode: 'none',
          errorMessage:
            err instanceof Error
              ? err.message
              : 'Falha ao exibir notificação via Service Worker.',
        };
      }
    }
  }

  try {
    const browserNotif = new Notification(params.title, {
      body: params.body,
      tag: params.tag,
    });
    browserNotif.onclick = () => {
      if (typeof window.focus === 'function') {
        window.focus();
      }
      params.onNavigate?.(targetPath);
      if (typeof browserNotif.close === 'function') {
        browserNotif.close();
      }
    };
    return { shown: true, mode: 'window_notification' };
  } catch (err) {
    return {
      shown: false,
      mode: 'none',
      errorMessage:
        err instanceof Error
          ? err.message
          : 'Este navegador móvel exige Service Worker ativo para exibir notificações.',
    };
  }
}

export function claimBrowserNotificationDedupeKey(
  dedupeKey: string,
  options?: {
    storage?: StorageLike | null;
    nowMs?: number;
    windowMs?: number;
    tabId?: string;
  },
): boolean {
  if (!dedupeKey) return true;
  return claimStorageDedupeKey(BROWSER_NOTIFICATION_DEDUPE_STORAGE_KEY, dedupeKey, {
    storage: options?.storage,
    nowMs: options?.nowMs,
    windowMs: options?.windowMs ?? BROWSER_NOTIFICATION_DEDUPE_WINDOW_MS,
    tabId: options?.tabId,
  });
}

type RepeatEntry = {
  timer: ReturnType<typeof setTimeout>;
  count: number;
};

type QueuedSpeechItem = {
  text: string;
  volume: number;
  eventType?: OperationalNotificationEventType;
  fallbackEventType?: OperationalNotificationEventType;  paymentCondition?: string | null;
  resolve: (result: { spoke: boolean; fallbackPlayed: boolean }) => void;
};

const ALERT_SOUND_ASSETS: Partial<Record<OperationalNotificationEventType, string>> = {
  'order.created': '/sounds/new_order.wav',
};

const ALERT_VOICE_ASSETS: Partial<Record<OperationalNotificationEventType, string>> = {
  'order.created': '/sounds/merchant_audio_new_order.mp3',
  'order.acceptance_delayed': '/sounds/merchant_audio_new_order_need_confirm.mp3',
};

export function resolveAlertVoiceAsset(
  eventType: OperationalNotificationEventType | undefined,
  paymentCondition?: string | null,
): string | undefined {
  if (!eventType) return undefined;
  if (eventType === 'courier.arrived_at_store') {
    // Nunca anuncia pagamento online sem confirmação autoritativa explícita.
    return paymentCondition === 'online_paid'
      ? '/sounds/merchant_audio_courier_arrived_online_payment.mp3'
      : undefined;
  }
  return ALERT_VOICE_ASSETS[eventType];
}

const SOUND_ASSET_MAX_DURATION_MS = 5_000;

function playHtmlAudioAsset(
  url: string,
  volume: number,
  maxDurationMs = VOICE_SPEECH_TIMEOUT_MS,
  activePlayers?: Set<HTMLAudioElement>,
): Promise<boolean> {
  if (typeof Audio === 'undefined') return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    let player: HTMLAudioElement | null = null;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (player) {
        activePlayers?.delete(player);
        try {
          player.pause();
          player.src = '';
        } catch {
          // noop
        }
      }
      resolve(ok);
    };
    const timer = setTimeout(() => finish(true), maxDurationMs);
    try {
      player = new Audio(url);
      activePlayers?.add(player);
      player.volume = clampSoundVolume(volume, 0.8);
      player.onended = () => finish(true);
      player.onerror = () => finish(false);
      void player.play().catch(() => finish(false));
    } catch {
      finish(false);
    }
  });
}

export class OrderAlertController {
  private ctx: AudioContext | null = null;
  private enabled = false;
  private volume = DEFAULT_ORDER_CENTER_PREFERENCES.soundVolume;
  private state: OrderAlertAudioState = 'idle';
  private operationalPrefs: UserOperationalAlertPreferences = {
    ...DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
  };
  private readonly tabId: string;
  private readonly storageOverride: StorageLike | null | undefined;
  private readonly inTabPlayedKeys: Map<string, number> | null;
  private readonly useSharedPlayback: boolean;
  private readonly nowFn: () => number;
  private readonly repeatIntervalMsOverride?: number;
  private speechAdapter: SpeechPlaybackAdapter | null;
  private channel: BroadcastChannel | null = null;
  private readonly remotePlayedKeys = new Map<string, number>();
  private readonly activeRepeats = new Map<string, RepeatEntry>();
  private readonly speechQueue: QueuedSpeechItem[] = [];
  private readonly activeHtmlPlayers = new Set<HTMLAudioElement>();
  private readonly activeToneTimers = new Set<{ timer: ReturnType<typeof setTimeout>; resolve: () => void }>();
  private playbackChain: Promise<void> = Promise.resolve();
  private playbackEpoch = 0;
  private speaking = false;
  private disposed = false;
  private detachGestureListener: (() => void) | null = null;

  constructor(options?: OrderAlertControllerOptions) {
    this.tabId = options?.tabId ?? createTabId();
    this.storageOverride = options?.storage;
    this.inTabPlayedKeys =
      options?.useSharedInTabDedupe === false
        ? new Map<string, number>()
        : sharedInTabPlayedKeys;
    this.useSharedPlayback = options?.useSharedInTabDedupe !== false;
    this.nowFn = options?.nowMs ?? (() => Date.now());
    this.repeatIntervalMsOverride = options?.repeatIntervalMsOverride;
    this.speechAdapter =
      options?.speechAdapter !== undefined ? options.speechAdapter : createBrowserSpeechAdapter();
    this.initBroadcastChannel();
  }

  private initBroadcastChannel(): void {
    if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
    try {
      const ch = new BroadcastChannel(ORDER_SOUND_BROADCAST_CHANNEL);
      ch.onmessage = (event: MessageEvent) => {
        const data = event.data as Partial<SoundDedupeRecord> | null;
        if (!data || typeof data.key !== 'string' || typeof data.ts !== 'number') return;
        this.remotePlayedKeys.set(data.key, data.ts);
        this.pruneRemoteKeys(this.nowFn());
      };
      this.channel = ch;
    } catch {
      this.channel = null;
    }
  }

  private pruneRemoteKeys(now: number): void {
    for (const [key, ts] of this.remotePlayedKeys.entries()) {
      if (now - ts > SOUND_DEDUPE_WINDOW_MS) {
        this.remotePlayedKeys.delete(key);
      }
    }
  }

  getAudioState(): OrderAlertAudioState {
    if (!getAudioContextConstructor()) return 'unsupported';
    return this.state;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  getVolume(): number {
    return this.volume;
  }

  setVolume(volume: number): number {
    this.volume = clampSoundVolume(volume, this.volume);
    this.operationalPrefs = { ...this.operationalPrefs, soundVolume: this.volume };
    return this.volume;
  }

  getOperationalPreferences(): UserOperationalAlertPreferences {
    return { ...this.operationalPrefs };
  }

  getActiveRepeatOrderIds(): string[] {
    return [...this.activeRepeats.keys()];
  }

  getActiveRepeatCount(orderId?: string): number {
    if (orderId) {
      return this.activeRepeats.get(orderId)?.count ?? 0;
    }
    return this.activeRepeats.size;
  }

  private ensureContext(): AudioContext | null {
    const AudioCtx = getAudioContextConstructor();
    if (!AudioCtx) {
      this.state = 'unsupported';
      return null;
    }
    if (!this.ctx || this.ctx.state === 'closed') {
      try {
        this.ctx = new AudioCtx();
      } catch {
        this.state = 'unsupported';
        return null;
      }
    }
    return this.ctx;
  }

  private async resumeWithTimeout(ctx: AudioContext): Promise<boolean> {
    if (ctx.state === 'running') {
      this.state = 'ready';
      return true;
    }
    try {
      await Promise.race([
        ctx.resume(),
        new Promise<void>((resolve) => {
          setTimeout(resolve, AUDIO_RESUME_TIMEOUT_MS);
        }),
      ]);
    } catch {
      this.state = 'blocked';
      return false;
    }
    if ((ctx.state as string) === 'running') {
      this.state = 'ready';
      return true;
    }
    this.state = 'blocked';
    return false;
  }

  syncPreference(enabled: boolean, volume?: number): OrderAlertAudioState {
    this.enabled = Boolean(enabled);
    if (volume !== undefined) {
      this.volume = clampSoundVolume(volume, this.volume);
    }
    this.operationalPrefs = {
      ...this.operationalPrefs,
      soundEnabled: this.enabled,
      soundVolume: this.volume,
    };
    if (!this.enabled) {
      this.clearAllRepeats();
    }
    if (!getAudioContextConstructor()) {
      this.state = 'unsupported';
      return this.state;
    }
    if (!this.enabled) {
      this.state = 'off';
      return this.state;
    }
    if (!this.ctx || this.ctx.state === 'closed') {
      // Do not instantiate AudioContext outside a user gesture; wait for unlock/testSound.
      this.state = 'blocked';
      return this.state;
    }
    this.state = this.ctx.state === 'running' ? 'ready' : 'blocked';
    return this.state;
  }

  syncOperationalPreferences(prefs: Partial<UserOperationalAlertPreferences>): OrderAlertAudioState {
    const next = normalizeUserOperationalAlertPreferences({
      ...this.operationalPrefs,
      ...prefs,
    });
    this.operationalPrefs = next;
    const state = this.syncPreference(next.soundEnabled, next.soundVolume);
    if (
      !next.soundEnabled ||
      !next.repeatNewOrderUntilAccepted ||
      !next.newOrderSoundEnabled ||
      isAlertSnoozed(next.snoozedUntil, this.nowFn())
    ) {
      this.clearAllRepeats();
    }
    return state;
  }

  private waitToneDuration(durationMs: number, capturedEpoch: number): Promise<void> {
    if (durationMs <= 0 || this.disposed || this.playbackEpoch !== capturedEpoch) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const entry = {
        timer: setTimeout(() => {
          this.activeToneTimers.delete(entry);
          resolve();
        }, durationMs),
        resolve,
      };
      this.activeToneTimers.add(entry);
    });
  }

  private runSerializedPlayback<T>(
    task: (capturedEpoch: number) => Promise<T>,
    cancelledValue: T,
  ): Promise<T> {
    const capturedEpoch = this.playbackEpoch;
    if (this.disposed) return Promise.resolve(cancelledValue);
    let resolveResult!: (value: T) => void;
    const out = new Promise<T>((resolve) => {
      resolveResult = resolve;
    });
    const run = async () => {
      if (this.disposed || this.playbackEpoch !== capturedEpoch) {
        resolveResult(cancelledValue);
        return;
      }
      try {
        const res = await task(capturedEpoch);
        resolveResult(res);
      } catch {
        resolveResult(cancelledValue);
      }
    };
    if (this.useSharedPlayback) {
      sharedInTabPlaybackChain = sharedInTabPlaybackChain.then(run, run);
    } else {
      this.playbackChain = this.playbackChain.then(run, run);
    }
    return out;
  }

  private scheduleToneOscillator(
    ctx: AudioContext,
    eventType: OperationalNotificationEventType = 'order.created',
    profile: AlertSoundProfile = this.operationalPrefs.soundProfile,
  ): number {
    if (this.volume <= 0) return 0;
    const peakGain = Math.min(0.35, Math.max(0.02, this.volume * 0.28));
    const now = ctx.currentTime;
    const notes = getAlertToneSequence(eventType, profile);
    let maxEndSec = 0;

    notes.forEach((note) => {
      const startAt = now + note.offsetSec;
      const duration = note.durationSec;
      if (note.offsetSec + duration > maxEndSec) {
        maxEndSec = note.offsetSec + duration;
      }
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = note.type;
      osc.frequency.setValueAtTime(note.frequency, startAt);

      const notePeak = Math.min(0.35, peakGain * (note.gainScale ?? 1));
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.linearRampToValueAtTime(notePeak, startAt + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(startAt);
      osc.stop(startAt + duration + 0.02);
    });
    return Math.min(SOUND_ASSET_MAX_DURATION_MS, Math.ceil((maxEndSec + 0.02) * 1000));
  }

  private async playToneSequence(
    ctx: AudioContext,
    eventType: OperationalNotificationEventType = 'order.created',
    profile: AlertSoundProfile = this.operationalPrefs.soundProfile,
    capturedEpoch = this.playbackEpoch,
  ): Promise<boolean> {
    if (this.volume <= 0) return true;
    if (this.disposed || this.playbackEpoch !== capturedEpoch) return false;
    const assetUrl = ALERT_SOUND_ASSETS[eventType];
    if (assetUrl && typeof Audio !== 'undefined') {
      const ok = await playHtmlAudioAsset(
        assetUrl,
        this.volume,
        SOUND_ASSET_MAX_DURATION_MS,
        this.activeHtmlPlayers,
      );
      if (ok || this.disposed || this.playbackEpoch !== capturedEpoch) return ok;
    }
    const durationMs = this.scheduleToneOscillator(ctx, eventType, profile);
    await this.waitToneDuration(durationMs, capturedEpoch);
    return !this.disposed && this.playbackEpoch === capturedEpoch;
  }

  async enableFromGesture(
    playPreview = true,
  ): Promise<{ enabled: boolean; state: OrderAlertAudioState; message?: string }> {
    const ctx = this.ensureContext();
    if (!ctx) {
      this.enabled = false;
      this.operationalPrefs = { ...this.operationalPrefs, soundEnabled: false };
      return {
        enabled: false,
        state: 'unsupported',
        message: 'Este navegador não suporta Web Audio API.',
      };
    }

    const unlocked = await this.resumeWithTimeout(ctx);
    if (!unlocked) {
      this.enabled = true;
      this.operationalPrefs = { ...this.operationalPrefs, soundEnabled: true };
      this.state = 'blocked';
      return {
        enabled: true,
        state: 'blocked',
        message: 'O navegador bloqueou a reprodução automática. Clique em "Liberar áudio" ou "Testar som".',
      };
    }

    this.enabled = true;
    this.operationalPrefs = { ...this.operationalPrefs, soundEnabled: true };
    this.state = 'ready';
    if (playPreview) {
      void this.playToneSequence(ctx, 'order.created', this.operationalPrefs.soundProfile);
    }
    return { enabled: true, state: 'ready' };
  }

  async unlockFromGesture(
    playPreview = false,
  ): Promise<{ enabled: boolean; state: OrderAlertAudioState; unlocked: boolean; message?: string }> {
    const ctx = this.ensureContext();
    if (!ctx) {
      return {
        enabled: this.enabled,
        state: 'unsupported',
        unlocked: false,
        message: 'Este navegador não suporta Web Audio API.',
      };
    }
    const unlocked = await this.resumeWithTimeout(ctx);
    if (!unlocked) {
      return {
        enabled: this.enabled,
        state: 'blocked',
        unlocked: false,
        message: 'Clique em qualquer ponto da página ou em "Testar som" para liberar o áudio.',
      };
    }
    if (playPreview) {
      void this.playToneSequence(ctx, 'order.created', this.operationalPrefs.soundProfile);
    }
    return {
      enabled: this.enabled,
      state: 'ready',
      unlocked: true,
    };
  }

  async testSound(
    profileOverride?: AlertSoundProfile,
    eventType: OperationalNotificationEventType = 'order.created',
  ): Promise<{ played: boolean; state: OrderAlertAudioState; message?: string }> {
    const ctx = this.ensureContext();
    if (!ctx) {
      return {
        played: false,
        state: 'unsupported',
        message: 'Este navegador não suporta reprodução de áudio.',
      };
    }
    const unlocked = await this.resumeWithTimeout(ctx);
    if (!unlocked) {
      return {
        played: false,
        state: 'blocked',
        message: 'Áudio bloqueado pelo navegador. Clique novamente na página para liberar.',
      };
    }
    await this.playToneSequence(ctx, eventType, profileOverride ?? this.operationalPrefs.soundProfile);
    return { played: true, state: 'ready' };
  }

  private async playEventToneDirect(
    eventType: OperationalNotificationEventType,
    profileOverride?: AlertSoundProfile,
    capturedEpoch = this.playbackEpoch,
  ): Promise<{ played: boolean; state: OrderAlertAudioState }> {
    if (!this.enabled || this.disposed || this.playbackEpoch !== capturedEpoch) {
      return { played: false, state: this.getAudioState() };
    }
    if (
      !this.ctx &&
      typeof navigator !== 'undefined' &&
      navigator.userActivation &&
      !navigator.userActivation.hasBeenActive &&
      !navigator.userActivation.isActive
    ) {
      this.state = 'blocked';
      return { played: false, state: 'blocked' };
    }
    const ctx = this.ensureContext();
    if (!ctx) {
      return { played: false, state: 'unsupported' };
    }
    const unlocked = await this.resumeWithTimeout(ctx);
    if (!unlocked) {
      return { played: false, state: 'blocked' };
    }
    if (this.disposed || this.playbackEpoch !== capturedEpoch) {
      return { played: false, state: this.getAudioState() };
    }
    await this.playToneSequence(
      ctx,
      eventType,
      profileOverride ?? this.operationalPrefs.soundProfile,
      capturedEpoch,
    );
    return { played: !this.disposed && this.playbackEpoch === capturedEpoch, state: 'ready' };
  }

  async playEventTone(
    eventType: OperationalNotificationEventType,
    profileOverride?: AlertSoundProfile,
  ): Promise<{ played: boolean; state: OrderAlertAudioState }> {
    if (!this.enabled) {
      return { played: false, state: this.getAudioState() };
    }
    return this.runSerializedPlayback(
      (capturedEpoch) => this.playEventToneDirect(eventType, profileOverride, capturedEpoch),
      { played: false, state: this.getAudioState() },
    );
  }

  disable(): { enabled: false; state: OrderAlertAudioState } {
    this.enabled = false;
    this.playbackEpoch += 1;
    this.operationalPrefs = { ...this.operationalPrefs, soundEnabled: false };
    this.clearAllRepeats();
    for (const player of this.activeHtmlPlayers) {
      try { player.pause(); player.src = ''; } catch { /* noop */ }
    }
    this.activeHtmlPlayers.clear();
    for (const entry of this.activeToneTimers) {
      clearTimeout(entry.timer);
      entry.resolve();
    }
    this.activeToneTimers.clear();
    this.state = getAudioContextConstructor() ? 'off' : 'unsupported';
    return { enabled: false, state: this.state };
  }

  tryClaimCrossTabDedupe(dedupeKey?: string): boolean {
    if (!dedupeKey) return true;
    const now = this.nowFn();
    const claimed = claimOperationalSoundDedupeKey(dedupeKey, {
      storage: this.storageOverride,
      inTabKeys: this.inTabPlayedKeys,
      remoteKeys: this.remotePlayedKeys,
      tabId: this.tabId,
      nowMs: now,
    });
    if (!claimed) return false;
    try {
      this.channel?.postMessage({ key: dedupeKey, tabId: this.tabId, ts: now } satisfies SoundDedupeRecord);
    } catch {
      // Canal pode estar fechado
    }
    return true;
  }

  enqueueVoiceAnnouncement(
    text: string,
    options?: {
      volume?: number;
      eventType?: OperationalNotificationEventType;
      fallbackEventType?: OperationalNotificationEventType;  paymentCondition?: string | null;
    },
  ): Promise<{ spoke: boolean; fallbackPlayed: boolean }> {
    if (this.disposed || !text.trim()) {
      return Promise.resolve({ spoke: false, fallbackPlayed: false });
    }
    return new Promise((resolve) => {
      if (this.speechQueue.length >= VOICE_QUEUE_MAX_LENGTH) {
        const dropped = this.speechQueue.shift();
        dropped?.resolve({ spoke: false, fallbackPlayed: false });
      }
      this.speechQueue.push({
        text: text.trim(),
        volume: clampSoundVolume(options?.volume, this.operationalPrefs.voiceVolume),
        eventType: options?.eventType,
        fallbackEventType: options?.fallbackEventType,        paymentCondition: options?.paymentCondition ?? null,
        resolve,
      });
      void this.drainSpeechQueue();
    });
  }

  private async drainSpeechQueue(): Promise<void> {
    if (this.speaking || this.disposed) return;
    this.speaking = true;
    try {
      while (!this.disposed && this.speechQueue.length > 0) {
        const next = this.speechQueue.shift()!;
        let spoke = false;
        const voiceAssetUrl = resolveAlertVoiceAsset(next.eventType, next.paymentCondition);
        if (voiceAssetUrl && typeof Audio !== 'undefined') {
          spoke = await playHtmlAudioAsset(
            voiceAssetUrl,
            next.volume,
            VOICE_SPEECH_TIMEOUT_MS,
            this.activeHtmlPlayers,
          );
        }
        if (!spoke && this.speechAdapter) {
          try {
            spoke = await this.speechAdapter.speak(next.text, {
              lang: 'pt-BR',
              volume: next.volume,
            });
          } catch {
            spoke = false;
          }
        }
        let fallbackPlayed = false;
        if (!spoke && next.fallbackEventType && this.enabled && !this.disposed) {
          const fallbackTone = await this.playEventToneDirect(next.fallbackEventType);
          fallbackPlayed = fallbackTone.played;
        }
        next.resolve({ spoke, fallbackPlayed });
      }
    } finally {
      this.speaking = false;
    }
  }

  async testVoice(
    volumeOverride?: number,
  ): Promise<{ spoke: boolean; fallbackPlayed: boolean; state: OrderAlertAudioState; message?: string }> {
    const phrase = getOperationalVoiceAnnouncement('order.created');
    if (!phrase) {
      return { spoke: false, fallbackPlayed: false, state: this.getAudioState() };
    }
    const res = await this.enqueueVoiceAnnouncement(phrase, {
      volume: volumeOverride ?? this.operationalPrefs.voiceVolume,
      eventType: 'order.created',
    });
    if (res.spoke) {
      return { spoke: true, fallbackPlayed: false, state: this.getAudioState() };
    }
    const toneResult = await this.testSound(this.operationalPrefs.soundProfile, 'order.created');
    return {
      spoke: false,
      fallbackPlayed: toneResult.played,
      state: toneResult.state,
      message: toneResult.played
        ? 'Síntese de voz indisponível neste navegador; reproduzido alerta sonoro de fallback.'
        : 'Síntese de voz e Web Audio indisponíveis neste navegador.',
    };
  }

  scheduleOrderRepeat(orderId: string): boolean {
    if (this.disposed || !orderId) return false;
    if (
      !this.enabled ||
      !this.operationalPrefs.repeatNewOrderUntilAccepted ||
      !this.operationalPrefs.newOrderSoundEnabled ||
      isAlertSnoozed(this.operationalPrefs.snoozedUntil, this.nowFn())
    ) {
      return false;
    }
    if (this.activeRepeats.has(orderId)) return true;

    const intervalMs =
      this.repeatIntervalMsOverride !== undefined
        ? Math.max(1, this.repeatIntervalMsOverride)
        : Math.max(15_000, this.operationalPrefs.repeatIntervalSeconds * 1000);
    const maxCount = Math.max(1, Math.min(6, this.operationalPrefs.maxRepeatCount));

    const scheduleNext = (nextCount: number) => {
      if (this.disposed) return;
      const timer = setTimeout(() => {
        if (this.disposed) return;
        const entry = this.activeRepeats.get(orderId);
        if (!entry) return;
        if (
          !this.enabled ||
          !this.operationalPrefs.repeatNewOrderUntilAccepted ||
          !this.operationalPrefs.newOrderSoundEnabled ||
          isAlertSnoozed(this.operationalPrefs.snoozedUntil, this.nowFn())
        ) {
          this.stopOrderRepeat(orderId);
          return;
        }
        void this.runSerializedPlayback(
          async (capturedEpoch) => {
            if (!this.enabled || isAlertSnoozed(this.operationalPrefs.snoozedUntil, this.nowFn())) return;
            await this.playEventToneDirect('order.created', this.operationalPrefs.soundProfile, capturedEpoch);
          },
          undefined,
        );
        if (nextCount >= maxCount) {
          this.activeRepeats.delete(orderId);
          return;
        }
        scheduleNext(nextCount + 1);
      }, intervalMs);
      this.activeRepeats.set(orderId, { timer, count: nextCount });
    };

    scheduleNext(1);
    return true;
  }

  stopOrderRepeat(orderId: string): boolean {
    const existing = this.activeRepeats.get(orderId);
    if (!existing) return false;
    clearTimeout(existing.timer);
    this.activeRepeats.delete(orderId);
    return true;
  }

  reconcileActiveOrderRepeats(activePendingOrderIds: Iterable<string>): void {
    const activeSet = new Set(activePendingOrderIds);
    for (const trackedOrderId of [...this.activeRepeats.keys()]) {
      if (!activeSet.has(trackedOrderId)) {
        this.stopOrderRepeat(trackedOrderId);
      }
    }
  }

  clearAllRepeats(): void {
    for (const entry of this.activeRepeats.values()) {
      clearTimeout(entry.timer);
    }
    this.activeRepeats.clear();
  }

  async playNewOrderAlert(
    dedupeKey?: string,
  ): Promise<{ played: boolean; state: OrderAlertAudioState; deduplicated?: boolean }> {
    if (!this.enabled || !this.operationalPrefs.newOrderSoundEnabled) {
      return { played: false, state: this.getAudioState() };
    }
    if (isAlertSnoozed(this.operationalPrefs.snoozedUntil, this.nowFn())) {
      return { played: false, state: this.getAudioState(), deduplicated: false };
    }
    if (
      !this.ctx &&
      typeof navigator !== 'undefined' &&
      navigator.userActivation &&
      !navigator.userActivation.hasBeenActive &&
      !navigator.userActivation.isActive
    ) {
      this.state = 'blocked';
      return { played: false, state: 'blocked' };
    }
    const ctx = this.ensureContext();
    if (!ctx) {
      return { played: false, state: 'unsupported' };
    }
    const unlocked = await this.resumeWithTimeout(ctx);
    if (!unlocked) {
      return { played: false, state: 'blocked' };
    }
    if (!this.tryClaimCrossTabDedupe(dedupeKey)) {
      return { played: false, state: 'ready', deduplicated: true };
    }
    return this.runSerializedPlayback(
      async (capturedEpoch) => {
        if (
          this.disposed ||
          this.playbackEpoch !== capturedEpoch ||
          !this.enabled ||
          !this.operationalPrefs.newOrderSoundEnabled ||
          isAlertSnoozed(this.operationalPrefs.snoozedUntil, this.nowFn())
        ) {
          return { played: false, state: this.getAudioState(), deduplicated: false };
        }
        const toneRes = await this.playEventToneDirect(
          'order.created',
          this.operationalPrefs.soundProfile,
          capturedEpoch,
        );
        if (
          this.operationalPrefs.voiceEnabled &&
          !this.disposed &&
          this.playbackEpoch === capturedEpoch
        ) {
          const phrase = getOperationalVoiceAnnouncement('order.created');
          if (phrase) {
            await this.enqueueVoiceAnnouncement(phrase, { eventType: 'order.created' });
          }
        }
        return { played: toneRes.played, state: toneRes.state, deduplicated: false };
      },
      { played: false, state: this.getAudioState(), deduplicated: false },
    );
  }

  async playNewOrderAlertForOrders(
    tenantId: string,
    storeId: string,
    orderIds: ReadonlyArray<string>,
  ): Promise<{ played: boolean; state: OrderAlertAudioState; deduplicated?: boolean }> {
    if (orderIds.length === 0) {
      return { played: false, state: this.getAudioState() };
    }
    if (isAlertSnoozed(this.operationalPrefs.snoozedUntil, this.nowFn())) {
      return { played: false, state: this.getAudioState(), deduplicated: false };
    }
    const unclaimedOrderIds = orderIds.filter((orderId) =>
      this.tryClaimCrossTabDedupe(
        buildOperationalAlertDedupeKey('order.created', tenantId, storeId, orderId),
      ),
    );
    if (unclaimedOrderIds.length === 0) {
      return { played: false, state: this.getAudioState(), deduplicated: true };
    }

    return this.runSerializedPlayback(
      async (capturedEpoch) => {
        if (
          this.disposed ||
          this.playbackEpoch !== capturedEpoch ||
          isAlertSnoozed(this.operationalPrefs.snoozedUntil, this.nowFn())
        ) {
          return { played: false, state: this.getAudioState(), deduplicated: false };
        }
        const behavior = resolveEventAlertBehavior('order.created', this.operationalPrefs);
        const hasExplicit = Boolean(this.operationalPrefs.eventModes?.['order.created']);
        const soundAllowed = hasExplicit ? behavior.sound : this.enabled && behavior.sound;
        const voiceAllowed = hasExplicit
          ? behavior.voice
          : this.operationalPrefs.voiceEnabled && behavior.voice;

        let played = false;
        let currentState = this.getAudioState();

        if (soundAllowed) {
          const toneResult = await this.playEventToneDirect(
            'order.created',
            this.operationalPrefs.soundProfile,
            capturedEpoch,
          );
          played = toneResult.played;
          currentState = toneResult.state;
          if (this.disposed || this.playbackEpoch !== capturedEpoch) {
            return { played, state: currentState, deduplicated: false };
          }
          if (this.operationalPrefs.repeatNewOrderUntilAccepted) {
            for (const orderId of unclaimedOrderIds) {
              this.scheduleOrderRepeat(orderId);
            }
          }
        }

        if (voiceAllowed && !this.disposed && this.playbackEpoch === capturedEpoch) {
          const phrase = getOperationalVoiceAnnouncement('order.created');
          if (phrase) {
            await this.enqueueVoiceAnnouncement(phrase, {
              eventType: 'order.created',
              fallbackEventType: !played && soundAllowed ? 'order.created' : undefined,
            });
          }
        }

        return { played, state: currentState, deduplicated: false };
      },
      { played: false, state: this.getAudioState(), deduplicated: false },
    );
  }

  async playOperationalNotificationAlert(
    notification: OperationalNotificationRecord,
    scope: { tenantId: string; storeId: string },
  ): Promise<{ played: boolean; spoke: boolean; state: OrderAlertAudioState; deduplicated?: boolean }> {
    if (isAlertSnoozed(this.operationalPrefs.snoozedUntil, this.nowFn())) {
      return { played: false, spoke: false, state: this.getAudioState(), deduplicated: false };
    }

    const behavior = resolveEventAlertBehavior(notification.eventType, this.operationalPrefs);
    if (!behavior.enabled) {
      return { played: false, spoke: false, state: this.getAudioState(), deduplicated: false };
    }
    const hasExplicit = Boolean(this.operationalPrefs.eventModes?.[notification.eventType]);
    // Explicit per-event modes decouple sound and voice so voice_only works even when soundEnabled=false.
    const soundAllowed = hasExplicit
      ? behavior.sound
      : this.enabled && isEventSoundEnabled(this.operationalPrefs, notification.eventType);
    const voicePhrase = (hasExplicit ? behavior.voice : this.operationalPrefs.voiceEnabled)
      ? getOperationalVoiceAnnouncement(notification.eventType, notification.origin)
      : null;

    if (!soundAllowed && !voicePhrase) {
      return { played: false, spoke: false, state: this.getAudioState(), deduplicated: false };
    }

    const entityKey =
      notification.eventType === 'order.created' && notification.orderId
        ? notification.orderId
        : notification.id;
    const dedupeKey = buildOperationalAlertDedupeKey(
      notification.eventType,
      scope.tenantId,
      scope.storeId,
      entityKey,
    );

    if (!this.tryClaimCrossTabDedupe(dedupeKey)) {
      return { played: false, spoke: false, state: this.getAudioState(), deduplicated: true };
    }

    return this.runSerializedPlayback(
      async (capturedEpoch) => {
        if (this.disposed || this.playbackEpoch !== capturedEpoch || isAlertSnoozed(this.operationalPrefs.snoozedUntil, this.nowFn())) {
          return { played: false, spoke: false, state: this.getAudioState(), deduplicated: false };
        }
        const liveBehavior = resolveEventAlertBehavior(notification.eventType, this.operationalPrefs);
        if (!liveBehavior.enabled) {
          return { played: false, spoke: false, state: this.getAudioState(), deduplicated: false };
        }
        const liveExplicit = Boolean(this.operationalPrefs.eventModes?.[notification.eventType]);
        const liveSoundAllowed = liveExplicit
          ? liveBehavior.sound
          : this.enabled && isEventSoundEnabled(this.operationalPrefs, notification.eventType);
        const liveVoicePhrase = (liveExplicit ? liveBehavior.voice : this.operationalPrefs.voiceEnabled)
          ? getOperationalVoiceAnnouncement(notification.eventType, notification.origin)
          : null;

        let played = false;
        let state = this.getAudioState();
        if (liveSoundAllowed) {
          const toneResult = await this.playEventToneDirect(
            notification.eventType,
            this.operationalPrefs.soundProfile,
            capturedEpoch,
          );
          played = toneResult.played;
          state = toneResult.state;
          if (this.disposed || this.playbackEpoch !== capturedEpoch) {
            return { played, spoke: false, state, deduplicated: false };
          }
          if (
            notification.eventType === 'order.created' &&
            notification.orderId &&
            notification.operationalState === 'active' &&
            this.operationalPrefs.repeatNewOrderUntilAccepted
          ) {
            this.scheduleOrderRepeat(notification.orderId);
          }
        }

        let spoke = false;
        if (liveVoicePhrase && !this.disposed && this.playbackEpoch === capturedEpoch) {
          const speechRes = await this.enqueueVoiceAnnouncement(liveVoicePhrase, {
            eventType: notification.eventType,
            fallbackEventType: !played && liveSoundAllowed ? notification.eventType : undefined,            paymentCondition: notification.paymentCondition ?? null,
          });
          spoke = speechRes.spoke;
          if (!played && speechRes.fallbackPlayed) {
            played = true;
          }
        }

        return { played, spoke, state, deduplicated: false };
      },
      { played: false, spoke: false, state: this.getAudioState(), deduplicated: false },
    );
  }

  attachGestureUnlock(onUnlocked?: (state: OrderAlertAudioState) => void): () => void {
    this.detachGestureListener?.();
    this.detachGestureListener = null;

    if (typeof window === 'undefined') {
      return () => { };
    }

    let cleaned = false;
    const events = ['pointerdown', 'keydown', 'touchstart'] as const;

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      for (const evt of events) {
        window.removeEventListener(evt, handleGesture, true);
      }
      if (this.detachGestureListener === cleanup) {
        this.detachGestureListener = null;
      }
    };

    const handleGesture = () => {
      if (!this.enabled) return;
      void this.unlockFromGesture(false).then((result) => {
        if (result.unlocked) {
          cleanup();
          onUnlocked?.(result.state);
        }
      });
    };

    for (const evt of events) {
      window.addEventListener(evt, handleGesture, true);
    }
    this.detachGestureListener = cleanup;
    return cleanup;
  }

  dispose(): void {
    this.disposed = true;
    this.playbackEpoch += 1;
    this.clearAllRepeats();
    for (const entry of this.activeToneTimers) {
      clearTimeout(entry.timer);
      entry.resolve();
    }
    this.activeToneTimers.clear();
    for (const player of this.activeHtmlPlayers) {
      try {
        player.pause();
        player.src = '';
      } catch {
        // noop
      }
    }
    this.activeHtmlPlayers.clear();
    while (this.speechQueue.length > 0) {
      const pending = this.speechQueue.shift();
      pending?.resolve({ spoke: false, fallbackPlayed: false });
    }
    this.detachGestureListener?.();
    this.detachGestureListener = null;
    try {
      this.channel?.close();
    } catch {
      // noop
    }
    this.channel = null;
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close().catch(() => { });
    }
    this.ctx = null;
  }
}

export function createOrderAlertController(
  options?: OrderAlertControllerOptions,
): OrderAlertController {
  return new OrderAlertController(options);
}

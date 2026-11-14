'use client';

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

const ORDER_PREFS_STORAGE_PREFIX = 'saas:merchant:orders:prefs:v1';
const ORDER_SOUND_DEDUPE_STORAGE_KEY = 'saas:orders:sound-dedupe:v1';
const ORDER_SOUND_BROADCAST_CHANNEL = 'saas_orders_audio_v1';
const SOUND_DEDUPE_WINDOW_MS = 8_000;
const AUDIO_RESUME_TIMEOUT_MS = 250;

// Sequência melódica comercial herdada do soundCatalog (Gestor-Delivery-SaaS-PRO)
const NEW_ORDER_CHIME_NOTES_HZ = [659.25, 783.99, 987.77, 783.99, 987.77, 1318.51] as const;

type AudioWindow = Window & {
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
};

type SoundDedupeRecord = {
  key: string;
  tabId: string;
  ts: number;
};

export function clampSoundVolume(value: unknown, fallback = DEFAULT_ORDER_CENTER_PREFERENCES.soundVolume): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(1, Math.round(num * 100) / 100));
}

export function getOrderPrefsStorageKey(scope: OrderPrefsScope): string | null {
  const tenantId = scope.tenantId?.trim();
  const storeId = scope.storeId?.trim();
  if (!tenantId || !storeId) return null;
  const userId = scope.userId?.trim() || 'anon';
  return `${ORDER_PREFS_STORAGE_PREFIX}:${userId}:${tenantId}:${storeId}`;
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

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const w = window as AudioWindow;
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

function createTabId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `tab-${Math.random().toString(36).slice(2, 10)}-${Date.now()}`;
}

export class OrderAlertController {
  private ctx: AudioContext | null = null;
  private enabled = false;
  private volume = DEFAULT_ORDER_CENTER_PREFERENCES.soundVolume;
  private state: OrderAlertAudioState = 'idle';
  private readonly tabId = createTabId();
  private channel: BroadcastChannel | null = null;
  private readonly remotePlayedKeys = new Map<string, number>();
  private detachGestureListener: (() => void) | null = null;

  constructor() {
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
        this.pruneRemoteKeys(Date.now());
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
    return this.volume;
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
    if (!getAudioContextConstructor()) {
      this.state = 'unsupported';
      return this.state;
    }
    if (!this.enabled) {
      this.state = 'off';
      return this.state;
    }
    const ctx = this.ensureContext();
    if (!ctx) return this.state;
    this.state = ctx.state === 'running' ? 'ready' : 'blocked';
    return this.state;
  }

  private scheduleCommercialChime(ctx: AudioContext): boolean {
    if (this.volume <= 0) return true;
    const peakGain = Math.min(0.35, Math.max(0.02, this.volume * 0.28));
    const now = ctx.currentTime;

    NEW_ORDER_CHIME_NOTES_HZ.forEach((frequency, index) => {
      const startAt = now + index * 0.13;
      const duration = index === NEW_ORDER_CHIME_NOTES_HZ.length - 1 ? 0.34 : 0.22;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(frequency, startAt);

      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.linearRampToValueAtTime(peakGain, startAt + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(startAt);
      osc.stop(startAt + duration + 0.02);
    });
    return true;
  }

  async enableFromGesture(
    playPreview = true,
  ): Promise<{ enabled: boolean; state: OrderAlertAudioState; message?: string }> {
    const ctx = this.ensureContext();
    if (!ctx) {
      this.enabled = false;
      return {
        enabled: false,
        state: 'unsupported',
        message: 'Este navegador não suporta Web Audio API.',
      };
    }

    const unlocked = await this.resumeWithTimeout(ctx);
    if (!unlocked) {
      this.enabled = true;
      this.state = 'blocked';
      return {
        enabled: true,
        state: 'blocked',
        message: 'O navegador bloqueou a reprodução automática. Clique em "Liberar áudio" ou "Testar som".',
      };
    }

    this.enabled = true;
    this.state = 'ready';
    if (playPreview) {
      this.scheduleCommercialChime(ctx);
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
      this.scheduleCommercialChime(ctx);
    }
    return {
      enabled: this.enabled,
      state: 'ready',
      unlocked: true,
    };
  }

  async testSound(): Promise<{ played: boolean; state: OrderAlertAudioState; message?: string }> {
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
    this.scheduleCommercialChime(ctx);
    return { played: true, state: 'ready' };
  }

  disable(): { enabled: false; state: OrderAlertAudioState } {
    this.enabled = false;
    this.state = getAudioContextConstructor() ? 'off' : 'unsupported';
    return { enabled: false, state: this.state };
  }

  private tryClaimCrossTabDedupe(dedupeKey?: string): boolean {
    if (!dedupeKey) return true;
    const now = Date.now();
    this.pruneRemoteKeys(now);
    const knownRemoteTs = this.remotePlayedKeys.get(dedupeKey);
    if (typeof knownRemoteTs === 'number' && now - knownRemoteTs < SOUND_DEDUPE_WINDOW_MS) {
      return false;
    }

    const storage = getSafeLocalStorage();
    if (storage) {
      try {
        const raw = storage.getItem(ORDER_SOUND_DEDUPE_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<SoundDedupeRecord>;
          if (
            parsed.key === dedupeKey &&
            typeof parsed.ts === 'number' &&
            now - parsed.ts < SOUND_DEDUPE_WINDOW_MS
          ) {
            return false;
          }
        }
        const record: SoundDedupeRecord = { key: dedupeKey, tabId: this.tabId, ts: now };
        storage.setItem(ORDER_SOUND_DEDUPE_STORAGE_KEY, JSON.stringify(record));
      } catch {
        // Ignora erro de localStorage
      }
    }

    this.remotePlayedKeys.set(dedupeKey, now);
    try {
      this.channel?.postMessage({ key: dedupeKey, tabId: this.tabId, ts: now } satisfies SoundDedupeRecord);
    } catch {
      // Canal pode estar fechado
    }
    return true;
  }

  async playNewOrderAlert(
    dedupeKey?: string,
  ): Promise<{ played: boolean; state: OrderAlertAudioState; deduplicated?: boolean }> {
    if (!this.enabled) {
      return { played: false, state: this.getAudioState() };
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
    this.scheduleCommercialChime(ctx);
    return { played: true, state: 'ready', deduplicated: false };
  }

  attachGestureUnlock(onUnlocked?: (state: OrderAlertAudioState) => void): () => void {
    this.detachGestureListener?.();
    this.detachGestureListener = null;

    if (typeof window === 'undefined') {
      return () => {};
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
    this.detachGestureListener?.();
    this.detachGestureListener = null;
    try {
      this.channel?.close();
    } catch {
      // noop
    }
    this.channel = null;
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close().catch(() => {});
    }
    this.ctx = null;
  }
}

export function createOrderAlertController(): OrderAlertController {
  return new OrderAlertController();
}

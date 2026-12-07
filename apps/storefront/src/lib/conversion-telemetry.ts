import type { PublicConversionEventType } from '@saas/contracts';

const SESSION_INACTIVITY_MS = 30 * 60 * 1000;
const ATTRIBUTION_TTL_MS = 24 * 60 * 60 * 1000;
const FLUSH_DEBOUNCE_MS = 400;
const MAX_BATCH = 25;
const MAX_DEDUPE_CACHE = 500;

export interface SessionRecord {
  id: string;
  lastActivityAt: number;
}

export interface AttributionRecord {
  token: string;
  expiresAt: number;
}

export interface QueuedConversionEvent {
  eventKey: string;
  eventType: PublicConversionEventType;
  placement?: 'menu' | 'showcase' | 'product_detail' | 'post_add' | 'cart' | 'checkout';
  sourceKind?: 'manual_rule' | 'co_purchase' | 'showcase' | 'direct';
  ruleId?: string;
  showcaseId?: string;
  productId?: string;
  variantId?: string;
  itemKind?: 'simple' | 'combo' | 'pizza';
}

interface PendingPayload {
  apiBasePath: string;
  event: QueuedConversionEvent & { sessionHash: string; attributionToken?: string };
}

const memorySessions = new Map<string, SessionRecord>();
const memoryAttributions = new Map<string, AttributionRecord>();
const sentKeys = new Set<string>();
const pendingQueue: PendingPayload[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
const inFlight = new Set<Promise<void>>();
const CHECKOUT_FLUSH_TIMEOUT_MS = 1500;

export function generatePseudonymousHex(byteLength = 16): string | null {
  try {
    if (typeof globalThis.crypto === 'undefined' || typeof globalThis.crypto.getRandomValues !== 'function') {
      return null;
    }
    const bytes = new Uint8Array(byteLength);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

function safeReadStorage(key: string): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeWriteStorage(key: string, value: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(key, value);
  } catch {
    // Silencioso em modo privado ou cota cheia
  }
}

export function resolveSessionState(
  existing: SessionRecord | null,
  nowMs = Date.now(),
  gen: () => string | null = () => generatePseudonymousHex(16),
): SessionRecord | null {
  if (
    existing &&
    typeof existing.id === 'string' &&
    /^[a-f0-9]{16,64}$/.test(existing.id) &&
    Number.isFinite(existing.lastActivityAt) &&
    nowMs - existing.lastActivityAt <= SESSION_INACTIVITY_MS
  ) {
    return { id: existing.id, lastActivityAt: nowMs };
  }
  const generated = gen();
  if (!generated || !/^[a-f0-9]{16,64}$/.test(generated)) return null;
  return { id: generated, lastActivityAt: nowMs };
}

export function resolveAttributionState(
  existing: AttributionRecord | null,
  nowMs = Date.now(),
  createNew = false,
  gen: () => string | null = () => generatePseudonymousHex(16),
): AttributionRecord | null {
  if (
    existing &&
    typeof existing.token === 'string' &&
    /^[a-f0-9]{16,64}$/.test(existing.token) &&
    Number.isFinite(existing.expiresAt) &&
    existing.expiresAt > nowMs
  ) {
    return existing;
  }
  if (!createNew) return null;
  const generated = gen();
  if (!generated || !/^[a-f0-9]{16,64}$/.test(generated)) return null;
  return { token: generated, expiresAt: nowMs + ATTRIBUTION_TTL_MS };
}

function sessionStorageKey(tenantSlug: string, storeSlug: string) {
  return `conv_sess:${tenantSlug}:${storeSlug}`;
}

function attrStorageKey(tenantSlug: string, storeSlug: string) {
  return `conv_attr:${tenantSlug}:${storeSlug}`;
}

export function getOrTouchSessionHash(tenantSlug: string, storeSlug: string, nowMs = Date.now()): string | null {
  const key = sessionStorageKey(tenantSlug, storeSlug);
  let parsed: SessionRecord | null = memorySessions.get(key) ?? null;
  const raw = safeReadStorage(key);
  if (raw) {
    try {
      parsed = JSON.parse(raw) as SessionRecord;
    } catch {
      parsed = null;
    }
  }
  const next = resolveSessionState(parsed, nowMs);
  if (!next) {
    memorySessions.delete(key);
    return null;
  }
  memorySessions.set(key, next);
  safeWriteStorage(key, JSON.stringify(next));
  return next.id;
}

export function getActiveAttributionToken(
  tenantSlug: string,
  storeSlug: string,
  createIfMissing = false,
  nowMs = Date.now(),
): string | undefined {
  const key = attrStorageKey(tenantSlug, storeSlug);
  let parsed: AttributionRecord | null = memoryAttributions.get(key) ?? null;
  const raw = safeReadStorage(key);
  if (raw) {
    try {
      parsed = JSON.parse(raw) as AttributionRecord;
    } catch {
      parsed = null;
    }
  }
  const next = resolveAttributionState(parsed, nowMs, createIfMissing);
  if (!next) {
    memoryAttributions.delete(key);
    return undefined;
  }
  memoryAttributions.set(key, next);
  safeWriteStorage(key, JSON.stringify(next));
  return next.token;
}

export interface CheckoutAcceptedItemInput {
  lineIndex: number;
  productId: string;
  variantId?: string;
  itemKind: 'simple' | 'combo' | 'pizza';
  sourceKind: 'manual_rule' | 'co_purchase';
  ruleId?: string | null;
  placement: 'product_detail' | 'post_add' | 'cart';
  acceptEventKey: string;
}

export function getCheckoutConversionContext(
  tenantSlug: string,
  storeSlug: string,
  acceptedItems?: CheckoutAcceptedItemInput[],
): { sessionHash?: string; attributionToken?: string; acceptedItems?: CheckoutAcceptedItemInput[] } | undefined {
  try {
    const sessionHash = getOrTouchSessionHash(tenantSlug, storeSlug);
    const attributionToken = getActiveAttributionToken(tenantSlug, storeSlug, false);
    if (!sessionHash && !attributionToken) return undefined;
    return {
      ...(sessionHash ? { sessionHash } : {}),
      ...(attributionToken ? { attributionToken } : {}),
      acceptedItems: attributionToken ? (acceptedItems ?? []).slice(0, 30) : [],
    };
  } catch {
    return undefined;
  }
}

export async function flushConversionTelemetry(): Promise<void> {
  const byBase = new Map<string, PendingPayload['event'][]>();
  const batch = pendingQueue.splice(0, pendingQueue.length);
  for (const entry of batch) {
    const list = byBase.get(entry.apiBasePath) ?? [];
    list.push(entry.event);
    byBase.set(entry.apiBasePath, list);
  }
  for (const [basePath, events] of byBase) {
    for (let i = 0; i < events.length; i += MAX_BATCH) {
      const slice = events.slice(i, i + MAX_BATCH);
      const request = (async () => {
        try {
          const response = await fetch(`${basePath}/conversion/events`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ events: slice }),
            keepalive: true,
          });
          if (!response.ok) throw new Error('Conversion telemetry request failed');
        } catch {
          // Telemetria fail-safe: nunca propaga erro nem bloqueia fluxo de compra
        }
      })();
      inFlight.add(request);
      void request.finally(() => inFlight.delete(request));
    }
  }
  if (inFlight.size) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.all(Array.from(inFlight)),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, CHECKOUT_FLUSH_TIMEOUT_MS); }),
    ]);
    if (timer) clearTimeout(timer);
  }
}

export function trackConversionEvent(
  apiBasePath: string,
  tenantSlug: string,
  storeSlug: string,
  event: QueuedConversionEvent,
): void {
  try {
    const sessionHash = getOrTouchSessionHash(tenantSlug, storeSlug);
    if (!sessionHash) return;
    const dedupeKey = `${tenantSlug}:${storeSlug}:${sessionHash}:${event.eventKey}`;
    if (sentKeys.has(dedupeKey)) return;
    if (sentKeys.size >= MAX_DEDUPE_CACHE) sentKeys.clear();
    sentKeys.add(dedupeKey);

    const needsAttrToken =
      event.eventType === 'recommendation_impression' ||
      event.eventType === 'recommendation_click' ||
      event.eventType === 'recommendation_config_start' ||
      event.eventType === 'recommendation_accept' ||
      event.eventType === 'checkout_start';
    const attributionToken = getActiveAttributionToken(
      tenantSlug,
      storeSlug,
      event.eventType === 'recommendation_accept',
    );
    if (event.eventType === 'recommendation_accept' && !attributionToken) return;

    pendingQueue.push({
      apiBasePath,
      event: {
        ...event,
        sessionHash,
        ...(needsAttrToken && attributionToken ? { attributionToken } : {}),
      },
    });

    if (pendingQueue.length >= MAX_BATCH || event.eventType === 'recommendation_accept') {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      void flushConversionTelemetry();
      return;
    }

    if (!flushTimer) {
      flushTimer = setTimeout(() => {
        flushTimer = null;
        void flushConversionTelemetry();
      }, FLUSH_DEBOUNCE_MS);
    }
  } catch {
    // Nunca propaga falhas
  }
}

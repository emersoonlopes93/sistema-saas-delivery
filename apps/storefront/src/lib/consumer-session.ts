'use client';

export interface ConsumerProfile {
  id: string;
  fullName: string | null;
  email: string | null;
  phone: string | null;
  phoneVerified: boolean;
  emailVerified: boolean;
  marketingOptIn: boolean;
  whatsappOptIn: boolean;
  pushOptIn: boolean;
  privacyAcceptedAt: string | null;
  createdAt: string;
}

/**
 * Representação em memória apenas da identidade do consumidor autenticado.
 * Tokens de acesso e refresh residem exclusivamente em cookies HttpOnly no BFF same-origin.
 */
export interface ConsumerSession {
  authenticated: true;
  consumer: ConsumerProfile;
}

let inMemorySession: ConsumerSession | null = null;
let inMemoryCsrfToken = '';
let sessionEpoch = 0;
let hydrateInFlight: Promise<ConsumerSession | null> | null = null;
let authMutationInFlight = 0;
const activeAbortControllers = new Set<AbortController>();

const BROADCAST_CHANNEL_NAME = 'pedehub_consumer_sync_v1';

function abortInFlightSessionRequests(): void {
  for (const ctrl of activeAbortControllers) {
    try {
      ctrl.abort();
    } catch {
      // Ignore abort errors
    }
  }
  activeAbortControllers.clear();
  hydrateInFlight = null;
}

function readCsrfFromCookie(): string {
  if (typeof document === 'undefined') return '';
  const match = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('pedehub_consumer_csrf='));
  return match ? decodeURIComponent(match.slice('pedehub_consumer_csrf='.length)) : '';
}

function getCsrfToken(): string {
  return readCsrfFromCookie() || inMemoryCsrfToken;
}

function broadcastSessionSync(reason: 'login' | 'logout' | 'updated'): void {
  if (typeof window === 'undefined') return;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      ch.postMessage({ reason, at: Date.now() });
      ch.close();
    }
  } catch {
    // Ignore BroadcastChannel restriction
  }
}

export function subscribeConsumerCrossTabSync(onSyncNeeded: () => void): () => void {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') {
    return () => {};
  }
  try {
    const ch = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
    ch.onmessage = () => {
      sessionEpoch += 1;
      abortInFlightSessionRequests();
      onSyncNeeded();
    };
    return () => ch.close();
  } catch {
    return () => {};
  }
}

export function resolveApiBase(): string {
  return (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api').replace(/\/$/, '');
}

export function loadConsumerSession(): ConsumerSession | null {
  return inMemorySession;
}

export function saveConsumerSession(
  session: ConsumerSession | null,
  options?: { bumpEpoch?: boolean; broadcast?: boolean; csrfToken?: string },
): void {
  if (options?.csrfToken) {
    inMemoryCsrfToken = options.csrfToken;
  }
  const changed = inMemorySession?.consumer?.id !== session?.consumer?.id || Boolean(inMemorySession) !== Boolean(session);
  inMemorySession = session;
  if (options?.bumpEpoch ?? changed) {
    sessionEpoch += 1;
    abortInFlightSessionRequests();
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pedehub:consumer-session-changed'));
  }
  if (options?.broadcast) {
    broadcastSessionSync(session ? 'login' : 'logout');
  }
}

export async function hydrateConsumerSession(): Promise<ConsumerSession | null> {
  if (authMutationInFlight > 0) return inMemorySession;
  if (hydrateInFlight) return hydrateInFlight;
  const startEpoch = sessionEpoch;
  const expectedCid = inMemorySession?.consumer?.id;
  const ctrl = new AbortController();
  activeAbortControllers.add(ctrl);
  hydrateInFlight = (async () => {
    try {
      const res = await fetch('/api/consumer/session', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: expectedCid ? { 'x-consumer-id': expectedCid } : undefined,
        signal: ctrl.signal,
      });
      if (res.status === 409 || sessionEpoch !== startEpoch) {
        return inMemorySession;
      }
      const data = await res.json().catch(() => null);
      if (data?.csrfToken) {
        inMemoryCsrfToken = String(data.csrfToken);
      }
      if (sessionEpoch !== startEpoch) {
        return inMemorySession;
      }
      if (res.ok && data?.authenticated && data?.consumer?.id) {
        const next: ConsumerSession = { authenticated: true, consumer: data.consumer };
        saveConsumerSession(next, { bumpEpoch: false, csrfToken: data.csrfToken });
        return next;
      }
      saveConsumerSession(null, { bumpEpoch: false });
      return null;
    } catch {
      return inMemorySession;
    } finally {
      activeAbortControllers.delete(ctrl);
      hydrateInFlight = null;
    }
  })();
  return hydrateInFlight;
}

async function ensureCsrfTokenReady(): Promise<string> {
  const existing = getCsrfToken();
  if (existing) return existing;
  await hydrateConsumerSession();
  return getCsrfToken();
}

export function formatBrazilianPhoneMask(raw: string): string {
  const digits = raw.replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '').slice(0, 11);
  if (digits.length <= 2) return digits;
  if (digits.length <= 7) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
}

export async function consumerPhoneAuthAvailable(tenantSlug?: string, storeSlug?: string): Promise<boolean> {
  try {
    const qs = new URLSearchParams();
    if (tenantSlug) qs.set('tenantSlug', tenantSlug);
    if (storeSlug) qs.set('storeSlug', storeSlug);
    const res = await fetch(`/api/consumer/auth/phone/status${qs.toString() ? `?${qs.toString()}` : ''}`, {
      method: 'GET',
      cache: 'no-store',
    });
    const data = await res.json().catch(() => null);
    return Boolean(res.ok && data?.phoneAuthAvailable);
  } catch {
    return false;
  }
}

export async function consumerBffAuth<T = any>(
  endpoint:
    | 'login'
    | 'register'
    | 'forgot-password'
    | 'confirm'
    | 'update-password'
    | 'logout'
    | 'phone/send-otp'
    | 'phone/verify-otp'
    | 'phone/link/send-otp'
    | 'phone/link/verify-otp',
  body?: Record<string, unknown>,
): Promise<T> {
  const csrf = await ensureCsrfTokenReady();
  const isSessionMutating =
    endpoint === 'login' ||
    endpoint === 'confirm' ||
    endpoint === 'update-password' ||
    endpoint === 'logout' ||
    endpoint === 'phone/verify-otp' ||
    endpoint === 'phone/link/verify-otp';
  if (isSessionMutating) {
    abortInFlightSessionRequests();
    authMutationInFlight += 1;
  }
  const startEpoch = sessionEpoch;

  const ctrl = new AbortController();
  activeAbortControllers.add(ctrl);
  try {
    const res = await fetch(`/api/consumer/auth/${endpoint}`, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(csrf ? { 'x-consumer-csrf': csrf } : {}),
        ...((endpoint === 'update-password' ||
          endpoint === 'phone/link/send-otp' ||
          endpoint === 'phone/link/verify-otp') &&
        inMemorySession?.consumer?.id
          ? { 'x-consumer-id': inMemorySession.consumer.id }
          : {}),
      },
      body: JSON.stringify(body ?? {}),
    });

    const data = await res.json().catch(() => null);
    if (!res.ok) {
      if (endpoint === 'logout' && data?.localCleared) {
        saveConsumerSession(null, { bumpEpoch: true, broadcast: true });
      }
      const message = data?.message || 'Não foi possível concluir a autenticação.';
      throw new Error(Array.isArray(message) ? message.join(', ') : message);
    }

    if (data?.csrfToken) {
      inMemoryCsrfToken = String(data.csrfToken);
    }

    if (endpoint === 'logout') {
      saveConsumerSession(null, { bumpEpoch: true, broadcast: true });
      return data as T;
    }

    if (endpoint === 'update-password' && data?.reauthRequired) {
      saveConsumerSession(null, { bumpEpoch: true, broadcast: true });
      return data as T;
    }

    if (startEpoch === sessionEpoch && data?.authenticated && data?.consumer?.id) {
      saveConsumerSession(
        { authenticated: true, consumer: data.consumer },
        { bumpEpoch: true, broadcast: true, csrfToken: data.csrfToken },
      );
    }

    return data as T;
  } finally {
    if (isSessionMutating) {
      authMutationInFlight = Math.max(0, authMutationInFlight - 1);
    }
    activeAbortControllers.delete(ctrl);
  }
}

export async function consumerApiFetch<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  if (!inMemorySession?.consumer?.id) {
    throw new Error('Faça login para continuar.');
  }

  const startEpoch = sessionEpoch;
  const startConsumerId = inMemorySession.consumer.id;
  const normalizedPath = path.startsWith('/customer-portal')
    ? path.slice('/customer-portal'.length)
    : path.startsWith('/')
      ? path
      : `/${path}`;

  const method = (init?.method || 'GET').toUpperCase();
  const csrf = method !== 'GET' && method !== 'HEAD' ? await ensureCsrfTokenReady() : getCsrfToken();
  const ctrl = new AbortController();
  activeAbortControllers.add(ctrl);

  try {
    const res = await fetch(`/api/consumer/portal${normalizedPath}`, {
      ...init,
      credentials: 'same-origin',
      cache: 'no-store',
      signal: ctrl.signal,
      headers: {
        ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...init?.headers,
        'x-consumer-id': startConsumerId,
        ...(csrf ? { 'x-consumer-csrf': csrf } : {}),
      },
    });

    const data = await res.json().catch(() => null);

    // Fencing contra resposta tardia após logout ou troca de conta
    if (startEpoch !== sessionEpoch || inMemorySession?.consumer?.id !== startConsumerId) {
      throw new Error('Sessão alterada durante a solicitação.');
    }

    if (res.status === 409) {
      if (authMutationInFlight > 0) {
        throw new Error('Sessão alterada durante a solicitação.');
      }
      void hydrateConsumerSession();
      throw new Error(data?.message || 'Sessão alterada em outra guia ou janela.');
    }

    if (res.status === 401) {
      saveConsumerSession(null, { bumpEpoch: true, broadcast: true });
    }

    if (normalizedPath === '/me/deactivate' && res.ok) {
      saveConsumerSession(null, { bumpEpoch: true, broadcast: true });
    }

    if (!res.ok) {
      const message = data?.message || 'Não foi possível concluir a solicitação.';
      const err = new Error(Array.isArray(message) ? message.join(', ') : message) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    return data as T;
  } finally {
    activeAbortControllers.delete(ctrl);
  }
}

export async function logoutConsumerSession(scope: 'local' | 'global' = 'local'): Promise<void> {
  try {
    await consumerBffAuth('logout', { scope });
  } catch {
    saveConsumerSession(null, { bumpEpoch: true, broadcast: true });
  }
}

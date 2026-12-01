'use client';

export interface ConsumerProfile {
  id: string;
  fullName: string;
  email: string;
  phone: string | null;
  phoneVerified: boolean;
  emailVerified: boolean;
  marketingOptIn: boolean;
  whatsappOptIn: boolean;
  pushOptIn: boolean;
  privacyAcceptedAt: string | null;
  createdAt: string;
}

export interface ConsumerSession {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number | null;
  consumer: ConsumerProfile;
}

const STORAGE_KEY = 'pedehub_consumer_session_v1';

export function resolveApiBase(): string {
  return (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api').replace(/\/$/, '');
}

export function loadConsumerSession(): ConsumerSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ConsumerSession;
    if (!parsed?.accessToken || !parsed?.consumer?.id) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveConsumerSession(session: ConsumerSession | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!session) {
      window.localStorage.removeItem(STORAGE_KEY);
    } else {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    }
    window.dispatchEvent(new CustomEvent('pedehub:consumer-session-changed'));
  } catch {
    // Ignore storage quota issues
  }
}

async function tryRefreshSession(current: ConsumerSession): Promise<ConsumerSession | null> {
  if (!current.refreshToken) return null;
  try {
    const res = await fetch(`${resolveApiBase()}/public/customer-auth/refresh`, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken: current.refreshToken }),
    });
    if (!res.ok) {
      saveConsumerSession(null);
      return null;
    }
    const next = (await res.json()) as ConsumerSession;
    if (!next?.accessToken || !next?.consumer?.id) {
      saveConsumerSession(null);
      return null;
    }
    saveConsumerSession(next);
    return next;
  } catch {
    return null;
  }
}

export async function consumerApiFetch<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  let session = loadConsumerSession();
  if (!session?.accessToken) {
    throw new Error('Faça login para continuar.');
  }

  const exec = (token: string) =>
    fetch(`${resolveApiBase()}${path.startsWith('/') ? path : `/${path}`}`, {
      ...init,
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        ...init?.headers,
        Authorization: `Bearer ${token}`,
      },
    });

  let res = await exec(session.accessToken);
  if (res.status === 401 && session.refreshToken) {
    const refreshed = await tryRefreshSession(session);
    if (refreshed) {
      session = refreshed;
      res = await exec(refreshed.accessToken);
    }
  }

  if (res.status === 401) {
    saveConsumerSession(null);
  }

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const message = data?.message || 'Não foi possível concluir a solicitação.';
    throw new Error(Array.isArray(message) ? message.join(', ') : message);
  }
  return data as T;
}

export async function logoutConsumerSession(): Promise<void> {
  const session = loadConsumerSession();
  if (session?.accessToken) {
    try {
      await fetch(`${resolveApiBase()}/public/customer-auth/logout`, {
        method: 'POST',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.accessToken}`,
        },
      });
    } catch {
      // Best-effort remote logout
    }
  }
  saveConsumerSession(null);
}

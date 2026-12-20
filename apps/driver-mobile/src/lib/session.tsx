import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { App as CapApp } from '@capacitor/app';
import { apiFetch, getSupabase, isConfigured } from './client';
import { getDriverLocationPlugin, isNativeAndroid, nativeSecureGet, nativeSecureSet } from './native';
import { registerDriverPush, revokeDriverPush } from './push';

export interface DriverMembership {
  tenantId: string;
  tenantName: string;
  tenantStatus: string;
  role: string;
  stores: Array<{ storeId: string; storeName: string }>;
}

export interface DriverScope {
  tenantId: string;
  tenantName: string;
  storeId: string;
  storeName: string;
}

interface SessionCtxValue {
  session: Session | null;
  memberships: DriverMembership[];
  scope: DriverScope | null;
  loading: boolean;
  error: string;
  login: (email: string, password: string) => Promise<void>;
  selectScope: (m: DriverMembership, storeId: string) => Promise<void>;
  clearScope: () => Promise<void>;
  logout: () => Promise<void>;
  revalidate: () => Promise<void>;
  setActiveShiftRef: (ref: { sessionId: string; generation: number } | null) => void;
}

const SessionContext = createContext<SessionCtxValue | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [memberships, setMemberships] = useState<DriverMembership[]>([]);
  const [scope, setScope] = useState<DriverScope | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const scopeRef = useRef<DriverScope | null>(null);
  scopeRef.current = scope;
  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;
  const shiftRef = useRef<{ sessionId: string; generation: number } | null>(null);

  const setActiveShiftRef = useCallback((ref: { sessionId: string; generation: number } | null) => {
    shiftRef.current = ref;
  }, []);

  const stopNativeGps = useCallback(async () => {
    await getDriverLocationPlugin()?.stopTracking().catch(() => undefined);
  }, []);

  const endBackendShiftBestEffort = useCallback(
    async (reason: 'logout' | 'context_switch', token?: string, activeScope?: DriverScope | null) => {
      const shift = shiftRef.current;
      if (!shift || !token || !activeScope) return;
      shiftRef.current = null;
      await apiFetch('/driver-app/session/state', {
        method: 'POST',
        token,
        tenantId: activeScope.tenantId,
        storeId: activeScope.storeId,
        body: JSON.stringify({
          sessionId: shift.sessionId,
          generation: shift.generation,
          next: 'ended',
          reason,
        }),
      }).catch(() => undefined);
    },
    [],
  );

  const loadDriverMemberships = useCallback(async (accessToken: string): Promise<DriverMembership[]> => {
    const rows = await apiFetch<DriverMembership[]>('/onboarding/user-tenants', {
      token: accessToken,
    });
    return (rows || []).filter(
      (m) => m.tenantStatus === 'active' && m.role === 'driver' && m.stores.length > 0,
    );
  }, []);

  const logout = useCallback(async () => {
    const token = sessionRef.current?.access_token;
    const activeScope = scopeRef.current;
    await stopNativeGps();
    await endBackendShiftBestEffort('logout', token, activeScope);
    await revokeDriverPush(token);
    setScope(null);
    setMemberships([]);
    setSession(null);
    if (isConfigured) {
      await getSupabase().auth.signOut({ scope: 'local' }).catch(() => undefined);
    }
  }, [stopNativeGps, endBackendShiftBestEffort]);

const LAST_SCOPE_KEY = 'driver_last_scope_v1';

async function loadSavedScope(userId: string): Promise<{ tenantId: string; storeId: string } | null> {
  try {
    const raw = isNativeAndroid()
      ? await nativeSecureGet(LAST_SCOPE_KEY)
      : typeof localStorage !== 'undefined'
        ? localStorage.getItem(LAST_SCOPE_KEY)
        : null;
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { userId?: string; tenantId?: string; storeId?: string };
    if (parsed.userId !== userId || !parsed.tenantId || !parsed.storeId) return null;
    return { tenantId: parsed.tenantId, storeId: parsed.storeId };
  } catch {
    return null;
  }
}

async function persistSavedScope(userId: string, tenantId: string, storeId: string): Promise<void> {
  const payload = JSON.stringify({ userId, tenantId, storeId });
  try {
    if (isNativeAndroid()) {
      await nativeSecureSet(LAST_SCOPE_KEY, payload);
    } else if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LAST_SCOPE_KEY, payload);
    }
  } catch {
    /* noop */
  }
}

function pickAutoScope(
  allowed: DriverMembership[],
  saved: { tenantId: string; storeId: string } | null,
): { membership: DriverMembership; storeId: string } | null {
  if (saved) {
    const found = allowed.find(
      (m) => m.tenantId === saved.tenantId && m.stores.some((st) => st.storeId === saved.storeId),
    );
    if (found) return { membership: found, storeId: saved.storeId };
  }
  const first = allowed.find((m) => m.stores.length > 0);
  if (!first || !first.stores[0]) return null;
  return { membership: first, storeId: first.stores[0].storeId };
}

  const selectScope = useCallback(async (m: DriverMembership, storeId: string, tokenOverride?: string, userIdOverride?: string) => {
    const token = tokenOverride ?? sessionRef.current?.access_token;
    const userId = userIdOverride ?? sessionRef.current?.user?.id;
    const store = m.stores.find((s) => s.storeId === storeId);
    if (!token || !store) return;

    setError('');
    if (scopeRef.current && (scopeRef.current.tenantId !== m.tenantId || scopeRef.current.storeId !== storeId)) {
      await stopNativeGps();
      await endBackendShiftBestEffort('context_switch', token, scopeRef.current);
      await revokeDriverPush(token);
    }

    // Valida autorização real na API antes de fixar o contexto
    await apiFetch('/driver-app/state', {
      token,
      tenantId: m.tenantId,
      storeId,
    });

    setScope({
      tenantId: m.tenantId,
      tenantName: m.tenantName,
      storeId,
      storeName: store.storeName,
    });
    if (userId) {
      void persistSavedScope(userId, m.tenantId, storeId);
    }

    void registerDriverPush({ token, tenantId: m.tenantId, storeId });
  }, [stopNativeGps, endBackendShiftBestEffort]);

  const revalidate = useCallback(async () => {
    if (!isConfigured) {
      setLoading(false);
      return;
    }
    try {
      const { data } = await getSupabase().auth.getSession();
      const s = data.session;
      setSession(s);
      if (!s) {
        await stopNativeGps();
        setScope(null);
        setMemberships([]);
        return;
      }
      const allowed = await loadDriverMemberships(s.access_token);
      setMemberships(allowed);
      const cur = scopeRef.current;
      if (cur) {
        const stillValid = allowed.some(
          (m) => m.tenantId === cur.tenantId && m.stores.some((st) => st.storeId === cur.storeId),
        );
        if (!stillValid) {
          await stopNativeGps();
          await revokeDriverPush(s.access_token);
          setScope(null);
          const fallback = pickAutoScope(allowed, null);
          if (fallback) {
            await selectScope(fallback.membership, fallback.storeId, s.access_token, s.user.id);
          } else {
            setError('Seu vínculo com a unidade foi alterado ou revogado.');
          }
        }
      } else if (allowed.length > 0) {
        const saved = await loadSavedScope(s.user.id);
        const auto = pickAutoScope(allowed, saved);
        if (auto) {
          await selectScope(auto.membership, auto.storeId, s.access_token, s.user.id);
        }
      }
    } catch (err: any) {
      if (err?.status === 401 || err?.status === 403) {
        await logout();
        setError('Sessão expirada ou acesso revogado. Entre novamente.');
      }
    } finally {
      setLoading(false);
    }
  }, [loadDriverMemberships, logout, selectScope, stopNativeGps]);

  useEffect(() => {
    void revalidate();
    if (!isConfigured) return;
    const { data: sub } = getSupabase().auth.onAuthStateChange((_ev, s) => {
      setSession(s);
      if (!s) {
        void stopNativeGps();
        setScope(null);
        setMemberships([]);
      }
    });
    let appSub: { remove: () => Promise<void> } | null = null;
    if (isNativeAndroid()) {
      void CapApp.addListener('appStateChange', ({ isActive }) => {
        if (isActive) void revalidate();
      }).then((h) => {
        appSub = h;
      });
    }
    return () => {
      sub.subscription.unsubscribe();
      void appSub?.remove();
    };
  }, [revalidate, stopNativeGps]);

  const login = async (email: string, password: string) => {
    setError('');
    if (!isConfigured) {
      throw new Error('Aplicativo não configurado neste ambiente.');
    }
    const { data, error: authErr } = await getSupabase().auth.signInWithPassword({ email, password });
    if (authErr || !data.session) {
      throw new Error('E-mail ou senha inválidos.');
    }
    const allowed = await loadDriverMemberships(data.session.access_token);
    if (allowed.length === 0) {
      await getSupabase().auth.signOut({ scope: 'local' }).catch(() => undefined);
      throw new Error('Esta conta não possui vínculo ativo de entregador (driver).');
    }
    setSession(data.session);
    setMemberships(allowed);
    const saved = await loadSavedScope(data.session.user.id);
    const auto = pickAutoScope(allowed, saved);
    if (auto) {
      await selectScope(auto.membership, auto.storeId, data.session.access_token, data.session.user.id);
    }
  };

  const clearScope = async () => {
    await stopNativeGps();
    await endBackendShiftBestEffort('context_switch', sessionRef.current?.access_token, scopeRef.current);
    await revokeDriverPush(sessionRef.current?.access_token);
    setScope(null);
  };

  return (
    <SessionContext.Provider
      value={{
        session,
        memberships,
        scope,
        loading,
        error,
        login,
        selectScope,
        clearScope,
        logout,
        revalidate,
        setActiveShiftRef,
      }}
    >
      {children}
    </SessionContext.Provider>
  );
}

export function useDriverSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useDriverSession fora do SessionProvider');
  return ctx;
}

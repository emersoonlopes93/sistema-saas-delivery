import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Session } from "@supabase/supabase-js";
import { App as CapacitorApp } from "@capacitor/app";
import { SplashScreen } from "@capacitor/splash-screen";
import { focusManager } from "@tanstack/react-query";
import {
  classifyAuthError,
  RecoveryLinks,
  sessionIdentity,
} from "./runtime";
import { hasPermission, Permissions } from "@saas/permissions";
import {
  api,
  auth,
  authActions,
  clearLocalSession,
  ensureFreshSession,
  revokeLoggedOutSession,
  configured,
  epoch,
  queries,
  setScope,
  type Scope,
} from "./client";
import { Capacitor } from "@capacitor/core";
import {
  BluetoothPrintNative,
  browserTest,
  permitSessionWrites,
  sessionWritesPermitted,
  secureStorage,
} from "./native";
import {
  disableLocalPush,
  revokePush,
  getDevicePreferences,
  recoverPendingRevocations,
  reconcilePush,
} from "./push";
export interface Membership {
  tenantId: string;
  tenantName: string;
  tenantStatus: string;
  role: Scope["role"];
  stores: { storeId: string; storeName: string }[];
}
interface SessionState {
  session: Session | null;
  loading: boolean;
  scope?: Scope;
  memberships: Membership[];
  error: string;
  select: (m: Membership, storeId: string) => Promise<void>;
  logout: () => Promise<void>;
  reload: () => Promise<void>;
  chooseContext: () => Promise<void>;
}
const Context = createContext<SessionState | null>(null);
const links = new RecoveryLinks();
export function useSession() {
  const ctx = useContext(Context);
  if (!ctx) throw new Error("Sessão indisponível");
  return ctx;
}
export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, saveSession] = useState<Session | null>(null),
    [loading, setLoading] = useState(true),
    [scope, saveScope] = useState<Scope>(),
    [memberships, setMemberships] = useState<Membership[]>([]),
    [error, setError] = useState("");
  const current = useRef<{ session: Session | null; scope?: Scope }>({
    session: null,
  });
  const reload = async () => {
    const captured = epoch.generation;
    const rows = await api<Membership[]>("/onboarding/user-tenants", {
      unscoped: true,
    });
    epoch.assert(captured);
    const allowed = rows.filter(
      (m) => m.tenantStatus === "active" && m.role !== "super_admin",
    );
    setMemberships(allowed);
    return allowed;
  };
  const invalidateNativePrinting = async () => {
    if (!browserTest && Capacitor.isNativePlatform()) {
      await BluetoothPrintNative.invalidateContext();
    }
  };
  const logout = async () => {
    const owner = current.current.session?.user.id;
    let previousAccessToken = current.current.session?.access_token;
    // Invalidate synchronously, before the first await. Login, refresh and SDK cleanup share one queue.
    permitSessionWrites(false);
    const printInvalidated = invalidateNativePrinting().then(
      () => ({ error: null as unknown }),
      (error) => ({ error }),
    );
    setScope();
    current.current = { session: null };
    saveSession(null);
    saveScope(undefined);
    setMemberships([]);
    setLoading(true);
    window.location.hash = "/";
    const disabled = disableLocalPush();
    const erased = Promise.all([
      secureStorage.removeItem("pedehub-mobile-auth"),
      secureStorage.removeItem("pedehub-mobile-auth-code-verifier"),
    ]).then(
      () => ({ error: null as unknown }),
      (error) => ({ error }),
    );
    // Isolated request: late completion cannot sign out or clear a later login.
    // Only the old access token is kept in memory for at most this bounded attempt.
    void revokeLoggedOutSession(previousAccessToken);
    previousAccessToken = undefined;
    const cleanup = authActions.run(async () => {
      let disableError: unknown;
      try {
        await disabled;
      } catch (e) {
        disableError = e;
      }
      const erasedResult = await erased;
      if (erasedResult.error) throw erasedResult.error;
      const printResult = await printInvalidated;
      if (printResult.error) throw printResult.error;
      await clearLocalSession();
      if (disableError) throw disableError;
    });
    void revokePush(true, owner).catch(() => undefined);
    try {
      await cleanup;
      setLoading(false);
    } catch {
      setError(
        "Armazenamento seguro indisponível. Feche e reabra o aplicativo antes de entrar.",
      ); /* fail closed: no new login */
    }
  };
  const select = async (m: Membership, storeId: string) => {
    const user = current.current.session?.user.id;
    if (!user || !m.stores.some((s) => s.storeId === storeId)) return;
    setError("");
    const starting = epoch.generation;
    const old = current.current.scope;
    const raw = await secureStorage.getItem("last-context");
    epoch.assert(starting);
    const saved = raw ? JSON.parse(raw) : null;
    const same = old
      ? old.tenantId === m.tenantId && old.storeId === storeId
      : saved?.userId === user &&
        saved.tenantId === m.tenantId &&
        saved.storeId === storeId;
    if (!same) {
      await invalidateNativePrinting();
      setScope();
      saveScope(undefined);
      current.current.scope = undefined;
      const changing = epoch.generation;
      await disableLocalPush();
      await revokePush(false, user);
      epoch.assert(changing);
    }
    const next: Scope = {
      tenantId: m.tenantId,
      tenantName: m.tenantName,
      storeId,
      storeName: m.stores.find((s) => s.storeId === storeId)!.storeName,
      role: m.role,
    };
    if (!same || !old) setScope(next);
    const captured = epoch.generation;
    try {
      await api(
        hasPermission(m.role, Permissions.STORE_VIEW)
          ? `/stores/${storeId}`
          : "/orders?limit=1&active=true",
      );
      epoch.assert(captured);
      await secureStorage.setItem(
        "last-context",
        JSON.stringify({ userId: user, tenantId: m.tenantId, storeId }),
      );
      epoch.assert(captured);
      current.current.scope = next;
      saveScope(next);
      void reconcilePush(next).catch(() => undefined);
    } catch (e) {
      if (captured !== epoch.generation) return;
      setScope();
      saveScope(undefined);
      current.current.scope = undefined;
      setError(e instanceof Error ? e.message : "Contexto inválido");
    }
  };
  const handlers = useRef({ logout, select, reload });
  handlers.current = { logout, select, reload };
  useEffect(() => {
    if (!browserTest) {
      void SplashScreen.hide().catch(() => undefined);
    }
    let active = true;
    const accept = (next: Session | null) => {
      if (!active || (next && !sessionWritesPermitted())) return;
      const previous = current.current.session;
      if (previous && !next) {
        void handlers.current.logout();
        return;
      }
      if (
        previous &&
        next &&
        sessionIdentity(previous) !== sessionIdentity(next)
      ) {
        void invalidateNativePrinting().catch(() => undefined);
        setScope();
        saveScope(undefined);
        current.current.scope = undefined;
        setMemberships([]);
        void disableLocalPush().catch(() => undefined);
        void revokePush(false, previous.user.id).catch(() => undefined);
      }
      current.current.session = next;
      saveSession(next);
    };
    const sub = auth.auth.onAuthStateChange((event, next) => {
      if (event === "SIGNED_OUT") {
        accept(null);
        return;
      }
      accept(next);
    });
    const validateStoredSession = async (refreshIfNeeded = false) => {
      if (!configured)
        throw new Error(
          "Configure a chave pública Supabase para conectar este aplicativo.",
        );
      const result = await ensureFreshSession(refreshIfNeeded);
      if (result.kind === "invalid_session") {
        if (active) invalid();
        return;
      }
      if (!result.session) return;
      if (result.kind === "transient") {
        // Keep stored session alive during offline/network hiccups; never force destructive logout.
        accept(result.session);
        if (active) setError("");
        return;
      }
      // Accept fresh session immediately, then confirm it has not been revoked on the server.
      accept(result.session);
      if (!navigator.onLine) return;
      const captured = epoch.generation;
      const { error: userError } = await authActions.run(() =>
        auth.auth.getUser(result.session!.access_token),
      );
      if (!active || captured !== epoch.generation) return;
      if (userError) {
        const kind = classifyAuthError(userError);
        if (kind === "invalid_session") {
          const retried = await ensureFreshSession(true);
          if (!active || captured !== epoch.generation) return;
          if (retried.kind === "invalid_session") invalid();
          else if (retried.session) accept(retried.session);
        }
        // Transient errors keep the session safely intact.
      }
    };
    void validateStoredSession(false)
      .catch((e) => {
        if (active && classifyAuthError(e) !== "transient") setError(e.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    const invalid = () => {
      setError("Sua sessão está inválida ou expirou. Entre novamente.");
      void handlers.current.logout();
    };
    const onOnline = () => {
      if (!active || !current.current.session) return;
      void validateStoredSession(false)
        .then(() => {
          if (active && current.current.session) {
            void queries.invalidateQueries();
            void recoverPendingRevocations().catch(() => undefined);
          }
        })
        .catch(() => undefined);
    };
    const contextInvalid = () => {
      const owner = current.current.session?.user.id;
      void invalidateNativePrinting().catch(() => undefined);
      setScope();
      saveScope(undefined);
      current.current.scope = undefined;
      void disableLocalPush();
      void revokePush(false, owner);
      void secureStorage.removeItem("last-context");
      setError(
        "O acesso a esta unidade foi revogado. Selecione um contexto autorizado.",
      );
      void handlers.current.reload().catch(() => undefined);
    };
    const recover = (url: string) =>
      void links
        .consume(url, async (code) => {
          const captured = epoch.generation;
          await authActions.run(async () => {
            epoch.assert(captured);
            await invalidateNativePrinting();
            permitSessionWrites(true);
            const { error } = await auth.auth.exchangeCodeForSession(code);
            epoch.assert(captured);
            if (error) throw error;
            window.location.hash = "/recover";
          });
        })
        .catch(() => {
          if (active) setError("Link expirado ou iniciado em outro aparelho.");
        });
    window.addEventListener("session-invalid", invalid);
    window.addEventListener("context-invalid", contextInvalid);
    window.addEventListener("online", onOnline);
    const foreground = browserTest
      ? null
      : CapacitorApp.addListener("appStateChange", ({ isActive }) => {
          focusManager.setFocused(isActive);
          if (!isActive) {
            void queries.cancelQueries();
            return;
          }
          if (!current.current.session) return;
          void validateStoredSession(false)
            .then(() => {
              if (active && current.current.session) {
                void queries.invalidateQueries();
              }
            })
            .catch(() => undefined);
          void recoverPendingRevocations().catch(() => undefined);
        });
    const callback = browserTest
      ? null
      : CapacitorApp.addListener("appUrlOpen", ({ url }) => recover(url));
    if (!browserTest)
      void CapacitorApp.getLaunchUrl().then((value) => {
        if (active && value) recover(value.url);
      });
    void recoverPendingRevocations().catch(() => undefined);
    return () => {
      active = false;
      sub.data.subscription.unsubscribe();
      window.removeEventListener("session-invalid", invalid);
      window.removeEventListener("context-invalid", contextInvalid);
      window.removeEventListener("online", onOnline);
      void foreground?.then((l) => l.remove());
      void callback?.then((l) => l.remove());
    };
  }, []);
  useEffect(() => {
    if (!session) return;
    const captured = epoch.generation;
    const user = session.user.id;
    let active = true;
    void (async () => {
      await getDevicePreferences(user);
      epoch.assert(captured);
      const rows = await handlers.current.reload();
      epoch.assert(captured);
      const raw = await secureStorage.getItem("last-context");
      epoch.assert(captured);
      if (!active || current.current.scope) return;
      if (raw) {
        try {
          const saved = JSON.parse(raw);
          const m = rows.find(
            (item) =>
              item.tenantId === saved.tenantId &&
              item.stores.some((s) => s.storeId === saved.storeId),
          );
          if (saved.userId === user && m) {
            await handlers.current.select(m, saved.storeId);
            return;
          }
        } catch {
          // fallback para auto-seleção da primeira unidade ativa
        }
      }
      const firstActive = rows.find((item) => item.stores.length > 0);
      if (firstActive && firstActive.stores[0]) {
        await handlers.current.select(firstActive, firstActive.stores[0].storeId);
      }
    })().catch((e) => {
      if (active && captured === epoch.generation) setError(e.message);
    });
    return () => {
      active = false;
    };
  }, [sessionIdentity(session)]);
  const chooseContext = async () => {
    saveScope(
      undefined,
    ); /* Keep validated current scope until actual choice, so same-context selection preserves binding. */
  };
  return (
    <Context.Provider
      value={{
        session,
        loading,
        scope,
        memberships,
        error,
        select,
        logout,
        reload: async () => {
          await reload();
        },
        chooseContext,
      }}
    >
      {children}
    </Context.Provider>
  );
}

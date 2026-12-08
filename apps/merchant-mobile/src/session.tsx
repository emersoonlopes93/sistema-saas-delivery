import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import type { Session } from "@supabase/supabase-js";
import { App as CapacitorApp } from "@capacitor/app";
import { SplashScreen } from "@capacitor/splash-screen";
import { focusManager } from "@tanstack/react-query";
import { isInvalidSessionError } from './runtime';
import { hasPermission, Permissions } from '@saas/permissions';
import {
  api,
  auth,
  clearLocalSession,
  configured,
  epoch,
  queries,
  setScope,
  type Scope,
} from "./client";
import {
  browserTest,
  Native,
  permitSessionWrites,
  sessionWritesPermitted,
} from "./native";
import { disableLocalPush, revokePush } from "./push";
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
}
const Context = createContext<SessionState | null>(null);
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
  const reload = async () => {
    const captured = epoch.generation;
    const rows = await api<Membership[]>("/onboarding/user-tenants", {
      unscoped: true,
    });
    epoch.assert(captured);
    setMemberships(
      rows.filter(
        (m) => m.tenantStatus === "active" && !["super_admin"].includes(m.role),
      ),
    );
  };
  const logout = async () => {
    // Disable native display before network, erase UI immediately, then revoke best effort.
    await disableLocalPush().catch(() => undefined);
    const bearer = session?.access_token;
    permitSessionWrites(false);
    saveScope(undefined);
    setMemberships([]);
    saveSession(null);
    epoch.rotate();
    queries.clear();
    await clearLocalSession();
    void revokePush(bearer).catch(() => undefined);
  };
  const select = async (m: Membership, storeId: string) => {
    setError("");
    await disableLocalPush();
    await revokePush().catch(() => undefined);
    saveScope(undefined);
    setScope({
      tenantId: m.tenantId,
      tenantName: m.tenantName,
      storeId,
      storeName: m.stores.find((s) => s.storeId === storeId)?.storeName ?? "",
      role: m.role,
    });
    const captured = epoch.generation;
    try {
      await api(hasPermission(m.role, Permissions.STORE_VIEW) ? `/stores/${storeId}` : '/orders?limit=1&active=true');
      epoch.assert(captured);
      saveScope({
        tenantId: m.tenantId,
        tenantName: m.tenantName,
        storeId,
        storeName: m.stores.find((s) => s.storeId === storeId)?.storeName ?? "",
        role: m.role,
      });
    } catch (e) {
      setScope();
      setError(e instanceof Error ? e.message : "Contexto inválido");
    }
  };
  useEffect(() => {
    let active = true;
    const sub = auth.auth.onAuthStateChange((_event, next) => {
      if (active && (!next || sessionWritesPermitted())) saveSession(next);
    });
    const init = async () => {
      try {
        if (!configured)
          throw new Error(
            "Configure a chave pública Supabase para conectar este aplicativo.",
          );
        const { data, error: sessionError } = await auth.auth.getSession();
        if (sessionError) throw sessionError;
        if (data.session) {
          const { error: userError } = await auth.auth.getUser();
          if (userError) throw userError;
          if (active) {
            saveSession(data.session);
            await reload();
          }
        }
      } catch (e) {
        if (active)
          setError(e instanceof Error ? e.message : "Sessão indisponível");
      } finally {
        if (active) setLoading(false);
        if (!browserTest) await SplashScreen.hide().catch(() => undefined);
      }
    };
    void init();
    const invalid = () => {
      setError('Sua sessão está inválida ou expirou. Entre novamente.');
      void logout();
    };
    const contextInvalid = () => {
      void disableLocalPush();
      setScope();
      saveScope(undefined);
      setError(
        "O acesso a esta unidade foi revogado. Selecione um contexto autorizado.",
      );
      void reload().catch(() => undefined);
    };
    window.addEventListener("session-invalid", invalid);
    window.addEventListener("context-invalid", contextInvalid);
    const lifecycle = browserTest
      ? null
      : CapacitorApp.addListener("appStateChange", ({ isActive }) => {
          focusManager.setFocused(isActive);
          if (isActive) {
            void auth.auth.getUser().then(({ error }) => {
              if (isInvalidSessionError(error)) invalid();
              else if (!error) void queries.invalidateQueries();
            });
          } else void queries.cancelQueries();
        });
    const callback = browserTest
      ? null
      : CapacitorApp.addListener("appUrlOpen", ({ url }) => {
          const u = new URL(url);
          if (
            u.origin !== "https://pedehub.vercel.app" ||
            u.pathname !== "/mobile/auth/callback" ||
            !u.searchParams.get("code") ||
            u.hash
          )
            return;
          void auth.auth
            .exchangeCodeForSession(u.searchParams.get("code")!)
            .then(({ error }) => {
              if (error)
                setError("Link expirado ou iniciado em outro aparelho.");
              else window.location.hash = "/recover";
            });
        });
    return () => {
      active = false;
      sub.data.subscription.unsubscribe();
      window.removeEventListener("session-invalid", invalid);
      window.removeEventListener("context-invalid", contextInvalid);
      void lifecycle?.then((l) => l.remove());
      void callback?.then((l) => l.remove());
    };
  }, []);
  useEffect(() => {
    if (session && !memberships.length)
      void reload().catch((e) => setError(e.message));
  }, [session?.user.id]);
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
        reload,
      }}
    >
      {children}
    </Context.Provider>
  );
}

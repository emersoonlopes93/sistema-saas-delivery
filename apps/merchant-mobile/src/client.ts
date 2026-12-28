import { createClient } from "@supabase/supabase-js";
import { QueryClient } from "@tanstack/react-query";
import { secureStorage, permitSessionWrites } from "./native";
import { revokePreviousSession } from "./logout";
import { buildRequestHeaders, encodeBody } from "./request-headers";
import {
  ContextEpoch,
  SingleFlight,
  SerialQueue,
  classifyAuthError,
  isSessionExpiringSoon,
  requestSignal,
} from "./runtime";

const apiUrl =
  import.meta.env.VITE_API_URL || "https://api2.kigula.dpdns.org/api";
export const apiBaseOrigin = apiUrl.replace(/\/api\/?$/, "");
const supabaseUrl =
  import.meta.env.VITE_SUPABASE_URL || "https://supabase-dev.kigula.dpdns.org";
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
export const configured = Boolean(publishableKey);
export const revokeLoggedOutSession = (accessToken: string | undefined) =>
  revokePreviousSession(accessToken, {
    supabaseUrl,
    publicKey: publishableKey || "",
    online: navigator.onLine,
  });
export const auth = createClient(
  supabaseUrl,
  publishableKey || "unconfigured-public-key",
  {
    auth: {
      storage: secureStorage,
      storageKey: "pedehub-mobile-auth",
      flowType: "pkce",
      detectSessionInUrl: false,
      autoRefreshToken: false,
      persistSession: true,
    },
  },
);
export const epoch = new ContextEpoch();
export const queries = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (n, e) =>
        n < 2 && !(e instanceof ApiError && [401, 403].includes(e.status)),
      staleTime: 0,
      gcTime: 60_000,
      refetchOnWindowFocus: true,
    },
    mutations: { retry: false },
  },
});
export const authActions = new SerialQueue();
export const refresh = new SingleFlight<string>();
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public kind?: "invalid_session" | "transient" | "other",
  ) {
    super(message);
  }
}
export interface Scope {
  tenantId: string;
  storeId: string;
  role: import("@saas/contracts").RoleCode;
  tenantName: string;
  storeName: string;
}
let scope: Scope | undefined;
export function setScope(next?: Scope) {
  epoch.rotate();
  queries.clear();
  scope = next;
}

export async function ensureFreshSession(
  force = false,
): Promise<{
  session: import("@supabase/supabase-js").Session | null;
  error: unknown;
  kind: "ok" | "invalid_session" | "transient";
}> {
  const captured = epoch.generation;
  const load = async () => {
    epoch.assert(captured);
    const { data, error } = await auth.auth.getSession();
    epoch.assert(captured);
    if (error) {
      const k = classifyAuthError(error);
      return {
        session: null,
        error,
        kind: k === "transient" ? ("transient" as const) : ("invalid_session" as const),
      };
    }
    const existing = data.session;
    if (!existing) {
      return { session: null, error: null, kind: "ok" as const };
    }
    if (!force && !isSessionExpiringSoon(existing)) {
      return { session: existing, error: null, kind: "ok" as const };
    }
    if (!navigator.onLine) {
      return {
        session: existing,
        error: new ApiError(503, "Sem conexão para renovar a sessão.", "transient"),
        kind: "transient" as const,
      };
    }
    const refreshed = await auth.auth.refreshSession();
    epoch.assert(captured);
    if (refreshed.error || !refreshed.data.session) {
      const k = classifyAuthError(refreshed.error ?? { status: 401 });
      if (k === "transient") {
        return {
          session: existing,
          error: refreshed.error ?? new ApiError(503, "Falha temporária ao renovar a sessão.", "transient"),
          kind: "transient" as const,
        };
      }
      return {
        session: null,
        error: refreshed.error ?? new ApiError(401, "Sua sessão expirou. Entre novamente.", "invalid_session"),
        kind: "invalid_session" as const,
      };
    }
    return { session: refreshed.data.session, error: null, kind: "ok" as const };
  };

  if (force) {
    const res = await refresh.run(() => authActions.run(load).then((r) => r.session?.access_token ?? ""));
    if (res) {
      const { data } = await auth.auth.getSession();
      return { session: data.session, error: null, kind: "ok" };
    }
    return authActions.run(load);
  }
  return authActions.run(load);
}

async function accessToken(force = false): Promise<string> {
  const captured = epoch.generation;
  if (force) {
    return refresh.run(() =>
      authActions.run(async () => {
        epoch.assert(captured);
        if (!navigator.onLine) {
          throw new ApiError(
            503,
            "Sem conexão para renovar a sessão. Tente novamente.",
            "transient",
          );
        }
        const { data, error } = await auth.auth.refreshSession();
        epoch.assert(captured);
        if (error || !data.session) {
          const kind = classifyAuthError(error ?? { status: 401 });
          if (kind === "transient") {
            throw new ApiError(
              503,
              "Não foi possível renovar a sessão agora. Verifique sua internet.",
              "transient",
            );
          }
          throw new ApiError(
            401,
            "Sua sessão expirou ou foi encerrada. Entre novamente.",
            "invalid_session",
          );
        }
        return data.session.access_token;
      }),
    );
  }
  const { data, error } = await authActions.run(() => {
    epoch.assert(captured);
    return auth.auth.getSession();
  });
  epoch.assert(captured);
  if (error) {
    const kind = classifyAuthError(error);
    if (kind === "transient") {
      throw new ApiError(503, "Falha temporária ao ler a sessão.", "transient");
    }
    throw new ApiError(401, "Entre para continuar.", "invalid_session");
  }
  if (!data.session) throw new ApiError(401, "Entre para continuar.", "invalid_session");
  return isSessionExpiringSoon(data.session)
    ? accessToken(true)
    : data.session.access_token;
}
export async function api<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    signal?: AbortSignal;
    unscoped?: boolean;
    headers?: Record<string, string>;
    timeoutMs?: number;
  } = {},
): Promise<T> {
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\"))
    throw new Error("Rota inválida");
  if (!apiUrl.startsWith("https://")) throw new Error("API exige HTTPS.");
  const captured = epoch.generation;
  const context = scope;
  const deadline = requestSignal(
    [epoch.signal, ...(options.signal ? [options.signal] : [])],
    options.timeoutMs ?? 15_000,
  );
  const signal = deadline.signal;
  const method = options.method || "GET";
  if (method !== "GET" && !navigator.onLine) {
    deadline.dispose();
    throw new Error("Sem conexão. Reconecte antes de continuar.");
  }
  const send = async (force = false) => {
    const token = await accessToken(force);
    epoch.assert(captured);
    return fetch(apiUrl + path, {
      method,
      signal,
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      headers: buildRequestHeaders({
        token,
        body: options.body,
        context,
        unscoped: options.unscoped,
        extra: options.headers,
      }),
      body: encodeBody(options.body),
    });
  };
  try {
    let response = await send();
    // Only reads may be repeated; an ambiguous business mutation is reconciled by its caller.
    if (response.status === 401) {
      if (method === "GET") {
        response = await send(true);
      } else {
        // Confirm whether the session is truly revoked before dispatching logout; never replay mutations.
        await accessToken(true);
      }
    }
    const body = await response.json().catch(() => ({}));
    epoch.assert(captured);
    if (!response.ok) {
      const message =
        typeof body.message === "string"
          ? body.message
          : "Não foi possível concluir a operação.";
      if (
        response.status === 401 ||
        (response.status === 403 && /identidade não autorizada/i.test(message))
      )
        window.dispatchEvent(new Event("session-invalid"));
      if (
        response.status === 403 &&
        /vínculo|empresa\/tenant|loja está inativa|acesso a esta loja|contexto revogado/i.test(
          message,
        )
      )
        window.dispatchEvent(new Event("context-invalid"));
      throw new ApiError(response.status, message);
    }
    return body as T;
  } finally {
    deadline.dispose();
  }
}
export async function clearLocalSession() {
  permitSessionWrites(false);
  setScope();
  // Remote revocation uses a separate captured token; this only cleans the current SDK.
  await secureStorage.removeItem("pedehub-mobile-auth");
  await secureStorage.removeItem("pedehub-mobile-auth-code-verifier");
  await auth.auth.signOut({ scope: "local" });
}

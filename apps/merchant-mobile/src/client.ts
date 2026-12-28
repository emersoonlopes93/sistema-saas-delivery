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
    public kind?: "invalid_session" | "transient" | "session_refreshed" | "other",
  ) {
    super(message);
  }
}
export interface SessionRefreshResult {
  session: import("@supabase/supabase-js").Session | null;
  error: unknown;
  kind: "ok" | "invalid_session" | "transient";
}
export const refreshFlight = new SingleFlight<SessionRefreshResult>();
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

/**
 * Single-flight session validation/refresh serialized on `authActions` and fenced by `epoch`.
 * Never discards transient vs invalid_session classification and never re-reads outside the queue.
 */
export async function ensureFreshSession(
  force = false,
): Promise<SessionRefreshResult> {
  const captured = epoch.generation;
  const runCheck = () =>
    authActions.run(async (): Promise<SessionRefreshResult> => {
      epoch.assert(captured);
      const { data, error } = await auth.auth.getSession();
      epoch.assert(captured);
      if (error) {
        const k = classifyAuthError(error);
        return {
          session: null,
          error,
          kind: k === "transient" ? "transient" : "invalid_session",
        };
      }
      const existing = data.session;
      if (!existing) {
        return { session: null, error: null, kind: "ok" };
      }
      if (!force && !isSessionExpiringSoon(existing)) {
        return { session: existing, error: null, kind: "ok" };
      }
      if (!navigator.onLine) {
        return {
          session: existing,
          error: new ApiError(503, "Sem conexão para renovar a sessão.", "transient"),
          kind: "transient",
        };
      }
      const refreshed = await auth.auth.refreshSession();
      epoch.assert(captured);
      if (refreshed.error || !refreshed.data.session) {
        const k = classifyAuthError(refreshed.error ?? { status: 401 });
        if (k === "transient") {
          return {
            session: existing,
            error:
              refreshed.error ??
              new ApiError(503, "Falha temporária ao renovar a sessão.", "transient"),
            kind: "transient",
          };
        }
        return {
          session: null,
          error:
            refreshed.error ??
            new ApiError(401, "Sua sessão expirou. Entre novamente.", "invalid_session"),
          kind: "invalid_session",
        };
      }
      return { session: refreshed.data.session, error: null, kind: "ok" };
    });

  return force ? refreshFlight.run(runCheck) : runCheck();
}

async function accessToken(force = false): Promise<string> {
  const captured = epoch.generation;
  const result = await ensureFreshSession(force);
  epoch.assert(captured);
  if (result.kind === "transient") {
    throw new ApiError(
      503,
      "Não foi possível renovar a sessão agora. Verifique sua internet.",
      "transient",
    );
  }
  if (result.kind === "invalid_session" || !result.session) {
    throw new ApiError(
      401,
      "Sua sessão expirou ou foi encerrada. Entre novamente.",
      "invalid_session",
    );
  }
  return result.session.access_token;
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
        // Refresh without replaying the mutation.
        // If refresh succeeds, keep the renewed session and return a recoverable error (never logout!).
        await accessToken(true);
        epoch.assert(captured);
        throw new ApiError(
          409,
          "Sua sessão foi renovada. Confira o estado atual antes de tentar novamente.",
          "session_refreshed",
        );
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

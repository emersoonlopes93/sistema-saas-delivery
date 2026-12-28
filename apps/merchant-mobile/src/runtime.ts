/** Context generations fence every read and mutation, including late successful responses. */
export class ContextEpoch {
  generation = 0;
  private controller = new AbortController();
  get signal() {
    return this.controller.signal;
  }
  rotate() {
    this.controller.abort();
    this.controller = new AbortController();
    return ++this.generation;
  }
  assert(generation: number) {
    if (generation !== this.generation)
      throw new DOMException("Contexto alterado", "AbortError");
  }
}
export class SingleFlight<T> {
  private flight?: Promise<T>;
  run(operation: () => Promise<T>): Promise<T> {
    if (!this.flight)
      this.flight = operation().finally(() => {
        this.flight = undefined;
      });
    return this.flight;
  }
}
export const retryDelay = (attempt: number) =>
  Math.min(30_000, 1000 * 2 ** attempt);

export type AuthErrorKind = "invalid_session" | "transient" | "other";

export function classifyAuthError(error: unknown): AuthErrorKind {
  if (!error || typeof error !== "object") return "other";
  const err = error as {
    name?: string;
    code?: string;
    status?: number;
    message?: string;
    isTransient?: boolean;
  };
  const status = typeof err.status === "number" ? err.status : 0;
  const name = typeof err.name === "string" ? err.name : "";
  const code = typeof err.code === "string" ? err.code.toLowerCase() : "";
  const message = typeof err.message === "string" ? err.message : "";

  if (
    err.isTransient === true ||
    name === "AuthRetryableFetchError" ||
    name === "AbortError" ||
    name === "TypeError" ||
    status === 0 ||
    status === 408 ||
    status === 425 ||
    status === 429 ||
    status >= 500
  ) {
    if (
      /invalid_grant|refresh_token_not_found|refresh_token_already_used|session_not_found|user_banned|user_not_found/.test(
        code,
      )
    ) {
      return "invalid_session";
    }
    if (
      status >= 500 ||
      status === 408 ||
      status === 425 ||
      status === 429 ||
      name === "AuthRetryableFetchError" ||
      name === "AbortError" ||
      name === "TypeError" ||
      err.isTransient === true ||
      /failed to fetch|network|timeout|aborted|econn|offline|load failed|temporary|unavailable/i.test(
        message,
      )
    ) {
      return "transient";
    }
  }

  if (
    /invalid_grant|refresh_token_not_found|refresh_token_already_used|session_not_found|session_expired|user_banned|user_not_found|bad_jwt/.test(
      code,
    ) ||
    /invalid refresh token|refresh token not found|refresh token already used|session.*(not found|expired|revoked)|user.*(banned|disabled|not found)|jwt.*(invalid|revoked)/i.test(
      message,
    )
  ) {
    return "invalid_session";
  }

  if ([400, 401, 403].includes(status)) {
    return "invalid_session";
  }

  return "other";
}

export function isInvalidSessionError(
  error: { status?: number; name?: string; code?: string; message?: string } | null,
): boolean {
  return classifyAuthError(error) === "invalid_session";
}

export function isSessionExpiringSoon(
  session: { expires_at?: number | null } | null | undefined,
  skewMs = 90_000,
): boolean {
  if (!session) return false;
  if (typeof session.expires_at !== "number" || !Number.isFinite(session.expires_at)) {
    return true;
  }
  return session.expires_at * 1000 < Date.now() + skewMs;
}

export function sessionIdentity(
  session: { user: { id: string }; access_token: string } | null,
) {
  if (!session) return "";
  try {
    const payload = JSON.parse(
      atob(
        session.access_token
          .split(".")[1]!
          .replace(/-/g, "+")
          .replace(/_/g, "/"),
      ),
    );
    return `${session.user.id}:${typeof payload.session_id === "string" ? payload.session_id : ""}`;
  } catch {
    return `${session.user.id}:invalid`;
  }
}

/** Compatible with API 26 WebViews lacking AbortSignal.any/timeout and randomUUID. */
export function requestSignal(signals: AbortSignal[], milliseconds: number) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, milliseconds);
  for (const signal of signals) {
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  }
  return {
    signal: controller.signal,
    dispose() {
      clearTimeout(timer);
      for (const signal of signals) signal.removeEventListener("abort", abort);
    },
  };
}
export function randomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 15) | 64;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn);
    this.tail = result.catch(() => undefined);
    return result;
  }
}
export class RecoveryLinks {
  private consumed = new Set<string>();
  async consume(url: string, exchange: (code: string) => Promise<void>) {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return;
    }
    const code = u.searchParams.get("code");
    if (
      u.origin !== "https://pedehub.vercel.app" ||
      u.pathname !== "/mobile/auth/callback" ||
      u.hash ||
      !code ||
      this.consumed.has(code)
    )
      return;
    this.consumed.add(code);
    // Keep failed codes consumed too: reusing a one-time code can destroy a valid session.
    await exchange(code);
  }
}

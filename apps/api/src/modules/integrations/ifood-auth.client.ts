/** Official contracts and unresolved operational endpoints: docs/MVP11_0_IFOOD.md. */
export const IFOOD_API_ORIGIN = 'https://merchant-api.ifood.com.br';

export type IFoodFailureCode =
  | 'invalid_configuration' | 'invalid_merchant' | 'invalid_response'
  | 'authentication_failed' | 'merchant_forbidden' | 'merchant_not_found'
  | 'rate_limited' | 'provider_unavailable' | 'request_failed'
  | 'timeout' | 'network_error' | 'authorization_changed';

/** Provider bodies, transport exceptions, request headers and secrets never enter this error. */
export class IFoodApiError extends Error {
  constructor(
    readonly code: IFoodFailureCode,
    readonly status?: number,
    readonly retryAfterMs?: number,
  ) {
    super(`IFOOD_${code.toUpperCase()}`);
    this.name = 'IFoodApiError';
  }

  get retryable(): boolean {
    return ['rate_limited', 'provider_unavailable', 'timeout', 'network_error'].includes(this.code);
  }
}

export interface IFoodMerchantAccess {
  merchantId: string;
  name: string;
}

export function assertIFoodUuid(value: string): void {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    throw new IFoodApiError('invalid_merchant');
  }
}

type Token = { value: string; expiresAt: number; generation: number };

/**
 * One instance per iFood application credential set, exclusively on the server.
 * No default network transport, env reads, timers/workers or Nest registration.
 * A caller must explicitly supply transport and iFood credentials. No refresh_token
 * or distributed userCode flow is used by this centralized SaaS application.
 */
export class IFoodCentralizedAuthClient {
  #clientId: string;
  #clientSecret: string;
  #transport: typeof fetch;
  #now: () => number;
  #timeoutMs: number;
  #generation = 0;
  #token?: Token;
  #inFlight?: { generation: number; promise: Promise<Token> };
  #blockedUntil = 0;
  #lastFailure?: IFoodApiError;

  constructor(options: {
    clientId: string;
    clientSecret: string;
    transport: typeof fetch;
    now?: () => number;
    timeoutMs?: number;
  }) {
    if (![options.clientId, options.clientSecret].every(v => typeof v === 'string' && v.trim().length > 0 && v.length <= 4096 && !/[\r\n]/.test(v))
      || typeof options.transport !== 'function'
      || (options.timeoutMs !== undefined && (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 60_000))) {
      throw new IFoodApiError('invalid_configuration');
    }
    this.#clientId = options.clientId;
    this.#clientSecret = options.clientSecret;
    this.#transport = options.transport;
    this.#now = options.now ?? Date.now;
    this.#timeoutMs = options.timeoutMs ?? 10_000;
  }

  /** Also call after a newly approved merchant permission. Does not revoke remote grants. */
  invalidateToken(): void {
    this.#generation += 1;
    this.#token = undefined;
    // Preserve cooldowns: invalidation must not circumvent a provider rate limit.
  }

  #assertGeneration(generation: number): void {
    if (generation !== this.#generation) throw new IFoodApiError('authorization_changed');
  }

  async #request(path: string, init: RequestInit): Promise<{ status: number; body: unknown }> {
    if (this.#blockedUntil > this.#now()) {
      throw new IFoodApiError(this.#lastFailure?.code ?? 'rate_limited', this.#lastFailure?.status, this.#blockedUntil - this.#now());
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        (async () => {
          const response = await this.#transport(IFOOD_API_ORIGIN + path, { ...init, redirect: 'error', signal: controller.signal });
          if (controller.signal.aborted) throw new IFoodApiError('timeout');
          if (response.status === 429 || response.status >= 500) {
            const raw = response.headers.get('retry-after');
            const reset = response.headers.get('x-ratelimit-reset');
            let delay = raw && /^\d+$/.test(raw) ? Number(raw) * 1000
              : raw ? Date.parse(raw) - this.#now()
              : reset && /^\d+$/.test(reset) ? Number(reset) * 1000 : 1000;
            if (!Number.isFinite(delay) || delay < 1000) delay = 1000;
            delay = Math.min(delay, 86_400_000);
            const failure = new IFoodApiError(response.status === 429 ? 'rate_limited' : 'provider_unavailable', response.status, delay);
            this.#blockedUntil = Math.max(this.#blockedUntil, this.#now() + delay);
            this.#lastFailure = failure;
            throw failure;
          }
          // Do not parse/log provider error bodies; they may echo credentials or PII.
          if (response.status !== 200) return { status: response.status, body: null };
          const text = await response.text();
          if (text.length > 65_536) throw new IFoodApiError('invalid_response');
          try { return { status: response.status, body: JSON.parse(text) as unknown }; }
          catch { throw new IFoodApiError('invalid_response'); }
        })(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new IFoodApiError('timeout'));
          }, this.#timeoutMs);
        }),
      ]);
    } catch (error) {
      if (error instanceof IFoodApiError) throw error;
      throw new IFoodApiError(controller.signal.aborted ? 'timeout' : 'network_error');
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async #getToken(): Promise<Token> {
    if (this.#token && this.#token.expiresAt > this.#now()) return this.#token;
    const generation = this.#generation;
    if (this.#inFlight?.generation === generation) return this.#inFlight.promise;
    const promise = (async (): Promise<Token> => {
      const startedAt = this.#now();
      const response = await this.#request('/authentication/v1.0/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({ grantType: 'client_credentials', clientId: this.#clientId, clientSecret: this.#clientSecret }).toString(),
      });
      this.#assertGeneration(generation);
      if (response.status === 400 || response.status === 401 || response.status === 403) {
        const failure = new IFoodApiError('authentication_failed', response.status, 60_000);
        this.#lastFailure = failure;
        this.#blockedUntil = Math.max(this.#blockedUntil, this.#now() + 60_000);
        throw failure;
      }
      if (response.status !== 200) throw new IFoodApiError('request_failed', response.status);
      const body = response.body as Record<string, unknown> | null;
      const seconds = typeof body?.expiresIn === 'number' ? body.expiresIn
        : typeof body?.expiresIn === 'string' && /^\d+$/.test(body.expiresIn) ? Number(body.expiresIn) : NaN;
      const expiresAt = startedAt + seconds * 1000;
      if (!body || typeof body.accessToken !== 'string' || !/^[\x21-\x7e]{1,8000}$/.test(body.accessToken)
        || typeof body.type !== 'string' || body.type.toLowerCase() !== 'bearer'
        || !Number.isSafeInteger(seconds) || seconds <= 0 || !Number.isSafeInteger(expiresAt) || expiresAt <= this.#now()) {
        throw new IFoodApiError('invalid_response');
      }
      const token = { value: body.accessToken, expiresAt, generation };
      this.#token = token;
      return token;
    })();
    this.#inFlight = { generation, promise };
    try { return await promise; }
    finally { if (this.#inFlight?.promise === promise) this.#inFlight = undefined; }
  }

  /** Access to this merchant is not proof that it belongs to a local tenant/store. */
  async getMerchantAccess(merchantId: string): Promise<IFoodMerchantAccess> {
    assertIFoodUuid(merchantId);
    merchantId = merchantId.toLowerCase();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const token = await this.#getToken();
      this.#assertGeneration(token.generation);
      const response = await this.#request(`/merchant/v1.0/merchants/${merchantId}`, {
        method: 'GET', headers: { Authorization: `Bearer ${token.value}`, Accept: 'application/json' },
      });
      this.#assertGeneration(token.generation);
      if (response.status === 401) {
        this.invalidateToken();
        if (attempt === 0) continue;
        const failure = new IFoodApiError('authentication_failed', 401, 60_000);
        this.#lastFailure = failure;
        this.#blockedUntil = Math.max(this.#blockedUntil, this.#now() + 60_000);
        throw failure;
      }
      if (response.status === 403) throw new IFoodApiError('merchant_forbidden', 403);
      if (response.status === 404) throw new IFoodApiError('merchant_not_found', 404);
      if (response.status !== 200) throw new IFoodApiError('request_failed', response.status);
      const body = response.body as Record<string, unknown> | null;
      if (!body || typeof body.id !== 'string' || body.id.toLowerCase() !== merchantId
        || typeof body.name !== 'string' || body.name.trim().length === 0 || body.name.length > 255) {
        throw new IFoodApiError('invalid_response');
      }
      return { merchantId, name: body.name };
    }
    throw new IFoodApiError('authentication_failed', 401);
  }
}

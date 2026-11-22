import { Injectable, Logger } from '@nestjs/common';

export interface Food99FinancialTokenCredentials {
  appId: string;
  appSecret: string;
  baseUrl: string;
}

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
  cacheKey: string;
}

export class Food99FinancialAuthError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly retryable: boolean = false,
  ) {
    super(message);
    this.name = 'Food99FinancialAuthError';
  }
}

/**
 * Autenticação de aplicativo da Financial API da 99Food (`POST /v3/auth/authtoken/signIn`).
 * Contrato comprovado: retorna `{ accessToken, expiresIn }` (em segundos).
 * Mantém cache em memória com single-flight refresh, totalmente isolado do token OAuth da loja.
 */
@Injectable()
export class Food99FinancialTokenService {
  private readonly logger = new Logger(Food99FinancialTokenService.name);
  private cached: CachedToken | null = null;
  private refreshing: Promise<string> | null = null;

  clearCache(): void {
    this.cached = null;
    this.refreshing = null;
  }

  async getAccessToken(
    credentials: Food99FinancialTokenCredentials,
    options?: { forceRefresh?: boolean; timeoutMs?: number },
  ): Promise<string> {
    const cacheKey = `${credentials.baseUrl}::${credentials.appId}`;
    const now = Date.now();
    if (
      !options?.forceRefresh &&
      this.cached &&
      this.cached.cacheKey === cacheKey &&
      this.cached.expiresAtMs - 60_000 > now
    ) {
      return this.cached.accessToken;
    }

    if (this.refreshing) {
      return this.refreshing;
    }

    const promise = this.fetchToken(credentials, cacheKey, options?.timeoutMs ?? 10_000);
    this.refreshing = promise;
    try {
      return await promise;
    } finally {
      if (this.refreshing === promise) {
        this.refreshing = null;
      }
    }
  }

  private async fetchToken(
    credentials: Food99FinancialTokenCredentials,
    cacheKey: string,
    timeoutMs: number,
  ): Promise<string> {
    const url = `${credentials.baseUrl.replace(/\/$/, '')}/v3/auth/authtoken/signIn`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          retailer: credentials.appId,
          secret: credentials.appSecret,
        }),
        signal: controller.signal,
      });

      const text = await response.text();
      if (!response.ok) {
        const retryable = response.status === 429 || response.status >= 500;
        const code =
          response.status === 401 || response.status === 403
            ? 'FINANCIAL_TOKEN_UNAUTHORIZED'
            : `FINANCIAL_TOKEN_HTTP_${response.status}`;
        throw new Food99FinancialAuthError(
          code,
          `Falha ao autenticar na Financial API da 99Food (HTTP ${response.status}).`,
          retryable,
        );
      }

      let parsed: Record<string, unknown>;
      try {
        const raw = JSON.parse(text);
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          throw new Error('not object');
        }
        parsed = raw as Record<string, unknown>;
      } catch {
        throw new Food99FinancialAuthError(
          'FINANCIAL_TOKEN_INVALID_JSON',
          'Resposta de autenticação da Financial API da 99Food não é JSON válido.',
          false,
        );
      }

      if (parsed.errno !== undefined && Number(parsed.errno) !== 0) {
        throw new Food99FinancialAuthError(
          `FINANCIAL_TOKEN_ERRNO_${String(parsed.errno)}`,
          `99Food rejeitou autenticação financeira (errno ${String(parsed.errno)}).`,
          false,
        );
      }

      const envelope =
        parsed.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data)
          ? (parsed.data as Record<string, unknown>)
          : parsed;

      const accessToken =
        typeof envelope.accessToken === 'string'
          ? envelope.accessToken.trim()
          : typeof envelope.access_token === 'string'
            ? envelope.access_token.trim()
            : '';

      if (!accessToken) {
        throw new Food99FinancialAuthError(
          'FINANCIAL_TOKEN_MISSING',
          'Token financeiro (accessToken) ausente na resposta da 99Food.',
          false,
        );
      }

      const rawExpiresIn = envelope.expiresIn ?? envelope.expires_in;
      const ttlSeconds =
        typeof rawExpiresIn === 'number' && Number.isFinite(rawExpiresIn)
          ? rawExpiresIn
          : typeof rawExpiresIn === 'string' && /^\d+$/.test(rawExpiresIn.trim())
            ? Number(rawExpiresIn.trim())
            : NaN;

      if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
        throw new Food99FinancialAuthError(
          'FINANCIAL_TOKEN_INVALID_EXPIRY',
          'Expiração (expiresIn) ausente ou inválida na resposta de autenticação financeira da 99Food.',
          false,
        );
      }

      this.cached = {
        accessToken,
        expiresAtMs: Date.now() + ttlSeconds * 1000,
        cacheKey,
      };
      this.logger.debug('99Food financial app token refreshed.');
      return accessToken;
    } catch (error) {
      if (error instanceof Food99FinancialAuthError) {
        throw error;
      }
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Food99FinancialAuthError(
          'FINANCIAL_TOKEN_TIMEOUT',
          'Timeout ao autenticar na Financial API da 99Food.',
          true,
        );
      }
      throw new Food99FinancialAuthError(
        'FINANCIAL_TOKEN_NETWORK_ERROR',
        'Erro de rede ao autenticar na Financial API da 99Food.',
        true,
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

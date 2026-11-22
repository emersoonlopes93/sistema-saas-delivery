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

    const promise = this.fetchToken(credentials, cacheKey, options?.timeoutMs ?? 15_000);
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
          'Content-Type': 'application/json',
          Accept: 'application/json',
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
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        throw new Food99FinancialAuthError(
          'FINANCIAL_TOKEN_INVALID_JSON',
          'Resposta de autenticação da Financial API da 99Food não é JSON válido.',
          false,
        );
      }

      const errno = parsed.errno;
      if (errno !== undefined && Number(errno) !== 0) {
        throw new Food99FinancialAuthError(
          `FINANCIAL_TOKEN_ERRNO_${String(errno)}`,
          `99Food rejeitou autenticação financeira (errno ${String(errno)}).`,
          false,
        );
      }

      const data =
        parsed.data && typeof parsed.data === 'object'
          ? (parsed.data as Record<string, unknown>)
          : parsed;
      const accessToken =
        typeof data.access_token === 'string'
          ? data.access_token.trim()
          : typeof data.token === 'string'
            ? data.token.trim()
            : '';

      if (!accessToken) {
        throw new Food99FinancialAuthError(
          'FINANCIAL_TOKEN_MISSING',
          'Token financeiro ausente na resposta da 99Food.',
          false,
        );
      }

      const rawExpiresIn = Number(data.expires_in ?? data.expiresIn ?? 3600);
      const ttlSeconds = Number.isFinite(rawExpiresIn) && rawExpiresIn > 0 ? rawExpiresIn : 3600;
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


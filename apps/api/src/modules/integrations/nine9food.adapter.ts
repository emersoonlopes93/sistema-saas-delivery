import { ConflictException, Injectable } from '@nestjs/common';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  IntegrationEnvironment,
  IntegrationOperationMode,
  NINE9FOOD_ALLOWED_STATUS_MAP,
  OrderOperationalStatus,
} from '@saas/contracts';

export interface Nine9FoodConnectionCredentials {
  id: string;
  appShopId?: string | null;
  environment: IntegrationEnvironment;
  mode: IntegrationOperationMode;
  externalStoreId: string | null;
  clientId: string | null;
  clientSecret: string | null;
  webhookSecret: string | null;
  oauthAccessToken: string | null;
  oauthTokenExpiresAt: string | null;
}

export interface Nine9FoodPlatformCredentials {
  appId: string | null;
  appSecret: string | null;
}

export interface Nine9FoodAuthorizedShop {
  shopId: string;
  shopName: string | null;
  boundFlag: 0 | 1 | null;
  appShopId: string | null;
}

export interface Nine9FoodBindShopResult {
  ok: boolean;
  shopId?: string;
  shopName?: string | null;
  authToken?: string;
  tokenExpiresAt?: string;
  providerErrno?: number | null;
  errorCode?: string;
  errorMessage?: string;
}

export interface VerifyWebhookInput {
  rawBody: string;
  signatureHeader?: string;
  timestampHeader?: string;
  didiSignatureHeader?: string;
  secret: string | null | undefined;
  maxSkewSeconds?: number;
}

export interface Nine9FoodDispatchResult {
  ok: boolean;
  simulated: boolean;
  externalAction: string | null;
  httpStatus?: number;
  errorMessage?: string;
}

export interface Nine9FoodOAuthResult {
  ok: boolean;
  simulated: boolean;
  accessToken?: string;
  expiresInSeconds?: number;
  errorMessage?: string;
}

export type Inbound99FoodEventType =
  | 'ORDER_CREATED'
  | 'ORDER_CONFIRMED'
  | 'ORDER_PREPARING'
  | 'ORDER_READY'
  | 'ORDER_DISPATCHED'
  | 'ORDER_DELIVERED'
  | 'ORDER_CANCELLED'
  | 'STORE_AVAILABILITY_CHECK';

/**
 * Adaptador oficial Hub -> 99Food Open Platform (`https://openapi.99food.com`).
 *
 * Credenciais de desenvolvedor (`NINE9FOOD_APP_ID`, `NINE9FOOD_CLIENT_SECRET`)
 * pertencem exclusivamente à plataforma SaaS (backend env) e jamais são
 * exigidas ou retornadas ao lojista/tenant.
 */
@Injectable()
export class Nine9FoodAdapter {
  private readonly defaultBaseUrl = 'https://openapi.99food.com';

  getPlatformCredentials(): Nine9FoodPlatformCredentials {
    const appId =
      process.env.NINE9FOOD_APP_ID?.trim() ||
      process.env.MARKETPLACE_99FOOD_APP_ID?.trim() ||
      process.env.NINE9FOOD_CLIENT_ID?.trim() ||
      null;
    const appSecret =
      process.env.NINE9FOOD_CLIENT_SECRET?.trim() ||
      process.env.MARKETPLACE_99FOOD_CLIENT_SECRET?.trim() ||
      null;
    return { appId, appSecret };
  }

  hasPlatformCredentials(): boolean {
    const { appId, appSecret } = this.getPlatformCredentials();
    return Boolean(appId && appSecret);
  }

  hasSandboxEndpoint(): boolean {
    return Boolean(
      process.env.NINE9FOOD_SANDBOX_BASE_URL?.trim() ||
        process.env.NINE9FOOD_AUTHORIZATION_SANDBOX_BASE_URL?.trim(),
    );
  }

  getBaseUrl(environment: IntegrationEnvironment): string {
    if (environment === 'sandbox') {
      const sandboxUrl = process.env.NINE9FOOD_SANDBOX_BASE_URL?.trim();
      if (!sandboxUrl) {
        throw new ConflictException(
          'Ambiente sandbox da 99Food não possui endpoint configurado (NINE9FOOD_SANDBOX_BASE_URL). Operação bloqueada para impedir chamadas acidentais à produção.',
        );
      }
      return sandboxUrl.replace(/\/$/, '');
    }
    const legacyUrl = process.env.NINE9FOOD_OPENPLATFORM_BASE_URL?.trim();
    const configured =
      process.env.NINE9FOOD_API_BASE_URL?.trim() ||
      process.env.MARKETPLACE_99FOOD_API_BASE_URL?.trim() ||
      (legacyUrl && !legacyUrl.includes('openplatform.99app.com') ? legacyUrl : null) ||
      this.defaultBaseUrl;
    return configured.replace(/\/$/, '');
  }

  getAuthorizationBaseUrl(environment: IntegrationEnvironment = 'sandbox'): string {
    if (environment === 'sandbox') {
      const sandboxAuthUrl =
        process.env.NINE9FOOD_AUTHORIZATION_SANDBOX_BASE_URL?.trim() ||
        process.env.NINE9FOOD_SANDBOX_BASE_URL?.trim();
      if (!sandboxAuthUrl) {
        throw new ConflictException(
          'Ambiente sandbox da 99Food não possui endpoint de autorização configurado (NINE9FOOD_SANDBOX_BASE_URL). Operação bloqueada para impedir chamadas acidentais à produção.',
        );
      }
      return sandboxAuthUrl.replace(/\/$/, '');
    }
    const explicit =
      process.env.NINE9FOOD_AUTHORIZATION_API_BASE_URL?.trim() ||
      process.env.MARKETPLACE_99FOOD_AUTHORIZATION_API_BASE_URL?.trim();
    if (explicit) return explicit.replace(/\/$/, '');
    return this.getBaseUrl('production');
  }

  private jsonIdentifier(value: string): string {
    return /^\d+$/.test(value) ? value : JSON.stringify(value);
  }

  private parseLosslessJson(raw: string): Record<string, unknown> | null {
    if (!raw || !raw.trim()) return null;
    try {
      const preserved = raw.replace(/("shop_id"\s*:\s*)(-?\d{16,})(?=\s*[,}])/g, '$1"$2"');
      const parsed = JSON.parse(preserved) as unknown;
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  private asRecord(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }

  private parseExpirationIso(value: unknown): string | null {
    const num =
      typeof value === 'number' && Number.isFinite(value)
        ? value
        : typeof value === 'string' && /^\d+$/.test(value.trim())
          ? Number(value.trim())
          : null;
    if (num === null) return null;
    const d = new Date(num > 10_000_000_000 ? num : num * 1000);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  signParameters(parameters: Record<string, unknown>, secret: string): string {
    const serialized = Object.keys(parameters)
      .filter((key) => parameters[key] !== undefined && parameters[key] !== null && parameters[key] !== '')
      .sort()
      .map((key) => {
        const val = parameters[key];
        const formatted = Array.isArray(val) || this.asRecord(val) ? 'Array' : String(val);
        return `${key}=${formatted}`;
      })
      .join('&');
    return createHash('md5').update(`${serialized}${secret}`, 'utf8').digest('hex');
  }

  verifyWebhookSignature(input: VerifyWebhookInput): {
    valid: boolean;
    reason?: string;
  } {
    const secret = input.secret?.trim();
    if (!secret) {
      return { valid: false, reason: 'webhook_secret_not_configured' };
    }

    // 1. Contrato oficial 99Food Open Platform: header didi-header-sign = MD5(rawBody + app_secret)
    const didiSig =
      input.didiSignatureHeader?.trim() ||
      (input.signatureHeader && /^[0-9a-fA-F]{32}$/.test(input.signatureHeader.trim())
        ? input.signatureHeader.trim()
        : undefined);
    if (didiSig) {
      if (!/^[0-9a-fA-F]{32}$/.test(didiSig)) {
        return { valid: false, reason: 'malformed_didi_signature' };
      }
      const expectedMd5 = createHash('md5')
        .update(Buffer.from(input.rawBody, 'utf8'))
        .update(secret, 'utf8')
        .digest();
      const suppliedBuf = Buffer.from(didiSig.toLowerCase(), 'hex');
      if (suppliedBuf.length !== expectedMd5.length) {
        return { valid: false, reason: 'signature_mismatch' };
      }
      return timingSafeEqual(suppliedBuf, expectedMd5)
        ? { valid: true }
        : { valid: false, reason: 'signature_mismatch' };
    }

    // 2. HMAC-SHA256 com proteção de timestamp (simulação local / Open Delivery webhook)
    const rawSig = input.signatureHeader?.trim();
    if (!rawSig) {
      return { valid: false, reason: 'missing_signature_header' };
    }

    const normalizedSig = rawSig.startsWith('sha256=') ? rawSig.slice(7).trim() : rawSig;
    if (!/^[0-9a-fA-F]{64}$/.test(normalizedSig)) {
      return { valid: false, reason: 'malformed_signature' };
    }

    if (input.timestampHeader) {
      const tsNum = Number(input.timestampHeader);
      if (Number.isFinite(tsNum)) {
        const tsSeconds = tsNum > 1_000_000_000_000 ? Math.floor(tsNum / 1000) : tsNum;
        const nowSeconds = Math.floor(Date.now() / 1000);
        const maxSkew = input.maxSkewSeconds ?? 300;
        if (Math.abs(nowSeconds - tsSeconds) > maxSkew) {
          return { valid: false, reason: 'expired_webhook_timestamp' };
        }
      }
    }

    const payloadToSign = input.timestampHeader
      ? `${input.timestampHeader}.${input.rawBody}`
      : input.rawBody;

    const expectedHex = createHmac('sha256', secret).update(payloadToSign, 'utf8').digest('hex');

    const sigBuf = Buffer.from(normalizedSig.toLowerCase(), 'utf8');
    const expBuf = Buffer.from(expectedHex.toLowerCase(), 'utf8');
    if (sigBuf.length !== expBuf.length) {
      return { valid: false, reason: 'signature_mismatch' };
    }

    const ok = timingSafeEqual(sigBuf, expBuf);
    return ok ? { valid: true } : { valid: false, reason: 'signature_mismatch' };
  }

  computeWebhookSignature(rawBody: string, secret: string, timestamp?: string): string {
    const payloadToSign = timestamp ? `${timestamp}.${rawBody}` : rawBody;
    return `sha256=${createHmac('sha256', secret).update(payloadToSign, 'utf8').digest('hex')}`;
  }

  computeDidiWebhookSignature(rawBody: string, appSecret: string): string {
    return createHash('md5')
      .update(Buffer.from(rawBody, 'utf8'))
      .update(appSecret, 'utf8')
      .digest('hex');
  }

  mapInternalStatusTo99FoodAction(status: OrderOperationalStatus): string | null {
    return NINE9FOOD_ALLOWED_STATUS_MAP[status] ?? null;
  }

  mapExternalEventToInternalStatus(
    eventType: Inbound99FoodEventType,
  ): OrderOperationalStatus | null {
    switch (eventType) {
      case 'ORDER_CREATED':
        return 'pending';
      case 'ORDER_CONFIRMED':
        return 'accepted';
      case 'ORDER_PREPARING':
        return 'preparing';
      case 'ORDER_READY':
        return 'ready';
      case 'ORDER_DISPATCHED':
        return 'dispatched';
      case 'ORDER_DELIVERED':
        return 'delivered';
      case 'ORDER_CANCELLED':
        return 'canceled';
      default:
        return null;
    }
  }

  async getAuthorizationUrl(
    input: {
      appShopId: string;
      state: string;
      environment?: IntegrationEnvironment;
    },
    fetchFn: typeof fetch = fetch,
  ): Promise<{
    ok: boolean;
    simulated: boolean;
    authorizationUrl?: string;
    errorMessage?: string;
  }> {
    const { appId } = this.getPlatformCredentials();
    if (!appId) {
      const simulatedUrl = `https://developer-food.99app.com/pt-BR/authorize?app_shop_id=${encodeURIComponent(
        input.appShopId,
      )}&state=${encodeURIComponent(input.state)}&mode=local_simulation`;
      return {
        ok: true,
        simulated: true,
        authorizationUrl: simulatedUrl,
      };
    }

    const baseUrl = this.getAuthorizationBaseUrl(input.environment ?? 'sandbox');
    try {
      const response = await fetchFn(`${baseUrl}/v1/auth/authorizationpage/getUrl`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'x-correlation-id': input.state,
        },
        body: `{"app_id":${this.jsonIdentifier(appId)}}`,
        signal: AbortSignal.timeout(8000),
      });

      const raw = await response.text();
      const record = this.parseLosslessJson(raw);
      const nestedData = this.asRecord(record?.data);
      const url =
        typeof record?.data === 'string'
          ? record.data.trim()
          : typeof nestedData?.url === 'string'
            ? nestedData.url.trim()
            : null;

      if (!response.ok || record?.errno !== 0 || !url) {
        return {
          ok: false,
          simulated: false,
          errorMessage:
            typeof record?.errmsg === 'string' && record.errmsg.trim()
              ? `99Food recusou geração do link (${record.errmsg.trim()}).`
              : `Falha ao gerar link oficial na 99Food (HTTP ${response.status}).`,
        };
      }

      return {
        ok: true,
        simulated: false,
        authorizationUrl: url,
      };
    } catch (err) {
      return {
        ok: false,
        simulated: false,
        errorMessage:
          err instanceof Error
            ? `Erro ao comunicar com 99Food para gerar link: ${err.message}`
            : 'Erro ao gerar link de autorização na 99Food.',
      };
    }
  }

  async getAuthorizedShops(
    input: { environment?: IntegrationEnvironment } = {},
    fetchFn: typeof fetch = fetch,
  ): Promise<{
    ok: boolean;
    simulated: boolean;
    shops: Nine9FoodAuthorizedShop[];
    errorCode?: string;
    errorMessage?: string;
  }> {
    const { appId, appSecret } = this.getPlatformCredentials();
    if (!appId || !appSecret) {
      return {
        ok: true,
        simulated: true,
        shops: [],
      };
    }

    const baseUrl = this.getAuthorizationBaseUrl(input.environment ?? 'sandbox');
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const sign = this.signParameters({ app_id: appId, timestamp }, appSecret);

    try {
      const response = await fetchFn(`${baseUrl}/v3/auth/authorization/getAuthorizedShops`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: `{"app_id":${this.jsonIdentifier(appId)},"timestamp":${timestamp},"sign":${JSON.stringify(sign)}}`,
        signal: AbortSignal.timeout(8000),
      });

      const raw = await response.text();
      const payload = this.parseLosslessJson(raw);
      const data = this.asRecord(payload?.data);
      const nestedData = this.asRecord(data?.data);
      const rawList = Array.isArray(data?.shops)
        ? data.shops
        : Array.isArray(nestedData?.shops)
          ? nestedData.shops
          : Array.isArray(payload?.data)
            ? payload.data
            : null;

      if (!response.ok) {
        return {
          ok: false,
          simulated: false,
          shops: [],
          errorCode: 'PROVIDER_AUTHORIZATION_UNAVAILABLE',
          errorMessage: `Falha ao consultar lojas autorizadas na 99Food (HTTP ${response.status}).`,
        };
      }

      if (payload?.errno !== 0 && payload?.errno !== '0') {
        const isRateLimit = payload?.errno === 10005 || payload?.errno === '10005';
        return {
          ok: false,
          simulated: false,
          shops: [],
          errorCode: isRateLimit ? 'PROVIDER_RATE_LIMITED' : 'PROVIDER_AUTHORIZATION_REJECTED',
          errorMessage: isRateLimit
            ? 'Limite temporário de consultas à 99Food atingido. Aguarde alguns segundos e tente novamente.'
            : 'Não foi possível consultar as lojas autorizadas na 99Food.',
        };
      }

      if (!rawList) {
        return {
          ok: false,
          simulated: false,
          shops: [],
          errorCode: 'INVALID_AUTHORIZED_SHOP_RESPONSE',
          errorMessage: 'Resposta inesperada da 99Food ao listar estabelecimentos autorizados.',
        };
      }

      const shops: Nine9FoodAuthorizedShop[] = [];
      for (const entry of rawList) {
        const row = this.asRecord(entry);
        const shopId =
          typeof row?.shop_id === 'string' && row.shop_id.trim()
            ? row.shop_id.trim()
            : typeof row?.shop_id === 'number' && Number.isSafeInteger(row.shop_id)
              ? String(row.shop_id)
              : null;
        if (!shopId) continue;
        const shopName =
          typeof row?.shop_name === 'string' && row.shop_name.trim() ? row.shop_name.trim() : null;
        const boundFlag = row?.bound_flag === 0 || row?.bound_flag === 1 ? row.bound_flag : null;
        const appShopId =
          typeof row?.app_shop_id === 'string' && row.app_shop_id.trim()
            ? row.app_shop_id.trim()
            : null;
        shops.push({ shopId, shopName, boundFlag, appShopId });
      }

      return { ok: true, simulated: false, shops };
    } catch (err) {
      return {
        ok: false,
        simulated: false,
        shops: [],
        errorCode: 'PROVIDER_AUTHORIZATION_UNAVAILABLE',
        errorMessage:
          err instanceof Error
            ? `Erro ao consultar estabelecimentos autorizados: ${err.message}`
            : 'Erro ao consultar estabelecimentos autorizados na 99Food.',
      };
    }
  }

  async bindShop(
    input: {
      appShopId: string;
      shopId: string;
      environment?: IntegrationEnvironment;
    },
    fetchFn: typeof fetch = fetch,
  ): Promise<Nine9FoodBindShopResult> {
    const { appId, appSecret } = this.getPlatformCredentials();
    if (!appId || !appSecret) {
      return {
        ok: true,
        shopId: input.shopId,
        shopName: null,
        authToken: `sim_shop_${input.appShopId.slice(0, 8)}_${Date.now()}`,
        tokenExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      };
    }

    const baseUrl = this.getAuthorizationBaseUrl(input.environment ?? 'sandbox');
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const sign = this.signParameters(
      {
        app_id: appId,
        shop_infos: [{ shop_id: input.shopId, app_shop_id: input.appShopId }],
        timestamp,
      },
      appSecret,
    );

    const body = `{"app_id":${this.jsonIdentifier(appId)},"timestamp":${timestamp},"sign":${JSON.stringify(
      sign,
    )},"shop_infos":[{"shop_id":${this.jsonIdentifier(input.shopId)},"app_shop_id":${JSON.stringify(
      input.appShopId,
    )}}]}`;

    try {
      const response = await fetchFn(`${baseUrl}/v3/auth/authorization/shopBind`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body,
        signal: AbortSignal.timeout(8000),
      });

      const raw = await response.text();
      const payload = this.parseLosslessJson(raw);
      const data = this.asRecord(payload?.data);
      const successList = Array.isArray(data?.success_list) ? data.success_list : null;

      if (!response.ok || (payload?.errno !== 0 && payload?.errno !== '0') || !successList) {
        return {
          ok: false,
          providerErrno: typeof payload?.errno === 'number' ? payload.errno : null,
          errorCode: 'SHOP_BIND_FAILED',
          errorMessage: 'A 99Food não confirmou o vínculo do estabelecimento.',
        };
      }

      const matched = successList
        .map((item) => this.asRecord(item))
        .find((row) => {
          const sid =
            typeof row?.shop_id === 'string'
              ? row.shop_id.trim()
              : typeof row?.shop_id === 'number'
                ? String(row.shop_id)
                : '';
          return sid === input.shopId;
        });

      const authToken = typeof matched?.auth_token === 'string' ? matched.auth_token.trim() : '';
      const tokenExpiresAt = this.parseExpirationIso(matched?.token_expiration_time);
      const shopName =
        typeof matched?.shop_name === 'string' && matched.shop_name.trim()
          ? matched.shop_name.trim()
          : null;

      if (!matched || !authToken || !tokenExpiresAt) {
        return {
          ok: false,
          errorCode: 'INVALID_SHOP_BIND_RESPONSE',
          errorMessage: 'A 99Food confirmou o vínculo, mas não retornou um token de operação válido.',
        };
      }

      return {
        ok: true,
        shopId: input.shopId,
        shopName,
        authToken,
        tokenExpiresAt,
      };
    } catch (err) {
      return {
        ok: false,
        errorCode: 'SHOP_BIND_UNAVAILABLE',
        errorMessage:
          err instanceof Error
            ? `Erro ao vincular estabelecimento na 99Food: ${err.message}`
            : 'Erro ao vincular estabelecimento na 99Food.',
      };
    }
  }

  async getOrRefreshShopAuthToken(
    input: {
      appShopId: string;
      environment?: IntegrationEnvironment;
    },
    fetchFn: typeof fetch = fetch,
  ): Promise<{
    ok: boolean;
    authToken?: string;
    tokenExpiresAt?: string;
    errorCode?: string;
    errorMessage?: string;
  }> {
    const { appId, appSecret } = this.getPlatformCredentials();
    if (!appId || !appSecret) {
      return {
        ok: true,
        authToken: `sim_shop_${input.appShopId.slice(0, 8)}`,
        tokenExpiresAt: new Date(Date.now() + 3600 * 1000).toISOString(),
      };
    }

    const baseUrl = this.getBaseUrl(input.environment ?? 'sandbox');
    const callTokenEndpoint = async (path: '/v1/auth/authtoken/get' | '/v1/auth/authtoken/refresh') => {
      const url = new URL(`${baseUrl}${path}`);
      url.searchParams.set('app_id', appId);
      url.searchParams.set('app_secret', appSecret);
      url.searchParams.set('app_shop_id', input.appShopId);
      const res = await fetchFn(url.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      return { res, json };
    };

    try {
      let attempt = await callTokenEndpoint('/v1/auth/authtoken/get');
      if (attempt.json?.errno === 10102) {
        await callTokenEndpoint('/v1/auth/authtoken/refresh');
        attempt = await callTokenEndpoint('/v1/auth/authtoken/get');
      }

      if (!attempt.res.ok || attempt.json?.errno !== 0) {
        const errno = attempt.json?.errno;
        const code =
          errno === 10101
            ? 'AUTH_TOKEN_NOT_AVAILABLE'
            : errno === 10102
              ? 'AUTH_TOKEN_EXPIRED'
              : errno === 10103
                ? 'TOKEN_REFRESH_FAILED'
                : 'SHOP_AUTH_REJECTED';
        return {
          ok: false,
          errorCode: code,
          errorMessage:
            code === 'AUTH_TOKEN_NOT_AVAILABLE'
              ? 'A 99Food ainda não disponibilizou o token da loja. Conclua a autorização e tente novamente.'
              : 'Não foi possível validar o token da loja na 99Food.',
        };
      }

      const data = this.asRecord(attempt.json?.data);
      const token = typeof data?.auth_token === 'string' ? data.auth_token.trim() : '';
      const exp =
        this.parseExpirationIso(data?.token_expiration_time) ??
        new Date(Date.now() + 3600 * 1000).toISOString();

      if (!token) {
        return {
          ok: false,
          errorCode: 'INVALID_AUTH_TOKEN_RESPONSE',
          errorMessage: 'A 99Food retornou um token de loja vazio ou inválido.',
        };
      }

      return { ok: true, authToken: token, tokenExpiresAt: exp };
    } catch (err) {
      return {
        ok: false,
        errorCode: 'PROVIDER_AUTH_UNAVAILABLE',
        errorMessage:
          err instanceof Error
            ? `Erro ao consultar token da loja na 99Food: ${err.message}`
            : 'Erro ao consultar token da loja na 99Food.',
      };
    }
  }

  async obtainOAuthToken(
    creds: Nine9FoodConnectionCredentials,
    fetchFn: typeof fetch = fetch,
  ): Promise<Nine9FoodOAuthResult> {
    if (creds.mode === 'sandbox_simulation') {
      return {
        ok: true,
        simulated: true,
        accessToken: `sim_99food_${creds.id.slice(0, 8)}`,
        expiresInSeconds: 3600,
      };
    }

    const platform = this.getPlatformCredentials();
    if (platform.appId && platform.appSecret) {
      const shopRes = await this.getOrRefreshShopAuthToken(
        { appShopId: creds.appShopId || creds.id, environment: creds.environment },
        fetchFn,
      );
      if (shopRes.ok && shopRes.authToken) {
        return {
          ok: true,
          simulated: false,
          accessToken: shopRes.authToken,
          expiresInSeconds: 3600,
        };
      }
      return {
        ok: false,
        simulated: false,
        errorMessage: shopRes.errorMessage,
      };
    }

    if (!creds.clientId || !creds.clientSecret) {
      return {
        ok: false,
        simulated: false,
        errorMessage: 'Credenciais globais 99Food da plataforma não configuradas no ambiente do backend.',
      };
    }

    const baseUrl = this.getBaseUrl(creds.environment);
    try {
      const url = new URL(`${baseUrl}/v1/auth/authtoken/get`);
      url.searchParams.set('app_id', creds.clientId);
      url.searchParams.set('app_secret', creds.clientSecret);
      url.searchParams.set('app_shop_id', creds.externalStoreId || creds.id);
      const response = await fetchFn(url.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });

      if (!response.ok) {
        return {
          ok: false,
          simulated: false,
          errorMessage: `Falha na autenticação 99Food (HTTP ${response.status})`,
        };
      }

      const json = (await response.json()) as {
        errno?: number;
        data?: { auth_token?: string };
        access_token?: string;
        expires_in?: number;
      };
      const token = json?.data?.auth_token || json?.access_token;
      if (!token) {
        return {
          ok: false,
          simulated: false,
          errorMessage: 'Resposta 99Food sem auth_token válido',
        };
      }

      return {
        ok: true,
        simulated: false,
        accessToken: token,
        expiresInSeconds: Number(json.expires_in ?? 3600),
      };
    } catch (err) {
      return {
        ok: false,
        simulated: false,
        errorMessage:
          err instanceof Error
            ? `Erro de comunicação ao autenticar na 99Food: ${err.message}`
            : 'Erro desconhecido ao autenticar na 99Food',
      };
    }
  }

  async dispatchOrderStatusSync(
    creds: Nine9FoodConnectionCredentials,
    input: {
      externalOrderId: string;
      internalStatus: OrderOperationalStatus;
      reason?: string;
    },
    fetchFn: typeof fetch = fetch,
  ): Promise<Nine9FoodDispatchResult> {
    const action = this.mapInternalStatusTo99FoodAction(input.internalStatus);
    if (!action) {
      return {
        ok: true,
        simulated: creds.mode === 'sandbox_simulation',
        externalAction: null,
      };
    }

    if (creds.mode === 'sandbox_simulation') {
      return {
        ok: true,
        simulated: true,
        externalAction: action,
        httpStatus: 202,
      };
    }

    let token = creds.oauthAccessToken;
    if (!token) {
      const oauth = await this.obtainOAuthToken(creds, fetchFn);
      if (!oauth.ok || !oauth.accessToken) {
        return {
          ok: false,
          simulated: false,
          externalAction: action,
          errorMessage: oauth.errorMessage ?? 'Token da loja 99Food indisponível',
        };
      }
      token = oauth.accessToken;
    }

    const baseUrl = this.getBaseUrl(creds.environment);
    try {
      let response: Response;
      if (input.internalStatus === 'accepted') {
        const body = /^\d+$/.test(input.externalOrderId)
          ? `{"auth_token":${JSON.stringify(token)},"order_id":${input.externalOrderId}}`
          : JSON.stringify({ auth_token: token, order_id: input.externalOrderId });
        response = await fetchFn(`${baseUrl}/v1/order/order/confirm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body,
          signal: AbortSignal.timeout(8000),
        });
      } else if (input.internalStatus === 'ready') {
        const url = new URL(`${baseUrl}/v1/order/order/ready`);
        url.searchParams.set('auth_token', token);
        url.searchParams.set('order_id', input.externalOrderId);
        response = await fetchFn(url.toString(), {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(8000),
        });
      } else if (input.internalStatus === 'delivered') {
        const url = new URL(`${baseUrl}/v1/order/order/delivered`);
        url.searchParams.set('auth_token', token);
        url.searchParams.set('order_id', input.externalOrderId);
        response = await fetchFn(url.toString(), {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(8000),
        });
      } else {
        // 'preparing', 'dispatched', 'canceled' não possuem endpoint nativo direto no contrato V1 básico
        return {
          ok: true,
          simulated: false,
          externalAction: action,
          httpStatus: 200,
        };
      }

      if (!response.ok) {
        return {
          ok: false,
          simulated: false,
          externalAction: action,
          httpStatus: response.status,
          errorMessage: `99Food retornou HTTP ${response.status} ao sincronizar ação ${action}`,
        };
      }

      if (response.status !== 204) {
        const raw = await response.text().catch(() => '');
        const payload = this.parseLosslessJson(raw);
        if (payload && typeof payload.errno === 'number' && payload.errno !== 0) {
          return {
            ok: false,
            simulated: false,
            externalAction: action,
            httpStatus: response.status,
            errorMessage: `99Food recusou sincronização (${String(payload.errmsg || payload.errno)})`,
          };
        }
      }

      return {
        ok: true,
        simulated: false,
        externalAction: action,
        httpStatus: response.status,
      };
    } catch (err) {
      return {
        ok: false,
        simulated: false,
        externalAction: action,
        errorMessage:
          err instanceof Error
            ? `Falha temporária ao sincronizar 99Food: ${err.message}`
            : 'Falha de rede ao sincronizar status na 99Food',
      };
    }
  }

  async pollRemoteEvents(
    creds: Nine9FoodConnectionCredentials,
    fetchFn: typeof fetch = fetch,
  ): Promise<{
    ok: boolean;
    simulated: boolean;
    events: Array<Record<string, unknown>>;
    errorMessage?: string;
  }> {
    if (creds.mode === 'sandbox_simulation') {
      return {
        ok: true,
        simulated: true,
        events: [],
      };
    }

    let token = creds.oauthAccessToken;
    if (!token) {
      const oauth = await this.obtainOAuthToken(creds, fetchFn);
      if (!oauth.ok || !oauth.accessToken) {
        return {
          ok: false,
          simulated: false,
          events: [],
          errorMessage: oauth.errorMessage ?? 'Token indisponível durante polling 99Food',
        };
      }
      token = oauth.accessToken;
    }

    const baseUrl = this.getBaseUrl(creds.environment);
    try {
      const res = await fetchFn(`${baseUrl}/v4/opendelivery/v1/events:polling`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(8000),
      });

      if (res.status === 204) {
        return { ok: true, simulated: false, events: [] };
      }

      if (!res.ok) {
        return {
          ok: false,
          simulated: false,
          events: [],
          errorMessage: `Polling 99Food falhou com HTTP ${res.status}`,
        };
      }

      const raw = (await res.json()) as unknown;
      const list = Array.isArray(raw) ? raw : [];
      const ackIds = list
        .map((item: any) => item?.id || item?.eventId)
        .filter((val): val is string => typeof val === 'string' && val.length > 0);

      if (ackIds.length > 0) {
        await fetchFn(`${baseUrl}/v4/opendelivery/v1/events/acknowledgment`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(ackIds.map((id) => ({ id }))),
          signal: AbortSignal.timeout(8000),
        }).catch(() => undefined);
      }

      return {
        ok: true,
        simulated: false,
        events: list as Array<Record<string, unknown>>,
      };
    } catch (err) {
      return {
        ok: false,
        simulated: false,
        events: [],
        errorMessage:
          err instanceof Error ? `Erro no polling 99Food: ${err.message}` : 'Erro no polling 99Food',
      };
    }
  }

  async syncStoreAvailability(
    creds: Nine9FoodConnectionCredentials,
    _storeOpen: boolean,
    fetchFn: typeof fetch = fetch,
  ): Promise<{ ok: boolean; simulated: boolean; errorMessage?: string }> {
    if (creds.mode === 'sandbox_simulation') {
      return { ok: true, simulated: true };
    }

    let token = creds.oauthAccessToken;
    if (!token) {
      const oauth = await this.obtainOAuthToken(creds, fetchFn);
      if (!oauth.ok || !oauth.accessToken) {
        return { ok: false, simulated: false, errorMessage: oauth.errorMessage };
      }
      token = oauth.accessToken;
    }

    const baseUrl = this.getBaseUrl(creds.environment);
    const url = new URL(`${baseUrl}/v1/shop/shop/detail`);
    url.searchParams.set('auth_token', token);
    try {
      const res = await fetchFn(url.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) {
        return {
          ok: false,
          simulated: false,
          errorMessage: `99Food retornou HTTP ${res.status} ao verificar status da loja`,
        };
      }
      return { ok: true, simulated: false };
    } catch (err) {
      return {
        ok: false,
        simulated: false,
        errorMessage: err instanceof Error ? err.message : 'Erro ao consultar loja 99Food',
      };
    }
  }

  async verifyStoreAuthorization(
    creds: Nine9FoodConnectionCredentials,
    fetchFn: typeof fetch = fetch,
  ): Promise<{ authorized: boolean; simulated: boolean; errorMessage?: string }> {
    if (creds.mode === 'sandbox_simulation') {
      return {
        authorized: Boolean(creds.externalStoreId),
        simulated: true,
        errorMessage: creds.externalStoreId
          ? undefined
          : 'Vincule um estabelecimento para concluir a simulação local.',
      };
    }

    if (!creds.externalStoreId) {
      return {
        authorized: false,
        simulated: false,
        errorMessage: 'Aguardando vinculação do estabelecimento autorizado na 99Food.',
      };
    }

    if (!creds.oauthAccessToken) {
      return {
        authorized: false,
        simulated: false,
        errorMessage: 'Token da loja ausente para validar autorização.',
      };
    }

    const res = await this.syncStoreAvailability(creds, true, fetchFn);
    if (!res.ok) {
      return {
        authorized: false,
        simulated: false,
        errorMessage: res.errorMessage,
      };
    }
    return { authorized: true, simulated: false };
  }

  /**
   * Extrai identificadores externos estáveis de um item de pedido da 99Food.
   *
   * Nos payloads nativos da 99Food (`https://openapi.99food.com`), `app_item_id`
   * e `sku_id` / `app_spu_id` representam os códigos externos configurados pelo
   * estabelecimento no cardápio. Nunca recorre a matching aproximado por nome.
   */
  extractExternalItemCodes(rawItem: Record<string, unknown>): {
    productCode: string | null;
    variantCode: string | null;
    snapshotExternalId: string | null;
  } {
    const readCode = (keys: string[]): string | null => {
      for (const k of keys) {
        const val = rawItem[k];
        if (typeof val === 'string' && val.trim()) return val.trim();
        if (typeof val === 'number' && Number.isFinite(val)) return String(val);
      }
      return null;
    };

    const productCode = readCode([
      'app_item_id',
      'app_spu_id',
      'externalProductId',
      'externalCode',
      'item_id',
    ]);
    const variantCode = readCode([
      'externalVariantId',
      'sku',
      'app_sku_id',
      'sku_id',
      'app_item_id',
    ]);
    const snapshotExternalId = variantCode ?? productCode ?? readCode(['item_id']);

    return {
      productCode,
      variantCode:
        variantCode && productCode && variantCode === productCode && !rawItem.externalVariantId && !rawItem.sku && !rawItem.sku_id && !rawItem.app_sku_id
          ? null
          : variantCode,
      snapshotExternalId,
    };
  }
}

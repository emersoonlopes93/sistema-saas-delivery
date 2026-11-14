import { Injectable } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  IntegrationEnvironment,
  IntegrationOperationMode,
  NINE9FOOD_ALLOWED_STATUS_MAP,
  OrderOperationalStatus,
} from '@saas/contracts';

export interface Nine9FoodConnectionCredentials {
  id: string;
  environment: IntegrationEnvironment;
  mode: IntegrationOperationMode;
  externalStoreId: string | null;
  clientId: string | null;
  clientSecret: string | null;
  webhookSecret: string | null;
  oauthAccessToken: string | null;
  oauthTokenExpiresAt: string | null;
}

export interface VerifyWebhookInput {
  rawBody: string;
  signatureHeader?: string;
  timestampHeader?: string;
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
 * Adaptador oficial Hub -> 99Food Open Platform / Open Delivery.
 * Documentação pública consultada: https://developer-food.99app.com/pt-BR/home
 *
 * Separa explicitamente o modo local/simulação (`sandbox_simulation`) da comunicação
 * HTTP autenticada real (`live_api`), sem forjar conexão produtiva sem credenciais válidas.
 */
@Injectable()
export class Nine9FoodAdapter {
  private readonly defaultBaseUrl =
    process.env.NINE9FOOD_OPENPLATFORM_BASE_URL || 'https://openplatform.99app.com';

  getBaseUrl(environment: IntegrationEnvironment): string {
    if (environment === 'sandbox' && process.env.NINE9FOOD_SANDBOX_BASE_URL) {
      return process.env.NINE9FOOD_SANDBOX_BASE_URL;
    }
    return this.defaultBaseUrl;
  }

  verifyWebhookSignature(input: VerifyWebhookInput): {
    valid: boolean;
    reason?: string;
  } {
    const secret = input.secret?.trim();
    if (!secret) {
      return { valid: false, reason: 'webhook_secret_not_configured' };
    }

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

  async obtainOAuthToken(
    creds: Nine9FoodConnectionCredentials,
    fetchFn: typeof fetch = fetch,
  ): Promise<Nine9FoodOAuthResult> {
    if (!creds.clientId || !creds.clientSecret) {
      return {
        ok: false,
        simulated: creds.mode === 'sandbox_simulation',
        errorMessage: 'Client ID e Client Secret da 99Food não configurados.',
      };
    }

    if (creds.mode === 'sandbox_simulation') {
      return {
        ok: true,
        simulated: true,
        accessToken: `sim_99food_${creds.id.slice(0, 8)}`,
        expiresInSeconds: 3600,
      };
    }

    const baseUrl = this.getBaseUrl(creds.environment).replace(/\/$/, '');
    const tokenUrl = `${baseUrl}/v1/oauth/token`;
    try {
      const response = await fetchFn(tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: creds.clientId,
          client_secret: creds.clientSecret,
        }).toString(),
        signal: AbortSignal.timeout(8000),
      });

      if (!response.ok) {
        return {
          ok: false,
          simulated: false,
          errorMessage: `Falha OAuth 99Food (HTTP ${response.status})`,
        };
      }

      const json = (await response.json()) as {
        access_token?: string;
        expires_in?: number;
      };
      if (!json.access_token) {
        return {
          ok: false,
          simulated: false,
          errorMessage: 'Resposta OAuth 99Food sem access_token',
        };
      }

      return {
        ok: true,
        simulated: false,
        accessToken: json.access_token,
        expiresInSeconds: Number(json.expires_in ?? 3600),
      };
    } catch (err) {
      return {
        ok: false,
        simulated: false,
        errorMessage:
          err instanceof Error
            ? `Erro de comunicação OAuth 99Food: ${err.message}`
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

    if (!creds.oauthAccessToken && (!creds.clientId || !creds.clientSecret)) {
      return {
        ok: false,
        simulated: false,
        externalAction: action,
        errorMessage: 'Credenciais OAuth 99Food ausentes para envio em modo live_api.',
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
          errorMessage: oauth.errorMessage ?? 'Token OAuth indisponível',
        };
      }
      token = oauth.accessToken;
    }

    const baseUrl = this.getBaseUrl(creds.environment).replace(/\/$/, '');
    const endpoint = `${baseUrl}/v1/orders/${encodeURIComponent(input.externalOrderId)}/${action}`;
    try {
      const response = await fetchFn(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(
          input.internalStatus === 'canceled' && input.reason
            ? { cancellationReason: input.reason }
            : {},
        ),
        signal: AbortSignal.timeout(8000),
      });

      if (!response.ok) {
        return {
          ok: false,
          simulated: false,
          externalAction: action,
          httpStatus: response.status,
          errorMessage: `99Food retornou HTTP ${response.status} ao sincronizar ação ${action}`,
        };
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
          errorMessage: oauth.errorMessage ?? 'Falha OAuth durante polling 99Food',
        };
      }
      token = oauth.accessToken;
    }

    const baseUrl = this.getBaseUrl(creds.environment).replace(/\/$/, '');
    try {
      const res = await fetchFn(`${baseUrl}/v1/events:polling`, {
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
        await fetchFn(`${baseUrl}/v1/events/acknowledgment`, {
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
    storeOpen: boolean,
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

    const baseUrl = this.getBaseUrl(creds.environment).replace(/\/$/, '');
    try {
      const res = await fetchFn(
        `${baseUrl}/v1/merchants/${encodeURIComponent(creds.externalStoreId ?? '')}/status`,
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ state: storeOpen ? 'OPEN' : 'CLOSED' }),
          signal: AbortSignal.timeout(8000),
        },
      );
      if (!res.ok) {
        return {
          ok: false,
          simulated: false,
          errorMessage: `99Food retornou HTTP ${res.status} ao atualizar disponibilidade da loja`,
        };
      }
      return {
        ok: true,
        simulated: false,
        errorMessage: undefined,
      };
    } catch (err) {
      return {
        ok: false,
        simulated: false,
        errorMessage: err instanceof Error ? err.message : 'Erro ao atualizar disponibilidade 99Food',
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
          : 'Informe o externalStoreId para concluir a simulação local.',
      };
    }

    if (!creds.externalStoreId) {
      return {
        authorized: false,
        simulated: false,
        errorMessage: 'OAuth validado, porém externalStoreId da loja ainda não foi vinculado.',
      };
    }

    if (!creds.oauthAccessToken) {
      return {
        authorized: false,
        simulated: false,
        errorMessage: 'Token OAuth ausente para validar autorização da loja.',
      };
    }

    const baseUrl = this.getBaseUrl(creds.environment).replace(/\/$/, '');
    try {
      const res = await fetchFn(
        `${baseUrl}/v1/merchants/${encodeURIComponent(creds.externalStoreId)}/status`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${creds.oauthAccessToken}`,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(8000),
        },
      );

      if (res.status === 401 || res.status === 403) {
        return {
          authorized: false,
          simulated: false,
          errorMessage: `Loja ${creds.externalStoreId} ainda não autorizada na 99Food (HTTP ${res.status}).`,
        };
      }

      if (!res.ok) {
        return {
          authorized: false,
          simulated: false,
          errorMessage: `Falha ao verificar autorização da loja na 99Food (HTTP ${res.status}).`,
        };
      }

      return { authorized: true, simulated: false };
    } catch (err) {
      return {
        authorized: false,
        simulated: false,
        errorMessage:
          err instanceof Error
            ? `Erro ao verificar autorização da loja na 99Food: ${err.message}`
            : 'Erro ao verificar autorização da loja na 99Food',
      };
    }
  }
}


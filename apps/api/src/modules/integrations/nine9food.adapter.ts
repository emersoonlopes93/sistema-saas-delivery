import { ConflictException, Injectable } from '@nestjs/common';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { webhookVerificationTime } from '../../core/security/webhook-replay-context.js';
import {
  IntegrationEnvironment,
  IntegrationOperationMode,
  NINE9FOOD_ALLOWED_STATUS_MAP,
  OrderOperationalStatus,
} from '@saas/contracts';
import {
  extract99FoodStructuredFinancialBreakdown,
  Nine9FoodCentsParseResult,
  Nine9FoodFieldPresence,
  Nine9FoodFinancialComponentEvidence,
  Nine9FoodFinancialSource,
  Nine9FoodNormalizedPromotion,
  Nine9FoodOrderItemFinancialEvidence,
  Nine9FoodPromotionScope,
  Nine9FoodStructuredFinancialBreakdown,
  parseOfficialNonNegativeIntCents,
} from './nine9food-finance.js';

export type {
  Nine9FoodCentsParseResult,
  Nine9FoodFieldPresence,
  Nine9FoodFinancialComponentEvidence,
  Nine9FoodFinancialSource,
  Nine9FoodNormalizedPromotion,
  Nine9FoodOrderItemFinancialEvidence,
  Nine9FoodPromotionScope,
  Nine9FoodStructuredFinancialBreakdown,
};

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
  providerErrno?: number | null;
  tokenInvalid?: boolean;
  errorMessage?: string;
}

export interface Nine9FoodOAuthResult {
  ok: boolean;
  simulated: boolean;
  accessToken?: string;
  expiresInSeconds?: number;
  tokenExpiresAt?: string;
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

export interface Nine9FoodPollOptions {
  fromTime?: string | Date;
  eventTypes?: string[];
  correlationId?: string;
}

export interface Nine9FoodPollResult {
  ok: boolean;
  simulated: boolean;
  httpStatus?: number;
  events: Array<Record<string, unknown>>;
  errorCode?:
    | 'HTTP_401_UNAUTHORIZED'
    | 'OPENDELIVERY_JWT_REQUIRED'
    | 'HTTP_403_FORBIDDEN'
    | 'RATE_LIMITED'
    | 'UPSTREAM_5XX'
    | 'TIMEOUT'
    | 'INVALID_RESPONSE'
    | 'AUTH_FAILED';
  retryAfterSeconds?: number | null;
  errorMessage?: string;
}

export interface Nine9FoodNativeShopVerifyResult {
  ok: boolean;
  httpStatus?: number;
  errno?: number | null;
  errmsg?: string | null;
  shopId?: string | null;
  shopName?: string | null;
  tokenInvalid?: boolean;
}

export interface Nine9FoodAckEventInput {
  id: string;
  orderId?: string | null;
  eventType?: string | null;
}

export interface Nine9FoodNormalizedModifier {
  externalModifierOptionId: string;
  name: string;
  quantity: number;
  unitPriceCents: number;
}

export interface Nine9FoodNormalizedOrderItem {
  externalProductId: string;
  appItemId?: string | null;
  itemId?: string | null;
  sku?: string | null;
  externalVariantId?: string | null;
  name: string;
  variantName?: string | null;
  quantity: number;
  unitPriceCents: number;
  totalCents: number;
  notes?: string | null;
  modifiers: Nine9FoodNormalizedModifier[];
}

export interface Nine9FoodStructuredAddress {
  formatted?: string | null;
  street?: string | null;
  number?: string | null;
  complement?: string | null;
  neighborhood?: string | null;
  city?: string | null;
  state?: string | null;
  zipCode?: string | null;
  reference?: string | null;
  privacyProtected?: boolean;
  source?: string;
}

export interface Nine9FoodNormalizedOrderPayload {
  externalOrderId: string;
  displayId?: string | null;
  externalStatus?: string | null;
  fulfillmentType: 'delivery' | 'pickup';
  deliveryOwnership?: 'marketplace' | 'merchant' | 'unknown';
  deliveryOwnershipSource?: 'official_api' | 'webhook_event' | 'unavailable';
  deliveryOwnershipEvidence?: Record<string, unknown> | null;
  paymentType: 'platform_online' | 'store_cash' | 'store_pos_card' | 'unknown';
  paymentMethod: 'cash' | 'card' | 'pix';
  externalPaymentStatus?: 'paid' | 'pending' | 'unknown' | 'refund_pending' | 'refunded' | 'canceled';
  collectionResponsibility?: 'marketplace' | 'merchant' | 'unknown';
  refundConfirmed?: boolean;
  customerName: string;
  customerPhone?: string | null;
  deliveryAddressText?: string | null;
  deliveryAddressStructured?: Nine9FoodStructuredAddress | null;
  notes?: string | null;
  cancellationReason?: string | null;
  subtotalCents: number;
  deliveryFeeCents: number;
  storeChargedDeliveryPriceCents?: number | null;
  serviceFeeCents?: number | null;
  discountCents: number;
  merchantFundedDiscountCents?: number | null;
  platformFundedDiscountCents?: number | null;
  merchantItemDiscountCents?: number | null;
  platformItemDiscountCents?: number | null;
  merchantDeliverySubsidyCents?: number | null;
  platformDeliverySubsidyCents?: number | null;
  totalCents: number;
  reconstructedCustomerPayableCents?: number | null;
  customerPaidCents?: number | null;
  amountToCollectCents?: number | null;
  platformCommissionCents?: number | null;
  logisticsCostCents?: number | null;
  paymentProcessingFeeCents?: number | null;
  partialNetBeforeProcessingFeeCents?: number | null;
  expectedPayoutCents?: number | null;
  demonstratedPayoutCents?: number | null;
  confirmedPayoutCents?: number | null;
  platformFeeCents?: number | null;
  financialSnapshot?: Record<string, unknown> | null;
  financialBreakdown?: Nine9FoodStructuredFinancialBreakdown | null;
  items: Nine9FoodNormalizedOrderItem[];
}

export interface Parsed99FoodInboundEvent {
  kind:
    | 'order_event'
    | 'authorization_bind_status'
    | 'shop_status'
    | 'heartbeat'
    | 'informational_event';
  format: 'internal' | 'native_99food' | 'opendelivery';
  eventId: string;
  eventType: Inbound99FoodEventType;
  nativeType?: string | null;
  deliveryStatusCode?: string | null;
  deliveryOwnership?: 'marketplace' | 'merchant' | 'unknown';
  deliveryOwnershipEvidence?: Record<string, unknown> | null;
  courierArrivedAtStore?: boolean;
  isInformationalOrderEvent?: boolean;
  refundConfirmed?: boolean;
  occurredAt: string;
  appId?: string | null;
  appShopId?: string | null;
  appShopIDList?: string[];
  bindStatus?: string | null;
  externalStoreId?: string | null;
  externalOrderId?: string | null;
  needsOrderDetailFetch?: boolean;
  order?: Nine9FoodNormalizedOrderPayload | null;
  rawPayload: Record<string, unknown>;
}

export function readNine9FoodPlatformCredentials(): Nine9FoodPlatformCredentials {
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
    return readNine9FoodPlatformCredentials();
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

  private preserveLargeJsonIntegers(raw: string): string {
    const idKeys = new Set([
      'app_id',
      'app_shop_id',
      'order_id',
      'shop_id',
      'uid',
      'item_id',
      'app_item_id',
      'sku_id',
      'app_sku_id',
      'app_spu_id',
      'sub_item_id',
      'parent_id',
      'app_content_id',
      'content_id',
      'timestamp',
    ]);
    let out = '';
    let i = 0;
    let pendingKey: string | null = null;
    const containerStack: Array<{ type: '[' | '{'; key: string | null }> = [];

    while (i < raw.length) {
      const ch = raw[i];
      if (ch === '"') {
        let j = i + 1;
        while (j < raw.length) {
          if (raw[j] === '\\') {
            j += 2;
          } else if (raw[j] === '"') {
            j += 1;
            break;
          } else {
            j += 1;
          }
        }
        const strToken = raw.slice(i, j);
        out += strToken;
        let k = j;
        while (k < raw.length && /\s/.test(raw[k])) k += 1;
        if (raw[k] === ':') {
          try {
            pendingKey = String(JSON.parse(strToken));
          } catch {
            pendingKey = null;
          }
        } else {
          pendingKey = null;
        }
        i = j;
        continue;
      }

      if (ch === '{') {
        containerStack.push({ type: '{', key: pendingKey });
        pendingKey = null;
        out += ch;
        i += 1;
        continue;
      }

      if (ch === '[') {
        containerStack.push({ type: '[', key: pendingKey });
        pendingKey = null;
        out += ch;
        i += 1;
        continue;
      }

      if (ch === '}' || ch === ']') {
        containerStack.pop();
        pendingKey = null;
        out += ch;
        i += 1;
        continue;
      }

      if (ch === '-' || (ch >= '0' && ch <= '9')) {
        let j = i + (ch === '-' ? 1 : 0);
        while (j < raw.length && raw[j] >= '0' && raw[j] <= '9') j += 1;
        const next = raw[j];
        const isFloat = next === '.' || next === 'e' || next === 'E';
        const numToken = raw.slice(i, j);
        const digitCount = ch === '-' ? numToken.length - 1 : numToken.length;
        const activeArrayKey =
          containerStack.length > 0 && containerStack[containerStack.length - 1].type === '['
            ? containerStack[containerStack.length - 1].key
            : null;
        const activeKey = pendingKey ?? activeArrayKey;
        const isTargetId = Boolean(activeKey && idKeys.has(activeKey)) || activeArrayKey === 'appShopIDList';
        if (!isFloat && digitCount > 0 && (digitCount >= 16 || (isTargetId && activeKey !== 'timestamp') || (activeKey === 'timestamp' && digitCount >= 10))) {
          out += `"${numToken}"`;
        } else {
          out += numToken;
        }
        pendingKey = null;
        i = j;
        continue;
      }

      if (!/\s/.test(ch) && ch !== ':' && ch !== ',') {
        pendingKey = null;
      }
      out += ch;
      i += 1;
    }

    return out;
  }

  parseLosslessJsonValue(raw: string): unknown | null {
    if (!raw || !raw.trim()) return null;
    try {
      const preserved = this.preserveLargeJsonIntegers(raw);
      return JSON.parse(preserved) as unknown;
    } catch {
      return null;
    }
  }

  parseLosslessJson(raw: string): Record<string, unknown> | null {
    const parsed = this.parseLosslessJsonValue(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  }

  private asRecord(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }

  private readString(record: Record<string, unknown> | null, keys: string[]): string | null {
    if (!record) return null;
    for (const key of keys) {
      const val = record[key];
      if (typeof val === 'string' && val.trim()) return val.trim();
    }
    return null;
  }

  private readIdentifier(record: Record<string, unknown> | null, keys: string[]): string | null {
    if (!record) return null;
    for (const key of keys) {
      const val = record[key];
      if (typeof val === 'string' && val.trim()) return val.trim();
      if (typeof val === 'number' && Number.isSafeInteger(val)) return String(val);
    }
    return null;
  }

  private readIdentifiers(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    const ids = value.flatMap((entry) => {
      if (typeof entry === 'string' && entry.trim()) return [entry.trim()];
      if (typeof entry === 'number' && Number.isSafeInteger(entry)) return [String(entry)];
      return [];
    });
    return [...new Set(ids)];
  }

  private numberValue(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim()) {
      const parsed = Number(value.trim());
      return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
  }

  private toIntCents(value: unknown): number | null {
    const n = this.numberValue(value);
    return n === null ? null : Math.round(n);
  }

  private parseErrno(payload: Record<string, unknown> | null): number | null {
    if (!payload) return null;
    const val = payload.errno;
    if (typeof val === 'number' && Number.isInteger(val)) return val;
    if (typeof val === 'string' && /^-?\d+$/.test(val.trim())) return Number(val.trim());
    return null;
  }

  private composeCustomerDialPhone(
    rawPhone: string | null | undefined,
    rawIdentifier?: string | null,
  ): string | null {
    if (!rawPhone || this.isPrivacyProtectedName(rawPhone)) return null;
    const trimmed = rawPhone.trim();
    if (!trimmed) return null;
    const inlineMatch = trimmed.match(/^([^;,#]+)[;,#]\s*(\d{1,12})$/);
    if (inlineMatch) {
      return `${(inlineMatch[1] ?? '').trim()};${(inlineMatch[2] ?? '').trim()}`;
    }
    const idTrimmed = rawIdentifier && !this.isPrivacyProtectedName(rawIdentifier)
      ? rawIdentifier.trim()
      : '';
    if (/^\d{1,12}$/.test(idTrimmed)) {
      return `${trimmed};${idTrimmed}`;
    }
    return trimmed;
  }
  private isPrivacyProtectedName(value: string): boolean {
    const normalized = value.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
    return normalized === 'privacy protection' || normalized === 'privacy protected';
  }

  private unixTimestampToIso(value: string | null): string | null {
    if (!value || !/^\d+$/.test(value.trim())) return null;
    const rawNum = Number(value.trim());
    if (!Number.isFinite(rawNum)) return null;
    const d = new Date(rawNum > 10_000_000_000 ? rawNum : rawNum * 1000);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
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
        const nowSeconds = webhookVerificationTime();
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
      forceRefresh?: boolean;
      currentToken?: string | null;
    },
    fetchFn: typeof fetch = fetch,
  ): Promise<{
    ok: boolean;
    authToken?: string;
    tokenExpiresAt?: string;
    refreshed?: boolean;
    providerErrno?: number | null;
    errorCode?: string;
    errorMessage?: string;
  }> {
    const { appId, appSecret } = this.getPlatformCredentials();
    if (!appId || !appSecret) {
      return {
        ok: true,
        authToken: `sim_shop_${input.appShopId.slice(0, 8)}`,
        tokenExpiresAt: new Date(Date.now() + 3600 * 1000).toISOString(),
        refreshed: Boolean(input.forceRefresh),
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
      const rawText = await res.text().catch(() => '');
      const json = this.parseLosslessJson(rawText) ?? {};
      return { res, json };
    };

    try {
      let refreshed = false;
      let attempt = await callTokenEndpoint('/v1/auth/authtoken/get');
      let attemptErrno = this.parseErrno(attempt.json);
      let candidateToken = this.readString(this.asRecord(attempt.json?.data), ['auth_token']) ?? '';

      const shouldCallRefresh =
        attemptErrno === 10102 ||
        (Boolean(input.forceRefresh) &&
          (!attempt.res.ok ||
            attemptErrno !== 0 ||
            !candidateToken ||
            (Boolean(input.currentToken) && candidateToken === input.currentToken)));

      if (shouldCallRefresh && attemptErrno !== 10101) {
        const refreshRes = await callTokenEndpoint('/v1/auth/authtoken/refresh');
        const refreshErrno = this.parseErrno(refreshRes.json);
        refreshed = true;
        if (refreshRes.res.ok && refreshErrno === 0) {
          const refreshToken = this.readString(this.asRecord(refreshRes.json?.data), ['auth_token']);
          if (refreshToken) {
            attempt = refreshRes;
          } else {
            attempt = await callTokenEndpoint('/v1/auth/authtoken/get');
          }
        } else {
          // Mesmo que /refresh retorne erro não-fatal ou token já girado, reconsulta /get quando aplicável
          if (refreshErrno === 10103) {
            attempt = refreshRes;
          } else {
            attempt = await callTokenEndpoint('/v1/auth/authtoken/get');
          }
        }
        attemptErrno = this.parseErrno(attempt.json);
      } else if (input.forceRefresh && candidateToken && candidateToken !== input.currentToken) {
        refreshed = true;
      }

      if (!attempt.res.ok || attemptErrno !== 0) {
        const code =
          attemptErrno === 10101
            ? 'AUTH_TOKEN_NOT_AVAILABLE'
            : attemptErrno === 10102
              ? 'AUTH_TOKEN_EXPIRED'
              : attemptErrno === 10103
                ? 'TOKEN_REFRESH_FAILED'
                : 'SHOP_AUTH_REJECTED';
        return {
          ok: false,
          providerErrno: attemptErrno,
          errorCode: code,
          errorMessage:
            code === 'AUTH_TOKEN_NOT_AVAILABLE'
              ? 'A 99Food ainda não disponibilizou o token da loja. Conclua a autorização e tente novamente.'
              : 'Não foi possível validar o token da loja na 99Food.',
        };
      }

      const data = this.asRecord(attempt.json?.data);
      const token = this.readString(data, ['auth_token']) ?? '';
      const exp =
        this.parseExpirationIso(data?.token_expiration_time) ??
        new Date(Date.now() + 3600 * 1000).toISOString();

      if (!token) {
        return {
          ok: false,
          providerErrno: attemptErrno,
          errorCode: 'INVALID_AUTH_TOKEN_RESPONSE',
          errorMessage: 'A 99Food retornou um token de loja vazio ou inválido.',
        };
      }

      return { ok: true, authToken: token, tokenExpiresAt: exp, refreshed, providerErrno: 0 };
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
        tokenExpiresAt: new Date(Date.now() + 3600 * 1000).toISOString(),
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
          tokenExpiresAt: shopRes.tokenExpiresAt,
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
      url.searchParams.set('app_shop_id', creds.appShopId || creds.externalStoreId || creds.id);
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

      const raw = await response.text().catch(() => '');
      const json = this.parseLosslessJson(raw);
      const data = this.asRecord(json?.data);
      const token = this.readString(data, ['auth_token']) || this.readString(json, ['access_token']);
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
        expiresInSeconds: Number(json?.expires_in ?? 3600),
        tokenExpiresAt:
          this.parseExpirationIso(data?.token_expiration_time) ??
          new Date(Date.now() + Number(json?.expires_in ?? 3600) * 1000).toISOString(),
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
        const rawErr = await response.text().catch(() => '');
        const payload = this.parseLosslessJson(rawErr);
        const errno = this.parseErrno(payload);
        const tokenInvalid = response.status === 401 || errno === 10100 || errno === 10102;
        return {
          ok: false,
          simulated: false,
          externalAction: action,
          httpStatus: response.status,
          providerErrno: errno,
          tokenInvalid,
          errorMessage: `99Food retornou HTTP ${response.status} ao sincronizar ação ${action}`,
        };
      }

      if (response.status !== 204) {
        const raw = await response.text().catch(() => '');
        const payload = this.parseLosslessJson(raw);
        const errno = this.parseErrno(payload);
        if (errno !== null && errno !== 0) {
          const tokenInvalid = errno === 10100 || errno === 10102;
          return {
            ok: false,
            simulated: false,
            externalAction: action,
            httpStatus: response.status,
            providerErrno: errno,
            tokenInvalid,
            errorMessage: `99Food recusou sincronização (${String(payload?.errmsg || errno)})`,
          };
        }
      }

      return {
        ok: true,
        simulated: false,
        externalAction: action,
        httpStatus: response.status,
        providerErrno: 0,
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
    optionsOrFetchFn: Nine9FoodPollOptions | typeof fetch = {},
    maybeFetchFn?: typeof fetch,
  ): Promise<Nine9FoodPollResult> {
    const fetchFn =
      typeof optionsOrFetchFn === 'function' ? optionsOrFetchFn : (maybeFetchFn ?? fetch);
    const options: Nine9FoodPollOptions =
      typeof optionsOrFetchFn === 'function' ? {} : optionsOrFetchFn;

    if (creds.mode === 'sandbox_simulation') {
      return {
        ok: true,
        simulated: true,
        httpStatus: 204,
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
          errorCode: 'AUTH_FAILED',
          errorMessage: oauth.errorMessage ?? 'Token indisponível durante polling 99Food',
        };
      }
      token = oauth.accessToken;
    }

    const baseUrl = this.getBaseUrl(creds.environment);
    const eventTypes =
      options.eventTypes && options.eventTypes.length > 0
        ? options.eventTypes
        : [
            'CREATED',
            'CONFIRMED',
            'READY_FOR_PICKUP',
            'DISPATCHED',
            'DELIVERED',
            'CONCLUDED',
            'CANCELLATION_REQUESTED',
            'CANCELLATION_REQUEST_DENIED',
            'CANCELLED',
            'ORDER_CANCELLATION_REQUEST',
            'CANCELLED_DENIED',
          ];

    const fromTimeIso =
      options.fromTime instanceof Date
        ? options.fromTime.toISOString()
        : typeof options.fromTime === 'string' && options.fromTime.trim()
          ? options.fromTime.trim()
          : new Date(Date.now() - 5 * 60_000).toISOString();

    const query = new URLSearchParams();
    for (const et of eventTypes) {
      query.append('eventType', et);
    }
    query.set('fromTime', fromTimeIso);

    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    };
    if (options.correlationId) {
      headers['x-correlation-id'] = options.correlationId;
    }

    try {
      const res = await fetchFn(
        `${baseUrl}/v4/opendelivery/v1/events:polling?${query.toString()}`,
        {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(10000),
        },
      );

      if (res.status === 204) {
        return { ok: true, simulated: false, httpStatus: 204, events: [] };
      }

      const rawText = await res.text().catch(() => '');

      if (res.status === 401) {
        const isJwtSegmentError = /wrong number of segments/i.test(rawText);
        return {
          ok: false,
          simulated: false,
          httpStatus: 401,
          events: [],
          errorCode: isJwtSegmentError ? 'OPENDELIVERY_JWT_REQUIRED' : 'HTTP_401_UNAUTHORIZED',
          errorMessage: isJwtSegmentError
            ? 'Endpoint OpenDelivery (/v4/opendelivery/v1/events:polling) exige token JWT; aplicação configurada com auth_token nativo V1.'
            : '99Food recusou o token durante polling (HTTP 401)',
        };
      }

      if (res.status === 403) {
        return {
          ok: false,
          simulated: false,
          httpStatus: 403,
          events: [],
          errorCode: 'HTTP_403_FORBIDDEN',
          errorMessage: 'Permissão negada no polling 99Food (HTTP 403)',
        };
      }

      if (res.status === 429) {
        const retryAfterRaw = res.headers?.get?.('retry-after');
        let retryAfterSeconds: number | null = null;
        if (retryAfterRaw) {
          if (/^\d+$/.test(retryAfterRaw.trim())) {
            retryAfterSeconds = Number(retryAfterRaw.trim());
          } else {
            const parsedDate = Date.parse(retryAfterRaw);
            if (!Number.isNaN(parsedDate)) {
              retryAfterSeconds = Math.max(1, Math.ceil((parsedDate - Date.now()) / 1000));
            }
          }
        }
        return {
          ok: false,
          simulated: false,
          httpStatus: 429,
          retryAfterSeconds,
          events: [],
          errorCode: 'RATE_LIMITED',
          errorMessage: retryAfterSeconds
            ? `Limite de requisições no polling 99Food (HTTP 429). Aguarde ${retryAfterSeconds}s.`
            : 'Limite de requisições no polling 99Food (HTTP 429).',
        };
      }

      if (!res.ok) {
        return {
          ok: false,
          simulated: false,
          httpStatus: res.status,
          events: [],
          errorCode: res.status >= 500 ? 'UPSTREAM_5XX' : 'INVALID_RESPONSE',
          errorMessage: `Polling 99Food falhou com HTTP ${res.status}`,
        };
      }

      const parsed = this.parseLosslessJsonValue(rawText);
      if (!Array.isArray(parsed)) {
        return {
          ok: false,
          simulated: false,
          httpStatus: res.status,
          events: [],
          errorCode: 'INVALID_RESPONSE',
          errorMessage: 'Resposta de polling 99Food inválida (esperado array JSON).',
        };
      }

      const list = parsed.filter(
        (entry): entry is Record<string, unknown> =>
          typeof entry === 'object' && entry !== null && !Array.isArray(entry),
      );

      // IMPORTANTE: acknowledgment nunca é enviado aqui. Ele ocorre somente APÓS persistência durável no banco.
      return {
        ok: true,
        simulated: false,
        httpStatus: res.status,
        events: list,
      };
    } catch (err) {
      const isTimeout =
        err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      return {
        ok: false,
        simulated: false,
        events: [],
        errorCode: isTimeout ? 'TIMEOUT' : 'UPSTREAM_5XX',
        errorMessage:
          err instanceof Error ? `Erro no polling 99Food: ${err.message}` : 'Erro no polling 99Food',
      };
    }
  }

  async acknowledgeEvents(
    creds: Nine9FoodConnectionCredentials,
    events: Nine9FoodAckEventInput[],
    fetchFn: typeof fetch = fetch,
  ): Promise<{
    ok: boolean;
    acknowledgedCount: number;
    httpStatus?: number;
    tokenInvalid?: boolean;
    errorMessage?: string;
  }> {
    if (events.length === 0) {
      return { ok: true, acknowledgedCount: 0, httpStatus: 204 };
    }
    if (creds.mode === 'sandbox_simulation') {
      return { ok: true, acknowledgedCount: events.length, httpStatus: 202 };
    }

    const token = creds.oauthAccessToken;
    if (!token) {
      return {
        ok: false,
        acknowledgedCount: 0,
        tokenInvalid: true,
        errorMessage: 'Token da loja ausente para acknowledgment na 99Food',
      };
    }

    const baseUrl = this.getBaseUrl(creds.environment);
    let totalAcked = 0;

    try {
      for (let i = 0; i < events.length; i += 2000) {
        const batch = events.slice(i, i + 2000).map((ev) => ({
          id: ev.id,
          ...(ev.orderId ? { orderId: ev.orderId } : {}),
          ...(ev.eventType ? { eventType: ev.eventType } : {}),
        }));

        const res = await fetchFn(`${baseUrl}/v4/opendelivery/v1/events/acknowledgment`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(batch),
          signal: AbortSignal.timeout(8000),
        });

        if (res.status !== 202 && res.status !== 200 && res.status !== 204) {
          return {
            ok: false,
            acknowledgedCount: totalAcked,
            httpStatus: res.status,
            tokenInvalid: res.status === 401,
            errorMessage: `Falha no acknowledgment 99Food (HTTP ${res.status})`,
          };
        }
        totalAcked += batch.length;
      }

      return { ok: true, acknowledgedCount: totalAcked, httpStatus: 202 };
    } catch (err) {
      return {
        ok: false,
        acknowledgedCount: totalAcked,
        errorMessage:
          err instanceof Error
            ? `Erro no acknowledgment 99Food: ${err.message}`
            : 'Erro ao confirmar eventos na 99Food',
      };
    }
  }

  async verifyNativeShopToken(
    creds: Nine9FoodConnectionCredentials,
    fetchFn: typeof fetch = fetch,
  ): Promise<Nine9FoodNativeShopVerifyResult> {
    if (creds.mode === 'sandbox_simulation') {
      return {
        ok: true,
        httpStatus: 200,
        errno: 0,
        errmsg: 'ok',
        shopId: creds.externalStoreId ?? null,
        shopName: null,
        tokenInvalid: false,
      };
    }

    const token = creds.oauthAccessToken;
    if (!token) {
      return {
        ok: false,
        httpStatus: 401,
        errno: 10100,
        errmsg: 'missing_token',
        shopId: null,
        shopName: null,
        tokenInvalid: true,
      };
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
      const rawText = await res.text().catch(() => '');
      const payload = this.parseLosslessJson(rawText);
      const errno = this.parseErrno(payload);
      const data = this.asRecord(payload?.data);
      const shopInfo = this.asRecord(data?.shop) ?? data;
      const tokenInvalid = res.status === 401 || errno === 10100 || errno === 10102;

      if (res.ok && errno === 0) {
        return {
          ok: true,
          httpStatus: res.status,
          errno: 0,
          errmsg: this.readString(payload, ['errmsg']) ?? 'ok',
          shopId: this.readIdentifier(shopInfo, ['shop_id', 'shopId']),
          shopName: this.readString(shopInfo, ['shop_name', 'name']),
          tokenInvalid: false,
        };
      }

      return {
        ok: false,
        httpStatus: res.status,
        errno,
        errmsg: this.readString(payload, ['errmsg', 'message']) ?? `HTTP ${res.status}`,
        shopId: null,
        shopName: null,
        tokenInvalid,
      };
    } catch (err) {
      return {
        ok: false,
        errno: null,
        errmsg: err instanceof Error ? err.message : 'Erro ao validar token nativo 99Food',
        shopId: null,
        shopName: null,
        tokenInvalid: false,
      };
    }
  }

  async fetchOrderDetails(
    creds: Nine9FoodConnectionCredentials,
    externalOrderId: string,
    fetchFn: typeof fetch = fetch,
  ): Promise<{
    ok: boolean;
    httpStatus?: number;
    providerErrno?: number | null;
    tokenInvalid?: boolean;
    order?: Record<string, unknown>;
    errorMessage?: string;
  }> {
    if (creds.mode === 'sandbox_simulation') {
      return { ok: false, errorMessage: 'Detalhes remotos indisponíveis em simulação' };
    }

    const token = creds.oauthAccessToken;
    if (!token) {
      return {
        ok: false,
        tokenInvalid: true,
        providerErrno: 10100,
        errorMessage: 'Token da loja ausente para consultar detalhes do pedido',
      };
    }

    const baseUrl = this.getBaseUrl(creds.environment);
    const url = new URL(`${baseUrl}/v1/order/order/detail`);
    url.searchParams.set('auth_token', token);
    url.searchParams.set('order_id', externalOrderId);

    try {
      const res = await fetchFn(url.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      const rawText = await res.text().catch(() => '');
      const payload = this.parseLosslessJson(rawText);
      const errno = this.parseErrno(payload);
      const tokenInvalid = res.status === 401 || errno === 10100 || errno === 10102;

      if (!res.ok || errno !== 0 || !payload) {
        return {
          ok: false,
          httpStatus: res.status,
          providerErrno: errno,
          tokenInvalid,
          errorMessage:
            this.readString(payload, ['errmsg', 'message']) ??
            `Falha ao consultar pedido ${externalOrderId} na 99Food (HTTP ${res.status})`,
        };
      }

      const data = this.asRecord(payload.data);
      const orderObj =
        this.extractNativeOrder(data) ??
        this.asRecord(data?.order_info) ??
        this.asRecord(data?.order_detail) ??
        data ??
        payload;

      return {
        ok: true,
        httpStatus: res.status,
        providerErrno: 0,
        order: orderObj,
      };
    } catch (err) {
      return {
        ok: false,
        errorMessage:
          err instanceof Error
            ? `Erro de comunicação ao consultar detalhes do pedido ${externalOrderId}: ${err.message}`
            : `Erro ao consultar detalhes do pedido ${externalOrderId}`,
      };
    }
  }

  private extractNativeOrder(value: unknown, depth = 0): Record<string, unknown> | null {
    if (depth > 4) return null;
    if (Array.isArray(value)) {
      for (const entry of value) {
        const found = this.extractNativeOrder(entry, depth + 1);
        if (found) return found;
      }
      return null;
    }
    const record = this.asRecord(value);
    if (!record) return null;
    // Prioriza envelopes internos (`order_info`, `order_detail`) antes de wrappers externos (`data`)
    // pois em webhooks `orderNew` o wrapper `data` também possui `order_id`, porém `order_items` está em `order_info`.
    for (const key of ['order_info', 'order', 'order_detail', 'detail', 'data']) {
      const found = this.extractNativeOrder(record[key], depth + 1);
      if (found) return found;
    }
    if (
      this.readIdentifier(record, ['order_id']) ||
      Array.isArray(record.order_items) ||
      Array.isArray(record.items)
    ) {
      return record;
    }
    return null;
  }

  private mapNativePaymentFields(order: Record<string, unknown>): {
    paymentMethod: 'cash' | 'card' | 'pix';
    paymentType: 'platform_online' | 'store_cash' | 'store_pos_card' | 'unknown';
    externalPaymentStatus: 'paid' | 'pending' | 'unknown';
    collectionResponsibility: 'marketplace' | 'merchant' | 'unknown';
    payChannelCode: number | null;
    payTypeCode: number | null;
  } {
    const payChannel = this.numberValue(order.pay_channel);
    const payType = this.numberValue(order.pay_type);

    // `pay_channel` tem precedência semântica sobre `pay_type` na API oficial 99Food
    if (payChannel !== null) {
      if (payChannel === 153) {
        return {
          paymentMethod: 'cash',
          paymentType: 'store_cash',
          externalPaymentStatus: 'pending',
          collectionResponsibility: 'merchant',
          payChannelCode: payChannel,
          payTypeCode: payType,
        };
      }
      if (payChannel === 212 || payChannel === 280) {
        return {
          paymentMethod: 'pix',
          paymentType: 'platform_online',
          externalPaymentStatus: 'paid',
          collectionResponsibility: 'marketplace',
          payChannelCode: payChannel,
          payTypeCode: payType,
        };
      }
      if (payChannel === 154 || payChannel === 262 || payChannel === 263) {
        return {
          paymentMethod: 'card',
          paymentType: 'store_pos_card',
          externalPaymentStatus: 'pending',
          collectionResponsibility: 'merchant',
          payChannelCode: payChannel,
          payTypeCode: payType,
        };
      }
      if (payChannel === 150) {
        return {
          paymentMethod: 'card',
          paymentType: 'platform_online',
          externalPaymentStatus: 'paid',
          collectionResponsibility: 'marketplace',
          payChannelCode: payChannel,
          payTypeCode: payType,
        };
      }
    }

    if (payType === 2) {
      return {
        paymentMethod: 'cash',
        paymentType: 'store_cash',
        externalPaymentStatus: 'pending',
        collectionResponsibility: 'merchant',
        payChannelCode: payChannel,
        payTypeCode: payType,
      };
    }
    if (payType === 3) {
      return {
        paymentMethod: 'card',
        paymentType: 'store_pos_card',
        externalPaymentStatus: 'pending',
        collectionResponsibility: 'merchant',
        payChannelCode: payChannel,
        payTypeCode: payType,
      };
    }
    if (payType === 1) {
      return {
        paymentMethod: 'card',
        paymentType: 'platform_online',
        externalPaymentStatus: 'paid',
        collectionResponsibility: 'marketplace',
        payChannelCode: payChannel,
        payTypeCode: payType,
      };
    }

    const paymentsObj = this.asRecord(order.payments);
    const methods = Array.isArray(paymentsObj?.methods) ? paymentsObj.methods : [];
    const methodNames = methods
      .map((m) => this.readString(this.asRecord(m), ['method', 'type'])?.toUpperCase())
      .filter((v): v is string => Boolean(v));
    const pending = this.numberValue(paymentsObj?.pending) ?? 0;

    if (methodNames.includes('CASH')) {
      return {
        paymentMethod: 'cash',
        paymentType: 'store_cash',
        externalPaymentStatus: 'pending',
        collectionResponsibility: 'merchant',
        payChannelCode: payChannel,
        payTypeCode: payType,
      };
    }
    if (methodNames.includes('PIX')) {
      return {
        paymentMethod: 'pix',
        paymentType: 'platform_online',
        externalPaymentStatus: 'paid',
        collectionResponsibility: 'marketplace',
        payChannelCode: payChannel,
        payTypeCode: payType,
      };
    }
    if (methodNames.some((m) => m.includes('CREDIT') || m.includes('DEBIT') || m.includes('CARD'))) {
      const storeCollect = pending > 0;
      return {
        paymentMethod: 'card',
        paymentType: storeCollect ? 'store_pos_card' : 'platform_online',
        externalPaymentStatus: storeCollect ? 'pending' : 'paid',
        collectionResponsibility: storeCollect ? 'merchant' : 'marketplace',
        payChannelCode: payChannel,
        payTypeCode: payType,
      };
    }

    // Nunca presumir pagamento online confirmado quando `pay_channel` e `pay_type` são ausentes ou desconhecidos
    return {
      paymentMethod: 'pix',
      paymentType: 'unknown',
      externalPaymentStatus: 'unknown',
      collectionResponsibility: 'unknown',
      payChannelCode: payChannel,
      payTypeCode: payType,
    };
  }

  private normalizeNativeSubItems(
    value: unknown,
    depth = 0,
  ): Nine9FoodNormalizedModifier[] {
    if (!Array.isArray(value)) return [];
    const mods: Nine9FoodNormalizedModifier[] = [];
    for (const entry of value) {
      const sub = this.asRecord(entry);
      if (!sub) continue;
      const qty = Math.max(1, Math.round(this.numberValue(sub.amount ?? sub.quantity) ?? 1));
      const unitCents =
        this.toIntCents(sub.sku_price) ??
        this.toIntCents(sub.unitPriceCents) ??
        this.toIntCents(sub.unit_price) ??
        (sub.total_price !== undefined
          ? Math.round((this.toIntCents(sub.total_price) ?? 0) / qty)
          : 0);
      const rawName = this.readString(sub, ['name', 'title']) ?? 'Complemento';
      const externalModId =
        this.readIdentifier(sub, ['app_item_id', 'app_content_id', 'sub_item_id', 'item_id', 'id']) ??
        '99f-mod';
      mods.push({
        externalModifierOptionId: externalModId,
        name: depth > 0 ? `${rawName}` : rawName,
        quantity: qty,
        unitPriceCents: unitCents,
      });
      if (Array.isArray(sub.sub_item_list) && sub.sub_item_list.length > 0) {
        mods.push(...this.normalizeNativeSubItems(sub.sub_item_list, depth + 1));
      }
    }
    return mods;
  }

  private normalizeOpenDeliveryOptions(value: unknown): Nine9FoodNormalizedModifier[] {
    if (!Array.isArray(value)) return [];
    return value
      .map((entry) => this.asRecord(entry))
      .filter((opt): opt is Record<string, unknown> => Boolean(opt))
      .map((opt, idx) => {
        const qty = Math.max(1, Math.round(this.numberValue(opt.quantity ?? opt.amount) ?? 1));
        const unitPriceObj = this.asRecord(opt.unitPrice);
        const unitCents =
          this.toIntCents(opt.unitPriceCents) ??
          (unitPriceObj?.value !== undefined
            ? Math.round((this.numberValue(unitPriceObj.value) ?? 0) * 100)
            : 0);
        return {
          externalModifierOptionId:
            this.readIdentifier(opt, ['externalCode', 'id', 'externalModifierOptionId']) ??
            `od-mod-${idx + 1}`,
          name: this.readString(opt, ['name']) ?? `Complemento ${idx + 1}`,
          quantity: qty,
          unitPriceCents: unitCents,
        };
      });
  }

  private extractStructuredNativeAddress(
    address: Record<string, unknown> | null,
  ): Nine9FoodStructuredAddress | null {
    if (!address) return null;
    const rawValues = [
      this.readString(address, ['poi_address', 'formattedAddress']),
      this.readString(address, ['street_name', 'street']),
      this.readString(address, ['street_number', 'house_number', 'number']),
      this.readString(address, ['district', 'neighborhood']),
    ];
    const hasMaskedRaw = rawValues.some((v) => Boolean(v && this.isPrivacyProtectedName(v)));
    const clean = (val: string | null) =>
      val && !this.isPrivacyProtectedName(val) ? val.trim() : null;

    const poi = clean(this.readString(address, ['poi_address', 'formattedAddress']));
    const street = clean(this.readString(address, ['street_name', 'street']));
    const number = clean(this.readString(address, ['street_number', 'house_number', 'number']));
    const complement = clean(this.readString(address, ['complement']));
    const neighborhood = clean(this.readString(address, ['district', 'neighborhood']));
    const city = clean(this.readString(address, ['city']));
    const state = clean(this.readString(address, ['state']));
    const zipCode = clean(this.readString(address, ['postal_code', 'postalCode', 'zipCode', 'cep']));
    const reference = clean(this.readString(address, ['reference']));

    const formatted = this.formatNativeAddress(address);
    return {
      formatted,
      street: street ?? poi,
      number,
      complement,
      neighborhood,
      city,
      state,
      zipCode,
      reference,
      privacyProtected: hasMaskedRaw || !formatted || formatted === 'Endereço protegido pela 99Food',
      source: '99food',
    };
  }

  private formatNativeAddress(address: Record<string, unknown> | null): string | null {
    if (!address) return null;
    const clean = (val: string | null) =>
      val && !this.isPrivacyProtectedName(val) ? val.trim() : null;

    const poi = clean(this.readString(address, ['poi_address', 'formattedAddress']));
    const street = clean(this.readString(address, ['street_name', 'street']));
    const num = clean(this.readString(address, ['street_number', 'house_number', 'number']));
    const comp = clean(this.readString(address, ['complement']));
    const district = clean(this.readString(address, ['district', 'neighborhood']));
    const city = clean(this.readString(address, ['city']));
    const state = clean(this.readString(address, ['state']));
    const reference = clean(this.readString(address, ['reference']));

    const mainPart = poi ?? ([street, num].filter(Boolean).join(', ') || null);
    const parts = [mainPart, comp, district, [city, state].filter(Boolean).join(' - ') || null].filter(
      (p): p is string => Boolean(p && p.trim()),
    );
    const baseText = parts.join(' • ');
    if (!baseText) return 'Endereço protegido pela 99Food';
    return reference ? `${baseText} (Ref: ${reference})` : baseText;
  }

  normalize99FoodOrderPayload(
    rawOrder: Record<string, unknown>,
    fallbackOrderId?: string | null,
    cancellationReason?: string | null,
  ): Nine9FoodNormalizedOrderPayload {
    const order = this.extractNativeOrder(rawOrder) ?? rawOrder;
    const isNativeShape =
      Array.isArray(order.order_items) ||
      this.asRecord(order.price) !== null ||
      this.asRecord(order.receive_address) !== null ||
      order.order_id !== undefined;

    const externalOrderId =
      this.readIdentifier(order, ['order_id', 'externalOrderId', 'id']) ??
      fallbackOrderId ??
      'unknown-order';

    if (!isNativeShape && Array.isArray(order.items)) {
      // OpenDelivery shape fallback
      const odItems: Nine9FoodNormalizedOrderItem[] = order.items.map((rawIt, index) => {
        const it = this.asRecord(rawIt) ?? {};
        const qty = Math.max(1, Math.round(this.numberValue(it.quantity) ?? 1));
        const unitPriceObj = this.asRecord(it.unitPrice);
        const totalPriceObj = this.asRecord(it.totalPrice);
        const unitPriceCents =
          this.toIntCents(it.unitPriceCents) ??
          (unitPriceObj?.value !== undefined
            ? Math.round((this.numberValue(unitPriceObj.value) ?? 0) * 100)
            : 0);
        const modifiers = this.normalizeOpenDeliveryOptions(it.options ?? it.modifiers);
        const modsSum = modifiers.reduce((s, m) => s + m.unitPriceCents * m.quantity, 0);
        const totalCents =
          this.toIntCents(it.totalCents) ??
          (totalPriceObj?.value !== undefined
            ? Math.round((this.numberValue(totalPriceObj.value) ?? 0) * 100)
            : unitPriceCents * qty + modsSum);
        const codes = this.extractExternalItemCodes(it);
        return {
          externalProductId: codes.productCode ?? `od-item-${index + 1}`,
          appItemId: this.readIdentifier(it, ['externalCode', 'app_item_id']),
          itemId: this.readIdentifier(it, ['id', 'item_id']),
          sku: this.readIdentifier(it, ['sku', 'sku_id']),
          externalVariantId: codes.variantCode,
          name: this.readString(it, ['name']) ?? `Item ${index + 1}`,
          variantName: this.readString(it, ['variantName']),
          quantity: qty,
          unitPriceCents,
          totalCents,
          notes: this.readString(it, ['specialInstructions', 'notes', 'remark']),
          modifiers,
        };
      });

      const subtotalCents = odItems.reduce((s, i) => s + i.totalCents, 0);
      const totalObj = this.asRecord(order.total);
      const orderAmtObj = this.asRecord(totalObj?.orderAmount);
      const totalCents =
        orderAmtObj?.value !== undefined
          ? Math.round((this.numberValue(orderAmtObj.value) ?? 0) * 100)
          : subtotalCents;
      const customer = this.asRecord(order.customer);
      const phone = this.asRecord(customer?.phone);
      const delivery = this.asRecord(order.delivery);
      const deliveryAddr = this.asRecord(delivery?.deliveryAddress);
      const payment = this.mapNativePaymentFields(order);
      const typeStr = this.readString(order, ['type'])?.toUpperCase();
      const deliveredBy = this.readString(delivery, ['deliveredBy', 'delivered_by'])?.toUpperCase();
      const odDeliveryOwnership: 'marketplace' | 'merchant' | 'unknown' =
        deliveredBy === 'MERCHANT' || deliveredBy === 'STORE'
          ? 'merchant'
          : deliveredBy === 'MARKETPLACE' || deliveredBy === 'PLATFORM'
            ? 'marketplace'
            : 'unknown';
      const odOwnershipSource: 'official_api' | 'unavailable' =
        odDeliveryOwnership === 'unknown' ? 'unavailable' : 'official_api';
      const odStructuredAddr = this.extractStructuredNativeAddress(deliveryAddr);
      const odDeliveryFeeCents =
        this.toIntCents(this.asRecord(totalObj?.deliveryFee)?.value !== undefined
          ? Math.round((this.numberValue(this.asRecord(totalObj?.deliveryFee)?.value) ?? 0) * 100)
          : totalObj?.deliveryFee) ?? 0;
      const odDiscountCents =
        this.toIntCents(this.asRecord(totalObj?.discount)?.value !== undefined
          ? Math.round((this.numberValue(this.asRecord(totalObj?.discount)?.value) ?? 0) * 100)
          : totalObj?.discount) ?? 0;
      const rawCustomerName =
        [this.readString(customer, ['firstName', 'name']), this.readString(customer, ['lastName'])]
          .filter((v): v is string => Boolean(v && !this.isPrivacyProtectedName(v)))
          .join(' ')
          .trim() || 'Cliente 99Food';

      return {
        externalOrderId,
        displayId: this.readString(order, ['displayId', 'order_index']),
        externalStatus: this.readIdentifier(order, ['status']),
        fulfillmentType: typeStr === 'TAKEOUT' || typeStr === 'PICKUP' ? 'pickup' : 'delivery',
        deliveryOwnership: odDeliveryOwnership,
        deliveryOwnershipSource: odOwnershipSource,
        deliveryOwnershipEvidence: {
          provider: '99food',
          deliveredBy: deliveredBy ?? null,
          detectedAt: new Date().toISOString(),
        },
        paymentType: payment.paymentType,
        paymentMethod: payment.paymentMethod,
        externalPaymentStatus: payment.externalPaymentStatus,
        collectionResponsibility: payment.collectionResponsibility,
        customerName: rawCustomerName,
        customerPhone: this.composeCustomerDialPhone(
          this.readString(phone, ['number']) ?? this.readString(customer, ['phoneNumber']),
          this.readIdentifier(phone, ['localizer', 'extension', 'localizerCode', 'phoneExtension']) ??
            this.readIdentifier(customer, ['phoneLocalizer', 'phoneExtension', 'localizer']),
        ),
        deliveryAddressText: odStructuredAddr?.formatted ?? this.formatNativeAddress(deliveryAddr),
        deliveryAddressStructured: odStructuredAddr,
        notes: this.readString(order, ['extraInfo', 'remark', 'notes']),
        cancellationReason: cancellationReason ?? null,
        subtotalCents,
        deliveryFeeCents: odDeliveryFeeCents,
        serviceFeeCents: null,
        discountCents: odDiscountCents,
        merchantFundedDiscountCents: null,
        platformFundedDiscountCents: null,
        totalCents,
        customerPaidCents:
          payment.collectionResponsibility === 'marketplace' ? totalCents : null,
        amountToCollectCents:
          payment.collectionResponsibility === 'marketplace'
            ? 0
            : payment.collectionResponsibility === 'merchant'
              ? totalCents
              : null,
        platformCommissionCents: null,
        expectedPayoutCents: null,
        confirmedPayoutCents: null,
        platformFeeCents: null,
        financialSnapshot: {
          provider: '99food',
          grossItemsCents: subtotalCents,
          deliveryFeeCents: odDeliveryFeeCents,
          serviceFeeCents: null,
          totalDiscountCents: odDiscountCents,
          merchantFundedDiscountCents: null,
          platformFundedDiscountCents: null,
          customerPayableCents: totalCents,
          customerPaidCents:
            payment.collectionResponsibility === 'marketplace' ? totalCents : null,
          amountToCollectCents:
            payment.collectionResponsibility === 'marketplace'
              ? 0
              : payment.collectionResponsibility === 'merchant'
                ? totalCents
                : null,
          platformCommissionCents: null,
          expectedPayoutCents: null,
          confirmedPayoutCents: null,
          collectionResponsibility: payment.collectionResponsibility,
          externalPaymentStatus: payment.externalPaymentStatus,
          reconciliationStatus:
            payment.collectionResponsibility === 'marketplace'
              ? 'pending_settlement'
              : payment.collectionResponsibility === 'merchant'
                ? 'not_applicable'
                : 'unknown',
          commissionRateAvailable: false,
        },
        items: odItems,
      };
    }

    // Native 99Food Shape (`order_info`)
    const price = this.asRecord(order.price);
    const otherFees = this.asRecord(price?.others_fees);
    const address = this.asRecord(order.receive_address);
    const customerObj = this.asRecord(order.customer);
    const deliveryType = this.numberValue(order.delivery_type);
    const deliveryOwnership: 'marketplace' | 'merchant' | 'unknown' =
      deliveryType === 1 ? 'marketplace' : deliveryType === 2 ? 'merchant' : 'unknown';
    const deliveryOwnershipSource: 'official_api' | 'unavailable' =
      deliveryOwnership === 'unknown' ? 'unavailable' : 'official_api';
    const typeUpper = this.readString(order, ['type'])?.toUpperCase();
    const fulfillmentType: 'delivery' | 'pickup' =
      deliveryType === 3 || typeUpper === 'TAKEOUT' || typeUpper === 'PICKUP'
        ? 'pickup'
        : 'delivery';

    const orderPriceParsed = parseOfficialNonNegativeIntCents(price, 'order_price', 'price.order_price');
    const orderPriceCents = orderPriceParsed.valueCents;
    const rawItems = Array.isArray(order.order_items)
      ? order.order_items
      : Array.isArray(order.items)
        ? order.items
        : [];

    const interimItems = rawItems.map((entry, idx) => {
      const item = this.asRecord(entry) ?? {};
      const qty = Math.max(1, Math.round(this.numberValue(item.amount ?? item.quantity) ?? 1));
      const unitPriceCents =
        this.toIntCents(item.sku_price) ??
        this.toIntCents(item.unitPriceCents) ??
        this.toIntCents(item.unit_price) ??
        0;
      const modifiers = this.normalizeNativeSubItems(item.sub_item_list ?? item.modifiers);
      const modifiersSumCents = modifiers.reduce((s, m) => s + m.unitPriceCents * m.quantity, 0);
      const rawTotalCents =
        this.toIntCents(item.total_price) ??
        this.toIntCents(item.totalCents) ??
        null;
      const codes = this.extractExternalItemCodes(item);

      return {
        rawTotalCents,
        modifiersSumCents,
        baseLineCents: unitPriceCents * qty,
        normalized: {
          externalProductId: codes.productCode ?? `99f-item-${idx + 1}`,
          appItemId: this.readIdentifier(item, ['app_item_id', 'app_spu_id']),
          itemId: this.readIdentifier(item, ['item_id']),
          sku: this.readIdentifier(item, ['app_sku_id', 'sku_id', 'sku']),
          externalVariantId: codes.variantCode,
          name: this.readString(item, ['name', 'sku_name']) ?? `Item ${idx + 1}`,
          variantName: this.readString(item, ['spec', 'sku_name', 'variantName']),
          quantity: qty,
          unitPriceCents,
          totalCents: rawTotalCents ?? unitPriceCents * qty + modifiersSumCents,
          notes: this.readString(item, ['remark', 'notes']),
          modifiers,
        } satisfies Nine9FoodNormalizedOrderItem,
      };
    });

    // Ajusta item.totalCents quando `total_price` nativo veio sem somar `sub_item_list`, comparando com `order_price`
    if (orderPriceCents !== null && interimItems.length > 0) {
      const sumRaw = interimItems.reduce((s, it) => s + it.normalized.totalCents, 0);
      const sumWithUnaddedMods = interimItems.reduce(
        (s, it) =>
          s +
          (it.rawTotalCents !== null &&
          it.rawTotalCents === it.baseLineCents &&
          it.modifiersSumCents > 0
            ? it.rawTotalCents + it.modifiersSumCents
            : it.normalized.totalCents),
        0,
      );
      if (Math.abs(sumWithUnaddedMods - orderPriceCents) < Math.abs(sumRaw - orderPriceCents)) {
        for (const it of interimItems) {
          if (
            it.rawTotalCents !== null &&
            it.rawTotalCents === it.baseLineCents &&
            it.modifiersSumCents > 0
          ) {
            it.normalized.totalCents = it.rawTotalCents + it.modifiersSumCents;
          }
        }
      }
    }

    const items = interimItems.map((it) => it.normalized);
    const itemsSumCents = items.reduce((s, it) => s + it.totalCents, 0);
    const subtotalCents = orderPriceCents ?? itemsSumCents;
    const deliveryPriceParsed = parseOfficialNonNegativeIntCents(
      price,
      'delivery_price',
      'price.delivery_price',
    );
    const deliveryFeeCents = deliveryPriceParsed.valueCents ?? 0;
    const itemDiscount =
      parseOfficialNonNegativeIntCents(price, 'items_discount', 'price.items_discount').valueCents ??
      0;
    const deliveryDiscount =
      parseOfficialNonNegativeIntCents(price, 'delivery_discount', 'price.delivery_discount')
        .valueCents ?? 0;
    const couponDiscount =
      parseOfficialNonNegativeIntCents(
        otherFees,
        'coupon_discount',
        'price.others_fees.coupon_discount',
      ).valueCents ?? 0;
    const discountCents = Math.max(0, itemDiscount + deliveryDiscount + couponDiscount);

    // `others_fees.service_price` é taxa de serviço ao cliente/pedido, NÃO comissão do marketplace.
    const serviceFeeCents = parseOfficialNonNegativeIntCents(
      otherFees,
      'service_price',
      'price.others_fees.service_price',
    ).valueCents;

    const realPayPriceCents = parseOfficialNonNegativeIntCents(
      price,
      'real_pay_price',
      'price.real_pay_price',
    ).valueCents;
    const customerNeedPayingCents = parseOfficialNonNegativeIntCents(
      price,
      'customer_need_paying_money',
      'price.customer_need_paying_money',
    ).valueCents;
    const shopPaidMoneyCents = parseOfficialNonNegativeIntCents(
      price,
      'shop_paid_money',
      'price.shop_paid_money',
    ).valueCents;

    const payment = this.mapNativePaymentFields(order);
    const isCodCash = payment.paymentType === 'store_cash' || payment.payTypeCode === 2;
    let amountToCollectCents: number | null = null;
    if (payment.collectionResponsibility === 'marketplace') {
      amountToCollectCents = 0;
    } else if (payment.collectionResponsibility === 'merchant') {
      if (isCodCash) {
        if (deliveryType === 1) {
          amountToCollectCents = shopPaidMoneyCents ?? customerNeedPayingCents ?? null;
        } else if (deliveryType === 2) {
          amountToCollectCents = customerNeedPayingCents ?? realPayPriceCents ?? null;
        } else {
          amountToCollectCents =
            shopPaidMoneyCents !== null &&
            customerNeedPayingCents !== null &&
            shopPaidMoneyCents === customerNeedPayingCents
              ? customerNeedPayingCents
              : null;
        }
      } else {
        amountToCollectCents = customerNeedPayingCents ?? realPayPriceCents ?? null;
      }
    }

    const reconstructedCustomerPayableCents = Math.max(
      0,
      subtotalCents + deliveryFeeCents - discountCents,
    );
    const totalCents =
      realPayPriceCents ??
      customerNeedPayingCents ??
      reconstructedCustomerPayableCents;

    // Nunca declara pagamento comprovado pelo cliente apenas por fallback de `externalPaymentStatus === 'paid'`.
    const customerPaidCents = realPayPriceCents;

    const financialBreakdown = extract99FoodStructuredFinancialBreakdown({
      order,
      externalOrderId,
      deliveryOwnership,
      fulfillmentType,
      collectionResponsibility: payment.collectionResponsibility,
      externalPaymentStatus: payment.externalPaymentStatus,
      itemsFallbackSumCents: itemsSumCents,
      reconstructedCustomerPayableCents,
    });

    const promotions = Array.isArray(order.promotions) ? order.promotions : null;
    const hasInvalidPromoSubside = financialBreakdown.promotions.some(
      (p) => p.merchantSubsidyPresence === 'invalid',
    );
    const merchantFundedDiscountCents =
      promotions && !hasInvalidPromoSubside
        ? financialBreakdown.promotions.reduce(
            (acc, promo) => acc + (promo.merchantSubsidyCents ?? 0),
            0,
          )
        : null;
    const platformFundedDiscountCents =
      merchantFundedDiscountCents !== null
        ? Math.max(0, discountCents - merchantFundedDiscountCents)
        : null;

    // `price.real_price` é preservado em `expectedPayoutCents` apenas como estimativa legada, nunca como repasse oficial/confirmado.
    const expectedPayoutCents = financialBreakdown.providerRealPriceCents;
    const platformCommissionCents = financialBreakdown.platformCommissionCents;

    const customerNameCandidates = [
      this.readString(address, ['name']),
      [
        this.readString(address, ['first_name', 'firstName']),
        this.readString(address, ['last_name', 'lastName']),
      ]
        .filter((v): v is string => Boolean(v && !this.isPrivacyProtectedName(v)))
        .join(' '),
      this.readString(customerObj, ['name']),
    ].filter((v): v is string => Boolean(v && v.trim() && !this.isPrivacyProtectedName(v)));

    const customerName = customerNameCandidates[0]?.trim() || 'Cliente 99Food';
    const rawPhone =
      this.readString(address, ['phone', 'virtual_phone_number', 'mobile']) ??
      this.readString(customerObj, ['phone', 'virtual_phone_number']);
    const rawPhoneIdentifier =
      this.readIdentifier(address, [
        'phone_extension',
        'virtual_phone_extension',
        'extension',
        'localizer',
        'phone_localizer',
        'secret_no_extension',
      ]) ??
      this.readIdentifier(customerObj, [
        'phone_extension',
        'virtual_phone_extension',
        'extension',
        'localizer',
        'phone_localizer',
      ]);
    const customerPhone = this.composeCustomerDialPhone(rawPhone, rawPhoneIdentifier);

    const structuredAddr =
      fulfillmentType === 'delivery' ? this.extractStructuredNativeAddress(address) : null;
    const orderIndex = this.readIdentifier(order, ['order_index', 'displayId']);
    const reconciliationStatus =
      payment.collectionResponsibility === 'marketplace'
        ? expectedPayoutCents !== null
          ? 'estimated'
          : 'pending_settlement'
        : payment.collectionResponsibility === 'merchant'
          ? 'not_applicable'
          : 'unknown';

    return {
      externalOrderId,
      displayId: orderIndex,
      externalStatus: this.readIdentifier(order, ['status']),
      fulfillmentType,
      deliveryOwnership: fulfillmentType === 'delivery' ? deliveryOwnership : undefined,
      deliveryOwnershipSource: fulfillmentType === 'delivery' ? deliveryOwnershipSource : undefined,
      deliveryOwnershipEvidence:
        fulfillmentType === 'delivery'
          ? {
              provider: '99food',
              rawDeliveryType: deliveryType,
              detectedAt: new Date().toISOString(),
            }
          : null,
      paymentType: payment.paymentType,
      paymentMethod: payment.paymentMethod,
      externalPaymentStatus: payment.externalPaymentStatus,
      collectionResponsibility: payment.collectionResponsibility,
      customerName,
      customerPhone,
      deliveryAddressText: structuredAddr?.formatted ?? null,
      deliveryAddressStructured: structuredAddr,
      notes: this.readString(order, ['remark', 'extraInfo', 'notes']),
      cancellationReason:
        cancellationReason ?? this.readString(order, ['cancel_reason', 'reason']),
      subtotalCents,
      deliveryFeeCents,
      storeChargedDeliveryPriceCents: financialBreakdown.storeChargedDeliveryPriceCents,
      serviceFeeCents,
      discountCents,
      merchantFundedDiscountCents,
      platformFundedDiscountCents,
      merchantItemDiscountCents: financialBreakdown.merchantItemDiscountCents,
      platformItemDiscountCents: financialBreakdown.platformItemDiscountCents,
      merchantDeliverySubsidyCents: financialBreakdown.merchantDeliverySubsidyCents,
      platformDeliverySubsidyCents: financialBreakdown.platformDeliverySubsidyCents,
      totalCents,
      reconstructedCustomerPayableCents,
      customerPaidCents,
      amountToCollectCents,
      platformCommissionCents,
      logisticsCostCents: financialBreakdown.logisticsCostCents,
      paymentProcessingFeeCents: null,
      partialNetBeforeProcessingFeeCents: financialBreakdown.partialNetBeforeProcessingFeeCents,
      expectedPayoutCents,
      demonstratedPayoutCents: null,
      confirmedPayoutCents: null,
      platformFeeCents: null,
      financialSnapshot: {
        provider: '99food',
        grossItemsCents: subtotalCents,
        deliveryFeeCents,
        storeChargedDeliveryPriceCents: financialBreakdown.storeChargedDeliveryPriceCents,
        serviceFeeCents,
        totalDiscountCents: discountCents,
        merchantFundedDiscountCents,
        platformFundedDiscountCents,
        merchantItemDiscountCents: financialBreakdown.merchantItemDiscountCents,
        platformItemDiscountCents: financialBreakdown.platformItemDiscountCents,
        merchantDeliverySubsidyCents: financialBreakdown.merchantDeliverySubsidyCents,
        platformDeliverySubsidyCents: financialBreakdown.platformDeliverySubsidyCents,
        customerPayableCents: customerNeedPayingCents ?? totalCents,
        reconstructedCustomerPayableCents,
        customerPaidCents,
        amountToCollectCents,
        platformCommissionCents,
        logisticsCostCents: financialBreakdown.logisticsCostCents,
        paymentProcessingFeeCents: null,
        partialNetBeforeProcessingFeeCents: financialBreakdown.partialNetBeforeProcessingFeeCents,
        expectedPayoutCents,
        demonstratedPayoutCents: null,
        confirmedPayoutCents: null,
        payChannelCode: payment.payChannelCode,
        payTypeCode: payment.payTypeCode,
        collectionResponsibility: payment.collectionResponsibility,
        externalPaymentStatus: payment.externalPaymentStatus,
        reconciliationStatus,
        commissionRateAvailable: platformCommissionCents !== null,
        structuredBreakdown: financialBreakdown,
      },
      financialBreakdown,
      items,
    };
  }

  parseWebhookOrPollingPayload(
    rawInput: unknown,
    rawBodyStr?: string,
  ): Parsed99FoodInboundEvent | null {
    const parsedFromRaw =
      typeof rawInput === 'string'
        ? this.parseLosslessJson(rawInput)
        : rawBodyStr
          ? (this.parseLosslessJson(rawBodyStr) ?? this.asRecord(rawInput))
          : this.asRecord(rawInput);

    if (!parsedFromRaw) {
      return null;
    }

    const payload = parsedFromRaw;
    const keys = Object.keys(payload);
    const rawType = this.readString(payload, ['type']);
    const rawTypeLower = rawType?.toLowerCase() ?? '';

    // 1. Heartbeat / Healthcheck / Ping sem dados de evento
    if (
      keys.length === 0 ||
      rawTypeLower === 'ping' ||
      rawTypeLower === 'heartbeat' ||
      rawTypeLower === 'verify'
    ) {
      return {
        kind: 'heartbeat',
        format: 'native_99food',
        eventId: `heartbeat:${Date.now()}`,
        eventType: 'STORE_AVAILABILITY_CHECK',
        nativeType: rawType ?? 'heartbeat',
        occurredAt: new Date().toISOString(),
        rawPayload: payload,
      };
    }

    // 2. Formato interno/simulado explícito (quando já possui `eventId` + `eventType` interno)
    const internalEventTypes = new Set<string>([
      'ORDER_CREATED',
      'ORDER_CONFIRMED',
      'ORDER_PREPARING',
      'ORDER_READY',
      'ORDER_DISPATCHED',
      'ORDER_DELIVERED',
      'ORDER_CANCELLED',
      'STORE_AVAILABILITY_CHECK',
    ]);
    const rawInternalEventType = this.readString(payload, ['eventType']);
    const rawInternalEventId = this.readString(payload, ['eventId']);
    if (rawInternalEventId && rawInternalEventType && internalEventTypes.has(rawInternalEventType)) {
      const orderObj = this.asRecord(payload.order);
      const isAlreadyNormalizedOrder =
        orderObj &&
        typeof orderObj.externalOrderId === 'string' &&
        (Array.isArray(orderObj.items) || rawInternalEventType !== 'ORDER_CREATED');
      const normalizedOrder = orderObj
        ? isAlreadyNormalizedOrder
          ? (orderObj as unknown as Nine9FoodNormalizedOrderPayload)
          : this.normalize99FoodOrderPayload(orderObj)
        : null;
      const internalExternalOrderId =
        normalizedOrder?.externalOrderId ??
        this.readIdentifier(payload, ['externalOrderId', 'orderId', 'order_id']);
      return {
        kind:
          rawInternalEventType === 'STORE_AVAILABILITY_CHECK'
            ? 'informational_event'
            : 'order_event',
        format: 'internal',
        eventId: rawInternalEventId,
        eventType: rawInternalEventType as Inbound99FoodEventType,
        refundConfirmed: this.detectOfficialRefundConfirmation(payload, orderObj),
        occurredAt: this.readString(payload, ['occurredAt']) ?? new Date().toISOString(),
        externalStoreId: this.readString(payload, ['externalStoreId']),
        externalOrderId: internalExternalOrderId,
        order: normalizedOrder,
        rawPayload: payload,
      };
    }

    // 3. Payload Nativo 99Food Open Platform (`app_id`, `app_shop_id`, `type`, `timestamp`, `data`)
    const data = this.asRecord(payload.data) ?? payload;
    const appId = this.readIdentifier(payload, ['app_id']);
    const appShopId =
      this.readIdentifier(payload, ['app_shop_id']) ??
      this.readIdentifier(data, ['app_shop_id']);
    const ts =
      this.readIdentifier(payload, ['timestamp']) ??
      this.readIdentifier(data, ['timestamp', 'create_time']);
    const occurredAt =
      this.unixTimestampToIso(ts) ??
      this.readString(payload, ['createdAt', 'occurredAt']) ??
      new Date().toISOString();

    const extractedOrder = this.extractNativeOrder(data) ?? this.extractNativeOrder(payload);
    const shopObj =
      this.asRecord(extractedOrder?.shop) ??
      this.asRecord(data.shop) ??
      this.asRecord(payload.shop);
    const externalStoreId =
      this.readIdentifier(shopObj, ['shop_id']) ??
      this.readIdentifier(data, ['shop_id']) ??
      this.readIdentifier(payload, ['shop_id']);
    const externalOrderId =
      this.readIdentifier(extractedOrder, ['order_id']) ??
      this.readIdentifier(data, ['order_id']) ??
      this.readIdentifier(payload, ['order_id', 'orderId']);

    const appShopIDList = this.readIdentifiers(data?.appShopIDList ?? payload.appShopIDList);
    const bindStatus =
      this.readString(data, ['bindStatus', 'bind_status']) ??
      this.readString(payload, ['bindStatus', 'bind_status']);

    const isNativeEnvelope = Boolean(
      appId || appShopId || rawType || extractedOrder || appShopIDList.length > 0 || bindStatus,
    );

    if (
      rawTypeLower === 'authorizationbindstatus' ||
      (!externalOrderId && Boolean(bindStatus) && appShopIDList.length > 0)
    ) {
      const storeKey = appShopId ?? externalStoreId ?? appShopIDList.join(',');
      const eventId =
        this.readString(payload, ['event_id', 'eventId']) ??
        `food99:${createHash('sha256')
          .update(
            JSON.stringify([
              appId ?? '',
              storeKey,
              'authorizationBindStatus',
              ts ?? '',
              bindStatus ?? '',
            ]),
          )
          .digest('hex')}`;
      return {
        kind: 'authorization_bind_status',
        format: 'native_99food',
        eventId,
        eventType: 'STORE_AVAILABILITY_CHECK',
        nativeType: rawType ?? 'authorizationBindStatus',
        occurredAt,
        appId,
        appShopId: appShopId ?? (appShopIDList.length === 1 ? appShopIDList[0] : null),
        appShopIDList,
        bindStatus,
        externalStoreId,
        rawPayload: payload,
      };
    }

    if (rawTypeLower === 'shopstatus') {
      const eventId =
        this.readString(payload, ['event_id', 'eventId']) ??
        `food99:${createHash('sha256')
          .update(
            JSON.stringify([appId ?? '', appShopId ?? externalStoreId ?? '', 'shopStatus', ts ?? '']),
          )
          .digest('hex')}`;
      return {
        kind: 'shop_status',
        format: 'native_99food',
        eventId,
        eventType: 'STORE_AVAILABILITY_CHECK',
        nativeType: rawType,
        occurredAt,
        appId,
        appShopId,
        externalStoreId,
        rawPayload: payload,
      };
    }

    // 4. Eventos OpenDelivery polling/webhook (PLC, CFM, SPS, RTP, DSP, CON, CAN, CAR, CAND)
    const odRawType = (this.readString(payload, ['eventType', 'type']) ?? '').trim().toUpperCase();
    const isOpenDelivery =
      !appId &&
      !rawTypeLower.startsWith('order') &&
      [
        'PLC',
        'CREATED',
        'CFM',
        'CONFIRMED',
        'SPS',
        'PREPARING',
        'STARTED_PREPARATION',
        'RTP',
        'READY_FOR_PICKUP',
        'DSP',
        'DISPATCHED',
        'CON',
        'CONCLUDED',
        'DELIVERED',
        'CAN',
        'CANCELLED',
        'CAR',
        'CANC',
        'CAND',
        'CANCELLATION_REQUESTED',
        'ORDER_CANCELLATION_REQUEST',
        'CANCELLATION_REQUEST_DENIED',
        'CANCELLED_DENIED',
      ].includes(odRawType);

    if (isOpenDelivery) {
      const eventId =
        this.readString(payload, ['eventId', 'id']) ??
        `food99:od:${createHash('sha256').update(JSON.stringify(payload)).digest('hex')}`;
      const odOrderId =
        this.readIdentifier(payload, ['orderId', 'order_id', 'externalOrderId']) ?? externalOrderId;
      const odOrderObj = this.asRecord(payload.order) ?? this.extractNativeOrder(payload);
      const odStoreId =
        this.readIdentifier(payload, ['merchantId', 'storeId', 'shopId', 'shop_id']) ??
        externalStoreId;

      let mappedEventType: Inbound99FoodEventType = 'STORE_AVAILABILITY_CHECK';
      let kind: Parsed99FoodInboundEvent['kind'] = 'order_event';

      switch (odRawType) {
        case 'PLC':
        case 'CREATED':
          mappedEventType = 'ORDER_CREATED';
          break;
        case 'CFM':
        case 'CONFIRMED':
          mappedEventType = 'ORDER_CONFIRMED';
          break;
        case 'SPS':
        case 'PREPARING':
        case 'STARTED_PREPARATION':
          mappedEventType = 'ORDER_PREPARING';
          break;
        case 'RTP':
        case 'READY_FOR_PICKUP':
          mappedEventType = 'ORDER_READY';
          break;
        case 'DSP':
        case 'DISPATCHED':
          mappedEventType = 'ORDER_DISPATCHED';
          break;
        case 'CON':
        case 'CONCLUDED':
        case 'DELIVERED':
          mappedEventType = 'ORDER_DELIVERED';
          break;
        case 'CAN':
        case 'CANCELLED':
          mappedEventType = 'ORDER_CANCELLED';
          break;
        default:
          // CAR / CAND / pedidos/recusas de cancelamento não encerram o pedido automaticamente
          mappedEventType = 'STORE_AVAILABILITY_CHECK';
          kind = 'informational_event';
          break;
      }

      const hasOrderItems =
        Boolean(odOrderObj) &&
        (Array.isArray(odOrderObj?.order_items) || Array.isArray(odOrderObj?.items));
      const normalizedOdOrder = odOrderObj
        ? this.normalize99FoodOrderPayload(odOrderObj, odOrderId)
        : null;

      return {
        kind,
        format: 'opendelivery',
        eventId,
        eventType: mappedEventType,
        nativeType: odRawType,
        deliveryStatusCode: null,
        deliveryOwnership: normalizedOdOrder?.deliveryOwnership ?? 'unknown',
        courierArrivedAtStore: false,
        isInformationalOrderEvent: kind === 'informational_event' && Boolean(odOrderId),
        refundConfirmed: this.detectOfficialRefundConfirmation(payload, odOrderObj),
        occurredAt:
          this.readString(payload, ['createdAt', 'occurredAt']) ?? occurredAt,
        externalStoreId: odStoreId,
        externalOrderId: odOrderId,
        needsOrderDetailFetch:
          mappedEventType === 'ORDER_CREATED' && !hasOrderItems && Boolean(odOrderId),
        order: normalizedOdOrder
          ? normalizedOdOrder
          : odOrderId
            ? {
                externalOrderId: odOrderId,
                fulfillmentType: 'delivery',
                deliveryOwnership: 'unknown',
                paymentType: 'platform_online',
                paymentMethod: 'pix',
                customerName: 'Cliente 99Food',
                subtotalCents: 0,
                deliveryFeeCents: 0,
                discountCents: 0,
                totalCents: 0,
                platformFeeCents: 0,
                items: [],
              }
            : null,
        rawPayload: payload,
      };
    }

    if (!isNativeEnvelope) {
      return null;
    }

    // Mapeia evento nativo de pedido e preserva metadados de logística/cancelamento parcial
    let mappedType: Inbound99FoodEventType = 'STORE_AVAILABILITY_CHECK';
    let kind: Parsed99FoodInboundEvent['kind'] = 'order_event';
    let deliveryStatusCode: string | null = null;
    let courierArrivedAtStore = false;
    let isInformationalOrderEvent = false;

    const rawDeliveryType = this.numberValue(extractedOrder?.delivery_type ?? data.delivery_type);
    const nativeDeliveryOwnership: 'marketplace' | 'merchant' | 'unknown' =
      rawDeliveryType === 1 ? 'marketplace' : rawDeliveryType === 2 ? 'merchant' : 'unknown';

    if (rawTypeLower === 'ordernew') {
      mappedType = 'ORDER_CREATED';
    } else if (rawTypeLower === 'orderconfirm') {
      mappedType = 'ORDER_CONFIRMED';
    } else if (rawTypeLower === 'orderready') {
      mappedType = 'ORDER_READY';
    } else if (rawTypeLower === 'orderfinish') {
      mappedType = 'ORDER_DELIVERED';
    } else if (rawTypeLower === 'ordercancel') {
      mappedType = 'ORDER_CANCELLED';
    } else if (rawTypeLower === 'deliverystatus' || rawTypeLower === 'orderstatuschange') {
      // Para orderStatusChange, NUNCA confundir status/order_status (130 = ORDER_READY na loja) com delivery_status (130 = entregador chegou).
      const isPureDeliveryEvent = rawTypeLower === 'deliverystatus';
      const rawDsValue = isPureDeliveryEvent
        ? (data.deliveryStatus ??
          data.delivery_status ??
          data.status ??
          extractedOrder?.delivery_status ??
          extractedOrder?.deliveryStatus ??
          extractedOrder?.status)
        : (data.deliveryStatus ??
          data.delivery_status ??
          extractedOrder?.delivery_status ??
          extractedOrder?.deliveryStatus);
      const dsNum = this.numberValue(rawDsValue);
      const dsStr = (
        (isPureDeliveryEvent
          ? this.readString(data, ['deliveryStatus', 'delivery_status', 'status', 'event'])
          : this.readString(data, ['deliveryStatus', 'delivery_status'])) ??
        (dsNum !== null ? String(dsNum) : '')
      ).toUpperCase();
      deliveryStatusCode = dsNum !== null ? String(dsNum) : dsStr || null;
      const isCustomerArrivalOrDelivered =
        dsNum === 500 ||
        dsNum === 600 ||
        /ARRIVED_AT_CUSTOMER|DELIVERED|COMPLETED|CANCEL/.test(dsStr);

      const osNum = this.numberValue(data.order_status ?? data.orderStatus ?? extractedOrder?.order_status);
      // Precedência canônica:
      // - Cancelamento oficial do PEDIDO (order_status 170/180) vence qualquer status logístico.
      //   Cancelamento apenas da perna logística (delivery_status) NÃO cancela automaticamente o pedido se order_status segue ativo.
      // - Concluído (order_status 160 ou delivery_status 600/DELIVERED) vence em rota.
      // - Em rota (order_status 150, delivery_status 400/PICKED_UP/DELIVERING ou 500/ARRIVED_AT_CUSTOMER caso o evento 400 tenha sido perdido/fora de ordem) vence pronto na loja (130/140).
      // - Chegada do entregador na loja (130/ARRIVED_AT_SHOP) permanece em Em andamento (ORDER_READY) com courierArrivedAtStore=true.
      const isCanceled = osNum === 170 || osNum === 180;
      const isDelivered =
        osNum === 160 || dsNum === 600 || /DELIVERED|CONCLUDED|COMPLETED|FINISH/.test(dsStr);
      const isDispatched =
        osNum === 150 ||
        dsNum === 400 ||
        dsNum === 500 ||
        /DISPATCH|DELIVERING|PICKED|ON_THE_WAY|IN_TRANSIT|ARRIVED_AT_CUSTOMER/.test(dsStr);

      // Só sinaliza chegada de entregador parceiro quando houver evidência de entrega da plataforma, status 130/ARRIVED_AT_SHOP explícito e pedido ainda não retirado/finalizado.
      courierArrivedAtStore =
        !isCustomerArrivalOrDelivered &&
        !isCanceled &&
        !isDelivered &&
        !isDispatched &&
        (dsNum === 130 || dsStr === '130' || /ARRIVED_AT_SHOP|COURIER_ARRIVED/.test(dsStr)) &&
        nativeDeliveryOwnership === 'marketplace';

      if (isCanceled) {
        mappedType = 'ORDER_CANCELLED';
      } else if (isDelivered) {
        mappedType = 'ORDER_DELIVERED';
      } else if (isDispatched) {
        mappedType = 'ORDER_DISPATCHED';
      } else if (osNum === 130 || osNum === 140) {
        mappedType = 'ORDER_READY';
      } else if (osNum === 120) {
        mappedType = 'ORDER_CONFIRMED';
      } else {
        mappedType = 'STORE_AVAILABILITY_CHECK';
        kind = 'informational_event';
        isInformationalOrderEvent = Boolean(externalOrderId);
      }
    } else if (rawTypeLower === 'orderpartialcancel') {
      mappedType = 'STORE_AVAILABILITY_CHECK';
      kind = 'informational_event';
      isInformationalOrderEvent = Boolean(externalOrderId);
    } else {
      mappedType = 'STORE_AVAILABILITY_CHECK';
      kind = 'informational_event';
      isInformationalOrderEvent = Boolean(externalOrderId);
    }

    const cancelReason =
      this.readString(data, ['cancel_reason', 'reason', 'remark']) ??
      this.readString(extractedOrder, ['cancel_reason', 'reason']);

    const deterministicEventId =
      this.readString(payload, ['event_id', 'eventId']) ??
      this.readString(data, ['event_id', 'eventId']) ??
      `food99:${createHash('sha256')
        .update(
          JSON.stringify([
            appId ?? '',
            appShopId ?? externalStoreId ?? '',
            rawType ?? mappedType,
            ts ?? '',
            externalOrderId ?? '',
            ...(deliveryStatusCode ? [deliveryStatusCode] : []),
          ]),
        )
        .digest('hex')}`;

    const hasOrderItems =
      Boolean(extractedOrder) &&
      (Array.isArray(extractedOrder?.order_items) || Array.isArray(extractedOrder?.items));

    const orderPayload: Nine9FoodNormalizedOrderPayload | null = extractedOrder
      ? this.normalize99FoodOrderPayload(extractedOrder, externalOrderId, cancelReason)
      : externalOrderId
        ? {
            externalOrderId,
            fulfillmentType: 'delivery',
            deliveryOwnership: nativeDeliveryOwnership,
            deliveryOwnershipSource:
              nativeDeliveryOwnership === 'unknown' ? 'unavailable' : 'webhook_event',
            deliveryOwnershipEvidence: {
              provider: '99food',
              rawDeliveryType,
              deliveryStatusCode,
              detectedAt: occurredAt,
            },
            paymentType: 'unknown',
            paymentMethod: 'pix',
            externalPaymentStatus: 'unknown',
            collectionResponsibility: 'unknown',
            customerName: 'Cliente 99Food',
            cancellationReason: cancelReason,
            subtotalCents: 0,
            deliveryFeeCents: 0,
            discountCents: 0,
            totalCents: 0,
            platformFeeCents: null,
            items: [],
          }
        : null;

    return {
      kind,
      format: 'native_99food',
      eventId: deterministicEventId,
      eventType: mappedType,
      nativeType: rawType,
      deliveryStatusCode,
      deliveryOwnership: orderPayload?.deliveryOwnership ?? nativeDeliveryOwnership,
      deliveryOwnershipEvidence: orderPayload?.deliveryOwnershipEvidence ?? {
        provider: '99food',
        rawDeliveryType,
        deliveryStatusCode,
        detectedAt: occurredAt,
      },
      courierArrivedAtStore,
      isInformationalOrderEvent,
      refundConfirmed: this.detectOfficialRefundConfirmation(payload, data, extractedOrder),
      occurredAt,
      appId,
      appShopId,
      externalStoreId,
      externalOrderId,
      needsOrderDetailFetch:
        mappedType === 'ORDER_CREATED' && !hasOrderItems && Boolean(externalOrderId),
      order: orderPayload,
      rawPayload: payload,
    };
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
      const raw = await res.text().catch(() => '');
      const parsed = this.parseLosslessJson(raw);
      const errno = this.parseErrno(parsed);
      if (errno !== null && errno !== 0) {
        return {
          ok: false,
          simulated: false,
          errorMessage: `99Food retornou errno ${errno} ao verificar status da loja`,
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

  /**
   * Somente reconhece estorno comprovado quando o payload oficial traz indicador explícito.
   * Nunca infere reembolso apenas a partir de evento operacional `ORDER_CANCELLED`.
   */
  private detectOfficialRefundConfirmation(
    ...sources: Array<Record<string, unknown> | null | undefined>
  ): boolean {
    for (const src of sources) {
      if (!src) continue;
      if (src.refundConfirmed === true || src.refunded === true || src.is_refunded === true) {
        return true;
      }
      const refundStatus = this.readString(src, [
        'refund_status',
        'refundStatus',
        'externalPaymentStatus',
        'external_payment_status',
        'pay_status',
        'payment_status',
        'paymentStatus',
      ])?.toLowerCase();
      if (
        refundStatus &&
        ['refunded', 'refund_confirmed', 'refund_succeeded', 'refund_completed'].includes(
          refundStatus,
        )
      ) {
        return true;
      }
    }
    return false;
  }
}

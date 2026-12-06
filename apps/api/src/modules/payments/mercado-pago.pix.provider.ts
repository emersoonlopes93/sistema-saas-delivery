import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { webhookVerificationTime } from '../../core/security/webhook-replay-context.js';
import type {
  AsyncSettlementReportProvider,
  ChargeEvent,
  ChargeEventType,
  PaymentActivation,
  PixCharge,
  PixChargeRequest,
  PixPaymentProvider,
  PixRefund,
  PixRefundRequest,
  ProviderCapabilities,
  ProviderError,
  ProviderErrorCode,
  ProviderResult,
  ProviderSettlement,
  SettlementReportRequest,
  SettlementReportTask,
  WebhookInput,
} from '@saas/contracts';
import { MERCADO_PAGO_DEFAULT_CAPABILITIES } from '@saas/contracts';
import { matchesReleaseIdentity } from './mercado-pago-report.policy.js';

export function normalizeMercadoPagoDeviceSessionId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const deviceSessionId = value.trim();
  // The SDK identifier is opaque. Only enforce HTTP header safety and size.
  if (!deviceSessionId || deviceSessionId.length > 8192 || !/^[\x20-\x7e]+$/.test(deviceSessionId)) {
    return undefined;
  }
  return deviceSessionId;
}

/** Mercado Pago Release Report accepts UTC timestamps at second precision. */
export function serializeReleaseReportInstant(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}(?::?\d{2})?)$/i.test(value)) {
    throw new Error('invalid_release_report_timestamp');
  }
  const day = value.slice(0, 10);
  const calendar = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(calendar) || new Date(calendar).toISOString().slice(0, 10) !== day) throw new Error('invalid_release_report_timestamp');
  const normalized = value.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
  const instant = Date.parse(normalized);
  if (!Number.isFinite(instant)) throw new Error('invalid_release_report_timestamp');
  return new Date(instant).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export interface MercadoPagoProviderConfig {
  apiBaseUrl?: string;
  authBaseUrl?: string;
  timeoutMs?: number;
  clientId?: string;
  clientSecret?: string;
  redirectUri?: string;
  webhookSecret?: string;
  webhookMaxAgeSeconds?: number;
  sellerAccessToken?: string;
  nativeSplitVerified?: boolean;
  notificationUrl?: string;
  fetchImpl?: typeof fetch;
}

export interface MercadoPagoOAuthTokenResponse {
  accessToken: string;
  refreshToken: string | null;
  expiresInSeconds: number;
  scope: string[];
  userId: string | null;
  publicKey: string | null;
  liveMode: boolean;
}

interface MercadoPagoPixOrderItem {
  id: string;
  title: string;
  quantity: number;
  unitPriceCents: number;
}

export interface MercadoPagoExecutionContext {
  expiresAt?: string;
  sellerAccessToken: string;
  nativeSplitVerified?: boolean;
  /** Internal H5 opt-in; does not certify provider capability. */
  splitHomologationAuthorized?: boolean;
  notificationUrl?: string;
  payerEmail?: string;
  deviceSessionId?: unknown;
  orderItems?: MercadoPagoPixOrderItem[];
  reportIdentity?: { accountId:string; beginDate:string; endDate:string; test:boolean; legacyTimezone?:string };
}

export interface MercadoPagoWebhookInput extends WebhookInput {
  query?: Record<string, string | undefined>;
}

export function isMercadoPagoPaymentNotification(
  payload: Record<string, unknown>,
  query?: Record<string, string | undefined>,
): boolean {
  const topics = [payload.type, payload.topic, query?.type, query?.topic]
    .filter((topic) => topic !== undefined && topic !== null);
  const action = payload.action;
  return topics.every((topic) => topic === 'payment') && (
    action === undefined || action === null || action === 'payment' ||
    (typeof action === 'string' && action.startsWith('payment.'))
  );
}

export interface MercadoPagoNormalizedChargeDetails {
  refunds: Array<{ id: string; paymentId: string; amountCents: number; status: string }>;
  currency: string | null;
  paymentMethod: string | null;
  externalReference: string | null;
  liveMode: boolean | null;
  charge: PixCharge;
  rawStatus: string;
  rawStatusDetail: string | null;
  receivingAccountId: string | null;
  ticketUrl: string | null;
  qrCodeBase64: string | null;
  events: ChargeEvent[];
  /** Allowlisted financial fields only; excludes payer, tokens and bank details. */
  financialEvidence?: Record<string, unknown>;
}

type MercadoPagoApiResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: ProviderError & { httpStatus?: number; causeCodes?: string[]; officialCode?: string; transportKind?: string; integrityChecks?: string[] } };

export function mercadoPagoPixExpiresAt(expiresInSeconds = 35 * 60): string {
  // Keep a buffer above the provider's 30-minute minimum for validation and transport.
  const duration = Math.min(30 * 24 * 60 * 60, Math.max(35 * 60, expiresInSeconds));
  return new Date(Date.now() + duration * 1000).toISOString().replace(/Z$/, '+00:00');
}

export function centsToDecimalBrl(cents: number): number {
  if (!Number.isInteger(cents) || cents <= 0) {
    throw new RangeError(`Valor em centavos inválido para Mercado Pago: ${cents}`);
  }
  return Number((cents / 100).toFixed(2));
}

export function decimalBrlToCents(amount: unknown): number {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) {
    throw new RangeError(`Valor decimal inválido retornado pelo Mercado Pago: ${String(amount)}`);
  }
  return Math.round(amount * 100);
}

export function mapMercadoPagoStatusToChargeEventType(
  mpStatus: string | null | undefined,
): ChargeEventType | null {
  switch ((mpStatus || '').toLowerCase()) {
    case 'approved':
      return 'paid';
    case 'cancelled':
      return 'canceled';
    case 'expired':
      return 'expired';
    case 'refunded':
      return 'refunded';
    default:
      return null;
  }
}

function getHeaderCaseInsensitive(
  headers: Record<string, string | undefined>,
  name: string,
): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower && typeof v === 'string') {
      return v.trim();
    }
  }
  return undefined;
}

export function parseMercadoPagoXSignature(
  headerValue: string | undefined,
): { ts: string; v1: string } | null {
  if (!headerValue || !headerValue.trim()) {
    return null;
  }

  let ts = '';
  let v1 = '';
  for (const part of headerValue.split(',')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key === 'ts') ts = val;
    if (key === 'v1') v1 = val;
  }

  if (!ts || !v1 || !/^\d+$/.test(ts) || !/^[a-fA-F0-9]{64}$/.test(v1)) {
    return null;
  }

  return { ts, v1: v1.toLowerCase() };
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = randomBytes(48).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier, 'utf8').digest('base64url');
  return { codeVerifier, codeChallenge };
}

function mapHttpStatusToProviderErrorCode(status: number): ProviderErrorCode {
  if (status === 404) return 'not_found';
  if (status === 429) return 'rate_limited';
  if (status >= 400 && status < 500) return 'invalid_request';
  return 'provider_unavailable';
}

export class MercadoPagoPixProvider implements PixPaymentProvider, AsyncSettlementReportProvider {
  readonly code = 'mercado_pago' as const;
  readonly capabilities: ProviderCapabilities = MERCADO_PAGO_DEFAULT_CAPABILITIES;

  private readonly apiBaseUrl: string;
  private readonly authBaseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(private readonly config: MercadoPagoProviderConfig = {}) {
    this.apiBaseUrl = (
      config.apiBaseUrl ||
      process.env.MERCADO_PAGO_API_BASE_URL ||
      'https://api.mercadopago.com'
    ).replace(/\/+$/, '');
    this.authBaseUrl = (
      config.authBaseUrl ||
      process.env.MERCADO_PAGO_AUTH_BASE_URL ||
      'https://auth.mercadopago.com.br'
    ).replace(/\/+$/, '');
    this.timeoutMs = config.timeoutMs ?? 10000;
    this.fetchFn = config.fetchImpl ?? fetch;
  }

  withContext(context: MercadoPagoExecutionContext): MercadoPagoPixProvider {
    return new MercadoPagoPixProvider({
      ...this.config,
      sellerAccessToken: context.sellerAccessToken,
      nativeSplitVerified: context.nativeSplitVerified,
      notificationUrl: context.notificationUrl,
    });
  }

  isAvailable(activation: PaymentActivation): boolean {
    return Boolean(
      activation.providerEnabled && activation.tenantEnabled && activation.pixEnabled,
    );
  }

  buildAuthorizationUrl(params: {
    state: string;
    codeChallenge?: string;
    redirectUri?: string;
    clientId?: string;
  }): ProviderResult<string> {
    const clientId = params.clientId || this.config.clientId || process.env.MERCADO_PAGO_CLIENT_ID;
    const redirectUri =
      params.redirectUri || this.config.redirectUri || process.env.MERCADO_PAGO_REDIRECT_URI;

    if (!clientId || !redirectUri) {
      return {
        ok: false,
        error: {
          code: 'provider_disabled',
          message: 'Credenciais OAuth do Mercado Pago (client_id / redirect_uri) não configuradas.',
          retryable: false,
        },
      };
    }

    const url = new URL(`${this.authBaseUrl}/authorization`);
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('platform_id', 'mp');
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('state', params.state);
    if (params.codeChallenge) {
      url.searchParams.set('code_challenge', params.codeChallenge);
      url.searchParams.set('code_challenge_method', 'S256');
    }
    return { ok: true, value: url.toString() };
  }

  async exchangeAuthorizationCode(params: {
    code: string;
    codeVerifier?: string;
    redirectUri?: string;
    clientId?: string;
    clientSecret?: string;
    environment?: 'sandbox' | 'production';
  }): Promise<ProviderResult<MercadoPagoOAuthTokenResponse>> {
    const clientId = params.clientId || this.config.clientId || process.env.MERCADO_PAGO_CLIENT_ID;
    const clientSecret =
      params.clientSecret || this.config.clientSecret || process.env.MERCADO_PAGO_CLIENT_SECRET;
    const redirectUri =
      params.redirectUri || this.config.redirectUri || process.env.MERCADO_PAGO_REDIRECT_URI;

    if (!clientId || !clientSecret || !redirectUri) {
      return {
        ok: false,
        error: {
          code: 'provider_disabled',
          message: 'Credenciais OAuth do Mercado Pago não configuradas.',
          retryable: false,
        },
      };
    }

    const form = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: redirectUri,
    });
    if (params.codeVerifier) {
      form.set('code_verifier', params.codeVerifier);
    }

    return this.requestOAuthToken(form, params.environment ?? 'production');
  }

  async refreshAccessToken(params: {
    refreshToken: string;
    clientId?: string;
    clientSecret?: string;
    environment?: 'sandbox' | 'production';
  }): Promise<ProviderResult<MercadoPagoOAuthTokenResponse>> {
    const clientId = params.clientId || this.config.clientId || process.env.MERCADO_PAGO_CLIENT_ID;
    const clientSecret =
      params.clientSecret || this.config.clientSecret || process.env.MERCADO_PAGO_CLIENT_SECRET;

    if (!clientId || !clientSecret) {
      return {
        ok: false,
        error: {
          code: 'provider_disabled',
          message: 'Credenciais OAuth do Mercado Pago não configuradas.',
          retryable: false,
        },
      };
    }

    const form = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'refresh_token',
      refresh_token: params.refreshToken,
    });

    return this.requestOAuthToken(form, params.environment ?? 'production');
  }

  async createPixCharge(
    request: PixChargeRequest,
    context?: MercadoPagoExecutionContext,
  ): Promise<ProviderResult<PixCharge>> {
    const detailed = await this.createPixChargeDetailed(request, context);
    if (!detailed.ok) return detailed;
    return { ok: true, value: detailed.value.charge };
  }

  async createPixChargeDetailed(
    request: PixChargeRequest,
    context?: MercadoPagoExecutionContext,
  ): Promise<MercadoPagoApiResult<MercadoPagoNormalizedChargeDetails>> {
    if (!context?.payerEmail || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(context.payerEmail)) {
      return { ok: false, error: { code: 'invalid_request', message: 'E-mail real do pagador obrigatório', retryable: false } };
    }
    const deviceSessionId = normalizeMercadoPagoDeviceSessionId(context.deviceSessionId);
    const token = context?.sellerAccessToken ?? this.config.sellerAccessToken;
    if (!token) {
      return {
        ok: false,
        error: {
          code: 'invalid_request',
          message: 'Token OAuth do restaurante ausente para criar cobrança Pix no Mercado Pago.',
          retryable: false,
        },
      };
    }

    const expiresAtIso = context?.expiresAt ?? mercadoPagoPixExpiresAt(request.expiresInSeconds);

    const payload: Record<string, unknown> = {
      transaction_amount: centsToDecimalBrl(request.amountCents),
      description: request.description || `Pedido ${request.orderId}`,
      payment_method_id: 'pix',
      external_reference: request.orderId,
      date_of_expiration: expiresAtIso,
      payer: {
        email: context.payerEmail,
      },
      metadata: {
        tenant_id: request.tenantId,
        store_id: request.storeId,
        order_id: request.orderId,
        payment_record_id: request.paymentRecordId,
      },
    };

    if (context.orderItems?.length) {
      payload.additional_info = {
        items: context.orderItems.map((item) => ({
          id: item.id,
          title: item.title,
          quantity: item.quantity,
          unit_price: item.unitPriceCents / 100,
        })),
      };
    }

    const notificationUrl = context?.notificationUrl ?? this.config.notificationUrl;
    if (notificationUrl) {
      payload.notification_url = notificationUrl;
    }

    // Verified native split or explicit backend H5 opt-in. Provider capability remains unchanged.
    const nativeSplitVerified =
      context?.nativeSplitVerified ?? this.config.nativeSplitVerified ?? false;
    if (
      request.nativeSplit &&
      request.nativeSplit.platformCommissionCents > 0 &&
      (nativeSplitVerified || context?.splitHomologationAuthorized === true)
    ) {
      payload.application_fee = centsToDecimalBrl(request.nativeSplit.platformCommissionCents);
    }

    const result = await this.requestJson<Record<string, any>>('POST', '/v1/payments', {
      token,
      idempotencyKey: request.idempotencyKey,
      extraHeaders: deviceSessionId ? { 'X-meli-session-id': deviceSessionId } : undefined,
      body: payload,
    });
    if (!result.ok) return result;

    return {
      ok: true,
      value: this.normalizePaymentResponse(result.value, request, expiresAtIso),
    };
  }

  async getPixCharge(
    providerChargeId: string,
    context?: MercadoPagoExecutionContext,
  ): Promise<ProviderResult<PixCharge & { events: ChargeEvent[] }>> {
    const detailed = await this.getPixChargeDetailed(providerChargeId, context);
    if (!detailed.ok) return detailed;
    return {
      ok: true,
      value: {
        ...detailed.value.charge,
        events: detailed.value.events,
      },
    };
  }

  async getPixChargeDetailed(
    providerChargeId: string,
    context?: MercadoPagoExecutionContext,
  ): Promise<ProviderResult<MercadoPagoNormalizedChargeDetails>> {
    const token = context?.sellerAccessToken ?? this.config.sellerAccessToken;
    if (!token) {
      return {
        ok: false,
        error: {
          code: 'invalid_request',
          message: 'Token OAuth do restaurante ausente para consultar cobrança no Mercado Pago.',
          retryable: false,
        },
      };
    }

    const result = await this.requestJson<Record<string, any>>(
      'GET',
      `/v1/payments/${encodeURIComponent(providerChargeId)}`,
      { token },
    );
    if (!result.ok) return result;

    if (String(result.value.status).toLowerCase() === 'rejected') {
      return { ok: true, value: this.normalizePaymentResponse(result.value) };
    }

    const refunds = await this.requestJson<any[]>('GET', `/v1/payments/${encodeURIComponent(providerChargeId)}/refunds`, { token });
    if (!refunds.ok) return refunds;
    if (!Array.isArray(refunds.value)) return { ok: false, error: { code: 'provider_unavailable', message: 'Lista de estornos inválida', retryable: true } };
    const approvedTotal = refunds.value.filter(r => r.status === 'approved')
      .reduce((sum,r) => sum + (typeof r.amount === 'number' ? decimalBrlToCents(r.amount) : 0), 0);
    if ((result.value.status === 'refunded' && approvedTotal !== decimalBrlToCents(result.value.transaction_amount))
      || (typeof result.value.transaction_amount_refunded === 'number'
        && approvedTotal !== decimalBrlToCents(result.value.transaction_amount_refunded))) {
      return { ok: false, error: { code: 'provider_unavailable', message: 'Evidências de estorno ainda inconsistentes', retryable: true } };
    }
    return { ok: true, value: { ...this.normalizePaymentResponse(result.value), refunds: refunds.value.map(r => ({
      id: String(r.id ?? ''), paymentId: String(r.payment_id ?? ''),
      amountCents: typeof r.amount === 'number' ? decimalBrlToCents(r.amount) : -1,
      status: String(r.status ?? 'unknown'),
    })) } };
  }

  async verifySandboxAccount(token: string, expectedSellerId: string): Promise<boolean> {
    return this.verifyAccountIdentity(token, expectedSellerId, 'sandbox');
  }

  async verifyAccountIdentity(
    token: string,
    expectedSellerId: string,
    environment: 'sandbox' | 'production',
  ): Promise<boolean> {
    const result = await this.requestJson<Record<string, any>>('GET', '/users/me', { token });
    if (!result.ok || String(result.value?.id) !== expectedSellerId) {
      return false;
    }
    const isTestUser = Array.isArray(result.value?.tags) && result.value.tags.includes('test_user');
    if (environment === 'sandbox') {
      return isTestUser;
    }
    return !isTestUser;
  }

  async verifyReleaseReportAccount(token:string, expectedSellerId:string, environment:'sandbox'|'production'):Promise<MercadoPagoApiResult<boolean>> {
    const result=await this.requestJson<Record<string,any>>('GET','/users/me',{token});
    if(!result.ok)return result;
    const testUser=Array.isArray(result.value.tags)&&result.value.tags.includes('test_user');
    return {ok:true,value:String(result.value.id)===expectedSellerId&&testUser===(environment==='sandbox')};
  }

  async refundPixCharge(
    request: PixRefundRequest,
    context?: MercadoPagoExecutionContext,
  ): Promise<ProviderResult<PixRefund>> {
    const token = context?.sellerAccessToken ?? this.config.sellerAccessToken;
    if (!token) {
      return {
        ok: false,
        error: {
          code: 'invalid_request',
          message: 'Token OAuth do restaurante ausente para estornar cobrança no Mercado Pago.',
          retryable: false,
        },
      };
    }

    const body =
      request.amountCents > 0 ? { amount: centsToDecimalBrl(request.amountCents) } : {};

    const result = await this.requestJson<Record<string, any>>(
      'POST',
      `/v1/payments/${encodeURIComponent(request.providerChargeId)}/refunds`,
      {
        token,
        idempotencyKey: request.idempotencyKey,
        extraHeaders: {
          'X-Render-In-Process-Refunds': 'true',
        },
        body,
      },
    );
    if (!result.ok) return result;

    if (result.value.status !== 'approved' || !result.value.id
      || String(result.value.payment_id ?? '') !== request.providerChargeId
      || typeof result.value.amount !== 'number') {
      return { ok: false, error: { code: 'provider_unavailable', message: 'Estorno ainda não confirmado pelo provedor', retryable: true } };
    }
    return {
      ok: true,
      value: {
        providerRefundId: String(result.value.id),
        amountCents:
          typeof result.value.amount === 'number'
            ? decimalBrlToCents(result.value.amount)
            : request.amountCents,
      },
    };
  }

  async createSettlementReport(
    request: SettlementReportRequest,
    context?: MercadoPagoExecutionContext,
  ): Promise<MercadoPagoApiResult<SettlementReportTask>> {
    const token = context?.sellerAccessToken ?? this.config.sellerAccessToken;
    if (!token) {
      return {
        ok: false,
        error: {
          code: 'invalid_request',
          message: 'Token OAuth do restaurante ausente para solicitar Release Report.',
          retryable: false,
        },
      };
    }
    let beginDate:string,endDate:string;
    try {
      beginDate=serializeReleaseReportInstant(request.beginDate);
      endDate=serializeReleaseReportInstant(request.endDate);
      if(Date.parse(endDate)<=Date.parse(beginDate)) throw new Error('invalid_range');
    } catch {
      return {ok:false,error:{code:'invalid_request',message:'Período do relatório inválido.',retryable:false}};
    }
    const res = await this.requestJson<Record<string, any>>(
      'POST',
      '/v1/account/release_report',
      {
        token,
        body: {
          begin_date: beginDate,
          end_date: endDate,
        },
      },
    );
    if (!res.ok) return res;
    const taskId = String(res.value.id ?? res.value.task_id ?? '').trim();
    if (!taskId) {
      return {
        ok: false,
        error: {
          code: 'provider_unavailable',
          message: 'Release Report não retornou task_id válido.',
          retryable: true,
        },
      };
    }
    return {
      ok: true,
      value: {
        taskId,
        status: 'pending',
        reportId: res.value.report_id == null ? null : String(res.value.report_id),
        providerStatus: String(res.value.status ?? 'pending'),
        fileName: typeof res.value.file_name === 'string' ? res.value.file_name : null,
      },
    };
  }

  async getSettlementReportTask(
    taskId: string,
    context?: MercadoPagoExecutionContext,
  ): Promise<MercadoPagoApiResult<SettlementReportTask>> {
    const token = context?.sellerAccessToken ?? this.config.sellerAccessToken;
    if (!token) {
      return {
        ok: false,
        error: {
          code: 'invalid_request',
          message: 'Token OAuth do restaurante ausente para consultar Release Report.',
          retryable: false,
        },
      };
    }
    const res = await this.requestJson<Record<string, any>>(
      'GET',
      `/v1/account/release_report/task/${encodeURIComponent(taskId)}`,
      { token },
    );
    if (!res.ok) return res;
    const rawStatus = String(res.value.status ?? 'pending').toLowerCase();
    const identity = context?.reportIdentity;
    if (identity && (String(res.value.id)!==taskId || !matchesReleaseIdentity(res.value,identity,'task',undefined,res.value.is_reserve===true))) {
      const row=res.value, issues:string[]=[];
      if(String(row.id)!==taskId)issues.push('task_id');
      if(row.user_id!=null ? String(row.user_id)!==identity.accountId : String(row.account_id)!==identity.accountId)issues.push('owner');
      if(row.account_id==null)issues.push('account_missing');
      if(row.currency_id!=='BRL')issues.push('currency');
      if(String(row.format).toUpperCase()!=='CSV')issues.push('format');
      if(row.is_test!==identity.test)issues.push('environment');
      if(Math.abs(Date.parse(row.begin_date)-Date.parse(identity.beginDate))>=1000 || !Number.isFinite(Date.parse(row.begin_date)))issues.push('begin_date');
      if(Math.abs(Date.parse(row.end_date)-Date.parse(identity.endDate))>1000 || !Number.isFinite(Date.parse(row.end_date)))issues.push('end_date');
      if(!issues.length)issues.push('report_type_or_period');
      return { ok:false,error:{code:'invalid_request',message:'Identidade do relatório incompatível.',retryable:false,integrityChecks:issues} };
    }
    const status: SettlementReportTask['status'] =
      rawStatus === 'ready' || rawStatus === 'generated' || rawStatus === 'completed' || rawStatus === 'processed'
        ? 'ready'
        : rawStatus === 'failed' || rawStatus === 'error'
          ? 'failed'
          : rawStatus === 'processing'
            ? 'processing'
            : 'pending';
    return {
      ok: true,
      value: {
        taskId,
        status,
        reportId: res.value.report_id == null ? null : String(res.value.report_id),
        providerStatus: rawStatus,
        reportAccountId: res.value.account_id == null ? undefined : String(res.value.account_id),
        isReserve: res.value.is_reserve === true,
        beginDate: res.value.begin_date,
        endDate: res.value.end_date,
        fileName: typeof res.value.file_name === 'string' ? res.value.file_name : null,
      },
    };
  }

  async downloadSettlementReport(
    fileName: string,
    context?: MercadoPagoExecutionContext,
  ): Promise<MercadoPagoApiResult<{ rawContent: string; format: 'csv' | 'xlsx' }>> {
    if (!/^[a-zA-Z0-9_.-]{1,200}\.csv$/i.test(fileName) || fileName.includes('..')) {
      return { ok: false, error: { code: 'invalid_request', message: 'Nome de relatório inválido.', retryable: false } };
    }
    const token = context?.sellerAccessToken ?? this.config.sellerAccessToken;
    if (!token) {
      return {
        ok: false,
        error: {
          code: 'invalid_request',
          message: 'Token OAuth do restaurante ausente para baixar Release Report.',
          retryable: false,
        },
      };
    }
    let response: Response;
    try {
      response = await this.fetchFn(
        `${this.apiBaseUrl}/v1/account/release_report/${encodeURIComponent(fileName)}`,
        {
          method: 'GET',
          redirect: 'error',
          headers: {
            accept: 'text/csv, application/json',
            authorization: `Bearer ${token}`,
          },
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );
    } catch (error) {
      return {
        ok: false,
        error: {
          code: 'provider_unavailable',
          transportKind: error instanceof Error && ['TimeoutError','AbortError'].includes(error.name)?'timeout':'network',
          message: `Erro ao baixar Release Report Mercado Pago: ${error instanceof Error ? error.message : 'erro desconhecido'}`,
          retryable: true,
        },
      };
    }
    if (!response.ok) {
      return {
        ok: false,
        error: {
          code: mapHttpStatusToProviderErrorCode(response.status),
          message: `Mercado Pago Release Report erro (${response.status})`,
          retryable: response.status === 429 || response.status >= 500,
          httpStatus: response.status,
        },
      };
    }
    const reader = response.body?.getReader();
    if (!reader) return { ok: false, error: { code: 'invalid_request', message: 'Relatório vazio.', retryable: false } };
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 5_000_000) {
        await reader.cancel();
        return { ok: false, error: { code: 'invalid_request', message: 'Relatório excede 5 MB.', retryable: false } };
      }
      parts.push(chunk.value);
    }
    const rawContent = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts));
    return { ok: true, value: { rawContent, format: 'csv' } };
  }

  async getReleaseReportConfig(token:string) {
    return this.requestJson<Record<string,any>>('GET','/v1/account/release_report/config',{token});
  }

  async saveReleaseReportConfig(token:string, body:Record<string,unknown>, exists:boolean) {
    return this.requestJson<Record<string,any>>(exists?'PUT':'POST','/v1/account/release_report/config',{token,body});
  }

  async listReleaseReportTasks(token:string) {
    return this.requestJson<any[]>('GET','/v1/account/release_report/list',{token});
  }

  async searchReleaseReports(_beginDate: string, _endDate: string, token: string, accountId?:string) {
    const rows:any[]=[];
    for(let offset=0;offset<10000;offset+=100) {
      const result=await this.requestJson<any>('GET', `/v1/account/release_report/search?${new URLSearchParams({limit:'100',offset:String(offset),...(accountId?{account_id:accountId,currency_id:'BRL',format:'CSV'}:{})})}`, {token});
      if(!result.ok)return result;
      const page=Array.isArray(result.value)?result.value:result.value.results;
      if(!Array.isArray(page))return {ok:false as const,error:{code:'invalid_request' as const,message:'Pesquisa de relatórios inválida',retryable:false}};
      if(page.length>100 || (result.value.paging?.offset!=null && result.value.paging.offset!==offset))return {ok:false as const,error:{code:'invalid_request' as const,message:'Página de relatórios incompatível',retryable:false}};
      rows.push(...page);
      const total=result.value.paging?.total;
      if((Number.isInteger(total) && rows.length>=total) || (!Number.isInteger(total)&&page.length<100))return {ok:true as const,value:rows};
      if(page.length===0)break;
    }
    return {ok:false as const,error:{code:'invalid_request' as const,message:'Pesquisa incompleta: limite de paginação',retryable:false}};
  }

  async listSettlements(_input: {
    from: string;
    to: string;
  }): Promise<ProviderResult<ProviderSettlement[]>> {
    return {
      ok: false,
      error: {
        code: 'unsupported_capability',
        message: 'Consulta de liquidações ainda não habilitada para Mercado Pago no MVP-13B.',
        retryable: false,
      },
    };
  }

  verifyWebhookSignature(
    input: MercadoPagoWebhookInput,
    options?: { secret?: string; nowSeconds?: number; maxAgeSeconds?: number },
  ): boolean {
    const secret =
      options?.secret ??
      this.config.webhookSecret ??
      process.env.MERCADO_PAGO_WEBHOOK_SECRET;

    if (!secret || !secret.trim()) {
      return false;
    }

    const xSignature = getHeaderCaseInsensitive(input.headers, 'x-signature');
    const xRequestId = getHeaderCaseInsensitive(input.headers, 'x-request-id');
    const parsedSig = parseMercadoPagoXSignature(xSignature);

    if (!parsedSig || !xRequestId) {
      return false;
    }

    const maxAgeSeconds = options?.maxAgeSeconds ?? this.config.webhookMaxAgeSeconds ?? 300;
    if (maxAgeSeconds > 0) {
      const nowSec = options?.nowSeconds ?? webhookVerificationTime();
      const tsSec = Number(parsedSig.ts);
      if (!Number.isFinite(tsSec) || Math.abs(nowSec - tsSec) > maxAgeSeconds) {
        return false;
      }
    }

    const rawDataId = this.extractWebhookDataId(input);
    if (!rawDataId) {
      return false;
    }

    const normalizedDataId = /^[a-zA-Z0-9]+$/.test(rawDataId)
      ? rawDataId.toLowerCase()
      : rawDataId;

    const manifest = `id:${normalizedDataId};request-id:${xRequestId};ts:${parsedSig.ts};`;
    const expectedHmac = createHmac('sha256', secret.trim()).update(manifest, 'utf8').digest('hex');

    const expectedBuf = Buffer.from(expectedHmac, 'hex');
    const receivedBuf = Buffer.from(parsedSig.v1, 'hex');
    if (expectedBuf.length !== receivedBuf.length) {
      return false;
    }

    return timingSafeEqual(expectedBuf, receivedBuf);
  }

  parseWebhook(input: MercadoPagoWebhookInput): ProviderResult<ChargeEvent[]> {
    if (!this.verifyWebhookSignature(input)) {
      return {
        ok: false,
        error: {
          code: 'invalid_signature',
          message: 'Assinatura x-signature do webhook Mercado Pago inválida ou ausente.',
          retryable: false,
        },
      };
    }

    let parsedBody: Record<string, any> = {};
    try {
      parsedBody = input.rawBody ? JSON.parse(input.rawBody) : {};
    } catch {
      return {
        ok: false,
        error: {
          code: 'invalid_request',
          message: 'Payload JSON inválido no webhook Mercado Pago.',
          retryable: false,
        },
      };
    }

    if (!isMercadoPagoPaymentNotification(parsedBody, input.query)) {
      return { ok: true, value: [] };
    }

    const providerChargeId = this.extractWebhookDataId(input);
    if (!providerChargeId) {
      return {
        ok: false,
        error: {
          code: 'invalid_request',
          message: 'Identificador data.id ausente no webhook Mercado Pago.',
          retryable: false,
        },
      };
    }

    const action = String(parsedBody.action || parsedBody.type || '');
    const mpStatus = parsedBody.data?.status ?? this.inferStatusFromAction(action);
    const mappedType = mapMercadoPagoStatusToChargeEventType(mpStatus);
    if (!mappedType) {
      return { ok: true, value: [] };
    }

    const providerEventId =
      String(parsedBody.id || '').trim() ||
      getHeaderCaseInsensitive(input.headers, 'x-request-id') ||
      createHash('sha256').update(input.rawBody || '').digest('hex');

    const amountCents =
      typeof parsedBody.data?.transaction_amount === 'number'
        ? decimalBrlToCents(parsedBody.data.transaction_amount)
        : undefined;

    const event: ChargeEvent = {
      providerEventId,
      chargeId: providerChargeId,
      providerCode: this.code,
      type: mappedType,
      occurredAt: String(parsedBody.date_created || new Date().toISOString()),
      ...(amountCents !== undefined ? { amountCents } : {}),
    };

    return { ok: true, value: [event] };
  }

  extractWebhookDataId(input: MercadoPagoWebhookInput): string | null {
    const queryDataId = input.query?.['data.id'] || input.query?.['id'];
    if (queryDataId && String(queryDataId).trim()) {
      return String(queryDataId).trim();
    }

    try {
      const parsed = input.rawBody ? JSON.parse(input.rawBody) : {};
      const bodyId = parsed?.data?.id;
      if (bodyId !== undefined && bodyId !== null && String(bodyId).trim()) {
        return String(bodyId).trim();
      }
    } catch {
      return null;
    }

    return null;
  }

  private inferStatusFromAction(action: string): string {
    const lower = action.toLowerCase();
    if (lower.includes('approved') || lower.includes('paid')) return 'approved';
    if (lower.includes('cancel')) return 'cancelled';
    if (lower.includes('expire')) return 'expired';
    if (lower.includes('refund')) return 'refunded';
    return 'pending';
  }

  private normalizePaymentResponse(
    data: Record<string, any>,
    request?: PixChargeRequest,
    fallbackExpiresAt?: string,
  ): MercadoPagoNormalizedChargeDetails {
    const txData = data?.point_of_interaction?.transaction_data ?? {};
    const amountCents =
      typeof data.transaction_amount === 'number'
        ? decimalBrlToCents(data.transaction_amount)
        : (request?.amountCents ?? 0);

    const providerChargeId = String(data.id);
    const rawStatus = String(data.status || 'pending');
    const statusDetail = typeof data.status_detail === 'string' ? data.status_detail.trim() : '';
    const mappedEventType = mapMercadoPagoStatusToChargeEventType(rawStatus);
    const events: ChargeEvent[] = mappedEventType
      ? [
          {
            providerEventId: `lookup:${providerChargeId}:${rawStatus}`,
            chargeId: providerChargeId,
            providerCode: this.code,
            type: mappedEventType,
            occurredAt: String(
              data.date_approved || data.date_last_updated || data.date_created || new Date().toISOString(),
            ),
            ...(mappedEventType === 'paid' || mappedEventType === 'refunded'
              ? { amountCents }
              : {}),
          },
        ]
      : [];

    const charge: PixCharge = {
      providerCode: this.code,
      providerChargeId,
      amountCents,
      qrCodePayload: typeof txData.qr_code === 'string' ? txData.qr_code : null,
      expiresAt:
        typeof data.date_of_expiration === 'string'
          ? data.date_of_expiration
          : (fallbackExpiresAt ?? new Date(Date.now() + 1800 * 1000).toISOString()),
      ...(request?.commissionSnapshot ? { commissionSnapshot: request.commissionSnapshot } : {}),
    };

    return {
      refunds: [],
      financialEvidence: {
        id: providerChargeId,
        status: rawStatus,
        transaction_amount: data.transaction_amount,
        transaction_amount_refunded: data.transaction_amount_refunded,
        application_fee: typeof data.application_fee==='number' ? data.application_fee : undefined,
        date_last_updated: data.date_last_updated,
        date_approved: data.date_approved,
        charges_details: Array.isArray(data.charges_details) ? data.charges_details.slice(0,100).map((charge:any)=>({
          name:charge?.name,type:charge?.type,amounts:{original:charge?.amounts?.original,refunded:charge?.amounts?.refunded},
          accounts:{from:charge?.accounts?.from,to:charge?.accounts?.to},
        })) : undefined,
        money_release_status: data.money_release_status,
        money_release_date: data.money_release_date,
        transaction_details: { net_received_amount: data.transaction_details?.net_received_amount },
        fee_details: Array.isArray(data.fee_details) ? data.fee_details.slice(0, 100).map((fee: any) => ({
          type: fee?.type, amount: fee?.amount, fee_payer: fee?.fee_payer,
        })) : undefined,
      },
      currency: typeof data.currency_id === 'string' ? data.currency_id : null,
      paymentMethod: typeof data.payment_method_id === 'string' ? data.payment_method_id : null,
      externalReference: typeof data.external_reference === 'string' ? data.external_reference : null,
      liveMode: typeof data.live_mode === 'boolean' ? data.live_mode : null,
      charge,
      rawStatus,
      rawStatusDetail: /^[a-zA-Z0-9_]{1,128}$/.test(statusDetail) ? statusDetail : null,
      receivingAccountId:
        data?.collector_id !== undefined && data?.collector_id !== null
          ? String(data.collector_id)
          : null,
      ticketUrl: typeof txData.ticket_url === 'string' ? txData.ticket_url : null,
      qrCodeBase64:
        typeof txData.qr_code_base64 === 'string' ? txData.qr_code_base64 : null,
      events,
    };
  }

  private async requestOAuthToken(
    form: URLSearchParams,
    environment: 'sandbox' | 'production' = 'sandbox',
  ): Promise<ProviderResult<MercadoPagoOAuthTokenResponse>> {
    if (environment === 'sandbox') {
      form.set('test_token', 'true');
    } else {
      form.delete('test_token');
    }
    let response: Response;
    try {
      response = await this.fetchFn(`${this.apiBaseUrl}/oauth/token`, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      return {
        ok: false,
        error: {
          code: 'provider_unavailable',
          message: `Falha de rede/timeout no OAuth Mercado Pago: ${error instanceof Error ? error.message : 'erro desconhecido'}`,
          retryable: true,
        },
      };
    }

    const json = ((await response.json().catch(() => ({}))) ?? {}) as Record<string, any>;
    if (!response.ok || !json.access_token || typeof json.live_mode !== 'boolean') {
      return {
        ok: false,
        error: {
          code: mapHttpStatusToProviderErrorCode(response.status || 502),
          message: `Mercado Pago OAuth recusou requisição (${response.status}): ${[json.error, json.message].filter(Boolean).join(' - ') || 'erro desconhecido'}`,
          retryable: response.status === 429 || response.status >= 500,
        },
      };
    }

    return {
      ok: true,
      value: {
        accessToken: String(json.access_token),
        refreshToken: typeof json.refresh_token === 'string' ? json.refresh_token : null,
        expiresInSeconds: typeof json.expires_in === 'number' ? json.expires_in : 21600,
        scope:
          typeof json.scope === 'string'
            ? json.scope.split(/\s+/).filter(Boolean)
            : [],
        userId: json.user_id !== undefined && json.user_id !== null ? String(json.user_id) : null,
        publicKey: typeof json.public_key === 'string' ? json.public_key : null,
        liveMode: Boolean(json.live_mode),
      },
    };
  }

  private async requestJson<T>(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    opts: {
      token: string;
      idempotencyKey?: string;
      extraHeaders?: Record<string, string>;
      body?: Record<string, unknown>;
    },
  ): Promise<MercadoPagoApiResult<T>> {
    const headers: Record<string, string> = {
      accept: 'application/json',
      authorization: `Bearer ${opts.token}`,
      ...(opts.extraHeaders || {}),
    };

    if (opts.idempotencyKey) {
      headers['X-Idempotency-Key'] = opts.idempotencyKey;
    }

    if (opts.body !== undefined) {
      headers['content-type'] = 'application/json';
    }

    let response: Response;
    try {
      response = await this.fetchFn(`${this.apiBaseUrl}${path}`, {
        method,
        redirect: 'error',
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const errorObj: ProviderError & {transportKind?:string} = {
        transportKind: error instanceof Error && ['TimeoutError','AbortError'].includes(error.name)?'timeout':'network',
        code: 'provider_unavailable',
        message: `Erro de transporte/timeout Mercado Pago: ${error instanceof Error ? error.message : 'erro desconhecido'}`,
        retryable: true,
      };
      return { ok: false, error: errorObj };
    }

    const json = ((await response.json().catch(() => ({}))) ?? {}) as Record<string, any>;
    if (!response.ok) {
      const causeCodes = (Array.isArray(json.cause) ? json.cause : [])
        .slice(0, 5)
        .map((cause: { code?: string | number } | null) => String(cause?.code ?? ''))
        .filter((code: string) => /^\d{1,6}$/.test(code));
      const detail =
        typeof json.message === 'string'
          ? json.message
          : typeof json.error === 'string'
            ? json.error
            : `HTTP ${response.status}`;
      return {
        ok: false,
        error: {
          code: mapHttpStatusToProviderErrorCode(response.status),
          message: `Mercado Pago API erro (${response.status}): ${detail}`,
          retryable: response.status === 429 || response.status >= 500,
          httpStatus: response.status,
          causeCodes,
          officialCode: [json.error,json.message].find(value=>typeof value==='string' && /^[a-z][a-z0-9_]{1,80}$/.test(value)),
        },
      };
    }

    return { ok: true, value: json as T };
  }
}

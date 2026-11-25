import { Injectable, Logger } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import {
  Food99FinancialAuthError,
  Food99FinancialTokenCredentials,
  Food99FinancialTokenService,
  validateTrustedFinancialUrl,
} from './food99-financial-token.service.js';

export function resolveTrustedFinancialBaseUrl(
  environment: 'sandbox' | 'production',
  productionFallback = 'https://openapi.99food.com',
): string {
  if (environment === 'sandbox') {
    const sandboxUrl =
      process.env.NINE9FOOD_FINANCIAL_SANDBOX_BASE_URL?.trim() ||
      process.env.NINE9FOOD_SANDBOX_BASE_URL?.trim();
    if (!sandboxUrl) {
      throw new Food99FinancialApiError(
        'FINANCIAL_SANDBOX_URL_REQUIRED',
        'Ambiente sandbox da Financial API 99Food exige NINE9FOOD_FINANCIAL_SANDBOX_BASE_URL ou NINE9FOOD_SANDBOX_BASE_URL configurado (nunca usa URL de produção).',
        false,
      );
    }
    return validateTrustedFinancialUrl(sandboxUrl, 'sandbox');
  }

  const prodUrl = process.env.NINE9FOOD_FINANCIAL_API_BASE_URL?.trim() || productionFallback;
  return validateTrustedFinancialUrl(prodUrl, 'production');
}

const FINANCIAL_IDENTIFIER_FIELDS = new Set([
  'orderId',
  'dayPaymentID',
  'dayPaymentId',
  'weekPaymentId',
  'weekPaymentID',
  'shopId',
  'shopID',
  'acceptor_code',
  'businessTime',
  'orderIndex',
  'payeeCnpj',
  'payerCnpj',
  'payerCNpj',
]);

const FINANCIAL_MONEY_FIELDS = new Set([
  'orderAmount',
  'settlementAmount',
  'commissionAmount',
  'mealOriginalAmount',
  'shopDeliveryAmount',
  'shopPreTips',
  'freeDeliveryOutcome',
  'freeDeliverySubsidy',
  'commissionBaseAmount',
  'commissionSubsidyAmount',
  'b2pDeliveryAmount',
  'payCommissionAmount',
  'minValueDifferenceAmount',
  'shopActivityOutcome',
  'shopActivitySubsidy',
  'mealLossDeductAmount',
  'vatAmount',
  'merchantAppealAmount',
  'monthlyServicePrice',
  'gmv',
  'monthlyServiceBasePrice',
  'withdrawAmount',
  'cnpjWithdrawAmount',
  'cercAmount',
]);

const MAX_WINDOW_DAYS = 31;
const MAX_BACKFILL_MONTHS = 3;

export interface Food99DateWindow {
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
}

export class Food99FinancialApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly retryable: boolean = false,
    public readonly statusCode?: number,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'Food99FinancialApiError';
  }
}

const REDACTED_KEYS = new Set([
  'secret',
  'clientsecret',
  'client_secret',
  'appsecret',
  'app_secret',
  'token',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'authorization',
  'cookie',
  'password',
  'customername',
  'customer_name',
  'customerphone',
  'customer_phone',
  'receivername',
  'receiver_name',
  'receiverphone',
  'receiver_phone',
  'buyername',
  'buyer_name',
  'buyerphone',
  'buyer_phone',
  'phone',
  'mobile',
  'email',
  'cpf',
  'rg',
  'address',
  'street',
  'neighborhood',
  'complement',
  'cep',
  'postalcode',
  'postal_code',
]);

/**
 * Sanitiza recursivamente payloads brutos recebidos da 99Food removendo segredos,
 * tokens e PII de clientes antes da persistência em `raw_payload_sanitized`.
 */
export function sanitizeFood99FinancialPayload(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (depth > 6) return '[TRUNCATED]';
  if (Array.isArray(value)) {
    return value.slice(0, 500).map((item) => sanitizeFood99FinancialPayload(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (REDACTED_KEYS.has(key.toLowerCase())) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = sanitizeFood99FinancialPayload(v, depth + 1);
      }
    }
    return out;
  }
  if (typeof value === 'string' && value.length > 2000) {
    return `${value.slice(0, 2000)}…`;
  }
  return value;
}

export function sanitizeFood99ErrorMessage(message: string): string {
  return message
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(
      /("?(?:client_?secret|app_?secret|access_?token|refresh_?token|secret|token|authorization|cookie|set-cookie|password)"?\s*[:=]\s*)"?[^"\s,;}{]+("?)/gi,
      '$1$2[REDACTED]$2',
    )
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED_EMAIL]')
    .trim()
    .slice(0, 350);
}

function maskFood99StoreId(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '****';
  if (trimmed.length <= 4) return '****';
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

/**
 * Parser JSON lossless para a Financial API da 99Food:
 * converte números literais de IDs longos e campos monetários decimais/inteiros
 * em strings antes do JSON.parse para evitar perda de precisão IEEE-754.
 */
export function parseFood99FinancialJson(rawText: string): unknown {
  const quoteField = (field: string): string => field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const fieldsToQuote = [...FINANCIAL_IDENTIFIER_FIELDS, ...FINANCIAL_MONEY_FIELDS];
  const scalarFieldPattern = new RegExp(
    `("(?:${fieldsToQuote.map(quoteField).join('|')})"\\s*:\\s*)(-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)`,
    'g',
  );

  let transformed = rawText.replace(scalarFieldPattern, '$1"$2"');
  transformed = transformed.replace(
    /("dayPaymentIDList"\s*:\s*\[)([^\]]*)(\])/g,
    (_m, prefix: string, body: string, suffix: string) => {
      const quotedBody = body.replace(/(^|,)\s*(-?\d+)\s*(?=,|$)/g, '$1"$2"');
      return `${prefix}${quotedBody}${suffix}`;
    },
  );

  return JSON.parse(transformed);
}

/**
 * Converte valor monetário da Financial API v3 da 99Food para centavos inteiros assinados.
 * Contrato comprovado pelo repositório de referência (`Gestor-Delivery-SaaS-PRO`):
 * a 99Food envia valores em centavos inteiros (minor units), preservando o sinal recebido.
 * Frações decimais inesperadas são rejeitadas explicitamente para evitar erro de escala de 100x.
 */
export function parseFood99FinancialCents(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw)) {
      throw new Food99FinancialApiError(
        'FINANCIAL_INVALID_MONEY_VALUE',
        `Valor monetário deve ser inteiro seguro em centavos (recebido: ${String(raw).slice(0, 32)}).`,
        false,
      );
    }
    return raw === 0 ? 0 : raw;
  }
  const text = String(raw).trim();
  if (!text) return null;
  if (!/^-?\d+$/.test(text)) {
    throw new Food99FinancialApiError(
      'FINANCIAL_INVALID_MONEY_VALUE',
      `Valor monetário inválido recebido da 99Food (esperado centavos inteiros): ${text.slice(0, 32)}`,
      false,
    );
  }
  const big = BigInt(text);
  if (big > BigInt(Number.MAX_SAFE_INTEGER) || big < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new Food99FinancialApiError(
      'FINANCIAL_MONEY_OVERFLOW',
      'Valor monetário excede faixa segura de centavos.',
      false,
    );
  }
  return Number(big);
}

export function validateFood99FinancialRange(startDate: string, endDate: string): void {
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) {
    throw new Food99FinancialApiError('FINANCIAL_INVALID_DATE_RANGE', 'Datas inválidas.', false);
  }
  if (start > end) {
    throw new Food99FinancialApiError(
      'FINANCIAL_INVALID_DATE_RANGE',
      'Data inicial não pode ser maior que a data final.',
      false,
    );
  }
  const diffDays = Math.floor((end.getTime() - start.getTime()) / 86_400_000) + 1;
  if (diffDays > MAX_WINDOW_DAYS) {
    throw new Food99FinancialApiError(
      'FINANCIAL_WINDOW_TOO_LARGE',
      `Cada janela da 99Food suporta no máximo ${MAX_WINDOW_DAYS} dias.`,
      false,
    );
  }
}

export function splitFood99FinancialBackfill(
  startDate: string,
  endDate: string,
): Food99DateWindow[] {
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start > end) {
    throw new Food99FinancialApiError('FINANCIAL_INVALID_DATE_RANGE', 'Intervalo de datas inválido.', false);
  }

  const maxStart = new Date(
    Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - MAX_BACKFILL_MONTHS, end.getUTCDate()),
  );
  if (start < maxStart) {
    throw new Food99FinancialApiError(
      'FINANCIAL_BACKFILL_LIMIT_EXCEEDED',
      `O backfill máximo permitido pela 99Food é de ${MAX_BACKFILL_MONTHS} meses.`,
      false,
    );
  }

  const windows: Food99DateWindow[] = [];
  let cursor = new Date(start.getTime());
  while (cursor <= end) {
    const winEnd = new Date(cursor.getTime() + (MAX_WINDOW_DAYS - 1) * 86_400_000);
    const actualEnd = winEnd > end ? end : winEnd;
    windows.push({
      startDate: cursor.toISOString().slice(0, 10),
      endDate: actualEnd.toISOString().slice(0, 10),
    });
    cursor = new Date(actualEnd.getTime() + 86_400_000);
  }
  return windows;
}

export function computePayloadSha256(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export interface FetchPagedResult {
  items: Record<string, unknown>[];
  hasMore: boolean;
  nextPageNo: number;
  totalPages: number;
}

@Injectable()
export class Food99FinancialClientService {
  private readonly logger = new Logger(Food99FinancialClientService.name);

  constructor(private readonly tokenService: Food99FinancialTokenService) { }

  async fetchBillDetailPage(params: {
    credentials: Food99FinancialTokenCredentials;
    acceptorCode: string;
    startDate: string;
    endDate: string;
    pageNo: number;
    pageSize: number;
    timeoutMs: number;
  }): Promise<FetchPagedResult> {
    return this.fetchPaged({
      ...params,
      endpointPath: '/v3/finance/finance/getShopBillDetail',
    });
  }

  async fetchSettlementPage(params: {
    credentials: Food99FinancialTokenCredentials;
    acceptorCode: string;
    startDate: string;
    endDate: string;
    pageNo: number;
    pageSize: number;
    timeoutMs: number;
  }): Promise<FetchPagedResult> {
    return this.fetchPaged({
      ...params,
      endpointPath: '/v3/finance/finance/getShopBillWeek',
    });
  }

  private async fetchPaged(params: {
    credentials: Food99FinancialTokenCredentials;
    endpointPath: string;
    acceptorCode: string;
    startDate: string;
    endDate: string;
    pageNo: number;
    pageSize: number;
    timeoutMs: number;
  }): Promise<FetchPagedResult> {
    validateFood99FinancialRange(params.startDate, params.endDate);
    const pageSize = Math.min(Math.max(params.pageSize, 1), 200);
    const body = {
      acceptor_code: params.acceptorCode,
      start_date: params.startDate.replace(/-/g, ''),
      end_date: params.endDate.replace(/-/g, ''),
      page_no: params.pageNo,
      page_size: pageSize,
    };

    const environment = params.credentials.environment ?? 'production';
    const trustedBaseUrl = validateTrustedFinancialUrl(
      params.credentials.baseUrl,
      environment,
    );
    const parsedHost = new URL(trustedBaseUrl).host;
    const maskedStoreId = maskFood99StoreId(params.acceptorCode);
    const trustedCreds: Food99FinancialTokenCredentials = {
      ...params.credentials,
      baseUrl: trustedBaseUrl,
      environment,
    };

    let token = await this.tokenService.getAccessToken(trustedCreds, {
      timeoutMs: params.timeoutMs,
    });

    const url = `${trustedBaseUrl}${params.endpointPath}`;

    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), params.timeoutMs);
      const correlationId = randomUUID();

      try {
        const response = await fetch(url, {
          method: 'POST',
          redirect: 'error',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
            'x-correlation-id': correlationId,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        if (response.status === 401 && attempt === 0) {
          this.tokenService.clearCache();
          token = await this.tokenService.getAccessToken(trustedCreds, {
            forceRefresh: true,
            timeoutMs: params.timeoutMs,
          });
          continue;
        }

        const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
        const headerTraceId = this.extractHeaderTraceId(response.headers);
        if (
          contentType.includes('text/html') ||
          contentType.includes('application/xml') ||
          contentType.includes('text/xml') ||
          (contentType &&
            !contentType.includes('application/json') &&
            !contentType.includes('text/json') &&
            !contentType.includes('text/plain'))
        ) {
          this.logger.warn({
            event: 'food99_financial_unexpected_content_type',
            endpoint: params.endpointPath,
            environment,
            host: parsedHost,
            startDate: body.start_date,
            endDate: body.end_date,
            pageNo: params.pageNo,
            pageSize,
            storeId: maskedStoreId,
            httpStatus: response.status,
            contentType,
            correlationId,
            providerTraceId: headerTraceId,
          });
          throw new Food99FinancialApiError(
            'FINANCIAL_API_UNEXPECTED_CONTENT_TYPE',
            sanitizeFood99ErrorMessage(
              `Content-Type inesperado da Financial API da 99Food em ${params.endpointPath} (HTTP ${response.status}, contentType=${contentType}${headerTraceId ? `, trace=${headerTraceId}` : ''}, cid=${correlationId}).`,
            ),
            false,
            502,
          );
        }

        const rawText = await response.text();
        let payload: Record<string, unknown> | null = null;
        try {
          const parsed = parseFood99FinancialJson(rawText);
          payload = this.asRecord(parsed);
        } catch {
          if (response.ok) {
            throw new Food99FinancialApiError(
              'INVALID_RESPONSE',
              'Resposta da Financial API da 99Food não é JSON válido.',
              false,
              502,
            );
          }
        }

        if (!response.ok || !this.isProviderSuccess(payload)) {
          throw this.toFinancialError({
            httpStatus: response.status,
            payload,
            rawText,
            contentType,
            endpointPath: params.endpointPath,
            retryAfterHeader: response.headers.get('retry-after'),
            correlationId,
            providerTraceId: this.extractProviderTraceId(response.headers, payload),
            environment,
            host: parsedHost,
            startDate: body.start_date,
            endDate: body.end_date,
            pageNo: params.pageNo,
            pageSize,
            maskedStoreId,
          });
        }

        const dataObj = this.asRecord(payload!.data);
        if (!dataObj) {
          throw new Food99FinancialApiError(
            'INVALID_RESPONSE',
            'Envelope data da Financial API da 99Food está ausente ou inválido.',
            false,
            502,
          );
        }

        if (dataObj.page_no !== undefined && Number(dataObj.page_no) !== params.pageNo) {
          throw new Food99FinancialApiError(
            'INVALID_RESPONSE',
            `Metadado page_no (${String(dataObj.page_no)}) diverge da página solicitada (${params.pageNo}).`,
            false,
            502,
          );
        }

        const rows = this.readRows(dataObj, params.pageNo);
        const totalPages = this.readTotalPages(dataObj, params.pageNo, rows.length === 0);
        const hasMore = rows.length > 0 && params.pageNo < totalPages;

        return {
          items: rows,
          hasMore,
          nextPageNo: hasMore ? params.pageNo + 1 : params.pageNo,
          totalPages,
        };
      } catch (error) {
        if (error instanceof Food99FinancialApiError || error instanceof Food99FinancialAuthError) {
          throw error;
        }
        if (error instanceof Error && error.name === 'AbortError') {
          throw new Food99FinancialApiError(
            'FINANCIAL_API_TIMEOUT',
            `Timeout ao consultar ${params.endpointPath} da 99Food.`,
            true,
          );
        }
        throw new Food99FinancialApiError(
          'FINANCIAL_API_NETWORK_ERROR',
          `Erro de rede ao consultar ${params.endpointPath} da 99Food.`,
          true,
        );
      } finally {
        clearTimeout(timer);
      }
    }

    throw new Food99FinancialApiError(
      'FINANCIAL_API_UNAUTHORIZED',
      'Token rejeitado após renovação na Financial API da 99Food.',
      false,
      401,
    );
  }

  private isProviderSuccess(payload: Record<string, unknown> | null): boolean {
    if (!payload) return false;
    return (
      typeof payload.errno === 'number' &&
      payload.errno === 0 &&
      payload.data !== undefined &&
      payload.data !== null
    );
  }

  private readRows(dataObj: Record<string, unknown>, currentPage: number): Record<string, unknown>[] {
    const candidate = dataObj.data ?? dataObj.list ?? dataObj.records ?? dataObj.items;
    if (!Array.isArray(candidate)) {
      if (this.isExplicitEmptyPage(dataObj, currentPage)) {
        return [];
      }
      throw new Food99FinancialApiError(
        'INVALID_RESPONSE',
        'Resposta da Financial API da 99Food não contém lista paginada válida em data.data.',
        false,
        502,
      );
    }

    return candidate.map((row) => {
      const rec = this.asRecord(row);
      if (!rec) {
        throw new Food99FinancialApiError(
          'INVALID_RESPONSE',
          'Registro inválido na lista paginada da Financial API da 99Food.',
          false,
          502,
        );
      }
      return rec;
    });
  }

  private isExplicitEmptyPage(dataObj: Record<string, unknown>, currentPage: number): boolean {
    return (
      dataObj.total_num === 0 &&
      (dataObj.total_page === 0 || dataObj.total_page === 1) &&
      dataObj.page_no === currentPage &&
      typeof dataObj.page_size === 'number' &&
      Number.isInteger(dataObj.page_size) &&
      dataObj.page_size > 0
    );
  }

  private readTotalPages(
    dataObj: Record<string, unknown>,
    currentPage: number,
    emptyPage: boolean,
  ): number {
    const candidate = dataObj.total_page ?? dataObj.totalPage;
    const value = typeof candidate === 'string' && candidate.trim() !== '' ? Number(candidate) : candidate;
    const validEmptyDataset = emptyPage && currentPage === 1 && value === 0;
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < 0 ||
      (value < currentPage && !validEmptyDataset)
    ) {
      throw new Food99FinancialApiError(
        'INVALID_RESPONSE',
        'Metadados de paginação inválidos ou contraditórios na Financial API da 99Food.',
        false,
        502,
      );
    }
    return value;
  }

  private extractHeaderTraceId(headers: Headers): string | null {
    for (const key of [
      'x-trace-id',
      'x-request-id',
      'trace-id',
      'request-id',
      'x-b3-traceid',
      'x-99food-trace-id',
      'cf-ray',
    ]) {
      const val = headers.get(key)?.trim();
      if (val) return sanitizeFood99ErrorMessage(val).slice(0, 80);
    }
    return null;
  }

  private extractProviderTraceId(
    headers: Headers,
    payload: Record<string, unknown> | null,
  ): string | null {
    const fromHeader = this.extractHeaderTraceId(headers);
    if (fromHeader) return fromHeader;
    if (!payload) return null;
    const nested = this.asRecord(payload.error) ?? this.asRecord(payload.data);
    for (const source of [payload, nested]) {
      if (!source) continue;
      for (const key of ['traceId', 'trace_id', 'requestId', 'request_id']) {
        const val = source[key];
        if (typeof val === 'string' && val.trim()) {
          return sanitizeFood99ErrorMessage(val.trim()).slice(0, 80);
        }
        if (typeof val === 'number' && Number.isFinite(val)) {
          return String(val);
        }
      }
    }
    return null;
  }

  private toFinancialError(ctx: {
    httpStatus: number;
    payload: Record<string, unknown> | null;
    rawText: string;
    contentType: string;
    endpointPath: string;
    retryAfterHeader?: string | null;
    correlationId: string;
    providerTraceId: string | null;
    environment: 'sandbox' | 'production';
    host: string;
    startDate: string;
    endDate: string;
    pageNo: number;
    pageSize: number;
    maskedStoreId: string;
  }): Food99FinancialApiError {
    const { httpStatus, payload, rawText, contentType, endpointPath, retryAfterHeader } = ctx;
    const retryable = httpStatus === 429 || httpStatus >= 500;

    const nestedErr = this.asRecord(payload?.error) ?? this.asRecord(payload?.data);
    const sources = [payload, nestedErr].filter((s): s is Record<string, unknown> => Boolean(s));

    let errno: string | number | null = null;
    for (const src of sources) {
      if (typeof src.errno === 'number' && Number.isFinite(src.errno)) {
        errno = src.errno;
        break;
      }
      if (typeof src.errno === 'string' && src.errno.trim()) {
        errno = src.errno.trim();
        break;
      }
    }

    let errorCode: string | null = null;
    for (const src of sources) {
      const candidate = src.error_code ?? src.errorCode ?? src.code;
      if (typeof candidate === 'number' && Number.isFinite(candidate)) {
        errorCode = String(candidate);
        break;
      }
      if (typeof candidate === 'string' && candidate.trim()) {
        errorCode = sanitizeFood99ErrorMessage(candidate.trim()).slice(0, 64);
        break;
      }
    }

    let rawProviderMsg: string | null = null;
    for (const src of sources) {
      const candidate = [
        src.errmsg,
        src.errMsg,
        src.message,
        src.error_description,
        src.errorDescription,
        src.detail,
        src.msg,
      ].find((v): v is string => typeof v === 'string' && v.trim().length > 0);
      if (candidate) {
        rawProviderMsg = sanitizeFood99ErrorMessage(candidate.trim()).slice(0, 180);
        break;
      }
    }

    const nonJsonSnippet =
      !payload && rawText.trim()
        ? sanitizeFood99ErrorMessage(rawText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).slice(0, 140)
        : null;

    this.logger.warn({
      event: 'food99_financial_provider_error',
      endpoint: endpointPath,
      environment: ctx.environment,
      host: ctx.host,
      startDate: ctx.startDate,
      endDate: ctx.endDate,
      pageNo: ctx.pageNo,
      pageSize: ctx.pageSize,
      storeId: ctx.maskedStoreId,
      httpStatus,
      contentType: contentType || null,
      correlationId: ctx.correlationId,
      providerTraceId: ctx.providerTraceId,
      errno,
      errorCode,
      providerMessage: rawProviderMsg,
      nonJsonSnippet,
    });

    const diagParts: string[] = [`HTTP ${httpStatus}`];
    if (errno !== null && String(errno) !== '0') diagParts.push(`errno=${String(errno)}`);
    if (errorCode) diagParts.push(`code=${errorCode}`);
    if (rawProviderMsg) diagParts.push(`msg="${rawProviderMsg}"`);
    else if (nonJsonSnippet) diagParts.push(`body="${nonJsonSnippet}"`);
    if (ctx.providerTraceId) diagParts.push(`trace=${ctx.providerTraceId}`);
    if (contentType && !contentType.includes('application/json')) {
      diagParts.push(`ct=${contentType.split(';')[0].trim()}`);
    }
    diagParts.push(`cid=${ctx.correlationId}`);
    const diagSummary = sanitizeFood99ErrorMessage(`${endpointPath} falhou (${diagParts.join(', ')}).`);

    const retryAfterSeconds =
      retryAfterHeader && /^\d+$/.test(retryAfterHeader.trim())
        ? Math.min(Math.max(Number(retryAfterHeader.trim()), 1), 3600)
        : null;
    const retryAfterMs = retryAfterSeconds !== null ? retryAfterSeconds * 1000 : undefined;

    if (httpStatus === 401) {
      return new Food99FinancialApiError('FINANCIAL_API_UNAUTHORIZED', diagSummary, false, 401);
    }
    if (httpStatus === 403) {
      return new Food99FinancialApiError('FINANCIAL_API_FORBIDDEN', diagSummary, false, 403);
    }
    if (httpStatus === 429) {
      return new Food99FinancialApiError('FINANCIAL_API_RATE_LIMITED', diagSummary, true, 429, retryAfterMs);
    }
    if (errno !== null && String(errno) !== '0') {
      const normalizedErrno = String(errno).replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 32);
      const numericErrno = typeof errno === 'number' ? errno : Number(errno);
      return new Food99FinancialApiError(
        `FINANCIAL_API_ERRNO_${normalizedErrno}`,
        diagSummary,
        retryable || (httpStatus < 400 && Number.isFinite(numericErrno) && numericErrno >= 5000),
        httpStatus,
      );
    }
    if (errorCode) {
      const normalizedCode = errorCode.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 32);
      return new Food99FinancialApiError(
        `FINANCIAL_API_CODE_${normalizedCode}`,
        diagSummary,
        retryable,
        httpStatus,
      );
    }
    return new Food99FinancialApiError(
      httpStatus >= 400 ? `FINANCIAL_API_HTTP_${httpStatus}` : 'INVALID_RESPONSE',
      diagSummary,
      retryable,
      httpStatus,
    );
  }

  private asRecord(value: unknown): Record<string, unknown> | null {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  }
}

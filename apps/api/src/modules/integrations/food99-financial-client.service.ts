import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  Food99FinancialAuthError,
  Food99FinancialTokenCredentials,
  Food99FinancialTokenService,
} from './food99-financial-token.service.js';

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
  ) {
    super(message);
    this.name = 'Food99FinancialApiError';
  }
}

export function sanitizeFood99ErrorMessage(message: string): string {
  return message
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/(secret|token|authorization)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
    .slice(0, 300);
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
 * Converte valor monetário decimal/inteiro (em string ou número) para centavos inteiros assinados.
 */
export function parseSignedDecimalToCents(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const text = String(raw).trim();
  if (!text) return null;
  const match = text.match(/^(-)?(\d+)(?:\.(\d+))?$/);
  if (!match) {
    throw new Food99FinancialApiError(
      'FINANCIAL_INVALID_MONEY_VALUE',
      `Valor monetário inválido recebido da 99Food: ${text.slice(0, 32)}`,
      false,
    );
  }
  const sign = match[1] ? -1n : 1n;
  const whole = BigInt(match[2]);
  const fracRaw = (match[3] ?? '').padEnd(3, '0');
  const centsDigits = BigInt(fracRaw.slice(0, 2));
  const roundDigit = Number(fracRaw[2] ?? '0');
  let total = whole * 100n + centsDigits + (roundDigit >= 5 ? 1n : 0n);
  total = sign * total;
  if (total > BigInt(Number.MAX_SAFE_INTEGER) || total < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new Food99FinancialApiError(
      'FINANCIAL_MONEY_OVERFLOW',
      'Valor monetário excede faixa segura de centavos.',
      false,
    );
  }
  return Number(total);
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

  const maxStart = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - MAX_BACKFILL_MONTHS, end.getUTCDate()));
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
}

@Injectable()
export class Food99FinancialClientService {
  constructor(private readonly tokenService: Food99FinancialTokenService) {}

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
    const startCompact = params.startDate.replace(/-/g, '');
    const endCompact = params.endDate.replace(/-/g, '');

    let token = await this.tokenService.getAccessToken(params.credentials, {
      timeoutMs: params.timeoutMs,
    });

    for (let attempt = 0; attempt < 2; attempt++) {
      const url = new URL(`${params.credentials.baseUrl.replace(/\/$/, '')}${params.endpointPath}`);
      url.searchParams.set('acceptor_code', params.acceptorCode);
      url.searchParams.set('start_date', startCompact);
      url.searchParams.set('end_date', endCompact);
      url.searchParams.set('page_no', String(params.pageNo));
      url.searchParams.set('page_size', String(pageSize));

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), params.timeoutMs);

      try {
        const response = await fetch(url.toString(), {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${token}`,
          },
          signal: controller.signal,
        });

        if (response.status === 401 && attempt === 0) {
          this.tokenService.clearCache();
          token = await this.tokenService.getAccessToken(params.credentials, {
            forceRefresh: true,
            timeoutMs: params.timeoutMs,
          });
          continue;
        }

        const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
        const rawText = await response.text();

        if (!response.ok) {
          const retryable = response.status === 429 || response.status >= 500;
          const code =
            response.status === 401
              ? 'FINANCIAL_API_UNAUTHORIZED'
              : response.status === 403
                ? 'FINANCIAL_API_FORBIDDEN'
                : response.status === 429
                  ? 'FINANCIAL_API_RATE_LIMITED'
                  : `FINANCIAL_API_HTTP_${response.status}`;
          throw new Food99FinancialApiError(
            code,
            sanitizeFood99ErrorMessage(
              `Erro HTTP ${response.status} ao consultar ${params.endpointPath}.`,
            ),
            retryable,
            response.status,
          );
        }

        if (
          contentType &&
          !contentType.includes('application/json') &&
          !contentType.includes('text/json') &&
          !contentType.includes('text/plain')
        ) {
          throw new Food99FinancialApiError(
            'FINANCIAL_API_UNEXPECTED_CONTENT_TYPE',
            `Content-Type inesperado da Financial API da 99Food: ${contentType}`,
            false,
          );
        }

        let parsed: Record<string, unknown>;
        try {
          const result = parseFood99FinancialJson(rawText);
          if (!result || typeof result !== 'object' || Array.isArray(result)) {
            throw new Error('Root JSON is not object');
          }
          parsed = result as Record<string, unknown>;
        } catch {
          throw new Food99FinancialApiError(
            'FINANCIAL_API_INVALID_JSON',
            'Resposta da Financial API da 99Food não é JSON válido.',
            false,
          );
        }

        const errno = parsed.errno !== undefined ? Number(parsed.errno) : 0;
        if (errno !== 0) {
          if (this.isExplicitEmptyPage(errno, parsed)) {
            return { items: [], hasMore: false, nextPageNo: params.pageNo };
          }
          throw new Food99FinancialApiError(
            `FINANCIAL_API_ERRNO_${errno}`,
            sanitizeFood99ErrorMessage(
              `99Food retornou errno ${errno}: ${String(parsed.errmsg ?? parsed.message ?? 'erro de negócio')}`,
            ),
            errno === 429 || errno >= 5000,
          );
        }

        const dataObj =
          parsed.data && typeof parsed.data === 'object'
            ? (parsed.data as Record<string, unknown>)
            : parsed;
        const list = Array.isArray(dataObj.list)
          ? (dataObj.list as Record<string, unknown>[])
          : Array.isArray(dataObj.records)
            ? (dataObj.records as Record<string, unknown>[])
            : Array.isArray(dataObj.items)
              ? (dataObj.items as Record<string, unknown>[])
              : [];

        const total = Number(dataObj.total ?? dataObj.totalCount ?? NaN);
        const hasMore =
          list.length >= pageSize &&
          (!Number.isFinite(total) || params.pageNo * pageSize < total);

        return {
          items: list,
          hasMore,
          nextPageNo: params.pageNo + 1,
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

  private isExplicitEmptyPage(errno: number, parsed: Record<string, unknown>): boolean {
    const msg = String(parsed.errmsg ?? parsed.message ?? '').toLowerCase();
    return errno === 0 || (errno === 10004 && msg.includes('empty'));
  }
}


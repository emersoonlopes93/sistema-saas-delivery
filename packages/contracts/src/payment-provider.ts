import {
  DEFAULT_PROVIDER_CAPABILITIES,
  resolveSplitStrategy,
  type AppliedCommissionSnapshot,
  type ChargeEvent,
  type PaymentActivation,
  type ProviderCapabilities,
  type SplitStrategy,
} from './pix-split.js';

/**
 * MVP-13A — Interfaces e registro desacoplado de provedores de pagamento (sem HTTP real).
 * Provedor prioritário inicial: `mercado_pago`, substituível sem alterar contratos ou
 * desvincular cobranças existentes do provedor original. Tudo desativado por padrão.
 */

export const PREFERRED_PAYMENT_PROVIDER_CODE = 'mercado_pago' as const;

/** Capacidades declaradas do Mercado Pago; split Pix NÃO é `verified` até homologação real. */
export const MERCADO_PAGO_DEFAULT_CAPABILITIES: ProviderCapabilities = {
  pixCharge: true,
  nativeSplit: 'unknown',
  partialRefund: true,
  webhookSignature: true,
  reportsGatewayFee: true,
  settlementReport: true,
};

export type ProviderDescriptor = {
  code: string;
  displayName: string;
  capabilities: ProviderCapabilities;
  /** Nenhum adapter real é ativado nesta fundação. */
  adapterEnabled: boolean;
};

export const INITIAL_PAYMENT_PROVIDER_REGISTRY: readonly ProviderDescriptor[] = [
  {
    code: PREFERRED_PAYMENT_PROVIDER_CODE,
    displayName: 'Mercado Pago',
    capabilities: MERCADO_PAGO_DEFAULT_CAPABILITIES,
    adapterEnabled: false,
  },
];

export type TenantProviderConfig = {
  tenantId: string;
  providerCode: string;
  activation: PaymentActivation;
};

export type TenantProviderResolution = {
  providerCode: string;
  strategy: SplitStrategy;
  blockedReason: 'unknown_provider' | 'provider_disabled' | 'unverified_native_split' | 'ledger_receivable_not_approved' | null;
};

export function resolveTenantPaymentProvider(input: {
  tenantId: string;
  preferredProviderCode?: string;
  providers?: readonly ProviderDescriptor[];
  tenantConfigs?: readonly TenantProviderConfig[];
}): TenantProviderResolution {
  const registry = input.providers ?? INITIAL_PAYMENT_PROVIDER_REGISTRY;
  const tenantConfig = input.tenantConfigs?.find((c) => c.tenantId === input.tenantId);
  const providerCode = tenantConfig?.providerCode ?? input.preferredProviderCode ?? PREFERRED_PAYMENT_PROVIDER_CODE;
  const descriptor = registry.find((p) => p.code === providerCode);
  if (!descriptor) {
    return { providerCode, strategy: 'disabled', blockedReason: 'unknown_provider' };
  }
  if (!descriptor.adapterEnabled || !tenantConfig) {
    return { providerCode, strategy: 'disabled', blockedReason: 'provider_disabled' };
  }
  const { activation } = tenantConfig;
  if (activation.splitEnabled && descriptor.capabilities.nativeSplit !== 'verified') {
    if (activation.requireNativeSplit) {
      return { providerCode, strategy: 'disabled', blockedReason: 'unverified_native_split' };
    }
    if (!activation.allowLedgerReceivable) {
      return { providerCode, strategy: 'disabled', blockedReason: 'ledger_receivable_not_approved' };
    }
  }
  const strategy = resolveSplitStrategy({ activation, capabilities: descriptor.capabilities });
  return {
    providerCode,
    strategy,
    blockedReason: strategy === 'disabled' ? 'provider_disabled' : null,
  };
}

/**
 * Garante vínculo imutável: cobranças, conciliações e estornos usam sempre o provedor
 * gravado na criação da cobrança, mesmo que o provedor preferencial ou do tenant mude depois.
 */
export function resolveChargeProviderCode(
  charge: { providerCode: string },
  _currentConfiguredProviderCode: string,
): string {
  if (!charge.providerCode) throw new RangeError('Cobrança exige providerCode de origem');
  return charge.providerCode;
}

export type ProviderErrorCode =
  | 'provider_disabled'
  | 'unsupported_capability'
  | 'invalid_request'
  | 'invalid_signature'
  | 'not_found'
  | 'rate_limited'
  | 'provider_unavailable';

export type ProviderError = { code: ProviderErrorCode; message: string; retryable: boolean };
export type ProviderResult<T> = { ok: true; value: T } | { ok: false; error: ProviderError };

export type PixChargeRequest = {
  providerCode: string;
  tenantId: string;
  storeId: string;
  orderId: string;
  paymentRecordId: string;
  amountCents: number;
  expiresInSeconds: number;
  /** Chave estável por tentativa de cobrança (repetições não geram nova cobrança). */
  idempotencyKey: string;
  description?: string;
  /** Snapshot imutável da regra de comissão capturado na criação da cobrança. */
  commissionSnapshot?: AppliedCommissionSnapshot;
  /** Presente somente quando a estratégia efetiva é `native_split`. */
  nativeSplit?: { platformCommissionCents: number };
};

export type PixCharge = {
  providerCode: string;
  providerChargeId: string;
  amountCents: number;
  /** Payload copia-e-cola; nunca registrado em logs. */
  qrCodePayload: string | null;
  expiresAt: string;
  commissionSnapshot?: AppliedCommissionSnapshot;
};

export type PixRefundRequest = {
  providerChargeId: string;
  amountCents: number;
  idempotencyKey: string;
  reason?: string;
};

export type PixRefund = { providerRefundId: string; amountCents: number };

export type ProviderSettlement = {
  providerChargeId: string;
  grossCents: number;
  gatewayFeeCents: number | null;
  /** Comissão da plataforma efetivamente liquidada, quando o provedor a reporta. */
  platformCommissionSettledCents: number | null;
  settledAt: string;
};

export type WebhookInput = { rawBody: string; headers: Record<string, string | undefined> };

export interface PixPaymentProvider {
  readonly code: string;
  readonly capabilities: ProviderCapabilities;
  createPixCharge(request: PixChargeRequest): Promise<ProviderResult<PixCharge>>;
  getPixCharge(providerChargeId: string): Promise<ProviderResult<PixCharge & { events: ChargeEvent[] }>>;
  refundPixCharge(request: PixRefundRequest): Promise<ProviderResult<PixRefund>>;
  /** Deve validar assinatura sobre `rawBody` antes de retornar eventos. */
  parseWebhook(input: WebhookInput): ProviderResult<ChargeEvent[]>;
  listSettlements(input: { from: string; to: string }): Promise<ProviderResult<ProviderSettlement[]>>;
}

export type SettlementReportRequest = {
  reportType: 'release_report' | 'account_money_report';
  beginDate: string;
  endDate: string;
};

export type SettlementReportTask = {
  taskId: string;
  reportId?: string | null;
  providerStatus?: string;
  reportAccountId?: string;
  isReserve?: boolean;
  beginDate?: string;
  endDate?: string;
  status: 'pending' | 'processing' | 'ready' | 'failed';
  fileName?: string | null;
};

export type SettlementReportLine = {
  lineKey: string;
  providerChargeId: string | null;
  externalReference: string | null;
  recordType: string;
  grossCents: number | null;
  gatewayFeeCents: number | null;
  settledPlatformCommissionCents: number | null;
  settledMerchantNetCents: number | null;
  refundedCents: number | null;
  settledAt: string | null;
  rawLine: Record<string, unknown>;
};

export interface AsyncSettlementReportProvider {
  createSettlementReport(request: SettlementReportRequest): Promise<ProviderResult<SettlementReportTask>>;
  getSettlementReportTask(taskId: string): Promise<ProviderResult<SettlementReportTask>>;
  downloadSettlementReport(fileName: string): Promise<ProviderResult<{ rawContent: string; format: 'csv' | 'xlsx' }>>;
}

/** Arquitetura apenas: cartão online NÃO está habilitado no MVP-13A. */
export interface CardPaymentProvider {
  readonly code: string;
  readonly enabled: false;
}

const DISABLED_ERROR: ProviderError = {
  code: 'provider_disabled',
  message: 'Provedor de pagamento desativado.',
  retryable: false,
};

/** Provedor seguro por padrão: toda operação falha fechada, sem I/O. */
export function createDisabledPixProvider(code = 'disabled'): PixPaymentProvider {
  const fail = async <T>(): Promise<ProviderResult<T>> => ({ ok: false, error: DISABLED_ERROR });
  return {
    code,
    capabilities: DEFAULT_PROVIDER_CAPABILITIES,
    createPixCharge: () => fail(),
    getPixCharge: () => fail(),
    refundPixCharge: () => fail(),
    parseWebhook: () => ({ ok: false, error: DISABLED_ERROR }),
    listSettlements: () => fail(),
  };
}

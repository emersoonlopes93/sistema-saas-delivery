import { z } from 'zod';

/**
 * MVP-13A — Domínio puro de Pix, split e comissão da plataforma.
 *
 * Princípios (ver docs/MVP13A_ARQUITETURA_PAGAMENTOS_E_MONETIZACAO.md):
 * - Somente centavos inteiros; nunca ponto flutuante.
 * - Funções puras, sem I/O e sem acoplamento a gateway.
 * - Tudo desativado por padrão (fail-closed).
 * - Eventos agregados de forma comutativa/idempotente (ordem de chegada irrelevante).
 * - Comissão "paga" nunca é inferida da confirmação do pagamento: exige evidência de liquidação.
 */

export const INITIAL_DEFAULT_PIX_COMMISSION_CENTS = 20;
/** Valor comercial inicial configurável (ver `INITIAL_GLOBAL_PIX_COMMISSION_RULE`). */
export const PLATFORM_PIX_COMMISSION_CENTS = INITIAL_DEFAULT_PIX_COMMISSION_CENTS;
export const MAX_PIX_AMOUNT_CENTS = 100_000_000;

function assertCents(name: string, value: number, { allowZero = true } = {}): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_PIX_AMOUNT_CENTS || (!allowZero && value === 0)) {
    throw new RangeError(`${name} deve ser inteiro em centavos${allowZero ? ' (>= 0)' : ' (> 0)'} e <= ${MAX_PIX_AMOUNT_CENTS}`);
  }
}

/* -------------------------------------------------------------------------- */
/* Política configurável e versionada de comissão                             */
/* -------------------------------------------------------------------------- */

export const commissionFeeTypeEnum = z.enum(['fixed']);
export type CommissionFeeType = z.infer<typeof commissionFeeTypeEnum>;

export const commissionScopeEnum = z.enum(['global', 'tenant']);
export type CommissionScope = z.infer<typeof commissionScopeEnum>;

export const commissionRuleVersionSchema = z.object({
  ruleId: z.string().min(1).max(80),
  version: z.number().int().min(1),
  scope: commissionScopeEnum,
  tenantId: z.string().min(1).max(80).nullable(),
  enabled: z.boolean(),
  feeType: commissionFeeTypeEnum,
  feeCents: z.number().int().min(0).max(MAX_PIX_AMOUNT_CENTS),
  currency: z.literal('BRL').default('BRL'),
  effectiveFrom: z.string().datetime({ offset: true }),
  createdByPlatformUserId: z.string().min(1).max(120),
  reason: z.string().trim().min(3).max(300),
}).strict().superRefine((rule, ctx) => {
  if (rule.scope === 'global' && rule.tenantId !== null) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['tenantId'], message: 'Regra global não deve informar tenantId' });
  }
  if (rule.scope === 'tenant' && !rule.tenantId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['tenantId'], message: 'Override por tenant exige tenantId' });
  }
});
export type CommissionRuleVersion = z.infer<typeof commissionRuleVersionSchema>;

export const appliedCommissionSnapshotSchema = z.object({
  ruleId: z.string().min(1).max(80),
  ruleVersion: z.number().int().min(1),
  scope: commissionScopeEnum,
  tenantId: z.string().min(1).max(80).nullable(),
  enabled: z.boolean(),
  feeType: commissionFeeTypeEnum,
  feeCents: z.number().int().min(0).max(MAX_PIX_AMOUNT_CENTS),
  currency: z.literal('BRL'),
  capturedAt: z.string().datetime({ offset: true }),
}).strict();
export type AppliedCommissionSnapshot = z.infer<typeof appliedCommissionSnapshotSchema>;

/** Regra inicial padrão: R$ 0,20 fixos em centavos, alterável por novas versões futuras. */
export const INITIAL_GLOBAL_PIX_COMMISSION_RULE: CommissionRuleVersion = commissionRuleVersionSchema.parse({
  ruleId: 'pix_default_fixed',
  version: 1,
  scope: 'global',
  tenantId: null,
  enabled: true,
  feeType: 'fixed',
  feeCents: INITIAL_DEFAULT_PIX_COMMISSION_CENTS,
  currency: 'BRL',
  effectiveFrom: '2026-01-01T00:00:00.000Z',
  createdByPlatformUserId: 'system:seed',
  reason: 'Política comercial inicial padrão',
});

/**
 * Resolve a regra vigente no instante `at` (sem efeito retroativo).
 * Override do tenant tem precedência sobre regra global vigente; dentro do mesmo escopo,
 * vence a regra de `effectiveFrom` mais recente (desempate por maior `version`).
 */
export function resolveEffectiveCommissionRule(input: {
  rules: readonly CommissionRuleVersion[];
  tenantId: string;
  at: Date | string;
}): CommissionRuleVersion {
  const atMs = typeof input.at === 'string' ? Date.parse(input.at) : input.at.getTime();
  if (Number.isNaN(atMs)) throw new RangeError('Instante de vigência inválido');

  const activeAt = (scope: CommissionScope) =>
    input.rules
      .filter((r) => {
        if (r.scope !== scope) return false;
        if (scope === 'tenant' && r.tenantId !== input.tenantId) return false;
        return Date.parse(r.effectiveFrom) <= atMs;
      })
      .sort((a, b) => Date.parse(b.effectiveFrom) - Date.parse(a.effectiveFrom) || b.version - a.version);

  const tenantRule = activeAt('tenant')[0];
  if (tenantRule) return tenantRule;
  const globalRule = activeAt('global')[0];
  if (!globalRule) throw new RangeError('Nenhuma regra de comissão global vigente para a data informada');
  return globalRule;
}

/** Congela o snapshot imutável da regra na criação da cobrança. */
export function createChargeCommissionSnapshot(input: {
  rule: CommissionRuleVersion;
  capturedAt: Date | string;
}): AppliedCommissionSnapshot {
  const iso = typeof input.capturedAt === 'string'
    ? new Date(input.capturedAt).toISOString()
    : input.capturedAt.toISOString();
  return appliedCommissionSnapshotSchema.parse({
    ruleId: input.rule.ruleId,
    ruleVersion: input.rule.version,
    scope: input.rule.scope,
    tenantId: input.rule.tenantId,
    enabled: input.rule.enabled,
    feeType: input.rule.feeType,
    feeCents: input.rule.enabled ? input.rule.feeCents : 0,
    currency: input.rule.currency,
    capturedAt: iso,
  });
}

/* -------------------------------------------------------------------------- */
/* Ativação e capacidades (bloqueado por padrão)                               */
/* -------------------------------------------------------------------------- */

export const paymentActivationSchema = z.object({
  providerEnabled: z.boolean().default(false),
  tenantEnabled: z.boolean().default(false),
  pixEnabled: z.boolean().default(false),
  splitEnabled: z.boolean().default(false),
  requireNativeSplit: z.boolean().default(false),
  marketplaceContractEnabled: z.boolean().default(false),
}).strict();
export type PaymentActivation = z.infer<typeof paymentActivationSchema>;
export const DEFAULT_PAYMENT_ACTIVATION: PaymentActivation = paymentActivationSchema.parse({});

export const nativeSplitSupportEnum = z.enum(['unknown', 'unsupported', 'verified']);
export type NativeSplitSupport = z.infer<typeof nativeSplitSupportEnum>;

export const providerCapabilitiesSchema = z.object({
  pixCharge: z.boolean().default(false),
  nativeSplit: nativeSplitSupportEnum.default('unknown'),
  partialRefund: z.boolean().default(false),
  webhookSignature: z.boolean().default(false),
  reportsGatewayFee: z.boolean().default(false),
  settlementReport: z.boolean().default(false),
}).strict();
export type ProviderCapabilities = z.infer<typeof providerCapabilitiesSchema>;
export const DEFAULT_PROVIDER_CAPABILITIES: ProviderCapabilities = providerCapabilitiesSchema.parse({});

export type SplitStrategy = 'disabled' | 'pix_no_commission' | 'native_split' | 'ledger_receivable';

/**
 * Resolve a estratégia efetiva. Split nativo só é usado com capacidade `verified`;
 * `unknown` nunca é tratado como suporte. Se `requireNativeSplit` estiver ativo sem
 * homologação (`verified`), o fluxo falha fechado (`disabled`). Sem assinatura de webhook, bloqueia.
 */
export function resolveSplitStrategy(input: {
  activation: PaymentActivation;
  capabilities: ProviderCapabilities;
}): SplitStrategy {
  const { activation, capabilities } = input;
  if (
    !activation.providerEnabled
    || !activation.tenantEnabled
    || !activation.pixEnabled
    || !capabilities.pixCharge
    || !capabilities.webhookSignature
  ) {
    return 'disabled';
  }
  if (!activation.splitEnabled) return 'pix_no_commission';
  if (capabilities.nativeSplit === 'verified') return 'native_split';
  if (activation.requireNativeSplit) return 'disabled';
  return 'ledger_receivable';
}

/* -------------------------------------------------------------------------- */
/* Elegibilidade de comissão                                                   */
/* -------------------------------------------------------------------------- */

export type SplitPaymentMethod = 'cash' | 'card' | 'pix';
export type PaymentCollection = 'manual' | 'gateway';
export type PaymentOrigin = 'storefront' | 'pos' | 'marketplace';

export type CommissionEligibilityReason =
  | 'eligible'
  | 'not_pix'
  | 'manual_collection'
  | 'marketplace_without_contract'
  | 'split_not_active';

export function evaluateCommissionEligibility(input: {
  method: SplitPaymentMethod;
  collection: PaymentCollection;
  origin: PaymentOrigin;
  activation: PaymentActivation;
  strategy: SplitStrategy;
}): { eligible: boolean; reason: CommissionEligibilityReason } {
  if (input.method !== 'pix') return { eligible: false, reason: 'not_pix' };
  if (input.collection !== 'gateway') return { eligible: false, reason: 'manual_collection' };
  if (input.origin === 'marketplace' && !input.activation.marketplaceContractEnabled) {
    return { eligible: false, reason: 'marketplace_without_contract' };
  }
  if (input.strategy !== 'native_split' && input.strategy !== 'ledger_receivable') {
    return { eligible: false, reason: 'split_not_active' };
  }
  return { eligible: true, reason: 'eligible' };
}

/* -------------------------------------------------------------------------- */
/* Cálculo bruto / tarifa / comissão / líquido                                 */
/* -------------------------------------------------------------------------- */

export type GatewayFeeBearer = 'restaurant' | 'platform';
export type CommissionWaiveReason = 'not_eligible' | 'amount_insufficient';

export type PixSplitBreakdown = {
  grossCents: number;
  gatewayFeeCents: number;
  gatewayFeeBearer: GatewayFeeBearer;
  platformCommissionCents: number;
  /** Líquido do restaurante após tarifa (se a seu cargo) e comissão. */
  restaurantNetCents: number;
  /** Resultado da plataforma: comissão menos tarifa quando a plataforma a suporta. */
  platformNetCents: number;
  commissionWaivedReason: CommissionWaiveReason | null;
  appliedRuleId: string | null;
  appliedRuleVersion: number | null;
};

export function computePixSplit(input: {
  grossCents: number;
  gatewayFeeCents: number;
  eligible: boolean;
  gatewayFeeBearer?: GatewayFeeBearer;
  commissionCents?: number;
  commissionSnapshot?: Pick<AppliedCommissionSnapshot, 'ruleId' | 'ruleVersion' | 'enabled' | 'feeCents'>;
}): PixSplitBreakdown {
  const snapshot = input.commissionSnapshot;
  const snapshotDisabled = Boolean(snapshot && !snapshot.enabled);
  const commissionRate = snapshot
    ? (snapshot.enabled ? snapshot.feeCents : 0)
    : (input.commissionCents ?? INITIAL_DEFAULT_PIX_COMMISSION_CENTS);
  const bearer = input.gatewayFeeBearer ?? 'restaurant';
  assertCents('grossCents', input.grossCents, { allowZero: false });
  assertCents('gatewayFeeCents', input.gatewayFeeCents);
  assertCents('commissionCents', commissionRate);
  if (input.gatewayFeeCents > input.grossCents) {
    throw new RangeError('gatewayFeeCents não pode exceder grossCents');
  }

  const feeOnRestaurant = bearer === 'restaurant' ? input.gatewayFeeCents : 0;
  const effectiveEligible = input.eligible && !snapshotDisabled;
  let commission = effectiveEligible ? commissionRate : 0;
  let waived: CommissionWaiveReason | null = effectiveEligible ? null : 'not_eligible';

  // Valor insuficiente: nunca deixar o restaurante negativo nem cobrar comissão parcial.
  if (effectiveEligible && input.grossCents - feeOnRestaurant - commission < 0) {
    commission = 0;
    waived = 'amount_insufficient';
  }

  return {
    grossCents: input.grossCents,
    gatewayFeeCents: input.gatewayFeeCents,
    gatewayFeeBearer: bearer,
    platformCommissionCents: commission,
    restaurantNetCents: input.grossCents - feeOnRestaurant - commission,
    platformNetCents: commission - (bearer === 'platform' ? input.gatewayFeeCents : 0),
    commissionWaivedReason: waived,
    appliedRuleId: snapshot?.ruleId ?? null,
    appliedRuleVersion: snapshot?.ruleVersion ?? null,
  };
}

/* -------------------------------------------------------------------------- */
/* Eventos de cobrança: agregação idempotente e independente de ordem          */
/* -------------------------------------------------------------------------- */

export const chargeEventTypeEnum = z.enum(['paid', 'expired', 'canceled', 'refunded']);
export type ChargeEventType = z.infer<typeof chargeEventTypeEnum>;

export const chargeEventSchema = z.object({
  providerEventId: z.string().min(1).max(200),
  chargeId: z.string().min(1).max(200),
  type: chargeEventTypeEnum,
  occurredAt: z.string().datetime({ offset: true }),
  amountCents: z.number().int().min(0).max(MAX_PIX_AMOUNT_CENTS).optional(),
  refundId: z.string().min(1).max(200).optional(),
}).strict().superRefine((value, ctx) => {
  if ((value.type === 'paid' || value.type === 'refunded') && value.amountCents === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['amountCents'], message: 'amountCents é obrigatório para paid/refunded' });
  }
});
export type ChargeEvent = z.infer<typeof chargeEventSchema>;

export type ChargeStatus = 'pending' | 'paid' | 'partially_refunded' | 'refunded' | 'expired' | 'canceled';

export type ChargeAggregate = {
  status: ChargeStatus;
  paidAt: string | null;
  lateConfirmation: boolean;
  refundedCents: number;
  /** Estornos recebidos antes da confirmação do pagamento (aplicados quando este chegar). */
  deferredRefundCents: number;
  duplicatesIgnored: number;
  anomalies: string[];
};

function eventDedupeKey(event: ChargeEvent): string {
  if (event.type === 'refunded') return `refunded:${event.refundId ?? event.providerEventId}`;
  return `${event.type}:${event.providerEventId}`;
}

/**
 * Agregação comutativa: o resultado independe da ordem de entrega e de reentregas.
 * Pagamento com valor diferente do bruto NÃO confirma a cobrança (anomalia para conciliação).
 */
export function aggregateChargeEvents(events: readonly ChargeEvent[], context: { grossCents: number }): ChargeAggregate {
  assertCents('grossCents', context.grossCents, { allowZero: false });
  const unique = new Map<string, ChargeEvent>();
  let duplicatesIgnored = 0;
  for (const event of events) {
    const key = eventDedupeKey(event);
    if (unique.has(key)) { duplicatesIgnored += 1; continue; }
    unique.set(key, event);
  }
  const list = [...unique.values()];
  const anomalies: string[] = [];
  const byTime = (a: ChargeEvent, b: ChargeEvent) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt);

  const paidCandidates = list.filter((e) => e.type === 'paid').sort(byTime);
  const validPaid = paidCandidates.find((e) => e.amountCents === context.grossCents) ?? null;
  if (paidCandidates.length > 0 && !validPaid) anomalies.push('paid_amount_mismatch');
  if (new Set(paidCandidates.map((e) => e.providerEventId)).size > 1 && validPaid) anomalies.push('multiple_paid_events');

  const refundTotal = list.filter((e) => e.type === 'refunded').reduce((sum, e) => sum + (e.amountCents ?? 0), 0);
  const expired = list.filter((e) => e.type === 'expired').sort(byTime)[0] ?? null;
  const canceled = list.filter((e) => e.type === 'canceled').sort(byTime)[0] ?? null;

  if (!validPaid) {
    let status: ChargeStatus = 'pending';
    if (canceled) status = 'canceled';
    else if (expired) status = 'expired';
    return {
      status, paidAt: null, lateConfirmation: false, refundedCents: 0,
      deferredRefundCents: refundTotal, duplicatesIgnored, anomalies,
    };
  }

  const lateConfirmation = Boolean(
    (expired && Date.parse(expired.occurredAt) < Date.parse(validPaid.occurredAt))
    || (canceled && Date.parse(canceled.occurredAt) < Date.parse(validPaid.occurredAt)),
  );
  if (lateConfirmation) anomalies.push('paid_after_expiry_or_cancel');
  if (refundTotal > context.grossCents) anomalies.push('refund_exceeds_gross');
  const refundedCents = Math.min(refundTotal, context.grossCents);
  const status: ChargeStatus = refundedCents === context.grossCents
    ? 'refunded'
    : refundedCents > 0 ? 'partially_refunded' : 'paid';
  return {
    status, paidAt: validPaid.occurredAt, lateConfirmation, refundedCents,
    deferredRefundCents: 0, duplicatesIgnored, anomalies,
  };
}

/* -------------------------------------------------------------------------- */
/* Livro de comissão: devida × processada × liquidada                          */
/* -------------------------------------------------------------------------- */

export type CommissionReversalPolicy = 'full_refund_only' | 'proportional';
/** Política PROPOSTA (pendente de decisão comercial): taxa fixa só é revertida em estorno total. */
export const DEFAULT_COMMISSION_REVERSAL_POLICY: CommissionReversalPolicy = 'full_refund_only';

export type CommissionState =
  | 'not_eligible'
  | 'pending_payment'
  | 'accrued'
  | 'processed'
  | 'settled'
  | 'reversed'
  | 'reversal_credit_due';

export type CommissionEntry = {
  state: CommissionState;
  accruedCents: number;
  reversedCents: number;
  /** Comissão líquida devida após reversões. */
  dueCents: number;
  processedCents: number;
  settledCents: number;
  /** Ainda a receber (devida − liquidada). */
  outstandingCents: number;
  /** Crédito ao restaurante quando houve liquidação maior que a devida após estorno. */
  creditDueToTenantCents: number;
};

export function buildCommissionEntry(input: {
  eligible: boolean;
  breakdown: Pick<PixSplitBreakdown, 'platformCommissionCents' | 'grossCents'>;
  charge: Pick<ChargeAggregate, 'status' | 'paidAt' | 'refundedCents'>;
  /** Valor já instruído ao gateway/ledger (não implica recebimento). */
  processedCents?: number;
  /** Evidência de liquidação (relatório do provedor/conciliação). */
  settledCents?: number;
  reversalPolicy?: CommissionReversalPolicy;
}): CommissionEntry {
  const policy = input.reversalPolicy ?? DEFAULT_COMMISSION_REVERSAL_POLICY;
  const settled = input.settledCents ?? 0;
  assertCents('settledCents', settled);
  const processed = Math.max(input.processedCents ?? 0, settled);
  assertCents('processedCents', processed);

  const accrued = input.eligible && input.charge.paidAt ? input.breakdown.platformCommissionCents : 0;
  let reversed = 0;
  if (accrued > 0) {
    if (input.charge.status === 'refunded') reversed = accrued;
    else if (policy === 'proportional' && input.charge.refundedCents > 0) {
      reversed = Math.floor((accrued * input.charge.refundedCents) / input.breakdown.grossCents);
    }
  }
  const due = accrued - reversed;
  const outstanding = Math.max(0, due - settled);
  const credit = Math.max(0, settled - due);

  let state: CommissionState;
  if (!input.eligible) state = 'not_eligible';
  else if (!input.charge.paidAt) state = 'pending_payment';
  else if (credit > 0) state = 'reversal_credit_due';
  else if (due === 0 && reversed > 0) state = 'reversed';
  else if (due > 0 && settled >= due) state = 'settled';
  else if (processed > 0) state = 'processed';
  else state = 'accrued';

  return {
    state, accruedCents: accrued, reversedCents: reversed, dueCents: due,
    processedCents: processed, settledCents: settled, outstandingCents: outstanding,
    creditDueToTenantCents: credit,
  };
}

/* -------------------------------------------------------------------------- */
/* Idempotência da comissão                                                    */
/* -------------------------------------------------------------------------- */

export function buildCommissionIdempotencyKey(tenantId: string, paymentRecordId: string): string {
  if (!tenantId || !paymentRecordId) throw new RangeError('tenantId e paymentRecordId são obrigatórios');
  return `pix_commission:v1:${tenantId}:${paymentRecordId}`;
}

/** Retorna se o acréscimo de comissão deve ser criado; reentregas retornam `false`. */
export function shouldCreateCommissionAccrual(existingKeys: ReadonlySet<string>, key: string): boolean {
  return !existingKeys.has(key);
}

import { z } from 'zod';
import { moduleKeyEnum } from './entitlements.js';

/**
 * MVP-13A + MVP-15 — Motor comercial de monetização SaaS (funções puras e contratos).
 *
 * IMPORTANTE: nenhum preço, faixa ou limite comercial real é definido aqui.
 * As definições de plano são DADOS (PlanVersion) fornecidos pelo Control Plane;
 * os testes usam fixtures sintéticas. A receita do restaurante (faturamento elegível)
 * é apenas insumo de cálculo e jamais compõe a receita da plataforma.
 */

export const billingModelEnum = z.enum([
  'free',
  'revenue_tier_hybrid',
  'fixed',
  'hybrid_composed',
]);
export type BillingModel = z.infer<typeof billingModelEnum>;

const cents = z.number().int().min(0).max(100_000_000_000);

export const revenueTierSchema = z.object({
  /** Limite inferior inclusivo (centavos de faturamento elegível mensal). */
  fromCents: cents,
  /** Limite superior exclusivo; `null` = sem teto. */
  upToCents: cents.nullable(),
  monthlyFeeCents: cents,
}).strict();
export type RevenueTier = z.infer<typeof revenueTierSchema>;

export const addOnSchema = z.object({
  code: z.string().min(1).max(60),
  name: z.string().min(1).max(120),
  monthlyFeeCents: cents,
  moduleKey: moduleKeyEnum.optional(),
}).strict();
export type AddOn = z.infer<typeof addOnSchema>;

export const usageMetricEnum = z.enum(['orders', 'stores', 'users', 'pix_charges']);
export type UsageMetric = z.infer<typeof usageMetricEnum>;

export const usageOverageRuleSchema = z.object({
  metric: usageMetricEnum,
  includedQuantity: z.number().int().min(0).max(10_000_000),
  unitOverageCents: cents,
  description: z.string().trim().min(1).max(160).optional(),
}).strict();
export type UsageOverageRule = z.infer<typeof usageOverageRuleSchema>;

export const orderOriginForRevenueEnum = z.enum([
  'storefront',
  'pos',
  '99food',
  'ifood',
  'marketplace',
]);
export type OrderOriginForRevenue = z.infer<typeof orderOriginForRevenueEnum>;

export const orderStatusForRevenueEnum = z.enum([
  'pending',
  'accepted',
  'preparing',
  'ready',
  'dispatched',
  'delivered',
  'canceled',
]);
export type OrderStatusForRevenue = z.infer<typeof orderStatusForRevenueEnum>;

export const competenceEventEnum = z.enum(['order_created', 'payment_confirmed']);
export type CompetenceEvent = z.infer<typeof competenceEventEnum>;

export const unconfirmedPaymentTimestampPolicyEnum = z.enum([
  'exclude_for_reconciliation',
  'include_by_order_created_at_legacy',
]);
export type UnconfirmedPaymentTimestampPolicy = z.infer<typeof unconfirmedPaymentTimestampPolicyEnum>;

export const eligibleRevenueRuleV2Schema = z.object({
  ruleVersion: z.number().int().min(1).default(1),
  originSemantics: z.literal('independent').optional(),
  competenceEvent: competenceEventEnum.default('order_created'),
  unconfirmedPaymentTimestampPolicy: unconfirmedPaymentTimestampPolicyEnum.default('exclude_for_reconciliation'),
  includedOrigins: z.array(orderOriginForRevenueEnum).min(1).default(['storefront', 'pos']),
  includedStatuses: z.array(orderStatusForRevenueEnum).min(1).default(['delivered']),
  refundPolicy: z.enum(['subtract_refunds', 'exclude_canceled', 'gross_only']).default('subtract_refunds'),
  subtractRefunds: z.boolean().default(true),
  includeDeliveryFee: z.boolean().default(true),
  subtractDiscounts: z.boolean().default(true),
  includeServiceFee: z.boolean().default(false),
  deductPaymentFees: z.boolean().default(false),
  calculationMode: z.enum(['gross', 'net_eligible']).default('net_eligible'),
  timezone: z.string().trim().min(1).max(80).default('America/Sao_Paulo'),
}).strict().superRefine((rule, ctx) => {
  if (rule.originSemantics !== 'independent') return;
  try {
    new Intl.DateTimeFormat('pt-BR', { timeZone: rule.timezone });
  } catch {
    ctx.addIssue({ code: 'custom', path: ['timezone'], message: 'Informe um fuso horário IANA válido' });
  }
  for (const field of ['includedOrigins', 'includedStatuses'] as const) {
    if (new Set(rule[field]).size !== rule[field].length) {
      ctx.addIssue({ code: 'custom', path: [field], message: 'Selecione cada opção uma vez' });
    }
  }
  if (rule.calculationMode === 'net_eligible' && rule.deductPaymentFees &&
      rule.includedOrigins.some((origin) => ['ifood', '99food', 'marketplace'].includes(origin))) {
    ctx.addIssue({
      code: 'custom',
      path: ['deductPaymentFees'],
      message: 'Taxas por pedido de marketplace ainda exigem conciliação',
    });
  }
});
export type EligibleRevenueRuleV2 = z.infer<typeof eligibleRevenueRuleV2Schema>;

export const DEFAULT_ELIGIBLE_REVENUE_RULE: EligibleRevenueRuleV2 = eligibleRevenueRuleV2Schema.parse({});

export const planVersionSchema = z.object({
  planCode: z.string().min(1).max(60),
  version: z.number().int().min(1),
  model: billingModelEnum,
  currency: z.literal('BRL').default('BRL'),
  billingCycle: z.enum(['monthly', 'yearly']).default('monthly'),
  baseFeeCents: cents.default(0),
  tiers: z.array(revenueTierSchema).max(50).default([]),
  addOns: z.array(addOnSchema).max(50).default([]),
  usageRules: z.array(usageOverageRuleSchema).max(20).default([]),
  moduleKeys: z.array(moduleKeyEnum).default(['core_saas']),
  /** Limites configuráveis por recurso; `null` = ilimitado. */
  limits: z.record(z.string().min(1).max(60), z.number().int().min(0).nullable()).default({}),
  eligibleRevenueRule: eligibleRevenueRuleV2Schema.optional(),
  trialDays: z.number().int().min(0).max(365).nullable().default(null),
  graceDays: z.number().int().min(0).max(90).nullable().default(null),
  isPublic: z.boolean().default(true),
  effectiveFrom: z.string().datetime({ offset: true }),
}).strict().superRefine((plan, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['tiers'], message });
  if (plan.eligibleRevenueRule?.originSemantics === 'independent') {
    if (plan.model !== 'hybrid_composed' && plan.baseFeeCents !== 0) {
      ctx.addIssue({ code: 'custom', path: ['baseFeeCents'], message: 'A base pertence ao híbrido composto' });
    }
    if (new Set(plan.addOns.map((item) => item.code)).size !== plan.addOns.length) {
      ctx.addIssue({ code: 'custom', path: ['addOns'], message: 'Os códigos dos adicionais devem ser únicos' });
    }
    if (new Set(plan.usageRules.map((item) => item.metric)).size !== plan.usageRules.length) {
      ctx.addIssue({ code: 'custom', path: ['usageRules'], message: 'Configure cada métrica uma vez' });
    }
  }
  if (plan.model === 'free') {
    if (plan.tiers.length > 0) fail('Plano gratuito não possui faixas');
    if (plan.baseFeeCents > 0) fail('Plano gratuito não possui mensalidade base');
    return;
  }
  if (plan.model === 'fixed') {
    const [only] = plan.tiers;
    if (plan.tiers.length !== 1 || only?.fromCents !== 0 || only.upToCents !== null) {
      fail('Plano fixo exige exatamente uma faixa [0, sem teto)');
    }
    return;
  }
  if (plan.model === 'revenue_tier_hybrid' && plan.tiers.length === 0) {
    fail('Plano por faixas exige ao menos uma faixa');
    return;
  }
  if (
    plan.model === 'hybrid_composed'
    && plan.tiers.length === 0
    && plan.baseFeeCents === 0
    && plan.usageRules.length === 0
  ) {
    fail('Plano híbrido composto exige mensalidade base, faixas ou regras de uso');
    return;
  }
  if (plan.tiers.length === 0) return;

  const sorted = [...plan.tiers].sort((a, b) => a.fromCents - b.fromCents);
  if (sorted[0]!.fromCents !== 0) fail('A primeira faixa deve iniciar em 0');
  sorted.forEach((tier, index) => {
    const next = sorted[index + 1];
    if (tier.upToCents !== null && tier.upToCents <= tier.fromCents) fail('Faixa com limite superior inválido');
    if (next) {
      if (tier.upToCents === null) fail('Somente a última faixa pode ficar sem teto');
      else if (tier.upToCents !== next.fromCents) fail('Faixas devem ser contíguas, sem lacunas ou sobreposição');
    } else if (tier.upToCents !== null) {
      fail('A última faixa deve ficar sem teto');
    }
  });
});
export type PlanVersion = z.infer<typeof planVersionSchema>;

export function selectRevenueTier(tiers: readonly RevenueTier[], eligibleRevenueCents: number): RevenueTier {
  if (!Number.isSafeInteger(eligibleRevenueCents) || eligibleRevenueCents < 0) {
    throw new RangeError('eligibleRevenueCents deve ser inteiro >= 0');
  }
  const tier = tiers.find((t) => eligibleRevenueCents >= t.fromCents && (t.upToCents === null || eligibleRevenueCents < t.upToCents));
  if (!tier) throw new RangeError('Nenhuma faixa cobre o faturamento informado');
  return tier;
}

/* -------------------------------------------------------------------------- */
/* Faturamento elegível consolidado por tenant (multi-loja)                    */
/* -------------------------------------------------------------------------- */

export type RevenueOrderRow = {
  storeId: string;
  origin: 'storefront' | 'pos' | 'marketplace';
  totalCents: number;
  refundedCents: number;
  status: 'pending' | 'accepted' | 'preparing' | 'ready' | 'dispatched' | 'delivered' | 'canceled';
};

/** Regra DEFINIDA PELO NEGÓCIO (questão aberta): o que conta como faturamento elegível. */
export type EligibleRevenueRule = {
  includedOrigins: ReadonlyArray<RevenueOrderRow['origin']>;
  includedStatuses: ReadonlyArray<RevenueOrderRow['status']>;
  subtractRefunds: boolean;
};

export type EligibleRevenueResult = {
  eligibleCents: number;
  excludedCents: number;
  byStore: Record<string, number>;
  rowCount: number;
};

export function computeEligibleRevenue(rows: readonly RevenueOrderRow[], rule: EligibleRevenueRule): EligibleRevenueResult {
  let eligible = 0;
  let excluded = 0;
  const byStore: Record<string, number> = {};
  for (const row of rows) {
    if (!Number.isSafeInteger(row.totalCents) || row.totalCents < 0 || !Number.isSafeInteger(row.refundedCents) || row.refundedCents < 0) {
      throw new RangeError('Valores do pedido devem ser inteiros em centavos (>= 0)');
    }
    const included = rule.includedOrigins.includes(row.origin) && rule.includedStatuses.includes(row.status);
    if (!included) { excluded += row.totalCents; continue; }
    const net = rule.subtractRefunds ? Math.max(0, row.totalCents - row.refundedCents) : row.totalCents;
    eligible += net;
    excluded += row.totalCents - net;
    byStore[row.storeId] = (byStore[row.storeId] ?? 0) + net;
  }
  return { eligibleCents: eligible, excludedCents: excluded, byStore, rowCount: rows.length };
}

export type DetailedRevenueOrderRow = {
  orderId: string;
  storeId: string;
  origin: OrderOriginForRevenue | 'unknown';
  status: OrderStatusForRevenue;
  subtotalCents: number;
  deliveryFeeCents: number;
  discountCents: number;
  serviceFeeCents?: number;
  paymentFeeCents?: number;
  totalCents: number;
  refundedCents: number;
  createdAt?: string;
  paymentConfirmedAt?: string | null;
  hasAuthoritativePaymentTimestamp?: boolean;
};

export type DetailedEligibleRevenueResult = {
  eligibleCents: number;
  excludedCents: number;
  grossOrdersCents: number;
  totalSalesCents: number;
  salesByOrigin: Record<string, number>;
  deliveryFeeCents: number;
  discountsCents: number;
  refundsCents: number;
  feesCents: number;
  includedOrderCount: number;
  excludedOrderCount: number;
  deduplicatedCount: number;
  byStore: Record<string, number>;
  byOrigin: Record<string, number>;
  exclusionsSummary: Record<string, { count: number; amountCents: number }>;
  memo: {
    formulaVersion: string;
    ruleVersion: number;
    originSemantics?: 'independent';
    competenceEvent: CompetenceEvent;
    unconfirmedPaymentTimestampPolicy: UnconfirmedPaymentTimestampPolicy;
    timezone: string;
    calculationMode: 'gross' | 'net_eligible';
    includedOrigins: string[];
    includedStatuses: string[];
    marketplaceNotice: string;
  };
};

function assertSafeCents(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} deve ser inteiro em centavos (>= 0)`);
  }
}

function originMatchesRule(
  origin: DetailedRevenueOrderRow['origin'],
  rule: EligibleRevenueRuleV2,
): boolean {
  if (origin === 'unknown') return false;
  if (rule.includedOrigins.includes(origin)) return true;
  return rule.originSemantics !== 'independent'
    && (origin === '99food' || origin === 'ifood')
    && rule.includedOrigins.includes('marketplace');
}

export function computeDetailedEligibleRevenue(
  rows: readonly DetailedRevenueOrderRow[],
  rawRule: Partial<EligibleRevenueRuleV2> = {},
  recordContribution?: (order: DetailedRevenueOrderRow, eligibleCents: number, refundDeductionCents: number) => void,
): DetailedEligibleRevenueResult {
  const rule = eligibleRevenueRuleV2Schema.parse(rawRule);
  const seenOrderIds = new Set<string>();
  const byStore: Record<string, number> = {};
  const byOrigin: Record<string, number> = {};
  const exclusionsSummary: Record<string, { count: number; amountCents: number }> = {};

  const recordExclusion = (reason: string, amountCents: number) => {
    const prev = exclusionsSummary[reason] ?? { count: 0, amountCents: 0 };
    exclusionsSummary[reason] = {
      count: prev.count + 1,
      amountCents: prev.amountCents + Math.max(0, amountCents),
    };
  };

  let eligibleCents = 0;
  let excludedCents = 0;
  let grossOrdersCents = 0;
  let totalSalesCents = 0;
  const salesByOrigin: Record<string, number> = {};
  let deliveryFeeCents = 0;
  let discountsCents = 0;
  let refundsCents = 0;
  let feesCents = 0;
  let includedOrderCount = 0;
  let excludedOrderCount = 0;
  let deduplicatedCount = 0;

  for (const row of rows) {
    assertSafeCents('subtotalCents', row.subtotalCents);
    assertSafeCents('deliveryFeeCents', row.deliveryFeeCents);
    assertSafeCents('discountCents', row.discountCents);
    assertSafeCents('totalCents', row.totalCents);
    assertSafeCents('refundedCents', row.refundedCents);
    const serviceFee = row.serviceFeeCents ?? 0;
    const paymentFee = row.paymentFeeCents ?? 0;
    assertSafeCents('serviceFeeCents', serviceFee);
    assertSafeCents('paymentFeeCents', paymentFee);

    if (seenOrderIds.has(row.orderId)) {
      deduplicatedCount += 1;
      excludedOrderCount += 1;
      excludedCents += row.totalCents;
      recordExclusion('duplicate_order', row.totalCents);
      continue;
    }
    seenOrderIds.add(row.orderId);
    totalSalesCents += row.totalCents;
    salesByOrigin[row.origin] = (salesByOrigin[row.origin] ?? 0) + row.totalCents;

    const grossReference = row.subtotalCents + row.deliveryFeeCents + serviceFee;

    if (!originMatchesRule(row.origin, rule)) {
      excludedOrderCount += 1;
      excludedCents += row.totalCents;
      recordExclusion(row.origin === 'unknown' ? 'unknown_origin' : 'origin_excluded', row.totalCents);
      continue;
    }

    if (!rule.includedStatuses.includes(row.status)) {
      excludedOrderCount += 1;
      excludedCents += row.totalCents;
      recordExclusion(row.status === 'canceled' ? 'canceled_status' : 'status_excluded', row.totalCents);
      continue;
    }

    if (rule.refundPolicy === 'exclude_canceled' && (row.status === 'canceled' || row.refundedCents >= row.totalCents)) {
      excludedOrderCount += 1;
      excludedCents += row.totalCents;
      recordExclusion('full_refund_excluded', row.totalCents);
      continue;
    }

    if (
      rule.competenceEvent === 'payment_confirmed'
      && row.hasAuthoritativePaymentTimestamp === false
      && rule.unconfirmedPaymentTimestampPolicy === 'exclude_for_reconciliation'
    ) {
      excludedOrderCount += 1;
      excludedCents += row.totalCents;
      recordExclusion('missing_payment_confirmation_timestamp', row.totalCents);
      continue;
    }

    if (rule.originSemantics === 'independent' && rule.calculationMode === 'net_eligible'
        && rule.deductPaymentFees && row.paymentFeeCents === undefined) {
      throw new RangeError('Taxa de pagamento indisponível para conciliação');
    }
    let orderEligible: number;
    if (rule.calculationMode === 'gross') {
      orderEligible = row.subtotalCents
        + (rule.includeDeliveryFee ? row.deliveryFeeCents : 0)
        + (rule.includeServiceFee ? serviceFee : 0);
    } else {
      orderEligible = row.subtotalCents
        + (rule.includeDeliveryFee ? row.deliveryFeeCents : 0)
        + (rule.includeServiceFee ? serviceFee : 0)
        - (rule.subtractDiscounts ? row.discountCents : 0)
        - (rule.deductPaymentFees ? paymentFee : 0);
    }

    orderEligible = Math.max(0, orderEligible);
    const refundDeduction =
      rule.refundPolicy !== 'gross_only' && rule.subtractRefunds
        ? Math.min(orderEligible, row.refundedCents)
        : 0;
    const finalOrderEligible = Math.max(0, orderEligible - refundDeduction);

    includedOrderCount += 1;
    grossOrdersCents += row.subtotalCents;
    deliveryFeeCents += row.deliveryFeeCents;
    discountsCents += row.discountCents;
    refundsCents += refundDeduction;
    feesCents += (rule.deductPaymentFees && (rule.originSemantics !== 'independent' || rule.calculationMode !== 'gross') ? paymentFee : 0);
    eligibleCents += finalOrderEligible;
    if (finalOrderEligible > 0) recordContribution?.(row, finalOrderEligible, refundDeduction);

    const orderExcluded = Math.max(0, grossReference - finalOrderEligible);
    excludedCents += orderExcluded;
    if (refundDeduction > 0) {
      recordExclusion('refund_deduction', refundDeduction);
    }

    byStore[row.storeId] = (byStore[row.storeId] ?? 0) + finalOrderEligible;
    byOrigin[row.origin] = (byOrigin[row.origin] ?? 0) + finalOrderEligible;
  }

  for (const [field, amount] of Object.entries({
    eligibleCents, excludedCents, grossOrdersCents, totalSalesCents, deliveryFeeCents, discountsCents, refundsCents, feesCents,
  })) assertSafeCents(field, amount);

  return {
    eligibleCents,
    excludedCents,
    grossOrdersCents,
    totalSalesCents,
    salesByOrigin,
    deliveryFeeCents,
    discountsCents,
    refundsCents,
    feesCents,
    includedOrderCount,
    excludedOrderCount,
    deduplicatedCount,
    byStore,
    byOrigin,
    exclusionsSummary,
    memo: {
      formulaVersion: rule.originSemantics === 'independent' ? '2' : INVOICE_FORMULA_VERSION,
      ruleVersion: rule.ruleVersion,
      ...(rule.originSemantics ? { originSemantics: rule.originSemantics } : {}),
      competenceEvent: rule.competenceEvent,
      unconfirmedPaymentTimestampPolicy: rule.unconfirmedPaymentTimestampPolicy,
      timezone: rule.timezone,
      calculationMode: rule.calculationMode,
      includedOrigins: [...rule.includedOrigins],
      includedStatuses: [...rule.includedStatuses],
      marketplaceNotice:
        'Vendas de marketplace consideradas conforme regra comercial configurada; não representam repasse bancário confirmado.',
    },
  };
}

/** Competência mensal `YYYY-MM` no fuso informado (padrão: fuso comercial brasileiro). */
export function toCompetence(instant: Date | string, timeZone = 'America/Sao_Paulo'): string {
  const date = typeof instant === 'string' ? new Date(instant) : instant;
  if (Number.isNaN(date.getTime())) throw new RangeError('Data inválida');
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' }).formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  return `${year}-${month}`;
}

function tzOffsetMs(utcInstant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(utcInstant);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  const hour = get('hour') === 24 ? 0 : get('hour');
  const tzAsUtc = Date.UTC(get('year'), get('month') - 1, get('day'), hour, get('minute'), get('second'));
  return tzAsUtc - utcInstant.getTime();
}

function monthStartUtc(year: number, month: number, timeZone: string): Date {
  const utcGuess = Date.UTC(year, month - 1, 1, 0, 0, 0);
  const firstOffset = tzOffsetMs(new Date(utcGuess), timeZone);
  const firstPass = new Date(utcGuess - firstOffset);
  const secondOffset = tzOffsetMs(firstPass, timeZone);
  return new Date(utcGuess - secondOffset);
}

/** Converte `YYYY-MM` no fuso comercial para `[startUtc, endExclusiveUtc)` exato. */
export function getCompetenceBoundsUtc(
  competence: string,
  timeZone = 'America/Sao_Paulo',
): { startUtc: Date; endExclusiveUtc: Date } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(competence)) {
    throw new RangeError('Competência deve ser YYYY-MM');
  }
  const [yStr, mStr] = competence.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  return {
    startUtc: monthStartUtc(year, month, timeZone),
    endExclusiveUtc: monthStartUtc(nextYear, nextMonth, timeZone),
  };
}

/* -------------------------------------------------------------------------- */
/* Fatura mensal da plataforma + memória de cálculo                            */
/* -------------------------------------------------------------------------- */

export const platformRevenueKindEnum = z.enum(['subscription_fee', 'addon_fee', 'pix_commission']);
export type PlatformRevenueKind = z.infer<typeof platformRevenueKindEnum>;

export type InvoiceLineCategory =
  | 'base_fee'
  | 'tier_fee'
  | 'usage_overage'
  | 'addon_fee'
  | 'pix_commission'
  | 'adjustment';

export type PlatformRevenueLine = {
  kind: PlatformRevenueKind;
  code: string;
  amountCents: number;
  lineCategory?: InvoiceLineCategory;
  description?: string;
  quantity?: number;
  unitAmountCents?: number;
};

export const INVOICE_FORMULA_VERSION = '1';

export type MonthlyInvoice = {
  tenantId: string;
  competence: string;
  lines: PlatformRevenueLine[];
  subtotalCents: number;
  /** Memória de cálculo auditável: insumos, faixa escolhida e versões. */
  memo: {
    formulaVersion: string;
    planCode: string;
    planVersion: number;
    model: BillingModel;
    eligibleRevenueCents: number;
    baseFeeCents?: number;
    selectedTier: RevenueTier | null;
    addOnCodes: string[];
    usageMetrics?: Partial<Record<UsageMetric, number>>;
  };
};

export function calculateMonthlyInvoice(input: {
  tenantId: string;
  competence: string;
  plan: PlanVersion;
  eligibleRevenueCents: number;
  activeAddOnCodes?: readonly string[];
  usageMetrics?: Partial<Record<UsageMetric, number>>;
  pixCommissionCents?: number;
}): MonthlyInvoice {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.competence)) throw new RangeError('Competência deve ser YYYY-MM');
  assertSafeCents('eligibleRevenueCents', input.eligibleRevenueCents);
  const lines: PlatformRevenueLine[] = [];
  let selectedTier: RevenueTier | null = null;
  const baseFeeCents = input.plan.baseFeeCents ?? 0;

  if (input.plan.model !== 'free') {
    if (input.plan.model === 'hybrid_composed' && baseFeeCents > 0) {
      lines.push({
        kind: 'subscription_fee',
        code: `${input.plan.planCode}:base`,
        amountCents: baseFeeCents,
        lineCategory: 'base_fee',
        description: `Mensalidade base (${input.plan.planCode} v${input.plan.version})`,
        quantity: 1,
        unitAmountCents: baseFeeCents,
      });
    }

    if (input.plan.tiers.length > 0) {
      selectedTier = selectRevenueTier(input.plan.tiers, input.eligibleRevenueCents);
      lines.push({
        kind: 'subscription_fee',
        code: input.plan.planCode,
        amountCents: selectedTier.monthlyFeeCents,
        lineCategory: input.plan.model === 'fixed' ? 'base_fee' : 'tier_fee',
        description:
          input.plan.model === 'fixed'
            ? `Mensalidade fixa (${input.plan.planCode} v${input.plan.version})`
            : `Faixa de faturamento (${input.plan.planCode} v${input.plan.version})`,
        quantity: 1,
        unitAmountCents: selectedTier.monthlyFeeCents,
      });
    }

    if (input.plan.usageRules && input.plan.usageRules.length > 0) {
      for (const usageRule of input.plan.usageRules) {
        const observed = input.usageMetrics?.[usageRule.metric] ?? 0;
        if (!Number.isSafeInteger(observed) || observed < 0) {
          throw new RangeError(`Métrica de uso inválida para ${usageRule.metric}`);
        }
        const overageUnits = Math.max(0, observed - usageRule.includedQuantity);
        if (overageUnits > 0 && usageRule.unitOverageCents > 0) {
          const amountCents = overageUnits * usageRule.unitOverageCents;
          assertSafeCents('usageOverageCents', amountCents);
          lines.push({
            kind: 'subscription_fee',
            code: `overage:${usageRule.metric}`,
            amountCents,
            lineCategory: 'usage_overage',
            description: usageRule.description || `Excedente de ${usageRule.metric} (${overageUnits} un.)`,
            quantity: overageUnits,
            unitAmountCents: usageRule.unitOverageCents,
          });
        }
      }
    }
  }

  const addOnCodes = [...new Set(input.activeAddOnCodes ?? [])];
  for (const code of addOnCodes) {
    const addOn = input.plan.addOns.find((a) => a.code === code);
    if (!addOn) throw new RangeError(`Add-on desconhecido no plano: ${code}`);
    lines.push({
      kind: 'addon_fee',
      code,
      amountCents: addOn.monthlyFeeCents,
      lineCategory: 'addon_fee',
      description: addOn.name,
      quantity: 1,
      unitAmountCents: addOn.monthlyFeeCents,
    });
  }

  if (input.pixCommissionCents !== undefined && input.pixCommissionCents > 0) {
    assertSafeCents('pixCommissionCents', input.pixCommissionCents);
    lines.push({
      kind: 'pix_commission',
      code: 'pix_commission',
      amountCents: input.pixCommissionCents,
      lineCategory: 'pix_commission',
      description: 'Tarifas Pix elegíveis da competência',
      quantity: 1,
      unitAmountCents: input.pixCommissionCents,
    });
  }

  const subtotalCents = lines.reduce((sum, line) => sum + line.amountCents, 0);
  assertSafeCents('subtotalCents', subtotalCents);
  return {
    tenantId: input.tenantId,
    competence: input.competence,
    lines,
    subtotalCents,
    memo: {
      formulaVersion: input.plan.eligibleRevenueRule?.originSemantics === 'independent' ? '2' : INVOICE_FORMULA_VERSION,
      planCode: input.plan.planCode,
      planVersion: input.plan.version,
      model: input.plan.model,
      eligibleRevenueCents: input.eligibleRevenueCents,
      ...(baseFeeCents > 0 ? { baseFeeCents } : {}),
      selectedTier,
      addOnCodes,
      ...(input.usageMetrics ? { usageMetrics: input.usageMetrics } : {}),
    },
  };
}

/** Receita da PLATAFORMA por tipo. Faturamento do restaurante nunca entra aqui. */
export function summarizePlatformRevenue(lines: readonly PlatformRevenueLine[]): Record<PlatformRevenueKind, number> {
  const totals: Record<PlatformRevenueKind, number> = { subscription_fee: 0, addon_fee: 0, pix_commission: 0 };
  for (const line of lines) totals[line.kind] += line.amountCents;
  return totals;
}

/* -------------------------------------------------------------------------- */
/* Ciclo de vida da assinatura                                                 */
/* -------------------------------------------------------------------------- */

/** Status canônicos do ciclo de vida da assinatura SaaS. */
export const subscriptionLifecycleStatusEnum = z.enum(['trialing', 'active', 'past_due', 'grace', 'suspended', 'canceled']);
export type SubscriptionLifecycleStatus = z.infer<typeof subscriptionLifecycleStatusEnum>;

export type SubscriptionAccess = 'full' | 'grace' | 'restricted' | 'blocked';

export function resolveSubscriptionAccess(input: {
  status: SubscriptionLifecycleStatus;
  now: Date;
  trialEndsAt?: Date | null;
  graceEndsAt?: Date | null;
}): SubscriptionAccess {
  const { status, now } = input;
  switch (status) {
    case 'active': return 'full';
    case 'trialing': return input.trialEndsAt && now > input.trialEndsAt ? 'restricted' : 'full';
    case 'past_due':
    case 'grace': return input.graceEndsAt && now <= input.graceEndsAt ? 'grace' : 'restricted';
    case 'suspended': return 'restricted';
    case 'canceled': return 'blocked';
  }
}

export type PlanChangeDecision = {
  direction: 'upgrade' | 'downgrade' | 'same';
  effectiveAt: Date;
  /** Pró-rata não definido nesta fundação (questão comercial aberta). */
  prorationDefined: false;
};

/** Política PROPOSTA: upgrade imediato; downgrade ao fim do período corrente. */
export function resolvePlanChange(input: {
  currentMonthlyFeeCents: number;
  nextMonthlyFeeCents: number;
  periodEnd: Date;
  now: Date;
}): PlanChangeDecision {
  if (input.nextMonthlyFeeCents > input.currentMonthlyFeeCents) {
    return { direction: 'upgrade', effectiveAt: input.now, prorationDefined: false };
  }
  if (input.nextMonthlyFeeCents < input.currentMonthlyFeeCents) {
    return { direction: 'downgrade', effectiveAt: input.periodEnd, prorationDefined: false };
  }
  return { direction: 'same', effectiveAt: input.now, prorationDefined: false };
}

import { z } from 'zod';
import { moduleKeyEnum } from './entitlements.js';

/**
 * MVP-13A — Fundação de monetização SaaS (funções puras e contratos).
 *
 * IMPORTANTE: nenhum preço, faixa ou limite comercial real é definido aqui.
 * As definições de plano são DADOS (PlanVersion) fornecidos pelo Control Plane;
 * os testes usam fixtures sintéticas. A receita do restaurante (faturamento elegível)
 * é apenas insumo de cálculo e jamais compõe a receita da plataforma.
 */

export const billingModelEnum = z.enum(['free', 'revenue_tier_hybrid', 'fixed']);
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

export const planVersionSchema = z.object({
  planCode: z.string().min(1).max(60),
  version: z.number().int().min(1),
  model: billingModelEnum,
  currency: z.literal('BRL').default('BRL'),
  tiers: z.array(revenueTierSchema).max(50).default([]),
  addOns: z.array(addOnSchema).max(50).default([]),
  /** Limites configuráveis por recurso; `null` = ilimitado. */
  limits: z.record(z.string().min(1).max(60), z.number().int().min(0).nullable()).default({}),
  trialDays: z.number().int().min(0).max(365).nullable().default(null),
  graceDays: z.number().int().min(0).max(90).nullable().default(null),
  effectiveFrom: z.string().datetime({ offset: true }),
}).strict().superRefine((plan, ctx) => {
  const fail = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['tiers'], message });
  if (plan.model === 'free') {
    if (plan.tiers.length > 0) fail('Plano gratuito não possui faixas');
    return;
  }
  if (plan.model === 'fixed') {
    const [only] = plan.tiers;
    if (plan.tiers.length !== 1 || only?.fromCents !== 0 || only.upToCents !== null) {
      fail('Plano fixo exige exatamente uma faixa [0, sem teto)');
    }
    return;
  }
  if (plan.tiers.length === 0) { fail('Plano por faixas exige ao menos uma faixa'); return; }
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

/** Competência mensal `YYYY-MM` no fuso informado (padrão: fuso comercial brasileiro). */
export function toCompetence(instant: Date | string, timeZone = 'America/Sao_Paulo'): string {
  const date = typeof instant === 'string' ? new Date(instant) : instant;
  if (Number.isNaN(date.getTime())) throw new RangeError('Data inválida');
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit' }).formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  return `${year}-${month}`;
}

/* -------------------------------------------------------------------------- */
/* Fatura mensal da plataforma + memória de cálculo                            */
/* -------------------------------------------------------------------------- */

export const platformRevenueKindEnum = z.enum(['subscription_fee', 'addon_fee', 'pix_commission']);
export type PlatformRevenueKind = z.infer<typeof platformRevenueKindEnum>;

export type PlatformRevenueLine = { kind: PlatformRevenueKind; code: string; amountCents: number };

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
    selectedTier: RevenueTier | null;
    addOnCodes: string[];
  };
};

export function calculateMonthlyInvoice(input: {
  tenantId: string;
  competence: string;
  plan: PlanVersion;
  eligibleRevenueCents: number;
  activeAddOnCodes?: readonly string[];
}): MonthlyInvoice {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.competence)) throw new RangeError('Competência deve ser YYYY-MM');
  const lines: PlatformRevenueLine[] = [];
  let selectedTier: RevenueTier | null = null;

  if (input.plan.model !== 'free') {
    selectedTier = selectRevenueTier(input.plan.tiers, input.eligibleRevenueCents);
    lines.push({ kind: 'subscription_fee', code: input.plan.planCode, amountCents: selectedTier.monthlyFeeCents });
  }
  const addOnCodes = [...new Set(input.activeAddOnCodes ?? [])];
  for (const code of addOnCodes) {
    const addOn = input.plan.addOns.find((a) => a.code === code);
    if (!addOn) throw new RangeError(`Add-on desconhecido no plano: ${code}`);
    lines.push({ kind: 'addon_fee', code, amountCents: addOn.monthlyFeeCents });
  }
  return {
    tenantId: input.tenantId,
    competence: input.competence,
    lines,
    subtotalCents: lines.reduce((sum, line) => sum + line.amountCents, 0),
    memo: {
      formulaVersion: INVOICE_FORMULA_VERSION,
      planCode: input.plan.planCode,
      planVersion: input.plan.version,
      model: input.plan.model,
      eligibleRevenueCents: input.eligibleRevenueCents,
      selectedTier,
      addOnCodes,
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

/** O banco atual (`subscriptions.status`) só aceita trialing/active/past_due/canceled. */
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

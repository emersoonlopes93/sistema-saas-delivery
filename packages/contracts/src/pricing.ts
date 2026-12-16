import { z } from 'zod';

export const PRICING_CHANNELS = ['storefront', 'pos', 'ifood', '99food', 'local_other'] as const;
export type PricingChannel = (typeof PRICING_CHANNELS)[number];

export const PRICING_DELIVERY_MODES = ['any', 'pickup', 'own_delivery', 'marketplace_delivery'] as const;
export type PricingDeliveryMode = (typeof PRICING_DELIVERY_MODES)[number];

export const PRICING_PAYMENT_MODES = ['any', 'pix', 'card', 'cash', 'online', 'marketplace_paid'] as const;
export type PricingPaymentMode = (typeof PRICING_PAYMENT_MODES)[number];

export const PRICING_FEE_BASES = [
  'gross_price',
  'net_after_merchant_discount',
  'gross_plus_delivery',
] as const;
export type PricingFeeBase = (typeof PRICING_FEE_BASES)[number];

export const PRICING_TAX_BASES = ['gross_price', 'net_after_merchant_discount'] as const;
export type PricingTaxBase = (typeof PRICING_TAX_BASES)[number];

export const PRICING_COST_REFERENCE_MODES = [
  'store_average_cost',
  'latest_purchase_replacement',
  'manual_simulation',
] as const;
export type PricingCostReferenceMode = (typeof PRICING_COST_REFERENCE_MODES)[number];

export const COMMERCIAL_ROUNDING_MODES = ['none', 'ending_90', 'ending_99'] as const;
export type CommercialRoundingMode = (typeof COMMERCIAL_ROUNDING_MODES)[number];

export const PRICING_CATALOG_STATUSES = [
  'margin_ok',
  'below_target',
  'negative_contribution',
  'incomplete_cost',
  'missing_recipe',
  'incomplete_profile',
  'external_price_unavailable',
  'archived',
] as const;
export type PricingCatalogStatus = (typeof PRICING_CATALOG_STATUSES)[number];

export const PricingChannelProfileInputSchema = z.object({
  channel: z.enum(PRICING_CHANNELS),
  deliveryMode: z.enum(PRICING_DELIVERY_MODES).optional().default('any'),
  paymentMode: z.enum(PRICING_PAYMENT_MODES).optional().default('any'),
  name: z.string().trim().min(2, 'Informe o nome do perfil.').max(120),
  commissionBps: z.number().int().min(0).max(9999).nullable().optional(),
  commissionBase: z.enum(PRICING_FEE_BASES).optional().default('gross_price'),
  paymentFeeBps: z.number().int().min(0).max(9999).nullable().optional(),
  paymentFeeBase: z.enum(PRICING_FEE_BASES).optional().default('net_after_merchant_discount'),
  estimatedTaxBps: z.number().int().min(0).max(9999).nullable().optional(),
  taxBase: z.enum(PRICING_TAX_BASES).optional().default('net_after_merchant_discount'),
  otherVariableBps: z.number().int().min(0).max(9999).nullable().optional(),
  merchantDiscountBps: z.number().int().min(0).max(9999).nullable().optional(),
  fixedFeePerOrderCents: z.number().int().min(0).max(10_000_000).nullable().optional(),
  merchantDeliverySubsidyCents: z.number().int().min(0).max(10_000_000).nullable().optional(),
  otherFixedPerOrderCents: z.number().int().min(0).max(10_000_000).nullable().optional(),
  targetContributionMarginBps: z.number().int().min(0).max(9500).nullable().optional(),
  sourceNote: z.string().trim().max(240).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  active: z.boolean().optional().default(true),
  expectedRevision: z.number().int().min(1).optional().nullable(),
});
export type PricingChannelProfileInput = z.infer<typeof PricingChannelProfileInputSchema>;

export const PricingProductSettingsInputSchema = z.object({
  productId: z.string().uuid(),
  variantId: z.string().uuid().nullable().optional(),
  extraPackagingCents: z.number().int().min(0).max(10_000_000).optional().default(0),
  estimatedLossBps: z.number().int().min(0).max(9000).optional().default(0),
  otherVariableUnitCents: z.number().int().min(0).max(10_000_000).optional().default(0),
  targetMarginOverrideBps: z.number().int().min(0).max(9500).nullable().optional(),
  packagingAlreadyInRecipe: z.boolean().optional().default(false),
  lossAlreadyInYield: z.boolean().optional().default(false),
  notes: z.string().trim().max(500).nullable().optional(),
});
export type PricingProductSettingsInput = z.infer<typeof PricingProductSettingsInputSchema>;

export const PricingSimulateUnitInputSchema = z.object({
  productId: z.string().uuid(),
  variantId: z.string().uuid().nullable().optional(),
  channel: z.enum(PRICING_CHANNELS),
  channelProfileId: z.string().uuid().nullable().optional(),
  costReferenceMode: z.enum(PRICING_COST_REFERENCE_MODES).optional().default('store_average_cost'),
  manualDirectCostCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
  simulatedPriceCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
  targetMarginBps: z.number().int().min(0).max(9500).nullable().optional(),
  customerDeliveryFeeCents: z.number().int().min(0).max(10_000_000).optional().default(0),
  selectedModifierOptionIds: z.array(z.string().uuid()).max(60).optional().default([]),
  pizzaSizeId: z.string().uuid().nullable().optional(),
  pizzaFlavorIds: z.array(z.string().uuid()).max(4).optional().default([]),
  roundingMode: z.enum(COMMERCIAL_ROUNDING_MODES).optional().default('none'),
  optionalMonthlyFixedAllocationCents: z.number().int().min(0).max(100_000_000).optional().default(0),
  persistSimulation: z.boolean().optional().default(false),
});
export type PricingSimulateUnitInput = z.infer<typeof PricingSimulateUnitInputSchema>;

export const PricingSimulateBasketInputSchema = z.object({
  channel: z.enum(PRICING_CHANNELS),
  channelProfileId: z.string().uuid().nullable().optional(),
  costReferenceMode: z.enum(PRICING_COST_REFERENCE_MODES).optional().default('store_average_cost'),
  customerDeliveryFeeCents: z.number().int().min(0).max(10_000_000).optional().default(0),
  items: z
    .array(
      z.object({
        productId: z.string().uuid(),
        variantId: z.string().uuid().nullable().optional(),
        quantity: z.number().int().min(1).max(200),
        unitPriceCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
        manualDirectCostCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
        selectedModifierOptionIds: z.array(z.string().uuid()).max(40).optional().default([]),
      }),
    )
    .min(1)
    .max(50),
  persistSimulation: z.boolean().optional().default(false),
});
export type PricingSimulateBasketInput = z.infer<typeof PricingSimulateBasketInputSchema>;

export const ApplyCatalogPriceInputSchema = z.object({
  productId: z.string().uuid(),
  variantId: z.string().uuid(),
  channel: z.enum(PRICING_CHANNELS),
  newPriceCents: z.number().int().min(0).max(100_000_000),
  scope: z.enum(['store_override', 'tenant_global']),
  confirmTenantWideScope: z.boolean().optional().default(false),
  expectedVariantUpdatedAt: z.string().min(1).optional().nullable(),
  expectedCurrentPriceCents: z.number().int().min(0).max(100_000_000),
  simulationId: z.string().uuid().nullable().optional(),
  reason: z.string().trim().max(300).nullable().optional(),
});
export type ApplyCatalogPriceInput = z.infer<typeof ApplyCatalogPriceInputSchema>;

export const ListPricingCatalogQuerySchema = z.object({
  channel: z.enum(PRICING_CHANNELS).optional().default('storefront'),
  channelProfileId: z.string().uuid().optional(),
  costReferenceMode: z.enum(PRICING_COST_REFERENCE_MODES).optional().default('store_average_cost'),
  categoryId: z.string().uuid().optional(),
  status: z.enum(PRICING_CATALOG_STATUSES).optional(),
  search: z.string().trim().max(120).optional(),
  includeArchived: z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => v === true || v === 'true'),
  limit: z.coerce.number().int().min(1).max(100).optional().default(30),
  offset: z.coerce.number().int().min(0).optional().default(0),
});
export type ListPricingCatalogQuery = z.infer<typeof ListPricingCatalogQuerySchema>;

export interface SmartPricingRateSpec {
  commissionBps: number | null;
  commissionBase: PricingFeeBase;
  paymentFeeBps: number | null;
  paymentFeeBase: PricingFeeBase;
  estimatedTaxBps: number | null;
  taxBase: PricingTaxBase;
  otherVariableBps: number | null;
  merchantDiscountBps: number | null;
  fixedFeePerOrderCents: number | null;
  merchantDeliverySubsidyCents: number | null;
  otherFixedPerOrderCents: number | null;
  targetContributionMarginBps: number | null;
}

export interface SmartPricingInput {
  directCostCents: number | null;
  costCoverage: 'complete' | 'partial' | 'unavailable';
  extraVariableUnitCents?: number;
  estimatedLossBps?: number;
  customerDeliveryFeeCents?: number;
  currentPriceCents: number | null;
  rates: SmartPricingRateSpec;
  targetMarginBpsOverride?: number | null;
  roundingMode?: CommercialRoundingMode;
  optionalFixedAllocationCents?: number;
  isSingleItemOrderScenario?: boolean;
}

export interface SmartPricingBreakdown {
  priceCents: number;
  merchantDiscountCents: number;
  effectiveRevenueCents: number;
  directCostCents: number;
  lossCostCents: number;
  extraVariableUnitCents: number;
  commissionCents: number;
  paymentFeeCents: number;
  estimatedTaxCents: number;
  otherVariableCents: number;
  fixedOrderCostsCents: number;
  totalVariableCostsCents: number;
  contributionCents: number;
  contributionMarginPercent: number | null;
  contributionMarginBps: number | null;
  markupPercent: number | null;
  afterOptionalFixedAllocationCents: number | null;
}

export interface SmartPricingResult {
  valid: boolean;
  errorCode:
    | null
    | 'incomplete_cost'
    | 'incomplete_profile'
    | 'invalid_denominator'
    | 'invalid_target_margin';
  missingProfileFields: string[];
  isSingleItemOrderScenario: boolean;
  effectiveRateBpsOnGross: number;
  breakEvenPriceCents: number | null;
  suggestedPriceRawCents: number | null;
  suggestedPriceCents: number | null;
  targetMarginBps: number | null;
  currentEvaluation: SmartPricingBreakdown | null;
  suggestedEvaluation: SmartPricingBreakdown | null;
  priceDifferenceCents: number | null;
}

const BPS_SCALE = 10_000n;
const RATE_PRECISION = 100_000_000n; // 10^8 (exact for bps * bps)

function roundDivBigInt(num: bigint, den: bigint): bigint {
  if (den <= 0n) return 0n;
  if (num >= 0n) return (num + den / 2n) / den;
  return -((-num + den / 2n) / den);
}

function ceilDivBigInt(num: bigint, den: bigint): bigint {
  if (den <= 0n) return 0n;
  if (num <= 0n) return 0n;
  return (num + den - 1n) / den;
}

export function applyCommercialRounding(priceCents: number, mode: CommercialRoundingMode): number {
  const safe = Math.max(0, Math.round(priceCents));
  if (mode === 'none' || safe === 0) return safe;
  const targetEnding = mode === 'ending_90' ? 90 : 99;
  const remainder = safe % 100;
  if (remainder === targetEnding) return safe;
  if (remainder < targetEnding) return safe - remainder + targetEnding;
  return safe - remainder + 100 + targetEnding;
}

/**
 * Rateio determinístico de custos fixos/compartilhados em cesta multi-item.
 * A soma dos valores rateados sempre equivale exatamente ao total original.
 */
export function allocateSharedOrderCosts(weightsCents: number[], totalSharedCents: number): number[] {
  const n = weightsCents.length;
  if (n === 0) return [];
  const total = Math.max(0, Math.round(totalSharedCents));
  if (total === 0) return new Array(n).fill(0);

  const safeWeights = weightsCents.map((w) => Math.max(0, Math.round(w)));
  const weightSum = safeWeights.reduce((acc, w) => acc + w, 0);

  const baseWeights = weightSum > 0 ? safeWeights : new Array(n).fill(1);
  const den = BigInt(weightSum > 0 ? weightSum : n);
  const totalBig = BigInt(total);

  const floors: number[] = [];
  const remainders: Array<{ idx: number; rem: bigint }> = [];
  let sumFloors = 0;

  for (let i = 0; i < n; i += 1) {
    const num = totalBig * BigInt(baseWeights[i]!);
    const fl = Number(num / den);
    const rem = num % den;
    floors.push(fl);
    sumFloors += fl;
    remainders.push({ idx: i, rem });
  }

  let left = total - sumFloors;
  remainders.sort((a, b) => {
    if (b.rem !== a.rem) return b.rem > a.rem ? 1 : -1;
    return a.idx - b.idx;
  });

  for (let i = 0; i < remainders.length && left > 0; i += 1) {
    floors[remainders[i]!.idx] = (floors[remainders[i]!.idx] ?? 0) + 1;
    left -= 1;
  }

  return floors;
}

function feeFactorScaled(bps: number, base: PricingFeeBase | PricingTaxBase, discountBps: number): bigint {
  const b = BigInt(bps);
  const d = BigInt(discountBps);
  if (base === 'net_after_merchant_discount') {
    return b * (BPS_SCALE - d);
  }
  return b * BPS_SCALE;
}

function evaluatePriceExact(params: {
  priceCents: number;
  directCostCents: number;
  lossCostCents: number;
  extraVariableUnitCents: number;
  customerDeliveryFeeCents: number;
  fixedOrderCostsCents: number;
  rates: SmartPricingRateSpec;
  optionalFixedAllocationCents: number;
}): SmartPricingBreakdown {
  const P = BigInt(Math.max(0, Math.round(params.priceCents)));
  const D = BigInt(Math.max(0, Math.round(params.customerDeliveryFeeCents)));
  const discBps = BigInt(params.rates.merchantDiscountBps ?? 0);
  const merchantDiscountCents = Number(roundDivBigInt(P * discBps, BPS_SCALE));
  const effRev = P - BigInt(merchantDiscountCents);

  const calcFee = (bps: number | null, base: PricingFeeBase | PricingTaxBase): number => {
    const rate = BigInt(bps ?? 0);
    if (rate === 0n) return 0;
    let baseVal = P;
    if (base === 'net_after_merchant_discount') baseVal = effRev;
    else if (base === 'gross_plus_delivery') baseVal = P + D;
    return Number(roundDivBigInt(baseVal * rate, BPS_SCALE));
  };

  const commissionCents = calcFee(params.rates.commissionBps, params.rates.commissionBase);
  const paymentFeeCents = calcFee(params.rates.paymentFeeBps, params.rates.paymentFeeBase);
  const estimatedTaxCents = calcFee(params.rates.estimatedTaxBps, params.rates.taxBase);
  const otherVariableCents = Number(roundDivBigInt(effRev * BigInt(params.rates.otherVariableBps ?? 0), BPS_SCALE));

  const totalVariableCostsCents =
    params.directCostCents +
    params.lossCostCents +
    params.extraVariableUnitCents +
    commissionCents +
    paymentFeeCents +
    estimatedTaxCents +
    otherVariableCents +
    params.fixedOrderCostsCents;

  const effectiveRevenueCents = Number(effRev);
  const contributionCents = effectiveRevenueCents - totalVariableCostsCents;

  const contributionMarginBps =
    effectiveRevenueCents > 0
      ? Number(roundDivBigInt(BigInt(contributionCents) * BPS_SCALE, BigInt(effectiveRevenueCents)))
      : null;
  const contributionMarginPercent =
    contributionMarginBps !== null ? Number((contributionMarginBps / 100).toFixed(2)) : null;

  const directBase = params.directCostCents + params.lossCostCents + params.extraVariableUnitCents;
  const markupPercent =
    directBase > 0
      ? Number((((params.priceCents - directBase) / directBase) * 100).toFixed(2))
      : null;

  const afterOptionalFixedAllocationCents =
    params.optionalFixedAllocationCents > 0
      ? contributionCents - params.optionalFixedAllocationCents
      : null;

  return {
    priceCents: params.priceCents,
    merchantDiscountCents,
    effectiveRevenueCents,
    directCostCents: params.directCostCents,
    lossCostCents: params.lossCostCents,
    extraVariableUnitCents: params.extraVariableUnitCents,
    commissionCents,
    paymentFeeCents,
    estimatedTaxCents,
    otherVariableCents,
    fixedOrderCostsCents: params.fixedOrderCostsCents,
    totalVariableCostsCents,
    contributionCents,
    contributionMarginPercent,
    contributionMarginBps,
    markupPercent,
    afterOptionalFixedAllocationCents,
  };
}

/**
 * Motor determinístico de precificação inteligente (centavos inteiros + BigInt).
 * - Distingue taxa conhecida igual a zero (0) de taxa não informada (null).
 * - Trata bases de incidência distintas sem somar percentuais incompatíveis.
 * - Arredonda preço sugerido para cima ao centavo (ou ,90/,99) e recalcula margem efetiva.
 */
export function calculateSmartPricing(input: SmartPricingInput): SmartPricingResult {
  const missingProfileFields: string[] = [];
  if (input.rates.commissionBps === null) missingProfileFields.push('commissionBps');
  if (input.rates.paymentFeeBps === null) missingProfileFields.push('paymentFeeBps');
  if (input.rates.estimatedTaxBps === null) missingProfileFields.push('estimatedTaxBps');
  if (input.rates.otherVariableBps === null) missingProfileFields.push('otherVariableBps');
  if (input.rates.merchantDiscountBps === null) missingProfileFields.push('merchantDiscountBps');
  if (input.rates.fixedFeePerOrderCents === null) missingProfileFields.push('fixedFeePerOrderCents');
  if (input.rates.merchantDeliverySubsidyCents === null) missingProfileFields.push('merchantDeliverySubsidyCents');
  if (input.rates.otherFixedPerOrderCents === null) missingProfileFields.push('otherFixedPerOrderCents');

  const targetMarginBps =
    input.targetMarginBpsOverride !== undefined && input.targetMarginBpsOverride !== null
      ? input.targetMarginBpsOverride
      : input.rates.targetContributionMarginBps;

  const isSingleItemOrderScenario = input.isSingleItemOrderScenario ?? true;

  if (input.costCoverage !== 'complete' || input.directCostCents === null) {
    return {
      valid: false,
      errorCode: 'incomplete_cost',
      missingProfileFields,
      isSingleItemOrderScenario,
      effectiveRateBpsOnGross: 0,
      breakEvenPriceCents: null,
      suggestedPriceRawCents: null,
      suggestedPriceCents: null,
      targetMarginBps,
      currentEvaluation: null,
      suggestedEvaluation: null,
      priceDifferenceCents: null,
    };
  }

  if (missingProfileFields.length > 0) {
    return {
      valid: false,
      errorCode: 'incomplete_profile',
      missingProfileFields,
      isSingleItemOrderScenario,
      effectiveRateBpsOnGross: 0,
      breakEvenPriceCents: null,
      suggestedPriceRawCents: null,
      suggestedPriceCents: null,
      targetMarginBps,
      currentEvaluation: null,
      suggestedEvaluation: null,
      priceDifferenceCents: null,
    };
  }

  const directCostCents = Math.max(0, Math.round(input.directCostCents));
  const lossBps = Math.max(0, Math.min(9000, Math.round(input.estimatedLossBps ?? 0)));
  // Nota: estimatedLossBps representa acréscimo estimado sobre o custo direto (não equivale à perda percentual de rendimento).
  const lossCostCents = Number(roundDivBigInt(BigInt(directCostCents) * BigInt(lossBps), BPS_SCALE));
  const extraVariableUnitCents = Math.max(0, Math.round(input.extraVariableUnitCents ?? 0));
  const customerDeliveryFeeCents = Math.max(0, Math.round(input.customerDeliveryFeeCents ?? 0));
  const optionalFixedAllocationCents = Math.max(0, Math.round(input.optionalFixedAllocationCents ?? 0));

  const fixedOrderCostsCents =
    (input.rates.fixedFeePerOrderCents ?? 0) +
    (input.rates.merchantDeliverySubsidyCents ?? 0) +
    (input.rates.otherFixedPerOrderCents ?? 0);

  const discountBps = input.rates.merchantDiscountBps ?? 0;
  const commScaled = feeFactorScaled(input.rates.commissionBps ?? 0, input.rates.commissionBase, discountBps);
  const payScaled = feeFactorScaled(input.rates.paymentFeeBps ?? 0, input.rates.paymentFeeBase, discountBps);
  const taxScaled = feeFactorScaled(input.rates.estimatedTaxBps ?? 0, input.rates.taxBase, discountBps);
  const otherScaled = feeFactorScaled(input.rates.otherVariableBps ?? 0, 'net_after_merchant_discount', discountBps);
  const discScaled = BigInt(discountBps) * BPS_SCALE;

  const totalRateScaled = discScaled + commScaled + payScaled + taxScaled + otherScaled;
  const breakEvenDenScaled = RATE_PRECISION - totalRateScaled;
  const effectiveRateBpsOnGross = Number(roundDivBigInt(totalRateScaled, BPS_SCALE));

  // Custos de taxa sobre entrega paga pelo cliente (quando base é gross_plus_delivery)
  let deliveryFeeTaxOnCustomerCents = 0;
  if (customerDeliveryFeeCents > 0) {
    if (input.rates.commissionBase === 'gross_plus_delivery') {
      deliveryFeeTaxOnCustomerCents += Number(
        roundDivBigInt(BigInt(customerDeliveryFeeCents) * BigInt(input.rates.commissionBps ?? 0), BPS_SCALE),
      );
    }
    if (input.rates.paymentFeeBase === 'gross_plus_delivery') {
      deliveryFeeTaxOnCustomerCents += Number(
        roundDivBigInt(BigInt(customerDeliveryFeeCents) * BigInt(input.rates.paymentFeeBps ?? 0), BPS_SCALE),
      );
    }
  }

  const fixedAndDirectNumerator = BigInt(
    directCostCents + lossCostCents + extraVariableUnitCents + fixedOrderCostsCents + deliveryFeeTaxOnCustomerCents,
  );

  if (breakEvenDenScaled <= 0n) {
    return {
      valid: false,
      errorCode: 'invalid_denominator',
      missingProfileFields: [],
      isSingleItemOrderScenario,
      effectiveRateBpsOnGross,
      breakEvenPriceCents: null,
      suggestedPriceRawCents: null,
      suggestedPriceCents: null,
      targetMarginBps,
      currentEvaluation:
        input.currentPriceCents !== null
          ? evaluatePriceExact({
              priceCents: input.currentPriceCents,
              directCostCents,
              lossCostCents,
              extraVariableUnitCents,
              customerDeliveryFeeCents,
              fixedOrderCostsCents,
              rates: input.rates,
              optionalFixedAllocationCents,
            })
          : null,
      suggestedEvaluation: null,
      priceDifferenceCents: null,
    };
  }

  const MAX_SAFE_PRICE_CENTS = 100_000_000;
  const rawBreakEvenBig = ceilDivBigInt(fixedAndDirectNumerator * RATE_PRECISION, breakEvenDenScaled);
  if (rawBreakEvenBig > BigInt(MAX_SAFE_PRICE_CENTS)) {
    return {
      valid: false,
      errorCode: 'invalid_denominator',
      missingProfileFields: [],
      isSingleItemOrderScenario,
      effectiveRateBpsOnGross,
      breakEvenPriceCents: null,
      suggestedPriceRawCents: null,
      suggestedPriceCents: null,
      targetMarginBps,
      currentEvaluation:
        input.currentPriceCents !== null
          ? evaluatePriceExact({
              priceCents: input.currentPriceCents,
              directCostCents,
              lossCostCents,
              extraVariableUnitCents,
              customerDeliveryFeeCents,
              fixedOrderCostsCents,
              rates: input.rates,
              optionalFixedAllocationCents,
            })
          : null,
      suggestedEvaluation: null,
      priceDifferenceCents: null,
    };
  }

  let breakEvenPriceCents = Number(rawBreakEvenBig);
  let breakEvenFound = false;
  // Avaliação monetária exata após arredondamento independente das taxas: garante contribuição >= 0
  for (let step = 0; step < 1000; step += 1) {
    if (breakEvenPriceCents > MAX_SAFE_PRICE_CENTS) break;
    const evalBe = evaluatePriceExact({
      priceCents: breakEvenPriceCents,
      directCostCents,
      lossCostCents,
      extraVariableUnitCents,
      customerDeliveryFeeCents,
      fixedOrderCostsCents,
      rates: input.rates,
      optionalFixedAllocationCents,
    });
    if (evalBe.contributionCents >= 0) {
      breakEvenFound = true;
      break;
    }
    breakEvenPriceCents += 1;
  }

  if (!breakEvenFound || breakEvenPriceCents > MAX_SAFE_PRICE_CENTS) {
    return {
      valid: false,
      errorCode: 'invalid_denominator',
      missingProfileFields: [],
      isSingleItemOrderScenario,
      effectiveRateBpsOnGross,
      breakEvenPriceCents: null,
      suggestedPriceRawCents: null,
      suggestedPriceCents: null,
      targetMarginBps,
      currentEvaluation: null,
      suggestedEvaluation: null,
      priceDifferenceCents: null,
    };
  }

  const currentEvaluation =
    input.currentPriceCents !== null
      ? evaluatePriceExact({
          priceCents: input.currentPriceCents,
          directCostCents,
          lossCostCents,
          extraVariableUnitCents,
          customerDeliveryFeeCents,
          fixedOrderCostsCents,
          rates: input.rates,
          optionalFixedAllocationCents,
        })
      : null;

  if (targetMarginBps === null) {
    return {
      valid: true,
      errorCode: null,
      missingProfileFields: [],
      isSingleItemOrderScenario,
      effectiveRateBpsOnGross,
      breakEvenPriceCents,
      suggestedPriceRawCents: null,
      suggestedPriceCents: null,
      targetMarginBps: null,
      currentEvaluation,
      suggestedEvaluation: null,
      priceDifferenceCents: null,
    };
  }

  const targetScaled = BigInt(targetMarginBps) * (BPS_SCALE - BigInt(discountBps));
  const suggestedDenScaled = breakEvenDenScaled - targetScaled;
  if (suggestedDenScaled <= 0n) {
    return {
      valid: false,
      errorCode: 'invalid_target_margin',
      missingProfileFields: [],
      isSingleItemOrderScenario,
      effectiveRateBpsOnGross,
      breakEvenPriceCents,
      suggestedPriceRawCents: null,
      suggestedPriceCents: null,
      targetMarginBps,
      currentEvaluation,
      suggestedEvaluation: null,
      priceDifferenceCents: null,
    };
  }

  const rawSuggestedBig = ceilDivBigInt(fixedAndDirectNumerator * RATE_PRECISION, suggestedDenScaled);
  if (rawSuggestedBig > BigInt(MAX_SAFE_PRICE_CENTS)) {
    return {
      valid: false,
      errorCode: 'invalid_target_margin',
      missingProfileFields: [],
      isSingleItemOrderScenario,
      effectiveRateBpsOnGross,
      breakEvenPriceCents,
      suggestedPriceRawCents: null,
      suggestedPriceCents: null,
      targetMarginBps,
      currentEvaluation,
      suggestedEvaluation: null,
      priceDifferenceCents: null,
    };
  }

  const meetsExactTargetMargin = (evalObj: SmartPricingBreakdown, targetBps: number): boolean => {
    if (evalObj.contributionCents < 0) return false;
    if (targetBps === 0) return evalObj.effectiveRevenueCents >= 0;
    if (evalObj.effectiveRevenueCents <= 0) return false;
    return BigInt(evalObj.contributionCents) * BPS_SCALE >= BigInt(targetBps) * BigInt(evalObj.effectiveRevenueCents);
  };

  let suggestedPriceRawCents = Number(rawSuggestedBig);
  let rawFound = false;
  for (let step = 0; step < 1000; step += 1) {
    if (suggestedPriceRawCents > MAX_SAFE_PRICE_CENTS) break;
    const evalRaw = evaluatePriceExact({
      priceCents: suggestedPriceRawCents,
      directCostCents,
      lossCostCents,
      extraVariableUnitCents,
      customerDeliveryFeeCents,
      fixedOrderCostsCents,
      rates: input.rates,
      optionalFixedAllocationCents,
    });
    if (meetsExactTargetMargin(evalRaw, targetMarginBps)) {
      rawFound = true;
      break;
    }
    suggestedPriceRawCents += 1;
  }

  if (!rawFound || suggestedPriceRawCents > MAX_SAFE_PRICE_CENTS) {
    return {
      valid: false,
      errorCode: 'invalid_target_margin',
      missingProfileFields: [],
      isSingleItemOrderScenario,
      effectiveRateBpsOnGross,
      breakEvenPriceCents,
      suggestedPriceRawCents: null,
      suggestedPriceCents: null,
      targetMarginBps,
      currentEvaluation,
      suggestedEvaluation: null,
      priceDifferenceCents: null,
    };
  }

  const roundingMode = input.roundingMode ?? 'none';
  let suggestedPriceCents = applyCommercialRounding(suggestedPriceRawCents, roundingMode);
  let suggestedEvaluation: SmartPricingBreakdown | null = null;
  let roundedFound = false;

  // Garante que o arredondamento comercial não ultrapasse o teto nem derrube a margem exata abaixo da meta
  for (let step = 0; step < 100; step += 1) {
    if (suggestedPriceCents > MAX_SAFE_PRICE_CENTS) break;
    const evalCand = evaluatePriceExact({
      priceCents: suggestedPriceCents,
      directCostCents,
      lossCostCents,
      extraVariableUnitCents,
      customerDeliveryFeeCents,
      fixedOrderCostsCents,
      rates: input.rates,
      optionalFixedAllocationCents,
    });
    if (
      evalCand.priceCents === suggestedPriceCents &&
      meetsExactTargetMargin(evalCand, targetMarginBps)
    ) {
      suggestedEvaluation = evalCand;
      roundedFound = true;
      break;
    }
    suggestedPriceCents += roundingMode === 'none' ? 1 : 100;
  }

  if (!roundedFound || !suggestedEvaluation || suggestedPriceCents > MAX_SAFE_PRICE_CENTS) {
    return {
      valid: false,
      errorCode: 'invalid_target_margin',
      missingProfileFields: [],
      isSingleItemOrderScenario,
      effectiveRateBpsOnGross,
      breakEvenPriceCents,
      suggestedPriceRawCents: null,
      suggestedPriceCents: null,
      targetMarginBps,
      currentEvaluation,
      suggestedEvaluation: null,
      priceDifferenceCents: null,
    };
  }

  const priceDifferenceCents =
    input.currentPriceCents !== null ? suggestedPriceCents - input.currentPriceCents : null;

  return {
    valid: true,
    errorCode: null,
    missingProfileFields: [],
    isSingleItemOrderScenario,
    effectiveRateBpsOnGross,
    breakEvenPriceCents,
    suggestedPriceRawCents,
    suggestedPriceCents,
    targetMarginBps,
    currentEvaluation,
    suggestedEvaluation,
    priceDifferenceCents,
  };
}


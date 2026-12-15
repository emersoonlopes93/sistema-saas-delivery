import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allocateSharedOrderCosts,
  applyCommercialRounding,
  calculateSmartPricing,
  PricingChannelProfileInputSchema,
  type SmartPricingRateSpec,
} from './pricing.js';

const BASE_RATES: SmartPricingRateSpec = {
  commissionBps: 1200, // 12%
  commissionBase: 'gross_price',
  paymentFeeBps: 300, // 3%
  paymentFeeBase: 'gross_price',
  estimatedTaxBps: 500, // 5%
  taxBase: 'gross_price',
  otherVariableBps: 0,
  merchantDiscountBps: 0,
  fixedFeePerOrderCents: 0,
  merchantDeliverySubsidyCents: 0,
  otherFixedPerOrderCents: 0,
  targetContributionMarginBps: 3000, // 30%
};

test('calculateSmartPricing: fórmula de equilíbrio, preço sugerido, margem vs markup e arredondamento comercial', () => {
  // Custo R$ 10,00 (1000 cents), taxas 20%, margem 30% => denom 50% => sugerido R$ 20,00 (2000 cents), equilíbrio 1000/0.8 = 1250
  const res = calculateSmartPricing({
    directCostCents: 1000,
    costCoverage: 'complete',
    currentPriceCents: 2000,
    rates: BASE_RATES,
    roundingMode: 'none',
  });
  assert.equal(res.valid, true);
  // Em 1250, 3% (37.5->38) + 5% (62.5->63) + 12% (150) = 251 -> contribuição -1; equilíbrio real é 1251
  assert.equal(res.breakEvenPriceCents, 1251);
  assert.equal(res.suggestedPriceRawCents, 2000);
  assert.equal(res.suggestedPriceCents, 2000);
  assert.equal(res.suggestedEvaluation?.contributionCents, 600);
  assert.equal(res.suggestedEvaluation?.contributionMarginPercent, 30);
  assert.equal(res.suggestedEvaluation?.markupPercent, 100); // Distingue markup (100%) de margem (30%)

  // Arredondamento comercial ,90 sempre para cima com recálculo da margem efetiva
  const rounded90 = calculateSmartPricing({
    directCostCents: 1000,
    costCoverage: 'complete',
    currentPriceCents: 1800,
    rates: BASE_RATES,
    roundingMode: 'ending_90',
  });
  assert.equal(rounded90.suggestedPriceCents, 2090);
  assert.ok((rounded90.suggestedEvaluation?.contributionMarginPercent ?? 0) > 30);
  assert.equal(applyCommercialRounding(2091, 'ending_90'), 2190);
  assert.equal(applyCommercialRounding(2090, 'ending_99'), 2099);
});

test('calculateSmartPricing: bases de incidência distintas (gross_plus_delivery vs net_after_merchant_discount)', () => {
  const res = calculateSmartPricing({
    directCostCents: 1000,
    costCoverage: 'complete',
    customerDeliveryFeeCents: 800, // taxa entrega paga pelo cliente
    currentPriceCents: 3000,
    rates: {
      commissionBps: 1500, // 15% sobre bruto + entrega
      commissionBase: 'gross_plus_delivery',
      paymentFeeBps: 400, // 4% sobre líquido após desconto lojista
      paymentFeeBase: 'net_after_merchant_discount',
      estimatedTaxBps: 600, // 6% sobre líquido após desconto lojista
      taxBase: 'net_after_merchant_discount',
      otherVariableBps: 0,
      merchantDiscountBps: 1000, // 10% desconto financiado pelo lojista
      fixedFeePerOrderCents: 100,
      merchantDeliverySubsidyCents: 200,
      otherFixedPerOrderCents: 0,
      targetContributionMarginBps: 2500,
    },
  });
  assert.equal(res.valid, true);
  // No preço R$ 30,00: desconto 300 -> receita efetiva 2700; comissão = 15% de (3000+800) = 570; pgto = 4% de 2700 = 108; imposto = 6% de 2700 = 162; fixos = 300
  assert.equal(res.currentEvaluation?.merchantDiscountCents, 300);
  assert.equal(res.currentEvaluation?.effectiveRevenueCents, 2700);
  assert.equal(res.currentEvaluation?.commissionCents, 570);
  assert.equal(res.currentEvaluation?.paymentFeeCents, 108);
  assert.equal(res.currentEvaluation?.estimatedTaxCents, 162);
  assert.equal(res.currentEvaluation?.fixedOrderCostsCents, 300);
  assert.equal(res.currentEvaluation?.contributionCents, 2700 - (1000 + 570 + 108 + 162 + 300));
});

test('calculateSmartPricing: rejeita custo incompleto, perfil incompleto, denominador <= 0 e distingue zero conhecido', () => {
  // Custo desconhecido/parcial nunca tratado como zero
  const unknownCost = calculateSmartPricing({
    directCostCents: null,
    costCoverage: 'unavailable',
    currentPriceCents: 2000,
    rates: BASE_RATES,
  });
  assert.equal(unknownCost.valid, false);
  assert.equal(unknownCost.errorCode, 'incomplete_cost');

  // Custo zero explicitamente conhecido funciona
  const zeroCost = calculateSmartPricing({
    directCostCents: 0,
    costCoverage: 'complete',
    currentPriceCents: 1000,
    rates: { ...BASE_RATES, fixedFeePerOrderCents: 100 },
  });
  assert.equal(zeroCost.valid, true);
  assert.equal(zeroCost.breakEvenPriceCents, 125);
  assert.equal(zeroCost.currentEvaluation?.markupPercent, null);

  // Taxa nula = perfil incompleto (distinto de zero conhecido)
  const missingProfile = calculateSmartPricing({
    directCostCents: 1000,
    costCoverage: 'complete',
    currentPriceCents: 2000,
    rates: { ...BASE_RATES, commissionBps: null },
  });
  assert.equal(missingProfile.valid, false);
  assert.equal(missingProfile.errorCode, 'incomplete_profile');
  assert.deepEqual(missingProfile.missingProfileFields, ['commissionBps']);

  // Denominador <= 0 rejeitado
  const invalidDen = calculateSmartPricing({
    directCostCents: 1000,
    costCoverage: 'complete',
    currentPriceCents: 2000,
    rates: { ...BASE_RATES, commissionBps: 7500, paymentFeeBps: 2500 },
  });
  assert.equal(invalidDen.valid, false);
  assert.equal(invalidDen.errorCode, 'invalid_denominator');

  // Margem desejada incompatível com taxas rejeitada
  const invalidTarget = calculateSmartPricing({
    directCostCents: 1000,
    costCoverage: 'complete',
    currentPriceCents: 2000,
    rates: { ...BASE_RATES, targetContributionMarginBps: 8500 },
  });
  assert.equal(invalidTarget.valid, false);
  assert.equal(invalidTarget.errorCode, 'invalid_target_margin');
});

test('allocateSharedOrderCosts: soma exata sem perda de centavos e fallback em subtotal zero', () => {
  const alloc1 = allocateSharedOrderCosts([1000, 1000, 1000], 100);
  assert.deepEqual(alloc1, [34, 33, 33]);
  assert.equal(alloc1.reduce((a, b) => a + b, 0), 100);

  const alloc2 = allocateSharedOrderCosts([0, 0], 55);
  assert.deepEqual(alloc2, [28, 27]);
  assert.equal(alloc2.reduce((a, b) => a + b, 0), 55);

  const parsed = PricingChannelProfileInputSchema.safeParse({
    channel: 'ifood',
    name: 'iFood Entrega Parceira',
    commissionBps: 2300,
    paymentFeeBps: 320,
    estimatedTaxBps: 600,
    fixedFeePerOrderCents: 0,
    targetContributionMarginBps: 2500,
  });
  assert.equal(parsed.success, true);
});

test('calculateSmartPricing: cenário P1.5 de arredondamento independente (1004 cents + 2x 1000 bps -> equilíbrio 1256, nunca 1255 com -1)', () => {
  const res = calculateSmartPricing({
    directCostCents: 1004,
    costCoverage: 'complete',
    currentPriceCents: 1255,
    rates: {
      commissionBps: 1000,
      commissionBase: 'gross_price',
      paymentFeeBps: 1000,
      paymentFeeBase: 'gross_price',
      estimatedTaxBps: 0,
      taxBase: 'gross_price',
      otherVariableBps: 0,
      merchantDiscountBps: 0,
      fixedFeePerOrderCents: 0,
      merchantDeliverySubsidyCents: 0,
      otherFixedPerOrderCents: 0,
      targetContributionMarginBps: 0,
    },
  });
  assert.equal(res.valid, true);
  // 1255 teria taxas 126+126 = 252 => contribuição -1 (rejeitado como equilíbrio)
  assert.equal(res.currentEvaluation?.contributionCents, -1);
  // 1256 tem taxas 126+126 = 252 => contribuição 1256 - 252 - 1004 = 0 >= 0
  assert.equal(res.breakEvenPriceCents, 1256);
  assert.ok((res.suggestedEvaluation?.contributionCents ?? -1) >= 0);
});

test('calculateSmartPricing enforces monetary post-conditions: rejects max-price cap & commercial rounding overflow', () => {
  // Denominador minúsculo que ultrapassa MAX_SAFE_PRICE_CENTS (100_000_000) no preço sugerido
  const overflowCap = calculateSmartPricing({
    directCostCents: 1_000_000,
    costCoverage: 'complete',
    currentPriceCents: 20_000_000,
    rates: {
      commissionBps: 5000,
      commissionBase: 'gross_price',
      paymentFeeBps: 4500,
      paymentFeeBase: 'gross_price',
      estimatedTaxBps: 0,
      taxBase: 'gross_price',
      otherVariableBps: 0,
      merchantDiscountBps: 0,
      fixedFeePerOrderCents: 0,
      merchantDeliverySubsidyCents: 0,
      otherFixedPerOrderCents: 0,
      targetContributionMarginBps: 450,
    },
  });
  assert.equal(overflowCap.valid, false);
  assert.equal(overflowCap.errorCode, 'invalid_target_margin');
  assert.equal(overflowCap.suggestedPriceCents, null);

  // Arredondamento comercial (,90) que ultrapassa MAX_SAFE_PRICE_CENTS
  const roundingOverflow = calculateSmartPricing({
    directCostCents: 99_999_995,
    costCoverage: 'complete',
    currentPriceCents: 99_999_995,
    roundingMode: 'ending_90',
    rates: {
      commissionBps: 0,
      commissionBase: 'gross_price',
      paymentFeeBps: 0,
      paymentFeeBase: 'gross_price',
      estimatedTaxBps: 0,
      taxBase: 'gross_price',
      otherVariableBps: 0,
      merchantDiscountBps: 0,
      fixedFeePerOrderCents: 0,
      merchantDeliverySubsidyCents: 0,
      otherFixedPerOrderCents: 0,
      targetContributionMarginBps: 0,
    },
  });
  assert.equal(roundingOverflow.valid, false);
  assert.equal(roundingOverflow.errorCode, 'invalid_target_margin');
});

test('calculateSmartPricing central/worker parity regression: 2000 price, 1000 cost, 200 packaging, 1000 bps fee, 3500 bps target', () => {
  const res = calculateSmartPricing({
    directCostCents: 1000,
    costCoverage: 'complete',
    extraVariableUnitCents: 200,
    currentPriceCents: 2000,
    rates: {
      commissionBps: 1000,
      commissionBase: 'gross_price',
      paymentFeeBps: 0,
      paymentFeeBase: 'gross_price',
      estimatedTaxBps: 0,
      taxBase: 'gross_price',
      otherVariableBps: 0,
      merchantDiscountBps: 0,
      fixedFeePerOrderCents: 0,
      merchantDeliverySubsidyCents: 0,
      otherFixedPerOrderCents: 0,
      targetContributionMarginBps: 3500,
    },
  });
  assert.equal(res.valid, true);
  assert.equal(res.currentEvaluation?.contributionCents, 600);
  assert.equal(res.currentEvaluation?.contributionMarginBps, 3000);
  assert.equal(res.currentEvaluation?.contributionMarginPercent, 30);
  assert.ok((res.suggestedEvaluation?.contributionMarginBps ?? 0) >= 3500);
  assert.equal(res.suggestedEvaluation?.priceCents, res.suggestedPriceCents);
});

test('calculateSmartPricing rejects null optional-zero profile fields (incomplete_profile) and accepts explicit zeros', () => {
  const incomplete = calculateSmartPricing({
    directCostCents: 1000,
    costCoverage: 'complete',
    currentPriceCents: 2000,
    rates: {
      commissionBps: 0,
      commissionBase: 'gross_price',
      paymentFeeBps: 0,
      paymentFeeBase: 'gross_price',
      estimatedTaxBps: 0,
      taxBase: 'gross_price',
      otherVariableBps: null,
      merchantDiscountBps: null,
      fixedFeePerOrderCents: 0,
      merchantDeliverySubsidyCents: null,
      otherFixedPerOrderCents: null,
      targetContributionMarginBps: 3000,
    },
  });
  assert.equal(incomplete.valid, false);
  assert.equal(incomplete.errorCode, 'incomplete_profile');
  assert.deepEqual(incomplete.missingProfileFields, [
    'otherVariableBps',
    'merchantDiscountBps',
    'merchantDeliverySubsidyCents',
    'otherFixedPerOrderCents',
  ]);
});


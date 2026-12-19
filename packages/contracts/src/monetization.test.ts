import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateMonthlyInvoice,
  computeDetailedEligibleRevenue,
  computeEligibleRevenue,
  eligibleRevenueRuleV2Schema,
  getCompetenceBoundsUtc,
  planVersionSchema,
  resolvePlanChange,
  resolveSubscriptionAccess,
  selectRevenueTier,
  summarizePlatformRevenue,
  toCompetence,
  type DetailedRevenueOrderRow,
  type EligibleRevenueRule,
  type PlanVersion,
  type RevenueOrderRow,
} from './monetization.js';
import { reviewSaasInvoiceSchema } from './saas-admin.js';

// FIXTURES SINTÉTICAS: valores NÃO representam preços, faixas ou limites comerciais reais.
const effectiveFrom = '2026-01-01T00:00:00-03:00';
const syntheticHybrid: PlanVersion = planVersionSchema.parse({
  planCode: 'synthetic_hybrid', version: 3, model: 'revenue_tier_hybrid', effectiveFrom,
  tiers: [
    { fromCents: 0, upToCents: 1_000, monthlyFeeCents: 111 },
    { fromCents: 1_000, upToCents: 5_000, monthlyFeeCents: 222 },
    { fromCents: 5_000, upToCents: null, monthlyFeeCents: 333 },
  ],
  addOns: [{ code: 'addon_x', name: 'Add-on X', monthlyFeeCents: 44 }],
});
const rule: EligibleRevenueRule = {
  includedOrigins: ['storefront', 'pos'], includedStatuses: ['delivered'], subtractRefunds: true,
};

test('MVP-13A plan versions: free, fixed and tiered models validate contiguity', () => {
  assert.equal(planVersionSchema.safeParse({ planCode: 'f', version: 1, model: 'free', effectiveFrom }).success, true);
  assert.equal(planVersionSchema.safeParse({ planCode: 'f', version: 1, model: 'free', effectiveFrom, tiers: [{ fromCents: 0, upToCents: null, monthlyFeeCents: 1 }] }).success, false);
  assert.equal(planVersionSchema.safeParse({ planCode: 'x', version: 1, model: 'fixed', effectiveFrom, tiers: [{ fromCents: 0, upToCents: null, monthlyFeeCents: 9 }] }).success, true);
  const gap = { planCode: 'g', version: 1, model: 'revenue_tier_hybrid', effectiveFrom, tiers: [
    { fromCents: 0, upToCents: 10, monthlyFeeCents: 1 }, { fromCents: 11, upToCents: null, monthlyFeeCents: 2 }] };
  assert.equal(planVersionSchema.safeParse(gap).success, false);
  const noStart = { ...gap, tiers: [{ fromCents: 5, upToCents: null, monthlyFeeCents: 1 }] };
  assert.equal(planVersionSchema.safeParse(noStart).success, false);
  const capped = { ...gap, tiers: [{ fromCents: 0, upToCents: 10, monthlyFeeCents: 1 }] };
  assert.equal(planVersionSchema.safeParse(capped).success, false);
  assert.deepEqual(planVersionSchema.parse({ planCode: 'l', version: 1, model: 'free', effectiveFrom, limits: { stores: 1, products: null } }).limits, { stores: 1, products: null });
});

test('MVP-13A tiers: half-open boundaries select the correct tier', () => {
  assert.equal(selectRevenueTier(syntheticHybrid.tiers, 0).monthlyFeeCents, 111);
  assert.equal(selectRevenueTier(syntheticHybrid.tiers, 999).monthlyFeeCents, 111);
  assert.equal(selectRevenueTier(syntheticHybrid.tiers, 1_000).monthlyFeeCents, 222);
  assert.equal(selectRevenueTier(syntheticHybrid.tiers, 99_999_999).monthlyFeeCents, 333);
  assert.throws(() => selectRevenueTier(syntheticHybrid.tiers, -1), RangeError);
  assert.throws(() => selectRevenueTier(syntheticHybrid.tiers, 1.5), RangeError);
});

test('MVP-13A eligible revenue: consolidates multiple stores per tenant in integer cents', () => {
  const rows: RevenueOrderRow[] = [
    { storeId: 'a', origin: 'storefront', totalCents: 1000, refundedCents: 0, status: 'delivered' },
    { storeId: 'a', origin: 'pos', totalCents: 500, refundedCents: 200, status: 'delivered' },
    { storeId: 'b', origin: 'storefront', totalCents: 700, refundedCents: 0, status: 'delivered' },
    { storeId: 'b', origin: 'marketplace', totalCents: 900, refundedCents: 0, status: 'delivered' },
    { storeId: 'b', origin: 'storefront', totalCents: 400, refundedCents: 0, status: 'canceled' },
  ];
  const result = computeEligibleRevenue(rows, rule);
  assert.equal(result.eligibleCents, 1000 + 300 + 700);
  assert.deepEqual(result.byStore, { a: 1300, b: 700 });
  assert.equal(result.excludedCents, 200 + 900 + 400);
  assert.throws(() => computeEligibleRevenue([{ ...rows[0]!, totalCents: 1.5 }], rule), RangeError);
});

test('MVP-13A competence: monthly boundary uses commercial timezone', () => {
  assert.equal(toCompetence('2026-12-01T02:30:00Z'), '2026-11');
  assert.equal(toCompetence('2026-12-01T03:00:00Z'), '2026-12');
  assert.equal(toCompetence('2026-03-31T23:59:59-03:00'), '2026-03');
  assert.throws(() => toCompetence('not-a-date'), RangeError);
});

test('MVP-13A invoice: versioned memo; platform revenue excludes restaurant revenue', () => {
  const invoice = calculateMonthlyInvoice({
    tenantId: 'tenant-1', competence: '2026-11', plan: syntheticHybrid, eligibleRevenueCents: 1_500, activeAddOnCodes: ['addon_x', 'addon_x'],
  });
  assert.deepEqual(invoice.lines.map((l) => [l.kind, l.amountCents]), [['subscription_fee', 222], ['addon_fee', 44]]);
  assert.equal(invoice.subtotalCents, 266);
  assert.equal(invoice.memo.planVersion, 3);
  assert.equal(invoice.memo.eligibleRevenueCents, 1_500);
  assert.equal(invoice.memo.selectedTier?.monthlyFeeCents, 222);
  const totals = summarizePlatformRevenue([...invoice.lines, { kind: 'pix_commission', code: 'pix', amountCents: 20 }]);
  assert.deepEqual(totals, { subscription_fee: 222, addon_fee: 44, pix_commission: 20 });
  assert.equal(Object.values(totals).reduce((a, b) => a + b, 0), 286);

  const free = planVersionSchema.parse({ planCode: 'free', version: 1, model: 'free', effectiveFrom });
  assert.equal(calculateMonthlyInvoice({ tenantId: 't', competence: '2026-11', plan: free, eligibleRevenueCents: 10_000_000 }).subtotalCents, 0);
  assert.throws(() => calculateMonthlyInvoice({ tenantId: 't', competence: '2026-13', plan: free, eligibleRevenueCents: 0 }), RangeError);
  assert.throws(() => calculateMonthlyInvoice({ tenantId: 't', competence: '2026-11', plan: syntheticHybrid, eligibleRevenueCents: 0, activeAddOnCodes: ['unknown'] }), RangeError);
});

test('MVP-13A lifecycle: trial, grace, suspension and plan changes', () => {
  const now = new Date('2026-11-19T12:00:00Z');
  const before = new Date('2026-11-20T00:00:00Z');
  const after = new Date('2026-11-18T00:00:00Z');
  assert.equal(resolveSubscriptionAccess({ status: 'active', now }), 'full');
  assert.equal(resolveSubscriptionAccess({ status: 'trialing', now, trialEndsAt: before }), 'full');
  assert.equal(resolveSubscriptionAccess({ status: 'trialing', now, trialEndsAt: after }), 'restricted');
  assert.equal(resolveSubscriptionAccess({ status: 'past_due', now, graceEndsAt: before }), 'grace');
  assert.equal(resolveSubscriptionAccess({ status: 'past_due', now, graceEndsAt: after }), 'restricted');
  assert.equal(resolveSubscriptionAccess({ status: 'past_due', now }), 'restricted');
  assert.equal(resolveSubscriptionAccess({ status: 'suspended', now }), 'restricted');
  assert.equal(resolveSubscriptionAccess({ status: 'canceled', now }), 'blocked');

  const periodEnd = new Date('2026-11-30T00:00:00Z');
  assert.deepEqual(resolvePlanChange({ currentMonthlyFeeCents: 100, nextMonthlyFeeCents: 200, periodEnd, now }).effectiveAt, now);
  const down = resolvePlanChange({ currentMonthlyFeeCents: 200, nextMonthlyFeeCents: 100, periodEnd, now });
  assert.deepEqual([down.direction, down.effectiveAt, down.prorationDefined], ['downgrade', periodEnd, false]);
});


test('MVP-15 hybrid composed plan: base fee + revenue tier + usage overage + add-on + pix commission', () => {
  const composed = planVersionSchema.parse({
    planCode: 'synthetic_composed',
    version: 2,
    model: 'hybrid_composed',
    effectiveFrom,
    baseFeeCents: 1000,
    tiers: [
      { fromCents: 0, upToCents: 50_000, monthlyFeeCents: 500 },
      { fromCents: 50_000, upToCents: null, monthlyFeeCents: 1500 },
    ],
    usageRules: [
      { metric: 'orders', includedQuantity: 100, unitOverageCents: 25 },
      { metric: 'stores', includedQuantity: 1, unitOverageCents: 2000 },
    ],
    addOns: [{ code: 'kds_pro', name: 'KDS Pro', monthlyFeeCents: 900, moduleKey: 'kds' }],
    moduleKeys: ['core_saas', 'catalog', 'orders'],
  });

  const inv = calculateMonthlyInvoice({
    tenantId: 'tenant-1',
    competence: '2026-11',
    plan: composed,
    eligibleRevenueCents: 50_000,
    activeAddOnCodes: ['kds_pro'],
    usageMetrics: { orders: 120, stores: 2 },
    pixCommissionCents: 400,
  });

  assert.deepEqual(
    inv.lines.map((l) => [l.lineCategory, l.amountCents]),
    [
      ['base_fee', 1000],
      ['tier_fee', 1500],
      ['usage_overage', 500], // (120 - 100) * 25
      ['usage_overage', 2000], // (2 - 1) * 2000
      ['addon_fee', 900],
      ['pix_commission', 400],
    ],
  );
  assert.equal(inv.subtotalCents, 6300);
});

test('MVP-15 detailed eligible revenue: deduplicates orders, handles fees/discounts/refunds and competence bounds', () => {
  const rows: DetailedRevenueOrderRow[] = [
    {
      orderId: 'o-1',
      storeId: 's-1',
      origin: 'storefront',
      status: 'delivered',
      subtotalCents: 5000,
      deliveryFeeCents: 700,
      discountCents: 500,
      paymentFeeCents: 100,
      totalCents: 5200,
      refundedCents: 200,
    },
    // Duplicate of o-1 must not be counted twice
    {
      orderId: 'o-1',
      storeId: 's-1',
      origin: 'storefront',
      status: 'delivered',
      subtotalCents: 5000,
      deliveryFeeCents: 700,
      discountCents: 500,
      paymentFeeCents: 100,
      totalCents: 5200,
      refundedCents: 200,
    },
    {
      orderId: 'o-2',
      storeId: 's-2',
      origin: '99food',
      status: 'delivered',
      subtotalCents: 4000,
      deliveryFeeCents: 0,
      discountCents: 0,
      totalCents: 4000,
      refundedCents: 0,
    },
    {
      orderId: 'o-3',
      storeId: 's-1',
      origin: 'pos',
      status: 'canceled',
      subtotalCents: 3000,
      deliveryFeeCents: 0,
      discountCents: 0,
      totalCents: 3000,
      refundedCents: 0,
    },
  ];

  const net = computeDetailedEligibleRevenue(rows, {
    includedOrigins: ['storefront', 'pos', 'marketplace'],
    includedStatuses: ['delivered'],
    includeDeliveryFee: false,
    subtractDiscounts: true,
    deductPaymentFees: true,
    subtractRefunds: true,
    calculationMode: 'net_eligible',
    timezone: 'America/Sao_Paulo',
  });

  // o-1: 5000 - 500 (discount) - 100 (fee) - 200 (refund) = 4200
  // o-2: 4000 (99food matched via 'marketplace')
  assert.equal(net.eligibleCents, 8200);
  assert.equal(net.deduplicatedCount, 1);
  assert.equal(net.includedOrderCount, 2);
  assert.equal(net.excludedOrderCount, 2);
  assert.deepEqual(net.byStore, { 's-1': 4200, 's-2': 4000 });
  assert.deepEqual(net.byOrigin, { storefront: 4200, '99food': 4000 });

  const bounds = getCompetenceBoundsUtc('2026-11', 'America/Sao_Paulo');
  assert.equal(bounds.startUtc.toISOString(), '2026-11-01T03:00:00.000Z');
  assert.equal(bounds.endExclusiveUtc.toISOString(), '2026-12-01T03:00:00.000Z');

  // Timezone divergence & competenceEvent contractual recording
  const manausBounds = getCompetenceBoundsUtc('2026-11', 'America/Manaus');
  assert.equal(manausBounds.startUtc.toISOString(), '2026-11-01T04:00:00.000Z');
  assert.equal(toCompetence('2026-11-01T03:30:00.000Z', 'America/Sao_Paulo'), '2026-11');
  assert.equal(toCompetence('2026-11-01T03:30:00.000Z', 'America/Manaus'), '2026-10');

  const paymentRule = eligibleRevenueRuleV2Schema.parse({ competenceEvent: 'payment_confirmed' });
  assert.equal(paymentRule.competenceEvent, 'payment_confirmed');
  assert.equal(paymentRule.unconfirmedPaymentTimestampPolicy, 'exclude_for_reconciliation');
  const paymentMemo = computeDetailedEligibleRevenue(rows.slice(0, 1), paymentRule);
  assert.equal(paymentMemo.memo.competenceEvent, 'payment_confirmed');
  assert.equal(paymentMemo.memo.unconfirmedPaymentTimestampPolicy, 'exclude_for_reconciliation');

  // Legacy order without authoritative payment confirmation timestamp is excluded for reconciliation by default
  const unconfirmedLegacyCheck = computeDetailedEligibleRevenue(
    [
      {
        ...rows[0]!,
        orderId: 'o-legacy-unconfirmed',
        hasAuthoritativePaymentTimestamp: false,
      },
    ],
    paymentRule,
  );
  assert.equal(unconfirmedLegacyCheck.eligibleCents, 0);
  assert.equal(unconfirmedLegacyCheck.excludedOrderCount, 1);
  assert.equal(unconfirmedLegacyCheck.exclusionsSummary.missing_payment_confirmation_timestamp?.count, 1);

  // Manual mark_paid requires explicit manualEvidenceRef
  assert.equal(
    reviewSaasInvoiceSchema.safeParse({
      action: 'mark_paid',
      reason: 'Confirmado manualmente pelo admin',
    }).success,
    false,
  );
  assert.equal(
    reviewSaasInvoiceSchema.safeParse({
      action: 'mark_paid',
      reason: 'Confirmado manualmente pelo admin',
      manualEvidenceRef: 'COMPROVANTE-MANUAL-99',
      manualReceivedCents: 9900,
    }).success,
    true,
  );
});

test('faixas comerciais inclusivas em BRL selecionam um único preço', () => {
  const tiers = [
    { fromCents: 0, upToCents: 300001, monthlyFeeCents: 8000 },
    { fromCents: 300001, upToCents: 600001, monthlyFeeCents: 16000 },
    { fromCents: 600001, upToCents: 1000001, monthlyFeeCents: 24000 },
    { fromCents: 1000001, upToCents: 2000001, monthlyFeeCents: 32000 },
    { fromCents: 2000001, upToCents: null, monthlyFeeCents: 45000 },
  ];
  const plan = planVersionSchema.parse({
    planCode: 'fixture_faixas', version: 1, model: 'revenue_tier_hybrid',
    effectiveFrom: '2026-12-18T00:00:00-03:00', tiers,
  });
  const cases = [
    [0, 8000], [299999, 8000], [300000, 8000], [300001, 16000],
    [600000, 16000], [600001, 24000], [1000000, 24000], [1000001, 32000],
    [2000000, 32000], [2000001, 45000],
  ];
  for (const [eligibleRevenueCents, expected] of cases) {
    const invoice = calculateMonthlyInvoice({ tenantId: 'fixture', competence: '2026-11', plan, eligibleRevenueCents: eligibleRevenueCents! });
    assert.equal(invoice.subtotalCents, expected);
    assert.equal(invoice.lines.length, 1);
  }
  assert.equal(planVersionSchema.safeParse({ ...plan, tiers: [tiers[0], { ...tiers[4], fromCents: 300002 }] }).success, false);
});

test('regra comercial explícita usa marketplace residual e mantém agrupamento legado', () => {
  const order = {
    orderId: 'one', storeId: 'store', origin: '99food' as const, status: 'delivered' as const,
    subtotalCents: 10000, deliveryFeeCents: 0, discountCents: 0, refundedCents: 0, totalCents: 10000,
  };
  const legacyRule = { includedOrigins: ['marketplace' as const] };
  assert.equal(computeDetailedEligibleRevenue([order], legacyRule).eligibleCents, 10000);
  const strictRule = { ...legacyRule, originSemantics: 'independent' as const, ruleVersion: 2 };
  const result = computeDetailedEligibleRevenue([
    order, { ...order, orderId: 'other', origin: 'marketplace' }, { ...order, orderId: 'unknown', origin: 'unknown' }, order,
  ], strictRule);
  assert.equal(result.eligibleCents, 10000);
  assert.equal(result.totalSalesCents, 30000);
  assert.equal(result.exclusionsSummary.unknown_origin?.count, 1);
  assert.equal(result.deduplicatedCount, 1);
  assert.throws(() => computeDetailedEligibleRevenue([order], {
    ...strictRule, includedOrigins: ['99food'], deductPaymentFees: true,
  }));
});

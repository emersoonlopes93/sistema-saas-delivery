import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateMonthlyInvoice,
  computeEligibleRevenue,
  planVersionSchema,
  resolvePlanChange,
  resolveSubscriptionAccess,
  selectRevenueTier,
  summarizePlatformRevenue,
  toCompetence,
  type EligibleRevenueRule,
  type PlanVersion,
  type RevenueOrderRow,
} from './monetization.js';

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

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PAYMENT_ACTIVATION,
  DEFAULT_PROVIDER_CAPABILITIES,
  INITIAL_DEFAULT_PIX_COMMISSION_CENTS,
  INITIAL_GLOBAL_PIX_COMMISSION_RULE,
  PLATFORM_PIX_COMMISSION_CENTS,
  aggregateChargeEvents,
  buildCommissionEntry,
  buildCommissionIdempotencyKey,
  chargeEventSchema,
  commissionRuleVersionSchema,
  computePixSplit,
  createChargeCommissionSnapshot,
  evaluateCommissionEligibility,
  resolveEffectiveCommissionRule,
  resolveSplitStrategy,
  shouldCreateCommissionAccrual,
  type ChargeEvent,
  type CommissionRuleVersion,
  type PaymentActivation,
  type ProviderCapabilities,
} from './pix-split.js';
import {
  INITIAL_PAYMENT_PROVIDER_REGISTRY,
  MERCADO_PAGO_DEFAULT_CAPABILITIES,
  PREFERRED_PAYMENT_PROVIDER_CODE,
  createDisabledPixProvider,
  resolveChargeProviderCode,
  resolveTenantPaymentProvider,
} from './payment-provider.js';

const activeActivation: PaymentActivation = {
  providerEnabled: true,
  tenantEnabled: true,
  pixEnabled: true,
  splitEnabled: true,
  requireNativeSplit: false,
  allowLedgerReceivable: true,
  marketplaceContractEnabled: false,
};
const ledgerCaps: ProviderCapabilities = {
  ...DEFAULT_PROVIDER_CAPABILITIES, pixCharge: true, webhookSignature: true,
};
const T0 = '2026-11-19T12:00:00.000Z';
const T1 = '2026-11-19T12:05:00.000Z';
const T2 = '2026-11-19T12:10:00.000Z';
const CHARGE_CTX = { chargeId: 'ch_1', grossCents: 5000 } as const;
const DEFAULT_SNAP = createChargeCommissionSnapshot({
  rule: INITIAL_GLOBAL_PIX_COMMISSION_RULE,
  tenantId: 'tenant-1',
  capturedAt: T0,
});
const ev = (over: Partial<ChargeEvent> & Pick<ChargeEvent, 'providerEventId' | 'type' | 'occurredAt'>): ChargeEvent =>
  ({ chargeId: 'ch_1', ...over }) as ChargeEvent;

test('MVP-13A defaults: everything is disabled and ledger_receivable requires explicit approval', () => {
  assert.deepEqual(DEFAULT_PAYMENT_ACTIVATION, {
    providerEnabled: false,
    tenantEnabled: false,
    pixEnabled: false,
    splitEnabled: false,
    requireNativeSplit: false,
    allowLedgerReceivable: false,
    marketplaceContractEnabled: false,
  });
  assert.equal(DEFAULT_PROVIDER_CAPABILITIES.nativeSplit, 'unknown');
  assert.equal(resolveSplitStrategy({ activation: DEFAULT_PAYMENT_ACTIVATION, capabilities: DEFAULT_PROVIDER_CAPABILITIES }), 'disabled');
  // sem assinatura de webhook, mesmo ativado, permanece bloqueado
  assert.equal(resolveSplitStrategy({ activation: activeActivation, capabilities: { ...ledgerCaps, webhookSignature: false } }), 'disabled');
  // split desativado => Pix sem comissão
  assert.equal(resolveSplitStrategy({ activation: { ...activeActivation, splitEnabled: false }, capabilities: ledgerCaps }), 'pix_no_commission');
  // sem política comercial explícita (allowLedgerReceivable=false), unknown/unsupported falha fechado
  assert.equal(
    resolveSplitStrategy({ activation: { ...activeActivation, allowLedgerReceivable: false }, capabilities: ledgerCaps }),
    'disabled',
  );
  assert.equal(
    resolveSplitStrategy({ activation: { ...activeActivation, allowLedgerReceivable: false }, capabilities: { ...ledgerCaps, nativeSplit: 'unsupported' } }),
    'disabled',
  );
  // com allowLedgerReceivable=true explícito => ledger_receivable; com verified => native_split
  assert.equal(resolveSplitStrategy({ activation: activeActivation, capabilities: ledgerCaps }), 'ledger_receivable');
  assert.equal(resolveSplitStrategy({ activation: activeActivation, capabilities: { ...ledgerCaps, nativeSplit: 'unsupported' } }), 'ledger_receivable');
  assert.equal(resolveSplitStrategy({ activation: activeActivation, capabilities: { ...ledgerCaps, nativeSplit: 'verified' } }), 'native_split');
});

test('MVP-13A eligibility: only confirmed gateway Pix is commissionable; manual, cash, card and marketplace are not', () => {
  const strategy = resolveSplitStrategy({ activation: activeActivation, capabilities: ledgerCaps });
  const base = { activation: activeActivation, strategy } as const;
  assert.deepEqual(evaluateCommissionEligibility({ ...base, method: 'pix', collection: 'gateway', origin: 'storefront' }), { eligible: true, reason: 'eligible' });
  assert.equal(evaluateCommissionEligibility({ ...base, method: 'pix', collection: 'manual', origin: 'storefront' }).reason, 'manual_collection');
  assert.equal(evaluateCommissionEligibility({ ...base, method: 'cash', collection: 'manual', origin: 'pos' }).reason, 'not_pix');
  assert.equal(evaluateCommissionEligibility({ ...base, method: 'card', collection: 'gateway', origin: 'storefront' }).reason, 'not_pix');
  assert.equal(evaluateCommissionEligibility({ ...base, method: 'pix', collection: 'gateway', origin: 'marketplace' }).reason, 'marketplace_without_contract');
  assert.equal(
    evaluateCommissionEligibility({ ...base, method: 'pix', collection: 'gateway', origin: 'marketplace', activation: { ...activeActivation, marketplaceContractEnabled: true } }).eligible,
    true,
  );
  assert.equal(
    evaluateCommissionEligibility({ method: 'pix', collection: 'gateway', origin: 'storefront', activation: DEFAULT_PAYMENT_ACTIVATION, strategy: 'disabled' }).reason,
    'split_not_active',
  );
});

test('MVP-13A split: requires explicit snapshot and separates gross, fee, commission and net', () => {
  assert.equal(PLATFORM_PIX_COMMISSION_CENTS, 20);
  // Sem snapshot em operação elegível deve falhar fechado (sem fallback implícito)
  assert.throws(() => computePixSplit({ grossCents: 5000, gatewayFeeCents: 99, eligible: true }), RangeError);

  const split = computePixSplit({ grossCents: 5000, gatewayFeeCents: 99, eligible: true, commissionSnapshot: DEFAULT_SNAP });
  assert.deepEqual(
    [split.grossCents, split.gatewayFeeCents, split.platformCommissionCents, split.restaurantNetCents, split.platformNetCents],
    [5000, 99, 20, 4881, 20],
  );
  assert.equal(split.commissionWaivedReason, null);
  // tarifa a cargo da plataforma: restaurante não a paga; resultado da plataforma desconta a tarifa
  const platformFee = computePixSplit({ grossCents: 5000, gatewayFeeCents: 99, eligible: true, gatewayFeeBearer: 'platform', commissionSnapshot: DEFAULT_SNAP });
  assert.deepEqual([platformFee.restaurantNetCents, platformFee.platformNetCents], [4980, -79]);
  // inelegível: sem comissão (mesmo sem snapshot)
  const manual = computePixSplit({ grossCents: 5000, gatewayFeeCents: 0, eligible: false });
  assert.deepEqual([manual.platformCommissionCents, manual.restaurantNetCents, manual.commissionWaivedReason], [0, 5000, 'not_eligible']);
});

test('MVP-13A split: insufficient amount waives commission instead of producing negative net', () => {
  const tiny = computePixSplit({ grossCents: 10, gatewayFeeCents: 0, eligible: true, commissionSnapshot: DEFAULT_SNAP });
  assert.deepEqual([tiny.platformCommissionCents, tiny.restaurantNetCents, tiny.commissionWaivedReason], [0, 10, 'amount_insufficient']);
  const feeEats = computePixSplit({ grossCents: 100, gatewayFeeCents: 90, eligible: true, commissionSnapshot: DEFAULT_SNAP });
  assert.deepEqual([feeEats.platformCommissionCents, feeEats.restaurantNetCents], [0, 10]);
  const exact = computePixSplit({ grossCents: 20, gatewayFeeCents: 0, eligible: true, commissionSnapshot: DEFAULT_SNAP });
  assert.deepEqual([exact.platformCommissionCents, exact.restaurantNetCents], [20, 0]);
  assert.throws(() => computePixSplit({ grossCents: 100, gatewayFeeCents: 101, eligible: true, commissionSnapshot: DEFAULT_SNAP }), RangeError);
  assert.throws(() => computePixSplit({ grossCents: 10.5, gatewayFeeCents: 0, eligible: true, commissionSnapshot: DEFAULT_SNAP }), RangeError);
  assert.throws(() => computePixSplit({ grossCents: 0, gatewayFeeCents: 0, eligible: true, commissionSnapshot: DEFAULT_SNAP }), RangeError);
});

test('MVP-13A events: duplicated webhooks never duplicate paid state, refunds or commission', () => {
  const paid = ev({ providerEventId: 'e1', type: 'paid', occurredAt: T0, amountCents: 5000 });
  const once = aggregateChargeEvents([paid], CHARGE_CTX);
  const many = aggregateChargeEvents([paid, paid, { ...paid }], CHARGE_CTX);
  assert.deepEqual({ ...many, duplicatesIgnored: 0 }, { ...once, duplicatesIgnored: 0 });
  assert.equal(many.duplicatesIgnored, 2);

  const refund = ev({ providerEventId: 'e2', type: 'refunded', occurredAt: T1, amountCents: 1000, refundId: 'r1' });
  const redelivered = ev({ providerEventId: 'e2-retry', type: 'refunded', occurredAt: T1, amountCents: 1000, refundId: 'r1' });
  const agg = aggregateChargeEvents([paid, refund, redelivered], CHARGE_CTX);
  assert.equal(agg.refundedCents, 1000);
  assert.equal(agg.status, 'partially_refunded');

  const key = buildCommissionIdempotencyKey('tenant-1', 'pay-1');
  const seen = new Set<string>();
  assert.equal(shouldCreateCommissionAccrual(seen, key), true);
  seen.add(key);
  assert.equal(shouldCreateCommissionAccrual(seen, key), false);
  assert.throws(() => buildCommissionIdempotencyKey('', 'pay-1'), RangeError);
});

test('MVP-13A events: out-of-order delivery is commutative (refund before paid, expired then paid)', () => {
  const paid = ev({ providerEventId: 'p', type: 'paid', occurredAt: T1, amountCents: 5000 });
  const refund = ev({ providerEventId: 'r', type: 'refunded', occurredAt: T2, amountCents: 5000, refundId: 'rf' });
  const forward = aggregateChargeEvents([paid, refund], CHARGE_CTX);
  const reversed = aggregateChargeEvents([refund, paid], CHARGE_CTX);
  assert.deepEqual(forward, reversed);
  assert.equal(forward.status, 'refunded');

  const onlyRefund = aggregateChargeEvents([refund], CHARGE_CTX);
  assert.equal(onlyRefund.status, 'pending');
  assert.equal(onlyRefund.deferredRefundCents, 5000);
  assert.equal(onlyRefund.paidAt, null);

  const expired = ev({ providerEventId: 'x', type: 'expired', occurredAt: T0 });
  const late = aggregateChargeEvents([paid, expired], CHARGE_CTX);
  assert.equal(late.status, 'paid');
  assert.equal(late.lateConfirmation, true);
  assert.ok(late.anomalies.includes('paid_after_expiry_or_cancel'));
  assert.equal(aggregateChargeEvents([expired], CHARGE_CTX).status, 'expired');
});

test('MVP-13A events: amount mismatch never confirms the charge; schema requires amounts', () => {
  const wrong = ev({ providerEventId: 'p', type: 'paid', occurredAt: T0, amountCents: 4999 });
  const agg = aggregateChargeEvents([wrong], CHARGE_CTX);
  assert.equal(agg.status, 'pending');
  assert.ok(agg.anomalies.includes('paid_amount_mismatch'));
  assert.equal(chargeEventSchema.safeParse({ providerEventId: 'a', chargeId: 'c', type: 'paid', occurredAt: T0 }).success, false);
  assert.equal(chargeEventSchema.safeParse({ providerEventId: 'a', chargeId: 'c', type: 'expired', occurredAt: T0 }).success, true);
});

test('MVP-13A commission ledger: paid is not settled; due/processed/settled are distinct', () => {
  const breakdown = computePixSplit({ grossCents: 5000, gatewayFeeCents: 99, eligible: true, commissionSnapshot: DEFAULT_SNAP });
  const paidCharge = aggregateChargeEvents([ev({ providerEventId: 'p', type: 'paid', occurredAt: T0, amountCents: 5000 })], CHARGE_CTX);
  const pendingCharge = aggregateChargeEvents([], CHARGE_CTX);

  assert.equal(buildCommissionEntry({ eligible: true, breakdown, charge: pendingCharge }).state, 'pending_payment');
  const accrued = buildCommissionEntry({ eligible: true, breakdown, charge: paidCharge });
  assert.deepEqual([accrued.state, accrued.dueCents, accrued.settledCents, accrued.outstandingCents], ['accrued', 20, 0, 20]);
  const processed = buildCommissionEntry({ eligible: true, breakdown, charge: paidCharge, processedCents: 20 });
  assert.deepEqual([processed.state, processed.settledCents, processed.outstandingCents], ['processed', 0, 20]);
  const settled = buildCommissionEntry({ eligible: true, breakdown, charge: paidCharge, processedCents: 20, settledCents: 20 });
  assert.deepEqual([settled.state, settled.outstandingCents], ['settled', 0]);
  assert.equal(buildCommissionEntry({ eligible: false, breakdown: computePixSplit({ grossCents: 5000, gatewayFeeCents: 0, eligible: false }), charge: paidCharge }).state, 'not_eligible');
});

test('MVP-13A commission ledger: refunds follow the proposed reversal policy', () => {
  const breakdown = computePixSplit({ grossCents: 5000, gatewayFeeCents: 99, eligible: true, commissionSnapshot: DEFAULT_SNAP });
  const paid = ev({ providerEventId: 'p', type: 'paid', occurredAt: T0, amountCents: 5000 });
  const partial = aggregateChargeEvents([paid, ev({ providerEventId: 'r1', type: 'refunded', occurredAt: T1, amountCents: 2500, refundId: 'r1' })], CHARGE_CTX);
  const full = aggregateChargeEvents([paid, ev({ providerEventId: 'r2', type: 'refunded', occurredAt: T1, amountCents: 5000, refundId: 'r2' })], CHARGE_CTX);

  assert.equal(buildCommissionEntry({ eligible: true, breakdown, charge: partial }).dueCents, 20);
  const proportional = buildCommissionEntry({ eligible: true, breakdown, charge: partial, reversalPolicy: 'proportional' });
  assert.deepEqual([proportional.reversedCents, proportional.dueCents], [10, 10]);

  const reversed = buildCommissionEntry({ eligible: true, breakdown, charge: full });
  assert.deepEqual([reversed.state, reversed.dueCents, reversed.reversedCents], ['reversed', 0, 20]);
  // estorno total após liquidação gera crédito ao restaurante, nunca saldo negativo silencioso
  const credit = buildCommissionEntry({ eligible: true, breakdown, charge: full, processedCents: 20, settledCents: 20 });
  assert.deepEqual([credit.state, credit.creditDueToTenantCents, credit.outstandingCents], ['reversal_credit_due', 20, 0]);
});

test('MVP-13A disabled provider fails closed without I/O', async () => {
  const provider = createDisabledPixProvider();
  const charge = await provider.createPixCharge({
    providerCode: PREFERRED_PAYMENT_PROVIDER_CODE,
    tenantId: 't', storeId: 's', orderId: 'o', paymentRecordId: 'p', amountCents: 5000, expiresInSeconds: 900, idempotencyKey: 'k',
  });
  assert.equal(charge.ok, false);
  if (!charge.ok) assert.equal(charge.error.code, 'provider_disabled');
  assert.equal(provider.parseWebhook({ rawBody: '{}', headers: {} }).ok, false);
  assert.equal((await provider.refundPixCharge({ providerChargeId: 'c', amountCents: 1, idempotencyKey: 'k' })).ok, false);
  assert.deepEqual(provider.capabilities, DEFAULT_PROVIDER_CAPABILITIES);
});

test('MVP-13A configurable commission: default 20c, scheduled 30c, snapshot immutability, and tenant override', () => {
  assert.equal(INITIAL_DEFAULT_PIX_COMMISSION_CENTS, 20);
  const v2Global: CommissionRuleVersion = commissionRuleVersionSchema.parse({
    ruleId: 'pix_default_fixed',
    version: 2,
    scope: 'global',
    tenantId: null,
    enabled: true,
    feeType: 'fixed',
    feeCents: 30,
    currency: 'BRL',
    effectiveFrom: '2026-12-01T00:00:00.000Z',
    createdByPlatformUserId: 'platform-finance-1',
    reason: 'Reajuste programado da taxa fixa Pix',
  });
  const tenantOverride: CommissionRuleVersion = commissionRuleVersionSchema.parse({
    ruleId: 'pix_tenant_t1',
    version: 1,
    scope: 'tenant',
    tenantId: 'tenant-1',
    enabled: false,
    feeType: 'fixed',
    feeCents: 0,
    currency: 'BRL',
    effectiveFrom: '2026-11-20T00:00:00.000Z',
    createdByPlatformUserId: 'platform-owner-1',
    reason: 'Isenção promocional para tenant-1',
  });
  const rules = [INITIAL_GLOBAL_PIX_COMMISSION_RULE, v2Global, tenantOverride];

  // Cobrança antes da vigência de 30c e antes do override usa 20c e preserva snapshot
  const oldRule = resolveEffectiveCommissionRule({ rules, tenantId: 'tenant-1', at: '2026-11-19T12:00:00.000Z' });
  assert.equal(oldRule.feeCents, 20);
  const oldSnapshot = createChargeCommissionSnapshot({ rule: oldRule, tenantId: 'tenant-1', capturedAt: '2026-11-19T12:00:00.000Z' });
  const oldBreakdown = computePixSplit({ grossCents: 5000, gatewayFeeCents: 50, eligible: true, tenantId: 'tenant-1', commissionSnapshot: oldSnapshot });
  assert.deepEqual([oldBreakdown.platformCommissionCents, oldBreakdown.restaurantNetCents, oldBreakdown.appliedRuleVersion], [20, 4930, 1]);

  // Tenant-2 em 2026-12-02 recebe a nova vigência global de 30 centavos (não afeta snapshot antigo)
  const newRuleT2 = resolveEffectiveCommissionRule({ rules, tenantId: 'tenant-2', at: '2026-12-02T00:00:00.000Z' });
  assert.equal(newRuleT2.feeCents, 30);
  const newSnapT2 = createChargeCommissionSnapshot({ rule: newRuleT2, tenantId: 'tenant-2', capturedAt: '2026-12-02T00:00:00.000Z' });
  assert.equal(computePixSplit({ grossCents: 5000, gatewayFeeCents: 50, eligible: true, tenantId: 'tenant-2', commissionSnapshot: newSnapT2 }).platformCommissionCents, 30);
  // Cobrança antiga mantém seus 20 centavos após entrada em vigor da v2
  assert.equal(computePixSplit({ grossCents: 5000, gatewayFeeCents: 50, eligible: true, tenantId: 'tenant-1', commissionSnapshot: oldSnapshot }).platformCommissionCents, 20);

  // Override de isenção do tenant-1 em 2026-12-02 zera comissão para tenant-1 sem afetar tenant-2
  const ruleT1AfterOverride = resolveEffectiveCommissionRule({ rules, tenantId: 'tenant-1', at: '2026-12-02T00:00:00.000Z' });
  assert.equal(ruleT1AfterOverride.enabled, false);
  const snapT1 = createChargeCommissionSnapshot({ rule: ruleT1AfterOverride, tenantId: 'tenant-1', capturedAt: '2026-12-02T00:00:00.000Z' });
  const disabledSplit = computePixSplit({ grossCents: 5000, gatewayFeeCents: 50, eligible: true, tenantId: 'tenant-1', commissionSnapshot: snapT1 });
  assert.deepEqual([disabledSplit.platformCommissionCents, disabledSplit.commissionWaivedReason], [0, 'not_eligible']);

  // Segurança do snapshot e versionamento: impede regra futura, de outro tenant e versões duplicadas
  assert.throws(() => createChargeCommissionSnapshot({ rule: v2Global, tenantId: 'tenant-1', capturedAt: '2026-11-25T00:00:00.000Z' }), RangeError);
  assert.throws(() => createChargeCommissionSnapshot({ rule: tenantOverride, tenantId: 'tenant-2', capturedAt: '2026-12-02T00:00:00.000Z' }), RangeError);
  assert.throws(() => computePixSplit({ grossCents: 5000, gatewayFeeCents: 50, eligible: true, tenantId: 'tenant-2', commissionSnapshot: snapT1 }), RangeError);
  assert.throws(() => resolveEffectiveCommissionRule({
    rules: [INITIAL_GLOBAL_PIX_COMMISSION_RULE, { ...INITIAL_GLOBAL_PIX_COMMISSION_RULE, feeCents: 25 }],
    tenantId: 'tenant-1',
    at: '2026-11-19T12:00:00.000Z',
  }), RangeError);

  // Mesmo effectiveFrom com versões distintas desempata deterministicamente pela maior versão
  const v2SameTime = { ...v2Global, effectiveFrom: INITIAL_GLOBAL_PIX_COMMISSION_RULE.effectiveFrom };
  assert.equal(
    resolveEffectiveCommissionRule({ rules: [INITIAL_GLOBAL_PIX_COMMISSION_RULE, v2SameTime], tenantId: 'tenant-2', at: T0 }).version,
    2,
  );
  // Valida rejeição de override sem tenantId ou global com tenantId
  assert.equal(commissionRuleVersionSchema.safeParse({ ...v2Global, tenantId: 'oops' }).success, false);
  assert.equal(commissionRuleVersionSchema.safeParse({ ...tenantOverride, tenantId: null }).success, false);
});

test('MVP-13A provider registry: Mercado Pago preferred, unverified split and unapproved ledger blocked, charge bound to original provider', () => {
  assert.equal(PREFERRED_PAYMENT_PROVIDER_CODE, 'mercado_pago');
  assert.equal(MERCADO_PAGO_DEFAULT_CAPABILITIES.nativeSplit, 'unknown');
  assert.equal(INITIAL_PAYMENT_PROVIDER_REGISTRY[0]?.adapterEnabled, false);

  // Sem ativação, falha fechado apontando para mercado_pago
  const defaultRes = resolveTenantPaymentProvider({ tenantId: 'tenant-1' });
  assert.deepEqual(defaultRes, { providerCode: 'mercado_pago', strategy: 'disabled', blockedReason: 'provider_disabled' });

  // Mesmo habilitado para sandbox futuro: exigir native split bloqueia; não aprovar ledger também bloqueia
  const simRegistry = [{ ...INITIAL_PAYMENT_PROVIDER_REGISTRY[0]!, adapterEnabled: true }];
  const blockedNative = resolveTenantPaymentProvider({
    tenantId: 'tenant-1',
    providers: simRegistry,
    tenantConfigs: [{ tenantId: 'tenant-1', providerCode: 'mercado_pago', activation: { ...activeActivation, requireNativeSplit: true } }],
  });
  assert.deepEqual(blockedNative, { providerCode: 'mercado_pago', strategy: 'disabled', blockedReason: 'unverified_native_split' });

  const blockedLedger = resolveTenantPaymentProvider({
    tenantId: 'tenant-1',
    providers: simRegistry,
    tenantConfigs: [{ tenantId: 'tenant-1', providerCode: 'mercado_pago', activation: { ...activeActivation, allowLedgerReceivable: false } }],
  });
  assert.deepEqual(blockedLedger, { providerCode: 'mercado_pago', strategy: 'disabled', blockedReason: 'ledger_receivable_not_approved' });

  // Substituição posterior do provedor preferencial não altera cobrança criada originalmente em mercado_pago
  const oldChargeProvider = resolveChargeProviderCode({ providerCode: 'mercado_pago' }, 'other_psp');
  assert.equal(oldChargeProvider, 'mercado_pago');
});

test('MVP-13A adversarial: cross-charge, cross-provider, cross-tenant events rejected fail-closed; conflicting duplicates quarantined', () => {
  // Eventos de outra cobrança / outro provedor / outro tenant jamais afetam ch_1
  const crossCharge = { providerEventId: 'x1', chargeId: 'ch_other', type: 'paid', occurredAt: T0, amountCents: 5000 } as ChargeEvent;
  const crossProvider = ev({ providerEventId: 'x2', providerCode: 'other_psp', type: 'paid', occurredAt: T0, amountCents: 5000 });
  const crossTenant = ev({ providerEventId: 'x3', tenantId: 'tenant-other', type: 'canceled', occurredAt: T0 });
  const isolated = aggregateChargeEvents(
    [crossCharge, crossProvider, crossTenant],
    { chargeId: 'ch_1', grossCents: 5000, providerCode: 'mercado_pago', tenantId: 'tenant-1' },
  );
  assert.equal(isolated.status, 'pending');
  assert.equal(isolated.paidAt, null);
  assert.equal(isolated.rejectedEvents, 3);
  assert.ok(isolated.anomalies.includes('foreign_charge_event_rejected'));

  // Duplicidade conflitante no mesmo providerEventId ou refundId entra em quarentena em qualquer permutação
  const paidA = ev({ providerEventId: 'e1', type: 'paid', occurredAt: T0, amountCents: 5000 });
  const paidB = ev({ providerEventId: 'e1', type: 'paid', occurredAt: T1, amountCents: 4500 });
  const q1 = aggregateChargeEvents([paidA, paidB], CHARGE_CTX);
  const q2 = aggregateChargeEvents([paidB, paidA], CHARGE_CTX);
  assert.deepEqual(q1, q2);
  assert.equal(q1.status, 'pending');
  assert.equal(q1.conflictsDetected, 1);
  assert.ok(q1.anomalies.includes('conflicting_duplicate_event'));

  // Estorno conflitante com mesmo refundId e valores distintos também é isolado sem corromper o pagamento válido
  const validPaid = ev({ providerEventId: 'p1', type: 'paid', occurredAt: T0, amountCents: 5000 });
  const refA = ev({ providerEventId: 'r1', type: 'refunded', occurredAt: T1, amountCents: 1000, refundId: 'rf-1' });
  const refB = ev({ providerEventId: 'r2', type: 'refunded', occurredAt: T2, amountCents: 2000, refundId: 'rf-1' });
  const r1 = aggregateChargeEvents([validPaid, refA, refB], CHARGE_CTX);
  const r2 = aggregateChargeEvents([refB, validPaid, refA], CHARGE_CTX);
  assert.deepEqual(r1, r2);
  assert.equal(r1.status, 'paid');
  assert.equal(r1.refundedCents, 0);
  assert.equal(r1.conflictsDetected, 1);
  assert.ok(r1.anomalies.includes('conflicting_duplicate_event'));

  // Reentrega legítima com timestamps diferentes colapsa no menor occurredAt independente da ordem
  const retry = { ...validPaid, occurredAt: T2 };
  assert.deepEqual(
    aggregateChargeEvents([validPaid, retry], CHARGE_CTX),
    aggregateChargeEvents([retry, validPaid], CHARGE_CTX),
  );
  assert.equal(aggregateChargeEvents([retry, validPaid], CHARGE_CTX).paidAt, T0);
});

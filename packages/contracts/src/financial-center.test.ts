import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeOrderProfitabilitySnapshot,
  createFinancialAccountSchema,
  createFinancialTransferSchema,
  selfAuthorizeNine9FoodFinancialSchema,
  upsertOrderPaymentAllocationsSchema,
} from './financial-center.js';

test('Açaí 440ml multichannel profitability uses historical CMV and net receivable (never announced price)', () => {
  // Próprio: R$ 18,00 | Anunciado marketplace: R$ 42,00 | CMV histórico: R$ 7,00
  // Recebíveis líquidos em diferentes vendas: R$ 14,00, R$ 15,00 e R$ 17,00
  const cmv = 700;
  const scenarios = [
    { netReceivableCents: 1400, expectedContributionCents: 700 },
    { netReceivableCents: 1500, expectedContributionCents: 800 },
    { netReceivableCents: 1700, expectedContributionCents: 1000 },
  ];

  for (const s of scenarios) {
    const res = computeOrderProfitabilitySnapshot({
      announcedPriceCents: 4200,
      effectiveGrossSaleCents: 1800,
      netReceivableCents: s.netReceivableCents,
      historicalCmvCents: cmv,
      cmvKnown: true,
    });
    assert.equal(res.cmvState, 'known');
    assert.equal(res.announcedPriceCents, 4200);
    assert.equal(res.historicalCmvCents, 700);
    assert.equal(res.contributionAfterCmvCents, s.expectedContributionCents);
  }

  // CMV desconhecido jamais deve ser tratado como zero
  const unknownCmv = computeOrderProfitabilitySnapshot({
    announcedPriceCents: 4200,
    effectiveGrossSaleCents: 1800,
    netReceivableCents: 1500,
    historicalCmvCents: null,
    cmvKnown: false,
  });
  assert.equal(unknownCmv.cmvState, 'unavailable');
  assert.equal(unknownCmv.historicalCmvCents, null);
  assert.equal(unknownCmv.contributionAfterCmvCents, null);
});

test('Financial center schemas enforce integer cents, distinct transfer accounts, and self-service terms', () => {
  const acct = createFinancialAccountSchema.safeParse({
    name: 'Caixa Principal',
    canonicalType: 'cash_register',
    accountMasked: 'CAIXA-01',
    openingBalanceCents: 15000,
  });
  assert.equal(acct.success, true);

  const sameTransfer = createFinancialTransferSchema.safeParse({
    fromAccountId: '11111111-1111-4111-8111-111111111111',
    toAccountId: '11111111-1111-4111-8111-111111111111',
    amountCents: 5000,
    effectiveDate: '2026-11-25',
    reason: 'Transferência teste',
    idempotencyKey: '22222222-2222-4222-8222-222222222222',
  });
  assert.equal(sameTransfer.success, false);

  const split = upsertOrderPaymentAllocationsSchema.safeParse({
    idempotencyKey: '22222222-2222-4222-8222-222222222222',
    allocations: [
      { paymentMethod: 'pix', amountCents: 1000, isAdvancePayment: true, paymentTiming: 'pay_in_advance' },
      { paymentMethod: 'cash', amountCents: 800, collectionResponsibility: 'courier', paymentTiming: 'pay_on_delivery' },
    ],
  });
  assert.equal(split.success, true);

  const auth = selfAuthorizeNine9FoodFinancialSchema.safeParse({ acknowledgeTerms: true });
  assert.equal(auth.success, true);
});

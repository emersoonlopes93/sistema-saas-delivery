import test from 'node:test';
import assert from 'node:assert/strict';
import {
  confirmPaymentInputSchema,
  refundPaymentInputSchema,
  paymentsQuerySchema,
  openCashSessionInputSchema,
  addCashMovementInputSchema,
  closeCashSessionInputSchema,
  cashSessionsQuerySchema,
} from './index.js';

test('payments contracts: validates confirm and refund schemas', () => {
  // Confirm schema
  assert.equal(confirmPaymentInputSchema.safeParse({}).success, true);
  assert.equal(confirmPaymentInputSchema.safeParse({ proofReference: 'NSU-123456' }).success, true);

  // Refund schema requires reason >= 3 chars
  assert.equal(refundPaymentInputSchema.safeParse({ reason: 'ok' }).success, false);
  assert.equal(refundPaymentInputSchema.safeParse({ reason: 'Cliente cancelou e solicitou estorno' }).success, true);
});

test('payments contracts: validates query filters and pagination defaults', () => {
  const parsed = paymentsQuerySchema.parse({});
  assert.equal(parsed.limit, 20);
  assert.equal(parsed.offset, 0);
  assert.equal(parsed.status, 'all');
  assert.equal(parsed.method, 'all');
  assert.equal(parsed.period, 'all');

  const custom = paymentsQuerySchema.parse({
    limit: '15',
    offset: '30',
    status: 'paid',
    method: 'pix',
    period: '7d',
  });
  assert.equal(custom.limit, 15);
  assert.equal(custom.offset, 30);
  assert.equal(custom.status, 'paid');
  assert.equal(custom.method, 'pix');
  assert.equal(custom.period, '7d');
});

test('cash contracts: validates cash session opening, movements and closing schemas', () => {
  // Abertura: saldo inicial >= 0
  assert.equal(openCashSessionInputSchema.safeParse({ openingBalanceCents: -100 }).success, false);
  assert.equal(openCashSessionInputSchema.safeParse({ openingBalanceCents: 10000 }).success, true);

  // Movimentação: type supply|bleed, amount > 0, reason >= 3
  assert.equal(addCashMovementInputSchema.safeParse({ type: 'supply', amountCents: 0, reason: 'Troco' }).success, false);
  assert.equal(addCashMovementInputSchema.safeParse({ type: 'invalid', amountCents: 500, reason: 'Troco' }).success, false);
  assert.equal(addCashMovementInputSchema.safeParse({ type: 'bleed', amountCents: 5000, reason: 'Sangria para cofre' }).success, true);

  // Fechamento: closingBalance >= 0
  assert.equal(closeCashSessionInputSchema.safeParse({ closingBalanceCents: -50 }).success, false);
  assert.equal(closeCashSessionInputSchema.safeParse({ closingBalanceCents: 25000, differenceReason: 'Sobra de troco' }).success, true);

  // Query sessions
  const q = cashSessionsQuerySchema.parse({});
  assert.equal(q.limit, 20);
  assert.equal(q.status, 'all');
});


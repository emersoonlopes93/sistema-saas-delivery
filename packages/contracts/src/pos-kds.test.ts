import test from 'node:test';
import assert from 'node:assert/strict';
import {
  kdsOrdersQuerySchema,
  kdsTransitionInputSchema,
  posCreateOrderInputSchema,
  posQuoteInputSchema,
} from './index.js';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';

test('POS contracts - accepts walk-in cash order with changeForCents', () => {
  const parsed = posCreateOrderInputSchema.safeParse({
    idempotencyKey: UUID_1,
    paymentMethod: 'cash',
    confirmPayment: true,
    changeForCents: 5000,
    items: [
      {
        productId: UUID_2,
        variantId: UUID_3,
        quantity: 2,
        notes: 'Sem cebola',
        selections: [],
      },
    ],
  });
  assert.equal(parsed.success, true);
  if (parsed.success) {
    assert.equal(parsed.data.customerId, undefined);
    assert.equal(parsed.data.confirmPayment, true);
  }
});

test('POS contracts - rejects changeForCents when paymentMethod is pix or card', () => {
  const pixRes = posCreateOrderInputSchema.safeParse({
    idempotencyKey: UUID_1,
    paymentMethod: 'pix',
    confirmPayment: false,
    changeForCents: 5000,
    items: [{ productId: UUID_2, variantId: UUID_3, quantity: 1 }],
  });
  assert.equal(pixRes.success, false);

  const cardRes = posCreateOrderInputSchema.safeParse({
    idempotencyKey: UUID_1,
    paymentMethod: 'card',
    confirmPayment: false,
    changeForCents: 5000,
    items: [{ productId: UUID_2, variantId: UUID_3, quantity: 1 }],
  });
  assert.equal(cardRes.success, false);
});

test('POS contracts - quote requires at least 1 valid item', () => {
  assert.equal(posQuoteInputSchema.safeParse({ items: [] }).success, false);
  assert.equal(
    posQuoteInputSchema.safeParse({
      items: [{ productId: UUID_2, variantId: UUID_3, quantity: 1 }],
    }).success,
    true,
  );
});

test('KDS contracts - enforces strict transition pairs accepted->preparing and preparing->ready', () => {
  assert.equal(
    kdsTransitionInputSchema.safeParse({
      expectedStatus: 'accepted',
      nextStatus: 'preparing',
    }).success,
    true,
  );
  assert.equal(
    kdsTransitionInputSchema.safeParse({
      expectedStatus: 'preparing',
      nextStatus: 'ready',
    }).success,
    true,
  );
  // Skip preparing
  assert.equal(
    kdsTransitionInputSchema.safeParse({
      expectedStatus: 'accepted',
      nextStatus: 'ready',
    }).success,
    false,
  );
  // Reverse transition
  assert.equal(
    kdsTransitionInputSchema.safeParse({
      expectedStatus: 'preparing',
      nextStatus: 'preparing',
    }).success,
    false,
  );
  // Canceled / invalid statuses
  assert.equal(
    kdsTransitionInputSchema.safeParse({
      expectedStatus: 'canceled',
      nextStatus: 'preparing',
    }).success,
    false,
  );
});

test('KDS contracts - query defaults', () => {
  const parsed = kdsOrdersQuerySchema.parse({});
  assert.equal(parsed.status, 'all');
  assert.equal(parsed.fulfillment, 'all');
});


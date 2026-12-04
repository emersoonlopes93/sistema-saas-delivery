import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authenticatedCheckoutInputSchema,
  checkoutInputSchema,
  conversionOverviewQuerySchema,
  createConversionRuleInputSchema,
  publicConversionEventsBatchSchema,
  publicRecommendationsRequestSchema,
  updateConversionRuleInputSchema,
} from './index.js';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';
const HASH_A = '0123456789abcdef0123456789abcdef';
const TOKEN_A = 'fedcba9876543210fedcba9876543210';

test('conversion rule schemas enforce cross_sell add-only, cart range and self-replace guards', () => {
  assert.equal(
    createConversionRuleInputSchema.safeParse({
      name: 'Troca para combo',
      kind: 'upsell',
      placement: 'product_detail',
      triggerProductId: UUID_1,
      targetProductId: UUID_2,
      actionMode: 'replace',
      preserveModifiers: true,
    }).success,
    true,
  );

  assert.equal(
    createConversionRuleInputSchema.safeParse({
      name: 'Cross sell inválido',
      kind: 'cross_sell',
      placement: 'cart',
      targetProductId: UUID_2,
      actionMode: 'replace',
    }).success,
    false,
  );

  assert.equal(
    createConversionRuleInputSchema.safeParse({
      name: 'Auto replace inválido',
      kind: 'upsell',
      placement: 'product_detail',
      triggerProductId: UUID_1,
      triggerVariantId: UUID_3,
      targetProductId: UUID_1,
      targetVariantId: UUID_3,
      actionMode: 'replace',
    }).success,
    false,
  );

  assert.equal(
    createConversionRuleInputSchema.safeParse({
      name: 'Faixa inválida',
      kind: 'cross_sell',
      placement: 'cart',
      triggerMinCartCents: 5000,
      triggerMaxCartCents: 2000,
      targetProductId: UUID_2,
    }).success,
    false,
  );

  assert.equal(
    updateConversionRuleInputSchema.safeParse({
      expectedRevision: 2,
      name: 'Bebida no carrinho',
      kind: 'cross_sell',
      placement: 'cart',
      targetProductId: UUID_2,
      actionMode: 'add',
    }).success,
    true,
  );
});

test('public telemetry rejects order_confirmed, PII and invalid identifiers', () => {
  assert.equal(
    publicConversionEventsBatchSchema.safeParse({
      events: [
        {
          eventKey: 'imp-12345678',
          eventType: 'recommendation_impression',
          sessionHash: HASH_A,
          attributionToken: TOKEN_A,
          placement: 'cart',
          sourceKind: 'manual_rule',
          ruleId: UUID_1,
          productId: UUID_2,
        },
      ],
    }).success,
    true,
  );

  // order_confirmed só pode ser gravado autoritativamente no backend
  assert.equal(
    publicConversionEventsBatchSchema.safeParse({
      events: [
        {
          eventKey: 'ord-12345678',
          eventType: 'order_confirmed',
          sessionHash: HASH_A,
        },
      ],
    }).success,
    false,
  );

  // Rejeita campos extras (ex.: email/telefone/PII)
  assert.equal(
    publicConversionEventsBatchSchema.safeParse({
      events: [
        {
          eventKey: 'pv-12345678',
          eventType: 'product_view',
          sessionHash: HASH_A,
          customerEmail: 'pii@example.com',
        },
      ],
    }).success,
    false,
  );

  assert.equal(
    publicRecommendationsRequestSchema.safeParse({
      placement: 'cart',
      cartItems: [{ productId: UUID_1, variantId: UUID_2, quantity: 2, itemKind: 'simple' }],
      cartSubtotalCents: 4500,
      couponCode: 'PEDE10',
    }).success,
    true,
  );

  assert.equal(
    conversionOverviewQuerySchema.safeParse({ days: 30 }).success,
    true,
  );
  assert.equal(
    conversionOverviewQuerySchema.safeParse({ from: '2026-01-01T00:00:00Z' }).success,
    false,
  );
});

test('checkout schemas keep legacy payload unchanged and accept optional conversion context', () => {
  const legacyPayload = {
    idempotencyKey: UUID_1,
    expectedSubtotalCents: 3000,
    customer: { name: 'Ana Silva', phone: '11999998888' },
    fulfillmentType: 'pickup' as const,
    paymentMethod: 'pix' as const,
    items: [{ productId: UUID_2, variantId: UUID_3, quantity: 1, selections: [] }],
  };

  const legacyParsed = checkoutInputSchema.parse(legacyPayload);
  assert.equal('conversion' in legacyParsed, false);

  const withConversion = checkoutInputSchema.parse({
    ...legacyPayload,
    conversion: { sessionHash: HASH_A, attributionToken: TOKEN_A },
  });
  assert.equal(withConversion.conversion?.sessionHash, HASH_A);

  const authWithConversion = authenticatedCheckoutInputSchema.parse({
    ...legacyPayload,
    conversion: { sessionHash: HASH_A, attributionToken: TOKEN_A },
  });
  assert.equal(authWithConversion.conversion?.attributionToken, TOKEN_A);
});

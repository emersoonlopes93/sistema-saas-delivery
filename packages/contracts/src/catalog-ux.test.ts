import assert from 'node:assert/strict';
import { test } from 'node:test';
import { categoryInputSchema, duplicateProductSchema, productModifierGroupRulesInputSchema, productSalesModeSchema, unifiedCatalogQuerySchema } from './catalog.js';

const expectedUpdatedAt = '2026-12-04T12:00:00.000Z';
test('single-price contract distinguishes a valid zero from a missing or invalid price', () => {
  assert.equal(productSalesModeSchema.safeParse({ mode: 'single', priceCents: 0, expectedUpdatedAt }).success, true);
  for (const priceCents of [null, undefined, NaN, Infinity, -1, 0.5]) {
    assert.equal(productSalesModeSchema.safeParse({ mode: 'single', priceCents, expectedUpdatedAt }).success, false);
  }
});
test('sales-mode transition requires explicit mode and CAS, preserving optional price for options', () => {
  assert.equal(productSalesModeSchema.safeParse({ mode: 'options', priceCents: null, expectedUpdatedAt }).success, true);
  assert.equal(productSalesModeSchema.safeParse({ mode: 'options', priceCents: null }).success, false);
  assert.equal(productSalesModeSchema.safeParse({ mode: 'inferred', priceCents: 100, expectedUpdatedAt }).success, false);
});
test('duplication accepts only a durable request key, never client-controlled tenant, SKU or target IDs', () => {
  const input = { requestId: '11111111-1111-4111-8111-111111111111' };
  assert.equal(duplicateProductSchema.safeParse(input).success, true);
  for (const field of ['tenantId','productId','sku','imagePath','storeId']) assert.equal(duplicateProductSchema.safeParse({ ...input, [field]: 'injected' }).success, false);
});
test('categoryInputSchema accepts optional default_product_kind while preserving legacy calls', () => {
  assert.equal(categoryInputSchema.safeParse({ name: 'Pizzas', slug: 'pizzas' }).success, true);
  for (const kind of ['simple', 'pizza', 'combo', 'mixed'] as const) {
    assert.equal(categoryInputSchema.safeParse({ name: 'Cat', slug: 'cat', default_product_kind: kind }).success, true);
  }
  assert.equal(categoryInputSchema.safeParse({ name: 'Cat', slug: 'cat', default_product_kind: 'invalid' }).success, false);
});
test('unifiedCatalogQuerySchema validates unified catalog filters strictly', () => {
  const parsed = unifiedCatalogQuerySchema.parse({ productKind: 'pizza', status: 'paused', availability: 'unsellable', limit: '20', offset: '0' });
  assert.equal(parsed.limit, 20);
  assert.equal(parsed.productKind, 'pizza');
  assert.equal(unifiedCatalogQuerySchema.safeParse({ productKind: 'unknown' }).success, false);
  assert.equal(unifiedCatalogQuerySchema.safeParse({ injected: '1' }).success, false);
});

test('MVP-17.4 productModifierGroupRulesInputSchema validates per-product rules and option overrides', () => {
  const valid = productModifierGroupRulesInputSchema.safeParse({
    min_quantity: 1,
    max_quantity: 5,
    free_quantity: 3,
    max_per_option: 2,
    active: true,
    position: 1,
    options: [
      { option_id: '11111111-1111-4111-8111-111111111111', price_cents: 250, active: true, position: 0 },
      { option_id: '22222222-2222-4222-8222-222222222222', price_cents: null, active: false },
    ],
  });
  assert.equal(valid.success, true);

  assert.equal(
    productModifierGroupRulesInputSchema.safeParse({ resetToDefault: true }).success,
    true,
  );
  assert.equal(
    productModifierGroupRulesInputSchema.safeParse({ min_quantity: 4, max_quantity: 3 }).success,
    false,
  );
  assert.equal(
    productModifierGroupRulesInputSchema.safeParse({ free_quantity: 6, max_quantity: 5 }).success,
    false,
  );
  assert.equal(
    productModifierGroupRulesInputSchema.safeParse({ max_per_option: 4, max_quantity: 3 }).success,
    false,
  );
});

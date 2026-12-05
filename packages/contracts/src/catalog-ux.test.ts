import assert from 'node:assert/strict';
import { test } from 'node:test';
import { duplicateProductSchema, productSalesModeSchema } from './catalog.js';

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

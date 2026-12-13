import assert from 'node:assert/strict';
import test from 'node:test';
import { ConfirmProductionSchema, ProductionSchema, ConfigurePreparationStockSchema } from './production.js';
const id = '11111111-1111-4111-8111-111111111111';
const valid = { preparationId: id, expectedVersion: 1, batches: 5, actualYield: 4.5, justification: 'Rendimento pesado' };
test('production accepts fractional batches/yield and rejects untrusted scope and invalid quantities', () => {
  assert.equal(ProductionSchema.safeParse(valid).success, true);
  for (const payload of [{ ...valid, batches: 0 }, { ...valid, actualYield: -1 }, { ...valid, tenantId: id }, { ...valid, storeId: id }, { ...valid, consumption: [{ ingredientId: id, quantityMilli: 0 }] }]) assert.equal(ProductionSchema.safeParse(payload).success, false);
  assert.equal(ConfirmProductionSchema.safeParse({ production: valid }).success, false);
  assert.equal(ConfirmProductionSchema.safeParse({ idempotencyKey: id, production: valid }).success, true);
  assert.equal(ConfigurePreparationStockSchema.safeParse({ preparationId: id, mode: 'fallback' }).success, false);
});

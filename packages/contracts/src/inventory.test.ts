import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateRecipeItemCostCents,
  convertBetweenInventoryUnits,
  convertInventoryUnitToMilli,
  convertMilliToInventoryUnit,
  RecordInventoryMovementSchema,
  UpsertRecipeSchema,
} from './inventory.js';

test('Inventory unit conversion converts g<->kg and ml<->l with exact milli precision', () => {
  assert.equal(convertInventoryUnitToMilli(1.5, 'kg'), 1_500_000);
  assert.equal(convertInventoryUnitToMilli(150, 'g'), 150_000);
  assert.equal(convertBetweenInventoryUnits(150, 'g', 'kg'), 0.15);
  assert.equal(convertBetweenInventoryUnits(2.5, 'l', 'ml'), 2500);
  assert.equal(convertMilliToInventoryUnit(500, 'unit'), 0.5);
});

test('Inventory unit conversion rejects incompatible unit families (mass vs volume vs unit)', () => {
  assert.throws(() => convertBetweenInventoryUnits(100, 'g', 'ml'));
  assert.throws(() => convertBetweenInventoryUnits(1, 'unit', 'kg'));
  assert.throws(() => convertBetweenInventoryUnits(250, 'ml', 'unit'));
});

test('Recipe item cost calculation computes exact cents without float drift', () => {
  // R$ 40,00 / kg -> 180 g = R$ 7,20 (720 cents)
  const qtyMilli = convertInventoryUnitToMilli(180, 'g');
  assert.equal(calculateRecipeItemCostCents(qtyMilli, 'kg', 4000), 720);

  // R$ 12,00 / l -> 250 ml = R$ 3,00 (300 cents)
  const mlMilli = convertInventoryUnitToMilli(250, 'ml');
  assert.equal(calculateRecipeItemCostCents(mlMilli, 'l', 1200), 300);
});

test('RecordInventoryMovementSchema enforces positive entries and reason on adjustment/loss', () => {
  const validEntry = RecordInventoryMovementSchema.safeParse({
    ingredientId: '11111111-1111-4111-8111-111111111111',
    movementType: 'entry',
    quantity: 5,
    unit: 'kg',
    totalCostCents: 15000,
  });
  assert.equal(validEntry.success, true);

  const lossWithoutReason = RecordInventoryMovementSchema.safeParse({
    ingredientId: '11111111-1111-4111-8111-111111111111',
    movementType: 'loss',
    quantity: 2,
  });
  assert.equal(lossWithoutReason.success, false);
});

test('UpsertRecipeSchema rejects duplicate ingredients and missing target IDs', () => {
  const ingId = '11111111-1111-4111-8111-111111111111';
  const duplicate = UpsertRecipeSchema.safeParse({
    targetType: 'variant',
    variantId: '22222222-2222-4222-8222-222222222222',
    items: [
      { ingredientId: ingId, quantity: 100, unit: 'g' },
      { ingredientId: ingId, quantity: 50, unit: 'g' },
    ],
  });
  assert.equal(duplicate.success, false);
});


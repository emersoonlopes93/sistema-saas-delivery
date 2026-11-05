import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateCatalogPrice, InvalidCatalogSelection, PricedGroup } from './modules/catalog/catalog-pricing.js';

const group: PricedGroup = { id: 'g', min_quantity: 1, max_quantity: 4, free_quantity: 2, max_per_option: 3, active: true, options: [
  { id: 'a', price_cents: 150, max_quantity: null, active: true },
  { id: 'b', price_cents: 300, max_quantity: 2, active: true },
  { id: 'c', price_cents: 100, max_quantity: null, active: false },
] };
test('pricing uses integer cents and deterministic free units independent of client order', () => {
  const result = calculateCatalogPrice(1299, [group], [{ optionId: 'b', quantity: 2 }, { optionId: 'a', quantity: 2 }]);
  assert.deepEqual(result, { currency: 'BRL', baseCents: 1299, extrasCents: 600, totalCents: 1899 });
  assert.deepEqual(calculateCatalogPrice(1299, [group], [{ optionId: 'a', quantity: 2 }, { optionId: 'b', quantity: 2 }]), result);
});
test('pricing rejects missing required selections, excess, unavailable and foreign options', () => {
  for (const selection of [[], [{optionId:'a',quantity:4}], [{optionId:'c',quantity:1}], [{optionId:'foreign',quantity:1}], [{optionId:'a',quantity:1},{optionId:'a',quantity:1}]]) {
    assert.throws(() => calculateCatalogPrice(100, [group], selection), InvalidCatalogSelection);
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { catalogPriceLabel } from './catalog-price.js';
test('catalog minimum labels preserve tri-state compatibility and reject missing prices', () => {
  assert.match(catalogPriceLabel(1200, true), /^A partir de /);
  assert.doesNotMatch(catalogPriceLabel(1200, false), /^A partir de /);
  for (const state of [null, undefined]) assert.match(catalogPriceLabel(1200, state), /^A partir de /);
  for (const price of [null, undefined, NaN, Infinity, -1, '1200']) assert.equal(catalogPriceLabel(price), 'Preço indisponível');
  assert.match(catalogPriceLabel(0, false), /0,00/);
});

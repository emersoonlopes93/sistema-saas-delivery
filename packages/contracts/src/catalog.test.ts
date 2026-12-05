import assert from 'node:assert/strict';
import test from 'node:test';
import { createVariantInputSchema, variantInputSchema } from './catalog.js';

test('variant creation accepts an optional stable UUID without changing legacy defaults', () => {
  const legacy = createVariantInputSchema.parse({ name: 'Padrão', price_cents: 1000 });
  assert.equal(legacy.id, undefined);
  assert.equal(legacy.active, true);
  assert.equal(legacy.position, 0);

  const id = '33333333-3333-4333-8333-333333333333';
  assert.equal(createVariantInputSchema.parse({ id, name: 'Padrão', price_cents: 1000 }).id, id);
});

test('variant update does not accept a creation identity', () => {
  assert.throws(() => variantInputSchema.parse({
    id: '33333333-3333-4333-8333-333333333333',
    name: 'Padrão',
    price_cents: 1000,
  }));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { customersQuerySchema } from './customers.js';

test('customers contracts - query schema applies standard defaults', () => {
  const parsed = customersQuerySchema.parse({});
  assert.equal(parsed.limit, 20);
  assert.equal(parsed.offset, 0);
  assert.equal(parsed.period, 'all');
  assert.equal(parsed.frequency, 'all');
  assert.equal(parsed.search, undefined);
});

test('customers contracts - accepts valid filters and coerces query params', () => {
  const parsed = customersQuerySchema.parse({
    limit: '30',
    offset: '15',
    search: '  João da Silva  ',
    period: '30d',
    frequency: 'recurrent',
  });

  assert.equal(parsed.limit, 30);
  assert.equal(parsed.offset, 15);
  assert.equal(parsed.search, 'João da Silva');
  assert.equal(parsed.period, '30d');
  assert.equal(parsed.frequency, 'recurrent');
});

test('customers contracts - rejects invalid pagination bounds and bad enum filters', () => {
  assert.throws(() => customersQuerySchema.parse({ limit: 0 }));
  assert.throws(() => customersQuerySchema.parse({ limit: 101 }));
  assert.throws(() => customersQuerySchema.parse({ offset: -1 }));
  assert.throws(() => customersQuerySchema.parse({ period: 'invalid_period' }));
  assert.throws(() => customersQuerySchema.parse({ frequency: 'unknown_freq' }));
});


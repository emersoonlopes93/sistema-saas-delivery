import test from 'node:test';
import assert from 'node:assert/strict';
import {
  nine9foodFinancialAuthorizationRequestSchema,
  nine9foodFinancialListQuerySchema,
  nine9foodFinancialSyncRequestSchema,
} from './nine9food-financial.js';

test('nine9foodFinancialSyncRequestSchema validates date ordering', () => {
  const valid = nine9foodFinancialSyncRequestSchema.safeParse({
    startDate: '2026-11-01',
    endDate: '2026-11-15',
  });
  assert.equal(valid.success, true);

  const inverted = nine9foodFinancialSyncRequestSchema.safeParse({
    startDate: '2026-11-20',
    endDate: '2026-11-15',
  });
  assert.equal(inverted.success, false);
});

test('nine9foodFinancialAuthorizationRequestSchema validates explicit flags', () => {
  const ok = nine9foodFinancialAuthorizationRequestSchema.safeParse({
    financialApiEnabled: true,
    financialApiAuthorized: true,
    financialContractVersion: 'v3',
  });
  assert.equal(ok.success, true);
});

test('nine9foodFinancialListQuerySchema validates orderType and booleans', () => {
  const ok = nine9foodFinancialListQuerySchema.safeParse({
    orderType: '2',
    unlinkedOnly: 'true',
    limit: '50',
  });
  assert.equal(ok.success, true);
  if (ok.success) {
    assert.equal(ok.data.orderType, 2);
    assert.equal(ok.data.unlinkedOnly, true);
    assert.equal(ok.data.limit, 50);
  }

  const invalidType = nine9foodFinancialListQuerySchema.safeParse({
    orderType: '99',
  });
  assert.equal(invalidType.success, false);
});


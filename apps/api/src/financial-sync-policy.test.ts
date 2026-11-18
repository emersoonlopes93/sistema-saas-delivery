import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFinancialSync, FinancialSyncRequest } from './modules/integrations/financial-sync-policy.js';
const request: FinancialSyncRequest = { tenantId: 'tenant-a', storeId: 'store-a', connectionId: 'connection-a', trigger: 'order_activity', nowMs: Date.parse('2026-11-17T12:00:00Z'), lookbackDays: 3, cadenceMs: 900_000 };
const evidence = { enabled: true, contractVersion: 'synthetic-test-contract', applicationAuthorized: true, storeAuthorized: true, maxWindowDays: 31 };
test('financial API planner is disabled by default and requires separate application/store evidence', () => {
  assert.equal(planFinancialSync(request).status, 'disabled');
  assert.equal(planFinancialSync(request, { enabled: true }).status, 'authorization_required');
  assert.equal(planFinancialSync(request, { ...evidence, storeAuthorized: false }).status, 'authorization_required');
});
test('synthetic authorized plans coalesce activity and isolate tenant, store and connection', () => {
  const first = planFinancialSync(request, evidence);
  assert.equal(first.status, 'planned');
  if (first.status !== 'planned') return;
  assert.equal(first.startDate, '2026-11-15'); assert.equal(first.endDate, '2026-11-17');
  const same = planFinancialSync({ ...request, nowMs: request.nowMs + 1000 }, evidence);
  assert.equal(same.status === 'planned' && same.coalescingKey, first.coalescingKey);
  for (const field of ['tenantId', 'storeId', 'connectionId'] as const) {
    const other = planFinancialSync({ ...request, [field]: 'other' }, evidence);
    assert.notEqual(other.status === 'planned' && other.coalescingKey, first.coalescingKey);
  }
  assert.throws(() => planFinancialSync({ ...request, lookbackDays: 32 }, evidence));
});

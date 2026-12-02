import test from 'node:test';
import assert from 'node:assert/strict';
import { BrandingContextGuard } from './branding-context-guard.js';

test('BrandingContextGuard: rejects delayed responses across A -> B -> A store switches', async () => {
  const guard = new BrandingContextGuard();
  const revoked: string[] = [];
  const applied: string[] = [];

  guard.switchContext('t1', 'store-a');
  const opA1 = guard.beginOperation('t1', 'store-a');
  assert.equal(guard.isOperationActive(opA1), true);

  guard.switchContext('t1', 'store-b');
  assert.equal(guard.isOperationActive(opA1), false);
  guard.switchContext('t1', 'store-a');
  assert.equal(guard.isOperationActive(opA1), false, 'Old Store A op must stay invalid after A -> B -> A');
  assert.equal(guard.isContextActive(opA1.epoch, opA1.ctxKey), false);

  const staleUrl = 'blob:stale-a1';
  if (!guard.isOperationActive(opA1)) {
    revoked.push(staleUrl);
  } else {
    applied.push('stale');
  }

  const opA2 = guard.beginOperation('t1', 'store-a');
  assert.equal(guard.isOperationActive(opA2), true);
  if (guard.isOperationActive(opA2)) {
    applied.push('fresh-a2');
  }

  assert.deepEqual(revoked, ['blob:stale-a1']);
  assert.deepEqual(applied, ['fresh-a2']);
});

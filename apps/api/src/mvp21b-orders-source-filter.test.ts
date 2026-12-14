import test from 'node:test';
import assert from 'node:assert/strict';
import { OrdersService } from './modules/orders/orders.service.js';
import { buildOrderSourceExpression, isOrderCursor, isOrderSourceFilter } from './modules/orders/order-source-filter.js';

type Call = [string, ...unknown[]];

function recordingDb(rows: unknown[], total: number) {
  const calls: Call[] = [];
  const builder: any = new Proxy(
    {},
    {
      get(_t, prop: string) {
        if (prop === 'then') return undefined;
        return (...args: unknown[]) => {
          calls.push([prop, ...args]);
          if (prop === 'range') return Promise.resolve({ data: rows, error: null, count: total });
          return builder;
        };
      },
    },
  );
  return { db: { from: (table: string) => { calls.push(['from', table]); return builder; } }, calls };
}

function service(db: unknown) {
  const svc: any = Object.create(OrdersService.prototype);
  svc.supabase = { getAdminClient: () => db };
  return svc as OrdersService;
}

test('validates the channel whitelist', () => {
  for (const ok of ['storefront', 'pos', 'ifood', '99food', 'marketplace']) assert.equal(isOrderSourceFilter(ok), true);
  for (const bad of ['', 'IFOOD', 'x,y', 'source.eq.pos)', undefined, 1]) assert.equal(isOrderSourceFilter(bad), false);
});

test('marketplace channels match source or external_provider', () => {
  assert.deepEqual(buildOrderSourceExpression('ifood'), { or: 'source.eq.ifood,external_provider.eq.ifood' });
  assert.deepEqual(buildOrderSourceExpression('99food'), { or: 'source.eq.99food,external_provider.eq.99food' });
  assert.deepEqual(buildOrderSourceExpression('pos'), { column: 'source', value: 'pos' });
  assert.ok('or' in buildOrderSourceExpression('marketplace'));
});

test('regression: channel filter is applied on the server before pagination and stays tenant/store scoped', async () => {
  const { db, calls } = recordingDb([{ id: 'o1', source: '99food', operational_status: 'pending' }], 1);
  const result = await service(db).listAdmin('tenant-1', 'store-1', {
    limit: 100,
    offset: 0,
    activeOnly: true,
    source: '99food',
  });
  assert.equal(result.total, 1);
  const names = calls.map((c) => c[0]);
  assert.ok(names.indexOf('or') > -1 && names.indexOf('or') < names.indexOf('range'));
  assert.deepEqual(calls.find((c) => c[0] === 'or'), ['or', 'source.eq.99food,external_provider.eq.99food']);
  assert.ok(calls.some((c) => c[0] === 'eq' && c[1] === 'tenant_id' && c[2] === 'tenant-1'));
  assert.ok(calls.some((c) => c[0] === 'eq' && c[1] === 'store_id' && c[2] === 'store-1'));
  assert.deepEqual(calls.find((c) => c[0] === 'range'), ['range', 0, 99]);
  assert.deepEqual(calls.find((c) => c[0] === 'select')?.[2], { count: 'exact' });
});

test('without channel no channel filter is applied (all channels listed)', async () => {
  const { db, calls } = recordingDb([], 0);
  await service(db).listAdmin('t', 's', { limit: 30, offset: 0, activeOnly: true });
  assert.equal(calls.some((c) => c[0] === 'or'), false);
});

test('cursor rejects malformed or injected values and preserves marketplace and context filters', async () => {
  const beforeCreatedAt = '2026-12-10T12:00:00.123456+00:00';
  const beforeId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  assert.equal(isOrderCursor(beforeCreatedAt, beforeId), true);
  assert.equal(isOrderCursor(beforeCreatedAt + ',id.gt.x', beforeId), false);
  assert.equal(isOrderCursor(beforeCreatedAt, 'x)'), false);
  assert.equal(isOrderCursor(undefined, beforeId), false);
  const { db, calls } = recordingDb([], 0);
  await service(db).listAdmin('tenant-1', 'store-1', { limit: 100, offset: 0, activeOnly: true, source: '99food', beforeCreatedAt, beforeId });
  assert.deepEqual(calls.find(c => c[0] === 'or'), ['or', `and(or(source.eq.99food,external_provider.eq.99food),or(created_at.lt.${beforeCreatedAt},and(created_at.eq.${beforeCreatedAt},id.lt.${beforeId})))`]);
  assert.ok(calls.some(c => c[0] === 'eq' && c[1] === 'tenant_id' && c[2] === 'tenant-1'));
  assert.ok(calls.some(c => c[0] === 'eq' && c[1] === 'store_id' && c[2] === 'store-1'));
  assert.deepEqual(calls.filter(c => c[0] === 'order').map(c => c[1]), ['created_at', 'id']);
  assert.equal(calls.find(c => c[0] === 'select')?.[2], undefined);
});

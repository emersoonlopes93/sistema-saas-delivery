import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CatalogService } from './modules/catalog/catalog.service.js';

test('image cleanup retains failures for bounded retries and never deletes referenced objects', async () => {
  const tenant = '00000000-0000-4000-8000-000000000001';
  const task: any = { id: 'task', object_path: `${tenant}/00000000-0000-4000-8000-000000000002/00000000-0000-4000-8000-000000000003.png`, tenant_id: tenant, state: 'pending', attempts: 0, next_attempt_at: '2020-01-01T00:00:00.000Z' };
  let referenced = true; let removed = 0;
  const db: any = {
    storage: { from: () => ({ remove: async () => { removed++; return { error: { message: 'Storage unavailable' } }; } }) },
    from(table: string) {
      const query: any = { select() { return this; }, eq() { return this; }, limit: async () => ({ data: referenced ? [{ id: 'product' }] : [], error: null }), maybeSingle: async () => ({ data: task, error: null }), update(value: any) { Object.assign(task, value); return this; }, then(resolve: any) { resolve({ error: null }); } };
      return query;
    },
  };
  const service = new CatalogService({ getAdminClient: () => db } as any);
  assert.deepEqual(await service.cleanupImage(tenant, 'task'), { state: 'referenced' });
  assert.equal(removed, 0);
  referenced = false; task.state = 'pending';
  assert.deepEqual(await service.cleanupImage(tenant, 'task'), { state: 'pending' });
  assert.equal(task.attempts, 1); assert.equal(removed, 1);
  task.attempts = 4; task.next_attempt_at = '2020-01-01T00:00:00.000Z';
  assert.deepEqual(await service.cleanupImage(tenant, 'task'), { state: 'failed' });
  assert.equal(task.attempts, 5);
  assert.deepEqual(await service.cleanupImage(tenant, 'task'), { state: 'failed' });
  assert.equal(removed, 2);
});

test('cleanup worker processes due tasks and skips overlapping runs', async () => {
  const query: any = { select() { return this; }, eq() { return this; }, lte() { return this; }, lt() { return this; }, order() { return this; }, limit: async () => ({ data: [{ id: 'a', tenant_id: 'tenant', attempts: 0, next_attempt_at: '2020-01-01' }], error: null }) };
  const service = new CatalogService({ getAdminClient: () => ({ from: () => query }) } as any);
  let calls = 0;
  (service as any).cleanupImage = async () => { calls++; await new Promise(resolve => setTimeout(resolve, 10)); };
  await Promise.all([service.processCleanupQueue(), service.processCleanupQueue()]);
  assert.equal(calls, 1);
});

test('orphan discovery returns a cursor and resumes after the bounded batch', async () => {
  const tenant = '00000000-0000-4000-8000-000000000001';
  const folder = '00000000-0000-4000-8000-000000000002';
  const db: any = {
    storage: { from: () => ({ list: async (path: string, args: { offset: number; limit: number }) => {
      if (path === tenant) return { data: args.offset === 0 ? [{ id: null, name: folder }] : [], error: null };
      const length = Math.min(args.limit, Math.max(0, 5100 - args.offset));
      return { data: Array.from({ length }, (_, i) => ({ id: 'object', name: `00000000-0000-4000-8000-${String(args.offset + i).padStart(12, '0')}.png` })), error: null };
    } }) },
    from: () => ({ select() { return this; }, in: async () => ({ data: [], error: null }), upsert() { return this; }, then(resolve: any) { resolve({ data: [], error: null }); } }),
  };
  // Supabase's upsert(...).select() is awaitable, as is select(...).in(...).
  db.from = (table: string) => table === 'catalog_products'
    ? { select() { return this; }, in: async () => ({ data: [], error: null }) }
    : { upsert: () => ({ select: async () => ({ data: [], error: null }) }) };
  const service = new CatalogService({ getAdminClient: () => db } as any);
  const first = await service.discoverOrphanImages(tenant);
  assert.equal(first.inspected, 5000); assert.deepEqual(first.nextCursor, { folderOffset: 0, fileOffset: 5000 });
  const second = await service.discoverOrphanImages(tenant, first.nextCursor!);
  assert.equal(second.inspected, 100); assert.equal(second.truncated, false);
});

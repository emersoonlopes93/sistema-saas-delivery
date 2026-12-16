import assert from 'node:assert/strict';
import test from 'node:test';
import { ConflictException } from '@nestjs/common';
import { PrintingService } from './modules/printing/printing.service.js';

function createSupabaseMock(overrides: {
  rpcResults?: Record<string, { data: any; error: any }>;
  tables?: Record<string, any[]>;
}) {
  const rpcCalls: Array<{ fn: string; params: any }> = [];
  const admin = {
    from(table: string) {
      const state: any = { table, filters: [], op: 'select', payload: null };
      const chain: any = {
        select() { return chain; },
        insert(payload: any) { state.op = 'insert'; state.payload = payload; return chain; },
        update(payload: any) { state.op = 'update'; state.payload = payload; return chain; },
        delete() { state.op = 'delete'; return chain; },
        eq(col: string, val: any) { state.filters.push({ col, val }); return chain; },
        in(col: string, vals: any[]) { state.filters.push({ col, vals }); return chain; },
        is(col: string, val: any) { state.filters.push({ col, val }); return chain; },
        gt(col: string, val: any) { state.filters.push({ col, val }); return chain; },
        neq() { return chain; },
        order() { return chain; },
        limit() { return chain; },
        async maybeSingle() {
          const rows = overrides.tables?.[table] ?? [];
          return { data: rows[0] ?? null, error: null };
        },
        async single() {
          const rows = overrides.tables?.[table] ?? [];
          return { data: rows[0] ?? { id: 'mock-id', ...state.payload, created_at: '2026-12-16T00:00:00Z', updated_at: '2026-12-16T00:00:00Z' }, error: null };
        },
        then(resolve: any) {
          const rows = overrides.tables?.[table] ?? [];
          resolve({ data: rows, error: null });
        },
      };
      return chain;
    },
    async rpc(fn: string, params: any) {
      rpcCalls.push({ fn, params });
      return overrides.rpcResults?.[fn] ?? { data: { ok: true }, error: null };
    },
  };
  return { getAdminClient: () => admin, rpcCalls };
}

test('PrintingService blocks normal retry for indeterminate jobs via retry_print_job RPC', async () => {
  const mock = createSupabaseMock({
    rpcResults: {
      retry_print_job: {
        data: null,
        error: { message: 'print_job_indeterminate_retry_blocked' },
      },
    },
  });
  const service = new PrintingService(mock as any);
  await assert.rejects(
    () => service.retryFailedJob('t-1', 's-1', 'job-1', 'u-1'),
    (err: any) => err instanceof ConflictException,
  );
});

test('PrintingService calls authorize_print_job_dispatch and reconcile_print_job_completion with agent scope', async () => {
  const mock = createSupabaseMock({
    rpcResults: {
      authorize_print_job_dispatch: { data: { ok: true, alreadyAuthorized: false }, error: null },
      reconcile_print_job_completion: { data: { ok: true, status: 'completed' }, error: null },
    },
  });
  const service = new PrintingService(mock as any);
  const agent = {
    id: 'ag-1',
    tenantId: 't-1',
    storeId: 's-1',
    name: 'Android',
    agentType: 'android_mobile' as const,
    allowedTransports: ['bluetooth_classic' as const],
    ownerUserId: 'u-1',
    deviceInstallationId: null,
  };

  const authRes = await service.authorizeDispatchByAgent(agent, 'job-1', {
    leaseToken: 'lease-12345678',
    attemptNumber: 1,
    printerId: 'pr-1',
    payloadSha256: 'a'.repeat(64),
  });
  assert.equal(authRes.ok, true);

  const recRes = await service.reconcileJobByAgent(agent, 'job-1', {
    attemptNumber: 1,
    leaseToken: 'lease-12345678',
    deliveryConfirmation: 'device_handoff',
  });
  assert.equal(recRes.status, 'completed');
  assert.equal(mock.rpcCalls[0].fn, 'authorize_print_job_dispatch');
  assert.equal(mock.rpcCalls[1].fn, 'reconcile_print_job_completion');
});

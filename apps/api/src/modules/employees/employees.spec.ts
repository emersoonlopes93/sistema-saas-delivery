import assert from 'node:assert/strict';
import test from 'node:test';
import { ForbiddenException, InternalServerErrorException } from '@nestjs/common';
import { FinanceService } from '../finance/finance.service.js';
import { EmployeesService } from './employees.service.js';

function createMockDb(handlers: Record<string, (state: any) => any>) {
  return {
    from(table: string) {
      const state: any = { table, filters: [] };
      const chain: any = {
        select: () => chain,
        eq: (c: string, v: any) => { state.filters.push(['eq', c, v]); return chain; },
        neq: (c: string, v: any) => { state.filters.push(['neq', c, v]); return chain; },
        in: (c: string, v: any) => { state.filters.push(['in', c, v]); return chain; },
        is: (c: string, v: any) => { state.filters.push(['is', c, v]); return chain; },
        gte: () => chain,
        lte: () => chain,
        lt: () => chain,
        order: () => chain,
        maybeSingle: async () => handlers[table]?.({ ...state, mode: 'maybeSingle' }) ?? { data: null, error: null },
        then: (resolve: any, reject: any) => Promise.resolve(handlers[table]?.({ ...state, mode: 'list' }) ?? { data: [], error: null }).then(resolve, reject),
      };
      return chain;
    },
    rpc: async () => ({ data: null, error: null }),
  };
}

test('FinanceService blocks non-privileged roles from viewing employee payables', async () => {
  const db = createMockDb({
    stores: () => ({ data: { settings: { timezone: 'America/Sao_Paulo' } }, error: null }),
    finance_payables: () => ({
      data: {
        id: 'p1',
        store_id: 's1',
        category_id: 'c1',
        supplier_name: 'Maria Silva',
        description: 'Acerto semanal',
        amount_cents: 40000,
        paid_amount_cents: 0,
        competence_date: '2026-12-05',
        due_date: '2026-12-07',
        status: 'open',
        employee_settlement_id: 'set-1',
        employee_advance_id: null,
        finance_categories: { name: 'Salários', dre_group: 'operating_expense' },
      },
      error: null,
    }),
  });
  const service = new FinanceService({ getAdminClient: () => db } as any);

  await assert.rejects(
    () => service.getPayableDetail('t1', 's1', 'p1', { canViewEmployeeComp: false }),
    ForbiddenException,
  );
  await assert.rejects(
    () => service.settlePayable('t1', 's1', 'p1', 'u1', {
      amountCents: 40000,
      paymentMethod: 'pix',
      idempotencyKey: '11111111-1111-4111-8111-111111111111',
    }, { canManageEmployeePayments: false }),
    ForbiddenException,
  );
  await assert.rejects(
    () => service.cancelPayable('t1', 's1', 'p1', 'u1', { reason: 'teste' }, { canManageEmployeePayments: false }),
    ForbiddenException,
  );
});

test('FinanceService redacts nominal employee descriptions in getCashFlow while keeping totals', async () => {
  const db = createMockDb({
    stores: () => ({ data: { settings: { timezone: 'America/Sao_Paulo' } }, error: null }),
    finance_payable_settlements: () => ({
      data: [{
        id: 'ps-1',
        payable_id: 'p1',
        amount_cents: 40000,
        payment_method: 'pix',
        settled_at: '2026-12-07T15:00:00Z',
        finance_payables: {
          supplier_name: 'Maria Silva',
          description: 'Acerto semanal',
          employee_settlement_id: 'set-1',
          employee_advance_id: null,
        },
      }],
      error: null,
    }),
  });
  const service = new FinanceService({ getAdminClient: () => db } as any);

  const redacted = await service.getCashFlow('t1', 's1', { period: '30d' }, new Date(), { canViewEmployeeComp: false });
  assert.equal(redacted.summary.realizedOutflowsCents, 40000);
  assert.equal(redacted.entries[0].description.includes('Maria Silva'), false);

  const full = await service.getCashFlow('t1', 's1', { period: '30d' }, new Date(), { canViewEmployeeComp: true });
  assert.equal(full.entries[0].description.includes('Maria Silva'), true);
});

test('EmployeesService.resolveActiveRule ignores future/expired/other-store rules', () => {
  const svc = new EmployeesService({ getAdminClient: () => ({}) } as any) as any;
  const rules = [
    { id: 'future', storeId: null, active: true, validFrom: '2099-01-01', validTo: null },
    { id: 'expired', storeId: null, active: true, validFrom: '2020-01-01', validTo: '2021-01-01' },
    { id: 'other-store', storeId: 's2', active: true, validFrom: '2026-01-01', validTo: null },
    { id: 'tenant-default', storeId: null, active: true, validFrom: '2026-01-01', validTo: null },
    { id: 'store-specific', storeId: 's1', active: true, validFrom: '2026-06-01', validTo: null },
  ];
  assert.equal(svc.resolveActiveRule(rules, 's1', '2026-12-26')?.id, 'store-specific');
  assert.equal(svc.resolveActiveRule(rules.filter((r) => r.id !== 'store-specific'), 's1', '2026-12-26')?.id, 'tenant-default');
});

test('FinanceService.getDre throws when employee_settlements query fails', async () => {
  const db = createMockDb({
    stores: () => ({ data: { settings: { timezone: 'America/Sao_Paulo' } }, error: null }),
    order_financial_projections: () => ({ data: [], error: null }),
    finance_manual_receivables: () => ({ data: [], error: null }),
    finance_payables: () => ({ data: [], error: null }),
    employee_settlements: () => ({ data: null, error: { message: 'boom' } }),
  });
  const service = new FinanceService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => service.getDre('t1', 's1', { period: '30d' }),
    InternalServerErrorException,
  );
});

test('FinanceService.settlePayable and cancelPayable fail closed on lookup error without calling RPC', async () => {
  let rpcCalled = false;
  const db = {
    ...createMockDb({
      finance_payables: () => ({ data: null, error: { message: 'lookup_failed' } }),
    }),
    rpc: async () => { rpcCalled = true; return { data: null, error: null }; },
  };
  const service = new FinanceService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => service.settlePayable('t1', 's1', 'p1', 'u1', {
      amountCents: 1000,
      paymentMethod: 'pix',
      idempotencyKey: '11111111-1111-4111-8111-111111111111',
    }, { canManageEmployeePayments: false }),
    InternalServerErrorException,
  );
  await assert.rejects(
    () => service.cancelPayable('t1', 's1', 'p1', 'u1', { reason: 'teste' }, { canManageEmployeePayments: false }),
    InternalServerErrorException,
  );
  assert.equal(rpcCalled, false, 'RPC must never be called when payable lookup fails');
});

test('FinanceService.listPayables keeps aggregate totals while hiding nominal employee rows', async () => {
  const db = createMockDb({
    stores: () => ({ data: { settings: { timezone: 'America/Sao_Paulo' } }, error: null }),
    finance_payables: () => ({
      data: [
        {
          id: 'p-sup',
          store_id: 's1',
          category_id: 'c1',
          supplier_name: 'Fornecedor X',
          description: 'Energia',
          amount_cents: 10000,
          paid_amount_cents: 0,
          competence_date: '2026-12-01',
          due_date: '2099-01-01',
          status: 'open',
          employee_settlement_id: null,
          employee_advance_id: null,
          finance_categories: { name: 'Energia', dre_group: 'operating_expense' },
        },
        {
          id: 'p-emp',
          store_id: 's1',
          category_id: 'c2',
          supplier_name: 'Maria Silva',
          description: 'Acerto semanal',
          amount_cents: 40000,
          paid_amount_cents: 15000,
          competence_date: '2026-12-05',
          due_date: '2099-01-01',
          status: 'partially_paid',
          employee_settlement_id: 'set-1',
          employee_advance_id: null,
          finance_categories: { name: 'Salários', dre_group: 'operating_expense' },
        },
      ],
      error: null,
    }),
  });
  const service = new FinanceService({ getAdminClient: () => db } as any);

  const restricted = await service.listPayables(
    't1',
    's1',
    { status: 'all', limit: 50, offset: 0 },
    { canViewEmployeeComp: false },
  );
  assert.equal(restricted.items.length, 1);
  assert.equal(restricted.items[0].supplierName, 'Fornecedor X');
  assert.equal(restricted.overview.openTotalCents, 35000);
  assert.equal(restricted.overview.paidTotalCents, 15000);

  const owner = await service.listPayables(
    't1',
    's1',
    { status: 'all', limit: 50, offset: 0 },
    { canViewEmployeeComp: true },
  );
  assert.equal(owner.items.length, 2);
  assert.equal(owner.overview.openTotalCents, 35000);
});

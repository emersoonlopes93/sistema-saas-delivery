import test from 'node:test';
import assert from 'node:assert/strict';
import { PaymentsService } from './modules/payments/payments.service.js';
import { CashService } from './modules/cash/cash.service.js';

function createMockSupabase(options: {
  orders?: any[];
  paymentRecords?: any[];
  paymentCharges?: any[];
  cashSessions?: any[];
  cashMovements?: any[];
  paymentEvents?: any[];
  rpcResponses?: Record<string, (args: any) => Promise<{ data: any; error: any }>>;
}) {
  const orders = options.orders || [];
  const paymentRecords = options.paymentRecords || [];
  const cashSessions = options.cashSessions || [];
  const cashMovements = options.cashMovements || [];
  const paymentEvents = options.paymentEvents || [];
  const rpcs = options.rpcResponses || {};

  return {
    getAdminClient: () => ({
      rpc: (fnName: string, args: any) => {
        if (rpcs[fnName]) {
          return rpcs[fnName](args);
        }
        if (fnName === 'get_cash_session_metrics') {
          const sess = cashSessions.find(s => s.id === args.p_session_id && s.tenant_id === args.p_tenant_id && s.store_id === args.p_store_id);
          const evts = paymentEvents.filter(e => e.cash_session_id === args.p_session_id && e.tenant_id === args.p_tenant_id && e.store_id === args.p_store_id);
          const movs = cashMovements.filter(m => m.cash_session_id === args.p_session_id && m.tenant_id === args.p_tenant_id && m.store_id === args.p_store_id);

          let cashSales = 0, cashRefunds = 0, pixSales = 0, cardSales = 0, supplies = 0, bleeds = 0;
          for (const ev of evts) {
            if (ev.action === 'confirm') {
              if (ev.method === 'cash') cashSales += Number(ev.amount_cents || 0);
              if (ev.method === 'pix') pixSales += Number(ev.amount_cents || 0);
              if (ev.method === 'card') cardSales += Number(ev.amount_cents || 0);
            } else if (ev.action === 'refund' && ev.method === 'cash') {
              cashRefunds += Number(ev.amount_cents || 0);
            }
          }
          for (const m of movs) {
            if (m.type === 'supply') supplies += Number(m.amount_cents || 0);
            if (m.type === 'bleed') bleeds += Number(m.amount_cents || 0);
          }
          const opening = Number(sess?.opening_balance_cents || 0);
          const expected = opening + cashSales - cashRefunds + supplies - bleeds;
          const current = sess?.status === 'closed' && sess?.closing_balance_cents != null ? Number(sess.closing_balance_cents) : expected;

          return Promise.resolve({
            data: {
              cashSalesCents: cashSales,
              cashRefundsCents: cashRefunds,
              pixSalesCents: pixSales,
              cardSalesCents: cardSales,
              suppliesCents: supplies,
              bleedsCents: bleeds,
              openingBalanceCents: opening,
              expectedBalanceCents: expected,
              currentBalanceCents: current,
            },
            error: null,
          });
        }
        return Promise.resolve({ data: null, error: { message: `Unhandled mock RPC: ${fnName}` } });
      },
      from: (table: string) => {
        const filters: Record<string, any> = {};
        let inFilter: { field: string; vals: any[] } | null = null;
        let rangeSlice: [number, number] | null = null;
        let gteFilter: { field: string; val: any } | null = null;

        const getSource = () => {
          if (table === 'orders') return orders;
          if (table === 'payment_records') return paymentRecords;
          if (table === 'payment_charges') return options.paymentCharges || [];
          if (table === 'cash_sessions') return cashSessions;
          if (table === 'cash_movements') return cashMovements;
          if (table === 'payment_events') return paymentEvents;
          if (table === 'profiles') return [];
          return [];
        };

        const execute = () => {
          let rows = getSource().filter(row => {
            const matchEq = Object.entries(filters).every(([k, v]) => row[k] === v);
            const matchGte = gteFilter ? row[gteFilter.field] >= gteFilter.val : true;
            const matchIn = inFilter ? inFilter.vals.includes(row[inFilter.field]) : true;
            return matchEq && matchGte && matchIn;
          });

          if (rangeSlice) {
            rows = rows.slice(rangeSlice[0], rangeSlice[1] + 1);
          }

          return { data: rows, error: null, count: rows.length };
        };

        const builder: any = {
          select: () => builder,
          eq: (field: string, val: any) => {
            filters[field] = val;
            return builder;
          },
          in: (field: string, vals: any[]) => {
            inFilter = { field, vals };
            return builder;
          },
          gte: (field: string, val: any) => {
            gteFilter = { field, val };
            return builder;
          },
          order: () => builder,
          range: (from: number, to: number) => {
            rangeSlice = [from, to];
            return Promise.resolve(execute());
          },
          maybeSingle: () => {
            const res = execute();
            return Promise.resolve({ data: res.data[0] || null, error: null });
          },
          then: (resolve: any, reject: any) => {
            return Promise.resolve(execute()).then(resolve, reject);
          },
        };
        return builder;
      },
    }),
  } as any;
}

test('PaymentsService.listAdmin: lists payments, calculates overview metrics, and separates cash, pix and card', async () => {
  const tenantId = 't-tenant-1';
  const storeId = 's-store-1';

  const mockOrders = [
    {
      id: 'ord-1',
      tenant_id: tenantId,
      store_id: storeId,
      order_number: 101,
      customer_name: 'Ana Silva',
      customer_phone: '11988880001',
      fulfillment_type: 'delivery',
      operational_status: 'delivered',
      total_cents: 5000,
      payment_method: 'cash',
      payment_status: 'paid',
      created_at: '2026-11-12T10:00:00Z',
      updated_at: '2026-11-12T10:30:00Z',
      payment_records: [{ id: 'pr-1', status: 'paid', amount_cents: 5000 }],
    },
    {
      id: 'ord-2',
      tenant_id: tenantId,
      store_id: storeId,
      order_number: 102,
      customer_name: 'Bruno Souza',
      customer_phone: '11988880002',
      fulfillment_type: 'pickup',
      operational_status: 'ready',
      total_cents: 3500,
      payment_method: 'pix',
      payment_status: 'paid',
      created_at: '2026-11-12T11:00:00Z',
      updated_at: '2026-11-12T11:05:00Z',
      payment_records: [{ id: 'pr-2', status: 'paid', amount_cents: 3500 }],
    },
    {
      id: 'ord-3',
      tenant_id: tenantId,
      store_id: storeId,
      order_number: 103,
      customer_name: 'Carlos Dias',
      customer_phone: '11988880003',
      fulfillment_type: 'delivery',
      operational_status: 'pending',
      total_cents: 4000,
      payment_method: 'card',
      payment_status: 'pending',
      created_at: '2026-11-12T12:00:00Z',
      updated_at: '2026-11-12T12:00:00Z',
      payment_records: [{ id: 'pr-3', status: 'pending', amount_cents: 4000 }],
    },
    {
      id: 'ord-4',
      tenant_id: tenantId,
      store_id: storeId,
      order_number: 104,
      customer_name: 'Daniel Lima',
      customer_phone: '11988880004',
      fulfillment_type: 'delivery',
      operational_status: 'canceled',
      total_cents: 2500,
      payment_method: 'pix',
      payment_status: 'refunded',
      created_at: '2026-11-12T09:00:00Z',
      updated_at: '2026-11-12T09:30:00Z',
      payment_records: [{ id: 'pr-4', status: 'refunded', amount_cents: 2500 }],
    },
  ];

  const service = new PaymentsService(
    createMockSupabase({ orders: mockOrders }),
  );

  const res = await service.listAdmin(tenantId, storeId, {
    limit: 20,
    offset: 0,
    status: 'all',
    method: 'all',
    period: 'all',
  });

  assert.equal(res.total, 4);
  assert.equal(res.metrics.paidCount, 2);
  assert.equal(res.metrics.paidTotalCents, 8500); // 5000 + 3500
  assert.equal(res.metrics.pendingCount, 1);
  assert.equal(res.metrics.pendingTotalCents, 4000);
  assert.equal(res.metrics.refundedCount, 1);
  assert.equal(res.metrics.refundedTotalCents, 2500);
  assert.equal(res.metrics.cashPaidCents, 5000);
  assert.equal(res.metrics.pixPaidCents, 3500);
  assert.equal(res.metrics.cardPaidCents, 0);
});

test('PaymentsService.confirmPayment: invokes transactional RPC and maps conflicts', async () => {
  const tenantId = 't-tenant-1';
  const storeId = 's-store-1';
  const orderId = 'ord-101';
  const actorId = 'u-operator-1';

  let calledWith: any = null;
  const mockSupabase = createMockSupabase({
    rpcResponses: {
      confirm_order_payment: async (args) => {
        calledWith = args;
        if (args.p_order_id === 'ord-already-paid') {
          return { data: null, error: { code: 'PT409', message: 'payment_already_confirmed' } };
        }
        if (args.p_order_id === 'ord-no-cash-box') {
          return { data: null, error: { message: 'cash_session_required' } };
        }
        return {
          data: {
            orderId: args.p_order_id,
            paymentStatus: 'paid',
            amountCents: 5000,
            replayed: false,
          },
          error: null,
        };
      },
    },
  });

  const service = new PaymentsService(mockSupabase);

  // 1. Confirmação com sucesso
  const res = await service.confirmPayment(tenantId, storeId, orderId, actorId, {
    proofReference: 'COMP-7788',
  });
  assert.equal(res.paymentStatus, 'paid');
  assert.equal(calledWith.p_tenant_id, tenantId);
  assert.equal(calledWith.p_store_id, storeId);
  assert.equal(calledWith.p_actor_id, actorId);
  assert.equal(calledWith.p_proof_reference, 'COMP-7788');

  // 2. Conflito: já pago -> ConflictException (409)
  await assert.rejects(
    () => service.confirmPayment(tenantId, storeId, 'ord-already-paid', actorId, {}),
    { name: 'ConflictException' },
  );

  // 3. Regra de caixa: pagamento em dinheiro sem caixa aberto -> BadRequestException
  await assert.rejects(
    () => service.confirmPayment(tenantId, storeId, 'ord-no-cash-box', actorId, {}),
    { name: 'BadRequestException' },
  );
});

test('PaymentsService.recordRefund: validates prior paid status and records refund', async () => {
  const tenantId = 't-tenant-1';
  const storeId = 's-store-1';
  const actorId = 'u-operator-1';

  const mockSupabase = createMockSupabase({
    rpcResponses: {
      refund_order_payment: async (args) => {
        if (args.p_order_id === 'ord-unpaid') {
          return { data: null, error: { code: 'PT409', message: 'cannot_refund_unpaid_order' } };
        }
        return {
          data: {
            orderId: args.p_order_id,
            paymentStatus: 'refunded',
            amountCents: 6000,
          },
          error: null,
        };
      },
    },
  });

  const service = new PaymentsService(mockSupabase);

  // 1. Sucesso no estorno
  const res = await service.recordRefund(tenantId, storeId, 'ord-paid-1', actorId, {
    reason: 'Cliente cancelou e solicitou estorno',
  });
  assert.equal(res.paymentStatus, 'refunded');

  // 2. Não pode estornar pedido não pago
  await assert.rejects(
    () => service.recordRefund(tenantId, storeId, 'ord-unpaid', actorId, { reason: 'Estorno' }),
    { name: 'ConflictException' },
  );
});

test('CashService.openSession and getCurrentSession: enforces single open session and calculates live balance', async () => {
  const tenantId = 't-tenant-1';
  const storeId = 's-store-1';
  const actorId = 'u-cashier-1';

  let hasOpenSession = false;
  const mockSessions: any[] = [];
  const mockEvents = [
    { tenant_id: tenantId, store_id: storeId, cash_session_id: 'sess-1', action: 'confirm', method: 'cash', amount_cents: 8000 },
    { tenant_id: tenantId, store_id: storeId, cash_session_id: 'sess-1', action: 'confirm', method: 'pix', amount_cents: 4500 }, // não entra no saldo físico
    { tenant_id: tenantId, store_id: storeId, cash_session_id: 'sess-1', action: 'refund', method: 'cash', amount_cents: 1500 },
  ];
  const mockMovements = [
    { id: 'm-1', tenant_id: tenantId, store_id: storeId, cash_session_id: 'sess-1', type: 'supply', amount_cents: 2000, reason: 'Troco inicial extra' },
    { id: 'm-2', tenant_id: tenantId, store_id: storeId, cash_session_id: 'sess-1', type: 'bleed', amount_cents: 3000, reason: 'Sangria para cofre' },
  ];

  const mockSupabase = createMockSupabase({
    cashSessions: mockSessions,
    cashMovements: mockMovements,
    paymentEvents: mockEvents,
    rpcResponses: {
      open_cash_session: async (args) => {
        if (hasOpenSession) {
          return { data: null, error: { code: 'PT409', message: 'cash_session_already_open' } };
        }
        hasOpenSession = true;
        const newSess = {
          id: 'sess-1',
          tenant_id: args.p_tenant_id,
          store_id: args.p_store_id,
          status: 'open',
          opened_at: new Date().toISOString(),
          opened_by_user_id: args.p_actor_id,
          opening_balance_cents: args.p_opening_balance_cents,
        };
        mockSessions.push(newSess);
        return { data: newSess, error: null };
      },
    },
  });

  const service = new CashService(mockSupabase);

  // 1. Inicialmente sem sessão aberta
  const initial = await service.getCurrentSession(tenantId, storeId);
  assert.equal(initial.session, null);

  // 2. Abrir sessão com R$ 100,00 (10000 centavos)
  const opened = await service.openSession(tenantId, storeId, actorId, {
    openingBalanceCents: 10000,
  });
  assert.equal(opened.status, 'open');

  // 3. Tentar abrir segunda sessão na mesma loja -> 409 Conflict
  await assert.rejects(
    () => service.openSession(tenantId, storeId, actorId, { openingBalanceCents: 5000 }),
    { name: 'ConflictException' },
  );

  // 4. Consultar sessão ativa com saldo calculado em tempo real
  // Saldo esperado = 10000 (abertura) + 8000 (vendas dinheiro) - 1500 (estorno dinheiro) + 2000 (suprimento) - 3000 (sangria)
  // Saldo esperado = 15500 centavos (R$ 155,00)
  const current = await service.getCurrentSession(tenantId, storeId);
  assert.ok(current.session);
  assert.equal(current.session.status, 'open');
  assert.equal(current.session.openingBalanceCents, 10000);
  assert.equal(current.session.cashSalesCents, 8000);
  assert.equal(current.session.cashRefundsCents, 1500);
  assert.equal(current.session.suppliesCents, 2000);
  assert.equal(current.session.bleedsCents, 3000);
  assert.equal(current.session.pixSalesCents, 4500);
  assert.equal(current.session.currentBalanceCents, 15500);
  assert.equal(current.session.movements.length, 2);
});

test('CashService.addMovement and closeSession: validates bleed limit and requires difference justification', async () => {
  const tenantId = 't-tenant-1';
  const storeId = 's-store-1';
  const actorId = 'u-cashier-1';

  const mockSupabase = createMockSupabase({
    rpcResponses: {
      add_cash_movement: async (args) => {
        if (args.p_amount_cents > 20000) {
          return { data: null, error: { message: 'insufficient_cash_balance' } };
        }
        return {
          data: {
            id: 'mov-10',
            cashSessionId: args.p_session_id,
            type: args.p_type,
            amountCents: args.p_amount_cents,
            reason: args.p_reason,
          },
          error: null,
        };
      },
      close_cash_session: async (args) => {
        const expected = 15500;
        const diff = args.p_closing_balance_cents - expected;
        if (diff !== 0 && (!args.p_difference_reason || args.p_difference_reason.trim().length < 3)) {
          return { data: null, error: { message: 'difference_reason_required' } };
        }
        return {
          data: {
            id: args.p_session_id,
            status: 'closed',
            closingBalanceCents: args.p_closing_balance_cents,
            expectedBalanceCents: expected,
            differenceCents: diff,
            differenceReason: args.p_difference_reason,
          },
          error: null,
        };
      },
    },
  });

  const service = new CashService(mockSupabase);

  // 1. Suprimento com sucesso
  const supply = await service.addMovement(tenantId, storeId, 'sess-1', actorId, {
    type: 'supply',
    amountCents: 5000,
    reason: 'Reforço de moedas',
  });
  assert.equal(supply.type, 'supply');

  // 2. Sangria superior ao saldo disponível -> BadRequestException
  await assert.rejects(
    () => service.addMovement(tenantId, storeId, 'sess-1', actorId, {
      type: 'bleed',
      amountCents: 999999,
      reason: 'Sangria excessiva',
    }),
    { name: 'BadRequestException' },
  );

  // 3. Fechamento com divergência sem justificativa -> BadRequestException
  await assert.rejects(
    () => service.closeSession(tenantId, storeId, 'sess-1', actorId, {
      closingBalanceCents: 15000, // diferença de -500 centavos
    }),
    { name: 'BadRequestException' },
  );

  // 4. Fechamento com divergência justificada -> sucesso
  const closedWithDiff = await service.closeSession(tenantId, storeId, 'sess-1', actorId, {
    closingBalanceCents: 15000,
    differenceReason: 'Quebra de caixa de R$ 5,00 por troco incorreto',
  });
  assert.equal(closedWithDiff.status, 'closed');
  assert.equal(closedWithDiff.differenceCents, -500);

  // 5. Fechamento com saldo exato sem justificativa -> sucesso
  const closedExact = await service.closeSession(tenantId, storeId, 'sess-1', actorId, {
    closingBalanceCents: 15500,
  });
  assert.equal(closedExact.differenceCents, 0);
});

test('PaymentsService.recordRefund: cash refund when original session is closed succeeds if new session is open with sufficient funds, and preserves closed session integrity', async () => {
  const tenantId = 't-tenant-1';
  const storeId = 's-store-1';
  const actorId = 'u-actor-1';

  // Simular:
  // - Pedido 1 pago em dinheiro na Sessão 1 (id: 'sess-closed-1') que já está fechada
  // - Sessão 2 (id: 'sess-open-2') atualmente aberta com saldo de 10000 cents
  const originalSessionId = 'sess-closed-1';
  const currentOpenSessionId = 'sess-open-2';

  const mockSupabase = createMockSupabase({
    rpcResponses: {
      refund_order_payment: async (args) => {
        // Se tentar estornar quando não tem sessão aberta
        if (args.p_store_id === 'store-no-open-cash') {
          return { data: null, error: { message: 'cash_session_required_for_cash_refund' } };
        }
        // Se a sessão aberta não tiver saldo suficiente
        if (args.p_order_id === 'ord-expensive') {
          return { data: null, error: { message: 'insufficient_cash_balance_for_refund' } };
        }

        return {
          data: {
            orderId: args.p_order_id,
            paymentStatus: 'refunded',
            method: 'cash',
            amountCents: 3500,
            cashSessionId: currentOpenSessionId,
            originalCashSessionId: originalSessionId,
            replayed: false,
          },
          error: null,
        };
      },
    },
  });

  const service = new PaymentsService(mockSupabase);

  // 1. Estorno com sessão aberta e saldo disponível:
  const refundResult = await service.recordRefund(tenantId, storeId, 'ord-1', actorId, {
    reason: 'Cliente cancelou pedido após entrega por atraso',
  });

  assert.equal(refundResult.paymentStatus, 'refunded');
  assert.equal(refundResult.cashSessionId, currentOpenSessionId);
  assert.equal(refundResult.originalCashSessionId, originalSessionId);

  // 2. Estorno em dinheiro sem sessão de caixa aberta falha com BadRequestException:
  await assert.rejects(
    () => service.recordRefund(tenantId, 'store-no-open-cash', 'ord-1', actorId, {
      reason: 'Tentativa sem caixa aberto',
    }),
    { name: 'BadRequestException' },
  );

  // 3. Estorno em dinheiro quando a sessão atual não tem saldo suficiente falha com BadRequestException:
  await assert.rejects(
    () => service.recordRefund(tenantId, storeId, 'ord-expensive', actorId, {
      reason: 'Estorno de pedido com valor maior que o saldo em gaveta',
    }),
    { name: 'BadRequestException' },
  );
});

test('Payments and Cash: enforces strict concurrency, idempotency replay, key reuse mismatch and multi-tenant isolation', async () => {
  const tenantId = 't-tenant-1';
  const storeId = 's-store-1';
  const actorId = 'u-actor-1';
  const validKey = '00000000-0000-0000-0000-000000000001';

  let confirmCallCount = 0;

  const mockSupabase = createMockSupabase({
    rpcResponses: {
      confirm_order_payment: async (args) => {
        confirmCallCount++;
        if (args.p_tenant_id !== tenantId || args.p_store_id !== storeId) {
          return { data: null, error: { message: 'order_not_found' } };
        }
        if (args.p_idempotency_key === validKey && confirmCallCount > 1) {
          // Replay idempotente
          return {
            data: {
              orderId: args.p_order_id,
              paymentStatus: 'paid',
              amountCents: 5000,
              replayed: true,
            },
            error: null,
          };
        }
        if (args.p_order_id === 'ord-concurrent') {
          return { data: null, error: { code: 'PT409', message: 'payment_already_confirmed' } };
        }
        return {
          data: {
            orderId: args.p_order_id,
            paymentStatus: 'paid',
            amountCents: 5000,
            replayed: false,
          },
          error: null,
        };
      },
      open_cash_session: async (args) => {
        if (args.p_tenant_id !== tenantId || args.p_store_id !== storeId) {
          return { data: null, error: { message: 'store_not_found' } };
        }
        if (args.p_opening_balance_cents === 999) {
          return { data: null, error: { code: 'PT409', message: 'cash_session_already_open' } };
        }
        return {
          data: { id: 'sess-new', status: 'open', openingBalanceCents: args.p_opening_balance_cents },
          error: null,
        };
      },
    },
  });

  const paymentsService = new PaymentsService(mockSupabase);
  const cashService = new CashService(mockSupabase);

  // 1. Confirmação normal
  const firstConfirm = await paymentsService.confirmPayment(tenantId, storeId, 'ord-1', actorId, {
    idempotencyKey: validKey,
  });
  assert.equal(firstConfirm.replayed, false);

  // 2. Replay idempotente com mesma chave
  const replayConfirm = await paymentsService.confirmPayment(tenantId, storeId, 'ord-1', actorId, {
    idempotencyKey: validKey,
  });
  assert.equal(replayConfirm.replayed, true);

  // 3. Conflito 409 em corrida concorrente
  await assert.rejects(
    () => paymentsService.confirmPayment(tenantId, storeId, 'ord-concurrent', actorId, {}),
    { name: 'ConflictException' },
  );

  // 4. Abertura simultânea de caixa retornando 409
  await assert.rejects(
    () => cashService.openSession(tenantId, storeId, actorId, { openingBalanceCents: 999 }),
    { name: 'ConflictException' },
  );

  // 5. Isolamento cross-tenant / cross-store
  await assert.rejects(
    () => paymentsService.confirmPayment('foreign-tenant', storeId, 'ord-1', actorId, {}),
    { name: 'NotFoundException' },
  );
});

test('Payments: rejects payment on canceled orders and handles race condition with cancellation', async () => {
  const tenantId = 't-tenant-1';
  const storeId = 's-store-1';
  const actorId = 'u-actor-1';

  const mockSupabase = createMockSupabase({
    rpcResponses: {
      confirm_order_payment: async (args) => {
        if (args.p_order_id === 'ord-canceled') {
          return { data: null, error: { code: 'PT409', message: 'cannot_pay_canceled_order' } };
        }
        if (args.p_order_id === 'ord-payment-canceled') {
          return { data: null, error: { code: 'PT409', message: 'order_payment_canceled' } };
        }
        return {
          data: {
            orderId: args.p_order_id,
            paymentStatus: 'paid',
            amountCents: 5000,
            replayed: false,
          },
          error: null,
        };
      },
    },
  });

  const service = new PaymentsService(mockSupabase);

  // 1. Rejeição de pedido cancelado operacionalmente
  await assert.rejects(
    () => service.confirmPayment(tenantId, storeId, 'ord-canceled', actorId, {}),
    (err: any) => err.name === 'ConflictException' && err.message.includes('pedido cancelado'),
  );

  // 2. Rejeição de pedido com payment_status cancelado
  await assert.rejects(
    () => service.confirmPayment(tenantId, storeId, 'ord-payment-canceled', actorId, {}),
    (err: any) => err.name === 'ConflictException' && err.message.includes('cancelado e não pode ser confirmado'),
  );
});

test('Idempotency: detects key mismatch on different params and supports open_cash_session replay', async () => {
  const tenantId = 't-tenant-1';
  const storeId = 's-store-1';
  const actorId = 'u-actor-1';
  const fixedKey = '11111111-2222-3333-4444-555555555555';

  const mockSupabase = createMockSupabase({
    rpcResponses: {
      confirm_order_payment: async (args) => {
        if (args.p_idempotency_key === fixedKey && args.p_proof_reference === 'DIVERGENTE') {
          return { data: null, error: { message: 'idempotency_key_mismatch' } };
        }
        return { data: { orderId: args.p_order_id, paymentStatus: 'paid', replayed: true }, error: null };
      },
      open_cash_session: async (args) => {
        if (args.p_idempotency_key === fixedKey && args.p_opening_balance_cents === 9999) {
          return { data: null, error: { message: 'idempotency_key_mismatch' } };
        }
        if (args.p_idempotency_key === fixedKey) {
          return {
            data: { id: 'sess-open-1', status: 'open', openingBalanceCents: 5000, replayed: true },
            error: null,
          };
        }
        return {
          data: { id: 'sess-open-1', status: 'open', openingBalanceCents: args.p_opening_balance_cents, replayed: false },
          error: null,
        };
      },
      add_cash_movement: async (args) => {
        if (args.p_idempotency_key === fixedKey && args.p_amount_cents !== 1000) {
          return { data: null, error: { message: 'idempotency_key_mismatch' } };
        }
        return { data: { id: 'mov-1', type: args.p_type, amountCents: args.p_amount_cents, replayed: true }, error: null };
      },
    },
  });

  const paymentsService = new PaymentsService(mockSupabase);
  const cashService = new CashService(mockSupabase);

  // 1. Reutilização de chave em confirmPayment com parâmetro divergente lança BadRequestException
  await assert.rejects(
    () => paymentsService.confirmPayment(tenantId, storeId, 'ord-1', actorId, {
      idempotencyKey: fixedKey,
      proofReference: 'DIVERGENTE',
    }),
    (err: any) => err.name === 'BadRequestException' && err.message.includes('chave de idempotência já foi utilizada'),
  );

  // 2. Reutilização de chave em openSession com valor diferente lança BadRequestException
  await assert.rejects(
    () => cashService.openSession(tenantId, storeId, actorId, {
      openingBalanceCents: 9999,
      idempotencyKey: fixedKey,
    }),
    (err: any) => err.name === 'BadRequestException' && err.message.includes('abertura de caixa com valor diferente'),
  );

  // 3. Reenvio idêntico em openSession retorna a sessão existente com replayed: true
  const openReplay = await cashService.openSession(tenantId, storeId, actorId, {
    openingBalanceCents: 5000,
    idempotencyKey: fixedKey,
  });
  assert.equal(openReplay.replayed, true);

  // 4. Reutilização de chave em addMovement com valor divergente lança BadRequestException
  await assert.rejects(
    () => cashService.addMovement(tenantId, storeId, 'sess-1', actorId, {
      type: 'supply',
      amountCents: 5000, // diferente de 1000
      reason: 'Troco extra',
      idempotencyKey: fixedKey,
    }),
    (err: any) => err.name === 'BadRequestException' && err.message.includes('outra movimentação com parâmetros diferentes'),
  );
});

test('CashService.enrichSession: aggregates metrics and handles high-volume movements (> 1000 items) without truncation', async () => {
  const tenantId = 't-tenant-1';
  const storeId = 's-store-1';
  const sessionId = 'sess-high-volume';

  // Simular 1200 movimentações para testar paginação acima do limite padrão do PostgREST (1000)
  const mockMovements = Array.from({ length: 1200 }, (_, i) => ({
    id: `mov-${i + 1}`,
    tenant_id: tenantId,
    store_id: storeId,
    cash_session_id: sessionId,
    type: 'supply',
    amount_cents: 100, // R$ 1,00 cada
    reason: `Suprimento #${i + 1}`,
    performed_by_user_id: 'u-operator-1',
    created_at: new Date(Date.now() - i * 1000).toISOString(),
  }));

  const mockSupabase = createMockSupabase({
    cashSessions: [
      {
        id: sessionId,
        tenant_id: tenantId,
        store_id: storeId,
        status: 'open',
        opened_at: new Date().toISOString(),
        opened_by_user_id: 'u-cashier-1',
        opening_balance_cents: 10000,
      },
    ],
    cashMovements: mockMovements,
    rpcResponses: {
      get_cash_session_metrics: async () => ({
        data: {
          cashSalesCents: 50000,
          cashRefundsCents: 0,
          pixSalesCents: 30000,
          cardSalesCents: 20000,
          suppliesCents: 120000, // 1200 * 100
          bleedsCents: 0,
          openingBalanceCents: 10000,
          expectedBalanceCents: 180000, // 10000 + 50000 + 120000
          currentBalanceCents: 180000,
        },
        error: null,
      }),
    },
  });

  const cashService = new CashService(mockSupabase);
  const detail = await cashService.getSessionDetail(tenantId, storeId, sessionId);

  assert.equal(detail.id, sessionId);
  assert.equal(detail.suppliesCents, 120000);
  assert.equal(detail.expectedBalanceCents, 180000);
  assert.equal(detail.currentBalanceCents, 180000);
  // Garante que todas as 1200 movimentações foram carregadas pela paginação completa sem truncar em 1000
  assert.equal(detail.movements.length, 1200);
  assert.equal(detail.movements[0].id, 'mov-1');
  assert.equal(detail.movements[1199].id, 'mov-1200');
});

test('PaymentsService.listAdmin: handles legacy orders without payment_records without dropping them', async () => {
  const tenantId = 't-tenant-1';
  const storeId = 's-store-1';

  // Simula 3 pedidos legados sem nenhum registro em payment_records
  const mockLegacyOrders = [
    {
      id: 'ord-legacy-1',
      order_number: 101,
      tenant_id: tenantId,
      store_id: storeId,
      customer_name: 'Cliente Antigo 1',
      customer_phone: '11999990001',
      payment_method: 'cash',
      payment_status: 'pending',
      operational_status: 'confirmed',
      fulfillment_type: 'delivery',
      total_cents: 4500,
      created_at: new Date(Date.now() - 86400000 * 5).toISOString(),
      updated_at: new Date().toISOString(),
      payment_records: [], // Sem registro financeiro legado
    },
    {
      id: 'ord-legacy-2',
      order_number: 102,
      tenant_id: tenantId,
      store_id: storeId,
      customer_name: 'Cliente Antigo 2',
      customer_phone: '11999990002',
      payment_method: 'pix',
      payment_status: 'paid',
      operational_status: 'delivered',
      fulfillment_type: 'takeaway',
      total_cents: 6000,
      created_at: new Date(Date.now() - 86400000 * 4).toISOString(),
      updated_at: new Date().toISOString(),
      payment_records: null, // Sem registro
    },
    {
      id: 'ord-legacy-3',
      order_number: 103,
      tenant_id: tenantId,
      store_id: storeId,
      customer_name: 'Cliente Antigo 3',
      customer_phone: '11999990003',
      payment_method: 'card',
      payment_status: 'canceled',
      operational_status: 'canceled',
      fulfillment_type: 'delivery',
      total_cents: 3000,
      created_at: new Date(Date.now() - 86400000 * 3).toISOString(),
      updated_at: new Date().toISOString(),
      payment_records: [],
    },
  ];

  const mockSupabase = createMockSupabase({
    orders: mockLegacyOrders,
    paymentRecords: [], // Zero payment_records
  });

  const service = new PaymentsService(mockSupabase);
  const result = await service.listAdmin(tenantId, storeId, {
    limit: 10,
    offset: 0,
    status: 'all',
    method: 'all',
    period: 'all',
  });

  assert.equal(result.data.length, 3);
  assert.equal(result.total, 3);
  assert.equal(result.metrics.paidTotalCents, 6000);
  assert.equal(result.metrics.pendingTotalCents, 4500);
  assert.equal(result.metrics.canceledTotalCents, 3000);
  assert.equal(result.data[0].id, 'ord-legacy-1');
  assert.equal(result.data[0].status, 'pending');
  assert.equal(result.data[1].id, 'ord-legacy-2');
  assert.equal(result.data[1].status, 'paid');
});

test('PaymentsService.confirmPayment: handles concurrent request with same idempotency key returning replayed: true after lock release', async () => {
  const tenantId = 't-tenant-1';
  const storeId = 's-store-1';
  const orderId = 'ord-concurrent-1';
  const actorId = 'u-actor-1';
  const fixedKey = 'c7e8d9a0-1234-4567-8901-abcdef123456';

  let callCount = 0;
  const mockSupabase = createMockSupabase({
    rpcResponses: {
      confirm_order_payment: async (args) => {
        callCount++;
        assert.equal(args.p_idempotency_key, fixedKey);
        if (callCount === 1) {
          return {
            data: {
              success: true,
              order_id: orderId,
              payment_status: 'paid',
              operational_status: 'preparing',
              replayed: false,
            },
            error: null,
          };
        }
        // Na segunda chamada concorrente (mesma chave liberada pós-lock), retorna replayed: true
        return {
          data: {
            success: true,
            order_id: orderId,
            payment_status: 'paid',
            operational_status: 'preparing',
            replayed: true,
          },
          error: null,
        };
      },
    },
  });

  const service = new PaymentsService(mockSupabase);

  const [res1, res2] = await Promise.all([
    service.confirmPayment(tenantId, storeId, orderId, actorId, {
      proofReference: 'PIX-123',
      idempotencyKey: fixedKey,
    }),
    service.confirmPayment(tenantId, storeId, orderId, actorId, {
      proofReference: 'PIX-123',
      idempotencyKey: fixedKey,
    }),
  ]);

  assert.equal(res1.payment_status, 'paid');
  assert.equal(res2.payment_status, 'paid');
  assert.ok(res1.replayed !== res2.replayed);
  assert.ok(res1.replayed === true || res2.replayed === true);
});

test('PaymentsService.confirmPayment: blocks confirming platform_online and unknown marketplace payment status cleanly', async () => {
  const tenantId = 't-tenant-1';
  const storeId = 's-store-1';
  const actorId = 'u-actor-1';

  const mockSupabase = createMockSupabase({
    rpcResponses: {
      confirm_order_payment: async (args) => {
        if (args.p_order_id === 'ord-platform-online') {
          return { data: null, error: { message: 'marketplace_online_payment_not_store_collectible' } };
        }
        return { data: null, error: { message: 'external_payment_status_unknown' } };
      },
    },
  });

  const service = new PaymentsService(mockSupabase);

  await assert.rejects(
    () =>
      service.confirmPayment(tenantId, storeId, 'ord-platform-online', actorId, {
        idempotencyKey: 'aaaaaaaa-1111-4111-8111-111111111111',
      }),
    (err: any) => err.name === 'ConflictException' && err.message.includes('marketplace'),
  );

  await assert.rejects(
    () =>
      service.confirmPayment(tenantId, storeId, 'ord-unknown-pay', actorId, {
        idempotencyKey: 'bbbbbbbb-2222-4222-8222-222222222222',
      }),
    (err: any) => err.name === 'ConflictException' && err.message.includes('não foi identificado'),
  );
});

test('PaymentsService.recordRefund: blocks marketplace online refund in store drawer and supports refunding externally-canceled local paid orders', async () => {
  const tenantId = 't-tenant-1';
  const storeId = 's-store-1';
  const actorId = 'u-actor-1';

  const mockSupabase = createMockSupabase({
    rpcResponses: {
      refund_order_payment: async (args) => {
        if (args.p_order_id === 'ord-platform-online') {
          return {
            data: null,
            error: { code: 'PT409', message: 'marketplace_online_payment_not_store_refundable' },
          };
        }
        if (args.p_order_id === 'ord-unknown-pay') {
          return {
            data: null,
            error: { code: 'PT409', message: 'external_payment_status_unknown' },
          };
        }
        return {
          data: {
            orderId: args.p_order_id,
            paymentStatus: 'refunded',
            method: 'cash',
            amountCents: 4200,
            cashSessionId: 'cash-sess-1',
            eventId: 'pe-refund-1',
            replayed: false,
          },
          error: null,
        };
      },
    },
  });

  const service = new PaymentsService(mockSupabase);

  await assert.rejects(
    () =>
      service.recordRefund(tenantId, storeId, 'ord-platform-online', actorId, {
        reason: 'Tentativa indevida de estorno no caixa',
        idempotencyKey: 'cccccccc-1111-4111-8111-111111111111',
      }),
    (err: any) => err.name === 'ConflictException' && err.message.includes('marketplace'),
  );

  await assert.rejects(
    () =>
      service.recordRefund(tenantId, storeId, 'ord-unknown-pay', actorId, {
        reason: 'Pagamento desconhecido',
        idempotencyKey: 'dddddddd-2222-4222-8222-222222222222',
      }),
    (err: any) => err.name === 'ConflictException' && err.message.includes('não foi informado'),
  );

  const realRefund = await service.recordRefund(tenantId, storeId, 'ord-local-canceled-refund-pending', actorId, {
    reason: 'Devolução em dinheiro após cancelamento externo 99Food',
    idempotencyKey: 'eeeeeeee-3333-4333-8333-333333333333',
  });
  assert.equal(realRefund.paymentStatus, 'refunded');
  assert.equal(realRefund.cashSessionId, 'cash-sess-1');
  assert.equal(realRefund.amountCents, 4200);
});


test('PaymentsService.recordRefund: routes online Pix only with financial permission and confirmed provider evidence', async () => {
  const charge = { id: 'charge-1', tenant_id: 't', store_id: 's', order_id: 'o', status: 'confirmed', provider_code: 'mercado_pago', gross_cents: 500, refunded_cents: 0 };
  let providerCalls = 0;
  const mock = createMockSupabase({ paymentCharges: [charge], rpcResponses: {
    refund_order_payment: async () => { assert.fail('online refund must not enter manual RPC'); },
  } });
  const pix = { refundOnlinePixCharge: async (...args: any[]) => {
    providerCalls++;
    assert.deepEqual(args.slice(0, 4), ['t', 's', 'charge-1', 'actor']);
    assert.equal(args[4].idempotencyKey, 'refund:charge-1:default');
    charge.status = 'refunded'; charge.refunded_cents = 500;
    return { ok: true, refundedCents: 500 };
  } };
  const service = new PaymentsService(mock, undefined, pix as any);
  await assert.rejects(() => service.recordRefund('t', 's', 'o', 'actor', { reason: 'Devolução' }), { name: 'ForbiddenException' });
  assert.equal(providerCalls, 0);
  const result = await service.recordRefund('t', 's', 'o', 'actor', { reason: 'Devolução' }, true);
  assert.equal(result.paymentStatus, 'refunded');
  assert.equal(providerCalls, 1);
  await service.recordRefund('t', 's', 'o', 'actor', { reason: 'Devolução' }, true);
  assert.equal(providerCalls, 1);
});

test('PaymentsService.recordRefund: ambiguous gateway state and provider failure never fall back to manual refund', async () => {
  const charge = { id: 'charge-2', tenant_id: 't', store_id: 's', order_id: 'o', status: 'unknown', provider_code: 'mercado_pago', gross_cents: 500, refunded_cents: 0 };
  const mock = createMockSupabase({ paymentCharges: [charge], rpcResponses: {
    refund_order_payment: async () => { assert.fail('must not fall back to manual RPC'); },
  } });
  let calls = 0;
  const service = new PaymentsService(mock, undefined, { refundOnlinePixCharge: async () => { calls++; throw new Error('provider unavailable'); } } as any);
  await assert.rejects(() => service.recordRefund('t', 's', 'o', 'actor', { reason: 'Devolução' }, true), { name: 'ConflictException' });
  assert.equal(calls, 0);
  charge.status = 'confirmed';
  await assert.rejects(() => service.recordRefund('t', 's', 'o', 'actor', { reason: 'Devolução' }, true), /provider unavailable/);
  assert.equal(calls, 1);
  assert.equal(charge.refunded_cents, 0);
});

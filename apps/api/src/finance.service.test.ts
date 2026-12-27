import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Permissions } from '@saas/permissions';
import { FinanceService } from './modules/finance/finance.service.js';
import { FinanceController } from './modules/finance/finance.controller.js';
import { EntitlementsGuard, MODULE_KEY } from './core/guards/entitlements.guard.js';
import { PERMISSIONS_KEY } from './core/guards/permissions.guard.js';

function makeQueryBuilder(result: { data: any; error: any }) {
  const builder: any = {
    select: () => builder,
    insert: () => builder,
    update: () => builder,
    eq: () => builder,
    neq: () => builder,
    in: () => builder,
    is: () => builder,
    gte: () => builder,
    lte: () => builder,
    lt: () => builder,
    order: () => builder,
    limit: () => builder,
    maybeSingle: async () => result,
    single: async () => result,
    then: (resolve: (val: any) => void) => resolve(result),
  };
  return builder;
}

test('FinanceService.createPayable enforces idempotency key mismatch', async () => {
  const supabase = {
    getAdminClient: () => ({
      from: (table: string) => {
        if (table === 'finance_payables') {
          return makeQueryBuilder({
            data: { id: 'pay-1', request_hash: 'different-hash-value' },
            error: null,
          });
        }
        if (table === 'employee_settlements') {
          return makeQueryBuilder({ data: [], error: null });
        }
        throw new Error(`Unexpected table ${table}`);
      },
    }),
  } as any;

  const service = new FinanceService(supabase);
  await assert.rejects(
    () =>
      service.createPayable('ten-1', 'sto-1', 'usr-1', {
        categoryId: '11111111-1111-4111-8111-111111111111',
        supplierName: 'Energia Sul',
        description: 'Conta de luz',
        amountCents: 25000,
        competenceDate: '2026-11-01',
        dueDate: '2026-11-15',
        idempotencyKey: '22222222-2222-4222-8222-222222222222',
      }),
    BadRequestException,
  );
});

test('FinanceService.updatePayable blocks silent edits on settled or partially paid payables', async () => {
  const supabase = {
    getAdminClient: () => ({
      from: () =>
        makeQueryBuilder({
          data: { id: 'pay-1', status: 'partially_paid', paid_amount_cents: 5000 },
          error: null,
        }),
    }),
  } as any;

  const service = new FinanceService(supabase);
  await assert.rejects(
    () =>
      service.updatePayable('ten-1', 'sto-1', 'pay-1', 'usr-1', {
        description: 'Tentativa silenciosa',
      }),
    ConflictException,
  );
});

test('FinanceService.settlePayable maps overpayment and canceled errors safely', async () => {
  const supabaseOverpay = {
    getAdminClient: () => ({
      from: () =>
        makeQueryBuilder({
          data: { id: 'pay-1', employee_settlement_id: null, employee_advance_id: null },
          error: null,
        }),
      rpc: async () => ({
        data: null,
        error: { message: 'settlement_exceeds_remaining_balance' },
      }),
    }),
  } as any;

  const service1 = new FinanceService(supabaseOverpay);
  await assert.rejects(
    () =>
      service1.settlePayable('ten-1', 'sto-1', 'pay-1', 'usr-1', {
        amountCents: 99999,
        paymentMethod: 'pix',
        idempotencyKey: '33333333-3333-4333-8333-333333333333',
      }),
    BadRequestException,
  );

  const supabaseCanceled = {
    getAdminClient: () => ({
      from: () =>
        makeQueryBuilder({
          data: { id: 'pay-1', employee_settlement_id: null, employee_advance_id: null },
          error: null,
        }),
      rpc: async () => ({
        data: null,
        error: { message: 'payable_canceled' },
      }),
    }),
  } as any;

  const service2 = new FinanceService(supabaseCanceled);
  await assert.rejects(
    () =>
      service2.settlePayable('ten-1', 'sto-1', 'pay-1', 'usr-1', {
        amountCents: 1000,
        paymentMethod: 'cash',
        idempotencyKey: '44444444-4444-4444-8444-444444444444',
      }),
    ConflictException,
  );
});

test('FinanceService.listPayables flags overdue obligations and computes overview', async () => {
  const supabase = {
    getAdminClient: () => ({
      from: (table: string) => {
        if (table === 'stores') {
          return makeQueryBuilder({
            data: { settings: { timezone: 'America/Sao_Paulo' } },
            error: null,
          });
        }
        if (table === 'finance_payables') {
          return makeQueryBuilder({
            data: [
              {
                id: 'pay-overdue',
                store_id: 'sto-1',
                category_id: 'cat-1',
                supplier_name: 'Fornecedor A',
                description: 'Aluguel',
                amount_cents: 100000,
                paid_amount_cents: 20000,
                competence_date: '2020-01-01',
                due_date: '2020-01-10',
                paid_at: null,
                payment_method: null,
                status: 'partially_paid',
                document_ref: null,
                notes: null,
                created_at: '2020-01-01T10:00:00Z',
                finance_categories: { name: 'Aluguel', dre_group: 'operating_expense' },
              },
              {
                id: 'pay-paid',
                store_id: 'sto-1',
                category_id: 'cat-2',
                supplier_name: 'Fornecedor B',
                description: 'Internet',
                amount_cents: 15000,
                paid_amount_cents: 15000,
                competence_date: '2026-11-01',
                due_date: '2026-11-20',
                paid_at: '2026-11-10T10:00:00Z',
                payment_method: 'pix',
                status: 'paid',
                document_ref: null,
                notes: null,
                created_at: '2026-11-01T10:00:00Z',
                finance_categories: { name: 'Internet', dre_group: 'operating_expense' },
              },
            ],
            error: null,
          });
        }
        if (table === 'employee_settlements') {
          return makeQueryBuilder({ data: [], error: null });
        }
        throw new Error(`Unexpected table ${table}`);
      },
    }),
  } as any;

  const service = new FinanceService(supabase);
  const res = await service.listPayables('ten-1', 'sto-1', {
    status: 'overdue',
    limit: 50,
    offset: 0,
  });

  assert.equal(res.total, 1);
  assert.equal(res.items[0]?.id, 'pay-overdue');
  assert.equal(res.items[0]?.isOverdue, true);
  assert.equal(res.items[0]?.remainingCents, 80000);
  assert.equal(res.overview.overdueCount, 1);
  assert.equal(res.overview.overdueTotalCents, 80000);
  assert.equal(res.overview.paidTotalCents, 35000);
});

test('FinanceService.getDre calculates revenue without double deductions, preserves CMV snapshots, tracks partial coverage, and excludes inventory_purchase from operating expenses', async () => {
  const supabase = {
    getAdminClient: () => ({
      from: (table: string) => {
        if (table === 'stores') {
          return makeQueryBuilder({
            data: { settings: { timezone: 'America/Sao_Paulo' } },
            error: null,
          });
        }
        if (table === 'orders') {
          return makeQueryBuilder({
            data: [
              // Pedido 1: válido com CMV apurado (10000 total, 3500 CMV)
              {
                id: 'ord-1',
                subtotal_cents: 9000,
                delivery_fee_cents: 1000,
                discount_cents: 0,
                total_cents: 10000,
                operational_status: 'delivered',
                payment_status: 'paid',
                created_at: '2026-11-10T15:00:00Z',
              },
              // Pedido 2: válido SEM ficha técnica (5000 total, custo desconhecido)
              {
                id: 'ord-2',
                subtotal_cents: 5000,
                delivery_fee_cents: 0,
                discount_cents: 0,
                total_cents: 5000,
                operational_status: 'accepted',
                payment_status: 'pending',
                created_at: '2026-11-10T16:00:00Z',
              },
              // Pedido 3: cancelado E estornado (não deve deduzir 2x)
              {
                id: 'ord-3',
                subtotal_cents: 4000,
                delivery_fee_cents: 0,
                discount_cents: 0,
                total_cents: 4000,
                operational_status: 'canceled',
                payment_status: 'refunded',
                created_at: '2026-11-10T17:00:00Z',
              },
              // Pedido 4: ativo porém estornado (3000)
              {
                id: 'ord-4',
                subtotal_cents: 3000,
                delivery_fee_cents: 0,
                discount_cents: 0,
                total_cents: 3000,
                operational_status: 'delivered',
                payment_status: 'refunded',
                created_at: '2026-11-10T18:00:00Z',
              },
            ],
            error: null,
          });
        }
        if (table === 'order_inventory_consumptions') {
          return makeQueryBuilder({
            data: [{ order_id: 'ord-1', status: 'consumed', total_cost_cents: 3500 }],
            error: null,
          });
        }
        if (table === 'payment_charges') {
          return makeQueryBuilder({ data: [], error: null });
        }
        if (table === 'order_financial_projections') {
          return makeQueryBuilder({ data: [], error: null });
        }
        if (table === 'finance_manual_receivables') {
          return makeQueryBuilder({ data: [], error: null });
        }
        if (table === 'finance_payables') {
          return makeQueryBuilder({
            data: [
              {
                amount_cents: 4000,
                status: 'paid',
                category_id: 'cat-rent',
                finance_categories: { id: 'cat-rent', name: 'Aluguel', dre_group: 'operating_expense' },
              },
              {
                amount_cents: 6000,
                status: 'paid',
                category_id: 'cat-stock',
                finance_categories: {
                  id: 'cat-stock',
                  name: 'Compra de Insumos / Estoque',
                  dre_group: 'inventory_purchase',
                },
              },
            ],
            error: null,
          });
        }
        if (table === 'employee_settlements') {
          return makeQueryBuilder({ data: [], error: null });
        }
        throw new Error(`Unexpected table ${table}`);
      },
    }),
  } as any;

  const service = new FinanceService(supabase);
  const res = await service.getDre(
    'ten-1',
    'sto-1',
    { period: 'current_month' },
    new Date('2026-11-13T12:00:00Z'),
  );

  // Receita Bruta = 10000 + 5000 + 4000 + 3000 = 22000
  assert.equal(res.dre.grossRevenueCents, 22000);
  // Cancelado (4000) + Estornado não cancelado (3000) = 7000 (zero dupla dedução)
  assert.equal(res.dre.canceledOrdersCents, 4000);
  assert.equal(res.dre.refundedOrdersCents, 3000);
  assert.equal(res.dre.netRevenueCents, 15000);
  // CMV snapshot = 3500
  assert.equal(res.dre.cmvCents, 3500);
  // Cobertura parcial: 1 de 2 pedidos elegíveis = 50%
  assert.equal(res.cmvCoverage.eligibleOrdersCount, 2);
  assert.equal(res.cmvCoverage.costedOrdersCount, 1);
  assert.equal(res.cmvCoverage.uncostedOrdersCount, 1);
  assert.equal(res.cmvCoverage.uncostedRevenueCents, 5000);
  assert.equal(res.cmvCoverage.coveragePercent, 50);
  assert.equal(res.cmvCoverage.isPartial, true);
  // Lucro Bruto = 15000 - 3500 = 11500
  assert.equal(res.dre.grossProfitCents, 11500);
  // Despesas operacionais = 4000 (compra de insumos 6000 excluída!)
  assert.equal(res.dre.operatingExpensesCents, 4000);
  assert.equal(res.dre.inventoryPurchasesExcludedCents, 6000);
  // Resultado operacional = 11500 - 4000 = 7500
  assert.equal(res.dre.operatingResultCents, 7500);
  assert.equal(res.dre.operatingMarginPercent, 50);
});

test('FinanceService.getCashFlow separates realized/expected flows and excludes internal drawer movements from totals', async () => {
  const supabase = {
    getAdminClient: () => ({
      from: (table: string) => {
        if (table === 'stores') {
          return makeQueryBuilder({ data: { settings: {} }, error: null });
        }
        if (table === 'payment_events') {
          return makeQueryBuilder({
            data: [
              {
                id: 'pe-1',
                order_id: 'ord-1',
                action: 'confirm',
                method: 'pix',
                amount_cents: 12000,
                created_at: '2026-11-10T15:00:00Z',
                orders: { order_number: 101 },
              },
              {
                id: 'pe-2',
                order_id: 'ord-2',
                action: 'refund',
                method: 'cash',
                amount_cents: 2000,
                created_at: '2026-11-10T16:00:00Z',
                orders: { order_number: 102 },
              },
            ],
            error: null,
          });
        }
        if (table === 'finance_receivable_settlements') {
          return makeQueryBuilder({ data: [], error: null });
        }
        if (table === 'finance_payable_settlements') {
          return makeQueryBuilder({
            data: [
              {
                id: 'ps-1',
                payable_id: 'pay-1',
                amount_cents: 3000,
                payment_method: 'pix',
                settled_at: '2026-11-10T17:00:00Z',
                finance_payables: { supplier_name: 'Energia', description: 'Luz' },
              },
            ],
            error: null,
          });
        }
        if (table === 'orders') {
          return makeQueryBuilder({
            data: [
              {
                id: 'ord-3',
                order_number: 103,
                payment_method: 'card',
                total_cents: 4500,
                created_at: '2026-11-10T18:00:00Z',
              },
            ],
            error: null,
          });
        }
        if (table === 'finance_manual_receivables') {
          return makeQueryBuilder({ data: [], error: null });
        }
        if (table === 'finance_payables') {
          return makeQueryBuilder({
            data: [
              {
                id: 'pay-2',
                supplier_name: 'Água',
                description: 'Conta de água',
                payment_method: null,
                amount_cents: 2500,
                paid_amount_cents: 0,
                due_date: '2026-11-12',
                status: 'open',
              },
            ],
            error: null,
          });
        }
        if (table === 'cash_movements') {
          return makeQueryBuilder({
            data: [
              { type: 'supply', amount_cents: 5000 },
              { type: 'bleed', amount_cents: 1000 },
            ],
            error: null,
          });
        }
        if (table === 'employee_settlements') {
          return makeQueryBuilder({ data: [], error: null });
        }
        throw new Error(`Unexpected table ${table}`);
      },
    }),
  } as any;

  const service = new FinanceService(supabase);
  const res = await service.getCashFlow(
    'ten-1',
    'sto-1',
    { period: 'current_month' },
    new Date('2026-11-13T12:00:00Z'),
  );

  // Realizado: +12000 entrada, -(2000 estorno + 3000 payable) = 5000 saída -> líquido 7000
  assert.equal(res.summary.realizedInflowsCents, 12000);
  assert.equal(res.summary.realizedOutflowsCents, 5000);
  assert.equal(res.summary.realizedNetCents, 7000);
  // Previsto: +4500 pedido pendente, -2500 conta aberta -> saldo estimado = 7000 + 4500 - 2500 = 9000
  assert.equal(res.summary.expectedInflowsCents, 4500);
  assert.equal(res.summary.expectedOutflowsCents, 2500);
  assert.equal(res.summary.estimatedPeriodBalanceCents, 9000);
  // Movimentações internas apenas informativas
  assert.equal(res.summary.internalCashSuppliesCents, 5000);
  assert.equal(res.summary.internalCashBleedsCents, 1000);
});

test('EntitlementsGuard enforces orders dependency for finance module', async () => {
  const reflector = new Reflector();
  const guard = new EntitlementsGuard(reflector, {
    getAdminClient: () => ({
      from: (table: string) => {
        if (table === 'subscription_addons') {
          return {
            select: () => ({
              eq: () => ({
                eq: async () => ({ data: [], error: null }),
              }),
            }),
          };
        }
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                single: async () => ({
                  data: {
                    id: 'sub-1',
                    status: 'active',
                    plans: {
                      code: 'custom',
                      plan_entitlements: [{ modules: { key: 'finance' } }],
                    },
                  },
                  error: null,
                }),
              }),
            }),
          }),
        };
      },
    }),
  } as any);

  const context: any = {
    getHandler: () => FinanceController.prototype.getOverview,
    getClass: () => FinanceController,
    switchToHttp: () => ({
      getRequest: () => ({ tenant: { id: 'ten-1' } }),
    }),
  };

  await assert.rejects(() => guard.canActivate(context), ForbiddenException);
});

test('FinanceController applies finance module and RBAC permissions metadata', () => {
  const mod = Reflect.getMetadata(MODULE_KEY, FinanceController);
  assert.equal(mod, 'finance');

  const viewPerms = Reflect.getMetadata(PERMISSIONS_KEY, FinanceController.prototype.getDre);
  assert.deepEqual(viewPerms, [Permissions.FINANCE_VIEW]);

  const managePerms = Reflect.getMetadata(PERMISSIONS_KEY, FinanceController.prototype.createPayable);
  assert.deepEqual(managePerms, [Permissions.FINANCE_MANAGE]);
});

test('FinanceService separates 99Food unknown payments, marketplace online payouts, COD amount_to_collect_cents, and merchant-funded discounts', async () => {
  const supabase = {
    getAdminClient: () => ({
      from: (table: string) => {
        if (table === 'stores') {
          return makeQueryBuilder({ data: { settings: {} }, error: null });
        }
        if (table === 'orders') {
          return makeQueryBuilder({
            data: [
              // 1. Plataforma online pago (expected_payout_cents = 3600)
              {
                id: 'ord-99-online',
                order_number: 201,
                source: '99food',
                payment_method: 'pix',
                payment_status: 'paid',
                operational_status: 'delivered',
                subtotal_cents: 4000,
                discount_cents: 1000, // cupom plataforma
                merchant_funded_discount_cents: 0,
                platform_funded_discount_cents: 1000,
                delivery_fee_cents: 0,
                total_cents: 3000,
                external_payment_type: 'platform_online',
                external_payment_status: 'paid',
                collection_responsibility: 'marketplace',
                amount_to_collect_cents: null,
                expected_payout_cents: 3600,
                confirmed_payout_cents: null,
                platform_fee_cents: null,
                platform_commission_cents: null,
                service_fee_cents: 105,
                created_at: '2026-11-10T14:00:00Z',
              },
              // 2. COD delivery_type=1 (shop_paid_money = 2800 < total = 3500)
              {
                id: 'ord-99-cod',
                order_number: 202,
                source: '99food',
                payment_method: 'cash',
                payment_status: 'pending',
                operational_status: 'accepted',
                subtotal_cents: 3500,
                discount_cents: 500,
                merchant_funded_discount_cents: 500,
                platform_funded_discount_cents: 0,
                delivery_fee_cents: 0,
                total_cents: 3000,
                external_payment_type: 'store_cash',
                external_payment_status: 'pending',
                collection_responsibility: 'merchant',
                amount_to_collect_cents: 2800,
                expected_payout_cents: null,
                confirmed_payout_cents: null,
                platform_fee_cents: null,
                platform_commission_cents: null,
                service_fee_cents: null,
                created_at: '2026-11-10T15:00:00Z',
              },
              // 3. Unknown payment_status NÃO entra em expectedInflows
              {
                id: 'ord-99-unknown',
                order_number: 203,
                source: '99food',
                payment_method: 'pix',
                payment_status: 'pending',
                operational_status: 'accepted',
                subtotal_cents: 5000,
                discount_cents: 0,
                merchant_funded_discount_cents: 0,
                delivery_fee_cents: 0,
                total_cents: 5000,
                external_payment_type: 'unknown',
                external_payment_status: 'unknown',
                collection_responsibility: 'unknown',
                amount_to_collect_cents: null,
                expected_payout_cents: null,
                created_at: '2026-11-10T16:00:00Z',
              },
            ],
            error: null,
          });
        }
        if (
          table === 'payment_events' ||
          table === 'finance_receivable_settlements' ||
          table === 'finance_payable_settlements' ||
          table === 'finance_manual_receivables' ||
          table === 'finance_payables' ||
          table === 'cash_movements' ||
          table === 'inventory_movements' ||
          table === 'order_inventory_consumptions' ||
          table === 'payment_charges' ||
          table === 'order_financial_projections'
        ) {
          return makeQueryBuilder({ data: [], error: null });
        }
        if (table === 'employee_settlements') {
          return makeQueryBuilder({ data: [], error: null });
        }
        throw new Error(`Unexpected table ${table}`);
      },
    }),
  } as any;

  const service = new FinanceService(supabase);

  const cashFlow = await service.getCashFlow(
    'ten-1',
    'sto-1',
    { period: 'current_month' },
    new Date('2026-11-13T12:00:00Z'),
  );
  // Apenas ord-99-cod (2800) entra em expectedInflowsCents; ord-99-unknown é excluído e platform_online não dobra
  assert.equal(cashFlow.summary.expectedInflowsCents, 2800);

  const dre = await service.getDre('ten-1', 'sto-1', { period: 'current_month' }, new Date('2026-11-13T12:00:00Z'));
  // discountsCents soma apenas merchant_funded_discount_cents (500); cupom subsidiado pela plataforma (1000) não reduz margem da loja
  assert.equal(dre.dre.discountsCents, 500);
  assert.equal(dre.dre.grossRevenueCents, 12500);
  assert.equal(dre.dre.netRevenueCents, 12000);

  const receivables = await service.listReceivables(
    'ten-1',
    'sto-1',
    { period: 'current_month', source: 'all', status: 'all', method: 'all', limit: 50, offset: 0 },
    new Date('2026-11-13T12:00:00Z'),
  );
  const onlineRec = receivables.items.find((i: any) => i.orderId === 'ord-99-online');
  const codRec = receivables.items.find((i: any) => i.orderId === 'ord-99-cod');
  const unknownRec = receivables.items.find((i: any) => i.orderId === 'ord-99-unknown');
  assert.equal(onlineRec?.originalAmountCents, 3600);
  assert.equal(onlineRec?.pendingAmountCents, 3600);
  assert.equal(codRec?.originalAmountCents, 2800);
  assert.equal(codRec?.pendingAmountCents, 2800);
  assert.equal(unknownRec?.status, 'unknown');
  assert.equal(unknownRec?.pendingAmountCents, 0);
});

test('FinanceService: keeps DRE, CashFlow and Receivables coherent across all 5 marketplace cancel/refund scenarios', async () => {
  const ordersData = [
    // 1. Pago online no marketplace + cancelado sem confirmação de estorno (0 estorno no caixa)
    {
      id: 'ord-1-online-canceled',
      order_number: 301,
      source: '99food',
      customer_id: null,
      customer_name: 'Cliente 1',
      payment_method: 'pix',
      payment_status: 'canceled',
      operational_status: 'canceled',
      subtotal_cents: 5000,
      discount_cents: 0,
      merchant_funded_discount_cents: 0,
      delivery_fee_cents: 0,
      total_cents: 5000,
      external_payment_type: 'platform_online',
      external_payment_status: 'refund_pending',
      collection_responsibility: 'marketplace',
      financial_reconciliation_status: 'refund_pending',
      amount_to_collect_cents: null,
      expected_payout_cents: 4200,
      confirmed_payout_cents: null,
      created_at: '2026-11-12T10:00:00Z',
    },
    // 2. Pago na loja + cancelado externamente (mantém 'paid' + 'refund_pending', 0 saída fictícia no caixa)
    {
      id: 'ord-2-store-paid-pending-refund',
      order_number: 302,
      source: '99food',
      customer_id: null,
      customer_name: 'Cliente 2',
      payment_method: 'cash',
      payment_status: 'paid',
      operational_status: 'canceled',
      subtotal_cents: 4000,
      discount_cents: 0,
      merchant_funded_discount_cents: 0,
      delivery_fee_cents: 500,
      total_cents: 4500,
      external_payment_type: 'store_cash',
      external_payment_status: 'refund_pending',
      collection_responsibility: 'merchant',
      financial_reconciliation_status: 'refund_pending',
      amount_to_collect_cents: 4500,
      expected_payout_cents: null,
      confirmed_payout_cents: null,
      created_at: '2026-11-12T11:00:00Z',
    },
    // 3. Pendente + cancelado externamente
    {
      id: 'ord-3-pending-canceled',
      order_number: 303,
      source: '99food',
      customer_id: null,
      customer_name: 'Cliente 3',
      payment_method: 'card',
      payment_status: 'canceled',
      operational_status: 'canceled',
      subtotal_cents: 3000,
      discount_cents: 0,
      merchant_funded_discount_cents: 0,
      delivery_fee_cents: 0,
      total_cents: 3000,
      external_payment_type: 'store_pos_card',
      external_payment_status: 'canceled',
      collection_responsibility: 'merchant',
      financial_reconciliation_status: 'canceled',
      amount_to_collect_cents: 3000,
      expected_payout_cents: null,
      confirmed_payout_cents: null,
      created_at: '2026-11-12T12:00:00Z',
    },
    // 4. Reembolso oficial confirmado no marketplace online (payment_status = 'refunded', zero refund no caixa da loja)
    {
      id: 'ord-4-online-refunded',
      order_number: 304,
      source: '99food',
      customer_id: null,
      customer_name: 'Cliente 4',
      payment_method: 'pix',
      payment_status: 'refunded',
      operational_status: 'canceled',
      subtotal_cents: 6000,
      discount_cents: 0,
      merchant_funded_discount_cents: 0,
      delivery_fee_cents: 0,
      total_cents: 6000,
      external_payment_type: 'platform_online',
      external_payment_status: 'refunded',
      collection_responsibility: 'marketplace',
      financial_reconciliation_status: 'refunded',
      amount_to_collect_cents: null,
      expected_payout_cents: 5100,
      confirmed_payout_cents: null,
      created_at: '2026-11-12T13:00:00Z',
    },
    // 5. Pagamento desconhecido cancelado
    {
      id: 'ord-5-unknown-canceled',
      order_number: 305,
      source: '99food',
      customer_id: null,
      customer_name: 'Cliente 5',
      payment_method: 'pix',
      payment_status: 'canceled',
      operational_status: 'canceled',
      subtotal_cents: 2500,
      discount_cents: 0,
      merchant_funded_discount_cents: 0,
      delivery_fee_cents: 0,
      total_cents: 2500,
      external_payment_type: 'unknown',
      external_payment_status: 'unknown',
      collection_responsibility: 'unknown',
      financial_reconciliation_status: 'unknown',
      amount_to_collect_cents: null,
      expected_payout_cents: null,
      confirmed_payout_cents: null,
      created_at: '2026-11-12T14:00:00Z',
    },
  ];

  // Somente a confirmação real em dinheiro do pedido #302 existe no caixa; zero saídas fictícias
  const paymentEventsData = [
    {
      id: 'pe-confirm-302',
      order_id: 'ord-2-store-paid-pending-refund',
      action: 'confirm',
      method: 'cash',
      amount_cents: 4500,
      created_at: '2026-11-12T11:05:00Z',
      orders: { order_number: 302 },
    },
  ];

  const supabase = {
    getAdminClient: () => ({
      from: (table: string) => {
        if (table === 'stores') {
          return makeQueryBuilder({ data: { settings: { timezone: 'America/Sao_Paulo' } }, error: null });
        }
        if (table === 'orders') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  eq: (_col: string, _val: string) => ({
                    neq: () => ({
                      gte: () => ({
                        lt: async () => ({ data: [], error: null }),
                      }),
                    }),
                  }),
                  gte: () => ({
                    lt: () => ({
                      order: async () => ({ data: ordersData, error: null }),
                      then: (resolve: any) => resolve({ data: ordersData, error: null }),
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        if (table === 'payment_events') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  in: (_c: string, _ids: any[]) => ({
                    order: async () => ({ data: paymentEventsData, error: null }),
                    gte: () => ({
                      lt: async () => ({ data: paymentEventsData, error: null }),
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        if (
          table === 'finance_reconciliations' ||
          table === 'finance_receivable_settlements' ||
          table === 'finance_payable_settlements' ||
          table === 'finance_manual_receivables' ||
          table === 'finance_payables' ||
          table === 'cash_movements' ||
          table === 'order_inventory_consumptions' ||
          table === 'order_financial_projections'
        ) {
          return makeQueryBuilder({ data: [], error: null });
        }
        if (table === 'employee_settlements') {
          return makeQueryBuilder({ data: [], error: null });
        }
        throw new Error(`Unexpected table ${table}`);
      },
    }),
  } as any;

  const service = new FinanceService(supabase);
  const refDate = new Date('2026-11-13T12:00:00Z');

  const cashFlow = await service.getCashFlow('ten-1', 'sto-1', { period: 'current_month' }, refDate);
  // Entrou R$ 45,00 (confirm do pedido 302) e NENHUMA saída fictícia ocorreu antes do estorno real
  assert.equal(cashFlow.summary.realizedInflowsCents, 4500);
  assert.equal(cashFlow.summary.realizedOutflowsCents, 0);
  assert.equal(cashFlow.summary.expectedInflowsCents, 0);

  const dre = await service.getDre('ten-1', 'sto-1', { period: 'current_month' }, refDate);
  // Todos os 5 pedidos cancelados deduzem integralmente na DRE sem dupla contagem
  assert.equal(dre.dre.grossRevenueCents, 21000);
  assert.equal(dre.dre.canceledOrdersCents, 21000);
  assert.equal(dre.dre.refundedOrdersCents, 0);
  assert.equal(dre.dre.netRevenueCents, 0);

  const rec = await service.listReceivables(
    'ten-1',
    'sto-1',
    { period: 'current_month', source: 'all', status: 'all', method: 'all', limit: 50, offset: 0 },
    refDate,
  );
  const r1 = rec.items.find((i: any) => i.orderId === 'ord-1-online-canceled');
  const r2 = rec.items.find((i: any) => i.orderId === 'ord-2-store-paid-pending-refund');
  const r3 = rec.items.find((i: any) => i.orderId === 'ord-3-pending-canceled');
  const r4 = rec.items.find((i: any) => i.orderId === 'ord-4-online-refunded');
  const r5 = rec.items.find((i: any) => i.orderId === 'ord-5-unknown-canceled');

  assert.equal(r1?.status, 'refund_pending');
  assert.equal(r1?.externalPaymentStatus, 'refund_pending');
  assert.equal(r1?.financialReconciliationStatus, 'refund_pending');
  assert.equal(r1?.receivedAmountCents, 0);
  assert.equal(r1?.pendingAmountCents, 0);
  assert.equal(r1?.refundedAmountCents, 0);

  // Pedido #302 mantém received = 4500 e refunded = 0 até o estorno real no caixa
  assert.equal(r2?.status, 'refund_pending');
  assert.equal(r2?.externalPaymentStatus, 'refund_pending');
  assert.equal(r2?.financialReconciliationStatus, 'refund_pending');
  assert.equal(r2?.receivedAmountCents, 4500);
  assert.equal(r2?.refundedAmountCents, 0);
  assert.equal(r2?.pendingAmountCents, 0);

  // Filtro explícito por refund_pending em Contas a Receber deve retornar #301 e #302
  const pendingRefundRecs = await service.listReceivables(
    'ten-1',
    'sto-1',
    {
      period: 'current_month',
      source: 'all',
      status: 'refund_pending',
      method: 'all',
      limit: 50,
      offset: 0,
    },
    refDate,
  );
  assert.deepEqual(
    pendingRefundRecs.items.map((i: any) => i.orderNumber).sort((a: number, b: number) => a - b),
    [301, 302],
  );

  // Listagem de Conciliação também mantém visibilidade explícita da pendência sem alterar expectedCents de cancelados
  const reconciliation = await service.listReconciliation(
    'ten-1',
    'sto-1',
    {
      period: 'current_month',
      method: 'all',
      reconciliationStatus: 'all',
      limit: 50,
      offset: 0,
    },
    refDate,
  );
  const rec1 = reconciliation.items.find((i: any) => i.orderId === 'ord-1-online-canceled');
  const rec2 = reconciliation.items.find((i: any) => i.orderId === 'ord-2-store-paid-pending-refund');
  assert.equal(rec1?.externalPaymentStatus, 'refund_pending');
  assert.equal(rec1?.financialReconciliationStatus, 'refund_pending');
  assert.equal(rec1?.expectedCents, 0);
  assert.equal(rec2?.externalPaymentStatus, 'refund_pending');
  assert.equal(rec2?.financialReconciliationStatus, 'refund_pending');

  assert.equal(r3?.status, 'canceled');
  assert.equal(r3?.receivedAmountCents, 0);
  assert.equal(r3?.refundedAmountCents, 0);
  assert.equal(r3?.pendingAmountCents, 0);

  assert.equal(r4?.status, 'refunded');
  assert.equal(r4?.receivedAmountCents, 0);
  assert.equal(r4?.refundedAmountCents, 0);
  assert.equal(r4?.pendingAmountCents, 0);

  assert.equal(r5?.status, 'unknown');
  assert.equal(r5?.receivedAmountCents, 0);
  assert.equal(r5?.refundedAmountCents, 0);
});

test('FinanceService (MVP-10.4 Fase 2B): protege Contas a Receber contra expected_payout não comprovado, ganhos demonstrados não liquidados e saldos negativos', async () => {
  const ordersData = [
    // 1. Pedido #349004 apenas com API de pedidos + `price.real_price` ambíguo sem semântica de repasse -> pendente = 0, recebido = 0
    {
      id: 'ord-realprice-unverified',
      order_number: 4,
      source: '99food',
      external_provider: '99food',
      customer_id: null,
      customer_name: 'Cliente 349004',
      payment_method: 'pix',
      payment_status: 'paid',
      operational_status: 'delivered',
      total_cents: 940,
      external_payment_type: 'platform_online',
      external_payment_status: 'paid',
      collection_responsibility: 'marketplace',
      financial_reconciliation_status: 'estimated',
      amount_to_collect_cents: 0,
      expected_payout_cents: 4339,
      confirmed_payout_cents: null,
      external_financial_snapshot: {
        provider: '99food',
        structuredBreakdown: {
          components: {
            provider_real_price_unverified: { valueCents: 4339, source: 'official_order_api' },
          },
        },
      },
      created_at: '2026-11-12T10:00:00Z',
    },
    // 2. Pedido com ganhos demonstrados oficiais (R$ 23,64) ainda NÃO liquidados no banco -> pending=2364, received=0
    {
      id: 'ord-demonstrated-only',
      order_number: 5,
      source: '99food',
      external_provider: '99food',
      customer_id: null,
      customer_name: 'Cliente Demonstrado',
      payment_method: 'pix',
      payment_status: 'paid',
      operational_status: 'delivered',
      total_cents: 940,
      external_payment_type: 'platform_online',
      external_payment_status: 'paid',
      collection_responsibility: 'marketplace',
      financial_reconciliation_status: 'pending_settlement',
      amount_to_collect_cents: 0,
      expected_payout_cents: null,
      demonstrated_payout_cents: 2364,
      confirmed_payout_cents: null,
      created_at: '2026-11-12T11:00:00Z',
    },
    // 3. Pedido com confirmed_payout_cents sem fonte financeira confiável (bloqueado)
    {
      id: 'ord-confirmed-untrusted',
      order_number: 6,
      source: '99food',
      external_provider: '99food',
      customer_id: null,
      customer_name: 'Cliente Não Confiável',
      payment_method: 'pix',
      payment_status: 'paid',
      operational_status: 'delivered',
      total_cents: 3000,
      external_payment_type: 'platform_online',
      external_payment_status: 'paid',
      collection_responsibility: 'marketplace',
      financial_reconciliation_status: 'settled',
      amount_to_collect_cents: 0,
      expected_payout_cents: null,
      confirmed_payout_cents: 2500,
      financial_provenance: {
        confirmed_payout: { source: 'internally_calculated' },
      },
      created_at: '2026-11-12T12:00:00Z',
    },
    // 4. Pedido efetivamente liquidado por extrato oficial com ajuste negativo
    {
      id: 'ord-settled-official',
      order_number: 7,
      source: '99food',
      external_provider: '99food',
      customer_id: null,
      customer_name: 'Cliente Liquidado',
      payment_method: 'pix',
      payment_status: 'paid',
      operational_status: 'delivered',
      total_cents: 940,
      external_payment_type: 'platform_online',
      external_payment_status: 'paid',
      collection_responsibility: 'marketplace',
      financial_reconciliation_status: 'settled',
      amount_to_collect_cents: 0,
      expected_payout_cents: null,
      demonstrated_payout_cents: 2364,
      confirmed_payout_cents: 2164,
      financial_provenance: {
        confirmed_payout: { source: 'official_statement_import' },
      },
      created_at: '2026-11-12T13:00:00Z',
    },
    // 5. Pedido com saldo líquido negativo devido à plataforma (-150) confirmado por extrato oficial
    {
      id: 'ord-negative-settled',
      order_number: 8,
      source: '99food',
      external_provider: '99food',
      customer_id: null,
      customer_name: 'Cliente Saldo Negativo',
      payment_method: 'pix',
      payment_status: 'paid',
      operational_status: 'delivered',
      total_cents: 940,
      external_payment_type: 'platform_online',
      external_payment_status: 'paid',
      collection_responsibility: 'marketplace',
      financial_reconciliation_status: 'settled',
      amount_to_collect_cents: 0,
      expected_payout_cents: null,
      demonstrated_payout_cents: -150,
      confirmed_payout_cents: -150,
      financial_provenance: {
        confirmed_payout: { source: 'official_statement_import' },
      },
      created_at: '2026-11-12T14:00:00Z',
    },
  ];

  const supabase = {
    getAdminClient: () => ({
      from: (table: string) => {
        if (table === 'stores') return makeQueryBuilder({ data: { settings: {} }, error: null });
        if (table === 'orders') return makeQueryBuilder({ data: ordersData, error: null });
        if (table === 'payment_events' || table === 'finance_receivable_settlements' || table === 'finance_manual_receivables') {
          return makeQueryBuilder({ data: [], error: null });
        }
        if (table === 'employee_settlements') {
          return makeQueryBuilder({ data: [], error: null });
        }
        throw new Error(`Unexpected table ${table}`);
      },
    }),
  } as any;

  const service = new FinanceService(supabase);
  const res = await service.listReceivables(
    'ten-1',
    'sto-1',
    { period: 'current_month', source: 'all', status: 'all', method: 'all', limit: 50, offset: 0 },
    new Date('2026-11-13T12:00:00Z'),
  );

  const rUnverified = res.items.find((i: any) => i.orderId === 'ord-realprice-unverified');
  const rDemo = res.items.find((i: any) => i.orderId === 'ord-demonstrated-only');
  const rUntrusted = res.items.find((i: any) => i.orderId === 'ord-confirmed-untrusted');
  const rSettled = res.items.find((i: any) => i.orderId === 'ord-settled-official');
  const rNegative = res.items.find((i: any) => i.orderId === 'ord-negative-settled');

  assert.equal(rUnverified?.receivedAmountCents, 0);
  assert.equal(rUnverified?.pendingAmountCents, 0);
  assert.equal(rDemo?.receivedAmountCents, 0);
  assert.equal(rDemo?.pendingAmountCents, 2364);
  assert.equal(rUntrusted?.receivedAmountCents, 0);
  assert.equal(rSettled?.receivedAmountCents, 2164);
  assert.equal(rSettled?.pendingAmountCents, 0);
  assert.equal(rNegative?.receivedAmountCents, -150);
  assert.equal(rNegative?.pendingAmountCents, 0);
});

test('getDre uses canonical order_financial_projections for Kigula Delivery fixture (GMV vs orderAmount, fees, subsidies, no double-count)', async () => {
  const kigulaProjections = [
    {
      order_id: 'ord-k1',
      sales_channel: '99food',
      operational_status: 'delivered',
      financial_state: 'known',
      primary_financial_source: 'official_financial_api',
      effective_gross_sale_cents: 335303,
      merchant_discounts_cents: 45000,
      marketplace_subsidies_cents: 12000,
      commission_cents: 65915,
      payment_fees_cents: 0,
      logistics_costs_cents: 40000,
      calculated_receivable_cents: 184388,
      historical_cmv_cents: 90000,
      historical_cmv_state: 'known',
      unrecoverable_cancelled_cmv_cents: null,
    },
    {
      order_id: 'ord-k2',
      sales_channel: '99food',
      operational_status: 'cancelled',
      financial_state: 'known',
      primary_financial_source: 'official_financial_api',
      effective_gross_sale_cents: 0,
      merchant_discounts_cents: 0,
      marketplace_subsidies_cents: 0,
      commission_cents: 0,
      payment_fees_cents: 0,
      logistics_costs_cents: 0,
      calculated_receivable_cents: 0,
      historical_cmv_cents: null,
      historical_cmv_state: 'unavailable',
      unrecoverable_cancelled_cmv_cents: 1500,
    },
  ];

  const supabase = {
    getAdminClient: () => ({
      from: (table: string) => {
        if (table === 'stores') return makeQueryBuilder({ data: { settings: { timezone: 'America/Sao_Paulo' } }, error: null });
        if (table === 'orders') {
          return makeQueryBuilder({
            data: [
              {
                id: 'ord-k1',
                status: 'delivered',
                operational_status: 'delivered',
                source: '99food',
                total_cents: 184388,
                subtotal_cents: 290303,
                delivery_fee_cents: 40000,
                discount_cents: 45000,
                merchant_funded_discount_cents: 45000,
                platform_funded_discount_cents: 12000,
                platform_fee_cents: 65915,
                net_payout_cents: 184388,
                payment_method: 'platform_online',
                payment_status: 'paid',
                created_at: '2026-11-20T15:00:00Z',
              },
              {
                id: 'ord-k2',
                status: 'cancelled',
                operational_status: 'canceled',
                source: '99food',
                total_cents: 0,
                subtotal_cents: 0,
                delivery_fee_cents: 0,
                discount_cents: 0,
                merchant_funded_discount_cents: 0,
                platform_funded_discount_cents: 0,
                platform_fee_cents: 0,
                net_payout_cents: 0,
                payment_method: 'platform_online',
                payment_status: 'cancelled',
                created_at: '2026-11-21T15:00:00Z',
              },
            ],
            error: null,
          });
        }
        if (table === 'order_financial_projections') {
          return makeQueryBuilder({ data: kigulaProjections, error: null });
        }
        if (table === 'order_inventory_consumptions') {
          return makeQueryBuilder({
            data: [
              { order_id: 'ord-k1', status: 'consumed', total_cost_cents: 90000 },
              { order_id: 'ord-k2', status: 'consumed', total_cost_cents: 1500 },
            ],
            error: null,
          });
        }
        if (table === 'payment_charges') {
          return makeQueryBuilder({ data: [{ order_id: 'ord-k1', fee_cents: 9999 }], error: null });
        }
        if (table === 'finance_manual_receivables' || table === 'finance_payables') {
          return makeQueryBuilder({ data: [], error: null });
        }
        if (table === 'employee_settlements') {
          return makeQueryBuilder({ data: [], error: null });
        }
        throw new Error(`Unexpected table ${table}`);
      },
    }),
  } as any;

  const service = new FinanceService(supabase);
  const res = await service.getDre(
    'ten-kigula',
    'sto-kigula',
    { period: 'custom', startDate: '2026-11-16', endDate: '2026-11-22' },
    new Date('2026-11-25T15:00:00Z'),
  );

  assert.equal(res.dre.grossRevenueCents, 335303);
  assert.equal(res.dre.discountsCents, 45000);
  assert.equal(res.dre.marketplaceFeesCents, 65915);
  assert.equal(res.dre.gatewayFeesCents, 0);
  assert.equal(res.dre.logisticsCostsCents, 40000);
  assert.equal(res.dre.cmvCents, 90000);
  assert.equal(res.dre.unrecoverableCancelledCmvCents, 1500);
});

test('getDre never silently ignores order_financial_projections error and uses SQL get_dre_analytics when available', async () => {
  const errSupabase = {
    getAdminClient: () => ({
      from: (table: string) => {
        if (table === 'stores') return makeQueryBuilder({ data: { settings: { timezone: 'America/Sao_Paulo' } }, error: null });
        if (table === 'orders') {
          return makeQueryBuilder({
            data: [{ id: 'ord-1', operational_status: 'delivered', payment_status: 'paid', subtotal_cents: 1800, delivery_fee_cents: 0, discount_cents: 0, total_cents: 1800, created_at: '2026-11-20T15:00:00Z' }],
            error: null,
          });
        }
        if (table === 'order_financial_projections') {
          return makeQueryBuilder({ data: null, error: { message: 'projections_read_failed' } });
        }
        return makeQueryBuilder({ data: [], error: null });
      },
    }),
  } as any;

  await assert.rejects(
    () => new FinanceService(errSupabase).getDre('t1', 's1', { period: 'current_month' }, new Date('2026-11-25T15:00:00Z')),
    /projections_read_failed/i,
  );

  const rpcSupabase = {
    getAdminClient: () => ({
      from: (table: string) => {
        if (table === 'stores') return makeQueryBuilder({ data: { settings: { timezone: 'America/Sao_Paulo' } }, error: null });
        throw new Error(`Should not query ${table} directly when get_dre_analytics RPC succeeds`);
      },
      rpc: async (fn: string) => {
        if (fn === 'get_dre_analytics') {
          return {
            data: {
              orders: {
                totalOrdersCount: 81,
                pendingProjectionOrdersCount: 0,
                eligibleOrdersCount: 81,
                knownFinancialOrdersCount: 81,
                grossRevenueCents: 335303,
                discountsCents: 45000,
                canceledOrdersCents: 0,
                refundedOrdersCents: 0,
                marketplaceFeesCents: 65915,
                orderPaymentProcessingFeesCents: 0,
                logisticsCostsCents: 40000,
                marketplaceSubsidiesCents: 12000,
              },
              gatewayFallbackFeesCents: 0,
              cmvCents: 90000,
              unrecoverableCancelledCmvCents: 1500,
              otherRevenueCents: 0,
              expenses: { operatingExpensesCents: 0, inventoryPurchasesCents: 0, categories: [] },
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
    }),
  } as any;

  const rpcRes = await new FinanceService(rpcSupabase).getDre(
    't1',
    's1',
    { period: 'custom', startDate: '2026-11-16', endDate: '2026-11-22' },
    new Date('2026-11-25T15:00:00Z'),
  );
  assert.equal(rpcRes.dre.grossRevenueCents, 335303);
  assert.equal(rpcRes.dre.marketplaceFeesCents, 65915);
  assert.equal(rpcRes.dre.unrecoverableCancelledCmvCents, 1500);
});

test('FinanceService.getDre preserves cmvUncostedRevenueCents and partial cancellation metadata from RPC', async () => {
  const rpcSupabase = {
    getAdminClient: () => ({
      from: (table: string) => {
        if (table === 'stores') return makeQueryBuilder({ data: { settings: {} }, error: null });
        return makeQueryBuilder({ data: [], error: null });
      },
      rpc: async (fn: string) => {
        if (fn === 'get_dre_analytics') {
          return {
            data: {
              orders: {
                eligibleOrdersCount: 3,
                knownFinancialOrdersCount: 3,
                grossRevenueCents: 15000,
                discountsCents: 0,
                canceledOrdersCents: 4000,
                refundedOrdersCents: 0,
              },
              gatewayFallbackFeesCents: 0,
              cmvCents: 3000,
              cmvCostedOrdersCount: 1,
              cmvPartialOrdersCount: 1,
              cmvUncostedRevenueCents: 10000,
              unrecoverableCancelledCmvCents: 1000,
              unrecoverableCancelledCmvPartialCount: 1,
              unrecoverableCancelledCmvUnknownCount: 0,
              otherRevenueCents: 0,
              expenses: { operatingExpensesCents: 0, inventoryPurchasesCents: 0, categories: [] },
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
    }),
  } as any;

  const res = await new FinanceService(rpcSupabase).getDre('t1', 's1', { period: '30d' });
  assert.equal(res.cmvCoverage.uncostedRevenueCents, 10000);
  assert.equal(res.cmvCoverage.partialOrdersCount, 1);
  assert.equal(res.cmvCoverage.isPartial, true);
  assert.equal(res.dre.unrecoverableCancelledCmvCents, 1000);
  assert.equal(res.cmvCoverage.unrecoverableCancelledCmvPartialCount, 1);
  assert.equal(res.cmvCoverage.unrecoverableCancelledCmvIsPartial, true);
});

test('FinanceService.getOverview and getDre keep sold CMV complete while flagging completely unknown post-prep cancellation loss', async () => {
  const rpcSupabase = {
    getAdminClient: () => ({
      from: (table: string) => {
        if (table === 'stores') return makeQueryBuilder({ data: { settings: {} }, error: null });
        return makeQueryBuilder({ data: [], error: null });
      },
      rpc: async (fn: string) => {
        if (fn === 'get_dre_analytics') {
          return {
            data: {
              orders: {
                eligibleOrdersCount: 2,
                knownFinancialOrdersCount: 2,
                grossRevenueCents: 10000,
                discountsCents: 0,
                canceledOrdersCents: 3000,
                refundedOrdersCents: 0,
              },
              gatewayFallbackFeesCents: 0,
              cmvCents: 3500,
              cmvCostedOrdersCount: 2,
              cmvPartialOrdersCount: 0,
              cmvUncostedRevenueCents: 0,
              unrecoverableCancelledCmvCents: 0,
              unrecoverableCancelledCmvPartialCount: 0,
              unrecoverableCancelledCmvUnknownCount: 1,
              otherRevenueCents: 0,
              expenses: { operatingExpensesCents: 1000, inventoryPurchasesCents: 0, categories: [] },
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
    }),
  } as any;

  const svc = new FinanceService(rpcSupabase);
  const dre = await svc.getDre('t1', 's1', { period: '30d' });
  assert.equal(dre.cmvCoverage.isPartial, false);
  assert.equal(dre.cmvCoverage.coveragePercent, 100);
  assert.equal(dre.dre.unrecoverableCancelledCmvCents, 0);
  assert.equal(dre.cmvCoverage.unrecoverableCancelledCmvUnknownCount, 1);
  assert.equal(dre.cmvCoverage.unrecoverableCancelledCmvIsPartial, true);

  const overview = await svc.getOverview('t1', 's1', { period: '30d' });
  assert.equal(overview.kpis.cmvIsPartial, false);
  assert.equal(overview.kpis.unrecoverableCancelledCmvCents, 0);
  assert.equal(overview.kpis.unrecoverableCancelledCmvIsPartial, true);
});


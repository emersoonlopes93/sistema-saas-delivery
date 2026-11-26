import test from 'node:test';
import assert from 'node:assert/strict';
import { FinanceLedgerService, isFinanceLedgerPostingEnabled } from './finance-ledger.service.js';
import { FinanceRoutingService } from './finance-routing.service.js';
import { OrderProjectionAndProfitabilityService } from './order-projection-and-profitability.service.js';
import { Food99FinancialReconciliationService } from '../integrations/food99-financial-reconciliation.service.js';

function makeSupabaseMock(handlers: {
  rpc?: (fn: string, params: any) => any;
  from?: (table: string) => any;
}) {
  return {
    getAdminClient() {
      return {
        rpc: async (fn: string, params: any) => handlers.rpc?.(fn, params) ?? { data: null, error: null },
        from: (table: string) => handlers.from?.(table),
      };
    },
  } as any;
}

test('FinanceLedgerService keeps posting disabled by default unless env flag is true', () => {
  const prev = process.env.FINANCE_LEDGER_POSTING_ENABLED;
  delete process.env.FINANCE_LEDGER_POSTING_ENABLED;
  assert.equal(isFinanceLedgerPostingEnabled(), false);
  if (prev !== undefined) process.env.FINANCE_LEDGER_POSTING_ENABLED = prev;
});

test('FinanceLedgerService separates available, projected, in-transit and blocked balances accurately', async () => {
  const accounts = [
    {
      id: 'acc-bank',
      tenant_id: 't1',
      store_id: 's1',
      name: 'Banco Principal',
      canonical_type: 'bank_account',
      account_subtype: 'checking',
      account_type: 'checking',
      account_masked: '1234-5',
      opening_balance_cents: 10000,
      active: true,
      created_at: '2026-11-25T00:00:00Z',
      updated_at: '2026-11-25T00:00:00Z',
    },
    {
      id: 'acc-99food',
      tenant_id: 't1',
      store_id: 's1',
      name: 'Recebíveis 99Food',
      canonical_type: 'marketplace_receivable',
      account_subtype: 'marketplace',
      account_type: 'other',
      account_masked: '99FOOD-REC',
      opening_balance_cents: 0,
      active: true,
      created_at: '2026-11-25T00:00:00Z',
      updated_at: '2026-11-25T00:00:00Z',
    },
  ];

  const balances = [
    {
      account_id: 'acc-bank',
      available_cents: 15000,
      projected_cents: 0,
      in_transit_cents: 0,
      blocked_cents: 0,
      total_managed_cents: 15000,
      last_movement_at: '2026-11-25T10:00:00Z',
    },
    {
      account_id: 'acc-99food',
      available_cents: 0,
      projected_cents: 184388,
      in_transit_cents: 0,
      blocked_cents: 0,
      total_managed_cents: 184388,
      last_movement_at: '2026-11-25T10:00:00Z',
    },
  ];

  const svc = new FinanceLedgerService(
    makeSupabaseMock({
      rpc: (fn) => {
        if (fn === 'compute_finance_account_balances') return { data: balances, error: null };
        return { data: null, error: null };
      },
      from: () => ({
        select: () => ({
          eq() { return this; },
          order() { return this; },
          then: (res: any) => res({ data: accounts, error: null }),
        }),
      }),
    }),
  );

  const summary = await svc.listAccounts('t1', 's1');
  assert.equal(summary.totals.availableCents, 15000);
  assert.equal(summary.totals.projectedCents, 184388);
  assert.equal(summary.totals.inTransitCents, 0);
  assert.equal(summary.ledgerPostingEnabled, false);
});

test('FinanceRoutingService records explicit issue instead of inventing account when no rule matches', async () => {
  let upsertedIssue: any = null;
  const supabase = makeSupabaseMock({
    from: (table) => {
      if (table === 'finance_receipt_routing_rules') {
        return {
          select: () => ({
            eq() { return this; },
            order() { return this; },
            then: (res: any) => res({ data: [], error: null }),
          }),
        };
      }
      if (table === 'finance_routing_issues') {
        return {
          upsert: (payload: any) => {
            upsertedIssue = payload;
            return {
              select: () => ({
                single: async () => ({ data: { id: 'issue-1' }, error: null }),
              }),
            };
          },
        };
      }
      return {};
    },
  });
  const svc = new FinanceRoutingService(supabase, new FinanceLedgerService(supabase));

  const res = await svc.resolveDestinationForContext({
    tenantId: 't1',
    storeId: 's1',
    originDomain: 'order_payment_allocation',
    originEntityId: 'ord-1:1',
    salesChannel: 'storefront',
    paymentMethod: 'pix',
    collectionResponsibility: 'gateway',
    amountCents: 3500,
  });

  assert.equal(res.matched, false);
  assert.equal(res.rule, null);
  assert.equal(res.issueId, 'issue-1');
  assert.equal(upsertedIssue.reason_code, 'NO_ROUTING_RULE');
});

test('OrderProjectionAndProfitabilityService marks missing CMV as unavailable (never 0) and separates announced vs net', async () => {
  const projections = [
    {
      id: 'p1',
      order_id: 'o1',
      sales_channel: '99food',
      delivery_mode: 'marketplace_delivery',
      competence_date: '2026-11-25',
      operational_status: 'delivered',
      payment_timing: 'marketplace_managed',
      primary_financial_source: 'official_financial_api',
      has_api_fact: true,
      has_xlsx_fact: false,
      revision: 1,
      cmv_state: 'known',
      financial_state: 'known',
      announced_price_cents: 4200,
      announced_price_state: 'known',
      effective_gross_sale_cents: 1800,
      effective_gross_sale_state: 'known',
      customer_paid_cents: 1800,
      customer_paid_state: 'known',
      merchant_discounts_cents: 0,
      merchant_discounts_state: 'known',
      marketplace_subsidies_cents: 0,
      marketplace_subsidies_state: 'known',
      commission_cents: 300,
      commission_state: 'known',
      payment_fees_cents: 0,
      payment_fees_state: 'known',
      logistics_costs_cents: 0,
      logistics_costs_state: 'known',
      other_adjustments_cents: 0,
      other_adjustments_state: 'known',
      estimated_receivable_cents: 1500,
      estimated_receivable_state: 'known',
      calculated_receivable_cents: 1500,
      calculated_receivable_state: 'known',
      processed_payout_cents: 1500,
      processed_payout_state: 'known',
      confirmed_bank_receipt_cents: null,
      confirmed_bank_receipt_state: 'unavailable',
      historical_cmv_cents: 700,
      historical_cmv_state: 'known',
      contribution_margin_cents: 800,
      contribution_margin_state: 'known',
      unrecoverable_cancelled_cmv_cents: null,
      provenance_json: { orderNumber: 101 },
      updated_at: '2026-11-25T10:00:00Z',
    },
    {
      id: 'p2',
      order_id: 'o2',
      sales_channel: 'storefront',
      delivery_mode: 'own_delivery',
      competence_date: '2026-11-25',
      operational_status: 'delivered',
      payment_timing: 'immediate_counter',
      primary_financial_source: 'order_snapshot',
      has_api_fact: false,
      has_xlsx_fact: false,
      revision: 1,
      cmv_state: 'unavailable',
      financial_state: 'known',
      announced_price_cents: 1800,
      announced_price_state: 'known',
      effective_gross_sale_cents: 1800,
      effective_gross_sale_state: 'known',
      customer_paid_cents: 1800,
      customer_paid_state: 'known',
      merchant_discounts_cents: 0,
      merchant_discounts_state: 'known',
      marketplace_subsidies_cents: null,
      marketplace_subsidies_state: 'not_applicable',
      commission_cents: 0,
      commission_state: 'not_applicable',
      payment_fees_cents: 0,
      payment_fees_state: 'known',
      logistics_costs_cents: 0,
      logistics_costs_state: 'known',
      other_adjustments_cents: 0,
      other_adjustments_state: 'not_applicable',
      estimated_receivable_cents: 1800,
      estimated_receivable_state: 'known',
      calculated_receivable_cents: 1800,
      calculated_receivable_state: 'known',
      processed_payout_cents: 1800,
      processed_payout_state: 'known',
      confirmed_bank_receipt_cents: null,
      confirmed_bank_receipt_state: 'unavailable',
      historical_cmv_cents: null,
      historical_cmv_state: 'unavailable',
      contribution_margin_cents: null,
      contribution_margin_state: 'unavailable',
      unrecoverable_cancelled_cmv_cents: null,
      provenance_json: { orderNumber: 102 },
      updated_at: '2026-11-25T10:05:00Z',
    },
  ];

  const svc = new OrderProjectionAndProfitabilityService(
    makeSupabaseMock({
      rpc: (fn) => {
        if (fn === 'get_profitability_analytics') {
          return {
            data: {
              totalFiltered: 2,
              limit: 50,
              offset: 0,
              coverage: {
                totalOrdersCount: 2,
                knownFinancialOrdersCount: 2,
                estimatedFinancialOrdersCount: 0,
                unavailableFinancialOrdersCount: 0,
                knownCmvOrdersCount: 1,
                unavailableCmvOrdersCount: 1,
                financialCoveragePercent: 100,
                cmvCoveragePercent: 50,
                isPartial: true,
                warnings: ['1 pedido sem CMV histórico apurado.'],
              },
              summary: {
                ordersCount: 2,
                announcedPriceTotalCents: 6000,
                effectiveGrossSaleCents: 3600,
                netReceivableTotalCents: 3300,
                confirmedBankReceiptCents: 0,
                marketplaceCommissionTotalCents: 300,
                gatewayFeesTotalCents: 0,
                logisticsCostsTotalCents: 0,
                merchantDiscountsTotalCents: 0,
                marketplaceSubsidiesTotalCents: 0,
                historicalCmvTotalCents: 700,
                unrecoverableCancelledCmvCents: 0,
                grossMarginBeforeChannelFeesCents: 2900,
                contributionMarginAfterCmvCents: 800,
              },
              byChannel: [
                {
                  sales_channel: '99food',
                  orders_count: 1,
                  announced_price_cents: 4200,
                  effective_gross_sale_cents: 1800,
                  net_receivable_cents: 1500,
                  commission_cents: 300,
                  payment_fees_cents: 0,
                  logistics_costs_cents: 0,
                  historical_cmv_cents: 700,
                  has_known_cmv: true,
                  contribution_after_cmv_cents: 800,
                  financial_known_orders_count: 1,
                  cmv_known_orders_count: 1,
                },
                {
                  sales_channel: 'storefront',
                  orders_count: 1,
                  announced_price_cents: 1800,
                  effective_gross_sale_cents: 1800,
                  net_receivable_cents: 1800,
                  commission_cents: 0,
                  payment_fees_cents: 0,
                  logistics_costs_cents: 0,
                  historical_cmv_cents: null,
                  has_known_cmv: false,
                  contribution_after_cmv_cents: null,
                  financial_known_orders_count: 1,
                  cmv_known_orders_count: 0,
                },
              ],
              byDeliveryMode: [],
              byProduct: [],
              orders: projections,
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
      from: (table) => {
        if (table === 'stores') {
          return {
            select: () => ({
              eq() { return this; },
              maybeSingle: async () => ({ data: { settings: { timezone: 'America/Sao_Paulo' } }, error: null }),
            }),
          };
        }
        if (table === 'finance_payables') {
          return {
            select: () => ({
              eq() { return this; },
              neq() { return this; },
              gte() { return this; },
              lte() { return this; },
              then: (res: any) => res({ data: [], error: null }),
            }),
          };
        }
        return {};
      },
    }),
  );

  const report = await svc.getMultichannelProfitability(
    't1',
    's1',
    { period: 'today', deliveryMode: 'all', limit: 50, offset: 0 },
    false,
    new Date('2026-11-25T15:00:00Z'),
  );

  assert.equal(report.coverage.totalOrdersCount, 2);
  assert.equal(report.coverage.knownCmvOrdersCount, 1);
  assert.equal(report.coverage.unavailableCmvOrdersCount, 1);
  assert.equal(report.coverage.cmvCoveragePercent, 50);
  assert.equal(report.coverage.isPartial, true);

  const ch99 = report.byChannel.find((c) => c.channel === '99food')!;
  const chOwn = report.byChannel.find((c) => c.channel === 'storefront')!;
  assert.equal(ch99.announcedPriceCents, 4200);
  assert.equal(ch99.netReceivableCents, 1500);
  assert.equal(ch99.historicalCmvCents, 700);
  assert.equal(ch99.contributionAfterCmvCents, 800);
  assert.equal(chOwn.historicalCmvCents, null);
  assert.equal(chOwn.contributionAfterCmvCents, null);
});

test('FinanceLedgerService blocks transfers, manual movements, and reconciliation adjustments in shadow mode', async () => {
  const prev = process.env.FINANCE_LEDGER_POSTING_ENABLED;
  delete process.env.FINANCE_LEDGER_POSTING_ENABLED;

  const svc = new FinanceLedgerService(
    makeSupabaseMock({
      from: (table) => {
        if (table === 'finance_ledger_rollout_policies') {
          return {
            select: () => ({
              eq() { return this; },
              maybeSingle: async () => ({ data: { ledger_posting_enabled: false }, error: null }),
            }),
          };
        }
        return {};
      },
    }),
  );

  try {
    await assert.rejects(
      () =>
        svc.postTransfer('t1', 's1', 'u1', {
          fromAccountId: '11111111-1111-4111-8111-111111111111',
          toAccountId: '22222222-2222-4222-8222-222222222222',
          toBucket: 'available',
          amountCents: 1000,
          effectiveDate: '2026-11-25',
          reason: 'Teste sombra',
          idempotencyKey: '33333333-3333-4333-8333-333333333333',
        }),
      /FINANCE_LEDGER_POSTING_ENABLED=false/i,
    );

    await assert.rejects(
      () =>
        svc.postManualMovement('t1', 's1', 'u1', {
          accountId: '11111111-1111-4111-8111-111111111111',
          movementType: 'inflow',
          balanceBucket: 'available',
          amountCents: 1000,
          effectiveDate: '2026-11-25',
          reason: 'Teste sombra',
          idempotencyKey: '44444444-4444-4444-8444-444444444444',
        }),
      /FINANCE_LEDGER_POSTING_ENABLED=false/i,
    );

    await assert.rejects(
      () =>
        svc.reconcileAccountStatement('t1', 's1', 'acc-1', 'u1', {
          statementDate: '2026-11-25',
          statementBalanceCents: 5000,
          createAdjustmentIfDivergent: true,
          allowNegativeBalance: false,
          idempotencyKey: '55555555-5555-4555-8555-555555555555',
        }),
      /FINANCE_LEDGER_POSTING_ENABLED=false/i,
    );
  } finally {
    if (prev !== undefined) process.env.FINANCE_LEDGER_POSTING_ENABLED = prev;
  }
});

test('FinanceRoutingService surfaces RPC errors for immutable posted allocations and unconfirmed courier cash', async () => {
  const routingFrom = (table: string) => {
    if (table === 'orders') {
      return {
        select: () => ({
          eq() { return this; },
          maybeSingle: async () => ({ data: { id: 'ord-1', total_cents: 1000 }, error: null }),
        }),
      };
    }
    if (table === 'finance_receipt_routing_rules') {
      return {
        select: () => ({
          eq() { return this; },
          order() { return this; },
          then: (res: any) => res({ data: [], error: null }),
        }),
      };
    }
    if (table === 'finance_routing_issues') {
      return {
        upsert: () => ({
          select: () => ({
            single: async () => ({ data: { id: 'issue-1' }, error: null }),
          }),
        }),
      };
    }
    return {};
  };

  const immutableSvc = new FinanceRoutingService(
    makeSupabaseMock({
      from: routingFrom,
      rpc: () => ({
        data: null,
        error: { message: 'ledger_allocation_immutable_after_posting' },
      }),
    }),
    new FinanceLedgerService(makeSupabaseMock({})),
  );

  await assert.rejects(
    () =>
      immutableSvc.upsertOrderPaymentAllocations('t1', 's1', 'ord-1', 'u1', {
        idempotencyKey: '66666666-6666-4666-8666-666666666666',
        allocations: [
          {
            paymentMethod: 'pix',
            amountCents: 1000,
            collectionResponsibility: 'store',
            receiptModality: 'advance',
            isAdvancePayment: true,
            paymentTiming: 'pay_in_advance',
            paymentConfirmed: true,
            paymentEvidenceRef: 'PIX-123',
            courierConfirmed: false,
          },
        ],
      }),
    /estorno|ledger_allocation_immutable_after_posting/i,
  );

  const courierSvc = new FinanceRoutingService(
    makeSupabaseMock({
      from: routingFrom,
      rpc: () => ({
        data: null,
        error: { message: 'courier_confirmation_required_before_collection' },
      }),
    }),
    new FinanceLedgerService(makeSupabaseMock({})),
  );

  await assert.rejects(
    () =>
      courierSvc.upsertOrderPaymentAllocations('t1', 's1', 'ord-1', 'u1', {
        idempotencyKey: '77777777-7777-4777-8777-777777777777',
        allocations: [
          {
            paymentMethod: 'cash',
            amountCents: 1000,
            collectionResponsibility: 'courier',
            receiptModality: 'on_delivery',
            isAdvancePayment: false,
            paymentTiming: 'pay_on_delivery',
            paymentConfirmed: false,
            courierConfirmed: false,
          },
        ],
      }),
    /entregador|courier_confirmation_required_before_collection/i,
  );
});

test('FinanceLedgerService isStorePostingEnabled and reverseTransaction are fail-closed when policy is missing or query errors', async () => {
  const prev = process.env.FINANCE_LEDGER_POSTING_ENABLED;
  process.env.FINANCE_LEDGER_POSTING_ENABLED = 'true';

  try {
    const missingPolicySvc = new FinanceLedgerService(
      makeSupabaseMock({
        from: () => ({
          select: () => ({
            eq() { return this; },
            limit() { return this; },
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      }),
    );
    assert.equal(await missingPolicySvc.isStorePostingEnabled('t1', 's1'), false);

    const errPolicySvc = new FinanceLedgerService(
      makeSupabaseMock({
        from: () => ({
          select: () => ({
            eq() { return this; },
            limit() { return this; },
            maybeSingle: async () => ({ data: null, error: { message: 'db_timeout' } }),
          }),
        }),
      }),
    );
    assert.equal(await errPolicySvc.isStorePostingEnabled('t1', 's1'), false);

    await assert.rejects(
      () =>
        missingPolicySvc.reverseTransaction('t1', 's1', 'u1', 'tx-1', {
          reason: 'Estorno sem política',
          idempotencyKey: '88888888-8888-4888-8888-888888888888',
        }),
      /fail-closed|não está explicitamente habilitada/i,
    );
  } finally {
    if (prev !== undefined) process.env.FINANCE_LEDGER_POSTING_ENABLED = prev;
    else delete process.env.FINANCE_LEDGER_POSTING_ENABLED;
  }
});

test('Food99FinancialReconciliationService.confirmSettlementBankReceipt routes only 99Food receivable and records outbox on post failure', async () => {
  const prev = process.env.FINANCE_LEDGER_POSTING_ENABLED;
  process.env.FINANCE_LEDGER_POSTING_ENABLED = 'true';

  const outboxWrites: any[] = [];
  const issueWrites: any[] = [];
  let rpcPostedFromAccount: string | null = null;

  const makeSvc = (rules: any[], rpcErr: any = null) =>
    new Food99FinancialReconciliationService(
      makeSupabaseMock({
        rpc: (fn, params) => {
          if (fn === 'confirm_99food_settlement_bank_receipt') {
            return { data: { confirmationId: 'conf-1', status: 'confirmed' }, error: null };
          }
          if (fn === 'post_finance_ledger_transaction') {
            rpcPostedFromAccount = params.p_from_account_id;
            if (rpcErr) return { data: null, error: rpcErr };
            return { data: { transactionId: 'tx-99' }, error: null };
          }
          return { data: null, error: null };
        },
        from: (table) => {
          if (table === 'finance_ledger_rollout_policies') {
            return {
              select: () => ({
                eq() { return this; },
                maybeSingle: async () => ({ data: { ledger_posting_enabled: true }, error: null }),
              }),
            };
          }
          if (table === 'marketplace_financial_settlements') {
            return {
              select: () => ({
                eq() { return this; },
                maybeSingle: async () => ({ data: { id: 'set-1', connection_id: 'conn-99', provider: '99food' }, error: null }),
              }),
            };
          }
          if (table === 'finance_receipt_routing_rules') {
            return {
              select: () => ({
                eq() { return this; },
                order: async () => ({ data: rules, error: null }),
              }),
            };
          }
          if (table === 'finance_routing_issues') {
            return {
              upsert: async (row: any) => {
                issueWrites.push(row);
                return { data: row, error: null };
              },
            };
          }
          if (table === 'finance_ledger_outbox') {
            return {
              upsert: async (row: any) => {
                outboxWrites.push({ op: 'upsert', ...row });
                return { data: row, error: null };
              },
              update: (patch: any) => ({
                eq() { return this; },
                then: (res: any) => {
                  outboxWrites.push({ op: 'update', ...patch });
                  return res({ data: null, error: null });
                },
              }),
            };
          }
          return {};
        },
      }),
      {} as any,
      {} as any,
    );

  try {
    // 1. Loja com iFood e 99Food simultâneos: deve ignorar regra iFood e usar exclusivamente conta 99Food
    const svc1 = makeSvc([
      {
        priority: 1,
        sales_channel: 'ifood',
        provider_code: 'ifood',
        connection_id: 'conn-ifood',
        collection_responsibility: 'marketplace',
        receipt_modality: 'settlement',
        finance_bank_accounts: { id: 'acc-ifood', canonical_type: 'marketplace_receivable', provider_code: 'ifood', active: true },
      },
      {
        priority: 2,
        sales_channel: '99food',
        provider_code: '99food',
        connection_id: 'conn-99',
        collection_responsibility: 'marketplace',
        receipt_modality: 'settlement',
        finance_bank_accounts: { id: 'acc-99food', canonical_type: 'marketplace_receivable', provider_code: '99food', active: true },
      },
    ]);
    await svc1.confirmSettlementBankReceipt('t1', 's1', 'set-1', 'u1', {
      bankAccountId: 'acc-bank',
      confirmedAmountCents: 184388,
      confirmedDate: '2026-11-25',
      bankReference: 'TED-184388',
      idempotencyKey: '99999999-9999-4999-8999-999999999901',
    });
    assert.equal(rpcPostedFromAccount, 'acc-99food');
    assert.equal(outboxWrites.some((w) => w.op === 'update' && w.status === 'posted'), true);

    // 2. Sem regra válida: registra pendência explícita em finance_routing_issues + failed_blocked na outbox (nunca pega conta arbitrária)
    const svcNoRule = makeSvc([]);
    await svcNoRule.confirmSettlementBankReceipt('t1', 's1', 'set-2', 'u1', {
      bankAccountId: 'acc-bank',
      confirmedAmountCents: 184388,
      confirmedDate: '2026-11-25',
      bankReference: 'TED-NO-RULE',
      idempotencyKey: '99999999-9999-4999-8999-999999999902',
    });
    assert.equal(issueWrites.some((i) => i.reason_code === 'NO_ROUTING_RULE' && i.origin_entity_id === 'set-2'), true);
    assert.equal(outboxWrites.some((w) => w.status === 'failed_blocked' && w.origin_entity_id === 'set-2'), true);

    // 3. Timeout/falha pós-commit na liquidação: outbox permanece pending para retry idempotente
    const svcFail = makeSvc(
      [
        {
          priority: 1,
          sales_channel: '99food',
          provider_code: '99food',
          connection_id: 'conn-99',
          collection_responsibility: 'marketplace',
          receipt_modality: 'settlement',
          finance_bank_accounts: { id: 'acc-99food', canonical_type: 'marketplace_receivable', provider_code: '99food', active: true },
        },
      ],
      { message: 'post_timeout' },
    );
    await assert.rejects(
      () =>
        svcFail.confirmSettlementBankReceipt('t1', 's1', 'set-3', 'u1', {
          bankAccountId: 'acc-bank',
          confirmedAmountCents: 184388,
          confirmedDate: '2026-11-25',
          bankReference: 'TED-TIMEOUT',
          idempotencyKey: '99999999-9999-4999-8999-999999999903',
        }),
      /outbox durável/i,
    );
    assert.equal(outboxWrites.some((w) => w.op === 'update' && w.status === 'pending' && w.last_error === 'post_timeout'), true);
  } finally {
    if (prev !== undefined) process.env.FINANCE_LEDGER_POSTING_ENABLED = prev;
    else delete process.env.FINANCE_LEDGER_POSTING_ENABLED;
  }
});

test('Food99FinancialReconciliationService.selfAuthorizeConnection rejects superseded attempt and blocked state, and blocks when NINE9FOOD_FINANCIAL_API_ENABLED=false', async () => {
  const prevApiFlag = process.env.NINE9FOOD_FINANCIAL_API_ENABLED;
  const prevSandboxUrl = process.env.NINE9FOOD_FINANCIAL_SANDBOX_BASE_URL;
  delete process.env.NINE9FOOD_FINANCIAL_API_ENABLED;

  let rpcCalled = false;
  let fromCalled = false;
  let httpCalled = false;
  const disabledSvc = new Food99FinancialReconciliationService(
    makeSupabaseMock({
      rpc: () => {
        rpcCalled = true;
        return { data: null, error: null };
      },
      from: () => {
        fromCalled = true;
        return {};
      },
    }),
    { getPlatformCredentials: () => ({ appId: 'app-1', appSecret: 'sec-1' }) } as any,
    {
      fetchBillDetailPage: async () => {
        httpCalled = true;
        return { items: [] };
      },
    } as any,
  );

  try {
    await assert.rejects(
      () => disabledSvc.selfAuthorizeConnection('t1', 's1', 'conn-1', 'u1', { acknowledgeTerms: true }),
      /NINE9FOOD_FINANCIAL_API_ENABLED=false/i,
    );
    assert.equal(rpcCalled, false);
    assert.equal(fromCalled, false);
    assert.equal(httpCalled, false);

    process.env.NINE9FOOD_FINANCIAL_API_ENABLED = 'true';
    process.env.NINE9FOOD_FINANCIAL_SANDBOX_BASE_URL = 'https://127.0.0.1:19999';
    process.env.NINE9FOOD_FINANCIAL_ALLOWED_HOSTS = '127.0.0.1';
    const makeSelfSvc = (completeResp: any) =>
    new Food99FinancialReconciliationService(
      makeSupabaseMock({
        rpc: (fn) => {
          if (fn === 'begin_99food_financial_self_verification') {
            return {
              data: {
                connectionId: 'conn-1',
                environment: 'sandbox',
                externalStoreId: 'ext-1',
                effectiveAppShopId: 'shop-1',
                attemptId: 'att-1',
              },
              error: null,
            };
          }
          if (fn === 'complete_99food_financial_self_verification') {
            return { data: completeResp, error: null };
          }
          return { data: null, error: null };
        },
        from: () => ({
          select: () => ({
            eq() { return this; },
            limit() { return this; },
            maybeSingle: async () => ({
              data: {
                id: 'conn-1',
                tenant_id: 't1',
                store_id: 's1',
                provider: '99food',
                mode: 'sandbox',
                environment: 'sandbox',
                external_store_id: 'ext-1',
                financial_emergency_blocked: false,
              },
              error: null,
            }),
          }),
        }),
      }),
      { getPlatformCredentials: () => ({ appId: 'app-1', appSecret: 'sec-1' }) } as any,
      { fetchBillDetailPage: async () => ({ items: [] }) } as any,
    );

  await assert.rejects(
    () =>
      makeSelfSvc({
        financialApiAuthorized: false,
        financialAuthState: 'rejected',
        failureCode: 'verification_attempt_superseded',
        failureMessage: 'Tentativa substituída.',
      }).selfAuthorizeConnection('t1', 's1', 'conn-1', 'u1', { acknowledgeTerms: true }),
    /substituída/i,
  );

  await assert.rejects(
    () =>
      makeSelfSvc({
        financialApiAuthorized: false,
        financialAuthState: 'blocked',
        failureCode: 'financial_connection_emergency_blocked',
      }).selfAuthorizeConnection('t1', 's1', 'conn-1', 'u1', { acknowledgeTerms: true }),
    /bloqueada/i,
  );
  } finally {
    if (prevApiFlag !== undefined) process.env.NINE9FOOD_FINANCIAL_API_ENABLED = prevApiFlag;
    else delete process.env.NINE9FOOD_FINANCIAL_API_ENABLED;
    if (prevSandboxUrl !== undefined) process.env.NINE9FOOD_FINANCIAL_SANDBOX_BASE_URL = prevSandboxUrl;
    else delete process.env.NINE9FOOD_FINANCIAL_SANDBOX_BASE_URL;
  }
});

test('FinanceLedgerService.previewBackfill uses SQL RPC fail-closed, validates audit insert, and surfaces missing routing rules', async () => {
  const errSvc = new FinanceLedgerService(
    makeSupabaseMock({
      rpc: () => ({ data: null, error: { message: 'preview_rpc_failed' } }),
    }),
  );
  await assert.rejects(() => errSvc.previewBackfill('t1', 's1'), /fail-closed/i);

  const okSvc = new FinanceLedgerService(
    makeSupabaseMock({
      rpc: (fn) => {
        if (fn === 'preview_finance_backfill') {
          return {
            data: {
              counts: {
                eligiblePaidOrders: 120,
                eligiblePayables: 2,
                eligibleConfirmedSettlements: 1,
                eligibleCourierBatches: 0,
                eligibleDriverPayouts: 0,
                alreadyPostedOrigins: 0,
                pendingBackfillOrigins: 123,
                missingRoutingDestinations: 0,
                accountsCount: 3,
                routingRulesCount: 0,
              },
              totalsCents: {
                ordersNetRecognizedCents: 283606,
                payablesOutflowCents: 0,
                confirmedSettlementsCents: 184388,
                courierBatchesCents: 0,
                driverPayoutsCents: 0,
              },
              byMovementType: [
                { movementType: 'order_sale', originDomain: 'order_sale', eligibleCount: 120, postedCount: 0, pendingCount: 120, totalCents: 283606 },
              ],
              byAccount: [
                { accountId: 'acc-1', accountName: 'Caixa', accountType: 'cash_register', currentBalanceCents: 0, simulatedDeltaCents: 283606, projectedAfterBackfillCents: 283606 },
              ],
              cutoff: {
                cutoffAt: '2026-11-26T00:00:00-03:00',
                cutoffTimezone: 'America/Sao_Paulo',
                cutoffDate: '2026-11-26',
                openingConfirmedAt: null,
                openingEvidenceRef: null,
              },
              coverage: {
                knownOrdersCount: 120,
                estimatedOrdersCount: 2,
                unavailableOrdersCount: 23,
              },
              routingDiagnostics: {
                liquidAccountsCount: 1,
                routingRulesCount: 0,
                ambiguousRulesCount: 0,
                incompatibleRulesCount: 0,
                missingDestinationOrdersCount: 0,
                openIssuesCount: 0,
              },
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
      from: (table) => {
        if (table === 'finance_ledger_rollout_policies') {
          return {
            select: () => ({
              eq() { return this; },
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          };
        }
        if (table === 'finance_backfill_runs') {
          return {
            insert: async () => ({ error: { message: 'audit_insert_failed' } }),
          };
        }
        return {};
      },
    }),
  );

  const preview = await okSvc.previewBackfill('t1', 's1', 'u1', false);
  assert.equal(preview.counts.eligiblePaidOrders, 120);
  assert.equal(preview.counts.routingRulesCount, 0);
  assert.equal(preview.coverage?.unavailableOrdersCount, 23);
  assert.equal(preview.byAccount?.[0]?.simulatedDeltaCents, 283606);
  assert.equal(preview.byAccount?.[0]?.projectedAfterBackfillCents, 283606);
  assert.equal(preview.totalsCents.ordersNetRecognizedCents, 283606);
  assert.equal(preview.warnings.some((w) => w.includes('finance_receipt_routing_rules')), true);
  assert.equal(preview.warnings.some((w) => w.includes('financial_state=unavailable')), true);

  await assert.rejects(() => okSvc.previewBackfill('t1', 's1', 'u1', true), /finance_backfill_runs/i);
});

test('FinanceLedgerService.confirmFinancialOpening enforces global flag and maps cutoff/prerequisite errors', async () => {
  const prevFlag = process.env.FINANCE_LEDGER_POSTING_ENABLED;
  process.env.FINANCE_LEDGER_POSTING_ENABLED = 'false';
  try {
    const svc = new FinanceLedgerService(
      makeSupabaseMock({
        rpc: (fn) => {
          if (fn === 'confirm_finance_opening_and_rollout') {
            return { data: null, error: { message: 'opening_prerequisites_not_met:no_routing_rules' } };
          }
          return { data: null, error: null };
        },
      }),
    );

    await assert.rejects(
      () =>
        svc.confirmFinancialOpening('t1', 's1', 'u1', {
          cutoffAt: '2026-11-26T00:00:00-03:00',
          activatePosting: true,
          balances: [],
        }),
      /FINANCE_LEDGER_POSTING_ENABLED/i,
    );

    await assert.rejects(
      () =>
        svc.confirmFinancialOpening('t1', 's1', 'u1', {
          cutoffAt: '2026-11-26T00:00:00-03:00',
          activatePosting: false,
          balances: [{ accountId: 'acc-1', balanceBucket: 'available', openingBalanceCents: 10000 }],
        }),
      /Pré-requisitos de abertura financeira não satisfeitos/i,
    );

    await assert.rejects(
      () => svc.updateRolloutPolicy('t1', 's1', 'u1', { ledgerPostingEnabled: true }),
      /FINANCE_LEDGER_POSTING_ENABLED/i,
    );

    process.env.FINANCE_LEDGER_POSTING_ENABLED = 'true';
    await assert.rejects(
      () =>
        svc.confirmFinancialOpening('t1', 's1', 'u1', {
          cutoffAt: '2026-11-26T00:00:00-03:00',
          activatePosting: true,
          balances: [],
        }),
      /saldos iniciais de todas as contas ativas/i,
    );

    const bypassSvc = new FinanceLedgerService(
      makeSupabaseMock({
        from: (table) => {
          if (table === 'finance_ledger_rollout_policies') {
            return {
              upsert: () => ({
                select: () => ({
                  single: async () => ({
                    data: null,
                    error: { message: 'opening_prerequisites_not_met:incomplete_opening_balances' },
                  }),
                }),
              }),
            };
          }
          return {};
        },
      }),
    );
    await assert.rejects(
      () => bypassSvc.updateRolloutPolicy('t1', 's1', 'u1', { ledgerPostingEnabled: true }),
      /Pré-requisitos de abertura financeira não satisfeitos/i,
    );
  } finally {
    process.env.FINANCE_LEDGER_POSTING_ENABLED = prevFlag;
  }
});

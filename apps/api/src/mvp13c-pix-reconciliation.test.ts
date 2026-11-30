import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  computeSettlementEvidenceHash,
  extractMercadoPagoSettlementEvidence,
  parseMercadoPagoReleaseReportCsv,
  PixReconciliationService,
} from './modules/payments/pix-reconciliation.service.js';
import { PixPaymentsController } from './modules/payments/pix-payments.controller.js';

test('MVP-13C: extractMercadoPagoSettlementEvidence preserva NULL para pagamento pendente ou tarifas ausentes', () => {
  const pending = extractMercadoPagoSettlementEvidence({
    id: 9001,
    status: 'pending',
    transaction_amount: 50.0,
    fee_details: [{ type: 'mercadopago_fee', amount: 0.49 }],
    transaction_details: { net_received_amount: 49.51 },
  });
  assert.equal(pending.grossCents, 5000);
  assert.equal(pending.gatewayFeeCents, null);
  assert.equal(pending.settledMerchantNetCents, null);
  assert.equal(pending.settledAt, null);

  const approvedWithoutFees = extractMercadoPagoSettlementEvidence({
    id: 9002,
    status: 'approved',
    transaction_amount: 50.0,
  });
  assert.equal(approvedWithoutFees.grossCents, 5000);
  assert.equal(approvedWithoutFees.gatewayFeeCents, null);
  assert.equal(approvedWithoutFees.settledPlatformCommissionCents, null);
  assert.equal(approvedWithoutFees.settledMerchantNetCents, null);
  assert.equal(approvedWithoutFees.settledAt, null);

  const approvedWithNetButNotReleased = extractMercadoPagoSettlementEvidence({
    id: 9003,
    status: 'approved',
    transaction_amount: 100.0,
    date_approved: '2026-11-20T18:00:00.000Z',
    fee_details: [
      { type: 'mercadopago_fee', amount: 0.99 },
      { type: 'application_fee', amount: 0.2 },
    ],
    transaction_details: { net_received_amount: 98.81 },
  });
  // Sem money_release_status='released', líquido liquidado e settledAt permanecem NULL
  assert.equal(approvedWithNetButNotReleased.grossCents, 10000);
  assert.equal(approvedWithNetButNotReleased.gatewayFeeCents, 99);
  // A fee charged to the seller does not prove release to the platform wallet.
  assert.equal(approvedWithNetButNotReleased.settledPlatformCommissionCents, null);
  assert.equal(approvedWithNetButNotReleased.settledMerchantNetCents, null);
  assert.equal(approvedWithNetButNotReleased.settledAt, null);

  const releasedMissingDate = extractMercadoPagoSettlementEvidence({
    id: 90031,
    status: 'approved',
    money_release_status: 'released',
    transaction_amount: 100.0,
    transaction_details: { net_received_amount: 98.81 },
  });
  assert.equal(releasedMissingDate.settledMerchantNetCents, null);
  assert.equal(releasedMissingDate.settledAt, null);

  const releasedInvalidDate = extractMercadoPagoSettlementEvidence({
    id: 90032,
    status: 'approved',
    money_release_status: 'released',
    money_release_date: 'data-invalida',
    transaction_amount: 100.0,
    transaction_details: { net_received_amount: 98.81 },
  });
  assert.equal(releasedInvalidDate.settledMerchantNetCents, null);
  assert.equal(releasedInvalidDate.settledAt, null);

  const released = extractMercadoPagoSettlementEvidence({
    id: 9004,
    status: 'approved',
    money_release_status: 'released',
    money_release_date: '2026-11-21T10:00:00.000Z',
    transaction_amount: 100.0,
    fee_details: [
      { type: 'mercadopago_fee', amount: 0.99 },
      { type: 'application_fee', amount: 0.2 },
    ],
    transaction_details: { net_received_amount: 98.81 },
  });
  assert.equal(released.settledMerchantNetCents, 9881);
  assert.equal(released.settledAt, '2026-11-21T10:00:00.000Z');
});

test('H6 distinguishes an explicit zero fee from missing fee evidence and never settles application_fee', () => {
  const base = { id: '192108323474', status: 'approved', transaction_amount: 3.99 };
  assert.equal(extractMercadoPagoSettlementEvidence(base).gatewayFeeCents, null);
  const evidence = extractMercadoPagoSettlementEvidence({ ...base,
    fee_details: [{ type: 'mercadopago_fee', amount: 0 }, { type: 'application_fee', amount: 0.2 }],
  });
  assert.equal(evidence.gatewayFeeCents, 0);
  assert.equal(evidence.merchantGatewayFeeCents,0);
  assert.equal(evidence.settledPlatformCommissionCents, null);
  assert.equal(evidence.settledMerchantNetCents, null);
});

test('MVP-13C.2: parseMercadoPagoReleaseReportCsv converte linhas válidas e rejeita CSV malformado', () => {
  const validCsv = [
    'DATE;SOURCE_ID;EXTERNAL_REFERENCE;RECORD_TYPE;GROSS_AMOUNT;MP_FEE_AMOUNT;APPLICATION_FEE_AMOUNT;NET_CREDIT_AMOUNT;NET_DEBIT_AMOUNT',
    '2026-11-20T18:00:00Z;;;initial_available_balance;;;;100.00;',
    '2026-11-20T18:05:00Z;mp-101;order-101;release;50.00;0.49;0.20;49.31;',
  ].join('\n');

  const lines = parseMercadoPagoReleaseReportCsv(validCsv);
  assert.equal(lines.length, 2);
  assert.equal(lines[0]!.recordType, 'initial_available_balance');
  assert.equal(lines[1]!.providerChargeId, 'mp-101');
  assert.equal(lines[1]!.grossCents, 5000);
  assert.equal(lines[1]!.gatewayFeeCents, 49);
  assert.equal(lines[1]!.settledPlatformCommissionCents, 20);
  assert.equal(lines[1]!.settledMerchantNetCents, 4931);

  assert.throws(
    () => parseMercadoPagoReleaseReportCsv('COL_A;COL_B\n1;2'),
    BadRequestException,
  );
  assert.throws(
    () => parseMercadoPagoReleaseReportCsv('DATE;SOURCE_ID;RECORD_TYPE\n2026-11-20T00:00:00Z;mp-1'),
    BadRequestException,
  );
  // Layout de Dinheiro em Conta deve ser rejeitado
  assert.throws(
    () =>
      parseMercadoPagoReleaseReportCsv(
        'TRANSACTION_DATE;SOURCE_ID;TRANSACTION_TYPE;TRANSACTION_AMOUNT\n2026-11-20T18:00:00Z;mp-1;payment;50.00',
      ),
    BadRequestException,
  );
  // Moeda incompatível
  assert.throws(
    () =>
      parseMercadoPagoReleaseReportCsv(
        'DATE;SOURCE_ID;RECORD_TYPE;CURRENCY_ID;GROSS_AMOUNT\n2026-11-20T18:00:00Z;mp-1;release;USD;50.00',
      ),
    BadRequestException,
  );
  // Data inválida
  assert.throws(
    () =>
      parseMercadoPagoReleaseReportCsv(
        'DATE;SOURCE_ID;RECORD_TYPE;GROSS_AMOUNT\ndata-invalida;mp-1;release;50.00',
      ),
    BadRequestException,
  );
  // Crédito e débito simultâneos ou aritmética conflitante
  assert.throws(
    () =>
      parseMercadoPagoReleaseReportCsv(
        'DATE;SOURCE_ID;RECORD_TYPE;GROSS_AMOUNT;MP_FEE_AMOUNT;NET_CREDIT_AMOUNT;NET_DEBIT_AMOUNT\n2026-11-20T18:00:00Z;mp-1;release;50.00;0.49;49.51;10.00',
      ),
    BadRequestException,
  );
  assert.throws(
    () =>
      parseMercadoPagoReleaseReportCsv(
        'DATE;SOURCE_ID;RECORD_TYPE;GROSS_AMOUNT;MP_FEE_AMOUNT;APPLICATION_FEE_AMOUNT;NET_CREDIT_AMOUNT\n2026-11-20T18:00:00Z;mp-1;release;50.00;0.49;0.00;40.00',
      ),
    BadRequestException,
  );
});

test('MVP-13C: controller bloqueia prova financeira declarada pelo cliente e força origem manual não verificada', async () => {
  let capturedInput: any = null;
  const controller = new PixPaymentsController(
    {} as any,
    {
      ingestSettlementReport: async (_t: string, _s: string, input: any) => {
        capturedInput = input;
        return { ok: true };
      },
    } as any,
  );

  const req = { tenant: { id: 't-1' }, store: { id: 's-1' }, user: { id: 'u-1' } };

  await assert.rejects(
    () =>
      controller.reconcileChargeSettlement(req, '00000000-0000-4000-8000-000000000001', {
        settlementReference: 'stl-forged',
        evidenceSource: 'provider_settlement_report',
        grossCents: 5000,
        gatewayFeeCents: 49,
        settledPlatformCommissionCents: 20,
        settledMerchantNetCents: 4931,
        settledAt: '2026-11-20T18:00:00Z',
      }),
    ForbiddenException,
  );

  await assert.rejects(
    () =>
      controller.ingestReconciliationReport(req, {
        providerCode: 'mercado_pago',
        reportType: 'release_report',
        sourceOrigin: 'provider_api_async_task',
        externalReportId: 'rep-forged',
        rawCsv: 'DATE;SOURCE_ID;RECORD_TYPE;GROSS_AMOUNT\n2026-11-20T18:00:00Z;mp-1;release;50.00',
      }),
    ForbiddenException,
  );

  await controller.ingestReconciliationReport(req, {
    providerCode: 'mercado_pago',
    externalReportId: 'rep-manual-1',
    rawCsv: 'DATE;SOURCE_ID;RECORD_TYPE;GROSS_AMOUNT\n2026-11-20T18:00:00Z;mp-1;release;50.00',
  });
  assert.equal(capturedInput.sourceOrigin, 'manual_upload_fixture');
  assert.equal(capturedInput.reportType, 'release_report');
});

test('MVP-13C: listStorePixReconciliationOverview usa agregação completa do RPC e paginação explícita', async () => {
  const fakeDb: any = {
    from: (table: string) => {
      if (table === 'payment_charges') {
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          range: async () => ({
            data: [
              {
                id: 'c-1',
                order_id: 'o-1',
                provider_code: 'mercado_pago',
                provider_charge_id: 'mp-1',
                status: 'confirmed',
                gross_cents: 5000,
                commission_cents: 20,
                merchant_net_cents: 4980,
                gateway_fee_cents: 49,
                settled_platform_commission_cents: 20,
                settled_merchant_net_cents: 4931,
                refunded_cents: 0,
                reconciliation_status: 'divergent',
                reconciliation_divergence_cents: -49,
                settled_at: '2026-11-20T18:00:00Z',
                receiving_account_id: 'seller-1',
                created_at: '2026-11-20T17:55:00Z',
              },
            ],
            error: null,
          }),
        };
        return chain;
      }
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        limit: async () => ({ data: [] }),
      };
      return chain;
    },
    rpc: async (fn: string) => {
      if (fn === 'get_store_pix_reconciliation_summary') {
        return {
          data: {
            totalMatchingCharges: 250,
            pendingCount: 10,
            reconciledCount: 230,
            divergentCount: 10,
            refundedCount: 0,
            totalGrossCents: 1250000,
            totalCommissionCents: 5000,
            totalGatewayFeeCents: 12000,
            totalEstimatedNetCents: 1245000,
            totalSettledNetCents: 1233000,
            totalRefundedCents: 0,
            totalDivergenceCents: -12000,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
  };

  const service = new PixReconciliationService({ getAdminClient: () => fakeDb } as any);
  const overview = await service.listStorePixReconciliationOverview('t-1', 's-1', 'all', 1, 0);
  assert.equal(overview.charges.length, 1);
  assert.equal(overview.summary.totalGrossCents, 1250000);
  assert.equal(overview.pagination.totalMatchingCharges, 250);
  assert.equal(overview.pagination.hasMore, true);
  assert.equal(overview.pagination.isPartialSummary, false);
});

test('MVP-13C: getChargeReconciliationSummary separa os 6 valores financeiros e preserva NULLs', async () => {
  const fakeDb: any = {
    from: (table: string) => {
      if (table === 'payment_charges') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  single: async () => ({
                    data: {
                      id: 'charge-1',
                      order_id: 'order-1',
                      provider_code: 'mercado_pago',
                      provider_charge_id: 'mp-1',
                      status: 'confirmed',
                      gross_cents: 5000,
                      commission_cents: 20,
                      merchant_net_cents: 4980,
                      gateway_fee_cents: null,
                      settled_platform_commission_cents: null,
                      settled_merchant_net_cents: null,
                      refunded_cents: 0,
                      reconciliation_status: 'pending_settlement',
                      reconciliation_divergence_cents: null,
                      settled_at: null,
                      split_strategy: 'ledger_receivable',
                    },
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({
                order: async () => ({ data: [] }),
              }),
            }),
          }),
        }),
      };
    },
  };

  const service = new PixReconciliationService({ getAdminClient: () => fakeDb } as any);
  const summary = await service.getChargeReconciliationSummary('t-1', 's-1', 'charge-1');
  assert.equal(summary.grossCents, 5000);
  assert.equal(summary.contractualCommissionCents, 20);
  assert.equal(summary.gatewayFeeCents, null);
  assert.equal(summary.estimatedMerchantNetCents, 4980);
  assert.equal(summary.settledMerchantNetCents, null);
  assert.equal(summary.refundedCents, 0);
  assert.equal(summary.netDivergenceCents, null);
  assert.equal(summary.reconciliationStatus, 'pending_settlement');
});

test('MVP-13C: reconcileChargeWithEvidence gera hash determinístico e mapeia conflitos/ausência', async () => {
  const h1 = computeSettlementEvidenceHash({
    providerCode: 'mercado_pago',
    providerChargeId: 'mp-1',
    settlementReference: 'stl-1',
    evidenceSource: 'sandbox_synthetic_fixture',
    grossCents: 2500,
    gatewayFeeCents: 25,
    settledPlatformCommissionCents: 20,
    settledMerchantNetCents: 2455,
    settledAt: '2026-11-20T19:00:00.000Z',
  });
  const h2 = computeSettlementEvidenceHash({
    providerCode: 'mercado_pago',
    providerChargeId: 'mp-1',
    settlementReference: 'stl-1',
    evidenceSource: 'sandbox_synthetic_fixture',
    grossCents: 2500,
    gatewayFeeCents: 25,
    settledPlatformCommissionCents: 20,
    settledMerchantNetCents: 2455,
    settledAt: '2026-11-20T19:00:00.000Z',
  });
  assert.equal(h1, h2);
  assert.equal(h1.length, 64);

  let rpcError: { message: string } | null = { message: 'conflicting_settlement_evidence' };
  let chargeRow: any = {
    id: 'charge-1',
    provider_code: 'mercado_pago',
    provider_charge_id: 'mp-1',
    gross_cents: 2500,
  };

  const fakeDb: any = {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            eq: () => ({
              single: async () => ({
                data: chargeRow,
                error: chargeRow ? null : { message: 'not found' },
              }),
            }),
          }),
        }),
      }),
    }),
    rpc: async () => ({ data: null, error: rpcError }),
  };

  const service = new PixReconciliationService({ getAdminClient: () => fakeDb } as any);
  await assert.rejects(
    () =>
      service.reconcileChargeWithEvidence('t-1', 's-1', {
        chargeId: 'charge-1',
        settlementReference: 'stl-1',
        evidenceSource: 'sandbox_synthetic_fixture',
        grossCents: 2500,
        gatewayFeeCents: 25,
        settledPlatformCommissionCents: 20,
        settledMerchantNetCents: 2455,
        settledAt: '2026-11-20T19:00:00.000Z',
      }),
    ConflictException,
  );

  chargeRow = null;
  await assert.rejects(
    () =>
      service.reconcileChargeWithEvidence('t-1', 's-1', {
        chargeId: 'charge-missing',
        settlementReference: 'stl-1',
        evidenceSource: 'sandbox_synthetic_fixture',
        grossCents: 2500,
        gatewayFeeCents: 25,
        settledPlatformCommissionCents: 20,
        settledMerchantNetCents: 2455,
        settledAt: '2026-11-20T19:00:00.000Z',
      }),
    NotFoundException,
  );
});

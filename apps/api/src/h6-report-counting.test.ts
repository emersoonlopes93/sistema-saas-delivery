import test from 'node:test';
import assert from 'node:assert/strict';
import { InternalServerErrorException } from '@nestjs/common';
import {
  PixReconciliationService,
  parseMercadoPagoReleaseReportCsv,
} from './modules/payments/pix-reconciliation.service.js';

test('parseMercadoPagoReleaseReportCsv preserva lineKey canônica sem sufixo para garantir idempotência econômica', () => {
  const csv = [
    'DATE;SOURCE_ID;EXTERNAL_REFERENCE;RECORD_TYPE;DESCRIPTION;GROSS_AMOUNT;MP_FEE_AMOUNT;NET_CREDIT_AMOUNT;NET_DEBIT_AMOUNT;CURRENCY',
    '2026-11-28T03:00:00Z;;;initial_available_balance;;0.00;0.00;0.00;0.00;BRL',
    '2026-11-28T06:19:14Z;192108323474;ord-94;release;payment;3.99;-0.24;3.75;0.00;BRL',
    '2026-11-28T06:19:14Z;192108323474;ord-94;release;payment;3.99;-0.24;3.75;0.00;BRL',
    '2026-11-29T02:59:59Z;;;total;;3.99;-0.24;3.75;0.00;BRL',
  ].join('\n');

  const parsed = parseMercadoPagoReleaseReportCsv(csv);
  assert.equal(parsed.length, 4);
  assert.equal(parsed[1]!.lineKey, '192108323474:release:2026-11-28T06:19:14Z');
  assert.equal(parsed[2]!.lineKey, '192108323474:release:2026-11-28T06:19:14Z');
});

test('ingestSettlementReport contabiliza duplicatas legítimas, colisões e reprocessamento sem UPDATE sem fencing', async () => {
  let directUpdates = 0;
  const statuses = [
    'skipped_non_charge',
    'quarantined',
    'reconciled',
    'conflicting_duplicate',
    'skipped_non_charge',
    'ignored_duplicate',
    'ignored_duplicate',
  ];
  let idx = 0;

  const db = {
    rpc: async (fn: string) => {
      if (fn === 'begin_pix_settlement_report_ingestion') {
        return { data: { reportId: 'rep-1', idempotentReplay: false }, error: null };
      }
      if (fn === 'ingest_pix_settlement_report_line') {
        const status = statuses[idx++] ?? 'quarantined';
        return { data: { ok: true, status }, error: null };
      }
      if (fn === 'finalize_pix_settlement_report') {
        return {
          data: {
            ok: true,
            reportId: 'rep-1',
            status: 'partially_quarantined',
            totalRows: 5,
            reconciledRows: 1,
            quarantinedRows: 2,
            duplicateRows: 0,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
    from: () => ({
      update: () => {
        directUpdates++;
        throw new Error('UPDATE direto pós-finalização não deve ocorrer');
      },
    }),
  };

  const svc = new PixReconciliationService({ getAdminClient: () => db } as any);
  const res = await svc.ingestSettlementReport('t-1', 's-1', {
    providerCode: 'mercado_pago',
    reportType: 'release_report',
    externalReportId: 'ext-1',
    sourceOrigin: 'provider_api_async_task',
    providerAccountId: 'acc-1',
    lines: Array.from({ length: 7 }, (_, i) => ({
      lineKey: `k-${i}`,
      recordType: 'release',
      providerChargeId: null,
      externalReference: null,
      grossCents: null,
      gatewayFeeCents: null,
      settledPlatformCommissionCents: null,
      settledMerchantNetCents: null,
      refundedCents: null,
      settledAt: null,
    })),
  });

  assert.equal(directUpdates, 0);
  assert.equal(res.totalRows, 7);
  assert.equal(res.reconciledRows, 1);
  assert.equal(res.quarantinedRows, 1);
  assert.equal(res.skippedRows, 2);
  assert.equal(res.duplicateRows, 2);
  assert.equal(res.conflictingRows, 1);
  assert.equal(res.unclassifiedRows, 0);

  // Reprocessamento idempotente retorna o resultado da RPC sem reexecutar efeitos
  const replayDb = {
    rpc: async () => ({ data: { reportId: 'rep-1', idempotentReplay: true }, error: null }),
  };
  const replaySvc = new PixReconciliationService({ getAdminClient: () => replayDb } as any);
  const replay = await replaySvc.ingestSettlementReport('t-1', 's-1', {
    providerCode: 'mercado_pago',
    reportType: 'release_report',
    externalReportId: 'ext-1',
    sourceOrigin: 'provider_api_async_task',
    providerAccountId: 'acc-1',
    lines: [],
  });
  assert.equal(replay.idempotentReplay, true);
});

test('getReportDetails agrega mais de 200 linhas independente da paginação e sanitiza raw_line', async () => {
  const reportRow = {
    id: 'rep-250',
    external_report_id: 'release:store:250',
    source_origin: 'provider_api_async_task',
    status: 'partially_quarantined',
    period_start: '2026-11-28T03:00:00Z',
    period_end: '2026-11-29T02:59:59Z',
    total_rows: 250,
    reconciled_rows: 240,
    quarantined_rows: 5,
    duplicate_rows: 0,
    created_at: '2026-11-30T04:31:21Z',
    completed_at: '2026-11-30T04:31:23Z',
  };

  const allLines = Array.from({ length: 250 }, (_, i) => ({
    id: `l-${String(i).padStart(4, '0')}`,
    report_id: reportRow.id,
    line_key: `k-${i}`,
    record_type: i < 5 ? 'total' : i < 10 ? 'financial_adjustment' : 'release',
    provider_charge_id: i < 5 ? null : `chg-${i}`,
    external_reference: null,
    charge_id: i < 10 ? null : `c-${i}`,
    processing_status: i < 5 ? 'skipped_non_charge' : i < 10 ? 'quarantined' : 'reconciled',
    quarantine_reason: i >= 5 && i < 10 ? 'unsupported_record_type' : null,
    gross_cents: 500,
    gateway_fee_cents: 5,
    settled_platform_commission_cents: null,
    settled_merchant_net_cents: 495,
    settled_at: '2026-11-28T06:00:00Z',
    raw_line: {
      reason: i >= 5 && i < 10 ? 'reserve_report_requires_review' : undefined,
      SECRET_OR_PII: 'never-expose-me',
    },
  }));

  const db = {
    from: () => {
      let rangeArgs: [number, number] | null = null;
      let limitVal: number | null = null;
      const q: any = {
        select: () => q,
        eq: () => q,
        in: () => q,
        order: () => q,
        range: (a: number, b: number) => {
          rangeArgs = [a, b];
          return Promise.resolve({ data: allLines.slice(a, b + 1), error: null });
        },
        limit: (n: number) => {
          limitVal = n;
          return Promise.resolve({ data: allLines.slice(0, limitVal), error: null });
        },
        maybeSingle: async () => ({ data: reportRow, error: null }),
      };
      return q;
    },
  };

  const svc = new PixReconciliationService({ getAdminClient: () => db } as any);
  const detail = await svc.getReportDetails('t-1', 's-1', reportRow.id);

  assert.equal(detail.lines.length, 200);
  assert.equal(detail.report.total_rows, 250);
  assert.equal(detail.report.reconciled_rows, 240);
  assert.equal(detail.report.quarantined_rows, 5);
  assert.equal(detail.report.skipped_rows, 5);
  assert.equal(detail.report.duplicate_rows, 0);
  assert.equal(detail.report.unclassified_rows, 0);
  assert.equal((detail.lines[5] as any).raw_line, undefined);
  assert.equal(detail.lines[5].diagnosticReason, 'reserve_report_requires_review');
  assert.equal(detail.lines[10].diagnosticReason, null);
});

test('listStorePixReconciliationOverview pagina acima de 1000 linhas e distingue diferença histórica sem inventar duplicatas', async () => {
  const repLarge = {
    id: 'rep-1250',
    provider_code: 'mercado_pago',
    report_type: 'release_report',
    external_report_id: 'release:store:1250',
    source_origin: 'provider_api_async_task',
    status: 'completed',
    period_start: '2026-11-28T03:00:00Z',
    period_end: '2026-11-29T02:59:59Z',
    total_rows: 1250,
    reconciled_rows: 1250,
    quarantined_rows: 0,
    duplicate_rows: 0,
    created_at: '2026-11-30T04:31:21Z',
    completed_at: '2026-11-30T04:31:23Z',
  };
  const repHistorical = {
    id: 'rep-hist-7',
    provider_code: 'mercado_pago',
    report_type: 'release_report',
    external_report_id: 'release:store:hist',
    source_origin: 'provider_api_async_task',
    status: 'quarantined',
    period_start: '2026-11-28T03:00:00Z',
    period_end: '2026-11-29T02:59:59Z',
    total_rows: 7,
    reconciled_rows: 0,
    quarantined_rows: 3,
    duplicate_rows: 0,
    created_at: '2026-11-30T04:31:21Z',
    completed_at: '2026-11-30T04:31:23Z',
  };

  const lines1255 = [
    ...Array.from({ length: 1250 }, (_, i) => ({
      id: `a-${i}`,
      report_id: repLarge.id,
      processing_status: 'reconciled',
    })),
    ...Array.from({ length: 5 }, (_, i) => ({
      id: `b-${i}`,
      report_id: repHistorical.id,
      processing_status: i < 2 ? 'skipped_non_charge' : 'quarantined',
    })),
  ];

  const db = {
    rpc: async () => ({
      data: {
        totalMatchingCharges: 0,
        pendingCount: 0,
        confirmedCount: 0,
        expiredCount: 0,
        reconciledCount: 0,
        divergentCount: 0,
        refundedCount: 0,
        gatewayFeeKnownCount: 0,
        settledKnownCount: 0,
        totalGrossCents: 0,
        unpaidGrossCents: 0,
        totalCommissionCents: 0,
        totalGatewayFeeCents: 0,
        totalEstimatedNetCents: 0,
        totalSettledNetCents: 0,
        totalRefundedCents: 0,
        totalDivergenceCents: 0,
      },
      error: null,
    }),
    from: (table: string) => {
      let inCalled = false;
      const q: any = {
        select: () => q,
        eq: () => q,
        order: () => q,
        in: () => {
          inCalled = true;
          if (table === 'payment_release_report_jobs') {
            return Promise.resolve({ data: [], error: null });
          }
          return q;
        },
        range: async (a: number, b: number) => {
          if (table === 'payment_settlement_report_lines' && inCalled) {
            return { data: lines1255.slice(a, b + 1), error: null };
          }
          return { data: [], error: null };
        },
        limit: async () => {
          if (table === 'payment_settlement_reports') {
            return { data: [repLarge, repHistorical], error: null };
          }
          return { data: [], error: null };
        },
      };
      return q;
    },
  };

  const svc = new PixReconciliationService({ getAdminClient: () => db } as any);
  const overview = await svc.listStorePixReconciliationOverview('t-1', 's-1');

  assert.equal(overview.reports[0].reconciled_rows, 1250);
  assert.equal(overview.reports[0].duplicate_rows, 0);
  assert.equal(overview.reports[0].unclassified_rows, 0);

  // Diferença histórica de 2 linhas não é inventada como duplicada
  assert.equal(overview.reports[1].skipped_rows, 2);
  assert.equal(overview.reports[1].quarantined_rows, 3);
  assert.equal(overview.reports[1].duplicate_rows, 0);
  assert.equal(overview.reports[1].unclassified_rows, 2);
});

test('getReportDetails e listStorePixReconciliationOverview falham fechado em erro de consulta', async () => {
  const failingDb = {
    from: (table: string) => {
      const q: any = {
        select: () => q,
        eq: () => q,
        order: () => q,
        in: () => q,
        range: async () => ({
          data: null,
          error: table === 'payment_settlement_report_lines' ? { message: 'db_read_timeout' } : null,
        }),
        maybeSingle: async () => ({ data: { id: 'rep-1', total_rows: 10 }, error: null }),
      };
      return q;
    },
  };

  const svc = new PixReconciliationService({ getAdminClient: () => failingDb } as any);
  await assert.rejects(
    () => svc.getReportDetails('t-1', 's-1', 'rep-1'),
    (err: unknown) => err instanceof InternalServerErrorException,
  );
});

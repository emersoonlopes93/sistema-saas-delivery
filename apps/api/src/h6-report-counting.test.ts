import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PixReconciliationService,
  parseMercadoPagoReleaseReportCsv,
} from './modules/payments/pix-reconciliation.service.js';

test('parseMercadoPagoReleaseReportCsv evita colisão de lineKey dentro do mesmo CSV mantendo determinismo', () => {
  const csv = [
    'DATE;SOURCE_ID;EXTERNAL_REFERENCE;RECORD_TYPE;DESCRIPTION;GROSS_AMOUNT;MP_FEE_AMOUNT;NET_CREDIT_AMOUNT;NET_DEBIT_AMOUNT;CURRENCY',
    '2026-11-28T03:00:00Z;;;initial_available_balance;;0.00;0.00;0.00;0.00;BRL',
    '2026-11-28T06:19:14Z;192108323474;ord-94;release;payment;3.99;-0.24;3.75;0.00;BRL',
    '2026-11-28T06:19:14Z;192108323474;ord-94;release;payment;3.99;-0.24;3.75;0.00;BRL',
    '2026-11-29T02:59:59Z;;;total;;3.99;-0.24;3.75;0.00;BRL',
  ].join('\n');

  const first = parseMercadoPagoReleaseReportCsv(csv);
  const second = parseMercadoPagoReleaseReportCsv(csv);

  assert.equal(first.length, 4);
  assert.equal(first[1]!.lineKey, '192108323474:release:2026-11-28T06:19:14Z');
  assert.equal(first[2]!.lineKey, '192108323474:release:2026-11-28T06:19:14Z#2');
  assert.deepEqual(
    first.map((l) => l.lineKey),
    second.map((l) => l.lineKey),
  );
});

test('ingestSettlementReport contabiliza ignored_duplicate, skipped_non_charge e quarantined com soma consistente', async () => {
  const updates: any[] = [];
  const rpcCalls: string[] = [];
  const statuses = [
    'skipped_non_charge',
    'quarantined',
    'quarantined',
    'quarantined',
    'skipped_non_charge',
    'ignored_duplicate',
    'ignored_duplicate',
  ];
  let idx = 0;

  const db = {
    rpc: async (fn: string) => {
      rpcCalls.push(fn);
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
            status: 'quarantined',
            totalRows: 5,
            reconciledRows: 0,
            quarantinedRows: 3,
            duplicateRows: 0,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
    from: () => ({
      update: (patch: any) => {
        updates.push(patch);
        return {
          eq: () => ({
            eq: () => ({
              eq: async () => ({ data: null, error: null }),
            }),
          }),
        };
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

  assert.equal(res.totalRows, 7);
  assert.equal(res.reconciledRows, 0);
  assert.equal(res.quarantinedRows, 3);
  assert.equal(res.skippedRows, 2);
  assert.equal(res.duplicateRows, 2);
  assert.equal(res.conflictingRows, 0);
  assert.equal(res.rejectedRows, 0);
  assert.equal(
    res.reconciledRows + res.quarantinedRows + res.skippedRows + res.duplicateRows + res.conflictingRows + res.rejectedRows,
    res.totalRows,
  );
  assert.deepEqual(updates, [{ duplicate_rows: 2 }]);
  assert.ok(rpcCalls.includes('finalize_pix_settlement_report'));
});

test('listStorePixReconciliationOverview e getReportDetails consolidam contagens e metadados do job', async () => {
  const reportRow = {
    id: '56e19a9c-3b73-448d-a624-4aaa7116795f',
    provider_code: 'mercado_pago',
    report_type: 'release_report',
    external_report_id: 'release:store:abc',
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

  const persistedLines = [
    { id: 'l1', report_id: reportRow.id, record_type: 'initial_available_balance', processing_status: 'skipped_non_charge', quarantine_reason: null, raw_line: {} },
    { id: 'l2', report_id: reportRow.id, record_type: 'release', processing_status: 'quarantined', quarantine_reason: 'missing_provider_charge_id', raw_line: {} },
    { id: 'l3', report_id: reportRow.id, record_type: 'financial_adjustment', processing_status: 'quarantined', quarantine_reason: 'missing_provider_charge_id', raw_line: {} },
    { id: 'l4', report_id: reportRow.id, record_type: 'financial_adjustment', processing_status: 'quarantined', quarantine_reason: 'unsupported_record_type', raw_line: { reason: 'reserve_report_requires_review' } },
    { id: 'l5', report_id: reportRow.id, record_type: 'total', processing_status: 'skipped_non_charge', quarantine_reason: null, raw_line: {} },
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
      const q: any = {
        select: () => q,
        eq: () => q,
        order: () => q,
        in: async () => {
          if (table === 'payment_settlement_report_lines') return { data: persistedLines, error: null };
          if (table === 'payment_release_report_jobs') {
            return { data: [{ report_id: reportRow.id, provider_report_id: '69420430', provider_task_id: '893560875' }], error: null };
          }
          return { data: [], error: null };
        },
        range: async () => ({ data: [], error: null }),
        limit: async () => {
          if (table === 'payment_settlement_reports') return { data: [reportRow], error: null };
          if (table === 'payment_settlement_report_lines') return { data: persistedLines, error: null };
          return { data: [], error: null };
        },
        maybeSingle: async () => ({ data: reportRow, error: null }),
      };
      return q;
    },
  };

  const svc = new PixReconciliationService({ getAdminClient: () => db } as any);
  const overview = await svc.listStorePixReconciliationOverview('t-1', 's-1');
  assert.equal(overview.reports.length, 1);
  assert.equal(overview.reports[0].provider_report_id, '69420430');
  assert.equal(overview.reports[0].skipped_rows, 2);
  assert.equal(overview.reports[0].quarantined_rows, 3);
  assert.equal(overview.reports[0].duplicate_rows, 2);
  assert.equal(overview.reports[0].total_rows, 7);

  const detail = await svc.getReportDetails('t-1', 's-1', reportRow.id);
  assert.equal(detail.report.skipped_rows, 2);
  assert.equal(detail.report.quarantined_rows, 3);
  assert.equal(detail.report.duplicate_rows, 2);
  assert.equal(detail.lines.length, 5);
});

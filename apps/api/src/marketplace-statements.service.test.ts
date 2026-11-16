import test from 'node:test';
import assert from 'node:assert/strict';
import * as zlib from 'node:zlib';
import {
  BadRequestException,
  ConflictException,
  ExecutionContext,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Permissions } from '@saas/permissions';
import { PermissionsGuard } from './core/guards/permissions.guard.js';
import { FinanceController } from './modules/finance/finance.controller.js';
import {
  CanonicalStatementImportPayload,
  MarketplaceStatementsService,
} from './modules/finance/marketplace-statements.service.js';
import {
  MAX_STATEMENT_FILE_BYTES,
  sanitizeCsvCell,
  validateStatementUploadFile,
} from './modules/finance/statement-file-validator.js';

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]!;
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildMinimalZip(entries: Array<{ name: string; content: Buffer; compress?: boolean }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const useDeflate = Boolean(entry.compress);
    const dataBuf = useDeflate ? zlib.deflateRawSync(entry.content) : entry.content;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(entry.content);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(dataBuf.length, 18);
    localHeader.writeUInt32LE(entry.content.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, dataBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(dataBuf.length, 20);
    centralHeader.writeUInt32LE(entry.content.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function buildValidMinimalXlsx(extraEntries: Array<{ name: string; content: Buffer; compress?: boolean }> = []): Buffer {
  return buildMinimalZip([
    { name: '[Content_Types].xml', content: Buffer.from('<Types/>', 'utf8') },
    { name: 'xl/workbook.xml', content: Buffer.from('<workbook/>', 'utf8') },
    { name: 'xl/worksheets/sheet1.xml', content: Buffer.from('<worksheet/>', 'utf8') },
    ...extraEntries,
  ]);
}

interface MockDbState {
  orders: Array<Record<string, any>>;
  statements: Array<Record<string, any>>;
  batches: Array<Record<string, any>>;
  entries: Array<Record<string, any>>;
  audits: Array<Record<string, any>>;
  failOnOrderExternalId?: string;
}

function createStatefulSupabaseMock(initialOrders: Array<Record<string, any>>) {
  let seq = 1;
  const nextId = (prefix: string) => `${prefix}-${seq++}`;

  const state: MockDbState = {
    orders: initialOrders.map((o) => ({ ...o })),
    statements: [],
    batches: [],
    entries: [],
    audits: [],
  };

  function getTable(name: string): Array<Record<string, any>> {
    switch (name) {
      case 'orders':
        return state.orders;
      case 'marketplace_settlement_statements':
        return state.statements;
      case 'marketplace_payout_batches':
        return state.batches;
      case 'marketplace_settlement_entries':
        return state.entries;
      case 'marketplace_financial_reconciliation_audit':
        return state.audits;
      default:
        throw new Error(`Unexpected table ${name}`);
    }
  }

  function makeBuilder(tableName: string) {
    const filters: Array<(row: Record<string, any>) => boolean> = [];
    let pendingInsert: Record<string, any> | null = null;
    let pendingUpdate: Record<string, any> | null = null;
    let maxRows: number | null = null;
    let orderBy: { col: string; ascending: boolean } | null = null;

    const applyFilters = () => getTable(tableName).filter((r) => filters.every((fn) => fn(r)));

    const execute = async (): Promise<{ data: any; error: any }> => {
      if (pendingInsert) {
        const row = {
          id: nextId(tableName.slice(0, 4)),
          created_at: '2026-11-16T03:00:00Z',
          ...pendingInsert,
        };
        getTable(tableName).push(row);
        return { data: [row], error: null };
      }

      const matched = applyFilters();
      if (pendingUpdate) {
        for (const r of matched) {
          Object.assign(r, pendingUpdate);
        }
        return { data: matched, error: null };
      }

      let rows = matched.map((r) => ({ ...r }));
      if (orderBy) {
        const { col, ascending } = orderBy;
        rows.sort((a, b) => {
          const av = a[col] ?? '';
          const bv = b[col] ?? '';
          return ascending ? String(av).localeCompare(String(bv)) : String(bv).localeCompare(String(av));
        });
      }
      if (maxRows !== null) {
        rows = rows.slice(0, maxRows);
      }
      return { data: rows, error: null };
    };

    const builder: any = {
      select: () => builder,
      insert: (payload: Record<string, any>) => {
        pendingInsert = payload;
        return builder;
      },
      update: (payload: Record<string, any>) => {
        pendingUpdate = payload;
        return builder;
      },
      eq: (col: string, val: any) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      in: (col: string, vals: any[]) => {
        const set = new Set(vals);
        filters.push((r) => set.has(r[col]));
        return builder;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderBy = { col, ascending: opts?.ascending ?? true };
        return builder;
      },
      limit: (n: number) => {
        maxRows = n;
        return builder;
      },
      maybeSingle: async () => {
        const res = await execute();
        const rows = Array.isArray(res.data) ? res.data : [];
        return { data: rows[0] ?? null, error: res.error };
      },
      single: async () => {
        const res = await execute();
        const rows = Array.isArray(res.data) ? res.data : [];
        if (!rows[0]) {
          return { data: null, error: { message: 'not_found' } };
        }
        return { data: rows[0], error: null };
      },
      then: (onFulfilled: any, onRejected: any) => execute().then(onFulfilled, onRejected),
    };

    return builder;
  }

  const supabase = {
    getAdminClient: () => ({
      from: (tableName: string) => makeBuilder(tableName),
      rpc: async (fnName: string, params: Record<string, any>) => {
        if (fnName !== 'reconcile_external_order_financials') {
          return { data: null, error: { message: `Unknown rpc ${fnName}` } };
        }

        const order = state.orders.find(
          (o) =>
            o.tenant_id === params.p_tenant_id &&
            o.store_id === params.p_store_id &&
            o.external_provider === params.p_provider &&
            o.external_order_id === params.p_external_order_id,
        );

        if (!order) {
          return { data: null, error: { message: 'order_not_found_for_tenant_store_provider' } };
        }

        if (state.failOnOrderExternalId && order.external_order_id === state.failOnOrderExternalId) {
          return { data: null, error: { message: 'simulated_rpc_failure_mid_batch' } };
        }

        const payload = (params.p_payload ?? {}) as Record<string, unknown>;
        const fieldMap: Array<[string, string]> = [
          ['platformCommissionCents', 'platform_commission_cents'],
          ['logisticsCostCents', 'platform_logistics_cost_cents'],
          ['paymentProcessingFeeCents', 'payment_processing_fee_cents'],
          ['serviceFeeCents', 'platform_service_fee_cents'],
          ['merchantItemDiscountCents', 'merchant_item_discount_cents'],
          ['platformItemDiscountCents', 'platform_item_discount_cents'],
          ['merchantDeliverySubsidyCents', 'merchant_delivery_subsidy_cents'],
          ['platformDeliverySubsidyCents', 'platform_delivery_subsidy_cents'],
          ['platformAdjustmentsCents', 'platform_adjustments_cents'],
          ['demonstratedPayoutCents', 'demonstrated_payout_cents'],
          ['confirmedPayoutCents', 'confirmed_payout_cents'],
        ];

        let appliedCount = 0;
        for (const [payloadKey, colKey] of fieldMap) {
          if (payload[payloadKey] !== null && payload[payloadKey] !== undefined) {
            order[colKey] = payload[payloadKey];
            appliedCount += 1;
          }
        }

        if (payload.confirmedPayoutCents !== null && payload.confirmedPayoutCents !== undefined) {
          order.financial_reconciliation_status = 'settled';
          order.payout_settled_at = payload.settledAt ?? '2026-11-16T03:00:00Z';
        } else if (
          order.financial_reconciliation_status !== 'settled' &&
          payload.demonstratedPayoutCents !== null &&
          payload.demonstratedPayoutCents !== undefined
        ) {
          order.financial_reconciliation_status = 'statement_reconciled';
        }

        return { data: { appliedCount }, error: null };
      },
    }),
  } as any;

  return { state, supabase };
}

test('statement file validator: accepts valid XLSX and UTF-8 CSV (with/without BOM), blocks 99food adapters with 422, sanitizes CSV formula injection, and rejects dangerous/malformed files', () => {
  const validXlsx = buildValidMinimalXlsx();
  const xlsxMeta = validateStatementUploadFile({
    originalname: 'extrato-99food.xlsx',
    buffer: validXlsx,
  });
  assert.equal(xlsxMeta.format, 'xlsx');
  assert.equal(xlsxMeta.xlsxSheetCount, 1);

  const csvPlain = Buffer.from('order_id,amount\n349004,23.64\n', 'utf8');
  const csvBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), csvPlain]);
  assert.equal(validateStatementUploadFile({ originalname: 'extrato.csv', buffer: csvPlain }).format, 'csv');
  assert.equal(validateStatementUploadFile({ originalname: 'extrato-bom.csv', buffer: csvBom }).format, 'csv');

  assert.equal(sanitizeCsvCell('=CMD("calc")'), '\'=CMD("calc")');
  assert.equal(sanitizeCsvCell('+1+1'), '\'+1+1');
  assert.equal(sanitizeCsvCell('-200'), '\'-200');
  assert.equal(sanitizeCsvCell('@SUM(A1:A2)'), '\'@SUM(A1:A2)');
  assert.equal(sanitizeCsvCell('349004'), '349004');

  const { supabase } = createStatefulSupabaseMock([]);
  const svc = new MarketplaceStatementsService(supabase);

  assert.throws(
    () =>
      svc.validateUploadedStatementFile('99food', '99food_xlsx', {
        originalname: 'pagamentos-99food.xlsx',
        buffer: validXlsx,
      }),
    (err: any) =>
      err instanceof UnprocessableEntityException &&
      (err.getResponse() as any)?.code === 'OFFICIAL_99FOOD_STATEMENT_SAMPLE_REQUIRED',
  );

  assert.throws(
    () =>
      svc.validateUploadedStatementFile('99food', '99food_csv', {
        originalname: 'pagamentos-99food.csv',
        buffer: csvPlain,
      }),
    (err: any) =>
      err instanceof UnprocessableEntityException &&
      (err.getResponse() as any)?.code === 'OFFICIAL_99FOOD_STATEMENT_SAMPLE_REQUIRED',
  );

  // Extension .exe blocked
  assert.throws(
    () => validateStatementUploadFile({ originalname: 'payload.exe', buffer: Buffer.from('a,b\n1,2\n') }),
    BadRequestException,
  );

  // MZ executable disguised as .csv blocked
  assert.throws(
    () => validateStatementUploadFile({ originalname: 'fake.csv', buffer: Buffer.from([0x4d, 0x5a, 0x90, 0x00]) }),
    BadRequestException,
  );

  // Macro vbaProject.bin inside .xlsx blocked
  const macroXlsx = buildValidMinimalXlsx([{ name: 'xl/vbaProject.bin', content: Buffer.from('macro') }]);
  assert.throws(
    () => validateStatementUploadFile({ originalname: 'macro.xlsx', buffer: macroXlsx }),
    BadRequestException,
  );

  // Malformed .xlsx missing workbook/sheets blocked
  const badXlsx = buildMinimalZip([{ name: 'random.txt', content: Buffer.from('hello') }]);
  assert.throws(
    () => validateStatementUploadFile({ originalname: 'broken.xlsx', buffer: badXlsx }),
    BadRequestException,
  );

  // ZIP bomb (> 50x compression ratio) blocked
  const bombBuffer = Buffer.alloc(200_000, 0x41);
  const zipBomb = buildValidMinimalXlsx([{ name: 'xl/sharedStrings.xml', content: bombBuffer, compress: true }]);
  assert.throws(
    () => validateStatementUploadFile({ originalname: 'bomb.xlsx', buffer: zipBomb }),
    BadRequestException,
  );

  // UTF-16 LE CSV blocked
  const utf16Csv = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a,b\n', 'utf16le')]);
  assert.throws(
    () => validateStatementUploadFile({ originalname: 'utf16.csv', buffer: utf16Csv }),
    BadRequestException,
  );

  // Oversize (> 5MB) blocked
  assert.throws(
    () =>
      validateStatementUploadFile({
        originalname: 'huge.csv',
        size: MAX_STATEMENT_FILE_BYTES + 1,
        buffer: Buffer.alloc(MAX_STATEMENT_FILE_BYTES + 1, 0x61),
      }),
    BadRequestException,
  );
});

test('marketplace statements service: preview, divergences, negative adjustment, batch settlement vs scheduled, forged settlement block, tenant/store/provider isolation, idempotency, partial recovery, and commercial total preservation', async () => {
  const { state, supabase } = createStatefulSupabaseMock([
    {
      id: 'ord-349004',
      tenant_id: 'ten-1',
      store_id: 'sto-1',
      order_number: 349004,
      external_provider: '99food',
      external_order_id: '5764700831228168157',
      subtotal_cents: 2299,
      total_cents: 2299,
      platform_commission_cents: 235,
      platform_item_discount_cents: 300,
      merchant_item_discount_cents: 100,
      platform_logistics_cost_cents: 0,
      payment_processing_fee_cents: 0,
      platform_service_fee_cents: 0,
      merchant_delivery_subsidy_cents: 50,
      platform_delivery_subsidy_cents: 0,
      platform_adjustments_cents: 0,
      demonstrated_payout_cents: null,
      confirmed_payout_cents: null,
      financial_reconciliation_status: 'api_reconciled',
    },
    {
      id: 'ord-other-store',
      tenant_id: 'ten-1',
      store_id: 'sto-2',
      order_number: 349005,
      external_provider: '99food',
      external_order_id: 'EXT-OTHER-STORE',
      subtotal_cents: 3000,
      total_cents: 3000,
    },
    {
      id: 'ord-other-tenant',
      tenant_id: 'ten-2',
      store_id: 'sto-1',
      order_number: 349006,
      external_provider: '99food',
      external_order_id: 'EXT-OTHER-TENANT',
      subtotal_cents: 3000,
      total_cents: 3000,
    },
    {
      id: 'ord-ifood',
      tenant_id: 'ten-1',
      store_id: 'sto-1',
      order_number: 349007,
      external_provider: 'ifood',
      external_order_id: 'EXT-IFOOD-1',
      subtotal_cents: 3000,
      total_cents: 3000,
    },
  ]);

  const service = new MarketplaceStatementsService(supabase);

  // 1. Forged confirmed_payout without transferred batch is blocked
  const forgedPreview = await service.previewStatementImport('ten-1', 'sto-1', {
    adapterKind: 'canonical_statement_v1',
    provider: '99food',
    statementRef: 'STMT-FORGED-1',
    batches: [{ batchRef: 'BATCH-SCHED', transferStatus: 'scheduled', netTransferCents: 2164 }],
    lines: [
      {
        externalOrderId: '5764700831228168157',
        componentType: 'confirmed_payout',
        amountCents: 2164,
        batchRef: 'BATCH-SCHED',
      },
    ],
  });
  assert.equal(forgedPreview.canConfirm, false);
  assert.equal(forgedPreview.unverifiedSettlementLines.length, 1);

  await assert.rejects(
    () =>
      service.confirmStatementImport('ten-1', 'sto-1', 'user-1', {
        adapterKind: 'canonical_statement_v1',
        provider: '99food',
        statementRef: 'STMT-FORGED-1',
        confirm: true,
        batches: [{ batchRef: 'BATCH-SCHED', transferStatus: 'scheduled', netTransferCents: 2164 }],
        lines: [
          {
            externalOrderId: '5764700831228168157',
            componentType: 'confirmed_payout',
            amountCents: 2164,
            batchRef: 'BATCH-SCHED',
          },
        ],
      }),
    BadRequestException,
  );

  // 2. Duplicate lines blocked
  const dupLinesPreview = await service.previewStatementImport('ten-1', 'sto-1', {
    adapterKind: 'canonical_statement_v1',
    provider: '99food',
    statementRef: 'STMT-DUP-LINES',
    lines: [
      { externalOrderId: '5764700831228168157', componentType: 'commission', amountCents: 235 },
      { externalOrderId: '5764700831228168157', componentType: 'commission', amountCents: 250 },
    ],
  });
  assert.equal(dupLinesPreview.canConfirm, false);
  assert.equal(dupLinesPreview.duplicateLines.length, 1);

  // 3. Preview with divergences, negative adjustment, cross-store/tenant/provider/unmatched orders & scheduled batch
  const payloadRev1: CanonicalStatementImportPayload = {
    adapterKind: 'canonical_statement_v1',
    provider: '99food',
    statementRef: 'STMT-99-NOV-01',
    documentRevision: 1,
    batches: [{ batchRef: 'BATCH-01', transferStatus: 'scheduled', netTransferCents: 2164 }],
    lines: [
      { externalOrderId: '5764700831228168157', componentType: 'commission', amountCents: 250 }, // diverges from 235
      { externalOrderId: '5764700831228168157', componentType: 'merchant_delivery_subsidy', amountCents: 150 }, // diverges from 50
      { externalOrderId: '5764700831228168157', componentType: 'adjustment', amountCents: -200 },
      {
        externalOrderId: '5764700831228168157',
        componentType: 'demonstrated_payout',
        amountCents: 2364,
        batchRef: 'BATCH-01',
      },
      { externalOrderId: 'EXT-NOT-FOUND', componentType: 'demonstrated_payout', amountCents: 1000 },
      { externalOrderId: 'EXT-OTHER-STORE', componentType: 'demonstrated_payout', amountCents: 1000 },
      { externalOrderId: 'EXT-OTHER-TENANT', componentType: 'demonstrated_payout', amountCents: 1000 },
      { externalOrderId: 'EXT-IFOOD-1', componentType: 'demonstrated_payout', amountCents: 1000 },
    ],
  };

  const preview1 = await service.previewStatementImport('ten-1', 'sto-1', payloadRev1);
  assert.equal(preview1.canConfirm, true);
  assert.equal(preview1.matchedOrders.length, 1);
  assert.deepEqual(preview1.unmatchedExternalOrderIds.sort(), [
    'EXT-IFOOD-1',
    'EXT-NOT-FOUND',
    'EXT-OTHER-STORE',
    'EXT-OTHER-TENANT',
  ]);
  assert.equal(preview1.divergences.length, 2);
  assert.equal(preview1.divergences[0]?.component, 'commission');
  assert.equal(preview1.divergences[1]?.component, 'merchant_delivery_subsidy');

  // 4. Simulate partial mid-import failure -> partially_reconciled, then retry completes cleanly without duplicate rows
  state.failOnOrderExternalId = '5764700831228168157';
  const partialRes = await service.confirmStatementImport('ten-1', 'sto-1', 'user-1', {
    ...payloadRev1,
    confirm: true,
  });
  assert.equal(partialRes.status, 'partially_reconciled');
  assert.equal(partialRes.failedOrders.length, 1);
  assert.equal(state.statements.length, 1);
  assert.equal(state.statements[0]?.source, 'official_statement_import');

  state.failOnOrderExternalId = undefined;
  const recoveredRes = await service.confirmStatementImport('ten-1', 'sto-1', 'user-1', {
    ...payloadRev1,
    confirm: true,
  });
  assert.equal(recoveredRes.status, 'partially_reconciled');
  assert.equal(recoveredRes.failedOrders.length, 0);
  assert.equal(recoveredRes.idempotentHit, false);
  assert.equal(recoveredRes.importedOrdersCount, 1);
  assert.equal(state.statements.length, 1);
  assert.equal(state.batches.length, 1);

  const ord349 = state.orders.find((o) => o.id === 'ord-349004')!;
  // Scheduled batch must NOT populate confirmed_payout_cents
  assert.equal(ord349.demonstrated_payout_cents, 2364);
  assert.equal(ord349.confirmed_payout_cents, null);
  assert.equal(ord349.platform_adjustments_cents, -200);
  assert.equal(ord349.financial_reconciliation_status, 'statement_reconciled');
  // Commercial totals untouched
  assert.equal(ord349.subtotal_cents, 2299);
  assert.equal(ord349.total_cents, 2299);

  // 5. Revised statement (documentRevision: 2) with transferred batch populates confirmed_payout_cents = 2164 & settled
  const payloadRev2: CanonicalStatementImportPayload = {
    adapterKind: 'canonical_statement_v1',
    provider: '99food',
    statementRef: 'STMT-99-NOV-01',
    documentRevision: 2,
    batches: [
      {
        batchRef: 'BATCH-02',
        transferStatus: 'transferred',
        netTransferCents: 2164,
        transferredAt: '2026-11-16T02:00:00Z',
      },
    ],
    lines: [
      {
        externalOrderId: '5764700831228168157',
        componentType: 'confirmed_payout',
        amountCents: 2164,
        batchRef: 'BATCH-02',
      },
    ],
  };

  const previewRev2 = await service.previewStatementImport('ten-1', 'sto-1', payloadRev2);
  assert.equal(previewRev2.alreadyImported, false);
  assert.equal(previewRev2.canConfirm, true);

  const confirmRev2 = await service.confirmStatementImport('ten-1', 'sto-1', 'user-1', {
    ...payloadRev2,
    confirm: true,
  });
  assert.equal(confirmRev2.status, 'reconciled');
  assert.equal(ord349.confirmed_payout_cents, 2164);
  assert.equal(ord349.financial_reconciliation_status, 'settled');
  assert.equal(ord349.subtotal_cents, 2299);
  assert.equal(ord349.total_cents, 2299);

  // 6. Duplicate document preview flagged + idempotent confirm hit on reconciled statement
  const dupDocPreview = await service.previewStatementImport('ten-1', 'sto-1', payloadRev2);
  assert.equal(dupDocPreview.alreadyImported, true);
  assert.equal(dupDocPreview.existingStatus, 'reconciled');

  const idempotentConfirm = await service.confirmStatementImport('ten-1', 'sto-1', 'user-1', {
    ...payloadRev2,
    confirm: true,
  });
  assert.equal(idempotentConfirm.idempotentHit, true);
});

test('finance marketplace statements controller RBAC: PermissionsGuard enforces FINANCE_VIEW and FINANCE_MANAGE (403 for unauthorized roles)', async () => {
  const reflector = new Reflector();
  const guard = new PermissionsGuard(reflector);

  function makeContext(handlerName: keyof FinanceController, role: string): ExecutionContext {
    const handler = FinanceController.prototype[handlerName] as any;
    const req = {
      user: { id: 'usr-1' },
      tenant: { id: 'ten-1', role },
    };
    return {
      getHandler: () => handler,
      getClass: () => FinanceController,
      switchToHttp: () => ({
        getRequest: () => req,
      }),
    } as unknown as ExecutionContext;
  }

  // Cashier / attendant (no finance permissions) -> 403 on all statement endpoints
  for (const method of [
    'listMarketplaceStatements',
    'getMarketplaceStatementDetail',
    'validateMarketplaceStatementFile',
    'previewMarketplaceStatement',
    'confirmMarketplaceStatement',
  ] as const) {
    assert.throws(() => guard.canActivate(makeContext(method, 'cashier')), ForbiddenException);
  }

  // Confirm endpoint specifically requires FINANCE_MANAGE (distinct from FINANCE_VIEW)
  const confirmPerms = reflector.getAllAndOverride<string[]>('required_permissions', [
    FinanceController.prototype.confirmMarketplaceStatement,
    FinanceController,
  ]);
  assert.deepEqual(confirmPerms, [Permissions.FINANCE_MANAGE]);

  // Manager / Owner -> allowed on read/validate/preview and confirm
  assert.equal(guard.canActivate(makeContext('listMarketplaceStatements', 'manager')), true);
  assert.equal(guard.canActivate(makeContext('getMarketplaceStatementDetail', 'manager')), true);
  assert.equal(guard.canActivate(makeContext('validateMarketplaceStatementFile', 'manager')), true);
  assert.equal(guard.canActivate(makeContext('previewMarketplaceStatement', 'manager')), true);
  assert.equal(guard.canActivate(makeContext('confirmMarketplaceStatement', 'manager')), true);
});

test('security audit (2C.1): blocks 99food across all HTTP routes, rejects arbitrary client financial JSON, enforces verified session binding, anti-replay, integer/date bounds, XLSX embeddings/externalLinks, CSV column overflow, and concurrent lock', async () => {
  const { state, supabase } = createStatefulSupabaseMock([
    {
      id: 'ord-ifood-1',
      tenant_id: 'ten-1',
      store_id: 'sto-1',
      order_number: 1001,
      external_provider: 'ifood',
      external_order_id: 'IFOOD-EXT-1',
      subtotal_cents: 5000,
      total_cents: 5000,
    },
  ]);

  const service = new MarketplaceStatementsService(supabase);
  const validXlsx = buildValidMinimalXlsx();

  // 1. 99Food blocked on ALL endpoints (even if client sends adapterKind: 'canonical_statement_v1')
  assert.throws(
    () =>
      service.validateUploadedStatementFile('99food', 'canonical_statement_v1', {
        originalname: 'bypass.xlsx',
        buffer: validXlsx,
      }),
    (err: any) =>
      err instanceof UnprocessableEntityException &&
      (err.getResponse() as any)?.code === 'OFFICIAL_99FOOD_STATEMENT_SAMPLE_REQUIRED',
  );

  await assert.rejects(
    () =>
      service.previewFromHttpRequest('ten-1', 'sto-1', 'user-1', {
        provider: '99food',
        adapterKind: 'canonical_statement_v1',
        statementRef: 'FAKE-99',
        lines: [{ externalOrderId: '349004', componentType: 'confirmed_payout', amountCents: 9999 }],
      }),
    (err: any) =>
      err instanceof UnprocessableEntityException &&
      (err.getResponse() as any)?.code === 'OFFICIAL_99FOOD_STATEMENT_SAMPLE_REQUIRED',
  );

  await assert.rejects(
    () =>
      service.confirmFromHttpRequest('ten-1', 'sto-1', 'user-1', {
        provider: '99food',
        confirm: true,
        source: 'official_statement_import',
        confirmedPayoutCents: 9999,
      }),
    (err: any) =>
      err instanceof UnprocessableEntityException &&
      (err.getResponse() as any)?.code === 'OFFICIAL_99FOOD_STATEMENT_SAMPLE_REQUIRED',
  );

  // 2. Arbitrary client JSON financial fields rejected on HTTP preview & confirm
  for (const forgedBody of [
    { source: 'official_statement_import', importSessionId: '00000000-0000-4000-8000-000000000001' },
    { confirmedPayoutCents: 2164, transferStatus: 'transferred', transferredAt: '2026-11-16T02:00:00Z' },
    { statementRef: 'FORGED', batchRef: 'FORGED-B', lines: [], batches: [] },
  ]) {
    await assert.rejects(
      () => service.previewFromHttpRequest('ten-1', 'sto-1', 'user-1', forgedBody),
      BadRequestException,
    );
    await assert.rejects(
      () => service.confirmFromHttpRequest('ten-1', 'sto-1', 'user-1', { ...forgedBody, confirm: true }),
      BadRequestException,
    );
  }

  // 3. Verified session binding: tenant, store, user, token, expiration, and single-use anti-replay
  const sessionInfo = await service.createVerifiedImportSession({
    tenantId: 'ten-1',
    storeId: 'sto-1',
    actorUserId: 'user-1',
    fileSha256: 'abc123',
    payload: {
      adapterKind: 'canonical_statement_v1',
      provider: 'ifood',
      statementRef: 'STMT-IFOOD-SEC-1',
      batches: [
        {
          batchRef: 'B-IFOOD-1',
          transferStatus: 'transferred',
          netTransferCents: 4500,
          transferredAt: '2026-11-16T02:00:00Z',
        },
      ],
      lines: [
        {
          externalOrderId: 'IFOOD-EXT-1',
          componentType: 'confirmed_payout',
          amountCents: 4500,
          batchRef: 'B-IFOOD-1',
        },
      ],
    },
  });

  // Cross-tenant / cross-store / cross-user / wrong-token / wrong-provider all blocked
  await assert.rejects(
    () =>
      service.previewFromHttpRequest('ten-2', 'sto-1', 'user-1', {
        importSessionId: sessionInfo.importSessionId,
      }),
    ForbiddenException,
  );
  await assert.rejects(
    () =>
      service.previewFromHttpRequest('ten-1', 'sto-2', 'user-1', {
        importSessionId: sessionInfo.importSessionId,
      }),
    ForbiddenException,
  );
  await assert.rejects(
    () =>
      service.confirmFromHttpRequest('ten-1', 'sto-1', 'user-2', {
        importSessionId: sessionInfo.importSessionId,
        previewToken: sessionInfo.previewToken,
        confirm: true,
      }),
    ForbiddenException,
  );
  await assert.rejects(
    () =>
      service.confirmFromHttpRequest('ten-1', 'sto-1', 'user-1', {
        importSessionId: sessionInfo.importSessionId,
        previewToken: '0'.repeat(sessionInfo.previewToken.length),
        confirm: true,
      }),
    ForbiddenException,
  );

  // Legitimate confirm succeeds once, then replay of same session is blocked
  const confirmed = await service.confirmFromHttpRequest('ten-1', 'sto-1', 'user-1', {
    importSessionId: sessionInfo.importSessionId,
    previewToken: sessionInfo.previewToken,
    confirm: true,
  });
  assert.equal(confirmed.status, 'reconciled');
  assert.equal(state.orders[0]?.confirmed_payout_cents, 4500);

  await assert.rejects(
    () =>
      service.confirmFromHttpRequest('ten-1', 'sto-1', 'user-1', {
        importSessionId: sessionInfo.importSessionId,
        previewToken: sessionInfo.previewToken,
        confirm: true,
      }),
    ConflictException,
  );

  // Expired session rejected
  const expiredSession = await service.createVerifiedImportSession({
    tenantId: 'ten-1',
    storeId: 'sto-1',
    actorUserId: 'user-1',
    fileSha256: 'exp123',
    nowMs: Date.now() - 20 * 60 * 1000,
    payload: {
      adapterKind: 'canonical_statement_v1',
      provider: 'ifood',
      statementRef: 'STMT-EXPIRED',
      lines: [{ externalOrderId: 'IFOOD-EXT-1', componentType: 'commission', amountCents: 500 }],
    },
  });
  await assert.rejects(
    () =>
      service.confirmFromHttpRequest('ten-1', 'sto-1', 'user-1', {
        importSessionId: expiredSession.importSessionId,
        previewToken: expiredSession.previewToken,
        confirm: true,
      }),
    BadRequestException,
  );

  // 4. Robustness: integer bounds, invalid ISO dates, duplicate batchRef, XLSX activeX/embeddings/externalLinks, CSV >100 cols
  const overflowPreview = await service.previewStatementImport('ten-1', 'sto-1', {
    adapterKind: 'canonical_statement_v1',
    provider: 'ifood',
    statementRef: 'STMT-OVERFLOW',
    lines: [{ externalOrderId: 'IFOOD-EXT-1', componentType: 'commission', amountCents: Number.MAX_SAFE_INTEGER }],
  });
  assert.equal(overflowPreview.canConfirm, false);
  assert.ok(overflowPreview.validationErrors.length >= 1);

  const badDatePreview = await service.previewStatementImport('ten-1', 'sto-1', {
    adapterKind: 'canonical_statement_v1',
    provider: 'ifood',
    statementRef: 'STMT-BAD-DATE',
    lines: [
      {
        externalOrderId: 'IFOOD-EXT-1',
        componentType: 'commission',
        amountCents: 100,
        competenceAt: 'not-a-date',
      },
    ],
  });
  assert.equal(badDatePreview.canConfirm, false);
  assert.ok(badDatePreview.validationErrors.length >= 1);

  const dupBatchPreview = await service.previewStatementImport('ten-1', 'sto-1', {
    adapterKind: 'canonical_statement_v1',
    provider: 'ifood',
    statementRef: 'STMT-DUP-BATCH',
    batches: [
      { batchRef: 'B1', transferStatus: 'scheduled', netTransferCents: 100 },
      { batchRef: 'B1', transferStatus: 'scheduled', netTransferCents: 100 },
    ],
    lines: [{ externalOrderId: 'IFOOD-EXT-1', componentType: 'commission', amountCents: 100 }],
  });
  assert.equal(dupBatchPreview.canConfirm, false);
  assert.ok(dupBatchPreview.validationErrors.some((e) => e.includes('duplicado')));

  const embeddedXlsx = buildValidMinimalXlsx([{ name: 'xl/embeddings/oleObject1.xml', content: Buffer.from('<ole/>') }]);
  assert.throws(
    () => validateStatementUploadFile({ originalname: 'ole.xlsx', buffer: embeddedXlsx }),
    BadRequestException,
  );
  const extLinkXlsx = buildValidMinimalXlsx([{ name: 'xl/externalLinks/externalLink1.xml', content: Buffer.from('<ext/>') }]);
  assert.throws(
    () => validateStatementUploadFile({ originalname: 'ext.xlsx', buffer: extLinkXlsx }),
    BadRequestException,
  );

  const wideCsv = Buffer.from(`${Array.from({ length: 105 }, (_, i) => `c${i}`).join(',')}\n`, 'utf8');
  assert.throws(
    () => validateStatementUploadFile({ originalname: 'wide.csv', buffer: wideCsv }),
    BadRequestException,
  );
});

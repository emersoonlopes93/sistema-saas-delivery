import test from 'node:test';
import assert from 'node:assert/strict';
import * as zlib from 'node:zlib';
import { BadRequestException, ExecutionContext, ForbiddenException, UnprocessableEntityException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Permissions } from '@saas/permissions';
import { PermissionsGuard } from './core/guards/permissions.guard.js';
import { FinanceController } from './modules/finance/finance.controller.js';
import {
  NINETY_NINE_FOOD_DETAIL_HEADERS,
  parseBrlSignedToCents,
  parseNinetyNineFoodXlsx,
} from './modules/finance/99food-xlsx-parser.js';
import { MarketplaceStatementsService } from './modules/finance/marketplace-statements.service.js';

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

function buildZip(entries: Array<{ name: string; content: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const dataBuf = zlib.deflateRawSync(entry.content);
    const crc = crc32(entry.content);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(entry.content.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    localParts.push(local, nameBuf, dataBuf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(entry.content.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + dataBuf.length;
  }

  const cd = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cd, eocd]);
}

function colLetters(idx0: number): string {
  let n = idx0 + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function buildRowXml(rowNum: number, values: string[]): string {
  const cells = values
    .map((v, i) => `<x:c r="${colLetters(i)}${rowNum}" t="str"><x:v>${escapeXml(v)}</x:v></x:c>`)
    .join('');
  return `<x:row r="${rowNum}">${cells}</x:row>`;
}

function makeSyntheticDetailRow(overrides: Record<number, string>): string[] {
  const row = new Array(45).fill('0,00');
  row[0] = '09/11/2026';
  row[1] = '73.900.123/0001-52';
  row[2] = '7999000000000000001';
  row[3] = 'Loja Sintética Teste';
  row[4] = '18/11/2026';
  row[5] = '7999000000000000101';
  row[6] = '09/11/2026 00:19';
  row[7] = '-';
  row[8] = '910001';
  row[9] = 'Ganhos do pedido';
  row[10] = 'Entrega da plataforma';
  row[11] = 'Pagamento online';
  row[12] = 'Pix';
  row[13] = '35,99';
  row[17] = '-10,80';
  row[18] = '1,72';
  row[21] = '-6,99';
  row[22] = '3,99';
  row[23] = '26,91';
  row[24] = '0.00%';
  row[27] = '-0,87';
  row[28] = '-3,49';
  row[29] = '2,4 km';
  row[30] = '-';
  row[31] = '-';
  row[39] = '19,55';
  row[43] = '19,55';
  row[44] = '73.900.123/0001-52';
  for (const [k, v] of Object.entries(overrides)) {
    row[Number(k)] = v;
  }
  return row;
}

function buildSynthetic99FoodXlsx(params: {
  dataRows: string[][];
  headersOverride?: string[];
  sheetNamesOverride?: [string, string, string];
}): Buffer {
  const sheets = params.sheetNamesOverride ?? [
    'Descrição da taxa',
    'Detalhes da fatura',
    'Detalhes da taxa mensal',
  ];
  const headers = params.headersOverride ?? [...NINETY_NINE_FOOD_DETAIL_HEADERS];
  const groupRow = new Array(45).fill('');
  groupRow[0] = 'Informações básicas da fatura';
  groupRow[13] = 'Receita de vendas';
  groupRow[39] = 'Ganhos do pedido';

  const sheet2Xml =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheetData>' +
    buildRowXml(1, groupRow) +
    buildRowXml(2, headers) +
    params.dataRows.map((r, i) => buildRowXml(3 + i, r)).join('') +
    '</x:sheetData></x:worksheet>';

  const monthlyHeaders = ['ID do loja', 'Nome do estabelecimento'];
  const sheet3Xml =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><x:sheetData>' +
    buildRowXml(1, monthlyHeaders) +
    '</x:sheetData></x:worksheet>';

  const workbookXml =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><x:sheets>' +
    `<x:sheet name="${sheets[0]}" sheetId="1" r:id="rId1" />` +
    `<x:sheet name="${sheets[1]}" sheetId="2" r:id="rId2" />` +
    `<x:sheet name="${sheets[2]}" sheetId="3" r:id="rId3" />` +
    '</x:sheets></x:workbook>';

  const relsXml =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet1.xml" />' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet2.xml" />' +
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet3.xml" />' +
    '</Relationships>';

  return buildZip([
    { name: '[Content_Types].xml', content: Buffer.from('<Types/>', 'utf8') },
    { name: 'xl/workbook.xml', content: Buffer.from(workbookXml, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', content: Buffer.from(relsXml, 'utf8') },
    { name: 'xl/worksheets/sheet1.xml', content: Buffer.from('<x:worksheet><x:sheetData/></x:worksheet>', 'utf8') },
    { name: 'xl/worksheets/sheet2.xml', content: Buffer.from(sheet2Xml, 'utf8') },
    { name: 'xl/worksheets/sheet3.xml', content: Buffer.from(sheet3Xml, 'utf8') },
  ]);
}

test('99food BRL decimal parser converts exact signed cents without float drift', () => {
  assert.equal(parseBrlSignedToCents('35,99', 'N', 3), 3599);
  assert.equal(parseBrlSignedToCents('-10,80', 'R', 3), -1080);
  assert.equal(parseBrlSignedToCents('-1.234,56', 'AN', 3), -123456);
  assert.equal(parseBrlSignedToCents('0,00', 'O', 3), 0);
  assert.throws(() => parseBrlSignedToCents('35.99', 'N', 3), BadRequestException);
  assert.throws(() => parseBrlSignedToCents('abc', 'N', 3), BadRequestException);
});

test('99food XLSX parser preserves 19-digit IDs as strings, handles earnings+refunds sharing ID, validates formula AN=sum(...) and AR=AN, flags divergences, and compares incremental snapshots', async () => {
  const rowGain = makeSyntheticDetailRow({
    5: '7999000000000000101',
    8: '910001',
    9: 'Ganhos do pedido',
  });
  const rowRefundSameId = makeSyntheticDetailRow({
    5: '7999000000000000101',
    7: '09/11/2026 01:48',
    8: '910001',
    9: 'Reembolsos de pedido',
    13: '-35,99',
    17: '10,80',
    18: '-1,72',
    21: '6,99',
    22: '-3,99',
    27: '0,87',
    28: '3,49',
    39: '-19,55',
    43: '-19,55',
  });
  const rowSecond = makeSyntheticDetailRow({
    0: '16/11/2026',
    4: '17/11/2026',
    5: '7999000000000000102',
    6: '16/11/2026 01:19',
    8: '910001',
    9: 'Ganhos do pedido',
    13: '35,99',
    17: '-10,80',
    18: '1,72',
    21: '-3,99',
    22: '0,99',
    27: '-0,87',
    28: '-3,49',
    39: '19,55',
    43: '19,55',
  });

  const snap1Buf = buildSynthetic99FoodXlsx({ dataRows: [rowGain, rowRefundSameId] });
  const snap2Buf = buildSynthetic99FoodXlsx({ dataRows: [rowGain, rowRefundSameId, rowSecond] });

  const parsed1 = parseNinetyNineFoodXlsx(snap1Buf);
  assert.equal(parsed1.summary.totalRows, 2);
  assert.equal(parsed1.summary.earningsCount, 1);
  assert.equal(parsed1.summary.refundsCount, 1);
  assert.equal(parsed1.summary.distinctExternalDocumentIds, 1);
  assert.equal(parsed1.rows[0]?.externalDocumentId, '7999000000000000101');
  assert.equal(parsed1.rows[0]?.storeExternalId, '7999000000000000001');
  assert.equal(parsed1.summary.netDemonstratedGainCents, 0);
  assert.equal(parsed1.summary.formulaMismatchCount, 0);
  assert.equal(parsed1.summary.chargeMismatchCount, 0);
  assert.equal(parsed1.monthlyFeeSheetHasDataRows, false);

  const parsed2 = parseNinetyNineFoodXlsx(snap2Buf);
  assert.equal(parsed2.summary.totalRows, 3);
  assert.equal(parsed2.summary.netDemonstratedGainCents, 1955);

  const supabaseMock = {
    getAdminClient: () => ({
      from: (table: string) => {
        if (table === 'marketplace_statement_import_sessions') {
          const chain: any = {
            select: () => chain,
            eq: () => chain,
            order: () => chain,
            limit: () => chain,
            maybeSingle: async () => ({ data: null, error: null }),
            insert: () => ({
              select: () => ({
                single: async () => ({ data: { id: '11111111-1111-4111-8111-111111111111' }, error: null }),
              }),
            }),
          };
          return chain;
        }
        const chain: any = {
          select: () => chain,
          eq: () => chain,
          in: async () => ({ data: [], error: null }),
        };
        return chain;
      },
    }),
  } as any;

  const service = new MarketplaceStatementsService(supabaseMock);
  const diff = service.compareNinetyNineFoodWorkbooks(parsed1, parsed2);
  assert.equal(diff.alreadyKnownRows.length, 2);
  assert.equal(diff.newRows.length, 1);
  assert.equal(diff.newNetGainCents, 1955);
  assert.equal(diff.newPaymentProcessingFeeCents, -87);
  assert.equal(diff.newLogisticsCostCents, -349);

  // Preview creates distributed session without ever marking bank settlement verified
  const preview = await service.previewNinetyNineFoodXlsxUpload('ten-1', 'sto-1', 'usr-1', {
    originalname: '99food.xlsx',
    buffer: snap2Buf,
  });
  assert.equal(preview.bankSettlementVerified, false);
  assert.equal(preview.canConfirmPersistence, true);
  assert.equal(preview.sessionState, 'previewed');
  assert.ok(preview.importSessionId);
  assert.ok(preview.previewToken);
  assert.equal(preview.pendingBankProofCents, 1955);

  // CSV remains blocked with 422
  assert.throws(
    () =>
      service.validateUploadedStatementFile('99food', '99food_csv', {
        originalname: '99food.csv',
        buffer: Buffer.from('a,b\n1,2\n', 'utf8'),
      }),
    (err: any) =>
      err instanceof UnprocessableEntityException &&
      (err.getResponse() as any)?.code === 'OFFICIAL_99FOOD_STATEMENT_SAMPLE_REQUIRED',
  );

  // Formula mismatch is flagged cleanly without silent correction
  const brokenRow = makeSyntheticDetailRow({ 39: '99,99', 43: '99,99' });
  const brokenParsed = parseNinetyNineFoodXlsx(
    buildSynthetic99FoodXlsx({ dataRows: [brokenRow] }),
  );
  assert.equal(brokenParsed.summary.formulaMismatchCount, 1);
  assert.equal(brokenParsed.formulaDivergences.length, 1);
  assert.equal(brokenParsed.rows[0]?.formulaValid, false);

  // Invalid headers / missing sheet rejected
  const badHeaders = [...NINETY_NINE_FOOD_DETAIL_HEADERS];
  badHeaders[1] = 'Coluna Inesperada';
  assert.throws(
    () =>
      parseNinetyNineFoodXlsx(
        buildSynthetic99FoodXlsx({ dataRows: [rowGain], headersOverride: badHeaders }),
      ),
    BadRequestException,
  );
  assert.throws(
    () =>
      parseNinetyNineFoodXlsx(
        buildSynthetic99FoodXlsx({
          dataRows: [rowGain],
          sheetNamesOverride: ['Aba Errada', 'Detalhes da fatura', 'Detalhes da taxa mensal'],
        }),
      ),
    BadRequestException,
  );
});

test('99food XLSX preview route enforces FINANCE_VIEW RBAC (403 for cashier)', () => {
  const reflector = new Reflector();
  const guard = new PermissionsGuard(reflector);
  const ctx = (role: string) =>
    ({
      getHandler: () => FinanceController.prototype.previewNinetyNineFoodXlsx,
      getClass: () => FinanceController,
      switchToHttp: () => ({ getRequest: () => ({ tenant: { id: 'ten-1', role } }) }),
    }) as unknown as ExecutionContext;

  assert.throws(() => guard.canActivate(ctx('cashier')), ForbiddenException);
  assert.equal(guard.canActivate(ctx('manager')), true);
});

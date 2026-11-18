import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import * as zlib from 'node:zlib';

export const NINETY_NINE_FOOD_REQUIRED_SHEETS = [
  'Descrição da taxa',
  'Detalhes da fatura',
  'Detalhes da taxa mensal',
] as const;

export const NINETY_NINE_FOOD_DETAIL_HEADERS: readonly string[] = [
  'Data de cobrança', // A (1)
  'CNPJ da loja', // B (2)
  'ID do loja', // C (3)
  'Nome do estabelecimento', // D (4)
  'Data de pagamento planejada', // E (5)
  'Documento de identidade', // F (6)
  'Data do pedido', // G (7)
  'Horário do reembolso', // H (8)
  'Nº de retirada', // I (9)
  'Tipo de documento', // J (10)
  'Método de entrega', // K (11)
  'Forma de pagamento', // L (12)
  'Forma de pagamento do cliente', // M (13)
  'Preço total dos itens sem as ofertas', // N (14)
  'Taxa de pedido mínimo', // O (15)
  'Taxa de entrega da loja', // P (16)
  'Gorjeta', // Q (17)
  'Investimento da loja em itens em oferta', // R (18)
  'Contribuição 99 Food em itens em oferta', // S (19)
  'Investimento da loja em custos logísticos de ofertas', // T (20)
  'Contribuição 99 Food em custos logísticos de ofertas', // U (21)
  'Investimento da loja em custos de entrega', // V (22)
  'Contribuição 99 Food em custos de entrega', // W (23)
  'Base da comissão', // X (24) — informativo, não somar
  'Comissão do pedido', // Y (25) — percentual, não somar
  'Custos com comissão e distribuição', // Z (26)
  'Recompensa de comissão (da 99 Food) para a loja', // AA (27)
  'Taxa de processamento de pagamento', // AB (28)
  'Custos Logísticos', // AC (29)
  'Distância da entrega', // AD (30) — informativo
  'Período de cobrança da mensalidade', // AE (31) — informativo
  'Limite de cobrança da mensalidade', // AF (32) — informativo
  'Vendas no período de cobrança da mensalidade', // AG (33) — informativo
  'Mensalidade', // AH (34)
  'Taxa do Entrega', // AI (35)
  'Reembolso (reembolso parcial/perda de pedido)', // AJ (36)
  'Compensação de contestação', // AK (37)
  'Despesas com anúncio', // AL (38)
  'Valor da dedução/reembolso', // AM (39)
  'Ganhos do pedido', // AN (40)
  'Dinheiro coletado do cliente ou do entregador', // AO (41)
  'Vale-refeição cobrado direto do cliente pela loja', // AP (42)
  'Valor de adiantamento da plataforma para oferta de Marketing de itens', // AQ (43)
  'Valor da cobrança', // AR (44)
  'CNPJ do beneficiário', // AS (45)
] as const;

const MIN_MONEY_CENTS = -100_000_000;
const MAX_MONEY_CENTS = 100_000_000;
const MAX_WORKSHEET_XML_BYTES = 10 * 1024 * 1024;
const MAX_DATA_ROWS = 10_000;

export type NinetyNineFoodDocumentType = 'Ganhos do pedido' | 'Reembolsos de pedido';

export interface ParsedNinetyNineFoodRow {
  rowNumber: number;
  chargeDate: string | null;
  storeCnpj: string;
  storeExternalId: string;
  storeName: string;
  plannedPaymentDate: string | null;
  externalDocumentId: string;
  orderDate: string | null;
  refundTime: string | null;
  pickupNumber: string;
  documentType: NinetyNineFoodDocumentType;
  deliveryMethod: string;
  paymentMethod: string;
  customerPaymentMethod: string;
  beneficiaryCnpj: string;
  // Valores monetários em centavos inteiros com sinal original preservado
  grossItemsCents: number; // N
  minimumOrderFeeCents: number; // O
  storeDeliveryFeeCents: number; // P
  tipCents: number; // Q
  storeItemOfferInvestmentCents: number; // R
  platformItemOfferContributionCents: number; // S
  storeLogisticsOfferInvestmentCents: number; // T
  platformLogisticsOfferContributionCents: number; // U
  storeDeliveryOfferInvestmentCents: number; // V
  platformDeliveryOfferContributionCents: number; // W
  commissionBaseCents: number; // X (não aditivo)
  commissionRateText: string; // Y (percentual)
  commissionAndDistributionCents: number; // Z
  commissionRewardCents: number; // AA
  paymentProcessingFeeCents: number; // AB
  logisticsCostCents: number; // AC
  monthlyFeeCents: number; // AH
  deliveryFeeChargedCents: number; // AI
  partialRefundLossCents: number; // AJ
  disputeCompensationCents: number; // AK
  adExpenseCents: number; // AL
  deductionRefundCents: number; // AM
  orderGainCents: number; // AN
  offlineCashCollectedCents: number; // AO
  offlineMealVoucherCents: number; // AP
  marketingAdvanceCents: number; // AQ
  chargeAmountCents: number; // AR
  // Validação matemática do layout conhecido
  formulaComputedGainCents: number;
  formulaValid: boolean;
  chargeMatchesGain: boolean;
  rowFingerprintSha256: string;
}

export interface ParsedNinetyNineFoodWorkbook {
  fileSha256: string;
  sheetsPresent: string[];
  monthlyFeeSheetHasDataRows: boolean;
  rows: ParsedNinetyNineFoodRow[];
  summary: {
    totalRows: number;
    earningsCount: number;
    refundsCount: number;
    distinctExternalDocumentIds: number;
    netDemonstratedGainCents: number;
    grossEarningsCents: number;
    totalRefundsCents: number;
    netPaymentProcessingFeeCents: number;
    netLogisticsCostCents: number;
    formulaValidatedRowsCount: number;
    formulaMismatchCount: number;
    chargeMismatchCount: number;
    plannedPaymentDates: Record<string, number>;
  };
  formulaDivergences: Array<{
    rowNumber: number;
    externalDocumentId: string;
    documentType: string;
    declaredGainCents: number;
    computedGainCents: number;
    declaredChargeCents: number;
  }>;
}

function normalizeHeader(value: string): string {
  return value.normalize('NFC').trim().replace(/\s+/g, ' ');
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

function assertSafeXml(xml: string, entryName: string): void {
  if (/<!DOCTYPE/i.test(xml) || /<!ENTITY/i.test(xml)) {
    throw new BadRequestException(
      `Arquivo XLSX rejeitado por declaração XML insegura em ${entryName}.`,
    );
  }
}

function readZipEntries(buf: Buffer): Map<string, string> {
  const minOffset = Math.max(0, buf.length - 65_557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new BadRequestException('Arquivo XLSX malformado (EOCD ausente).');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  const xmlEntries = new Map<string, string>();
  let cursor = cdOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    const method = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localOffset = buf.readUInt32LE(cursor + 42);
    const name = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');

    if (name.endsWith('.xml') || name.endsWith('.rels')) {
      if (uncompressedSize > MAX_WORKSHEET_XML_BYTES) {
        throw new BadRequestException(`Entrada XML ${name} excede o limite seguro.`);
      }
      const lNameLen = buf.readUInt16LE(localOffset + 26);
      const lExtraLen = buf.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + lNameLen + lExtraLen;
      const slice = buf.subarray(dataStart, dataStart + compressedSize);
      const rawXml =
        method === 8
          ? zlib.inflateRawSync(slice, { maxOutputLength: MAX_WORKSHEET_XML_BYTES }).toString('utf8')
          : method === 0
            ? slice.toString('utf8')
            : '';
      if (rawXml) {
        assertSafeXml(rawXml, name);
        xmlEntries.set(name, rawXml);
      }
    }

    cursor += 46 + nameLen + extraLen + commentLen;
  }

  return xmlEntries;
}

function colRefToIndex(ref: string): number {
  const letters = ref.replace(/\d+$/, '').toUpperCase();
  let index = 0;
  for (let i = 0; i < letters.length; i += 1) {
    index = index * 26 + (letters.charCodeAt(i) - 64);
  }
  return index - 1; // 0-based
}

function parseSharedStrings(xml?: string): string[] {
  if (!xml) return [];
  const items: string[] = [];
  const siRegex = /<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/g;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const inner = siMatch[1] ?? '';
    const tRegex = /<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g;
    let tMatch: RegExpExecArray | null;
    let combined = '';
    while ((tMatch = tRegex.exec(inner)) !== null) {
      combined += decodeXmlEntities(tMatch[1] ?? '');
    }
    items.push(combined);
  }
  return items;
}

function parseWorksheetRows(xml: string, sharedStrings: string[]): Map<number, string[]> {
  const rows = new Map<number, string[]>();
  const rowRegex = /<(?:\w+:)?row\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?row>/g;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowRegex.exec(xml)) !== null) {
    const rowAttrs = rowMatch[1] ?? '';
    const rowBody = rowMatch[2] ?? '';
    const rAttrMatch = /\br="(\d+)"/.exec(rowAttrs);
    const rowNum = rAttrMatch ? Number(rAttrMatch[1]) : rows.size + 1;

    if (rows.size >= MAX_DATA_ROWS + 5) {
      throw new BadRequestException(
        `Planilha excede o limite seguro de ${MAX_DATA_ROWS} linhas de dados.`,
      );
    }

    const cells: string[] = [];
    const cellRegex =
      /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
    let cellMatch: RegExpExecArray | null;

    while ((cellMatch = cellRegex.exec(rowBody)) !== null) {
      const attrs = cellMatch[1] ?? '';
      const body = cellMatch[2] ?? '';
      const coordMatch = /\br="([A-Z]+\d+)"/i.exec(attrs);
      if (!coordMatch) continue;
      const colIdx = colRefToIndex(coordMatch[1]!);
      if (colIdx < 0 || colIdx > 100) continue;

      const typeMatch = /\bt="([^"]+)"/.exec(attrs);
      const cellType = typeMatch ? typeMatch[1] : '';

      let value = '';
      if (cellType === 'inlineStr') {
        const tRegex = /<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g;
        let tMatch: RegExpExecArray | null;
        while ((tMatch = tRegex.exec(body)) !== null) {
          value += decodeXmlEntities(tMatch[1] ?? '');
        }
      } else {
        const vMatch = /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(body);
        const rawVal = vMatch ? decodeXmlEntities(vMatch[1] ?? '') : '';
        if (cellType === 's' && rawVal !== '') {
          const idx = Number(rawVal);
          value = Number.isInteger(idx) && sharedStrings[idx] !== undefined ? sharedStrings[idx]! : '';
        } else {
          value = rawVal;
        }
      }

      cells[colIdx] = value;
    }

    rows.set(rowNum, cells);
  }

  return rows;
}

/**
 * Converte string monetária PT-BR assinada ("35,99", "-10,80", "-1.234,56")
 * para centavos inteiros com aritmética decimal exata (zero float).
 */
export function parseBrlSignedToCents(raw: string | undefined, fieldName: string, rowNum: number): number {
  const cleaned = String(raw ?? '').trim();
  if (!cleaned || cleaned === '-') {
    throw new BadRequestException(
      `Linha ${rowNum}, campo '${fieldName}': valor monetário ausente ou inválido ('${cleaned}').`,
    );
  }
  const match = /^([+-])?(?:\d{1,3}(?:\.\d{3})*|\d+),(\d{2})$/.exec(cleaned);
  if (!match) {
    throw new BadRequestException(
      `Linha ${rowNum}, campo '${fieldName}': formato monetário PT-BR inválido ('${cleaned}').`,
    );
  }
  const sign = match[1] === '-' ? -1 : 1;
  const unsigned = cleaned.replace(/^[+-]/, '').replace(/\./g, '');
  const [wholeStr, fracStr] = unsigned.split(',');
  const cents = sign * (Number(wholeStr) * 100 + Number(fracStr));
  if (!Number.isSafeInteger(cents) || cents < MIN_MONEY_CENTS || cents > MAX_MONEY_CENTS) {
    throw new BadRequestException(
      `Linha ${rowNum}, campo '${fieldName}': valor fora dos limites seguros (${cents}).`,
    );
  }
  return cents;
}

export function parsePtBrDateTime(raw: string | undefined, fieldName: string, rowNum: number): string | null {
  const cleaned = String(raw ?? '').trim();
  if (!cleaned || cleaned === '-') return null;
  const match = /^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(cleaned);
  if (!match) {
    throw new BadRequestException(
      `Linha ${rowNum}, campo '${fieldName}': data PT-BR inválida ('${cleaned}').`,
    );
  }
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const hour = match[4] ? Number(match[4]) : 0;
  const minute = match[5] ? Number(match[5]) : 0;
  const second = match[6] ? Number(match[6]) : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    throw new BadRequestException(
      `Linha ${rowNum}, campo '${fieldName}': data inexistente ('${cleaned}').`,
    );
  }
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}-03:00`;
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) {
    throw new BadRequestException(
      `Linha ${rowNum}, campo '${fieldName}': data inválida ('${cleaned}').`,
    );
  }
  return new Date(parsed).toISOString();
}

function resolveSheetTargets(
  workbookXml: string,
  relsXml: string,
): { sheetOrder: string[]; pathBySheetName: Map<string, string> } {
  const relTargetById = new Map<string, string>();
  const relRegex = /<Relationship\b([^>]+)\/?>(?:<\/Relationship>)?/g;
  let relMatch: RegExpExecArray | null;
  while ((relMatch = relRegex.exec(relsXml)) !== null) {
    const attrs = relMatch[1] ?? '';
    const idM = /\bId="([^"]+)"/.exec(attrs);
    const targetM = /\bTarget="([^"]+)"/.exec(attrs);
    if (idM && targetM) {
      const normalizedTarget = targetM[1]!.replace(/^\/+/, '');
      relTargetById.set(
        idM[1]!,
        normalizedTarget.startsWith('xl/') ? normalizedTarget : `xl/${normalizedTarget}`,
      );
    }
  }

  const sheetOrder: string[] = [];
  const pathBySheetName = new Map<string, string>();
  const sheetRegex = /<(?:\w+:)?sheet\b([^>]+)\/?>(?:<\/(?:\w+:)?sheet>)?/g;
  let sheetMatch: RegExpExecArray | null;
  while ((sheetMatch = sheetRegex.exec(workbookXml)) !== null) {
    const attrs = sheetMatch[1] ?? '';
    const nameM = /\bname="([^"]+)"/.exec(attrs);
    const ridM = /\br:id="([^"]+)"/.exec(attrs);
    if (nameM && ridM) {
      const name = decodeXmlEntities(nameM[1]!);
      sheetOrder.push(name);
      const target = relTargetById.get(ridM[1]!);
      if (target) {
        pathBySheetName.set(name, target);
      }
    }
  }

  return { sheetOrder, pathBySheetName };
}

export function parseNinetyNineFoodXlsx(buf: Buffer): ParsedNinetyNineFoodWorkbook {
  const fileSha256 = createHash('sha256').update(buf).digest('hex');
  const xmlEntries = readZipEntries(buf);

  const workbookXml = xmlEntries.get('xl/workbook.xml');
  const relsXml = xmlEntries.get('xl/_rels/workbook.xml.rels');
  if (!workbookXml || !relsXml) {
    throw new BadRequestException('Arquivo XLSX inválido: workbook.xml ou relacionamentos ausentes.');
  }

  const { sheetOrder, pathBySheetName } = resolveSheetTargets(workbookXml, relsXml);
  for (const requiredSheet of NINETY_NINE_FOOD_REQUIRED_SHEETS) {
    if (!pathBySheetName.has(requiredSheet)) {
      throw new BadRequestException(
        `Planilha 99Food inválida: aba obrigatória '${requiredSheet}' não encontrada.`,
      );
    }
  }

  const sharedStrings = parseSharedStrings(xmlEntries.get('xl/sharedStrings.xml'));

  // Verifica aba mensal (não inventar lançamentos se estiver vazia/somente cabeçalho)
  const monthlyXml = xmlEntries.get(pathBySheetName.get('Detalhes da taxa mensal')!);
  let monthlyFeeSheetHasDataRows = false;
  if (monthlyXml) {
    const monthlyRows = parseWorksheetRows(monthlyXml, sharedStrings);
    for (const [rowNum, cells] of monthlyRows.entries()) {
      if (rowNum >= 2 && cells.some((c) => String(c ?? '').trim().length > 0)) {
        monthlyFeeSheetHasDataRows = true;
        break;
      }
    }
  }

  const detailPath = pathBySheetName.get('Detalhes da fatura')!;
  const detailXml = xmlEntries.get(detailPath);
  if (!detailXml) {
    throw new BadRequestException("Aba 'Detalhes da fatura' não pôde ser lida.");
  }

  const detailRows = parseWorksheetRows(detailXml, sharedStrings);
  const headerRow = detailRows.get(2);
  if (!headerRow) {
    throw new BadRequestException(
      "Aba 'Detalhes da fatura' inválida: linha 2 (cabeçalhos oficiais) ausente.",
    );
  }

  if (headerRow.length > NINETY_NINE_FOOD_DETAIL_HEADERS.length) {
    const extraNonEmpty = headerRow
      .slice(NINETY_NINE_FOOD_DETAIL_HEADERS.length)
      .some((v) => String(v ?? '').trim().length > 0);
    if (extraNonEmpty) {
      throw new BadRequestException(
        `Layout 99Food inesperado: colunas extras além das ${NINETY_NINE_FOOD_DETAIL_HEADERS.length} colunas oficiais (A..AS).`,
      );
    }
  }

  for (let colIdx = 0; colIdx < NINETY_NINE_FOOD_DETAIL_HEADERS.length; colIdx += 1) {
    const expected = normalizeHeader(NINETY_NINE_FOOD_DETAIL_HEADERS[colIdx]!);
    const actual = normalizeHeader(String(headerRow[colIdx] ?? ''));
    if (actual !== expected) {
      throw new BadRequestException(
        `Cabeçalho inválido na coluna ${colIdx + 1} da linha 2 ('Detalhes da fatura'): esperado '${expected}', encontrado '${actual || '(vazio)'}'.`,
      );
    }
  }

  const sortedRowNums = Array.from(detailRows.keys())
    .filter((r) => r >= 3)
    .sort((a, b) => a - b);

  const parsedRows: ParsedNinetyNineFoodRow[] = [];
  const formulaDivergences: ParsedNinetyNineFoodWorkbook['formulaDivergences'] = [];
  const distinctDocs = new Set<string>();
  const plannedPaymentDates: Record<string, number> = {};

  let earningsCount = 0;
  let refundsCount = 0;
  let netDemonstratedGainCents = 0;
  let grossEarningsCents = 0;
  let totalRefundsCents = 0;
  let netPaymentProcessingFeeCents = 0;
  let netLogisticsCostCents = 0;
  let formulaValidatedRowsCount = 0;
  let formulaMismatchCount = 0;
  let chargeMismatchCount = 0;

  for (const rowNum of sortedRowNums) {
    const cells = detailRows.get(rowNum) ?? [];
    if (!cells.some((c) => String(c ?? '').trim().length > 0)) {
      continue;
    }

    const docTypeRaw = String(cells[9] ?? '').trim();
    if (docTypeRaw !== 'Ganhos do pedido' && docTypeRaw !== 'Reembolsos de pedido') {
      throw new BadRequestException(
        `Linha ${rowNum}: 'Tipo de documento' desconhecido ('${docTypeRaw}').`,
      );
    }

    const externalDocumentId = String(cells[5] ?? '').trim();
    if (!externalDocumentId) {
      throw new BadRequestException(`Linha ${rowNum}: 'Documento de identidade' ausente.`);
    }

    const plannedDateRaw = String(cells[4] ?? '').trim();
    const plannedPaymentDate = parsePtBrDateTime(plannedDateRaw, 'Data de pagamento planejada', rowNum);
    if (plannedDateRaw && plannedDateRaw !== '-') {
      plannedPaymentDates[plannedDateRaw] = (plannedPaymentDates[plannedDateRaw] ?? 0) + 1;
    }

    const grossItemsCents = parseBrlSignedToCents(cells[13], 'Preço total dos itens sem as ofertas', rowNum);
    const minimumOrderFeeCents = parseBrlSignedToCents(cells[14], 'Taxa de pedido mínimo', rowNum);
    const storeDeliveryFeeCents = parseBrlSignedToCents(cells[15], 'Taxa de entrega da loja', rowNum);
    const tipCents = parseBrlSignedToCents(cells[16], 'Gorjeta', rowNum);
    const storeItemOfferInvestmentCents = parseBrlSignedToCents(cells[17], 'Investimento da loja em itens em oferta', rowNum);
    const platformItemOfferContributionCents = parseBrlSignedToCents(cells[18], 'Contribuição 99 Food em itens em oferta', rowNum);
    const storeLogisticsOfferInvestmentCents = parseBrlSignedToCents(cells[19], 'Investimento da loja em custos logísticos de ofertas', rowNum);
    const platformLogisticsOfferContributionCents = parseBrlSignedToCents(cells[20], 'Contribuição 99 Food em custos logísticos de ofertas', rowNum);
    const storeDeliveryOfferInvestmentCents = parseBrlSignedToCents(cells[21], 'Investimento da loja em custos de entrega', rowNum);
    const platformDeliveryOfferContributionCents = parseBrlSignedToCents(cells[22], 'Contribuição 99 Food em custos de entrega', rowNum);
    const commissionBaseCents = parseBrlSignedToCents(cells[23], 'Base da comissão', rowNum);
    const commissionRateText = String(cells[24] ?? '').trim();
    const commissionAndDistributionCents = parseBrlSignedToCents(cells[25], 'Custos com comissão e distribuição', rowNum);
    const commissionRewardCents = parseBrlSignedToCents(cells[26], 'Recompensa de comissão (da 99 Food) para a loja', rowNum);
    const paymentProcessingFeeCents = parseBrlSignedToCents(cells[27], 'Taxa de processamento de pagamento', rowNum);
    const logisticsCostCents = parseBrlSignedToCents(cells[28], 'Custos Logísticos', rowNum);
    const monthlyFeeCents = parseBrlSignedToCents(cells[33], 'Mensalidade', rowNum);
    const deliveryFeeChargedCents = parseBrlSignedToCents(cells[34], 'Taxa do Entrega', rowNum);
    const partialRefundLossCents = parseBrlSignedToCents(cells[35], 'Reembolso (reembolso parcial/perda de pedido)', rowNum);
    const disputeCompensationCents = parseBrlSignedToCents(cells[36], 'Compensação de contestação', rowNum);
    const adExpenseCents = parseBrlSignedToCents(cells[37], 'Despesas com anúncio', rowNum);
    const deductionRefundCents = parseBrlSignedToCents(cells[38], 'Valor da dedução/reembolso', rowNum);
    const orderGainCents = parseBrlSignedToCents(cells[39], 'Ganhos do pedido', rowNum);
    const offlineCashCollectedCents = parseBrlSignedToCents(cells[40], 'Dinheiro coletado do cliente ou do entregador', rowNum);
    const offlineMealVoucherCents = parseBrlSignedToCents(cells[41], 'Vale-refeição cobrado direto do cliente pela loja', rowNum);
    const marketingAdvanceCents = parseBrlSignedToCents(cells[42], 'Valor de adiantamento da plataforma para oferta de Marketing de itens', rowNum);
    const chargeAmountCents = parseBrlSignedToCents(cells[43], 'Valor da cobrança', rowNum);

    // Fórmula comprovada: N+O+P+Q+R+S+T+U+V+W+Z+AA+AB+AC+AH+AI+AJ+AK+AL+AM === AN
    const formulaComputedGainCents =
      grossItemsCents +
      minimumOrderFeeCents +
      storeDeliveryFeeCents +
      tipCents +
      storeItemOfferInvestmentCents +
      platformItemOfferContributionCents +
      storeLogisticsOfferInvestmentCents +
      platformLogisticsOfferContributionCents +
      storeDeliveryOfferInvestmentCents +
      platformDeliveryOfferContributionCents +
      commissionAndDistributionCents +
      commissionRewardCents +
      paymentProcessingFeeCents +
      logisticsCostCents +
      monthlyFeeCents +
      deliveryFeeChargedCents +
      partialRefundLossCents +
      disputeCompensationCents +
      adExpenseCents +
      deductionRefundCents;

    const formulaValid = formulaComputedGainCents === orderGainCents;
    const chargeMatchesGain = chargeAmountCents === orderGainCents;

    if (formulaValid) {
      formulaValidatedRowsCount += 1;
    } else {
      formulaMismatchCount += 1;
      formulaDivergences.push({
        rowNumber: rowNum,
        externalDocumentId,
        documentType: docTypeRaw,
        declaredGainCents: orderGainCents,
        computedGainCents: formulaComputedGainCents,
        declaredChargeCents: chargeAmountCents,
      });
    }
    if (!chargeMatchesGain) {
      chargeMismatchCount += 1;
    }

    const chargeDate = parsePtBrDateTime(cells[0], 'Data de cobrança', rowNum);
    const orderDate = parsePtBrDateTime(cells[6], 'Data do pedido', rowNum);
    const refundTime = parsePtBrDateTime(cells[7], 'Horário do reembolso', rowNum);
    const pickupNumber = String(cells[8] ?? '').trim();

    const rowFingerprintSha256 = createHash('sha256')
      .update(
        JSON.stringify({
          provider: '99food',
          documentType: docTypeRaw,
          externalDocumentId,
          chargeDate: cells[0] ?? '',
          orderDate: cells[6] ?? '',
          refundTime: cells[7] ?? '',
          pickupNumber,
          grossItemsCents,
          paymentProcessingFeeCents,
          logisticsCostCents,
          orderGainCents,
          chargeAmountCents,
        }),
      )
      .digest('hex');

    distinctDocs.add(externalDocumentId);
    if (docTypeRaw === 'Ganhos do pedido') {
      earningsCount += 1;
      grossEarningsCents += orderGainCents;
    } else {
      refundsCount += 1;
      totalRefundsCents += orderGainCents;
    }
    netDemonstratedGainCents += orderGainCents;
    netPaymentProcessingFeeCents += paymentProcessingFeeCents;
    netLogisticsCostCents += logisticsCostCents;

    parsedRows.push({
      rowNumber: rowNum,
      chargeDate,
      storeCnpj: String(cells[1] ?? '').trim(),
      storeExternalId: String(cells[2] ?? '').trim(),
      storeName: String(cells[3] ?? '').trim(),
      plannedPaymentDate,
      externalDocumentId,
      orderDate,
      refundTime,
      pickupNumber,
      documentType: docTypeRaw,
      deliveryMethod: String(cells[10] ?? '').trim(),
      paymentMethod: String(cells[11] ?? '').trim(),
      customerPaymentMethod: String(cells[12] ?? '').trim(),
      beneficiaryCnpj: String(cells[44] ?? '').trim(),
      grossItemsCents,
      minimumOrderFeeCents,
      storeDeliveryFeeCents,
      tipCents,
      storeItemOfferInvestmentCents,
      platformItemOfferContributionCents,
      storeLogisticsOfferInvestmentCents,
      platformLogisticsOfferContributionCents,
      storeDeliveryOfferInvestmentCents,
      platformDeliveryOfferContributionCents,
      commissionBaseCents,
      commissionRateText,
      commissionAndDistributionCents,
      commissionRewardCents,
      paymentProcessingFeeCents,
      logisticsCostCents,
      monthlyFeeCents,
      deliveryFeeChargedCents,
      partialRefundLossCents,
      disputeCompensationCents,
      adExpenseCents,
      deductionRefundCents,
      orderGainCents,
      offlineCashCollectedCents,
      offlineMealVoucherCents,
      marketingAdvanceCents,
      chargeAmountCents,
      formulaComputedGainCents,
      formulaValid,
      chargeMatchesGain,
      rowFingerprintSha256,
    });
  }

  return {
    fileSha256,
    sheetsPresent: sheetOrder,
    monthlyFeeSheetHasDataRows,
    rows: parsedRows,
    summary: {
      totalRows: parsedRows.length,
      earningsCount,
      refundsCount,
      distinctExternalDocumentIds: distinctDocs.size,
      netDemonstratedGainCents,
      grossEarningsCents,
      totalRefundsCents,
      netPaymentProcessingFeeCents,
      netLogisticsCostCents,
      formulaValidatedRowsCount,
      formulaMismatchCount,
      chargeMismatchCount,
      plannedPaymentDates,
    },
    formulaDivergences,
  };
}

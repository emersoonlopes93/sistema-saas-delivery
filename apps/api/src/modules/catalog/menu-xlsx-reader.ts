import { BadRequestException } from '@nestjs/common';
import * as zlib from 'node:zlib';
import {
  MENU_IMPORT_MAX_COLUMNS,
  MENU_IMPORT_MAX_ROWS,
  MENU_IMPORT_MAX_XLSX_BYTES,
  normalizeMenuImportText,
} from '@saas/contracts';

const MAX_ZIP_ENTRIES = 120;
const MAX_UNCOMPRESSED_ENTRY_BYTES = 10 * 1024 * 1024; // 10 MB per XML entry
const MAX_TOTAL_UNCOMPRESSED_BYTES = 25 * 1024 * 1024; // 25 MB total

export interface ParsedXlsxSheet {
  name: string;
  headers: string[];
  rows: Array<{ rowNumber: number; values: string[] }>;
  formulaWithoutValueCount: number;
}

export interface ParsedXlsxWorkbook {
  sheets: string[];
  selectedSheet: string;
  sheet: ParsedXlsxSheet;
  complementsSheet: ParsedXlsxSheet | null;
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

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function assertSafeXml(xml: string): void {
  if (/<!DOCTYPE/i.test(xml) || /<!ENTITY/i.test(xml)) {
    throw new BadRequestException(
      'Arquivo Excel rejeitado por conter instruções XML não permitidas. Salve novamente em formato padrão (.xlsx).',
    );
  }
}

function readZipXmlEntries(buf: Buffer): Map<string, string> {
  if (buf.length < 22 || buf.length > MENU_IMPORT_MAX_XLSX_BYTES) {
    throw new BadRequestException(
      'O arquivo Excel é inválido ou ultrapassa o limite de 5 MB.',
    );
  }
  if (buf[0] !== 0x50 || buf[1] !== 0x4b) {
    throw new BadRequestException(
      'O arquivo enviado não é um Excel (.xlsx) válido. Verifique se o arquivo não está corrompido.',
    );
  }

  const minOffset = Math.max(0, buf.length - 65_557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (
      buf[i] === 0x50 &&
      buf[i + 1] === 0x4b &&
      buf[i + 2] === 0x05 &&
      buf[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new BadRequestException(
      'Não foi possível abrir o arquivo Excel (.xlsx). O arquivo parece corrompido ou incompleto.',
    );
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (totalEntries === 0 || totalEntries > MAX_ZIP_ENTRIES) {
    throw new BadRequestException(
      'O arquivo Excel possui estrutura inválida ou complexa demais para importação.',
    );
  }
  if (cdOffset >= buf.length) {
    throw new BadRequestException('Arquivo Excel corrompido.');
  }

  const xmlEntries = new Map<string, string>();
  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > buf.length) {
      throw new BadRequestException('Arquivo Excel corrompido ou truncado.');
    }
    if (
      buf[cursor] !== 0x50 ||
      buf[cursor + 1] !== 0x4b ||
      buf[cursor + 2] !== 0x01 ||
      buf[cursor + 3] !== 0x02
    ) {
      throw new BadRequestException('Arquivo Excel com estrutura ZIP inválida.');
    }

    const method = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localOffset = buf.readUInt32LE(cursor + 42);
    const name = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');

    if (name.includes('..') || name.startsWith('/')) {
      throw new BadRequestException('Arquivo Excel rejeitado por caminho interno inválido.');
    }

    if (name.endsWith('.xml') || name.endsWith('.rels')) {
      if (uncompressedSize > MAX_UNCOMPRESSED_ENTRY_BYTES) {
        throw new BadRequestException(
          'Uma das abas da planilha excede o tamanho máximo suportado. Remova formatações pesadas ou divida o arquivo.',
        );
      }
      if (localOffset + 30 > buf.length) {
        throw new BadRequestException('Arquivo Excel truncado.');
      }
      const lNameLen = buf.readUInt16LE(localOffset + 26);
      const lExtraLen = buf.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + lNameLen + lExtraLen;
      if (dataStart + compressedSize > buf.length) {
        throw new BadRequestException('Arquivo Excel truncado.');
      }
      const slice = buf.subarray(dataStart, dataStart + compressedSize);

      let inflatedBuf: Buffer;
      try {
        inflatedBuf =
          method === 8
            ? zlib.inflateRawSync(slice, { maxOutputLength: MAX_UNCOMPRESSED_ENTRY_BYTES })
            : method === 0
              ? slice
              : Buffer.alloc(0);
      } catch {
        throw new BadRequestException(
          'Não foi possível ler o conteúdo do arquivo Excel (.xlsx). Salve uma nova cópia e tente novamente.',
        );
      }

      totalUncompressed += inflatedBuf.length;
      if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) {
        throw new BadRequestException(
          'O arquivo Excel é grande demais quando descompactado. Envie uma planilha mais enxuta.',
        );
      }

      if (inflatedBuf.length > 0) {
        const rawXml = inflatedBuf.toString('utf8');
        assertSafeXml(rawXml);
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
  return index - 1;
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

function resolveSheetTargets(
  workbookXml: string,
  relsXml: string,
): { sheetOrder: string[]; pathBySheetName: Map<string, string> } {
  const targetByRelId = new Map<string, string>();
  const relRegex = /<(?:\w+:)?Relationship\b([^>]*)\/?>/g;
  let relMatch: RegExpExecArray | null;
  while ((relMatch = relRegex.exec(relsXml)) !== null) {
    const attrs = relMatch[1] ?? '';
    const idMatch = /\bId="([^"]+)"/.exec(attrs);
    const targetMatch = /\bTarget="([^"]+)"/.exec(attrs);
    if (idMatch && targetMatch) {
      const target = targetMatch[1]!.replace(/^\/+/, '');
      targetByRelId.set(idMatch[1]!, target.startsWith('xl/') ? target : `xl/${target}`);
    }
  }

  const sheetOrder: string[] = [];
  const pathBySheetName = new Map<string, string>();
  const sheetRegex = /<(?:\w+:)?sheet\b([^>]*)\/?>/g;
  let sheetMatch: RegExpExecArray | null;
  while ((sheetMatch = sheetRegex.exec(workbookXml)) !== null) {
    const attrs = sheetMatch[1] ?? '';
    const nameMatch = /\bname="([^"]+)"/.exec(attrs);
    const rIdMatch = /\b(?:r:)?id="([^"]+)"/.exec(attrs);
    if (nameMatch && rIdMatch) {
      const sheetName = decodeXmlEntities(nameMatch[1]!);
      const target = targetByRelId.get(rIdMatch[1]!);
      if (target) {
        sheetOrder.push(sheetName);
        pathBySheetName.set(sheetName, target);
      }
    }
  }
  return { sheetOrder, pathBySheetName };
}

function parseWorksheetRows(
  sheetName: string,
  sheetXml: string,
  sharedStrings: string[],
  options?: { maxRows?: number; maxColumns?: number },
): ParsedXlsxSheet {
  const maxRows = options?.maxRows ?? MENU_IMPORT_MAX_ROWS;
  const maxColumns = options?.maxColumns ?? MENU_IMPORT_MAX_COLUMNS;

  const rawRows: Array<{ rowNumber: number; cells: Map<number, string> }> = [];
  let maxColIndex = -1;
  let formulaWithoutValueCount = 0;

  const rowRegex = /<(?:\w+:)?row\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?row>/g;
  let rowMatch: RegExpExecArray | null;
  let fallbackRowNum = 0;

  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    fallbackRowNum += 1;
    const rowAttrs = rowMatch[1] ?? '';
    const rowBody = rowMatch[2] ?? '';
    const rMatch = /\br="(\d+)"/.exec(rowAttrs);
    const rowNumber = rMatch ? Number(rMatch[1]) : fallbackRowNum;

    const cells = new Map<number, string>();
    const cellRegex = /<(?:\w+:)?c\b([^>]*)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
    let cellMatch: RegExpExecArray | null;
    let sequentialCol = 0;

    while ((cellMatch = cellRegex.exec(rowBody)) !== null) {
      const attrs = cellMatch[1] ?? '';
      const body = cellMatch[2] ?? '';
      const refMatch = /\br="([A-Za-z]+\d+)"/.exec(attrs);
      const colIndex = refMatch ? colRefToIndex(refMatch[1]!) : sequentialCol;
      sequentialCol = colIndex + 1;

      if (colIndex < 0 || colIndex >= maxColumns) {
        if (colIndex >= maxColumns) {
          throw new BadRequestException(
            `A aba "${sheetName}" possui mais de ${maxColumns} colunas. Use uma planilha simplificada.`,
          );
        }
        continue;
      }

      const typeMatch = /\bt="([^"]+)"/.exec(attrs);
      const cellType = typeMatch ? typeMatch[1]! : '';
      const hasFormula = /<(?:\w+:)?f\b/.test(body);
      const vMatch = /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(body);

      let value = '';
      if (cellType === 's' && vMatch) {
        const idx = Number(vMatch[1]);
        value = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length
          ? sharedStrings[idx]!
          : '';
      } else if (cellType === 'inlineStr') {
        const tRegex = /<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g;
        let tMatch: RegExpExecArray | null;
        while ((tMatch = tRegex.exec(body)) !== null) {
          value += decodeXmlEntities(tMatch[1] ?? '');
        }
      } else if (cellType === 'b' && vMatch) {
        value = vMatch[1] === '1' ? 'Sim' : 'Não';
      } else if (cellType === 'e') {
        value = '';
      } else if (vMatch) {
        value = decodeXmlEntities(vMatch[1] ?? '');
      } else if (hasFormula) {
        formulaWithoutValueCount += 1;
        value = '';
      }

      const trimmed = value.trim();
      if (trimmed.length > 0) {
        cells.set(colIndex, trimmed);
        if (colIndex > maxColIndex) maxColIndex = colIndex;
      }
    }

    if (cells.size > 0) {
      rawRows.push({ rowNumber, cells });
    }
  }

  if (rawRows.length === 0 || maxColIndex < 0) {
    return { name: sheetName, headers: [], rows: [], formulaWithoutValueCount };
  }

  const colCount = maxColIndex + 1;
  const headerEntry = rawRows[0]!;
  const seenHeaders = new Map<string, number>();
  const headers: string[] = [];
  for (let c = 0; c < colCount; c += 1) {
    const raw = headerEntry.cells.get(c)?.trim() || `Coluna ${c + 1}`;
    const norm = normalizeMenuImportText(raw);
    const count = (seenHeaders.get(norm) ?? 0) + 1;
    seenHeaders.set(norm, count);
    headers.push(count === 1 ? raw : `${raw} (${count})`);
  }

  const dataRows: Array<{ rowNumber: number; values: string[] }> = [];
  for (let i = 1; i < rawRows.length; i += 1) {
    const entry = rawRows[i]!;
    const values: string[] = [];
    let nonEmpty = false;
    for (let c = 0; c < colCount; c += 1) {
      const val = entry.cells.get(c) ?? '';
      if (val) nonEmpty = true;
      values.push(val);
    }
    if (!nonEmpty) continue;
    dataRows.push({ rowNumber: entry.rowNumber, values });
    if (dataRows.length > maxRows) {
      throw new BadRequestException(
        `A aba "${sheetName}" ultrapassa o limite de ${maxRows} linhas por importação. Divida em planilhas menores.`,
      );
    }
  }

  return { name: sheetName, headers, rows: dataRows, formulaWithoutValueCount };
}

function isAuxiliarySheetName(name: string): boolean {
  const norm = normalizeMenuImportText(name);
  return (
    norm === 'instrucoes' ||
    norm === 'ajuda' ||
    norm === 'leia-me' ||
    norm === 'readme' ||
    norm === 'complementos' ||
    norm === 'adicionais'
  );
}

function isComplementsSheetName(name: string): boolean {
  const norm = normalizeMenuImportText(name);
  return norm === 'complementos' || norm === 'adicionais' || norm === 'opcionais';
}

export function parseMenuXlsxWorkbook(
  buf: Buffer,
  requestedSheetName?: string | null,
): ParsedXlsxWorkbook {
  const entries = readZipXmlEntries(buf);
  const workbookXml = entries.get('xl/workbook.xml');
  const relsXml = entries.get('xl/_rels/workbook.xml.rels');
  if (!workbookXml || !relsXml) {
    throw new BadRequestException(
      'Arquivo Excel (.xlsx) inválido: estrutura de abas ausente.',
    );
  }

  const { sheetOrder, pathBySheetName } = resolveSheetTargets(workbookXml, relsXml);
  if (sheetOrder.length === 0) {
    throw new BadRequestException('A planilha Excel não possui nenhuma aba legível.');
  }

  const sharedStrings = parseSharedStrings(entries.get('xl/sharedStrings.xml'));

  // Seleciona a aba solicitada ou a primeira aba principal não vazia
  let selectedSheetName: string | undefined;
  if (requestedSheetName && requestedSheetName.trim()) {
    const trimmed = requestedSheetName.trim();
    if (!pathBySheetName.has(trimmed)) {
      throw new BadRequestException(`A aba "${trimmed}" não foi encontrada na planilha.`);
    }
    selectedSheetName = trimmed;
  } else {
    selectedSheetName =
      sheetOrder.find((s) => !isAuxiliarySheetName(s)) ?? sheetOrder[0]!;
  }

  const targetPath = pathBySheetName.get(selectedSheetName)!;
  const sheetXml = entries.get(targetPath);
  if (!sheetXml) {
    throw new BadRequestException(`Não foi possível ler a aba "${selectedSheetName}".`);
  }

  const sheet = parseWorksheetRows(selectedSheetName, sheetXml, sharedStrings);
  if (sheet.headers.length === 0 || sheet.rows.length === 0) {
    throw new BadRequestException(
      `A aba "${selectedSheetName}" está vazia ou não possui produtos para importar.`,
    );
  }

  // Detecta automaticamente aba opcional "Complementos" quando diferente da aba selecionada
  let complementsSheet: ParsedXlsxSheet | null = null;
  const compName = sheetOrder.find(
    (s) => s !== selectedSheetName && isComplementsSheetName(s),
  );
  if (compName) {
    const compPath = pathBySheetName.get(compName);
    const compXml = compPath ? entries.get(compPath) : undefined;
    if (compXml) {
      const parsedComp = parseWorksheetRows(compName, compXml, sharedStrings, {
        maxRows: MENU_IMPORT_MAX_ROWS,
      });
      if (parsedComp.headers.length > 0 && parsedComp.rows.length > 0) {
        complementsSheet = parsedComp;
      }
    }
  }

  return {
    sheets: sheetOrder,
    selectedSheet: selectedSheetName,
    sheet,
    complementsSheet,
  };
}

// --- Gerador XLSX mínimo (Node.js puro, sem dependências externas) ---

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(files: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const rawBuf = Buffer.from(file.content, 'utf8');
    const compressedBuf = zlib.deflateRawSync(rawBuf);
    const checksum = crc32(rawBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0, 6); // flags
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0, 12); // mod date
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressedBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressedBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressedBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressedBuf.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

function indexToColLetters(index: number): string {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function buildWorksheetXml(rows: string[][]): string {
  const rowXml = rows
    .map((cells, rIdx) => {
      const rowNum = rIdx + 1;
      const cellsXml = cells
        .map((val, cIdx) => {
          const ref = `${indexToColLetters(cIdx)}${rowNum}`;
          return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(val)}</t></is></c>`;
        })
        .join('');
      return `<row r="${rowNum}">${cellsXml}</row>`;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${rowXml}</sheetData>
</worksheet>`;
}

/**
 * Gera uma planilha modelo .xlsx pronta para Excel e Google Sheets com 3 abas:
 * - Cardapio (produtos simples e variações de tamanho/preço)
 * - Complementos (grupos de complementos, regras e opções)
 * - Instrucoes (orientações rápidas para o lojista)
 */
export function generateMenuImportXlsxTemplate(): Buffer {
  const cardapioRows: string[][] = [
    ['Categoria', 'Produto', 'Tamanho', 'Descricao', 'Preco', 'Disponivel', 'Codigo'],
    [
      'Lanches',
      'X-Burger Clássico',
      '',
      'Pão brioche, hambúrguer 150g, queijo cheddar e maionese da casa',
      '28,90',
      'Sim',
      'LAN-001',
    ],
    ['Açaí', 'Açaí no Copo', '300ml', 'Açaí cremoso batido na hora', '16,00', 'Sim', 'ACA-300'],
    ['Açaí', 'Açaí no Copo', '500ml', 'Açaí cremoso batido na hora', '22,00', 'Sim', 'ACA-500'],
    ['Bebidas', 'Refrigerante Lata 350ml', '', 'Servido bem gelado', '7,00', 'Sim', 'BEB-001'],
    [
      'Sobremesas',
      'Brownie de Chocolate',
      '',
      'Fatia artesanal de brownie meio amargo',
      '14,90',
      'Não',
      'SOB-001',
    ],
  ];

  const complementosRows: string[][] = [
    ['Grupo', 'Obrigatorio', 'Minimo', 'Maximo', 'Gratis', 'Opcao', 'Preco adicional', 'Produtos'],
    ['Adicionais', 'Não', '0', '3', '0', 'Bacon crocante', '4,50', 'X-Burger Clássico'],
    ['Adicionais', 'Não', '0', '3', '0', 'Queijo cheddar extra', '3,50', 'X-Burger Clássico'],
    ['Coberturas', 'Não', '0', '2', '1', 'Leite condensado', '2,00', 'Açaí no Copo'],
    ['Coberturas', 'Não', '0', '2', '1', 'Granola crocante', '2,00', 'Açaí no Copo'],
  ];

  const instrucoesRows: string[][] = [
    ['Guia rápido — Planilha de Cardápio PedeHub'],
    ['1. Preencha seus produtos na aba "Cardapio".'],
    ['2. Para produtos com vários tamanhos (ex.: 300ml e 500ml), repita Categoria e Produto mudando a coluna "Tamanho" e o "Preco".'],
    ['3. Se quiser importar grupos de complementos, preencha a aba "Complementos" (opcional).'],
    ['4. Combos, pizzas fracionadas e fotos podem ser ajustados depois no catálogo.'],
    ['5. Ao enviar, você poderá conferir e corrigir tudo antes de salvar. Nada é publicado automaticamente.'],
  ];

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Cardapio" sheetId="1" r:id="rId1"/>
    <sheet name="Complementos" sheetId="2" r:id="rId2"/>
    <sheet name="Instrucoes" sheetId="3" r:id="rId3"/>
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
</Relationships>`;

  return buildZipBuffer([
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: rootRelsXml },
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml },
    { name: 'xl/worksheets/sheet1.xml', content: buildWorksheetXml(cardapioRows) },
    { name: 'xl/worksheets/sheet2.xml', content: buildWorksheetXml(complementosRows) },
    { name: 'xl/worksheets/sheet3.xml', content: buildWorksheetXml(instrucoesRows) },
  ]);
}

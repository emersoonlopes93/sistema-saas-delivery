import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import * as zlib from 'node:zlib';

export const MAX_STATEMENT_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_STATEMENT_CSV_ROWS = 10_000;
export const MAX_XLSX_ZIP_ENTRIES = 100;
export const MAX_XLSX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024; // 20 MB
export const MAX_XLSX_COMPRESSION_RATIO = 50;
export const MAX_XLSX_WORKSHEETS = 20;

const BLOCKED_EXTENSIONS = new Set([
  '.exe',
  '.bat',
  '.cmd',
  '.sh',
  '.ps1',
  '.msi',
  '.dll',
  '.com',
  '.scr',
  '.vbs',
  '.js',
  '.jar',
  '.xlsm',
  '.xlsb',
  '.xltm',
  '.docm',
]);

export interface ValidatedStatementFile {
  format: 'csv' | 'xlsx';
  originalNameSanitized: string;
  sizeBytes: number;
  sha256: string;
  csvRowCount?: number;
  xlsxSheetCount?: number;
}

function getExtensionLower(filename: string): string {
  const clean = filename.trim().toLowerCase();
  const idx = clean.lastIndexOf('.');
  return idx >= 0 ? clean.slice(idx) : '';
}

function hasDangerousExecutableSignature(buf: Buffer): boolean {
  if (buf.length < 2) return false;
  // MZ (DOS/PE .exe/.dll), #! (script), ELF (\x7fELF), Mach-O
  if (buf[0] === 0x4d && buf[1] === 0x5a) return true;
  if (buf[0] === 0x23 && buf[1] === 0x21) return true;
  if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) {
    return true;
  }
  if (
    buf.length >= 4 &&
    ((buf[0] === 0xfe && buf[1] === 0xed && buf[2] === 0xfa && (buf[3] === 0xce || buf[3] === 0xcf)) ||
      (buf[0] === 0xcf && buf[1] === 0xfa && buf[2] === 0xed && buf[3] === 0xfe))
  ) {
    return true;
  }
  return false;
}

/**
 * Neutraliza possível CSV formula injection (=, +, -, @, \t, \r) ao exibir/ecoar células.
 */
export function sanitizeCsvCell(value: string): string {
  const str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

function validateCsvBuffer(buf: Buffer): { rowCount: number } {
  if (buf.includes(0x00)) {
    throw new BadRequestException('Arquivo CSV inválido: contém bytes binários ou encoding incompatível (ex.: UTF-16).');
  }
  // Rejeita BOM UTF-16 (FF FE / FE FF)
  if ((buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff)) {
    throw new BadRequestException('Arquivo CSV deve estar codificado em UTF-8 (UTF-16 não suportado).');
  }

  let slice = buf;
  // Remove UTF-8 BOM opcional
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    slice = buf.subarray(3);
  }

  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(slice);
  } catch {
    throw new BadRequestException('Arquivo CSV com codificação incompatível; utilize UTF-8 válido.');
  }

  const lines = decoded.split(/\r\n|\n|\r/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) {
    throw new BadRequestException('Arquivo CSV vazio.');
  }
  if (lines.length > MAX_STATEMENT_CSV_ROWS) {
    throw new BadRequestException(
      `Arquivo CSV excede o limite máximo de ${MAX_STATEMENT_CSV_ROWS} linhas.`,
    );
  }
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (line.length > 32_768) {
      throw new BadRequestException(`Linha ${i + 1} do CSV excede o tamanho máximo seguro.`);
    }
    if (line.split(/[;,]/).length > 100) {
      throw new BadRequestException(`Linha ${i + 1} do CSV excede o limite máximo de 100 colunas.`);
    }
  }
  return { rowCount: lines.length };
}

function validateXlsxBuffer(buf: Buffer): { sheetCount: number } {
  // Assinatura ZIP PK\x03\x04
  if (buf.length < 22 || buf[0] !== 0x50 || buf[1] !== 0x4b || buf[2] !== 0x03 || buf[3] !== 0x04) {
    throw new BadRequestException('Arquivo XLSX inválido ou corrompido (assinatura ZIP ausente).');
  }

  // Localiza End of Central Directory (0x06054b50) nos últimos 65KB
  const minOffset = Math.max(0, buf.length - 65_557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new BadRequestException('Arquivo XLSX malformado (diretório ZIP não encontrado).');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (totalEntries === 0 || totalEntries > MAX_XLSX_ZIP_ENTRIES) {
    throw new BadRequestException(
      `Arquivo XLSX inválido ou excede limite de ${MAX_XLSX_ZIP_ENTRIES} entradas internas.`,
    );
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new BadRequestException('Arquivo XLSX malformado (índice ZIP inconsistente).');
  }

  let cursor = cdOffset;
  let totalUncompressed = 0;
  let hasContentTypes = false;
  let hasWorkbook = false;
  let sheetCount = 0;

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (cursor + 46 > cdOffset + cdSize) {
      throw new BadRequestException('Arquivo XLSX malformado (cabeçalho ZIP truncado).');
    }
    if (buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new BadRequestException('Arquivo XLSX malformado (assinatura de entrada ZIP inválida).');
    }

    const flags = buf.readUInt16LE(cursor + 8);
    if ((flags & 0x0001) !== 0) {
      throw new BadRequestException('Arquivos XLSX criptografados ou protegidos por senha não são aceitos.');
    }

    const method = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    if (cursor + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) {
      throw new BadRequestException('Arquivo XLSX malformado (metadados ZIP inválidos).');
    }

    const entryName = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    const lowerName = entryName.toLowerCase();

    if (entryName.includes('..') || entryName.startsWith('/') || entryName.startsWith('\\')) {
      throw new BadRequestException('Arquivo XLSX rejeitado por caminho interno inválido.');
    }
    if (
      lowerName.includes('vbaproject.bin') ||
      lowerName.endsWith('.bin') ||
      lowerName.includes('xl/activex/') ||
      lowerName.includes('xl/embeddings/') ||
      lowerName.includes('xl/externallinks/')
    ) {
      throw new BadRequestException('Arquivos com macros, objetos embutidos ou links externos não são permitidos.');
    }

    // Proteção contra ZIP bombs
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_XLSX_UNCOMPRESSED_BYTES) {
      throw new BadRequestException('Arquivo XLSX rejeitado: tamanho descompactado excede limite seguro.');
    }
    if (compressedSize > 0 && uncompressedSize / compressedSize > MAX_XLSX_COMPRESSION_RATIO) {
      throw new BadRequestException('Arquivo XLSX rejeitado por taxa de compressão suspeita (proteção ZIP bomb).');
    }

    // Verifica integridade básica de descompressão nas entradas XML principais
    if (lowerName === '[content_types].xml') hasContentTypes = true;
    if (lowerName === 'xl/workbook.xml') hasWorkbook = true;
    if (/^xl\/worksheets\/sheet\d+\.xml$/.test(lowerName)) {
      sheetCount += 1;
      if (sheetCount > MAX_XLSX_WORKSHEETS) {
        throw new BadRequestException(`Arquivo XLSX excede o limite de ${MAX_XLSX_WORKSHEETS} abas.`);
      }
    }

    if (
      (lowerName === '[content_types].xml' || lowerName === 'xl/workbook.xml') &&
      localHeaderOffset + 30 <= buf.length
    ) {
      if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
        throw new BadRequestException('Arquivo XLSX corrompido (cabeçalho local inválido).');
      }
      const lNameLen = buf.readUInt16LE(localHeaderOffset + 26);
      const lExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
      if (dataStart + compressedSize > buf.length) {
        throw new BadRequestException('Arquivo XLSX truncado.');
      }
      if (method === 8) {
        try {
          const inflated = zlib.inflateRawSync(buf.subarray(dataStart, dataStart + compressedSize), {
            maxOutputLength: 2 * 1024 * 1024,
          });
          if (!inflated.toString('utf8').includes('<')) {
            throw new Error('not_xml');
          }
        } catch {
          throw new BadRequestException('Arquivo XLSX corrompido ou ilegível.');
        }
      }
    }

    cursor += 46 + nameLen + extraLen + commentLen;
  }

  if (!hasContentTypes || !hasWorkbook || sheetCount === 0) {
    throw new BadRequestException('Arquivo XLSX inválido: estrutura de planilha OpenXML ausente.');
  }

  return { sheetCount };
}

export function validateStatementUploadFile(file?: {
  buffer?: Buffer;
  originalname?: string;
  mimetype?: string;
  size?: number;
}): ValidatedStatementFile {
  if (!file || !file.buffer || !Buffer.isBuffer(file.buffer)) {
    throw new BadRequestException('Nenhum arquivo enviado.');
  }
  const sizeBytes = file.buffer.length;
  if (sizeBytes === 0) {
    throw new BadRequestException('O arquivo enviado está vazio.');
  }
  if (sizeBytes > MAX_STATEMENT_FILE_BYTES) {
    throw new BadRequestException(
      `Arquivo excede o limite máximo permitido de ${Math.round(MAX_STATEMENT_FILE_BYTES / (1024 * 1024))} MB.`,
    );
  }

  const originalName = String(file.originalname || 'extrato').trim();
  const ext = getExtensionLower(originalName);
  if (BLOCKED_EXTENSIONS.has(ext)) {
    throw new BadRequestException(`Extensão de arquivo não permitida por segurança (${ext}).`);
  }
  if (hasDangerousExecutableSignature(file.buffer)) {
    throw new BadRequestException('Conteúdo executável ou binário incompatível rejeitado.');
  }

  if (ext !== '.csv' && ext !== '.xlsx') {
    throw new BadRequestException('Formato não suportado. Envie um arquivo .xlsx ou .csv.');
  }

  const sha256 = createHash('sha256').update(file.buffer).digest('hex');
  const originalNameSanitized = originalName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);

  if (ext === '.csv') {
    const { rowCount } = validateCsvBuffer(file.buffer);
    return {
      format: 'csv',
      originalNameSanitized,
      sizeBytes,
      sha256,
      csvRowCount: rowCount,
    };
  }

  const { sheetCount } = validateXlsxBuffer(file.buffer);
  return {
    format: 'xlsx',
    originalNameSanitized,
    sizeBytes,
    sha256,
    xlsxSheetCount: sheetCount,
  };
}

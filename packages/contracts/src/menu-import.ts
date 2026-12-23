import { z } from 'zod';

export const MENU_IMPORT_MAX_FILE_BYTES = 2 * 1024 * 1024; // 2 MB
export const MENU_IMPORT_MAX_ROWS = 500;
export const MENU_IMPORT_MAX_COLUMNS = 40;

export const MENU_IMPORT_SOURCE_TYPES = [
  'csv',
  'ifood_file',
  'nine9food_file',
  'photo_ocr',
  'pdf_ocr',
  'website',
] as const;

export type MenuImportSourceType = (typeof MENU_IMPORT_SOURCE_TYPES)[number];

export const MENU_IMPORT_ACTIVE_SOURCES = ['csv'] as const;
export type MenuImportActiveSourceType = (typeof MENU_IMPORT_ACTIVE_SOURCES)[number];

export const menuImportDuplicatePolicySchema = z.enum(['skip', 'create_copy']);
export type MenuImportDuplicatePolicy = z.infer<typeof menuImportDuplicatePolicySchema>;

export const menuImportPublishModeSchema = z.enum(['draft', 'publish_available']);
export type MenuImportPublishMode = z.infer<typeof menuImportPublishModeSchema>;

export const menuImportColumnMappingSchema = z
  .object({
    category: z.string().trim().max(120).nullable().optional(),
    name: z.string().trim().max(120).nullable().optional(),
    price: z.string().trim().max(120).nullable().optional(),
    description: z.string().trim().max(120).nullable().optional(),
    available: z.string().trim().max(120).nullable().optional(),
    internalCode: z.string().trim().max(120).nullable().optional(),
  })
  .strict();

export type MenuImportColumnMapping = z.infer<typeof menuImportColumnMappingSchema>;

export const menuImportCommitItemSchema = z
  .object({
    rowNumber: z.number().int().min(2).max(MENU_IMPORT_MAX_ROWS + 100),
    category: z.string().trim().min(2, 'Informe a categoria (mínimo 2 caracteres).').max(120, 'Categoria muito longa (máximo 120 caracteres).'),
    name: z.string().trim().min(2, 'Informe o nome do produto (mínimo 2 caracteres).').max(120, 'Nome do produto muito longo (máximo 120 caracteres).'),
    priceCents: z
      .number()
      .int('Preço inválido.')
      .min(0, 'O preço não pode ser negativo.')
      .max(100_000_000, 'O preço informado é alto demais.'),
    description: z.string().trim().max(4000, 'Descrição muito longa (máximo 4.000 caracteres).').nullable().optional(),
    available: z.boolean().default(true),
    internalCode: z.string().trim().max(100, 'Código muito longo (máximo 100 caracteres).').nullable().optional(),
    duplicateResolution: menuImportDuplicatePolicySchema.optional(),
  })
  .strict();

export type MenuImportCommitItem = z.infer<typeof menuImportCommitItemSchema>;

export const menuImportCommitRequestSchema = z
  .object({
    idempotencyKey: z
      .string()
      .trim()
      .min(8, 'Chave de confirmação inválida.')
      .max(128, 'Chave de confirmação inválida.')
      .regex(/^[A-Za-z0-9._:-]+$/, 'Chave de confirmação inválida.'),
    sourceType: z.enum(MENU_IMPORT_ACTIVE_SOURCES).default('csv'),
    fileName: z.string().trim().min(1).max(255),
    fileHash: z
      .string()
      .trim()
      .min(16)
      .max(128)
      .regex(/^[a-fA-F0-9]+$/),
    duplicatePolicy: menuImportDuplicatePolicySchema.default('skip'),
    publishMode: menuImportPublishModeSchema.default('draft'),
    items: z
      .array(menuImportCommitItemSchema)
      .min(1, 'Selecione pelo menos um produto válido para importar.')
      .max(MENU_IMPORT_MAX_ROWS, `O limite por importação é de ${MENU_IMPORT_MAX_ROWS} produtos.`),
  })
  .strict();

export type MenuImportCommitRequest = z.infer<typeof menuImportCommitRequestSchema>;

export type MenuImportRowStatus = 'ready' | 'duplicate' | 'error';

export interface MenuImportRowIssue {
  field: 'category' | 'name' | 'price' | 'description' | 'available' | 'internalCode' | 'row';
  message: string;
}

export interface MenuImportDuplicateInfo {
  reason: 'existing_name_in_category' | 'existing_code' | 'duplicate_in_file_name' | 'duplicate_in_file_code';
  message: string;
  existingProductId?: string;
  existingProductName?: string;
  firstRowNumber?: number;
}

export interface MenuImportPreviewRow {
  rowNumber: number;
  category: string;
  name: string;
  priceRaw: string;
  priceCents: number | null;
  description: string | null;
  availableRaw: string;
  available: boolean;
  internalCode: string | null;
  status: MenuImportRowStatus;
  errors: MenuImportRowIssue[];
  warnings: string[];
  duplicate: MenuImportDuplicateInfo | null;
  willCreateCategory: boolean;
}

export interface MenuImportPreviewResponse {
  sourceType: MenuImportActiveSourceType;
  fileName: string;
  fileHash: string;
  delimiter: ';' | ',';
  headers: string[];
  sampleValues: Record<string, string[]>;
  mapping: {
    category: string | null;
    name: string | null;
    price: string | null;
    description: string | null;
    available: string | null;
    internalCode: string | null;
  };
  unmappedHeaders: string[];
  unsupportedColumnsNotice: string[];
  limitationsNotice: string[];
  summary: {
    totalRows: number;
    readyRows: number;
    duplicateRows: number;
    errorRows: number;
    newCategoriesCount: number;
    newCategories: string[];
  };
  rows: MenuImportPreviewRow[];
}

export interface MenuImportCommitRowResult {
  rowNumber: number;
  name: string;
  category: string;
  outcome: 'created_draft' | 'created_published' | 'skipped_duplicate' | 'failed';
  productId?: string;
  message: string;
}

export interface MenuImportCommitResponse {
  importId: string;
  status: 'completed' | 'partial' | 'failed';
  idempotentReplay: boolean;
  duplicatePolicy: MenuImportDuplicatePolicy;
  publishMode: MenuImportPublishMode;
  summary: {
    totalSubmitted: number;
    createdCategoriesCount: number;
    createdProductsCount: number;
    publishedProductsCount: number;
    skippedRowsCount: number;
    failedRowsCount: number;
  };
  rows: MenuImportCommitRowResult[];
}

export interface MenuImportHistoryItem {
  id: string;
  sourceType: MenuImportSourceType;
  fileName: string;
  status: 'processing' | 'completed' | 'partial' | 'failed';
  duplicatePolicy: MenuImportDuplicatePolicy;
  publishMode: MenuImportPublishMode;
  totalRows: number;
  createdCategoriesCount: number;
  createdProductsCount: number;
  publishedProductsCount: number;
  skippedRowsCount: number;
  failedRowsCount: number;
  createdAt: string;
}

const FORMULA_TRIGGER_PATTERN = /^[\s\u0000-\u001F]*[=+\-@\t\r]/;

/**
 * Escapa uma célula CSV seguindo RFC 4180 e protegendo contra CSV Formula Injection
 * (Excel / Google Sheets / LibreOffice Calc).
 */
export function escapeCsvCell(value: unknown, delimiter: ';' | ',' = ';'): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = FORMULA_TRIGGER_PATTERN.test(raw) ? `'${raw}` : raw;
  if (
    safe.includes(delimiter) ||
    safe.includes('"') ||
    safe.includes('\n') ||
    safe.includes('\r')
  ) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Normaliza texto para comparação de cabeçalhos, categorias e duplicados
 * (sem acentos, minúsculo, espaços colapsados).
 */
export function normalizeMenuImportText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function slugifyMenuImportCategory(name: string): string {
  const base = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100);
  return base || 'categoria';
}

/**
 * Detecta o delimitador provável (';' ou ',') analisando a primeira linha fora de aspas.
 */
export function detectCsvDelimiter(content: string): ';' | ',' {
  let inQuotes = false;
  let semicolons = 0;
  let commas = 0;
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (ch === '"') {
      if (inQuotes && content[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (!inQuotes && (ch === '\n' || ch === '\r')) {
      break;
    }
    if (!inQuotes) {
      if (ch === ';') semicolons++;
      else if (ch === ',') commas++;
    }
  }
  return semicolons >= commas ? ';' : ',';
}

export interface ParsedCsvDocument {
  delimiter: ';' | ',';
  headers: string[];
  rows: Array<{ rowNumber: number; values: string[] }>;
}

/**
 * Faz o parse de um CSV em UTF-8 seguindo RFC 4180, aceitando delimitador ';' ou ','.
 * Rejeita arquivos vazios, sem cabeçalho ou com aspas não fechadas.
 */
export function parseCsvContent(
  rawText: string,
  options?: { maxRows?: number; maxColumns?: number },
): ParsedCsvDocument {
  const maxRows = options?.maxRows ?? MENU_IMPORT_MAX_ROWS;
  const maxColumns = options?.maxColumns ?? MENU_IMPORT_MAX_COLUMNS;

  const withoutBom = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;
  if (!withoutBom.trim()) {
    throw new Error('O arquivo está vazio. Preencha pelo menos o cabeçalho e um produto.');
  }

  const delimiter = detectCsvDelimiter(withoutBom);
  const rawRows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < withoutBom.length; i++) {
    const ch = withoutBom[i];
    if (inQuotes) {
      if (ch === '"') {
        if (withoutBom[i + 1] === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      if (currentField.length === 0) {
        inQuotes = true;
      } else {
        currentField += ch;
      }
    } else if (ch === delimiter) {
      currentRow.push(currentField);
      currentField = '';
      if (currentRow.length > maxColumns) {
        throw new Error(`O arquivo possui mais de ${maxColumns} colunas. Use a planilha-modelo simplificada.`);
      }
    } else if (ch === '\r') {
      if (withoutBom[i + 1] === '\n') i++;
      currentRow.push(currentField);
      rawRows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else if (ch === '\n') {
      currentRow.push(currentField);
      rawRows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  if (inQuotes) {
    throw new Error('O arquivo CSV tem aspas abertas sem fechamento. Salve novamente como CSV UTF-8.');
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rawRows.push(currentRow);
  }

  if (rawRows.length === 0) {
    throw new Error('Não encontramos colunas no arquivo enviado.');
  }

  const headerRow = rawRows[0]!.map((h, idx) => {
    const trimmed = h.trim();
    return trimmed || `Coluna ${idx + 1}`;
  });

  // Garante unicidade dos nomes de cabeçalho preservando legibilidade
  const seenHeaders = new Map<string, number>();
  const headers = headerRow.map((header) => {
    const key = normalizeMenuImportText(header);
    const count = (seenHeaders.get(key) ?? 0) + 1;
    seenHeaders.set(key, count);
    return count === 1 ? header : `${header} (${count})`;
  });

  const dataRows: Array<{ rowNumber: number; values: string[] }> = [];
  for (let i = 1; i < rawRows.length; i++) {
    const cells = rawRows[i]!;
    const isBlank = cells.every((c) => c.trim() === '');
    if (isBlank) continue;
    dataRows.push({
      rowNumber: i + 1,
      values: headers.map((_, colIdx) => (cells[colIdx] ?? '').trim()),
    });
    if (dataRows.length > maxRows) {
      throw new Error(
        `O arquivo ultrapassa o limite de ${maxRows} produtos por importação. Divida em planilhas menores.`,
      );
    }
  }

  if (dataRows.length === 0) {
    throw new Error('O arquivo tem apenas o cabeçalho, sem nenhum produto para importar.');
  }

  return { delimiter, headers, rows: dataRows };
}

const HEADER_ALIASES: Record<keyof MenuImportColumnMapping, string[]> = {
  category: [
    'categoria',
    'category',
    'secao',
    'grupo',
    'grupo do cardapio',
    'departamento',
    'tipo',
  ],
  name: [
    'produto',
    'nome',
    'nome do produto',
    'item',
    'nome do item',
    'prato',
    'titulo',
    'name',
    'product',
    'product name',
  ],
  price: [
    'preco',
    'preco (r$)',
    'preco r$',
    'valor',
    'valor (r$)',
    'valor r$',
    'preco unitario',
    'preco de venda',
    'price',
  ],
  description: [
    'descricao',
    'detalhes',
    'ingredientes',
    'observacao',
    'observacoes',
    'description',
  ],
  available: [
    'disponivel',
    'disponibilidade',
    'ativo',
    'status',
    'em estoque',
    'venda ativa',
    'available',
    'active',
  ],
  internalCode: [
    'codigo',
    'codigo interno',
    'codigo / sku',
    'sku',
    'pdv',
    'codigo pdv',
    'referencia',
    'internal_code',
    'code',
  ],
};

/**
 * Sugere automaticamente o mapeamento das colunas do CSV para os campos do catálogo.
 */
export function suggestMenuImportColumnMapping(headers: string[]): {
  category: string | null;
  name: string | null;
  price: string | null;
  description: string | null;
  available: string | null;
  internalCode: string | null;
} {
  const result = {
    category: null as string | null,
    name: null as string | null,
    price: null as string | null,
    description: null as string | null,
    available: null as string | null,
    internalCode: null as string | null,
  };
  const used = new Set<string>();

  const normalizedHeaders = headers.map((h) => ({ raw: h, norm: normalizeMenuImportText(h) }));

  // 1. Match exato
  for (const field of Object.keys(HEADER_ALIASES) as Array<keyof MenuImportColumnMapping>) {
    const aliases = HEADER_ALIASES[field];
    const match = normalizedHeaders.find((h) => !used.has(h.raw) && aliases.includes(h.norm));
    if (match) {
      result[field] = match.raw;
      used.add(match.raw);
    }
  }

  // 2. Match parcial seguro (quando o nome da coluna contém o termo principal)
  for (const field of Object.keys(HEADER_ALIASES) as Array<keyof MenuImportColumnMapping>) {
    if (result[field]) continue;
    const aliases = HEADER_ALIASES[field];
    const match = normalizedHeaders.find(
      (h) => !used.has(h.raw) && aliases.some((alias) => alias.length >= 4 && h.norm.includes(alias)),
    );
    if (match) {
      result[field] = match.raw;
      used.add(match.raw);
    }
  }

  return result;
}

/**
 * Converte texto de preço em centavos inteiros.
 * Aceita formatos pt-BR e en-US: "29,90", "29.90", "R$ 29,90", "1.250,50", "1,250.50", "30".
 */
export function parseMenuImportPriceToCents(raw: string): number | null {
  const cleaned = raw
    .trim()
    .replace(/^r\$\s*/i, '')
    .replace(/\s+/g, '');
  if (!cleaned) return null;
  if (/^-/.test(cleaned)) return null;

  let normalized = cleaned;
  const hasComma = normalized.includes(',');
  const hasDot = normalized.includes('.');

  if (hasComma && hasDot) {
    const lastComma = normalized.lastIndexOf(',');
    const lastDot = normalized.lastIndexOf('.');
    if (lastComma > lastDot) {
      // Formato BR: 1.250,50
      normalized = normalized.replace(/\./g, '').replace(',', '.');
    } else {
      // Formato US: 1,250.50
      normalized = normalized.replace(/,/g, '');
    }
  } else if (hasComma) {
    const parts = normalized.split(',');
    if (parts.length !== 2 || parts[1]!.length === 0 || parts[1]!.length > 2) return null;
    normalized = `${parts[0]}.${parts[1]}`;
  } else if (hasDot) {
    const parts = normalized.split('.');
    if (parts.length !== 2 || parts[1]!.length === 0 || parts[1]!.length > 2) return null;
  }

  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  const [wholeStr, fracStr = ''] = normalized.split('.');
  const cents = Number(wholeStr) * 100 + Number(fracStr.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents < 0 || cents > 100_000_000) return null;
  return cents;
}

/**
 * Interpreta o campo de disponibilidade. Quando vazio, assume true (disponível).
 */
export function parseMenuImportAvailability(raw: string): { valid: boolean; value: boolean } {
  const norm = normalizeMenuImportText(raw);
  if (!norm) return { valid: true, value: true };
  if (['sim', 's', 'true', '1', 'ativo', 'ativa', 'disponivel', 'yes', 'y', 'habilitado'].includes(norm)) {
    return { valid: true, value: true };
  }
  if (['nao', 'n', 'false', '0', 'inativo', 'inativa', 'indisponivel', 'pausado', 'pausada', 'no', 'desabilitado'].includes(norm)) {
    return { valid: true, value: false };
  }
  return { valid: false, value: true };
}

/**
 * Gera a planilha-modelo CSV com BOM UTF-8, delimitador ';' (padrão Excel pt-BR)
 * e proteção contra execução de fórmulas.
 */
export function generateMenuImportCsvTemplate(): string {
  const headers = [
    'Categoria',
    'Produto',
    'Descricao',
    'Preco',
    'Disponivel',
    'Codigo',
  ];
  const sampleRows = [
    [
      'Lanches',
      'X-Burger Clássico',
      'Pão brioche, hambúrguer 150g, queijo cheddar e maionese da casa',
      '28,90',
      'Sim',
      'LAN-001',
    ],
    [
      'Lanches',
      'X-Salada Especial',
      'Hambúrguer 150g, queijo prato, alface americana, tomate e molho especial',
      '31,50',
      'Sim',
      'LAN-002',
    ],
    [
      'Bebidas',
      'Refrigerante Lata 350ml',
      'Servido bem gelado',
      '7,00',
      'Sim',
      'BEB-001',
    ],
    [
      'Sobremesas',
      'Brownie de Chocolate',
      'Fatia artesanal de brownie meio amargo (pausado até reposição)',
      '14,90',
      'Não',
      'SOB-001',
    ],
  ];

  const lines = [
    headers.map((h) => escapeCsvCell(h, ';')).join(';'),
    ...sampleRows.map((row) => row.map((cell) => escapeCsvCell(cell, ';')).join(';')),
  ];

  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export const MENU_IMPORT_LIMITATIONS_NOTICE = [
  'Esta primeira versão importa categorias e produtos simples (nome, descrição, preço único, disponibilidade nesta loja e código opcional).',
  'Variações múltiplas, grupos de complementos, combos, pizzas fracionadas e fotos podem ser adicionados depois diretamente no catálogo.',
  'Produtos já existentes na sua loja nunca são sobrescritos automaticamente.',
] as const;

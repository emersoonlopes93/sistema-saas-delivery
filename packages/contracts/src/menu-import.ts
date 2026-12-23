import { z } from 'zod';

export const MENU_IMPORT_MAX_FILE_BYTES = 2 * 1024 * 1024; // 2 MB (CSV)
export const MENU_IMPORT_MAX_XLSX_BYTES = 5 * 1024 * 1024; // 5 MB (XLSX)
export const MENU_IMPORT_MAX_MEDIA_BYTES = 10 * 1024 * 1024; // 10 MB (Foto / PDF)
export const MENU_IMPORT_MAX_MEDIA_PDF_PAGES = 10;
export const MENU_IMPORT_MAX_ROWS = 500;
export const MENU_IMPORT_MAX_COLUMNS = 40;
export const MENU_IMPORT_MAX_MODIFIER_GROUPS = 50;
export const MENU_IMPORT_MAX_MODIFIER_OPTIONS_PER_GROUP = 100;

export const MENU_IMPORT_SOURCE_TYPES = [
  'csv',
  'xlsx',
  'ifood_file',
  'nine9food_file',
  'photo_ocr',
  'pdf_ocr',
  'website',
] as const;

export type MenuImportSourceType = (typeof MENU_IMPORT_SOURCE_TYPES)[number];

export const MENU_IMPORT_ACTIVE_SOURCES = ['csv', 'xlsx', 'photo_ocr', 'pdf_ocr'] as const;
export type MenuImportActiveSourceType = (typeof MENU_IMPORT_ACTIVE_SOURCES)[number];

export const menuImportDuplicatePolicySchema = z.enum(['skip', 'create_copy']);
export type MenuImportDuplicatePolicy = z.infer<typeof menuImportDuplicatePolicySchema>;

export const menuImportPublishModeSchema = z.enum(['draft', 'publish_available']);
export type MenuImportPublishMode = z.infer<typeof menuImportPublishModeSchema>;

export const menuImportColumnMappingSchema = z
  .object({
    category: z.string().trim().max(120).nullable().optional(),
    name: z.string().trim().max(120).nullable().optional(),
    variantName: z.string().trim().max(120).nullable().optional(),
    price: z.string().trim().max(120).nullable().optional(),
    description: z.string().trim().max(120).nullable().optional(),
    available: z.string().trim().max(120).nullable().optional(),
    internalCode: z.string().trim().max(120).nullable().optional(),
  })
  .strict();

export type MenuImportColumnMapping = z.infer<typeof menuImportColumnMappingSchema>;

export const menuImportModifierOptionDraftSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'Informe o nome da opção de complemento (mínimo 2 caracteres).')
      .max(120, 'Nome da opção muito longo (máximo 120 caracteres).'),
    priceCents: z
      .number()
      .int('Preço adicional inválido.')
      .min(0, 'O preço adicional não pode ser negativo.')
      .max(100_000_000, 'O preço adicional é alto demais.'),
    description: z.string().trim().max(1000).nullable().optional(),
    maxQuantity: z.number().int().min(1).max(100).nullable().optional(),
    active: z.boolean().default(true),
  })
  .strict();

export type MenuImportModifierOptionDraft = z.infer<typeof menuImportModifierOptionDraftSchema>;

export const menuImportModifierGroupDraftSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'Informe o nome do grupo de complementos (mínimo 2 caracteres).')
      .max(120, 'Nome do grupo muito longo (máximo 120 caracteres).'),
    description: z.string().trim().max(1000).nullable().optional(),
    required: z.boolean().default(false),
    minQuantity: z.number().int().min(0).max(100).default(0),
    maxQuantity: z.number().int().min(1).max(100).default(1),
    freeQuantity: z.number().int().min(0).max(100).default(0),
    maxPerOption: z.number().int().min(1).max(100).default(1),
    linkedProductNames: z.array(z.string().trim().min(1).max(120)).max(200).default([]),
    options: z
      .array(menuImportModifierOptionDraftSchema)
      .min(1, 'Cada grupo de complementos precisa ter pelo menos uma opção.')
      .max(MENU_IMPORT_MAX_MODIFIER_OPTIONS_PER_GROUP),
  })
  .strict()
  .refine(
    (v) =>
      v.minQuantity <= v.maxQuantity &&
      v.freeQuantity <= v.maxQuantity &&
      v.maxPerOption <= v.maxQuantity,
    { message: 'Os limites mínimo, máximo e grátis do grupo de complementos são inconsistentes.' },
  );

export type MenuImportModifierGroupDraft = z.infer<typeof menuImportModifierGroupDraftSchema>;

export const menuImportCommitItemSchema = z
  .object({
    rowNumber: z.number().int().min(1).max(MENU_IMPORT_MAX_ROWS + 200),
    category: z
      .string()
      .trim()
      .min(2, 'Informe a categoria (mínimo 2 caracteres).')
      .max(120, 'Categoria muito longa (máximo 120 caracteres).'),
    name: z
      .string()
      .trim()
      .min(2, 'Informe o nome do produto (mínimo 2 caracteres).')
      .max(120, 'Nome do produto muito longo (máximo 120 caracteres).'),
    variantName: z
      .string()
      .trim()
      .min(1)
      .max(120, 'Nome da variação muito longo (máximo 120 caracteres).')
      .nullable()
      .optional(),
    priceCents: z
      .number()
      .int('Preço inválido.')
      .min(0, 'O preço não pode ser negativo.')
      .max(100_000_000, 'O preço informado é alto demais.'),
    description: z
      .string()
      .trim()
      .max(4000, 'Descrição muito longa (máximo 4.000 caracteres).')
      .nullable()
      .optional(),
    available: z.boolean().default(true),
    internalCode: z
      .string()
      .trim()
      .max(100, 'Código muito longo (máximo 100 caracteres).')
      .nullable()
      .optional(),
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
      .max(MENU_IMPORT_MAX_ROWS, `O limite por importação é de ${MENU_IMPORT_MAX_ROWS} linhas.`),
    modifierGroups: z
      .array(menuImportModifierGroupDraftSchema)
      .max(MENU_IMPORT_MAX_MODIFIER_GROUPS)
      .optional(),
  })
  .strict();

export type MenuImportCommitRequest = z.infer<typeof menuImportCommitRequestSchema>;

export type MenuImportRowStatus = 'ready' | 'duplicate' | 'error';

export type MenuImportUncertainField =
  | 'category'
  | 'name'
  | 'variantName'
  | 'price'
  | 'description';

export interface MenuImportRowIssue {
  field:
    | 'category'
    | 'name'
    | 'variantName'
    | 'price'
    | 'description'
    | 'available'
    | 'internalCode'
    | 'row';
  message: string;
}

export interface MenuImportDuplicateInfo {
  reason:
    | 'existing_name_in_category'
    | 'existing_code'
    | 'duplicate_in_file_name'
    | 'duplicate_in_file_code';
  message: string;
  existingProductId?: string;
  existingProductName?: string;
  firstRowNumber?: number;
}

export interface MenuImportPreviewRow {
  rowNumber: number;
  category: string;
  name: string;
  variantName?: string | null;
  priceRaw: string;
  priceCents: number | null;
  description: string | null;
  availableRaw: string;
  available: boolean;
  internalCode: string | null;
  status: MenuImportRowStatus;
  errors: MenuImportRowIssue[];
  warnings: string[];
  uncertainFields?: MenuImportUncertainField[];
  duplicate: MenuImportDuplicateInfo | null;
  willCreateCategory: boolean;
}

export interface MenuImportPreviewModifierGroup extends MenuImportModifierGroupDraft {
  id: string;
  willCreateGroup: boolean;
  warnings: string[];
}

export interface MenuImportPreviewResponse {
  sourceType: MenuImportActiveSourceType;
  fileName: string;
  fileHash: string;
  delimiter: ';' | ',';
  sheets?: string[];
  selectedSheet?: string;
  headers: string[];
  sampleValues: Record<string, string[]>;
  mapping: {
    category: string | null;
    name: string | null;
    variantName?: string | null;
    price: string | null;
    description: string | null;
    available: string | null;
    internalCode: string | null;
  };
  unmappedHeaders: string[];
  unsupportedColumnsNotice: string[];
  limitationsNotice: string[];
  modifierGroups?: MenuImportPreviewModifierGroup[];
  summary: {
    totalRows: number;
    readyRows: number;
    duplicateRows: number;
    errorRows: number;
    newCategoriesCount: number;
    newCategories: string[];
    uniqueProductsCount?: number;
    modifierGroupsCount?: number;
  };
  rows: MenuImportPreviewRow[];
}

export interface MenuImportCommitRowResult {
  rowNumber: number;
  name: string;
  variantName?: string | null;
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
    createdVariantsCount?: number;
    publishedProductsCount: number;
    createdModifierGroupsCount?: number;
    createdModifierOptionsCount?: number;
    linkedModifierGroupsCount?: number;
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

export interface MenuImportCapabilitiesResponse {
  formats: {
    csv: boolean;
    xlsx: boolean;
    photoPdf: boolean;
  };
  limits: {
    maxCsvBytes: number;
    maxXlsxBytes: number;
    maxMediaBytes: number;
    maxMediaPdfPages: number;
    maxRows: number;
    maxColumns: number;
  };
  mediaNotice: string;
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
        throw new Error(
          `O arquivo possui mais de ${maxColumns} colunas. Use a planilha-modelo simplificada.`,
        );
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
    throw new Error(
      'O arquivo CSV tem aspas abertas sem fechamento. Salve novamente como CSV UTF-8.',
    );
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
        `O arquivo ultrapassa o limite de ${maxRows} linhas por importação. Divida em planilhas menores.`,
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
  variantName: [
    'tamanho',
    'variacao',
    'tamanho / variacao',
    'tamanho/variacao',
    'opcao',
    'porcao',
    'volume',
    'size',
    'variant',
    'variation',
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
 * Sugere automaticamente o mapeamento das colunas da planilha para os campos do catálogo.
 */
export function suggestMenuImportColumnMapping(headers: string[]): {
  category: string | null;
  name: string | null;
  variantName: string | null;
  price: string | null;
  description: string | null;
  available: string | null;
  internalCode: string | null;
} {
  const result = {
    category: null as string | null,
    name: null as string | null,
    variantName: null as string | null,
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

  // 2. Match parcial seguro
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
      normalized = normalized.replace(/\./g, '').replace(',', '.');
    } else {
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
  if (
    ['sim', 's', 'true', '1', 'ativo', 'ativa', 'disponivel', 'yes', 'y', 'habilitado'].includes(
      norm,
    )
  ) {
    return { valid: true, value: true };
  }
  if (
    [
      'nao',
      'n',
      'false',
      '0',
      'inativo',
      'inativa',
      'indisponivel',
      'pausado',
      'pausada',
      'no',
      'desabilitado',
    ].includes(norm)
  ) {
    return { valid: true, value: false };
  }
  return { valid: false, value: true };
}

/**
 * Gera a planilha-modelo CSV com BOM UTF-8, delimitador ';' (padrão Excel pt-BR),
 * exemplos de produtos simples e com variações, e proteção contra fórmulas.
 */
export function generateMenuImportCsvTemplate(): string {
  const headers = [
    'Categoria',
    'Produto',
    'Tamanho',
    'Descricao',
    'Preco',
    'Disponivel',
    'Codigo',
  ];
  const sampleRows = [
    [
      'Lanches',
      'X-Burger Clássico',
      '',
      'Pão brioche, hambúrguer 150g, queijo cheddar e maionese da casa',
      '28,90',
      'Sim',
      'LAN-001',
    ],
    [
      'Açaí',
      'Açaí no Copo',
      '300ml',
      'Açaí cremoso batido na hora',
      '16,00',
      'Sim',
      'ACA-300',
    ],
    [
      'Açaí',
      'Açaí no Copo',
      '500ml',
      'Açaí cremoso batido na hora',
      '22,00',
      'Sim',
      'ACA-500',
    ],
    [
      'Bebidas',
      'Refrigerante Lata 350ml',
      '',
      'Servido bem gelado',
      '7,00',
      'Sim',
      'BEB-001',
    ],
    [
      'Sobremesas',
      'Brownie de Chocolate',
      '',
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
  'Importa categorias, produtos simples, tamanhos/variações de preço e grupos de complementos (na aba Complementos do modelo Excel ou quando identificados).',
  'Combos, pizzas fracionadas e fotos de produtos devem ser ajustados depois diretamente no catálogo.',
  'Produtos já existentes na sua loja nunca são sobrescritos automaticamente.',
] as const;

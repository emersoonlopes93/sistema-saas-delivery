import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  generateMenuImportCsvTemplate,
  MENU_IMPORT_LIMITATIONS_NOTICE,
  MENU_IMPORT_MAX_FILE_BYTES,
  MENU_IMPORT_MAX_MEDIA_BYTES,
  MENU_IMPORT_MAX_MEDIA_PDF_PAGES,
  MENU_IMPORT_MAX_COLUMNS,
  MENU_IMPORT_MAX_ROWS,
  MENU_IMPORT_MAX_XLSX_BYTES,
  menuImportColumnMappingSchema,
  menuImportCommitRequestSchema,
  normalizeMenuImportText,
  parseCsvContent,
  parseMenuImportAvailability,
  parseMenuImportPriceToCents,
  slugifyMenuImportCategory,
  suggestMenuImportColumnMapping,
  type MenuImportCapabilitiesResponse,
  type MenuImportColumnMapping,
  type MenuImportCommitItem,
  type MenuImportCommitRequest,
  type MenuImportCommitResponse,
  type MenuImportCommitRowResult,
  type MenuImportDuplicateInfo,
  type MenuImportHistoryItem,
  type MenuImportPreviewModifierGroup,
  type MenuImportPreviewResponse,
  type MenuImportPreviewRow,
  type MenuImportRowIssue,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { CatalogService } from './catalog.service.js';
import {
  generateMenuImportXlsxTemplate,
  parseMenuXlsxWorkbook,
  type ParsedXlsxSheet,
} from './menu-xlsx-reader.js';
import {
  MenuMediaExtractorService,
  type UploadedMediaFile,
} from './menu-media-extractor.service.js';

export interface UploadedCsvFile {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size?: number;
}

const ALLOWED_SPREADSHEET_EXTENSIONS = new Set(['csv', 'txt', 'xlsx']);
const ALLOWED_CSV_MIME_TYPES = new Set([
  'text/csv',
  'application/csv',
  'text/plain',
  'application/vnd.ms-excel',
  'application/octet-stream',
  '',
]);
const ALLOWED_XLSX_MIME_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/octet-stream',
  'application/zip',
  '',
]);

const UNSUPPORTED_COLUMN_HINTS: Array<{ keywords: string[]; label: string }> = [
  { keywords: ['imagem', 'foto', 'image', 'photo', 'url'], label: 'imagens/fotos' },
  { keywords: ['combo', 'kit'], label: 'combos' },
  { keywords: ['pizza', 'sabor', 'borda', 'massa'], label: 'configurações de pizza' },
];

@Injectable()
export class MenuImportService {
  private readonly logger = new Logger(MenuImportService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly catalog: CatalogService,
    private readonly mediaExtractor?: MenuMediaExtractorService,
  ) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  getCapabilities(): MenuImportCapabilitiesResponse {
    const mediaEnabled = this.mediaExtractor ? this.mediaExtractor.isEnabled() : false;
    return {
      formats: {
        csv: true,
        xlsx: true,
        photoPdf: mediaEnabled,
      },
      limits: {
        maxCsvBytes: MENU_IMPORT_MAX_FILE_BYTES,
        maxXlsxBytes: MENU_IMPORT_MAX_XLSX_BYTES,
        maxMediaBytes: MENU_IMPORT_MAX_MEDIA_BYTES,
        maxMediaPdfPages: MENU_IMPORT_MAX_MEDIA_PDF_PAGES,
        maxRows: MENU_IMPORT_MAX_ROWS,
        maxColumns: MENU_IMPORT_MAX_COLUMNS,
      },
      mediaNotice: this.mediaExtractor
        ? this.mediaExtractor.getMediaNotice()
        : 'A leitura automática por foto ou PDF ainda não está ativada neste ambiente.',
    };
  }

  getTemplateCsv(): { filename: string; content: string } {
    return {
      filename: 'modelo-cardapio-pedehub.csv',
      content: generateMenuImportCsvTemplate(),
    };
  }

  getTemplateXlsx(): { filename: string; buffer: Buffer } {
    return {
      filename: 'modelo-cardapio-pedehub.xlsx',
      buffer: generateMenuImportXlsxTemplate(),
    };
  }

  private async loadTenantCatalogSnapshot(tenantId: string) {
    const [categoriesRes, productsRes, variantsRes, groupsRes] = await Promise.all([
      this.db
        .from('catalog_categories')
        .select('id,name,slug,active,position')
        .eq('tenant_id', tenantId)
        .limit(1000),
      this.db
        .from('catalog_products')
        .select('id,name,category_id,internal_code,status,product_kind')
        .eq('tenant_id', tenantId)
        .neq('status', 'archived')
        .limit(5000),
      this.db
        .from('catalog_variants')
        .select('id,product_id,sku')
        .eq('tenant_id', tenantId)
        .not('sku', 'is', null)
        .limit(5000),
      this.db
        .from('catalog_modifier_groups')
        .select('id,name,active,position')
        .eq('tenant_id', tenantId)
        .limit(1000),
    ]);

    if (categoriesRes.error || productsRes.error || variantsRes.error) {
      throw new InternalServerErrorException('Não foi possível consultar o catálogo atual da loja.');
    }

    const categories = (categoriesRes.data ?? []) as Array<{
      id: string;
      name: string;
      slug: string;
      active: boolean;
      position: number;
    }>;
    const products = (productsRes.data ?? []) as Array<{
      id: string;
      name: string;
      category_id: string;
      internal_code: string | null;
      status: string;
      product_kind?: string;
    }>;
    const variants = (variantsRes.data ?? []) as Array<{
      id: string;
      product_id: string;
      sku: string | null;
    }>;
    const groups = (groupsRes?.data ?? []) as Array<{
      id: string;
      name: string;
      active: boolean;
      position: number;
    }>;

    const categoryById = new Map<string, (typeof categories)[number]>();
    const categoryByNormName = new Map<string, (typeof categories)[number]>();
    const existingSlugs = new Set<string>();
    let maxCategoryPos = -1;

    for (const cat of categories) {
      categoryById.set(cat.id, cat);
      const norm = normalizeMenuImportText(cat.name);
      if (norm && !categoryByNormName.has(norm)) {
        categoryByNormName.set(norm, cat);
      }
      if (cat.slug) existingSlugs.add(cat.slug.toLowerCase());
      if (typeof cat.position === 'number' && cat.position > maxCategoryPos) {
        maxCategoryPos = cat.position;
      }
    }

    const productByCatAndName = new Map<string, { id: string; name: string }>();
    const productByNormName = new Map<string, { id: string; name: string }>();
    const codeOwnerMap = new Map<string, { id: string; name: string }>();

    for (const prod of products) {
      const cat = categoryById.get(prod.category_id);
      const catNorm = cat ? normalizeMenuImportText(cat.name) : '';
      const prodNorm = normalizeMenuImportText(prod.name);
      if (catNorm && prodNorm) {
        const key = `${catNorm}::${prodNorm}`;
        if (!productByCatAndName.has(key)) {
          productByCatAndName.set(key, { id: prod.id, name: prod.name });
        }
      }
      if (prodNorm && !productByNormName.has(prodNorm)) {
        productByNormName.set(prodNorm, { id: prod.id, name: prod.name });
      }
      if (prod.internal_code && prod.internal_code.trim()) {
        codeOwnerMap.set(prod.internal_code.trim().toLowerCase(), {
          id: prod.id,
          name: prod.name,
        });
      }
    }

    const productNameById = new Map(products.map((p) => [p.id, p.name]));
    for (const variant of variants) {
      if (variant.sku && variant.sku.trim()) {
        const key = variant.sku.trim().toLowerCase();
        if (!codeOwnerMap.has(key)) {
          codeOwnerMap.set(key, {
            id: variant.product_id,
            name: productNameById.get(variant.product_id) ?? 'Produto existente',
          });
        }
      }
    }

    const groupByNormName = new Map<string, { id: string; name: string }>();
    let maxGroupPos = -1;
    for (const grp of groups) {
      const norm = normalizeMenuImportText(grp.name);
      if (norm && !groupByNormName.has(norm)) {
        groupByNormName.set(norm, { id: grp.id, name: grp.name });
      }
      if (typeof grp.position === 'number' && grp.position > maxGroupPos) {
        maxGroupPos = grp.position;
      }
    }

    return {
      categoryByNormName,
      existingSlugs,
      maxCategoryPos,
      productByCatAndName,
      productByNormName,
      codeOwnerMap,
      groupByNormName,
      maxGroupPos,
    };
  }

  private parseComplementsSheet(
    sheet: ParsedXlsxSheet,
    existingGroups: Map<string, { id: string; name: string }>,
  ): MenuImportPreviewModifierGroup[] {
    const headerIdx = new Map<string, number>();
    sheet.headers.forEach((h, i) => headerIdx.set(normalizeMenuImportText(h), i));

    const findCol = (aliases: string[]): number | undefined => {
      for (const alias of aliases) {
        for (const [norm, idx] of headerIdx.entries()) {
          if (norm === alias || norm.includes(alias)) return idx;
        }
      }
      return undefined;
    };

    const colGroup = findCol(['grupo', 'nome do grupo', 'group']);
    const colOption = findCol(['opcao', 'item', 'complemento', 'adicional', 'option']);
    if (colGroup === undefined || colOption === undefined) return [];

    const colRequired = findCol(['obrigatorio', 'required']);
    const colMin = findCol(['minimo', 'min']);
    const colMax = findCol(['maximo', 'max']);
    const colFree = findCol(['gratis', 'gratuito', 'free']);
    const colPrice = findCol(['preco', 'valor', 'price']);
    const colProducts = findCol(['produtos', 'produto', 'itens', 'products']);

    const grouped = new Map<
      string,
      {
        name: string;
        required: boolean;
        minQuantity: number;
        maxQuantity: number;
        freeQuantity: number;
        maxPerOption: number;
        linkedProducts: Set<string>;
        options: Array<{ name: string; priceCents: number; active: boolean }>;
        warnings: string[];
      }
    >();

    for (const row of sheet.rows) {
      const groupName = (row.values[colGroup] ?? '').trim();
      const optionName = (row.values[colOption] ?? '').trim();
      if (groupName.length < 2 || optionName.length < 2) continue;

      const normGroup = normalizeMenuImportText(groupName);
      let entry = grouped.get(normGroup);
      if (!entry) {
        const reqRaw = colRequired !== undefined ? (row.values[colRequired] ?? '') : '';
        const required = parseMenuImportAvailability(reqRaw).value && Boolean(reqRaw.trim());
        const minRaw = colMin !== undefined ? Number(row.values[colMin] ?? 0) : required ? 1 : 0;
        const maxRaw = colMax !== undefined ? Number(row.values[colMax] ?? 1) : 1;
        const freeRaw = colFree !== undefined ? Number(row.values[colFree] ?? 0) : 0;

        const minQuantity = Number.isFinite(minRaw) ? Math.max(0, Math.min(100, Math.trunc(minRaw))) : 0;
        const maxQuantity = Number.isFinite(maxRaw)
          ? Math.max(Math.max(1, minQuantity), Math.min(100, Math.trunc(maxRaw)))
          : Math.max(1, minQuantity);
        const freeQuantity = Number.isFinite(freeRaw)
          ? Math.max(0, Math.min(maxQuantity, Math.trunc(freeRaw)))
          : 0;

        entry = {
          name: groupName.slice(0, 120),
          required: required || minQuantity > 0,
          minQuantity,
          maxQuantity,
          freeQuantity,
          maxPerOption: 1,
          linkedProducts: new Set<string>(),
          options: [],
          warnings: [],
        };
        grouped.set(normGroup, entry);
      }

      const priceRaw = colPrice !== undefined ? (row.values[colPrice] ?? '').trim() : '';
      const parsedPrice = priceRaw ? parseMenuImportPriceToCents(priceRaw) : 0;
      if (parsedPrice === null) {
        entry.warnings.push(`Preço da opção "${optionName}" não reconhecido; ajustado para R$ 0,00 para conferência.`);
      }
      entry.options.push({
        name: optionName.slice(0, 120),
        priceCents: parsedPrice ?? 0,
        active: true,
      });

      if (colProducts !== undefined) {
        const rawProds = (row.values[colProducts] ?? '').trim();
        if (rawProds) {
          for (const part of rawProds.split(/[;,|]/)) {
            const p = part.trim();
            if (p.length >= 2) entry.linkedProducts.add(p.slice(0, 120));
          }
        }
      }
    }

    let seq = 1;
    const result: MenuImportPreviewModifierGroup[] = [];
    for (const [normKey, entry] of grouped.entries()) {
      if (entry.options.length === 0) continue;
      result.push({
        id: `mod-grp-${seq++}`,
        name: entry.name,
        description: null,
        required: entry.required,
        minQuantity: entry.minQuantity,
        maxQuantity: entry.maxQuantity,
        freeQuantity: entry.freeQuantity,
        maxPerOption: entry.maxPerOption,
        linkedProductNames: [...entry.linkedProducts],
        options: entry.options,
        willCreateGroup: !existingGroups.has(normKey),
        warnings: entry.warnings,
      });
    }
    return result;
  }

  async previewCsv(
    tenantId: string,
    file?: UploadedCsvFile,
    rawMapping?: unknown,
    requestedSheetName?: string,
  ): Promise<MenuImportPreviewResponse> {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('Selecione um arquivo CSV ou Excel (.xlsx) válido para continuar.');
    }

    const originalName = (file.originalname || 'cardapio.csv').trim();
    const safeFileName = originalName.slice(0, 255) || 'cardapio.csv';
    const ext = safeFileName.toLowerCase().includes('.')
      ? safeFileName.toLowerCase().split('.').pop() || ''
      : '';

    if (!ALLOWED_SPREADSHEET_EXTENSIONS.has(ext)) {
      throw new BadRequestException(
        'Formato não suportado para planilha. Envie um arquivo Excel (.xlsx) ou CSV (.csv).',
      );
    }

    const mime = (file.mimetype || '').toLowerCase().split(';')[0]!.trim();
    const fileHash = createHash('sha256').update(file.buffer).digest('hex');

    let sourceType: 'csv' | 'xlsx' = 'csv';
    let delimiter: ';' | ',' = ';';
    let headers: string[] = [];
    let rows: Array<{ rowNumber: number; values: string[] }> = [];
    let sheets: string[] | undefined;
    let selectedSheet: string | undefined;
    let complementsSheet: ParsedXlsxSheet | null = null;
    let formulaWarning: string | null = null;

    if (ext === 'xlsx') {
      sourceType = 'xlsx';
      if (file.buffer.length > MENU_IMPORT_MAX_XLSX_BYTES) {
        throw new BadRequestException(
          'O arquivo Excel ultrapassa o limite de 5 MB. Reduza o tamanho ou divida em planilhas menores.',
        );
      }
      if (!ALLOWED_XLSX_MIME_TYPES.has(mime)) {
        throw new BadRequestException(
          'Tipo de arquivo inválido para Excel. Salve sua planilha como .xlsx e tente novamente.',
        );
      }
      const wb = parseMenuXlsxWorkbook(file.buffer, requestedSheetName);
      sheets = wb.sheets;
      selectedSheet = wb.selectedSheet;
      headers = wb.sheet.headers;
      rows = wb.sheet.rows;
      complementsSheet = wb.complementsSheet;
      if (wb.sheet.formulaWithoutValueCount > 0) {
        formulaWarning =
          'Algumas células com fórmula não possuem valor salvo no Excel. Confira os preços na prévia antes de confirmar.';
      }
    } else {
      if (file.buffer.length > MENU_IMPORT_MAX_FILE_BYTES) {
        throw new BadRequestException(
          'O arquivo CSV ultrapassa o limite de 2 MB. Reduza o tamanho ou divida em planilhas menores.',
        );
      }
      if (!ALLOWED_CSV_MIME_TYPES.has(mime)) {
        throw new BadRequestException(
          'Tipo de arquivo inválido. Envie um arquivo CSV (.csv) ou Excel (.xlsx).',
        );
      }
      if (file.buffer.includes(0x00)) {
        throw new BadRequestException(
          'O arquivo enviado não parece ser um CSV de texto. Se for uma planilha Excel, mantenha a extensão .xlsx ou salve como "CSV UTF-8".',
        );
      }
      let text: string;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(file.buffer);
      } catch {
        throw new BadRequestException(
          'Não foi possível ler os acentos do arquivo. Salve sua planilha como Excel (.xlsx) ou "CSV UTF-8 (.csv)".',
        );
      }
      try {
        const parsed = parseCsvContent(text, { maxRows: MENU_IMPORT_MAX_ROWS });
        delimiter = parsed.delimiter;
        headers = parsed.headers;
        rows = parsed.rows;
      } catch (error) {
        throw new BadRequestException(
          error instanceof Error ? error.message : 'Não foi possível ler o arquivo CSV enviado.',
        );
      }
    }

    let customMapping: MenuImportColumnMapping | null = null;
    if (rawMapping !== undefined && rawMapping !== null && rawMapping !== '') {
      let decoded: unknown = rawMapping;
      if (typeof rawMapping === 'string') {
        try {
          decoded = JSON.parse(rawMapping);
        } catch {
          throw new BadRequestException('Mapeamento de colunas inválido.');
        }
      }
      const parsedMap = menuImportColumnMappingSchema.safeParse(decoded);
      if (!parsedMap.success) {
        throw new BadRequestException('Mapeamento de colunas inválido.');
      }
      customMapping = parsedMap.data;
    }

    const suggested = suggestMenuImportColumnMapping(headers);
    const headerSet = new Set(headers);
    const pickHeader = (override: string | null | undefined, fallback: string | null): string | null => {
      if (override === null) return null;
      if (typeof override === 'string') {
        const trimmed = override.trim();
        if (!trimmed) return null;
        return headerSet.has(trimmed) ? trimmed : null;
      }
      return fallback;
    };

    const mapping = {
      category: pickHeader(customMapping?.category, suggested.category),
      name: pickHeader(customMapping?.name, suggested.name),
      variantName: pickHeader(customMapping?.variantName, suggested.variantName),
      price: pickHeader(customMapping?.price, suggested.price),
      description: pickHeader(customMapping?.description, suggested.description),
      available: pickHeader(customMapping?.available, suggested.available),
      internalCode: pickHeader(customMapping?.internalCode, suggested.internalCode),
    };

    const headerIndex = new Map(headers.map((h, i) => [h, i]));
    const mappedSet = new Set(
      Object.values(mapping).filter((v): v is string => typeof v === 'string' && v.length > 0),
    );
    const unmappedHeaders = headers.filter((h) => !mappedSet.has(h));

    const unsupportedColumnsNotice: string[] = [];
    if (formulaWarning) unsupportedColumnsNotice.push(formulaWarning);
    for (const header of unmappedHeaders) {
      const norm = normalizeMenuImportText(header);
      const hint = UNSUPPORTED_COLUMN_HINTS.find((h) =>
        h.keywords.some((kw) => norm.includes(kw)),
      );
      if (hint) {
        unsupportedColumnsNotice.push(
          `A coluna "${header}" (${hint.label}) não será importada nesta versão.`,
        );
      }
    }
    if (unmappedHeaders.length > 0 && unsupportedColumnsNotice.length === 0) {
      unsupportedColumnsNotice.push(
        `As colunas não mapeadas (${unmappedHeaders.join(', ')}) não serão importadas.`,
      );
    }

    const sampleValues: Record<string, string[]> = {};
    for (const header of headers) {
      const idx = headerIndex.get(header)!;
      sampleValues[header] = rows
        .slice(0, 3)
        .map((r) => r.values[idx] ?? '')
        .filter((v) => v.length > 0);
    }

    const snapshot = await this.loadTenantCatalogSnapshot(tenantId);
    const seenFileProductVariant = new Map<string, number>();
    const seenFileCode = new Map<string, number>();
    const newCategoriesMap = new Map<string, string>();
    const uniqueProductsSet = new Set<string>();

    const getCell = (values: string[], headerName: string | null): string => {
      if (!headerName) return '';
      const idx = headerIndex.get(headerName);
      return idx === undefined ? '' : (values[idx] ?? '').trim();
    };

    const previewRows: MenuImportPreviewRow[] = [];

    for (const row of rows) {
      const category = getCell(row.values, mapping.category);
      const name = getCell(row.values, mapping.name);
      const variantNameRaw = getCell(row.values, mapping.variantName);
      const variantName = variantNameRaw ? variantNameRaw.slice(0, 120) : null;
      const priceRaw = getCell(row.values, mapping.price);
      const descriptionRaw = getCell(row.values, mapping.description);
      const availableRaw = getCell(row.values, mapping.available);
      const internalCodeRaw = getCell(row.values, mapping.internalCode);

      const errors: MenuImportRowIssue[] = [];
      const warnings: string[] = [];

      if (!category) {
        errors.push({ field: 'category', message: 'Informe a categoria do produto.' });
      } else if (category.length < 2) {
        errors.push({ field: 'category', message: 'A categoria deve ter pelo menos 2 caracteres.' });
      } else if (category.length > 120) {
        errors.push({ field: 'category', message: 'A categoria deve ter no máximo 120 caracteres.' });
      }

      if (!name) {
        errors.push({ field: 'name', message: 'Informe o nome do produto.' });
      } else if (name.length < 2) {
        errors.push({ field: 'name', message: 'O nome do produto deve ter pelo menos 2 caracteres.' });
      } else if (name.length > 120) {
        errors.push({ field: 'name', message: 'O nome do produto deve ter no máximo 120 caracteres.' });
      }

      const priceCents = parseMenuImportPriceToCents(priceRaw);
      if (!priceRaw) {
        errors.push({ field: 'price', message: 'Informe o preço do produto.' });
      } else if (priceCents === null) {
        errors.push({ field: 'price', message: 'Preço inválido. Use um valor como 29,90.' });
      }

      if (descriptionRaw.length > 4000) {
        errors.push({
          field: 'description',
          message: 'A descrição deve ter no máximo 4.000 caracteres.',
        });
      }

      const availability = parseMenuImportAvailability(availableRaw);
      if (!availability.valid) {
        warnings.push(
          `Valor de disponibilidade "${availableRaw}" não reconhecido; será tratado como disponível.`,
        );
      }

      const internalCode = internalCodeRaw ? internalCodeRaw.slice(0, 100) : null;
      if (internalCodeRaw.length > 100) {
        errors.push({
          field: 'internalCode',
          message: 'O código/SKU deve ter no máximo 100 caracteres.',
        });
      }

      const catNorm = category ? normalizeMenuImportText(category) : '';
      const nameNorm = name ? normalizeMenuImportText(name) : '';
      const variantNorm = variantName ? normalizeMenuImportText(variantName) : 'padrao';
      const willCreateCategory = Boolean(catNorm && !snapshot.categoryByNormName.has(catNorm));
      if (willCreateCategory && category.length >= 2 && !newCategoriesMap.has(catNorm)) {
        newCategoriesMap.set(catNorm, category);
      }

      let duplicate: MenuImportDuplicateInfo | null = null;
      if (errors.length === 0) {
        const codeKey = internalCode ? internalCode.toLowerCase() : null;
        const catNameKey = `${catNorm}::${nameNorm}`;
        const catNameVariantKey = `${catNameKey}::${variantNorm}`;
        uniqueProductsSet.add(catNameKey);

        if (codeKey && snapshot.codeOwnerMap.has(codeKey)) {
          const owner = snapshot.codeOwnerMap.get(codeKey)!;
          duplicate = {
            reason: 'existing_code',
            message: `O código "${internalCode}" já está em uso por "${owner.name}" no catálogo atual.`,
            existingProductId: owner.id,
            existingProductName: owner.name,
          };
        } else if (snapshot.productByCatAndName.has(catNameKey)) {
          const owner = snapshot.productByCatAndName.get(catNameKey)!;
          duplicate = {
            reason: 'existing_name_in_category',
            message: `Já existe um produto "${owner.name}" nesta categoria.`,
            existingProductId: owner.id,
            existingProductName: owner.name,
          };
        } else if (codeKey && seenFileCode.has(codeKey)) {
          const firstRow = seenFileCode.get(codeKey)!;
          duplicate = {
            reason: 'duplicate_in_file_code',
            message: `O código "${internalCode}" já apareceu na linha ${firstRow} desta planilha.`,
            firstRowNumber: firstRow,
          };
        } else if (seenFileProductVariant.has(catNameVariantKey)) {
          const firstRow = seenFileProductVariant.get(catNameVariantKey)!;
          duplicate = {
            reason: 'duplicate_in_file_name',
            message: variantName
              ? `A variação "${variantName}" deste produto já apareceu na linha ${firstRow}.`
              : `Este mesmo produto já apareceu na linha ${firstRow} desta planilha.`,
            firstRowNumber: firstRow,
          };
        }

        if (codeKey && !seenFileCode.has(codeKey)) {
          seenFileCode.set(codeKey, row.rowNumber);
        }
        if (!seenFileProductVariant.has(catNameVariantKey)) {
          seenFileProductVariant.set(catNameVariantKey, row.rowNumber);
        }
      }

      const status = errors.length > 0 ? 'error' : duplicate ? 'duplicate' : 'ready';
      previewRows.push({
        rowNumber: row.rowNumber,
        category,
        name,
        variantName,
        priceRaw,
        priceCents,
        description: descriptionRaw || null,
        availableRaw,
        available: availability.value,
        internalCode,
        status,
        errors,
        warnings,
        duplicate,
        willCreateCategory,
      });
    }

    const modifierGroups = complementsSheet
      ? this.parseComplementsSheet(complementsSheet, snapshot.groupByNormName)
      : [];

    const readyRows = previewRows.filter((r) => r.status === 'ready').length;
    const duplicateRows = previewRows.filter((r) => r.status === 'duplicate').length;
    const errorRows = previewRows.filter((r) => r.status === 'error').length;
    const newCategories = [...newCategoriesMap.values()];

    return {
      sourceType,
      fileName: safeFileName,
      fileHash,
      delimiter,
      ...(sheets ? { sheets, selectedSheet } : {}),
      headers,
      sampleValues,
      mapping,
      unmappedHeaders,
      unsupportedColumnsNotice,
      limitationsNotice: [...MENU_IMPORT_LIMITATIONS_NOTICE],
      ...(modifierGroups.length > 0 ? { modifierGroups } : {}),
      summary: {
        totalRows: previewRows.length,
        readyRows,
        duplicateRows,
        errorRows,
        newCategoriesCount: newCategories.length,
        newCategories,
        uniqueProductsCount: uniqueProductsSet.size,
        modifierGroupsCount: modifierGroups.length,
      },
      rows: previewRows,
    };
  }

  async previewMedia(
    tenantId: string,
    file: UploadedMediaFile | undefined,
    externalProcessingConsent: boolean,
  ): Promise<MenuImportPreviewResponse> {
    if (!this.mediaExtractor) {
      throw new BadRequestException(
        'A leitura por foto ou PDF não está disponível neste ambiente.',
      );
    }

    const extracted = await this.mediaExtractor.extractFromMedia(
      tenantId,
      file,
      externalProcessingConsent,
    );
    const snapshot = await this.loadTenantCatalogSnapshot(tenantId);
    const seenProductVariant = new Map<string, number>();
    const newCategoriesMap = new Map<string, string>();
    const uniqueProductsSet = new Set<string>();

    const previewRows: MenuImportPreviewRow[] = extracted.items.map((item, idx) => {
      const rowNumber = idx + 1;
      const category = item.category.trim();
      const name = item.name.trim();
      const variantName = item.variantName?.trim() || null;
      const priceRaw = item.priceRaw.trim();
      const priceCents = parseMenuImportPriceToCents(priceRaw);
      const errors: MenuImportRowIssue[] = [];
      const warnings: string[] = [];

      if (!category || category.length < 2) {
        errors.push({ field: 'category', message: 'Confirme ou informe a categoria deste item.' });
      }
      if (!name || name.length < 2) {
        errors.push({ field: 'name', message: 'Confirme ou informe o nome deste produto.' });
      }
      if (!priceRaw) {
        errors.push({ field: 'price', message: 'Preço não identificado na imagem/PDF. Informe o valor.' });
      } else if (priceCents === null) {
        errors.push({ field: 'price', message: 'Preço inválido. Use um valor como 29,90.' });
      }

      if (item.uncertainFields.length > 0) {
        warnings.push('Confira os campos destacados antes de confirmar.');
      }

      const catNorm = category ? normalizeMenuImportText(category) : '';
      const nameNorm = name ? normalizeMenuImportText(name) : '';
      const variantNorm = variantName ? normalizeMenuImportText(variantName) : 'padrao';
      const willCreateCategory = Boolean(catNorm && !snapshot.categoryByNormName.has(catNorm));
      if (willCreateCategory && category.length >= 2 && !newCategoriesMap.has(catNorm)) {
        newCategoriesMap.set(catNorm, category);
      }

      let duplicate: MenuImportDuplicateInfo | null = null;
      if (errors.length === 0) {
        const catNameKey = `${catNorm}::${nameNorm}`;
        const catNameVariantKey = `${catNameKey}::${variantNorm}`;
        uniqueProductsSet.add(catNameKey);

        if (snapshot.productByCatAndName.has(catNameKey)) {
          const owner = snapshot.productByCatAndName.get(catNameKey)!;
          duplicate = {
            reason: 'existing_name_in_category',
            message: `Já existe um produto "${owner.name}" nesta categoria.`,
            existingProductId: owner.id,
            existingProductName: owner.name,
          };
        } else if (seenProductVariant.has(catNameVariantKey)) {
          const firstRow = seenProductVariant.get(catNameVariantKey)!;
          duplicate = {
            reason: 'duplicate_in_file_name',
            message: `Este item já apareceu na posição ${firstRow} da leitura.`,
            firstRowNumber: firstRow,
          };
        } else {
          seenProductVariant.set(catNameVariantKey, rowNumber);
        }
      }

      const status = errors.length > 0 ? 'error' : duplicate ? 'duplicate' : 'ready';
      return {
        rowNumber,
        category,
        name,
        variantName,
        priceRaw,
        priceCents,
        description: item.description?.trim() || null,
        availableRaw: 'Sim',
        available: true,
        internalCode: null,
        status,
        errors,
        warnings,
        uncertainFields: item.uncertainFields,
        duplicate,
        willCreateCategory,
      };
    });

    let grpSeq = 1;
    const modifierGroups: MenuImportPreviewModifierGroup[] = extracted.modifierGroups
      .filter((g) => g.name.length >= 2 && g.options.length > 0)
      .map((g) => {
        const normKey = normalizeMenuImportText(g.name);
        const options = g.options
          .filter((o) => o.name.length >= 2)
          .map((o) => ({
            name: o.name.slice(0, 120),
            priceCents: parseMenuImportPriceToCents(o.priceRaw) ?? 0,
            active: true,
          }));
        const maxQuantity = Math.max(1, Math.max(g.minQuantity, g.maxQuantity));
        return {
          id: `media-grp-${grpSeq++}`,
          name: g.name.slice(0, 120),
          description: null,
          required: g.required || g.minQuantity > 0,
          minQuantity: Math.min(g.minQuantity, maxQuantity),
          maxQuantity,
          freeQuantity: Math.min(g.freeQuantity, maxQuantity),
          maxPerOption: Math.min(Math.max(1, g.maxPerOption), maxQuantity),
          linkedProductNames: g.linkedProductNames,
          options,
          willCreateGroup: !snapshot.groupByNormName.has(normKey),
          warnings: [],
        };
      })
      .filter((g) => g.options.length > 0);

    const readyRows = previewRows.filter((r) => r.status === 'ready').length;
    const duplicateRows = previewRows.filter((r) => r.status === 'duplicate').length;
    const errorRows = previewRows.filter((r) => r.status === 'error').length;
    const newCategories = [...newCategoriesMap.values()];

    return {
      sourceType: extracted.sourceType,
      fileName: extracted.fileName,
      fileHash: extracted.fileHash,
      delimiter: ';',
      headers: ['Categoria', 'Produto', 'Tamanho', 'Preco', 'Descricao'],
      sampleValues: {},
      mapping: {
        category: 'Categoria',
        name: 'Produto',
        variantName: 'Tamanho',
        price: 'Preco',
        description: 'Descricao',
        available: null,
        internalCode: null,
      },
      unmappedHeaders: [],
      unsupportedColumnsNotice: extracted.warnings,
      limitationsNotice: [...MENU_IMPORT_LIMITATIONS_NOTICE],
      ...(modifierGroups.length > 0 ? { modifierGroups } : {}),
      summary: {
        totalRows: previewRows.length,
        readyRows,
        duplicateRows,
        errorRows,
        newCategoriesCount: newCategories.length,
        newCategories,
        uniqueProductsCount: uniqueProductsSet.size,
        modifierGroupsCount: modifierGroups.length,
      },
      rows: previewRows,
    };
  }

  private allocateUniqueCategorySlug(name: string, existingSlugs: Set<string>): string {
    const base = slugifyMenuImportCategory(name);
    if (!existingSlugs.has(base)) {
      existingSlugs.add(base);
      return base;
    }
    for (let suffix = 2; suffix < 10_000; suffix++) {
      const candidate = `${base.slice(0, 92)}-${suffix}`;
      if (!existingSlugs.has(candidate)) {
        existingSlugs.add(candidate);
        return candidate;
      }
    }
    throw new InternalServerErrorException('Não foi possível gerar identificador para a categoria.');
  }

  async commitImport(
    tenantId: string,
    storeId: string,
    userId: string,
    rawBody: unknown,
  ): Promise<MenuImportCommitResponse> {
    const parsed = menuImportCommitRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new BadRequestException(issue?.message || 'Os dados da importação são inválidos.');
    }
    const input: MenuImportCommitRequest = parsed.data;

    // 1. Reserva idempotente na tabela catalog_menu_imports
    const { data: inserted, error: insertError } = await this.db
      .from('catalog_menu_imports')
      .insert({
        tenant_id: tenantId,
        store_id: storeId,
        user_id: userId,
        idempotency_key: input.idempotencyKey,
        source_type: input.sourceType,
        file_name: input.fileName,
        file_hash: input.fileHash,
        status: 'processing',
        duplicate_policy: input.duplicatePolicy,
        publish_mode: input.publishMode,
        total_rows: input.items.length,
        result_payload: {},
      })
      .select('id')
      .single();

    if (insertError) {
      if (insertError.code === '23505') {
        const { data: existing, error: lookupError } = await this.db
          .from('catalog_menu_imports')
          .select('*')
          .eq('tenant_id', tenantId)
          .eq('idempotency_key', input.idempotencyKey)
          .maybeSingle();

        if (lookupError || !existing) {
          throw new ConflictException(
            'Esta tentativa de importação já foi registrada. Atualize a página e confira seu cardápio.',
          );
        }
        if (existing.store_id !== storeId || existing.file_hash !== input.fileHash) {
          throw new ConflictException(
            'Esta chave de importação já foi usada para outro arquivo ou unidade. Inicie uma nova importação.',
          );
        }
        if (existing.status === 'processing') {
          throw new ConflictException(
            'Esta importação ainda está em andamento. Aguarde alguns instantes e confira o resultado.',
          );
        }

        const storedPayload = (existing.result_payload ?? {}) as Partial<MenuImportCommitResponse>;
        return {
          importId: String(existing.id),
          status: (existing.status as 'completed' | 'partial' | 'failed') || 'completed',
          idempotentReplay: true,
          duplicatePolicy: existing.duplicate_policy,
          publishMode: existing.publish_mode,
          summary: storedPayload.summary ?? {
            totalSubmitted: Number(existing.total_rows ?? 0),
            createdCategoriesCount: Number(existing.created_categories_count ?? 0),
            createdProductsCount: Number(existing.created_products_count ?? 0),
            publishedProductsCount: Number(existing.published_products_count ?? 0),
            skippedRowsCount: Number(existing.skipped_rows_count ?? 0),
            failedRowsCount: Number(existing.failed_rows_count ?? 0),
          },
          rows: Array.isArray(storedPayload.rows) ? storedPayload.rows : [],
        };
      }

      this.logger.error(`Erro ao iniciar importação de cardápio (${tenantId}): ${insertError.code}`);
      throw new InternalServerErrorException('Não foi possível iniciar a importação agora. Tente novamente.');
    }

    const importId = String(inserted.id);

    // 2. Execução agrupando variações do mesmo produto (Categoria + Produto)
    const snapshot = await this.loadTenantCatalogSnapshot(tenantId);
    let nextCategoryPos = snapshot.maxCategoryPos + 1;
    let nextGroupPos = snapshot.maxGroupPos + 1;
    let createdCategoriesCount = 0;
    let createdProductsCount = 0;
    let createdVariantsCount = 0;
    let publishedProductsCount = 0;
    let createdModifierGroupsCount = 0;
    let createdModifierOptionsCount = 0;
    let linkedModifierGroupsCount = 0;
    let skippedRowsCount = 0;
    let failedRowsCount = 0;
    const rowResults: MenuImportCommitRowResult[] = [];
    const createdProductsByNormName = new Map<string, string[]>();

    // Agrupa linhas com mesma Categoria + Produto (quando possuem variantName distintas)
    const productBatches: Array<{
      catNorm: string;
      nameNorm: string;
      items: MenuImportCommitItem[];
    }> = [];
    const batchIndexByKey = new Map<string, number>();

    for (const item of input.items) {
      const catNorm = normalizeMenuImportText(item.category);
      const nameNorm = normalizeMenuImportText(item.name);
      const key = `${catNorm}::${nameNorm}`;
      const existingIdx = batchIndexByKey.get(key);
      if (existingIdx !== undefined && item.variantName?.trim()) {
        productBatches[existingIdx]!.items.push(item);
      } else {
        batchIndexByKey.set(key, productBatches.length);
        productBatches.push({ catNorm, nameNorm, items: [item] });
      }
    }

    try {
      for (let bIdx = 0; bIdx < productBatches.length; bIdx++) {
        const batch = productBatches[bIdx]!;
        const primary = batch.items[0]!;
        const catNameKey = `${batch.catNorm}::${batch.nameNorm}`;
        const primaryCode = primary.internalCode?.trim() || null;
        const primaryCodeKey = primaryCode ? primaryCode.toLowerCase() : null;

        const effectivePolicy = primary.duplicateResolution ?? input.duplicatePolicy;
        const hasNameDuplicate = snapshot.productByCatAndName.has(catNameKey);
        const hasCodeDuplicate = Boolean(primaryCodeKey && snapshot.codeOwnerMap.has(primaryCodeKey));

        if ((hasNameDuplicate || hasCodeDuplicate) && effectivePolicy === 'skip') {
          for (const it of batch.items) {
            skippedRowsCount++;
            rowResults.push({
              rowNumber: it.rowNumber,
              name: it.name,
              variantName: it.variantName ?? null,
              category: it.category,
              outcome: 'skipped_duplicate',
              message: hasCodeDuplicate
                ? 'Ignorado para não duplicar código/SKU já existente.'
                : 'Ignorado porque já existe um produto com este nome nesta categoria.',
            });
          }
          continue;
        }

        try {
          // 2a. Categoria
          let categoryRecord = snapshot.categoryByNormName.get(batch.catNorm);
          if (!categoryRecord) {
            const slug = this.allocateUniqueCategorySlug(primary.category, snapshot.existingSlugs);
            const createdCat = await this.catalog.create('catalog_categories', tenantId, {
              name: primary.category,
              slug,
              active: true,
              position: nextCategoryPos++,
              default_product_kind: 'simple',
            });
            categoryRecord = {
              id: String(createdCat.id),
              name: String(createdCat.name),
              slug: String(createdCat.slug),
              active: Boolean(createdCat.active),
              position: Number(createdCat.position ?? 0),
            };
            snapshot.categoryByNormName.set(batch.catNorm, categoryRecord);
            createdCategoriesCount++;
          }

          const productCodeToUse = hasCodeDuplicate || batch.items.length > 1 ? null : primaryCode;

          // 2b. Produto (sempre rascunho)
          const createdProduct = await this.catalog.createProduct(tenantId, {
            name: primary.name,
            category_id: categoryRecord.id,
            description: primary.description?.trim() || null,
            internal_code: productCodeToUse,
            status: 'draft',
            position: bIdx,
          });
          const productId = String(createdProduct.id);
          createdProductsCount++;

          if (!snapshot.productByCatAndName.has(catNameKey)) {
            snapshot.productByCatAndName.set(catNameKey, { id: productId, name: primary.name });
          }
          const createdIds = createdProductsByNormName.get(batch.nameNorm) ?? [];
          createdIds.push(productId);
          createdProductsByNormName.set(batch.nameNorm, createdIds);

          // 2c. Variações (1 ou múltiplas) + disponibilidade na loja ativa
          let anyAvailable = false;
          for (let vIdx = 0; vIdx < batch.items.length; vIdx++) {
            const it = batch.items[vIdx]!;
            const vCodeRaw = it.internalCode?.trim() || null;
            const vCodeKey = vCodeRaw ? vCodeRaw.toLowerCase() : null;
            const vCodeDuplicate = Boolean(vCodeKey && snapshot.codeOwnerMap.has(vCodeKey));
            const vSku = vCodeDuplicate ? null : vCodeRaw;

            const variantName =
              it.variantName?.trim() || (batch.items.length > 1 ? `Opção ${vIdx + 1}` : 'Padrão');

            const createdVariant = await this.catalog.createVariant(tenantId, productId, {
              name: variantName,
              sku: vSku,
              price_cents: it.priceCents,
              active: true,
              position: vIdx,
            });
            createdVariantsCount++;

            if (vSku) {
              snapshot.codeOwnerMap.set(vSku.toLowerCase(), { id: productId, name: primary.name });
            }

            await this.catalog.availability(tenantId, storeId, productId, String(createdVariant.id), {
              available: it.available,
            });
            if (it.available) anyAvailable = true;
          }

          // 2d. Publicação explícita
          let published = false;
          let publishFailed = false;
          if (input.publishMode === 'publish_available' && anyAvailable) {
            try {
              await this.catalog.publishProduct(tenantId, storeId, productId);
              publishedProductsCount++;
              published = true;
            } catch {
              publishFailed = true;
            }
          }

          for (const it of batch.items) {
            rowResults.push({
              rowNumber: it.rowNumber,
              name: it.name,
              variantName: it.variantName ?? null,
              category: it.category,
              outcome: published ? 'created_published' : 'created_draft',
              productId,
              message: published
                ? batch.items.length > 1
                  ? `Criado com ${batch.items.length} variações e publicado nesta loja.`
                  : 'Criado e publicado nesta loja.'
                : publishFailed
                  ? 'Criado como rascunho. Não foi possível publicar automaticamente; revise no catálogo.'
                  : input.publishMode === 'publish_available' && !anyAvailable
                    ? 'Criado como rascunho (marcado como indisponível na planilha).'
                    : batch.items.length > 1
                      ? `Criado como rascunho com ${batch.items.length} variações.`
                      : 'Criado como rascunho.',
            });
          }
        } catch (rowError) {
          const friendlyMessage =
            rowError instanceof BadRequestException || rowError instanceof ConflictException
              ? rowError.message
              : 'Não foi possível salvar este produto. Revise os dados e tente novamente.';
          for (const it of batch.items) {
            failedRowsCount++;
            rowResults.push({
              rowNumber: it.rowNumber,
              name: it.name,
              variantName: it.variantName ?? null,
              category: it.category,
              outcome: 'failed',
              message: friendlyMessage,
            });
          }
        }
      }

      // 3. Grupos e opções de complementos (quando enviados)
      if (input.modifierGroups && input.modifierGroups.length > 0) {
        for (const groupDraft of input.modifierGroups) {
          try {
            const normGroup = normalizeMenuImportText(groupDraft.name);
            let groupRec = snapshot.groupByNormName.get(normGroup);

            if (!groupRec) {
              const createdGroup = await this.catalog.create('catalog_modifier_groups', tenantId, {
                name: groupDraft.name,
                description: groupDraft.description ?? null,
                min_quantity: groupDraft.minQuantity,
                max_quantity: groupDraft.maxQuantity,
                free_quantity: groupDraft.freeQuantity,
                max_per_option: groupDraft.maxPerOption,
                active: true,
                position: nextGroupPos++,
              });
              groupRec = { id: String(createdGroup.id), name: String(createdGroup.name) };
              snapshot.groupByNormName.set(normGroup, groupRec);
              createdModifierGroupsCount++;

              for (let oIdx = 0; oIdx < groupDraft.options.length; oIdx++) {
                const opt = groupDraft.options[oIdx]!;
                await this.catalog.create('catalog_modifier_options', tenantId, {
                  group_id: groupRec.id,
                  name: opt.name,
                  description: opt.description ?? null,
                  price_cents: opt.priceCents,
                  max_quantity: opt.maxQuantity ?? null,
                  active: opt.active,
                  position: oIdx,
                });
                createdModifierOptionsCount++;
              }
            }

            // Associa grupo aos produtos vinculados (recém-criados ou já existentes)
            const associatedProducts = new Set<string>();
            for (const prodName of groupDraft.linkedProductNames ?? []) {
              const normProd = normalizeMenuImportText(prodName);
              const targets = createdProductsByNormName.get(normProd) ?? [];
              if (targets.length === 0) {
                const existingProd = snapshot.productByNormName.get(normProd);
                if (existingProd) targets.push(existingProd.id);
              }
              for (const pid of targets) {
                if (associatedProducts.has(pid)) continue;
                associatedProducts.add(pid);
                try {
                  await this.catalog.associate(tenantId, pid, groupRec.id);
                  linkedModifierGroupsCount++;
                } catch {
                  // Associação duplicada é ignorada silenciosamente
                }
              }
            }
          } catch (modErr) {
            this.logger.warn(`Não foi possível importar grupo de complementos (${tenantId}).`);
          }
        }
      }

      const finalStatus: 'completed' | 'partial' | 'failed' =
        failedRowsCount === 0
          ? 'completed'
          : createdProductsCount > 0 || skippedRowsCount > 0
            ? 'partial'
            : 'failed';

      const response: MenuImportCommitResponse = {
        importId,
        status: finalStatus,
        idempotentReplay: false,
        duplicatePolicy: input.duplicatePolicy,
        publishMode: input.publishMode,
        summary: {
          totalSubmitted: input.items.length,
          createdCategoriesCount,
          createdProductsCount,
          createdVariantsCount,
          publishedProductsCount,
          createdModifierGroupsCount,
          createdModifierOptionsCount,
          linkedModifierGroupsCount,
          skippedRowsCount,
          failedRowsCount,
        },
        rows: rowResults,
      };

      await this.db
        .from('catalog_menu_imports')
        .update({
          status: finalStatus,
          created_categories_count: createdCategoriesCount,
          created_products_count: createdProductsCount,
          published_products_count: publishedProductsCount,
          skipped_rows_count: skippedRowsCount,
          failed_rows_count: failedRowsCount,
          result_payload: response,
          updated_at: new Date().toISOString(),
        })
        .eq('id', importId)
        .eq('tenant_id', tenantId);

      const { error: auditError } = await this.db.from('audit_logs').insert({
        tenant_id: tenantId,
        user_id: userId,
        action: 'catalog_menu_import',
        entity_type: 'catalog_menu_imports',
        entity_id: importId,
        old_values: null,
        new_values: {
          storeId,
          sourceType: input.sourceType,
          fileName: input.fileName,
          status: finalStatus,
          duplicatePolicy: input.duplicatePolicy,
          publishMode: input.publishMode,
          summary: response.summary,
        },
      });
      if (auditError) {
        this.logger.warn(`Falha ao registrar auditoria de importação (${tenantId}): ${auditError.code}`);
      }

      return response;
    } catch (unexpected) {
      await this.db
        .from('catalog_menu_imports')
        .update({
          status: 'failed',
          created_categories_count: createdCategoriesCount,
          created_products_count: createdProductsCount,
          published_products_count: publishedProductsCount,
          skipped_rows_count: skippedRowsCount,
          failed_rows_count: failedRowsCount,
          updated_at: new Date().toISOString(),
        })
        .eq('id', importId)
        .eq('tenant_id', tenantId);
      throw unexpected;
    }
  }

  async listHistory(tenantId: string, storeId: string): Promise<{ items: MenuImportHistoryItem[] }> {
    const { data, error } = await this.db
      .from('catalog_menu_imports')
      .select(
        'id,source_type,file_name,status,duplicate_policy,publish_mode,total_rows,created_categories_count,created_products_count,published_products_count,skipped_rows_count,failed_rows_count,created_at',
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('created_at', { ascending: false })
      .limit(10);

    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar o histórico de importações.');
    }

    return {
      items: (data ?? []).map((row: any) => ({
        id: String(row.id),
        sourceType: row.source_type,
        fileName: String(row.file_name),
        status: row.status,
        duplicatePolicy: row.duplicate_policy,
        publishMode: row.publish_mode,
        totalRows: Number(row.total_rows ?? 0),
        createdCategoriesCount: Number(row.created_categories_count ?? 0),
        createdProductsCount: Number(row.created_products_count ?? 0),
        publishedProductsCount: Number(row.published_products_count ?? 0),
        skippedRowsCount: Number(row.skipped_rows_count ?? 0),
        failedRowsCount: Number(row.failed_rows_count ?? 0),
        createdAt: String(row.created_at),
      })),
    };
  }
}

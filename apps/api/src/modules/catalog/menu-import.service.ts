import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  Optional,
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
  type MenuImportCommitStructuredResult,
  type MenuImportCsvTemplateKind,
  type MenuImportDuplicateInfo,
  type MenuImportHistoryItem,
  type MenuImportPizzaDivision,
  type MenuImportPreviewCombo,
  type MenuImportPreviewModifierGroup,
  type MenuImportPreviewPizza,
  type MenuImportPreviewResponse,
  type MenuImportPreviewRow,
  type MenuImportRowIssue,
  type MenuImportStructuredAccess,
} from '@saas/contracts';
import { hasPermission, Permissions } from '@saas/permissions';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { CatalogService } from './catalog.service.js';
import { CommercialScopeService, type CommercialActor } from './commercial-scope.js';
import { PizzasService } from './pizzas.service.js';
import { CombosService } from './combos.service.js';
import {
  generateMenuImportXlsxTemplate,
  parseMenuXlsxWorkbook,
  type ParsedXlsxSheet,
} from './menu-xlsx-reader.js';
import {
  MenuMediaExtractorService,
  type UploadedMediaFile,
} from './menu-media-extractor.service.js';
import {
  detectPizzeriaStructuredNotice,
  isComboTableHeaders,
  isPizzaTableHeaders,
  parseCombosTable,
  parsePizzasTable,
  resolveComboComponent,
} from './menu-structured-parser.js';

function deterministicUuid(seed: string): string {
  const bytes = createHash('sha256').update(seed).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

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
];

@Injectable()
export class MenuImportService {
  private readonly logger = new Logger(MenuImportService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly catalog: CatalogService,
    @Optional() private readonly mediaExtractor?: MenuMediaExtractorService,
    @Optional() private readonly pizzasService?: PizzasService,
    @Optional() private readonly combosService?: CombosService,
    @Optional() private readonly commercialScope?: CommercialScopeService,
  ) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  private async resolveStructuredAccess(actor?: CommercialActor): Promise<MenuImportStructuredAccess> {
    if (!actor) {
      return { canImportPizzas: true, canImportCombos: true };
    }
    const roleAllowed = hasPermission(actor.role as any, Permissions.CATALOG_COMMERCIAL_MANAGE);
    if (!roleAllowed) {
      return {
        canImportPizzas: false,
        canImportCombos: false,
        reason:
          'Somente administradores com acesso a todas as lojas podem importar pizzas fracionadas e combos. Você pode continuar importando produtos simples normalmente.',
      };
    }
    const tenantWide = this.commercialScope
      ? await this.commercialScope.hasTenantWideScope(actor)
      : true;
    if (!tenantWide) {
      return {
        canImportPizzas: false,
        canImportCombos: false,
        reason:
          'Pizzas fracionadas e combos afetam todas as unidades e exigem acesso a todas as lojas da empresa. Você pode continuar importando produtos simples normalmente.',
      };
    }
    return { canImportPizzas: true, canImportCombos: true };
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

  getTemplateCsv(kind: MenuImportCsvTemplateKind = 'products'): { filename: string; content: string } {
    const filename =
      kind === 'pizzas'
        ? 'modelo-pizzas-pedehub.csv'
        : kind === 'combos'
          ? 'modelo-combos-pedehub.csv'
          : 'modelo-cardapio-pedehub.csv';
    return {
      filename,
      content: generateMenuImportCsvTemplate(kind),
    };
  }

  getTemplateXlsx(): { filename: string; buffer: Buffer } {
    return {
      filename: 'modelo-cardapio-pedehub.xlsx',
      buffer: generateMenuImportXlsxTemplate(),
    };
  }

  private async loadTenantCatalogSnapshot(tenantId: string) {
    const [categoriesRes, productsRes, variantsRes, groupsRes, flavorsRes] = await Promise.all([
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
        .select('id,product_id,name,sku,active,position')
        .eq('tenant_id', tenantId)
        .limit(5000),
      this.db
        .from('catalog_modifier_groups')
        .select('id,name,active,position')
        .eq('tenant_id', tenantId)
        .limit(1000),
      this.db
        .from('catalog_pizza_flavors')
        .select('id,name,active')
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
      name?: string | null;
      sku: string | null;
      active?: boolean;
      position?: number;
    }>;
    const groups = (groupsRes?.data ?? []) as Array<{
      id: string;
      name: string;
      active: boolean;
      position: number;
    }>;
    const flavors = (flavorsRes?.error ? [] : (flavorsRes?.data ?? [])) as Array<{
      id: string;
      name: string;
      active?: boolean;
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

    const productByCatAndName = new Map<string, { id: string; name: string; kind?: string }>();
    const productByNormName = new Map<string, { id: string; name: string; kind?: string }>();
    const codeOwnerMap = new Map<string, { id: string; name: string }>();

    for (const prod of products) {
      const cat = categoryById.get(prod.category_id);
      const catNorm = cat ? normalizeMenuImportText(cat.name) : '';
      const prodNorm = normalizeMenuImportText(prod.name);
      const prodEntry = { id: prod.id, name: prod.name, kind: prod.product_kind };
      if (catNorm && prodNorm) {
        const key = `${catNorm}::${prodNorm}`;
        if (!productByCatAndName.has(key)) {
          productByCatAndName.set(key, prodEntry);
        }
      }
      if (prodNorm && !productByNormName.has(prodNorm)) {
        productByNormName.set(prodNorm, prodEntry);
      }
      if (prod.internal_code && prod.internal_code.trim()) {
        codeOwnerMap.set(prod.internal_code.trim().toLowerCase(), {
          id: prod.id,
          name: prod.name,
        });
      }
    }

    const productNameById = new Map(products.map((p) => [p.id, p.name]));
    const defaultVariantByProductId = new Map<string, { id: string; name: string }>();
    const variantByProductAndName = new Map<string, { id: string; name: string }>();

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
      if (variant.active !== false) {
        const vName = (variant.name || 'Padrão').trim();
        if (!defaultVariantByProductId.has(variant.product_id)) {
          defaultVariantByProductId.set(variant.product_id, { id: variant.id, name: vName });
        }
        const vNorm = normalizeMenuImportText(vName);
        if (vNorm) {
          variantByProductAndName.set(`${variant.product_id}::${vNorm}`, {
            id: variant.id,
            name: vName,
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

    const flavorByNormName = new Map<string, { id: string; name: string }>();
    for (const flv of flavors) {
      const norm = normalizeMenuImportText(flv.name);
      if (norm && !flavorByNormName.has(norm)) {
        flavorByNormName.set(norm, { id: flv.id, name: flv.name });
      }
    }

    return {
      categoryByNormName,
      existingSlugs,
      maxCategoryPos,
      productByCatAndName,
      productByNormName,
      codeOwnerMap,
      defaultVariantByProductId,
      variantByProductAndName,
      groupByNormName,
      maxGroupPos,
      flavorByNormName,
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
        productRulesByNorm: Map<
          string,
          {
            productName: string;
            minQuantity: number;
            maxQuantity: number;
            freeQuantity: number;
          }
        >;
        optionNorms: Set<string>;
        options: Array<{ name: string; priceCents: number; active: boolean }>;
        warnings: string[];
      }
    >();

    for (const row of sheet.rows) {
      const groupName = (row.values[colGroup] ?? '').trim();
      const optionName = (row.values[colOption] ?? '').trim();
      if (groupName.length < 2 || optionName.length < 2) continue;

      const reqRaw = colRequired !== undefined ? (row.values[colRequired] ?? '') : '';
      const required = parseMenuImportAvailability(reqRaw).value && Boolean(reqRaw.trim());
      const minRaw = colMin !== undefined ? Number(row.values[colMin] ?? 0) : required ? 1 : 0;
      const maxRaw = colMax !== undefined ? Number(row.values[colMax] ?? 1) : 1;
      const freeRaw = colFree !== undefined ? Number(row.values[colFree] ?? 0) : 0;

      const rowMin = Number.isFinite(minRaw) ? Math.max(0, Math.min(100, Math.trunc(minRaw))) : 0;
      const rowMax = Number.isFinite(maxRaw)
        ? Math.max(Math.max(1, rowMin), Math.min(100, Math.trunc(maxRaw)))
        : Math.max(1, rowMin);
      const rowFree = Number.isFinite(freeRaw)
        ? Math.max(0, Math.min(rowMax, Math.trunc(freeRaw)))
        : 0;

      const normGroup = normalizeMenuImportText(groupName);
      let entry = grouped.get(normGroup);
      if (!entry) {
        entry = {
          name: groupName.slice(0, 120),
          required: required || rowMin > 0,
          minQuantity: rowMin,
          maxQuantity: rowMax,
          freeQuantity: rowFree,
          maxPerOption: 1,
          linkedProducts: new Set<string>(),
          productRulesByNorm: new Map(),
          optionNorms: new Set(),
          options: [],
          warnings: [],
        };
        grouped.set(normGroup, entry);
      }

      const normOpt = normalizeMenuImportText(optionName);
      if (!entry.optionNorms.has(normOpt)) {
        entry.optionNorms.add(normOpt);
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
      }

      if (colProducts !== undefined) {
        const rawProds = (row.values[colProducts] ?? '').trim();
        if (rawProds) {
          for (const part of rawProds.split(/[;,|]/)) {
            const p = part.trim();
            if (p.length >= 2) {
              const prodLabel = p.slice(0, 120);
              entry.linkedProducts.add(prodLabel);
              const differsFromDefault =
                rowMin !== entry.minQuantity ||
                rowMax !== entry.maxQuantity ||
                rowFree !== entry.freeQuantity;
              const normP = normalizeMenuImportText(prodLabel);
              if (differsFromDefault && !entry.productRulesByNorm.has(normP)) {
                entry.productRulesByNorm.set(normP, {
                  productName: prodLabel,
                  minQuantity: rowMin,
                  maxQuantity: rowMax,
                  freeQuantity: rowFree,
                });
              }
            }
          }
        }
      }
    }

    let seq = 1;
    const result: MenuImportPreviewModifierGroup[] = [];
    for (const [normKey, entry] of grouped.entries()) {
      if (entry.options.length === 0) continue;
      const productRules = [...entry.productRulesByNorm.values()];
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
        ...(productRules.length > 0 ? { productRules } : {}),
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
    actor?: CommercialActor,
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
    let pizzasSheet: ParsedXlsxSheet | null = null;
    let combosSheet: ParsedXlsxSheet | null = null;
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
      pizzasSheet = wb.pizzasSheet;
      combosSheet = wb.combosSheet;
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

    // Detecta CSV ou aba principal que já está no formato estruturado de Pizzas ou Combos
    const mainIsPizzaTable = headers.length > 0 && isPizzaTableHeaders(headers);
    const mainIsComboTable = !mainIsPizzaTable && headers.length > 0 && isComboTableHeaders(headers);
    if (mainIsPizzaTable && !pizzasSheet) {
      pizzasSheet = {
        name: selectedSheet ?? 'Pizzas',
        headers,
        rows,
        formulaWithoutValueCount: 0,
      };
      rows = [];
    } else if (mainIsComboTable && !combosSheet) {
      combosSheet = {
        name: selectedSheet ?? 'Combos',
        headers,
        rows,
        formulaWithoutValueCount: 0,
      };
      rows = [];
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

    const parsedPizzas = pizzasSheet
      ? parsePizzasTable(pizzasSheet.headers, pizzasSheet.rows, snapshot)
      : { pizzas: [], newCategories: [] };
    const parsedCombos = combosSheet
      ? parseCombosTable(
          combosSheet.headers,
          combosSheet.rows,
          snapshot,
          previewRows,
          parsedPizzas.pizzas,
        )
      : { combos: [], newCategories: [] };

    for (const extraCat of [...parsedPizzas.newCategories, ...parsedCombos.newCategories]) {
      const catNorm = normalizeMenuImportText(extraCat);
      if (catNorm && !newCategoriesMap.has(catNorm)) {
        newCategoriesMap.set(catNorm, extraCat);
      }
    }

    const structuredAccess = await this.resolveStructuredAccess(actor);
    const structuredNotice = detectPizzeriaStructuredNotice(
      previewRows,
      parsedPizzas.pizzas.length,
    );

    const readyRows = previewRows.filter((r) => r.status === 'ready').length;
    const duplicateRows = previewRows.filter((r) => r.status === 'duplicate').length;
    const errorRows = previewRows.filter((r) => r.status === 'error').length;
    const newCategories = [...newCategoriesMap.values()];
    const pizzaFlavorsCount = parsedPizzas.pizzas.reduce((acc, p) => acc + p.flavors.length, 0);

    return {
      sourceType,
      fileName: safeFileName,
      fileHash,
      delimiter,
      ...(sheets ? { sheets, selectedSheet } : {}),
      headers,
      sampleValues,
      mapping,
      unmappedHeaders: mainIsPizzaTable || mainIsComboTable ? [] : unmappedHeaders,
      unsupportedColumnsNotice: mainIsPizzaTable || mainIsComboTable ? [] : unsupportedColumnsNotice,
      limitationsNotice: [...MENU_IMPORT_LIMITATIONS_NOTICE],
      ...(modifierGroups.length > 0 ? { modifierGroups } : {}),
      ...(parsedPizzas.pizzas.length > 0 ? { pizzas: parsedPizzas.pizzas } : {}),
      ...(parsedCombos.combos.length > 0 ? { combos: parsedCombos.combos } : {}),
      structuredAccess,
      ...(structuredNotice ? { structuredNotice } : {}),
      summary: {
        totalRows: previewRows.length,
        readyRows,
        duplicateRows,
        errorRows,
        newCategoriesCount: newCategories.length,
        newCategories,
        uniqueProductsCount: uniqueProductsSet.size,
        modifierGroupsCount: modifierGroups.length,
        pizzasCount: parsedPizzas.pizzas.length,
        readyPizzasCount: parsedPizzas.pizzas.filter((p) => p.status === 'ready').length,
        pizzaFlavorsCount,
        combosCount: parsedCombos.combos.length,
        readyCombosCount: parsedCombos.combos.filter((c) => c.status === 'ready').length,
      },
      rows: previewRows,
    };
  }

  async previewMedia(
    tenantId: string,
    file: UploadedMediaFile | undefined,
    externalProcessingConsent: boolean,
    actor?: CommercialActor,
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

    // Converte pizzas extraídas de foto/PDF em MenuImportPreviewPizza[]
    let mediaPizzaSeq = 1;
    const mediaPizzas: MenuImportPreviewPizza[] = (extracted.pizzas ?? []).map((p) => {
      const category = (p.category || 'Pizzas').trim().slice(0, 120);
      const name = (p.name || 'Pizza').trim().slice(0, 120);
      const sizes = p.sizes.map((s) => ({
        name: s.name.trim().slice(0, 80),
        slices: s.slices ?? null,
        diameterCm: null,
        divisions: (s.divisions && s.divisions.length > 0
          ? s.divisions.filter((d): d is MenuImportPizzaDivision => d === 1 || d === 2 || d === 3 || d === 4)
          : [1, 2]) as MenuImportPizzaDivision[],
      }));
      const flavors = p.flavors.map((f) => {
        const existing = snapshot.flavorByNormName.get(normalizeMenuImportText(f.name));
        const pricesBySize: Record<string, number | null> = {};
        for (const sz of sizes) {
          const raw = f.pricesBySize[sz.name] ?? '';
          pricesBySize[sz.name] = raw ? parseMenuImportPriceToCents(raw) : null;
        }
        return {
          name: f.name.trim().slice(0, 120),
          description: f.description?.trim().slice(0, 400) || null,
          pricesBySize,
          existingFlavorId: existing?.id ?? null,
          willReuseFlavor: Boolean(existing),
        };
      });

      const errors: Array<{ field: string; message: string }> = [];
      const warnings: string[] = [];
      if (sizes.length === 0) {
        errors.push({ field: 'sizes', message: 'Nenhum tamanho foi identificado. Informe ao menos um tamanho.' });
      }
      if (flavors.length === 0) {
        errors.push({ field: 'flavors', message: 'Nenhum sabor foi identificado. Informe ao menos um sabor.' });
      }
      for (const sz of sizes) {
        if (!flavors.some((f) => typeof f.pricesBySize[sz.name] === 'number')) {
          errors.push({
            field: `size:${sz.name}`,
            message: `Informe o preço de pelo menos um sabor no tamanho "${sz.name}".`,
          });
        }
      }
      if (p.uncertainFields && p.uncertainFields.length > 0) {
        warnings.push('Confira os campos destacados antes de confirmar.');
      }

      const catNorm = normalizeMenuImportText(category);
      const willCreateCategory = Boolean(catNorm && !snapshot.categoryByNormName.has(catNorm));
      if (willCreateCategory && category.length >= 2 && !newCategoriesMap.has(catNorm)) {
        newCategoriesMap.set(catNorm, category);
      }

      const catNameKey = `${catNorm}::${normalizeMenuImportText(name)}`;
      const existingProd = snapshot.productByCatAndName.get(catNameKey);
      const duplicate: MenuImportDuplicateInfo | null = existingProd
        ? {
            reason: 'existing_name_in_category',
            message: `Já existe um item "${existingProd.name}" nesta categoria.`,
            existingProductId: existingProd.id,
            existingProductName: existingProd.name,
          }
        : null;

      return {
        id: `media-pizza-${mediaPizzaSeq++}`,
        category,
        name,
        description: null,
        available: true,
        pricingPolicy: p.pricingPolicy === 'proportional' ? 'proportional' : 'highest',
        sizes,
        flavors,
        status: errors.length > 0 ? 'error' : duplicate ? 'duplicate' : 'ready',
        errors,
        warnings,
        uncertainFields: p.uncertainFields ?? [],
        duplicate,
        willCreateCategory,
      };
    });

    // Converte combos extraídos de foto/PDF em MenuImportPreviewCombo[]
    const importedSimpleKeys = new Set(
      previewRows
        .filter((r) => r.status !== 'error' && r.name.length >= 2)
        .map((r) => normalizeMenuImportText(r.name)),
    );
    const importedPizzaNames = new Set(mediaPizzas.map((p) => normalizeMenuImportText(p.name)));

    let mediaComboSeq = 1;
    const mediaCombos: MenuImportPreviewCombo[] = (extracted.combos ?? [])
      .filter((c) => c.name.trim().length >= 2)
      .map((c) => {
        const category = (c.category || 'Combos').trim().slice(0, 120);
        const name = c.name.trim().slice(0, 120);
        const basePriceCents = c.basePriceRaw ? (parseMenuImportPriceToCents(c.basePriceRaw) ?? 0) : 0;
        const pricingMode = c.pricingMode ?? 'fixed';
        let hasUnsupportedPizzaComponent = false;
        const errors: Array<{ field: string; message: string }> = [];
        const warnings: string[] = [];

        const groups = c.groups
          .filter((g) => g.items.length > 0)
          .map((g) => ({
            name: (g.name || 'Itens').trim().slice(0, 120),
            kind: g.kind,
            minQuantity: g.kind === 'fixed' ? 1 : Math.max(0, Math.min(20, g.minQuantity ?? 1)),
            maxQuantity: g.kind === 'fixed' ? 1 : Math.max(1, Math.min(20, g.maxQuantity ?? 1)),
            items: g.items.map((it, iIdx) => {
              const resolved = resolveComboComponent(
                it.productName,
                it.variantName,
                snapshot,
                importedSimpleKeys,
                importedPizzaNames,
              );
              if (resolved.resolutionStatus === 'unsupported_pizza') {
                hasUnsupportedPizzaComponent = true;
                errors.push({
                  field: `item:${it.productName}`,
                  message: `O item "${it.productName}" é uma pizza. Combos com pizza ainda exigem ajuste manual depois no catálogo.`,
                });
              } else if (resolved.resolutionStatus === 'not_found') {
                errors.push({
                  field: `item:${it.productName}`,
                  message: `O produto "${it.productName}" não foi encontrado nesta leitura nem no catálogo atual.`,
                });
              }
              return {
                productName: it.productName.trim().slice(0, 120),
                variantName: it.variantName?.trim().slice(0, 120) || null,
                ...resolved,
                quantity: g.kind === 'choice' ? 1 : Math.max(1, Math.min(20, it.quantity ?? 1)),
                surchargeCents:
                  pricingMode === 'fixed'
                    ? 0
                    : it.surchargeRaw
                      ? (parseMenuImportPriceToCents(it.surchargeRaw) ?? 0)
                      : 0,
                isDefault: iIdx === 0,
              };
            }),
          }));

        if (groups.length === 0) {
          errors.push({ field: 'groups', message: 'Adicione pelo menos uma etapa ao combo.' });
        }
        if (hasUnsupportedPizzaComponent) {
          warnings.push(
            'Combos que incluem pizzas ainda exigem ajuste manual depois no catálogo.',
          );
        }

        const catNorm = normalizeMenuImportText(category);
        const willCreateCategory = Boolean(catNorm && !snapshot.categoryByNormName.has(catNorm));
        if (willCreateCategory && category.length >= 2 && !newCategoriesMap.has(catNorm)) {
          newCategoriesMap.set(catNorm, category);
        }

        const catNameKey = `${catNorm}::${normalizeMenuImportText(name)}`;
        const existingProd = snapshot.productByCatAndName.get(catNameKey);
        const duplicate: MenuImportDuplicateInfo | null = existingProd
          ? {
              reason: 'existing_name_in_category',
              message: `Já existe um item "${existingProd.name}" nesta categoria.`,
              existingProductId: existingProd.id,
              existingProductName: existingProd.name,
            }
          : null;

        return {
          id: `media-combo-${mediaComboSeq++}`,
          category,
          name,
          description: null,
          available: true,
          pricingMode,
          basePriceCents,
          discountValue: 0,
          groups,
          status: errors.length > 0 ? 'error' : duplicate ? 'duplicate' : 'ready',
          errors,
          warnings,
          uncertainFields: c.uncertainFields ?? [],
          duplicate,
          willCreateCategory,
          hasUnsupportedPizzaComponent,
        };
      });

    const structuredAccess = await this.resolveStructuredAccess(actor);
    const structuredNotice = detectPizzeriaStructuredNotice(previewRows, mediaPizzas.length);

    const readyRows = previewRows.filter((r) => r.status === 'ready').length;
    const duplicateRows = previewRows.filter((r) => r.status === 'duplicate').length;
    const errorRows = previewRows.filter((r) => r.status === 'error').length;
    const newCategories = [...newCategoriesMap.values()];
    const pizzaFlavorsCount = mediaPizzas.reduce((acc, p) => acc + p.flavors.length, 0);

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
      ...(mediaPizzas.length > 0 ? { pizzas: mediaPizzas } : {}),
      ...(mediaCombos.length > 0 ? { combos: mediaCombos } : {}),
      structuredAccess,
      ...(structuredNotice ? { structuredNotice } : {}),
      summary: {
        totalRows: previewRows.length,
        readyRows,
        duplicateRows,
        errorRows,
        newCategoriesCount: newCategories.length,
        newCategories,
        uniqueProductsCount: uniqueProductsSet.size,
        modifierGroupsCount: modifierGroups.length,
        pizzasCount: mediaPizzas.length,
        readyPizzasCount: mediaPizzas.filter((p) => p.status === 'ready').length,
        pizzaFlavorsCount,
        combosCount: mediaCombos.length,
        readyCombosCount: mediaCombos.filter((c) => c.status === 'ready').length,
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
    actorRole?: string,
  ): Promise<MenuImportCommitResponse> {
    const parsed = menuImportCommitRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new BadRequestException(issue?.message || 'Os dados da importação são inválidos.');
    }
    const input: MenuImportCommitRequest = parsed.data;
    const actor: CommercialActor = {
      tenantId,
      storeId,
      userId,
      role: actorRole ?? 'owner',
    };

    const hasPizzas = Boolean(input.pizzas && input.pizzas.length > 0);
    const hasCombos = Boolean(input.combos && input.combos.length > 0);
    if (hasPizzas || hasCombos) {
      const access = await this.resolveStructuredAccess(actorRole ? actor : undefined);
      if (!access.canImportPizzas || !access.canImportCombos) {
        throw new ForbiddenException(
          access.reason ||
            'Somente administradores com acesso a todas as lojas podem importar pizzas fracionadas e combos.',
        );
      }
      if (hasPizzas && !this.pizzasService) {
        throw new InternalServerErrorException('Serviço de pizzas indisponível no momento.');
      }
      if (hasCombos && !this.combosService) {
        throw new InternalServerErrorException('Serviço de combos indisponível no momento.');
      }
    }

    const totalSubmitted =
      input.items.length + (input.pizzas?.length ?? 0) + (input.combos?.length ?? 0);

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
        total_rows: totalSubmitted,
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
          ...(Array.isArray(storedPayload.pizzaResults)
            ? { pizzaResults: storedPayload.pizzaResults }
            : {}),
          ...(Array.isArray(storedPayload.comboResults)
            ? { comboResults: storedPayload.comboResults }
            : {}),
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
    let createdPizzasCount = 0;
    let publishedPizzasCount = 0;
    let createdPizzaFlavorsCount = 0;
    let reusedPizzaFlavorsCount = 0;
    let createdCombosCount = 0;
    let publishedCombosCount = 0;
    let skippedStructuredCount = 0;
    let failedStructuredCount = 0;
    let skippedRowsCount = 0;
    let failedRowsCount = 0;
    const rowResults: MenuImportCommitRowResult[] = [];
    const pizzaResults: MenuImportCommitStructuredResult[] = [];
    const comboResults: MenuImportCommitStructuredResult[] = [];
    const createdProductsByNormName = new Map<string, string[]>();
    const createdSimpleForCombos = new Map<
      string,
      { productId: string; defaultVariantId: string; variantByNormName: Map<string, string> }
    >();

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
          let firstVariantId: string | null = null;
          const batchVariantsByNorm = new Map<string, string>();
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
            const variantId = String(createdVariant.id);
            createdVariantsCount++;
            if (!firstVariantId) firstVariantId = variantId;
            batchVariantsByNorm.set(normalizeMenuImportText(variantName), variantId);

            if (vSku) {
              snapshot.codeOwnerMap.set(vSku.toLowerCase(), { id: productId, name: primary.name });
            }

            await this.catalog.availability(tenantId, storeId, productId, variantId, {
              available: it.available,
            });
            if (it.available) anyAvailable = true;
          }

          if (firstVariantId && !createdSimpleForCombos.has(batch.nameNorm)) {
            createdSimpleForCombos.set(batch.nameNorm, {
              productId,
              defaultVariantId: firstVariantId,
              variantByNormName: batchVariantsByNorm,
            });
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

            // Associa grupo aos produtos vinculados (recém-criados ou já existentes),
            // aplicando regras específicas por produto (MVP-17.4) quando informadas
            const rulesByNormProd = new Map(
              (groupDraft.productRules ?? []).map((pr) => [
                normalizeMenuImportText(pr.productName),
                pr,
              ]),
            );
            const associatedProducts = new Set<string>();
            for (const prodName of groupDraft.linkedProductNames ?? []) {
              const normProd = normalizeMenuImportText(prodName);
              const targets = createdProductsByNormName.get(normProd) ?? [];
              if (targets.length === 0) {
                const existingProd = snapshot.productByNormName.get(normProd);
                if (existingProd) targets.push(existingProd.id);
              }
              const productRule = rulesByNormProd.get(normProd);
              const initialRules = productRule
                ? {
                    ...(productRule.minQuantity !== undefined
                      ? { min_quantity: productRule.minQuantity }
                      : {}),
                    ...(productRule.maxQuantity !== undefined
                      ? { max_quantity: productRule.maxQuantity }
                      : {}),
                    ...(productRule.freeQuantity !== undefined
                      ? { free_quantity: productRule.freeQuantity }
                      : {}),
                    ...(productRule.maxPerOption !== undefined
                      ? { max_per_option: productRule.maxPerOption }
                      : {}),
                  }
                : undefined;
              for (const pid of targets) {
                if (associatedProducts.has(pid)) continue;
                associatedProducts.add(pid);
                try {
                  await this.catalog.associate(tenantId, pid, groupRec.id, initialRules);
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

      // 4. Pizzas fracionadas (quando enviadas)
      if (input.pizzas && input.pizzas.length > 0 && this.pizzasService) {
        for (let pIdx = 0; pIdx < input.pizzas.length; pIdx++) {
          const pizza = input.pizzas[pIdx]!;
          const catNorm = normalizeMenuImportText(pizza.category);
          const nameNorm = normalizeMenuImportText(pizza.name);
          const catNameKey = `${catNorm}::${nameNorm}`;
          const effectivePolicy = pizza.duplicateResolution ?? input.duplicatePolicy;

          if (snapshot.productByCatAndName.has(catNameKey) && effectivePolicy === 'skip') {
            skippedStructuredCount++;
            pizzaResults.push({
              id: pizza.id,
              kind: 'pizza',
              name: pizza.name,
              category: pizza.category,
              outcome: 'skipped_duplicate',
              message: 'Ignorada porque já existe uma pizza com este nome nesta categoria.',
            });
            continue;
          }

          try {
            // 4a. Categoria (cria com default_product_kind: 'pizza' se não existir)
            let categoryRecord = snapshot.categoryByNormName.get(catNorm);
            if (!categoryRecord) {
              const slug = this.allocateUniqueCategorySlug(pizza.category, snapshot.existingSlugs);
              const createdCat = await this.catalog.create('catalog_categories', tenantId, {
                name: pizza.category,
                slug,
                active: true,
                position: nextCategoryPos++,
                default_product_kind: 'pizza',
              });
              categoryRecord = {
                id: String(createdCat.id),
                name: String(createdCat.name),
                slug: String(createdCat.slug),
                active: Boolean(createdCat.active),
                position: Number(createdCat.position ?? 0),
              };
              snapshot.categoryByNormName.set(catNorm, categoryRecord);
              createdCategoriesCount++;
            }

            // 4b. Sabores (reutiliza existentes por nome normalizado sem sobrescrever)
            const flavorIdByNorm = new Map<string, string>();
            for (const flv of pizza.flavors) {
              const fNorm = normalizeMenuImportText(flv.name);
              const existing = snapshot.flavorByNormName.get(fNorm);
              if (existing) {
                flavorIdByNorm.set(fNorm, existing.id);
                reusedPizzaFlavorsCount++;
              } else {
                const newFlavorId = deterministicUuid(
                  `${tenantId}:${input.idempotencyKey}:flavor:${fNorm}`,
                );
                await this.pizzasService.saveFlavor(actor, newFlavorId, {
                  name: flv.name,
                  description: flv.description ?? null,
                  active: true,
                });
                snapshot.flavorByNormName.set(fNorm, { id: newFlavorId, name: flv.name });
                flavorIdByNorm.set(fNorm, newFlavorId);
                createdPizzaFlavorsCount++;
              }
            }

            // 4c. Cria rascunho de pizza com requestId determinístico (idempotente)
            const pizzaRequestId = deterministicUuid(
              `${tenantId}:${input.idempotencyKey}:pizza:${pIdx}:${pizza.id}`,
            );
            const createdDraft = await this.pizzasService.create(actor, {
              name: pizza.name,
              categoryId: categoryRecord.id,
              description: pizza.description ?? null,
              requestId: pizzaRequestId,
            });
            const productId = String(createdDraft.productId);
            const expectedRevision = Number(createdDraft.revision ?? 0);

            // 4d. Monta definição de tamanhos × sabores
            const sizesPayload = pizza.sizes.map((sz, sIdx) => {
              const sizeSeed = `${tenantId}:${input.idempotencyKey}:pizza:${pIdx}:size:${sIdx}:${normalizeMenuImportText(sz.name)}`;
              const sizeId = deterministicUuid(`${sizeSeed}:id`);
              const variantId = deterministicUuid(`${sizeSeed}:variant`);
              const flavorsForSize = pizza.flavors
                .filter((flv) => typeof flv.pricesBySize[sz.name] === 'number')
                .map((flv) => ({
                  flavorId: flavorIdByNorm.get(normalizeMenuImportText(flv.name))!,
                  priceCents: flv.pricesBySize[sz.name] as number,
                  recipeVariantId: null,
                }));
              return {
                id: sizeId,
                variantId,
                name: sz.name,
                description: null,
                diameterCm: sz.diameterCm ?? null,
                slices: sz.slices ?? null,
                divisions: sz.divisions,
                modifierProductId: null,
                modifierGroupIds: [] as string[],
                flavors: flavorsForSize,
              };
            });

            const shouldPublish = input.publishMode === 'publish_available' && pizza.available;
            await this.pizzasService.save(
              actor,
              productId,
              {
                expectedRevision,
                name: pizza.name,
                categoryId: categoryRecord.id,
                description: pizza.description ?? null,
                sizes: sizesPayload,
              },
              shouldPublish,
            );

            // 4e. Configura regra de cobrança e disponibilidade na loja ativa
            await this.pizzasService.store(actor, productId, {
              expectedRevision: 0,
              available: pizza.available,
              pricingPolicy: pizza.pricingPolicy,
              unavailableSizeIds: [],
              unavailableFlavorIds: [],
              prices: [],
            });

            createdPizzasCount++;
            if (shouldPublish) publishedPizzasCount++;
            if (!snapshot.productByCatAndName.has(catNameKey)) {
              snapshot.productByCatAndName.set(catNameKey, {
                id: productId,
                name: pizza.name,
                kind: 'pizza',
              });
            }

            pizzaResults.push({
              id: pizza.id,
              kind: 'pizza',
              name: pizza.name,
              category: pizza.category,
              outcome: shouldPublish ? 'created_published' : 'created_draft',
              productId,
              message: shouldPublish
                ? `Pizza criada com ${pizza.sizes.length} tamanho(s) e ${pizza.flavors.length} sabor(es) e publicada nesta loja.`
                : `Pizza criada como rascunho com ${pizza.sizes.length} tamanho(s) e ${pizza.flavors.length} sabor(es).`,
            });
          } catch (pizzaErr) {
            failedStructuredCount++;
            const friendly =
              pizzaErr instanceof BadRequestException ||
              pizzaErr instanceof ConflictException ||
              pizzaErr instanceof ForbiddenException
                ? pizzaErr.message
                : 'Não foi possível salvar esta pizza. Revise tamanhos, sabores e preços e tente novamente.';
            pizzaResults.push({
              id: pizza.id,
              kind: 'pizza',
              name: pizza.name,
              category: pizza.category,
              outcome: 'failed',
              message: friendly,
            });
          }
        }
      }

      // 5. Combos (quando enviados)
      if (input.combos && input.combos.length > 0 && this.combosService) {
        for (let cIdx = 0; cIdx < input.combos.length; cIdx++) {
          const combo = input.combos[cIdx]!;
          const catNorm = normalizeMenuImportText(combo.category);
          const nameNorm = normalizeMenuImportText(combo.name);
          const catNameKey = `${catNorm}::${nameNorm}`;
          const effectivePolicy = combo.duplicateResolution ?? input.duplicatePolicy;

          if (snapshot.productByCatAndName.has(catNameKey) && effectivePolicy === 'skip') {
            skippedStructuredCount++;
            comboResults.push({
              id: combo.id,
              kind: 'combo',
              name: combo.name,
              category: combo.category,
              outcome: 'skipped_duplicate',
              message: 'Ignorado porque já existe um combo ou produto com este nome nesta categoria.',
            });
            continue;
          }

          try {
            // 5a. Resolve todos os componentes (lote atual primeiro, depois catálogo existente)
            const resolvedGroups: Array<{
              name: string;
              kind: 'fixed' | 'choice';
              minQuantity: number;
              maxQuantity: number;
              items: Array<{
                componentProductId: string;
                componentVariantId: string;
                componentKind: 'simple' | 'pizza';
                quantity: number;
                surchargeCents: number;
                maxPicks?: number | null;
                isDefault: boolean;
                modifiersIncluded: boolean;
              }>;
            }> = [];

            for (const grp of combo.groups) {
              const resolvedItems = grp.items.map((it) => {
                if (it.componentKind === 'pizza' || it.resolutionStatus === 'unsupported_pizza') {
                  throw new BadRequestException(
                    `O item "${it.productName}" é uma pizza. Combos com pizza ainda exigem ajuste manual depois no catálogo.`,
                  );
                }

                const pNorm = normalizeMenuImportText(it.productName);
                const vNorm = it.variantName ? normalizeMenuImportText(it.variantName) : '';
                let compProductId = it.resolvedProductId ?? null;
                let compVariantId = it.resolvedVariantId ?? null;

                const fromBatch = createdSimpleForCombos.get(pNorm);
                if (fromBatch) {
                  compProductId = fromBatch.productId;
                  compVariantId =
                    (vNorm ? fromBatch.variantByNormName.get(vNorm) : undefined) ??
                    fromBatch.defaultVariantId;
                } else if (!compProductId || !compVariantId) {
                  const existingProd = snapshot.productByNormName.get(pNorm);
                  if (existingProd && (!existingProd.kind || existingProd.kind === 'simple')) {
                    compProductId = existingProd.id;
                    const vRec =
                      (vNorm
                        ? snapshot.variantByProductAndName.get(`${existingProd.id}::${vNorm}`)
                        : undefined) ?? snapshot.defaultVariantByProductId.get(existingProd.id);
                    compVariantId = vRec?.id ?? null;
                  }
                }

                if (!compProductId || !compVariantId) {
                  throw new BadRequestException(
                    `O produto "${it.productName}" não foi encontrado no catálogo para montar o combo.`,
                  );
                }

                return {
                  componentProductId: compProductId,
                  componentVariantId: compVariantId,
                  quantity: grp.kind === 'choice' ? 1 : it.quantity,
                  surchargeCents: combo.pricingMode === 'fixed' ? 0 : it.surchargeCents,
                  maxPicks: grp.kind === 'choice' ? 1 : null,
                  componentKind: 'simple' as const,
                  isDefault: it.isDefault,
                  modifiersIncluded: true,
                };
              });

              resolvedGroups.push({
                name: grp.name,
                kind: grp.kind,
                minQuantity: grp.kind === 'fixed' ? 1 : grp.minQuantity,
                maxQuantity: grp.kind === 'fixed' ? 1 : grp.maxQuantity,
                items: resolvedItems,
              });
            }

            // 5b. Categoria do combo
            let categoryRecord = snapshot.categoryByNormName.get(catNorm);
            if (!categoryRecord) {
              const slug = this.allocateUniqueCategorySlug(combo.category, snapshot.existingSlugs);
              const createdCat = await this.catalog.create('catalog_categories', tenantId, {
                name: combo.category,
                slug,
                active: true,
                position: nextCategoryPos++,
                default_product_kind: 'combo',
              });
              categoryRecord = {
                id: String(createdCat.id),
                name: String(createdCat.name),
                slug: String(createdCat.slug),
                active: Boolean(createdCat.active),
                position: Number(createdCat.position ?? 0),
              };
              snapshot.categoryByNormName.set(catNorm, categoryRecord);
              createdCategoriesCount++;
            }

            // 5c. Cria rascunho de combo com requestId determinístico
            const comboRequestId = deterministicUuid(
              `${tenantId}:${input.idempotencyKey}:combo:${cIdx}:${combo.id}`,
            );
            const createdCombo = await this.combosService.create(actor, {
              requestId: comboRequestId,
              name: combo.name,
              categoryId: categoryRecord.id,
              description: combo.description ?? null,
              basePriceCents: combo.basePriceCents,
              pricingMode: combo.pricingMode,
              discountValue: combo.discountValue,
            });
            const productId = String(createdCombo.productId);
            let initialRevision =
              typeof createdCombo.draftRevision === 'number'
                ? createdCombo.draftRevision
                : undefined;
            if (initialRevision === undefined && typeof (this.combosService as any).get === 'function') {
              const existingCombo = await (this.combosService as any).get(tenantId, storeId, productId);
              initialRevision = Number(existingCombo?.draftRevision ?? 1);
            }
            initialRevision = initialRevision ?? 1;

            // 5d. Salva etapas e componentes do rascunho
            const savedDraft = await this.combosService.saveDraft(actor, productId, {
              expectedRevision: initialRevision,
              pricingMode: combo.pricingMode,
              discountValue: combo.discountValue,
              groups: resolvedGroups,
            });
            const savedRevision = Number(savedDraft?.draftRevision ?? initialRevision + 1);

            // 5e. Disponibilidade na loja ativa
            await this.combosService.setStoreConfig(actor, productId, {
              available: combo.available,
              priceOverrideCents: null,
            });

            // 5f. Publicação explícita (somente se escolhido e todos os componentes estiverem ativos)
            let comboPublished = false;
            let publishBlockedByDraftComponents = false;
            if (input.publishMode === 'publish_available' && combo.available) {
              try {
                await this.combosService.publish(actor, productId, savedRevision);
                comboPublished = true;
                publishedCombosCount++;
              } catch {
                publishBlockedByDraftComponents = true;
              }
            }

            createdCombosCount++;
            if (!snapshot.productByCatAndName.has(catNameKey)) {
              snapshot.productByCatAndName.set(catNameKey, {
                id: productId,
                name: combo.name,
                kind: 'combo',
              });
            }

            comboResults.push({
              id: combo.id,
              kind: 'combo',
              name: combo.name,
              category: combo.category,
              outcome: comboPublished ? 'created_published' : 'created_draft',
              productId,
              message: comboPublished
                ? `Combo criado com ${resolvedGroups.length} etapa(s) e publicado nesta loja.`
                : publishBlockedByDraftComponents
                  ? 'Combo criado como rascunho. Publique primeiro os produtos que fazem parte dele para ativá-lo na loja.'
                  : `Combo criado como rascunho com ${resolvedGroups.length} etapa(s).`,
            });
          } catch (comboErr) {
            failedStructuredCount++;
            const friendly =
              comboErr instanceof BadRequestException ||
              comboErr instanceof ConflictException ||
              comboErr instanceof ForbiddenException
                ? comboErr.message
                : 'Não foi possível salvar este combo. Confira os produtos vinculados e tente novamente.';
            comboResults.push({
              id: combo.id,
              kind: 'combo',
              name: combo.name,
              category: combo.category,
              outcome: 'failed',
              message: friendly,
            });
          }
        }
      }

      const totalCreatedAny =
        createdProductsCount + createdPizzasCount + createdCombosCount;
      const totalSkippedAny = skippedRowsCount + skippedStructuredCount;
      const totalFailedAny = failedRowsCount + failedStructuredCount;

      const finalStatus: 'completed' | 'partial' | 'failed' =
        totalFailedAny === 0
          ? 'completed'
          : totalCreatedAny > 0 || totalSkippedAny > 0
            ? 'partial'
            : 'failed';

      const response: MenuImportCommitResponse = {
        importId,
        status: finalStatus,
        idempotentReplay: false,
        duplicatePolicy: input.duplicatePolicy,
        publishMode: input.publishMode,
        summary: {
          totalSubmitted,
          createdCategoriesCount,
          createdProductsCount,
          createdVariantsCount,
          publishedProductsCount,
          createdModifierGroupsCount,
          createdModifierOptionsCount,
          linkedModifierGroupsCount,
          createdPizzasCount,
          publishedPizzasCount,
          createdPizzaFlavorsCount,
          reusedPizzaFlavorsCount,
          createdCombosCount,
          publishedCombosCount,
          skippedStructuredCount,
          failedStructuredCount,
          skippedRowsCount,
          failedRowsCount,
        },
        rows: rowResults,
        ...(pizzaResults.length > 0 ? { pizzaResults } : {}),
        ...(comboResults.length > 0 ? { comboResults } : {}),
      };

      await this.db
        .from('catalog_menu_imports')
        .update({
          status: finalStatus,
          created_categories_count: createdCategoriesCount,
          created_products_count: totalCreatedAny,
          published_products_count:
            publishedProductsCount + publishedPizzasCount + publishedCombosCount,
          skipped_rows_count: totalSkippedAny,
          failed_rows_count: totalFailedAny,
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

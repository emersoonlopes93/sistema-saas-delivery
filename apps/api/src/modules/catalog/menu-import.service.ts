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
  MENU_IMPORT_MAX_ROWS,
  menuImportColumnMappingSchema,
  menuImportCommitRequestSchema,
  normalizeMenuImportText,
  parseCsvContent,
  parseMenuImportAvailability,
  parseMenuImportPriceToCents,
  slugifyMenuImportCategory,
  suggestMenuImportColumnMapping,
  type MenuImportColumnMapping,
  type MenuImportCommitRequest,
  type MenuImportCommitResponse,
  type MenuImportCommitRowResult,
  type MenuImportDuplicateInfo,
  type MenuImportHistoryItem,
  type MenuImportPreviewResponse,
  type MenuImportPreviewRow,
  type MenuImportRowIssue,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { CatalogService } from './catalog.service.js';

export interface UploadedCsvFile {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size?: number;
}

const ALLOWED_EXTENSIONS = new Set(['csv', 'txt']);
const ALLOWED_MIME_TYPES = new Set([
  'text/csv',
  'application/csv',
  'text/plain',
  'application/vnd.ms-excel',
  'application/octet-stream',
  '',
]);

const UNSUPPORTED_COLUMN_HINTS: Array<{ keywords: string[]; label: string }> = [
  { keywords: ['complemento', 'adicional', 'opcional', 'acrescimo', 'modifier', 'addon'], label: 'complementos/adicionais' },
  { keywords: ['imagem', 'foto', 'image', 'photo', 'url'], label: 'imagens/fotos' },
  { keywords: ['variacao', 'tamanho', 'size', 'opcao', 'variant'], label: 'variações/tamanhos' },
  { keywords: ['combo', 'kit'], label: 'combos' },
  { keywords: ['pizza', 'sabor', 'borda', 'massa'], label: 'configurações de pizza' },
];

@Injectable()
export class MenuImportService {
  private readonly logger = new Logger(MenuImportService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly catalog: CatalogService,
  ) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  getTemplateCsv(): { filename: string; content: string } {
    return {
      filename: 'modelo-cardapio-pedehub.csv',
      content: generateMenuImportCsvTemplate(),
    };
  }

  private validateAndDecodeCsvFile(file?: UploadedCsvFile): {
    text: string;
    fileName: string;
    fileHash: string;
  } {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('Selecione um arquivo CSV válido para continuar.');
    }
    if (file.buffer.length > MENU_IMPORT_MAX_FILE_BYTES) {
      throw new BadRequestException(
        'O arquivo ultrapassa o limite de 2 MB. Reduza o tamanho ou divida em planilhas menores.',
      );
    }

    const originalName = (file.originalname || 'cardapio.csv').trim();
    const safeFileName = originalName.slice(0, 255) || 'cardapio.csv';
    const ext = safeFileName.toLowerCase().includes('.')
      ? safeFileName.toLowerCase().split('.').pop() || ''
      : '';
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      throw new BadRequestException(
        'Formato não suportado nesta versão. Envie um arquivo CSV (.csv) exportado da sua planilha.',
      );
    }

    const mime = (file.mimetype || '').toLowerCase().split(';')[0]!.trim();
    if (!ALLOWED_MIME_TYPES.has(mime)) {
      throw new BadRequestException(
        'Tipo de arquivo inválido. Salve sua planilha como CSV (.csv) e tente novamente.',
      );
    }

    // Rejeita arquivos binários (ex: .xlsx renomeado para .csv ou executáveis com NUL bytes)
    if (file.buffer.includes(0x00)) {
      throw new BadRequestException(
        'O arquivo enviado não parece ser um CSV de texto. Se for uma planilha Excel (.xlsx), salve primeiro no formato "CSV UTF-8 (.csv)".',
      );
    }

    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(file.buffer);
    } catch {
      throw new BadRequestException(
        'Não foi possível ler os acentos do arquivo. Salve sua planilha no formato "CSV UTF-8 (.csv)" e envie novamente.',
      );
    }

    const fileHash = createHash('sha256').update(file.buffer).digest('hex');
    return { text, fileName: safeFileName, fileHash };
  }

  private async loadTenantCatalogSnapshot(tenantId: string) {
    const [categoriesRes, productsRes, variantsRes] = await Promise.all([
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

    return {
      categoryByNormName,
      existingSlugs,
      maxCategoryPos,
      productByCatAndName,
      codeOwnerMap,
    };
  }

  async previewCsv(
    tenantId: string,
    file?: UploadedCsvFile,
    rawMapping?: unknown,
  ): Promise<MenuImportPreviewResponse> {
    const { text, fileName, fileHash } = this.validateAndDecodeCsvFile(file);

    let parsed;
    try {
      parsed = parseCsvContent(text, { maxRows: MENU_IMPORT_MAX_ROWS });
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : 'Não foi possível ler o arquivo CSV enviado.',
      );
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

    const suggested = suggestMenuImportColumnMapping(parsed.headers);
    const headerSet = new Set(parsed.headers);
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
      price: pickHeader(customMapping?.price, suggested.price),
      description: pickHeader(customMapping?.description, suggested.description),
      available: pickHeader(customMapping?.available, suggested.available),
      internalCode: pickHeader(customMapping?.internalCode, suggested.internalCode),
    };

    const headerIndex = new Map(parsed.headers.map((h, i) => [h, i]));
    const mappedSet = new Set(
      Object.values(mapping).filter((v): v is string => typeof v === 'string' && v.length > 0),
    );
    const unmappedHeaders = parsed.headers.filter((h) => !mappedSet.has(h));

    const unsupportedColumnsNotice: string[] = [];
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
    for (const header of parsed.headers) {
      const idx = headerIndex.get(header)!;
      sampleValues[header] = parsed.rows
        .slice(0, 3)
        .map((r) => r.values[idx] ?? '')
        .filter((v) => v.length > 0);
    }

    const snapshot = await this.loadTenantCatalogSnapshot(tenantId);
    const seenFileCatName = new Map<string, number>();
    const seenFileCode = new Map<string, number>();
    const newCategoriesMap = new Map<string, string>();

    const getCell = (values: string[], headerName: string | null): string => {
      if (!headerName) return '';
      const idx = headerIndex.get(headerName);
      return idx === undefined ? '' : (values[idx] ?? '').trim();
    };

    const previewRows: MenuImportPreviewRow[] = [];

    for (const row of parsed.rows) {
      const category = getCell(row.values, mapping.category);
      const name = getCell(row.values, mapping.name);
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
      const willCreateCategory = Boolean(catNorm && !snapshot.categoryByNormName.has(catNorm));
      if (willCreateCategory && category.length >= 2 && !newCategoriesMap.has(catNorm)) {
        newCategoriesMap.set(catNorm, category);
      }

      let duplicate: MenuImportDuplicateInfo | null = null;
      if (errors.length === 0) {
        const codeKey = internalCode ? internalCode.toLowerCase() : null;
        const catNameKey = `${catNorm}::${nameNorm}`;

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
        } else if (seenFileCatName.has(catNameKey)) {
          const firstRow = seenFileCatName.get(catNameKey)!;
          duplicate = {
            reason: 'duplicate_in_file_name',
            message: `Este mesmo produto já apareceu na linha ${firstRow} desta planilha.`,
            firstRowNumber: firstRow,
          };
        }

        if (codeKey && !seenFileCode.has(codeKey)) {
          seenFileCode.set(codeKey, row.rowNumber);
        }
        if (!seenFileCatName.has(catNameKey)) {
          seenFileCatName.set(catNameKey, row.rowNumber);
        }
      }

      const status = errors.length > 0 ? 'error' : duplicate ? 'duplicate' : 'ready';
      previewRows.push({
        rowNumber: row.rowNumber,
        category,
        name,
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

    const readyRows = previewRows.filter((r) => r.status === 'ready').length;
    const duplicateRows = previewRows.filter((r) => r.status === 'duplicate').length;
    const errorRows = previewRows.filter((r) => r.status === 'error').length;
    const newCategories = [...newCategoriesMap.values()];

    return {
      sourceType: 'csv',
      fileName,
      fileHash,
      delimiter: parsed.delimiter,
      headers: parsed.headers,
      sampleValues,
      mapping,
      unmappedHeaders,
      unsupportedColumnsNotice,
      limitationsNotice: [...MENU_IMPORT_LIMITATIONS_NOTICE],
      summary: {
        totalRows: previewRows.length,
        readyRows,
        duplicateRows,
        errorRows,
        newCategoriesCount: newCategories.length,
        newCategories,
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
    let importId: string;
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

    importId = String(inserted.id);

    // 2. Execução linha a linha segura, reutilizando CatalogService
    const snapshot = await this.loadTenantCatalogSnapshot(tenantId);
    let nextCategoryPos = snapshot.maxCategoryPos + 1;
    let createdCategoriesCount = 0;
    let createdProductsCount = 0;
    let publishedProductsCount = 0;
    let skippedRowsCount = 0;
    let failedRowsCount = 0;
    const rowResults: MenuImportCommitRowResult[] = [];

    try {
      for (let idx = 0; idx < input.items.length; idx++) {
        const item = input.items[idx]!;
        const catNorm = normalizeMenuImportText(item.category);
        const nameNorm = normalizeMenuImportText(item.name);
        const catNameKey = `${catNorm}::${nameNorm}`;
        const rawCode = item.internalCode?.trim() || null;
        const codeKey = rawCode ? rawCode.toLowerCase() : null;

        const effectivePolicy = item.duplicateResolution ?? input.duplicatePolicy;
        const hasNameDuplicate = snapshot.productByCatAndName.has(catNameKey);
        const hasCodeDuplicate = Boolean(codeKey && snapshot.codeOwnerMap.has(codeKey));

        if (hasNameDuplicate || hasCodeDuplicate) {
          if (effectivePolicy === 'skip') {
            skippedRowsCount++;
            rowResults.push({
              rowNumber: item.rowNumber,
              name: item.name,
              category: item.category,
              outcome: 'skipped_duplicate',
              message: hasCodeDuplicate
                ? 'Ignorado para não duplicar código/SKU já existente.'
                : 'Ignorado porque já existe um produto com este nome nesta categoria.',
            });
            continue;
          }
        }

        try {
          // 2a. Categoria (reutiliza existente ou cria nova)
          let categoryRecord = snapshot.categoryByNormName.get(catNorm);
          if (!categoryRecord) {
            const slug = this.allocateUniqueCategorySlug(item.category, snapshot.existingSlugs);
            const createdCat = await this.catalog.create('catalog_categories', tenantId, {
              name: item.category,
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
            snapshot.categoryByNormName.set(catNorm, categoryRecord);
            createdCategoriesCount++;
          }

          // Se estiver criando cópia e o código já estiver em uso, omite o código para nunca sobrescrever nem falhar
          const codeToUse = hasCodeDuplicate ? null : rawCode;

          // 2b. Produto (sempre criado em rascunho pela regra do CatalogService)
          const createdProduct = await this.catalog.createProduct(tenantId, {
            name: item.name,
            category_id: categoryRecord.id,
            description: item.description?.trim() || null,
            internal_code: codeToUse,
            status: 'draft',
            position: idx,
          });
          const productId = String(createdProduct.id);

          // 2c. Variação padrão (preço único)
          const createdVariant = await this.catalog.createVariant(tenantId, productId, {
            name: 'Padrão',
            sku: codeToUse,
            price_cents: item.priceCents,
            active: true,
            position: 0,
          });
          const variantId = String(createdVariant.id);

          // 2d. Disponibilidade explícita na loja ativa
          await this.catalog.availability(tenantId, storeId, productId, variantId, {
            available: item.available,
          });

          // Atualiza snapshot em memória para detectar duplicados dentro do mesmo lote
          if (!snapshot.productByCatAndName.has(catNameKey)) {
            snapshot.productByCatAndName.set(catNameKey, { id: productId, name: item.name });
          }
          if (codeToUse) {
            snapshot.codeOwnerMap.set(codeToUse.toLowerCase(), { id: productId, name: item.name });
          }

          createdProductsCount++;

          // 2e. Publicação somente quando o lojista optou explicitamente e o item está disponível
          if (input.publishMode === 'publish_available' && item.available) {
            try {
              await this.catalog.publishProduct(tenantId, storeId, productId);
              publishedProductsCount++;
              rowResults.push({
                rowNumber: item.rowNumber,
                name: item.name,
                category: item.category,
                outcome: 'created_published',
                productId,
                message: hasCodeDuplicate
                  ? 'Criado e publicado nesta loja (código repetido omitido).'
                  : 'Criado e publicado nesta loja.',
              });
            } catch {
              rowResults.push({
                rowNumber: item.rowNumber,
                name: item.name,
                category: item.category,
                outcome: 'created_draft',
                productId,
                message:
                  'Criado como rascunho. Não foi possível publicar automaticamente; revise no catálogo.',
              });
            }
          } else {
            rowResults.push({
              rowNumber: item.rowNumber,
              name: item.name,
              category: item.category,
              outcome: 'created_draft',
              productId,
              message:
                input.publishMode === 'publish_available' && !item.available
                  ? 'Criado como rascunho (marcado como indisponível na planilha).'
                  : hasCodeDuplicate
                    ? 'Criado como rascunho (código repetido omitido).'
                    : 'Criado como rascunho.',
            });
          }
        } catch (rowError) {
          failedRowsCount++;
          const friendlyMessage =
            rowError instanceof BadRequestException || rowError instanceof ConflictException
              ? rowError.message
              : 'Não foi possível salvar este produto. Revise os dados e tente novamente.';
          rowResults.push({
            rowNumber: item.rowNumber,
            name: item.name,
            category: item.category,
            outcome: 'failed',
            message: friendlyMessage,
          });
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
          publishedProductsCount,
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

      // Auditoria padrão do sistema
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

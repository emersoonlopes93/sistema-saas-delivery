import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import 'reflect-metadata';
import { BadRequestException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { MENU_IMPORT_MAX_FILE_BYTES } from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { MenuImportService } from './modules/catalog/menu-import.service.js';
import { MenuImportController } from './modules/catalog/menu-import.controller.js';
import { MenuMediaExtractorService } from './modules/catalog/menu-media-extractor.service.js';
import { generateMenuImportXlsxTemplate, parseMenuXlsxWorkbook } from './modules/catalog/menu-xlsx-reader.js';
import { PERMISSIONS_KEY } from './core/guards/permissions.guard.js';
import { MODULE_KEY } from './core/guards/entitlements.guard.js';

type Row = Record<string, any>;

function createMockSupabase(initial?: {
  categories?: Row[];
  products?: Row[];
  variants?: Row[];
  imports?: Row[];
}) {
  const tables: Record<string, Row[]> = {
    catalog_categories: [...(initial?.categories ?? [])],
    catalog_products: [...(initial?.products ?? [])],
    catalog_variants: [...(initial?.variants ?? [])],
    catalog_modifier_groups: [],
    catalog_modifier_options: [],
    catalog_menu_imports: [...(initial?.imports ?? [])],
    audit_logs: [],
  };
  let seq = 1;

  const client = {
    from(table: string) {
      const filters: Array<(row: Row) => boolean> = [];
      let orderCol: string | null = null;
      let orderAsc = true;
      let limitVal: number | null = null;

      const apply = () => {
        let rows = [...(tables[table] ?? [])].filter((r) => filters.every((fn) => fn(r)));
        if (orderCol) {
          rows.sort((a, b) => {
            const av = String(a[orderCol!] ?? '');
            const bv = String(b[orderCol!] ?? '');
            return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
          });
        }
        if (limitVal !== null) rows = rows.slice(0, limitVal);
        return rows;
      };

      const builder: any = {
        select() {
          return builder;
        },
        eq(col: string, val: unknown) {
          filters.push((r) => r[col] === val);
          return builder;
        },
        neq(col: string, val: unknown) {
          filters.push((r) => r[col] !== val);
          return builder;
        },
        not(col: string, op: string, val: unknown) {
          if (op === 'is' && val === null) {
            filters.push((r) => r[col] !== null && r[col] !== undefined);
          }
          return builder;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          orderCol = col;
          orderAsc = opts?.ascending !== false;
          return builder;
        },
        limit(n: number) {
          limitVal = n;
          return builder;
        },
        async maybeSingle() {
          const rows = apply();
          return { data: rows[0] ?? null, error: null };
        },
        async single() {
          const rows = apply();
          return { data: rows[0] ?? null, error: null };
        },
        then(resolve: any) {
          return Promise.resolve({ data: apply(), error: null }).then(resolve);
        },
        insert(payload: Row) {
          return {
            select() {
              return {
                async single() {
                  if (table === 'catalog_menu_imports') {
                    const dup = tables.catalog_menu_imports.find(
                      (r) =>
                        r.tenant_id === payload.tenant_id &&
                        r.idempotency_key === payload.idempotency_key,
                    );
                    if (dup) {
                      return { data: null, error: { code: '23505', message: 'duplicate key' } };
                    }
                  }
                  const row = {
                    id: payload.id ?? `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`,
                    created_at: new Date().toISOString(),
                    ...payload,
                  };
                  tables[table]!.push(row);
                  return { data: row, error: null };
                },
              };
            },
            then(resolve: any) {
              const row = {
                id: payload.id ?? `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`,
                created_at: new Date().toISOString(),
                ...payload,
              };
              tables[table]!.push(row);
              return Promise.resolve({ data: row, error: null }).then(resolve);
            },
          };
        },
        update(patch: Row) {
          const uFilters: Array<(r: Row) => boolean> = [];
          const uBuilder: any = {
            eq(col: string, val: unknown) {
              uFilters.push((r) => r[col] === val);
              return uBuilder;
            },
            then(resolve: any) {
              for (const row of tables[table] ?? []) {
                if (uFilters.every((fn) => fn(row))) {
                  Object.assign(row, patch);
                }
              }
              return Promise.resolve({ data: null, error: null }).then(resolve);
            },
          };
          return uBuilder;
        },
      };
      return builder;
    },
  };

  return {
    supabase: { getAdminClient: () => client } as any,
    tables,
  };
}

function createMockCatalogService(options?: { failProductName?: string }) {
  let seq = 1;
  const calls = {
    categories: [] as any[],
    products: [] as any[],
    variants: [] as any[],
    availabilities: [] as any[],
    published: [] as any[],
    modifierGroups: [] as any[],
    modifierOptions: [] as any[],
    associations: [] as any[],
  };

  const catalog = {
    async create(table: string, tenantId: string, value: any) {
      const rec = { id: `${table}-${seq++}`, tenant_id: tenantId, ...value };
      if (table === 'catalog_categories') calls.categories.push(rec);
      if (table === 'catalog_modifier_groups') calls.modifierGroups.push(rec);
      if (table === 'catalog_modifier_options') calls.modifierOptions.push(rec);
      return rec;
    },
    async associate(tenantId: string, productId: string, groupId: string) {
      const rec = { tenantId, productId, groupId };
      calls.associations.push(rec);
      return rec;
    },
    async createProduct(tenantId: string, value: any) {
      if (options?.failProductName && value.name === options.failProductName) {
        throw new Error('unexpected internal db error');
      }
      const rec = { id: `prod-${seq++}`, tenant_id: tenantId, ...value };
      calls.products.push(rec);
      return rec;
    },
    async createVariant(tenantId: string, productId: string, value: any) {
      const rec = { id: `var-${seq++}`, tenant_id: tenantId, product_id: productId, ...value };
      calls.variants.push(rec);
      return rec;
    },
    async availability(tenantId: string, storeId: string, productId: string, variantId: string, value: any) {
      const rec = { tenantId, storeId, productId, variantId, ...value };
      calls.availabilities.push(rec);
      return rec;
    },
    async publishProduct(tenantId: string, storeId: string, productId: string) {
      const rec = { tenantId, storeId, productId };
      calls.published.push(rec);
      return { id: productId, tenant_id: tenantId, status: 'active' };
    },
  };

  return { catalog: catalog as any, calls };
}

describe('MVP-16G MenuImportController permissions & metadata', () => {
  it('enforces catalog module and real catalog permissions on endpoints', () => {
    const requiredModule = Reflect.getMetadata(MODULE_KEY, MenuImportController);
    assert.equal(requiredModule, 'catalog');

    const previewPerms = Reflect.getMetadata(PERMISSIONS_KEY, MenuImportController.prototype.preview);
    assert.deepEqual(previewPerms, [Permissions.CATALOG_CREATE, Permissions.CATALOG_UPDATE]);

    const commitPerms = Reflect.getMetadata(PERMISSIONS_KEY, MenuImportController.prototype.commit);
    assert.deepEqual(commitPerms, [Permissions.CATALOG_CREATE, Permissions.CATALOG_UPDATE]);

    const templatePerms = Reflect.getMetadata(PERMISSIONS_KEY, MenuImportController.prototype.downloadTemplate);
    assert.deepEqual(templatePerms, [Permissions.CATALOG_VIEW]);
  });
});

describe('MVP-16G MenuImportService preview, tenant isolation & limits', () => {
  it('rejects missing, oversized, non-csv, binary, and invalid UTF-8 files', async () => {
    const { supabase } = createMockSupabase();
    const { catalog } = createMockCatalogService();
    const service = new MenuImportService(supabase, catalog);

    await assert.rejects(() => service.previewCsv('tenant-1', undefined), BadRequestException);
    await assert.rejects(
      () =>
        service.previewCsv('tenant-1', {
          buffer: Buffer.alloc(MENU_IMPORT_MAX_FILE_BYTES + 1, 0x41),
          originalname: 'grande.csv',
          mimetype: 'text/csv',
        }),
      /limite de 2 MB/i,
    );
    await assert.rejects(
      () =>
        service.previewCsv('tenant-1', {
          buffer: Buffer.from('a,b\n1,2'),
          originalname: 'cardapio.pdf',
          mimetype: 'application/pdf',
        }),
      /Formato não suportado/i,
    );
    await assert.rejects(
      () =>
        service.previewCsv('tenant-1', {
          buffer: Buffer.from([0x50, 0x4b, 0x00, 0x04]),
          originalname: 'fake.csv',
          mimetype: 'text/csv',
        }),
      /não parece ser um CSV/i,
    );
    await assert.rejects(
      () =>
        service.previewCsv('tenant-1', {
          buffer: Buffer.from([0xff, 0xfe, 0x80]),
          originalname: 'latin1.csv',
          mimetype: 'text/csv',
        }),
      /CSV UTF-8/i,
    );
  });

  it('detects errors, duplicates within tenant only, new categories, and unmapped columns', async () => {
    const { supabase } = createMockSupabase({
      categories: [
        { id: 'c1', tenant_id: 'tenant-a', name: 'Lanches', slug: 'lanches', active: true, position: 0 },
        { id: 'c-other', tenant_id: 'tenant-b', name: 'Bebidas', slug: 'bebidas', active: true, position: 0 },
      ],
      products: [
        { id: 'p1', tenant_id: 'tenant-a', name: 'X-Burger', category_id: 'c1', internal_code: 'SKU-1', status: 'active' },
        { id: 'p-other', tenant_id: 'tenant-b', name: 'Coca-Cola', category_id: 'c-other', internal_code: 'SKU-99', status: 'active' },
      ],
    });
    const { catalog } = createMockCatalogService();
    const service = new MenuImportService(supabase, catalog);

    const csv = [
      'Categoria;Produto;Preco;Disponivel;Codigo;Complementos',
      'Lanches;X-Burger;25,00;Sim;;Queijo extra',
      'Bebidas;Coca-Cola;8,50;Sim;SKU-99;',
      'Bebidas;Suco;preco_errado;Sim;;',
    ].join('\n');

    const preview = await service.previewCsv('tenant-a', {
      buffer: Buffer.from(csv, 'utf8'),
      originalname: 'meu-cardapio.csv',
      mimetype: 'text/csv',
    });

    assert.equal(preview.summary.totalRows, 3);
    assert.equal(preview.summary.duplicateRows, 1); // X-Burger no tenant-a
    assert.equal(preview.summary.readyRows, 1); // Coca-Cola (tenant-b não interfere no tenant-a!)
    assert.equal(preview.summary.errorRows, 1); // Suco com preço inválido
    assert.deepEqual(preview.summary.newCategories, ['Bebidas']);
    assert.ok(preview.unsupportedColumnsNotice.some((n) => n.includes('Complementos')));
    assert.equal(preview.rows[0]!.status, 'duplicate');
    assert.equal(preview.rows[1]!.status, 'ready');
    assert.equal(preview.rows[2]!.status, 'error');
  });
});

describe('MVP-16G MenuImportService commit, idempotency, duplicates, publish & partial failure', () => {
  it('saves as draft by default, skips duplicates, audits, and replays idempotently', async () => {
    const { supabase, tables } = createMockSupabase({
      categories: [{ id: 'c1', tenant_id: 'tenant-a', name: 'Lanches', slug: 'lanches', active: true, position: 0 }],
      products: [{ id: 'p1', tenant_id: 'tenant-a', name: 'X-Burger', category_id: 'c1', internal_code: 'SKU-1', status: 'active' }],
    });
    const { catalog, calls } = createMockCatalogService();
    const service = new MenuImportService(supabase, catalog);

    const payload = {
      idempotencyKey: 'imp-key-12345678',
      sourceType: 'csv',
      fileName: 'cardapio.csv',
      fileHash: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
      duplicatePolicy: 'skip',
      publishMode: 'draft',
      items: [
        { rowNumber: 2, category: 'Lanches', name: 'X-Burger', priceCents: 2500, available: true, internalCode: 'SKU-1' },
        { rowNumber: 3, category: 'Bebidas', name: 'Suco de Uva', priceCents: 1200, available: true, internalCode: 'BEB-1' },
      ],
    };

    const first = await service.commitImport('tenant-a', 'store-1', 'user-1', payload);
    assert.equal(first.status, 'completed');
    assert.equal(first.idempotentReplay, false);
    assert.equal(first.summary.createdCategoriesCount, 1);
    assert.equal(first.summary.createdProductsCount, 1);
    assert.equal(first.summary.publishedProductsCount, 0);
    assert.equal(first.summary.skippedRowsCount, 1);
    assert.equal(calls.published.length, 0);
    assert.equal(tables.audit_logs.length, 1);

    // Replay idempotente com a mesma chave não cria nada novamente
    const replay = await service.commitImport('tenant-a', 'store-1', 'user-1', payload);
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.importId, first.importId);
    assert.equal(calls.products.length, 1);

    // Reutilizar mesma chave em outra loja retorna 409
    await assert.rejects(
      () => service.commitImport('tenant-a', 'store-2', 'user-1', payload),
      ConflictException,
    );
  });

  it('publishes only available products when publish_available is explicitly chosen and handles partial failures', async () => {
    const { supabase } = createMockSupabase();
    const { catalog, calls } = createMockCatalogService({ failProductName: 'Produto Quebrado' });
    const service = new MenuImportService(supabase, catalog);

    const result = await service.commitImport('tenant-a', 'store-1', 'user-1', {
      idempotencyKey: 'imp-partial-123456',
      sourceType: 'csv',
      fileName: 'lote.csv',
      fileHash: 'bbbbccccdddd11112222333344445555',
      duplicatePolicy: 'skip',
      publishMode: 'publish_available',
      items: [
        { rowNumber: 2, category: 'Lanches', name: 'X-Salada', priceCents: 2990, available: true },
        { rowNumber: 3, category: 'Lanches', name: 'X-Egg Pausado', priceCents: 3190, available: false },
        { rowNumber: 4, category: 'Lanches', name: 'Produto Quebrado', priceCents: 1500, available: true },
      ],
    });

    assert.equal(result.status, 'partial');
    assert.equal(result.summary.createdProductsCount, 2);
    assert.equal(result.summary.publishedProductsCount, 1); // Apenas X-Salada (disponível)
    assert.equal(result.summary.failedRowsCount, 1);
    assert.equal(calls.published.length, 1);
    // Garante que erro interno nunca vaza na mensagem amigável
    const failedRow = result.rows.find((r) => r.outcome === 'failed');
    assert.ok(failedRow);
    assert.doesNotMatch(failedRow.message, /unexpected internal db error/i);
  });
});

describe('MVP-16G.2 XLSX reader/template, variants, modifier groups & opt-in media extraction', () => {
  it('generates and parses the 3-sheet XLSX template with variants and Complementos sheet', async () => {
    const xlsxBuf = generateMenuImportXlsxTemplate();
    const wb = parseMenuXlsxWorkbook(xlsxBuf);
    assert.deepEqual(wb.sheets, ['Cardapio', 'Complementos', 'Instrucoes']);
    assert.equal(wb.selectedSheet, 'Cardapio');
    assert.equal(wb.sheet.rows.length, 5);
    assert.ok(wb.complementsSheet);
    assert.equal(wb.complementsSheet!.rows.length, 4);

    // Rejeita XLSX corrompido
    assert.throws(() => parseMenuXlsxWorkbook(Buffer.from('not-a-zip-file-at-all-1234567890')), BadRequestException);

    const { supabase } = createMockSupabase();
    const { catalog, calls } = createMockCatalogService();
    const service = new MenuImportService(supabase, catalog);

    const preview = await service.previewCsv('tenant-a', {
      buffer: xlsxBuf,
      originalname: 'modelo.xlsx',
      mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });

    assert.equal(preview.sourceType, 'xlsx');
    assert.deepEqual(preview.sheets, ['Cardapio', 'Complementos', 'Instrucoes']);
    assert.equal(preview.summary.totalRows, 5);
    assert.equal(preview.summary.readyRows, 5); // Açaí 300ml e 500ml NÃO são duplicados entre si!
    assert.equal(preview.summary.duplicateRows, 0);
    assert.equal(preview.summary.uniqueProductsCount, 4);
    assert.equal(preview.modifierGroups?.length, 2);

    // Commit agrupa Açaí (300ml + 500ml) em 1 produto com 2 variações e cria/vincula grupos de complementos
    const commit = await service.commitImport('tenant-a', 'store-1', 'user-1', {
      idempotencyKey: 'imp-xlsx-v2-0001',
      sourceType: 'xlsx',
      fileName: 'modelo.xlsx',
      fileHash: preview.fileHash,
      duplicatePolicy: 'skip',
      publishMode: 'draft',
      items: preview.rows.map((r) => ({
        rowNumber: r.rowNumber,
        category: r.category,
        name: r.name,
        variantName: r.variantName ?? null,
        priceCents: r.priceCents!,
        description: r.description,
        available: r.available,
        internalCode: r.internalCode,
      })),
      modifierGroups: preview.modifierGroups!.map((g) => ({
        name: g.name,
        description: g.description,
        required: g.required,
        minQuantity: g.minQuantity,
        maxQuantity: g.maxQuantity,
        freeQuantity: g.freeQuantity,
        maxPerOption: g.maxPerOption,
        linkedProductNames: g.linkedProductNames,
        options: g.options,
      })),
    });

    assert.equal(commit.status, 'completed');
    assert.equal(commit.summary.createdProductsCount, 4);
    assert.equal(commit.summary.createdVariantsCount, 5);
    assert.equal(commit.summary.createdModifierGroupsCount, 2);
    assert.equal(commit.summary.createdModifierOptionsCount, 4);
    assert.equal(commit.summary.linkedModifierGroupsCount, 2);
    assert.equal(calls.products.length, 4);
    assert.equal(calls.variants.length, 5);
    assert.equal(calls.modifierGroups.length, 2);
    assert.equal(calls.associations.length, 2);
  });

  it('enforces opt-in flag, explicit consent, magic bytes, and uncertain field highlighting for photo/PDF', async () => {
    const extractor = new MenuMediaExtractorService();
    const { supabase } = createMockSupabase();
    const { catalog } = createMockCatalogService();
    const service = new MenuImportService(supabase, catalog, extractor);

    // Flag desligada por padrão -> 503 sem chamada externa
    assert.equal(service.getCapabilities().formats.photoPdf, false);
    await assert.rejects(
      () =>
        service.previewMedia(
          'tenant-a',
          {
            buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]),
            originalname: 'cardapio.png',
            mimetype: 'image/png',
          },
          true,
        ),
      ServiceUnavailableException,
    );

    // Injeta provedor mockado (zero chamadas externas / custo zero)
    extractor.setProviderForTesting({
      async extract() {
        return {
          items: [
            {
              category: 'Lanches',
              name: 'X-Tudo da Casa',
              priceRaw: '',
              description: 'Pão, carne, bacon e ovo',
              uncertainFields: ['price'],
            },
          ],
          modifierGroups: [
            {
              name: 'Molhos',
              required: false,
              minQuantity: 0,
              maxQuantity: 2,
              freeQuantity: 1,
              maxPerOption: 1,
              linkedProductNames: ['X-Tudo da Casa'],
              options: [{ name: 'Maionese Verde', priceRaw: '2,00' }],
            },
          ],
          warnings: ['O preço de 1 item estava borrado na foto.'],
        };
      },
    });

    assert.equal(service.getCapabilities().formats.photoPdf, true);

    // Sem consentimento explícito -> 400
    await assert.rejects(
      () =>
        service.previewMedia(
          'tenant-a',
          {
            buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]),
            originalname: 'cardapio.png',
            mimetype: 'image/png',
          },
          false,
        ),
      /concorda com o envio/i,
    );

    // Arquivo falso (magic bytes inválidos) -> 400
    await assert.rejects(
      () =>
        service.previewMedia(
          'tenant-a',
          {
            buffer: Buffer.from('not-an-image'),
            originalname: 'fake.png',
            mimetype: 'image/png',
          },
          true,
        ),
      /Formato não reconhecido/i,
    );

    // Imagem PNG válida com consentimento -> retorna prévia com erro no preço ausente e uncertainFields
    const mediaPreview = await service.previewMedia(
      'tenant-a',
      {
        buffer: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]),
        originalname: 'cardapio.png',
        mimetype: 'image/png',
      },
      true,
    );
    assert.equal(mediaPreview.sourceType, 'photo_ocr');
    assert.equal(mediaPreview.rows.length, 1);
    assert.equal(mediaPreview.rows[0]!.status, 'error');
    assert.deepEqual(mediaPreview.rows[0]!.uncertainFields, ['price']);
    assert.equal(mediaPreview.modifierGroups?.length, 1);
  });
});

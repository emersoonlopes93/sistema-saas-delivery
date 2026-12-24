import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  escapeCsvCell,
  generateMenuImportCsvTemplate,
  MENU_IMPORT_MAX_ROWS,
  menuImportCommitRequestSchema,
  menuImportModifierGroupDraftSchema,
  parseCsvContent,
  parseMenuImportAvailability,
  parseMenuImportPriceToCents,
  suggestMenuImportColumnMapping,
} from './menu-import.js';

describe('menu-import contracts & CSV utilities', () => {
  it('protects CSV cells against spreadsheet formula injection', () => {
    assert.equal(escapeCsvCell('=SUM(A1:A2)'), "'=SUM(A1:A2)");
    assert.equal(escapeCsvCell('+CMD()'), "'+CMD()");
    assert.equal(escapeCsvCell('-10+20'), "'-10+20");
    assert.equal(escapeCsvCell('@IMPORT()'), "'@IMPORT()");
    assert.equal(escapeCsvCell('  =1+1'), "'  =1+1");
    assert.equal(escapeCsvCell('X-Burger; Especial'), '"X-Burger; Especial"');
    assert.equal(escapeCsvCell('X-Burger "Casa"'), '"X-Burger ""Casa"""');
    assert.equal(escapeCsvCell('Normal'), 'Normal');
  });

  it('generates a valid UTF-8 BOM template with variants parseable back to sample products', () => {
    const template = generateMenuImportCsvTemplate();
    assert.ok(template.startsWith('\uFEFF'));
    const parsed = parseCsvContent(template);
    assert.equal(parsed.delimiter, ';');
    assert.deepEqual(parsed.headers, [
      'Categoria',
      'Produto',
      'Tamanho',
      'Descricao',
      'Preco',
      'Disponivel',
      'Codigo',
    ]);
    assert.equal(parsed.rows.length, 5);
    assert.equal(parsed.rows[0]!.values[1], 'X-Burger Clássico');
    assert.equal(parsed.rows[1]!.values[2], '300ml');
    assert.equal(parsed.rows[2]!.values[2], '500ml');
    assert.equal(parsed.rows[4]!.values[5], 'Não');
  });

  it('parses both semicolon and comma CSV with quoted newlines and ignores blank lines', () => {
    const csv =
      'Categoria,Nome,Descricao,Preco\nLanches,"X-Bacon","Com bacon,\ncheddar",32.50\n\nBebidas,Suco Natural,"Laranja 300ml",10.00\n';
    const parsed = parseCsvContent(csv);
    assert.equal(parsed.delimiter, ',');
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.rows[0]!.rowNumber, 2);
    assert.equal(parsed.rows[0]!.values[2], 'Com bacon,\ncheddar');
    assert.equal(parsed.rows[1]!.rowNumber, 4);
  });

  it('rejects empty, header-only, unclosed quotes, and over-limit CSVs', () => {
    assert.throws(() => parseCsvContent('   '), /vazio/i);
    assert.throws(() => parseCsvContent('Categoria;Produto;Preco\n'), /sem nenhum produto/i);
    assert.throws(() => parseCsvContent('Categoria;Produto\nLanches;"Sem fechar'), /aspas abertas/i);
    const overLimit = [
      'Categoria;Produto;Preco',
      ...Array.from({ length: MENU_IMPORT_MAX_ROWS + 1 }, (_, i) => `Cat;Prod ${i};10,00`),
    ].join('\n');
    assert.throws(() => parseCsvContent(overLimit), /ultrapassa o limite/i);
  });

  it('suggests column mapping including variantName from varied headers', () => {
    const mapping = suggestMenuImportColumnMapping([
      'Seção',
      'Nome do Item',
      'Tamanho',
      'Valor (R$)',
      'Ingredientes',
      'Status',
      'SKU',
    ]);
    assert.deepEqual(mapping, {
      category: 'Seção',
      name: 'Nome do Item',
      variantName: 'Tamanho',
      price: 'Valor (R$)',
      description: 'Ingredientes',
      available: 'Status',
      internalCode: 'SKU',
    });
  });

  it('parses Brazilian and US prices to integer cents and rejects invalid values', () => {
    assert.equal(parseMenuImportPriceToCents('29,90'), 2990);
    assert.equal(parseMenuImportPriceToCents('R$ 29,90'), 2990);
    assert.equal(parseMenuImportPriceToCents('1.250,50'), 125050);
    assert.equal(parseMenuImportPriceToCents('1,250.50'), 125050);
    assert.equal(parseMenuImportPriceToCents('29.9'), 2990);
    assert.equal(parseMenuImportPriceToCents('30'), 3000);
    assert.equal(parseMenuImportPriceToCents('0,00'), 0);
    assert.equal(parseMenuImportPriceToCents('-5,00'), null);
    assert.equal(parseMenuImportPriceToCents('abc'), null);
    assert.equal(parseMenuImportPriceToCents('10,999'), null);
  });

  it('parses availability tokens safely', () => {
    assert.deepEqual(parseMenuImportAvailability(''), { valid: true, value: true });
    assert.deepEqual(parseMenuImportAvailability('Sim'), { valid: true, value: true });
    assert.deepEqual(parseMenuImportAvailability('Ativo'), { valid: true, value: true });
    assert.deepEqual(parseMenuImportAvailability('Não'), { valid: true, value: false });
    assert.deepEqual(parseMenuImportAvailability('Pausado'), { valid: true, value: false });
    assert.deepEqual(parseMenuImportAvailability('talvez'), { valid: false, value: true });
  });

  it('validates modifier group drafts and rejects inconsistent min/max limits', () => {
    const valid = menuImportModifierGroupDraftSchema.parse({
      name: 'Adicionais',
      required: false,
      minQuantity: 0,
      maxQuantity: 3,
      freeQuantity: 1,
      maxPerOption: 2,
      linkedProductNames: ['X-Burger Clássico'],
      options: [
        { name: 'Bacon', priceCents: 400 },
        { name: 'Cheddar', priceCents: 350 },
      ],
    });
    assert.equal(valid.options.length, 2);

    assert.throws(() =>
      menuImportModifierGroupDraftSchema.parse({
        name: 'Inválido',
        minQuantity: 5,
        maxQuantity: 2,
        options: [{ name: 'Item', priceCents: 100 }],
      }),
    );
  });

  it('validates commit request schema with xlsx source, variants, and modifierGroups', () => {
    const parsed = menuImportCommitRequestSchema.parse({
      idempotencyKey: 'imp-xlsx-12345678',
      sourceType: 'xlsx',
      fileName: 'cardapio.xlsx',
      fileHash: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
      items: [
        {
          rowNumber: 2,
          category: 'Açaí',
          name: 'Açaí no Copo',
          variantName: '300ml',
          priceCents: 1600,
          available: true,
        },
        {
          rowNumber: 3,
          category: 'Açaí',
          name: 'Açaí no Copo',
          variantName: '500ml',
          priceCents: 2200,
          available: true,
        },
      ],
      modifierGroups: [
        {
          name: 'Coberturas',
          required: false,
          minQuantity: 0,
          maxQuantity: 2,
          freeQuantity: 1,
          maxPerOption: 1,
          linkedProductNames: ['Açaí no Copo'],
          options: [{ name: 'Leite Condensado', priceCents: 200 }],
        },
      ],
    });
    assert.equal(parsed.sourceType, 'xlsx');
    assert.equal(parsed.duplicatePolicy, 'skip');
    assert.equal(parsed.publishMode, 'draft');
    assert.equal(parsed.modifierGroups?.length, 1);
  });

  it('generates valid CSV templates for pizzas and combos with formula-injection protection', () => {
    const pizzasCsv = generateMenuImportCsvTemplate('pizzas');
    assert.ok(pizzasCsv.startsWith('\uFEFF'));
    const parsedPizzas = parseCsvContent(pizzasCsv);
    assert.equal(parsedPizzas.delimiter, ';');
    assert.ok(parsedPizzas.headers.includes('Pizza'));
    assert.ok(parsedPizzas.headers.includes('Sabor'));
    assert.ok(parsedPizzas.headers.includes('Divisoes'));
    assert.ok(parsedPizzas.rows.length >= 6);

    const combosCsv = generateMenuImportCsvTemplate('combos');
    assert.ok(combosCsv.startsWith('\uFEFF'));
    const parsedCombos = parseCsvContent(combosCsv);
    assert.equal(parsedCombos.delimiter, ';');
    assert.ok(parsedCombos.headers.includes('Combo'));
    assert.ok(parsedCombos.headers.includes('Etapa'));
    assert.ok(parsedCombos.rows.length >= 2);
  });

  it('validates pizza-only and combo commit payloads and rejects empty commits', () => {
    const pizzaOnly = menuImportCommitRequestSchema.parse({
      idempotencyKey: 'imp-pizza-12345678',
      sourceType: 'csv',
      fileName: 'pizzas.csv',
      fileHash: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
      items: [],
      pizzas: [
        {
          id: 'pizza-1',
          category: 'Pizzas Tradicionais',
          name: 'Pizza Tradicional',
          available: true,
          pricingPolicy: 'highest',
          sizes: [
            { name: 'Média', slices: 6, divisions: [1, 2] },
            { name: 'Grande', slices: 8, divisions: [1, 2, 3] },
          ],
          flavors: [
            {
              name: 'Calabresa',
              description: 'Calabresa fatiada e cebola',
              pricesBySize: { Média: 4690, Grande: 5990 },
            },
          ],
        },
      ],
      combos: [
        {
          id: 'combo-1',
          category: 'Combos',
          name: 'Combo Clássico',
          available: true,
          pricingMode: 'fixed',
          basePriceCents: 3490,
          discountValue: 0,
          groups: [
            {
              name: 'Lanche',
              kind: 'fixed',
              minQuantity: 1,
              maxQuantity: 1,
              items: [
                {
                  productName: 'X-Burger Clássico',
                  componentKind: 'simple',
                  quantity: 1,
                  surchargeCents: 0,
                  isDefault: true,
                },
              ],
            },
          ],
        },
      ],
    });
    assert.equal(pizzaOnly.pizzas?.length, 1);
    assert.equal(pizzaOnly.combos?.length, 1);

    assert.throws(() =>
      menuImportCommitRequestSchema.parse({
        idempotencyKey: 'imp-empty-12345678',
        sourceType: 'csv',
        fileName: 'vazio.csv',
        fileHash: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
        items: [],
      }),
    );
  });
});

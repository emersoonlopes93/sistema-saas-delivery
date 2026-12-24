const { test, expect } = require('@playwright/test');

const MOCK_TENANT_ID = '11111111-1111-4111-8111-111111111111';
const MOCK_STORE_ID = '22222222-2222-4222-8222-222222222222';
const MOCK_USER_ID = '33333333-3333-4333-8333-333333333333';

async function setupMockMerchantSession(page, { role = 'owner' } = {}) {
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const mockToken = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({
    sub: MOCK_USER_ID,
    aud: 'authenticated',
    role: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 3600,
  })}.local-only-signature`;

  const sessionObj = {
    access_token: mockToken,
    refresh_token: 'mock-refresh-token',
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    expires_in: 3600,
    token_type: 'bearer',
    user: { id: MOCK_USER_ID, email: 'gestor@pedehub.local' },
  };

  await page.context().addCookies([
    {
      name: 'sb-127-auth-token',
      value: 'base64-' + Buffer.from(JSON.stringify(sessionObj)).toString('base64url'),
      domain: '127.0.0.1',
      path: '/',
    },
  ]);

  await page.addInitScript(
    ({ tenantId, storeId, sessionJson }) => {
      localStorage.setItem('saas_tenant_id', tenantId);
      localStorage.setItem('saas_tenant_name', 'Hamburgueria Teste');
      localStorage.setItem('saas_tenant_slug', 'hamburgueria-teste');
      localStorage.setItem('saas_store_id', storeId);
      localStorage.setItem('saas_store_name', 'Unidade Centro');
      localStorage.setItem('saas_store_slug', 'unidade-centro');
      localStorage.setItem('sb-127-auth-token', sessionJson);
    },
    { tenantId: MOCK_TENANT_ID, storeId: MOCK_STORE_ID, sessionJson: JSON.stringify(sessionObj) },
  );

  await page.route('**/api/assistance/{session,context,edit-context}', (route) =>
    route.fulfill({ status: 204, body: '' }),
  );
  await page.route('**/auth/v1/user**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ id: MOCK_USER_ID, email: 'gestor@pedehub.local' }),
    }),
  );
  await page.route('**/api/onboarding/user-tenants', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        {
          tenantId: MOCK_TENANT_ID,
          tenantName: 'Hamburgueria Teste',
          tenantSlug: 'hamburgueria-teste',
          tenantStatus: 'active',
          role,
          stores: [
            {
              storeId: MOCK_STORE_ID,
              storeName: 'Unidade Centro',
              storeSlug: 'unidade-centro',
            },
          ],
        },
      ]),
    }),
  );
  await page.route('**/api/entitlements**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        activeModules: ['catalog', 'orders'],
      }),
    }),
  );
  await page.route('**/api/operating-hours/status**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ status: 'open', isPaused: false, manualOverride: 'none' }),
    }),
  );
  await page.route('**/api/notifications**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [], unreadCount: 0 }),
    }),
  );
  await page.route('**/api/catalog/import/capabilities**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        formats: { csv: true, xlsx: true, photoPdf: false },
        limits: {
          maxCsvBytes: 2097152,
          maxXlsxBytes: 5242880,
          maxMediaBytes: 10485760,
          maxMediaPdfPages: 10,
          maxRows: 500,
          maxColumns: 40,
        },
        mediaNotice:
          'A leitura automática por foto ou PDF ainda não está ativada neste ambiente.',
      }),
    }),
  );
  await page.route('**/api/catalog/import/history**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: [] }),
    }),
  );
}

test.describe('MVP-16G Importação de cardápio (Desktop e Mobile)', () => {
  test('fluxo completo: envio CSV, prévia com erro/duplicado, correção inline, confirmação e resultado em desktop e mobile', async ({
    page,
  }) => {
    await setupMockMerchantSession(page);

    let commitPayload = null;

    await page.route('**/api/catalog/import/preview', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sourceType: 'csv',
          fileName: 'cardapio-teste.csv',
          fileHash: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
          delimiter: ';',
          headers: ['Categoria', 'Produto', 'Preco', 'Disponivel', 'Complementos'],
          sampleValues: {
            Categoria: ['Lanches', 'Bebidas'],
            Produto: ['X-Burger', 'Suco Natural'],
            Preco: ['29,90', 'abc'],
            Disponivel: ['Sim', 'Sim'],
            Complementos: ['Queijo extra'],
          },
          mapping: {
            category: 'Categoria',
            name: 'Produto',
            price: 'Preco',
            description: null,
            available: 'Disponivel',
            internalCode: null,
          },
          unmappedHeaders: ['Complementos'],
          unsupportedColumnsNotice: [
            'A coluna "Complementos" (complementos/adicionais) não será importada nesta versão.',
          ],
          limitationsNotice: [
            'Esta primeira versão importa categorias e produtos simples.',
          ],
          summary: {
            totalRows: 3,
            readyRows: 1,
            duplicateRows: 1,
            errorRows: 1,
            newCategoriesCount: 1,
            newCategories: ['Bebidas'],
          },
          rows: [
            {
              rowNumber: 2,
              category: 'Lanches',
              name: 'X-Burger',
              priceRaw: '29,90',
              priceCents: 2990,
              description: null,
              availableRaw: 'Sim',
              available: true,
              internalCode: null,
              status: 'duplicate',
              errors: [],
              warnings: [],
              duplicate: {
                reason: 'existing_name_in_category',
                message: 'Já existe um produto "X-Burger" nesta categoria.',
              },
              willCreateCategory: false,
            },
            {
              rowNumber: 3,
              category: 'Bebidas',
              name: 'Suco Natural',
              priceRaw: 'abc',
              priceCents: null,
              description: null,
              availableRaw: 'Sim',
              available: true,
              internalCode: null,
              status: 'error',
              errors: [{ field: 'price', message: 'Preço inválido. Use um valor como 29,90.' }],
              warnings: [],
              duplicate: null,
              willCreateCategory: true,
            },
            {
              rowNumber: 4,
              category: 'Bebidas',
              name: 'Água Mineral',
              priceRaw: '5,00',
              priceCents: 500,
              description: null,
              availableRaw: 'Sim',
              available: true,
              internalCode: null,
              status: 'ready',
              errors: [],
              warnings: [],
              duplicate: null,
              willCreateCategory: true,
            },
          ],
        }),
      });
    });

    await page.route('**/api/catalog/import/commit', async (route) => {
      commitPayload = route.request().postDataJSON();
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          importId: '99999999-9999-4999-8999-999999999999',
          status: 'completed',
          idempotentReplay: false,
          duplicatePolicy: commitPayload.duplicatePolicy,
          publishMode: commitPayload.publishMode,
          summary: {
            totalSubmitted: commitPayload.items.length,
            createdCategoriesCount: 1,
            createdProductsCount: 2,
            publishedProductsCount: 0,
            skippedRowsCount: 1,
            failedRowsCount: 0,
          },
          rows: [
            {
              rowNumber: 2,
              name: 'X-Burger',
              category: 'Lanches',
              outcome: 'skipped_duplicate',
              message: 'Ignorado porque já existe um produto com este nome nesta categoria.',
            },
            {
              rowNumber: 3,
              name: 'Suco Natural',
              category: 'Bebidas',
              outcome: 'created_draft',
              productId: 'prod-1',
              message: 'Criado como rascunho.',
            },
            {
              rowNumber: 4,
              name: 'Água Mineral',
              category: 'Bebidas',
              outcome: 'created_draft',
              productId: 'prod-2',
              message: 'Criado como rascunho.',
            },
          ],
        }),
      });
    });

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/catalog/import');

    await expect(page.getByRole('heading', { name: 'Importar cardápio' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Modelo Excel/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /CSV Produtos/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /CSV Pizzas/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /CSV Combos/i })).toBeVisible();

    // Testa aba Foto ou PDF quando flag está desligada (estado honesto, sem simular)
    await page.getByRole('tab', { name: /Foto ou PDF/i }).click();
    await expect(page.getByText(/Recurso ainda não ativado neste ambiente/i)).toBeVisible();
    await page.getByRole('tab', { name: /Planilha/i }).click();

    // Testa acesso por teclado no botão de baixar modelo CSV
    await page.getByRole('button', { name: /CSV Produtos/i }).focus();
    await expect(page.getByRole('button', { name: /CSV Produtos/i })).toBeFocused();

    // Envia arquivo CSV de teste
    await page.locator('#menu-import-file-input').setInputFiles({
      name: 'cardapio-teste.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        'Categoria;Produto;Preco;Disponivel;Complementos\nLanches;X-Burger;29,90;Sim;Queijo extra\nBebidas;Suco Natural;abc;Sim;\nBebidas;Água Mineral;5,00;Sim;\n',
        'utf8',
      ),
    });

    // Verifica prévia, aviso de coluna não importada, duplicado e erro
    await expect(page.getByText(/A coluna "Complementos".*não será importada/i)).toBeVisible();
    await expect(page.getByText('Preço inválido. Use um valor como 29,90.')).toBeVisible();
    await expect(page.getByText('Já existe um produto "X-Burger" nesta categoria.')).toBeVisible();

    // Corrige a linha 3 inline (Suco Natural -> 12,00)
    await page.getByRole('button', { name: 'Corrigir' }).nth(1).click();
    await page.locator('#edit-price-3').fill('12,00');
    await page.getByRole('button', { name: 'Salvar correção' }).click();

    await expect(page.getByText('R$ 12,00')).toBeVisible();

    // Confirma importação (padrão seguro: rascunho + ignorar duplicados)
    await page.getByRole('button', { name: /Confirmar e importar 2 item/i }).click();

    await expect(page.getByText('Importação concluída com sucesso!')).toBeVisible();
    expect(commitPayload.publishMode).toBe('draft');
    expect(commitPayload.duplicatePolicy).toBe('skip');
    expect(commitPayload.idempotencyKey).toBeTruthy();

    // Validação responsiva mobile (390px sem overflow horizontal)
    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);
  });

  test('bloqueia acesso quando papel não possui permissão de gerenciar catálogo (cashier)', async ({
    page,
  }) => {
    await setupMockMerchantSession(page, { role: 'cashier' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/catalog/import');
    await expect(page.getByText(/não tem permissão para importar produtos/i)).toBeVisible();
  });

  test('MVP-16G.3: revisa matriz de pizzas fracionadas, combos (com aviso para pizza no combo) e confirma como rascunho em desktop e mobile', async ({
    page,
  }) => {
    await setupMockMerchantSession(page);

    let commitPayload = null;

    await page.route('**/api/catalog/import/preview', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          sourceType: 'xlsx',
          fileName: 'pizzaria-completa.xlsx',
          fileHash: 'f1e2d3c4b5a6f1e2d3c4b5a6f1e2d3c4',
          delimiter: ';',
          sheets: ['Cardapio', 'Pizzas', 'Combos'],
          selectedSheet: 'Cardapio',
          headers: ['Categoria', 'Produto', 'Preco'],
          sampleValues: {},
          mapping: {
            category: 'Categoria',
            name: 'Produto',
            variantName: null,
            price: 'Preco',
            description: null,
            available: null,
            internalCode: null,
          },
          unmappedHeaders: [],
          unsupportedColumnsNotice: [],
          limitationsNotice: [],
          structuredAccess: { canImportPizzas: true, canImportCombos: true },
          pizzas: [
            {
              id: 'pizza-1',
              category: 'Pizzas Tradicionais',
              name: 'Pizza Tradicional',
              description: null,
              available: true,
              pricingPolicy: 'highest',
              sizes: [
                { name: 'Média', slices: 6, diameterCm: null, divisions: [1, 2] },
                { name: 'Grande', slices: 8, diameterCm: null, divisions: [1, 2, 3] },
              ],
              flavors: [
                {
                  name: 'Mussarela',
                  description: 'Mussarela e orégano',
                  pricesBySize: { Média: 4490, Grande: 5690 },
                  willReuseFlavor: true,
                },
                {
                  name: 'Calabresa',
                  description: 'Calabresa e cebola',
                  pricesBySize: { Média: 4690, Grande: 5990 },
                  willReuseFlavor: false,
                },
              ],
              status: 'ready',
              errors: [],
              warnings: [],
              duplicate: null,
              willCreateCategory: true,
            },
          ],
          combos: [
            {
              id: 'combo-1',
              category: 'Combos',
              name: 'Combo Lanche + Refri',
              description: null,
              available: true,
              pricingMode: 'fixed',
              basePriceCents: 3490,
              discountValue: 0,
              groups: [
                {
                  name: 'Lanche principal',
                  kind: 'fixed',
                  minQuantity: 1,
                  maxQuantity: 1,
                  items: [
                    {
                      productName: 'X-Burger',
                      componentKind: 'simple',
                      quantity: 1,
                      surchargeCents: 0,
                      isDefault: true,
                      resolutionStatus: 'matched_import',
                    },
                  ],
                },
              ],
              status: 'ready',
              errors: [],
              warnings: [],
              duplicate: null,
              willCreateCategory: true,
            },
            {
              id: 'combo-pizza-1',
              category: 'Combos',
              name: 'Combo Família com Pizza',
              description: null,
              available: true,
              pricingMode: 'fixed',
              basePriceCents: 6990,
              discountValue: 0,
              groups: [
                {
                  name: 'Pizza',
                  kind: 'fixed',
                  minQuantity: 1,
                  maxQuantity: 1,
                  items: [
                    {
                      productName: 'Pizza Tradicional',
                      componentKind: 'pizza',
                      quantity: 1,
                      surchargeCents: 0,
                      isDefault: true,
                      resolutionStatus: 'unsupported_pizza',
                    },
                  ],
                },
              ],
              status: 'error',
              errors: [
                {
                  field: 'item:Pizza Tradicional',
                  message:
                    'O item "Pizza Tradicional" é uma pizza. Combos com pizza ainda exigem ajuste manual depois no catálogo.',
                },
              ],
              warnings: [],
              duplicate: null,
              willCreateCategory: true,
              hasUnsupportedPizzaComponent: true,
            },
          ],
          summary: {
            totalRows: 1,
            readyRows: 1,
            duplicateRows: 0,
            errorRows: 0,
            newCategoriesCount: 3,
            newCategories: ['Lanches', 'Pizzas Tradicionais', 'Combos'],
            pizzasCount: 1,
            readyPizzasCount: 1,
            pizzaFlavorsCount: 2,
            combosCount: 2,
            readyCombosCount: 1,
          },
          rows: [
            {
              rowNumber: 2,
              category: 'Lanches',
              name: 'X-Burger',
              priceRaw: '28,90',
              priceCents: 2890,
              description: null,
              availableRaw: 'Sim',
              available: true,
              internalCode: null,
              status: 'ready',
              errors: [],
              warnings: [],
              duplicate: null,
              willCreateCategory: true,
            },
          ],
        }),
      });
    });

    await page.route('**/api/catalog/import/commit', async (route) => {
      commitPayload = route.request().postDataJSON();
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          importId: '88888888-8888-4888-8888-888888888888',
          status: 'completed',
          idempotentReplay: false,
          duplicatePolicy: commitPayload.duplicatePolicy,
          publishMode: commitPayload.publishMode,
          summary: {
            totalSubmitted: 3,
            createdCategoriesCount: 3,
            createdProductsCount: 1,
            publishedProductsCount: 0,
            createdPizzasCount: 1,
            publishedPizzasCount: 0,
            createdPizzaFlavorsCount: 1,
            reusedPizzaFlavorsCount: 1,
            createdCombosCount: 1,
            publishedCombosCount: 0,
            skippedRowsCount: 0,
            failedRowsCount: 0,
          },
          rows: [
            {
              rowNumber: 2,
              name: 'X-Burger',
              category: 'Lanches',
              outcome: 'created_draft',
              productId: 'prod-1',
              message: 'Criado como rascunho.',
            },
          ],
          pizzaResults: [
            {
              id: 'pizza-1',
              kind: 'pizza',
              name: 'Pizza Tradicional',
              category: 'Pizzas Tradicionais',
              outcome: 'created_draft',
              productId: 'pizza-prod-1',
              message: 'Pizza criada como rascunho com 2 tamanho(s) e 2 sabor(es).',
            },
          ],
          comboResults: [
            {
              id: 'combo-1',
              kind: 'combo',
              name: 'Combo Lanche + Refri',
              category: 'Combos',
              outcome: 'created_draft',
              productId: 'combo-prod-1',
              message: 'Combo criado como rascunho com 1 etapa(s).',
            },
          ],
        }),
      });
    });

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/catalog/import');

    await page.locator('#menu-import-file-input').setInputFiles({
      name: 'pizzaria-completa.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: Buffer.from('PK\x03\x04mock', 'binary'),
    });

    // Verifica seção de Pizzas com matriz editável e selo de reuso de sabor
    await expect(page.getByText('Pizzas com sabores (1)')).toBeVisible();
    await expect(page.getByText('Reutilizar sabor existente')).toBeVisible();

    // Edita preço inline da Calabresa Grande para 61,90
    const priceInput = page.getByLabel('Preço de Calabresa tamanho Grande');
    await priceInput.fill('61,90');
    await priceInput.blur();

    // Verifica seção de Combos com destaque honesto para combo com pizza
    await expect(page.getByText('Combos (2)')).toBeVisible();
    await expect(page.getByText('Pizza (ajuste manual depois)')).toBeVisible();

    // Confirma importação (envia 1 produto + 1 pizza + 1 combo pronto; ignora combo com erro)
    await page.getByRole('button', { name: /Confirmar e importar 3 item/i }).click();

    await expect(page.getByText('Importação concluída com sucesso!')).toBeVisible();
    await expect(page.getByText('Pizzas e combos processados')).toBeVisible();
    expect(commitPayload.publishMode).toBe('draft');
    expect(commitPayload.pizzas).toHaveLength(1);
    expect(commitPayload.pizzas[0].flavors[1].pricesBySize['Grande']).toBe(6190);
    expect(commitPayload.combos).toHaveLength(1);

    // Validação responsiva mobile 390px sem overflow horizontal
    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);
  });
});

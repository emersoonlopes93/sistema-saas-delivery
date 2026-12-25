'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ mwPage, sfPage, mwOrigin, sfOrigin, apiOrigin, psql, evidenceDir }) => {
  const evidence = path.join(evidenceDir, 'mvp17.3');
  fs.mkdirSync(evidence, { recursive: true });

  const tenant = psql("SELECT id FROM public.tenants WHERE slug='e2e-grill'").trim();
  const store = psql(`SELECT id FROM public.stores WHERE tenant_id='${tenant}' AND slug='centro'`).trim();

  // Seed realistic pizzeria categories, duplicate "Complementos" groups, and 15 flavors with descriptions
  const catPizzas = randomUUID();
  const catCombos = randomUUID();
  const catMista = randomUUID();
  const grpCompA = randomUUID();
  const grpCompB = randomUUID();
  const grpBorda = randomUUID();
  const grpReqPaused = randomUUID();

  psql(`
    INSERT INTO public.catalog_categories(id, tenant_id, name, slug, position, active, default_product_kind)
    VALUES
      ('${catPizzas}', '${tenant}', 'Pizzas Artesanais', 'pizzas-artesanais', 1, true, 'pizza'),
      ('${catCombos}', '${tenant}', 'Combos da Casa', 'combos-da-casa', 2, true, 'combo'),
      ('${catMista}', '${tenant}', 'Especiais do Chef', 'especiais-do-chef', 3, true, 'mixed');

    INSERT INTO public.catalog_modifier_groups(id, tenant_id, name, min_quantity, max_quantity, free_quantity, max_per_option, active)
    VALUES
      ('${grpCompA}', '${tenant}', 'Complementos', 0, 3, 0, 1, true),
      ('${grpCompB}', '${tenant}', 'Complementos', 1, 1, 0, 1, true),
      ('${grpBorda}', '${tenant}', 'Bordas Recheadas', 0, 1, 0, 1, true),
      ('${grpReqPaused}', '${tenant}', 'Massa Obrigatória Pausada', 1, 1, 0, 1, false);

    INSERT INTO public.catalog_modifier_options(tenant_id, group_id, name, price_cents, active)
    VALUES
      ('${tenant}', '${grpCompA}', 'Orégano extra', 0, true),
      ('${tenant}', '${grpCompA}', 'Azeitona preta', 400, true),
      ('${tenant}', '${grpCompA}', 'Bacon crocante', 700, true),
      ('${tenant}', '${grpCompB}', 'Massa Tradicional', 0, true),
      ('${tenant}', '${grpCompB}', 'Massa Fina Crocante', 300, true),
      ('${tenant}', '${grpBorda}', 'Borda de Catupiry Original', 900, true),
      ('${tenant}', '${grpBorda}', 'Borda de Cheddar Cremoso', 900, true),
      ('${tenant}', '${grpReqPaused}', 'Massa Integral', 500, true);
  `);

  const realisticFlavors = [
    ['Calabresa', 'Molho de tomate pelati, mussarela especial, calabresa fatiada e cebola roxa', 5200, 6200, 7400],
    ['Mussarela', 'Molho de tomate pelati, camada generosa de mussarela, tomate fresco e orégano', 4800, 5800, 7000],
    ['Portuguesa', 'Mussarela, presunto cozido, ovos, cebola, ervilha, azeitona preta e orégano', 5600, 6600, 7800],
    ['Marguerita', 'Molho de tomate pelati, mussarela de búfala, manjericão fresco e parmesão', 5400, 6400, 7600],
    ['Frango com Catupiry', 'Frango desfiado temperado, requeijão tipo Catupiry original e orégano', 5800, 6800, 8000],
    ['Quatro Queijos', 'Mussarela, provolone, parmesão curado e gorgonzola sobre molho pelati', 5900, 6900, 8100],
    ['Pepperoni', 'Molho de tomate pelati, mussarela e fatias crocantes de pepperoni americano', 6000, 7000, 8200],
    ['Napolitana', 'Mussarela, rodelas de tomate, alho dourado, parmesão ralado e manjericão', 5100, 6100, 7300],
    ['Toscana', 'Calabresa moída temperada, mussarela, pimentão e cebola caramelizada', 5500, 6500, 7700],
    ['Lombo Canadense', 'Lombo canadense defumado, mussarela, catupiry e azeitonas verdes', 5900, 6900, 8100],
    ['Palmito Especial', 'Coração de palmito macio, mussarela, ervilha fresca e orégano', 5700, 6700, 7900],
    ['Rúcula com Tomate Seco', 'Mussarela de búfala, tomate seco artesanal e rúcula fresca selecionada', 6100, 7100, 8300],
    ['Baiana', 'Calabresa moída, pimenta calabresa, cebola, ovos cozidos e mussarela', 5500, 6500, 7700],
    ['Chocolate com Morango', 'Ganache de chocolate ao leite nobre com morangos frescos fatiados', 5600, 6600, 7800],
    ['Romeu e Julieta', 'Mussarela derretida coberta com goiabada cremosa de cascão', 5400, 6400, 7600],
  ];

  const flavorIds = {};
  for (const [fName, fDesc] of realisticFlavors) {
    const fid = randomUUID();
    flavorIds[fName] = fid;
    psql(`INSERT INTO public.catalog_pizza_flavors(id, tenant_id, name, description, active)
          VALUES('${fid}', '${tenant}', '${fName}', '${fDesc}', true)`);
  }

  // Link grpCompA to an existing simple product as well so it becomes shared
  const burgerId = psql(`SELECT id FROM public.catalog_products WHERE tenant_id='${tenant}' AND name='Burger Classico' LIMIT 1`).trim();
  if (burgerId) {
    psql(`INSERT INTO public.catalog_product_groups(tenant_id, product_id, group_id)
          VALUES('${tenant}', '${burgerId}', '${grpCompA}') ON CONFLICT DO NOTHING`);
  }

  // Create realistic Pizza Tradicional with 3 sizes (Broto, Grande, Família)
  const szBroto = randomUUID();
  const szGrande = randomUUID();
  const szFamilia = randomUUID();
  const vBroto = randomUUID();
  const vGrande = randomUUID();
  const vFamilia = randomUUID();

  const sizeEntries = [
    {
      id: szBroto,
      variantId: vBroto,
      name: 'Broto',
      description: 'Ideal para 1 pessoa',
      diameterCm: 25,
      slices: 4,
      divisions: [1, 2],
      modifierProductId: null,
      modifierGroupIds: [grpCompB, grpBorda],
      flavors: realisticFlavors.map(([fName, , pBroto]) => ({
        flavorId: flavorIds[fName],
        priceCents: pBroto,
        recipeVariantId: null,
      })),
    },
    {
      id: szGrande,
      variantId: vGrande,
      name: 'Grande',
      description: 'Nossa clássica de 8 fatias',
      diameterCm: 35,
      slices: 8,
      divisions: [1, 2, 3, 4],
      modifierProductId: null,
      modifierGroupIds: [grpCompA, grpCompB, grpBorda],
      flavors: realisticFlavors.map(([fName, , , pGrande]) => ({
        flavorId: flavorIds[fName],
        priceCents: pGrande,
        recipeVariantId: null,
      })),
    },
    {
      id: szFamilia,
      variantId: vFamilia,
      name: 'Família',
      description: 'Para compartilhar com até 4 sabores',
      diameterCm: 45,
      slices: 12,
      divisions: [1, 2, 3, 4],
      modifierProductId: null,
      modifierGroupIds: [grpCompA, grpCompB, grpBorda],
      flavors: realisticFlavors.map(([fName, , , , pFamilia]) => ({
        flavorId: flavorIds[fName],
        priceCents: pFamilia,
        recipeVariantId: null,
      })),
    },
  ];

  const ownerId = psql(`SELECT user_id FROM public.tenant_memberships WHERE tenant_id='${tenant}' LIMIT 1`).trim();
  const createdPizza = JSON.parse(
    psql(`SELECT public.pizza_create_draft('${tenant}', '${catPizzas}', 'Pizza Tradicional da Casa', 'Massa artesanal de longa fermentação assada em forno a lenha.', '${ownerId}')`),
  );
  const pizzaId = createdPizza.productId;

  const defJson = JSON.stringify({
    name: 'Pizza Tradicional da Casa',
    description: 'Massa artesanal de longa fermentação assada em forno a lenha.',
    categoryId: catPizzas,
    sizes: sizeEntries,
  }).replace(/'/g, "''");

  psql(`
    SELECT public.pizza_save_definition('${tenant}', '${pizzaId}', ${createdPizza.revision}, '${defJson}'::jsonb, '${ownerId}', true);
    INSERT INTO public.catalog_pizza_stores(tenant_id, store_id, product_id, revision, available, pricing_policy, config)
    VALUES('${tenant}', '${store}', '${pizzaId}', 1, true, 'proportional', '{"unavailableSizeIds":[],"unavailableFlavorIds":[],"prices":[]}'::jsonb);
  `);

  // =========================================================================
  // 1. UNIFIED CATALOG + SIDEBAR + INLINE COMPLEMENTS + HOMOLOGATION FIXES
  // =========================================================================
  await mwPage.setViewportSize({ width: 1440, height: 900 });
  await mwPage.goto(`${mwOrigin}/catalog/products`, { waitUntil: 'domcontentloaded' });
  await mwPage.getByText('Pizza Tradicional da Casa', { exact: true }).first().waitFor({ state: 'visible' });

  // Verify true commercial price is displayed (never R$ 0,00 from internal variant)
  const pizzaRow = mwPage
    .locator('article')
    .filter({ has: mwPage.getByRole('button', { name: 'Pizza Tradicional da Casa', exact: true }) })
    .first();
  const pizzaRowText = await pizzaRow.innerText();
  assert.ok(/48,00/.test(pizzaRowText), `Expected real commercial price starting at 48,00 in unified catalog, got: ${pizzaRowText}`);

  // Capture unified catalog desktop light & dark + mobile 390 light
  await mwPage.screenshot({ path: path.join(evidence, '01-unified-catalog-desktop-light.png') });
  await mwPage.evaluate(() => document.documentElement.classList.add('dark'));
  await mwPage.screenshot({ path: path.join(evidence, '02-unified-catalog-desktop-dark.png') });
  await mwPage.evaluate(() => document.documentElement.classList.remove('dark'));

  await mwPage.setViewportSize({ width: 390, height: 844 });
  assert.equal(await mwPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2), true, 'Unified catalog mobile overflow');
  await mwPage.screenshot({ path: path.join(evidence, '03-unified-catalog-mobile-390-light.png') });
  await mwPage.setViewportSize({ width: 1440, height: 900 });

  // Test inline complements expansion on Burger Classico (shows shared group warning + duplicate disambiguation)
  if (burgerId) {
    const burgerRow = mwPage.locator('article').filter({ hasText: 'Burger Classico' }).first();
    await burgerRow.getByRole('button', { name: /Complementos \(/i }).click();
    await burgerRow.getByText(/Grupo compartilhado com 2 produtos/i).first().waitFor({ state: 'visible' });
    await burgerRow.getByText('Azeitona preta', { exact: true }).waitFor({ state: 'visible' });
    await mwPage.screenshot({ path: path.join(evidence, '04-inline-complements-desktop.png') });

    // Quick inline price edit on Azeitona preta (shared group asks explicit confirmation)
    await burgerRow.getByLabel('Preço da opção Azeitona preta', { exact: true }).fill('4,50');
    await burgerRow.getByRole('button', { name: 'Salvar preço de Azeitona preta', exact: true }).click();
    const confirmShared = mwPage.getByRole('dialog', { name: /Confirmar alteração na lista compartilhada/i });
    await confirmShared.waitFor({ state: 'visible' });
    await confirmShared.getByRole('button', { name: /Aplicar nos 2 produtos/i }).click();
    await burgerRow.getByText(/atualizado para R\$\s*4,50/i).waitFor({ state: 'visible' });
    assert.equal(
      psql(`SELECT price_cents FROM public.catalog_modifier_options WHERE group_id='${grpCompA}' AND name='Azeitona preta'`).trim(),
      '450',
    );
  }

  // Test category default_product_kind quick creation (+ on Pizzas Artesanais -> opens PizzaEditorModal)
  await mwPage.getByRole('button', { name: 'Novo item em Pizzas Artesanais', exact: true }).click();
  let dlg = mwPage.getByRole('dialog');
  await dlg.getByLabel('Nome da pizza', { exact: true }).waitFor({ state: 'visible' });
  assert.equal(await dlg.getByLabel('Categoria da pizza', { exact: true }).inputValue(), catPizzas);
  await dlg.getByRole('button', { name: 'Fechar', exact: true }).last().click();
  await dlg.waitFor({ state: 'hidden' });

  // Test category default_product_kind on Combos da Casa -> opens ComboEditorModal
  await mwPage.getByRole('button', { name: 'Novo item em Combos da Casa', exact: true }).click();
  dlg = mwPage.getByRole('dialog');
  await dlg.locator('#combo-name').waitFor({ state: 'visible' });
  assert.equal(await dlg.locator('#combo-category').inputValue(), catCombos);
  await dlg.getByRole('button', { name: /Fechar/i }).first().click();
  await dlg.waitFor({ state: 'hidden' });

  // Test category default_product_kind on Especiais do Chef (mixed) -> opens type chooser
  await mwPage.getByRole('button', { name: 'Novo item em Especiais do Chef', exact: true }).click();
  dlg = mwPage.getByRole('dialog');
  await dlg.getByText('Que tipo de item deseja criar?').or(dlg.getByText('Novo item em Especiais do Chef')).waitFor({ state: 'visible' });
  await dlg.getByRole('button', { name: /Fechar/i }).first().click();
  await dlg.waitFor({ state: 'hidden' });

  // =========================================================================
  // 2. OWNER HOMOLOGATION SEQUENCE: PAUSED FLAVOR + SAVE DRAFT + PUBLISH
  // =========================================================================
  await mwPage.getByRole('button', { name: /Sabores de pizza/i }).click();
  const flavDlg = mwPage.getByRole('dialog', { name: /Biblioteca de sabores de pizza/i });
  await flavDlg.waitFor({ state: 'visible' });
  // Clicking the flavor name must NEVER toggle its availability!
  await flavDlg.getByText('Calabresa', { exact: true }).first().click();
  assert.equal(psql(`SELECT active FROM public.catalog_pizza_flavors WHERE id='${flavorIds.Calabresa}'`).trim(), 't');

  await mwPage.screenshot({ path: path.join(evidence, '05-flavor-library-desktop.png') });

  // Pause Calabresa explicitly
  if (!mwPage.listeners('dialog').length) {
    mwPage.on('dialog', (d) => void d.accept().catch(() => {}));
  }
  await flavDlg.getByRole('button', { name: 'Pausar sabor Calabresa', exact: true }).click();
  await flavDlg.getByText(/pausado globalmente/i).waitFor({ state: 'visible' });
  assert.equal(psql(`SELECT active FROM public.catalog_pizza_flavors WHERE id='${flavorIds.Calabresa}'`).trim(), 'f');
  await flavDlg.getByRole('button', { name: 'Fechar', exact: true }).first().click();
  await flavDlg.waitFor({ state: 'hidden' });

  // Open Pizza Tradicional da Casa -> Edit -> Save Draft (200) -> Publish (201) with paused flavor
  const pizzaActions = pizzaRow.getByLabel('Ações de Pizza Tradicional da Casa', { exact: true });
  await pizzaActions.scrollIntoViewIfNeeded();
  if (await pizzaActions.getAttribute('aria-expanded') !== 'true') await pizzaActions.click();
  await mwPage.getByRole('menuitem', { name: 'Configurar pizza', exact: true }).click();
  dlg = mwPage.getByRole('dialog');
  await dlg.getByLabel('Descrição', { exact: true }).fill('Massa artesanal de longa fermentação (revisada com sabor pausado).');
  await dlg.getByRole('tab', { name: /Tamanhos e sabores/i }).click();
  await dlg.getByText('Pausado globalmente', { exact: true }).first().waitFor({ state: 'visible' });
  await dlg.getByLabel('Preço Mussarela Grande', { exact: true }).fill('59');

  await mwPage.screenshot({ path: path.join(evidence, '06-pizza-matrix-desktop-light.png') });
  await mwPage.setViewportSize({ width: 390, height: 844 });
  assert.equal(await mwPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2), true, 'Pizza matrix mobile overflow');
  await mwPage.screenshot({ path: path.join(evidence, '07-pizza-matrix-mobile-390.png') });
  await mwPage.setViewportSize({ width: 1440, height: 900 });

  // Check duplicate "Complementos" disambiguation in Tab 3 (Complementos)
  await dlg.getByRole('tab', { name: /Complementos/i }).click();
  const compBadges = await dlg.getByRole('group', { name: 'Complementos de Grande', exact: true }).getByText('Complementos', { exact: true }).count();
  assert.ok(compBadges >= 2, 'Both Complementos groups should be visible and disambiguated');
  await dlg.getByRole('group', { name: 'Complementos de Grande', exact: true }).getByText(/Obrigatório \(1 a 1\)/).first().waitFor({ state: 'visible' });
  await dlg.getByRole('group', { name: 'Complementos de Grande', exact: true }).getByText(/Opcional \(até 3\)/).first().waitFor({ state: 'visible' });
  await mwPage.screenshot({ path: path.join(evidence, '08-pizza-complements-disambiguated.png') });

  // Save draft & publish with paused flavor
  const draftResPromise = mwPage.waitForResponse((r) => r.url().endsWith(`/pizzas/${pizzaId}/definition`) && r.request().method() === 'PUT');
  await dlg.getByRole('button', { name: 'Salvar rascunho', exact: true }).click();
  assert.equal((await draftResPromise).status(), 200, 'Saving draft with paused flavor must return 200');
  await dlg.getByText('Rascunho salvo.', { exact: true }).waitFor({ state: 'visible' });

  const pubResPromise = mwPage.waitForResponse((r) => r.url().endsWith(`/pizzas/${pizzaId}/publish`) && r.request().method() === 'POST');
  await dlg.getByRole('button', { name: 'Publicar configuração', exact: true }).click();
  assert.equal((await pubResPromise).status(), 201, 'Publishing pizza with paused flavor must return 201');
  await dlg.waitFor({ state: 'hidden' });

  // Confirm paused flavor stayed paused after publication
  assert.equal(psql(`SELECT active FROM public.catalog_pizza_flavors WHERE id='${flavorIds.Calabresa}'`).trim(), 'f');

  // Reopen Flavor Library and reactivate Calabresa
  await mwPage.getByRole('button', { name: /Sabores de pizza/i }).click();
  await flavDlg.waitFor({ state: 'visible' });
  await flavDlg.getByRole('button', { name: 'Reativar sabor Calabresa', exact: true }).click();
  await flavDlg.getByText(/reativado para venda/i).waitFor({ state: 'visible' });
  await flavDlg.getByRole('button', { name: 'Fechar', exact: true }).first().click();
  await flavDlg.waitFor({ state: 'hidden' });

  // Capture Tab 4 (Disponibilidade e preços)
  await pizzaRow.getByRole('button', { name: 'Unidade e preços', exact: true }).click();
  dlg = mwPage.getByRole('dialog');
  await dlg.getByText(/Pizza pronta e disponível para venda/i).waitFor({ state: 'visible' });
  await mwPage.screenshot({ path: path.join(evidence, '09-pizza-store-availability-tab4.png') });
  await dlg.getByRole('button', { name: 'Fechar', exact: true }).last().click();
  await dlg.waitFor({ state: 'hidden' });

  // =========================================================================
  // 3. TEST HTTP 400 RECOVERY IN PIZZA EDITOR (invalid size name stays closable)
  // =========================================================================
  await mwPage.getByRole('button', { name: 'Novo item em Pizzas Artesanais', exact: true }).click();
  dlg = mwPage.getByRole('dialog');
  await dlg.getByLabel('Nome da pizza', { exact: true }).fill('Pizza Validação 400');
  await dlg.getByRole('tab', { name: /Tamanhos e sabores/i }).click();
  await dlg.getByRole('button', { name: 'Publicar configuração', exact: true }).click();
  await dlg.getByRole('alert').waitFor({ state: 'visible' });
  assert.equal(await dlg.isVisible(), true);
  // Close safely after error
  await dlg.getByRole('button', { name: 'Fechar', exact: true }).last().click();
  await dlg.waitFor({ state: 'hidden' });

  // =========================================================================
  // 4. STOREFRONT VISUAL CONFIGURATOR (DOZENS OF FLAVORS, SEARCH, FRACTIONS, LIGHT & DARK)
  // =========================================================================
  await sfPage.setViewportSize({ width: 1280, height: 900 });
  await sfPage.goto(`${sfOrigin}/menu/e2e-grill/centro`, { waitUntil: 'domcontentloaded' });
  await sfPage.locator('.pizza-card .product').filter({ hasText: 'Pizza Tradicional da Casa' }).first().click();
  const sfDlg = sfPage.getByRole('dialog', { name: 'Configurar Pizza Tradicional da Casa', exact: true });
  await sfDlg.waitFor({ state: 'visible' });

  // Select Grande (35 cm · 8 fatias) and 4 partes
  await sfDlg.getByRole('radio', { name: /Grande/i }).click();
  await sfDlg.getByRole('radio', { name: /4 partes/i }).click();

  // Select 3/4 Calabresa
  await sfDlg.getByLabel('Buscar sabor', { exact: true }).fill('Calabresa');
  await sfDlg.getByRole('button', { name: 'Adicionar parte de Calabresa', exact: true }).click();
  await sfDlg.getByRole('button', { name: 'Adicionar parte de Calabresa', exact: true }).click();
  await sfDlg.getByRole('button', { name: 'Adicionar parte de Calabresa', exact: true }).click();

  // Search for Catupiry ingredient and add 1/4 Frango com Catupiry
  await sfDlg.getByLabel('Buscar sabor', { exact: true }).fill('Catupiry');
  await sfDlg.getByRole('button', { name: 'Adicionar parte de Frango com Catupiry', exact: true }).click();
  await sfDlg.getByLabel('Limpar busca de sabor', { exact: true }).click();

  // Select required Massa Tradicional and optional Borda de Catupiry Original
  await sfDlg.getByRole('radio', { name: /Massa Tradicional/i }).click();
  await sfDlg.getByRole('radio', { name: /Borda de Catupiry Original/i }).click();

  await sfDlg.getByText('3/4 Calabresa', { exact: false }).waitFor({ state: 'visible' });
  await sfDlg.getByText('1/4 Frango com Catupiry', { exact: false }).waitFor({ state: 'visible' });
  await sfDlg.getByRole('button', { name: /Adicionar · R\$/ }).waitFor({ state: 'visible' });
  await sfDlg.locator('.pz-scroll').evaluate((el) => { el.scrollTop = 0; });

  // Desktop Light & Dark screenshots
  await sfPage.screenshot({ path: path.join(evidence, '10-storefront-pizza-desktop-light.png') });
  await sfPage.evaluate(() => document.querySelector('.site')?.classList.add('dark'));
  await sfPage.waitForTimeout(200);
  await sfPage.screenshot({ path: path.join(evidence, '11-storefront-pizza-desktop-dark.png') });
  await sfPage.evaluate(() => document.querySelector('.site')?.classList.remove('dark'));

  // Tablet 768 & Mobile 390/360 overflow & screenshots
  await sfPage.setViewportSize({ width: 768, height: 900 });
  assert.equal(await sfPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2), true, 'Storefront pizza modal overflow at 768');
  await sfPage.screenshot({ path: path.join(evidence, '12-storefront-pizza-tablet-768.png') });

  await sfPage.setViewportSize({ width: 390, height: 844 });
  assert.equal(await sfPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2), true, 'Storefront pizza modal overflow at 390');
  await sfPage.screenshot({ path: path.join(evidence, '13-storefront-pizza-mobile-390.png') });

  await sfPage.setViewportSize({ width: 360, height: 800 });
  assert.equal(await sfPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2), true, 'Storefront pizza modal overflow at 360');
  await sfPage.screenshot({ path: path.join(evidence, '14-storefront-pizza-mobile-360-dark.png') });

  // Confirm add to cart -> open cart -> edit -> Atualizar pizza
  await sfPage.setViewportSize({ width: 1280, height: 900 });
  await sfDlg.getByRole('button', { name: /Adicionar · R\$/ }).click();
  await sfDlg.waitFor({ state: 'hidden' });

  await sfPage.getByRole('button', { name: /Sacola|Carrinho/ }).first().click();
  const bag = sfPage.locator('dialog.sheet[open]');
  await bag
    .locator('.cart-line')
    .filter({ hasText: 'Pizza Tradicional da Casa' })
    .getByRole('button', { name: 'Editar pizza', exact: true })
    .first()
    .click();
  await sfDlg.waitFor({ state: 'visible' });
  await sfDlg.getByRole('button', { name: /Atualizar pizza · R\$/ }).waitFor({ state: 'visible' });
  await sfDlg.getByRole('button', { name: /Atualizar pizza · R\$/ }).click();
  await sfDlg.waitFor({ state: 'hidden' });
  await bag.getByRole('button', { name: 'Fechar carrinho', exact: true }).click();

  // =========================================================================
  // 5. POS VISUAL PIZZA CONFIGURATOR SCREENSHOTS
  // =========================================================================
  await mwPage.setViewportSize({ width: 1280, height: 860 });
  await mwPage.goto(`${mwOrigin}/pos`, { waitUntil: 'domcontentloaded' });
  await mwPage.getByRole('button', { name: /Pizza Tradicional da Casa.*a partir de/ }).click();
  const posDlg = mwPage.getByRole('dialog', { name: 'Configurar Pizza Tradicional da Casa', exact: true });
  await posDlg.waitFor({ state: 'visible' });
  await posDlg.getByRole('radio', { name: /Grande/i }).click();
  await posDlg.getByRole('radio', { name: /Meio a meio/i }).click();
  await posDlg.getByRole('button', { name: 'Adicionar parte de Calabresa', exact: true }).click();
  await posDlg.getByRole('button', { name: 'Adicionar parte de Portuguesa', exact: true }).click();
  await posDlg.getByRole('radio', { name: /Massa Tradicional/i }).click();
  await posDlg.getByRole('button', { name: /Adicionar · R\$/ }).waitFor({ state: 'visible' });
  await posDlg.locator('.pz-scroll').evaluate((el) => { el.scrollTop = 0; });
  await mwPage.screenshot({ path: path.join(evidence, '15-pos-pizza-desktop.png') });

  await mwPage.setViewportSize({ width: 390, height: 844 });
  assert.equal(await mwPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2), true, 'POS pizza modal overflow at 390');
  await mwPage.screenshot({ path: path.join(evidence, '16-pos-pizza-mobile-390.png') });
  await posDlg.getByRole('button', { name: 'Fechar configuração de pizza', exact: true }).click();
  await posDlg.waitFor({ state: 'hidden' });
  await mwPage.setViewportSize({ width: 1280, height: 860 });

  console.log('MVP17_3_BROWSER_PASS unified_catalog paused_flavor_homologation duplicate_complements_disambiguated visual_storefront_pos_15_flavors 16_screenshots');
};

'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const path = require('node:path');

module.exports = async ({ mwPage, sfPage, mwOrigin, sfOrigin, apiOrigin, psql, attachProxyRouting, evidenceDir }) => {
  const evidence = path.join(evidenceDir, 'mvp17.2');
  const pid = psql("SELECT id FROM public.catalog_products WHERE name='Pizza E2E'").trim();
  const tenant = psql(`SELECT tenant_id FROM public.catalog_products WHERE id='${pid}'`).trim();
  const [category, group, option] = Array.from({ length: 3 }, randomUUID);
  psql(`INSERT INTO public.catalog_categories(id,tenant_id,name,slug,active) VALUES('${category}','${tenant}','Pizzas revisadas','pizzas-revisadas',true);
    INSERT INTO public.catalog_modifier_groups(id,tenant_id,name,min_quantity,max_quantity,free_quantity,max_per_option,active) VALUES('${group}','${tenant}','Adicionais revisão',0,1,0,1,true);
    INSERT INTO public.catalog_modifier_options(id,tenant_id,group_id,name,price_cents,active) VALUES('${option}','${tenant}','${group}','Extra revisão',200,true);`);

  if (!mwPage.listeners('dialog').length) {
    mwPage.on('dialog', (d) => void d.accept().catch(() => {}));
  }
  let name = 'Pizza E2E';
  const row = (page = mwPage) => page.locator('article').filter({ hasText: name });
  const openEditor = async () => {
    const actions = row().getByLabel(`Ações de ${name}`, { exact: true });
    await actions.scrollIntoViewIfNeeded();
    if (await actions.getAttribute('aria-expanded') !== 'true') await actions.click();
    await mwPage.getByRole('menuitem', { name: 'Configurar pizza', exact: true }).click();
    return mwPage.getByRole('dialog');
  };
  const openUnit = async (page = mwPage) => {
    await row(page).getByRole('button', { name: 'Unidade e preços', exact: true }).click();
    return page.getByRole('dialog');
  };
  const submitUnit = async (page, modal, status = 200) => {
    const pending = page.waitForResponse((r) => r.url().endsWith(`/pizzas/${pid}/store`) && r.request().method() === 'PUT');
    await modal.getByRole('button', { name: 'Salvar', exact: true }).click();
    assert.equal((await pending).status(), status);
    if (status === 200) await modal.waitFor({ state: 'hidden' });
  };
  const publish = async (modal) => {
    const pending = mwPage.waitForResponse((r) => r.url().endsWith(`/pizzas/${pid}/publish`));
    await modal.getByRole('button', { name: 'Publicar configuração', exact: true }).click();
    assert.equal((await pending).status(), 201);
    await modal.waitFor({ state: 'hidden' });
  };
  const publicDetail = async () => {
    const r = await fetch(`${apiOrigin}/api/public/menu/e2e-grill/centro/pizzas/${pid}`);
    assert.equal(r.status, 200);
    return r.json();
  };

  await mwPage.goto(`${mwOrigin}/catalog/products?kind=pizza`, { waitUntil: 'domcontentloaded' });
  const before = await publicDetail();
  let modal = await openEditor();
  await modal.getByLabel('Nome da pizza', { exact: true }).fill('Pizza Revisada E2E');
  await modal.getByLabel('Descrição', { exact: true }).fill('Descrição em rascunho');
  await modal.getByLabel('Categoria da pizza', { exact: true }).selectOption(category);

  await modal.getByRole('tab', { name: /Tamanhos e sabores/i }).click();
  const grande = modal.getByRole('group', { name: 'Tamanho 1', exact: true });
  await grande.getByLabel('4 partes', { exact: true }).check();
  await modal.getByLabel('Preço Frango E2E Grande', { exact: true }).fill('62');
  await modal.getByRole('button', { name: 'Adicionar tamanho', exact: true }).click();
  let broto = modal.getByRole('group', { name: 'Tamanho 2', exact: true });
  await broto.getByLabel('Nome', { exact: true }).fill('Broto');
  await modal.getByLabel('Habilitar Frango E2E em Broto', { exact: true }).check();
  await modal.getByLabel('Preço Frango E2E Broto', { exact: true }).fill('40');

  await modal.getByRole('tab', { name: /Complementos/i }).click();
  await modal.getByRole('group', { name: 'Complementos de Grande', exact: true }).getByLabel('Adicionais revisão', { exact: true }).check();

  const draftSaved = mwPage.waitForResponse((r) => r.url().endsWith(`/pizzas/${pid}/definition`) && r.request().method() === 'PUT');
  await modal.getByRole('button', { name: 'Salvar rascunho', exact: true }).click();
  assert.equal((await draftSaved).status(), 200);
  await modal.getByText('Rascunho salvo.', { exact: true }).waitFor();
  const still = await publicDetail();
  for (const field of ['name', 'description', 'categoryId', 'version', 'sizes']) {
    assert.deepEqual(still[field], before[field], `Draft leaked ${field}`);
  }
  await modal.getByRole('button', { name: 'Fechar', exact: true }).last().click();
  await modal.waitFor({ state: 'hidden' });

  modal = await openEditor();
  assert.equal(await modal.getByLabel('Nome da pizza', { exact: true }).inputValue(), 'Pizza Revisada E2E');
  assert.equal(await modal.getByLabel('Descrição', { exact: true }).inputValue(), 'Descrição em rascunho');
  assert.equal(await modal.getByLabel('Categoria da pizza', { exact: true }).inputValue(), category);
  await modal.getByRole('tab', { name: /Tamanhos e sabores/i }).click();
  assert.equal(await modal.getByLabel('Preço Frango E2E Grande', { exact: true }).inputValue(), '62');
  await publish(modal);
  name = 'Pizza Revisada E2E';

  const live = await publicDetail();
  assert.equal(live.name, name);
  assert.equal(live.categoryId, category);
  assert.equal(live.description, 'Descrição em rascunho');
  assert.equal(live.version, before.version + 1);

  modal = await openUnit();
  await modal.getByRole('group', { name: 'Grande', exact: true }).getByLabel('Calabresa E2E — preço nesta unidade (R$)', { exact: true }).fill('52');
  await modal.getByRole('group', { name: 'Broto', exact: true }).getByLabel('Frango E2E — preço nesta unidade (R$)', { exact: true }).fill('44');
  await submitUnit(mwPage, modal);

  // Two live forms use the real API and database CAS; no mocked 409 response.
  const second = await mwPage.context().newPage();
  await attachProxyRouting(second, mwOrigin);
  await second.goto(`${mwOrigin}/catalog/products?kind=pizza`, { waitUntil: 'domcontentloaded' });
  modal = await openUnit();
  await modal.getByRole('group', { name: 'Grande', exact: true }).waitFor();
  const oldForm = await openUnit(second);
  await oldForm.getByRole('group', { name: 'Grande', exact: true }).waitFor();
  await modal.getByLabel('Frango E2E disponível nesta unidade', { exact: true }).uncheck();
  await submitUnit(mwPage, modal);

  const oldPrice = oldForm.getByRole('group', { name: 'Grande', exact: true }).getByLabel('Calabresa E2E — preço nesta unidade (R$)', { exact: true });
  await oldPrice.fill('51');
  await submitUnit(second, oldForm, 409);
  assert.equal(await oldPrice.inputValue(), '51');
  assert.equal(await oldForm.getByLabel('Frango E2E disponível nesta unidade', { exact: true }).isChecked(), true);
  await oldForm.getByRole('alert').waitFor();
  await oldForm.screenshot({ path: path.join(evidence, 'review-store-conflict.png') });
  await oldForm.getByRole('button', { name: 'Carregar configuração atual', exact: true }).click();
  await oldForm.getByText('Configuração atual carregada. Revise os valores antes de salvar.', { exact: true }).waitFor();
  assert.equal(await oldPrice.inputValue(), '52');
  assert.equal(await oldForm.getByLabel('Frango E2E disponível nesta unidade', { exact: true }).isChecked(), false);
  await oldPrice.fill('53');
  await submitUnit(second, oldForm);
  await second.close();

  await mwPage.reload({ waitUntil: 'domcontentloaded' });
  modal = await openUnit();
  assert.equal(await modal.getByRole('group', { name: 'Grande', exact: true }).getByLabel('Calabresa E2E — preço nesta unidade (R$)', { exact: true }).inputValue(), '53');
  assert.equal(await modal.getByLabel('Frango E2E disponível nesta unidade', { exact: true }).isChecked(), false);
  await modal.screenshot({ path: path.join(evidence, 'review-store-cas.png') });
  await modal.getByLabel('Frango E2E disponível nesta unidade', { exact: true }).check();
  await modal.getByRole('group', { name: 'Grande', exact: true }).getByLabel('Calabresa E2E — preço nesta unidade (R$)', { exact: true }).fill('50');
  await modal.getByRole('group', { name: 'Grande', exact: true }).getByLabel('Frango E2E — preço nesta unidade (R$)', { exact: true }).fill('60');
  await submitUnit(mwPage, modal);

  // Cart edit retains quantity, notes and whole-pizza extras; prices and availability are live.
  await sfPage.goto(`${sfOrigin}/menu/e2e-grill/centro`, { waitUntil: 'domcontentloaded' });
  await sfPage.locator('.pizza-card .product').filter({ hasText: name }).click();
  const pizza = sfPage.getByRole('dialog', { name: `Configurar ${name}`, exact: true });
  await pizza.getByRole('radio', { name: /4 partes/i }).click();
  for (let i = 0; i < 3; i += 1) {
    await pizza.getByRole('button', { name: 'Adicionar parte de Calabresa E2E', exact: true }).click();
  }
  await pizza.getByRole('button', { name: 'Adicionar parte de Frango E2E', exact: true }).click();
  await pizza.getByRole('radio', { name: /Extra revisão/i }).click();
  await pizza.getByLabel('Observações', { exact: true }).fill('Manter observação');
  await pizza.getByLabel('Quantidade', { exact: true }).fill('2');
  await pizza.getByRole('button', { name: /Adicionar.*109,00/ }).click();
  await pizza.waitFor({ state: 'hidden' });

  await sfPage.getByRole('button', { name: /Sacola|Carrinho/ }).first().click();
  const bag = sfPage.locator('dialog.sheet[open]');
  await bag.getByText(/3\/4 Calabresa E2E/).waitFor();
  await bag.getByRole('button', { name: 'Editar pizza', exact: true }).click();
  assert.equal(await pizza.getByLabel('Quantidade', { exact: true }).inputValue(), '2');
  assert.equal(await pizza.getByLabel('Observações', { exact: true }).inputValue(), 'Manter observação');
  assert.equal(await pizza.getByRole('radio', { name: /Extra revisão/i }).getAttribute('aria-checked'), 'true');
  // Troca 1 parte de Calabresa por Frango (passando para 2/4 Calabresa + 2/4 Frango)
  await pizza.getByRole('button', { name: 'Remover parte de Calabresa E2E', exact: true }).click();
  await pizza.getByRole('button', { name: 'Adicionar parte de Frango E2E', exact: true }).click();
  await pizza.getByRole('button', { name: /Atualizar pizza.*114,00/ }).click();
  await pizza.waitFor({ state: 'hidden' });
  assert.equal(await bag.getByRole('button', { name: 'Editar pizza', exact: true }).count(), 1);
  await bag.getByText(/1\/2 Calabresa E2E/).waitFor();

  modal = await openUnit();
  await modal.getByRole('group', { name: 'Grande', exact: true }).getByLabel('Frango E2E — preço nesta unidade (R$)', { exact: true }).fill('64');
  await modal.getByLabel('Frango E2E disponível nesta unidade', { exact: true }).uncheck();
  await submitUnit(mwPage, modal);
  await bag.getByRole('button', { name: 'Editar pizza', exact: true }).click();
  await pizza.getByRole('alert').waitFor();
  assert.equal(await pizza.getByRole('button', { name: 'Substitua o item indisponível', exact: true }).isEnabled(), true);
  assert.equal(await pizza.getByLabel('Quantidade', { exact: true }).inputValue(), '2');
  assert.equal(await pizza.getByLabel('Observações', { exact: true }).inputValue(), 'Manter observação');
  await pizza.getByRole('button', { name: 'Fechar configuração de pizza', exact: true }).click();

  modal = await openUnit();
  await modal.getByLabel('Frango E2E disponível nesta unidade', { exact: true }).check();
  await submitUnit(mwPage, modal);
  await bag.getByRole('button', { name: 'Editar pizza', exact: true }).click();
  await pizza.getByRole('button', { name: /Atualizar pizza.*118,00/ }).click();
  await pizza.waitFor({ state: 'hidden' });

  // Keep the original whole-pizza POS test; this additional sale proves unequal fractions.
  await mwPage.goto(`${mwOrigin}/pos`, { waitUntil: 'domcontentloaded' });
  await mwPage.getByRole('button', { name: new RegExp(`${name}.*a partir de`) }).click();
  const pos = mwPage.getByRole('dialog', { name: `Configurar ${name}`, exact: true });
  await pos.getByRole('radio', { name: /4 partes/i }).click();
  for (let i = 0; i < 3; i += 1) {
    await pos.getByRole('button', { name: 'Adicionar parte de Calabresa E2E', exact: true }).click();
  }
  await pos.getByRole('button', { name: 'Adicionar parte de Frango E2E', exact: true }).click();
  await pos.getByRole('radio', { name: /Extra revisão/i }).click();
  await pos.getByLabel('Quantidade', { exact: true }).fill('2');
  await pos.getByLabel('Observações', { exact: true }).fill('PDV fracionado');
  await pos.getByRole('button', { name: /Adicionar.*111,00/ }).click();
  await pos.waitFor({ state: 'hidden' });
  await mwPage.getByLabel('Nome de identificação no balcão', { exact: true }).fill('PDV Revisão E2E');
  await mwPage.getByRole('button', { name: 'Cartão', exact: true }).click();
  const sale = mwPage.waitForResponse((r) => r.url().endsWith('/pos/orders') && r.request().method() === 'POST');
  await mwPage.getByTestId('pos-submit-order').click();
  assert.equal((await sale).status(), 201);

  const item = JSON.parse(
    psql("SELECT to_jsonb(oi) FROM public.order_items oi JOIN public.orders o ON o.id=oi.order_id WHERE o.customer_name='PDV Revisão E2E'").trim(),
  );
  assert.equal(item.quantity, 2);
  assert.equal(item.total_cents, 11100);
  assert.equal(item.notes, 'PDV fracionado');
  assert.equal(item.composition_snapshot.modifiers[0].quantity, 1);
  assert.ok(item.composition_snapshot.flavors.some((f) => f.name === 'Calabresa E2E' && f.numerator === 3 && f.denominator === 4));
  assert.ok(item.composition_snapshot.flavors.some((f) => f.name === 'Frango E2E' && f.numerator === 1 && f.denominator === 4));

  // Retired, hidden overrides no longer block a store update or pause.
  await mwPage.goto(`${mwOrigin}/catalog/products?kind=pizza`, { waitUntil: 'domcontentloaded' });
  modal = await openEditor();
  await modal.getByRole('tab', { name: /Tamanhos e sabores/i }).click();
  broto = modal.getByRole('group', { name: 'Tamanho 2', exact: true });
  await broto.getByRole('button', { name: 'Remover tamanho', exact: true }).click();
  await modal.getByLabel('Habilitar Frango E2E em Grande', { exact: true }).uncheck();
  await publish(modal);

  modal = await openUnit();
  assert.equal(await modal.getByRole('group', { name: 'Broto', exact: true }).count(), 0);
  assert.equal(await modal.getByRole('group', { name: 'Grande', exact: true }).getByLabel('Calabresa E2E — preço nesta unidade (R$)', { exact: true }).inputValue(), '50');
  await modal.getByLabel('Disponível nesta unidade', { exact: true }).uncheck();
  await modal.getByLabel('Política de preços', { exact: true }).selectOption('highest');
  await submitUnit(mwPage, modal);

  const config = JSON.parse(psql(`SELECT config FROM public.catalog_pizza_stores WHERE product_id='${pid}'`).trim());
  assert.equal(config.prices.length, 1);
  assert.equal(config.prices[0].priceCents, 5000);
  assert.equal(
    psql("SELECT composition_snapshot->>'pizzaName' FROM public.order_items oi JOIN public.orders o ON o.id=oi.order_id WHERE o.customer_name='Cliente Pizza E2E'").trim(),
    'Pizza E2E',
  );
  console.log('MVP17_2_REVIEW_BROWSER_PASS draft_publication store_reconciliation real_409_recovery cart_edit_live_price_availability pos_3quarters_extras_notes_quantity');
};

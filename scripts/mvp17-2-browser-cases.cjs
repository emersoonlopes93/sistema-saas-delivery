'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ mwPage, sfPage, mwOrigin, sfOrigin, apiOrigin, categoryId, psql, attachProxyRouting, evidenceDir }) => {
  const evidence = path.join(evidenceDir, 'mvp17.2');
  fs.mkdirSync(evidence, { recursive: true });

  await mwPage.goto(`${mwOrigin}/catalog/products?kind=pizza`, { waitUntil: 'domcontentloaded' });
  try {
    await mwPage.getByRole('heading', { name: 'Produtos', exact: true }).waitFor();
  } catch (error) {
    console.error('PIZZA_START_DIAGNOSTIC', await mwPage.locator('body').innerText());
    await mwPage.screenshot({ path: path.join(evidence, 'review-failure.png') });
    throw error;
  }

  // Criar sabores na Biblioteca de Sabores
  await mwPage.getByRole('button', { name: /Sabores de pizza/i }).click();
  let flavorsDlg = mwPage.getByRole('dialog', { name: /Biblioteca de sabores de pizza/i });
  await flavorsDlg.waitFor({ state: 'visible' });
  for (const [name, desc] of [
    ['Calabresa E2E', 'Molho de tomate pelati, mussarela, calabresa fatiada e cebola roxa'],
    ['Frango E2E', 'Frango desfiado temperado, requeijão cremoso e orégano'],
  ]) {
    await flavorsDlg.getByRole('button', { name: 'Novo sabor', exact: true }).click();
    await flavorsDlg.getByLabel('Nome do sabor', { exact: true }).fill(name);
    await flavorsDlg.getByLabel('Descrição e ingredientes', { exact: true }).fill(desc);
    await flavorsDlg.getByRole('button', { name: 'Criar sabor', exact: true }).click();
    await flavorsDlg.getByText(name, { exact: true }).first().waitFor({ state: 'visible' });
  }
  await flavorsDlg.getByRole('button', { name: 'Fechar', exact: true }).first().click();
  await flavorsDlg.waitFor({ state: 'hidden' });

  // Criar Pizza E2E usando o Editor Unificado (4 abas)
  await mwPage.getByRole('button', { name: 'Nova pizza', exact: true }).click();
  let modal = mwPage.getByRole('dialog');
  await modal.waitFor({ state: 'visible' });
  await modal.getByLabel('Nome da pizza', { exact: true }).fill('Pizza E2E');
  await modal.getByLabel('Categoria da pizza', { exact: true }).selectOption(categoryId);

  await modal.getByRole('tab', { name: /Tamanhos e sabores/i }).click();
  await modal.getByRole('button', { name: 'Adicionar tamanho', exact: true }).click();
  await modal.getByLabel('Nome', { exact: true }).fill('Grande');
  await modal.getByLabel('Habilitar Calabresa E2E em Grande', { exact: true }).check();
  await modal.getByLabel('Habilitar Frango E2E em Grande', { exact: true }).check();
  await modal.getByLabel('Preço Calabresa E2E Grande', { exact: true }).fill('50');
  await modal.getByLabel('Preço Frango E2E Grande', { exact: true }).fill('60');

  for (const width of [360, 768, 1280]) {
    await mwPage.setViewportSize({ width, height: 900 });
    assert.ok(
      await mwPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2),
      `Pizza editor overflow at ${width}`,
    );
    await mwPage.screenshot({ path: path.join(evidence, `editor-${width}.png`) });
  }

  const published = mwPage.waitForResponse((r) => r.url().endsWith('/publish') && r.request().method() === 'POST');
  await modal.getByRole('button', { name: 'Publicar configuração', exact: true }).click();
  assert.equal((await published).status(), 201);
  await modal.waitFor({ state: 'hidden' });

  const row = mwPage.locator('article').filter({ hasText: 'Pizza E2E' });
  await row.getByRole('button', { name: 'Unidade e preços', exact: true }).click();
  modal = mwPage.getByRole('dialog');
  await modal.getByLabel('Disponível nesta unidade', { exact: true }).check();
  await modal.getByLabel('Política de preços').selectOption('proportional');
  await modal.getByRole('button', { name: 'Salvar', exact: true }).click();
  await modal.waitFor({ state: 'hidden' });

  // Storefront visual configurator
  await sfPage.goto(`${sfOrigin}/menu/e2e-grill/centro`, { waitUntil: 'domcontentloaded' });
  const pizzaCard = sfPage.locator('.pizza-card .product').filter({ hasText: 'Pizza E2E' });
  await pizzaCard.click();
  const pizza = sfPage.getByRole('dialog', { name: 'Configurar Pizza E2E', exact: true });
  try {
    await pizza.getByRole('radio', { name: /Meio a meio/i }).click();
  } catch (err) {
    await sfPage.screenshot({
      path: require('node:path').join(require('node:os').tmpdir(), 'pedehub-pizza-e2e.png'),
      fullPage: true,
    });
    console.error('PIZZA_DIAGNOSTIC', await sfPage.locator('body').innerText());
    throw err;
  }
  await pizza.getByRole('button', { name: 'Adicionar parte de Calabresa E2E', exact: true }).click();
  await pizza.getByRole('button', { name: 'Adicionar parte de Frango E2E', exact: true }).click();
  await pizza.getByLabel('Observações', { exact: true }).fill('Sem cebola');
  await sfPage.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await sfPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2),
    'Pizza configurator overflow',
  );
  await sfPage.screenshot({ path: path.join(evidence, 'storefront-390.png') });
  await pizza.getByRole('button', { name: /Adicionar.*55,00/ }).click();
  await pizza.waitFor({ state: 'hidden' });

  await sfPage.getByRole('button', { name: /Sacola|Carrinho/ }).first().click();
  const bag = sfPage.locator('dialog.sheet[open]');
  await bag.getByText('1/2 Calabresa E2E', { exact: false }).waitFor();
  await bag.getByText('1/2 Frango E2E', { exact: false }).waitFor();
  await bag.getByRole('button', { name: /Finalizar pedido/ }).click();
  await sfPage.locator('dialog.sheet[open] input[name="name"]').fill('Cliente Pizza E2E');
  await sfPage.locator('dialog.sheet[open] input[name="phone"]').fill('11988887776');
  await sfPage.locator('dialog.sheet[open]').getByRole('button', { name: /Confirmar pedido/ }).click();
  await sfPage.locator('dialog.sheet[open]').getByText(/Pedido confirmado|Acompanhar pedido/).waitFor({ state: 'visible' });

  const orderId = psql("SELECT id FROM public.orders WHERE customer_name='Cliente Pizza E2E'").trim();
  assert.ok(orderId);
  assert.equal(
    psql(`SELECT item_kind||':'||total_cents::text FROM public.order_items WHERE order_id='${orderId}'`).trim(),
    'pizza:5500',
  );
  assert.equal(psql(`SELECT notes FROM public.order_items WHERE order_id='${orderId}'`).trim(), 'Sem cebola');

  await mwPage.goto(`${mwOrigin}/orders`, { waitUntil: 'domcontentloaded' });
  await mwPage.getByText('Pizza E2E', { exact: false }).first().click();
  await mwPage.getByText('Cliente Pizza E2E', { exact: true }).first().waitFor();
  await mwPage.getByText(/1\/2 Calabresa E2E/).first().waitFor();

  await mwPage.goto(`${mwOrigin}/pos`, { waitUntil: 'domcontentloaded' });
  await mwPage.getByRole('button', { name: /Pizza E2E.*a partir de/ }).click();
  const posPizza = mwPage.getByRole('dialog', { name: 'Configurar Pizza E2E', exact: true });
  await posPizza.getByRole('button', { name: 'Escolher sabor Calabresa E2E', exact: true }).click();
  await posPizza.getByRole('button', { name: /Adicionar.*50,00/ }).click();
  await posPizza.waitFor({ state: 'hidden' });
  await mwPage.getByText(/1\/1 Calabresa E2E/).first().waitFor();
  await mwPage.getByLabel('Nome de identificação no balcão', { exact: true }).fill('Balcão Pizza E2E');
  await mwPage.getByRole('button', { name: 'Cartão', exact: true }).click();
  const posCreated = mwPage.waitForResponse((r) => r.url().endsWith('/pos/orders') && r.request().method() === 'POST');
  await mwPage.getByTestId('pos-submit-order').click();
  const posResponse = await posCreated;
  assert.equal(posResponse.status(), 201, (await posResponse.json()).message);
  await mwPage.waitForFunction(
    () =>
      document.body.innerText.includes('Pedido registrado') ||
      document.body.innerText.includes('Venda registrada') ||
      document.body.innerText.includes('Pedido #'),
  );
  assert.equal(
    psql("SELECT count(*) FROM public.orders WHERE customer_name='Balcão Pizza E2E' AND source='pos'").trim(),
    '1',
  );
  assert.equal(
    psql(
      "SELECT oi.item_kind||':'||oi.total_cents::text FROM public.order_items oi JOIN public.orders o ON o.id=oi.order_id WHERE o.customer_name='Balcão Pizza E2E'",
    ).trim(),
    'pizza:5000',
  );
  for (const width of [390, 768, 1280]) {
    await mwPage.setViewportSize({ width, height: 900 });
    assert.ok(
      await mwPage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 2),
      `PDV overflow at ${width}`,
    );
    await mwPage.screenshot({ path: path.join(evidence, `pos-${width}.png`) });
  }
  await mwPage.goto(`${mwOrigin}/kds`, { waitUntil: 'domcontentloaded' });
  await mwPage.getByText(/1\/1 Calabresa E2E/).first().waitFor();
  await mwPage.screenshot({ path: path.join(evidence, 'kds.png') });

  const menu = await (await fetch(`${apiOrigin}/api/public/menu/e2e-grill/centro`)).json();
  assert.ok(menu.pizzas.some((p) => p.name === 'Pizza E2E' && p.minPriceCents === 5000));

  await require('./mvp17-2-review-browser-cases.cjs')({
    mwPage,
    sfPage,
    mwOrigin,
    sfOrigin,
    apiOrigin,
    psql,
    attachProxyRouting,
    evidenceDir,
  });
  await require('./mvp17-3-browser-cases.cjs')({
    mwPage,
    sfPage,
    mwOrigin,
    sfOrigin,
    apiOrigin,
    categoryId,
    psql,
    attachProxyRouting,
    evidenceDir,
  });
  console.log('MVP17_2_BROWSER_PASS merchant_publish storefront_checkout_snapshot pos_configuration responsive');
};

const { expect } = require('@playwright/test');

async function ensureAdvancedOpen(page) {
  const priority = page.getByLabel('Prioridade (maior valor vence em sobreposições)');
  if (await priority.isVisible().catch(() => false)) return;
  await page.getByRole('button', { name: /Opções avançadas/ }).click();
  if (!(await priority.isVisible().catch(() => false))) {
    await page.getByRole('button', { name: /Opções avançadas/ }).click();
  }
  await expect(priority).toBeVisible();
}

// Exercises only the independent editor. No spatial persistence or coverage claims.
module.exports = async function deliveryAreasJourney(page, { firstStoreId, secondStoreId }, testInfo) {
  const renderErrors = [];
  const captureError = (message) => {
    if (message.type() === 'error') renderErrors.push(message.text());
  };
  page.on('console', captureError);

  await page.goto('http://localhost:3000/settings/delivery-areas');
  await expect(page.getByRole('heading', { name: 'Áreas de entrega', exact: true })).toBeVisible();
  await expect(page.getByText('Configuração pendente', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Salvar área', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Desenhar área', exact: true })).toBeEnabled();

  await ensureAdvancedOpen(page);
  await page.getByLabel('Nome da área', { exact: true }).fill('Raio E2E isolado');
  await page.getByLabel('Longitude do centro', { exact: true }).fill('0');
  await page.getByLabel('Latitude do centro', { exact: true }).fill('0');
  await page.getByLabel('Taxa de entrega (R$)', { exact: true }).fill('5,25');
  await page.getByRole('button', { name: 'Salvar rascunho local', exact: true }).click();
  await expect(page.getByRole('button', { name: /Raio E2E isolado/ })).toBeVisible();

  // Editing again updates the same draft, never duplicates it.
  await page.getByRole('button', { name: 'Salvar rascunho local', exact: true }).click();
  await expect(page.getByRole('button', { name: /Raio E2E isolado/ })).toHaveCount(1);

  await page.getByRole('button', { name: 'Nova área', exact: true }).click();
  await ensureAdvancedOpen(page);
  await page.getByLabel('Nome da área', { exact: true }).fill('Polígono E2E isolado');
  await page.getByLabel('Formato técnico', { exact: true }).selectOption('polygon');
  await page
    .getByLabel('Coordenadas da área (GeoJSON)', { exact: true })
    .fill(JSON.stringify({ type: 'Polygon', coordinates: [[[0, 0], [0.01, 0.01], [0, 0.01], [0.01, 0], [0, 0]]] }));
  await page.getByRole('button', { name: 'Salvar rascunho local', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Os limites se cruzam' })).toBeVisible();

  await page
    .getByLabel('Coordenadas da área (GeoJSON)', { exact: true })
    .fill(JSON.stringify({ type: 'Polygon', coordinates: [[[0, 0], [0.01, 0], [0.01, 0.01], [0, 0]]] }));
  await page.getByRole('button', { name: 'Bloquear entregas aqui' }).click();
  await page.getByLabel('Ativar área para pedidos', { exact: true }).check();
  await page.getByRole('button', { name: 'Salvar rascunho local', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Confirme o bloqueio' })).toBeVisible();
  await page.getByLabel('Confirmo que esta região deve bloquear qualquer entrega da unidade.', { exact: true }).check();
  await page.getByRole('button', { name: 'Salvar rascunho local', exact: true }).click();
  await expect(page.getByRole('button', { name: /Polígono E2E isolado/ })).toBeVisible();

  for (const width of [390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    const before = await page.locator('html').getAttribute('class');
    await page.getByRole('button', { name: 'Alternar tema claro/escuro' }).click();
    await expect.poll(() => page.locator('html').getAttribute('class')).not.toBe(before);
    await expect(
      page.getByText(/não disponibilizou o mapa interativo/i, { exact: false }),
      renderErrors.join('\n'),
    ).toHaveCount(0);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({
      path: testInfo.outputPath(`delivery-areas-${width}.png`),
      fullPage: true,
      animations: 'disabled',
    });
  }

  await ensureAdvancedOpen(page);
  const beforeDrawing = await page.getByLabel('Coordenadas da área (GeoJSON)', { exact: true }).inputValue();
  await page.getByRole('button', { name: 'Desenhar área', exact: true }).click();
  const canvas = page.locator('.maplibregl-canvas');
  await canvas.scrollIntoViewIfNeeded();
  const bounds = await canvas.boundingBox();
  expect(bounds).toBeTruthy();
  for (const [x, y] of [
    [0.25, 0.3],
    [0.65, 0.3],
    [0.65, 0.65],
    [0.25, 0.3],
  ]) {
    await page.mouse.click(bounds.x + bounds.width * x, bounds.y + bounds.height * y);
  }
  await ensureAdvancedOpen(page);
  await expect(page.getByLabel('Coordenadas da área (GeoJSON)', { exact: true })).not.toHaveValue(beforeDrawing);
  await page.getByRole('button', { name: 'Navegar pelo mapa', exact: true }).click();

  await page.getByLabel('Loja ativa', { exact: true }).selectOption(firstStoreId);
  await expect(page.getByLabel('Nome da área', { exact: true })).toHaveValue('');
  await expect(page.getByRole('button', { name: /Raio E2E isolado|Polígono E2E isolado/ })).toHaveCount(0);
  await page.getByLabel('Loja ativa', { exact: true }).selectOption(secondStoreId);
  await expect(page.getByRole('button', { name: /Raio E2E isolado|Polígono E2E isolado/ })).toHaveCount(0);
  page.off('console', captureError);
};

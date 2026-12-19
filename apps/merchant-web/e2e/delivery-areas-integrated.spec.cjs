const { test, expect } = require('@playwright/test');

async function ensureAdvancedOpen(page) {
  const priority = page.getByLabel('Prioridade (maior valor vence em sobreposições)');
  if (await priority.isVisible().catch(() => false)) return;
  await page.getByRole('button', { name: /Opções avançadas/ }).click();
  if (!(await priority.isVisible().catch(() => false))) {
    await page.getByRole('button', { name: /Opções avançadas/ }).click();
  }
  await expect(priority).toBeVisible();
}

test('editor em Edge com API e PostGIS isolados; identidade simulada', async ({ page, request }) => {
  const tenant = '20000000-0000-4000-8000-000000000001';
  const storeA = '30000000-0000-4000-8000-000000000001';
  const storeB = '30000000-0000-4000-8000-000000000002';
  const headers = {
    'x-tenant-id': tenant,
    'x-store-id': storeA,
    authorization: 'Bearer owner',
    'content-type': 'application/json',
  };
  const reset = await request.put('http://127.0.0.1:3001/api/delivery-areas/mode', {
    headers,
    data: { mode: 'LEGACY' },
  });
  expect(reset.ok()).toBeTruthy();

  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('409')) errors.push(m.text());
  });

  await page.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if (!['localhost', '127.0.0.1'].includes(u.hostname)) return route.abort('blockedbyclient');
    if (u.pathname === '/api/onboarding/user-tenants') {
      return route.fulfill({
        json: [
          {
            tenantId: tenant,
            tenantName: 'Empresa isolada',
            tenantSlug: 'isolada',
            tenantStatus: 'active',
            role: 'owner',
            stores: [
              { storeId: storeA, storeName: 'Unidade A', storeSlug: 'a' },
              { storeId: storeB, storeName: 'Unidade B', storeSlug: 'b' },
            ],
          },
        ],
      });
    }
    if (u.pathname === '/api/entitlements') return route.fulfill({ json: { activeModules: ['catalog'] } });
    if (u.port === '3001' && u.pathname.startsWith('/api/delivery-areas')) {
      return route.continue({ headers: { ...route.request().headers(), authorization: 'Bearer owner' } });
    }
    return route.continue();
  });

  const name = 'Área E2E ' + Date.now();
  const exclude = 'Bloqueio E2E ' + Date.now();
  const longitude = 145 + Math.random() * 10;

  await page.goto('http://localhost:3000/settings/delivery-areas');
  await expect(page.getByRole('heading', { name: 'Áreas da unidade' })).toBeVisible();

  await ensureAdvancedOpen(page);
  await page.getByLabel('Nome da área', { exact: true }).fill(name);
  await page.getByLabel('Longitude do centro', { exact: true }).fill(String(longitude));
  await page.getByLabel('Latitude do centro', { exact: true }).fill('0');
  await page.getByLabel('Alcance do raio (em metros)', { exact: true }).fill('3000');
  await page.getByLabel('Taxa de entrega (R$)', { exact: true }).fill('8,50');
  await page.getByLabel('Ativar área para pedidos', { exact: true }).check();

  const createdResponse = page.waitForResponse(
    (r) => r.url().endsWith('/api/delivery-areas') && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Salvar área', exact: true }).click();
  const created = await createdResponse;
  expect(created.status()).toBe(201);
  const item = await created.json();
  expect(item.version).toBe(1);
  await expect(page.getByText(new RegExp(`Área "${name}" salva na unidade`))).toBeVisible();

  await page.reload();
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByLabel('Alcance do raio (em metros)')).toHaveValue('3000');
  await page.getByLabel('Alcance do raio (em metros)').fill('4000');
  await page.getByLabel('Taxa de entrega (R$)').fill('9,00');

  const updatedResponse = page.waitForResponse(
    (r) => r.url().endsWith('/' + item.id) && r.request().method() === 'PATCH',
  );
  await page.getByRole('button', { name: 'Salvar alterações', exact: true }).click();
  expect((await updatedResponse).status()).toBe(200);
  await expect(page.getByText(new RegExp(`Área "${name}" salva na unidade`))).toBeVisible();

  const current = await (await request.get(`http://127.0.0.1:3001/api/delivery-areas/${item.id}`, { headers })).json();
  expect(current.version).toBe(2);
  expect(current.area.feeCents).toBe(900);
  expect(current.area.shape.radiusMeters).toBe(4000);

  await page.getByLabel('Taxa de entrega (R$)').fill('9,50');
  const competing = await request.patch(`http://127.0.0.1:3001/api/delivery-areas/${item.id}`, {
    headers,
    data: { expectedVersion: 2, area: { ...current.area, priority: 6 } },
  });
  expect(competing.status()).toBe(200);

  const conflict = page.waitForResponse(
    (r) => r.url().endsWith('/' + item.id) && r.status() === 409,
  );
  await page.getByRole('button', { name: 'Salvar alterações', exact: true }).click();
  await conflict;
  await expect(page.getByRole('alert').filter({ hasText: 'alterada por outro operador' })).toBeVisible();
  await expect(page.getByLabel('Taxa de entrega (R$)')).toHaveValue('9,50');

  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Nova área', exact: true }).click();
  await ensureAdvancedOpen(page);
  await page.getByLabel('Nome da área').fill(exclude);
  await page.getByRole('button', { name: 'Bloquear entregas aqui' }).click();
  await page.getByLabel('Longitude do centro').fill(String(longitude));
  await page.getByLabel('Latitude do centro').fill('0');
  await page.getByLabel('Alcance do raio (em metros)').fill('1000');
  await page.getByLabel('Ativar área para pedidos').check();
  await page.getByLabel('Confirmo que esta região deve bloquear qualquer entrega da unidade.').check();

  const excludedResponse = page.waitForResponse(
    (r) => r.url().endsWith('/api/delivery-areas') && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Salvar área', exact: true }).click();
  expect((await excludedResponse).status()).toBe(201);
  await expect(page.getByText(new RegExp(`Área "${exclude}" salva na unidade`))).toBeVisible();

  await page.getByRole('button', { name: 'Ativar simulador de cobertura' }).click();
  await expect(page.getByText('Simulador ativo')).toBeVisible();
  await ensureAdvancedOpen(page);
  await page.getByLabel('Longitude do ponto de teste').fill(String(longitude));
  await page.getByLabel('Latitude do ponto de teste').fill('0');
  await page.getByRole('button', { name: 'Testar ponto novamente' }).click();
  await expect(page.getByText(/Região bloqueada:/)).toBeVisible();

  for (const width of [390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    const old = await page.locator('html').getAttribute('class');
    await page.getByRole('button', { name: 'Alternar tema claro/escuro' }).click();
    await expect.poll(() => page.locator('html').getAttribute('class')).not.toBe(old);
  }

  await page.getByLabel('Loja ativa').selectOption(storeB);
  await expect(page.getByText(/Nenhuma área cadastrada ainda/)).toBeVisible();
  await expect(page.getByRole('button', { name: new RegExp(name) })).toHaveCount(0);
  expect(errors).toEqual([]);
});

const { test, expect } = require('@playwright/test');
const fs = require('node:fs/promises');

async function ensureAdvancedOpen(page) {
  const priority = page.getByLabel('Prioridade (maior valor vence em sobreposições)');
  if (await priority.isVisible().catch(() => false)) return;
  await page.getByRole('button', { name: /Opções avançadas/ }).click();
  if (!(await priority.isVisible().catch(() => false))) {
    await page.getByRole('button', { name: /Opções avançadas/ }).click();
  }
  await expect(priority).toBeVisible();
}

test('03C.4 UI isolada: pino automático da loja, desenho sem sobreposição, backup, faixa e contexto', async ({ page }) => {
  const tenant = '10000000-0000-4000-8000-000000000001';
  const stores = [
    { storeId: '20000000-0000-4000-8000-000000000001', storeName: 'Unidade UI A', storeSlug: 'ui-a' },
    { storeId: '20000000-0000-4000-8000-000000000002', storeName: 'Unidade UI B', storeSlug: 'ui-b' },
  ];
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });

  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) return route.abort('blockedbyclient');
    if (url.pathname === '/api/onboarding/user-tenants') {
      return route.fulfill({
        json: [
          {
            tenantId: tenant,
            tenantName: 'Empresa UI isolada',
            tenantSlug: 'ui-test',
            tenantStatus: 'active',
            role: 'owner',
            stores,
          },
        ],
      });
    }
    if (url.pathname === '/api/entitlements') return route.fulfill({ json: { activeModules: ['catalog'] } });
    if (url.pathname === '/api/notifications') return route.fulfill({ json: { items: [], unreadCount: 0 } });
    if (url.pathname === '/api/operating-hours/status') return route.fulfill({ json: { status: 'open' } });
    if (url.pathname === '/api/orders/dashboard') return route.fulfill({ json: {} });
    if (url.pathname === '/api/delivery-areas') return route.fulfill({ json: { items: [], total: 0, limit: 20, offset: 0 } });
    if (url.pathname === '/api/delivery-areas/mode') return route.fulfill({ json: { mode: 'LEGACY' } });
    if (url.pathname === '/api/delivery-areas/store-origin') {
      const storeId = route.request().headers()['x-store-id'];
      const coords =
        storeId === stores[0].storeId
          ? { longitude: -46.6559, latitude: -23.5614 }
          : { longitude: -43.1729, latitude: -22.9068 };
      return route.fulfill({
        json: {
          status: 'resolved',
          storeName: storeId === stores[0].storeId ? 'Unidade UI A' : 'Unidade UI B',
          addressLabel: 'Av. Paulista, 1000 · São Paulo - SP',
          coordinates: coords,
          source: 'geocoding',
          precision: 'rooftop',
        },
      });
    }
    if (url.port === '3001') return route.abort('blockedbyclient');
    return route.continue();
  });

  await page.goto('http://localhost:3000/settings/delivery-areas');
  await expect(page.getByLabel('Nome da área', { exact: true })).toBeVisible();

  // Pino automático da loja no mapa e preenchimento automático de coordenadas sem digitação
  await expect(page.locator('[data-testid="store-map-pin"]')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Centralizar na loja', exact: true })).toBeEnabled();
  await expect(page.getByText('Centro automático definido pelo endereço da loja.')).toBeVisible();

  await ensureAdvancedOpen(page);
  await expect(page.getByLabel('Longitude do centro', { exact: true })).toHaveValue('-46.6559');
  await expect(page.getByLabel('Latitude do centro', { exact: true })).toHaveValue('-23.5614');

  // Cliques simples em modo Navegar pelo mapa não sobrescrevem o centro automático
  const canvas = page.locator('.maplibregl-canvas');
  await canvas.scrollIntoViewIfNeeded();
  const b = await canvas.boundingBox();
  expect(b).toBeTruthy();
  await page.mouse.click(b.x + b.width * 0.35, b.y + b.height * 0.35);
  await expect(page.getByLabel('Longitude do centro', { exact: true })).toHaveValue('-46.6559');

  // Importação/exportação segura com revogação de confirmação de bloqueio
  const allowed = {
    name: 'Raio importado',
    effect: 'allow',
    shape: { kind: 'radius', center: { longitude: -46.6559, latitude: -23.5614 }, radiusMeters: 1000 },
    feeCents: 525,
    priority: 7,
    active: true,
  };
  const excluded = {
    ...allowed,
    name: 'Bloqueio importado',
    effect: 'exclude',
    feeCents: 0,
    active: true,
    exclusionConfirmed: true,
  };
  await page
    .getByLabel('Importar arquivo de backup (.json)')
    .setInputFiles({
      name: 'drafts.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ format: '03c4-local-drafts-v1', drafts: [allowed, excluded] })),
    });

  await expect(page.getByRole('button', { name: /Raio importado/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Bloqueio importado/ })).toBeVisible();

  await page.getByRole('button', { name: /Bloqueio importado/ }).click();
  await expect(page.getByLabel('Ativar área para pedidos')).not.toBeChecked();
  await page.getByLabel('Ativar área para pedidos').check();
  await expect(
    page.getByLabel('Confirmo que esta região deve bloquear qualquer entrega da unidade.'),
  ).not.toBeChecked();
  await page.getByRole('button', { name: 'Salvar rascunho local', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Confirme o bloqueio' })).toBeVisible();
  await page.getByLabel('Confirmo que esta região deve bloquear qualquer entrega da unidade.').check();
  await page.getByRole('button', { name: 'Salvar rascunho local', exact: true }).click();

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exportar backup', exact: true }).click();
  const downloaded = await downloadPromise;
  const bytes = await fs.readFile(await downloaded.path());
  const exported = JSON.parse(bytes.toString());
  expect(exported.drafts).toHaveLength(2);
  expect(exported.drafts[0]).toEqual(allowed);

  page.once('dialog', (dialog) => dialog.accept());
  await page
    .getByLabel('Importar arquivo de backup (.json)')
    .setInputFiles({ name: 'roundtrip.json', mimeType: 'application/json', buffer: bytes });
  await page.getByRole('button', { name: /Bloqueio importado/ }).click();
  await expect(page.getByLabel('Ativar área para pedidos')).not.toBeChecked();

  await page.getByRole('button', { name: /Raio importado/ }).click();
  await ensureAdvancedOpen(page);
  await expect(page.getByLabel('Formato técnico', { exact: true })).toHaveValue('radius');
  await page.getByLabel('Alcance do raio (em metros)', { exact: true }).fill('1500');
  await page.getByRole('button', { name: 'Salvar rascunho local', exact: true }).click();

  // Nova faixa de distância aproveitando centro automático da loja
  await page.getByRole('button', { name: 'Nova área', exact: true }).click();
  await page.getByLabel('Nome da área', { exact: true }).fill('Faixa UI');
  await page.getByRole('button', { name: 'Faixa de distância' }).click();
  await page.getByLabel('Distância mínima (metros)', { exact: true }).fill('500');
  await page.getByLabel('Distância máxima (metros)', { exact: true }).fill('2000');
  await page.getByRole('button', { name: 'Salvar rascunho local', exact: true }).click();
  await expect(page.getByRole('button', { name: /Faixa UI/ })).toBeVisible();

  // Desenho livre com auto-fechamento seguro ao clicar "Concluir desenho" com 3 pontos
  await page.getByRole('button', { name: 'Desenhar área', exact: true }).click();
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  expect(box).toBeTruthy();
  for (const [x, y] of [
    [0.25, 0.3],
    [0.65, 0.3],
    [0.65, 0.65],
  ]) {
    await page.mouse.click(box.x + box.width * x, box.y + box.height * y);
  }
  await page.getByRole('button', { name: 'Concluir desenho', exact: true }).click();
  await ensureAdvancedOpen(page);
  await expect(page.getByLabel('Coordenadas da área (GeoJSON)', { exact: true })).not.toHaveValue('');
  await expect(page.locator('[data-draw-mode="static"]')).toBeVisible();

  for (const width of [390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      .toBe(true);
    const theme = await page.locator('html').getAttribute('class');
    await page.getByRole('button', { name: 'Alternar tema claro/escuro' }).click();
    await expect.poll(() => page.locator('html').getAttribute('class')).not.toBe(theme);
  }

  await expect(page.getByRole('button', { name: 'Salvar área', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Usar distância ou mapa', exact: true })).toBeDisabled();

  page.once('dialog', (dialog) => dialog.accept());
  await page.getByLabel('Loja ativa', { exact: true }).selectOption(stores[1].storeId);
  await expect(page.getByLabel('Nome da área', { exact: true })).toHaveValue('');
  await expect(page.getByRole('button', { name: /Raio importado|Bloqueio importado|Faixa UI/ })).toHaveCount(0);
  await ensureAdvancedOpen(page);
  await expect(page.getByLabel('Longitude do centro', { exact: true })).toHaveValue('-43.1729');
  expect(errors).toEqual([]);
});

test('resposta atrasada da loja anterior não substitui a loja atual', async ({ page }) => {
  const tenant = '10000000-0000-4000-8000-000000000001';
  const a = '20000000-0000-4000-8000-000000000001';
  const b = '20000000-0000-4000-8000-000000000002';
  const stores = [
    { storeId: a, storeName: 'Unidade A', storeSlug: 'a' },
    { storeId: b, storeName: 'Unidade B', storeSlug: 'b' },
  ];
  let release;
  const blocked = new Promise((resolve) => {
    release = resolve;
  });
  let observed;
  const started = new Promise((resolve) => {
    observed = resolve;
  });
  let finished;
  const completed = new Promise((resolve) => {
    finished = resolve;
  });
  const item = {
    id: '30000000-0000-4000-8000-000000000001',
    version: 1,
    createdAt: '2026-11-09T00:00:00Z',
    updatedAt: '2026-11-09T00:00:00Z',
    area: {
      name: 'Área antiga A',
      description: null,
      effect: 'allow',
      shape: { kind: 'radius', center: { longitude: -46.6, latitude: -23.5 }, radiusMeters: 1000 },
      feeCents: 500,
      priority: 1,
      active: true,
    },
  };

  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) return route.abort();
    if (url.pathname === '/api/onboarding/user-tenants') {
      return route.fulfill({
        json: [
          {
            tenantId: tenant,
            tenantName: 'Empresa isolada',
            tenantSlug: 't',
            tenantStatus: 'active',
            role: 'owner',
            stores,
          },
        ],
      });
    }
    if (url.pathname === '/api/entitlements') return route.fulfill({ json: { activeModules: ['catalog'] } });
    if (url.pathname === '/api/delivery-areas/mode') return route.fulfill({ json: { mode: 'LEGACY' } });
    if (url.pathname === '/api/delivery-areas/store-origin') {
      return route.fulfill({
        json: { status: 'missing_address', storeName: 'Loja', addressLabel: null, coordinates: null, source: 'none', precision: null },
      });
    }
    if (url.pathname === '/api/delivery-areas') {
      if (route.request().headers()['x-store-id'] === a) {
        observed();
        await blocked;
        await route.fulfill({ json: { items: [item], total: 1 } }).catch(() => {});
        finished();
        return;
      }
      return route.fulfill({ json: { items: [], total: 0 } });
    }
    if (url.port === '3001') return route.abort();
    return route.continue();
  });

  await page.goto('http://localhost:3000/settings/delivery-areas');
  await started;
  await page.getByLabel('Loja ativa').selectOption(b);
  await expect(page.getByText(/Nenhuma área cadastrada ainda/)).toBeVisible();
  release();
  await completed;
  await expect(page.getByRole('button', { name: /Área antiga A/ })).toHaveCount(0);
  await expect(page.getByLabel('Loja ativa')).toHaveValue(b);
});

test('salvamento atrasado preserva edição, recarga cancelada e simulação de cobertura', async ({ page }) => {
  const tenant = '10000000-0000-4000-8000-000000000001';
  const store = '20000000-0000-4000-8000-000000000001';
  const id = '30000000-0000-4000-8000-000000000001';
  const excluded = {
    name: 'Bloqueio anterior',
    description: 'Anterior',
    effect: 'exclude',
    shape: { kind: 'radius', center: { longitude: -46.6, latitude: -23.5 }, radiusMeters: 7000 },
    feeCents: 0,
    priority: 88,
    active: true,
  };
  let record = {
    id,
    tenantId: tenant,
    storeId: store,
    version: 1,
    createdAt: '2026-11-09T00:00:00Z',
    updatedAt: '2026-11-09T00:00:00Z',
    area: excluded,
  };
  let release;
  let sent;
  const waiting = new Promise((r) => (sent = r));
  const blocked = new Promise((r) => (release = r));
  let releasePatch;
  let patchSent;
  const patchWaiting = new Promise((r) => (patchSent = r));
  const patchBlocked = new Promise((r) => (releasePatch = r));
  let writes = 0;

  await page.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if (!['localhost', '127.0.0.1'].includes(u.hostname)) return route.abort();
    if (u.pathname === '/api/onboarding/user-tenants') {
      return route.fulfill({
        json: [
          {
            tenantId: tenant,
            tenantName: 'Teste isolado',
            tenantSlug: 'test',
            tenantStatus: 'active',
            role: 'owner',
            stores: [{ storeId: store, storeName: 'Loja', storeSlug: 'loja' }],
          },
        ],
      });
    }
    if (u.pathname === '/api/entitlements') return route.fulfill({ json: { activeModules: ['catalog'] } });
    if (u.pathname === '/api/delivery-areas/mode') return route.fulfill({ json: { mode: 'SHADOW' } });
    if (u.pathname === '/api/delivery-areas/store-origin') {
      return route.fulfill({
        json: {
          status: 'resolved',
          storeName: 'Loja',
          addressLabel: 'Centro · São Paulo - SP',
          coordinates: { longitude: -46.6, latitude: -23.5 },
          source: 'geocoding',
          precision: 'geometric_center',
        },
      });
    }
    if (u.pathname === '/api/delivery-areas/preview-point') {
      return route.fulfill({ json: { coverage: { decision: 'outside', covered: false }, distanceFromAreaCenterMeters: null } });
    }
    if (u.pathname === '/api/delivery-areas' && route.request().method() === 'GET') {
      return route.fulfill({ json: { items: [record], total: 1 } });
    }
    if (u.pathname === `/api/delivery-areas/${id}` && route.request().method() === 'GET') {
      return route.fulfill({ json: record });
    }
    if (u.pathname === `/api/delivery-areas/${id}` && route.request().method() === 'PATCH') {
      const input = route.request().postDataJSON();
      expect(input.expectedVersion).toBe(1);
      expect(input.area.name).toBe('Edição posterior');
      patchSent();
      await patchBlocked;
      const { exclusionConfirmed, ...area } = input.area;
      record = { ...record, version: 2, area };
      return route.fulfill({ json: record });
    }
    if (u.pathname === '/api/delivery-areas' && route.request().method() === 'POST') {
      writes++;
      const input = route.request().postDataJSON();
      sent();
      await blocked;
      const { exclusionConfirmed, ...area } = input;
      record = { ...record, version: 1, area };
      return route.fulfill({ status: 201, json: record });
    }
    if (u.port === '3001') return route.abort();
    return route.continue();
  });

  await page.goto('http://localhost:3000/settings/delivery-areas');
  await page.getByRole('button', { name: /Bloqueio anterior/ }).click();
  await page.getByRole('button', { name: 'Nova área', exact: true }).click();
  await ensureAdvancedOpen(page);
  await expect(page.getByLabel('Formato técnico')).toHaveValue('radius');
  await expect(page.getByLabel('Alcance do raio (em metros)')).toHaveValue('3000');
  await expect(page.getByLabel('Prioridade (maior valor vence em sobreposições)')).toHaveValue('0');
  await expect(page.getByLabel('Ativar área para pedidos')).toBeChecked();

  await page.getByLabel('Nome da área').fill('Primeira versão');
  await page.getByRole('button', { name: 'Salvar área', exact: true }).click();
  await waiting;
  await page.getByLabel('Nome da área').fill('Edição posterior');
  await expect(page.getByRole('button', { name: 'Nova área', exact: true })).toBeDisabled();
  release();
  await expect(page.getByText(/continuam prontas para enviar/)).toBeVisible();
  await expect(page.getByLabel('Nome da área')).toHaveValue('Edição posterior');
  expect(writes).toBe(1);

  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: 'Recarregar versão salva' }).click();
  await expect(page.getByLabel('Nome da área')).toHaveValue('Edição posterior');
  await expect(page.getByText('Dados atualizados da área carregados.')).toHaveCount(0);

  await page.getByRole('button', { name: 'Salvar alterações', exact: true }).click();
  await patchWaiting;
  await page.getByLabel('Nome da área').fill('Edição após PATCH');
  releasePatch();
  await expect(page.getByText(/continuam prontas para enviar/)).toBeVisible();
  await expect(page.getByLabel('Nome da área')).toHaveValue('Edição após PATCH');

  await page.getByRole('button', { name: 'Desenhar área' }).click();
  await page.getByRole('button', { name: 'Clicar no mapa para testar' }).click();
  await expect(page.getByText('Clique em qualquer ponto do mapa acima para simular a entrega.')).toBeVisible();
  const canvas = page.locator('.maplibregl-canvas');
  await canvas.click({ position: { x: 100, y: 100 } });
  await ensureAdvancedOpen(page);
  await expect(page.getByLabel('Longitude do ponto de teste')).not.toHaveValue('');
  await expect(page.getByText(/Fora da área de entrega/)).toBeVisible();
  await page.getByLabel('Latitude do ponto de teste').fill('1');
  await expect(page.getByText(/Fora da área de entrega/)).toHaveCount(0);
});

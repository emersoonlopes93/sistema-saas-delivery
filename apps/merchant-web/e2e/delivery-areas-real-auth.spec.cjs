const { test, expect } = require('@playwright/test');
const fs = require('node:fs');

async function ensureAdvancedOpen(page) {
  const priority = page.getByLabel('Prioridade (maior valor vence em sobreposições)');
  if (await priority.isVisible().catch(() => false)) return;
  await page.getByRole('button', { name: /Opções avançadas/ }).click();
  if (!(await priority.isVisible().catch(() => false))) {
    await page.getByRole('button', { name: /Opções avançadas/ }).click();
  }
  await expect(priority).toBeVisible();
}

async function traceLogin(page) {
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) console.log('GEO_LOGIN_NAVIGATION', new URL(frame.url()).pathname);
  });
  page.on('console', (message) => {
    if (message.text() === 'GEO_SERVICE_WORKER_CONTROLLER_CHANGED') console.log(message.text());
  });
  await page.addInitScript(() =>
    navigator.serviceWorker?.addEventListener('controllerchange', () =>
      console.log('GEO_SERVICE_WORKER_CONTROLLER_CHANGED'),
    ),
  );
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (
      url.pathname.startsWith('/auth/v1/') ||
      url.pathname === '/api/onboarding/user-tenants' ||
      url.pathname.startsWith('/api/delivery-areas') ||
      url.pathname === '/api/stores' ||
      url.pathname === '/api/entitlements'
    ) {
      console.log('GEO_LOGIN_HTTP', response.request().method(), url.pathname, response.status());
    }
  });
  page.on('requestfailed', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/auth/v1/') || url.pathname === '/api/onboarding/user-tenants') {
      console.log('GEO_LOGIN_NETWORK_FAILURE', url.pathname, request.failure()?.errorText);
    }
  });
}

test('login real local, editor, PostGIS, conflito e troca de unidade', async ({ page, request }) => {
  await traceLogin(page);
  if (!process.env.GEO_REAL_USERS_FILE) throw Error('Missing isolated local users');
  const [owner] = JSON.parse(fs.readFileSync(process.env.GEO_REAL_USERS_FILE, 'utf8'));
  const tenant = '20000000-0000-4000-8000-000000000001';
  const storeA = '30000000-0000-4000-8000-000000000001';
  const storeB = '30000000-0000-4000-8000-000000000002';

  const auth = await request.post('http://127.0.0.1:55443/auth/v1/token?grant_type=password', {
    headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY },
    data: { email: owner.email, password: owner.password },
  });
  expect(auth.status()).toBe(200);
  const session = await auth.json();
  const headers = {
    'x-tenant-id': tenant,
    'x-store-id': storeA,
    authorization: `Bearer ${session.access_token}`,
    'content-type': 'application/json',
  };
  const mode = await request.put('http://127.0.0.1:3001/api/delivery-areas/mode', {
    headers,
    data: { mode: 'LEGACY' },
  });
  expect(mode.status()).toBe(200);

  const errors = [];
  const notFoundPaths = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (
      m.type() === 'error' &&
      !m.text().includes('409') &&
      !m.text().includes('Failed to load resource: the server responded with a status of 404')
    ) {
      errors.push(m.text());
    }
  });
  page.on('response', (response) => {
    if (response.status() === 404) {
      const path = new URL(response.url()).pathname;
      notFoundPaths.push(path);
      console.log('GEO_404', path);
    }
  });

  await page.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (['localhost', '127.0.0.1'].includes(u.hostname)) return route.continue();
    if (u.hostname === 'nominatim.openstreetmap.org') {
      console.log('GEO_SYNTHETIC_EMPTY_GEOCODER');
      return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, json: [] });
    }
    console.log('GEO_EXTERNAL_BLOCKED_HOST', u.hostname);
    return route.abort('blockedbyclient');
  });

  await page.goto('http://localhost:3000/login');
  await expect(page.locator('form[data-hydrated="true"]')).toBeVisible();
  const submitButton = page.getByRole('button', { name: 'Entrar no Sistema' });
  await expect(submitButton).toBeEnabled();
  await page.getByLabel('E-mail').fill(owner.email);
  await page.getByLabel(/^Senha/).fill(owner.password);
  await submitButton.click();
  await expect(page).toHaveURL(/dashboard/);

  await page.goto('http://localhost:3000/settings/delivery-areas');
  await expect(page.getByRole('heading', { name: 'Áreas da unidade' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Navegar pelo mapa' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Desenhar área' })).toBeEnabled();
  await expect(page.locator('[aria-label="Editor geográfico de áreas de entrega"] canvas')).toBeVisible();
  await expect(page.getByText(/Mapa-base externo desativado neste ambiente/i)).toBeVisible();

  await ensureAdvancedOpen(page);
  const name = 'Área real local ' + Date.now();
  const longitude = 130 + Math.random() * 20;
  await page.getByLabel('Nome da área').fill(name);
  await page.getByLabel('Longitude do centro').fill(String(longitude));
  await page.getByLabel('Latitude do centro').fill('0');
  await page.getByLabel('Alcance do raio (em metros)').fill('3000');
  await page.getByLabel('Taxa de entrega (R$)').fill('8,50');
  await page.getByLabel('Ativar área para pedidos').check();

  const createdResponse = page.waitForResponse(
    (r) => r.url().endsWith('/api/delivery-areas') && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Salvar área', exact: true }).click();
  const created = await createdResponse;
  expect(created.status()).toBe(201);
  const item = await created.json();
  await expect(page.getByText(new RegExp(`Área "${name}" salva na unidade`))).toBeVisible();

  await page.reload();
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByLabel('Alcance do raio (em metros)')).toHaveValue('3000');
  await page.getByLabel('Alcance do raio (em metros)').fill('4000');
  await page.getByLabel('Taxa de entrega (R$)').fill('9,00');
  const update = page.waitForResponse(
    (r) => r.url().endsWith('/' + item.id) && r.request().method() === 'PATCH',
  );
  await page.getByRole('button', { name: 'Salvar alterações', exact: true }).click();
  expect((await update).status()).toBe(200);
  await expect(page.getByText(new RegExp(`Área "${name}" salva na unidade`))).toBeVisible();

  const current = await (await request.get(`http://127.0.0.1:3001/api/delivery-areas/${item.id}`, { headers })).json();
  expect(current.version).toBe(2);
  expect(current.area.feeCents).toBe(900);
  expect(current.area.shape.radiusMeters).toBe(4000);

  await page.getByLabel('Taxa de entrega (R$)').fill('9,50');
  const concurrent = await request.patch(`http://127.0.0.1:3001/api/delivery-areas/${item.id}`, {
    headers,
    data: { expectedVersion: 2, area: { ...current.area, priority: 6 } },
  });
  expect(concurrent.status()).toBe(200);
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
  await page.getByLabel('Nome da área').fill('Bloqueio local ' + Date.now());
  await page.getByRole('button', { name: 'Bloquear entregas aqui' }).click();
  await page.getByLabel('Longitude do centro').fill(String(longitude));
  await page.getByLabel('Latitude do centro').fill('0');
  await page.getByLabel('Alcance do raio (em metros)').fill('1000');
  await page.getByLabel('Ativar área para pedidos').check();
  await page.getByLabel('Confirmo que esta região deve bloquear qualquer entrega da unidade.').check();

  const excluded = page.waitForResponse(
    (r) => r.url().endsWith('/api/delivery-areas') && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Salvar área', exact: true }).click();
  expect((await excluded).status()).toBe(201);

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
  expect(
    notFoundPaths.filter(
      (path) => !['/api/orders/dashboard', '/api/notifications', '/api/operating-hours/status'].includes(path),
    ),
  ).toEqual([]);
});

test('troca de unidade durante POST já persistido mantém destino e recuperação', async ({ page, request }) => {
  await traceLogin(page);
  const [owner] = JSON.parse(fs.readFileSync(process.env.GEO_REAL_USERS_FILE, 'utf8'));
  const tenant = '20000000-0000-4000-8000-000000000001';
  const a = '30000000-0000-4000-8000-000000000001';
  const b = '30000000-0000-4000-8000-000000000002';
  const auth = await request.post('http://127.0.0.1:55443/auth/v1/token?grant_type=password', {
    headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY },
    data: { email: owner.email, password: owner.password },
  });
  expect(auth.status()).toBe(200);
  const session = await auth.json();
  const headers = (store) => ({
    'x-tenant-id': tenant,
    'x-store-id': store,
    authorization: `Bearer ${session.access_token}`,
  });

  await page.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (['localhost', '127.0.0.1'].includes(u.hostname)) return route.continue();
    if (u.hostname === 'nominatim.openstreetmap.org') {
      return route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, json: [] });
    }
    return route.abort('blockedbyclient');
  });

  let allow;
  const held = new Promise((r) => (allow = r));
  let mark;
  const committed = new Promise((r) => (mark = r));
  let saved;
  let postCount = 0;

  await page.route('**/api/delivery-areas', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    postCount++;
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    const result = await response.json();
    if (postCount === 1) {
      saved = result;
      mark();
      await held;
    } else {
      expect(result.id).toBe(saved.id);
    }
    await route.fulfill({ response, json: result }).catch(() => {});
  });

  await page.goto('http://localhost:3000/login');
  await expect(page.locator('form[data-hydrated="true"]')).toBeVisible();
  const submitButton = page.getByRole('button', { name: 'Entrar no Sistema' });
  await expect(submitButton).toBeEnabled();
  await page.getByLabel('E-mail').fill(owner.email);
  await page.getByLabel(/^Senha/).fill(owner.password);
  await submitButton.click();
  await expect(page).toHaveURL(/dashboard/);

  await page.goto('http://localhost:3000/settings/delivery-areas');
  await expect(page.getByLabel('Loja ativa')).toHaveValue(a);
  await expect(page.getByRole('heading', { name: 'Áreas da unidade' })).toBeVisible();

  await ensureAdvancedOpen(page);
  const name = `Área em voo ${Date.now()}`;
  await page.getByLabel('Nome da área').fill(name);
  await page.getByLabel('Longitude do centro').fill('12');
  await page.getByLabel('Latitude do centro').fill('3');
  await page.getByRole('button', { name: 'Salvar área', exact: true }).click();
  await committed;

  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByLabel('Loja ativa').selectOption(b);
  await expect(page.getByLabel('Loja ativa')).toHaveValue(a);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByLabel('Loja ativa').selectOption(b);
  await expect(page.getByLabel('Loja ativa')).toHaveValue(b);
  allow();

  await expect(page.getByRole('button', { name: new RegExp(name) })).toHaveCount(0);
  expect((await request.get(`http://127.0.0.1:3001/api/delivery-areas/${saved.id}`, { headers: headers(a) })).status()).toBe(200);
  expect((await request.get(`http://127.0.0.1:3001/api/delivery-areas/${saved.id}`, { headers: headers(b) })).status()).toBe(404);

  await page.getByLabel('Loja ativa').selectOption(a);
  await expect(page.getByText(/Envios interrompidos aguardando confirmação/)).toBeVisible();
  await expect(page.getByRole('button', { name: new RegExp(name) })).toBeVisible();
  await page.getByRole('button', { name: 'Confirmar envio pendente' }).click();
  await expect(page.getByText(/confirmada e recuperada na unidade/)).toBeVisible();
  expect(postCount).toBe(2);
  await expect(page.getByText(/Envios interrompidos aguardando confirmação/)).toHaveCount(0);
});

const { test, expect } = require('@playwright/test');
const fs = require('node:fs');

test('MVP-12 gerencia turnos e preserva fencing em desktop e mobile', async ({ page, request }) => {
  const [owner] = JSON.parse(fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'));
  const auth = await request.post('http://127.0.0.1:55441/token?grant_type=password', { headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY }, data: { email: owner.email, password: owner.password } });
  expect(auth.status()).toBe(200);
  const token = (await auth.json()).access_token;
  const suffix = Date.now().toString(36);
  const onboarding = await request.post('http://127.0.0.1:3001/api/onboarding', { headers: { authorization: `Bearer ${token}` }, data: { tenant: { name: 'MVP12 Restaurante', slug: `mvp12-${suffix}` }, store: { name: 'MVP12 Unidade', slug: `unidade-${suffix}`, phone: '11999990000', address: { city: 'São Paulo', state: 'SP' } } } });
  expect(onboarding.status()).toBe(201);
  const context = await onboarding.json();
  await page.goto('http://localhost:3000/login');
  await expect(page.locator('form[data-hydrated="true"]')).toBeVisible();
  await page.getByLabel('E-mail').fill(owner.email);
  await page.getByLabel(/^Senha/).fill(owner.password);
  await page.getByRole('button', { name: 'Entrar no Sistema' }).click();
  await expect(page).toHaveURL(/dashboard/, { timeout: 45000 });
  const tenantId = context.tenant.id;
  const storeId = context.store.id;
  const headers = { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId, 'x-store-id': storeId };

  await page.goto('http://localhost:3000/settings/hours');
  await expect(page.getByRole('heading', { name: 'Horários e estado operacional' })).toBeVisible();
  await expect(page.getByText(/Aberto/).first()).toBeVisible();
  await page.getByText('Aplicar a grade de horários ao checkout').click();
  await page.getByRole('button', { name: 'Adicionar turno' }).nth(1).click();
  const times = page.locator('input[type="time"]');
  await times.nth(0).fill('18:00'); await times.nth(1).fill('02:00');
  await page.getByText('Vira o dia', { exact: true }).first().click();
  await page.getByRole('button', { name: 'Adicionar pausa' }).click();
  await times.nth(2).fill('23:30'); await times.nth(3).fill('00:15');
  await page.getByText('Vira o dia', { exact: true }).nth(1).click();
  await page.getByRole('button', { name: 'Adicionar exceção' }).click();
  await page.getByLabel('Descrição').fill('Feriado local');
  await page.getByRole('button', { name: 'Salvar horários e regras' }).click();
  await expect(page.getByText('Horários salvos com nova versão de controle.')).toBeVisible();

  const saved = await (await request.get('http://127.0.0.1:3001/api/operating-hours', { headers })).json();
  expect(saved.scheduleEnforced).toBe(true);
  expect(saved.weekly[1].shifts).toHaveLength(1);
  expect(saved.weekly[1].shifts[0].breaks).toHaveLength(1);
  expect(saved.exceptions).toHaveLength(1);
  expect(saved.schedulingSupported).toBe(false);

  const concurrent = await request.put('http://127.0.0.1:3001/api/operating-hours/status', {
    headers,
    data: { expectedVersion: saved.version, manualOverride: 'open', manualOverrideReason: 'concorrente', manualOverrideUntil: null, isPaused: false, pauseReason: null, pauseUntil: null },
  });
  expect(concurrent.status()).toBe(200);
  const stale = await request.put('http://127.0.0.1:3001/api/operating-hours/status', {
    headers,
    data: { expectedVersion: saved.version, manualOverride: 'closed', manualOverrideReason: 'stale', manualOverrideUntil: null, isPaused: false, pauseReason: null, pauseUntil: null },
    timeout: 15000,
  });
  expect(stale.status()).toBe(409);
  expect((await stale.json()).message).toContain('alterado em outra sessão');

  await page.reload();
  await page.getByLabel('Motivo da pausa').fill('lotação');
  await page.getByRole('button', { name: 'Pausar atendimento' }).click();
  await expect(page.getByText('Estado operacional atualizado.')).toBeVisible();
  await expect(page.getByText('Pausado').first()).toBeVisible();

  for (const width of [390, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test('MVP-12 isola troca de loja com respostas HTTP atrasadas sem alterar a loja errada', async ({ page, request }) => {
  const [, , secondOwner] = JSON.parse(fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'));
  const auth = await request.post('http://127.0.0.1:55441/token?grant_type=password', {
    headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY },
    data: { email: secondOwner.email, password: secondOwner.password },
  });
  expect(auth.status()).toBe(200);
  const token = (await auth.json()).access_token;
  const suffix = `${Date.now().toString(36)}-iso`;

  const onboarding = await request.post('http://127.0.0.1:3001/api/onboarding', {
    headers: { authorization: `Bearer ${token}` },
    data: {
      tenant: { name: 'MVP12 Multi Loja', slug: `mvp12-multi-${suffix}` },
      store: { name: 'Loja A', slug: `loja-a-${suffix}`, phone: '11999990001', address: { city: 'São Paulo', state: 'SP' } },
    },
  });
  expect(onboarding.status()).toBe(201);
  const ctx = await onboarding.json();
  const tenantId = ctx.tenant.id;
  const storeAId = ctx.store.id;

  const storeBRes = await request.post('http://127.0.0.1:3001/api/stores', {
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId },
    data: { name: 'Loja B', slug: `loja-b-${suffix}`, phone: '11999990002', address: { city: 'Campinas', state: 'SP' } },
  });
  expect(storeBRes.status()).toBe(201);
  const storeB = await storeBRes.json();
  const storeBId = storeB.id;

  // Customize Store A so it has distinct state/reason from Store B
  const storeAGet = await (await request.get('http://127.0.0.1:3001/api/operating-hours', {
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId, 'x-store-id': storeAId },
  })).json();
  const storeAPause = await request.put('http://127.0.0.1:3001/api/operating-hours/status', {
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId, 'x-store-id': storeAId },
    data: {
      expectedVersion: storeAGet.version,
      manualOverride: 'none',
      manualOverrideReason: null,
      manualOverrideUntil: null,
      isPaused: true,
      pauseReason: 'pausa-loja-a',
      pauseUntil: null,
    },
  });
  expect(storeAPause.status()).toBe(200);

  await page.goto('http://localhost:3000/login');
  await expect(page.locator('form[data-hydrated="true"]')).toBeVisible();
  await page.getByLabel('E-mail').fill(secondOwner.email);
  await page.getByLabel(/^Senha/).fill(secondOwner.password);
  await page.getByRole('button', { name: 'Entrar no Sistema' }).click();
  await expect(page).toHaveURL(/dashboard/, { timeout: 45000 });

  await page.evaluate(({ tId, sId }) => {
    localStorage.setItem('saas_tenant_id', tId);
    localStorage.setItem('saas_store_id', sId);
  }, { tId: tenantId, sId: storeAId });
  await page.reload();
  await expect(page.getByTestId('dashboard-operating-status')).toBeVisible();

  // Intercept GET /operating-hours to delay Store B response so we observe immediate invalidation & blocked save
  let releaseStoreB;
  const storeBPending = new Promise((resolve) => { releaseStoreB = resolve; });
  let storeBRequested = false;
  await page.route('**/api/operating-hours', async (route) => {
    const req = route.request();
    if (req.method() === 'GET' && req.headers()['x-store-id'] === storeBId) {
      storeBRequested = true;
      await storeBPending;
    }
    await route.continue();
  });

  await page.goto('http://localhost:3000/settings/hours');
  await expect(page.getByLabel('Motivo da pausa')).toHaveValue('pausa-loja-a');

  // Switch store to Loja B in the shell selector
  const storeSelect = page.locator('select').first();
  await storeSelect.selectOption(storeBId);

  // Immediately invalidated: Loja A's state disappears and Loja B is loading (save unavailable)
  await expect.poll(() => storeBRequested).toBe(true);
  await expect(page.getByText('Carregando horários...')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Salvar horários e regras' })).toHaveCount(0);

  // Release Loja B response and verify Loja B loads cleanly
  releaseStoreB();
  await expect(page.getByLabel('Motivo da pausa')).toHaveValue('');

  // Save a status change on Loja B and confirm Loja A was NOT modified
  await page.getByLabel('Motivo da pausa').fill('pausa-loja-b');
  await page.getByRole('button', { name: 'Pausar atendimento' }).click();
  await expect(page.getByText('Estado operacional atualizado.')).toBeVisible();

  const storeAAfter = await (await request.get('http://127.0.0.1:3001/api/operating-hours', {
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId, 'x-store-id': storeAId },
  })).json();
  const storeBAfter = await (await request.get('http://127.0.0.1:3001/api/operating-hours', {
    headers: { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId, 'x-store-id': storeBId },
  })).json();
  expect(storeAAfter.pauseReason).toBe('pausa-loja-a');
  expect(storeBAfter.pauseReason).toBe('pausa-loja-b');
});

test('MVP-12.1 exibe status operacional no painel/header e no cardápio/checkout com tratamento de 409 e falha de rede', async ({ page, request }) => {
  const [owner] = JSON.parse(fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'));
  const auth = await request.post('http://127.0.0.1:55441/token?grant_type=password', {
    headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY },
    data: { email: owner.email, password: owner.password },
  });
  expect(auth.status()).toBe(200);
  const token = (await auth.json()).access_token;
  const suffix = `${Date.now().toString(36)}-ux`;
  const tenantSlug = `mvp12ux-${suffix}`;
  const storeSlug = `loja-${suffix}`;

  const onboarding = await request.post('http://127.0.0.1:3001/api/onboarding', {
    headers: { authorization: `Bearer ${token}` },
    data: {
      tenant: { name: 'MVP12.1 UX', slug: tenantSlug },
      store: { name: 'Loja UX', slug: storeSlug, phone: '11999990009', address: { city: 'São Paulo', state: 'SP' } },
    },
  });
  expect(onboarding.status()).toBe(201);
  const ctx = await onboarding.json();
  const tenantId = ctx.tenant.id;
  const storeId = ctx.store.id;
  const headers = { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId, 'x-store-id': storeId };

  // Seed 1 category + 1 product + 1 variant for storefront checkout test
  const catRes = await request.post('http://127.0.0.1:3001/api/catalog/categories', {
    headers,
    data: { name: 'Lanches', slug: `lanches-${suffix}` },
  });
  expect(catRes.status()).toBe(201);
  const category = await catRes.json();
  const prodRes = await request.post('http://127.0.0.1:3001/api/catalog/products', {
    headers,
    data: { name: 'X-Burger UX', category_id: category.id, status: 'draft', position: 0 },
  });
  expect(prodRes.status()).toBe(201);
  const prod = await prodRes.json();
  const varRes = await request.post(`http://127.0.0.1:3001/api/catalog/products/${prod.id}/variants`, {
    headers,
    data: { name: 'Padrão', price_cents: 2500, active: true, position: 0 },
  });
  expect(varRes.status()).toBe(201);
  const pubRes = await request.post(`http://127.0.0.1:3001/api/catalog/products/${prod.id}/publish`, { headers });
  expect(pubRes.status()).toBe(201);

  // 1) Merchant-web: login -> dashboard & shared header show "Aberta"
  await page.goto('http://localhost:3000/login');
  await expect(page.locator('form[data-hydrated="true"]')).toBeVisible();
  await page.getByLabel('E-mail').fill(owner.email);
  await page.getByLabel(/^Senha/).fill(owner.password);
  await page.getByRole('button', { name: 'Entrar no Sistema' }).click();
  await expect(page).toHaveURL(/dashboard/, { timeout: 45000 });

  await page.evaluate(({ tId, tName, sId, sName }) => {
    localStorage.setItem('saas_tenant_id', tId);
    localStorage.setItem('saas_tenant_name', tName);
    localStorage.setItem('saas_store_id', sId);
    localStorage.setItem('saas_store_name', sName);
  }, { tId: tenantId, tName: 'MVP12.1 UX', sId: storeId, sName: 'Loja UX' });
  await page.reload();

  await expect(page.getByTestId('shell-operating-status')).toContainText('Aberta');
  await expect(page.getByTestId('dashboard-operating-status')).toContainText('Aberta');

  // 2) Storefront: shows "Aberta" and allows opening checkout
  await page.goto(`http://localhost:3002/menu/${tenantSlug}/${storeSlug}`);
  await expect(page.getByTestId('storefront-operating-status')).toContainText('Aberta');

  // Add item to cart and open checkout while store is open
  await page.getByRole('button', { name: /X-Burger UX/i }).click();
  await page.getByRole('button', { name: /^Adicionar/i }).click();
  await page.getByRole('button', { name: /Ver carrinho/i }).click();
  await page.getByRole('button', { name: /Finalizar pedido/i }).click();

  await page.getByPlaceholder('Como podemos te chamar?').fill('Cliente UX');
  await page.getByPlaceholder('(00) 00000-0000').fill('11999998888');
  await expect(page.getByRole('button', { name: 'Confirmar pedido' })).toBeEnabled();

  // 3) Close store concurrently while checkout is ALREADY open -> submit gets 409, updates state, explains reason & preserves cart/form
  const currentCfg = await (await request.get('http://127.0.0.1:3001/api/operating-hours', { headers })).json();
  const closeRes = await request.put('http://127.0.0.1:3001/api/operating-hours/status', {
    headers,
    data: {
      expectedVersion: currentCfg.version,
      manualOverride: 'closed',
      manualOverrideReason: 'fechamento ux',
      manualOverrideUntil: null,
      isPaused: false,
      pauseReason: null,
      pauseUntil: null,
    },
  });
  expect(closeRes.status()).toBe(200);

  await page.getByRole('button', { name: 'Confirmar pedido' }).click();
  await expect(page.getByTestId('checkout-operating-alert')).toBeVisible();
  await expect(page.getByTestId('checkout-operating-alert')).toContainText('fechada manualmente');
  await expect(page.getByRole('button', { name: 'Loja fechada no momento' })).toBeDisabled();
  await expect(page.getByPlaceholder('Como podemos te chamar?')).toHaveValue('Cliente UX');
  await expect(page.getByTestId('storefront-operating-status')).toContainText('Fechada');

  // 4) Pause store -> refresh availability button updates to "Em pausa"
  const closedCfg = await (await request.get('http://127.0.0.1:3001/api/operating-hours', { headers })).json();
  const pauseRes = await request.put('http://127.0.0.1:3001/api/operating-hours/status', {
    headers,
    data: {
      expectedVersion: closedCfg.version,
      manualOverride: 'none',
      manualOverrideReason: null,
      manualOverrideUntil: null,
      isPaused: true,
      pauseReason: 'pausa ux',
      pauseUntil: null,
    },
  });
  expect(pauseRes.status()).toBe(200);
  await page.getByRole('button', { name: 'Consultar disponibilidade novamente' }).click();
  await expect(page.getByTestId('checkout-operating-alert')).toContainText('pausa temporária');
  await expect(page.getByTestId('storefront-operating-status')).toContainText('Em pausa');

  // 5) Check merchant-web dashboard shows "Pausada" and mobile/desktop responsiveness
  await page.goto('http://localhost:3000/dashboard');
  await expect(page.getByTestId('shell-operating-status')).toContainText('Pausada');
  await expect(page.getByTestId('dashboard-operating-status')).toContainText('Pausada');
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }

  // 6) Storefront network failure -> shows "Disponibilidade indisponível", never falsely indicating "Aberta"
  await page.route('**/public/menu/**/checkout', (route) => route.abort());
  await page.goto(`http://localhost:3002/menu/${tenantSlug}/${storeSlug}`);
  await expect(page.getByTestId('storefront-operating-status')).toContainText('Disponibilidade indisponível');
  await expect(page.getByTestId('storefront-operating-banner')).toContainText('Disponibilidade indisponível');
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test('MVP-12.1 revisao: disponibilidade desconhecida, 409 de preco/cupom preservado e respostas concorrentes fora de ordem', async ({ page, request }) => {
  const [owner] = JSON.parse(fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'));
  const auth = await request.post('http://127.0.0.1:55441/token?grant_type=password', {
    headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY },
    data: { email: owner.email, password: owner.password },
  });
  expect(auth.status()).toBe(200);
  const token = (await auth.json()).access_token;
  const suffix = `${Date.now().toString(36)}-rev`;
  const tenantSlug = `mvp12rev-${suffix}`;
  const storeSlug = `loja-${suffix}`;

  const onboarding = await request.post('http://127.0.0.1:3001/api/onboarding', {
    headers: { authorization: `Bearer ${token}` },
    data: {
      tenant: { name: 'MVP12.1 Rev', slug: tenantSlug },
      store: { name: 'Loja Rev', slug: storeSlug, phone: '11999990010', address: { city: 'São Paulo', state: 'SP' } },
    },
  });
  expect(onboarding.status()).toBe(201);
  const ctx = await onboarding.json();
  const headers = { authorization: `Bearer ${token}`, 'x-tenant-id': ctx.tenant.id, 'x-store-id': ctx.store.id };

  const catRes = await request.post('http://127.0.0.1:3001/api/catalog/categories', {
    headers,
    data: { name: 'Bebidas', slug: `bebidas-${suffix}` },
  });
  expect(catRes.status()).toBe(201);
  const category = await catRes.json();
  const prodRes = await request.post('http://127.0.0.1:3001/api/catalog/products', {
    headers,
    data: { name: 'Suco Rev', category_id: category.id, status: 'draft', position: 0 },
  });
  expect(prodRes.status()).toBe(201);
  const prod = await prodRes.json();
  const varRes = await request.post(`http://127.0.0.1:3001/api/catalog/products/${prod.id}/variants`, {
    headers,
    data: { name: '300ml', price_cents: 1200, active: true, position: 0 },
  });
  expect(varRes.status()).toBe(201);
  const pubRes = await request.post(`http://127.0.0.1:3001/api/catalog/products/${prod.id}/publish`, { headers });
  expect(pubRes.status()).toBe(201);

  await page.goto(`http://localhost:3002/menu/${tenantSlug}/${storeSlug}`);
  await expect(page.getByTestId('storefront-operating-status')).toContainText('Aberta');

  await page.getByRole('button', { name: /Suco Rev/i }).click();
  await page.getByRole('button', { name: /^Adicionar/i }).click();
  await page.getByRole('button', { name: /Ver carrinho/i }).click();
  await page.getByRole('button', { name: /Finalizar pedido/i }).click();

  await page.getByPlaceholder('Como podemos te chamar?').fill('Cliente Rev');
  await page.getByPlaceholder('(00) 00000-0000').fill('11999997777');
  await expect(page.getByRole('button', { name: 'Confirmar pedido' })).toBeEnabled();

  // 1) HTTP 409 de preço/cupom (não é loja fechada) -> preserva mensagem original e não mostra alerta de loja fechada
  await page.route(`**/public/menu/${tenantSlug}/${storeSlug}/orders`, async (route) => {
    await route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({
        statusCode: 409,
        message: 'O cupom informado não está mais disponível ou atingiu o limite de utilizações.',
      }),
    });
  });
  await page.getByRole('button', { name: 'Confirmar pedido' }).click();
  await expect(page.getByRole('alert').first()).toContainText('cupom informado não está mais disponível');
  await expect(page.getByTestId('checkout-operating-alert')).toHaveCount(0);
  await page.unroute(`**/public/menu/${tenantSlug}/${storeSlug}/orders`);

  // 2) Resposta sem campo `operating` -> nunca autoriza positivamente; bloqueia confirmação preservando formulário
  let stripOperating = true;
  await page.route(`**/public/menu/${tenantSlug}/${storeSlug}/checkout`, async (route) => {
    if (!stripOperating) return route.continue();
    const res = await route.fetch();
    const json = await res.json();
    delete json.operating;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(json) });
  });
  await page.getByRole('button', { name: 'Fechar checkout' }).click();
  await page.getByRole('button', { name: /Ver carrinho/i }).click();
  await page.getByRole('button', { name: /Finalizar pedido/i }).click();
  await expect(page.getByTestId('checkout-operating-alert')).toContainText('Disponibilidade indisponível');
  await expect(page.getByRole('button', { name: 'Disponibilidade indisponível' })).toBeDisabled();

  // Recupera quando a rede retorna
  stripOperating = false;
  await page.getByRole('button', { name: 'Consultar disponibilidade novamente' }).click();
  await expect(page.getByRole('button', { name: 'Confirmar pedido' })).toBeEnabled();
  await page.unroute(`**/public/menu/${tenantSlug}/${storeSlug}/checkout`);

  // 3) Respostas concorrentes fora de ordem entre cabeçalho e checkout -> checkout mais recente (Fechada) prevalece
  let releaseSlowHeader;
  const slowHeaderGate = new Promise((resolve) => { releaseSlowHeader = resolve; });
  let firstHeaderPaused = false;
  await page.route(`**/public/menu/${tenantSlug}/${storeSlug}/checkout`, async (route) => {
    if (!firstHeaderPaused) {
      firstHeaderPaused = true;
      const res = await route.fetch();
      const body = await res.text();
      await slowHeaderGate;
      return route.fulfill({ status: 200, contentType: 'application/json', body });
    }
    return route.continue();
  });

  // Dispara refresh do cabeçalho (captura 'open' e fica pendente)
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => firstHeaderPaused).toBe(true);

  // Fecha a loja no backend enquanto o fetch do cabeçalho ainda está pendente
  const cfg = await (await request.get('http://127.0.0.1:3001/api/operating-hours', { headers })).json();
  const closeRes = await request.put('http://127.0.0.1:3001/api/operating-hours/status', {
    headers,
    data: { expectedVersion: cfg.version, manualOverride: 'closed', manualOverrideReason: 'concorrente', manualOverrideUntil: null, isPaused: false, pauseReason: null, pauseUntil: null },
  });
  expect(closeRes.status()).toBe(200);

  // Checkout consulta estado mais novo (Fechada) -> depois liberamos o header atrasado (Aberta)
  await page.getByRole('button', { name: 'Fechar checkout' }).click();
  await page.getByRole('button', { name: /Ver carrinho/i }).click();
  await page.getByRole('button', { name: /Finalizar pedido/i }).click();
  await expect(page.getByTestId('checkout-operating-alert')).toContainText('fechada manualmente');
  await expect(page.getByTestId('storefront-operating-status')).toContainText('Fechada');

  releaseSlowHeader();
  await page.waitForTimeout(300);
  // Cabeçalho NÃO deve voltar para 'Aberta' com a resposta atrasada!
  await expect(page.getByTestId('storefront-operating-status')).toContainText('Fechada');
});

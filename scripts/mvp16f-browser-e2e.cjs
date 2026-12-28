'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('@playwright/test');

const root = path.resolve(__dirname, '..');
const MERCHANT_PORT = 3017;
const ADMIN_PORT = 3018;
const SUPABASE_PORT = 3998;
const SUPABASE_ORIGIN = `http://127.0.0.1:${SUPABASE_PORT}`;
const API_ORIGIN = 'http://127.0.0.1:3999';

function runNode(args, cwd, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: 'inherit', windowsHide: true });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`Command failed with exit ${code}`))));
  });
}

function startNext(appDir, port, env) {
  const child = spawn(
    process.execPath,
    [path.join(root, appDir, 'node_modules/next/dist/bin/next'), 'start', '-p', String(port), '-H', '127.0.0.1'],
    { cwd: path.join(root, appDir), env: { ...process.env, ...env }, stdio: 'pipe', windowsHide: true },
  );
  child.stderr.on('data', () => {});
  return child;
}

function startAuthStub() {
  const server = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.end('ok');
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ id: 'user-16f', aud: 'authenticated', role: 'authenticated', email: 'gestor@pedehub.local' }));
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(SUPABASE_PORT, '127.0.0.1', () => resolve(server));
  });
}

async function waitForUrl(url, timeoutMs = 45000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {
      /* waiting */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function makeFakeJwt(sub = 'user-16f', email = 'gestor@pedehub.local') {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub, email, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.local-only-sig`;
}

async function injectSupabaseSession(context, sub, email) {
  const token = makeFakeJwt(sub, email);
  const session = {
    access_token: token,
    refresh_token: 'refresh-16f',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    token_type: 'bearer',
    user: { id: sub, aud: 'authenticated', role: 'authenticated', email },
  };
  await context.addCookies([
    {
      name: 'sb-127-auth-token',
      value: 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64'),
      domain: '127.0.0.1',
      path: '/',
    },
  ]);
  await context.addInitScript(
    ({ s }) => {
      localStorage.setItem('sb-127-auth-token', JSON.stringify(s));
    },
    { s: session },
  );
}

async function launchBrowser() {
  try {
    return await chromium.launch({ headless: true, ...(process.env.CI ? {} : { channel: 'msedge' }) });
  } catch {
    return await chromium.launch({ headless: true });
  }
}

async function testSignup(browser) {
  for (const viewport of [
    { name: 'desktop', width: 1280, height: 800 },
    { name: 'mobile', width: 390, height: 844 },
  ]) {
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, serviceWorkers: 'block' });
    const page = await context.newPage();
    let capturedBody = null;
    await page.route(`${SUPABASE_ORIGIN}/**`, async (route) => {
      const req = route.request();
      if (req.url().includes('/auth/v1/signup')) {
        capturedBody = JSON.parse(req.postData() || '{}');
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            id: 'user-new-1',
            email: capturedBody.email,
            confirmation_sent_at: '2026-12-22T12:00:00Z',
            user_metadata: capturedBody.data,
          }),
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    await page.goto(`http://127.0.0.1:${MERCHANT_PORT}/signup`, { waitUntil: 'networkidle' });
    await page.locator('form[data-hydrated="true"]').waitFor({ state: 'visible' });
    await page.locator('#fullName').fill('Maria Silva');
    await page.locator('#email').fill('maria@pedehub.local');
    await page.locator('#password').fill('SenhaForte123');
    await page.getByRole('button', { name: 'Mostrar senha' }).click();
    assert.equal(await page.locator('#password').getAttribute('type'), 'text');
    await page.getByLabel(/Quero receber ajuda por e-mail/).check();
    await page.getByRole('button', { name: 'Criar conta' }).click();
    await page.getByText(/Conta criada! Verifique sua caixa de entrada/).waitFor({ state: 'visible' });
    assert.equal(capturedBody?.data?.signup_source, 'merchant-web');
    assert.equal(capturedBody?.data?.merchant_contact_opt_in, true);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
    assert.equal(overflow, false, `Horizontal overflow on /signup (${viewport.name})`);
    await context.close();
  }
  console.log('Browser E2E /signup (desktop + mobile): OK');
}

async function testOnboarding(browser) {
  for (const mode of ['delivery-desktop', 'pickup-mobile']) {
    const isMobile = mode === 'pickup-mobile';
    const context = await browser.newContext({
      viewport: isMobile ? { width: 390, height: 844 } : { width: 1280, height: 800 },
      serviceWorkers: 'block',
    });
    await injectSupabaseSession(context, 'user-16f', 'gestor@pedehub.local');

    const page = await context.newPage();
    let draftGetCount = 0;
    let draftPutCount = 0;
    let submittedPayload = null;

    await page.route(`${SUPABASE_ORIGIN}/**`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ id: 'user-16f', aud: 'authenticated', role: 'authenticated', email: 'gestor@pedehub.local' }),
      });
    });

    await page.route(`${API_ORIGIN}/**`, async (route) => {
      const req = route.request();
      const url = req.url();
      if (url.includes('/api/onboarding/address-autocomplete')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 'ok',
            attribution: 'Geoapify',
            suggestions: [
              {
                suggestionId: 's-1',
                label: 'Av Ana Costa, 100 - Gonzaga, Santos - SP, 11060-001',
                street: 'Av Ana Costa',
                number: '100',
                neighborhood: 'Gonzaga',
                city: 'Santos',
                state: 'SP',
                zipCode: '11060001',
                resultType: 'building',
                confidence: 0.98,
                precision: 'rooftop',
                isConfirmableBuildingLevel: true,
              },
            ],
          }),
        });
        return;
      }
      if (url.includes('/api/onboarding/address-geocode')) {
        const body = JSON.parse(req.postData() || '{}');
        const coords = body.number === '250'
          ? { latitude: -23.9625, longitude: -46.3350 }
          : { latitude: -23.9608, longitude: -46.3336 };
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ status: 'resolved', coordinates: coords, precision: 'rooftop' }),
        });
        return;
      }
      if (url.includes('/api/onboarding/cep/11000000')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ cep: '11000000', street: 'Av Ana Costa', neighborhood: 'Gonzaga', city: 'Santos', state: 'SP' }),
        });
        return;
      }
      if (url.endsWith('/api/onboarding/user-tenants')) {
        await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
        return;
      }
      if (url.endsWith('/api/onboarding/draft') && req.method() === 'GET') {
        draftGetCount += 1;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            draft: {
              step: 2,
              tenantName: 'Pizzaria Retomada',
              tenantSlug: 'pizzaria-retomada',
              storeName: 'Matriz Retomada',
              storeSlug: 'matriz-retomada',
              ...(!isMobile ? { publicSlug: 'pizzaria-customizada' } : {}),
              storeCity: 'Santos',
              storeState: 'SP',
            },
            updatedAt: '2026-12-22T12:00:00.000Z',
          }),
        });
        return;
      }
      if (url.endsWith('/api/onboarding/draft') && req.method() === 'PUT') {
        draftPutCount += 1;
        if (draftPutCount === 1 && !isMobile) {
          await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ message: 'draft conflict' }) });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ saved: true, updatedAt: '2026-12-22T12:05:00.000Z' }),
        });
        return;
      }
      if (url.endsWith('/api/onboarding') && req.method() === 'POST') {
        submittedPayload = JSON.parse(req.postData() || '{}');
        await route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify({
            tenant: { id: 't-1', name: submittedPayload.tenant.name, slug: submittedPayload.tenant.slug },
            store: { id: 's-1', name: submittedPayload.store.name, slug: submittedPayload.store.slug, publicSlug: submittedPayload.store.publicSlug ?? submittedPayload.tenant.slug },
            role: 'owner',
          }),
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    await page.goto(`http://127.0.0.1:${MERCHANT_PORT}/onboarding`, { waitUntil: 'networkidle' });
    await page.locator('form[data-draft-ready="true"]').waitFor({ state: 'visible' });
    await page.getByText(/preencha novamente telefone, endereço completo e documento/).waitFor({ state: 'visible' });
    assert.equal(await page.locator('#storeName').inputValue(), 'Matriz Retomada');

    if (!isMobile) {
      await page.locator('#storeName').fill('Matriz Alterada');
      await page.getByRole('button', { name: 'Salvar para continuar depois' }).click();
      await page.getByRole('button', { name: 'Recarregar versão salva' }).waitFor({ state: 'visible' });
      await page.getByRole('button', { name: 'Recarregar versão salva' }).click();
      await page.locator('form[data-draft-ready="true"]').waitFor({ state: 'visible' });
      assert.ok(draftGetCount >= 2);
    }

    await page.locator('#storePhone').fill('11999998888');
    if (!isMobile) {
      // Test address autocomplete filling structured fields + coordinates, then changing house number updates pin
      await page.locator('#addressSearch').fill('Av Ana Costa');
      await page.getByRole('button', { name: /Av Ana Costa, 100 - Gonzaga/ }).click();
      assert.equal(await page.locator('#street').inputValue(), 'Av Ana Costa');
      assert.equal(await page.locator('#number').inputValue(), '100');
      const regeocode = page.waitForResponse(
        (r) =>
          r.url().includes('/api/onboarding/address-geocode') &&
          r.request().method() === 'POST' &&
          (r.request().postData() || '').includes('"250"'),
      );
      await page.locator('#number').fill('250');
      await regeocode;
      await page.waitForTimeout(100);
    } else {
      await page.locator('#cep').fill('11000-000');
      await page.locator('#street').fill('Av Ana Costa');
      await page.locator('#number').fill('100');
      await page.locator('#neighborhood').fill('Gonzaga');
    }
    await page.getByRole('button', { name: 'Continuar', exact: true }).click();

    await page.locator('form[data-draft-ready="true"]').waitFor({ state: 'visible' });
    if (!isMobile) {
      // Add second operating shift (Almoço + Jantar) and configure distance bands
      await page.getByRole('button', { name: 'Adicionar turno' }).click();
      await page.getByLabel('Retirada na loja').uncheck();
      await page.getByLabel('Entregas', { exact: true }).check();
      await page.getByRole('radio', { name: 'Por faixa de distância' }).click();
      await page.getByRole('button', { name: 'Adicionar faixa' }).click();
    } else {
      assert.equal(await page.getByLabel('Retirada na loja').isChecked(), true);
      assert.equal(await page.getByLabel('Entregas', { exact: true }).isChecked(), false);
    }

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
    assert.equal(overflow, false, `Horizontal overflow on /onboarding (${mode})`);

    await Promise.all([
      page.waitForURL(/\/dashboard/, { timeout: 15000 }),
      page.getByRole('button', { name: 'Criar loja e acessar painel' }).click(),
    ]);
    assert.ok(submittedPayload);
    assert.equal(submittedPayload.store.publicSlug, isMobile ? 'pizzaria-retomada' : 'pizzaria-customizada');
    if (!isMobile) {
      assert.equal(submittedPayload.setup.delivery, true);
      assert.equal(submittedPayload.setup.pickup, false);
      assert.equal(submittedPayload.setup.deliveryMode, 'distance_band');
      assert.equal(submittedPayload.setup.shifts.length, 2);
      assert.equal(submittedPayload.setup.distanceBands.length, 2);
      assert.equal(submittedPayload.setup.storeCoordinates.latitude, -23.9625);
      assert.equal(submittedPayload.store.address.latitude, -23.9625);
    } else {
      assert.equal(submittedPayload.setup.delivery, false);
      assert.equal(submittedPayload.setup.pickup, true);
    }
    await context.close();
  }
  console.log('Browser E2E /onboarding (retomada, conflito 409, entrega desktop + retirada mobile): OK');
}

async function testPlatformLeads(browser) {
  const scenarios = [
    { name: 'authorized-aal2-desktop', viewport: { width: 1280, height: 800 }, aal: 'aal2', perms: ['platform:tenants:view', 'platform:tenants:manage'] },
    { name: 'authorized-aal2-mobile', viewport: { width: 390, height: 844 }, aal: 'aal2', perms: ['platform:tenants:view', 'platform:tenants:manage'] },
    { name: 'blocked-aal1', viewport: { width: 1280, height: 800 }, aal: 'aal1', perms: ['platform:tenants:view', 'platform:tenants:manage'] },
    { name: 'blocked-no-perm', viewport: { width: 1280, height: 800 }, aal: 'aal2', perms: ['platform:tenants:view'] },
  ];

  for (const sc of scenarios) {
    const context = await browser.newContext({ viewport: sc.viewport, serviceWorkers: 'block' });
    await injectSupabaseSession(context, 'user-16f', 'admin@pedehub.local');
    const page = await context.newPage();
    let leadsCalls = 0;

    await page.route(`${SUPABASE_ORIGIN}/**`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ id: 'user-16f', aud: 'authenticated', role: 'authenticated', email: 'admin@pedehub.local' }),
      });
    });

    await page.route(`${API_ORIGIN}/**`, async (route) => {
      const url = route.request().url();
      if (url.endsWith('/api/platform/me')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            platformUserId: 'pu-1',
            userId: 'user-16f',
            email: 'admin@pedehub.local',
            fullName: 'Admin Teste',
            role: 'platform_owner',
            mfaEnforced: true,
            aal: sc.aal,
            isMfaVerified: sc.aal === 'aal2',
            permissions: sc.perms,
            activeSupportGrantsCount: 0,
          }),
        });
        return;
      }
      if (url.includes('/api/platform/signup-leads')) {
        leadsCalls += 1;
        if (url.includes('offset=0') && leadsCalls === 1 && sc.name === 'authorized-aal2-desktop') {
          await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'erro' }) });
          return;
        }
        if (url.includes('offset=20')) {
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], hasMore: false }) });
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            items: [
              { id: 'l1', created_at: '2026-12-22T11:00:00Z', stage: 'onboarding_started', email: 'optin@loja.local', business_name: 'Hamburgueria Alpha', updated_at: '2026-12-22T11:30:00Z' },
              { id: 'l2', created_at: '2026-12-22T10:00:00Z', stage: 'awaiting_confirmation', email: null, business_name: null, updated_at: null },
            ],
            hasMore: true,
          }),
        });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    await page.goto(`http://127.0.0.1:${ADMIN_PORT}/leads`, { waitUntil: 'networkidle' });
    if (sc.name.startsWith('blocked')) {
      await page.getByText(/Esta área requer permissão de gestão de empresas e autenticação em duas etapas/).waitFor({ state: 'visible' });
      assert.equal(leadsCalls, 0);
    } else {
      if (sc.name === 'authorized-aal2-desktop') {
        await page.getByRole('button', { name: 'Tentar novamente' }).waitFor({ state: 'visible' });
        await page.getByRole('button', { name: 'Tentar novamente' }).click();
      }
      await page.getByText('Hamburgueria Alpha').waitFor({ state: 'visible' });
      await page.getByText('optin@loja.local').waitFor({ state: 'visible' });
      await page.getByRole('button', { name: 'Copiar e-mail' }).waitFor({ state: 'visible' });
      await page.getByText('E-mail ainda não confirmado').waitFor({ state: 'visible' });
      await page.getByText('Aguardando confirmação', { exact: true }).first().waitFor({ state: 'visible' });
      await page.getByRole('button', { name: 'Próxima' }).click();
      await page.getByText('Nenhum cadastro pendente nesta página.').waitFor({ state: 'visible' });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
      assert.equal(overflow, false, `Horizontal overflow on /leads (${sc.name})`);
    }
    await context.close();
  }
  console.log('Browser E2E /leads (AAL2 desktop+mobile, error/retry, paginação, empty, AAL1 blocked, no-perm blocked): OK');
}

async function testPlatformPlans(browser) {
  const planId = '11111111-1111-4111-8111-111111111111';
  const tenantId = '22222222-2222-4222-8222-222222222222';
  const previous = {
    id: '33333333-3333-4333-8333-333333333333', version: 1, status: 'active',
    model: 'fixed', billing_cycle: 'monthly', base_fee_cents: 0,
    tiers: [{ fromCents: 0, upToCents: null, monthlyFeeCents: 9990 }],
    addons: [], usage_rules: [], module_keys: ['core_saas', 'catalog', 'orders'],
    limits: { stores: 2 }, trial_days: null, grace_days: 7, is_public: true,
    effective_from: '2025-01-01T00:00:00Z',
  };
  const draft = { ...previous, id: '44444444-4444-4444-8444-444444444444', version: 2, status: 'draft', module_keys: ['core_saas'] };
  const next = { ...previous, id: '55555555-5555-4555-8555-555555555555', version: 5, module_keys: [...previous.module_keys, 'employees'] };
  const expired = { ...previous, id: '66666666-6666-4666-8666-666666666666', version: 4, effective_until: '2025-12-31T00:00:00Z' };

  for (const scenario of [
    { width: 1280, height: 800, manage: true },
    { width: 390, height: 844, manage: true },
    { width: 390, height: 844, manage: false },
  ]) {
    const context = await browser.newContext({ viewport: { width: scenario.width, height: scenario.height }, serviceWorkers: 'block' });
    await injectSupabaseSession(context, 'user-16f', 'admin@pedehub.local');
    const page = await context.newPage();
    page.on('dialog', (dialog) => dialog.accept());
    let planPost, subscriptionPost;
    let versions = [expired, draft, previous];
    let currentVersion = previous;
    let rejectedOnce = false;
    await page.route(`${SUPABASE_ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'user-16f', aud: 'authenticated', role: 'authenticated', email: 'admin@pedehub.local' }) }));
    await page.route(`${API_ORIGIN}/**`, async (route) => {
      const request = route.request();
      const pathname = new URL(request.url()).pathname;
      let body = {};
      if (pathname === '/api/platform/me') {
        body = { platformUserId: 'pu-1', userId: 'user-16f', email: 'admin@pedehub.local', fullName: 'Admin Teste', role: 'saas_admin', mfaEnforced: true, aal: 'aal2', isMfaVerified: true, permissions: ['platform:plans:view', 'platform:tenants:view', 'platform:subscriptions:view', ...(scenario.manage ? ['platform:plans:manage', 'platform:subscriptions:manage'] : [])], activeSupportGrantsCount: 0 };
      } else if (pathname === '/api/platform/plans') {
        body = { plans: [{ id: planId, code: 'teste', name: 'Plano Teste', description: 'Plano de homologação', is_active: true, versions }], modules: [] };
      } else if (pathname === `/api/platform/plans/${planId}/versions` && request.method() === 'POST') {
        planPost = request.postDataJSON();
        versions = [next, expired, draft, { ...previous, status: 'retired' }];
        body = { id: next.id };
      } else if (pathname === `/api/platform/tenants/${tenantId}`) {
        body = { tenant: { id: tenantId, name: 'Loja Teste', slug: 'loja-teste' }, stores: [], metrics: { storesCount: 0, activeUsersCount: 1, openSupportTicketsCount: 0 }, subscription: { status: 'active', accessLevel: 'full', plan: { name: 'Plano Teste' }, planVersion: { id: currentVersion.id, version: currentVersion.version, model: 'fixed', moduleKeys: currentVersion.module_keys }, activeAddOns: [] }, subscriptionEvents: subscriptionPost ? [{ id: 'ev-1', event_type: 'plan_version_migrated', reason: subscriptionPost.reason, created_at: '2026-01-01T00:00:00Z' }] : [] };
      } else if (pathname === `/api/platform/tenants/${tenantId}/subscription` && request.method() === 'POST') {
        if (scenario.width === 1280 && !rejectedOnce) {
          rejectedOnce = true;
          return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ message: 'Confira a compatibilidade dos adicionais com a versão de destino.' }) });
        }
        subscriptionPost = request.postDataJSON();
        currentVersion = next;
      } else if (pathname.includes('/financial/connections')) body = [];
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });
    await page.goto(`http://127.0.0.1:${ADMIN_PORT}/plans`, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: 'Plano Teste' }).waitFor();
    await page.getByText('v1 · Ativa · Preço fixo', { exact: true }).waitFor();
    const configure = page.getByRole('button', { name: 'Configurar plano' });
    if (!scenario.manage) {
      assert.equal(await configure.count(), 0);
      await page.getByText(/Você tem acesso somente para consulta/).waitFor();
      assert.equal(planPost, undefined);
      await context.close();
      continue;
    }
    await configure.click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText(/A partir da versão 1/).waitFor();
    const employees = dialog.getByRole('checkbox', { name: /Funcionários/ });
    assert.equal(await employees.isChecked(), false);
    await employees.check();
    await dialog.getByText(/Incluídos: Funcionários/).waitFor();
    const reasonField = dialog.locator('#plan-change-reason');
    const saveVersion = dialog.getByRole('button', { name: 'Salvar versão' });
    await dialog.getByRole('combobox', { name: 'Publicação', exact: true }).selectOption('scheduled');
    await reasonField.fill('Habilitar funcionários na nova versão');
    await saveVersion.click();
    const dateField = dialog.locator('#plan-effective-from');
    await dialog.getByText('Escolha a data e o horário de início da vigência.', { exact: true }).waitFor();
    assert.equal(await dateField.getAttribute('aria-invalid'), 'true');
    assert.equal(planPost, undefined, 'Agendamento sem data não envia solicitação');
    await dateField.fill('2000-01-01T12:00');
    await saveVersion.click();
    await dialog.getByText('Escolha uma data e um horário futuros.', { exact: true }).waitFor();
    assert.equal(planPost, undefined);
    await dialog.getByRole('combobox', { name: 'Publicação', exact: true }).selectOption('active');
    await reasonField.fill('   abc   ');
    await saveVersion.click();
    await dialog.getByText('Informe o motivo da alteração (pelo menos 5 caracteres).', { exact: true }).waitFor();
    assert.equal(await reasonField.getAttribute('aria-invalid'), 'true');
    assert.equal(await reasonField.evaluate((el) => document.activeElement === el), true);
    assert.equal(planPost, undefined, 'Justificativa curta não envia solicitação');
    await reasonField.fill('  Habilitar funcionários na nova versão  ');
    assert.equal(await dialog.evaluate((el) => el.scrollWidth > el.clientWidth + 2), false);
    await dialog.getByRole('button', { name: 'Salvar versão' }).click();
    await page.getByText(/Nova versão publicada/).waitFor();
    assert.deepEqual(planPost.moduleKeys, next.module_keys);
    assert.deepEqual(planPost.tiers, previous.tiers);
    assert.deepEqual(planPost.limits, previous.limits);
    assert.equal(planPost.activationMode, 'active');
    assert.equal(planPost.changeReason, 'Habilitar funcionários na nova versão');
    assert.equal(subscriptionPost, undefined, 'Publicação de versão não pode migrar automaticamente o tenant');

    await page.goto(`http://127.0.0.1:${ADMIN_PORT}/tenants/${tenantId}`, { waitUntil: 'networkidle' });
    await page.getByText('Funcionários não está incluído na assinatura atual.').waitFor();
    await page.getByRole('button', { name: 'Alterar plano', exact: true }).click();
    const sub = page.getByRole('dialog');
    await sub.getByRole('combobox', { name: 'Ação', exact: true }).selectOption('change_plan_now');
    await sub.getByRole('combobox', { name: 'Plano e versão de destino', exact: true }).selectOption(next.id);
    await sub.getByText(/Módulos incluídos: Funcionários/).waitFor();
    const subReason = sub.locator('#sub-reason');
    await subReason.fill('   abc   ');
    await sub.getByRole('button', { name: 'Aplicar alteração' }).click();
    await sub.getByText('Informe o motivo da alteração (pelo menos 5 caracteres).', { exact: true }).waitFor();
    assert.equal(await subReason.getAttribute('aria-invalid'), 'true');
    assert.equal(await subReason.evaluate((el) => document.activeElement === el), true);
    assert.equal(subscriptionPost, undefined);
    await subReason.fill('  Liberar funcionários para homologação  ');
    await sub.getByRole('button', { name: 'Aplicar alteração' }).click();
    if (scenario.width === 1280) {
      await sub.getByText('Confira a compatibilidade dos adicionais com a versão de destino.', { exact: true }).waitFor();
      assert.equal(await sub.getByRole('combobox', { name: 'Plano e versão de destino', exact: true }).inputValue(), next.id);
      assert.equal(subscriptionPost, undefined);
      await sub.getByRole('button', { name: 'Aplicar alteração' }).click();
    }
    await page.getByText('Plano alterado imediatamente.').waitFor();
    assert.equal(subscriptionPost.planVersionId, next.id);
    assert.equal(subscriptionPost.effectiveMode, 'immediate');
    assert.equal(subscriptionPost.action, 'change_plan');
    assert.equal(subscriptionPost.reason, 'Liberar funcionários para homologação');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2), false);
    await page.getByText('Histórico de alterações da assinatura (1)').click();
    await page.getByText('Liberar funcionários para homologação').waitFor();
    await context.close();
  }
  console.log('Browser E2E /plans: edição versionada, funcionários, troca explícita de assinatura, auditoria, desktop/mobile e somente leitura: OK');
}

async function main() {
  const buildEnv = {
    NEXT_PUBLIC_API_URL: `${API_ORIGIN}/api`,
    NEXT_PUBLIC_SUPABASE_URL: SUPABASE_ORIGIN,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'isolated-mvp16f-key',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: '',
  };

  if (process.env.MVP16F_SKIP_BUILD !== '1') {
    await runNode([path.join(root, 'apps/merchant-web/node_modules/next/dist/bin/next'), 'build'], path.join(root, 'apps/merchant-web'), buildEnv);
    await runNode([path.join(root, 'apps/platform-admin/node_modules/next/dist/bin/next'), 'build'], path.join(root, 'apps/platform-admin'), buildEnv);
  }

  const authStub = await startAuthStub();
  const merchantProc = startNext('apps/merchant-web', MERCHANT_PORT, buildEnv);
  const adminProc = startNext('apps/platform-admin', ADMIN_PORT, buildEnv);
  let browser;
  try {
    await Promise.all([
      waitForUrl(`http://127.0.0.1:${MERCHANT_PORT}/signup`),
      waitForUrl(`http://127.0.0.1:${ADMIN_PORT}/login`),
    ]);
    browser = await launchBrowser();
    await testSignup(browser);
    await testOnboarding(browser);
    await testPlatformLeads(browser);
    await testPlatformPlans(browser);
    console.log('MVP-16F Browser E2E suite PASSED.');
  } finally {
    if (browser) await browser.close().catch(() => {});
    merchantProc.kill();
    adminProc.kill();
    authStub.close();
  }
}

if (require.main === module) main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

module.exports = { testPlatformPlans, startNext, waitForUrl, startAuthStub };

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('@playwright/test');

const root = path.resolve(__dirname, '..');
const webDir = path.join(root, 'apps/merchant-web');
const port = 3091;
const authPort = 3092;
const origin = `http://127.0.0.1:${port}`;
const authOrigin = `http://127.0.0.1:${authPort}`;

const TENANT_ID = '11111111-1111-4111-8111-000000000001';
const TENANT_ID_2 = '11111111-1111-4111-8111-000000000002';
const STORE_ID = '22222222-2222-4222-8222-000000000001';
const STORE_ID_2 = '22222222-2222-4222-8222-000000000002';
const STORE_ID_3 = '22222222-2222-4222-8222-000000000003';
const USER_ID = '33333333-3333-4333-8333-000000000001';
const USER_ID_2 = '33333333-3333-4333-8333-000000000002';

const WIDTHS = [320, 360, 390, 412, 768, 1280];

const { publicKey: rsaPub, privateKey: rsaPriv } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwkPub = { ...rsaPub.export({ format: 'jwk' }), kid: 'e2e-key', alg: 'RS256', use: 'sig' };

function makeRs256Jwt(sub = USER_ID, email = 'dono@pedehub.test') {
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const signingInput = `${b64({ alg: 'RS256', typ: 'JWT', kid: 'e2e-key' })}.${b64({
    sub,
    email,
    role: 'authenticated',
    aud: 'authenticated',
    iat: Math.floor(Date.now() / 1000) - 60,
    exp: Math.floor(Date.now() / 1000) + 7200,
  })}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(signingInput), rsaPriv).toString('base64url');
  return `${signingInput}.${sig}`;
}

async function waitForServer(url, getLogs) {
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(url);
      if (res.ok || res.status === 307 || res.status === 308) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Servidor não respondeu em ${url}\n${getLogs()}`);
}

async function setupAuthAndMocks(context, page, opts = {}) {
  const userId = opts.userId ?? USER_ID;
  const email = opts.email ?? 'dono@pedehub.test';
  const hasActiveTenant = opts.hasActiveTenant ?? true;
  const jwt = makeRs256Jwt(userId, email);

  const user = {
    id: userId,
    email,
    aud: 'authenticated',
    role: 'authenticated',
    app_metadata: { provider: 'email' },
    user_metadata: { full_name: 'Proprietário Teste' },
    created_at: new Date().toISOString(),
  };

  const sessionObj = {
    access_token: jwt,
    refresh_token: 'refresh-test',
    expires_in: 7200,
    expires_at: Math.floor(Date.now() / 1000) + 7200,
    token_type: 'bearer',
    user,
  };
  const sessionJson = JSON.stringify(sessionObj);
  const cookieValue = encodeURIComponent(sessionJson);

  await context.addCookies([
    { name: 'sb-127-auth-token', value: cookieValue, domain: '127.0.0.1', path: '/' },
    { name: 'sb-zuysaglsyixtxszmrlex-auth-token', value: cookieValue, domain: '127.0.0.1', path: '/' },
  ]);

  await page.addInitScript(
    ({ tenantId, storeId, rawSession, includeTenant }) => {
      if (includeTenant) {
        localStorage.setItem('saas_tenant_id', tenantId);
        localStorage.setItem('saas_tenant_name', 'Pizzaria Teste');
        localStorage.setItem('saas_store_id', storeId);
        localStorage.setItem('saas_store_name', 'Unidade Centro');
      } else {
        localStorage.removeItem('saas_tenant_id');
        localStorage.removeItem('saas_store_id');
      }
      localStorage.setItem('sb-127-auth-token', rawSession);
      localStorage.setItem('sb-zuysaglsyixtxszmrlex-auth-token', rawSession);
    },
    { tenantId: TENANT_ID, storeId: STORE_ID, rawSession: sessionJson, includeTenant: hasActiveTenant },
  );

  await page.route('https://*.supabase.co/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/user')) return route.fulfill({ json: user });
    if (url.pathname.endsWith('/token')) return route.fulfill({ json: sessionObj });
    return route.fulfill({ json: {} });
  });

  await page.route(`${authOrigin}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/user')) return route.fulfill({ json: user });
    if (url.pathname.endsWith('/token')) return route.fulfill({ json: sessionObj });
    return route.fulfill({ json: {} });
  });

  const state = {
    posAttempts: 0,
    posRequests: [],
    posCatalogScopes: [],
    includeSecondTenant: true,
    cashOpen: false,
    cashClosed: false,
    kdsStatus: 'accepted',
    inviteSent: false,
    ticketCreated: false,
    onboardingCompleted: false,
  };

  await page.route('**/api/**', async (route) => {
    const reqUrl = new URL(route.request().url());
    const p = reqUrl.pathname.replace(/^\/api/, '');
    const method = route.request().method();

    if (p === '/assistance/session' || p === '/assistance/edit-session') {
      return route.fulfill({ status: 204, body: '' });
    }
    if (p === '/onboarding' && method === 'POST') {
      state.onboardingCompleted = true;
      return route.fulfill({
        status: 201,
        json: {
          tenant: { id: TENANT_ID, name: 'Pizzaria Teste', slug: 'pizzaria-teste' },
          store: { id: STORE_ID, name: 'Unidade Centro', slug: 'unidade-centro' },
        },
      });
    }
    if (p === '/onboarding/user-tenants') {
      if (typeof opts.onUserTenants === 'function') {
        const handled = await opts.onUserTenants(route);
        if (handled) return;
      }
      const tenants = [
        {
          tenantId: TENANT_ID,
          tenantName: 'Pizzaria Teste',
          tenantSlug: 'pizzaria-teste',
          tenantStatus: 'active',
          role: 'owner',
          stores: [
            { storeId: STORE_ID, storeName: 'Unidade Centro', storeSlug: 'unidade-centro' },
            { storeId: STORE_ID_2, storeName: 'Unidade Filial', storeSlug: 'unidade-filial' },
          ],
        },
      ];
      if (state.includeSecondTenant) {
        tenants.push({
          tenantId: TENANT_ID_2,
          tenantName: 'Pizzaria Filial',
          tenantSlug: 'pizzaria-filial',
          tenantStatus: 'active',
          role: 'owner',
          stores: [
            { storeId: STORE_ID_3, storeName: 'Unidade Sul', storeSlug: 'unidade-sul' },
          ],
        });
      }
      return route.fulfill({
        json: hasActiveTenant || state.onboardingCompleted ? tenants : [],
      });
    }
    if (p === '/entitlements') {
      return route.fulfill({
        json: {
          activeModules: ['catalog', 'orders', 'pos', 'kds', 'inventory', 'finance', 'crm_loyalty', 'integrations'],
        },
      });
    }
    if (p === '/operating-hours/status') {
      return route.fulfill({
        json: {
          status: 'open',
          isPaused: false,
          manualOverride: 'none',
          version: 1,
          nextTransitionAt: null,
          reasonText: 'Aberta dentro do horário configurado',
        },
      });
    }
    if (p === '/operating-hours') {
      return route.fulfill({
        json: {
          version: 1,
          timezone: 'America/Sao_Paulo',
          manualOverride: 'none',
          manualOverrideReason: null,
          manualOverrideUntil: null,
          isPaused: false,
          pauseReason: null,
          pauseUntil: null,
          scheduleEnforced: true,
          deliveryOutsideHoursPolicy: 'reject',
          pickupOutsideHoursPolicy: 'reject',
          state: { status: 'open', reason: 'Aberta dentro do horário configurado' },
          weekly: [
            { dayOfWeek: 1, isClosed: false, shifts: [{ openTime: '18:00', closeTime: '23:00', spansNextDay: false, breaks: [] }] },
          ],
          exceptions: [],
        },
      });
    }
    if (p.startsWith('/notifications')) {
      return route.fulfill({ json: { items: [], unreadCount: 0 } });
    }
    if (p === '/pos/catalog') {
      const headers = route.request().headers();
      state.posCatalogScopes.push({
        tenantId: headers['x-tenant-id'] ?? null,
        storeId: headers['x-store-id'] ?? null,
      });
      return route.fulfill({
        json: {
          categories: [{ id: 'cat-1', name: 'Lanches', sortOrder: 1 }],
          products: [
            {
              id: 'prod-1',
              categoryId: 'cat-1',
              name: 'X-Burger Artesanal',
              description: 'Pão brioche, 180g e queijo',
              imageUrl: null,
              available: true,
              minPriceCents: 2800,
              variants: [{ id: 'var-1', name: 'Tradicional', priceCents: 2800, available: true }],
              modifierGroups: [],
            },
            {
              id: 'prod-2',
              categoryId: 'cat-1',
              name: 'Combo X-Salada',
              description: 'Com variações',
              imageUrl: null,
              available: true,
              minPriceCents: 3200,
              variants: [
                { id: 'var-2a', name: 'Simples', priceCents: 3200, available: true },
                { id: 'var-2b', name: 'Duplo', priceCents: 4200, available: true },
              ],
              modifierGroups: [],
            },
          ],
          pizzas: [],
          openCashSession: { id: 'cash-1', openedAt: new Date().toISOString(), openingBalanceCents: 10000 },
          storeOrderSettings: { cashEnabled: true, pixEnabled: true, cardEnabled: true },
          capabilities: { fractionalPizzaEnabled: true, fractionalPizzaLimitationNote: '' },
        },
      });
    }
    if (p === '/pos/rewards') return route.fulfill({ json: { items: [] } });
    if (p === '/pos/quote') {
      return route.fulfill({ json: { subtotalCents: 2800, discountCents: 0, totalCents: 2800 } });
    }
    if (p === '/pos/orders' && method === 'POST') {
      state.posAttempts += 1;
      state.posRequests.push({
        body: route.request().postData() || '',
        idempotencyHeader: route.request().headers()['idempotency-key'] || '',
      });
      if (state.posAttempts === 1) {
        return route.fulfill({ status: 500, json: { message: 'Falha transitória simulada' } });
      }
      return route.fulfill({
        status: 201,
        json: {
          id: 'ord-pos-1',
          orderNumber: 102,
          totalCents: 2800,
          changeCents: 0,
          paymentMethod: 'pix',
          paymentStatus: 'paid',
        },
      });
    }
    if (p === '/cash/open' && method === 'POST') {
      state.cashOpen = true;
      return route.fulfill({ status: 201, json: { id: 'cash-1' } });
    }
    if (p === '/cash/close' && method === 'POST') {
      state.cashOpen = false;
      state.cashClosed = true;
      return route.fulfill({ status: 200, json: { id: 'cash-1', status: 'closed' } });
    }
    if (p === '/cash/current') {
      return route.fulfill({
        json: state.cashOpen
          ? {
              session: {
                id: 'cash-1',
                status: 'open',
                openedAt: new Date().toISOString(),
                openedByName: 'Proprietário Teste',
                openingBalanceCents: 10000,
                currentBalanceCents: 12800,
                totalSalesCashCents: 2800,
                totalSupplyCents: 0,
                totalBleedCents: 0,
                movements: [
                  {
                    id: 'mov-1',
                    type: 'sale_cash',
                    amountCents: 2800,
                    reason: 'Pedido #101',
                    performedByName: 'Proprietário Teste',
                    createdAt: new Date().toISOString(),
                  },
                ],
              },
            }
          : { session: null },
      });
    }
    if (p.startsWith('/cash/sessions')) return route.fulfill({ json: { data: [] } });
    if (p.startsWith('/payments')) {
      return route.fulfill({
        json: {
          data: [
            {
              id: 'pay-1',
              orderNumber: 101,
              customerName: 'Maria Silva',
              customerPhone: '11999990000',
              method: 'cash',
              amountCents: 2800,
              status: 'paid',
              createdAt: new Date().toISOString(),
            },
          ],
          summary: { totalPaidCents: 2800, totalPendingCents: 0, totalRefundedCents: 0, count: 1 },
        },
      });
    }
    if (p.startsWith('/kds/orders/') && p.endsWith('/status') && method === 'PATCH') {
      const body = JSON.parse(route.request().postData() || '{}');
      state.kdsStatus = body.nextStatus || 'preparing';
      return route.fulfill({ json: { id: 'ord-1', operationalStatus: state.kdsStatus } });
    }
    if (p.startsWith('/kds/orders')) {
      return route.fulfill({
        json: {
          items: [
            {
              id: 'ord-1',
              orderNumber: 101,
              operationalStatus: state.kdsStatus,
              fulfillmentType: 'pickup',
              source: 'pos',
              customerName: 'Balcão',
              createdAt: new Date().toISOString(),
              acceptedAt: new Date().toISOString(),
              items: [{ id: 'it-1', productName: 'X-Burger Artesanal', variantName: 'Tradicional', quantity: 1, modifiers: [] }],
            },
          ],
          counts: {
            pending: 0,
            accepted: state.kdsStatus === 'accepted' ? 1 : 0,
            preparing: state.kdsStatus === 'preparing' ? 1 : 0,
            ready: 0,
          },
        },
      });
    }
    if (p === '/team/invitations' && method === 'POST') {
      state.inviteSent = true;
      return route.fulfill({ status: 201, json: { id: 'inv-1' } });
    }
    if (p === '/team') {
      return route.fulfill({
        json: {
          actorRole: 'owner',
          members: [
            {
              id: 'mem-1',
              userId: USER_ID,
              email: 'dono@pedehub.test',
              fullName: 'Proprietário Teste',
              roleCode: 'owner',
              roleName: 'Proprietário',
              status: 'active',
              stores: [{ id: STORE_ID, name: 'Unidade Centro' }],
            },
          ],
          invitations: [],
          assignableRoles: [{ code: 'manager', name: 'Gerente' }],
          stores: [{ id: STORE_ID, name: 'Unidade Centro' }],
        },
      });
    }
    if (p === '/support/tickets' && method === 'POST') {
      state.ticketCreated = true;
      return route.fulfill({ status: 201, json: { id: 'tkt-1' } });
    }
    if (p.startsWith('/support/tickets')) return route.fulfill({ json: { items: [] } });
    if (p === '/delivery-areas/mode') return route.fulfill({ json: { mode: 'LEGACY' } });
    if (p.startsWith('/delivery-areas')) return route.fulfill({ json: { items: [], total: 0 } });
    if (p === '/tenants/current') {
      return route.fulfill({ json: { id: TENANT_ID, name: 'Pizzaria Teste', slug: 'pizzaria-teste', document: '' } });
    }
    if (p.startsWith('/stores/current') || p === `/stores/${STORE_ID}`) {
      return route.fulfill({
        json: {
          id: STORE_ID,
          name: 'Unidade Centro',
          slug: 'unidade-centro',
          phone: '11999990000',
          address: { city: 'São Paulo', state: 'SP' },
        },
      });
    }
    if (p === '/orders/settings') {
      return route.fulfill({
        json: {
          deliveryEnabled: true,
          pickupEnabled: true,
          cashEnabled: true,
          pixEnabled: true,
          cardEnabled: true,
          minimumOrderCents: 0,
        },
      });
    }
    if (p === '/orders/delivery-zones') {
      return route.fulfill({ json: { items: [] } });
    }
    return route.fulfill({ json: {} });
  });

  return state;
}

async function assertNoHorizontalOverflow(page, route, width, theme) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 1, `Overflow horizontal detectado em ${route} (${width}px, ${theme}): +${overflow}px`);
}

async function main() {
  let server;
  let authServer;
  let browser;
  let logs = '';
  try {
    authServer = http.createServer((req, res) => {
      if (req.url?.includes('jwks.json')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ keys: [jwkPub] }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({}));
    });
    await new Promise((resolve) => authServer.listen(authPort, '127.0.0.1', resolve));

    const nextBin = require.resolve('next/dist/bin/next', { paths: [webDir, root] });
    server = spawn(process.execPath, [nextBin, 'dev', '-H', '127.0.0.1', '-p', String(port)], {
      cwd: webDir,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        PORT: String(port),
        NEXT_PUBLIC_SUPABASE_URL: authOrigin,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'test-anon-key',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stdout.on('data', (d) => (logs += d.toString()));
    server.stderr.on('data', (d) => (logs += d.toString()));

    await waitForServer(`${origin}/login`, () => logs);
    browser = await chromium.launch({ headless: true });

    // 1. Public auth pages
    const publicContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const publicPage = await publicContext.newPage();
    for (const width of [320, 390, 1280]) {
      await publicPage.setViewportSize({ width, height: 844 });
      for (const route of ['/login', '/signup']) {
        await publicPage.goto(`${origin}${route}`, { waitUntil: 'domcontentloaded' });
        await publicPage.waitForSelector('form[data-hydrated="true"]');
        await assertNoHorizontalOverflow(publicPage, route, width, 'light');
      }
    }
    await publicContext.close();

    // 2. Onboarding: transient tenant check error, resume, minimization, cleanup, and SAME-CONTEXT identity switch + stale response fencing
    const onbContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const onbPage = await onbContext.newPage();
    let failTenantCheck = true;
    let currentAuthUser = USER_ID;
    let delayedSwitchTenants = false;
    const onbState = await setupAuthAndMocks(onbContext, onbPage, {
      userId: USER_ID,
      hasActiveTenant: false,
      onUserTenants: async (route) => {
        if (failTenantCheck) {
          await route.fulfill({ status: 503, json: { message: 'Falha transitória' } });
          return true;
        }
        if (delayedSwitchTenants && currentAuthUser === USER_ID) {
          await new Promise((r) => setTimeout(r, 300));
          await route.fulfill({
            json: [
              {
                tenantId: TENANT_ID,
                tenantName: 'Tenant Atrasado',
                tenantSlug: 'atrasado',
                tenantStatus: 'active',
                role: 'owner',
                stores: [{ storeId: STORE_ID, storeName: 'Unidade Atrasada', storeSlug: 'atrasada' }],
              },
            ],
          });
          return true;
        }
        return false;
      },
    });
    await onbPage.goto(`${origin}/onboarding`, { waitUntil: 'domcontentloaded' });
    // Transient error must keep submit disabled and offer retry
    await onbPage.locator('button:has-text("Tentar novamente")').waitFor({ state: 'visible' });
    assert.equal(await onbPage.locator('button[type="submit"]').isDisabled(), true);
    failTenantCheck = false;
    await onbPage.locator('button:has-text("Tentar novamente")').click();
    await onbPage.waitForSelector('form[data-draft-ready="true"]');
    await onbPage.waitForSelector('#tenantName');
    await assertNoHorizontalOverflow(onbPage, '/onboarding', 390, 'light');
    await onbPage.fill('#tenantName', 'Pizzaria Teste');
    await onbPage.click('button[type="submit"]');
    await onbPage.waitForSelector('#storeName');
    await onbPage.fill('#storePhone', '11987654321');
    await onbPage.fill('#storeCity', 'São Paulo');
    await onbPage.fill('#storeState', 'SP');
    await onbPage.waitForTimeout(150);

    // Reload and verify draft resumption + user-scoped storage without sensitive keys
    await onbPage.reload({ waitUntil: 'domcontentloaded' });
    await onbPage.waitForSelector('form[data-draft-ready="true"]');
    await onbPage.waitForSelector('#storeName');
    assert.equal(await onbPage.inputValue('#storeName'), 'Pizzaria Teste');
    const storageInfo = await onbPage.evaluate((uid) => {
      const raw = sessionStorage.getItem(`pedehub_onboarding_draft_v1:${uid}`);
      return { raw, hasLegacy: sessionStorage.getItem('pedehub_onboarding_draft_v1') !== null };
    }, USER_ID);
    assert.ok(
      storageInfo.raw &&
        !storageInfo.raw.includes('refresh-test') &&
        !storageInfo.raw.includes('access_token') &&
        !storageInfo.raw.includes('11987654321'),
      'Rascunho não deve conter tokens nem telefone',
    );
    assert.equal(storageInfo.hasLegacy, false);

    // Re-enter minimized phone field after reload, then complete onboarding and confirm draft cleanup
    await onbPage.fill('#storePhone', '11987654321');
    await onbPage.click('button[type="submit"]');
    await onbPage.waitForURL('**/dashboard', { timeout: 15000 });
    assert.equal(onbState.onboardingCompleted, true);
    const draftAfter = await onbPage.evaluate((uid) => sessionStorage.getItem(`pedehub_onboarding_draft_v1:${uid}`), USER_ID);
    assert.equal(draftAfter, null);

    // F02: Deterministic concurrency on the SAME mounted onboarding page (in-flight User A -> login User B -> release stale User A)
    const jwt2 = makeRs256Jwt(USER_ID_2, 'segundo@pedehub.test');
    const user1 = {
      id: USER_ID,
      email: 'dono@pedehub.test',
      aud: 'authenticated',
      role: 'authenticated',
      app_metadata: { provider: 'email' },
      user_metadata: { full_name: 'Proprietário Teste' },
      created_at: new Date().toISOString(),
    };
    const user2 = {
      id: USER_ID_2,
      email: 'segundo@pedehub.test',
      aud: 'authenticated',
      role: 'authenticated',
      app_metadata: { provider: 'email' },
      user_metadata: { full_name: 'Segundo Dono' },
      created_at: new Date().toISOString(),
    };
    const sess2 = {
      access_token: jwt2,
      refresh_token: 'refresh-test-2',
      expires_in: 7200,
      expires_at: Math.floor(Date.now() / 1000) + 7200,
      token_type: 'bearer',
      user: user2,
    };

    // F02-A: Pending /onboarding/user-tenants for User A while switching to User B on the SAME mounted page
    const concContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const concPage = await concContext.newPage();
    let concUserTenantsCount = 0;
    let concOnboardingDone = false;
    let concActiveUser = user1;
    let userATenantsArrivedResolve;
    const userATenantsArrived = new Promise((r) => { userATenantsArrivedResolve = r; });
    let releaseUserATenantsResolve;
    const releaseUserATenants = new Promise((r) => { releaseUserATenantsResolve = r; });

    const jwt1Conc = makeRs256Jwt(USER_ID, 'dono@pedehub.test');
    const sess1Conc = {
      access_token: jwt1Conc,
      refresh_token: 'refresh-test',
      expires_in: 7200,
      expires_at: Math.floor(Date.now() / 1000) + 7200,
      token_type: 'bearer',
      user: user1,
    };
    const cookie1Conc = encodeURIComponent(JSON.stringify(sess1Conc));
    await concContext.addCookies([
      { name: 'sb-127-auth-token', value: cookie1Conc, domain: '127.0.0.1', path: '/' },
      { name: 'sb-zuysaglsyixtxszmrlex-auth-token', value: cookie1Conc, domain: '127.0.0.1', path: '/' },
    ]);
    await concPage.addInitScript(
      ({ uid1 }) => {
        if (!sessionStorage.getItem('__f02_seeded')) {
          sessionStorage.setItem('__f02_seeded', '1');
          sessionStorage.setItem(`pedehub_onboarding_draft_v1:${uid1}`, JSON.stringify({ step: 1, tenantName: 'RascunhoA' }));
        }
      },
      { uid1: USER_ID },
    );
    await concContext.route(`${authOrigin}/**`, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/token')) {
        concActiveUser = user2;
        return route.fulfill({ json: sess2 });
      }
      if (url.pathname.endsWith('/user')) return route.fulfill({ json: concActiveUser });
      return route.fulfill({ json: {} });
    });
    await concContext.route('**/api/**', async (route) => {
      const reqUrl = new URL(route.request().url());
      const p = reqUrl.pathname.replace(/^\/api/, '');
      if (p === '/assistance/session' || p === '/assistance/edit-session') {
        return route.fulfill({ status: 204, body: '' });
      }
      if (p === '/onboarding' && route.request().method() === 'POST') {
        concOnboardingDone = true;
        return route.fulfill({
          status: 201,
          json: {
            tenant: { id: TENANT_ID_2, name: 'Empresa B', slug: 'empresa-b' },
            store: { id: STORE_ID_3, name: 'Loja B', slug: 'loja-b' },
          },
        });
      }
      if (p === '/onboarding/user-tenants') {
        if (concActiveUser.id === USER_ID) {
          userATenantsArrivedResolve();
          await releaseUserATenants;
          return route.fulfill({
            json: [
              {
                tenantId: TENANT_ID,
                tenantName: 'Empresa A',
                tenantSlug: 'empresa-a',
                tenantStatus: 'active',
                role: 'owner',
                stores: [{ storeId: STORE_ID, storeName: 'Loja A', storeSlug: 'loja-a' }],
              },
            ],
          });
        }
        return route.fulfill({
          json: concOnboardingDone
            ? [
                {
                  tenantId: TENANT_ID_2,
                  tenantName: 'Empresa B',
                  tenantSlug: 'empresa-b',
                  tenantStatus: 'active',
                  role: 'owner',
                  stores: [{ storeId: STORE_ID_3, storeName: 'Loja B', storeSlug: 'loja-b' }],
                },
              ]
            : [],
        });
      }
      return route.fulfill({ json: {} });
    });

    await concPage.goto(`${origin}/onboarding`, { waitUntil: 'domcontentloaded' });
    await userATenantsArrived;

    // Switch identity to User B via the real /login form in a sibling tab while concPage stays mounted
    const loginTab = await concContext.newPage();
    await loginTab.goto(`${origin}/login`, { waitUntil: 'domcontentloaded' });
    await loginTab.waitForSelector('form[data-hydrated="true"]');
    await loginTab.fill('#email', 'segundo@pedehub.test');
    await loginTab.fill('#password', 'SenhaForte123!');
    await loginTab.click('button[type="submit"]');
    await loginTab.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
    await loginTab.close();
    await concPage.bringToFront();
    await concPage.evaluate(() => window.dispatchEvent(new Event('focus')));

    // User B becomes ready on the STILL-MOUNTED concPage with clean form
    await concPage.waitForSelector('form[data-draft-ready="true"]', { timeout: 15000 });
    assert.equal(await concPage.inputValue('#tenantName'), '');

    // Release stale User A active-tenant response AFTER User B became ready
    releaseUserATenantsResolve();
    await concPage.waitForTimeout(300);
    assert.ok(concPage.url().includes('/onboarding'), 'Resposta tardia de A não deve redirecionar B');
    assert.equal(await concPage.inputValue('#tenantName'), '');
    assert.equal(await concPage.locator('button[type="submit"]').isDisabled(), false);

    // Confirm User B can complete onboarding normally
    await concPage.fill('#tenantName', 'Empresa B');
    await concPage.click('button[type="submit"]');
    await concPage.waitForSelector('#storeName');
    await concPage.fill('#storePhone', '11999998888');
    await concPage.fill('#storeCity', 'Campinas');
    await concPage.fill('#storeState', 'SP');
    await concPage.click('button[type="submit"]');
    await concPage.waitForURL('**/dashboard', { timeout: 15000 });
    assert.equal(concOnboardingDone, true);
    await concContext.close();

    // F02-B: Identity switch during initial getUser() BEFORE activeUserRef is populated
    const earlyContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const earlyPage = await earlyContext.newPage();
    let earlyGetUserCount = 0;
    let earlyUserAArrivedResolve;
    const earlyUserAArrived = new Promise((r) => { earlyUserAArrivedResolve = r; });
    let releaseEarlyUserAResolve;
    const releaseEarlyUserA = new Promise((r) => { releaseEarlyUserAResolve = r; });

    await earlyContext.addCookies([
      { name: 'sb-127-auth-token', value: cookie1Conc, domain: '127.0.0.1', path: '/' },
      { name: 'sb-zuysaglsyixtxszmrlex-auth-token', value: cookie1Conc, domain: '127.0.0.1', path: '/' },
    ]);
    await earlyPage.addInitScript(
      ({ uid1 }) => {
        if (!sessionStorage.getItem('__f02_early_seeded')) {
          sessionStorage.setItem('__f02_early_seeded', '1');
          sessionStorage.setItem(`pedehub_onboarding_draft_v1:${uid1}`, JSON.stringify({ step: 1, tenantName: 'VazadoAntesActiveUser' }));
        }
      },
      { uid1: USER_ID },
    );
    let earlyActiveUser = user1;
    await earlyContext.route(`${authOrigin}/**`, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/token')) {
        earlyActiveUser = user2;
        return route.fulfill({ json: sess2 });
      }
      if (url.pathname.endsWith('/user')) {
        if (earlyActiveUser.id === USER_ID) {
          earlyUserAArrivedResolve();
          await releaseEarlyUserA;
          return route.fulfill({ json: user1 });
        }
        return route.fulfill({ json: user2 });
      }
      return route.fulfill({ json: {} });
    });
    await earlyContext.route('**/api/**', async (route) => {
      const reqUrl = new URL(route.request().url());
      const p = reqUrl.pathname.replace(/^\/api/, '');
      if (p === '/assistance/session' || p === '/assistance/edit-session') {
        return route.fulfill({ status: 204, body: '' });
      }
      if (p === '/onboarding/user-tenants') return route.fulfill({ json: [] });
      return route.fulfill({ json: {} });
    });

    await earlyPage.goto(`${origin}/onboarding`, { waitUntil: 'domcontentloaded' });
    await earlyUserAArrived;

    // While User A's initial getUser() is STILL pending (activeUserRef === null), sign in as User B
    const earlyLoginTab = await earlyContext.newPage();
    await earlyLoginTab.goto(`${origin}/login`, { waitUntil: 'domcontentloaded' });
    await earlyLoginTab.waitForSelector('form[data-hydrated="true"]');
    await earlyLoginTab.fill('#email', 'segundo@pedehub.test');
    await earlyLoginTab.fill('#password', 'SenhaForte123!');
    await earlyLoginTab.click('button[type="submit"]');
    await earlyLoginTab.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
    await earlyLoginTab.close();
    await earlyPage.bringToFront();
    await earlyPage.evaluate(() => window.dispatchEvent(new Event('focus')));

    // Release delayed User A getUser() response
    releaseEarlyUserAResolve();
    await earlyPage.waitForSelector('form[data-draft-ready="true"]', { timeout: 15000 });
    assert.equal(await earlyPage.inputValue('#tenantName'), '');
    const leakedEarly = await earlyPage.evaluate((uid1) => sessionStorage.getItem(`pedehub_onboarding_draft_v1:${uid1}`), USER_ID);
    assert.equal(leakedEarly, null);
    await earlyContext.close();
    await onbContext.close();

    // 3. Authenticated responsive layout sweep across representative widths + settings routes
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    page.setDefaultNavigationTimeout(90000);
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const apiState = await setupAuthAndMocks(context, page, { hasActiveTenant: true });

    // User with active tenant visiting /onboarding redirects to /dashboard
    await page.goto(`${origin}/onboarding`, { waitUntil: 'domcontentloaded' });
    await page.waitForURL('**/dashboard', { timeout: 15000 });

    const coreRoutes = [
      { route: '/pos', selector: 'h1:has-text("PDV")' },
      { route: '/cash', selector: 'h1:has-text("Caixa")' },
      { route: '/payments', selector: 'h1:has-text("Pagamentos")' },
      { route: '/kds', selector: 'h1:has-text("KDS")' },
      { route: '/settings/team', selector: 'h1:has-text("Equipe")' },
      { route: '/support', selector: 'h1:has-text("Ajuda e Suporte")' },
    ];
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 844 });
      for (const item of coreRoutes) {
        await page.goto(`${origin}${item.route}`, { waitUntil: 'domcontentloaded' });
        try {
          await page.locator(item.selector).waitFor({ state: 'visible', timeout: 60000 });
        } catch (err) {
          const bodyText = await page.evaluate(() => document.body.innerText.slice(0, 300));
          throw new Error(`${item.route} (${width}px) falhou ao aguardar ${item.selector}. URL=${page.url()} ERRORS=${JSON.stringify(pageErrors)} BODY=${JSON.stringify(bodyText)}`);
        }
        await assertNoHorizontalOverflow(page, item.route, width, 'light');
      }
    }

    const settingsRoutes = [
      { route: '/settings', selector: 'h1:has-text("Configurações")' },
      { route: '/settings/company', selector: 'h1:has-text("Empresa")' },
      { route: '/settings/store', selector: 'h1:has-text("Unidade")' },
      { route: '/settings/hours', selector: 'h1:has-text("Horários")' },
      { route: '/settings/orders', selector: 'h1:has-text("Atendimento")' },
      { route: '/settings/delivery-areas', selector: 'h1:has-text("Áreas de entrega")' },
    ];
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      for (const item of settingsRoutes) {
        await page.goto(`${origin}${item.route}`, { waitUntil: 'domcontentloaded' });
        try {
          await page.locator(item.selector).waitFor({ state: 'visible', timeout: 60000 });
        } catch (err) {
          const bodyText = await page.evaluate(() => document.body.innerText.slice(0, 300));
          throw new Error(`${item.route} (${width}px) falhou ao aguardar ${item.selector}. URL=${page.url()} ERRORS=${JSON.stringify(pageErrors)} BODY=${JSON.stringify(bodyText)}`);
        }
        await assertNoHorizontalOverflow(page, item.route, width, 'light');
      }
    }

    // B02 + F01: Expected context verification from Android -> Merchant Web at 390px
    await page.setViewportSize({ width: 390, height: 844 });
    // 1) Coincident context opens /pos cleanly, strips expected query params, and scopes catalog request
    apiState.posCatalogScopes.length = 0;
    await page.goto(
      `${origin}/pos?expectedTenantId=${TENANT_ID}&expectedStoreId=${STORE_ID}&expectedUserId=${USER_ID}`,
      { waitUntil: 'domcontentloaded' },
    );
    await page.locator('[data-testid="pos-product-prod-1"]').waitFor({ state: 'visible' });
    assert.equal(new URL(page.url()).search, '');
    assert.ok(apiState.posCatalogScopes.some((s) => s.tenantId === TENANT_ID && s.storeId === STORE_ID));

    // 2) Divergent authorized store blocks /pos until explicit confirmation, then switches storeId & request scope
    await page.goto(
      `${origin}/pos?expectedTenantId=${TENANT_ID}&expectedStoreId=${STORE_ID_2}&expectedUserId=${USER_ID}`,
      { waitUntil: 'domcontentloaded' },
    );
    await page.locator('[data-testid="web-context-guard"]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('[data-testid="pos-product-prod-1"]').count(), 0);
    assert.equal(await page.locator('button:has-text("Finalizar venda")').count(), 0);
    apiState.posCatalogScopes.length = 0;
    await page.locator('[data-testid="web-context-confirm-switch"]').click();
    await page.locator('[data-testid="pos-product-prod-1"]').waitFor({ state: 'visible' });
    assert.equal(await page.evaluate(() => localStorage.getItem('saas_store_id')), STORE_ID_2);
    assert.equal(new URL(page.url()).search, '');
    assert.ok(apiState.posCatalogScopes.some((s) => s.tenantId === TENANT_ID && s.storeId === STORE_ID_2));

    // 3) Cross-tenant authorized switch (TENANT_ID -> TENANT_ID_2 / STORE_ID_3)
    await page.goto(
      `${origin}/pos?expectedTenantId=${TENANT_ID_2}&expectedStoreId=${STORE_ID_3}&expectedUserId=${USER_ID}`,
      { waitUntil: 'domcontentloaded' },
    );
    await page.locator('[data-testid="web-context-guard"]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('[data-testid="pos-product-prod-1"]').count(), 0);
    apiState.posCatalogScopes.length = 0;
    await page.locator('[data-testid="web-context-confirm-switch"]').click();
    await page.locator('[data-testid="pos-product-prod-1"]').waitFor({ state: 'visible' });
    assert.equal(await page.evaluate(() => localStorage.getItem('saas_tenant_id')), TENANT_ID_2);
    assert.equal(await page.evaluate(() => localStorage.getItem('saas_store_id')), STORE_ID_3);
    assert.equal(new URL(page.url()).search, '');
    assert.ok(apiState.posCatalogScopes.some((s) => s.tenantId === TENANT_ID_2 && s.storeId === STORE_ID_3));

    // Restore TENANT_ID / STORE_ID for next checks
    await page.evaluate(
      ({ t1, s1 }) => {
        localStorage.setItem('saas_tenant_id', t1);
        localStorage.setItem('saas_store_id', s1);
      },
      { t1: TENANT_ID, s1: STORE_ID },
    );

    // 4) F01: Target tenant/store loses authorization during switch/revalidation -> guard stays blocking
    await page.goto(
      `${origin}/pos?expectedTenantId=${TENANT_ID_2}&expectedStoreId=${STORE_ID_3}&expectedUserId=${USER_ID}`,
      { waitUntil: 'domcontentloaded' },
    );
    await page.locator('[data-testid="web-context-guard"]').waitFor({ state: 'visible' });
    apiState.includeSecondTenant = false;
    await page.locator('[data-testid="web-context-confirm-switch"]').click();
    await page.locator('text=Empresa ou unidade não autorizada nesta conta').waitFor({ state: 'visible' });
    assert.equal(await page.locator('[data-testid="pos-product-prod-1"]').count(), 0);
    assert.equal(await page.locator('button:has-text("Finalizar venda")').count(), 0);
    apiState.includeSecondTenant = true;

    // 5) Unauthorized/non-existent store blocks /pos
    await page.goto(
      `${origin}/pos?expectedTenantId=${TENANT_ID}&expectedStoreId=99999999-9999-4999-8999-999999999999&expectedUserId=${USER_ID}`,
      { waitUntil: 'domcontentloaded' },
    );
    await page.locator('[data-testid="web-context-guard"]').waitFor({ state: 'visible' });
    await page.locator('text=Empresa ou unidade não autorizada nesta conta').waitFor({ state: 'visible' });
    assert.equal(await page.locator('[data-testid="pos-product-prod-1"]').count(), 0);

    // 6) Account mismatch blocks /pos
    await page.goto(
      `${origin}/pos?expectedTenantId=${TENANT_ID}&expectedStoreId=${STORE_ID}&expectedUserId=${USER_ID_2}`,
      { waitUntil: 'domcontentloaded' },
    );
    await page.locator('[data-testid="web-context-guard"]').waitFor({ state: 'visible' });
    await page.locator('text=Conta diferente da esperada no Gestor Android').waitFor({ state: 'visible' });
    assert.equal(await page.locator('[data-testid="pos-product-prod-1"]').count(), 0);

    // Verify mobile shell shows both tenantName and storeName for R02 context verification
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${origin}/pos`, { waitUntil: 'domcontentloaded' });
    await page.locator('header span:has-text("Pizzaria Teste")').waitFor({ state: 'visible' });

    // B04: Delivery areas: verify coordinate form + draw/cancel geometry restoration when WebGL is ready
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${origin}/settings/delivery-areas`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#area-name');
    await page.fill('#area-lng', '-46.6333');
    await page.fill('#area-lat', '-23.5505');
    await page.fill('#area-radius', '1500');
    const mapContainer = page.locator('[aria-label="Editor geográfico de áreas de entrega"]');
    assert.equal(await mapContainer.evaluate((el) => el.classList.contains('touch-none')), false);
    const drawBtn = page.locator('button:has-text("Desenhar área")');
    if (await drawBtn.isEnabled()) {
      await drawBtn.click();
      assert.equal(await mapContainer.getAttribute('data-draw-mode'), 'polygon');
      assert.equal(await mapContainer.evaluate((el) => el.classList.contains('touch-none')), true);
      await page.locator('button:has-text("Cancelar desenho")').click();
      assert.equal(await mapContainer.getAttribute('data-draw-mode'), 'static');
      assert.equal(await mapContainer.evaluate((el) => el.classList.contains('touch-none')), false);
      assert.equal(await page.inputValue('#area-lng'), '-46.6333');
      assert.equal(await page.inputValue('#area-lat'), '-23.5505');
      assert.equal(await page.inputValue('#area-radius'), '1500');
    }

    // Dark mode check at 360px
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`${origin}/pos`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('main');
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await assertNoHorizontalOverflow(page, '/pos', 360, 'dark');

    // 4. Functional PDV mobile accessible <dialog> sheet, Escape focus restore, error & identical idempotent retry at 390px
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${origin}/pos`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-testid="pos-product-prod-1"]').waitFor({ state: 'visible' });
    await page.locator('[data-testid="pos-product-prod-1"]').click();
    await page.locator('[data-testid="pos-mobile-open-cart"]').click();
    await page.locator('dialog[aria-label="Pedido de Balcão"]').waitFor({ state: 'visible' });
    await page.locator('[data-testid="pos-submit-order"]').waitFor({ state: 'visible' });
    // Escape closes <dialog> and restores focus to trigger
    await page.keyboard.press('Escape');
    await page.locator('dialog[aria-label="Pedido de Balcão"]').waitFor({ state: 'hidden' });
    const focusedTestId = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
    assert.equal(focusedTestId, 'pos-mobile-open-cart');
    // Reopen and confirm item preserved
    await page.locator('[data-testid="pos-mobile-open-cart"]').click();
    assert.ok((await page.locator('[data-testid="pos-cart-total"]').textContent())?.includes('28,00'));
    // First submit fails (500), second succeeds (201) with identical payload & idempotency key
    await page.locator('[data-testid="pos-submit-order"]').click();
    await page.locator('text=Falha transitória simulada').waitFor({ state: 'visible' });
    await page.locator('[data-testid="pos-submit-order"]').click();
    await page.locator('text=Pedido #102').waitFor({ state: 'visible' });
    assert.equal(apiState.posAttempts, 2);
    assert.equal(apiState.posRequests[0].body, apiState.posRequests[1].body);
    assert.equal(apiState.posRequests[0].idempotencyHeader, apiState.posRequests[1].idempotencyHeader);

    // 5. Functional Cash open & close at 390px
    await page.goto(`${origin}/cash`, { waitUntil: 'domcontentloaded' });
    await page.locator('button:has-text("Abrir Caixa")').first().click();
    await page.locator('button:has-text("Confirmar Abertura")').click();
    await page.locator('text=Movimentações da Sessão Atual').waitFor({ state: 'visible' });
    assert.equal(apiState.cashOpen, true);
    await page.locator('button:has-text("Fechar Caixa")').first().click();
    await page.fill('input[placeholder="Ex: 128,00"], input[placeholder*="0,00"]', '128,00').catch(() => {});
    await page.locator('button:has-text("Confirmar Fechamento")').click();
    await page.locator('button:has-text("Abrir Caixa")').first().waitFor({ state: 'visible' });
    assert.equal(apiState.cashClosed, true);

    // 6. Functional KDS mobile stage filter & status transition at 390px
    await page.goto(`${origin}/kds`, { waitUntil: 'domcontentloaded' });
    await page.locator('button:has-text("Na Fila (Aceitos) (1)")').click();
    await page.locator('[data-testid="kds-order-101"]').waitFor({ state: 'visible' });
    await page.locator('button:has-text("Iniciar Preparo")').click();
    assert.equal(apiState.kdsStatus, 'preparing');

    // 7. Functional Team invite & Support ticket modals at 390px
    await page.goto(`${origin}/settings/team`, { waitUntil: 'domcontentloaded' });
    await page.locator('button:has-text("Convidar")').first().click();
    await page.fill('#invite-email', 'caixa@pedehub.test');
    await page.locator('button:has-text("Enviar convite")').click();
    assert.equal(apiState.inviteSent, true);

    await page.goto(`${origin}/support`, { waitUntil: 'domcontentloaded' });
    await page.locator('button:has-text("Abrir Chamado")').click();
    await page.fill('#sup-subj', 'Teste mobile');
    await page.fill('#sup-desc', 'Descrição detalhada do chamado pelo celular.');
    await page.locator('button:has-text("Enviar Chamado")').click();
    assert.equal(apiState.ticketCreated, true);

    assert.equal(pageErrors.length, 0, `Erros de página detectados: ${pageErrors.join(' | ')}`);
    console.log('MVP21C_RESPONSIVE_E2E_PASS widths=320,360,390,412,768,1280 routes=15 functional=onboarding,pos,cash,kds,team,support,delivery_areas themes=light,dark');
  } finally {
    if (browser) await browser.close();
    if (server) server.kill();
    if (authServer) authServer.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

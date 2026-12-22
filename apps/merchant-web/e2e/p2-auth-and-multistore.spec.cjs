const { test, expect } = require('@playwright/test');
const crypto = require('node:crypto');
const fs = require('node:fs');

const api = 'http://127.0.0.1:3001/api';
const authProxy = 'http://127.0.0.1:55443/auth/v1';
const authDirect = process.env.GEO_GOTRUE_DIRECT_URL || 'http://127.0.0.1:55441';
const restCommercial = `http://127.0.0.1:${process.env.GEO_REST_PORT || '55444'}`;
const mailpitUrl = process.env.P2_MAILPIT_URL || 'http://127.0.0.1:55445';
const localOnly = (route) =>
  ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname)
    ? route.continue()
    : route.abort('blockedbyclient');
const unique = (prefix) => `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
const authHeaders = (token, tenant, store) => ({
  authorization: `Bearer ${token}`,
  'x-tenant-id': tenant,
  'x-store-id': store,
});

async function passwordLogin(request, email, password) {
  const res = await request.post(`${authProxy}/token?grant_type=password`, {
    headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY },
    data: { email, password },
  });
  expect(res.status()).toBe(200);
  return (await res.json()).access_token;
}

async function waitForMailpitMessage(request, recipientEmail, excludeIds = new Set()) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const res = await request.get(`${mailpitUrl}/api/v1/messages`);
    if (res.ok()) {
      const data = await res.json();
      const match = (data.messages || []).find(
        (m) =>
          !excludeIds.has(m.ID) &&
          Array.isArray(m.To) &&
          m.To.some((to) => String(to.Address || '').toLowerCase() === recipientEmail.toLowerCase()),
      );
      if (match) {
        const detail = await request.get(`${mailpitUrl}/api/v1/message/${match.ID}`);
        expect(detail.status()).toBe(200);
        return { id: match.ID, message: await detail.json() };
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Email not received in Mailpit for ${recipientEmail}`);
}

function extractVerifyUrl(message) {
  const html = String(message.HTML || '');
  const text = String(message.Text || '');
  const htmlMatch = html.match(/href="([^"]*\/verify\?[^"]*)"/i);
  const raw = htmlMatch ? htmlMatch[1] : (text.match(/https?:\/\/[^\s]*\/verify\?[^\s)]+/i) || [])[0];
  if (!raw) throw new Error('Verification URL not found in email body');
  return raw.replaceAll('&amp;', '&');
}

async function createCommercialCatalogAndOrder(request, token, tenantId, tenantSlug, storeId, storeSlug, zoneName, customerName) {
  const headers = authHeaders(token, tenantId, storeId);
  const s = await request.put(`${api}/orders/settings`, {
    headers,
    data: { deliveryEnabled: true, pickupEnabled: true, cashEnabled: true, cardEnabled: true, pixEnabled: true },
  });
  expect(s.status()).toBe(200);
  await request.post(`${api}/orders/delivery-zones`, {
    headers,
    data: { name: zoneName, feeCents: 500, position: 0 },
  });
  const cat = await (
    await request.post(`${api}/catalog/categories`, {
      headers,
      data: { name: `Cat ${storeSlug}`, slug: unique('cat'), position: 0, active: true },
    })
  ).json();
  const prod = await (
    await request.post(`${api}/catalog/products`, {
      headers,
      data: { name: `Item ${storeSlug}`, category_id: cat.id, description: 'Produto P2', status: 'draft', position: 0 },
    })
  ).json();
  const variant = await (
    await request.post(`${api}/catalog/products/${prod.id}/variants`, {
      headers,
      data: { name: 'Padrão', sku: null, price_cents: 2000, active: true, position: 0 },
    })
  ).json();
  const pub = await request.post(`${api}/catalog/products/${prod.id}/publish`, { headers, data: {} });
  expect(pub.status()).toBe(201);

  const placeOrder = async (name) => {
    const orderRes = await request.post(`${api}/public/menu/${tenantSlug}/${storeSlug}/orders`, {
      data: {
        idempotencyKey: crypto.randomUUID(),
        expectedSubtotalCents: 2000,
        customer: { name, phone: '11999990000' },
        fulfillmentType: 'pickup',
        paymentMethod: 'pix',
        items: [{ productId: prod.id, variantId: variant.id, quantity: 1, selections: [] }],
      },
    });
    expect(orderRes.status()).toBe(201);
    return orderRes.json();
  };

  const firstOrder = await placeOrder(customerName);
  return { firstOrder, placeOrder };
}

test('P2 Auth Local: signup, SMTP confirmation via Mailpit, PKCE callback, idempotent onboarding, logout and password recovery', async ({
  page,
  request,
  browser,
}) => {
  await page.route('**/*', localOnly);
  const email = `${unique('p2-user')}@example.invalid`;
  const initialPassword = 'P2Password!123';
  const nextPassword = 'P2NewPassword!456';

  // 1. Signup via UI with unconfirmed email enforcement
  await page.goto('http://localhost:3000/signup');
  await expect(page.locator('form[data-hydrated="true"]')).toBeVisible();
  await page.getByLabel(/Seu Nome Completo/).fill('Operadora Teste P2');
  await page.getByLabel(/E-mail Profissional/).fill(email);
  await page.getByLabel(/Senha de Acesso/).fill(initialPassword);
  await page.getByRole('button', { name: 'Cadastrar e Continuar' }).click();

  await expect(page.getByRole('status')).toContainText('Conta criada');

  // Login before confirming email must be rejected
  const unconfirmedLogin = await request.post(`${authProxy}/token?grant_type=password`, {
    headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY },
    data: { email, password: initialPassword },
  });
  expect(unconfirmedLogin.status()).toBe(400);

  // 2. Receive real SMTP confirmation email in Mailpit
  const confirmMail = await waitForMailpitMessage(request, email);
  const confirmUrl = extractVerifyUrl(confirmMail.message);

  // 3 & 4. Visit confirmation link -> GoTrue /verify -> /auth/callback PKCE exchange -> /onboarding
  await page.goto(confirmUrl);
  await expect(page).toHaveURL(/\/onboarding/);

  // Tampered callback codes are rejected cleanly in an isolated context
  const invalidContext = await browser.newContext();
  const invalidPage = await invalidContext.newPage();
  await invalidPage.route('**/*', localOnly);
  try {
    await invalidPage.goto('http://localhost:3000/auth/callback?code=tampered-invalid-code');
    await expect(invalidPage).toHaveURL(/\/login\?auth_error=link/);
    await expect(invalidPage.getByText(/O link é inválido ou expirou/)).toBeVisible();

    await invalidPage.goto('http://localhost:3000/auth/callback?next=/reset-password&code=tampered-invalid-code');
    await expect(invalidPage).toHaveURL(/\/reset-password\?auth_error=link/);
    await expect(invalidPage.locator('p[role="alert"]')).toContainText('inválido ou expirou');
  } finally {
    await invalidContext.close();
  }

  // 5. Complete onboarding via UI + verify backend idempotency (no duplicate tenant)
  const tenantSlug = unique('tenant-mail');
  const storeSlug = unique('store-mail');
  await expect(page.locator('form[data-hydrated="true"]')).toBeVisible();
  await page.locator("#tenantName").fill('Restaurante Mail P2');
  await page.locator("#tenantSlug").fill(tenantSlug);
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();

  await expect(page.locator('form[data-hydrated="true"]')).toBeVisible();
  await page.getByLabel(/Nome da Loja/).fill('Loja Mail P2');
  await page.getByLabel(/Telefone \/ WhatsApp/).fill('11988887777');
  await page.getByLabel(/Cidade/).fill('São Paulo');
  await page.getByLabel(/UF/).fill('SP');
  await page.locator('#cep').fill('01001000');
  await page.locator('#street').fill('Praça da Sé');
  await page.locator('#number').fill('10');
  await page.locator('#neighborhood').fill('Sé');
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await Promise.all([
    page.waitForResponse((res) => res.url().endsWith('/api/onboarding') && res.request().method() === 'POST' && res.status() === 201),
    page.getByRole('button', { name: 'Criar loja e acessar painel' }).click(),
  ]);
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 60000 });

  // Confirm idempotent replay does not duplicate memberships/tenants
  const tokenAfterOnboarding = await passwordLogin(request, email, initialPassword);
  const replay = await request.post(`${api}/onboarding`, {
    headers: { authorization: `Bearer ${tokenAfterOnboarding}` },
    data: {
      tenant: { name: 'Restaurante Mail P2', slug: tenantSlug },
      store: { name: 'Loja Mail P2', slug: storeSlug, phone: '11988887777', address: { city: 'São Paulo', state: 'SP' } },
    },
  });
  expect(replay.status()).toBe(201);
  const memberships = await (
    await request.get(`${api}/onboarding/user-tenants`, {
      headers: { authorization: `Bearer ${tokenAfterOnboarding}` },
    })
  ).json();
  expect(memberships).toHaveLength(1);

  // 6. Logout, confirm SSR middleware blocks protected routes, then login again
  await page.getByRole('button', { name: 'Menu do usuário' }).click();
  await page.getByRole('button', { name: 'Sair da conta' }).click();
  await expect(page).toHaveURL(/\/login/);

  await page.goto('http://localhost:3000/orders');
  await expect(page).toHaveURL(/\/login\?next=%2Forders/);

  await expect(page.locator('form[data-hydrated="true"]')).toBeVisible();
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel(/^Senha/).fill(initialPassword);
  await page.getByRole('button', { name: 'Entrar no Sistema' }).click();
  await expect(page).toHaveURL(/\/dashboard/);

  await page.getByRole('button', { name: 'Menu do usuário' }).click();
  await page.getByRole('button', { name: 'Sair da conta' }).click();
  await expect(page).toHaveURL(/\/login/);

  // 7 & 8. Request password reset and fetch recovery link from Mailpit
  await page.getByRole('link', { name: 'Esqueci minha senha' }).click();
  await expect(page).toHaveURL(/\/reset-password/);
  await expect(page.locator('form[data-hydrated="true"]')).toBeVisible();
  await page.getByLabel('E-mail').fill(email);
  await page.getByRole('button', { name: 'Enviar instruções' }).click();
  await expect(page.getByRole('status')).toContainText('instruções de recuperação');

  const recoveryMail = await waitForMailpitMessage(request, email, new Set([confirmMail.id]));
  const recoveryUrl = extractVerifyUrl(recoveryMail.message);

  // 9. Open recovery link -> PKCE callback -> /reset-password?recovery=1 -> set new password
  await page.goto(recoveryUrl);
  await expect(page).toHaveURL(/\/reset-password\?recovery=1/);
  await expect(page.getByRole('heading', { name: 'Definir nova senha' })).toBeVisible();
  await expect(page.locator('form[data-hydrated="true"]')).toBeVisible();
  await page.getByLabel('Nova senha').fill(nextPassword);
  await page.getByRole('button', { name: 'Atualizar senha' }).click();
  await expect(page.getByRole('status')).toContainText('Senha atualizada');

  // 10. Old password must fail; new password must succeed
  await page.getByRole('link', { name: 'Voltar ao login' }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.locator('form[data-hydrated="true"]')).toBeVisible();

  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel(/^Senha/).fill(initialPassword);
  await page.getByRole('button', { name: 'Entrar no Sistema' }).click();
  await expect(page.getByText(/Invalid login credentials|E-mail ou senha/)).toBeVisible();

  await page.getByLabel(/^Senha/).fill(nextPassword);
  await page.getByRole('button', { name: 'Entrar no Sistema' }).click();
  await expect(page).toHaveURL(/\/dashboard/);
});

test('P2 Regressão Multiloja e RBAC: isolamento, troca sem vazamento, abort de polling lento e permissões no /orders', async ({
  request,
  browser,
}) => {
  const [ownerUser, , secondOwnerUser] = JSON.parse(fs.readFileSync(process.env.MVP_P1_USERS_FILE, 'utf8'));
  const ownerToken = await passwordLogin(request, ownerUser.email, ownerUser.password);
  const ownerBToken = await passwordLogin(request, secondOwnerUser.email, secondOwnerUser.password);

  // Create Tenant A (Store A1 via onboarding, Store A2 via /stores) and Tenant B (Store B1)
  const tenantASlug = unique('p2-ta');
  const storeA1Slug = unique('p2-a1');
  const onboardA = await (
    await request.post(`${api}/onboarding`, {
      headers: { authorization: `Bearer ${ownerToken}` },
      data: {
        tenant: { name: 'Empresa Multi A', slug: tenantASlug },
        store: { name: 'Loja A1', slug: storeA1Slug, phone: '11999991111', address: { city: 'São Paulo', state: 'SP' } },
      },
    })
  ).json();

  const storeA2Slug = unique('p2-a2');
  const createA2Res = await request.post(`${api}/stores`, {
    headers: { authorization: `Bearer ${ownerToken}`, 'x-tenant-id': onboardA.tenant.id },
    data: {
      name: 'Loja A2',
      slug: storeA2Slug,
      phone: '11999992222',
      address: { city: 'Campinas', state: 'SP' },
    },
  });
  expect(createA2Res.status()).toBe(201);
  const storeA2 = await createA2Res.json();

  const tenantBSlug = unique('p2-tb');
  const storeB1Slug = unique('p2-b1');
  const onboardB = await (
    await request.post(`${api}/onboarding`, {
      headers: { authorization: `Bearer ${ownerBToken}` },
      data: {
        tenant: { name: 'Empresa Multi B', slug: tenantBSlug },
        store: { name: 'Loja B1', slug: storeB1Slug, phone: '11999993333', address: { city: 'Santos', state: 'SP' } },
      },
    })
  ).json();

  const ordersA1 = await createCommercialCatalogAndOrder(
    request,
    ownerToken,
    onboardA.tenant.id,
    tenantASlug,
    onboardA.store.id,
    storeA1Slug,
    'Centro A1',
    'ClienteA1',
  );
  const ordersA2 = await createCommercialCatalogAndOrder(
    request,
    ownerToken,
    onboardA.tenant.id,
    tenantASlug,
    storeA2.id,
    storeA2Slug,
    'Centro A2',
    'ClienteA2',
  );
  const ordersB1 = await createCommercialCatalogAndOrder(
    request,
    ownerBToken,
    onboardB.tenant.id,
    tenantBSlug,
    onboardB.store.id,
    storeB1Slug,
    'Centro B1',
    'ClienteB1',
  );

  // Create kitchen and driver users scoped strictly to Tenant A / Store A1
  const serviceJwt = process.env.GEO_SERVICE;
  const createScopedUser = async (prefix, roleId) => {
    const userEmail = `${unique(prefix)}@example.invalid`;
    const userPw = crypto.randomBytes(16).toString('hex');
    const uRes = await request.post(`${authDirect}/admin/users`, {
      headers: { authorization: `Bearer ${serviceJwt}` },
      data: { email: userEmail, password: userPw, email_confirm: true },
    });
    expect(uRes.status()).toBe(200);
    const created = await uRes.json();
    const userId = created.user?.id || created.id;

    const pRes = await request.post(`${restCommercial}/profiles`, {
      headers: { authorization: `Bearer ${serviceJwt}`, Prefer: 'return=minimal' },
      data: { id: userId, email: userEmail, full_name: prefix },
    });
    expect(pRes.status()).toBe(201);

    const tmRes = await request.post(`${restCommercial}/tenant_memberships`, {
      headers: { authorization: `Bearer ${serviceJwt}`, Prefer: 'return=minimal' },
      data: { tenant_id: onboardA.tenant.id, user_id: userId, role_id: roleId, status: 'active' },
    });
    expect(tmRes.status()).toBe(201);

    const smRes = await request.post(`${restCommercial}/store_memberships`, {
      headers: { authorization: `Bearer ${serviceJwt}`, Prefer: 'return=minimal' },
      data: { store_id: onboardA.store.id, user_id: userId, role_id: roleId, status: 'active' },
    });
    expect(smRes.status()).toBe(201);

    return { email: userEmail, password: userPw, token: await passwordLogin(request, userEmail, userPw) };
  };

  const kitchen = await createScopedUser('kitchen-a1', 'a0000000-0000-0000-0000-000000000007');
  const driver = await createScopedUser('driver-a1', 'a0000000-0000-0000-0000-000000000008');

  // Backend RBAC + Cross-Store + Cross-Tenant enforcement assertions
  expect((await request.get(`${api}/orders`, { headers: authHeaders(kitchen.token, onboardA.tenant.id, onboardA.store.id) })).status()).toBe(200);
  expect((await request.get(`${api}/orders`, { headers: authHeaders(kitchen.token, onboardA.tenant.id, storeA2.id) })).status()).toBe(403);
  expect((await request.get(`${api}/orders`, { headers: authHeaders(kitchen.token, onboardB.tenant.id, onboardB.store.id) })).status()).toBe(403);
  expect(
    (
      await request.patch(`${api}/orders/${ordersA1.firstOrder.id}/cancel`, {
        headers: authHeaders(kitchen.token, onboardA.tenant.id, onboardA.store.id),
        data: { expectedStatus: 'pending', nextStatus: 'canceled', reason: 'Tentativa cozinha' },
      })
    ).status(),
  ).toBe(403);

  expect((await request.get(`${api}/orders`, { headers: authHeaders(driver.token, onboardA.tenant.id, onboardA.store.id) })).status()).toBe(200);
  expect((await request.get(`${api}/orders`, { headers: authHeaders(driver.token, onboardA.tenant.id, storeA2.id) })).status()).toBe(403);
  expect(
    (
      await request.patch(`${api}/orders/${ordersA1.firstOrder.id}/status`, {
        headers: authHeaders(driver.token, onboardA.tenant.id, onboardA.store.id),
        data: { expectedStatus: 'pending', nextStatus: 'accepted' },
      })
    ).status(),
  ).toBe(403);
  expect((await request.get(`${api}/orders/${ordersA1.firstOrder.id}`, { headers: authHeaders(ownerBToken, onboardB.tenant.id, onboardB.store.id) })).status()).toBe(404);

  // 1) Owner UI: multi-store switching, delayed Store A1 response aborted/ignored, scoped alerts without duplicates
  const ownerContext = await browser.newContext();
  const ownerPage = await ownerContext.newPage();
  await ownerPage.route('**/*', localOnly);
  try {
    await ownerPage.goto('http://localhost:3000/login');
    await ownerPage.waitForFunction(() => document.querySelector('form[data-hydrated="true"]') !== null);
    await ownerPage.getByLabel('E-mail').fill(ownerUser.email);
    await ownerPage.getByLabel(/^Senha/).fill(ownerUser.password);
    await ownerPage.getByRole('button', { name: 'Entrar no Sistema' }).click();
    await expect(ownerPage).toHaveURL(/\/dashboard/);

    await ownerPage.goto('http://localhost:3000/orders');
    await ownerPage.locator('#shell-store').selectOption(onboardA.store.id);
    await expect(ownerPage.getByText('ClienteA1 · Retirada', { exact: true })).toBeVisible();
    await expect(ownerPage.getByText(`1× Item ${storeA1Slug}`, { exact: true })).toBeVisible();
    await expect(ownerPage.getByText('ClienteA2 · Retirada', { exact: true })).toHaveCount(0);
    await expect(ownerPage.getByText(`1× Item ${storeA2Slug}`, { exact: true })).toHaveCount(0);
    await expect(ownerPage.getByText('ClienteB1 · Retirada', { exact: true })).toHaveCount(0);
    await expect(ownerPage.getByText(`1× Item ${storeB1Slug}`, { exact: true })).toHaveCount(0);

    // Hold a slow polling response for Store A1 while switching to Store A2
    let releaseDelayedStoreA1;
    let delayedRequestCaptured = false;
    const delayedBarrier = new Promise((resolve) => {
      releaseDelayedStoreA1 = resolve;
    });
    await ownerPage.route('**/api/orders?*', async (route) => {
      const storeHeader = route.request().headers()['x-store-id'];
      if (storeHeader === onboardA.store.id && !delayedRequestCaptured) {
        delayedRequestCaptured = true;
        await delayedBarrier;
      }
      await route.continue();
    });

    await expect.poll(() => delayedRequestCaptured,{timeout:15000}).toBe(true);
    await ownerPage.locator('#shell-store').selectOption(storeA2.id);

    await expect(ownerPage.getByText('ClienteA2 · Retirada', { exact: true })).toBeVisible();
    await expect(ownerPage.getByText(`1× Item ${storeA2Slug}`, { exact: true })).toBeVisible();
    await expect(ownerPage.getByText('ClienteA1 · Retirada', { exact: true })).toHaveCount(0);
    await expect(ownerPage.getByText(`1× Item ${storeA1Slug}`, { exact: true })).toHaveCount(0);

    releaseDelayedStoreA1();
    await ownerPage.waitForTimeout(400);
    await ownerPage.unroute('**/api/orders?*');

    // Late Store A1 payload must never overwrite Store A2
    await expect(ownerPage.getByText('ClienteA2 · Retirada', { exact: true })).toBeVisible();
    await expect(ownerPage.getByText('ClienteA1 · Retirada', { exact: true })).toHaveCount(0);

    // Create new orders in BOTH Store A1 and Store A2; while viewing Store A2 only Store A2 alerts & highlights
    await ordersA1.placeOrder('NovoPedidoA1');
    await ordersA2.placeOrder('NovoPedidoA2');

    const newCol = ownerPage.getByRole('region', { name: 'Coluna Novos' });
    await expect(newCol.getByText('NovoPedidoA2 · Retirada', { exact: true })).toBeVisible({ timeout: 15000 });
    await expect(ownerPage.getByText('NovoPedidoA1 · Retirada', { exact: true })).toHaveCount(0);
    const alertBanner = ownerPage.getByRole('status').filter({ hasText: '1 novo(s) pedido(s) recebido(s)' });
    await expect(alertBanner).toBeVisible();

    // Dismiss alert banner and confirm next polling cycle does NOT re-trigger duplicate alert
    await ownerPage.getByRole('button', { name: 'Dispensar' }).click();
    await expect(alertBanner).toHaveCount(0);
    await ownerPage.waitForTimeout(6000);
    await expect(alertBanner).toHaveCount(0);
  } finally {
    await ownerContext.close();
  }

  // 2) Kitchen UI: only Store A1 visible in selector, can advance order, cannot cancel
  const kitchenContext = await browser.newContext();
  const kitchenPage = await kitchenContext.newPage();
  await kitchenPage.route('**/*', localOnly);
  try {
    await kitchenPage.goto('http://localhost:3000/login');
    await kitchenPage.waitForFunction(() => document.querySelector('form[data-hydrated="true"]') !== null);
    await kitchenPage.getByLabel('E-mail').fill(kitchen.email);
    await kitchenPage.getByLabel(/^Senha/).fill(kitchen.password);
    await kitchenPage.getByRole('button', { name: 'Entrar no Sistema' }).click();
    await expect(kitchenPage).toHaveURL(/\/dashboard/);

    await kitchenPage.goto('http://localhost:3000/orders');
    await expect(kitchenPage.getByText('ClienteA1 · Retirada', { exact: true })).toBeVisible();
    const kitchenStores = await kitchenPage.locator('#shell-store option').allTextContents();
    expect(kitchenStores.join(' | ')).toContain('Loja A1');
    expect(kitchenStores.join(' | ')).not.toContain('Loja A2');

    const cardA1 = kitchenPage
      .locator('div.space-y-3.p-4:visible')
      .filter({ hasText: 'ClienteA1 · Retirada' });
    await expect(cardA1.getByRole('button', { name: 'Aceitar' })).toBeVisible();
    await expect(cardA1.getByRole('button', { name: /Recusar|Cancelar/ })).toHaveCount(0);

    await cardA1.getByRole('button', { name: 'Aceitar' }).click();
    await expect(
      kitchenPage
        .getByRole('region', { name: 'Coluna Confirmados' })
        .getByText('ClienteA1 · Retirada', { exact: true }),
    ).toBeVisible();
  } finally {
    await kitchenContext.close();
  }

  // 3) Driver UI: only Store A1 visible, strictly read-only on /orders
  const driverContext = await browser.newContext();
  const driverPage = await driverContext.newPage();
  await driverPage.route('**/*', localOnly);
  try {
    await driverPage.goto('http://localhost:3000/login');
    await driverPage.waitForFunction(() => document.querySelector('form[data-hydrated="true"]') !== null);
    await driverPage.getByLabel('E-mail').fill(driver.email);
    await driverPage.getByLabel(/^Senha/).fill(driver.password);
    await driverPage.getByRole('button', { name: 'Entrar no Sistema' }).click();
    await expect(driverPage).toHaveURL(/\/dashboard/);

    await driverPage.goto('http://localhost:3000/orders');
    await expect(driverPage.getByText(/Modo somente leitura/)).toBeVisible();
    const driverCard = driverPage
      .locator('div.space-y-3.p-4:visible')
      .filter({ hasText: 'ClienteA1 · Retirada' });
    await expect(driverCard).toBeVisible();
    await expect(driverCard.getByRole('button', { name: /Iniciar preparo|Aceitar|Recusar|Cancelar/ })).toHaveCount(0);
  } finally {
    await driverContext.close();
  }
});

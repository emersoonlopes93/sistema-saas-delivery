const { test, expect: baseExpect } = require('@playwright/test');
const expect = baseExpect.configure({ timeout: 20000 });
const { createClient } = require('../../api/node_modules/@supabase/supabase-js');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

test('E2E: Central de Configurações - Empresa e Unidade (Fase 03C.3)', async ({ page }) => {
  test.setTimeout(300000);

  // 1. Read API environment configuration
  const settings = {};
  for (const line of fs.readFileSync(path.join(__dirname, '../../api/.env'), 'utf8').split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) settings[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^["']|["']$/g, '');
  }
  expect(new URL(settings.SUPABASE_URL).hostname).toBe('zuysaglsyixtxszmrlex.supabase.co');

  const admin = createClient(settings.SUPABASE_URL, settings.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const unique = crypto.randomBytes(6).toString('hex');
  const email = `test-settings-${unique}@delivery.internal`;
  const password = crypto.randomBytes(24).toString('base64url') + 'Aa1!';

  // Exact UUIDs to clean up
  let createdUserId = null;
  let createdTenantId = null;
  const createdStoreIds = [];

  const createdUser = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: 'Proprietário Teste' },
  });
  expect(createdUser.error).toBeNull();
  createdUserId = createdUser.data.user.id;

  const browserErrors = [];
  page.on('pageerror', (err) => browserErrors.push(`${new URL(page.url()).pathname}: ${err.message}`));

  try {
    // --------------------------------------------------------------------------
    // A. LOGIN & ONBOARDING
    // --------------------------------------------------------------------------
    await page.goto('http://localhost:3000/login');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(password);
    await page.getByRole('button', { name: 'Entrar no Sistema' }).click();

    await expect(page).toHaveURL(/\/onboarding/, { timeout: 30000 });
    const companyInitialName = `Pizzaria Don ${unique}`;
    await page.locator('#tenantName').fill(companyInitialName);
    await page.getByRole('button', { name: /Próximo/ }).click();

    await page.locator('#storeName').fill('Unidade Matriz');
    await page.locator('#storePhone').fill('11999998888');
    await page.locator('#storeCity').fill('São Paulo');
    await page.locator('#storeState').fill('SP');
    await page.getByRole('button', { name: 'Concluir e Acessar Painel' }).click();

    await expect(page).toHaveURL(/\/dashboard/, { timeout: 30000 });

    // Capture created tenant and store IDs from local storage or database
    createdTenantId = await page.evaluate(() => localStorage.getItem('saas_tenant_id'));
    const initialStoreId = await page.evaluate(() => localStorage.getItem('saas_store_id'));
    expect(createdTenantId).toBeTruthy();
    expect(initialStoreId).toBeTruthy();
    createdStoreIds.push(initialStoreId);

    // --------------------------------------------------------------------------
    // B. NAVEGAÇÃO PARA CENTRAL DE CONFIGURAÇÕES (/settings)
    // --------------------------------------------------------------------------
    const mobile = page.viewportSize().width < 768;
    if (mobile) await page.getByRole('button', { name: 'Abrir navegação' }).click();
    await page.getByRole('link', { name: 'Configurações', exact: true }).click();

    await expect(page).toHaveURL('http://localhost:3000/settings');
    await expect(page.getByRole('heading', { name: 'Configurações da loja' })).toBeVisible();

    // Verify all 3 scope cards are rendered
    await expect(page.getByRole('heading', { name: 'Dados da empresa' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Dados da unidade' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Atendimento e entrega' })).toBeVisible();

    // --------------------------------------------------------------------------
    // C. EDIÇÃO DA EMPRESA (/settings/company)
    // --------------------------------------------------------------------------
    await page.getByRole('link', { name: /Dados da empresa/ }).click();
    await expect(page).toHaveURL('http://localhost:3000/settings/company');
    await expect(page.getByRole('heading', { name: 'Dados da empresa' })).toBeVisible();

    // Verify initial values
    await expect(page.locator('#company-name')).toHaveValue(companyInitialName);
    await expect(page.locator('#company-slug')).toBeDisabled(); // Readonly slug

    // Modify name and document
    const updatedCompanyName = `Pizzaria Don ${unique} Corporativo`;
    await page.locator('#company-name').fill(updatedCompanyName);
    await page.locator('#company-doc').fill('12.345.678/0001-90');

    // Save changes
    await page.getByRole('button', { name: 'Salvar alterações' }).click();
    await expect(page.getByText('Dados da empresa atualizados com sucesso!')).toBeVisible({ timeout: 10000 });

    // Reload page and confirm persistence
    await page.reload();
    await expect(page.locator('#company-name')).toHaveValue(updatedCompanyName);
    await expect(page.locator('#company-doc')).toHaveValue('12.345.678/0001-90');

    // --------------------------------------------------------------------------
    // D. EDIÇÃO DA UNIDADE (/settings/store)
    // --------------------------------------------------------------------------
    await page.getByRole('link', { name: 'Voltar para configurações' }).click();
    await expect(page).toHaveURL('http://localhost:3000/settings');

    await page.getByRole('link', { name: /Dados da unidade/ }).click();
    await expect(page).toHaveURL('http://localhost:3000/settings/store');
    await expect(page.getByRole('heading', { name: 'Dados da unidade' })).toBeVisible();

    // Verify initial store values
    await expect(page.locator('#store-name')).toHaveValue('Unidade Matriz');
    await expect(page.locator('#store-slug')).toBeDisabled(); // Readonly slug

    // Update store details and structured address
    const updatedStoreName = `Unidade Matriz Jardins ${unique}`;
    await page.locator('#store-name').fill(updatedStoreName);
    await page.locator('#store-phone').fill('(11) 98765-4321');
    await page.locator('#store-doc').fill('12.345.678/0002-71');

    await page.locator('#addr-cep').fill('01414-001');
    await page.locator('#addr-street').fill('Rua Haddock Lobo');
    await page.locator('#addr-number').fill('1307');
    await page.locator('#addr-complement').fill('Térreo');
    await page.locator('#addr-neighborhood').fill('Cerqueira César');
    await page.locator('#addr-city').fill('São Paulo');
    await page.locator('#addr-state').selectOption('SP');

    // Save store changes
    await page.getByRole('button', { name: 'Salvar alterações' }).click();
    await expect(page.getByText('Dados da unidade atualizados com sucesso!')).toBeVisible({ timeout: 10000 });

    // Reload page and confirm persistence
    await page.reload();
    await expect(page.locator('#store-name')).toHaveValue(updatedStoreName);
    await expect(page.locator('#store-phone')).toHaveValue('(11) 98765-4321');
    await expect(page.locator('#addr-street')).toHaveValue('Rua Haddock Lobo');
    await expect(page.locator('#addr-number')).toHaveValue('1307');
    await expect(page.locator('#addr-neighborhood')).toHaveValue('Cerqueira César');

    // --------------------------------------------------------------------------
    // E. ATENDIMENTO E ENTREGA (/settings/orders)
    // --------------------------------------------------------------------------
    await page.getByRole('link', { name: 'Voltar para configurações' }).click();
    await expect(page).toHaveURL('http://localhost:3000/settings');

    await page.getByRole('link', { name: /Atendimento e entrega/ }).click();
    await expect(page).toHaveURL('http://localhost:3000/settings/orders');
    await expect(page.getByRole('heading', { name: 'Atendimento e entrega' })).toBeVisible();

    expect(browserErrors).toEqual([]);
  } finally {
    if (browserErrors.length > 0) {
      console.log('BROWSER ERRORS CAUGHT:', browserErrors);
    }
    // --------------------------------------------------------------------------
    // RIGOROUS TEARDOWN: REMOVE ONLY FIXTURES CREATED IN THIS RUN
    // --------------------------------------------------------------------------
    if (createdTenantId) {
      // 1. Audit logs
      await admin.from('audit_logs').delete().eq('tenant_id', createdTenantId);

      // 2. Store order settings & store memberships & stores
      if (createdStoreIds.length > 0) {
        await admin.from('store_order_settings').delete().in('store_id', createdStoreIds);
        await admin.from('store_memberships').delete().in('store_id', createdStoreIds);
        await admin.from('stores').delete().in('id', createdStoreIds);
      }

      // 3. Tenant memberships
      await admin.from('tenant_memberships').delete().eq('tenant_id', createdTenantId);

      // 4. Subscriptions
      await admin.from('subscriptions').delete().eq('tenant_id', createdTenantId);

      // 5. Tenant
      await admin.from('tenants').delete().eq('id', createdTenantId);

      // 6. Profiles & Auth user
      if (createdUserId) {
        await admin.from('profiles').delete().eq('id', createdUserId);
        const { error: delUserErr } = await admin.auth.admin.deleteUser(createdUserId);
        expect(delUserErr).toBeNull();
      }

      // Confirm zero residuals
      const { count: remStores, error: cSErr } = await admin
        .from('stores')
        .select('*', { count: 'exact', head: true })
        .in('id', createdStoreIds);
      expect(cSErr).toBeNull();
      expect(remStores).toBe(0);

      const { count: remTenants, error: cTErr } = await admin
        .from('tenants')
        .select('*', { count: 'exact', head: true })
        .eq('id', createdTenantId);
      expect(cTErr).toBeNull();
      expect(remTenants).toBe(0);
    }
  }
});

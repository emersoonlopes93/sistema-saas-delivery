const { test, expect: baseExpect } = require('@playwright/test');
const expect = baseExpect.configure({ timeout: 20000 });
const { createClient } = require('../../api/node_modules/@supabase/supabase-js');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const VALID_COMPANY_CNPJ = '11.222.333/0001-81';
const VALID_COMPANY_CNPJ_DIGITS = '11222333000181';
const VALID_STORE_CNPJ = '12.345.678/0001-95';
const VALID_STORE_CNPJ_DIGITS = '12345678000195';

test('E2E: Central de Configurações - Empresa, Unidade, Concorrência de Troca de Loja e Isolamento (Fase 03C.3)', async ({ page }, testInfo) => {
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
    await page.getByRole('button', { name: 'Continuar', exact: true }).click();

    await page.locator('#storeName').fill('Unidade Matriz');
    await page.locator('#storePhone').fill('11999998888');
    await page.locator('#storeCity').fill('São Paulo');
    await page.locator('#storeState').fill('SP');
    await page.locator('#cep').fill('01001000');
    await page.locator('#street').fill('Praça da Sé');
    await page.locator('#number').fill('10');
    await page.locator('#neighborhood').fill('Sé');
    await page.getByRole('button', { name: 'Continuar', exact: true }).click();
    await page.getByRole('button', { name: 'Criar loja e acessar painel' }).click();

    await expect(page).toHaveURL(/\/dashboard/, { timeout: 30000 });

    // Capture created tenant and store IDs from local storage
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

    // Modify name and document with valid CNPJ
    const updatedCompanyName = `Pizzaria Don ${unique} Corporativo`;
    await page.locator('#company-name').fill(updatedCompanyName);
    await page.locator('#company-doc').fill(VALID_COMPANY_CNPJ);

    // Save changes
    await page.getByRole('button', { name: 'Salvar alterações' }).click();
    await expect(page.getByText('Dados da empresa atualizados com sucesso!')).toBeVisible({ timeout: 10000 });

    // Reload page and confirm persistence (normalized digits in DB)
    await page.reload();
    await expect(page.locator('#company-name')).toHaveValue(updatedCompanyName);
    await expect(page.locator('#company-doc')).toHaveValue(VALID_COMPANY_CNPJ_DIGITS);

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
    await page.locator('#store-doc').fill(VALID_STORE_CNPJ);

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
    await expect(page.locator('#store-phone')).toHaveValue('11987654321');
    await expect(page.locator('#store-doc')).toHaveValue(VALID_STORE_CNPJ_DIGITS);
    await expect(page.locator('#addr-street')).toHaveValue('Rua Haddock Lobo');
    await expect(page.locator('#addr-number')).toHaveValue('1307');
    await expect(page.locator('#addr-neighborhood')).toHaveValue('Cerqueira César');

    // --------------------------------------------------------------------------
    // E. RESILIÊNCIA A TROCA RÁPIDA DE LOJA, RESPOSTAS FORA DE ORDEM E TRANSIÇÃO DE TELEFONE LEGADO
    // --------------------------------------------------------------------------
    // Create a second store for the same tenant (with legacy 8-digit phone and null address)
    const secondStoreId = crypto.randomUUID();
    createdStoreIds.push(secondStoreId);
    const secondStoreName = `Filial Campinas ${unique}`;
    const { error: s2Err } = await admin.from('stores').insert({
      id: secondStoreId,
      tenant_id: createdTenantId,
      name: secondStoreName,
      slug: `filial-campinas-${unique}`,
      phone: '33334444', // Legacy 8-digit phone without DDD
      document: null,
      address: null,
      status: 'active',
    });
    expect(s2Err).toBeNull();

    // Reload page so the shell fetches the updated store list in #shell-store (1 disabled placeholder + 2 active stores = 3 options)
    await page.reload();
    await expect(page.locator('#shell-store option')).toHaveCount(3);

    // Intercept Store A GET request to delay it by 1200ms while Store B responds immediately (out-of-order simulation)
    let delayedStoreACount = 0;
    const storeARoutePattern = `**/api/stores/${initialStoreId}`;
    await page.route(storeARoutePattern, async (route) => {
      if (route.request().method() === 'GET') {
        delayedStoreACount += 1;
        await new Promise((r) => setTimeout(r, 1200));
      }
      await route.continue();
    });

    // Rapid switch: Store B -> Store A (slow in-flight) -> Store B (fast)
    await page.locator('#shell-store').selectOption(secondStoreId);
    await page.locator('#shell-store').selectOption(initialStoreId);
    await page.locator('#shell-store').selectOption(secondStoreId);

    // Wait past the 1200ms delay of Store A to prove Store A's late response is ignored
    await page.waitForTimeout(1600);
    expect(delayedStoreACount).toBeGreaterThanOrEqual(1);

    // Form MUST show Store B (secondStoreName), legacy phone '33334444' and empty city/state (never invented 'São Paulo' / 'SP')
    await expect(page.locator('#store-name')).toHaveValue(secondStoreName);
    await expect(page.locator('#store-phone')).toHaveValue('33334444');
    await expect(page.locator('#addr-city')).toHaveValue('');
    await expect(page.locator('#addr-state')).toHaveValue('');

    await page.unroute(storeARoutePattern);

    // E.1: Store with legacy 8-digit phone updating ONLY the name -> succeeds and preserves legacy phone
    const renamedSecondStore = `Filial Campinas Centro ${unique}`;
    await page.locator('#store-name').fill(renamedSecondStore);
    await page.getByRole('button', { name: 'Salvar alterações' }).click();
    await expect(page.getByText('Dados da unidade atualizados com sucesso!')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#store-phone')).toHaveValue('33334444');

    // E.2: Explicit alteration of phone to an invalid value (9 digits without DDD) -> rejected
    await page.locator('#store-phone').fill('999998888');
    await page.getByRole('button', { name: 'Salvar alterações' }).click();
    await expect(page.getByText('Informe um telefone de contato válido com DDD.')).toBeVisible();
    // Restore untouched legacy phone
    await page.locator('#store-phone').fill('33334444');

    // E.3: Updating address without modifying other commercial data (name, legacy phone, document preserved)
    await page.locator('#addr-street').fill('Av. Francisco Glicério');
    await page.locator('#addr-number').fill('500');
    await page.locator('#addr-city').fill('Campinas');
    await page.locator('#addr-state').selectOption('SP');
    await page.getByRole('button', { name: 'Salvar alterações' }).click();
    await expect(page.getByText('Dados da unidade atualizados com sucesso!')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#store-name')).toHaveValue(renamedSecondStore);
    await expect(page.locator('#store-phone')).toHaveValue('33334444');
    await expect(page.locator('#addr-city')).toHaveValue('Campinas');
    await expect(page.locator('#addr-state')).toHaveValue('SP');

    // --------------------------------------------------------------------------
    // F. ATENDIMENTO E ENTREGA (/settings/orders)
    // --------------------------------------------------------------------------
    await page.getByRole('link', { name: 'Voltar para configurações' }).click();
    await expect(page).toHaveURL('http://localhost:3000/settings');

    await page.getByRole('link', { name: /Atendimento e entrega/ }).click();
    await expect(page).toHaveURL('http://localhost:3000/settings/orders');
    await expect(page.getByRole('heading', { name: 'Atendimento e entrega' })).toBeVisible();

    await require('./delivery-areas-journey.cjs')(page, { firstStoreId: initialStoreId, secondStoreId }, testInfo);

    expect(browserErrors).toEqual([]);
  } finally {
    if (browserErrors.length > 0) {
      console.log('BROWSER ERRORS CAUGHT:', browserErrors);
    }

    // --------------------------------------------------------------------------
    // RIGOROUS TEARDOWN: EXACT UUIDS ONLY, UNCONDITIONAL USER CLEANUP & ERROR CHECKS
    // --------------------------------------------------------------------------
    // If onboarding partially succeeded before localStorage was read, discover tenant_id by exact user_id
    if (!createdTenantId && createdUserId) {
      const { data: mems, error: mLookupErr } = await admin
        .from('tenant_memberships')
        .select('tenant_id')
        .eq('user_id', createdUserId);
      expect(mLookupErr).toBeNull();
      if (mems && mems.length > 0) {
        createdTenantId = mems[0].tenant_id;
      }
    }

    if (createdTenantId) {
      // Ensure all stores belonging to this exact tenant UUID are tracked
      const { data: dbStores, error: sLookupErr } = await admin
        .from('stores')
        .select('id')
        .eq('tenant_id', createdTenantId);
      expect(sLookupErr).toBeNull();
      for (const s of dbStores || []) {
        if (!createdStoreIds.includes(s.id)) {
          createdStoreIds.push(s.id);
        }
      }

      // 1. Audit logs
      const { error: aDelErr } = await admin.from('audit_logs').delete().eq('tenant_id', createdTenantId);
      expect(aDelErr).toBeNull();

      // 2. Store order settings & store memberships & stores
      if (createdStoreIds.length > 0) {
        const { error: sosDelErr } = await admin
          .from('store_order_settings')
          .delete()
          .in('store_id', createdStoreIds);
        expect(sosDelErr).toBeNull();

        const { error: smDelErr } = await admin
          .from('store_memberships')
          .delete()
          .in('store_id', createdStoreIds);
        expect(smDelErr).toBeNull();

        const { error: sDelErr } = await admin.from('stores').delete().in('id', createdStoreIds);
        expect(sDelErr).toBeNull();
      }

      // 3. Tenant memberships
      const { error: tmDelErr } = await admin
        .from('tenant_memberships')
        .delete()
        .eq('tenant_id', createdTenantId);
      expect(tmDelErr).toBeNull();

      // 4. Subscriptions
      const { error: subDelErr } = await admin
        .from('subscriptions')
        .delete()
        .eq('tenant_id', createdTenantId);
      expect(subDelErr).toBeNull();

      // 5. Tenant
      const { error: tDelErr } = await admin.from('tenants').delete().eq('id', createdTenantId);
      expect(tDelErr).toBeNull();
    }

    // 6. Profiles & Auth user — ALWAYS executed even if onboarding failed before tenant creation
    if (createdUserId) {
      const { error: profDelErr } = await admin.from('profiles').delete().eq('id', createdUserId);
      expect(profDelErr).toBeNull();

      const { error: delUserErr } = await admin.auth.admin.deleteUser(createdUserId);
      expect(delUserErr).toBeNull();
    }

    // 7. Confirm zero residuals for stores, tenant, profile and auth user
    if (createdStoreIds.length > 0) {
      const { count: remStores, error: cSErr } = await admin
        .from('stores')
        .select('*', { count: 'exact', head: true })
        .in('id', createdStoreIds);
      expect(cSErr).toBeNull();
      expect(remStores).toBe(0);
    }

    if (createdTenantId) {
      const { count: remTenants, error: cTErr } = await admin
        .from('tenants')
        .select('*', { count: 'exact', head: true })
        .eq('id', createdTenantId);
      expect(cTErr).toBeNull();
      expect(remTenants).toBe(0);
    }

    if (createdUserId) {
      const { count: remProfiles, error: cPErr } = await admin
        .from('profiles')
        .select('*', { count: 'exact', head: true })
        .eq('id', createdUserId);
      expect(cPErr).toBeNull();
      expect(remProfiles).toBe(0);
    }
  }
});

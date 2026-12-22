const { test, expect: baseExpect } = require('@playwright/test');
const expect = baseExpect.configure({ timeout: 20000 });
const { createClient } = require('../../api/node_modules/@supabase/supabase-js');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('Editor Integrado de Produtos - Jornada unificada, criacao contextual, preview e publicacao atomica', async ({ page }) => {
  test.setTimeout(300000);

  // Read backend settings for direct Supabase admin client
  const settings = {};
  for (const line of fs.readFileSync(path.join(__dirname, '../../api/.env'), 'utf8').split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) settings[line.slice(0, i).trim()] = line.slice(i + 1).trim().replace(/^["']|["']$/g, '');
  }

  // Ensure connection is strictly to Supabase DEV and fallback flag is completely disabled
  expect(settings.SUPABASE_URL).toContain('zuysaglsyixtxszmrlex.supabase.co');
  expect(process.env.ALLOW_NON_TRANSACTIONAL_CATALOG_PUBLISH).not.toBe('true');

  const unique = crypto.randomBytes(6).toString('hex');
  const email = `test-03c2-editor-${unique}@example.invalid`;
  const password = crypto.randomBytes(24).toString('base64url') + 'Aa1!';

  // Create disposable valid 1x1 PNG image for upload testing
  const tempImagePath = path.join(os.tmpdir(), `test-product-${unique}.png`);
  const validPngBuffer = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
    'hex'
  );
  fs.writeFileSync(tempImagePath, validPngBuffer);

  const admin = createClient(settings.SUPABASE_URL, settings.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const createdUser = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: 'Gestor de Cardápio' },
  });
  expect(createdUser.error).toBeNull();

  const evidenceDir = 'C:\\Projetos\\Evidencias-03C2';
  if (!fs.existsSync(evidenceDir)) fs.mkdirSync(evidenceDir, { recursive: true });

  try {
    // 1. Login and Onboarding
    await page.goto('http://localhost:3000/login');
    await page.locator('#email').fill(email);
    await page.locator('#password').fill(password);
    await page.getByRole('button', { name: 'Entrar no Sistema' }).click();

    await expect(page).toHaveURL(/\/onboarding/, { timeout: 30000 });
    await page.locator('#tenantName').fill(`Hamburgueria Premium ${unique}`);
    await page.getByRole('button', { name: 'Continuar', exact: true }).click();

    await page.locator('#storeName').fill('Loja Centro');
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
    await expect(page.getByRole('heading', { name: 'Loja Centro' })).toBeVisible();

    // 2. Navigate to Products
    await page.getByRole('link', { name: 'Produtos', exact: true }).click();
    await expect(page).toHaveURL('http://localhost:3000/catalog/products');

    // 3. Click "Novo produto" -> should navigate to unified editor /catalog/products/new
    await page.getByRole('button', { name: 'Novo produto' }).click();
    await expect(page).toHaveURL('http://localhost:3000/catalog/products/new');
    await expect(page.getByRole('heading', { name: /Novo Produto/ })).toBeVisible();

    // SECTION 1: Informações Básicas
    await page.locator('#product-name').fill('Smash Burger Artesanal');
    await page.locator('#product-description').fill('Pão brioche artesanal selado, blend bovino 160g com crosta smash, cheddar inglês e molho secreto.');
    await page.locator('#product-code').fill('SMB-160');

    // In-context category creation: click "Nova categoria"
    await page.getByRole('button', { name: 'Nova categoria' }).click();
    await expect(page.getByRole('heading', { name: 'Nova Categoria' })).toBeVisible();
    await page.locator('#category-modal-name').fill('Burgers Especiais');
    await page.locator('#category-modal-desc').fill('Lanches preparados na chapa alta');
    await page.getByRole('dialog').getByRole('button', { name: 'Salvar' }).click();

    // Modal closes and category is selected
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const selectedCategoryText = await page.locator('#product-category option:checked').textContent();
    expect(selectedCategoryText).toContain('Burgers Especiais');

    // Persist draft to enable server-side image upload binding
    const draftSavePromise = page.waitForResponse(
      res => res.url().includes('/catalog/products') && res.request().method() === 'POST'
    );
    await page.getByRole('button', { name: 'Salvar rascunho' }).first().click();
    const draftSaveRes = await draftSavePromise;
    expect([200, 201]).toContain(draftSaveRes.status());
    const draftSaveData = await draftSaveRes.json();
    const createdDraftProductId = draftSaveData.id;
    expect(createdDraftProductId).toBeTruthy();
    await expect(page.getByText('Sincronizado')).toBeVisible();

    // Upload real disposable image via UI file input
    const imageUploadPromise = page.waitForResponse(
      res => res.url().includes(`/catalog/products/${createdDraftProductId}/image`) && res.request().method() === 'POST'
    );
    const imageSignedPromise = page.waitForResponse(
      res => res.url().includes(`/catalog/products/${createdDraftProductId}/image`) && res.request().method() === 'GET'
    );
    await page.locator('input[type="file"]').setInputFiles(tempImagePath);

    const imageUploadRes = await imageUploadPromise;
    expect([200, 201]).toContain(imageUploadRes.status());
    const imageUploadData = await imageUploadRes.json();
    expect(imageUploadData.uploaded).toBe(true);

    const imageSignedRes = await imageSignedPromise;
    expect(imageSignedRes.status()).toBe(200);
    const imageSignedData = await imageSignedRes.json();
    expect(imageSignedData.url).toBeTruthy();
    expect(imageSignedData.url).toContain('zuysaglsyixtxszmrlex.supabase.co');

    // Verify UI updates and authorized image display
    await expect(page.getByText('Foto cadastrada')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Substituir foto' })).toBeVisible();
    const uploadedImg = page.locator('img[alt="Foto do produto"]');
    await expect(uploadedImg).toBeVisible();
    expect(await uploadedImg.getAttribute('src')).toBe(imageSignedData.url);
    await expect.poll(async () => uploadedImg.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);

    // Move to Section 2: Tamanhos e Preços
    await page.getByRole('button', { name: 'Próxima etapa' }).click();
    await expect(page.getByRole('heading', { name: 'Tamanhos e Preços' })).toBeVisible();

    // Add first size: Individual
    await page.getByRole('button', { name: 'Criar primeiro tamanho' }).click();
    await expect(page.getByRole('heading', { name: 'Adicionar Tamanho / Variação' })).toBeVisible();
    await page.locator('#variant-name').fill('Individual (160g)');
    await page.locator('#variant-price').fill('32,90');
    await page.locator('#variant-sku').fill('SMB-IND');
    await page.getByRole('dialog').getByRole('button', { name: 'Salvar' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // Add second size: Duplo
    await page.getByRole('button', { name: 'Adicionar tamanho' }).click();
    await expect(page.getByRole('heading', { name: 'Adicionar Tamanho / Variação' })).toBeVisible();
    await page.locator('#variant-name').fill('Duplo (320g)');
    await page.locator('#variant-price').fill('44,90');
    await page.locator('#variant-sku').fill('SMB-DUP');
    await page.getByRole('dialog').getByRole('button', { name: 'Salvar' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // Verify variants table
    await expect(page.getByRole('cell', { name: 'Individual (160g)', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Duplo (320g)', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'R$ 32,90', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'R$ 44,90', exact: true })).toBeVisible();

    // Commercial preview should show "A partir de R$ 32,90"
    await expect(page.getByText('A partir de')).toBeVisible();
    await expect(page.getByText('R$ 32,90').first()).toBeVisible();

    // Move to Section 3: Complementos
    await page.getByRole('button', { name: 'Próxima etapa' }).click();
    await expect(page.getByRole('heading', { name: 'Complementos e Opcionais' })).toBeVisible();

    // Create in-context modifier group: "Molhos Especiais"
    await page.getByRole('button', { name: 'Criar grupo de adicionais' }).click();
    await expect(page.getByRole('heading', { name: 'Novo Grupo de Complementos' })).toBeVisible();
    await page.locator('#group-name').fill('Molhos da Casa');
    await page.locator('#group-min').fill('0');
    await page.locator('#group-max').fill('2');
    await page.locator('#group-free').fill('1');

    // Fill first option
    await page.locator('input[placeholder*="Nome da opção"]').first().fill('Maionese Verde');
    await page.locator('input[placeholder="R$ 0,00"]').first().fill('3,50');

    // Add second option
    await page.getByRole('button', { name: 'Opção' }).click();
    await page.locator('input[placeholder*="Nome da opção"]').nth(1).fill('Barbecue Defumado');
    await page.locator('input[placeholder="R$ 0,00"]').nth(1).fill('4,00');

    await page.getByRole('dialog').getByRole('button', { name: 'Salvar' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByText('Molhos da Casa')).toBeVisible();

    // Move to Section 4: Disponibilidade
    await page.getByRole('button', { name: 'Próxima etapa' }).click();
    await expect(page.getByRole('heading', { name: 'Disponibilidade por Loja' })).toBeVisible();
    await expect(page.locator('p').filter({ hasText: /^Loja Centro$/ })).toBeVisible();

    // Override price for Duplo in this store to 42,00
    const overrideInput = page.locator('input[id^="override-"]').nth(1);
    await overrideInput.fill('42,00');
    await overrideInput.blur();
    await page.waitForTimeout(500);

    // Move to Section 5: Revisão e Publicação
    await page.getByRole('button', { name: 'Próxima etapa' }).click();
    await expect(page.getByRole('heading', { name: 'Revisão e Publicação' })).toBeVisible();

    // Verify readiness checklist
    await expect(page.getByText('Produto pronto para publicação!')).toBeVisible();
    await expect(page.getByText('Categoria ativa')).toBeVisible();
    await expect(page.getByText('Nome do produto')).toBeVisible();
    await expect(page.getByText('Tamanhos e preços')).toBeVisible();
    await expect(page.getByText('Foto cadastrada.')).toBeVisible();

    // CAPTURE EVIDENCE IN LIGHT AND DARK THEMES ACROSS VIEWPORTS
    const sections = [
      { stepIndex: 0, name: '01-secao-basicos' },
      { stepIndex: 1, name: '02-secao-tamanhos-precos' },
      { stepIndex: 2, name: '03-secao-complementos' },
      { stepIndex: 3, name: '04-secao-disponibilidade' },
      { stepIndex: 4, name: '05-secao-revisao-publicacao' },
    ];

    for (const theme of ['light', 'dark']) {
      const isDark = await page.locator('html').evaluate(el => el.classList.contains('dark'));
      if ((theme === 'dark') !== isDark) {
        await page.getByRole('button', { name: 'Alternar tema claro/escuro' }).click();
        await expect.poll(() => page.locator('html').evaluate(el => el.classList.contains('dark'))).toBe(theme === 'dark');
      }

      for (const section of sections) {
        // Navigate via stepper
        await page.setViewportSize({ width: 1280, height: 900 });
        await page.locator('ol[aria-label="Etapas do cadastro"] button').nth(section.stepIndex).click();
        await page.waitForTimeout(300);

        for (const width of [1280, 768, 390]) {
          await page.setViewportSize({ width, height: 900 });
          await page.waitForTimeout(200);

          if (width === 390) {
            // Form view
            await page.getByRole('button', { name: /Editor/ }).click().catch(() => {});
            await page.screenshot({
              path: path.join(evidenceDir, `${section.name}-390px-${theme}-form.png`),
              fullPage: true,
            });
            // Preview view
            await page.getByRole('button', { name: 'Prévia comercial' }).click();
            await page.waitForTimeout(150);
            await page.screenshot({
              path: path.join(evidenceDir, `${section.name}-390px-${theme}-preview.png`),
              fullPage: true,
            });
            // Restore form view
            await page.getByRole('button', { name: /Editor/ }).click();
          } else {
            await page.screenshot({
              path: path.join(evidenceDir, `${section.name}-${width}px-${theme}.png`),
              fullPage: true,
            });
          }
        }
      }
    }

    // Reset to Desktop Light for publication
    await page.setViewportSize({ width: 1280, height: 900 });
    const isDarkAtEnd = await page.locator('html').evaluate(el => el.classList.contains('dark'));
    if (isDarkAtEnd) {
      await page.getByRole('button', { name: 'Alternar tema claro/escuro' }).click();
      await expect.poll(() => page.locator('html').evaluate(el => el.classList.contains('dark'))).toBe(false);
    }

    // Go to review step
    await page.locator('ol[aria-label="Etapas do cadastro"] button').nth(4).click();
    await page.waitForTimeout(300);

    // If there are unsaved changes, save them to get authoritative server validation
    const saveChangesBtn = page.getByRole('button', { name: /Salvar (alterações|rascunho|como rascunho)/ }).first();
    await saveChangesBtn.click();
    await expect(page.getByText('Validado pelo Servidor')).toBeVisible();

    const publishButton = page.getByRole('button', { name: 'Publicar produto' }).first();
    await expect(publishButton).toBeEnabled();

    // Intercept publish request to verify atomic RPC execution response
    const publishResponsePromise = page.waitForResponse(
      res => res.url().includes('/publish') && res.request().method() === 'POST',
      { timeout: 15000 }
    );
    await publishButton.click();
    const publishResponse = await publishResponsePromise;
    expect([200, 201]).toContain(publishResponse.status());
    const publishData = await publishResponse.json();
    expect(publishData.status).toBe('active');
    expect(publishData.message).toContain('publicado com sucesso');

    // Verify notification and redirection to /catalog/products
    await expect(page).toHaveURL('http://localhost:3000/catalog/products', { timeout: 15000 });
    await expect(page.locator('p').filter({ hasText: /^Smash Burger Artesanal$/ })).toBeVisible();

    // Verify in DEV Supabase that product status is 'active', image_path is persisted, and store variant was seeded by RPC
    const { data: verifiedProd, error: prodErr } = await admin
      .from('catalog_products')
      .select('id, status, tenant_id, image_path')
      .eq('id', publishData.id)
      .single();
    expect(prodErr).toBeNull();
    expect(verifiedProd.status).toBe('active');
    expect(verifiedProd.image_path).toBeTruthy();
    expect(verifiedProd.image_path).toContain(`${verifiedProd.tenant_id}/${verifiedProd.id}/`);

    const { data: verifiedStoreVariants, error: svErr } = await admin
      .from('catalog_store_variants')
      .select('*')
      .eq('product_id', publishData.id);
    expect(svErr).toBeNull();
    expect(verifiedStoreVariants.length).toBeGreaterThanOrEqual(1);
    expect(verifiedStoreVariants.every(sv => sv.available === true)).toBe(true);

    // Capture list evidence
    await page.screenshot({
      path: path.join(evidenceDir, '06-lista-produtos-publicado-1280px-light.png'),
      fullPage: true,
    });

    // 9. Reopen product for editing to verify full aggregate rehydration, image signed URL & status preservation
    await page.getByLabel('Ações de Smash Burger Artesanal').click();
    await page.getByRole('button', { name: 'Editar produto' }).click();
    await expect(page).toHaveURL(/\/catalog\/products\/[0-9a-f-]+\/edit/);

    // Verify fields were rehydrated from server
    await expect(page.locator('#product-name')).toHaveValue('Smash Burger Artesanal');
    await expect(page.locator('#product-code')).toHaveValue('SMB-160');
    await expect(page.getByText('Ativo', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Foto cadastrada')).toBeVisible();
    const reloadedImg = page.locator('img[alt="Foto do produto"]');
    await expect(reloadedImg).toBeVisible();
    await expect.poll(async () => reloadedImg.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);

    // Verify editing active product preserves active status upon save
    await page.locator('#product-description').fill('Descrição atualizada do produto ativo.');
    await page.getByRole('button', { name: 'Salvar rascunho' }).first().click();
    await expect(page.getByText('Sincronizado')).toBeVisible();
    await page.reload();
    await expect(page.getByText('Ativo', { exact: true }).first()).toBeVisible();
    await expect(page.locator('#product-description')).toHaveValue('Descrição atualizada do produto ativo.');
    await expect(page.getByText('Foto cadastrada')).toBeVisible();

    await page.screenshot({
      path: path.join(evidenceDir, '07-editor-reaberto-edicao-1280px-light.png'),
      fullPage: true,
    });

  } finally {
    // 0. Clean up local disposable file
    if (fs.existsSync(tempImagePath)) {
      fs.unlinkSync(tempImagePath);
    }

    // RIGOROUS TEARDOWN: Clean up ALL dependencies created by THIS execution using exact UUIDs.
    // Zero wildcard/pattern deletes. Verify error on every delete.
    const userId = createdUser?.data?.user?.id;
    if (userId) {
      const withNetworkRetry = async (fn, retries = 3) => {
        for (let attempt = 1; attempt <= retries; attempt++) {
          try {
            const res = await fn();
            if (res && res.error && (res.error.message?.includes('fetch failed') || res.error.message?.includes('ENOTFOUND'))) {
              if (attempt < retries) {
                await new Promise(r => setTimeout(r, 1000 * attempt));
                continue;
              }
            }
            return res;
          } catch (e) {
            if (attempt < retries) {
              await new Promise(r => setTimeout(r, 1000 * attempt));
              continue;
            }
            throw e;
          }
        }
      };

      // 1. Discover the exact tenant ID created for this user (if onboarding completed or was started)
      let createdTenantId = null;
      const { data: memberships, error: memErr } = await withNetworkRetry(() =>
        admin.from('tenant_memberships').select('tenant_id').eq('user_id', userId)
      );
      expect(memErr).toBeNull();

      if (memberships && memberships.length > 0) {
        createdTenantId = memberships[0].tenant_id;
      } else {
        const { data: tenantByName, error: tNameErr } = await admin
          .from('tenants')
          .select('id')
          .eq('name', `Hamburgueria Premium ${unique}`)
          .maybeSingle();
        expect(tNameErr).toBeNull();
        if (tenantByName) createdTenantId = tenantByName.id;
      }

      if (createdTenantId) {
        // Collect exact UUIDs for this tenant's entities
        const { data: stores, error: storesErr } = await admin
          .from('stores')
          .select('id')
          .eq('tenant_id', createdTenantId);
        expect(storesErr).toBeNull();
        const storeIds = (stores || []).map(s => s.id);

        const { data: products, error: prodsErr } = await admin
          .from('catalog_products')
          .select('id, image_path')
          .eq('tenant_id', createdTenantId);
        expect(prodsErr).toBeNull();
        const productIds = (products || []).map(p => p.id);

        const { data: categories, error: catsErr } = await admin
          .from('catalog_categories')
          .select('id')
          .eq('tenant_id', createdTenantId);
        expect(catsErr).toBeNull();
        const categoryIds = (categories || []).map(c => c.id);

        const { data: groups, error: groupsErr } = await admin
          .from('catalog_modifier_groups')
          .select('id')
          .eq('tenant_id', createdTenantId);
        expect(groupsErr).toBeNull();
        const groupIds = (groups || []).map(g => g.id);

        // A. Clean up Storage images and public.catalog_image_cleanup
        // Collect all paths belonging to this tenant:
        // 1) From catalog_products
        const productPaths = (products || []).map(p => p.image_path).filter(Boolean);

        // 2) From public.catalog_image_cleanup
        const { data: cleanupRows, error: cleanupFetchErr } = await admin
          .from('catalog_image_cleanup')
          .select('object_path')
          .eq('tenant_id', createdTenantId);
        expect(cleanupFetchErr).toBeNull();
        const cleanupPaths = (cleanupRows || []).map(r => r.object_path).filter(Boolean);

        // 3) Dynamically list storage objects with prefix of this tenant (with pagination support)
        async function listTenantStorageFiles(prefix) {
          const collected = [];
          let offset = 0;
          const limit = 100;
          while (true) {
            const { data, error } = await admin.storage
              .from('catalog-images')
              .list(prefix, { limit, offset, sortBy: { column: 'name', order: 'asc' } });
            expect(error).toBeNull();
            if (!data || data.length === 0) break;
            for (const item of data) {
              const itemPath = prefix ? `${prefix}/${item.name}` : item.name;
              if (item.id) {
                collected.push(itemPath);
              } else {
                const subItems = await listTenantStorageFiles(itemPath);
                collected.push(...subItems);
              }
            }
            if (data.length < limit) break;
            offset += limit;
          }
          return collected;
        }

        const discoveredStoragePaths = await listTenantStorageFiles(createdTenantId);

        const allStoragePathsToDelete = Array.from(
          new Set([...productPaths, ...cleanupPaths, ...discoveredStoragePaths])
        );

        if (allStoragePathsToDelete.length > 0) {
          const { error: removeErr } = await admin.storage
            .from('catalog-images')
            .remove(allStoragePathsToDelete);
          expect(removeErr).toBeNull();
        }

        // Assert Storage has 0 residual files for this tenant
        const remainingStorageFiles = await listTenantStorageFiles(createdTenantId);
        expect(remainingStorageFiles.length).toBe(0);

        // Delete rows from public.catalog_image_cleanup (must be done before deleting tenants due to RESTRICT FK)
        const { error: cicDelErr } = await admin
          .from('catalog_image_cleanup')
          .delete()
          .eq('tenant_id', createdTenantId);
        expect(cicDelErr).toBeNull();

        const { count: remCleanup, error: remCleanupErr } = await admin
          .from('catalog_image_cleanup')
          .select('*', { count: 'exact', head: true })
          .eq('tenant_id', createdTenantId);
        expect(remCleanupErr).toBeNull();
        expect(remCleanup).toBe(0);

        // B. Store variants
        if (productIds.length > 0) {
          const { error: svErr } = await admin.from('catalog_store_variants').delete().in('product_id', productIds);
          expect(svErr).toBeNull();
        }

        // C. Product groups associations
        if (productIds.length > 0) {
          const { error: pgErr } = await admin.from('catalog_product_groups').delete().in('product_id', productIds);
          expect(pgErr).toBeNull();
        }

        // D. Modifier options & groups
        if (groupIds.length > 0) {
          const { error: moErr } = await admin.from('catalog_modifier_options').delete().in('group_id', groupIds);
          expect(moErr).toBeNull();

          const { error: mgErr } = await admin.from('catalog_modifier_groups').delete().in('id', groupIds);
          expect(mgErr).toBeNull();
        }

        // E. Variants
        if (productIds.length > 0) {
          const { error: vErr } = await admin.from('catalog_variants').delete().in('product_id', productIds);
          expect(vErr).toBeNull();
        }

        // F. Products
        if (productIds.length > 0) {
          const { error: pErr } = await admin.from('catalog_products').delete().in('id', productIds);
          expect(pErr).toBeNull();
        }

        // G. Categories
        if (categoryIds.length > 0) {
          const { error: cErr } = await admin.from('catalog_categories').delete().in('id', categoryIds);
          expect(cErr).toBeNull();
        }

        // H. Store order settings, store memberships, and stores
        if (storeIds.length > 0) {
          const { error: soErr } = await admin.from('store_order_settings').delete().in('store_id', storeIds);
          expect(soErr).toBeNull();

          const { error: smErr } = await admin.from('store_memberships').delete().in('store_id', storeIds);
          expect(smErr).toBeNull();

          const { error: sErr } = await admin.from('stores').delete().in('id', storeIds);
          expect(sErr).toBeNull();
        }

        // I. Tenant memberships
        const { error: tmErr } = await admin.from('tenant_memberships').delete().eq('tenant_id', createdTenantId);
        expect(tmErr).toBeNull();

        // J. Subscriptions
        const { error: subErr } = await admin.from('subscriptions').delete().eq('tenant_id', createdTenantId);
        expect(subErr).toBeNull();

        // K. Tenant
        const { error: tErr } = await admin.from('tenants').delete().eq('id', createdTenantId);
        expect(tErr).toBeNull();

        // L. Confirm zero residual records for exact UUIDs
        if (productIds.length > 0) {
          const { count: remProds, error: remProdsErr } = await admin
            .from('catalog_products')
            .select('*', { count: 'exact', head: true })
            .in('id', productIds);
          expect(remProdsErr).toBeNull();
          expect(remProds).toBe(0);
        }

        const { count: remTenants, error: remTenantsErr } = await admin
          .from('tenants')
          .select('*', { count: 'exact', head: true })
          .eq('id', createdTenantId);
        expect(remTenantsErr).toBeNull();
        expect(remTenants).toBe(0);
      }

      // 2. Remove test auth user and check error property explicitly
      const { error: userDelErr } = await admin.auth.admin.deleteUser(userId);
      expect(userDelErr).toBeNull();
    }
  }
});

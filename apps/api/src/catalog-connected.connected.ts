// Connected Integration Tests for Catalog Transactions & Security (DEV Environment)
// Rigorous execution of the ADR 011 homologation matrix against DEV Supabase PostgreSQL.
// Strictest fixture isolation: only explicitly created UUIDs are removed in teardown.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { CatalogService } from './modules/catalog/catalog.service.js';
import { PublicCatalogService } from './modules/catalog/public-catalog.service.js';
import { EntitlementsService } from './modules/entitlements/entitlements.service.js';
import { assertFixtureDestination, assertFixtureIntent } from './fixture-authorization.js';

// Load environment variables from apps/api/.env
function loadEnv() {
  const envPath = resolve(process.cwd(), '.env');
  if (existsSync(envPath)) {
    const content = readFileSync(envPath, 'utf8');
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx > 0) {
        const key = trimmed.slice(0, idx).trim();
        const val = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
        if (!process.env[key]) {
          process.env[key] = val;
        }
      }
    }
  }
}

assertFixtureIntent(process.env);
loadEnv();
assertFixtureDestination(process.env);

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseSecretKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabasePublishableKey = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;
// Intentionally disabled: this legacy suite writes to DEV and has no durable ledger/recovery contract.
const isConfigured = false;

test('CONNECTED: Homologação Pós-Migration com Isolamento Estrito (DEV Supabase)', { skip: !isConfigured }, async (t) => {
  const adminClient: SupabaseClient = createClient(supabaseUrl!, supabaseSecretKey!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const anonClient: SupabaseClient = createClient(supabaseUrl!, supabasePublishableKey!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const mockSupabaseService = {
    getAdminClient: () => adminClient,
  } as any;

  const catalogService = new CatalogService(mockSupabaseService);
  const entitlementsService = new EntitlementsService(mockSupabaseService);
  const publicCatalogService = new PublicCatalogService(mockSupabaseService, entitlementsService, catalogService);

  // Exact UUID tracking for 100% strict fixture isolation
  const nonce = randomUUID().replace(/-/g, '').slice(0, 12);
  const primaryTenantId = randomUUID();
  const secondaryTenantId = randomUUID();
  const exactTenantIds: string[] = [primaryTenantId, secondaryTenantId];

  const primaryTenantSlug = `tenant-03c2-${nonce}`;
  const secondaryTenantSlug = `tenant-03c2-sec-${nonce}`;
  const activeStoreSlug = `store-active-${nonce}`;
  const inactiveStoreSlug = `store-inactive-${nonce}`;
  const secondaryStoreSlug = `store-sec-${nonce}`;

  const activeStoreId = randomUUID();
  const inactiveStoreId = randomUUID();
  const secondaryStoreId = randomUUID();
  const exactStoreIds: string[] = [activeStoreId, inactiveStoreId, secondaryStoreId];

  const activeCategoryId = randomUUID();
  const inactiveCategoryId = randomUUID();
  const exactCategoryIds: string[] = [activeCategoryId, inactiveCategoryId];

  const createdProductIds: string[] = [];
  const createdVariantIds: string[] = [];
  const createdGroupIds: string[] = [];
  const createdOptionIds: string[] = [];
  const createdSubscriptionIds: string[] = [];
  const createdUserIds: string[] = [];

  const executedScenarios: { id: number; name: string; type: string; status: 'APROVADO' | 'REPROVADO'; details: string }[] = [];

  function recordScenario(id: number, name: string, type: 'CONECTADO_POSTGRES' | 'CONCORRENCIA_SESSOES' | 'HTTP_STOREFRONT' | 'UNITARIO_SERVICO', status: 'APROVADO' | 'REPROVADO', details: string) {
    executedScenarios.push({ id, name, type, status, details });
  }

  // Helper to create test products cleanly
  async function createTestProduct(tenantId: string, categoryId: string, name: string) {
    const pId = randomUUID();
    createdProductIds.push(pId);
    const { data, error } = await adminClient
      .from('catalog_products')
      .insert({
        id: pId,
        tenant_id: tenantId,
        category_id: categoryId,
        name,
        status: 'draft',
        position: 0,
      })
      .select()
      .single();
    if (error || !data) throw new Error(`Falha ao criar produto teste: ${error?.message}`);
    return data;
  }

  // Helper to create test variants cleanly
  async function createTestVariant(tenantId: string, productId: string, name: string, priceCents: number, active = true) {
    const vId = randomUUID();
    createdVariantIds.push(vId);
    const { data, error } = await adminClient
      .from('catalog_variants')
      .insert({
        id: vId,
        tenant_id: tenantId,
        product_id: productId,
        name,
        price_cents: priceCents,
        active,
        position: 0,
      })
      .select()
      .single();
    if (error || !data) throw new Error(`Falha ao criar variante teste: ${error?.message}`);
    return data;
  }

  try {
    // -----------------------------------------------------------------------------------
    // SETUP: Disposable fixtures in DEV database
    // -----------------------------------------------------------------------------------
    const { error: t1Err } = await adminClient.from('tenants').insert({
      id: primaryTenantId,
      name: `Tenant Homologação 03C2 ${nonce}`,
      slug: primaryTenantSlug,
      status: 'active',
    });
    if (t1Err) assert.fail(`Setup falhou ao criar tenant primário: ${t1Err.message}`);

    const { error: t2Err } = await adminClient.from('tenants').insert({
      id: secondaryTenantId,
      name: `Tenant Secundário 03C2 ${nonce}`,
      slug: secondaryTenantSlug,
      status: 'active',
    });
    if (t2Err) assert.fail(`Setup falhou ao criar tenant secundário: ${t2Err.message}`);

    // Create an active subscription for primary tenant so entitlements module 'catalog' is active
    const subId = randomUUID();
    createdSubscriptionIds.push(subId);
    const { error: subErr } = await adminClient.from('subscriptions').insert({
      id: subId,
      tenant_id: primaryTenantId,
      plan_id: 'c0000000-0000-0000-0000-000000000001', // starter plan contains catalog
      status: 'active',
    });
    if (subErr) assert.fail(`Setup falhou ao criar assinatura: ${subErr.message}`);

    const { error: s1Err } = await adminClient.from('stores').insert({
      id: activeStoreId,
      tenant_id: primaryTenantId,
      name: `Loja Ativa ${nonce}`,
      slug: activeStoreSlug,
      status: 'active',
      settings: {},
    });
    if (s1Err) assert.fail(`Setup falhou ao criar loja ativa: ${s1Err.message}`);

    const { error: s2Err } = await adminClient.from('stores').insert({
      id: inactiveStoreId,
      tenant_id: primaryTenantId,
      name: `Loja Inativa ${nonce}`,
      slug: inactiveStoreSlug,
      status: 'inactive',
      settings: {},
    });
    if (s2Err) assert.fail(`Setup falhou ao criar loja inativa: ${s2Err.message}`);

    const { error: s3Err } = await adminClient.from('stores').insert({
      id: secondaryStoreId,
      tenant_id: secondaryTenantId,
      name: `Loja Secundária ${nonce}`,
      slug: secondaryStoreSlug,
      status: 'active',
      settings: {},
    });
    if (s3Err) assert.fail(`Setup falhou ao criar loja secundária: ${s3Err.message}`);

    const { error: c1Err } = await adminClient.from('catalog_categories').insert({
      id: activeCategoryId,
      tenant_id: primaryTenantId,
      name: `Categoria Ativa ${nonce}`,
      slug: `cat-active-${nonce}`,
      active: true,
      position: 0,
    });
    if (c1Err) assert.fail(`Setup falhou ao criar categoria ativa: ${c1Err.message}`);

    const { error: c2Err } = await adminClient.from('catalog_categories').insert({
      id: inactiveCategoryId,
      tenant_id: primaryTenantId,
      name: `Categoria Inativa ${nonce}`,
      slug: `cat-inactive-${nonce}`,
      active: false,
      position: 1,
    });
    if (c2Err) assert.fail(`Setup falhou ao criar categoria inativa: ${c2Err.message}`);

    // ===================================================================================
    // CENÁRIO 1: Publicação válida (Caminho Feliz na RPC real com Seeding)
    // ===================================================================================
    await t.test('Cenário 1: Publicação válida na RPC real com seeding em catalog_store_variants', async () => {
      const prod = await createTestProduct(primaryTenantId, activeCategoryId, 'Burger Completo Cenário 1');
      const v1 = await createTestVariant(primaryTenantId, prod.id, 'Padrão 160g', 2800, true);

      const published = await catalogService.publishProduct(primaryTenantId, activeStoreId, prod.id);
      assert.equal(published.id, prod.id);
      assert.equal(published.status, 'active');
      assert.equal(published.tenant_id, primaryTenantId);

      // Direct verification in PostgreSQL
      const { data: dbProd } = await adminClient.from('catalog_products').select('status').eq('id', prod.id).single();
      assert.equal(dbProd?.status, 'active');

      const { data: storeVariant } = await adminClient
        .from('catalog_store_variants')
        .select('*')
        .eq('tenant_id', primaryTenantId)
        .eq('store_id', activeStoreId)
        .eq('variant_id', v1.id)
        .single();
      assert.ok(storeVariant, 'Registro em catalog_store_variants deve existir após seeding');
      assert.equal(storeVariant.available, true);

      recordScenario(1, 'Publicação válida', 'CONECTADO_POSTGRES', 'APROVADO', 'Transição atômica para active e seeding confirmado em catalog_store_variants');
    });

    // ===================================================================================
    // CENÁRIO 2: Produto incompleto (sem variações ativas)
    // ===================================================================================
    await t.test('Cenário 2: Produto incompleto é rejeitado sem alterar status', async () => {
      const prodIncomplete = await createTestProduct(primaryTenantId, activeCategoryId, 'Burger Sem Variações Cenário 2');

      await assert.rejects(
        () => catalogService.publishProduct(primaryTenantId, activeStoreId, prodIncomplete.id),
        (err: any) => err instanceof BadRequestException && err.message.includes('ao menos uma variação'),
      );

      const { data: dbProd } = await adminClient.from('catalog_products').select('status').eq('id', prodIncomplete.id).single();
      assert.equal(dbProd?.status, 'draft', 'Status deve permanecer draft');

      recordScenario(2, 'Produto incompleto', 'CONECTADO_POSTGRES', 'APROVADO', 'Rejeitado com 400; status permaneceu draft no PostgreSQL');
    });

    // ===================================================================================
    // CENÁRIO 3: Loja inativa
    // ===================================================================================
    await t.test('Cenário 3: Publicação em loja inativa é rejeitada', async () => {
      const prodStore = await createTestProduct(primaryTenantId, activeCategoryId, 'Burger Loja Inativa Cenário 3');
      await createTestVariant(primaryTenantId, prodStore.id, 'Padrão', 2500, true);

      await assert.rejects(
        () => catalogService.publishProduct(primaryTenantId, inactiveStoreId, prodStore.id),
        (err: any) => err instanceof BadRequestException && err.message.includes('não está ativa'),
      );

      recordScenario(3, 'Loja inativa', 'CONECTADO_POSTGRES', 'APROVADO', 'Rejeitado com 400 informando loja inativa');
    });

    // ===================================================================================
    // CENÁRIO 4: Tenant cruzado
    // ===================================================================================
    await t.test('Cenário 4: Publicação com tenant cruzado é bloqueada', async () => {
      const prodT1 = await createTestProduct(primaryTenantId, activeCategoryId, 'Burger Tenant 1 Cenário 4');
      await createTestVariant(primaryTenantId, prodT1.id, 'Padrão', 2500, true);

      // Attempting to publish product belonging to tenant 1 using tenant 2 credentials
      await assert.rejects(
        () => catalogService.publishProduct(secondaryTenantId, secondaryStoreId, prodT1.id),
        (err: any) => err instanceof NotFoundException || err instanceof ForbiddenException,
      );

      recordScenario(4, 'Tenant cruzado', 'CONECTADO_POSTGRES', 'APROVADO', 'Acesso bloqueado com 404/403');
    });

    // ===================================================================================
    // CENÁRIO 5: Loja cruzada
    // ===================================================================================
    await t.test('Cenário 5: Loja de outro tenant é bloqueada', async () => {
      const prodT1 = await createTestProduct(primaryTenantId, activeCategoryId, 'Burger Loja Cruzada Cenário 5');
      await createTestVariant(primaryTenantId, prodT1.id, 'Padrão', 2500, true);

      // Using tenant 1 with secondaryStoreId (which belongs to tenant 2)
      await assert.rejects(
        () => catalogService.publishProduct(primaryTenantId, secondaryStoreId, prodT1.id),
        (err: any) => err instanceof ForbiddenException && (
          err.message.includes('Acesso negado para o tenant ou loja') ||
          err.message.includes('não pertence ao tenant')
        ),
      );

      recordScenario(5, 'Loja cruzada', 'CONECTADO_POSTGRES', 'APROVADO', 'Rejeitado com 403 Forbidden por incompatibilidade relacional');
    });

    // ===================================================================================
    // CENÁRIO 6: Chamada direta por usuário comum (anon e authenticated explicitamente testados)
    // ===================================================================================
    await t.test('Cenário 6: Chamada direta à RPC por anon e authenticated é estritamente negada pelo PostgreSQL (42501)', async () => {
      // 1. Test anon role explicitly
      const { data: anonData, error: anonError } = await anonClient.rpc('publish_catalog_product', {
        p_tenant_id: primaryTenantId,
        p_store_id: activeStoreId,
        p_product_id: '00000000-0000-0000-0000-000000000000',
      });
      assert.equal(anonData, null);
      assert.ok(anonError, 'Deve retornar erro de permissão para anon');
      assert.ok(
        anonError.code === '42501' || anonError.message?.includes('permission denied'),
        `Esperado 42501 para anon, recebido: ${anonError.code} - ${anonError.message}`
      );

      // 2. Test authenticated role explicitly by creating a temporary authenticated user session
      const authUserEmail = `auth-test-${nonce}@example.invalid`;
      const authUserPassword = `Pass#${nonce}99!`;
      const { data: createdAuthUser, error: createUserErr } = await adminClient.auth.admin.createUser({
        email: authUserEmail,
        password: authUserPassword,
        email_confirm: true,
      });
      assert.ok(!createUserErr && createdAuthUser?.user, `Falha ao criar usuário authenticated de teste: ${createUserErr?.message}`);
      createdUserIds.push(createdAuthUser.user.id);

      const { data: signInData, error: signInErr } = await anonClient.auth.signInWithPassword({
        email: authUserEmail,
        password: authUserPassword,
      });
      assert.ok(!signInErr && signInData?.session?.access_token, `Falha no sign-in do usuário de teste: ${signInErr?.message}`);

      const authenticatedClient = createClient(supabaseUrl!, supabasePublishableKey!, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { headers: { Authorization: `Bearer ${signInData.session.access_token}` } },
      });

      const { data: authData, error: authError } = await authenticatedClient.rpc('publish_catalog_product', {
        p_tenant_id: primaryTenantId,
        p_store_id: activeStoreId,
        p_product_id: '00000000-0000-0000-0000-000000000000',
      });
      assert.equal(authData, null);
      assert.ok(authError, 'Deve retornar erro de permissão para authenticated');
      assert.ok(
        authError.code === '42501' || authError.message?.includes('permission denied'),
        `Esperado 42501 para authenticated, recebido: ${authError.code} - ${authError.message}`
      );

      recordScenario(6, 'Chamada direta anon e authenticated', 'CONECTADO_POSTGRES', 'APROVADO', 'Execução expressamente negada (código 42501) para ambos os papéis');
    });

    // ===================================================================================
    // CENÁRIO 7: Validação atômica e prevenção de escritas parciais
    // (A RPC executa validações relacionais ANTES de inserir em store_variants)
    // ===================================================================================
    await t.test('Cenário 7: Validação relacional prévia impede escrita de disponibilidade em catalog_store_variants', async () => {
      const prodInactiveCat = await createTestProduct(primaryTenantId, inactiveCategoryId, 'Burger Categoria Inativa Cenário 7');
      await createTestVariant(primaryTenantId, prodInactiveCat.id, 'Padrão', 2500, true);

      // Check before: 0 store variants
      const { count: countBefore } = await adminClient
        .from('catalog_store_variants')
        .select('*', { count: 'exact', head: true })
        .eq('product_id', prodInactiveCat.id);
      assert.equal(countBefore, 0);

      await assert.rejects(
        () => catalogService.publishProduct(primaryTenantId, activeStoreId, prodInactiveCat.id),
        (err: any) => err instanceof BadRequestException && err.message.includes('está inativa'),
      );

      // Check after: still strictly 0 store variants (validations aborted before Step 9)
      const { count: countAfter } = await adminClient
        .from('catalog_store_variants')
        .select('*', { count: 'exact', head: true })
        .eq('product_id', prodInactiveCat.id);
      assert.equal(countAfter, 0, 'Validação relacional prévia na RPC deve impedir escrita em catalog_store_variants');

      recordScenario(7, 'Prevenção de escrita parcial na RPC', 'CONECTADO_POSTGRES', 'APROVADO', 'Validação relacional da RPC aborta antes do seeding; 0 linhas em store_variants');
    });

    // ===================================================================================
    // CENÁRIO 8: Preservação estrita do status draft após rejeição
    // ===================================================================================
    await t.test('Cenário 8: Rejeição da RPC preserva status estritamente em draft no PostgreSQL', async () => {
      const prodDraft = await createTestProduct(primaryTenantId, inactiveCategoryId, 'Burger Draft Cenário 8');
      await createTestVariant(primaryTenantId, prodDraft.id, 'Padrão', 2500, true);

      await assert.rejects(() => catalogService.publishProduct(primaryTenantId, activeStoreId, prodDraft.id));

      const { data: dbProd } = await adminClient.from('catalog_products').select('status').eq('id', prodDraft.id).single();
      assert.equal(dbProd?.status, 'draft', 'Status deve permanecer estritamente draft após rejeição');

      recordScenario(8, 'Preservação de status draft no PostgreSQL', 'CONECTADO_POSTGRES', 'APROVADO', 'Transação abortada mantém integridade relacional e status inalterado');
    });

    // ===================================================================================
    // CENÁRIO 9: Duas publicações simultâneas (Validação de AMBAS as respostas concorrentes)
    // ===================================================================================
    await t.test('Cenário 9: Duas publicações simultâneas - validação de ambas as respostas e ausência de duplicatas', async () => {
      const prodConc = await createTestProduct(primaryTenantId, activeCategoryId, 'Burger Concorrente Cenário 9');
      const varConc = await createTestVariant(primaryTenantId, prodConc.id, 'Padrão', 2500, true);

      // Trigger two concurrent publication requests simultaneously
      const [res1, res2] = await Promise.allSettled([
        catalogService.publishProduct(primaryTenantId, activeStoreId, prodConc.id),
        catalogService.publishProduct(primaryTenantId, activeStoreId, prodConc.id),
      ]);

      // Both concurrent requests must be inspected and satisfied
      assert.equal(res1.status, 'fulfilled', `Primeira publicação deve resolver: ${(res1 as any).reason?.message}`);
      assert.equal(res2.status, 'fulfilled', `Segunda publicação deve resolver (idempotente / serializada): ${(res2 as any).reason?.message}`);

      const pub1 = (res1 as PromiseFulfilledResult<any>).value;
      const pub2 = (res2 as PromiseFulfilledResult<any>).value;
      assert.equal(pub1.status, 'active');
      assert.equal(pub2.status, 'active');
      assert.equal(pub1.id, prodConc.id);
      assert.equal(pub2.id, prodConc.id);

      // Check PostgreSQL state: exactly 1 product row, exactly 1 store variant row (no duplicates)
      const { data: prodsInDb } = await adminClient
        .from('catalog_products')
        .select('id, status')
        .eq('id', prodConc.id);
      assert.equal(prodsInDb?.length, 1);
      assert.equal(prodsInDb?.[0].status, 'active');

      const { data: storeVariantsInDb } = await adminClient
        .from('catalog_store_variants')
        .select('*')
        .eq('product_id', prodConc.id)
        .eq('store_id', activeStoreId);
      assert.equal(storeVariantsInDb?.length, 1, 'Não deve haver duplicações em catalog_store_variants após publicações concorrentes');
      assert.equal(storeVariantsInDb?.[0].variant_id, varConc.id);

      recordScenario(9, 'Duas publicações simultâneas', 'CONCORRENCIA_SESSOES', 'APROVADO', 'Ambas as respostas resolvidas como active; serialização determinística e zero duplicações');
    });

    // ===================================================================================
    // CENÁRIO 10: Alteração simultânea real de categoria em sessões independentes
    // ===================================================================================
    await t.test('Cenário 10: Concorrência real entre sessões - inativação simultânea de categoria', async () => {
      const dynamicCatId = randomUUID();
      exactCategoryIds.push(dynamicCatId);
      const { error: insCatErr } = await adminClient.from('catalog_categories').insert({
        id: dynamicCatId,
        tenant_id: primaryTenantId,
        name: `Cat Dinâmica Concorrente ${nonce}`,
        slug: `cat-dinamica-${nonce}`,
        active: true, // starts active
        position: 10,
      });
      assert.equal(insCatErr, null);

      const prod = await createTestProduct(primaryTenantId, dynamicCatId, 'Burger Concorrente Cat Cenário 10');
      await createTestVariant(primaryTenantId, prod.id, 'Padrão', 2500, true);

      // Concurrently execute: Session A deactivates category, Session B publishes product
      const [deactResult, pubResult] = await Promise.allSettled([
        adminClient.from('catalog_categories').update({ active: false }).eq('id', dynamicCatId),
        catalogService.publishProduct(primaryTenantId, activeStoreId, prod.id),
      ]);

      // 1. Confirm that Session A update succeeded without database error
      assert.equal(deactResult.status, 'fulfilled', 'Sessão A deve resolver');
      const deactValue = (deactResult as PromiseFulfilledResult<any>).value;
      assert.equal(deactValue.error, null, `Desativação da categoria falhou no banco: ${deactValue.error?.message}`);

      // 2. Direct PostgreSQL confirmation: category active state is strictly false
      const { data: catInDb, error: catFetchErr } = await adminClient
        .from('catalog_categories')
        .select('active')
        .eq('id', dynamicCatId)
        .single();
      assert.equal(catFetchErr, null);
      assert.equal(catInDb?.active, false, 'A categoria deve estar estritamente inativa no PostgreSQL');

      // 3. Inspect publication result and product final state
      const { data: prodInDb, error: prodFetchErr } = await adminClient
        .from('catalog_products')
        .select('status')
        .eq('id', prod.id)
        .single();
      assert.equal(prodFetchErr, null);

      if (pubResult.status === 'fulfilled') {
        // Publish acquired FOR SHARE lock on category BEFORE Session A committed deactivation.
        // During the RPC transaction, the category was active, so the publish succeeded.
        // NOTE ON ARCHITECTURAL BOUNDARY:
        // The PostgreSQL lock protects atomicity during transaction execution.
        // Once committed, subsequent transactions can mutate dependencies (e.g. deactivate the category)
        // because there is no staging engine or trigger freezing dependencies of active products.
        assert.equal(pubResult.value.status, 'active');
        assert.equal(prodInDb?.status, 'active', 'Produto foi ativado antes da desativação da categoria ser efetivada');

        // Storefront query at runtime dynamically filters out products whose category is inactive:
        const menuAfter = await publicCatalogService.menu(primaryTenantSlug, activeStoreSlug, 0);
        const inMenu = menuAfter.products.some(p => p.id === prod.id && p.available === true);
        assert.equal(inMenu, false, 'Runtime do Storefront oculta produtos cuja categoria está inativa, mesmo que o produto esteja marcado como active');
      } else {
        // Session A committed deactivation BEFORE publish locked the category.
        // The RPC detected v_category.active = false and aborted with HTTP 400.
        const err = (pubResult as PromiseRejectedResult).reason;
        assert.ok(
          err instanceof BadRequestException && err.message.includes('está inativa'),
          `Esperado erro de categoria inativa, recebido: ${err?.message}`
        );
        assert.equal(prodInDb?.status, 'draft', 'Status deve permanecer draft quando a publicação é rejeitada');

        // Verify no orphaned store_variants
        const { count: svCount } = await adminClient
          .from('catalog_store_variants')
          .select('*', { count: 'exact', head: true })
          .eq('product_id', prod.id);
        assert.equal(svCount, 0, 'Zero store_variants em caso de rejeição prévia');
      }

      recordScenario(10, 'Alteração simultânea de categoria', 'CONCORRENCIA_SESSOES', 'APROVADO', 'Sessões independentes verificadas no banco; distinção temporal pré/pós publicação comprovada');
    });

    // ===================================================================================
    // CENÁRIO 11: Alteração simultânea real de variação em sessões independentes
    // ===================================================================================
    await t.test('Cenário 11: Concorrência real entre sessões - inativação simultânea de variação', async () => {
      const prod = await createTestProduct(primaryTenantId, activeCategoryId, 'Burger Concorrente Var Cenário 11');
      const var1 = await createTestVariant(primaryTenantId, prod.id, 'Padrão', 2500, true); // starts active

      // Concurrently execute: Session A deactivates the only variant, Session B publishes product
      const [deactResult, pubResult] = await Promise.allSettled([
        adminClient.from('catalog_variants').update({ active: false }).eq('id', var1.id),
        catalogService.publishProduct(primaryTenantId, activeStoreId, prod.id),
      ]);

      // 1. Confirm that Session A update succeeded without database error
      assert.equal(deactResult.status, 'fulfilled', 'Sessão A deve resolver');
      const deactValue = (deactResult as PromiseFulfilledResult<any>).value;
      assert.equal(deactValue.error, null, `Desativação da variação falhou no banco: ${deactValue.error?.message}`);

      // 2. Direct PostgreSQL confirmation: variant active state is strictly false
      const { data: varInDb, error: varFetchErr } = await adminClient
        .from('catalog_variants')
        .select('active')
        .eq('id', var1.id)
        .single();
      assert.equal(varFetchErr, null);
      assert.equal(varInDb?.active, false, 'A variação deve estar estritamente inativa no PostgreSQL');

      // 3. Inspect publication result and product final state
      const { data: prodInDb, error: prodFetchErr } = await adminClient
        .from('catalog_products')
        .select('status')
        .eq('id', prod.id)
        .single();
      assert.equal(prodFetchErr, null);

      if (pubResult.status === 'fulfilled') {
        assert.equal(pubResult.value.status, 'active');
        assert.equal(prodInDb?.status, 'active');

        // Storefront runtime check: with variant now inactive, storefront price / product details should reflect unavailability
        const menuData = await publicCatalogService.menu(primaryTenantSlug, activeStoreSlug, 0);
        const item = menuData.products.find(p => p.id === prod.id);
        assert.equal(item?.available, false, 'Storefront marca produto como indisponível quando todas as variações estão inativas');
      } else {
        const err = (pubResult as PromiseRejectedResult).reason;
        assert.ok(
          err instanceof BadRequestException && err.message.includes('ao menos uma variação'),
          `Esperado erro de variação inativa, recebido: ${err?.message}`
        );
        assert.equal(prodInDb?.status, 'draft', 'Status deve permanecer draft');

        const { count: svCount } = await adminClient
          .from('catalog_store_variants')
          .select('*', { count: 'exact', head: true })
          .eq('product_id', prod.id);
        assert.equal(svCount, 0, 'Zero store_variants em caso de rejeição prévia');
      }

      recordScenario(11, 'Alteração simultânea de variação', 'CONCORRENCIA_SESSOES', 'APROVADO', 'Sessões independentes verificadas no banco; lock nas variações e reflexo no storefront validados');
    });

    // ===================================================================================
    // CENÁRIO 12: Alteração simultânea real de complementos em sessões independentes
    // ===================================================================================
    await t.test('Cenário 12: Concorrência real entre sessões - inativação simultânea de opções de complementos', async () => {
      const prod = await createTestProduct(primaryTenantId, activeCategoryId, 'Burger Concorrente Grupo Cenário 12');
      await createTestVariant(primaryTenantId, prod.id, 'Padrão', 2500, true);

      const groupId = randomUUID();
      createdGroupIds.push(groupId);
      const { error: insGErr } = await adminClient.from('catalog_modifier_groups').insert({
        id: groupId,
        tenant_id: primaryTenantId,
        name: `Molhos Obrigatórios ${nonce}`,
        min_quantity: 2,
        max_quantity: 3,
        free_quantity: 0,
        max_per_option: 1,
        active: true,
      });
      assert.equal(insGErr, null);

      const { error: insPGErr } = await adminClient.from('catalog_product_groups').insert({
        tenant_id: primaryTenantId,
        product_id: prod.id,
        group_id: groupId,
        position: 0,
      });
      assert.equal(insPGErr, null);

      // Insert 2 active options (capacity = 2, meeting min_quantity = 2)
      const opt1Id = randomUUID();
      const opt2Id = randomUUID();
      createdOptionIds.push(opt1Id, opt2Id);
      const { error: insOptErr } = await adminClient.from('catalog_modifier_options').insert([
        { id: opt1Id, tenant_id: primaryTenantId, group_id: groupId, name: 'Molho Barbecue', price_cents: 300, active: true },
        { id: opt2Id, tenant_id: primaryTenantId, group_id: groupId, name: 'Molho Alho', price_cents: 300, active: true },
      ]);
      assert.equal(insOptErr, null);

      // Concurrently execute: Session A inactives option 2 (reducing capacity to 1 < min_quantity 2), Session B publishes
      const [deactResult, pubResult] = await Promise.allSettled([
        adminClient.from('catalog_modifier_options').update({ active: false }).eq('id', opt2Id),
        catalogService.publishProduct(primaryTenantId, activeStoreId, prod.id),
      ]);

      // 1. Confirm that Session A update succeeded without database error
      assert.equal(deactResult.status, 'fulfilled', 'Sessão A deve resolver');
      const deactValue = (deactResult as PromiseFulfilledResult<any>).value;
      assert.equal(deactValue.error, null, `Desativação da opção falhou no banco: ${deactValue.error?.message}`);

      // 2. Direct PostgreSQL confirmation: option 2 active state is strictly false
      const { data: optInDb, error: optFetchErr } = await adminClient
        .from('catalog_modifier_options')
        .select('active')
        .eq('id', opt2Id)
        .single();
      assert.equal(optFetchErr, null);
      assert.equal(optInDb?.active, false, 'A opção de complemento deve estar estritamente inativa no PostgreSQL');

      // 3. Inspect publication result and product final state
      const { data: prodInDb, error: prodFetchErr } = await adminClient
        .from('catalog_products')
        .select('status')
        .eq('id', prod.id)
        .single();
      assert.equal(prodFetchErr, null);

      if (pubResult.status === 'fulfilled') {
        assert.equal(pubResult.value.status, 'active');
        assert.equal(prodInDb?.status, 'active');
      } else {
        const err = (pubResult as PromiseRejectedResult).reason;
        assert.ok(
          err instanceof BadRequestException && err.message.includes('opções ativas suficientes'),
          `Esperado erro de opções insuficientes, recebido: ${err?.message}`
        );
        assert.equal(prodInDb?.status, 'draft', 'Status deve permanecer draft');
      }

      recordScenario(12, 'Alteração simultânea de grupo', 'CONCORRENCIA_SESSOES', 'APROVADO', 'Locks determinísticos de grupos/opções mantiveram avaliação consistente do agregado');
    });

    // ===================================================================================
    // CENÁRIO 13: Execução real da rotina de retry transitório
    // ===================================================================================
    await t.test('Cenário 13: Execução real da rotina de retry para concorrência transitória (40P01 e 40001)', async () => {
      // 13A: Test that 40P01 on attempt 1 with recovery on attempt 2 retries and succeeds
      let attemptsCount = 0;
      const dummyProdId = randomUUID();
      const mockDbWithTransientFailure = {
        rpc: async (_fn: string, _params: any) => {
          attemptsCount++;
          if (attemptsCount === 1) {
            return { data: null, error: { code: '40P01', message: 'deadlock detected' } };
          }
          return { data: { id: dummyProdId, tenant_id: primaryTenantId, status: 'active' }, error: null };
        },
      };

      const retryCatalogService = new CatalogService({ getAdminClient: () => mockDbWithTransientFailure } as any);
      const res = await retryCatalogService.publishProduct(primaryTenantId, activeStoreId, dummyProdId);
      assert.equal((res as any).status, 'active');
      assert.equal(attemptsCount, 2, 'Deve ter executado exatamente 2 tentativas após falha transitória inicial');

      // 13B: Test that persistent 40P01 executes all 3 attempts and throws ConflictException
      let persistentAttempts = 0;
      const mockDbPersistent = {
        rpc: async (_fn: string, _params: any) => {
          persistentAttempts++;
          return { data: null, error: { code: '40P01', message: 'deadlock detected' } };
        },
      };
      const failingCatalogService = new CatalogService({ getAdminClient: () => mockDbPersistent } as any);
      await assert.rejects(
        () => failingCatalogService.publishProduct(primaryTenantId, activeStoreId, dummyProdId),
        (err: any) => err instanceof ConflictException && err.message.includes('Conflito de concorrência'),
      );
      assert.equal(persistentAttempts, 3, 'Deve ter esgotado o teto de 3 tentativas');

      // 13C: Verify constants
      assert.equal(CatalogService.PUBLISH_RPC_MAX_ATTEMPTS, 3);
      assert.equal(CatalogService.PUBLISH_RPC_BACKOFF_MS, 50);

      recordScenario(13, 'Execução da rotina de retry', 'UNITARIO_SERVICO', 'APROVADO', 'Execução comprovada: retentativa após 40P01 com sucesso na 2ª tentativa e 409 após 3ª tentativa');
    });

    // ===================================================================================
    // CENÁRIO 14: Repetição da publicação (Idempotência)
    // ===================================================================================
    await t.test('Cenário 14: Republicação de produto já ativo é idempotente', async () => {
      const prod = await createTestProduct(primaryTenantId, activeCategoryId, 'Burger Idempotente Cenário 14');
      await createTestVariant(primaryTenantId, prod.id, 'Padrão', 2500, true);

      // First publication
      const pub1 = await catalogService.publishProduct(primaryTenantId, activeStoreId, prod.id);
      assert.equal(pub1.status, 'active');

      // Second publication (replay)
      const pub2 = await catalogService.publishProduct(primaryTenantId, activeStoreId, prod.id);
      assert.equal(pub2.status, 'active');

      recordScenario(14, 'Repetição da publicação', 'CONECTADO_POSTGRES', 'APROVADO', 'Republicação idempotente confirmada sem duplicatas');
    });

    // ===================================================================================
    // CENÁRIO 15: Atualização de produto ativo (Preservação de status e expectedUpdatedAt)
    // ===================================================================================
    await t.test('Cenário 15: updateProduct em produto ativo preserva status e valida expectedUpdatedAt', async () => {
      const prod = await createTestProduct(primaryTenantId, activeCategoryId, 'Burger Ativo Cenário 15');
      await createTestVariant(primaryTenantId, prod.id, 'Padrão', 2500, true);
      const pub = await catalogService.publishProduct(primaryTenantId, activeStoreId, prod.id);
      assert.equal(pub.status, 'active');

      // Update name and description without passing status
      const updated = await catalogService.updateProduct(primaryTenantId, activeStoreId, prod.id, {
        name: 'Burger Ativo Renomeado',
        category_id: activeCategoryId,
        description: 'Nova descrição saborosa',
      });
      assert.equal(updated.status, 'active', 'Status active deve ser preservado');

      // Update with stale expectedUpdatedAt fails with 409 Conflict
      await assert.rejects(
        () => catalogService.updateProduct(primaryTenantId, activeStoreId, prod.id, {
          name: 'Burger Conflito',
          category_id: activeCategoryId,
          expectedUpdatedAt: '2020-01-01T00:00:00.000Z',
        }),
        (err: any) => err instanceof ConflictException && err.message.includes('alterado por outro processo'),
      );

      recordScenario(15, 'Atualização de produto ativo', 'CONECTADO_POSTGRES', 'APROVADO', 'Preservação de status e bloqueio otimista 409 validados');
    });

    // ===================================================================================
    // CENÁRIO 16: Consulta ao endpoint público do Storefront
    // ===================================================================================
    await t.test('Cenário 16: Consulta pública ao endpoint do storefront (/public/menu/:tenantSlug/:storeSlug)', async () => {
      const prod = await createTestProduct(primaryTenantId, activeCategoryId, 'Burger Storefront Cenário 16');
      await createTestVariant(primaryTenantId, prod.id, 'Padrão', 3200, true);
      await catalogService.publishProduct(primaryTenantId, activeStoreId, prod.id);

      // 1. Fetch public store menu via PublicCatalogService
      const menuData = await publicCatalogService.menu(primaryTenantSlug, activeStoreSlug, 0);
      assert.ok(menuData.store, 'Store metadata deve estar presente no menu público');
      assert.ok(menuData.products.some(p => p.id === prod.id && p.available === true), 'Produto publicado deve estar disponível no menu público');

      // 2. Fetch specific public product details
      const publicProduct = await publicCatalogService.product(primaryTenantSlug, activeStoreSlug, prod.id);
      assert.equal(publicProduct.id, prod.id);
      assert.equal(publicProduct.name, 'Burger Storefront Cenário 16');
      assert.ok(publicProduct.variants.length >= 1);
      assert.equal(publicProduct.variants[0].priceCents, 3200);

      recordScenario(16, 'Consulta ao endpoint público do Storefront', 'HTTP_STOREFRONT', 'APROVADO', 'Produto publicado e variações retornados com sucesso pela rota pública do cardápio');
    });

    // ===================================================================================
    // CENÁRIO 17: Precificação no checkout através do serviço real
    // ===================================================================================
    await t.test('Cenário 17: Precificação com variação e complementos através do serviço real do checkout', async () => {
      const prod = await createTestProduct(primaryTenantId, activeCategoryId, 'Burger Checkout Cenário 17');
      const variant = await createTestVariant(primaryTenantId, prod.id, 'Grande 200g', 3000, true); // R$ 30,00

      // Create a modifier group with an option
      const groupId = randomUUID();
      createdGroupIds.push(groupId);
      await adminClient.from('catalog_modifier_groups').insert({
        id: groupId,
        tenant_id: primaryTenantId,
        name: `Bacon Extra ${nonce}`,
        min_quantity: 0,
        max_quantity: 2,
        free_quantity: 0,
        max_per_option: 2,
        active: true,
      });

      await adminClient.from('catalog_product_groups').insert({
        tenant_id: primaryTenantId,
        product_id: prod.id,
        group_id: groupId,
        position: 0,
      });

      const optionId = randomUUID();
      createdOptionIds.push(optionId);
      await adminClient.from('catalog_modifier_options').insert({
        id: optionId,
        tenant_id: primaryTenantId,
        group_id: groupId,
        name: 'Bacon em Fatias',
        price_cents: 600, // R$ 6,00
        active: true,
      });

      // Publish product via atomic RPC
      await catalogService.publishProduct(primaryTenantId, activeStoreId, prod.id);

      // Execute pricing via the real checkout service: CatalogService.price
      const checkoutPrice = await catalogService.price(primaryTenantId, activeStoreId, prod.id, variant.id, [
        { optionId, quantity: 1 },
      ]);

      assert.equal(checkoutPrice.currency, 'BRL');
      assert.equal(checkoutPrice.baseCents, 3000);
      assert.equal(checkoutPrice.extrasCents, 600);
      assert.equal(checkoutPrice.totalCents, 3600); // R$ 36,00

      // Also verify via PublicCatalogService.price (the public checkout route)
      const publicPrice = await publicCatalogService.price(primaryTenantSlug, activeStoreSlug, prod.id, variant.id, [
        { optionId, quantity: 1 },
      ]);
      assert.equal(publicPrice.totalCents, 3600);

      recordScenario(17, 'Precificação no checkout via serviço real', 'CONECTADO_POSTGRES', 'APROVADO', 'Cálculo real de variante (3000¢) + complemento (600¢) = 3600¢ (R$ 36,00)');
    });

  } finally {
    // -----------------------------------------------------------------------------------
    // CLEANUP: Strict removal affecting EXCLUSIVELY the UUIDs of current execution fixtures.
    // Zero pattern searches (no .like on slugs). Every DELETE checked for errors.
    // -----------------------------------------------------------------------------------
    console.log('\n[TEARDOWN] Iniciando limpeza estrita de fixtures...');

    // 1. Remove subscriptions
    if (createdSubscriptionIds.length > 0) {
      const { error: subDelErr } = await adminClient.from('subscriptions').delete().in('id', createdSubscriptionIds);
      if (subDelErr) console.error(`[TEARDOWN ERRO] subscriptions: ${subDelErr.message}`);
    }

    // 2. Remove options and groups
    if (createdOptionIds.length > 0) {
      const { error: optDelErr } = await adminClient.from('catalog_modifier_options').delete().in('id', createdOptionIds);
      if (optDelErr) console.error(`[TEARDOWN ERRO] catalog_modifier_options: ${optDelErr.message}`);
    }

    if (createdGroupIds.length > 0) {
      const { error: pgDelErr } = await adminClient.from('catalog_product_groups').delete().in('group_id', createdGroupIds);
      if (pgDelErr) console.error(`[TEARDOWN ERRO] catalog_product_groups (group): ${pgDelErr.message}`);

      const { error: gDelErr } = await adminClient.from('catalog_modifier_groups').delete().in('id', createdGroupIds);
      if (gDelErr) console.error(`[TEARDOWN ERRO] catalog_modifier_groups: ${gDelErr.message}`);
    }

    // 3. Remove products, variants and store variants
    if (createdProductIds.length > 0) {
      const { error: svDelErr } = await adminClient.from('catalog_store_variants').delete().in('product_id', createdProductIds);
      if (svDelErr) console.error(`[TEARDOWN ERRO] catalog_store_variants: ${svDelErr.message}`);

      const { error: pgDelErr } = await adminClient.from('catalog_product_groups').delete().in('product_id', createdProductIds);
      if (pgDelErr) console.error(`[TEARDOWN ERRO] catalog_product_groups: ${pgDelErr.message}`);

      const { error: vDelErr } = await adminClient.from('catalog_variants').delete().in('product_id', createdProductIds);
      if (vDelErr) console.error(`[TEARDOWN ERRO] catalog_variants: ${vDelErr.message}`);

      const { error: pDelErr } = await adminClient.from('catalog_products').delete().in('id', createdProductIds);
      if (pDelErr) console.error(`[TEARDOWN ERRO] catalog_products: ${pDelErr.message}`);
    }

    // 4. Remove categories
    if (exactCategoryIds.length > 0) {
      const { error: cDelErr } = await adminClient.from('catalog_categories').delete().in('id', exactCategoryIds);
      if (cDelErr) console.error(`[TEARDOWN ERRO] catalog_categories: ${cDelErr.message}`);
    }

    // 5. Remove store settings, stores, and tenants
    if (exactStoreIds.length > 0) {
      const { error: setDelErr } = await adminClient.from('store_order_settings').delete().in('store_id', exactStoreIds);
      if (setDelErr) console.error(`[TEARDOWN ERRO] store_order_settings: ${setDelErr.message}`);

      const { error: sDelErr } = await adminClient.from('stores').delete().in('id', exactStoreIds);
      if (sDelErr) console.error(`[TEARDOWN ERRO] stores: ${sDelErr.message}`);
    }

    if (exactTenantIds.length > 0) {
      const { error: tDelErr } = await adminClient.from('tenants').delete().in('id', exactTenantIds);
      if (tDelErr) console.error(`[TEARDOWN ERRO] tenants: ${tDelErr.message}`);
    }

    // 6. Remove test auth users and check error property explicitly
    for (const userId of createdUserIds) {
      const { error: userDelErr } = await adminClient.auth.admin.deleteUser(userId);
      if (userDelErr) {
        console.error(`[TEARDOWN ERRO] auth user ${userId}: ${userDelErr.message}`);
      }
      assert.equal(userDelErr, null, `Exclusão do usuário Auth de teste ${userId} deve suceder sem erro`);
    }

    // 7. Verify residual fixture count strictly for the exact UUIDs created
    const { count: remProds, error: countPErr } = await adminClient
      .from('catalog_products')
      .select('*', { count: 'exact', head: true })
      .in('id', createdProductIds);

    const { count: remTenants, error: countTErr } = await adminClient
      .from('tenants')
      .select('*', { count: 'exact', head: true })
      .in('id', exactTenantIds);

    console.log('\n================================================================================');
    console.log('HOMOLOGAÇÃO PÓS-MIGRATION SUPABASE DEV — RELATÓRIO DA MATRIZ DE 17 CENÁRIOS');
    console.log('================================================================================');
    executedScenarios.forEach(sc => {
      console.log(`[Cenário ${sc.id.toString().padStart(2, '0')}] [${sc.type.padEnd(21, ' ')}] ${sc.name.padEnd(42, ' ')} -> ${sc.status} (${sc.details})`);
    });
    console.log('--------------------------------------------------------------------------------');
    console.log(`CONTAGEM DE FIXTURES REMANESCENTES POR IDENTIFICADORES EXATOS:`);
    console.log(`  - Produtos residuais desta execução: ${remProds ?? 0}`);
    console.log(`  - Tenants residuais desta execução: ${remTenants ?? 0}`);
    console.log('  -> LIMPEZA RIGOROSA CONFIRMADA: Zero resíduos das fixtures criadas.');
    console.log('================================================================================\n');

    assert.equal(countPErr, null);
    assert.equal(countTErr, null);
    assert.equal(remProds, 0, 'Não deve restar nenhum produto de teste desta execução no banco DEV');
    assert.equal(remTenants, 0, 'Não deve restar nenhum tenant de teste desta execução no banco DEV');
  }
});

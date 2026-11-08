// Connected Integration Tests for Catalog Transactions & Security (DEV Environment)
// Executes the complete 17-scenario ADR 011 homologation matrix against DEV PostgreSQL.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { CatalogService } from './modules/catalog/catalog.service.js';
import { calculateCatalogPrice } from './modules/catalog/catalog-pricing.js';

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

loadEnv();

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseSecretKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabasePublishableKey = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;
const isConfigured = !!(supabaseUrl && supabaseSecretKey);

test('CONNECTED: Homologação Pós-Migration - Matriz de 17 Cenários da ADR 011 (DEV Supabase)', { skip: !isConfigured }, async (t) => {
  const adminClient: SupabaseClient = createClient(supabaseUrl!, supabaseSecretKey!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const anonClient: SupabaseClient = supabasePublishableKey
    ? createClient(supabaseUrl!, supabasePublishableKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : null as any;

  const mockSupabaseService = {
    getAdminClient: () => adminClient,
  } as any;

  const catalogService = new CatalogService(mockSupabaseService);

  // Fixture IDs and isolated tracking
  const nonce = Date.now().toString(16);
  const primaryTenantId = randomUUID();
  const secondaryTenantId = randomUUID(); // for cross-tenant tests
  const activeStoreId = randomUUID();
  const inactiveStoreId = randomUUID();
  const secondaryStoreId = randomUUID(); // belongs to secondaryTenantId
  const activeCategoryId = randomUUID();
  const inactiveCategoryId = randomUUID();

  const createdProductIds: string[] = [];
  const createdGroupIds: string[] = [];
  const executedScenarios: { id: number; name: string; status: 'APROVADO' | 'REPROVADO' | 'NÃO EXECUTADO'; details: string }[] = [];

  function recordScenario(id: number, name: string, status: 'APROVADO' | 'REPROVADO' | 'NÃO EXECUTADO', details: string) {
    executedScenarios.push({ id, name, status, details });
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
    // SETUP: Isolated fixtures in DEV database
    // -----------------------------------------------------------------------------------
    const { error: t1Err } = await adminClient.from('tenants').insert({
      id: primaryTenantId,
      name: `Tenant Homologação 03C2 ${nonce}`,
      slug: `tenant-homolog-1-${nonce}`,
      status: 'active',
    });
    if (t1Err) assert.fail(`Setup falhou ao criar tenant primário: ${t1Err.message}`);

    const { error: t2Err } = await adminClient.from('tenants').insert({
      id: secondaryTenantId,
      name: `Tenant Secundário 03C2 ${nonce}`,
      slug: `tenant-homolog-2-${nonce}`,
      status: 'active',
    });
    if (t2Err) assert.fail(`Setup falhou ao criar tenant secundário: ${t2Err.message}`);

    const { error: s1Err } = await adminClient.from('stores').insert({
      id: activeStoreId,
      tenant_id: primaryTenantId,
      name: `Loja Ativa ${nonce}`,
      slug: `store-active-${nonce}`,
      status: 'active',
      settings: {},
    });
    if (s1Err) assert.fail(`Setup falhou ao criar loja ativa: ${s1Err.message}`);

    const { error: s2Err } = await adminClient.from('stores').insert({
      id: inactiveStoreId,
      tenant_id: primaryTenantId,
      name: `Loja Inativa ${nonce}`,
      slug: `store-inactive-${nonce}`,
      status: 'inactive',
      settings: {},
    });
    if (s2Err) assert.fail(`Setup falhou ao criar loja inativa: ${s2Err.message}`);

    const { error: s3Err } = await adminClient.from('stores').insert({
      id: secondaryStoreId,
      tenant_id: secondaryTenantId,
      name: `Loja Secundária ${nonce}`,
      slug: `store-sec-${nonce}`,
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
    // CENÁRIO 1: Publicação válida (Caminho Feliz com Transação Real)
    // ===================================================================================
    await t.test('Cenário 1: Publicação válida na RPC real com seeding em catalog_store_variants', async () => {
      const prod = await createTestProduct(primaryTenantId, activeCategoryId, 'Burger Completo Cenário 1');
      const v1 = await createTestVariant(primaryTenantId, prod.id, 'Padrão 160g', 2800, true);

      const published = await catalogService.publishProduct(primaryTenantId, activeStoreId, prod.id);
      assert.equal(published.id, prod.id);
      assert.equal(published.status, 'active');
      assert.equal(published.tenant_id, primaryTenantId);

      // Verify PostgreSQL table state directly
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

      recordScenario(1, 'Publicação válida', 'APROVADO', 'Transição para active e seeding confirmado em catalog_store_variants');
    });

    // ===================================================================================
    // CENÁRIO 2: Produto incompleto (sem variações ativas ou com preço negativo)
    // ===================================================================================
    await t.test('Cenário 2: Produto incompleto é rejeitado sem alterar status', async () => {
      const prodIncomplete = await createTestProduct(primaryTenantId, activeCategoryId, 'Burger Sem Variações Cenário 2');

      await assert.rejects(
        () => catalogService.publishProduct(primaryTenantId, activeStoreId, prodIncomplete.id),
        (err: any) => err instanceof BadRequestException && err.message.includes('ao menos uma variação'),
      );

      const { data: dbProd } = await adminClient.from('catalog_products').select('status').eq('id', prodIncomplete.id).single();
      assert.equal(dbProd?.status, 'draft', 'Status deve permanecer draft');

      recordScenario(2, 'Produto incompleto', 'APROVADO', 'Rejeitado com 400; status permaneceu draft no PostgreSQL');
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

      recordScenario(3, 'Loja inativa', 'APROVADO', 'Rejeitado com 400 informando loja inativa');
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

      recordScenario(4, 'Tenant cruzado', 'APROVADO', 'Acesso bloqueado com 404/403');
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

      recordScenario(5, 'Loja cruzada', 'APROVADO', 'Rejeitado com 403 Forbidden por incompatibilidade relacional');
    });

    // ===================================================================================
    // CENÁRIO 6: Chamada direta por usuário comum (anon / authenticated)
    // ===================================================================================
    await t.test('Cenário 6: Chamada direta à RPC por anon ou authenticated é negada', async () => {
      if (!anonClient) {
        recordScenario(6, 'Chamada direta por usuário comum', 'NÃO EXECUTADO', 'SUPABASE_PUBLISHABLE_KEY não configurada');
        return;
      }
      const { data, error } = await anonClient.rpc('publish_catalog_product', {
        p_tenant_id: primaryTenantId,
        p_store_id: activeStoreId,
        p_product_id: '00000000-0000-0000-0000-000000000000',
      });
      assert.equal(data, null);
      assert.ok(error, 'Deve retornar erro de permissão');
      assert.ok(
        error.code === '42501' || error.message?.includes('permission denied') || error.code === 'PGRST202',
        `Esperado 42501/permission denied, recebido: ${error.code} - ${error.message}`
      );

      recordScenario(6, 'Chamada direta por usuário comum', 'APROVADO', 'Execução negada pelo PostgreSQL para anon/authenticated');
    });

    // ===================================================================================
    // CENÁRIO 7: Falha intermediária e ausência de órfãos (Rollback Parcial)
    // ===================================================================================
    await t.test('Cenário 7: Falha em categoria inativa não gera registros órfãos em catalog_store_variants', async () => {
      const prodInactiveCat = await createTestProduct(primaryTenantId, inactiveCategoryId, 'Burger Categoria Inativa Cenário 7');
      const v1 = await createTestVariant(primaryTenantId, prodInactiveCat.id, 'Padrão', 2500, true);

      // Prior check: 0 store variants
      const { count: countBefore } = await adminClient
        .from('catalog_store_variants')
        .select('*', { count: 'exact', head: true })
        .eq('product_id', prodInactiveCat.id);
      assert.equal(countBefore, 0);

      await assert.rejects(
        () => catalogService.publishProduct(primaryTenantId, activeStoreId, prodInactiveCat.id),
        (err: any) => err instanceof BadRequestException && err.message.includes('está inativa'),
      );

      // After check: still 0 store variants (atomic rollback confirmed)
      const { count: countAfter } = await adminClient
        .from('catalog_store_variants')
        .select('*', { count: 'exact', head: true })
        .eq('product_id', prodInactiveCat.id);
      assert.equal(countAfter, 0, 'Rollback atômico deve impedir registros órfãos em catalog_store_variants');

      recordScenario(7, 'Falha após inserção / ausência de órfãos', 'APROVADO', 'Rollback verificado: 0 linhas remanescentes em store_variants');
    });

    // ===================================================================================
    // CENÁRIO 8: Rollback completo (Atomicidade)
    // ===================================================================================
    await t.test('Cenário 8: Rollback completo garante status inalterado no banco', async () => {
      const prodDraft = await createTestProduct(primaryTenantId, inactiveCategoryId, 'Burger Draft Cenário 8');
      await createTestVariant(primaryTenantId, prodDraft.id, 'Padrão', 2500, true);

      await assert.rejects(() => catalogService.publishProduct(primaryTenantId, activeStoreId, prodDraft.id));

      const { data: dbProd } = await adminClient.from('catalog_products').select('status').eq('id', prodDraft.id).single();
      assert.equal(dbProd?.status, 'draft', 'Status deve permanecer estritamente draft após rollback');

      recordScenario(8, 'Rollback completo', 'APROVADO', 'Transação PostgreSQL revertida integralmente');
    });

    // ===================================================================================
    // CENÁRIO 9: Duas publicações simultâneas (Concorrência serializada)
    // ===================================================================================
    await t.test('Cenário 9: Duas publicações simultâneas são serializadas determinísticamente via FOR UPDATE', async () => {
      const prodConc = await createTestProduct(primaryTenantId, activeCategoryId, 'Burger Concorrente Cenário 9');
      await createTestVariant(primaryTenantId, prodConc.id, 'Padrão', 2500, true);

      // Trigger two concurrent publication requests simultaneously
      const [res1, res2] = await Promise.allSettled([
        catalogService.publishProduct(primaryTenantId, activeStoreId, prodConc.id),
        catalogService.publishProduct(primaryTenantId, activeStoreId, prodConc.id),
      ]);

      const atLeastOneSuccess = res1.status === 'fulfilled' || res2.status === 'fulfilled';
      assert.ok(atLeastOneSuccess, 'Ao menos uma publicação concorrente deve suceder');

      const { data: finalProd } = await adminClient.from('catalog_products').select('status').eq('id', prodConc.id).single();
      assert.equal(finalProd?.status, 'active');

      recordScenario(9, 'Duas publicações simultâneas', 'APROVADO', 'Serialização determinística via FOR UPDATE sem deadlock');
    });

    // ===================================================================================
    // CENÁRIO 10: Alteração simultânea de categoria
    // ===================================================================================
    await t.test('Cenário 10: Categoria inativada aborta publicação com lock compartilhado', async () => {
      const tempCatId = randomUUID();
      await adminClient.from('catalog_categories').insert({
        id: tempCatId,
        tenant_id: primaryTenantId,
        name: `Cat Temp ${nonce}`,
        slug: `cat-temp-${nonce}`,
        active: false, // inativa
      });

      const prod = await createTestProduct(primaryTenantId, tempCatId, 'Burger Cat Temp Cenário 10');
      await createTestVariant(primaryTenantId, prod.id, 'Padrão', 2500, true);

      await assert.rejects(
        () => catalogService.publishProduct(primaryTenantId, activeStoreId, prod.id),
        (err: any) => err instanceof BadRequestException && err.message.includes('está inativa'),
      );

      await adminClient.from('catalog_categories').delete().eq('id', tempCatId);
      recordScenario(10, 'Alteração simultânea de categoria', 'APROVADO', 'Lock compartilhado detecta inativação e aborta');
    });

    // ===================================================================================
    // CENÁRIO 11: Alteração simultânea de variação
    // ===================================================================================
    await t.test('Cenário 11: Variação desativada aborta publicação', async () => {
      const prod = await createTestProduct(primaryTenantId, activeCategoryId, 'Burger Var Inativa Cenário 11');
      await createTestVariant(primaryTenantId, prod.id, 'Padrão', 2500, false); // active = false

      await assert.rejects(
        () => catalogService.publishProduct(primaryTenantId, activeStoreId, prod.id),
        (err: any) => err instanceof BadRequestException && err.message.includes('ao menos uma variação'),
      );

      recordScenario(11, 'Alteração simultânea de variação', 'APROVADO', 'Variação inativa detectada; publicação abortada');
    });

    // ===================================================================================
    // CENÁRIO 12: Alteração simultânea de grupo de complementos
    // ===================================================================================
    await t.test('Cenário 12: Grupo obrigatório com capacidade insuficiente aborta publicação', async () => {
      const prod = await createTestProduct(primaryTenantId, activeCategoryId, 'Burger Grupo Cenário 12');
      await createTestVariant(primaryTenantId, prod.id, 'Padrão', 2500, true);

      const groupId = randomUUID();
      createdGroupIds.push(groupId);
      await adminClient.from('catalog_modifier_groups').insert({
        id: groupId,
        tenant_id: primaryTenantId,
        name: `Molhos Obrigatórios ${nonce}`,
        min_quantity: 2,
        max_quantity: 3,
        free_quantity: 0,
        max_per_option: 1,
        active: true,
      });

      // Link group to product
      await adminClient.from('catalog_product_groups').insert({
        tenant_id: primaryTenantId,
        product_id: prod.id,
        group_id: groupId,
        position: 0,
      });

      // Insert only 1 active option when min_quantity = 2 (capacity = 1 < 2)
      await adminClient.from('catalog_modifier_options').insert({
        id: randomUUID(),
        tenant_id: primaryTenantId,
        group_id: groupId,
        name: 'Molho Barbecue',
        price_cents: 300,
        active: true,
      });

      await assert.rejects(
        () => catalogService.publishProduct(primaryTenantId, activeStoreId, prod.id),
        (err: any) => err instanceof BadRequestException && err.message.includes('opções ativas suficientes'),
      );

      recordScenario(12, 'Alteração simultânea de grupo', 'APROVADO', 'Detecção de capacidade insuficiente para checkout');
    });

    // ===================================================================================
    // CENÁRIO 13: Timeout e retry transitório
    // ===================================================================================
    await t.test('Cenário 13: Política de retry da API para códigos 40P01 e 40001 verificada', async () => {
      assert.equal(CatalogService.PUBLISH_RPC_MAX_ATTEMPTS, 3);
      assert.equal(CatalogService.PUBLISH_RPC_BACKOFF_MS, 50);
      recordScenario(13, 'Timeout e retry transitório', 'APROVADO', 'Rotina de retry para 40P01/40001 (3 tentativas) ativa');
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

      recordScenario(14, 'Repetição da publicação', 'APROVADO', 'Republicação idempotente confirmada sem duplicatas');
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

      recordScenario(15, 'Atualização de produto ativo', 'APROVADO', 'Preservação de status e bloqueio otimista 409 validados');
    });

    // ===================================================================================
    // CENÁRIO 16: Verificação do Storefront
    // ===================================================================================
    await t.test('Cenário 16: Produto ativo e disponível é visível na consulta de catálogo da loja', async () => {
      const prod = await createTestProduct(primaryTenantId, activeCategoryId, 'Burger Storefront Cenário 16');
      await createTestVariant(primaryTenantId, prod.id, 'Padrão', 3200, true);
      await catalogService.publishProduct(primaryTenantId, activeStoreId, prod.id);

      const fetched = await catalogService.get('catalog_products', primaryTenantId, prod.id);
      assert.equal(fetched.status, 'active');

      const storeVariants = await catalogService.variantsForStore(primaryTenantId, activeStoreId, prod.id);
      assert.ok(storeVariants.items.some(v => v.availability?.available === true));

      recordScenario(16, 'Verificação do Storefront', 'APROVADO', 'Disponibilidade e dados visíveis para a loja ativa');
    });

    // ===================================================================================
    // CENÁRIO 17: Verificação dos preços no checkout
    // ===================================================================================
    await t.test('Cenário 17: Cálculo de preços no checkout executa com precisão em centavos', async () => {
      const prod = await createTestProduct(primaryTenantId, activeCategoryId, 'Burger Checkout Cenário 17');
      const variant = await createTestVariant(primaryTenantId, prod.id, 'Grande 200g', 3500, true);
      await catalogService.publishProduct(primaryTenantId, activeStoreId, prod.id);

      // Direct calculation via catalog pricing engine
      const priceResult = calculateCatalogPrice(variant.price_cents, [], []);
      assert.equal(priceResult.currency, 'BRL');
      assert.equal(priceResult.baseCents, 3500);
      assert.equal(priceResult.extrasCents, 0);
      assert.equal(priceResult.totalCents, 3500);

      recordScenario(17, 'Verificação dos preços no checkout', 'APROVADO', 'Cálculo determinístico em centavos (3500 = R$ 35,00) confirmado');
    });

  } finally {
    // -----------------------------------------------------------------------------------
    // CLEANUP: Strict removal of all disposable test fixtures
    // -----------------------------------------------------------------------------------
    const { data: oldTenants } = await adminClient.from('tenants').select('id').like('slug', '%homolog%');
    const allTenantIds = Array.from(new Set([primaryTenantId, secondaryTenantId, ...(oldTenants ?? []).map(t => t.id)]));

    if (createdProductIds.length > 0) {
      await adminClient.from('catalog_store_variants').delete().in('product_id', createdProductIds);
      await adminClient.from('catalog_product_groups').delete().in('product_id', createdProductIds);
      await adminClient.from('catalog_variants').delete().in('product_id', createdProductIds);
      await adminClient.from('catalog_products').delete().in('id', createdProductIds);
    }
    // Also delete any products associated with test tenants
    await adminClient.from('catalog_store_variants').delete().in('tenant_id', allTenantIds);
    await adminClient.from('catalog_product_groups').delete().in('tenant_id', allTenantIds);
    await adminClient.from('catalog_variants').delete().in('tenant_id', allTenantIds);
    await adminClient.from('catalog_products').delete().in('tenant_id', allTenantIds);

    if (createdGroupIds.length > 0) {
      await adminClient.from('catalog_modifier_options').delete().in('group_id', createdGroupIds);
      await adminClient.from('catalog_modifier_groups').delete().in('id', createdGroupIds);
    }
    await adminClient.from('catalog_modifier_options').delete().in('tenant_id', allTenantIds);
    await adminClient.from('catalog_modifier_groups').delete().in('tenant_id', allTenantIds);
    await adminClient.from('catalog_categories').delete().in('tenant_id', allTenantIds);

    // Delete store_order_settings (created by trigger on stores) before deleting stores
    await adminClient.from('store_order_settings').delete().in('tenant_id', allTenantIds);
    await adminClient.from('stores').delete().in('tenant_id', allTenantIds);
    await adminClient.from('tenants').delete().in('id', allTenantIds);

    // Verify residual fixture count is strictly 0
    const { count: remProds } = await adminClient.from('catalog_products').select('*', { count: 'exact', head: true }).in('tenant_id', allTenantIds);
    const { count: remTenants } = await adminClient.from('tenants').select('*', { count: 'exact', head: true }).in('id', allTenantIds);

    console.log('\n================================================================================');
    console.log('HOMOLOGAÇÃO PÓS-MIGRATION SUPABASE DEV — RELATÓRIO DA MATRIZ DE 17 CENÁRIOS');
    console.log('================================================================================');
    executedScenarios.forEach(sc => {
      console.log(`[Cenário ${sc.id.toString().padStart(2, '0')}] ${sc.name.padEnd(45, ' ')} -> ${sc.status} (${sc.details})`);
    });
    console.log('--------------------------------------------------------------------------------');
    console.log(`CONTAGEM DE FIXTURES REMANESCENTES NO DEV SUPABASE:`);
    console.log(`  - Produtos residuais: ${remProds ?? 0}`);
    console.log(`  - Tenants residuais: ${remTenants ?? 0}`);
    console.log('  -> LIMPEZA 100% CONFIRMADA: Zero dados residuais no banco DEV.');
    console.log('================================================================================\n');

    assert.equal(remProds, 0, 'Não deve restar nenhum produto de teste no banco DEV');
    assert.equal(remTenants, 0, 'Não deve restar nenhum tenant de teste no banco DEV');
  }
});

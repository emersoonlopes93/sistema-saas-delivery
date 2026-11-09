// Connected Integration Tests for Tenant and Store Settings (Fase 03C.3)
// Rigorous execution against DEV Supabase PostgreSQL with strict exact-UUID teardown.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { TenantsService } from './modules/tenants/tenants.service.js';
import { StoresService } from './modules/stores/stores.service.js';

function loadEnv() {
  const candidates = [
    resolve(process.cwd(), '.env'),
    resolve(process.cwd(), 'apps/api/.env'),
    resolve(__dirname, '../.env'),
  ];
  for (const envPath of candidates) {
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
}

loadEnv();

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseSecretKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
const isConfigured = !!(supabaseUrl && supabaseSecretKey);

test('CONNECTED 03C.3: Configurações da Empresa e Unidades com Concorrência Otimista e Isolamento (DEV Supabase)', { skip: !isConfigured }, async (t) => {
  const adminClient: SupabaseClient = createClient(supabaseUrl!, supabaseSecretKey!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const mockSupabaseService = {
    getAdminClient: () => adminClient,
    getClientForUser: () => adminClient,
  } as any;

  const tenantsService = new TenantsService(mockSupabaseService);
  const storesService = new StoresService(mockSupabaseService);

  // Exact UUID tracking for 100% strict fixture isolation
  const nonce = randomUUID().replace(/-/g, '').slice(0, 10);
  const primaryTenantId = randomUUID();
  const secondaryTenantId = randomUUID();
  const exactTenantIds: string[] = [primaryTenantId, secondaryTenantId];

  const primaryStoreId = randomUUID();
  const secondaryStoreId = randomUUID();
  const exactStoreIds: string[] = [primaryStoreId, secondaryStoreId];

  const exactUserIds: string[] = [];

  const executedScenarios: { id: number; name: string; status: string; details: string }[] = [];

  try {
    // --------------------------------------------------------------------------
    // FIXTURE SETUP
    // --------------------------------------------------------------------------
    // 1. Create primary auth user
    const ownerEmail = `test-settings-owner-${nonce}@delivery.internal`;
    const { data: ownerAuth, error: ownerErr } = await adminClient.auth.admin.createUser({
      email: ownerEmail,
      password: `TestPwd123!${nonce}`,
      email_confirm: true,
    });
    assert.equal(ownerErr, null, 'Criação do usuário Owner');
    assert.ok(ownerAuth?.user?.id);
    exactUserIds.push(ownerAuth.user.id);
    const ownerUserId = ownerAuth.user.id;

    // Create profile for foreign key in audit_logs
    const { error: profErr } = await adminClient.from('profiles').insert({
      id: ownerUserId,
      email: ownerEmail,
      full_name: 'Test Owner',
    });
    assert.equal(profErr, null, 'Criação do profile do usuário Owner');

    // 2. Insert primary tenant
    const primaryTenantSlug = `tenant-03c3-${nonce}`;
    const { error: t1Err } = await adminClient.from('tenants').insert({
      id: primaryTenantId,
      name: `Empresa Homologação ${nonce}`,
      slug: primaryTenantSlug,
      document: null,
      status: 'active',
    });
    assert.equal(t1Err, null, 'Criação do tenant primário');

    // 3. Insert secondary tenant (for cross-tenant checks)
    const secondaryTenantSlug = `tenant-sec-03c3-${nonce}`;
    const { error: t2Err } = await adminClient.from('tenants').insert({
      id: secondaryTenantId,
      name: `Empresa Secundária ${nonce}`,
      slug: secondaryTenantSlug,
      document: '98.765.432/0001-09',
      status: 'active',
    });
    assert.equal(t2Err, null, 'Criação do tenant secundário');

    // 4. Insert stores
    const { error: s1Err } = await adminClient.from('stores').insert({
      id: primaryStoreId,
      tenant_id: primaryTenantId,
      name: `Matriz ${nonce}`,
      slug: `matriz-${nonce}`,
      phone: '11999990000',
      document: null,
      address: { city: 'São Paulo', state: 'SP' },
      status: 'active',
    });
    assert.equal(s1Err, null, 'Criação da loja primária');

    const { error: s2Err } = await adminClient.from('stores').insert({
      id: secondaryStoreId,
      tenant_id: secondaryTenantId,
      name: `Filial Secundária ${nonce}`,
      slug: `filial-${nonce}`,
      phone: '21988880000',
      document: null,
      address: { city: 'Rio de Janeiro', state: 'RJ' },
      status: 'active',
    });
    assert.equal(s2Err, null, 'Criação da loja secundária');

    // ==========================================================================
    // CENÁRIO 1: Consulta de Detalhes da Empresa
    // ==========================================================================
    await t.test('1. Consulta da empresa primária via TenantsService.getDetails', async () => {
      const tenant = await tenantsService.getDetails(primaryTenantId);
      assert.equal(tenant.id, primaryTenantId);
      assert.equal(tenant.name, `Empresa Homologação ${nonce}`);
      assert.equal(tenant.slug, primaryTenantSlug);
      assert.equal(tenant.document, null);
      assert.equal(tenant.status, 'active');
      assert.ok(tenant.created_at);
      assert.ok(tenant.updated_at);
      executedScenarios.push({ id: 1, name: 'Consulta Tenant', status: 'APROVADO', details: 'Detalhes completos' });
    });

    // ==========================================================================
    // CENÁRIO 2: Atualização Cadastral da Empresa (Tenant)
    // ==========================================================================
    let tenantUpdatedAtAfterFirstUpdate = '';
    await t.test('2. Atualização de dados da empresa com persistência e auditoria', async () => {
      const current = await tenantsService.getDetails(primaryTenantId);
      const updated = await tenantsService.updateTenant(primaryTenantId, ownerUserId, {
        name: `Empresa Homologação Atualizada ${nonce}`,
        document: '11.222.333/0001-44',
        expectedUpdatedAt: current.updated_at,
      });

      assert.equal(updated.name, `Empresa Homologação Atualizada ${nonce}`);
      assert.equal(updated.document, '11.222.333/0001-44');
      assert.notEqual(updated.updated_at, current.updated_at);
      tenantUpdatedAtAfterFirstUpdate = updated.updated_at;

      // Confirma persistência direta no PostgreSQL
      const { data: dbTenant, error: dbErr } = await adminClient
        .from('tenants')
        .select('name, document, updated_at')
        .eq('id', primaryTenantId)
        .single();
      assert.equal(dbErr, null);
      assert.equal(dbTenant.name, `Empresa Homologação Atualizada ${nonce}`);
      assert.equal(dbTenant.document, '11.222.333/0001-44');

      // Confirma registro de auditoria
      const { data: audit, error: aErr } = await adminClient
        .from('audit_logs')
        .select('*')
        .eq('tenant_id', primaryTenantId)
        .eq('action', 'TENANT_UPDATED')
        .maybeSingle();
      assert.equal(aErr, null);
      assert.ok(audit, 'Registro de audit_log gerado para TENANT_UPDATED');

      executedScenarios.push({ id: 2, name: 'Atualização Tenant', status: 'APROVADO', details: 'Persistência e auditoria confirmadas' });
    });

    // ==========================================================================
    // CENÁRIO 3: Concorrência Otimista em Empresa (HTTP 409)
    // ==========================================================================
    await t.test('3. Concorrência Otimista: expectedUpdatedAt defasado lança ConflictException', async () => {
      // Passa um expectedUpdatedAt obsoleto (timestamp inicial antes da 1ª atualização)
      const staleTimestamp = '2026-11-01T00:00:00.000000+00:00';
      await assert.rejects(
        () =>
          tenantsService.updateTenant(primaryTenantId, ownerUserId, {
            name: 'Tentativa Concorrente Invalida',
            expectedUpdatedAt: staleTimestamp,
          }),
        (err: any) => err instanceof ConflictException && err.message.includes('alterada por outro operador')
      );

      // Confirma que os dados da empresa NÃO foram modificados
      const { data: dbTenant } = await adminClient
        .from('tenants')
        .select('name')
        .eq('id', primaryTenantId)
        .single();
      assert.ok(dbTenant);
      assert.equal(dbTenant.name, `Empresa Homologação Atualizada ${nonce}`);

      executedScenarios.push({ id: 3, name: 'Concorrência Otimista Tenant', status: 'APROVADO', details: 'ConflictException (409) confirmado' });
    });

    // ==========================================================================
    // CENÁRIO 4: Consulta de Detalhes da Loja
    // ==========================================================================
    await t.test('4. Consulta de loja primária via StoresService.findById', async () => {
      const store = await storesService.findById(primaryTenantId, primaryStoreId, 'test-token');
      assert.equal(store.id, primaryStoreId);
      assert.equal(store.tenant_id, primaryTenantId);
      assert.equal(store.name, `Matriz ${nonce}`);
      assert.equal(store.phone, '11999990000');
      assert.equal(store.status, 'active');
      executedScenarios.push({ id: 4, name: 'Consulta Store', status: 'APROVADO', details: 'Loja localizada com escopo' });
    });

    // ==========================================================================
    // CENÁRIO 5: Atualização Cadastral da Unidade (Store)
    // ==========================================================================
    let storeUpdatedAtAfterFirstUpdate = '';
    await t.test('5. Atualização de dados da loja com endereço estruturado e auditoria', async () => {
      const current = await storesService.findById(primaryTenantId, primaryStoreId, 'test-token');
      const updated = await storesService.update(primaryTenantId, primaryStoreId, ownerUserId, {
        name: `Matriz Delivery Atualizada ${nonce}`,
        phone: '11987654321',
        document: '11.222.333/0002-27',
        address: {
          street: 'Av. Paulista',
          number: '1578',
          complement: 'Sobreloja',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
          state: 'SP',
          zipCode: '01310-200',
        },
        expectedUpdatedAt: current.updated_at,
      });

      assert.equal(updated.name, `Matriz Delivery Atualizada ${nonce}`);
      assert.equal(updated.phone, '11987654321');
      assert.equal(updated.document, '11.222.333/0002-27');
      assert.equal(updated.address.street, 'Av. Paulista');
      assert.equal(updated.address.zipCode, '01310-200');
      assert.notEqual(updated.updated_at, current.updated_at);
      storeUpdatedAtAfterFirstUpdate = updated.updated_at;

      // Confirma persistência direta no PostgreSQL
      const { data: dbStore, error: dbErr } = await adminClient
        .from('stores')
        .select('*')
        .eq('id', primaryStoreId)
        .single();
      assert.equal(dbErr, null);
      assert.equal(dbStore.name, `Matriz Delivery Atualizada ${nonce}`);
      assert.equal(dbStore.address.number, '1578');

      // Confirma registro de auditoria
      const { data: audit, error: aErr } = await adminClient
        .from('audit_logs')
        .select('*')
        .eq('tenant_id', primaryTenantId)
        .eq('action', 'STORE_UPDATED')
        .maybeSingle();
      assert.equal(aErr, null);
      assert.ok(audit, 'Registro de audit_log gerado para STORE_UPDATED');

      executedScenarios.push({ id: 5, name: 'Atualização Store', status: 'APROVADO', details: 'Endereço estruturado e auditoria confirmados' });
    });

    // ==========================================================================
    // CENÁRIO 6: Concorrência Otimista em Loja (HTTP 409)
    // ==========================================================================
    await t.test('6. Concorrência Otimista Store: expectedUpdatedAt defasado lança ConflictException', async () => {
      const staleTimestamp = '2026-11-01T00:00:00.000000+00:00';
      await assert.rejects(
        () =>
          storesService.update(primaryTenantId, primaryStoreId, ownerUserId, {
            name: 'Tentativa Concorrente em Loja',
            phone: '11999998888',
            expectedUpdatedAt: staleTimestamp,
          }),
        (err: any) => err instanceof ConflictException && err.message.includes('alterada por outro operador')
      );

      // Confirma que os dados da loja NÃO foram modificados
      const { data: dbStore } = await adminClient
        .from('stores')
        .select('name')
        .eq('id', primaryStoreId)
        .single();
      assert.ok(dbStore);
      assert.equal(dbStore.name, `Matriz Delivery Atualizada ${nonce}`);

      executedScenarios.push({ id: 6, name: 'Concorrência Otimista Store', status: 'APROVADO', details: 'ConflictException (409) confirmado' });
    });

    // ==========================================================================
    // CENÁRIO 7: Isolamento Multi-Tenant e Cross-Store
    // ==========================================================================
    await t.test('7. Isolamento Multi-Tenant: tentativa de atualizar loja secundária sob tenant primário lança NotFoundException', async () => {
      // Tenta acessar secondaryStoreId (pertencente ao secondaryTenantId) passando primaryTenantId
      await assert.rejects(
        () =>
          storesService.update(primaryTenantId, secondaryStoreId, ownerUserId, {
            name: 'Tentativa de Hack Cross-Tenant',
            phone: '11999997777',
          }),
        NotFoundException
      );

      // Confirma que a loja secundária permanece intacta
      const { data: secStore } = await adminClient
        .from('stores')
        .select('name')
        .eq('id', secondaryStoreId)
        .single();
      assert.ok(secStore);
      assert.equal(secStore.name, `Filial Secundária ${nonce}`);

      executedScenarios.push({ id: 7, name: 'Isolamento Cross-Tenant', status: 'APROVADO', details: 'Bloqueio estrito de acesso entre tenants' });
    });

    // ==========================================================================
    // CENÁRIO 8: Imutabilidade de Identificadores (Slug e Status)
    // ==========================================================================
    await t.test('8. Imutabilidade: slugs e status permanecem intocados', async () => {
      const { data: tCheck } = await adminClient.from('tenants').select('slug, status').eq('id', primaryTenantId).single();
      assert.ok(tCheck);
      assert.equal(tCheck.slug, primaryTenantSlug);
      assert.equal(tCheck.status, 'active');

      const { data: sCheck } = await adminClient.from('stores').select('slug, status').eq('id', primaryStoreId).single();
      assert.ok(sCheck);
      assert.equal(sCheck.slug, `matriz-${nonce}`);
      assert.equal(sCheck.status, 'active');

      executedScenarios.push({ id: 8, name: 'Imutabilidade de Slugs', status: 'APROVADO', details: 'Slugs e status inalterados' });
    });

  } finally {
    // --------------------------------------------------------------------------
    // RIGOROUS TEARDOWN: ONLY EXACT UUIDS CREATED IN THIS RUN
    // --------------------------------------------------------------------------
    // 1. Remove audit logs for exact tenant ids
    if (exactTenantIds.length > 0) {
      const { error: aDelErr } = await adminClient.from('audit_logs').delete().in('tenant_id', exactTenantIds);
      if (aDelErr) console.error(`[TEARDOWN ERRO] audit_logs: ${aDelErr.message}`);
    }

    // 2. Remove store_order_settings before stores
    if (exactStoreIds.length > 0) {
      const { error: setDelErr } = await adminClient.from('store_order_settings').delete().in('store_id', exactStoreIds);
      if (setDelErr) console.error(`[TEARDOWN ERRO] store_order_settings: ${setDelErr.message}`);

      const { error: sDelErr } = await adminClient.from('stores').delete().in('id', exactStoreIds);
      if (sDelErr) console.error(`[TEARDOWN ERRO] stores: ${sDelErr.message}`);
    }

    // 3. Remove tenants
    if (exactTenantIds.length > 0) {
      const { error: tDelErr } = await adminClient.from('tenants').delete().in('id', exactTenantIds);
      if (tDelErr) console.error(`[TEARDOWN ERRO] tenants: ${tDelErr.message}`);
    }

    // 4. Remove profiles and auth users
    if (exactUserIds.length > 0) {
      const { error: pDelErr } = await adminClient.from('profiles').delete().in('id', exactUserIds);
      if (pDelErr) console.error(`[TEARDOWN ERRO] profiles: ${pDelErr.message}`);
    }

    for (const userId of exactUserIds) {
      const { error: uDelErr } = await adminClient.auth.admin.deleteUser(userId);
      if (uDelErr) console.error(`[TEARDOWN ERRO] auth user ${userId}: ${uDelErr.message}`);
      assert.equal(uDelErr, null, `Exclusão do usuário de teste ${userId}`);
    }

    // 5. Verify zero residuals
    const { count: remStores, error: cSErr } = await adminClient
      .from('stores')
      .select('*', { count: 'exact', head: true })
      .in('id', exactStoreIds);

    const { count: remTenants, error: cTErr } = await adminClient
      .from('tenants')
      .select('*', { count: 'exact', head: true })
      .in('id', exactTenantIds);

    console.log('\n================================================================================');
    console.log('HOMOLOGAÇÃO CONECTADA FASE 03C.3 (SUPABASE DEV) — RELATÓRIO DE EXECUÇÃO');
    console.log('================================================================================');
    executedScenarios.forEach((sc) => {
      console.log(`[Cenário ${sc.id}] ${sc.name.padEnd(35, ' ')} -> ${sc.status} (${sc.details})`);
    });
    console.log('--------------------------------------------------------------------------------');
    console.log(`CONTAGEM DE FIXTURES REMANESCENTES POR IDENTIFICADORES EXATOS:`);
    console.log(`  - Lojas residuais desta execução: ${remStores ?? 0}`);
    console.log(`  - Tenants residuais desta execução: ${remTenants ?? 0}`);
    console.log('  -> LIMPEZA RIGOROSA CONFIRMADA: Zero resíduos das fixtures criadas.');
    console.log('================================================================================\n');

    assert.equal(cSErr, null);
    assert.equal(cTErr, null);
    assert.equal(remStores, 0, 'Não deve restar nenhuma loja de teste desta execução');
    assert.equal(remTenants, 0, 'Não deve restar nenhum tenant de teste desta execução');
  }
});

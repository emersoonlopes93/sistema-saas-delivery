// Connected Integration & HTTP Guard Tests for Tenant and Store Settings (Fase 03C.3)
// Rigorous execution against DEV Supabase PostgreSQL and Real NestJS HTTP Pipeline with strict exact-UUID teardown.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { TenantsController } from './modules/tenants/tenants.controller.js';
import { StoresController } from './modules/stores/stores.controller.js';
import { TenantsService } from './modules/tenants/tenants.service.js';
import { StoresService } from './modules/stores/stores.service.js';
import { SupabaseService } from './core/supabase/supabase.service.js';
import { AuthGuard } from './core/guards/auth.guard.js';
import { TenantGuard } from './core/guards/tenant.guard.js';
import { StoreGuard } from './core/guards/store.guard.js';
import { PermissionsGuard } from './core/guards/permissions.guard.js';
import { assertFixtureDestination, assertFixtureIntent } from './fixture-authorization.js';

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

assertFixtureIntent(process.env);
loadEnv();
assertFixtureDestination(process.env);

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseAnonKey = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_ANON_KEY;
const supabaseSecretKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
// Intentionally disabled: this legacy suite writes to DEV and has no durable ledger/recovery contract.
const isConfigured = false;

const VALID_CNPJ_1 = '11.222.333/0001-81';
const VALID_CNPJ_2 = '12.345.678/0001-95';

test(
  'CONNECTED 03C.3: Configurações da Empresa e Unidades via HTTP Real + Guards + Concorrência Otimista no PostgreSQL DEV',
  { skip: !isConfigured },
  async (t) => {
    const adminClient: SupabaseClient = createClient(supabaseUrl!, supabaseSecretKey!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const anonClient: SupabaseClient = createClient(supabaseUrl!, supabaseAnonKey!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // Exact UUID tracking for 100% strict fixture isolation
    const nonce = randomUUID().replace(/-/g, '').slice(0, 10);
    const primaryTenantId = randomUUID();
    const secondaryTenantId = randomUUID();
    const exactTenantIds: string[] = [];

    const primaryStoreId = randomUUID();
    const secondStoreSameTenantId = randomUUID();
    const secondaryStoreId = randomUUID();
    const exactStoreIds: string[] = [];

    const exactUserIds: string[] = [];

    const executedScenarios: { id: number; name: string; status: string; details: string }[] = [];
    let app: INestApplication | null = null;

    async function createTestUser(roleLabel: string): Promise<{ id: string; email: string; token: string }> {
      const email = `test-03c3-${roleLabel}-${nonce}@delivery.internal`;
      const password = `TestPwd!${nonce}${roleLabel}`;
      const { data: created, error: createErr } = await adminClient.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
      });
      assert.equal(createErr, null, `Criação do usuário Auth (${roleLabel})`);
      assert.ok(created?.user?.id);
      const userId = created.user.id;
      // Record immediately so teardown always removes the Auth user even if subsequent setup fails
      exactUserIds.push(userId);

      const { error: profErr } = await adminClient.from('profiles').insert({
        id: userId,
        email,
        full_name: `Test ${roleLabel}`,
      });
      assert.equal(profErr, null, `Criação do profile (${roleLabel})`);

      const { data: signedIn, error: signErr } = await anonClient.auth.signInWithPassword({
        email,
        password,
      });
      assert.equal(signErr, null, `Login JWT (${roleLabel})`);
      assert.ok(signedIn?.session?.access_token);

      return { id: userId, email, token: signedIn.session.access_token };
    }

    try {
      // --------------------------------------------------------------------------
      // 1. BOOT REAL NESTJS HTTP APPLICATION WITH REAL GUARDS & SUPABASE DEV
      // --------------------------------------------------------------------------
      const realSupabaseService = {
        getAdminClient: () => adminClient,
        getAnonClient: () => anonClient,
        getClientForUser: (accessToken: string) =>
          createClient(supabaseUrl!, supabaseAnonKey!, {
            global: { headers: { Authorization: `Bearer ${accessToken}` } },
            auth: { persistSession: false, autoRefreshToken: false },
          }),
        validateUserToken: async (accessToken: string) => {
          const { data, error } = await adminClient.auth.getUser(accessToken);
          if (error || !data?.user) return null;
          return data.user;
        },
      };

      const moduleRef = await Test.createTestingModule({
        controllers: [TenantsController, StoresController],
        providers: [
          TenantsService,
          StoresService,
          AuthGuard,
          TenantGuard,
          StoreGuard,
          PermissionsGuard,
          { provide: SupabaseService, useValue: realSupabaseService },
        ],
      }).compile();

      app = moduleRef.createNestApplication();
      app.setGlobalPrefix('api');
      await app.listen(0);
      const baseUrl = await app.getUrl();

      // --------------------------------------------------------------------------
      // 2. FIXTURE SETUP (USERS, ROLES, TENANTS, MEMBERSHIPS, STORES)
      // --------------------------------------------------------------------------
      const ownerUser = await createTestUser('owner');
      const adminUser = await createTestUser('admin');
      const attendantUser = await createTestUser('attendant');

      const { data: rolesData, error: rolesErr } = await adminClient
        .from('roles')
        .select('id, code')
        .in('code', ['owner', 'admin', 'attendant']);
      assert.equal(rolesErr, null, 'Consulta de papéis (roles)');
      const roleMap = new Map<string, string>((rolesData || []).map((r: any) => [r.code, r.id]));
      assert.ok(roleMap.get('owner') && roleMap.get('admin') && roleMap.get('attendant'));

      const primaryTenantSlug = `tenant-03c3-${nonce}`;
      const { error: t1Err } = await adminClient.from('tenants').insert({
        id: primaryTenantId,
        name: `Empresa Homologação ${nonce}`,
        slug: primaryTenantSlug,
        document: null,
        status: 'active',
      });
      assert.equal(t1Err, null, 'Criação do tenant primário');
      exactTenantIds.push(primaryTenantId);

      const secondaryTenantSlug = `tenant-sec-03c3-${nonce}`;
      const { error: t2Err } = await adminClient.from('tenants').insert({
        id: secondaryTenantId,
        name: `Empresa Secundária ${nonce}`,
        slug: secondaryTenantSlug,
        document: '98765432000109',
        status: 'active',
      });
      assert.equal(t2Err, null, 'Criação do tenant secundário');
      exactTenantIds.push(secondaryTenantId);

      // Tenant memberships in primaryTenantId
      const { error: tmErr } = await adminClient.from('tenant_memberships').insert([
        { tenant_id: primaryTenantId, user_id: ownerUser.id, role_id: roleMap.get('owner'), status: 'active' },
        { tenant_id: primaryTenantId, user_id: adminUser.id, role_id: roleMap.get('admin'), status: 'active' },
        { tenant_id: primaryTenantId, user_id: attendantUser.id, role_id: roleMap.get('attendant'), status: 'active' },
      ]);
      assert.equal(tmErr, null, 'Criação de tenant_memberships');

      // Stores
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
      exactStoreIds.push(primaryStoreId);

      const { error: s1bErr } = await adminClient.from('stores').insert({
        id: secondStoreSameTenantId,
        tenant_id: primaryTenantId,
        name: `Filial Norte ${nonce}`,
        slug: `filial-norte-${nonce}`,
        phone: '11988881111',
        document: null,
        address: { city: 'Guarulhos', state: 'SP' },
        status: 'active',
      });
      assert.equal(s1bErr, null, 'Criação da segunda loja do mesmo tenant');
      exactStoreIds.push(secondStoreSameTenantId);

      const { error: s2Err } = await adminClient.from('stores').insert({
        id: secondaryStoreId,
        tenant_id: secondaryTenantId,
        name: `Filial Secundária ${nonce}`,
        slug: `filial-sec-${nonce}`,
        phone: '21988880000',
        document: null,
        address: { city: 'Rio de Janeiro', state: 'RJ' },
        status: 'active',
      });
      assert.equal(s2Err, null, 'Criação da loja de outro tenant');
      exactStoreIds.push(secondaryStoreId);

      // Store membership for attendant in primaryStoreId
      const { error: smErr } = await adminClient.from('store_memberships').insert({
        store_id: primaryStoreId,
        user_id: attendantUser.id,
        role_id: roleMap.get('attendant'),
        status: 'active',
      });
      assert.equal(smErr, null, 'Criação de store_membership');

      // ==========================================================================
      // CENÁRIO 1: Consulta HTTP autenticada (GET /api/tenants/current e GET /api/stores/:id)
      // ==========================================================================
      let currentTenantVersion = '';
      await t.test('1. Consulta HTTP autenticada de empresa e unidade através dos guards reais', async () => {
        const resTenant = await fetch(`${baseUrl}/api/tenants/current`, {
          headers: {
            Authorization: `Bearer ${ownerUser.token}`,
            'x-tenant-id': primaryTenantId,
          },
        });
        assert.equal(resTenant.status, 200);
        const tenantData: any = await resTenant.json();
        assert.equal(tenantData.id, primaryTenantId);
        assert.equal(tenantData.slug, primaryTenantSlug);
        assert.ok(tenantData.updated_at);
        currentTenantVersion = tenantData.updated_at;

        const resStore = await fetch(`${baseUrl}/api/stores/${primaryStoreId}`, {
          headers: {
            Authorization: `Bearer ${adminUser.token}`,
            'x-tenant-id': primaryTenantId,
            'x-store-id': primaryStoreId,
          },
        });
        assert.equal(resStore.status, 200);
        const storeData: any = await resStore.json();
        assert.equal(storeData.id, primaryStoreId);
        assert.equal(storeData.name, `Matriz ${nonce}`);

        executedScenarios.push({
          id: 1,
          name: 'Consulta HTTP Autenticada',
          status: 'APROVADO',
          details: 'GET /tenants/current e GET /stores/:id via guards reais',
        });
      });

      // ==========================================================================
      // CENÁRIO 2: Owner altera empresa + Preservação parcial + Mascaramento na auditoria
      // ==========================================================================
      await t.test('2. Owner altera empresa via PATCH /api/tenants/current e atualização parcial preserva document', async () => {
        // 2a. Full update (name + valid CNPJ)
        const res1 = await fetch(`${baseUrl}/api/tenants/current`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${ownerUser.token}`,
            'x-tenant-id': primaryTenantId,
          },
          body: JSON.stringify({
            name: `Empresa Homologação Atualizada ${nonce}`,
            document: VALID_CNPJ_1,
            expectedUpdatedAt: currentTenantVersion,
          }),
        });
        assert.equal(res1.status, 200);
        const updated1: any = await res1.json();
        assert.equal(updated1.name, `Empresa Homologação Atualizada ${nonce}`);
        assert.equal(updated1.document, '11222333000181');
        assert.deepEqual(updated1.audit, { recorded: true });
        currentTenantVersion = updated1.updated_at;

        // 2b. Partial update: send ONLY name (document omitted -> MUST be preserved in PostgreSQL)
        const res2 = await fetch(`${baseUrl}/api/tenants/current`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${ownerUser.token}`,
            'x-tenant-id': primaryTenantId,
          },
          body: JSON.stringify({
            name: `Empresa Parcial Preservada ${nonce}`,
            expectedUpdatedAt: currentTenantVersion,
          }),
        });
        assert.equal(res2.status, 200);
        const updated2: any = await res2.json();
        assert.equal(updated2.name, `Empresa Parcial Preservada ${nonce}`);
        assert.equal(updated2.document, '11222333000181', 'Documento deve ser preservado quando omitido');
        currentTenantVersion = updated2.updated_at;

        // Confirma no PostgreSQL e verifica minimização de PII em audit_logs
        const { data: audits, error: aErr } = await adminClient
          .from('audit_logs')
          .select('*')
          .eq('tenant_id', primaryTenantId)
          .eq('action', 'TENANT_UPDATED')
          .order('created_at', { ascending: true });
        assert.equal(aErr, null);
        assert.equal(audits?.length, 2);
        assert.equal(audits![0].new_values.document, '************81', 'Documento mascarado na auditoria');

        executedScenarios.push({
          id: 2,
          name: 'Owner Altera Empresa + Parcial',
          status: 'APROVADO',
          details: 'Persistência, preservação parcial e auditoria mascarada confirmadas',
        });
      });

      // ==========================================================================
      // CENÁRIO 3: Admin NÃO altera empresa (HTTP 403 Forbidden via PermissionsGuard)
      // ==========================================================================
      await t.test('3. Admin é bloqueado em PATCH /api/tenants/current com HTTP 403 Forbidden', async () => {
        const res = await fetch(`${baseUrl}/api/tenants/current`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminUser.token}`,
            'x-tenant-id': primaryTenantId,
          },
          body: JSON.stringify({
            name: 'Tentativa Admin Não Autorizado',
            expectedUpdatedAt: currentTenantVersion,
          }),
        });
        assert.equal(res.status, 403);

        const { data: dbTenant } = await adminClient
          .from('tenants')
          .select('name')
          .eq('id', primaryTenantId)
          .single();
        assert.equal(dbTenant?.name, `Empresa Parcial Preservada ${nonce}`);

        executedScenarios.push({
          id: 3,
          name: 'Bloqueio RBAC Admin em Empresa',
          status: 'APROVADO',
          details: 'Admin bloqueado com HTTP 403 Forbidden pelo PermissionsGuard',
        });
      });

      // ==========================================================================
      // CENÁRIO 4: Concorrência Real em Empresa (2 gravações simultâneas na mesma versão)
      // ==========================================================================
      await t.test('4. Concorrência real em Empresa: duas gravações simultâneas na mesma versão -> uma 200 e uma 409', async () => {
        const sharedVersion = currentTenantVersion;

        const [r1, r2] = await Promise.all([
          fetch(`${baseUrl}/api/tenants/current`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${ownerUser.token}`,
              'x-tenant-id': primaryTenantId,
            },
            body: JSON.stringify({
              name: `Concorrência Tenant A ${nonce}`,
              expectedUpdatedAt: sharedVersion,
            }),
          }),
          fetch(`${baseUrl}/api/tenants/current`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${ownerUser.token}`,
              'x-tenant-id': primaryTenantId,
            },
            body: JSON.stringify({
              name: `Concorrência Tenant B ${nonce}`,
              expectedUpdatedAt: sharedVersion,
            }),
          }),
        ]);

        const statuses = [r1.status, r2.status].sort((a, b) => a - b);
        assert.deepEqual(statuses, [200, 409], `Esperado [200, 409], obtido [${statuses.join(', ')}]`);

        const winnerBody: any = r1.status === 200 ? await r1.json() : await r2.json();
        currentTenantVersion = winnerBody.updated_at;

        const { data: dbTenant } = await adminClient
          .from('tenants')
          .select('name, updated_at')
          .eq('id', primaryTenantId)
          .single();
        assert.equal(dbTenant?.name, winnerBody.name);

        executedScenarios.push({
          id: 4,
          name: 'Concorrência Real Tenant (200/409)',
          status: 'APROVADO',
          details: 'Uma operação vencedora (200) e outra rejeitada (409) no PostgreSQL',
        });
      });

      // ==========================================================================
      // CENÁRIO 5: Admin autorizado altera loja + Merge parcial de endereço
      // ==========================================================================
      let currentStoreVersion = '';
      await t.test('5. Admin autorizado altera loja via PATCH /api/stores/:id e merge parcial preserva endereço e documento', async () => {
        const getRes = await fetch(`${baseUrl}/api/stores/${primaryStoreId}`, {
          headers: {
            Authorization: `Bearer ${adminUser.token}`,
            'x-tenant-id': primaryTenantId,
            'x-store-id': primaryStoreId,
          },
        });
        const initialStore: any = await getRes.json();
        currentStoreVersion = initialStore.updated_at;

        // 5a. Full update by Admin
        const res1 = await fetch(`${baseUrl}/api/stores/${primaryStoreId}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminUser.token}`,
            'x-tenant-id': primaryTenantId,
            'x-store-id': primaryStoreId,
          },
          body: JSON.stringify({
            name: `Matriz Delivery ${nonce}`,
            phone: '(11) 98765-4321',
            document: VALID_CNPJ_2,
            address: {
              street: 'Av. Paulista',
              number: '1578',
              complement: 'Sobreloja',
              neighborhood: 'Bela Vista',
              city: 'São Paulo',
              state: 'SP',
              zipCode: '01310200',
            },
            expectedUpdatedAt: currentStoreVersion,
          }),
        });
        assert.equal(res1.status, 200);
        const updated1: any = await res1.json();
        assert.equal(updated1.name, `Matriz Delivery ${nonce}`);
        assert.equal(updated1.phone, '11987654321');
        assert.equal(updated1.document, '12345678000195');
        assert.equal(updated1.address.zipCode, '01310-200');
        assert.deepEqual(updated1.audit, { recorded: true });
        currentStoreVersion = updated1.updated_at;

        // 5b. Partial address update: change only number and remove complement (null); omit name, phone, document, street, city, state
        const res2 = await fetch(`${baseUrl}/api/stores/${primaryStoreId}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminUser.token}`,
            'x-tenant-id': primaryTenantId,
            'x-store-id': primaryStoreId,
          },
          body: JSON.stringify({
            address: { number: '2000', complement: null },
            expectedUpdatedAt: currentStoreVersion,
          }),
        });
        assert.equal(res2.status, 200);
        const updated2: any = await res2.json();
        assert.equal(updated2.name, `Matriz Delivery ${nonce}`);
        assert.equal(updated2.phone, '11987654321');
        assert.equal(updated2.document, '12345678000195', 'Documento preservado');
        assert.equal(updated2.address.street, 'Av. Paulista', 'Logradouro preservado');
        assert.equal(updated2.address.number, '2000', 'Número atualizado');
        assert.equal(updated2.address.complement, undefined, 'Complemento removido com null');
        assert.equal(updated2.address.city, 'São Paulo', 'Cidade preservada');
        assert.equal(updated2.address.state, 'SP', 'UF preservada');
        currentStoreVersion = updated2.updated_at;

        executedScenarios.push({
          id: 5,
          name: 'Admin Altera Loja + Merge Endereço',
          status: 'APROVADO',
          details: 'Admin 200 OK e preservação parcial de documento e endereço no PostgreSQL',
        });
      });

      // ==========================================================================
      // CENÁRIO 6: Usuário sem store:update (attendant) é bloqueado com HTTP 403
      // ==========================================================================
      await t.test('6. Usuário sem store:update (attendant) recebe HTTP 403 Forbidden', async () => {
        const res = await fetch(`${baseUrl}/api/stores/${primaryStoreId}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${attendantUser.token}`,
            'x-tenant-id': primaryTenantId,
            'x-store-id': primaryStoreId,
          },
          body: JSON.stringify({
            name: 'Tentativa Attendant',
            expectedUpdatedAt: currentStoreVersion,
          }),
        });
        assert.equal(res.status, 403);

        executedScenarios.push({
          id: 6,
          name: 'Bloqueio Sem Permissão store:update',
          status: 'APROVADO',
          details: 'Attendant bloqueado com HTTP 403 Forbidden',
        });
      });

      // ==========================================================================
      // CENÁRIO 7: Isolamento Multi-Tenant, Loja de Outro Tenant e Adulteração de URL
      // ==========================================================================
      await t.test('7. Bloqueio de tenant cruzado, loja de outro tenant e troca apenas do :id na URL', async () => {
        // 7a. Cross-tenant header -> 403 Forbidden (TenantGuard)
        const resCrossTenant = await fetch(`${baseUrl}/api/stores/${secondaryStoreId}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${ownerUser.token}`,
            'x-tenant-id': secondaryTenantId,
            'x-store-id': secondaryStoreId,
          },
          body: JSON.stringify({
            name: 'Hack Cross Tenant',
            expectedUpdatedAt: currentStoreVersion,
          }),
        });
        assert.equal(resCrossTenant.status, 403);

        // 7b. Store of another tenant under primaryTenantId -> 403 Forbidden (StoreGuard)
        const resForeignStore = await fetch(`${baseUrl}/api/stores/${secondaryStoreId}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${ownerUser.token}`,
            'x-tenant-id': primaryTenantId,
            'x-store-id': secondaryStoreId,
          },
          body: JSON.stringify({
            name: 'Hack Foreign Store',
            expectedUpdatedAt: currentStoreVersion,
          }),
        });
        assert.equal(resForeignStore.status, 403);

        // 7c. URL parameter tampering: x-store-id is primaryStoreId, URL is secondStoreSameTenantId -> 403 Forbidden
        const resUrlTamper = await fetch(`${baseUrl}/api/stores/${secondStoreSameTenantId}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminUser.token}`,
            'x-tenant-id': primaryTenantId,
            'x-store-id': primaryStoreId,
          },
          body: JSON.stringify({
            name: 'Hack Troca De Parametro Na URL',
            expectedUpdatedAt: currentStoreVersion,
          }),
        });
        assert.equal(resUrlTamper.status, 403);

        // Verify neither secondaryStoreId nor secondStoreSameTenantId was modified in PostgreSQL
        const { data: secStore } = await adminClient
          .from('stores')
          .select('name')
          .eq('id', secondaryStoreId)
          .single();
        assert.equal(secStore?.name, `Filial Secundária ${nonce}`);

        const { data: sameTenantStore2 } = await adminClient
          .from('stores')
          .select('name')
          .eq('id', secondStoreSameTenantId)
          .single();
        assert.equal(sameTenantStore2?.name, `Filial Norte ${nonce}`);

        executedScenarios.push({
          id: 7,
          name: 'Isolamento Tenant/Store/URL Param',
          status: 'APROVADO',
          details: 'Bloqueio 403 para tenant cruzado, loja externa e divergência x-store-id vs URL',
        });
      });

      // ==========================================================================
      // CENÁRIO 8: Rejeição de campos proibidos (slug, status) e versão obrigatória
      // ==========================================================================
      await t.test('8. Campos proibidos (slug, status) e falta de expectedUpdatedAt retornam HTTP 400 e não persistem', async () => {
        const resForbiddenTenant = await fetch(`${baseUrl}/api/tenants/current`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${ownerUser.token}`,
            'x-tenant-id': primaryTenantId,
          },
          body: JSON.stringify({
            name: 'Tentativa Alterar Slug',
            slug: 'slug-proibido',
            status: 'suspended',
            expectedUpdatedAt: currentTenantVersion,
          }),
        });
        assert.equal(resForbiddenTenant.status, 400);

        const resForbiddenStore = await fetch(`${baseUrl}/api/stores/${primaryStoreId}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminUser.token}`,
            'x-tenant-id': primaryTenantId,
            'x-store-id': primaryStoreId,
          },
          body: JSON.stringify({
            name: 'Tentativa Alterar Slug Loja',
            slug: 'slug-loja-proibido',
            status: 'inactive',
            expectedUpdatedAt: currentStoreVersion,
          }),
        });
        assert.equal(resForbiddenStore.status, 400);

        const resMissingVersion = await fetch(`${baseUrl}/api/stores/${primaryStoreId}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminUser.token}`,
            'x-tenant-id': primaryTenantId,
            'x-store-id': primaryStoreId,
          },
          body: JSON.stringify({
            name: 'Sem ExpectedUpdatedAt',
          }),
        });
        assert.equal(resMissingVersion.status, 400);

        // Verify slugs and status are untouched in PostgreSQL
        const { data: tCheck } = await adminClient
          .from('tenants')
          .select('slug, status')
          .eq('id', primaryTenantId)
          .single();
        assert.equal(tCheck?.slug, primaryTenantSlug);
        assert.equal(tCheck?.status, 'active');

        const { data: sCheck } = await adminClient
          .from('stores')
          .select('slug, status')
          .eq('id', primaryStoreId)
          .single();
        assert.equal(sCheck?.slug, `matriz-${nonce}`);
        assert.equal(sCheck?.status, 'active');

        executedScenarios.push({
          id: 8,
          name: 'Imutabilidade e Campos Proibidos',
          status: 'APROVADO',
          details: 'HTTP 400 para campos desconhecidos/imutáveis e versão ausente',
        });
      });

      // ==========================================================================
      // CENÁRIO 9: Concorrência Real em Loja (2 gravações simultâneas na mesma versão)
      // ==========================================================================
      await t.test('9. Concorrência real em Loja: duas gravações simultâneas na mesma versão -> uma 200 e uma 409', async () => {
        const sharedStoreVersion = currentStoreVersion;

        const [r1, r2] = await Promise.all([
          fetch(`${baseUrl}/api/stores/${primaryStoreId}`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${ownerUser.token}`,
              'x-tenant-id': primaryTenantId,
              'x-store-id': primaryStoreId,
            },
            body: JSON.stringify({
              name: `Concorrência Loja Owner ${nonce}`,
              expectedUpdatedAt: sharedStoreVersion,
            }),
          }),
          fetch(`${baseUrl}/api/stores/${primaryStoreId}`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${adminUser.token}`,
              'x-tenant-id': primaryTenantId,
              'x-store-id': primaryStoreId,
            },
            body: JSON.stringify({
              name: `Concorrência Loja Admin ${nonce}`,
              expectedUpdatedAt: sharedStoreVersion,
            }),
          }),
        ]);

        const statuses = [r1.status, r2.status].sort((a, b) => a - b);
        assert.deepEqual(statuses, [200, 409], `Esperado [200, 409], obtido [${statuses.join(', ')}]`);

        const winnerBody: any = r1.status === 200 ? await r1.json() : await r2.json();
        const { data: dbStore } = await adminClient
          .from('stores')
          .select('name')
          .eq('id', primaryStoreId)
          .single();
        assert.equal(dbStore?.name, winnerBody.name);

        executedScenarios.push({
          id: 9,
          name: 'Concorrência Real Store (200/409)',
          status: 'APROVADO',
          details: 'Uma operação vencedora (200) e outra rejeitada (409) no PostgreSQL',
        });
      });
    } finally {
      if (app) {
        await app.close();
      }

      // --------------------------------------------------------------------------
      // RIGOROUS TEARDOWN: ONLY EXACT UUIDS CREATED IN THIS RUN, CHECKING EVERY ERROR
      // --------------------------------------------------------------------------
      if (exactTenantIds.length > 0) {
        const { error: aDelErr } = await adminClient
          .from('audit_logs')
          .delete()
          .in('tenant_id', exactTenantIds);
        assert.equal(aDelErr, null, `Limpeza de audit_logs: ${aDelErr?.message}`);
      }

      if (exactStoreIds.length > 0) {
        const { error: setDelErr } = await adminClient
          .from('store_order_settings')
          .delete()
          .in('store_id', exactStoreIds);
        assert.equal(setDelErr, null, `Limpeza de store_order_settings: ${setDelErr?.message}`);

        const { error: smDelErr } = await adminClient
          .from('store_memberships')
          .delete()
          .in('store_id', exactStoreIds);
        assert.equal(smDelErr, null, `Limpeza de store_memberships: ${smDelErr?.message}`);

        const { error: sDelErr } = await adminClient
          .from('stores')
          .delete()
          .in('id', exactStoreIds);
        assert.equal(sDelErr, null, `Limpeza de stores: ${sDelErr?.message}`);
      }

      if (exactTenantIds.length > 0) {
        const { error: tmDelErr } = await adminClient
          .from('tenant_memberships')
          .delete()
          .in('tenant_id', exactTenantIds);
        assert.equal(tmDelErr, null, `Limpeza de tenant_memberships: ${tmDelErr?.message}`);

        const { error: subDelErr } = await adminClient
          .from('subscriptions')
          .delete()
          .in('tenant_id', exactTenantIds);
        assert.equal(subDelErr, null, `Limpeza de subscriptions: ${subDelErr?.message}`);

        const { error: tDelErr } = await adminClient
          .from('tenants')
          .delete()
          .in('id', exactTenantIds);
        assert.equal(tDelErr, null, `Limpeza de tenants: ${tDelErr?.message}`);
      }

      if (exactUserIds.length > 0) {
        const { error: pDelErr } = await adminClient
          .from('profiles')
          .delete()
          .in('id', exactUserIds);
        assert.equal(pDelErr, null, `Limpeza de profiles: ${pDelErr?.message}`);
      }

      for (const userId of exactUserIds) {
        const { error: uDelErr } = await adminClient.auth.admin.deleteUser(userId);
        assert.equal(uDelErr, null, `Exclusão do usuário Auth ${userId}: ${uDelErr?.message}`);
      }

      // Verify zero residuals across stores, tenants and profiles
      const { count: remStores, error: cSErr } = await adminClient
        .from('stores')
        .select('*', { count: 'exact', head: true })
        .in('id', exactStoreIds.length > 0 ? exactStoreIds : ['00000000-0000-0000-0000-000000000000']);
      assert.equal(cSErr, null);

      const { count: remTenants, error: cTErr } = await adminClient
        .from('tenants')
        .select('*', { count: 'exact', head: true })
        .in('id', exactTenantIds.length > 0 ? exactTenantIds : ['00000000-0000-0000-0000-000000000000']);
      assert.equal(cTErr, null);

      const { count: remProfiles, error: cPErr } = await adminClient
        .from('profiles')
        .select('*', { count: 'exact', head: true })
        .in('id', exactUserIds.length > 0 ? exactUserIds : ['00000000-0000-0000-0000-000000000000']);
      assert.equal(cPErr, null);

      console.log('\n================================================================================');
      console.log('HOMOLOGAÇÃO CONECTADA FASE 03C.3 (SUPABASE DEV) — RELATÓRIO DE EXECUÇÃO');
      console.log('================================================================================');
      executedScenarios.forEach((sc) => {
        console.log(`[Cenário ${sc.id}] ${sc.name.padEnd(35, ' ')} -> ${sc.status} (${sc.details})`);
      });
      console.log('--------------------------------------------------------------------------------');
      console.log('CONTAGEM DE FIXTURES REMANESCENTES POR IDENTIFICADORES EXATOS:');
      console.log(`  - Lojas residuais desta execução:    ${remStores ?? 0}`);
      console.log(`  - Tenants residuais desta execução:  ${remTenants ?? 0}`);
      console.log(`  - Profiles residuais desta execução: ${remProfiles ?? 0}`);
      console.log('  -> LIMPEZA RIGOROSA CONFIRMADA: Zero resíduos das fixtures criadas.');
      console.log('================================================================================\n');

      assert.equal(remStores, 0, 'Não deve restar nenhuma loja de teste desta execução');
      assert.equal(remTenants, 0, 'Não deve restar nenhum tenant de teste desta execução');
      assert.equal(remProfiles, 0, 'Não deve restar nenhum profile de teste desta execução');
    }
  }
);

import assert from 'node:assert/strict';
import { ForbiddenException, InternalServerErrorException } from '@nestjs/common';
import { afterEach, test } from 'node:test';
import { PlatformAssistedCatalogConsentService } from './modules/platform-admin/platform-assisted-catalog-consent.service.js';
import { PlatformAssistedCatalogEditController } from './modules/platform-admin/platform-assisted-catalog-edit.controller.js';
import { PlatformAssistanceService } from './modules/platform-admin/platform-assistance.service.js';

const SECRET = 'e'.repeat(64);
const TOKEN = 'A'.repeat(43);
const TENANT_ID = 'cccccccc-0000-4000-8000-000000000001';
const STORE_ID = 'dddddddd-0000-4000-8000-000000000001';
const CAT_ID = 'ffffffff-0000-4000-8000-000000000001';
const PROD_ID = 'ffffffff-0000-4000-8000-000000000002';

const origFlag = process.env.ASSISTED_CATALOG_EDIT_ENABLED;
const origSecret = process.env.ASSISTANCE_GATEWAY_SECRET;

afterEach(() => {
  if (origFlag === undefined) delete process.env.ASSISTED_CATALOG_EDIT_ENABLED;
  else process.env.ASSISTED_CATALOG_EDIT_ENABLED = origFlag;
  if (origSecret === undefined) delete process.env.ASSISTANCE_GATEWAY_SECRET;
  else process.env.ASSISTANCE_GATEWAY_SECRET = origSecret;
});

function makeService(opts?: { rpcErrorOnAudit?: boolean; grantedActions?: string[] }) {
  const rpcCalls: string[] = [];
  const dbOps: string[] = [];
  const supabase: any = {
    getAdminClient: () => ({
      rpc: async (fn: string, params: Record<string, unknown>) => {
        rpcCalls.push(fn);
        if (fn === 'authorize_assisted_catalog_edit_atomic') {
          const reqAction = params.p_required_action as string | null;
          const granted = opts?.grantedActions ?? ['catalog.category.create', 'catalog.category.update', 'catalog.product.update', 'catalog.image.upload'];
          if (reqAction && !granted.includes(reqAction)) {
            return { data: null, error: { code: '42501', message: 'assisted_edit_action_not_consented' } };
          }
          return {
            data: [{
              session_id: '11111111-1111-4111-8111-111111111111',
              request_id: '22222222-2222-4222-8222-222222222222',
              tenant_id: TENANT_ID,
              tenant_name: 'Tenant Teste',
              tenant_slug: 'tenant-teste',
              store_id: STORE_ID,
              actor_platform_user_id: '33333333-3333-4333-8333-333333333333',
              approved_by_tenant_user_id: '44444444-4444-4444-8444-444444444444',
              granted_actions: granted,
              expires_at: new Date(Date.now() + 600_000).toISOString(),
            }],
            error: null,
          };
        }
        if (fn === 'record_assisted_catalog_edit_audit_atomic') {
          if (opts?.rpcErrorOnAudit) return { data: null, error: { code: 'P0001', message: 'audit_failed' } };
          return { data: '99999999-9999-4999-8999-999999999999', error: null };
        }
        return { data: true, error: null };
      },
      from: (table: string) => ({
        delete: () => ({ eq: () => ({ eq: async () => { dbOps.push(`delete:${table}`); return { error: null }; } }) }),
        update: () => ({ eq: () => ({ eq: async () => { dbOps.push(`restore:${table}`); return { error: null }; } }) }),
      }),
    }),
  };
  const service = new PlatformAssistedCatalogConsentService(supabase);
  return { service, supabase, rpcCalls, dbOps };
}

test('MVP-15B.3-C: fail-closed when ASSISTED_CATALOG_EDIT_ENABLED is not true', async () => {
  process.env.ASSISTED_CATALOG_EDIT_ENABLED = 'false';
  const { service } = makeService();
  await assert.rejects(
    () => service.openSession({ platformUserId: 'pu-1', userId: 'u-1', email: 'a@b.c', fullName: 'PO', role: 'platform_owner', mfaEnforced: true, aal: 'aal2', isMfaVerified: true }, 'req-1'),
    ForbiddenException,
  );
  await assert.rejects(() => service.authorizeEditSession(TOKEN, 'catalog.category.update'), ForbiddenException);
});

test('MVP-15B.3-C: blocks implicit product publish, out-of-scope routes, and compensates on audit failure', async () => {
  process.env.ASSISTED_CATALOG_EDIT_ENABLED = 'true';
  process.env.ASSISTANCE_GATEWAY_SECRET = SECRET;
  const { service, supabase, dbOps } = makeService();
  const assistance = new PlatformAssistanceService(supabase);
  const catalog: any = {
    get: async (_t: string, _tid: string, id: string) => ({ id, name: 'Antes', status: 'draft', category_id: CAT_ID, image_path: 'old.png' }),
    create: async () => ({ id: CAT_ID, name: 'Nova Categoria' }),
    update: async (_t: string, _tid: string, id: string, val: any) => ({ id, ...val }),
    updateProduct: async (_tid: string, _sid: string, id: string, val: any) => ({ id, ...val }),
    uploadImage: async () => ({ imagePath: 'new.png' }),
  };
  const entitlements: any = { getEntitlements: async () => ({ accessLevel: 'full', activeModules: ['catalog'] }) };
  const operating: any = { getStatus: async () => ({ status: 'open' }) };
  const ctrl = new PlatformAssistedCatalogEditController(assistance, service, catalog, entitlements, operating, supabase);
  const headers = { 'x-assistance-gateway-secret': SECRET, authorization: `Bearer ${TOKEN}` };

  // 1. Implicit product publish blocked
  await assert.rejects(
    () => ctrl.mutate({ headers }, { method: 'PUT', endpoint: `/catalog/products/${PROD_ID}`, payload: { name: 'Prod', category_id: CAT_ID, status: 'active' } }),
    ForbiddenException,
  );

  // 2. Publish route / out-of-allowlist route blocked
  await assert.rejects(
    () => ctrl.mutate({ headers }, { method: 'POST', endpoint: `/catalog/products/${PROD_ID}/publish`, payload: {} }),
    ForbiddenException,
  );

  // 3. Unconsented action blocked
  await assert.rejects(
    () => ctrl.mutate({ headers }, { method: 'PUT', endpoint: `/catalog/variants/${CAT_ID}`, payload: { name: 'V', price_cents: 100, active: true, position: 0 } }),
    ForbiddenException,
  );

  // 4. Audit failure triggers compensating rollback
  const failSetup = makeService({ rpcErrorOnAudit: true });
  const failCtrl = new PlatformAssistedCatalogEditController(assistance, failSetup.service, catalog, entitlements, operating, failSetup.supabase);
  await assert.rejects(
    () => failCtrl.mutate({ headers }, { method: 'POST', endpoint: '/catalog/categories', payload: { name: 'Cat Rollback', slug: 'cat-rollback' } }),
    InternalServerErrorException,
  );
  assert.ok(failSetup.dbOps.includes('delete:catalog_categories'));

  await assert.rejects(
    () => failCtrl.mutate({ headers }, { method: 'PUT', endpoint: `/catalog/categories/${CAT_ID}`, payload: { name: 'Cat Edit', slug: 'cat-edit' } }),
    InternalServerErrorException,
  );
  assert.ok(failSetup.dbOps.includes('restore:catalog_categories'));
  assert.equal(dbOps.length, 0);
});

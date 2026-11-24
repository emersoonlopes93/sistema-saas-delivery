import assert from 'node:assert/strict';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
} from '@nestjs/common';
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
const IDEM_KEY = '12345678-1234-4123-8123-123456789abc';

const origFlag = process.env.ASSISTED_CATALOG_EDIT_ENABLED;
const origSecret = process.env.ASSISTANCE_GATEWAY_SECRET;

afterEach(() => {
  if (origFlag === undefined) delete process.env.ASSISTED_CATALOG_EDIT_ENABLED;
  else process.env.ASSISTED_CATALOG_EDIT_ENABLED = origFlag;
  if (origSecret === undefined) delete process.env.ASSISTANCE_GATEWAY_SECRET;
  else process.env.ASSISTANCE_GATEWAY_SECRET = origSecret;
});

function makeService(opts?: {
  executeError?: { code: string; message: string };
  grantedActions?: string[];
  existingIdempotency?: { action_code: string; request_hash: string; response_body: Record<string, unknown> } | null;
}) {
  const rpcCalls: Array<{ fn: string; params: Record<string, unknown> }> = [];
  const supabase: any = {
    getAdminClient: () => ({
      rpc: async (fn: string, params: Record<string, unknown>) => {
        rpcCalls.push({ fn, params });
        if (fn === 'authorize_assisted_catalog_edit_atomic') {
          const reqAction = params.p_required_action as string | null;
          const granted = opts?.grantedActions ?? [
            'catalog.category.create',
            'catalog.category.update',
            'catalog.product.update',
            'catalog.image.upload',
            'catalog.image.remove',
          ];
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
        if (fn === 'execute_assisted_catalog_edit_atomic') {
          if (opts?.executeError) {
            return { data: null, error: opts.executeError };
          }
          return {
            data: [{
              audit_id: '99999999-9999-4999-8999-999999999999',
              resource_id: params.p_target_id || CAT_ID,
              response_body: {
                id: params.p_target_id || CAT_ID,
                uploaded: params.p_action_code === 'catalog.image.upload',
                removed: params.p_action_code === 'catalog.image.remove',
                previousImagePath: 'old-image.png',
                updated_at: '2026-11-24T12:00:00.000Z',
              },
              idempotent_replay: false,
            }],
            error: null,
          };
        }
        return { data: true, error: null };
      },
      from: (table: string) => ({
        select() { return this; },
        eq() { return this; },
        maybeSingle: async () => {
          if (table === 'support_assistance_edit_idempotency') {
            return { data: opts?.existingIdempotency ?? null, error: null };
          }
          return { data: null, error: null };
        },
      }),
    }),
  };
  const service = new PlatformAssistedCatalogConsentService(supabase);
  return { service, supabase, rpcCalls };
}

test('MVP-15B.3-C: fail-closed when ASSISTED_CATALOG_EDIT_ENABLED is not true', async () => {
  process.env.ASSISTED_CATALOG_EDIT_ENABLED = 'false';
  const { service } = makeService();
  await assert.rejects(
    () => service.openSession({
      platformUserId: 'pu-1', userId: 'u-1', email: 'a@b.c', fullName: 'PO',
      role: 'platform_owner', mfaEnforced: true, aal: 'aal2', isMfaVerified: true,
    }, 'req-1'),
    ForbiddenException,
  );
  await assert.rejects(() => service.authorizeEditSession(TOKEN, 'catalog.category.update'), ForbiddenException);
  await assert.rejects(() => service.executeAtomicEdit({
    sessionToken: TOKEN,
    idempotencyKey: IDEM_KEY,
    requestHash: 'a'.repeat(64),
    actionCode: 'catalog.category.create',
    targetId: null,
    payload: { name: 'Teste', slug: 'teste' },
  }), ForbiddenException);
});

test('MVP-15B.3-C: gateway requires idempotency, expectedUpdatedAt on update, and single atomic RPC without compensation', async () => {
  process.env.ASSISTED_CATALOG_EDIT_ENABLED = 'true';
  process.env.ASSISTANCE_GATEWAY_SECRET = SECRET;
  const { service, supabase, rpcCalls } = makeService();
  const assistance = new PlatformAssistanceService(supabase);
  const catalog: any = {
    get: async (_t: string, _tid: string, id: string) => ({ id, name: 'Antes', status: 'draft', category_id: CAT_ID, image_path: 'old.png' }),
    stageCatalogImage: async () => ({ stagedPath: `${TENANT_ID}/${PROD_ID}/staged.png` }),
    runCleanupForPath: async () => ({ cleanupPending: false }),
  };
  const entitlements: any = { getEntitlements: async () => ({ accessLevel: 'full', activeModules: ['catalog'] }) };
  const operating: any = { getStatus: async () => ({ status: 'open' }) };
  const ctrl = new PlatformAssistedCatalogEditController(assistance, service, catalog, entitlements, operating, supabase);
  const headers = {
    'x-assistance-gateway-secret': SECRET,
    authorization: `Bearer ${TOKEN}`,
    'x-idempotency-key': IDEM_KEY,
  };

  // 1. Missing x-idempotency-key rejected
  await assert.rejects(
    () => ctrl.mutate({ headers: { 'x-assistance-gateway-secret': SECRET, authorization: `Bearer ${TOKEN}` } }, {
      method: 'POST', endpoint: '/catalog/categories', payload: { name: 'Cat', slug: 'cat' },
    }),
    BadRequestException,
  );

  // 2. Update without expectedUpdatedAt rejected
  await assert.rejects(
    () => ctrl.mutate({ headers }, {
      method: 'PUT', endpoint: `/catalog/categories/${CAT_ID}`, payload: { name: 'Cat Edit', slug: 'cat-edit' },
    }),
    BadRequestException,
  );

  // 3. Out-of-allowlist route (publish / availability / store_variants / orders) rejected
  await assert.rejects(
    () => ctrl.mutate({ headers }, { method: 'POST', endpoint: `/catalog/products/${PROD_ID}/publish`, payload: {} }),
    ForbiddenException,
  );
  await assert.rejects(
    () => ctrl.mutate({ headers }, { method: 'PUT', endpoint: `/catalog/products/${PROD_ID}/variants/${CAT_ID}/availability`, payload: {} }),
    ForbiddenException,
  );

  // 4. Valid mutate invokes ONLY execute_assisted_catalog_edit_atomic (single transaction)
  const created = await ctrl.mutate({ headers }, {
    method: 'POST', endpoint: '/catalog/categories', payload: { name: 'Nova Cat', slug: 'nova-cat' },
  });
  assert.equal(created.id, CAT_ID);
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].fn, 'execute_assisted_catalog_edit_atomic');

  // 5. SQL error mapping for optimistic concurrency, protected field, status change, idempotency reuse, audit failure
  const conflictSvc = makeService({ executeError: { code: 'P0409', message: 'optimistic_concurrency_conflict' } });
  await assert.rejects(() => conflictSvc.service.executeAtomicEdit({
    sessionToken: TOKEN, idempotencyKey: IDEM_KEY, requestHash: 'a'.repeat(64),
    actionCode: 'catalog.category.update', targetId: CAT_ID, payload: {},
  }), ConflictException);

  const statusSvc = makeService({ executeError: { code: '42501', message: 'assisted_edit_status_change_forbidden' } });
  await assert.rejects(() => statusSvc.service.executeAtomicEdit({
    sessionToken: TOKEN, idempotencyKey: IDEM_KEY, requestHash: 'a'.repeat(64),
    actionCode: 'catalog.product.update', targetId: PROD_ID, payload: {},
  }), ForbiddenException);

  const activeSvc = makeService({ executeError: { code: '42501', message: 'assisted_edit_protected_field_active' } });
  await assert.rejects(() => activeSvc.service.executeAtomicEdit({
    sessionToken: TOKEN, idempotencyKey: IDEM_KEY, requestHash: 'a'.repeat(64),
    actionCode: 'catalog.variant.update', targetId: CAT_ID, payload: {},
  }), ForbiddenException);

  const auditFailSvc = makeService({ executeError: { code: 'P0001', message: 'audit_failed' } });
  await assert.rejects(() => auditFailSvc.service.executeAtomicEdit({
    sessionToken: TOKEN, idempotencyKey: IDEM_KEY, requestHash: 'a'.repeat(64),
    actionCode: 'catalog.category.create', targetId: null, payload: {},
  }), InternalServerErrorException);
});

test('MVP-15B.3-C: image staging cleans up staged file on atomic commit failure and never deletes old image before commit', async () => {
  process.env.ASSISTED_CATALOG_EDIT_ENABLED = 'true';
  process.env.ASSISTANCE_GATEWAY_SECRET = SECRET;
  const cleanedPaths: string[] = [];
  const failSetup = makeService({ executeError: { code: 'P0409', message: 'optimistic_concurrency_conflict' } });
  const assistance = new PlatformAssistanceService(failSetup.supabase);
  const stagedPath = `${TENANT_ID}/${PROD_ID}/staged-123.png`;
  const catalog: any = {
    get: async () => ({ id: PROD_ID, status: 'draft', image_path: 'existing-old.png' }),
    stageCatalogImage: async () => ({ stagedPath }),
    runCleanupForPath: async (_t: string, p: string) => {
      cleanedPaths.push(p);
      return { cleanupPending: false };
    },
  };
  const entitlements: any = { getEntitlements: async () => ({ accessLevel: 'full', activeModules: ['catalog'] }) };
  const operating: any = { getStatus: async () => ({ status: 'open' }) };
  const ctrl = new PlatformAssistedCatalogEditController(assistance, failSetup.service, catalog, entitlements, operating, failSetup.supabase);

  const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]);
  await assert.rejects(
    () => ctrl.uploadImage(
      { headers: { 'x-assistance-gateway-secret': SECRET, authorization: `Bearer ${TOKEN}`, 'x-idempotency-key': IDEM_KEY } },
      PROD_ID,
      { buffer: pngHeader, originalname: 'foto.png', mimetype: 'image/png' },
    ),
    ConflictException,
  );
  // Staged file cleaned up; old image NEVER passed to runCleanupForPath
  assert.deepEqual(cleanedPaths, [stagedPath]);

  // Success path cleans up OLD image only after commit
  const okCleaned: string[] = [];
  const okSetup = makeService();
  const okCatalog: any = {
    ...catalog,
    runCleanupForPath: async (_t: string, p: string) => {
      okCleaned.push(p);
      return { cleanupPending: false };
    },
  };
  const okCtrl = new PlatformAssistedCatalogEditController(
    new PlatformAssistanceService(okSetup.supabase),
    okSetup.service, okCatalog, entitlements, operating, okSetup.supabase,
  );
  const okRes = await okCtrl.uploadImage(
    { headers: { 'x-assistance-gateway-secret': SECRET, authorization: `Bearer ${TOKEN}`, 'x-idempotency-key': IDEM_KEY } },
    PROD_ID,
    { buffer: pngHeader, originalname: 'foto.png', mimetype: 'image/png' },
  );
  assert.equal(okRes.uploaded, true);
  assert.deepEqual(okCleaned, ['old-image.png']);
});

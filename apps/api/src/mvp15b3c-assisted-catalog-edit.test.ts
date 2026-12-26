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
import { CatalogService } from './modules/catalog/catalog.service.js';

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
  const execCalls = rpcCalls.filter((c) => c.fn === 'execute_assisted_catalog_edit_atomic');
  assert.equal(execCalls.length, 1);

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

test('MVP-15B.3-C: image staging requires expectedUpdatedAt, cleans up on rollback, and preserves committed image on lost RPC response', async () => {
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
  const baseHeaders = { 'x-assistance-gateway-secret': SECRET, authorization: `Bearer ${TOKEN}`, 'x-idempotency-key': IDEM_KEY };

  // Missing x-expected-updated-at rejected on BOTH uploadImage and removeImage before staging/mutating
  await assert.rejects(
    () => ctrl.uploadImage({ headers: baseHeaders }, PROD_ID, { buffer: pngHeader, originalname: 'foto.png', mimetype: 'image/png' }),
    BadRequestException,
  );
  await assert.rejects(
    () => ctrl.removeImage({ headers: baseHeaders }, PROD_ID),
    BadRequestException,
  );

  // True SQL rollback cleans up staged file; old image NEVER passed to runCleanupForPath
  await assert.rejects(
    () => ctrl.uploadImage(
      { headers: { ...baseHeaders, 'x-expected-updated-at': '2026-11-24T10:00:00.000Z' } },
      PROD_ID,
      { buffer: pngHeader, originalname: 'foto.png', mimetype: 'image/png' },
    ),
    ConflictException,
  );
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
    { headers: { ...baseHeaders, 'x-expected-updated-at': '2026-11-24T10:00:00.000Z' } },
    PROD_ID,
    { buffer: pngHeader, originalname: 'foto.png', mimetype: 'image/png' },
  );
  assert.equal(okRes.uploaded, true);
  assert.deepEqual(okCleaned, ['old-image.png']);

  // Lost RPC response after commit MUST recover committed bind and NEVER delete stagedPath
  const lostCleaned: string[] = [];
  let committedIdem: any = null;
  let committedProd: any = { id: PROD_ID, image_path: 'existing-old.png', updated_at: '2026-11-24T10:00:00.000Z' };
  const lostSupabase: any = {
    getAdminClient: () => ({
      rpc: async (fn: string, params: Record<string, unknown>) => {
        if (fn === 'authorize_assisted_catalog_edit_atomic') {
          return {
            data: [{
              session_id: '11111111-1111-4111-8111-111111111111',
              request_id: '22222222-2222-4222-8222-222222222222',
              tenant_id: TENANT_ID, tenant_name: 'Tenant', tenant_slug: 'tenant',
              store_id: STORE_ID, actor_platform_user_id: '33333333-3333-4333-8333-333333333333',
              approved_by_tenant_user_id: '44444444-4444-4444-8444-444444444444',
              granted_actions: ['catalog.image.upload'],
              expires_at: new Date(Date.now() + 600_000).toISOString(),
            }],
            error: null,
          };
        }
        if (fn === 'execute_assisted_catalog_edit_atomic') {
          // Simulate DB commit succeeding followed by dropped TCP/HTTP response before client receives it
          committedIdem = {
            action_code: 'catalog.image.upload',
            request_hash: params.p_request_hash,
            resource_id: PROD_ID,
            response_body: {
              uploaded: true,
              imagePath: (params.p_payload as any).stagedPath,
              previousImagePath: 'existing-old.png',
              updated_at: '2026-11-24T12:05:00.000Z',
            },
          };
          committedProd = { id: PROD_ID, image_path: (params.p_payload as any).stagedPath, updated_at: '2026-11-24T12:05:00.000Z' };
          throw new Error('ECONNRESET: socket hang up after commit');
        }
        return { data: null, error: null };
      },
      from: (table: string) => ({
        select() { return this; },
        eq() { return this; },
        maybeSingle: async () => {
          if (table === 'support_assistance_edit_idempotency') return { data: committedIdem, error: null };
          if (table === 'catalog_products') return { data: committedProd, error: null };
          return { data: null, error: null };
        },
      }),
    }),
  };
  const lostCtrl = new PlatformAssistedCatalogEditController(
    new PlatformAssistanceService(lostSupabase),
    new PlatformAssistedCatalogConsentService(lostSupabase),
    {
      ...catalog,
      runCleanupForPath: async (_t: string, p: string) => {
        lostCleaned.push(p);
        return { cleanupPending: false };
      },
    },
    entitlements, operating, lostSupabase,
  );
  const lostKey = '99999999-1234-4123-8123-123456789abc';
  const recovered = await lostCtrl.uploadImage(
    { headers: { ...baseHeaders, 'x-idempotency-key': lostKey, 'x-expected-updated-at': '2026-11-24T10:00:00.000Z' } },
    PROD_ID,
    { buffer: pngHeader, originalname: 'foto.png', mimetype: 'image/png' },
  );
  assert.equal(recovered.uploaded, true);
  assert.equal(recovered.updated_at, '2026-11-24T12:05:00.000Z');
  assert.deepEqual(lostCleaned, ['existing-old.png']);
});

test('MVP-15B.3-C: CatalogService.cleanupImage uses claim/fencing RPCs when available and avoids deleting referenced images', async () => {
  const rpcLog: Array<{ fn: string; params: Record<string, unknown> }> = [];
  const removedFromStorage: string[] = [];
  let claimState = 'claimed';
  const cleanupId = '55555555-5555-4555-8555-555555555555';
  const objPath = `${TENANT_ID}/${PROD_ID}/66666666-6666-4666-8666-666666666666.png`;

  const supabase: any = {
    getAdminClient: () => ({
      rpc: async (fn: string, params: Record<string, unknown>) => {
        rpcLog.push({ fn, params });
        if (fn === 'claim_catalog_image_cleanup_atomic') {
          return { data: [{ result_state: claimState, object_path: objPath, attempts: 0 }], error: null };
        }
        if (fn === 'complete_catalog_image_cleanup_atomic') {
          return { data: [{ result_state: params.p_delete_failed ? 'pending' : 'completed' }], error: null };
        }
        return { data: null, error: null };
      },
      storage: {
        from: () => ({
          remove: async (paths: string[]) => {
            removedFromStorage.push(...paths);
            return { error: null };
          },
        }),
      },
    }),
  };

  const svc = new CatalogService(supabase);
  // Referenced path must NOT touch Storage or call complete RPC
  claimState = 'referenced';
  const refRes = await svc.cleanupImage(TENANT_ID, cleanupId, true);
  assert.deepEqual(refRes, { state: 'referenced' });
  assert.equal(removedFromStorage.length, 0);
  assert.equal(rpcLog.length, 1);

  // Claimed orphan must acquire lease, delete in Storage, and complete with same fencing claimToken
  claimState = 'claimed';
  const claimRes = await svc.cleanupImage(TENANT_ID, cleanupId, true);
  assert.deepEqual(claimRes, { state: 'completed' });
  assert.deepEqual(removedFromStorage, [objPath]);
  assert.equal(rpcLog.length, 3);
  assert.equal(rpcLog[1].params.p_claim_token, rpcLog[2].params.p_claim_token);
});

test('MVP-15B.3-C: ambiguous image upload RPC result never triggers premature deletion & tenant allowlist restricts access', async () => {
  process.env.ASSISTED_CATALOG_EDIT_ENABLED = 'true';
  process.env.ASSISTANCE_GATEWAY_SECRET = SECRET;
  process.env.ASSISTED_CATALOG_EDIT_ALLOWED_TENANT_IDS = TENANT_ID;

  const cleaned: string[] = [];
  const ambigSupabase: any = {
    getAdminClient: () => ({
      rpc: async (fn: string) => {
        if (fn === 'authorize_assisted_catalog_edit_atomic') {
          return {
            data: [{
              session_id: '11111111-1111-4111-8111-111111111111',
              request_id: '22222222-2222-4222-8222-222222222222',
              tenant_id: TENANT_ID, tenant_name: 'T', tenant_slug: 't',
              store_id: STORE_ID, actor_platform_user_id: '33333333-3333-4333-8333-333333333333',
              approved_by_tenant_user_id: '44444444-4444-4444-8444-444444444444',
              granted_actions: ['catalog.image.upload'],
              expires_at: new Date(Date.now() + 600_000).toISOString(),
            }],
            error: null,
          };
        }
        if (fn === 'execute_assisted_catalog_edit_atomic') {
          throw new Error('504 Gateway Timeout: upstream still running');
        }
        return { data: null, error: null };
      },
      from: () => ({
        select() { return this; },
        eq() { return this; },
        maybeSingle: async () => ({ data: null, error: { code: '08006', message: 'connection failure' } }),
      }),
    }),
  };
  const stagedPath = `${TENANT_ID}/${PROD_ID}/ambig-1.png`;
  const ambigCtrl = new PlatformAssistedCatalogEditController(
    new PlatformAssistanceService(ambigSupabase),
    new PlatformAssistedCatalogConsentService(ambigSupabase),
    {
      get: async () => ({ id: PROD_ID, status: 'draft', image_path: null }),
      stageCatalogImage: async () => ({ stagedPath }),
      runCleanupForPath: async (_t: string, p: string) => { cleaned.push(p); return { cleanupPending: false }; },
    } as any,
    { getEntitlements: async () => ({ accessLevel: 'full', activeModules: ['catalog'] }) } as any,
    { getStatus: async () => ({ status: 'open' }) } as any,
    ambigSupabase,
  );
  const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]);
  await assert.rejects(
    () => ambigCtrl.uploadImage(
      { headers: { 'x-assistance-gateway-secret': SECRET, authorization: `Bearer ${TOKEN}`, 'x-idempotency-key': IDEM_KEY, 'x-expected-updated-at': '2026-11-24T10:00:00.000Z' } },
      PROD_ID,
      { buffer: pngHeader, originalname: 'foto.png', mimetype: 'image/png' },
    ),
    Error,
  );
  // Ambiguous result MUST NOT delete staged file immediately (delayed outbox handles it safely later)
  assert.deepEqual(cleaned, []);

  // Tenant allowlist denies non-allowlisted tenants even when ASSISTED_CATALOG_EDIT_ENABLED=true
  process.env.ASSISTED_CATALOG_EDIT_ALLOWED_TENANT_IDS = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  try {
    await assert.rejects(
      () => ambigCtrl.context({ headers: { 'x-assistance-gateway-secret': SECRET, authorization: `Bearer ${TOKEN}` } }),
      ForbiddenException,
    );
  } finally {
    delete process.env.ASSISTED_CATALOG_EDIT_ALLOWED_TENANT_IDS;
  }
});

test('Direct platform-owner catalog edit session: bypasses tenant approval while preserving AAL2, flag, allowlist and hashed handoff', async () => {
  const rpcCalls: Array<{ fn: string; params: Record<string, unknown> }> = [];
  const directSupabase: any = {
    getAdminClient: () => ({
      rpc: async (fn: string, params: Record<string, unknown>) => {
        rpcCalls.push({ fn, params });
        if (fn === 'start_direct_assisted_catalog_edit_atomic') {
          return {
            data: [{
              request_id: '22222222-2222-4222-8222-222222222222',
              session_id: '11111111-1111-4111-8111-111111111111',
              handoff_expires_at: new Date(Date.now() + 60_000).toISOString(),
              session_expires_at: new Date(Date.now() + 900_000).toISOString(),
              granted_actions: params.p_actions,
            }],
            error: null,
          };
        }
        if (fn === 'authorize_assisted_catalog_edit_atomic') {
          return {
            data: [{
              session_id: '11111111-1111-4111-8111-111111111111',
              request_id: '22222222-2222-4222-8222-222222222222',
              tenant_id: TENANT_ID,
              tenant_name: 'Tenant Direto',
              tenant_slug: 'tenant-direto',
              store_id: STORE_ID,
              actor_platform_user_id: '33333333-3333-4333-8333-333333333333',
              approved_by_tenant_user_id: null,
              granted_actions: ['catalog.product.update'],
              expires_at: new Date(Date.now() + 600_000).toISOString(),
            }],
            error: null,
          };
        }
        return { data: null, error: null };
      },
    }),
  };
  const service = new PlatformAssistedCatalogConsentService(directSupabase);
  const ownerActor: any = {
    platformUserId: '33333333-3333-4333-8333-333333333333',
    userId: 'u-owner',
    email: 'owner@pedehub.com',
    fullName: 'Owner',
    role: 'platform_owner',
    mfaEnforced: true,
    aal: 'aal2',
    isMfaVerified: true,
  };
  const payload = {
    tenantId: TENANT_ID,
    storeId: STORE_ID,
    impactScope: 'tenant_shared_catalog',
    reason: 'Ajuste emergencial de preços e itens do cardápio via suporte.',
    actions: ['catalog.product.update', 'catalog.variant.update'],
    durationMinutes: 15,
  };

  // Fail-closed when flag is off
  process.env.ASSISTED_CATALOG_EDIT_ENABLED = 'false';
  await assert.rejects(() => service.startDirectSession(ownerActor, payload, IDEM_KEY), ForbiddenException);

  // Fail-closed for AAL1 or non-owner
  process.env.ASSISTED_CATALOG_EDIT_ENABLED = 'true';
  await assert.rejects(() => service.startDirectSession({ ...ownerActor, aal: 'aal1' }, payload, IDEM_KEY), ForbiddenException);
  await assert.rejects(() => service.startDirectSession({ ...ownerActor, role: 'support' }, payload, IDEM_KEY), ForbiddenException);

  // Allowlist still enforced when configured
  process.env.ASSISTED_CATALOG_EDIT_ALLOWED_TENANT_IDS = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  try {
    await assert.rejects(() => service.startDirectSession(ownerActor, payload, IDEM_KEY), ForbiddenException);
  } finally {
    delete process.env.ASSISTED_CATALOG_EDIT_ALLOWED_TENANT_IDS;
  }

  // Happy path: starts direct session with hashed handoff (never plaintext)
  const started = await service.startDirectSession(ownerActor, payload, IDEM_KEY, 'corr-direct-1');
  assert.equal(started.requestId, '22222222-2222-4222-8222-222222222222');
  assert.equal(started.sessionId, '11111111-1111-4111-8111-111111111111');
  assert.match(started.handoffCode, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(started.grantedActions, payload.actions);

  const startCall = rpcCalls.find((c) => c.fn === 'start_direct_assisted_catalog_edit_atomic')!;
  assert.ok(startCall);
  assert.match(String(startCall.params.p_handoff_hash), /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(startCall.params).includes(started.handoffCode));

  // authorizeEditSession accepts null approved_by_tenant_user_id for direct sessions
  const ctx = await service.authorizeEditSession(TOKEN, 'catalog.product.update', 'corr-direct-2');
  assert.equal(ctx.approvedByTenantUserId, null);
  assert.equal(ctx.tenantId, TENANT_ID);
});

test('Direct Super Admin edit-gateway supports Menu Import (MVP-16G) and Modifier Rules (MVP-17.4) while blocking consented sessions', async () => {
  process.env.ASSISTED_CATALOG_EDIT_ENABLED = 'true';
  process.env.ASSISTANCE_GATEWAY_SECRET = SECRET;
  const GROUP_ID = 'ffffffff-0000-4000-8000-000000000010';
  const audits: any[] = [];

  const makeDirectSupabase = (approvedByTenantUserId: string | null): any => ({
    getAdminClient: () => ({
      rpc: async (fn: string) => {
        if (fn === 'authorize_assisted_catalog_edit_atomic') {
          return {
            data: [{
              session_id: '11111111-1111-4111-8111-111111111111',
              request_id: '22222222-2222-4222-8222-222222222222',
              tenant_id: TENANT_ID,
              tenant_name: 'Tenant Teste',
              tenant_slug: 'tenant-teste',
              store_id: STORE_ID,
              actor_platform_user_id: '33333333-3333-4333-8333-333333333333',
              approved_by_tenant_user_id: approvedByTenantUserId,
              granted_actions: ['catalog.product.update', 'catalog.modifier_group.update'],
              expires_at: new Date(Date.now() + 600_000).toISOString(),
            }],
            error: null,
          };
        }
        return { data: null, error: null };
      },
      from: (table: string) => ({
        select() { return this; },
        eq() { return this; },
        maybeSingle: async () => (table === 'platform_users' ? { data: { user_id: 'u-owner' }, error: null } : { data: null, error: null }),
        insert: async (row: unknown) => { audits.push({ table, row }); return { data: null, error: null }; },
      }),
    }),
  });

  const catalogStub: any = {
    listModifierGroupProducts: async (_t: string, id: string) => ({ groupId: id, items: [] }),
    reorderProductGroups: async (_t: string, id: string, groupIds: string[]) => ({ productId: id, groupIds }),
    linkGroupToPizza: async (_t: string, _u: string, pid: string, gid: string) => ({ productId: pid, groupId: gid }),
    cleanupStatus: async () => ({ pending: 0 }),
  };
  const menuImportStub: any = {
    getCapabilities: () => ({ xlsx: true, mediaAi: true }),
    listHistory: async () => ({ items: [] }),
    previewCsv: async () => ({ rows: [], mapping: {} }),
    previewMedia: async () => ({ rows: [], pizzas: [] }),
    commitImport: async () => ({ imported: 3 }),
  };
  const entitlements: any = { getEntitlements: async () => ({ accessLevel: 'full', activeModules: ['catalog'] }) };
  const operating: any = { getStatus: async () => ({ status: 'open' }) };
  const headers = {
    'x-assistance-gateway-secret': SECRET,
    authorization: `Bearer ${TOKEN}`,
    'x-idempotency-key': IDEM_KEY,
  };

  // Direct session: allowed + audited
  const directSb = makeDirectSupabase(null);
  const directCtrl = new PlatformAssistedCatalogEditController(
    new PlatformAssistanceService(directSb),
    new PlatformAssistedCatalogConsentService(directSb),
    catalogStub,
    entitlements,
    operating,
    directSb,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    menuImportStub,
  );

  assert.deepEqual(await directCtrl.read({ headers }, '/catalog/import/capabilities'), { xlsx: true, mediaAi: true });
  assert.deepEqual(await directCtrl.read({ headers }, `/catalog/modifier-groups/${GROUP_ID}/products`), { groupId: GROUP_ID, items: [] });
  assert.deepEqual(await directCtrl.read({ headers }, '/catalog/image-cleanup'), { pending: 0 });
  assert.deepEqual(await directCtrl.importPreview({ headers }, undefined), { rows: [], mapping: {} });
  assert.deepEqual(await directCtrl.importPreviewMedia({ headers }, undefined, 'true'), { rows: [], pizzas: [] });
  assert.deepEqual(await directCtrl.mutate({ headers }, { method: 'POST', endpoint: '/catalog/import/commit', payload: {} }), { imported: 3 });
  assert.deepEqual(await directCtrl.mutate({ headers }, { method: 'PUT', endpoint: `/catalog/products/${PROD_ID}/modifier-groups/reorder`, payload: { groupIds: [GROUP_ID] } }), { productId: PROD_ID, groupIds: [GROUP_ID] });
  assert.deepEqual(await directCtrl.mutate({ headers }, { method: 'POST', endpoint: `/catalog/modifier-groups/${GROUP_ID}/pizzas/${PROD_ID}`, payload: {} }), { productId: PROD_ID, groupId: GROUP_ID });
  assert.equal(audits.length, 3);

  // Consented session: blocked on menu import and image-cleanup
  const consentedSb = makeDirectSupabase('44444444-4444-4444-8444-444444444444');
  const consentedCtrl = new PlatformAssistedCatalogEditController(
    new PlatformAssistanceService(consentedSb),
    new PlatformAssistedCatalogConsentService(consentedSb),
    catalogStub,
    entitlements,
    operating,
    consentedSb,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    menuImportStub,
  );
  await assert.rejects(() => consentedCtrl.read({ headers }, '/catalog/image-cleanup'), ForbiddenException);
  await assert.rejects(() => consentedCtrl.importPreview({ headers }, undefined), ForbiddenException);
  await assert.rejects(() => consentedCtrl.mutate({ headers }, { method: 'POST', endpoint: '/catalog/import/commit', payload: {} }), ForbiddenException);
  // Tenant-wide catalog organization is not part of either assisted allowlist.
  for (const controller of [directCtrl, consentedCtrl]) {
    await assert.rejects(() => controller.read({ headers }, '/catalog/organization?section=categories'), ForbiddenException);
    for (const endpoint of ['/catalog/organization/reorder', '/catalog/organization/action', '/catalog/organization/actions']) {
      await assert.rejects(() => controller.mutate({ headers }, { method: 'POST', endpoint, payload: {} }), ForbiddenException);
    }
  }
  assert.equal(audits.length, 3);

});

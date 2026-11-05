// API Core Guards & Decorators - Unit Tests (Node.js built-in test runner, CommonJS)
/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
import assert from 'node:assert/strict';
import { test } from 'node:test';

// Minimal Reflect.metadata polyfill (NestJS requires reflect-metadata)
require('reflect-metadata');

// Import compiled guards and decorators
const { AuthGuard } = require('./core/guards/auth.guard.js');
const { TenantGuard } = require('./core/guards/tenant.guard.js');
const { StoreGuard } = require('./core/guards/store.guard.js');
const { PERMISSIONS_KEY, RequirePermissions } = require('./core/guards/permissions.guard.js');
const { MODULE_KEY, RequireModule, EntitlementsGuard } = require('./core/guards/entitlements.guard.js');
// Use an alias to avoid collision with DOM's global Permissions interface
const { Permissions: AppPermissions } = require('@saas/permissions');

test('EntitlementsGuard rejects catalog when the active plan lacks the module', async () => {
  const admin = { from: () => ({ select() { return this; }, eq() { return this; }, single: async () => ({ data: { plans: { plan_entitlements: [{ modules: { key: 'core_saas' } }] } }, error: null }) }) };
  const guard = new EntitlementsGuard({ getAllAndOverride: () => 'catalog' }, { getAdminClient: () => admin });
  const context = { getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => ({ tenant: { id: 'tenant-1' } }) }) };
  await assert.rejects(() => guard.canActivate(context), (error: any) => error.status === 403);
});

test('AuthGuard - rejects missing Authorization header', async () => {
  const mockSupabase = { validateUserToken: async () => null };
  const guard = new AuthGuard(mockSupabase);
  const mockContext = {
    switchToHttp: () => ({
      getRequest: () => ({ headers: {} }),
    }),
  };

  await assert.rejects(
    async () => guard.canActivate(mockContext),
    (err: any) => {
      assert.equal(err.status, 401);
      return true;
    }
  );
});

test('AuthGuard - rejects bearer token that fails Supabase validation', async () => {
  const mockSupabase = { validateUserToken: async () => null };
  const guard = new AuthGuard(mockSupabase);
  const mockContext = {
    switchToHttp: () => ({
      getRequest: () => ({ headers: { authorization: 'Bearer invalid-token' } }),
    }),
  };

  await assert.rejects(
    async () => guard.canActivate(mockContext),
    (err: any) => {
      assert.equal(err.status, 401);
      return true;
    }
  );
});

test('TenantGuard - rejects request with no x-tenant-id header', async () => {
  const mockSupabase = { getAdminClient: () => ({}) };
  const guard = new TenantGuard(mockSupabase);
  const mockContext = {
    switchToHttp: () => ({
      getRequest: () => ({
        user: { id: 'user-uuid-123' },
        headers: {},
        params: {},
      }),
    }),
  };

  await assert.rejects(
    async () => guard.canActivate(mockContext),
    (err: any) => {
      assert.equal(err.status, 400);
      return true;
    }
  );
});

test('TenantGuard - rejects request where user is not a member of the tenant', async () => {
  const mockAdmin = {
    from: () => ({
      select: () => ({
        eq: function() { return this; },
        single: async () => ({ data: null, error: { message: 'Not found' } }),
      }),
    }),
  };
  const mockSupabase = { getAdminClient: () => mockAdmin };
  const guard = new TenantGuard(mockSupabase);
  const mockContext = {
    switchToHttp: () => ({
      getRequest: () => ({
        user: { id: 'user-uuid-123' },
        headers: { 'x-tenant-id': 'tenant-uuid-456' },
        params: {},
      }),
    }),
  };

  await assert.rejects(
    async () => guard.canActivate(mockContext),
    (err: any) => {
      assert.equal(err.status, 403);
      return true;
    }
  );
});

test('StoreGuard rejects a tenant member without an active store membership', async () => {
  const admin = {
    from: (table: string) => ({
      select() { return this; },
      eq() { return this; },
      single: async () => ({ data: { id: 'store-1', tenant_id: 'tenant-1', status: 'active' }, error: null }),
      maybeSingle: async () => ({ data: null, error: null }),
      table,
    }),
  };
  const guard = new StoreGuard({ getAdminClient: () => admin });
  const request = { user: { id: 'user-1' }, tenant: { id: 'tenant-1', role: 'manager' }, headers: { 'x-store-id': 'store-1' }, params: {} };
  await assert.rejects(() => guard.canActivate({ switchToHttp: () => ({ getRequest: () => request }) }), (error: any) => error.status === 403);
});

test('RequirePermissions - sets metadata correctly on handler', () => {
  class TestController {}
  const handler = function testHandler() {};
  RequirePermissions(AppPermissions.STORE_CREATE, AppPermissions.STORE_VIEW)(
    TestController.prototype,
    'handle',
    { value: handler }
  );
  const metadata = Reflect.getMetadata(PERMISSIONS_KEY, handler);
  assert.deepEqual(metadata, [AppPermissions.STORE_CREATE, AppPermissions.STORE_VIEW]);
});

test('RequireModule - sets module key metadata correctly on handler', () => {
  const handler = function kdsHandler() {};
  RequireModule('kds')(null, 'handle', { value: handler });
  const metadata = Reflect.getMetadata(MODULE_KEY, handler);
  assert.equal(metadata, 'kds');
});

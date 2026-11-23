import assert from 'node:assert/strict';
import { test } from 'node:test';
import 'reflect-metadata';
import { EntitlementsService } from './modules/entitlements/entitlements.service.js';
import { EntitlementsGuard } from './core/guards/entitlements.guard.js';
import { SupportService } from './modules/support/support.service.js';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';

// Simulates a PostgREST result while recording the requested embed syntax.
// The real database has both current and scheduled FKs to plans/plan_versions.
function mockAdminClient(subscriptionResult: { data: any; error: any }) {
  const selects: Array<{ table: string; columns: string }> = [];
  const db: any = {
    from(table: string) {
      const chain: any = {
        select(columns: string) {
          selects.push({ table, columns });
          return chain;
        },
        eq() { return chain; },
        neq() { return chain; },
        order() { return chain; },
        limit() { return chain; },
        maybeSingle: async () => table === 'subscriptions'
          ? subscriptionResult
          : { data: null, error: null },
        then(resolve: any, reject?: any) {
          return Promise.resolve({ data: [], count: 0, error: null }).then(resolve, reject);
        },
      };
      return chain;
    },
  };
  return { db, selects };
}

function assertCurrentPlanRelationships(columns: string) {
  assert.ok(
    columns.includes('plans:plans!subscriptions_plan_id_fkey!inner('),
    'Current subscription plan FK must be unambiguous',
  );
  assert.ok(
    columns.includes('plan_versions:plan_versions!subscriptions_plan_version_id_fkey('),
    'Current subscription plan version FK must be unambiguous',
  );
  assert.ok(!columns.includes('subscriptions_scheduled_plan_id_fkey'));
  assert.ok(!columns.includes('subscriptions_scheduled_plan_version_id_fkey'));
}

test('MVP-15 tenant entitlements: active Enterprise subscription retains its module access', async () => {
  const { db, selects } = mockAdminClient({
    data: {
      id: 'subscription-active',
      status: 'active',
      plan_id: 'plan-enterprise',
      plan_version_id: 'plan-version-current',
      trial_ends_at: null,
      grace_ends_at: null,
      current_period_end: null,
      custom_limits: {},
      plans: { code: 'enterprise', name: 'Plano Enterprise' },
      plan_versions: {
        id: 'plan-version-current',
        version: 1,
        module_keys: ['core_saas', 'catalog', 'orders', 'finance', 'crm_loyalty'],
        limits: {},
      },
    },
    error: null,
  });
  const service = new EntitlementsService({ getAdminClient: () => db } as any);
  const result = await service.getEntitlements(TENANT_ID);

  assert.equal(result.planCode, 'enterprise');
  assert.equal(result.subscriptionStatus, 'active');
  assert.equal(result.accessLevel, 'full');
  assert.ok(result.activeModules.includes('catalog'));
  assert.ok(result.activeModules.includes('orders'));
  assert.ok(result.activeModules.includes('finance'));
  assert.ok(result.activeModules.includes('crm_loyalty'));
  const subscriptionSelect = selects.find((item) => item.table === 'subscriptions');
  assert.ok(subscriptionSelect);
  assertCurrentPlanRelationships(subscriptionSelect.columns);
});

test('MVP-15 tenant entitlements: PostgREST errors must not impersonate a canceled plan', async () => {
  const { db } = mockAdminClient({
    data: null,
    error: { code: 'PGRST201', message: 'Multiple foreign keys found' },
  });
  const service = new EntitlementsService({ getAdminClient: () => db } as any);
  await assert.rejects(
    () => service.getEntitlements(TENANT_ID),
    (error: any) => error.status === 500 && /assinatura/.test(error.message),
  );
});

test('MVP-15 tenant Billing: subscription overview selects current, not scheduled, FKs', async () => {
  const { db, selects } = mockAdminClient({
    data: null,
    error: { code: 'PGRST201', message: 'Multiple foreign keys found' },
  });
  const service = new SupportService({ getAdminClient: () => db } as any, {} as any);

  await assert.rejects(
    () => service.getTenantSubscriptionOverview(TENANT_ID),
    (error: any) => error.status === 500 && /assinatura/.test(error.message),
  );
  const subscriptionSelect = selects.find((item) => item.table === 'subscriptions');
  assert.ok(subscriptionSelect);
  assertCurrentPlanRelationships(subscriptionSelect.columns);
});

test('MVP-15 API guard: authorized Enterprise modules stay accessible through the active-plan FK', async () => {
  const { db, selects } = mockAdminClient({
    data: {
      id: 'subscription-active',
      status: 'active',
      trial_ends_at: null,
      grace_ends_at: null,
      plans: { code: 'enterprise', plan_entitlements: [] },
      plan_versions: { module_keys: ['core_saas', 'catalog', 'orders'] },
    },
    error: null,
  });
  const guard = new EntitlementsGuard(
    { getAllAndOverride: () => 'catalog' } as any,
    { getAdminClient: () => db } as any,
  );
  const context: any = {
    getHandler: () => () => undefined,
    getClass: () => class TenantController {},
    switchToHttp: () => ({ getRequest: () => ({ tenant: { id: TENANT_ID } }) }),
  };

  assert.equal(await guard.canActivate(context), true);
  const subscriptionSelect = selects.find((item) => item.table === 'subscriptions');
  assert.ok(subscriptionSelect);
  assertCurrentPlanRelationships(subscriptionSelect.columns);
});

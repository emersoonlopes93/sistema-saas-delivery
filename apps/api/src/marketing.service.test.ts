import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Permissions } from '@saas/permissions';
import { evaluateCouponPolicy, hashCustomerPhone, type CouponPolicyRow } from './modules/marketing/coupon-engine.js';
import { MarketingService } from './modules/marketing/marketing.service.js';
import { MarketingController } from './modules/marketing/marketing.controller.js';
import { EntitlementsGuard, MODULE_KEY } from './core/guards/entitlements.guard.js';
import { PermissionsGuard, PERMISSIONS_KEY } from './core/guards/permissions.guard.js';

function makeCouponRow(overrides: Partial<CouponPolicyRow> = {}): CouponPolicyRow {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    code: 'BEMVINDO10',
    name: 'Boas-vindas 10%',
    discount_type: 'percentage',
    discount_value: 10,
    max_discount_cents: 1500,
    min_order_cents: 3000,
    applies_to_fulfillment: 'both',
    first_order_only: false,
    max_total_uses: null,
    max_uses_per_customer: null,
    eligible_product_ids: [],
    eligible_category_ids: [],
    starts_at: null,
    expires_at: null,
    active: true,
    ...overrides,
  };
}

function makeQueryBuilder(result: { data: any; error: any; count?: number | null }) {
  const builder: any = {
    select: () => builder,
    insert: () => builder,
    update: () => builder,
    upsert: () => builder,
    eq: () => builder,
    neq: () => builder,
    in: () => builder,
    or: () => builder,
    gte: () => builder,
    lte: () => builder,
    lt: () => builder,
    order: () => builder,
    limit: () => builder,
    maybeSingle: async () => result,
    single: async () => result,
    then: (resolve: (val: any) => void) => resolve(result),
  };
  return builder;
}

test('evaluateCouponPolicy calculates percentage discount with max cap and fixed discount capped at subtotal', () => {
  const pct = evaluateCouponPolicy({
    coupon: makeCouponRow({ discount_type: 'percentage', discount_value: 20, max_discount_cents: 1200 }),
    code: 'bemvindo10',
    fulfillmentType: 'delivery',
    items: [{ productId: 'p1', categoryId: 'c1', lineTotalCents: 10000 }],
    totalUsesCount: 0,
    customerUsesCount: 0,
    customerPriorValidOrdersCount: 0,
    hasIdentifiableCustomer: true,
  });
  assert.equal(pct.valid, true);
  assert.equal(pct.discountCents, 1200);

  const fixed = evaluateCouponPolicy({
    coupon: makeCouponRow({ discount_type: 'fixed', discount_value: 5000, max_discount_cents: null }),
    code: 'BEMVINDO10',
    fulfillmentType: 'pickup',
    items: [{ productId: 'p1', categoryId: 'c1', lineTotalCents: 3500 }],
    totalUsesCount: 0,
    customerUsesCount: 0,
    customerPriorValidOrdersCount: 0,
    hasIdentifiableCustomer: true,
  });
  assert.equal(fixed.valid, true);
  assert.equal(fixed.discountCents, 3500);
});

test('evaluateCouponPolicy rejects expired, inactive, min order, global limit, per-customer limit and first-order rules', () => {
  const now = new Date('2026-11-14T12:00:00.000Z');

  assert.equal(
    evaluateCouponPolicy({
      coupon: null,
      code: 'INEXISTENTE',
      fulfillmentType: 'delivery',
      items: [{ productId: 'p1', lineTotalCents: 5000 }],
      totalUsesCount: 0,
      customerUsesCount: 0,
      customerPriorValidOrdersCount: 0,
      hasIdentifiableCustomer: false,
      now,
    }).valid,
    false,
  );

  assert.equal(
    evaluateCouponPolicy({
      coupon: makeCouponRow({ expires_at: '2026-11-14T11:59:00.000Z' }),
      code: 'BEMVINDO10',
      fulfillmentType: 'delivery',
      items: [{ productId: 'p1', lineTotalCents: 5000 }],
      totalUsesCount: 0,
      customerUsesCount: 0,
      customerPriorValidOrdersCount: 0,
      hasIdentifiableCustomer: false,
      now,
    }).valid,
    false,
  );

  assert.equal(
    evaluateCouponPolicy({
      coupon: makeCouponRow({ min_order_cents: 6000 }),
      code: 'BEMVINDO10',
      fulfillmentType: 'delivery',
      items: [{ productId: 'p1', lineTotalCents: 5000 }],
      totalUsesCount: 0,
      customerUsesCount: 0,
      customerPriorValidOrdersCount: 0,
      hasIdentifiableCustomer: false,
      now,
    }).valid,
    false,
  );

  assert.equal(
    evaluateCouponPolicy({
      coupon: makeCouponRow({ max_total_uses: 10 }),
      code: 'BEMVINDO10',
      fulfillmentType: 'delivery',
      items: [{ productId: 'p1', lineTotalCents: 5000 }],
      totalUsesCount: 10,
      customerUsesCount: 0,
      customerPriorValidOrdersCount: 0,
      hasIdentifiableCustomer: true,
      now,
    }).valid,
    false,
  );

  assert.equal(
    evaluateCouponPolicy({
      coupon: makeCouponRow({ max_uses_per_customer: 1 }),
      code: 'BEMVINDO10',
      fulfillmentType: 'delivery',
      items: [{ productId: 'p1', lineTotalCents: 5000 }],
      totalUsesCount: 1,
      customerUsesCount: 1,
      customerPriorValidOrdersCount: 1,
      hasIdentifiableCustomer: true,
      now,
    }).valid,
    false,
  );

  assert.equal(
    evaluateCouponPolicy({
      coupon: makeCouponRow({ first_order_only: true }),
      code: 'BEMVINDO10',
      fulfillmentType: 'delivery',
      items: [{ productId: 'p1', lineTotalCents: 5000 }],
      totalUsesCount: 0,
      customerUsesCount: 0,
      customerPriorValidOrdersCount: 2,
      hasIdentifiableCustomer: true,
      now,
    }).valid,
    false,
  );

  assert.equal(
    evaluateCouponPolicy({
      coupon: makeCouponRow({ first_order_only: true }),
      code: 'BEMVINDO10',
      fulfillmentType: 'delivery',
      items: [{ productId: 'p1', lineTotalCents: 5000 }],
      totalUsesCount: 0,
      customerUsesCount: 0,
      customerPriorValidOrdersCount: 0,
      hasIdentifiableCustomer: false,
      now,
    }).valid,
    false,
  );
});

test('hashCustomerPhone normalizes phone digits consistently', () => {
  const h1 = hashCustomerPhone('(11) 99999-8888');
  const h2 = hashCustomerPhone('11999998888');
  assert.ok(h1);
  assert.equal(h1, h2);
  assert.equal(hashCustomerPhone('123'), null);
});

test('MarketingService.createCoupon throws ConflictException on duplicate code in store', async () => {
  const supabase = {
    getAdminClient: () => ({
      from: (table: string) => {
        if (table === 'coupons') {
          return makeQueryBuilder({
            data: null,
            error: { code: '23505', message: 'duplicate key value violates unique constraint' },
          });
        }
        throw new Error(`Unexpected table ${table}`);
      },
    }),
  } as any;

  const service = new MarketingService(supabase);
  await assert.rejects(
    () =>
      service.createCoupon('ten-1', 'sto-1', 'usr-1', {
        code: 'DUPLICADO',
        name: 'Cupom Duplicado',
        discountType: 'fixed',
        discountValue: 1000,
        minOrderCents: 0,
        appliesToFulfillment: 'both',
        firstOrderOnly: false,
        eligibleProductIds: [],
        eligibleCategoryIds: [],
        active: true,
      }),
    ConflictException,
  );
});

test('MarketingService.getCustomerWallet enforces tenant and store isolation', async () => {
  const supabase = {
    getAdminClient: () => ({
      from: (table: string) => {
        if (table === 'customers') {
          return makeQueryBuilder({ data: null, error: null });
        }
        throw new Error(`Unexpected table ${table}`);
      },
    }),
  } as any;

  const service = new MarketingService(supabase);
  await assert.rejects(
    () => service.getCustomerWallet('ten-1', 'sto-1', '22222222-2222-4222-8222-222222222222'),
    NotFoundException,
  );
});

test('MarketingService.accrueOrderLoyalty and reverseOrderLoyalty invoke expected RPCs', async () => {
  const calls: Array<{ fn: string; args: any }> = [];
  const supabase = {
    getAdminClient: () => ({
      rpc: async (fn: string, args: any) => {
        calls.push({ fn, args });
        return { data: { ok: true }, error: null };
      },
    }),
  } as any;

  const service = new MarketingService(supabase);
  await service.accrueOrderLoyalty('ten-1', 'sto-1', 'ord-1', 'usr-1');
  await service.reverseOrderLoyalty('ten-1', 'sto-1', 'ord-1', 'usr-1', 'cancel');

  assert.equal(calls.length, 2);
  assert.equal(calls[0].fn, 'accrue_order_loyalty');
  assert.equal(calls[0].args.p_order_id, 'ord-1');
  assert.equal(calls[1].fn, 'reverse_order_loyalty');
  assert.equal(calls[1].args.p_reason, 'cancel');
});

test('MarketingController enforces crm_loyalty entitlement and orders dependency + RBAC permissions', async () => {
  const reflector = new Reflector();
  assert.equal(reflector.get(MODULE_KEY, MarketingController), 'crm_loyalty');

  const makeSupabaseForModules = (keys: string[]) =>
    ({
      getAdminClient: () => ({
        from: (table: string) => {
          if (table === 'subscription_addons') {
            return makeQueryBuilder({ data: [], error: null });
          }
          if (table === 'subscriptions') {
            return makeQueryBuilder({
              data: {
                id: 'sub-1',
                status: 'active',
                plans: {
                  code: 'enterprise',
                  plan_entitlements: keys.map((key) => ({ modules: { key } })),
                },
              },
              error: null,
            });
          }
          throw new Error(`Unexpected table ${table}`);
        },
      }),
    }) as any;

  const createContext = (role: string | undefined, handler: any) =>
    ({
      getClass: () => MarketingController,
      getHandler: () => handler,
      switchToHttp: () => ({
        getRequest: () => ({
          tenant: { id: 'ten-1', role },
        }),
      }),
    }) as any;

  await assert.rejects(
    () =>
      new EntitlementsGuard(reflector, makeSupabaseForModules(['orders'])).canActivate(
        createContext(undefined, MarketingController.prototype.overview),
      ),
    ForbiddenException,
  );
  await assert.rejects(
    () =>
      new EntitlementsGuard(reflector, makeSupabaseForModules(['crm_loyalty'])).canActivate(
        createContext(undefined, MarketingController.prototype.overview),
      ),
    ForbiddenException,
  );
  assert.equal(
    await new EntitlementsGuard(
      reflector,
      makeSupabaseForModules(['orders', 'crm_loyalty']),
    ).canActivate(createContext(undefined, MarketingController.prototype.overview)),
    true,
  );

  const permissionsGuard = new PermissionsGuard(reflector);
  assert.deepEqual(
    reflector.get(PERMISSIONS_KEY, MarketingController.prototype.createCoupon),
    [Permissions.CRM_MANAGE],
  );
  assert.throws(
    () =>
      permissionsGuard.canActivate(
        createContext(
          'cashier',
          MarketingController.prototype.createCoupon,
        ),
      ),
    ForbiddenException,
  );
  assert.equal(
    permissionsGuard.canActivate(
      createContext(
        'manager',
        MarketingController.prototype.createCoupon,
      ),
    ),
    true,
  );
});

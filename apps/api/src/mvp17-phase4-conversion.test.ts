import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ForbiddenException, HttpException } from '@nestjs/common';
import { Permissions } from '@saas/permissions';
import { CommercialScopeService } from './modules/catalog/commercial-scope.js';
import { ConversionController } from './modules/conversion/conversion.controller.js';
import { PERMISSIONS_KEY } from './core/guards/permissions.guard.js';
import { ConversionService } from './modules/conversion/conversion.service.js';
import { PublicConversionRateGuard } from './modules/conversion/public-conversion.controller.js';
import { UnconfiguredGeocodingProvider } from './modules/orders/geocoding.provider.js';
import { OrdersService } from './modules/orders/orders.service.js';

const T = '11111111-1111-4111-8111-111111111111';
const S1 = '22222222-2222-4222-8222-222222222221';
const S2 = '22222222-2222-4222-8222-222222222222';
const USER_MGR = '33333333-3333-4333-8333-333333333331';
const CAT_BURGER = '44444444-4444-4444-8444-444444444441';
const CAT_DRINK = '44444444-4444-4444-8444-444444444442';
const P_BURGER = '55555555-5555-4555-8555-555555555551';
const P_DOUBLE_BURGER = '55555555-5555-4555-8555-555555555552';
const P_SODA = '55555555-5555-4555-8555-555555555553';
const P_COMBO = '55555555-5555-4555-8555-555555555554';
const P_CO_FRIES = '55555555-5555-4555-8555-555555555555';
const P_UNAVAIL = '55555555-5555-4555-8555-555555555556';
const V_BURGER = '66666666-6666-4666-8666-666666666661';
const V_DOUBLE = '66666666-6666-4666-8666-666666666662';
const V_SODA = '66666666-6666-4666-8666-666666666663';
const V_COMBO = '66666666-6666-4666-8666-666666666664';
const V_FRIES = '66666666-6666-4666-8666-666666666665';
const MG_SAUCE = '77777777-7777-4777-8777-777777777771';
const MG_MANDATORY = '77777777-7777-4777-8777-777777777772';
const MO_COMPAT = '88888888-8888-4888-8888-888888888881';
const MO_INCOMPAT = '88888888-8888-4888-8888-888888888882';
const RULE_UPSELL = '99999999-9999-4999-8999-999999999991';
const RULE_CROSS = '99999999-9999-4999-8999-999999999992';
const RULE_UNAVAIL = '99999999-9999-4999-8999-999999999993';
const RULE_COMBO = '99999999-9999-4999-8999-999999999994';
const ZONE_FREE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';

function createTableBuilder(rowsFn: (filters: Record<string, any>) => any[], upsertCapture?: (table: string, rows: any) => void, tableName = '') {
  const filters: Record<string, any> = {};
  const chain: any = {
    select() { return chain; },
    eq(col: string, val: any) { filters[`eq:${col}`] = val; return chain; },
    in(col: string, vals: any[]) { filters[`in:${col}`] = vals; return chain; },
    order() { return chain; },
    upsert(payload: any) {
      upsertCapture?.(tableName, payload);
      return Promise.resolve({ data: payload, error: null });
    },
    delete() { return chain; },
    maybeSingle: async () => ({ data: rowsFn(filters)[0] ?? null, error: null }),
    then: (res: any) => Promise.resolve({ data: rowsFn(filters), error: null }).then(res),
  };
  return chain;
}

test('ConversionService evaluates upsell replace modifier compatibility, combo targets, co-purchase fallback and anti-repetition', async () => {
  const activeRules = [
    {
      id: RULE_UPSELL,
      kind: 'upsell',
      placement: 'product_detail',
      priority: 10,
      trigger_product_id: P_BURGER,
      trigger_variant_id: V_BURGER,
      trigger_category_id: null,
      trigger_cart_product_ids: [],
      trigger_min_cart_cents: null,
      trigger_max_cart_cents: null,
      target_product_id: P_DOUBLE_BURGER,
      target_variant_id: V_DOUBLE,
      action_mode: 'replace',
      preserve_modifiers: true,
      headline: 'Suba para o Duplo!',
    },
    {
      id: RULE_UNAVAIL,
      kind: 'cross_sell',
      placement: 'product_detail',
      priority: 20,
      trigger_product_id: P_BURGER,
      trigger_variant_id: null,
      trigger_category_id: null,
      trigger_cart_product_ids: [],
      trigger_min_cart_cents: null,
      trigger_max_cart_cents: null,
      target_product_id: P_UNAVAIL,
      target_variant_id: null,
      action_mode: 'add',
      preserve_modifiers: false,
      headline: 'Indisponível',
    },
    {
      id: RULE_COMBO,
      kind: 'upsell',
      placement: 'product_detail',
      priority: 30,
      trigger_product_id: null,
      trigger_variant_id: null,
      trigger_category_id: CAT_BURGER,
      trigger_cart_product_ids: [],
      trigger_min_cart_cents: null,
      trigger_max_cart_cents: null,
      target_product_id: P_COMBO,
      target_variant_id: null,
      action_mode: 'replace',
      preserve_modifiers: true,
      headline: 'Monte em combo',
    },
  ];

  const mockDb = {
    rpc: async (fn: string, args: any) => {
      if (fn === 'conversion_rules_for_store') {
        return { data: activeRules.filter((r) => r.placement === args.p_placement), error: null };
      }
      if (fn === 'combo_storefront_summary') {
        return {
          data: [{ productId: P_COMBO, variantId: V_COMBO, version: 2, minPriceCents: 3800, referenceCents: 4600, savingsCents: 800 }],
          error: null,
        };
      }
      if (fn === 'conversion_co_purchase_candidates') {
        assert.equal(args.p_exclude_product_ids.includes(P_DOUBLE_BURGER), true);
        const candidates = [{ product_id: P_CO_FRIES, co_orders: 5, total_qty: 7 }].filter(
          (c) => !args.p_exclude_product_ids.includes(c.product_id),
        );
        return { data: candidates, error: null };
      }
      return { data: null, error: null };
    },
    from: (table: string) =>
      createTableBuilder((filters) => {
        const ids: string[] | undefined = filters['in:id'] ?? filters['in:product_id'] ?? filters['in:group_id'];
        if (table === 'catalog_products') {
          const all = [
            { id: P_BURGER, name: 'Burger', category_id: CAT_BURGER, status: 'active', product_kind: 'simple', image_path: null },
            { id: P_DOUBLE_BURGER, name: 'Double Burger', category_id: CAT_BURGER, status: 'active', product_kind: 'simple', image_path: null },
            { id: P_COMBO, name: 'Combo Burger', category_id: CAT_BURGER, status: 'draft', product_kind: 'combo', image_path: null },
            { id: P_CO_FRIES, name: 'Batata Frita', category_id: CAT_BURGER, status: 'active', product_kind: 'simple', image_path: null },
            { id: P_UNAVAIL, name: 'Sem Estoque', category_id: CAT_BURGER, status: 'active', product_kind: 'simple', image_path: null },
          ];
          return ids ? all.filter((r) => ids.includes(r.id)) : all;
        }
        if (table === 'catalog_categories') {
          return [{ id: CAT_BURGER, active: true }, { id: CAT_DRINK, active: true }];
        }
        if (table === 'catalog_variants') {
          const all = [
            { id: V_DOUBLE, product_id: P_DOUBLE_BURGER, name: 'Duplo', price_cents: 3200, active: true, position: 0 },
            { id: V_FRIES, product_id: P_CO_FRIES, name: 'Média', price_cents: 1200, active: true, position: 0 },
          ];
          return ids ? all.filter((v) => ids.includes(v.product_id)) : all;
        }
        if (table === 'catalog_store_variants') {
          const all = [
            { product_id: P_DOUBLE_BURGER, variant_id: V_DOUBLE, available: true, price_override_cents: 2990 },
            { product_id: P_CO_FRIES, variant_id: V_FRIES, available: true, price_override_cents: null },
          ];
          return ids ? all.filter((sv) => ids.includes(sv.product_id)) : all;
        }
        if (table === 'catalog_product_groups') {
          return [{ product_id: P_DOUBLE_BURGER, group_id: MG_SAUCE }];
        }
        if (table === 'catalog_modifier_groups') {
          return [{ id: MG_SAUCE, min_quantity: 0, max_quantity: 2, active: true }];
        }
        if (table === 'catalog_modifier_options') {
          return [{ id: MO_COMPAT, group_id: MG_SAUCE, active: true }];
        }
        return [];
      }),
    storage: { from: () => ({ createSignedUrls: async () => ({ data: [], error: null }) }) },
  };

  const service = new ConversionService(
    { getAdminClient: () => mockDb } as any,
    { resolve: async () => ({ tenant: { id: T }, store: { id: S1 } }) } as any,
    { assertTenantWide: async () => {}, assertStoreScope: async () => {} } as any,
  );

  // 1) Compatível totalmente preservado (sem perda de complementos)
  const preserved = await service.getPublicRecommendations('t', 's', {
    placement: 'product_detail',
    productId: P_BURGER,
    variantId: V_BURGER,
    selectedModifierOptionIds: [MO_COMPAT],
    cartItems: [],
    cartSubtotalCents: 0,
    dismissedProductIds: [],
  });
  assert.equal(preserved.items.length, 3);
  assert.equal(preserved.items[0].productId, P_DOUBLE_BURGER);
  assert.equal(preserved.items[0].priceCents, 2990);
  assert.equal(preserved.items[0].originalPriceCents, 3200);
  assert.equal(preserved.items[0].modifierCompatibility.status, 'preserved');
  assert.equal(preserved.items[0].modifierCompatibility.requiresConfirmation, false);
  assert.deepEqual(preserved.items[0].modifierCompatibility.preservedOptionIds, [MO_COMPAT]);
  assert.equal(preserved.items[1].productKind, 'combo');
  assert.equal(preserved.items[1].requiresConfiguration, true);
  assert.equal(preserved.items[2].sourceKind, 'co_purchase');
  assert.equal(preserved.items[2].productId, P_CO_FRIES);

  // 2) Complemento incompatível exige confirmação e informa descartados
  const partialLoss = await service.getPublicRecommendations('t', 's', {
    placement: 'product_detail',
    productId: P_BURGER,
    variantId: V_BURGER,
    selectedModifierOptionIds: [MO_COMPAT, MO_INCOMPAT],
    cartItems: [],
    cartSubtotalCents: 0,
    dismissedProductIds: [P_CO_FRIES],
  });
  assert.equal(partialLoss.items[0].modifierCompatibility.status, 'partial_loss');
  assert.equal(partialLoss.items[0].modifierCompatibility.requiresConfirmation, true);
  assert.deepEqual(partialLoss.items[0].modifierCompatibility.droppedOptionIds, [MO_INCOMPAT]);
  // Batata dispensada não reaparece
  assert.equal(partialLoss.items.some((i) => i.productId === P_CO_FRIES), false);
});

test('ConversionService cart placement returns real cashback, explicit coupon and free zone incentives only when configured', async () => {
  let enableBenefits = true;

  const mockDb = {
    rpc: async (fn: string) => {
      if (fn === 'conversion_rules_for_store') {
        return {
          data: [
            {
              id: RULE_CROSS,
              kind: 'cross_sell',
              placement: 'cart',
              priority: 5,
              trigger_product_id: null,
              trigger_variant_id: null,
              trigger_category_id: CAT_BURGER,
              trigger_cart_product_ids: [],
              trigger_min_cart_cents: 2000,
              trigger_max_cart_cents: null,
              target_product_id: P_SODA,
              target_variant_id: V_SODA,
              action_mode: 'add',
              preserve_modifiers: false,
              headline: 'Leve uma bebida!',
            },
          ],
          error: null,
        };
      }
      if (fn === 'combo_storefront_summary') return { data: [], error: null };
      if (fn === 'conversion_co_purchase_candidates') return { data: [], error: null };
      return { data: null, error: null };
    },
    from: (table: string) =>
      createTableBuilder((filters) => {
        const ids: string[] | undefined = filters['in:id'] ?? filters['in:product_id'];
        if (table === 'catalog_products') {
          const all = [
            { id: P_BURGER, name: 'Burger', category_id: CAT_BURGER, status: 'active', product_kind: 'simple', image_path: null },
            { id: P_SODA, name: 'Refrigerante', category_id: CAT_DRINK, status: 'active', product_kind: 'simple', image_path: null },
          ];
          return ids ? all.filter((r) => ids.includes(r.id)) : all;
        }
        if (table === 'catalog_categories') return [{ id: CAT_BURGER, active: true }, { id: CAT_DRINK, active: true }];
        if (table === 'catalog_variants') return [{ id: V_SODA, product_id: P_SODA, name: 'Lata', price_cents: 700, active: true, position: 0 }];
        if (table === 'catalog_store_variants') return [{ product_id: P_SODA, variant_id: V_SODA, available: true, price_override_cents: null }];
        if (table === 'catalog_product_groups') return [{ product_id: P_SODA, group_id: MG_MANDATORY }];
        if (table === 'catalog_modifier_groups') return [{ id: MG_MANDATORY, min_quantity: 1, max_quantity: 1, active: true }];
        if (table === 'catalog_modifier_options') return [{ id: MO_COMPAT, group_id: MG_MANDATORY, active: true }];
        if (table === 'cashback_settings') {
          return enableBenefits ? [{ enabled: true, percent_bps: 500, min_order_cents: 4000 }] : [{ enabled: false, percent_bps: 0, min_order_cents: 0 }];
        }
        if (table === 'coupons') {
          return enableBenefits ? [{ code: 'GANHE10', min_order_cents: 5000, starts_at: null, expires_at: null, active: true }] : [];
        }
        if (table === 'delivery_zones') {
          return enableBenefits ? [{ id: ZONE_FREE, name: 'Centro', fee_cents: 0, active: true }] : [{ id: ZONE_FREE, name: 'Centro', fee_cents: 900, active: true }];
        }
        return [];
      }),
    storage: { from: () => ({ createSignedUrls: async () => ({ data: [], error: null }) }) },
  };

  const service = new ConversionService(
    { getAdminClient: () => mockDb } as any,
    { resolve: async () => ({ tenant: { id: T }, store: { id: S1 } }) } as any,
    { assertTenantWide: async () => {}, assertStoreScope: async () => {} } as any,
  );

  const res = await service.getPublicRecommendations('t', 's', {
    placement: 'cart',
    selectedModifierOptionIds: [],
    cartItems: [{ productId: P_BURGER, variantId: V_BURGER, quantity: 1, itemKind: 'simple' }],
    cartSubtotalCents: 3500,
    fulfillmentType: 'delivery',
    deliveryZoneId: ZONE_FREE,
    couponCode: 'ganhe10',
    dismissedProductIds: [],
  });

  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].productId, P_SODA);
  assert.equal(res.items[0].requiresConfiguration, true); // possui grupo obrigatório
  assert.equal(res.incentives.length, 3);
  assert.equal(res.incentives.find((i) => i.kind === 'cashback_min_order')?.missingCents, 500);
  assert.equal(res.incentives.find((i) => i.kind === 'coupon_min_order')?.missingCents, 1500);
  assert.equal(res.incentives.find((i) => i.kind === 'free_delivery_zone')?.achieved, true);

  // Sem benefícios configurados -> zero incentivos fabricados
  enableBenefits = false;
  const noIncentives = await service.getPublicRecommendations('t', 's', {
    placement: 'cart',
    selectedModifierOptionIds: [],
    cartItems: [{ productId: P_BURGER, variantId: V_BURGER, quantity: 1, itemKind: 'simple' }],
    cartSubtotalCents: 3500,
    fulfillmentType: 'delivery',
    deliveryZoneId: ZONE_FREE,
    dismissedProductIds: [],
  });
  assert.equal(noIncentives.incentives.length, 0);
});

test('PublicConversionRateGuard rate limits per IP + store and ingestPublicEvents sanitizes foreign IDs', async () => {
  const guard = new PublicConversionRateGuard();
  const makeCtx = (storeSlug: string) =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          ip: '10.0.0.5',
          params: { tenantSlug: 't1', storeSlug },
          url: `/public/menu/t1/${storeSlug}/conversion/events`,
        }),
      }),
    }) as any;

  for (let i = 0; i < 60; i++) assert.equal(guard.canActivate(makeCtx('s1')), true);
  assert.throws(() => guard.canActivate(makeCtx('s1')), HttpException);
  // Outra loja mantém bucket independente
  assert.equal(guard.canActivate(makeCtx('s2')), true);

  let insertedRows: any[] = [];
  const mockDb = {
    from: (table: string) =>
      createTableBuilder(
        () => {
          if (table === 'conversion_rules') return []; // rule estrangeira rejeitada
          if (table === 'conversion_rule_stores') return [];
          if (table === 'catalog_showcases') return [];
          if (table === 'catalog_showcase_stores') return [];
          if (table === 'catalog_products') return [{ id: P_BURGER, product_kind: 'simple', status: 'active' }];
          if (table === 'catalog_variants') return [{ id: V_BURGER, product_id: P_BURGER, active: true }];
          if (table === 'catalog_store_variants') return [{ variant_id: V_BURGER, available: true }];
          return [];
        },
        (_t, rows) => {
          insertedRows = rows;
        },
        table,
      ),
  };

  const service = new ConversionService(
    { getAdminClient: () => mockDb } as any,
    { resolve: async () => ({ tenant: { id: T }, store: { id: S1 } }) } as any,
    { assertTenantWide: async () => {}, assertStoreScope: async () => {} } as any,
  );

  await assert.rejects(
    () =>
      service.ingestPublicEvents('t1', 's1', {
        events: [
          {
            eventKey: 'evt-12345678',
            eventType: 'recommendation_accept',
            sessionHash: '0123456789abcdef',
            attributionToken: 'fedcba9876543210',
            placement: 'cart',
            sourceKind: 'manual_rule',
            ruleId: RULE_CROSS, // não existe neste tenant -> rejeitado explicitamente
            productId: P_BURGER,
          },
        ],
      }),
    /Regra de conversão inválida/,
  );

  const validOut = await service.ingestPublicEvents('t1', 's1', {
    events: [
      {
        eventKey: 'evt-12345679',
        eventType: 'cart_add',
        sessionHash: '0123456789abcdef',
        placement: 'product_detail',
        sourceKind: 'direct',
        productId: P_BURGER,
        variantId: V_BURGER,
        itemKind: 'simple',
      },
    ],
  });
  assert.equal(validOut.accepted, 1);
  assert.equal(insertedRows[0].product_id, P_BURGER);
  assert.equal(insertedRows[0].variant_id, V_BURGER);
});

test('OrdersService preserves legacy requestHash when conversion context is passed and never fails checkout if attribution fails', async () => {
  const seenHashes: string[] = [];
  let attrCalled = 0;

  const mockDb = {
    rpc: async (fn: string, args: any) => {
      if (fn === 'find_public_order_replay') {
        seenHashes.push(args.p_request_hash);
        return { data: null, error: null };
      }
      if (fn === 'create_public_order') {
        return {
          data: {
            id: 'ord-conv-1',
            publicToken: 'pub-tok-1',
            orderNumber: 99,
            subtotalCents: 2500,
            discountCents: 0,
            totalCents: 2500,
            deliveryFeeCents: 0,
            operationalStatus: 'pending',
            paymentStatus: 'pending',
            replayed: false,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
    from: () => createTableBuilder(() => []),
  };

  const ordersService = new OrdersService(
    { getAdminClient: () => mockDb } as any,
    {
      get: async () => ({ id: P_BURGER, name: 'Burger', product_kind: 'simple', status: 'active' }),
      variantsForStore: async () => ({ items: [{ id: V_BURGER, name: 'Padrão', active: true, availability: { available: true } }] }),
      price: async () => ({ baseCents: 2500, extrasCents: 0, totalCents: 2500 }),
    } as any,
    { resolve: async () => ({ tenant: { id: T, slug: 't' }, store: { id: S1, slug: 's1' } }) } as any,
    new UnconfiguredGeocodingProvider(),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      recordOrderAttributionSafe: async () => {
        attrCalled += 1;
        throw new Error('simulated telemetry failure');
      },
    } as any,
  );

  const basePayload = {
    idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9',
    expectedSubtotalCents: 2500,
    customer: { name: 'Ana', phone: '11999990000' },
    fulfillmentType: 'pickup' as const,
    paymentMethod: 'pix' as const,
    items: [{ productId: P_BURGER, variantId: V_BURGER, quantity: 1, selections: [] }],
  };

  await ordersService.createPublicOrder('t', 's1', basePayload);
  const resWithConv = await ordersService.createPublicOrder('t', 's1', {
    ...basePayload,
    conversion: { sessionHash: '0123456789abcdef', attributionToken: 'fedcba9876543210' },
  });

  assert.equal(seenHashes[0], seenHashes[1]);
  assert.equal(attrCalled, 1);
  assert.equal((resWithConv as any).id, 'ord-conv-1');
});

test('Multi-store CommercialScope enforces tenant-wide permissions for conversion rules and store-only for applicability', async () => {
  const mockDb = {
    rpc: async (name: string, args: any) => {
      if (name !== 'set_conversion_rule_store_applicability') throw new Error(`Unexpected RPC ${name}`);
      assert.equal(args.p_tenant_id, T);
      assert.equal(args.p_rule_id, RULE_CROSS);
      assert.equal(args.p_store_id, S1);
      assert.equal(args.p_applies, true);
      return { data: {}, error: null };
    },
    from: (table: string) =>
      createTableBuilder((filters) => {
        if (table === 'stores') return [{ id: S1 }, { id: S2 }];
        if (table === 'store_memberships') return [{ store_id: S1 }]; // gerente só tem acesso à S1
        if (table === 'conversion_rules') return [{ id: RULE_CROSS, status: 'active' }];
        if (table === 'conversion_rule_stores') return [];
        return [];
      }),
  };

  const scope = new CommercialScopeService({ getAdminClient: () => mockDb } as any);
  const service = new ConversionService(
    { getAdminClient: () => mockDb } as any,
    { resolve: async () => ({ tenant: { id: T }, store: { id: S1 } }) } as any,
    scope,
  );

  const managerActor = { tenantId: T, storeId: S1, userId: USER_MGR, role: 'manager' };

  await assert.rejects(
    () =>
      service.createRule(managerActor, {
        name: 'Regra global',
        kind: 'cross_sell',
        placement: 'cart',
        priority: 10,
        triggerCartProductIds: [],
        targetProductId: P_SODA,
        actionMode: 'add',
        preserveModifiers: false,
      }),
    ForbiddenException,
  );

  await assert.rejects(() => service.setRuleStores(managerActor, RULE_CROSS, [S1, S2]), ForbiddenException);

  // Aplicabilidade na própria loja funciona; na loja alheia é bloqueada
  const app = await service.setStoreApplicability(managerActor, RULE_CROSS, S1, true);
  assert.equal(app.applies, true);
  await assert.rejects(() => service.setStoreApplicability(managerActor, RULE_CROSS, S2, true), ForbiddenException);

  // Metadados RBAC no controller
  const createPerms = Reflect.getMetadata(PERMISSIONS_KEY, ConversionController.prototype.createRule);
  const storeAppPerms = Reflect.getMetadata(PERMISSIONS_KEY, ConversionController.prototype.setStoreApplicability);
  assert.deepEqual(createPerms, [Permissions.CATALOG_COMMERCIAL_MANAGE]);
  assert.deepEqual(storeAppPerms, [Permissions.CATALOG_STORE_COMMERCIAL_MANAGE]);
});

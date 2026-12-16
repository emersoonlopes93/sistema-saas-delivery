import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { PricingCostEngineService, type StoreCostContext } from './modules/inventory/pricing-cost-engine.service.js';
import { PricingService } from './modules/inventory/pricing.service.js';
import { OrderProjectionAndProfitabilityService } from './modules/finance/order-projection-and-profitability.service.js';
import {
  getAllowedEventTypesForRole,
  getRequiredModulesForNotificationEvent,
  resolveSafeOperationalTargetPath,
} from './modules/notifications/notification-policy.js';
import { DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES } from '@saas/contracts';

function makeContext(overrides?: Partial<StoreCostContext>): StoreCostContext {
  return {
    tenantId: 't1',
    storeId: 's1',
    ingredientsById: new Map([
      ['ing-beef', { id: 'ing-beef', name: 'Carne Bovina', unit: 'kg', itemKind: 'raw', active: true }],
      ['ing-bun', { id: 'ing-bun', name: 'Pao Brioche', unit: 'unit', itemKind: 'raw', active: true }],
      ['ing-box', { id: 'ing-box', name: 'Embalagem Kraft', unit: 'unit', itemKind: 'packaging', active: true }],
      ['ing-sauce-prep', { id: 'ing-sauce-prep', name: 'Molho Especial (Preparo)', unit: 'kg', itemKind: 'prepared', active: true }],
      ['ing-unknown', { id: 'ing-unknown', name: 'Queijo Novo', unit: 'kg', itemKind: 'raw', active: true }],
      ['ing-free-zero', { id: 'ing-free-zero', name: 'Agua Filtrada', unit: 'l', itemKind: 'raw', active: true }],
    ]),
    balancesByIngredient: new Map([
      // Carne (kg -> factor 1_000_000 milli): 10 kg = 10_000_000 milli por R$ 400,00 => R$ 40,00/kg
      ['ing-beef', { currentQtyMilli: 10_000_000, knownCostQtyMilli: 10_000_000, knownValueCents: 40_000, valuationUpdatedAt: '2026-12-14T10:00:00Z' }],
      // Pao (unit -> factor 1_000 milli): 100 unit = 100_000 milli por R$ 200,00 => R$ 2,00/unit
      ['ing-bun', { currentQtyMilli: 100_000, knownCostQtyMilli: 100_000, knownValueCents: 20_000, valuationUpdatedAt: '2026-12-14T10:00:00Z' }],
      // Embalagem (unit): 100 unit por R$ 150,00 => R$ 1,50/unit
      ['ing-box', { currentQtyMilli: 100_000, knownCostQtyMilli: 100_000, knownValueCents: 15_000, valuationUpdatedAt: '2026-12-14T10:00:00Z' }],
      // Preparo fisico (kg): 2 kg = 2_000_000 milli por R$ 60,00 => R$ 30,00/kg
      ['ing-sauce-prep', { currentQtyMilli: 2_000_000, knownCostQtyMilli: 2_000_000, knownValueCents: 6_000, valuationUpdatedAt: '2026-12-14T11:00:00Z' }],
      // Queijo sem custo conhecido
      ['ing-unknown', { currentQtyMilli: 5_000_000, knownCostQtyMilli: 0, knownValueCents: 0, valuationUpdatedAt: null }],
      // Agua (l -> factor 1_000_000 milli) com custo zero explicitamente conhecido
      ['ing-free-zero', { currentQtyMilli: 50_000_000, knownCostQtyMilli: 50_000_000, knownValueCents: 0, valuationUpdatedAt: '2026-12-14T09:00:00Z' }],
    ]),
    latestPurchaseByIngredient: new Map([
      // Ultima compra da carne subiu para R$ 50,00/kg
      ['ing-beef', { unitCostCents: 5_000, purchaseDate: '2026-12-13' }],
    ]),
    variantRecipes: new Map([
      [
        'var-burger',
        [
          { ingredientId: 'ing-beef', quantityMilli: 200_000 }, // 0.2 kg => R$ 8,00 (avg) ou R$ 10,00 (reposicao)
          { ingredientId: 'ing-bun', quantityMilli: 1_000 }, // 1 unit => R$ 2,00
          { ingredientId: 'ing-sauce-prep', quantityMilli: 50_000 }, // 0.05 kg => R$ 1,50
          { ingredientId: 'ing-box', quantityMilli: 1_000 }, // 1 unit => R$ 1,50 (embalagem na ficha)
        ],
      ],
      [
        'var-partial',
        [
          { ingredientId: 'ing-beef', quantityMilli: 200_000 }, // R$ 8,00
          { ingredientId: 'ing-unknown', quantityMilli: 100_000 }, // custo desconhecido
        ],
      ],
      [
        'var-zero-known',
        [
          { ingredientId: 'ing-free-zero', quantityMilli: 500_000 }, // 0.5 l * R$ 0,00 = R$ 0,00 conhecido
        ],
      ],
    ]),
    modifierRecipes: new Map([
      ['mod-bacon', [{ ingredientId: 'ing-beef', quantityMilli: 50_000 }]], // 0.05 kg => R$ 2,00
    ]),
    ...overrides,
  };
}

test('PricingCostEngineService distinguishes store_average_cost vs latest_purchase_replacement and detects packaging in recipe', () => {
  const engine = new PricingCostEngineService({ getAdminClient: () => ({}) } as any);
  const ctx = makeContext();

  const avg = engine.resolveSimpleVariantCost(ctx, 'var-burger', [], 'store_average_cost');
  // 800 + 200 + 150 + 150 = 1300 cents (R$ 13,00)
  assert.equal(avg.costCoverage, 'complete');
  assert.equal(avg.directCostCents, 1300);
  assert.equal(avg.hasPackagingInRecipe, true);
  assert.equal(avg.missingRecipe, false);

  const avgWithFreeModifier = engine.resolveSimpleVariantCost(ctx, 'var-burger', ['mod-bacon'], 'store_average_cost');
  // Complemento gratuito ainda entra no custo: 1300 + 200 = 1500
  assert.equal(avgWithFreeModifier.costCoverage, 'complete');
  assert.equal(avgWithFreeModifier.directCostCents, 1500);

  const replacement = engine.resolveSimpleVariantCost(ctx, 'var-burger', [], 'latest_purchase_replacement');
  // 1000 (carne 50/kg) + 200 + 150 + 150 = 1500 cents (R$ 15,00)
  assert.equal(replacement.costCoverage, 'complete');
  assert.equal(replacement.directCostCents, 1500);
  const beefComp = replacement.components.find((c) => c.ingredientId === 'ing-beef');
  assert.equal(beefComp?.referenceSource, 'latest_purchase_replacement');
  assert.equal(beefComp?.referenceDate, '2026-12-13');
});

test('PricingCostEngineService never treats unknown cost as zero, while preserving explicit zero known cost', () => {
  const engine = new PricingCostEngineService({ getAdminClient: () => ({}) } as any);
  const ctx = makeContext();

  const partial = engine.resolveSimpleVariantCost(ctx, 'var-partial', [], 'store_average_cost');
  assert.equal(partial.costCoverage, 'partial');
  assert.equal(partial.directCostCents, null); // parcial nunca vira custo completo

  const zeroKnown = engine.resolveSimpleVariantCost(ctx, 'var-zero-known', [], 'store_average_cost');
  assert.equal(zeroKnown.costCoverage, 'complete');
  assert.equal(zeroKnown.directCostCents, 0);

  const missing = engine.resolveSimpleVariantCost(ctx, 'var-missing', [], 'store_average_cost');
  assert.equal(missing.costCoverage, 'unavailable');
  assert.equal(missing.missingRecipe, true);
  assert.equal(missing.directCostCents, null);
});

test('PricingCostEngineService gives identical cost for 0.1 kg vs 100 g and 0.1 l vs 100 ml, and respects referenceUnit on replacement', () => {
  const engine = new PricingCostEngineService({ getAdminClient: () => ({}) } as any);
  const ctx = makeContext({
    ingredientsById: new Map([
      ['ing-acai', { id: 'ing-acai', name: 'Açaí', unit: 'kg', itemKind: 'raw', active: true }],
      ['ing-milk', { id: 'ing-milk', name: 'Leite', unit: 'l', itemKind: 'raw', active: true }],
    ]),
    balancesByIngredient: new Map([
      // Açaí: 10 kg = 10_000_000 milli-base por R$ 200,00 = R$ 20,00/kg
      ['ing-acai', { currentQtyMilli: 10_000_000, knownCostQtyMilli: 10_000_000, knownValueCents: 20_000, valuationUpdatedAt: '2026-12-14T10:00:00Z' }],
      // Leite: 10 l = 10_000_000 milli-base por R$ 50,00 = R$ 5,00/l
      ['ing-milk', { currentQtyMilli: 10_000_000, knownCostQtyMilli: 10_000_000, knownValueCents: 5_000, valuationUpdatedAt: '2026-12-14T10:00:00Z' }],
    ]),
    latestPurchaseByIngredient: new Map([
      // Compra antiga registrada em 'g' (R$ 0,03/g = R$ 30/kg) quando unit atual é kg
      ['ing-acai', { unitCostCents: 3, referenceUnit: 'g', purchaseDate: '2026-12-13' }],
      // Compra incompatível ('unit' para insumo 'l') deve ser ignorada e cair no fallback do saldo
      ['ing-milk', { unitCostCents: 9999, referenceUnit: 'unit', purchaseDate: '2026-12-13' }],
    ]),
    variantRecipes: new Map([
      // 0,1 kg = 100_000 milli-base; 100 g = 100_000 milli-base => exatamente R$ 2,00
      ['var-kg', [{ ingredientId: 'ing-acai', quantityMilli: 100_000 }]],
      ['var-g', [{ ingredientId: 'ing-acai', quantityMilli: 100_000 }]],
      // 0,1 l = 100 ml = 100_000 milli-base => R$ 0,50 (50 cents)
      ['var-ml', [{ ingredientId: 'ing-milk', quantityMilli: 100_000 }]],
    ]),
  });

  const kgRes = engine.resolveSimpleVariantCost(ctx, 'var-kg', [], 'store_average_cost');
  const gRes = engine.resolveSimpleVariantCost(ctx, 'var-g', [], 'store_average_cost');
  assert.equal(kgRes.directCostCents, 200);
  assert.equal(gRes.directCostCents, 200);

  const mlRes = engine.resolveSimpleVariantCost(ctx, 'var-ml', [], 'store_average_cost');
  assert.equal(mlRes.directCostCents, 50);

  // Reposição usando referenceUnit='g' (3 cents/g * 100g = 300 cents)
  const repAcai = engine.resolveSimpleVariantCost(ctx, 'var-kg', [], 'latest_purchase_replacement');
  assert.equal(repAcai.directCostCents, 300);

  // Reposição com referenceUnit incompatível ('unit' vs 'l') cai no fallback de custo médio (50 cents)
  const repMilk = engine.resolveSimpleVariantCost(ctx, 'var-ml', [], 'latest_purchase_replacement');
  assert.equal(repMilk.directCostCents, 50);
});

test('PricingService.applyCatalogPrice blocks marketplace channels (iFood/99Food) and protects tenant-global scope', async () => {
  const rpcCalls: any[] = [];
  const supabaseMock = {
    getAdminClient: () => ({
      rpc: async (fn: string, args: any) => {
        rpcCalls.push({ fn, args });
        if (fn === 'apply_catalog_price') {
          if (args.p_payload.expectedCurrentPriceCents !== 2700) {
            return { data: null, error: { message: 'pricing_price_stale_conflict' } };
          }
          return {
            data: {
              applicationId: 'audit-1',
              productId: args.p_payload.productId,
              variantId: args.p_payload.variantId,
              scope: args.p_payload.scope,
              previousPriceCents: 2700,
              appliedPriceCents: args.p_payload.newPriceCents,
              affectedStoreCount: 1,
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
    }),
  } as any;
  const costEngineMock = {} as any;
  const service = new PricingService(supabaseMock, costEngineMock);

  // 1. Bloqueia aplicacao automatica para iFood / 99Food
  await assert.rejects(
    () =>
      service.applyCatalogPrice('t1', 's1', 'u1', 'owner', {
        productId: 'p1',
        variantId: 'v1',
        channel: 'ifood',
        scope: 'store_override',
        newPriceCents: 3490,
        expectedCurrentPriceCents: 2700,
        confirmTenantWideScope: false,
      }),
    BadRequestException,
  );

  // 2. Exige confirmTenantWideScope para alteracao global
  await assert.rejects(
    () =>
      service.applyCatalogPrice('t1', 's1', 'u1', 'owner', {
        productId: 'p1',
        variantId: 'v1',
        channel: 'storefront',
        scope: 'tenant_global',
        newPriceCents: 2990,
        expectedCurrentPriceCents: 2500,
        confirmTenantWideScope: false,
      }),
    BadRequestException,
  );

  // 3. Bloqueia papel manager (sem CATALOG_COMMERCIAL_MANAGE) em escopo global
  await assert.rejects(
    () =>
      service.applyCatalogPrice('t1', 's1', 'u1', 'manager', {
        productId: 'p1',
        variantId: 'v1',
        channel: 'storefront',
        scope: 'tenant_global',
        newPriceCents: 2990,
        expectedCurrentPriceCents: 2500,
        confirmTenantWideScope: true,
      }),
    ForbiddenException,
  );

  // 4. Conflito CAS quando preco atual diverge do esperado
  await assert.rejects(
    () =>
      service.applyCatalogPrice('t1', 's1', 'u1', 'manager', {
        productId: 'p1',
        variantId: 'v1',
        channel: 'storefront',
        scope: 'store_override',
        newPriceCents: 2990,
        expectedCurrentPriceCents: 2500, // atual na loja e 2700
        confirmTenantWideScope: false,
      }),
    ConflictException,
  );

  // 5. Aplicacao voluntaria valida em escopo store_override delega para RPC transacional
  const applied = await service.applyCatalogPrice('t1', 's1', 'u1', 'manager', {
    productId: 'p1',
    variantId: 'v1',
    channel: 'storefront',
    scope: 'store_override',
    newPriceCents: 2990,
    expectedCurrentPriceCents: 2700,
    confirmTenantWideScope: false,
    reason: 'Ajuste de margem',
  });
  assert.equal(applied.previousPriceCents, 2700);
  assert.equal(applied.appliedPriceCents, 2990);
  assert.equal(applied.scope, 'store_override');
  assert.equal(rpcCalls.some((c) => c.fn === 'apply_catalog_price'), true);
});

test('OrderProjectionAndProfitabilityService preserves coherent covered revenue denominator in RPC output', async () => {
  const from = (table: string) => {
    const q: any = {
      select: () => q,
      eq: () => q,
      neq: () => q,
      in: () => q,
      maybeSingle: async () =>
        table === 'stores' ? { data: { timezone: 'America/Sao_Paulo' }, error: null } : { data: null, error: null },
      gte: () => q,
      lt: () => q,
      lte: () => q,
      order: () => q,
      range: () => q,
      limit: () => q,
      then: (resolve: (v: any) => void) => resolve({ data: [], count: 0, error: null }),
    };
    return q;
  };
  const supabaseMock = {
    getAdminClient: () => ({
      from,
      rpc: async (fn: string) => {
        if (fn === 'get_profitability_analytics') {
          return {
            data: {
              summary: {
                ordersCount: 4,
                announcedPriceTotalCents: 20_000,
                effectiveGrossSaleCents: 20_000,
                netReceivableTotalCents: 18_000,
                coveredEffectiveGrossSaleCents: 15_000,
                uncoveredEffectiveGrossSaleCents: 5_000,
                coveredNetReceivableTotalCents: 13_500,
                historicalCmvTotalCents: 6_000,
                partialCmvKnownSubtotalCents: 1_200,
                unrecoverableCancelledCmvCents: 0,
                grossMarginBeforeChannelFeesCents: 9_000,
                contributionMarginAfterCmvCents: 7_500,
                fixedOperatingExpensesCents: 1_000,
                estimatedOperatingResultCents: 6_500,
              },
              coverage: {
                totalOrdersCount: 4,
                knownCmvOrdersCount: 2,
                partialCmvOrdersCount: 1,
                unavailableCmvOrdersCount: 1,
                cmvCoveragePercent: 50,
                knownFinancialOrdersCount: 4,
                unavailableFinancialOrdersCount: 0,
                financialCoveragePercent: 100,
                isPartial: true,
              },
              byChannel: [],
              byDeliveryMode: [],
              byProduct: [],
              byCategory: [],
              orders: { items: [], total: 0, limit: 20, offset: 0 },
              limitations: [],
            },
            error: null,
          };
        }
        return { data: null, error: null };
      },
    }),
  } as any;

  const service = new OrderProjectionAndProfitabilityService(supabaseMock);
  const report = await service.getMultichannelProfitability('t1', 's1', {
    period: '30d',
    deliveryMode: 'all',
    limit: 20,
    offset: 0,
  });

  assert.equal(report.summary.coveredEffectiveGrossSaleCents, 15_000);
  assert.equal(report.summary.uncoveredEffectiveGrossSaleCents, 5_000);
  assert.equal(report.summary.coveredNetReceivableTotalCents, 13_500);
  assert.equal(report.summary.partialCmvKnownSubtotalCents, 1_200);
  assert.equal(report.summary.grossMarginBeforeChannelFeesCents, 9_000);
  assert.equal(report.coverage.isPartial, true);
});

test('notification-policy gates pricing alerts by INVENTORY_VIEW + inventory module and keeps pricing sound silent by default', () => {
  assert.deepEqual(getRequiredModulesForNotificationEvent('pricing.margin_below_target'), ['catalog', 'inventory']);
  assert.deepEqual(getRequiredModulesForNotificationEvent('pricing.negative_contribution'), ['catalog', 'inventory']);

  assert.equal(resolveSafeOperationalTargetPath('/inventory/pricing', 'pricing.margin_below_target'), '/inventory/pricing');
  assert.equal(resolveSafeOperationalTargetPath('https://evil.example', 'pricing.negative_contribution'), '/inventory/pricing');

  const ownerEvents = getAllowedEventTypesForRole('owner');
  assert.equal(ownerEvents.includes('pricing.margin_below_target'), true);
  assert.equal(ownerEvents.includes('pricing.negative_contribution'), true);

  const cashierEvents = getAllowedEventTypesForRole('cashier');
  assert.equal(cashierEvents.includes('pricing.margin_below_target'), false);
  assert.equal(cashierEvents.includes('pricing.negative_contribution'), false);

  assert.equal(DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES.pricingSoundEnabled, false);
});

test('PricingService.resolveProductCostForEntity reuses calculateCatalogPrice: free lowest-priced unit regardless of A->B vs B->A order, and combo exactBounds=false', async () => {
  const optA = '00000000-0000-0000-0000-0000000000a1'; // 200 cents
  const optB = '00000000-0000-0000-0000-0000000000b2'; // 500 cents
  const grpId = '00000000-0000-0000-0000-0000000000g1';
  const prodId = '00000000-0000-0000-0000-0000000000p1';

  const makeTableQuery = (table: string) => {
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      in: () => chain,
      then: (resolve: any) => {
        if (table === 'catalog_product_groups') {
          return resolve({ data: [{ group_id: grpId }], error: null });
        }
        if (table === 'catalog_modifier_groups') {
          return resolve({
            data: [{ id: grpId, min_quantity: 1, max_quantity: 4, free_quantity: 1, max_per_option: 2, active: true }],
            error: null,
          });
        }
        if (table === 'catalog_modifier_options') {
          return resolve({
            data: [
              { id: optA, group_id: grpId, price_cents: 200, max_quantity: 2, active: true },
              { id: optB, group_id: grpId, price_cents: 500, max_quantity: 2, active: true },
            ],
            error: null,
          });
        }
        return resolve({ data: [], error: null });
      },
    };
    return chain;
  };

  const supabaseMock = { getAdminClient: () => ({ from: makeTableQuery }) } as any;
  const costEngineMock = {
    resolveSimpleVariantCost: (_ctx: any, _vId: string, selectedIds: string[]) => ({
      directCostCents: 1000 + selectedIds.length * 100,
      costCoverage: 'complete' as const,
      missingRecipe: false,
      hasPackagingInRecipe: false,
      referenceMode: 'store_average_cost' as const,
      referenceDate: null,
      referenceSourceLabel: 'test',
      components: [],
      configurableWarning: null,
      costRangeCents: null,
    }),
  } as any;
  const service = new PricingService(supabaseMock, costEngineMock);
  const ctx = { tenantId: 't1', storeId: 's1' } as any;

  // A->B e B->A devem resultar no mesmo adicional de 500 centavos (200 gratuito!) e mesmo custo
  const resAB = await (service as any).resolveProductCostForEntity(
    ctx,
    { id: prodId, product_kind: 'simple', name: 'Lanche' },
    'v1',
    'store_average_cost',
    { enforceModifierValidation: true, selectedModifierOptionIds: [optA, optB] },
  );
  const resBA = await (service as any).resolveProductCostForEntity(
    ctx,
    { id: prodId, product_kind: 'simple', name: 'Lanche' },
    'v1',
    'store_average_cost',
    { enforceModifierValidation: true, selectedModifierOptionIds: [optB, optA] },
  );
  assert.equal(resAB.modifierExtraPriceCents, 500);
  assert.equal(resBA.modifierExtraPriceCents, 500);
  assert.equal(resAB.directCostCents, resBA.directCostCents);

  // Grupo obrigatório sem seleção não declara configuração completa
  const resMissing = await (service as any).resolveProductCostForEntity(
    ctx,
    { id: prodId, product_kind: 'simple', name: 'Lanche' },
    'v1',
    'store_average_cost',
    { enforceModifierValidation: true, selectedModifierOptionIds: [] },
  );
  assert.equal(resMissing.directCostCents, null);
  assert.notEqual(resMissing.costCoverage, 'complete');

  // Exceder max_per_option (2) rejeita com BadRequestException
  await assert.rejects(
    () =>
      (service as any).resolveProductCostForEntity(
        ctx,
        { id: prodId, product_kind: 'simple', name: 'Lanche' },
        'v1',
        'store_average_cost',
        { enforceModifierValidation: true, selectedModifierOptionIds: [optA, optA, optA] },
      ),
    BadRequestException,
  );

  // Combo com grupo de escolha sem seleção explícita marca exactBounds=false e não recomenda preço definitivo
  const comboRes = await (service as any).resolveProductCostForEntity(
    ctx,
    { id: 'combo-1', product_kind: 'combo', name: 'Combo' },
    'cv-1',
    'store_average_cost',
    {
      preloadedComboGroups: [
        {
          id: 'cg-1',
          kind: 'choice',
          min_quantity: 1,
          max_quantity: 1,
          catalog_combo_group_items: [
            { component_variant_id: 'cv-a', quantity: 1, is_default: true },
            { component_variant_id: 'cv-b', quantity: 1, is_default: false },
          ],
        },
      ],
    },
  );
  assert.equal(comboRes.costRangeCents?.exactBounds, false);
  assert.equal(comboRes.directCostCents, null);
  assert.equal(comboRes.costCoverage, 'partial');
});

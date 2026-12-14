import test from 'node:test';
import assert from 'node:assert/strict';
import 'reflect-metadata';
import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  allocatePurchaseAmounts,
  calculatePurchaseCostBreakdown,
  DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
  PresentationInputSchema,
  SavePurchaseDraftSchema,
  UpdateStoreIngredientThresholdsSchema,
} from '@saas/contracts';
import { PurchasesService } from './modules/inventory/purchases.service.js';
import { ReplenishmentService } from './modules/inventory/replenishment.service.js';
import { NotificationsService } from './modules/notifications/notifications.service.js';
import { getAllowedEventTypesForRole } from './modules/notifications/notification-policy.js';
import { OperationalAlertsWorker } from './modules/notifications/operational-alerts.worker.js';
import { buildGenericPushPayload } from './modules/notifications/web-push.service.js';

const TENANT_A = '10000000-0000-4000-8000-000000000001';
const STORE_A1 = '20000000-0000-4000-8000-000000000001';
const ACTOR_A = '30000000-0000-4000-8000-000000000001';
const ING_MILK = '40000000-0000-4000-8000-000000000001';
const ING_PREP = '40000000-0000-4000-8000-000000000002';
const ING_VIRT = '40000000-0000-4000-8000-000000000003';
const PRES_BOX = '50000000-0000-4000-8000-000000000001';

test('Contracts: nested pack equivalence, thresholds, and deterministic cost allocation', () => {
  const okPack = PresentationInputSchema.safeParse({
    name: 'Caixa 27 x 395 g',
    kind: 'box',
    contentAmount: 10665,
    contentUnit: 'g',
    packCount: 27,
    packUnitAmount: 395,
    packUnit: 'g',
  });
  assert.equal(okPack.success, true);

  const badPack = PresentationInputSchema.safeParse({
    name: 'Caixa inválida',
    kind: 'box',
    contentAmount: 10665,
    contentUnit: 'g',
    packCount: 27,
    packUnitAmount: 400,
    packUnit: 'g',
  });
  assert.equal(badPack.success, false);

  const crossFamily = PresentationInputSchema.safeParse({
    name: 'Família incompatível',
    kind: 'box',
    contentAmount: 10,
    contentUnit: 'kg',
    packCount: 10,
    packUnitAmount: 1,
    packUnit: 'l',
  });
  assert.equal(crossFamily.success, false);

  assert.equal(
    UpdateStoreIngredientThresholdsSchema.safeParse({ minQty: 5, desiredQty: 5 }).success,
    false,
  );
  assert.equal(
    UpdateStoreIngredientThresholdsSchema.safeParse({ minQty: 5, desiredQty: 12 }).success,
    true,
  );

  // Alocação determinística sem divergência de centavos
  const breakdown = calculatePurchaseCostBreakdown({
    items: [
      {
        quantity: 1,
        baseQtyMilli: 10_665_000,
        referenceUnit: 'g',
        pricingMode: 'line_total',
        totalCents: 10_000,
        itemDiscountCents: 0,
      },
      {
        quantity: 5,
        baseQtyMilli: 5_000_000,
        referenceUnit: 'kg',
        pricingMode: 'unit_price',
        unitPriceCents: 400,
        itemDiscountCents: 100,
      },
    ],
    generalDiscountCents: 300,
    freightCents: 1_000,
    otherExpensesCents: 500,
  });
  assert.equal(breakdown.totalCostCents, 13_100);
  assert.equal(
    breakdown.lines.reduce((s, l) => s + l.allocatedTotalCostCents, 0),
    breakdown.totalCostCents,
  );

  // Subtotal zero com frete rateado igualmente sem erro
  const zeroSubAlloc = allocatePurchaseAmounts([0, 0, 0], 100);
  assert.deepEqual(zeroSubAlloc, [34, 33, 33]);
  assert.equal(
    zeroSubAlloc.reduce((a, b) => a + b, 0),
    100,
  );

  // Validação de compra zero + financeiro bloqueado
  const zeroPayable = SavePurchaseDraftSchema.safeParse({
    purchaseDate: '2026-12-13',
    financialMode: 'payable_open',
    dueDate: '2026-12-20',
    items: [
      {
        ingredientId: ING_MILK,
        quantity: 2,
        unit: 'kg',
        pricingMode: 'line_total',
        totalCents: 0,
      },
    ],
  });
  assert.equal(zeroPayable.success, false);
});

function createFakePurchaseAndAlertDb(options?: {
  hasInventoryModule?: boolean;
  hasFinanceModule?: boolean;
}) {
  const rpcCalls: Array<{ fn: string; args: Record<string, any> }> = [];
  const activeModules = [
    { modules: { key: 'catalog' } },
    { modules: { key: 'orders' } },
    ...(options?.hasInventoryModule !== false ? [{ modules: { key: 'inventory' } }] : []),
    ...(options?.hasFinanceModule !== false ? [{ modules: { key: 'finance' } }] : []),
  ];

  const tables: Record<string, any[]> = {
    stores: [{ id: STORE_A1, tenant_id: TENANT_A, status: 'active' }],
    subscriptions: [
      {
        id: 'sub-1',
        tenant_id: TENANT_A,
        status: 'active',
        plans: { code: 'pro', plan_entitlements: activeModules },
      },
    ],
    inventory_ingredients: [
      {
        id: ING_MILK,
        tenant_id: TENANT_A,
        name: 'Leite Condensado',
        internal_code: 'LC-01',
        item_kind: 'raw',
        unit: 'kg',
        active: true,
      },
      {
        id: ING_PREP,
        tenant_id: TENANT_A,
        name: 'Molho Base (Preparo Físico)',
        internal_code: 'PREP-1',
        item_kind: 'prepared',
        unit: 'kg',
        active: true,
      },
      {
        id: ING_VIRT,
        tenant_id: TENANT_A,
        name: 'Calda Virtual',
        internal_code: 'VIRT-1',
        item_kind: 'prepared',
        unit: 'kg',
        active: true,
      },
    ],
    inventory_store_balances: [
      {
        tenant_id: TENANT_A,
        store_id: STORE_A1,
        ingredient_id: ING_MILK,
        current_qty_milli: 2_000_000, // 2 kg
        min_qty_milli: 5_000_000, // min 5 kg -> low stock, no desired -> estimativa 10 kg (sugere 8 kg)
        desired_qty_milli: null,
        known_cost_qty_milli: 0, // desconhecido
        known_value_cents: 0,
      },
      {
        tenant_id: TENANT_A,
        store_id: STORE_A1,
        ingredient_id: ING_PREP,
        current_qty_milli: 0,
        min_qty_milli: 2_000_000,
        desired_qty_milli: 6_000_000,
        known_cost_qty_milli: 0,
        known_value_cents: 0,
      },
    ],
    inventory_ingredient_presentations: [
      {
        id: PRES_BOX,
        tenant_id: TENANT_A,
        ingredient_id: ING_MILK,
        name: 'Caixa 5 kg',
        kind: 'box',
        content_amount: 5,
        content_unit: 'kg',
        base_qty_milli: 5_000_000,
        active: true,
      },
    ],
    inventory_preparation_stock_items: [
      { tenant_id: TENANT_A, preparation_id: 'prep-phys', ingredient_id: ING_PREP },
      { tenant_id: TENANT_A, preparation_id: 'prep-virt', ingredient_id: ING_VIRT },
    ],
    inventory_preparation_store_modes: [
      { tenant_id: TENANT_A, store_id: STORE_A1, preparation_id: 'prep-phys', mode: 'physical' },
      { tenant_id: TENANT_A, store_id: STORE_A1, preparation_id: 'prep-virt', mode: 'virtual' },
    ],
    inventory_purchases: [
      {
        id: 'pur-draft-1',
        tenant_id: TENANT_A,
        store_id: STORE_A1,
        status: 'draft',
        financial_mode: 'payable_open',
      },
    ],
    inventory_purchase_items: [
      {
        id: 'pi-draft-1',
        tenant_id: TENANT_A,
        store_id: STORE_A1,
        purchase_id: 'pur-draft-1',
        ingredient_id: ING_MILK,
        base_qty_milli: 5_000_000,
        inventory_purchases: { status: 'draft' },
      },
    ],
    store_operational_alert_settings: [
      {
        tenant_id: TENANT_A,
        store_id: STORE_A1,
        acceptance_delay_minutes: 2,
        courier_pickup_delay_minutes: 5,
        preparation_delay_tolerance_minutes: 5,
        default_preparation_minutes: 25,
        inventory_alerts_enabled: true,
        delay_alerts_enabled: true,
        printing_alerts_enabled: true,
        delays_monitoring_started_at: '2026-12-14T00:00:00.000Z',
        updated_at: '2026-12-14T00:00:00.000Z',
      },
    ],
    operational_notifications: [
      {
        id: 'n-created',
        tenant_id: TENANT_A,
        store_id: STORE_A1,
        event_type: 'order.created',
        origin: 'storefront',
        priority: 'high',
        title: 'Novo pedido #1',
        message: 'Loja online',
        target_path: '/orders',
        idempotency_key: 'oc-1',
        operational_state: 'active',
        is_bell_pending: false,
        module_key: 'orders',
        occurred_at: '2026-12-14T01:00:00.000Z',
        created_at: '2026-12-14T01:00:00.000Z',
      },
      {
        id: 'n-low',
        tenant_id: TENANT_A,
        store_id: STORE_A1,
        event_type: 'inventory.low_stock',
        origin: 'inventory',
        priority: 'medium',
        title: 'Estoque baixo',
        message: 'Saldo abaixo do mínimo',
        target_path: '/inventory?tab=replenishment',
        idempotency_key: 'il-1',
        operational_state: 'active',
        is_bell_pending: true,
        module_key: 'inventory',
        occurred_at: '2026-12-14T01:05:00.000Z',
        created_at: '2026-12-14T01:05:00.000Z',
      },
      {
        id: 'n-hist',
        tenant_id: TENANT_A,
        store_id: STORE_A1,
        event_type: 'order.acceptance_delayed',
        origin: 'storefront',
        priority: 'high',
        title: 'Aceite atrasado',
        message: 'Resolvido ao aceitar',
        target_path: '/orders',
        idempotency_key: 'oad-1',
        operational_state: 'resolved',
        is_bell_pending: true,
        module_key: 'orders',
        occurred_at: '2026-12-14T00:50:00.000Z',
        resolved_at: '2026-12-14T00:52:00.000Z',
        created_at: '2026-12-14T00:50:00.000Z',
      },
    ],
    operational_notification_reads: [],
    user_operational_alert_preferences: [],
  };

  function makeQuery(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    let head = false;
    let mode: 'select' | 'upsert' = 'select';
    let payload: any = null;
    const exec = async () => {
      const list = (tables[table] ??= []);
      if (mode === 'upsert') {
        tables[table] = [payload];
        return { data: [payload], error: null };
      }
      let out = [...list].filter((r) => filters.every((f) => f(r)));
      if (table === 'stores') {
        out.sort((a, b) => String(a.id).localeCompare(String(b.id)));
      }
      if (typeof (b as any)._limit === 'number') {
        out = out.slice(0, (b as any)._limit);
      }
      if (head) return { data: [], count: out.length, error: null };
      return { data: out, count: out.length, error: null };
    };
    const b: any = {
      select(_cols?: string, opts?: { count?: string; head?: boolean }) {
        head = Boolean(opts?.head);
        return b;
      },
      upsert(data: any) {
        mode = 'upsert';
        payload = data;
        return b;
      },
      eq(c: string, v: any) {
        if (c === 'inventory_purchases.status') {
          filters.push((r) => r.inventory_purchases?.status === v);
        } else {
          filters.push((r) => r[c] === v);
        }
        return b;
      },
      neq(c: string, v: any) {
        filters.push((r) => r[c] !== v);
        return b;
      },
      in(c: string, vs: any[]) {
        const s = new Set(vs);
        filters.push((r) => s.has(r[c]));
        return b;
      },
      gt(c: string, v: any) {
        filters.push((r) => String(r[c] ?? '') > String(v));
        return b;
      },
      not() {
        return b;
      },
      order(c: string, opts?: { ascending?: boolean }) {
        filters.push(() => true);
        void c;
        void opts;
        return b;
      },
      range() {
        return b;
      },
      limit(n: number) {
        (b as any)._limit = n;
        return b;
      },
      maybeSingle: async () => {
        const r = await exec();
        return { data: r.data[0] ?? null, error: null };
      },
      single: async () => {
        const r = await exec();
        return { data: r.data[0] ?? null, error: null };
      },
      then: (res: any, rej: any) => exec().then(res, rej),
    };
    return b;
  }

  return {
    rpcCalls,
    getAdminClient() {
      return {
        from: (t: string) => makeQuery(t),
        rpc: async (fn: string, args: Record<string, any>) => {
          rpcCalls.push({ fn, args });
          if (fn === 'confirm_inventory_purchase') {
            return { data: { id: 'pur-confirmed', status: 'confirmed', replayed: false }, error: null };
          }
          if (fn === 'evaluate_store_operational_alerts') {
            return { data: { openedDelayAlerts: 0, resolvedDelayAlerts: 0 }, error: null };
          }
          return { data: {}, error: null };
        },
      };
    },
  } as any;
}

test('PurchasesService allows stock-only operator for inventory_only and blocks finance posting without FINANCE_MANAGE or entitlement', async () => {
  const dbWithFinance = createFakePurchaseAndAlertDb({ hasFinanceModule: true });
  const purchases = new PurchasesService(dbWithFinance);

  // Stock role (kitchen não tem FINANCE_MANAGE) pode confirmar inventory_only
  const okOnly = await purchases.confirm(
    TENANT_A,
    STORE_A1,
    null,
    ACTOR_A,
    'kitchen',
    {
      idempotencyKey: '11111111-1111-4111-8111-111111111111',
      payload: {
        purchaseDate: '2026-12-13',
        generalDiscountCents: 0,
        freightCents: 0,
        otherExpensesCents: 0,
        financialMode: 'inventory_only',
        items: [{ ingredientId: ING_MILK, quantity: 5, unit: 'kg', pricingMode: 'line_total', totalCents: 5000, itemDiscountCents: 0 }],
      },
    },
  );
  assert.equal((okOnly as any).status, 'confirmed');

  // Stock role NÃO pode lançar conta a pagar na compra
  await assert.rejects(
    () =>
      purchases.confirm(TENANT_A, STORE_A1, null, ACTOR_A, 'kitchen', {
        idempotencyKey: '22222222-2222-4222-8222-222222222222',
        payload: {
          purchaseDate: '2026-12-13',
          generalDiscountCents: 0,
          freightCents: 0,
          otherExpensesCents: 0,
          financialMode: 'payable_open',
          dueDate: '2026-12-20',
          items: [{ ingredientId: ING_MILK, quantity: 5, unit: 'kg', pricingMode: 'line_total', totalCents: 5000, itemDiscountCents: 0 }],
        },
      }),
    ForbiddenException,
  );

  // Mesmo owner precisa de entitlement finance ativo
  const dbNoFinance = createFakePurchaseAndAlertDb({ hasFinanceModule: false });
  const purchasesNoFin = new PurchasesService(dbNoFinance);
  await assert.rejects(
    () =>
      purchasesNoFin.confirm(TENANT_A, STORE_A1, 'pur-draft-1', ACTOR_A, 'owner', {
        idempotencyKey: '33333333-3333-4333-8333-333333333333',
        expectedRevision: 1,
      }),
    ForbiddenException,
  );

  // Confirmar rascunho existente exige expectedRevision e passa p_allow_finance_posting derivado do backend
  await assert.rejects(
    () =>
      purchases.confirm(TENANT_A, STORE_A1, 'pur-draft-1', ACTOR_A, 'owner', {
        idempotencyKey: '44444444-4444-4444-8444-444444444444',
      }),
    BadRequestException,
  );
  const lastRpc = dbWithFinance.rpcCalls[dbWithFinance.rpcCalls.length - 1];
  assert.equal(lastRpc.fn, 'confirm_inventory_purchase');
  assert.equal(lastRpc.args.p_allow_finance_posting, false);

  // Falha ao consultar rascunho fecha com ServiceUnavailableException (fail-closed)
  const failingDb = {
    getAdminClient: () => ({
      from: (t: string) => {
        if (t === 'inventory_purchases') {
          const q: any = {
            select: () => q,
            eq: () => q,
            maybeSingle: async () => ({ data: null, error: { message: 'db_down' } }),
          };
          return q;
        }
        return createFakePurchaseAndAlertDb().getAdminClient().from(t);
      },
    }),
  } as any;
  const purchasesFail = new PurchasesService(failingDb);
  await assert.rejects(
    () =>
      purchasesFail.confirm(TENANT_A, STORE_A1, 'pur-draft-1', ACTOR_A, 'owner', {
        idempotencyKey: '55555555-5555-4555-8555-555555555555',
        expectedRevision: 1,
      }),
    ServiceUnavailableException,
  );
});

test('ReplenishmentService estimates 2x min when desired is absent, excludes virtual preps, includes draft count, and forwards physical preps to production', async () => {
  const rep = new ReplenishmentService(createFakePurchaseAndAlertDb());
  const res = await rep.getSuggestions(TENANT_A, STORE_A1);

  assert.equal(res.items.length, 2, 'Preparo virtual deve ficar fora da reposição');
  const milk = res.items.find((i) => i.ingredientId === ING_MILK)!;
  assert.equal(milk.isEstimatedSuggestion, true);
  assert.equal(milk.suggestionBasis, 'estimated_double_min');
  assert.equal(milk.suggestedQty, 8);
  assert.equal(milk.preferredPresentation?.recommendedPacks, 2); // ceil(8 kg / 5 kg) = 2 caixas
  assert.equal(milk.draftPurchaseCount, 1);
  assert.equal(milk.draftPurchaseQtyMilli, 5_000_000);
  assert.equal(milk.costUnknown, true);
  assert.equal(milk.actionType, 'purchase');

  const prep = res.items.find((i) => i.ingredientId === ING_PREP)!;
  assert.equal(prep.actionType, 'production');
  assert.equal(prep.preparationId, 'prep-phys');
  assert.equal(prep.suggestedQty, 6);
});

test('Notifications policy, lock-screen Web Push safety, inbox separation, and OperationalAlertsWorker', async () => {
  assert.equal(DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES.inventorySoundEnabled, false);
  assert.equal(getAllowedEventTypesForRole('driver').includes('inventory.low_stock'), false);
  assert.equal(getAllowedEventTypesForRole('owner').includes('printing.job_failed'), true);

  const pushPayload = buildGenericPushPayload('inventory.negative_stock', '/inventory?secret=123');
  assert.equal(pushPayload.targetPath, '/inventory');
  assert.equal(JSON.stringify(pushPayload).includes('secret'), false);

  const dbWithInv = createFakePurchaseAndAlertDb({ hasInventoryModule: true });
  const notifService = new NotificationsService(dbWithInv);

  // Sem entitlement inventory, owner NÃO vê alertas de estoque
  const notifNoInv = new NotificationsService(createFakePurchaseAndAlertDb({ hasInventoryModule: false }));
  const feedNoInv = await notifNoInv.listForUser(TENANT_A, STORE_A1, ACTOR_A, 'owner', { view: 'pending' });
  assert.equal(feedNoInv.items.some((i) => i.eventType.startsWith('inventory.')), false);

  // Com entitlement inventory, Pendências mostra apenas pendentes do sino (sem order.created normal)
  const pendingFeed = await notifService.listForUser(TENANT_A, STORE_A1, ACTOR_A, 'owner', { view: 'pending' });
  assert.equal(pendingFeed.inboxPendingCount, 1);
  assert.equal(pendingFeed.inboxHistoryCount, 1);
  assert.equal(pendingFeed.items.length, 1);
  assert.equal(pendingFeed.items[0]?.eventType, 'inventory.low_stock');
  assert.equal(
    pendingFeed.realtimeEvents.some((e) => e.eventType === 'order.created'),
    true,
    'Eventos de som imediato continuam disponíveis em realtimeEvents',
  );

  // Histórico mostra resolvidas relevantes
  const historyFeed = await notifService.listForUser(TENANT_A, STORE_A1, ACTOR_A, 'owner', { view: 'history' });
  assert.equal(historyFeed.items.length, 1);
  assert.equal(historyFeed.items[0]?.eventType, 'order.acceptance_delayed');

  // Atualização de limites da loja aciona reconciliação imediata
  await notifService.updateStoreAlertSettings(TENANT_A, STORE_A1, ACTOR_A, {
    acceptanceDelayMinutes: 3,
    courierPickupDelayMinutes: 7,
  });
  assert.equal(
    dbWithInv.rpcCalls.some((c: any) => c.fn === 'evaluate_store_operational_alerts'),
    true,
  );

  // Worker periódico avalia lojas ativas com paginação > 100 lojas e exige OPERATIONAL_ALERTS_WORKER_ENABLED=true
  const workerDb = createFakePurchaseAndAlertDb();
  const worker = new OperationalAlertsWorker(workerDb);
  const cycle = await worker.runCycle();
  assert.equal(cycle.evaluatedStores, 1);
  assert.equal(
    workerDb.rpcCalls.some((c: any) => c.fn === 'evaluate_store_operational_alerts'),
    true,
  );

  // Paginação justa > 100 lojas e cursor entre ciclos > 500 lojas
  const manyStores = Array.from({ length: 620 }, (_, i) => ({
    id: `30000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    tenant_id: TENANT_A,
    status: 'active',
  }));
  const pagedDb = createFakePurchaseAndAlertDb();
  const pagedAdmin = pagedDb.getAdminClient();
  const origFrom = pagedAdmin.from.bind(pagedAdmin);
  const pagedWrapper = {
    rpcCalls: pagedDb.rpcCalls,
    getAdminClient: () => ({
      ...pagedAdmin,
      from: (t: string) => {
        if (t !== 'stores') return origFrom(t);
        const filters: Array<(r: any) => boolean> = [];
        let lim = 1000;
        const b: any = {
          select: () => b,
          neq: (c: string, v: any) => { filters.push((r) => r[c] !== v); return b; },
          order: () => b,
          gt: (c: string, v: any) => { filters.push((r) => String(r[c]) > String(v)); return b; },
          limit: (n: number) => { lim = n; return b; },
          then: (res: any, rej: any) => Promise.resolve({
            data: manyStores.filter((r) => filters.every((f) => f(r))).slice(0, lim),
            error: null,
          }).then(res, rej),
        };
        return b;
      },
    }),
  } as any;
  const pagedWorker = new OperationalAlertsWorker(pagedWrapper);
  const c1 = await pagedWorker.runCycle();
  const c2 = await pagedWorker.runCycle();
  assert.equal(c1.evaluatedStores, 500);
  assert.equal(c2.evaluatedStores, 120);
  const distinctEvaluated = new Set(pagedWrapper.rpcCalls.map((c: any) => c.args.p_store_id));
  assert.equal(distinctEvaluated.size, 620, 'Todas as 620 lojas são avaliadas sem inanição');

  // Ativação exige explicitamente OPERATIONAL_ALERTS_WORKER_ENABLED=true
  const prevEnv = {
    NODE_ENV: process.env.NODE_ENV,
    OPERATIONAL_ALERTS_WORKER_ENABLED: process.env.OPERATIONAL_ALERTS_WORKER_ENABLED,
  };
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.OPERATIONAL_ALERTS_WORKER_ENABLED;
    const wUnset = new OperationalAlertsWorker(workerDb);
    wUnset.onModuleInit();
    assert.equal((wUnset as any).timer, null);

    process.env.OPERATIONAL_ALERTS_WORKER_ENABLED = 'false';
    const wFalse = new OperationalAlertsWorker(workerDb);
    wFalse.onModuleInit();
    assert.equal((wFalse as any).timer, null);

    process.env.OPERATIONAL_ALERTS_WORKER_ENABLED = '1';
    const wOne = new OperationalAlertsWorker(workerDb);
    wOne.onModuleInit();
    assert.equal((wOne as any).timer, null);

    process.env.OPERATIONAL_ALERTS_WORKER_ENABLED = 'true';
    const wTrue = new OperationalAlertsWorker(workerDb);
    wTrue.onModuleInit();
    assert.notEqual((wTrue as any).timer, null);
    await wTrue.onModuleDestroy();
  } finally {
    process.env.NODE_ENV = prevEnv.NODE_ENV;
    if (prevEnv.OPERATIONAL_ALERTS_WORKER_ENABLED === undefined) {
      delete process.env.OPERATIONAL_ALERTS_WORKER_ENABLED;
    } else {
      process.env.OPERATIONAL_ALERTS_WORKER_ENABLED = prevEnv.OPERATIONAL_ALERTS_WORKER_ENABLED;
    }
  }
});

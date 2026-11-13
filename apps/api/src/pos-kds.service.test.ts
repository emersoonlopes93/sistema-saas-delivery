import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import 'reflect-metadata';
import { PosService } from './modules/pos/pos.service.js';
import { KdsService } from './modules/kds/kds.service.js';
import { PosController } from './modules/pos/pos.controller.js';
import { KdsController } from './modules/kds/kds.controller.js';
import { CatalogService } from './modules/catalog/catalog.service.js';
import { EntitlementsGuard, MODULE_KEY } from './core/guards/entitlements.guard.js';
import { PermissionsGuard, PERMISSIONS_KEY } from './core/guards/permissions.guard.js';
import { Permissions } from '@saas/permissions';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const STORE_A1 = '33333333-3333-4333-8333-333333333331';
const STORE_A2 = '33333333-3333-4333-8333-333333333332';
const ACTOR_ID = '44444444-4444-4444-8444-444444444444';
const CUST_ID = '55555555-5555-4555-8555-555555555555';
const CAT_ID = '66666666-6666-4666-8666-666666666666';
const PROD_ID = '77777777-7777-4777-8777-777777777777';
const VAR_ID = '88888888-8888-4888-8888-888888888888';
const GRP_ID = '99999999-9999-4999-8999-999999999999';
const OPT_FREE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const OPT_PAID_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const ORDER_1 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const IDEM_1 = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';

function createMockDb(seed: {
  categories?: any[];
  products?: any[];
  variants?: any[];
  storeVariants?: any[];
  productGroups?: any[];
  modifierGroups?: any[];
  modifierOptions?: any[];
  customers?: any[];
  storeOrderSettings?: any[];
  orders?: any[];
  cashSessions?: any[];
  rpcHandler?: (fn: string, args: any) => Promise<{ data: any; error: any }>;
}) {
  const tables: Record<string, any[]> = {
    catalog_categories: seed.categories ?? [],
    catalog_products: seed.products ?? [],
    catalog_variants: seed.variants ?? [],
    catalog_store_variants: seed.storeVariants ?? [],
    catalog_product_groups: seed.productGroups ?? [],
    catalog_modifier_groups: seed.modifierGroups ?? [],
    catalog_modifier_options: seed.modifierOptions ?? [],
    customers: seed.customers ?? [],
    store_order_settings: seed.storeOrderSettings ?? [],
    orders: seed.orders ?? [],
    cash_sessions: seed.cashSessions ?? [],
  };

  const makeQuery = (table: string) => {
    const eqFilters: Array<[string, any]> = [];
    const inFilters: Array<[string, any[]]> = [];
    let ilikeFilter: { col: string; term: string } | null = null;
    let orRaw = '';
    let maxRows = 1000;
    let rangeStart = 0;
    let rangeEnd: number | null = null;
    const orderCols: Array<{ col: string; asc: boolean }> = [];

    const runAll = () => {
      let rows = [...(tables[table] ?? [])];
      for (const [k, v] of eqFilters) {
        rows = rows.filter((r) => r[k] === v);
      }
      for (const [k, vals] of inFilters) {
        rows = rows.filter((r) => vals.includes(r[k]));
      }
      if (ilikeFilter) {
        const needle = ilikeFilter.term.replace(/%/g, '').toLowerCase();
        rows = rows.filter((r) => String(r[ilikeFilter!.col] ?? '').toLowerCase().includes(needle));
      }
      if (orRaw) {
        const matchName = orRaw.match(/name\.ilike\.%([^%]*)%/i)?.[1]?.toLowerCase() ?? '';
        const matchPhone = orRaw.match(/phone\.ilike\.%([^%]*)%/i)?.[1] ?? '';
        rows = rows.filter(
          (r) =>
            (matchName && String(r.name ?? '').toLowerCase().includes(matchName)) ||
            (matchPhone && String(r.phone ?? '').includes(matchPhone)),
        );
      }
      if (orderCols.length > 0) {
        rows.sort((a, b) => {
          for (const o of orderCols) {
            const cmp = String(a[o.col] ?? '').localeCompare(String(b[o.col] ?? ''));
            if (cmp !== 0) return o.asc ? cmp : -cmp;
          }
          return 0;
        });
      }
      return rows;
    };

    const run = () => {
      const rows = runAll();
      if (rangeEnd !== null) {
        return rows.slice(rangeStart, rangeEnd + 1);
      }
      return rows.slice(0, maxRows);
    };

    const api: any = {
      select() {
        return api;
      },
      eq(col: string, val: any) {
        eqFilters.push([col, val]);
        return api;
      },
      in(col: string, vals: any[]) {
        inFilters.push([col, vals]);
        return api;
      },
      ilike(col: string, term: string) {
        ilikeFilter = { col, term };
        return api;
      },
      or(expr: string) {
        orRaw = expr;
        return api;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        orderCols.push({ col, asc: opts?.ascending ?? true });
        return api;
      },
      limit(n: number) {
        maxRows = n;
        return api;
      },
      range(from: number, to: number) {
        rangeStart = from;
        rangeEnd = to;
        return api;
      },
      maybeSingle: async () => {
        const rows = run();
        return { data: rows[0] ?? null, error: null };
      },
      single: async () => {
        const rows = run();
        if (!rows[0]) return { data: null, error: { message: 'Not found' } };
        return { data: rows[0], error: null };
      },
      then(resolve: (val: any) => void) {
        resolve({ data: run(), count: runAll().length, error: null });
      },
    };
    return api;
  };

  return {
    getAdminClient: () => ({
      from: (table: string) => makeQuery(table),
      rpc: (fn: string, args: any) =>
        seed.rpcHandler
          ? seed.rpcHandler(fn, args)
          : Promise.resolve({ data: null, error: { message: `Unexpected RPC ${fn}` } }),
      storage: {
        from: () => ({
          createSignedUrl: async () => ({ data: { signedUrl: null }, error: null }),
        }),
      },
    }),
  };
}

function buildCatalogFixture() {
  return {
    categories: [{ id: CAT_ID, tenant_id: TENANT_A, name: 'Pizzas', active: true, position: 0 }],
    products: [
      {
        id: PROD_ID,
        tenant_id: TENANT_A,
        category_id: CAT_ID,
        name: 'Pizza Calabresa',
        description: 'Tradicional',
        status: 'active',
        position: 0,
      },
    ],
    variants: [
      {
        id: VAR_ID,
        tenant_id: TENANT_A,
        product_id: PROD_ID,
        name: 'Grande',
        price_cents: 4500,
        active: true,
        position: 0,
      },
    ],
    storeVariants: [
      {
        tenant_id: TENANT_A,
        store_id: STORE_A1,
        product_id: PROD_ID,
        variant_id: VAR_ID,
        available: true,
        price_override_cents: 4800,
      },
    ],
    productGroups: [{ tenant_id: TENANT_A, product_id: PROD_ID, group_id: GRP_ID, position: 0 }],
    modifierGroups: [
      {
        id: GRP_ID,
        tenant_id: TENANT_A,
        name: 'Adicionais',
        min_quantity: 0,
        max_quantity: 2,
        free_quantity: 1,
        max_per_option: 1,
        active: true,
        position: 0,
      },
    ],
    modifierOptions: [
      {
        id: OPT_FREE_ID,
        tenant_id: TENANT_A,
        group_id: GRP_ID,
        name: 'Cebola Roxa',
        price_cents: 300,
        max_quantity: 1,
        active: true,
        position: 0,
      },
      {
        id: OPT_PAID_ID,
        tenant_id: TENANT_A,
        group_id: GRP_ID,
        name: 'Bacon Extra',
        price_cents: 700,
        max_quantity: 1,
        active: true,
        position: 1,
      },
    ],
    storeOrderSettings: [
      {
        tenant_id: TENANT_A,
        store_id: STORE_A1,
        pickup_enabled: true,
        cash_enabled: true,
        card_enabled: true,
        pix_enabled: true,
      },
    ],
    customers: [
      {
        id: CUST_ID,
        tenant_id: TENANT_A,
        name: 'Maria Silva',
        phone: '11999990000',
        created_at: '2026-11-12T10:00:00Z',
        updated_at: '2026-11-12T10:00:00Z',
      },
      {
        id: '55555555-5555-4555-8555-555555555599',
        tenant_id: TENANT_B,
        name: 'Cliente Outro Tenant',
        phone: '11999990000',
        created_at: '2026-11-12T10:00:00Z',
        updated_at: '2026-11-12T10:00:00Z',
      },
    ],
  };
}

// ============================================================================
// POS UNIT TESTS
// ============================================================================

test('POS - server recalculates store override price and modifier free_quantity rules', async () => {
  const db = createMockDb(buildCatalogFixture());
  const catalog = new CatalogService(db as any);
  const cash = { getCurrentSession: async () => ({ session: null }) } as any;
  const orders = {} as any;
  const pos = new PosService(db as any, catalog, cash, orders);

  const quote = await pos.quoteOrder(TENANT_A, STORE_A1, {
    items: [
      {
        productId: PROD_ID,
        variantId: VAR_ID,
        quantity: 2,
        selections: [
          { optionId: OPT_FREE_ID, quantity: 1 }, // 300 -> covered by 1 free_quantity
          { optionId: OPT_PAID_ID, quantity: 1 }, // 700 -> charged
        ],
      },
    ],
  });

  // Base price uses store override (4800), extras = 700 -> 5500 * 2 = 11000
  assert.equal(quote.subtotalCents, 11000);
  assert.equal(quote.totalCents, 11000);
  assert.equal(quote.items[0].unitPriceCents, 4800);
  assert.equal(quote.items[0].extrasCents, 700);
});

test('POS - rejects stale expectedTotalCents mismatch before calling RPC', async () => {
  let rpcCalled = false;
  const db = createMockDb({
    ...buildCatalogFixture(),
    rpcHandler: async () => {
      rpcCalled = true;
      return { data: null, error: null };
    },
  });
  const pos = new PosService(db as any, new CatalogService(db as any), {} as any, {} as any);

  await assert.rejects(
    () =>
      pos.createOrder(TENANT_A, STORE_A1, ACTOR_ID, {
        idempotencyKey: IDEM_1,
        paymentMethod: 'pix',
        confirmPayment: false,
        expectedTotalCents: 100, // tampered / stale price
        items: [{ productId: PROD_ID, variantId: VAR_ID, quantity: 1, selections: [] }],
      }),
    (err: any) => err instanceof ConflictException,
  );
  assert.equal(rpcCalled, false);
});

test('POS - rejects unavailable product variant in active store', async () => {
  const fixture = buildCatalogFixture();
  fixture.storeVariants[0].available = false;
  const db = createMockDb(fixture);
  const pos = new PosService(db as any, new CatalogService(db as any), {} as any, {} as any);

  await assert.rejects(
    () =>
      pos.createOrder(TENANT_A, STORE_A1, ACTOR_ID, {
        idempotencyKey: IDEM_1,
        paymentMethod: 'cash',
        confirmPayment: true,
        items: [{ productId: PROD_ID, variantId: VAR_ID, quantity: 1, selections: [] }],
      }),
    (err: any) => err instanceof BadRequestException,
  );
});

test('POS - rejects invalid modifier selection exceeding max_quantity', async () => {
  const db = createMockDb(buildCatalogFixture());
  const pos = new PosService(db as any, new CatalogService(db as any), {} as any, {} as any);

  await assert.rejects(
    () =>
      pos.createOrder(TENANT_A, STORE_A1, ACTOR_ID, {
        idempotencyKey: IDEM_1,
        paymentMethod: 'pix',
        confirmPayment: false,
        items: [
          {
            productId: PROD_ID,
            variantId: VAR_ID,
            quantity: 1,
            selections: [{ optionId: OPT_PAID_ID, quantity: 2 }], // exceeds max_per_option=1
          },
        ],
      }),
    (err: any) => err instanceof BadRequestException,
  );
});

test('POS - walk-in cash order sends null customerId and computes server change', async () => {
  let capturedRpcArgs: any = null;
  const db = createMockDb({
    ...buildCatalogFixture(),
    rpcHandler: async (fn, args) => {
      capturedRpcArgs = { fn, args };
      return {
        data: {
          id: ORDER_1,
          publicToken: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          orderNumber: 42,
          source: 'pos',
          fulfillmentType: 'pickup',
          customerId: null,
          customerName: 'Cliente Balcão',
          subtotalCents: 4800,
          totalCents: 4800,
          operationalStatus: 'accepted',
          paymentMethod: 'cash',
          paymentStatus: 'paid',
          changeForCents: 10000,
          changeCents: 5200,
          cashSessionId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          replayed: false,
        },
        error: null,
      };
    },
  });
  const pos = new PosService(db as any, new CatalogService(db as any), {} as any, {} as any);

  const res = await pos.createOrder(TENANT_A, STORE_A1, ACTOR_ID, {
    idempotencyKey: IDEM_1,
    paymentMethod: 'cash',
    confirmPayment: true,
    changeForCents: 10000,
    items: [{ productId: PROD_ID, variantId: VAR_ID, quantity: 1, selections: [] }],
  });

  assert.equal(capturedRpcArgs.fn, 'create_pos_order');
  assert.equal(capturedRpcArgs.args.p_payload.customerId, null);
  assert.equal(capturedRpcArgs.args.p_payload.confirmPayment, true);
  assert.equal(capturedRpcArgs.args.p_payload.changeForCents, 10000);
  assert.equal(res.changeCents, 5200);
  assert.equal(res.paymentStatus, 'paid');
});

test('POS - maps cash_session_required when confirming cash with closed cash register', async () => {
  const db = createMockDb({
    ...buildCatalogFixture(),
    rpcHandler: async () => ({
      data: null,
      error: { message: 'cash_session_required', code: 'P0001' },
    }),
  });
  const pos = new PosService(db as any, new CatalogService(db as any), {} as any, {} as any);

  await assert.rejects(
    () =>
      pos.createOrder(TENANT_A, STORE_A1, ACTOR_ID, {
        idempotencyKey: IDEM_1,
        paymentMethod: 'cash',
        confirmPayment: true,
        items: [{ productId: PROD_ID, variantId: VAR_ID, quantity: 1, selections: [] }],
      }),
    (err: any) => err instanceof BadRequestException && err.message.includes('caixa aberta'),
  );
});

test('POS - Pix without confirmation stays pending and supports idempotent replay + conflict mapping', async () => {
  let callCount = 0;
  const db = createMockDb({
    ...buildCatalogFixture(),
    rpcHandler: async (_fn, args) => {
      callCount += 1;
      if (callCount === 1) {
        assert.equal(args.p_payload.confirmPayment, false);
        assert.equal(args.p_payload.customerId, CUST_ID);
        return {
          data: {
            id: ORDER_1,
            orderNumber: 10,
            source: 'pos',
            fulfillmentType: 'pickup',
            customerId: CUST_ID,
            customerName: 'Maria Silva',
            subtotalCents: 4800,
            totalCents: 4800,
            operationalStatus: 'accepted',
            paymentMethod: 'pix',
            paymentStatus: 'pending',
            changeForCents: null,
            changeCents: 0,
            cashSessionId: null,
            replayed: false,
          },
          error: null,
        };
      }
      if (callCount === 2) {
        return {
          data: {
            id: ORDER_1,
            orderNumber: 10,
            paymentStatus: 'pending',
            replayed: true,
          },
          error: null,
        };
      }
      return {
        data: null,
        error: { message: 'idempotency_key_reused', code: 'P0001' },
      };
    },
  });
  const pos = new PosService(db as any, new CatalogService(db as any), {} as any, {} as any);

  const first = await pos.createOrder(TENANT_A, STORE_A1, ACTOR_ID, {
    idempotencyKey: IDEM_1,
    customerId: CUST_ID,
    paymentMethod: 'pix',
    confirmPayment: false,
    items: [{ productId: PROD_ID, variantId: VAR_ID, quantity: 1, selections: [] }],
  });
  assert.equal(first.paymentStatus, 'pending');
  assert.equal(first.replayed, false);

  const replay = await pos.createOrder(TENANT_A, STORE_A1, ACTOR_ID, {
    idempotencyKey: IDEM_1,
    customerId: CUST_ID,
    paymentMethod: 'pix',
    confirmPayment: false,
    items: [{ productId: PROD_ID, variantId: VAR_ID, quantity: 1, selections: [] }],
  });
  assert.equal(replay.replayed, true);

  await assert.rejects(
    () =>
      pos.createOrder(TENANT_A, STORE_A1, ACTOR_ID, {
        idempotencyKey: IDEM_1,
        customerId: CUST_ID,
        paymentMethod: 'card',
        confirmPayment: false,
        items: [{ productId: PROD_ID, variantId: VAR_ID, quantity: 1, selections: [] }],
      }),
    (err: any) => err instanceof ConflictException,
  );
});

test('POS - customer search isolates tenants strictly', async () => {
  const db = createMockDb(buildCatalogFixture());
  const pos = new PosService(db as any, new CatalogService(db as any), {} as any, {} as any);

  const resA = await pos.searchCustomers(TENANT_A, { q: '1199999', limit: 10 });
  assert.equal(resA.items.length, 1);
  assert.equal(resA.items[0].name, 'Maria Silva');

  const resB = await pos.searchCustomers(TENANT_B, { q: 'Maria', limit: 10 });
  assert.equal(resB.items.length, 0);
});

// ============================================================================
// KDS UNIT TESTS
// ============================================================================

test('KDS - lists orders strictly for active tenant and store and maps kitchen fields', async () => {
  const db = createMockDb({
    orders: [
      {
        id: ORDER_1,
        tenant_id: TENANT_A,
        store_id: STORE_A1,
        order_number: 15,
        source: 'pos',
        fulfillment_type: 'pickup',
        customer_name: 'Balcão João',
        operational_status: 'accepted',
        payment_method: 'cash',
        payment_status: 'paid',
        notes: 'Embalar separado',
        created_at: '2026-11-13T10:00:00Z',
        updated_at: '2026-11-13T10:00:00Z',
        order_items: [
          {
            id: 'item-1',
            product_name: 'Pizza Calabresa',
            variant_name: 'Grande',
            quantity: 2,
            notes: 'Sem cebola',
            order_item_modifiers: [
              { id: 'mod-1', group_name: 'Borda', option_name: 'Catupiry', quantity: 1 },
            ],
          },
        ],
        order_status_history: [
          {
            id: 'hist-1',
            previous_status: null,
            new_status: 'accepted',
            created_at: '2026-11-13T10:00:00Z',
            reason: 'Pedido lançado no PDV de balcão',
          },
        ],
      },
      {
        id: 'other-store-order',
        tenant_id: TENANT_A,
        store_id: STORE_A2,
        order_number: 99,
        source: 'storefront',
        fulfillment_type: 'delivery',
        customer_name: 'Outro',
        operational_status: 'accepted',
        payment_method: 'pix',
        payment_status: 'pending',
        created_at: '2026-11-13T10:01:00Z',
        updated_at: '2026-11-13T10:01:00Z',
      },
    ],
  });

  const kds = new KdsService(db as any, {} as any);
  const res = await kds.listOrders(TENANT_A, STORE_A1, { status: 'all', fulfillment: 'all' });

  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].orderNumber, 15);
  assert.equal(res.items[0].source, 'pos');
  assert.equal(res.items[0].items[0].notes, 'Sem cebola');
  assert.equal(res.items[0].items[0].modifiers[0].optionName, 'Catupiry');
  assert.equal(res.counts.accepted, 1);
});

test('KDS - transitions delegate to OrdersService and block invalid pairs and concurrency conflicts', async () => {
  const calls: any[] = [];
  const mockOrdersService = {
    transition: async (tenantId: string, storeId: string, orderId: string, actorId: string, input: any) => {
      calls.push({ tenantId, storeId, orderId, actorId, input });
      if (orderId === 'stale-order') {
        throw new ConflictException('O pedido foi atualizado por outro operador.');
      }
      return { id: orderId, operationalStatus: input.nextStatus };
    },
  };

  const kds = new KdsService(createMockDb({}) as any, mockOrdersService as any);

  const started = await kds.transitionOrder(TENANT_A, STORE_A1, ORDER_1, ACTOR_ID, {
    expectedStatus: 'accepted',
    nextStatus: 'preparing',
  });
  assert.equal(started.operationalStatus, 'preparing');

  const finished = await kds.transitionOrder(TENANT_A, STORE_A1, ORDER_1, ACTOR_ID, {
    expectedStatus: 'preparing',
    nextStatus: 'ready',
  });
  assert.equal(finished.operationalStatus, 'ready');
  assert.equal(calls.length, 2);

  // Invalid skip / canceled transition blocked in service
  await assert.rejects(
    () =>
      kds.transitionOrder(TENANT_A, STORE_A1, ORDER_1, ACTOR_ID, {
        expectedStatus: 'accepted',
        nextStatus: 'ready' as any,
      }),
    (err: any) => err instanceof BadRequestException,
  );

  // Concurrent stale status or canceled order conflict
  await assert.rejects(
    () =>
      kds.transitionOrder(TENANT_A, STORE_A1, 'stale-order', ACTOR_ID, {
        expectedStatus: 'accepted',
        nextStatus: 'preparing',
      }),
    (err: any) => err instanceof ConflictException,
  );
});

test('KDS - getOrderDetail throws NotFoundException for cross-store order', async () => {
  const db = createMockDb({
    orders: [
      {
        id: ORDER_1,
        tenant_id: TENANT_A,
        store_id: STORE_A2,
        order_number: 5,
        operational_status: 'accepted',
      },
    ],
  });
  const kds = new KdsService(db as any, {} as any);
  await assert.rejects(
    () => kds.getOrderDetail(TENANT_A, STORE_A1, ORDER_1),
    (err: any) => err instanceof NotFoundException,
  );
});

// ============================================================================
// RBAC & ENTITLEMENTS GUARD TESTS FOR POS / KDS
// ============================================================================

test('EntitlementsGuard - enforces pos/kds module keys and dependency on orders', async () => {
  const makeGuard = (requiredModule: 'pos' | 'kds', activeKeys: string[]) => {
    const admin = {
      from: () => ({
        select() {
          return this;
        },
        eq() {
          return this;
        },
        single: async () => ({
          data: {
            plans: {
              plan_entitlements: activeKeys.map((key) => ({ modules: { key } })),
            },
          },
          error: null,
        }),
      }),
    };
    const guard = new EntitlementsGuard(
      { getAllAndOverride: () => requiredModule } as any,
      { getAdminClient: () => admin } as any,
    );
    const context: any = {
      getHandler: () => null,
      getClass: () => null,
      switchToHttp: () => ({ getRequest: () => ({ tenant: { id: TENANT_A } }) }),
    };
    return guard.canActivate(context);
  };

  // Starter plan lacks pos & kds -> 403
  await assert.rejects(
    () => makeGuard('pos', ['core_saas', 'catalog', 'orders', 'storefront']),
    (err: any) => err instanceof ForbiddenException,
  );
  await assert.rejects(
    () => makeGuard('kds', ['core_saas', 'catalog', 'orders', 'storefront']),
    (err: any) => err instanceof ForbiddenException,
  );

  // Module enabled WITHOUT dependency 'orders' -> 403
  await assert.rejects(
    () => makeGuard('pos', ['core_saas', 'pos']),
    (err: any) => err instanceof ForbiddenException && err.message.includes('orders'),
  );

  // Pro plan with pos + kds + orders -> allowed
  assert.equal(await makeGuard('pos', ['orders', 'pos']), true);
  assert.equal(await makeGuard('kds', ['orders', 'kds']), true);
});

test('Controllers & PermissionsGuard - PosController and KdsController metadata and role enforcement', () => {
  assert.equal(Reflect.getMetadata(MODULE_KEY, PosController), 'pos');
  assert.equal(Reflect.getMetadata(MODULE_KEY, KdsController), 'kds');

  assert.deepEqual(
    Reflect.getMetadata(PERMISSIONS_KEY, PosController.prototype.createOrder),
    [Permissions.POS_ACCESS, Permissions.POS_CREATE_ORDER],
  );
  assert.deepEqual(
    Reflect.getMetadata(PERMISSIONS_KEY, KdsController.prototype.transition),
    [Permissions.KDS_VIEW, Permissions.KDS_UPDATE_STATUS],
  );

  const permGuard = new PermissionsGuard({
    getAllAndOverride: (key: string, targets: any[]) =>
      Reflect.getMetadata(key, targets[0]),
  } as any);

  const ctx = (role: string, handler: any): any => ({
    getHandler: () => handler,
    getClass: () => (handler === PosController.prototype.createOrder ? PosController : KdsController),
    switchToHttp: () => ({ getRequest: () => ({ tenant: { id: TENANT_A, role } }) }),
  });

  // Cashier allowed on POS, blocked on KDS
  assert.equal(permGuard.canActivate(ctx('cashier', PosController.prototype.createOrder)), true);
  assert.throws(
    () => permGuard.canActivate(ctx('cashier', KdsController.prototype.transition)),
    ForbiddenException,
  );

  // Kitchen allowed on KDS, blocked on POS
  assert.equal(permGuard.canActivate(ctx('kitchen', KdsController.prototype.transition)), true);
  assert.throws(
    () => permGuard.canActivate(ctx('kitchen', PosController.prototype.createOrder)),
    ForbiddenException,
  );

  // Driver blocked on both
  assert.throws(
    () => permGuard.canActivate(ctx('driver', PosController.prototype.createOrder)),
    ForbiddenException,
  );
  assert.throws(
    () => permGuard.canActivate(ctx('driver', KdsController.prototype.transition)),
    ForbiddenException,
  );
});

import test from 'node:test';
import assert from 'node:assert/strict';
import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { OrdersController, PublicOrderTrackingController } from './modules/orders/orders.controller.js';
import { OrdersService } from './modules/orders/orders.service.js';
import {
  DeterministicHarnessGeocodingProvider,
  GeoapifyGeocodingProvider,
  UnconfiguredGeocodingProvider,
} from './modules/orders/geocoding.provider.js';
import { CatalogService } from './modules/catalog/catalog.service.js';
import { PublicCatalogService } from './modules/catalog/public-catalog.service.js';
import { SupabaseService } from './core/supabase/supabase.service.js';
import { AuthGuard } from './core/guards/auth.guard.js';
import { TenantGuard } from './core/guards/tenant.guard.js';
import { StoreGuard } from './core/guards/store.guard.js';
import { PermissionsGuard } from './core/guards/permissions.guard.js';
import { EntitlementsGuard } from './core/guards/entitlements.guard.js';

type StoredOrder = {
  id: string;
  public_token?: string;
  tenant_id: string;
  store_id: string;
  order_number: number;
  customer_name: string;
  customer_phone: string;
  fulfillment_type: 'delivery' | 'pickup';
  delivery_zone_name: string | null;
  subtotal_cents?: number;
  delivery_fee_cents?: number;
  total_cents: number;
  payment_method: string;
  payment_status: string;
  operational_status: string;
  assigned_driver_id?: string | null;
  assigned_at?: string | null;
  created_at: string;
  updated_at: string;
  stores?: { name: string };
  order_items: { id: string; product_name: string; variant_name: string; quantity: number; total_cents: number }[];
  order_status_history: {
    id: string;
    previous_status: string | null;
    new_status: string;
    changed_by_user_id: string;
    reason: string | null;
    created_at: string;
  }[];
};

const TENANT_A = '20000000-0000-4000-8000-000000000001';
const TENANT_B = '20000000-0000-4000-8000-000000000002';
const STORE_A1 = '30000000-0000-4000-8000-000000000001';
const STORE_A2 = '30000000-0000-4000-8000-000000000002';
const STORE_B1 = '30000000-0000-4000-8000-000000000003';

const USERS: Record<string, { id: string; email: string }> = {
  owner: { id: '10000000-0000-4000-8000-000000000001', email: 'owner@a.local' },
  attendant: { id: '10000000-0000-4000-8000-000000000002', email: 'attendant@a.local' },
  kitchen: { id: '10000000-0000-4000-8000-000000000003', email: 'kitchen@a.local' },
  driver: { id: '10000000-0000-4000-8000-000000000004', email: 'driver@a.local' },
  tenantB: { id: '10000000-0000-4000-8000-000000000005', email: 'owner@b.local' },
};

function createFakeDatabase() {
  const tenants = [
    { id: TENANT_A, name: 'Empresa A', slug: 'empresa-a', status: 'active' },
    { id: TENANT_B, name: 'Empresa B', slug: 'empresa-b', status: 'active' },
  ];
  const stores = [
    { id: STORE_A1, tenant_id: TENANT_A, name: 'Loja A1', slug: 'loja-a1', status: 'active' },
    { id: STORE_A2, tenant_id: TENANT_A, name: 'Loja A2', slug: 'loja-a2', status: 'active' },
    { id: STORE_B1, tenant_id: TENANT_B, name: 'Loja B1', slug: 'loja-b1', status: 'active' },
  ];
  const tenantMemberships = [
    { tenant_id: TENANT_A, user_id: USERS.owner.id, status: 'active', roles: { code: 'owner' } },
    { tenant_id: TENANT_A, user_id: USERS.attendant.id, status: 'active', roles: { code: 'attendant' } },
    { tenant_id: TENANT_A, user_id: USERS.kitchen.id, status: 'active', roles: { code: 'kitchen' } },
    { tenant_id: TENANT_A, user_id: USERS.driver.id, status: 'active', roles: { code: 'driver' } },
    { tenant_id: TENANT_B, user_id: USERS.tenantB.id, status: 'active', roles: { code: 'owner' } },
  ];
  const storeMemberships = [
    { store_id: STORE_A1, user_id: USERS.attendant.id, status: 'active' },
    { store_id: STORE_A1, user_id: USERS.kitchen.id, status: 'active' },
    { store_id: STORE_A1, user_id: USERS.driver.id, status: 'active' },
    { store_id: STORE_B1, user_id: USERS.tenantB.id, status: 'active' },
  ];
  const catalogSubscriptions = new Set<string>([TENANT_A, TENANT_B]);

  const profiles = [
    { id: USERS.driver.id, full_name: 'Carlos Eduardo Motorista', email: USERS.driver.email },
  ];
  const orderDriverAssignments: Record<string, unknown>[] = [];

  const orders: StoredOrder[] = [
    {
      id: '40000000-0000-4000-8000-000000000001',
      public_token: '80000000-0000-4000-8000-000000000001',
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      order_number: 101,
      customer_name: 'Maria Clara',
      customer_phone: '11999990001',
      fulfillment_type: 'delivery',
      delivery_zone_name: 'Centro',
      subtotal_cents: 3800,
      delivery_fee_cents: 700,
      total_cents: 4500,
      payment_method: 'pix',
      payment_status: 'pending',
      operational_status: 'pending',
      assigned_driver_id: null,
      assigned_at: null,
      created_at: '2026-11-11T12:00:00.000Z',
      updated_at: '2026-11-11T12:00:00.000Z',
      stores: { name: 'Loja A1' },
      order_items: [{ id: 'i1', product_name: 'Burger Clássico', variant_name: 'Padrão', quantity: 1, total_cents: 3800 }],
      order_status_history: [],
    },
    {
      id: '40000000-0000-4000-8000-000000000002',
      public_token: '80000000-0000-4000-8000-000000000002',
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      order_number: 102,
      customer_name: 'João Retirada',
      customer_phone: '11999990002',
      fulfillment_type: 'pickup',
      delivery_zone_name: null,
      subtotal_cents: 2500,
      delivery_fee_cents: 0,
      total_cents: 2500,
      payment_method: 'card',
      payment_status: 'pending',
      operational_status: 'ready',
      assigned_driver_id: null,
      assigned_at: null,
      created_at: '2026-11-11T11:50:00.000Z',
      updated_at: '2026-11-11T11:55:00.000Z',
      stores: { name: 'Loja A1' },
      order_items: [{ id: 'i2', product_name: 'Pizza Margherita', variant_name: 'Média', quantity: 1, total_cents: 2500 }],
      order_status_history: [],
    },
    {
      id: '40000000-0000-4000-8000-000000000003',
      public_token: '80000000-0000-4000-8000-000000000003',
      tenant_id: TENANT_A,
      store_id: STORE_A2,
      order_number: 201,
      customer_name: 'Ana Loja A2',
      customer_phone: '11999990003',
      fulfillment_type: 'delivery',
      delivery_zone_name: 'Sul',
      subtotal_cents: 3200,
      delivery_fee_cents: 0,
      total_cents: 3200,
      payment_method: 'cash',
      payment_status: 'pending',
      operational_status: 'pending',
      assigned_driver_id: null,
      assigned_at: null,
      created_at: '2026-11-11T12:05:00.000Z',
      updated_at: '2026-11-11T12:05:00.000Z',
      stores: { name: 'Loja A2' },
      order_items: [{ id: 'i3', product_name: 'Combo A2', variant_name: 'Único', quantity: 1, total_cents: 3200 }],
      order_status_history: [],
    },
    {
      id: '40000000-0000-4000-8000-000000000004',
      public_token: '80000000-0000-4000-8000-000000000004',
      tenant_id: TENANT_B,
      store_id: STORE_B1,
      order_number: 301,
      customer_name: 'Carlos Tenant B',
      customer_phone: '11999990004',
      fulfillment_type: 'delivery',
      delivery_zone_name: 'Norte',
      subtotal_cents: 5000,
      delivery_fee_cents: 0,
      total_cents: 5000,
      payment_method: 'pix',
      payment_status: 'pending',
      operational_status: 'pending',
      assigned_driver_id: null,
      assigned_at: null,
      created_at: '2026-11-11T12:10:00.000Z',
      updated_at: '2026-11-11T12:10:00.000Z',
      stores: { name: 'Loja B1' },
      order_items: [{ id: 'i4', product_name: 'Temaki B', variant_name: 'Salmão', quantity: 2, total_cents: 5000 }],
      order_status_history: [],
    },
  ];

  const client = {
    setCatalogEntitlement(tenantId: string, enabled: boolean) {
      if (enabled) catalogSubscriptions.add(tenantId);
      else catalogSubscriptions.delete(tenantId);
    },
    from(table: string) {
      const filters: Array<(row: Record<string, unknown>) => boolean> = [];
      let limitRange: [number, number] | null = null;
      let orderDesc = false;

      const applyFilters = (rows: Record<string, unknown>[]) =>
        rows.filter((row) => filters.every((fn) => fn(row)));

      const resolveRows = (): Record<string, unknown>[] => {
        if (table === 'tenants') return tenants as unknown as Record<string, unknown>[];
        if (table === 'stores') return stores as unknown as Record<string, unknown>[];
        if (table === 'tenant_memberships') {
          return tenantMemberships.map((m) => ({
            ...m,
            tenants: tenants.find((t) => t.id === m.tenant_id) ?? null,
          })) as unknown as Record<string, unknown>[];
        }
        if (table === 'store_memberships') return storeMemberships as unknown as Record<string, unknown>[];
        if (table === 'subscriptions') {
          return Array.from(catalogSubscriptions).map((tenantId) => ({
            tenant_id: tenantId,
            status: 'active',
            plans: { plan_entitlements: [{ modules: { key: 'catalog' } }] },
          }));
        }
        if (table === 'orders') return orders as unknown as Record<string, unknown>[];
        if (table === 'profiles') return profiles as unknown as Record<string, unknown>[];
        if (table === 'order_driver_assignments') return orderDriverAssignments;
        return [];
      };

      const executeQuery = () => {
        let rows = applyFilters(resolveRows());
        if (orderDesc) {
          rows = [...rows].sort((a, b) =>
            String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')),
          );
        }
        const total = rows.length;
        if (limitRange) {
          rows = rows.slice(limitRange[0], limitRange[1] + 1);
        }
        return { data: rows, error: null, count: total };
      };

      const builder: any = {
        select() {
          return builder;
        },
        eq(column: string, value: unknown) {
          filters.push((row) => row[column] === value);
          return builder;
        },
        gte(column: string, value: string) {
          filters.push((row) => String(row[column] ?? '') >= value);
          return builder;
        },
        lte(column: string, value: string) {
          filters.push((row) => String(row[column] ?? '') <= value);
          return builder;
        },
        in(column: string, values: unknown[]) {
          filters.push((row) => values.includes(row[column]));
          return builder;
        },
        or(expr: string) {
          const clauses = expr.split(',').map((c) => c.trim()).filter(Boolean);
          filters.push((row) =>
            clauses.some((clause) => {
              const eqMatch = clause.match(/^([a-z0-9_]+)\.eq\.(.+)$/i);
              if (eqMatch) {
                const [, col, val] = eqMatch;
                return String(row[col!] ?? '') === val;
              }
              const ilikeMatch = clause.match(/^([a-z0-9_]+)\.ilike\.(.+)$/i);
              if (ilikeMatch) {
                const [, col, pat] = ilikeMatch;
                const needle = pat!.replace(/%/g, '').toLowerCase();
                return String(row[col!] ?? '').toLowerCase().includes(needle);
              }
              return false;
            }),
          );
          return builder;
        },
        ilike(column: string, pattern: string) {
          const needle = pattern.replace(/%/g, '').toLowerCase();
          filters.push((row) => String(row[column] ?? '').toLowerCase().includes(needle));
          return builder;
        },
        order(_column: string, opts?: { ascending?: boolean }) {
          orderDesc = opts?.ascending === false;
          return builder;
        },
        range(from: number, to: number) {
          limitRange = [from, to];
          return Promise.resolve(executeQuery());
        },
        single() {
          const { data } = executeQuery();
          if (data.length === 0) return Promise.resolve({ data: null, error: { message: 'Not found' } });
          return Promise.resolve({ data: data[0], error: null });
        },
        maybeSingle() {
          const { data } = executeQuery();
          return Promise.resolve({ data: data[0] ?? null, error: null });
        },
        then(onFulfilled?: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) {
          return Promise.resolve(executeQuery()).then(onFulfilled, onRejected);
        },
      };
      return builder;
    },
    async rpc(fnName: string, args: Record<string, unknown>) {
      if (fnName === 'is_operational_user_eligible') {
        return { data: true, error: null };
      }
      if (fnName !== 'transition_order_status') {
        return { data: null, error: { message: 'unknown_rpc' } };
      }
      const order = orders.find(
        (row) =>
          row.id === args.p_order_id &&
          row.tenant_id === args.p_tenant_id &&
          row.store_id === args.p_store_id,
      );
      if (!order) {
        return { data: null, error: { code: 'P0001', message: 'order_not_found' } };
      }
      if (order.operational_status !== args.p_expected_status) {
        return { data: null, error: { code: 'PT409', message: 'stale_order_status' } };
      }
      const next = String(args.p_next_status);
      const reason = typeof args.p_reason === 'string' ? args.p_reason.trim() : '';
      const allowed =
        (next === 'accepted' && order.operational_status === 'pending') ||
        (next === 'preparing' && order.operational_status === 'accepted') ||
        (next === 'ready' && order.operational_status === 'preparing') ||
        (next === 'dispatched' && order.operational_status === 'ready' && order.fulfillment_type === 'delivery') ||
        (next === 'delivered' &&
          ((order.operational_status === 'ready' && order.fulfillment_type === 'pickup') ||
            (order.operational_status === 'dispatched' && order.fulfillment_type === 'delivery'))) ||
        (next === 'canceled' && ['pending', 'accepted'].includes(order.operational_status) && reason.length > 0);
      if (!allowed) {
        return { data: null, error: { code: 'P0001', message: 'invalid_order_transition' } };
      }
      const previous = order.operational_status;
      order.operational_status = next;
      order.updated_at = new Date().toISOString();
      order.order_status_history.push({
        id: `hist-${order.order_status_history.length + 1}`,
        previous_status: previous,
        new_status: next,
        changed_by_user_id: String(args.p_actor_id),
        reason: reason || null,
        created_at: order.updated_at,
      });
      return {
        data: {
          id: order.id,
          operationalStatus: next,
          previousStatus: previous,
          updatedAt: order.updated_at,
        },
        error: null,
      };
    },
  };

  return { client, orders, stores, orderDriverAssignments };
}

async function setupOrdersHttpApp() {
  const db = createFakeDatabase();
  const mockSupabase = {
    getAdminClient: () => db.client,
    validateUserToken: async (token: string) => USERS[token] ?? null,
  };
  const moduleRef = await Test.createTestingModule({
    controllers: [OrdersController, PublicOrderTrackingController],
    providers: [
      OrdersService,
      { provide: CatalogService, useValue: {} },
      { provide: PublicCatalogService, useValue: {} },
      AuthGuard,
      TenantGuard,
      StoreGuard,
      PermissionsGuard,
      EntitlementsGuard,
      { provide: SupabaseService, useValue: mockSupabase },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  await app.listen(0, '127.0.0.1');
  const baseUrl = await app.getUrl();

  const call = (
    path: string,
    options: RequestInit = {},
    {
      token = 'owner',
      tenantId = TENANT_A,
      storeId = STORE_A1,
    }: { token?: string; tenantId?: string; storeId?: string } = {},
  ) =>
    fetch(`${baseUrl}/orders${path}`, {
      ...options,
      headers: {
        'content-type': 'application/json',
        ...(tenantId ? { 'x-tenant-id': tenantId } : {}),
        ...(storeId ? { 'x-store-id': storeId } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(options.headers || {}),
      },
    });

  return { app, baseUrl, db, call };
}

test('Orders HTTP: enforces Auth, Tenant, Store, Entitlements and RBAC boundaries', async () => {
  const { app, db, call } = await setupOrdersHttpApp();
  try {
    // 1. Unauthenticated / invalid token -> 401
    assert.equal((await call('', {}, { token: '' })).status, 401);
    assert.equal((await call('', {}, { token: 'unknown' })).status, 401);

    // 2. Missing context headers -> 400
    assert.equal((await call('', {}, { tenantId: '' })).status, 400);
    assert.equal((await call('', {}, { storeId: '' })).status, 400);

    // 3. Cross-tenant header rejected by TenantGuard -> 403
    assert.equal((await call('', {}, { token: 'owner', tenantId: TENANT_B, storeId: STORE_B1 })).status, 403);

    // 4. Store belonging to another tenant rejected by StoreGuard -> 403
    assert.equal((await call('', {}, { token: 'owner', tenantId: TENANT_A, storeId: STORE_B1 })).status, 403);

    // 5. Scoped role (attendant / kitchen / driver) without membership on STORE_A2 -> 403
    assert.equal((await call('', {}, { token: 'attendant', tenantId: TENANT_A, storeId: STORE_A2 })).status, 403);
    assert.equal((await call('', {}, { token: 'owner', tenantId: TENANT_A, storeId: STORE_A2 })).status, 200);

    // 6. RBAC (MVP-20/22): driver NÃO pode listar pedidos gerais (/orders), nem alterar status/cancelar
    assert.equal((await call('', {}, { token: 'driver' })).status, 403);
    const driverPatch = await call(
      `/${db.orders[0].id}/status`,
      { method: 'PATCH', body: JSON.stringify({ expectedStatus: 'pending', nextStatus: 'accepted' }) },
      { token: 'driver' },
    );
    assert.equal(driverPatch.status, 403);

    // 7. RBAC: attendant and kitchen can advance status, but CANNOT cancel (ORDERS_CANCEL required)
    const kitchenCancel = await call(
      `/${db.orders[0].id}/cancel`,
      { method: 'PATCH', body: JSON.stringify({ expectedStatus: 'pending', nextStatus: 'canceled', reason: 'Teste' }) },
      { token: 'kitchen' },
    );
    assert.equal(kitchenCancel.status, 403);

    const attendantCancel = await call(
      `/${db.orders[0].id}/cancel`,
      { method: 'PATCH', body: JSON.stringify({ expectedStatus: 'pending', nextStatus: 'canceled', reason: 'Teste' }) },
      { token: 'attendant' },
    );
    assert.equal(attendantCancel.status, 403);

    // 8. EntitlementsGuard: missing catalog module -> 403
    db.client.setCatalogEntitlement(TENANT_A, false);
    assert.equal((await call('', {}, { token: 'owner' })).status, 403);
    db.client.setCatalogEntitlement(TENANT_A, true);
  } finally {
    await app.close();
  }
});

test('Orders HTTP: enforces strict tenant/store scoping on list, detail, search, transitions and 409 conflicts', async () => {
  const { app, db, call } = await setupOrdersHttpApp();
  try {
    // 1. Listing returns only orders scoped to active tenant & store
    const listA1 = await (await call('?active=true&limit=100')).json() as { items: StoredOrder[]; total: number };
    assert.equal(listA1.total, 2);
    assert.deepEqual(listA1.items.map((o) => o.order_number).sort(), [101, 102]);
    assert.ok(Array.isArray(listA1.items[0].order_items));

    // Search supports #101 and customer name
    const hashSearch = await (await call('?search=%23101')).json() as { items: StoredOrder[]; total: number };
    assert.equal(hashSearch.total, 1);
    assert.equal(hashSearch.items[0].id, db.orders[0].id);

    // Store A2 returns only store A2 orders
    const listA2 = await (await call('', {}, { storeId: STORE_A2 })).json() as { items: StoredOrder[]; total: number };
    assert.equal(listA2.total, 1);
    assert.equal(listA2.items[0].order_number, 201);

    // 2. Cross-store and cross-tenant detail/transition attempts return 404
    assert.equal((await call(`/${db.orders[0].id}`, {}, { storeId: STORE_A2 })).status, 404);
    assert.equal(
      (await call(`/${db.orders[0].id}`, {}, { token: 'tenantB', tenantId: TENANT_B, storeId: STORE_B1 })).status,
      404,
    );
    const crossStoreTransition = await call(
      `/${db.orders[0].id}/status`,
      { method: 'PATCH', body: JSON.stringify({ expectedStatus: 'pending', nextStatus: 'accepted' }) },
      { storeId: STORE_A2 },
    );
    assert.equal(crossStoreTransition.status, 404);

    // 3. Pickup order cannot transition to dispatched (400), must go ready -> delivered
    const invalidDispatch = await call(`/${db.orders[1].id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ expectedStatus: 'ready', nextStatus: 'dispatched' }),
    });
    assert.equal(invalidDispatch.status, 400);

    const pickupDone = await call(`/${db.orders[1].id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ expectedStatus: 'ready', nextStatus: 'delivered' }),
    });
    assert.equal(pickupDone.status, 200);
    assert.equal(((await pickupDone.json()) as { operationalStatus: string }).operationalStatus, 'delivered');

    // 4. Kitchen advances delivery order pending -> accepted -> preparing -> ready -> dispatched -> delivered
    for (const [expectedStatus, nextStatus, actor] of [
      ['pending', 'accepted', 'attendant'],
      ['accepted', 'preparing', 'kitchen'],
      ['preparing', 'ready', 'kitchen'],
      ['ready', 'dispatched', 'attendant'],
      ['dispatched', 'delivered', 'owner'],
    ] as const) {
      const res = await call(
        `/${db.orders[0].id}/status`,
        { method: 'PATCH', body: JSON.stringify({ expectedStatus, nextStatus }) },
        { token: actor },
      );
      assert.equal(res.status, 200);
    }

    // 5. Stale expectedStatus returns 409 Conflict
    const staleRes = await call(`/${db.orders[0].id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ expectedStatus: 'pending', nextStatus: 'accepted' }),
    });
    assert.equal(staleRes.status, 409);

    // 6. Cancel validations and execution by owner on STORE_A2 order #201
    // Calling /status with canceled is rejected (400)
    assert.equal(
      (
        await call(
          `/${db.orders[2].id}/status`,
          { method: 'PATCH', body: JSON.stringify({ expectedStatus: 'pending', nextStatus: 'canceled', reason: 'Falta item' }) },
          { storeId: STORE_A2 },
        )
      ).status,
      400,
    );
    // Calling /cancel without min 3-char reason is rejected (400)
    assert.equal(
      (
        await call(
          `/${db.orders[2].id}/cancel`,
          { method: 'PATCH', body: JSON.stringify({ expectedStatus: 'pending', nextStatus: 'canceled', reason: 'ok' }) },
          { storeId: STORE_A2 },
        )
      ).status,
      400,
    );
    // Valid cancel succeeds and records history reason
    const canceled = await call(
      `/${db.orders[2].id}/cancel`,
      { method: 'PATCH', body: JSON.stringify({ expectedStatus: 'pending', nextStatus: 'canceled', reason: 'Ingrediente indisponível' }) },
      { storeId: STORE_A2 },
    );
    assert.equal(canceled.status, 200);
    const detail = await (await call(`/${db.orders[2].id}`, {}, { storeId: STORE_A2 })).json() as StoredOrder;
    assert.equal(detail.operational_status, 'canceled');
    assert.equal(detail.order_status_history[0]?.reason, 'Ingrediente indisponível');
  } finally {
    await app.close();
  }
});

test('Public Order Tracking HTTP: enforces token isolation, exposes safe P3B driver first name & timeline history, and strips all internal/PII fields', async () => {
  const { app, baseUrl, db } = await setupOrdersHttpApp();
  try {
    // 1. Invalid UUID token -> 400; Non-existent UUID token -> 404
    assert.equal((await fetch(`${baseUrl}/public/orders/not-a-valid-uuid`)).status, 400);
    assert.equal(
      (await fetch(`${baseUrl}/public/orders/00000000-0000-4000-8000-999999999999`)).status,
      404,
    );

    // 2. Pickup order tracking has delivery: null and no driver info
    const pickupRes = await fetch(
      `${baseUrl}/public/orders/80000000-0000-4000-8000-000000000002`,
    );
    assert.equal(pickupRes.status, 200);
    const pickupBody = (await pickupRes.json()) as Record<string, any>;
    assert.equal(pickupBody.orderNumber, 102);
    assert.equal(pickupBody.fulfillmentType, 'pickup');
    assert.equal(pickupBody.operationalStatus, 'ready');
    assert.equal(pickupBody.delivery, null);

    // 3. Delivery order with transitions and P3B driver assignment
    const order101 = db.orders[0]!;
    order101.operational_status = 'dispatched';
    order101.assigned_driver_id = USERS.driver.id;
    order101.assigned_at = '2026-11-11T12:18:00.000Z';
    order101.order_status_history = [
      {
        id: 'h1',
        previous_status: 'pending',
        new_status: 'accepted',
        changed_by_user_id: USERS.owner.id,
        reason: 'Internal note not for customer',
        created_at: '2026-11-11T12:02:00.000Z',
      },
      {
        id: 'h2',
        previous_status: 'accepted',
        new_status: 'preparing',
        changed_by_user_id: USERS.kitchen.id,
        reason: null,
        created_at: '2026-11-11T12:05:00.000Z',
      },
      {
        id: 'h3',
        previous_status: 'preparing',
        new_status: 'ready',
        changed_by_user_id: USERS.kitchen.id,
        reason: null,
        created_at: '2026-11-11T12:15:00.000Z',
      },
      {
        id: 'h4',
        previous_status: 'ready',
        new_status: 'dispatched',
        changed_by_user_id: USERS.driver.id,
        reason: null,
        created_at: '2026-11-11T12:20:00.000Z',
      },
    ];

    const deliveryRes = await fetch(
      `${baseUrl}/public/orders/80000000-0000-4000-8000-000000000001`,
    );
    assert.equal(deliveryRes.status, 200);
    const deliveryBody = (await deliveryRes.json()) as Record<string, any>;
    assert.equal(deliveryBody.orderNumber, 101);
    assert.equal(deliveryBody.fulfillmentType, 'delivery');
    assert.equal(deliveryBody.operationalStatus, 'dispatched');
    assert.equal(deliveryBody.subtotalCents, 3800);
    assert.equal(deliveryBody.deliveryFeeCents, 700);
    assert.equal(deliveryBody.totalCents, 4500);
    assert.deepEqual(deliveryBody.delivery, {
      driverAssigned: true,
      driverDisplayName: 'Carlos', // Only sanitized first name!
      assignedAt: '2026-11-11T12:18:00.000Z',
      zoneName: 'Centro',
    });
    assert.equal(deliveryBody.statusHistory.length, 5);
    assert.equal(deliveryBody.statusHistory[0].status, 'pending');
    assert.equal(deliveryBody.statusHistory[1].status, 'accepted');
    assert.equal(deliveryBody.statusHistory[1].reason, null); // Non-canceled reason is never leaked
    assert.equal(deliveryBody.statusHistory[4].status, 'dispatched');

    // Verify strict absence of internal IDs, tenant/store IDs, customer PII, and driver PII
    const serialized = JSON.stringify(deliveryBody);
    assert.equal('id' in deliveryBody, false);
    assert.equal('tenant_id' in deliveryBody, false);
    assert.equal('store_id' in deliveryBody, false);
    assert.equal('customer_name' in deliveryBody, false);
    assert.equal('customer_phone' in deliveryBody, false);
    assert.equal('assigned_driver_id' in deliveryBody, false);
    assert.equal(serialized.includes(USERS.driver.id), false);
    assert.equal(serialized.includes(USERS.driver.email), false);
    assert.equal(serialized.includes('Motorista'), false); // Surname stripped
    assert.equal(serialized.includes('11999990001'), false);
    assert.equal(serialized.includes(TENANT_A), false);
  } finally {
    await app.close();
  }
});

test('03C.5A Geographic Checkout Foundation: blocks quote/order when geocoder is absent and maps stale/uncovered errors safely', async () => {
  const mockDb: any = {
    from(table: string) {
      if (table === 'store_order_settings') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { delivery_enabled: true }, error: null }),
              }),
            }),
          }),
        };
      }
      if (table === 'catalog_product_groups') {
        return {
          select: () => ({
            eq: () => ({
              eq: async () => ({ data: [], error: null }),
            }),
          }),
        };
      }
      return {};
    },
    rpc: async (fn: string, args: Record<string, any>) => {
      if (fn === 'create_delivery_quote') {
        return {
          data: {
            quoteId: '90000000-0000-4000-8000-000000000001',
            mode: 'SHADOW',
            decision: 'allowed',
            covered: true,
            areaId: '90000000-0000-4000-8000-000000000002',
            areaName: 'Área Central',
            ruleKind: 'polygon',
            ruleVersion: 3,
            priority: 10,
            feeCents: 650,
            confirmedCoordinates: { longitude: args.p_longitude, latitude: args.p_latitude },
            addressHash: args.p_address_hash,
            expiresAt: new Date(Date.now() + 900_000).toISOString(),
          },
          error: null,
        };
      }
      if (fn === 'create_public_order') {
        if (args.p_payload?.expectedDeliveryFeeCents === 999) {
          return { data: null, error: { message: 'delivery_quote_stale' } };
        }
        if (args.p_payload?.expectedDeliveryFeeCents === 888) {
          return { data: null, error: { message: 'delivery_address_not_covered' } };
        }
        return {
          data: {
            id: '90000000-0000-4000-8000-000000000099',
            publicToken: '90000000-0000-4000-8000-000000000098',
            orderNumber: 501,
            totalCents: 3150,
            deliveryFeeCents: 650,
            operationalStatus: 'pending',
            paymentStatus: 'pending',
            replayed: false,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
  };

  const mockCatalog: any = {
    get: async () => ({ id: '33333333-3333-4333-8333-333333333333', name: 'Combo' }),
    variantsForStore: async () => ({
      items: [
        {
          id: '44444444-4444-4444-8444-444444444444',
          name: 'Padrão',
          active: true,
          availability: { available: true },
        },
      ],
    }),
    price: async () => ({ baseCents: 2500, extrasCents: 0, totalCents: 2500 }),
  };

  const mockPublicCatalog: any = {
    resolve: async () => ({
      tenant: { id: TENANT_A, slug: 'empresa-a' },
      store: { id: STORE_A1, slug: 'loja-a1' },
    }),
  };

  // 1) UnconfiguredGeocodingProvider must block quotes and geographic confirmations with 503
  const unconfiguredService = new OrdersService(
    { getAdminClient: () => mockDb } as any,
    mockCatalog,
    mockPublicCatalog,
    new UnconfiguredGeocodingProvider(),
  );

  await assert.rejects(
    () =>
      unconfiguredService.quotePublicDelivery('empresa-a', 'loja-a1', {
        address: {
          zipCode: '01310100',
          street: 'Avenida Paulista',
          number: '1000',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
        },
      }),
    (err: any) => err?.status === 503,
  );

  await assert.rejects(
    () =>
      unconfiguredService.createPublicOrder('empresa-a', 'loja-a1', {
        idempotencyKey: '11111111-1111-4111-8111-111111111111',
        expectedSubtotalCents: 2500,
        expectedDeliveryFeeCents: 650,
        customer: { name: 'Cliente Geo', phone: '11999990000' },
        fulfillmentType: 'delivery',
        deliveryQuoteId: '90000000-0000-4000-8000-000000000001',
        deliveryAddress: {
          zipCode: '01310-100',
          street: 'Avenida Paulista',
          number: '1000',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
        },
        paymentMethod: 'pix',
        items: [
          {
            productId: '33333333-3333-4333-8333-333333333333',
            variantId: '44444444-4444-4444-8444-444444444444',
            quantity: 1,
            selections: [],
          },
        ],
      }),
    (err: any) => err?.status === 503,
  );

  // 2) DeterministicHarnessGeocodingProvider in test harness mode
  const prevEnv = process.env.GEO_HARNESS_DETERMINISTIC_GEOCODER;
  process.env.GEO_HARNESS_DETERMINISTIC_GEOCODER = '1';
  try {
    const harnessService = new OrdersService(
      { getAdminClient: () => mockDb } as any,
      mockCatalog,
      mockPublicCatalog,
      new DeterministicHarnessGeocodingProvider(),
    );

    const quote = await harnessService.quotePublicDelivery('empresa-a', 'loja-a1', {
      address: {
        zipCode: '01310100',
        street: 'Avenida Paulista',
        number: '1000',
        neighborhood: 'Bela Vista',
        city: 'São Paulo',
      },
    });
    assert.equal(quote.covered, true);
    assert.equal(quote.decision, 'allowed');
    if (quote.decision === 'allowed') {
      assert.equal(quote.feeCents, 650);
      assert.equal(quote.ruleVersion, 3);
    }

    // Unresolvable address -> 422
    await assert.rejects(
      () =>
        harnessService.quotePublicDelivery('empresa-a', 'loja-a1', {
          address: {
            zipCode: '01310100',
            street: 'Rua Inexistente',
            number: '100',
            neighborhood: 'Centro',
            city: 'São Paulo',
          },
        }),
      (err: any) => err?.status === 422,
    );

    // Stale quote / fee change between quote and confirmation -> 409 Conflict
    await assert.rejects(
      () =>
        harnessService.createPublicOrder('empresa-a', 'loja-a1', {
          idempotencyKey: '11111111-1111-4111-8111-111111111112',
          expectedSubtotalCents: 2500,
          expectedDeliveryFeeCents: 999,
          customer: { name: 'Cliente Geo', phone: '11999990000' },
          fulfillmentType: 'delivery',
          deliveryQuoteId: '90000000-0000-4000-8000-000000000001',
          deliveryAddress: {
            zipCode: '01310-100',
            street: 'Avenida Paulista',
            number: '1000',
            neighborhood: 'Bela Vista',
            city: 'São Paulo',
          },
          paymentMethod: 'pix',
          items: [
            {
              productId: '33333333-3333-4333-8333-333333333333',
              variantId: '44444444-4444-4444-8444-444444444444',
              quantity: 1,
              selections: [],
            },
          ],
        }),
      (err: any) => err?.status === 409,
    );

    // Uncovered address on confirmation -> 422 Unprocessable Entity
    await assert.rejects(
      () =>
        harnessService.createPublicOrder('empresa-a', 'loja-a1', {
          idempotencyKey: '11111111-1111-4111-8111-111111111113',
          expectedSubtotalCents: 2500,
          expectedDeliveryFeeCents: 888,
          customer: { name: 'Cliente Geo', phone: '11999990000' },
          fulfillmentType: 'delivery',
          deliveryQuoteId: '90000000-0000-4000-8000-000000000001',
          deliveryAddress: {
            zipCode: '01310-100',
            street: 'Avenida Paulista',
            number: '1000',
            neighborhood: 'Bela Vista',
            city: 'São Paulo',
          },
          paymentMethod: 'pix',
          items: [
            {
              productId: '33333333-3333-4333-8333-333333333333',
              variantId: '44444444-4444-4444-8444-444444444444',
              quantity: 1,
              selections: [],
            },
          ],
        }),
      (err: any) => err?.status === 422,
    );
  } finally {
    if (prevEnv === undefined) delete process.env.GEO_HARNESS_DETERMINISTIC_GEOCODER;
    else process.env.GEO_HARNESS_DETERMINISTIC_GEOCODER = prevEnv;
  }
});

test('03C.5B Geoapify Integration: autocomplete, building-level precision vs approximate/ambiguous, timeout, 429/5xx, store quota, cache & key protection', async () => {
  const FAKE_KEY = 'geoapify-unit-test-secret-key-000';
  const scopeA1 = { tenantId: TENANT_A, storeId: STORE_A1 };
  const scopeA2 = { tenantId: TENANT_A, storeId: STORE_A2 };

  const requestedUrls: string[] = [];

  const mockFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const urlStr = String(input);
    requestedUrls.push(urlStr);
    const parsedUrl = new URL(urlStr);
    const text = (parsedUrl.searchParams.get('text') || '').toLowerCase();
    const street = (parsedUrl.searchParams.get('street') || '').toLowerCase();
    const housenumber = (parsedUrl.searchParams.get('housenumber') || '').toLowerCase();

    if (street.includes('timeout') || text.includes('timeout')) {
      return await new Promise<Response>((_resolve, reject) => {
        if (init?.signal?.aborted) {
          const abortErr = new Error('The operation was aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
          return;
        }
        init?.signal?.addEventListener('abort', () => {
          const abortErr = new Error('The operation was aborted');
          abortErr.name = 'AbortError';
          reject(abortErr);
        });
      });
    }

    if (street.includes('rate-limit') || text.includes('rate-limit')) {
      return new Response(JSON.stringify({ message: 'Too Many Requests' }), { status: 429 });
    }

    if (street.includes('erro-500') || text.includes('erro-500')) {
      return new Response(JSON.stringify({ message: 'Internal Server Error' }), { status: 502 });
    }

    if (parsedUrl.pathname.endsWith('/v1/geocode/autocomplete')) {
      return new Response(
        JSON.stringify({
          results: [
            {
              place_id: 'place-paulista-1000',
              formatted: 'Avenida Paulista, 1000 - Bela Vista, São Paulo - SP, 01310-100, Brasil',
              country_code: 'br',
              state: 'São Paulo',
              state_code: 'SP',
              city: 'São Paulo',
              suburb: 'Bela Vista',
              street: 'Avenida Paulista',
              housenumber: '1000',
              postcode: '01310-100',
              lon: -46.6521,
              lat: -23.5649,
              result_type: 'building',
              rank: {
                confidence: 0.98,
                confidence_building_level: 0.95,
                match_type: 'full_match',
              },
            },
            {
              place_id: 'place-paulista-street-only',
              formatted: 'Avenida Paulista - Bela Vista, São Paulo - SP, Brasil',
              country_code: 'br',
              state_code: 'SP',
              city: 'São Paulo',
              suburb: 'Bela Vista',
              street: 'Avenida Paulista',
              postcode: '01310-100',
              lon: -46.655,
              lat: -23.561,
              result_type: 'street',
              rank: {
                confidence: 0.85,
                confidence_building_level: 0,
                match_type: 'match_by_street',
              },
            },
            {
              place_id: 'place-foreign-ignored',
              formatted: 'Calle Falsa 123, Buenos Aires',
              country_code: 'ar',
              city: 'Buenos Aires',
              street: 'Calle Falsa',
              housenumber: '123',
              lon: -58.3816,
              lat: -34.6037,
              result_type: 'building',
              rank: { confidence: 0.99, confidence_building_level: 0.99 },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (street.includes('inexistente')) {
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }

    if (street.includes('cep-aproximado')) {
      return new Response(
        JSON.stringify({
          results: [
            {
              place_id: 'place-cep-centroid',
              formatted: '01310-100, São Paulo - SP',
              country_code: 'br',
              state_code: 'SP',
              city: 'São Paulo',
              suburb: 'Bela Vista',
              postcode: '01310-100',
              lon: -46.652,
              lat: -23.564,
              result_type: 'postcode',
              rank: {
                confidence: 0.9,
                confidence_building_level: 0,
                match_type: 'match_by_postcode',
              },
            },
          ],
        }),
        { status: 200 },
      );
    }

    if (street.includes('rua-sem-numero')) {
      return new Response(
        JSON.stringify({
          results: [
            {
              place_id: 'place-street-centroid',
              formatted: 'Rua Augusta, São Paulo - SP',
              country_code: 'br',
              state_code: 'SP',
              city: 'São Paulo',
              suburb: 'Consolação',
              street: 'Rua Augusta',
              postcode: '01305-000',
              lon: -46.658,
              lat: -23.555,
              result_type: 'street',
              rank: {
                confidence: 0.88,
                confidence_building_level: 0,
                match_type: 'match_by_street',
              },
            },
          ],
        }),
        { status: 200 },
      );
    }

    if (street.includes('ambigua')) {
      return new Response(
        JSON.stringify({
          results: [
            {
              place_id: 'amb-1',
              formatted: 'Rua Ambígua, 100 - Centro, São Paulo - SP',
              country_code: 'br',
              state_code: 'SP',
              city: 'São Paulo',
              suburb: 'Centro',
              street: 'Rua Ambígua',
              housenumber: housenumber || '100',
              postcode: '01001-000',
              lon: -46.633,
              lat: -23.55,
              result_type: 'building',
              rank: {
                confidence: 0.91,
                confidence_building_level: 0.9,
                match_type: 'full_match',
              },
            },
            {
              place_id: 'amb-2',
              formatted: 'Rua Ambígua, 100 - Centro (Lado B), São Paulo - SP',
              country_code: 'br',
              state_code: 'SP',
              city: 'São Paulo',
              suburb: 'Centro',
              street: 'Rua Ambígua',
              housenumber: housenumber || '100',
              postcode: '01001-000',
              lon: -46.705,
              lat: -23.652,
              result_type: 'building',
              rank: {
                confidence: 0.89,
                confidence_building_level: 0.88,
                match_type: 'full_match',
              },
            },
          ],
        }),
        { status: 200 },
      );
    }

    // Default building-level match
    return new Response(
      JSON.stringify({
        results: [
          {
            place_id: 'place-exact-building',
            formatted: 'Avenida Paulista, 1000 - Bela Vista, São Paulo - SP, 01310-100',
            country_code: 'br',
            state: 'São Paulo',
            state_code: 'SP',
            city: 'São Paulo',
            suburb: 'Bela Vista',
            street: 'Avenida Paulista',
            housenumber: housenumber || '1000',
            postcode: '01310-100',
            lon: -46.64,
            lat: -23.55,
            result_type: 'building',
            rank: {
              confidence: 0.97,
              confidence_building_level: 0.94,
              match_type: 'full_match',
            },
          },
        ],
      }),
      { status: 200 },
    );
  };

  const provider = new GeoapifyGeocodingProvider({
    apiKey: FAKE_KEY,
    baseUrl: 'https://mock.geoapify.local',
    timeoutMs: 200,
    cacheTtlMs: 60_000,
    storeRateLimitPerMinute: 4,
    fetchImpl: mockFetch as any,
  });

  // 1) Autocomplete filters out non-BR, distinguishes building vs approximate, and never leaks API key
  const autoRes = await provider.autocompleteAddress(
    { text: 'Avenida Paulista 1000', city: 'São Paulo', state: 'SP' },
    scopeA1,
  );
  assert.equal(autoRes.status, 'ok');
  if (autoRes.status === 'ok') {
    assert.equal(autoRes.suggestions.length, 2);
    assert.equal(autoRes.suggestions[0]?.isConfirmableBuildingLevel, true);
    assert.equal(autoRes.suggestions[0]?.precision, 'rooftop');
    assert.equal(autoRes.suggestions[0]?.zipCode, null); // unverified geographic postcode
    assert.equal(autoRes.suggestions[1]?.isConfirmableBuildingLevel, false);
    assert.equal(autoRes.suggestions[1]?.precision, 'geometric_center');
    assert.equal(JSON.stringify(autoRes).includes(FAKE_KEY), false);
  }
  assert.equal(
    new URL(requestedUrls[0]!).searchParams.get('filter'),
    'countrycode:br',
  );

  // 2) Cache hit on identical autocomplete query does not consume upstream call
  const callsBeforeCache = requestedUrls.length;
  const autoCached = await provider.autocompleteAddress(
    { text: '  avenida   paulista 1000 ', city: 'são paulo', state: 'sp' },
    scopeA1,
  );
  assert.equal(autoCached.status, 'ok');
  assert.equal(requestedUrls.length, callsBeforeCache);

  // 3) Building-level resolution succeeds and caches result
  const resolved = await provider.resolveAddress(
    {
      zipCode: '01310100',
      street: 'Avenida Paulista',
      number: '1000',
      neighborhood: 'Bela Vista',
      city: 'São Paulo',
      state: 'SP',
    },
    scopeA1,
  );
  assert.equal(resolved.status, 'resolved');
  if (resolved.status === 'resolved') {
    assert.equal(resolved.provider, 'geoapify');
    assert.equal(resolved.precision, 'rooftop');
    assert.deepEqual(resolved.coordinates, { longitude: -46.64, latitude: -23.55 });
  }

  // 4) CEP centroid or street-only result is rejected as insufficient_precision (never confirmed as building)
  const cepOnly = await provider.resolveAddress(
    {
      zipCode: '01310100',
      street: 'Rua cep-aproximado',
      number: '100',
      neighborhood: 'Bela Vista',
      city: 'São Paulo',
    },
    scopeA1,
  );
  assert.equal(cepOnly.status, 'insufficient_precision');
  if (cepOnly.status === 'insufficient_precision') {
    assert.equal(cepOnly.reason, 'approximate_location');
  }

  const streetOnly = await provider.resolveAddress(
    {
      zipCode: '01305000',
      street: 'Rua rua-sem-numero',
      number: '500',
      neighborhood: 'Consolação',
      city: 'São Paulo',
    },
    scopeA1,
  );
  assert.equal(streetOnly.status, 'insufficient_precision');

  // 5) Store quota limit reached on scopeA1 (4 upstream calls made on scopeA1: autocomplete, resolve, cepOnly, streetOnly)
  const quotaBlocked = await provider.resolveAddress(
    {
      zipCode: '01001000',
      street: 'Rua Nova Consulta',
      number: '10',
      neighborhood: 'Centro',
      city: 'São Paulo',
    },
    scopeA1,
  );
  assert.equal(quotaBlocked.status, 'unavailable');
  if (quotaBlocked.status === 'unavailable') {
    assert.equal(quotaBlocked.reason, 'quota_exceeded');
  }

  // 6) Different store (scopeA2) has isolated quota budget and tests ambiguous, not_found, timeout, 429 & 5xx
  const ambiguous = await provider.resolveAddress(
    {
      zipCode: '01001000',
      street: 'Rua ambigua',
      number: '100',
      neighborhood: 'Centro',
      city: 'São Paulo',
    },
    scopeA2,
  );
  assert.equal(ambiguous.status, 'insufficient_precision');
  if (ambiguous.status === 'insufficient_precision') {
    assert.equal(ambiguous.reason, 'ambiguous_results');
  }

  const notFound = await provider.resolveAddress(
    {
      zipCode: '01001000',
      street: 'Rua inexistente',
      number: '100',
      neighborhood: 'Centro',
      city: 'São Paulo',
    },
    scopeA2,
  );
  assert.equal(notFound.status, 'not_found');

  const rateLimited = await provider.resolveAddress(
    {
      zipCode: '01001000',
      street: 'Rua rate-limit',
      number: '100',
      neighborhood: 'Centro',
      city: 'São Paulo',
    },
    scopeA2,
  );
  assert.deepEqual(rateLimited, { status: 'unavailable', reason: 'rate_limited' });

  const timedOut = await provider.resolveAddress(
    {
      zipCode: '01001000',
      street: 'Rua timeout',
      number: '100',
      neighborhood: 'Centro',
      city: 'São Paulo',
    },
    scopeA2,
  );
  assert.deepEqual(timedOut, { status: 'unavailable', reason: 'timeout' });
});

test('03C.6 dashboardMetrics computes real aggregations, timezone boundaries, cancellations, and financial separation', async () => {
  const fake = createFakeDatabase();
  // Configure STORE_A1 in America/Sao_Paulo (-03:00)
  (fake.stores[0] as any).settings = { timezone: 'America/Sao_Paulo' };

  // Fixed reference instant: 2026-11-12T15:00:00.000Z (12:00 BRT on 2026-11-12)
  const now = new Date('2026-11-12T15:00:00.000Z');

  // Replace orders with controlled multi-day, multi-store, multi-tenant dataset
  fake.orders.length = 0;
  fake.orders.push(
    // Today in BRT (2026-11-12 01:00 BRT = 2026-11-12T04:00:00Z), pending payment, active
    {
      id: 'd1',
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      order_number: 201,
      customer_name: 'Cliente 1',
      customer_phone: '11999991111',
      fulfillment_type: 'delivery',
      delivery_zone_name: 'Centro',
      total_cents: 4500,
      payment_method: 'pix',
      payment_status: 'pending',
      operational_status: 'preparing',
      created_at: '2026-11-12T04:00:00.000Z',
      updated_at: '2026-11-12T04:00:00.000Z',
      order_items: [],
      order_status_history: [],
    },
    // Today in BRT (2026-11-12 10:00 BRT = 2026-11-12T13:00:00Z), paid, delivered
    {
      id: 'd2',
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      order_number: 202,
      customer_name: 'Cliente 2',
      customer_phone: '11999992222',
      fulfillment_type: 'pickup',
      delivery_zone_name: null,
      total_cents: 3500,
      payment_method: 'card',
      payment_status: 'paid',
      operational_status: 'delivered',
      created_at: '2026-11-12T13:00:00.000Z',
      updated_at: '2026-11-12T13:20:00.000Z',
      order_items: [],
      order_status_history: [],
    },
    // Yesterday late night in BRT (2026-11-11 23:30 BRT = 2026-11-12T02:30:00Z -> must be in 7d, NOT today!)
    {
      id: 'd3',
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      order_number: 203,
      customer_name: 'Cliente 3',
      customer_phone: '11999993333',
      fulfillment_type: 'delivery',
      delivery_zone_name: 'Sul',
      total_cents: 6000,
      payment_method: 'cash',
      payment_status: 'pending',
      operational_status: 'delivered',
      created_at: '2026-11-12T02:30:00.000Z',
      updated_at: '2026-11-12T02:50:00.000Z',
      order_items: [],
      order_status_history: [],
    },
    // 3 days ago, canceled (must be excluded from eligibleTotalCents & averageTicketCents)
    {
      id: 'd4',
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      order_number: 204,
      customer_name: 'Cliente 4',
      customer_phone: '11999994444',
      fulfillment_type: 'delivery',
      delivery_zone_name: 'Centro',
      total_cents: 9900,
      payment_method: 'pix',
      payment_status: 'canceled',
      operational_status: 'canceled',
      created_at: '2026-11-09T18:00:00.000Z',
      updated_at: '2026-11-09T18:10:00.000Z',
      order_items: [],
      order_status_history: [],
    },
    // 15 days ago (only in 30d)
    {
      id: 'd5',
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      order_number: 205,
      customer_name: 'Cliente 5',
      customer_phone: '11999995555',
      fulfillment_type: 'pickup',
      delivery_zone_name: null,
      total_cents: 2000,
      payment_method: 'cash',
      payment_status: 'pending',
      operational_status: 'delivered',
      created_at: '2026-10-28T16:00:00.000Z',
      updated_at: '2026-10-28T16:30:00.000Z',
      order_items: [],
      order_status_history: [],
    },
    // Different store in same tenant (STORE_A2) -> must NOT leak into STORE_A1
    {
      id: 'd6',
      tenant_id: TENANT_A,
      store_id: STORE_A2,
      order_number: 301,
      customer_name: 'Outro Loja',
      customer_phone: '11999996666',
      fulfillment_type: 'delivery',
      delivery_zone_name: 'Norte',
      total_cents: 15000,
      payment_method: 'pix',
      payment_status: 'paid',
      operational_status: 'delivered',
      created_at: '2026-11-12T12:00:00.000Z',
      updated_at: '2026-11-12T12:30:00.000Z',
      order_items: [],
      order_status_history: [],
    },
    // Different tenant (TENANT_B) -> must NOT leak
    {
      id: 'd7',
      tenant_id: TENANT_B,
      store_id: STORE_B1,
      order_number: 401,
      customer_name: 'Outro Tenant',
      customer_phone: '11999997777',
      fulfillment_type: 'delivery',
      delivery_zone_name: 'Leste',
      total_cents: 25000,
      payment_method: 'card',
      payment_status: 'paid',
      operational_status: 'delivered',
      created_at: '2026-11-12T12:00:00.000Z',
      updated_at: '2026-11-12T12:30:00.000Z',
      order_items: [],
      order_status_history: [],
    },
  );

  const service = new OrdersService({ getAdminClient: () => fake.client } as any, {} as any, {} as any);

  // 1) Today: only d1 (4500, preparing, pending) + d2 (3500, delivered, paid)
  const today = await service.dashboardMetrics(TENANT_A, STORE_A1, 'today', now);
  assert.equal(today.timezone, 'America/Sao_Paulo');
  assert.equal(today.timezoneSource, 'store_settings');
  assert.equal(today.dailySeries.length, 1);
  assert.equal(today.summary.totalOrders, 2);
  assert.equal(today.summary.activeOrders, 1);
  assert.equal(today.summary.completedOrders, 1);
  assert.equal(today.summary.canceledOrders, 0);
  assert.equal(today.summary.eligibleOrders, 2);
  assert.equal(today.summary.eligibleTotalCents, 8000);
  assert.equal(today.summary.averageTicketCents, 4000);
  assert.equal(today.financial.paidTotalCents, 3500);
  assert.equal(today.financial.paidOrdersCount, 1);
  assert.equal(today.financial.pendingPaymentTotalCents, 4500);
  assert.equal(today.financial.pendingPaymentOrdersCount, 1);

  // 2) 7d: d1 (4500) + d2 (3500) + d3 (6000) + d4 (9900 canceled)
  const sevenDays = await service.dashboardMetrics(TENANT_A, STORE_A1, '7d', now);
  assert.equal(sevenDays.dailySeries.length, 7);
  assert.equal(sevenDays.summary.totalOrders, 4);
  assert.equal(sevenDays.summary.eligibleOrders, 3);
  assert.equal(sevenDays.summary.canceledOrders, 1);
  assert.equal(sevenDays.summary.eligibleTotalCents, 14000);
  assert.equal(sevenDays.summary.averageTicketCents, Math.round(14000 / 3));
  assert.equal(sevenDays.summary.canceledTotalCents, 9900);
  assert.equal(sevenDays.fulfillment.deliveryOrders, 3);
  assert.equal(sevenDays.fulfillment.pickupOrders, 1);
  assert.equal(sevenDays.byStatus.preparing, 1);
  assert.equal(sevenDays.byStatus.delivered, 2);
  assert.equal(sevenDays.byStatus.canceled, 1);
  assert.equal(sevenDays.financial.pendingPaymentTotalCents, 10500); // d1 + d3
  assert.equal(sevenDays.financial.paidTotalCents, 3500); // d2
  assert.equal(sevenDays.financial.canceledPaymentTotalCents, 9900); // d4
  const nov11 = sevenDays.dailySeries.find((d) => d.date === '2026-11-11');
  assert.equal(nov11?.ordersCount, 1);
  assert.equal(nov11?.eligibleTotalCents, 6000);

  // 3) 30d: adds d5 (2000)
  const thirtyDays = await service.dashboardMetrics(TENANT_A, STORE_A1, '30d', now);
  assert.equal(thirtyDays.dailySeries.length, 30);
  assert.equal(thirtyDays.summary.totalOrders, 5);
  assert.equal(thirtyDays.summary.eligibleOrders, 4);
  assert.equal(thirtyDays.summary.eligibleTotalCents, 16000);
  assert.equal(thirtyDays.summary.averageTicketCents, 4000);

  // 4) Empty store in same tenant (STORE_A2 has only d6, STORE_A2 queried vs empty period)
  const storeA2 = await service.dashboardMetrics(TENANT_A, STORE_A2, 'today', now);
  assert.equal(storeA2.summary.totalOrders, 1);
  assert.equal(storeA2.summary.eligibleTotalCents, 15000);
});

test('03C.6 GET /orders/dashboard enforces RBAC, tenant/store isolation, period validation, and excludes PII', async () => {
  const { app, call } = await setupOrdersHttpApp();
  try {
    // Owner can access dashboard for STORE_A1
    const ownerRes = await call('/dashboard?period=7d', {}, { token: 'owner', tenantId: TENANT_A, storeId: STORE_A1 });
    assert.equal(ownerRes.status, 200);
    const body = (await ownerRes.json()) as Record<string, any>;
    assert.equal(body.period, '7d');
    assert.equal(Array.isArray(body.dailySeries), true);
    const serialized = JSON.stringify(body);
    assert.equal(serialized.includes('Maria Clara'), false);
    assert.equal(serialized.includes('11999990001'), false);

    // Invalid period returns 400
    const badPeriod = await call('/dashboard?period=999d', {}, { token: 'owner', tenantId: TENANT_A, storeId: STORE_A1 });
    assert.equal(badPeriod.status, 400);

    // Driver lacks orders:view -> 403
    const driverRes = await call('/dashboard?period=7d', {}, { token: 'driver', tenantId: TENANT_A, storeId: STORE_A1 });
    assert.equal(driverRes.status, 403);

    // Tenant B user cannot access Tenant A store -> 403
    const crossTenantRes = await call('/dashboard?period=7d', {}, { token: 'tenantB', tenantId: TENANT_A, storeId: STORE_A1 });
    assert.equal(crossTenantRes.status, 403);
  } finally {
    await app.close();
  }
});

test('MVP-10.2 Hardening: OrdersService.updateDeliveryOwnership atualiza logística manual e registra auditoria, excluindo unknown de paidTotalCents', async () => {
  const orders: Array<Record<string, any>> = [
    {
      id: 'ord-unk-1',
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      source: '99food',
      external_provider: '99food',
      fulfillment_type: 'delivery',
      operational_status: 'accepted',
      payment_status: 'pending',
      external_payment_status: 'unknown',
      delivery_ownership: 'unknown',
      delivery_ownership_source: 'provider_payload',
      delivery_ownership_evidence: { deliveryType: null },
      delivery_zone_name: 'Logística não identificada',
      total_cents: 4500,
      created_at: '2026-11-12T10:00:00.000Z',
    },
    {
      id: 'ord-pick-1',
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      source: 'storefront',
      external_provider: null,
      fulfillment_type: 'pickup',
      operational_status: 'accepted',
      payment_status: 'paid',
      external_payment_status: null,
      total_cents: 2500,
      created_at: '2026-11-12T11:00:00.000Z',
    },
  ];
  const audits: Array<Record<string, any>> = [];

  const mockClient: any = {
    from(table: string) {
      let pendingUpdate: Record<string, any> | null = null;
      let pendingInsert: Record<string, any> | null = null;
      const filters: Array<(r: Record<string, any>) => boolean> = [];
      const exec = () => {
        if (table === 'stores') {
          return { data: { settings: { timezone: 'America/Sao_Paulo' } }, error: null };
        }
        if (table === 'audit_logs' && pendingInsert) {
          audits.push(pendingInsert);
          return { data: [pendingInsert], error: null };
        }
        if (table === 'orders') {
          let rows = orders.filter((r) => filters.every((fn) => fn(r)));
          if (pendingUpdate) {
            rows = rows.map((r) => Object.assign(r, pendingUpdate));
          }
          return { data: rows, error: null };
        }
        return { data: [], error: null };
      };
      const q: any = {
        select: () => q,
        update: (u: Record<string, any>) => {
          pendingUpdate = u;
          return q;
        },
        insert: (ins: Record<string, any>) => {
          pendingInsert = ins;
          return exec();
        },
        eq: (k: string, v: unknown) => {
          filters.push((r) => r[k] === v);
          return q;
        },
        gte: () => q,
        lte: () => q,
        order: () => q,
        range: () => q,
        maybeSingle: async () => {
          const r = exec();
          return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data, error: r.error };
        },
        single: async () => {
          const r = exec();
          return { data: Array.isArray(r.data) ? r.data[0] : r.data, error: r.error };
        },
        then: (resolve: (v: any) => void) => resolve(exec()),
      };
      return q;
    },
  };

  const service = new OrdersService({ getAdminClient: () => mockClient } as any, {} as any, {} as any);

  const metrics = await service.dashboardMetrics(TENANT_A, STORE_A1, 'today', new Date('2026-11-12T15:00:00.000Z'));
  assert.equal(metrics.financial.paidTotalCents, 2500);
  assert.equal(metrics.financial.pendingPaymentTotalCents, 0);

  const updated = await service.updateDeliveryOwnership(TENANT_A, STORE_A1, 'ord-unk-1', USERS.owner.id, {
    deliveryOwnership: 'merchant',
    reason: 'Motoboy próprio confirmado no painel 99Food',
  });
  assert.equal(updated.delivery_ownership, 'merchant');
  assert.equal(updated.delivery_ownership_source, 'operator_manual');
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, 'ORDER_DELIVERY_OWNERSHIP_UPDATED');

  await assert.rejects(() =>
    service.updateDeliveryOwnership(TENANT_A, STORE_A1, 'ord-pick-1', USERS.owner.id, {
      deliveryOwnership: 'merchant',
    }),
  );
});

test('MVP-10.2B RBAC: strips managerial finance fields and internal history audit details for non-finance/non-audit roles', async () => {
  const { app, db, call } = await setupOrdersHttpApp();
  try {
    const order = db.orders[0] as any;
    order.source = '99food';
    order.external_provider = '99food';
    order.platform_commission_cents = 350;
    order.platform_fee_cents = 350;
    order.platform_net_cents = 4640;
    order.service_fee_cents = 105;
    order.expected_payout_cents = 4640;
    order.confirmed_payout_cents = 4640;
    order.platform_logistics_cost_cents = 949;
    order.payment_processing_fee_cents = 139;
    order.platform_adjustments_cents = -200;
    order.merchant_item_discount_cents = 1860;
    order.platform_item_discount_cents = 1600;
    order.merchant_delivery_subsidy_cents = 500;
    order.platform_delivery_subsidy_cents = 1299;
    order.store_charged_delivery_price_cents = 1799;
    order.demonstrated_payout_cents = 2364;
    order.financial_provenance = { platform_commission: { source: 'official_order_api' } };
    order.settlement_batch_ref = 'BATCH-2026-W46';
    order.settled_at = '2026-11-15T18:00:00.000Z';
    order.merchant_funded_discount_cents = 200;
    order.platform_funded_discount_cents = 500;
    order.financial_reconciliation_status = 'estimated';
    order.total_cents = 4990;
    order.customer_paid_cents = 4990;
    order.amount_to_collect_cents = 0;
    order.external_financial_snapshot = { expectedPayoutCents: 4640 };
    order.order_status_history = [
      {
        id: 'hist-tech-1',
        previous_status: null,
        new_status: 'pending',
        changed_by_user_id: USERS.owner.id,
        reason: 'Pedido importado via Hub de Integrações (ORDER_CREATED)',
        created_at: new Date().toISOString(),
      },
    ];

    // Owner (FINANCE_VIEW + AUDIT_VIEW) receives managerial finance and full history
    const ownerListRes = await call('?active=true&limit=100', {}, { token: 'owner' });
    assert.equal(ownerListRes.status, 200);
    const ownerListJson = (await ownerListRes.json()) as { items: any[] };
    const ownerOrderInList = ownerListJson.items.find((o) => o.id === order.id);
    assert.equal(ownerOrderInList.expected_payout_cents, 4640);
    assert.equal(ownerOrderInList.platform_commission_cents, 350);

    const ownerDetailRes = await call(`/${order.id}`, {}, { token: 'owner' });
    assert.equal(ownerDetailRes.status, 200);
    const ownerDetail = (await ownerDetailRes.json()) as any;
    assert.equal(ownerDetail.expected_payout_cents, 4640);
    assert.equal(ownerDetail.service_fee_cents, 105);
    assert.equal(ownerDetail.external_financial_snapshot.expectedPayoutCents, 4640);
    assert.equal(ownerDetail.order_status_history[0].reason, 'Pedido importado via Hub de Integrações (ORDER_CREATED)');

    // Attendant (ORDERS_VIEW only, no FINANCE_VIEW / AUDIT_VIEW) keeps operational totals but never receives managerial finance or technical reason/actor IDs
    const attendantListRes = await call('?active=true&limit=100', {}, { token: 'attendant' });
    assert.equal(attendantListRes.status, 200);
    const attendantListJson = (await attendantListRes.json()) as { items: any[] };
    const attendantOrderInList = attendantListJson.items.find((o) => o.id === order.id);
    assert.equal(attendantOrderInList.total_cents, 4990);
    assert.equal(attendantOrderInList.amount_to_collect_cents, 0);
    assert.equal('expected_payout_cents' in attendantOrderInList, false);
    assert.equal('platform_commission_cents' in attendantOrderInList, false);
    assert.equal('service_fee_cents' in attendantOrderInList, false);
    assert.equal('merchant_funded_discount_cents' in attendantOrderInList, false);
    assert.equal('platform_funded_discount_cents' in attendantOrderInList, false);

    const attendantDetailRes = await call(`/${order.id}`, {}, { token: 'attendant' });
    assert.equal(attendantDetailRes.status, 200);
    const attendantDetail = (await attendantDetailRes.json()) as any;
    assert.equal(attendantDetail.total_cents, 4990);
    assert.equal(attendantDetail.customer_paid_cents, 4990);
    assert.equal(attendantDetail.amount_to_collect_cents, 0);
    assert.equal('expected_payout_cents' in attendantDetail, false);
    assert.equal('confirmed_payout_cents' in attendantDetail, false);
    assert.equal('demonstrated_payout_cents' in attendantDetail, false);
    assert.equal('platform_commission_cents' in attendantDetail, false);
    assert.equal('platform_logistics_cost_cents' in attendantDetail, false);
    assert.equal('payment_processing_fee_cents' in attendantDetail, false);
    assert.equal('platform_adjustments_cents' in attendantDetail, false);
    assert.equal('merchant_item_discount_cents' in attendantDetail, false);
    assert.equal('platform_item_discount_cents' in attendantDetail, false);
    assert.equal('merchant_delivery_subsidy_cents' in attendantDetail, false);
    assert.equal('platform_delivery_subsidy_cents' in attendantDetail, false);
    assert.equal('store_charged_delivery_price_cents' in attendantDetail, false);
    assert.equal('financial_provenance' in attendantDetail, false);
    assert.equal('settlement_batch_ref' in attendantDetail, false);
    assert.equal('settled_at' in attendantDetail, false);
    assert.equal('service_fee_cents' in attendantDetail, false);
    assert.equal('external_financial_snapshot' in attendantDetail, false);
    assert.equal(attendantDetail.order_status_history[0].new_status, 'pending');
    assert.equal('reason' in attendantDetail.order_status_history[0], false);
    assert.equal('changed_by_user_id' in attendantDetail.order_status_history[0], false);
  } finally {
    await app.close();
  }
});

test('MVP-10.2B RBAC: sanitizes order_driver_assignments and payment_records for attendant while preserving full data for owner and enforcing least-privilege defaults', async () => {
  const { app, db, call } = await setupOrdersHttpApp();
  try {
    const order = db.orders[0] as any;
    order.assigned_driver_id = USERS.driver.id;
    order.assigned_at = '2026-11-15T12:00:00.000Z';
    order.assignment_version = 2;
    order.expected_payout_cents = 4640;
    order.payment_records = [
      {
        id: 'payrec-1',
        tenant_id: TENANT_A,
        order_id: order.id,
        method: 'cash',
        status: 'pending',
        amount_cents: 4500,
        created_at: '2026-11-15T11:55:00.000Z',
        updated_at: '2026-11-15T11:55:00.000Z',
        gateway_settlement_note: 'internal-audit-only',
      },
    ];
    db.orderDriverAssignments.push({
      id: 'assign-1',
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      order_id: order.id,
      previous_driver_id: '10000000-0000-4000-8000-000000000099',
      driver_id: USERS.driver.id,
      assigned_by_user_id: USERS.owner.id,
      order_status: 'ready',
      assignment_version: 2,
      reason: 'Reatribuicao manual por atraso na rota anterior',
      created_at: '2026-11-15T12:00:00.000Z',
    });

    // Owner receives full driver assignment audit trail and full payment record
    const ownerRes = await call(`/${order.id}`, {}, { token: 'owner' });
    assert.equal(ownerRes.status, 200);
    const ownerDetail = (await ownerRes.json()) as any;
    assert.equal(ownerDetail.assigned_driver?.id, USERS.driver.id);
    assert.equal(ownerDetail.order_driver_assignments.length, 1);
    assert.equal(ownerDetail.order_driver_assignments[0].reason, 'Reatribuicao manual por atraso na rota anterior');
    assert.equal(ownerDetail.order_driver_assignments[0].assigned_by_user_id, USERS.owner.id);
    assert.equal(ownerDetail.order_driver_assignments[0].previous_driver_id, '10000000-0000-4000-8000-000000000099');
    assert.equal(ownerDetail.payment_records[0].tenant_id, TENANT_A);
    assert.equal(ownerDetail.payment_records[0].gateway_settlement_note, 'internal-audit-only');

    // Attendant receives driver assignment operational summary without internal audit fields and collection-only payment record fields
    const attendantRes = await call(`/${order.id}`, {}, { token: 'attendant' });
    assert.equal(attendantRes.status, 200);
    const attendantDetail = (await attendantRes.json()) as any;
    assert.equal(attendantDetail.assigned_driver?.id, USERS.driver.id);
    assert.equal(attendantDetail.order_driver_assignments.length, 1);
    assert.equal(attendantDetail.order_driver_assignments[0].driver_id, USERS.driver.id);
    assert.equal(attendantDetail.order_driver_assignments[0].order_status, 'ready');
    assert.equal(attendantDetail.order_driver_assignments[0].assignment_version, 2);
    assert.equal('reason' in attendantDetail.order_driver_assignments[0], false);
    assert.equal('assigned_by_user_id' in attendantDetail.order_driver_assignments[0], false);
    assert.equal('previous_driver_id' in attendantDetail.order_driver_assignments[0], false);
    assert.equal('tenant_id' in attendantDetail.order_driver_assignments[0], false);
    assert.equal('store_id' in attendantDetail.order_driver_assignments[0], false);

    assert.deepEqual(attendantDetail.payment_records, [
      {
        id: 'payrec-1',
        method: 'cash',
        status: 'pending',
        amount_cents: 4500,
      },
    ]);

    // Least-privilege defaults when calling OrdersService directly without options
    const ordersService = app.get(OrdersService);
    const defaultList = await ordersService.listAdmin(TENANT_A, STORE_A1, { limit: 20, offset: 0 });
    const defaultListOrder = defaultList.items.find((o: any) => o.id === order.id);
    assert.equal('expected_payout_cents' in defaultListOrder, false);

    const defaultDetail = await ordersService.adminDetail(TENANT_A, STORE_A1, order.id);
    assert.equal('expected_payout_cents' in defaultDetail, false);
    assert.equal('reason' in defaultDetail.order_driver_assignments[0], false);
    assert.equal('assigned_by_user_id' in defaultDetail.order_driver_assignments[0], false);
    assert.equal('tenant_id' in defaultDetail.payment_records[0], false);
  } finally {
    await app.close();
  }
});

test('MVP-20C public map only projects rounded own store/destination when the restricted GPS RPC allows the active leg', async()=>{
  let status='dispatched', allowed=true;
  const orderId='40000000-0000-4000-8000-000000000001', token='80000000-0000-4000-8000-000000000001';
  const filters:Array<[string,unknown]>=[];
  let calls=0;
  const db={
    from:(table:string)=>{
      const q:any={select:()=>q,eq:(k:string,v:unknown)=>{filters.push([k,v]);return q},maybeSingle:async()=>({data:table==='profiles'?{full_name:'João Teste'}:{id:orderId,public_token:token,order_number:1,fulfillment_type:'delivery',operational_status:status,assigned_driver_id:USERS.driver.id,stores:{name:'Loja',address:{latitude:-24.12345,longitude:-46.61234,street:'Internal street'}},delivery_address:{latitude:-24.23456,longitude:-46.72345,street:'Private address'},order_items:[],order_status_history:[],created_at:'2026-12-20T00:00:00Z'},error:null})};return q;
    },
    rpc:async(name:string,args:any)=>{calls++;assert.equal(name,'delivery_public_position');assert.equal(args.p_order_id,orderId);return {data:allowed?{available:true,latitude:-24.2,longitude:-46.7,capturedAt:'2026-12-20T00:01:00Z',ageSeconds:10}:{available:false}}}
  };
  const service=new OrdersService({getAdminClient:()=>db} as any,{} as any,{} as any);
  const result=await service.publicTracking(token);
  assert.deepEqual(result.deliveryMap,{store:{latitude:-24.123,longitude:-46.612},destination:{latitude:-24.235,longitude:-46.723}});
  assert.equal(JSON.stringify(result).includes('Private address'),false);
  assert.deepEqual(filters[0],['public_token',token]);
  allowed=false;assert.equal((await service.publicTracking(token)).deliveryMap,null);
  status='delivered';assert.equal((await service.publicTracking(token)).deliveryMap,null);
  assert.equal(calls,2);
});

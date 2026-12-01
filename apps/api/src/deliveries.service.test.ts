import test from 'node:test';
import assert from 'node:assert/strict';
import 'reflect-metadata';
import * as crypto from 'node:crypto';
import { Test } from '@nestjs/testing';
import { DeliveriesController } from './modules/deliveries/deliveries.controller.js';
import { DeliveriesService } from './modules/deliveries/deliveries.service.js';
import { SupabaseService } from './core/supabase/supabase.service.js';
import { AuthGuard } from './core/guards/auth.guard.js';
import { TenantGuard } from './core/guards/tenant.guard.js';
import { StoreGuard } from './core/guards/store.guard.js';
import { PermissionsGuard } from './core/guards/permissions.guard.js';
import { EntitlementsGuard } from './core/guards/entitlements.guard.js';

const TENANT_A = '20000000-0000-4000-8000-000000000001';
const TENANT_B = '20000000-0000-4000-8000-000000000002';
const STORE_A1 = '30000000-0000-4000-8000-000000000001';
const STORE_A2 = '30000000-0000-4000-8000-000000000002';
const STORE_B1 = '30000000-0000-4000-8000-000000000003';

const USERS: Record<string, { id: string; email: string; name: string }> = {
  ownerA: { id: '10000000-0000-4000-8000-000000000001', email: 'owner@a.local', name: 'Owner A' },
  managerA1: { id: '10000000-0000-4000-8000-000000000002', email: 'manager@a1.local', name: 'Gerente A1' },
  attendantA1: { id: '10000000-0000-4000-8000-000000000003', email: 'attendant@a1.local', name: 'Atendente A1' },
  kitchenA1: { id: '10000000-0000-4000-8000-000000000004', email: 'kitchen@a1.local', name: 'Cozinha A1' },
  driverA1: { id: '10000000-0000-4000-8000-000000000005', email: 'driver1@a1.local', name: 'Entregador Um A1' },
  driverA1b: { id: '10000000-0000-4000-8000-000000000006', email: 'driver2@a1.local', name: 'Entregador Dois A1' },
  driverA2: { id: '10000000-0000-4000-8000-000000000007', email: 'driver@a2.local', name: 'Entregador A2' },
  driverB1: { id: '10000000-0000-4000-8000-000000000008', email: 'driver@b1.local', name: 'Entregador B1' },
  ownerB: { id: '10000000-0000-4000-8000-000000000009', email: 'owner@b.local', name: 'Owner B' },
};

const ORDER_DELIVERY_READY = '40000000-0000-4000-8000-000000000001';
const ORDER_DELIVERY_OTHER = '40000000-0000-4000-8000-000000000002';
const ORDER_PICKUP_READY = '40000000-0000-4000-8000-000000000003';
const ORDER_DELIVERY_PENDING = '40000000-0000-4000-8000-000000000004';

function createFakeDeliveriesDb() {
  const tenants = [
    { id: TENANT_A, name: 'Empresa A', slug: 'empresa-a', status: 'active' },
    { id: TENANT_B, name: 'Empresa B', slug: 'empresa-b', status: 'active' },
  ];
  const stores = [
    { id: STORE_A1, tenant_id: TENANT_A, name: 'Loja A1', slug: 'loja-a1', status: 'active' },
    { id: STORE_A2, tenant_id: TENANT_A, name: 'Loja A2', slug: 'loja-a2', status: 'active' },
    { id: STORE_B1, tenant_id: TENANT_B, name: 'Loja B1', slug: 'loja-b1', status: 'active' },
  ];
  const profiles = Object.values(USERS).map((u) => ({
    id: u.id,
    email: u.email,
    full_name: u.name,
  }));
  const tenantMemberships: Array<Record<string, any>> = [
    { tenant_id: TENANT_A, user_id: USERS.ownerA.id, status: 'active', roles: { code: 'owner' } },
    { tenant_id: TENANT_A, user_id: USERS.managerA1.id, status: 'active', roles: { code: 'manager' } },
    { tenant_id: TENANT_A, user_id: USERS.attendantA1.id, status: 'active', roles: { code: 'attendant' } },
    { tenant_id: TENANT_A, user_id: USERS.kitchenA1.id, status: 'active', roles: { code: 'kitchen' } },
    { tenant_id: TENANT_A, user_id: USERS.driverA1.id, status: 'active', roles: { code: 'driver' } },
    { tenant_id: TENANT_A, user_id: USERS.driverA1b.id, status: 'active', roles: { code: 'driver' } },
    { tenant_id: TENANT_A, user_id: USERS.driverA2.id, status: 'active', roles: { code: 'driver' } },
    { tenant_id: TENANT_B, user_id: USERS.driverB1.id, status: 'active', roles: { code: 'driver' } },
    { tenant_id: TENANT_B, user_id: USERS.ownerB.id, status: 'active', roles: { code: 'owner' } },
  ];
  const storeMemberships: Array<Record<string, any>> = [
    { store_id: STORE_A1, user_id: USERS.managerA1.id, status: 'active' },
    { store_id: STORE_A1, user_id: USERS.attendantA1.id, status: 'active' },
    { store_id: STORE_A1, user_id: USERS.kitchenA1.id, status: 'active' },
    { store_id: STORE_A1, user_id: USERS.driverA1.id, status: 'active' },
    { store_id: STORE_A1, user_id: USERS.driverA1b.id, status: 'active' },
    { store_id: STORE_A2, user_id: USERS.driverA2.id, status: 'active' },
    { store_id: STORE_B1, user_id: USERS.driverB1.id, status: 'active' },
  ];

  const orders: Array<Record<string, any>> = [
    {
      id: ORDER_DELIVERY_READY,
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      order_number: 101,
      customer_name: 'Carlos Entrega',
      customer_phone: '11999990101',
      fulfillment_type: 'delivery',
      delivery_zone_name: 'Centro',
      delivery_address: { street: 'Rua A', number: '10', neighborhood: 'Centro', city: 'São Paulo' },
      delivery_fee_cents: 500,
      total_cents: 4500,
      payment_method: 'pix',
      payment_status: 'pending',
      operational_status: 'ready',
      notes: 'Portão azul',
      assigned_driver_id: null,
      assigned_at: null,
      assigned_by_user_id: null,
      assignment_version: 0,
      created_at: '2026-11-12T10:00:00.000Z',
      updated_at: '2026-11-12T10:15:00.000Z',
      order_items: [{ quantity: 1, product_name: 'Burger Duplo', variant_name: 'Padrão' }],
    },
    {
      id: ORDER_DELIVERY_OTHER,
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      order_number: 102,
      customer_name: 'Julia Entrega',
      customer_phone: '11999990102',
      fulfillment_type: 'delivery',
      delivery_zone_name: 'Jardins',
      delivery_address: { street: 'Rua B', number: '20', neighborhood: 'Jardins', city: 'São Paulo' },
      delivery_fee_cents: 600,
      total_cents: 3600,
      payment_method: 'card',
      payment_status: 'pending',
      operational_status: 'ready',
      notes: null,
      assigned_driver_id: USERS.driverA1.id,
      assigned_at: '2026-11-12T10:10:00.000Z',
      assigned_by_user_id: USERS.ownerA.id,
      assignment_version: 1,
      created_at: '2026-11-12T10:05:00.000Z',
      updated_at: '2026-11-12T10:10:00.000Z',
      order_items: [{ quantity: 2, product_name: 'Batata', variant_name: 'Média' }],
    },
    {
      id: ORDER_PICKUP_READY,
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      order_number: 103,
      customer_name: 'Pedro Retirada',
      customer_phone: '11999990103',
      fulfillment_type: 'pickup',
      delivery_zone_name: null,
      delivery_address: null,
      delivery_fee_cents: 0,
      total_cents: 2500,
      payment_method: 'cash',
      payment_status: 'pending',
      operational_status: 'ready',
      notes: null,
      assigned_driver_id: null,
      assigned_at: null,
      assigned_by_user_id: null,
      assignment_version: 0,
      created_at: '2026-11-12T10:06:00.000Z',
      updated_at: '2026-11-12T10:12:00.000Z',
      order_items: [{ quantity: 1, product_name: 'Suco', variant_name: '300ml' }],
    },
    {
      id: ORDER_DELIVERY_PENDING,
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      order_number: 104,
      customer_name: 'Ana Pendente',
      customer_phone: '11999990104',
      fulfillment_type: 'delivery',
      delivery_zone_name: 'Centro',
      delivery_address: { street: 'Rua C', number: '30', neighborhood: 'Centro', city: 'São Paulo' },
      delivery_fee_cents: 500,
      total_cents: 3000,
      payment_method: 'pix',
      payment_status: 'pending',
      operational_status: 'pending',
      notes: null,
      assigned_driver_id: null,
      assigned_at: null,
      assigned_by_user_id: null,
      assignment_version: 0,
      created_at: '2026-11-12T10:08:00.000Z',
      updated_at: '2026-11-12T10:08:00.000Z',
      order_items: [{ quantity: 1, product_name: 'Pizza', variant_name: 'Broto' }],
    },
  ];

  const orderDriverAssignments: Array<Record<string, any>> = [];
  const auditLogs: Array<Record<string, any>> = [];

  const hydrateRow = (table: string, row: Record<string, any>): Record<string, any> => {
    if (table === 'tenant_memberships') {
      return {
        ...row,
        tenants: tenants.find((t) => t.id === row.tenant_id) ?? null,
        profiles: profiles.find((p) => p.id === row.user_id) ?? null,
      };
    }
    return { ...row };
  };

  const getTable = (table: string): Array<Record<string, any>> => {
    if (table === 'tenants') return tenants;
    if (table === 'stores') return stores;
    if (table === 'profiles') return profiles;
    if (table === 'tenant_memberships') return tenantMemberships;
    if (table === 'store_memberships') return storeMemberships;
    if (table === 'orders') return orders;
    if (table === 'order_driver_assignments') return orderDriverAssignments;
    if (table === 'audit_logs') return auditLogs;
    if (table === 'subscriptions') {
      return [TENANT_A, TENANT_B].map((tid) => ({
        tenant_id: tid,
        status: 'active',
        plans: { plan_entitlements: [{ modules: { key: 'catalog' } }] },
      }));
    }
    return [];
  };

  const client = {
    orders,
    orderDriverAssignments,
    auditLogs,
    tenantMemberships,
    storeMemberships,
    from(table: string) {
      const filters: Array<(row: Record<string, any>) => boolean> = [];
      let orderSpec: { col: string; asc: boolean } | null = null;
      let pendingInsert: Record<string, any> | null = null;

      const execute = () => {
        const ref = getTable(table);
        if (pendingInsert) {
          const item = { id: crypto.randomUUID(), created_at: new Date().toISOString(), ...pendingInsert };
          ref.push(item);
          return { data: [item], error: null };
        }
        let rows = ref.map((r) => hydrateRow(table, r)).filter((r) => filters.every((fn) => fn(r)));
        if (orderSpec) {
          const { col, asc } = orderSpec;
          rows = [...rows].sort((a, b) =>
            asc
              ? String(a[col] ?? '').localeCompare(String(b[col] ?? ''))
              : String(b[col] ?? '').localeCompare(String(a[col] ?? '')),
          );
        }
        return { data: rows, error: null };
      };

      const builder: any = {
        select() {
          return builder;
        },
        insert(payload: Record<string, any>) {
          pendingInsert = payload;
          return builder;
        },
        eq(col: string, val: unknown) {
          filters.push((r) => r[col] === val);
          return builder;
        },
        in(col: string, vals: unknown[]) {
          filters.push((r) => vals.includes(r[col]));
          return builder;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          orderSpec = { col, asc: opts?.ascending !== false };
          return builder;
        },
        single() {
          const res = execute();
          if (!res.data?.length) return Promise.resolve({ data: null, error: { message: 'Not found' } });
          return Promise.resolve({ data: res.data[0], error: null });
        },
        maybeSingle() {
          const res = execute();
          return Promise.resolve({ data: res.data?.[0] ?? null, error: null });
        },
        then(onFulfilled: any, onRejected: any) {
          return Promise.resolve(execute()).then(onFulfilled, onRejected);
        },
      };
      return builder;
    },

    async rpc(fnName: string, args: Record<string, any>) {
      if (fnName === 'assign_order_driver') {
        const order = orders.find(
          (o) => o.id === args.p_order_id && o.tenant_id === args.p_tenant_id && o.store_id === args.p_store_id,
        );
        if (!order) return { data: { assigned: false, reason: 'order_not_found' }, error: null };
        if (order.fulfillment_type !== 'delivery') {
          return { data: { assigned: false, reason: 'pickup_not_allowed' }, error: null };
        }
        if (!['accepted', 'preparing', 'ready', 'dispatched'].includes(order.operational_status)) {
          return { data: { assigned: false, reason: 'invalid_order_status' }, error: null };
        }

        const isAuthorizedDriver =
          tenantMemberships.some(
            (tm) =>
              tm.tenant_id === args.p_tenant_id &&
              tm.user_id === args.p_driver_id &&
              tm.status === 'active' &&
              tm.roles?.code === 'driver',
          ) &&
          storeMemberships.some(
            (sm) => sm.store_id === args.p_store_id && sm.user_id === args.p_driver_id && sm.status === 'active',
          );
        if (!isAuthorizedDriver) {
          return { data: { assigned: false, reason: 'driver_not_authorized' }, error: null };
        }

        if (order.assignment_version !== args.p_expected_version) {
          return {
            data: { assigned: false, reason: 'version_conflict', currentVersion: order.assignment_version },
            error: null,
          };
        }
        if (order.assigned_driver_id && order.assigned_driver_id === args.p_driver_id) {
          return { data: { assigned: false, reason: 'same_driver' }, error: null };
        }

        const prevDriver = order.assigned_driver_id;
        const nextVersion = order.assignment_version + 1;
        const now = new Date().toISOString();
        order.assigned_driver_id = args.p_driver_id;
        order.assigned_at = now;
        order.assigned_by_user_id = args.p_actor_id;
        order.assignment_version = nextVersion;
        order.updated_at = now;

        const driverProfile = profiles.find((p) => p.id === args.p_driver_id);
        const assignmentId = crypto.randomUUID();
        orderDriverAssignments.push({
          id: assignmentId,
          tenant_id: args.p_tenant_id,
          store_id: args.p_store_id,
          order_id: order.id,
          previous_driver_id: prevDriver,
          driver_id: args.p_driver_id,
          assigned_by_user_id: args.p_actor_id,
          order_status: order.operational_status,
          assignment_version: nextVersion,
          reason: args.p_reason || null,
          created_at: now,
        });

        return {
          data: {
            assigned: true,
            assignmentId,
            orderId: order.id,
            orderNumber: order.order_number,
            previousDriverId: prevDriver,
            driverId: args.p_driver_id,
            driverName: driverProfile?.full_name || '',
            driverEmail: driverProfile?.email || '',
            assignmentVersion: nextVersion,
            assignedAt: now,
            isReassignment: Boolean(prevDriver),
            operationalStatus: order.operational_status,
          },
          error: null,
        };
      }

      if (fnName === 'transition_delivery_order_status') {
        const order = orders.find(
          (o) => o.id === args.p_order_id && o.tenant_id === args.p_tenant_id && o.store_id === args.p_store_id,
        );
        if (!order) return { data: { transitioned: false, reason: 'order_not_found' }, error: null };
        if (order.fulfillment_type !== 'delivery') {
          return { data: { transitioned: false, reason: 'pickup_not_allowed' }, error: null };
        }
        if (!order.assigned_driver_id) {
          return { data: { transitioned: false, reason: 'driver_not_assigned' }, error: null };
        }
        if (args.p_require_assigned_driver && order.assigned_driver_id !== args.p_actor_id) {
          return { data: { transitioned: false, reason: 'not_assigned_driver' }, error: null };
        }

        const driverStillActive =
          tenantMemberships.some(
            (tm) =>
              tm.tenant_id === args.p_tenant_id &&
              tm.user_id === order.assigned_driver_id &&
              tm.status === 'active' &&
              tm.roles?.code === 'driver',
          ) &&
          storeMemberships.some(
            (sm) =>
              sm.store_id === args.p_store_id &&
              sm.user_id === order.assigned_driver_id &&
              sm.status === 'active',
          );
        if (!driverStillActive) {
          return { data: { transitioned: false, reason: 'driver_revoked' }, error: null };
        }

        if (order.operational_status !== args.p_expected_status) {
          return { data: { transitioned: false, reason: 'stale_order_status' }, error: null };
        }
        const valid =
          (order.operational_status === 'ready' && args.p_next_status === 'dispatched') ||
          (order.operational_status === 'dispatched' && args.p_next_status === 'delivered');
        if (!valid) {
          return { data: { transitioned: false, reason: 'invalid_delivery_transition' }, error: null };
        }

        const prevStatus = order.operational_status;
        const now = new Date().toISOString();
        order.operational_status = args.p_next_status;
        order.updated_at = now;

        return {
          data: {
            transitioned: true,
            id: order.id,
            orderNumber: order.order_number,
            previousStatus: prevStatus,
            operationalStatus: order.operational_status,
            assignedDriverId: order.assigned_driver_id,
            updatedAt: now,
          },
          error: null,
        };
      }

      if (fnName === 'is_operational_user_eligible') {
        return { data: true, error: null };
      }

      return { data: null, error: { message: `unknown_rpc:${fnName}` } };
    },
  };

  return { client };
}

async function setupDeliveriesHttpApp() {
  const db = createFakeDeliveriesDb();
  const mockSupabase = {
    getAdminClient: () => db.client,
    validateUserToken: async (token: string) => USERS[token] ?? null,
  };

  const moduleRef = await Test.createTestingModule({
    controllers: [DeliveriesController],
    providers: [
      DeliveriesService,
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
      token = 'managerA1',
      tenantId = TENANT_A,
      storeId = STORE_A1,
    }: { token?: string; tenantId?: string; storeId?: string } = {},
  ) =>
    fetch(`${baseUrl}/deliveries${path}`, {
      ...options,
      headers: {
        'content-type': 'application/json',
        ...(tenantId ? { 'x-tenant-id': tenantId } : {}),
        ...(storeId ? { 'x-store-id': storeId } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(options.headers || {}),
      },
    });

  return { app, db, call };
}

test('Deliveries HTTP: enforces RBAC, store/tenant driver bounds, concurrency, reassignment, pickup rules, driver isolation and revocation', async () => {
  const { app, db, call } = await setupDeliveriesHttpApp();
  try {
    // 1. Unauthorized roles cannot view or assign deliveries
    assert.equal((await call('/overview', {}, { token: '' })).status, 401);
    assert.equal((await call('/overview', {}, { token: 'kitchenA1' })).status, 403);
    assert.equal((await call('/overview', {}, { token: 'attendantA1' })).status, 403);
    assert.equal((await call('/overview', {}, { token: 'ownerB', tenantId: TENANT_A, storeId: STORE_A1 })).status, 403);
    assert.equal((await call('/overview', {}, { token: 'driverA2', tenantId: TENANT_A, storeId: STORE_A1 })).status, 403);

    const driverAssignAttempt = await call(
      `/orders/${ORDER_DELIVERY_READY}/assign`,
      { method: 'POST', body: JSON.stringify({ driverId: USERS.driverA1.id, expectedAssignmentVersion: 0 }) },
      { token: 'driverA1' },
    );
    assert.equal(driverAssignAttempt.status, 403);

    // 2. Rejects assigning driver from another store or another tenant or pickup/pending orders
    const crossStoreDriver = await call(
      `/orders/${ORDER_DELIVERY_READY}/assign`,
      { method: 'POST', body: JSON.stringify({ driverId: USERS.driverA2.id, expectedAssignmentVersion: 0 }) },
      { token: 'managerA1' },
    );
    assert.equal(crossStoreDriver.status, 403);

    const crossTenantDriver = await call(
      `/orders/${ORDER_DELIVERY_READY}/assign`,
      { method: 'POST', body: JSON.stringify({ driverId: USERS.driverB1.id, expectedAssignmentVersion: 0 }) },
      { token: 'managerA1' },
    );
    assert.equal(crossTenantDriver.status, 403);

    const pickupAssign = await call(
      `/orders/${ORDER_PICKUP_READY}/assign`,
      { method: 'POST', body: JSON.stringify({ driverId: USERS.driverA1.id, expectedAssignmentVersion: 0 }) },
      { token: 'managerA1' },
    );
    assert.equal(pickupAssign.status, 400);

    const pendingAssign = await call(
      `/orders/${ORDER_DELIVERY_PENDING}/assign`,
      { method: 'POST', body: JSON.stringify({ driverId: USERS.driverA1.id, expectedAssignmentVersion: 0 }) },
      { token: 'managerA1' },
    );
    assert.equal(pendingAssign.status, 409);

    // 3. Valid assignment + optimistic concurrency protection between two operators (409)
    const assign1 = await call(
      `/orders/${ORDER_DELIVERY_READY}/assign`,
      { method: 'POST', body: JSON.stringify({ driverId: USERS.driverA1.id, expectedAssignmentVersion: 0 }) },
      { token: 'managerA1' },
    );
    assert.equal(assign1.status, 201);
    const assign1Json: any = await assign1.json();
    assert.equal(assign1Json.assignmentVersion, 1);
    assert.equal(assign1Json.isReassignment, false);

    // Second operator submitting stale expectedAssignmentVersion: 0 gets 409 Conflict
    const concurrentStale = await call(
      `/orders/${ORDER_DELIVERY_READY}/assign`,
      { method: 'POST', body: JSON.stringify({ driverId: USERS.driverA1b.id, expectedAssignmentVersion: 0 }) },
      { token: 'ownerA' },
    );
    assert.equal(concurrentStale.status, 409);

    // 4. Reassignment with expectedAssignmentVersion: 1 succeeds and records previousDriverId + reason
    const reassign = await call(
      `/orders/${ORDER_DELIVERY_READY}/assign`,
      {
        method: 'POST',
        body: JSON.stringify({
          driverId: USERS.driverA1b.id,
          expectedAssignmentVersion: 1,
          reason: 'Entregador 1 já está com outra rota',
        }),
      },
      { token: 'ownerA' },
    );
    assert.equal(reassign.status, 201);
    const reassignJson: any = await reassign.json();
    assert.equal(reassignJson.assignmentVersion, 2);
    assert.equal(reassignJson.isReassignment, true);
    assert.equal(reassignJson.previousDriverId, USERS.driverA1.id);
    assert.equal(reassignJson.driverId, USERS.driverA1b.id);

    // 5. Driver isolation: driverA1b sees only ORDER_DELIVERY_READY (#101), blocked (403) on ORDER_DELIVERY_OTHER (#102)
    const myOrdersRes = await call('/my-orders', {}, { token: 'driverA1b' });
    assert.equal(myOrdersRes.status, 200);
    const myOrders: any = await myOrdersRes.json();
    assert.equal(myOrders.active.length, 1);
    assert.equal(myOrders.active[0].id, ORDER_DELIVERY_READY);

    assert.equal((await call(`/orders/${ORDER_DELIVERY_READY}`, {}, { token: 'driverA1b' })).status, 200);
    assert.equal((await call(`/orders/${ORDER_DELIVERY_OTHER}`, {}, { token: 'driverA1b' })).status, 403);

    // 6. Delivery status transitions: wrong driver blocked (403), invalid jump blocked (400), assigned driver advances ready -> dispatched -> delivered
    const wrongDriverTransition = await call(
      `/orders/${ORDER_DELIVERY_READY}/status`,
      { method: 'PATCH', body: JSON.stringify({ expectedStatus: 'ready', nextStatus: 'dispatched' }) },
      { token: 'driverA1' },
    );
    assert.equal(wrongDriverTransition.status, 403);

    const invalidJump = await call(
      `/orders/${ORDER_DELIVERY_READY}/status`,
      { method: 'PATCH', body: JSON.stringify({ expectedStatus: 'ready', nextStatus: 'delivered' }) },
      { token: 'driverA1b' },
    );
    assert.equal(invalidJump.status, 400);

    const toDispatched = await call(
      `/orders/${ORDER_DELIVERY_READY}/status`,
      { method: 'PATCH', body: JSON.stringify({ expectedStatus: 'ready', nextStatus: 'dispatched' }) },
      { token: 'driverA1b' },
    );
    assert.equal(toDispatched.status, 200);

    // Overview now shows driverA1b as 'on_delivery'
    const overviewDuringRoute: any = await (await call('/overview', {}, { token: 'managerA1' })).json();
    const d1bSummary = overviewDuringRoute.drivers.find((d: any) => d.userId === USERS.driverA1b.id);
    assert.equal(d1bSummary.availability, 'on_delivery');
    assert.equal(d1bSummary.dispatchedCount, 1);

    const toDelivered = await call(
      `/orders/${ORDER_DELIVERY_READY}/status`,
      { method: 'PATCH', body: JSON.stringify({ expectedStatus: 'dispatched', nextStatus: 'delivered' }) },
      { token: 'driverA1b' },
    );
    assert.equal(toDelivered.status, 200);

    // 7. Revoking driverA1 store access immediately blocks driverA1 and prevents progressing ORDER_DELIVERY_OTHER
    const smRow = db.client.storeMemberships.find(
      (sm) => sm.store_id === STORE_A1 && sm.user_id === USERS.driverA1.id,
    )!;
    smRow.status = 'revoked';

    assert.equal((await call('/my-orders', {}, { token: 'driverA1' })).status, 403);

    const managerAdvancesRevokedDriverOrder = await call(
      `/orders/${ORDER_DELIVERY_OTHER}/status`,
      { method: 'PATCH', body: JSON.stringify({ expectedStatus: 'ready', nextStatus: 'dispatched' }) },
      { token: 'managerA1' },
    );
    assert.equal(managerAdvancesRevokedDriverOrder.status, 403);
  } finally {
    await app.close();
  }
});


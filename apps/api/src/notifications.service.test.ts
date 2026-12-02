import test from 'node:test';
import assert from 'node:assert/strict';
import 'reflect-metadata';
import * as crypto from 'node:crypto';
import { Test } from '@nestjs/testing';
import { ServiceUnavailableException } from '@nestjs/common';
import { NotificationsService } from './modules/notifications/notifications.service.js';
import { NotificationsController } from './modules/notifications/notifications.controller.js';
import { IntegrationsService } from './modules/integrations/integrations.service.js';
import { Nine9FoodAdapter } from './modules/integrations/nine9food.adapter.js';
import { DeliveriesService } from './modules/deliveries/deliveries.service.js';
import { SupabaseService } from './core/supabase/supabase.service.js';
import { AuthGuard } from './core/guards/auth.guard.js';
import { TenantGuard } from './core/guards/tenant.guard.js';
import { StoreGuard } from './core/guards/store.guard.js';
import { PermissionsGuard } from './core/guards/permissions.guard.js';
import { EntitlementsGuard } from './core/guards/entitlements.guard.js';
import { DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES } from '@saas/contracts';

const TENANT_A = '20000000-0000-4000-8000-000000000001';
const TENANT_B = '20000000-0000-4000-8000-000000000002';
const STORE_A1 = '30000000-0000-4000-8000-000000000001';
const STORE_A2 = '30000000-0000-4000-8000-000000000002';
const STORE_B1 = '30000000-0000-4000-8000-000000000003';
const CONN_A1 = '40000000-0000-4000-8000-000000000001';
const CONN_B1 = '40000000-0000-4000-8000-000000000002';

const USERS = {
  ownerA: { id: '10000000-0000-4000-8000-000000000001', email: 'owner@a.local' },
  attendantA1: { id: '10000000-0000-4000-8000-000000000002', email: 'attendant@a1.local' },
  kitchenA1: { id: '10000000-0000-4000-8000-000000000003', email: 'kitchen@a1.local' },
  driverA1: { id: '10000000-0000-4000-8000-000000000004', email: 'driver1@a1.local' },
  driverA1Other: { id: '10000000-0000-4000-8000-000000000005', email: 'driver2@a1.local' },
  ownerB: { id: '10000000-0000-4000-8000-000000000006', email: 'owner@b.local' },
};

function createNotificationsFakeDb() {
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
    { tenant_id: TENANT_A, user_id: USERS.ownerA.id, status: 'active', roles: { code: 'owner' }, tenants: tenants[0] },
    { tenant_id: TENANT_A, user_id: USERS.attendantA1.id, status: 'active', roles: { code: 'attendant' }, tenants: tenants[0] },
    { tenant_id: TENANT_A, user_id: USERS.kitchenA1.id, status: 'active', roles: { code: 'kitchen' }, tenants: tenants[0] },
    { tenant_id: TENANT_A, user_id: USERS.driverA1.id, status: 'active', roles: { code: 'driver' }, tenants: tenants[0] },
    { tenant_id: TENANT_A, user_id: USERS.driverA1Other.id, status: 'active', roles: { code: 'driver' }, tenants: tenants[0] },
    { tenant_id: TENANT_B, user_id: USERS.ownerB.id, status: 'active', roles: { code: 'owner' }, tenants: tenants[1] },
  ];
  const storeMemberships = [
    { id: 'sm-attendant-a1', store_id: STORE_A1, user_id: USERS.attendantA1.id, status: 'active' },
    { id: 'sm-kitchen-a1', store_id: STORE_A1, user_id: USERS.kitchenA1.id, status: 'active' },
    { id: 'sm-driver-a1', store_id: STORE_A1, user_id: USERS.driverA1.id, status: 'active' },
    { id: 'sm-driver-a1-other', store_id: STORE_A1, user_id: USERS.driverA1Other.id, status: 'active' },
    { id: 'sm-owner-b1', store_id: STORE_B1, user_id: USERS.ownerB.id, status: 'active' },
  ];
  const proEntitlements = [
    { modules: { key: 'catalog' } },
    { modules: { key: 'orders' } },
    { modules: { key: 'deliveries' } },
    { modules: { key: 'integrations' } },
  ];

  const tables: Record<string, Array<Record<string, any>>> = {
    tenants,
    stores,
    tenant_memberships: tenantMemberships,
    store_memberships: storeMemberships,
    subscriptions: [
      { id: 'sub-a', tenant_id: TENANT_A, status: 'active', plans: { code: 'pro', plan_entitlements: proEntitlements } },
      { id: 'sub-b', tenant_id: TENANT_B, status: 'active', plans: { code: 'pro', plan_entitlements: proEntitlements } },
    ],
    tenant_subscriptions: [
      { tenant_id: TENANT_A, status: 'active', plans: { code: 'pro', status: 'active' } },
      { tenant_id: TENANT_B, status: 'active', plans: { code: 'pro', status: 'active' } },
    ],
    plan_modules: [
      { module_key: 'catalog', plans: { code: 'pro' } },
      { module_key: 'orders', plans: { code: 'pro' } },
      { module_key: 'deliveries', plans: { code: 'pro' } },
      { module_key: 'integrations', plans: { code: 'pro' } },
    ],
    operational_notifications: [],
    operational_notification_reads: [],
    user_operational_alert_preferences: [],
    integration_connections: [
      {
        id: CONN_A1,
        tenant_id: TENANT_A,
        store_id: STORE_A1,
        provider: '99food',
        status: 'connected',
        environment: 'sandbox',
        mode: 'sandbox_simulation',
        enabled: true,
        auto_accept_orders: false,
        consecutive_failures: 0,
        degraded_since: null,
        last_recovered_at: null,
      },
      {
        id: CONN_B1,
        tenant_id: TENANT_B,
        store_id: STORE_B1,
        provider: '99food',
        status: 'connected',
        environment: 'sandbox',
        mode: 'sandbox_simulation',
        enabled: true,
        auto_accept_orders: false,
        consecutive_failures: 0,
        degraded_since: null,
        last_recovered_at: null,
      },
    ],
    integration_external_orders: [],
    integration_events: [],
    integration_sync_jobs: [],
    integration_product_mappings: [
      {
        id: '72000000-0000-4000-8000-000000000001',
        tenant_id: TENANT_A,
        store_id: STORE_A1,
        provider: '99food',
        external_product_id: 'SKU-1',
        external_product_name: 'X-Burguer',
        external_variant_id: null,
        product_id: '71000000-0000-4000-8000-000000000001',
        variant_id: '70000000-0000-4000-8000-000000000001',
        modifier_option_id: null,
        active: true,
      },
    ],
    orders: [],
    catalog_variants: [
      {
        id: '70000000-0000-4000-8000-000000000001',
        tenant_id: TENANT_A,
        product_id: '71000000-0000-4000-8000-000000000001',
        sku: 'SKU-1',
        name: 'Tradicional',
        price_cents: 3500,
        active: true,
        catalog_products: {
          id: '71000000-0000-4000-8000-000000000001',
          tenant_id: TENANT_A,
          name: 'X-Burguer',
          internal_code: 'SKU-1',
          status: 'active',
        },
      },
    ],
    audit_logs: [],
  };

  let failNotificationsOperations = false;
  let forceConcurrencyCollisionOnce = false;
  let nextOrderNum = 100;

  function checkUniqueViolation(table: string, row: Record<string, any>): string | null {
    const rows = tables[table] ?? [];
    if (table === 'operational_notifications') {
      const hit = rows.some(
        (r) =>
          r.tenant_id === row.tenant_id &&
          r.store_id === row.store_id &&
          r.idempotency_key === row.idempotency_key,
      );
      if (hit) return 'duplicate key value violates unique constraint operational_notifications_idempotency_idx';
    }
    if (table === 'operational_notification_reads') {
      const hit = rows.some(
        (r) => r.notification_id === row.notification_id && r.user_id === row.user_id,
      );
      if (hit) return 'duplicate key value violates unique constraint operational_notification_reads_unique';
    }
    if (table === 'user_operational_alert_preferences') {
      const hit = rows.some(
        (r) =>
          r.tenant_id === row.tenant_id &&
          r.store_id === row.store_id &&
          r.user_id === row.user_id,
      );
      if (hit) return 'duplicate key value violates unique constraint user_operational_alert_preferences_unique';
    }
    if (table === 'integration_events') {
      const hit = rows.some(
        (r) =>
          r.tenant_id === row.tenant_id &&
          r.store_id === row.store_id &&
          r.provider === row.provider &&
          r.external_event_id === row.external_event_id,
      );
      if (hit) return 'duplicate key value violates unique constraint integration_events_unique';
    }
    return null;
  }

  function applyFilters(rows: Record<string, any>[], filters: Array<(row: Record<string, any>) => boolean>) {
    return rows.filter((row) => filters.every((fn) => fn(row)));
  }

  function from(table: string) {
    const filters: Array<(row: Record<string, any>) => boolean> = [];
    let orderBy: { col: string; ascending: boolean } | null = null;
    let rangeWindow: [number, number] | null = null;
    let limitCount: number | null = null;
    let mode: 'select' | 'insert' | 'update' | 'delete' = 'select';
    let payload: any = null;
    let returnSingle: 'none' | 'single' | 'maybeSingle' = 'none';

    const builder: any = {
      select(_cols?: string) {
        return builder;
      },
      insert(data: any) {
        mode = 'insert';
        payload = data;
        return builder;
      },
      update(data: any) {
        mode = 'update';
        payload = data;
        return builder;
      },
      delete() {
        mode = 'delete';
        return builder;
      },
      eq(col: string, val: any) {
        filters.push((row) => row[col] === val);
        return builder;
      },
      neq(col: string, val: any) {
        filters.push((row) => row[col] !== val);
        return builder;
      },
      in(col: string, vals: any[]) {
        const set = new Set(vals);
        filters.push((row) => set.has(row[col]));
        return builder;
      },
      is(col: string, val: any) {
        filters.push((row) => (val === null ? row[col] == null : row[col] === val));
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        orderBy = { col, ascending: opts?.ascending !== false };
        return builder;
      },
      range(fromIdx: number, toIdx: number) {
        rangeWindow = [fromIdx, toIdx];
        return builder;
      },
      limit(count: number) {
        limitCount = count;
        return builder;
      },
      maybeSingle() {
        returnSingle = 'maybeSingle';
        return execute();
      },
      single() {
        returnSingle = 'single';
        return execute();
      },
      then(resolve: (val: any) => void, reject?: (err: any) => void) {
        return execute().then(resolve, reject);
      },
    };

    async function execute(): Promise<{ data: any; error: any }> {
      const isNotifTable =
        table === 'operational_notifications' ||
        table === 'operational_notification_reads' ||
        table === 'user_operational_alert_preferences';

      if (failNotificationsOperations && isNotifTable) {
        return { data: null, error: { message: 'simulated_notifications_db_outage', code: '57P01' } };
      }

      const list = (tables[table] ??= []);

      if (mode === 'insert') {
        const items = Array.isArray(payload) ? payload : [payload];
        const insertedRows: Record<string, any>[] = [];
        for (const raw of items) {
          if (table === 'operational_notifications' && forceConcurrencyCollisionOnce) {
            forceConcurrencyCollisionOnce = false;
            const raced = {
              id: crypto.randomUUID(),
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
              ...raw,
            };
            list.push(raced);
            return {
              data: null,
              error: { code: '23505', message: 'simulated_concurrent_23505' },
            };
          }
          const dupMsg = checkUniqueViolation(table, raw);
          if (dupMsg) {
            return { data: null, error: { code: '23505', message: dupMsg } };
          }
          const nowIso = new Date().toISOString();
          const row = {
            id: raw.id ?? crypto.randomUUID(),
            created_at: raw.created_at ?? nowIso,
            updated_at: raw.updated_at ?? nowIso,
            ...raw,
          };
          list.push(row);
          insertedRows.push({ ...row });
        }
        if (returnSingle === 'single' || returnSingle === 'maybeSingle') {
          return { data: insertedRows[0] ?? null, error: null };
        }
        return { data: insertedRows, error: null };
      }

      if (mode === 'update') {
        const matched = applyFilters(list, filters);
        const updatedRows: Record<string, any>[] = [];
        for (const row of matched) {
          Object.assign(row, payload);
          updatedRows.push({ ...row });
        }
        if (returnSingle === 'single') {
          return updatedRows[0]
            ? { data: updatedRows[0], error: null }
            : { data: null, error: { message: 'Row not found', code: 'PGRST116' } };
        }
        if (returnSingle === 'maybeSingle') {
          return { data: updatedRows[0] ?? null, error: null };
        }
        return { data: updatedRows, error: null };
      }

      if (mode === 'delete') {
        const toKeep: Record<string, any>[] = [];
        const deleted: Record<string, any>[] = [];
        for (const row of list) {
          if (filters.every((fn) => fn(row))) {
            deleted.push(row);
          } else {
            toKeep.push(row);
          }
        }
        tables[table] = toKeep;
        return { data: deleted, error: null };
      }

      let res = applyFilters(list, filters).map((r) => ({ ...r }));
      if (orderBy) {
        const { col, ascending } = orderBy;
        res.sort((a, b) => {
          const av = a[col] ?? '';
          const bv = b[col] ?? '';
          return ascending ? String(av).localeCompare(String(bv)) : String(bv).localeCompare(String(av));
        });
      }
      if (rangeWindow) {
        res = res.slice(rangeWindow[0], rangeWindow[1] + 1);
      } else if (limitCount !== null) {
        res = res.slice(0, limitCount);
      }

      if (returnSingle === 'maybeSingle') {
        return { data: res[0] ?? null, error: null };
      }
      if (returnSingle === 'single') {
        return res[0]
          ? { data: res[0], error: null }
          : { data: null, error: { message: 'Row not found', code: 'PGRST116' } };
      }
      return { data: res, error: null };
    }

    return builder;
  }

  async function rpc(fnName: string, args: Record<string, any>) {
    if (fnName === 'import_external_marketplace_order') {
      const existingExt = tables.integration_external_orders.find(
        (e) =>
          e.tenant_id === args.p_tenant_id &&
          e.store_id === args.p_store_id &&
          e.provider === args.p_provider &&
          e.external_order_id === args.p_external_order_id,
      );
      if (existingExt) {
        const existingOrd = tables.orders.find((o) => o.id === existingExt.order_id);
        return {
          data: {
            orderId: existingExt.order_id,
            orderNumber: existingOrd?.order_number ?? 100,
            idempotentHit: true,
          },
          error: null,
        };
      }
      nextOrderNum += 1;
      const orderId = crypto.randomUUID();
      const payload = args.p_payload ?? {};
      const nowIso = new Date().toISOString();
      tables.orders.push({
        id: orderId,
        tenant_id: args.p_tenant_id,
        store_id: args.p_store_id,
        order_number: nextOrderNum,
        source: '99food',
        external_provider: '99food',
        external_order_id: args.p_external_order_id,
        external_display_id: payload.displayId ?? String(nextOrderNum),
        fulfillment_type: payload.fulfillmentType ?? 'delivery',
        delivery_ownership: payload.deliveryOwnership ?? 'unknown',
        operational_status: payload.autoAccept ? 'accepted' : 'pending',
        total_cents: payload.totalCents ?? 3500,
        payment_method: payload.paymentMethod ?? 'pix',
        payment_status: 'pending',
        created_at: nowIso,
        updated_at: nowIso,
      });
      tables.integration_external_orders.push({
        id: crypto.randomUUID(),
        tenant_id: args.p_tenant_id,
        store_id: args.p_store_id,
        connection_id: args.p_connection_id,
        provider: args.p_provider,
        order_id: orderId,
        external_order_id: args.p_external_order_id,
        external_display_id: payload.displayId ?? String(nextOrderNum),
        external_status: 'ORDER_CREATED',
        last_event_occurred_at: nowIso,
        raw_payload_sanitized: {},
      });
      return {
        data: { orderId, orderNumber: nextOrderNum, idempotentHit: false },
        error: null,
      };
    }

    if (fnName === 'reconcile_external_marketplace_order_status') {
      const ord = tables.orders.find(
        (o) => o.id === args.p_order_id && o.tenant_id === args.p_tenant_id && o.store_id === args.p_store_id,
      );
      if (!ord) {
        return { data: null, error: { message: 'order_not_found' } };
      }
      if (ord.operational_status === args.p_next_status) {
        return { data: { noOp: true, status: ord.operational_status }, error: null };
      }
      ord.operational_status = args.p_next_status;
      ord.updated_at = new Date().toISOString();
      return { data: { noOp: false, status: ord.operational_status }, error: null };
    }

    if (fnName === 'is_operational_user_eligible') {
      return { data: true, error: null };
    }

    return { data: null, error: { message: `Unknown RPC ${fnName}` } };
  }

  return {
    tables,
    client: { from, rpc },
    setFailNotifications(val: boolean) {
      failNotificationsOperations = val;
    },
    triggerConcurrencyCollisionOnce() {
      forceConcurrencyCollisionOnce = true;
    },
  };
}

function createFakeSupabaseService(fakeDb: ReturnType<typeof createNotificationsFakeDb>): SupabaseService {
  return {
    getAdminClient: () => fakeDb.client as any,
    validateUserToken: async () => null,
  } as unknown as SupabaseService;
}

test('Notifications: new order generates a single notification and resolves on status advance', async () => {
  const fakeDb = createNotificationsFakeDb();
  const service = new NotificationsService(createFakeSupabaseService(fakeDb));

  await service.syncOrderCreatedSafe({
    tenantId: TENANT_A,
    storeId: STORE_A1,
    orderId: '90000000-0000-4000-8000-000000000001',
    orderNumber: 501,
    origin: 'storefront',
    fulfillmentType: 'delivery',
    operationalStatus: 'pending',
    deliveryOwnership: 'merchant',
  });

  // Chamada repetida com mesmo pedido é idempotente
  await service.syncOrderCreatedSafe({
    tenantId: TENANT_A,
    storeId: STORE_A1,
    orderId: '90000000-0000-4000-8000-000000000001',
    orderNumber: 501,
    origin: 'storefront',
    fulfillmentType: 'delivery',
    operationalStatus: 'pending',
    deliveryOwnership: 'merchant',
  });

  assert.equal(fakeDb.tables.operational_notifications.length, 1);
  assert.equal(fakeDb.tables.operational_notifications[0].event_type, 'order.created');
  assert.equal(fakeDb.tables.operational_notifications[0].operational_state, 'active');

  await service.syncOrderStatusTransitionSafe({
    tenantId: TENANT_A,
    storeId: STORE_A1,
    orderId: '90000000-0000-4000-8000-000000000001',
    orderNumber: 501,
    origin: 'storefront',
    fulfillmentType: 'delivery',
    previousStatus: 'pending',
    nextStatus: 'accepted',
  });

  assert.equal(fakeDb.tables.operational_notifications[0].operational_state, 'resolved');
});

test('Notifications: duplicate 99Food webhook never duplicates order or notification', async () => {
  const fakeDb = createNotificationsFakeDb();
  const supabase = createFakeSupabaseService(fakeDb);
  const notifications = new NotificationsService(supabase);
  const adapter = new Nine9FoodAdapter();
  const integrations = new IntegrationsService(supabase, adapter, notifications);
  const conn = fakeDb.tables.integration_connections[0];

  const payload = {
    externalOrderId: '99f-dup-1',
    displayId: '9911',
    fulfillmentType: 'delivery',
    deliveryOwnership: 'marketplace',
    paymentMethod: 'pix',
    customerName: 'Maria 99',
    subtotalCents: 3500,
    deliveryFeeCents: 500,
    totalCents: 4000,
    items: [{ externalProductId: 'SKU-1', name: 'X-Burguer', quantity: 1, unitPriceCents: 3500 }],
  };

  const first = await integrations.processInboundEvent({
    connection: conn,
    sourceChannel: 'webhook',
    eventId: 'evt-99f-dup-1',
    eventType: 'ORDER_CREATED',
    orderPayload: payload,
  });

  const duplicate = await integrations.processInboundEvent({
    connection: conn,
    sourceChannel: 'webhook',
    eventId: 'evt-99f-dup-1',
    eventType: 'ORDER_CREATED',
    orderPayload: payload,
  });

  assert.equal(first.status, 'processed');
  assert.equal(duplicate.status, 'duplicate_ignored');
  assert.equal(duplicate.idempotentHit, true);
  assert.equal(fakeDb.tables.orders.length, 1);
  assert.equal(fakeDb.tables.operational_notifications.length, 1);
  assert.equal(fakeDb.tables.operational_notifications[0].origin, '99food');
});

test('Notifications: idempotency, multi-tenant & multi-store isolation, and restart persistence', async () => {
  const fakeDb = createNotificationsFakeDb();
  const supabase = createFakeSupabaseService(fakeDb);
  let service = new NotificationsService(supabase);

  const nA1 = await service.emitNotification({
    tenantId: TENANT_A,
    storeId: STORE_A1,
    eventType: 'order.created',
    origin: 'storefront',
    priority: 'high',
    orderId: '91000000-0000-4000-8000-000000000001',
    orderNumber: 1,
    title: 'Pedido A1',
    message: 'Loja A1',
    targetPath: '/orders',
    idempotencyKey: 'shared-idem-key',
  });
  const nA2 = await service.emitNotification({
    tenantId: TENANT_A,
    storeId: STORE_A2,
    eventType: 'order.created',
    origin: 'storefront',
    priority: 'high',
    orderId: '91000000-0000-4000-8000-000000000002',
    orderNumber: 2,
    title: 'Pedido A2',
    message: 'Loja A2',
    targetPath: '/orders',
    idempotencyKey: 'shared-idem-key',
  });
  const nB1 = await service.emitNotification({
    tenantId: TENANT_B,
    storeId: STORE_B1,
    eventType: 'order.created',
    origin: '99food',
    priority: 'high',
    orderId: '91000000-0000-4000-8000-000000000003',
    orderNumber: 3,
    title: 'Pedido B1',
    message: 'Loja B1',
    targetPath: '/orders',
    idempotencyKey: 'shared-idem-key',
  });

  // Mesma chave em lojas diferentes cria 1 por loja; mesma chave na mesma loja é idempotente
  const repeatA1 = await service.emitNotification({
    tenantId: TENANT_A,
    storeId: STORE_A1,
    eventType: 'order.created',
    origin: 'storefront',
    priority: 'high',
    title: 'Duplicado A1',
    message: 'Ignorado',
    targetPath: '/orders',
    idempotencyKey: 'shared-idem-key',
  });

  assert.equal(nA1.idempotentHit, false);
  assert.equal(nA2.idempotentHit, false);
  assert.equal(nB1.idempotentHit, false);
  assert.equal(repeatA1.idempotentHit, true);

  await service.updatePreferences(TENANT_A, STORE_A1, USERS.attendantA1.id, {
    soundProfile: 'urgent_pulse',
    soundVolume: 0.65,
  });

  // Simula reinício completo da API instanciando novo NotificationsService sobre o mesmo banco
  service = new NotificationsService(supabase);

  const feedA1 = await service.listForUser(TENANT_A, STORE_A1, USERS.ownerA.id, 'owner', {});
  assert.equal(feedA1.items.length, 1);
  assert.equal(feedA1.items[0].title, 'Pedido A1');

  const feedB1 = await service.listForUser(TENANT_B, STORE_B1, USERS.ownerB.id, 'owner', {});
  assert.equal(feedB1.items.length, 1);
  assert.equal(feedB1.items[0].title, 'Pedido B1');

  await assert.rejects(
    () => service.markAsRead(TENANT_B, STORE_B1, USERS.ownerB.id, 'owner', nA1.notification!.id),
    /não encontrada/i,
  );

  // Leitura é por usuário: ownerA lê mas attendantA1 continua não lida
  await service.markAsRead(TENANT_A, STORE_A1, USERS.ownerA.id, 'owner', nA1.notification!.id);
  const ownerFeedAfterRead = await service.listForUser(TENANT_A, STORE_A1, USERS.ownerA.id, 'owner', {});
  const attendantFeedAfterOwnerRead = await service.listForUser(
    TENANT_A,
    STORE_A1,
    USERS.attendantA1.id,
    'attendant',
    {},
  );

  assert.equal(ownerFeedAfterRead.unreadCount, 0);
  assert.equal(attendantFeedAfterOwnerRead.unreadCount, 1);
  assert.equal(attendantFeedAfterOwnerRead.preferences.soundProfile, 'urgent_pulse');
  assert.equal(attendantFeedAfterOwnerRead.preferences.soundVolume, 0.65);
});

test('Notifications: RBAC filters feed strictly per role (owner, attendant, kitchen, driver) over HTTP pipeline', async () => {
  const fakeDb = createNotificationsFakeDb();
  const supabase = createFakeSupabaseService(fakeDb);
  const service = new NotificationsService(supabase);

  const ORDER_DRIVER_1 = '92000000-0000-4000-8000-000000000001';
  const ORDER_DRIVER_2 = '92000000-0000-4000-8000-000000000002';

  await service.emitNotification({
    tenantId: TENANT_A,
    storeId: STORE_A1,
    eventType: 'order.created',
    origin: '99food',
    priority: 'high',
    orderId: ORDER_DRIVER_1,
    orderNumber: 201,
    title: 'Novo pedido #201',
    message: '99Food',
    targetPath: '/orders',
    idempotencyKey: 'rbac-created',
  });
  await service.emitNotification({
    tenantId: TENANT_A,
    storeId: STORE_A1,
    eventType: 'order.ready',
    origin: 'storefront',
    priority: 'medium',
    orderId: ORDER_DRIVER_1,
    orderNumber: 201,
    title: 'Pedido #201 pronto',
    message: 'Atribuído driver 1',
    targetPath: '/orders',
    idempotencyKey: 'rbac-ready-1',
    metadataSanitized: { assignedDriverId: USERS.driverA1.id },
  });
  await service.emitNotification({
    tenantId: TENANT_A,
    storeId: STORE_A1,
    eventType: 'order.ready',
    origin: 'storefront',
    priority: 'medium',
    orderId: ORDER_DRIVER_2,
    orderNumber: 202,
    title: 'Pedido #202 pronto',
    message: 'Atribuído driver 2',
    targetPath: '/orders',
    idempotencyKey: 'rbac-ready-2',
    metadataSanitized: { assignedDriverId: USERS.driverA1Other.id },
  });
  await service.emitNotification({
    tenantId: TENANT_A,
    storeId: STORE_A1,
    eventType: 'courier.arrived_at_store',
    origin: '99food',
    priority: 'critical',
    orderId: ORDER_DRIVER_1,
    orderNumber: 201,
    title: 'Entregador chegou',
    message: 'Pedido #201',
    targetPath: '/orders',
    idempotencyKey: 'rbac-courier',
    requiresAcknowledgment: true,
  });
  const degraded = await service.emitNotification({
    tenantId: TENANT_A,
    storeId: STORE_A1,
    eventType: 'integration.degraded',
    origin: '99food',
    priority: 'high',
    connectionId: CONN_A1,
    title: 'Integração degrada',
    message: 'Falha',
    targetPath: '/integrations/99food',
    idempotencyKey: 'rbac-degraded',
    requiresAcknowledgment: true,
  });

  const ownerFeed = await service.listForUser(TENANT_A, STORE_A1, USERS.ownerA.id, 'owner', {});
  assert.equal(ownerFeed.items.length, 5);

  const attendantFeed = await service.listForUser(TENANT_A, STORE_A1, USERS.attendantA1.id, 'attendant', {});
  assert.deepEqual(
    attendantFeed.items.map((i) => i.eventType).sort(),
    ['courier.arrived_at_store', 'order.created', 'order.ready', 'order.ready'].sort(),
  );

  const kitchenFeed = await service.listForUser(TENANT_A, STORE_A1, USERS.kitchenA1.id, 'kitchen', {});
  assert.deepEqual(
    kitchenFeed.items.map((i) => i.eventType).sort(),
    ['order.created', 'order.ready', 'order.ready'].sort(),
  );

  const driverFeed = await service.listForUser(TENANT_A, STORE_A1, USERS.driverA1.id, 'driver', {});
  assert.equal(driverFeed.items.length, 1);
  assert.equal(driverFeed.items[0].orderId, ORDER_DRIVER_1);

  // Cozinheiro / atendente não podem reconhecer integration.degraded; apenas owner/admin/manager
  await assert.rejects(
    () =>
      service.acknowledge(TENANT_A, STORE_A1, USERS.attendantA1.id, 'attendant', degraded.notification!.id),
    /permissão/i,
  );
  await assert.rejects(
    () => service.markAsRead(TENANT_A, STORE_A1, USERS.kitchenA1.id, 'kitchen', degraded.notification!.id),
    /acesso/i,
  );

  // Testa Controller Nest real com AuthGuard/TenantGuard/StoreGuard/PermissionsGuard
  const moduleRef = await Test.createTestingModule({
    controllers: [NotificationsController],
    providers: [
      { provide: NotificationsService, useValue: service },
      { provide: SupabaseService, useValue: supabase },
      AuthGuard,
      TenantGuard,
      StoreGuard,
      PermissionsGuard,
      EntitlementsGuard,
    ],
  })
    .overrideProvider(SupabaseService)
    .useValue({
      getAdminClient: () => fakeDb.client,
      validateUserToken: async (token: string) => {
        if (token === 'token-owner') return { id: USERS.ownerA.id, email: USERS.ownerA.email };
        if (token === 'token-attendant') return { id: USERS.attendantA1.id, email: USERS.attendantA1.email };
        return null;
      },
    })
    .compile();

  const app = moduleRef.createNestApplication();
  await app.listen(0, '127.0.0.1');
  const baseUrl = await app.getUrl();

  try {
    const resUnauth = await fetch(`${baseUrl}/notifications`, {
      headers: { 'x-tenant-id': TENANT_A, 'x-store-id': STORE_A1 },
    });
    assert.equal(resUnauth.status, 401);

    const resCrossTenant = await fetch(`${baseUrl}/notifications`, {
      headers: {
        authorization: 'Bearer token-attendant',
        'x-tenant-id': TENANT_B,
        'x-store-id': STORE_B1,
      },
    });
    assert.equal(resCrossTenant.status, 403);

    const resAttendant = await fetch(`${baseUrl}/notifications`, {
      headers: {
        authorization: 'Bearer token-attendant',
        'x-tenant-id': TENANT_A,
        'x-store-id': STORE_A1,
      },
    });
    assert.equal(resAttendant.status, 200);
    const attendantJson = (await resAttendant.json()) as any;
    assert.equal(
      attendantJson.items.some((i: any) => i.eventType === 'integration.degraded'),
      false,
    );
  } finally {
    await app.close();
  }
});

test('Notifications: marketplace courier arrival (delivery_status = 130) respects ownership, Flex switch, unknown, status, staleness and concurrency', async () => {
  const fakeDb = createNotificationsFakeDb();
  const supabase = createFakeSupabaseService(fakeDb);
  const notifications = new NotificationsService(supabase);
  const adapter = new Nine9FoodAdapter();
  const integrations = new IntegrationsService(supabase, adapter, notifications);
  const deliveries = new DeliveriesService(supabase as any, integrations, notifications);
  const conn = fakeDb.tables.integration_connections[0];
  const nowIso = new Date().toISOString();

  // Helper para inserir pedidos + external order link
  function seedOrder(params: {
    id: string;
    orderNumber: number;
    extId: string;
    ownership: 'marketplace' | 'merchant' | 'unknown' | null;
    status: string;
    fulfillment?: 'delivery' | 'pickup';
    createdAt?: string;
  }) {
    fakeDb.tables.orders.push({
      id: params.id,
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      order_number: params.orderNumber,
      source: params.ownership === 'merchant' ? 'storefront' : '99food',
      external_provider: params.ownership === 'merchant' ? null : '99food',
      fulfillment_type: params.fulfillment ?? 'delivery',
      delivery_ownership: params.ownership,
      delivery_zone_name: 'Centro',
      operational_status: params.status,
      assigned_driver_id: params.ownership === 'merchant' ? USERS.driverA1.id : null,
      created_at: params.createdAt ?? nowIso,
    });
    if (params.extId) {
      fakeDb.tables.integration_external_orders.push({
        id: crypto.randomUUID(),
        tenant_id: TENANT_A,
        store_id: STORE_A1,
        connection_id: CONN_A1,
        provider: '99food',
        order_id: params.id,
        external_order_id: params.extId,
        external_display_id: String(params.orderNumber),
        raw_payload_sanitized: {},
      });
    }
  }

  // 1. Marketplace válido -> emite courier.arrived_at_store
  seedOrder({
    id: '93000000-0000-4000-8000-000000000001',
    orderNumber: 301,
    extId: 'ext-mkt-1',
    ownership: 'marketplace',
    status: 'preparing',
  });
  const mktParsed = adapter.parseWebhookOrPollingPayload({
    type: 'deliveryStatus',
    timestamp: Math.floor(Date.now() / 1000),
    data: { order_id: 'ext-mkt-1', delivery_status: 130, delivery_type: 1 },
  });
  assert.equal(mktParsed?.courierArrivedAtStore, true);
  assert.equal(mktParsed?.deliveryStatusCode, '130');

  await integrations.processInboundEvent({
    connection: conn,
    sourceChannel: 'webhook',
    eventId: 'evt-arrived-mkt-1',
    eventType: mktParsed!.eventType,
    occurredAt: nowIso,
    orderPayload: { externalOrderId: 'ext-mkt-1', deliveryOwnership: mktParsed?.deliveryOwnership },
    deliveryStatusCode: mktParsed?.deliveryStatusCode,
    deliveryOwnership: mktParsed?.deliveryOwnership,
    courierArrivedAtStore: mktParsed?.courierArrivedAtStore,
  });

  assert.equal(
    fakeDb.tables.operational_notifications.filter(
      (n) => n.order_id === '93000000-0000-4000-8000-000000000001' && n.event_type === 'courier.arrived_at_store',
    ).length,
    1,
  );

  // 2. Pedido entrega própria ('merchant') ignora webhook externo 130, mas aceita reportOwnCourierArrival
  seedOrder({
    id: '93000000-0000-4000-8000-000000000002',
    orderNumber: 302,
    extId: 'ext-own-1',
    ownership: 'merchant',
    status: 'ready',
  });
  const ignoredMerchant = await notifications.handleMarketplaceCourierArrivalSafe({
    tenantId: TENANT_A,
    storeId: STORE_A1,
    provider: '99food',
    connectionId: CONN_A1,
    externalOrderId: 'ext-own-1',
    deliveryStatusCode: '130',
    courierArrivedAtStore: true,
    occurredAt: nowIso,
    signatureVerified: true,
  });
  assert.equal(ignoredMerchant.emitted, false);
  assert.equal(ignoredMerchant.reason, 'delivery_ownership_not_marketplace');

  const ownArrivalRes = await deliveries.reportOwnCourierArrival(
    TENANT_A,
    STORE_A1,
    '93000000-0000-4000-8000-000000000002',
    USERS.driverA1.id,
    'driver',
  );
  assert.equal(ownArrivalRes.emitted, true);

  // 3. Pedido Flex alternado para merchant -> ignora 130 do marketplace
  seedOrder({
    id: '93000000-0000-4000-8000-000000000003',
    orderNumber: 303,
    extId: 'ext-flex-merchant',
    ownership: 'merchant',
    status: 'preparing',
  });
  const flexMerchantRes = await notifications.handleMarketplaceCourierArrivalSafe({
    tenantId: TENANT_A,
    storeId: STORE_A1,
    provider: '99food',
    connectionId: CONN_A1,
    externalOrderId: 'ext-flex-merchant',
    deliveryStatusCode: '130',
    courierArrivedAtStore: true,
    occurredAt: nowIso,
    signatureVerified: true,
  });
  assert.equal(flexMerchantRes.emitted, false);
  assert.equal(flexMerchantRes.reason, 'delivery_ownership_not_marketplace');

  // 4. Pedido Flex alternado para marketplace -> aceita 130
  seedOrder({
    id: '93000000-0000-4000-8000-000000000004',
    orderNumber: 304,
    extId: 'ext-flex-mkt',
    ownership: 'marketplace',
    status: 'ready',
  });
  const flexMktRes = await notifications.handleMarketplaceCourierArrivalSafe({
    tenantId: TENANT_A,
    storeId: STORE_A1,
    provider: '99food',
    connectionId: CONN_A1,
    externalOrderId: 'ext-flex-mkt',
    deliveryStatusCode: '130',
    courierArrivedAtStore: true,
    occurredAt: nowIso,
    signatureVerified: true,
  });
  assert.equal(flexMktRes.emitted, true);

  // 5. Pedido com ownership 'unknown' -> nunca emite alerta parceiro
  seedOrder({
    id: '93000000-0000-4000-8000-000000000005',
    orderNumber: 305,
    extId: 'ext-unknown',
    ownership: 'unknown',
    status: 'ready',
  });
  const unknownRes = await notifications.handleMarketplaceCourierArrivalSafe({
    tenantId: TENANT_A,
    storeId: STORE_A1,
    provider: '99food',
    connectionId: CONN_A1,
    externalOrderId: 'ext-unknown',
    deliveryStatusCode: '130',
    courierArrivedAtStore: true,
    occurredAt: nowIso,
    signatureVerified: true,
  });
  assert.equal(unknownRes.emitted, false);
  assert.equal(unknownRes.reason, 'delivery_ownership_not_marketplace');

  // 6. Distinção estrita de códigos 99Food: orderStatusChange com order_status=130 (ORDER_READY),
  //    orderStatusChange com status=130 ambíguo, delivery_status=500 (cliente) e delivery_status=600 (entregue) NÃO marcam chegada à loja
  const readyCodeParsed = adapter.parseWebhookOrPollingPayload({
    type: 'orderStatusChange',
    data: { order_id: 'ext-flex-mkt', order_status: 130, delivery_type: 1 },
  });
  assert.equal(readyCodeParsed?.eventType, 'ORDER_READY');
  assert.equal(readyCodeParsed?.courierArrivedAtStore, false);

  const ambiguousStatusParsed = adapter.parseWebhookOrPollingPayload({
    type: 'orderStatusChange',
    data: { order_id: 'ext-flex-mkt', status: 130, delivery_type: 1 },
  });
  assert.equal(ambiguousStatusParsed?.courierArrivedAtStore, false);

  const arrivedCustomerParsed = adapter.parseWebhookOrPollingPayload({
    type: 'deliveryStatus',
    data: { order_id: 'ext-flex-mkt', delivery_status: 500, delivery_type: 1 },
  });
  assert.equal(arrivedCustomerParsed?.courierArrivedAtStore, false);

  const deliveredParsed = adapter.parseWebhookOrPollingPayload({
    type: 'deliveryStatus',
    data: { order_id: 'ext-flex-mkt', delivery_status: 600, delivery_type: 1 },
  });
  assert.equal(deliveredParsed?.courierArrivedAtStore, false);

  // 7. Evento 130 atrasado (> 2h) ou anterior à criação do pedido -> ignorado
  const staleRes = await notifications.handleMarketplaceCourierArrivalSafe({
    tenantId: TENANT_A,
    storeId: STORE_A1,
    provider: '99food',
    connectionId: CONN_A1,
    externalOrderId: 'ext-flex-mkt',
    deliveryStatusCode: '130',
    courierArrivedAtStore: true,
    occurredAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
    signatureVerified: true,
  });
  assert.equal(staleRes.emitted, false);
  assert.equal(staleRes.reason, 'stale_arrival_event');

  // 8. Pedido dispatched / delivered / canceled -> ignorado
  for (const terminalStatus of ['dispatched', 'delivered', 'canceled'] as const) {
    const tid = `94000000-0000-4000-8000-00000000000${terminalStatus === 'dispatched' ? 1 : terminalStatus === 'delivered' ? 2 : 3}`;
    seedOrder({
      id: tid,
      orderNumber: 350,
      extId: `ext-${terminalStatus}`,
      ownership: 'marketplace',
      status: terminalStatus,
    });
    const resTerminal = await notifications.handleMarketplaceCourierArrivalSafe({
      tenantId: TENANT_A,
      storeId: STORE_A1,
      provider: '99food',
      connectionId: CONN_A1,
      externalOrderId: `ext-${terminalStatus}`,
      deliveryStatusCode: '130',
      courierArrivedAtStore: true,
      occurredAt: nowIso,
      signatureVerified: true,
    });
    assert.equal(resTerminal.emitted, false);
    assert.equal(resTerminal.reason, 'order_status_not_waiting_pickup');
  }

  // 9. Concorrência de chegada 130 -> 1 única notificação mesmo sob colisão 23505
  seedOrder({
    id: '95000000-0000-4000-8000-000000000001',
    orderNumber: 399,
    extId: 'ext-concurrent',
    ownership: 'marketplace',
    status: 'ready',
  });
  fakeDb.triggerConcurrencyCollisionOnce();
  await Promise.all([
    notifications.handleMarketplaceCourierArrivalSafe({
      tenantId: TENANT_A,
      storeId: STORE_A1,
      provider: '99food',
      connectionId: CONN_A1,
      externalOrderId: 'ext-concurrent',
      deliveryStatusCode: '130',
      courierArrivedAtStore: true,
      occurredAt: nowIso,
      signatureVerified: true,
    }),
    notifications.handleMarketplaceCourierArrivalSafe({
      tenantId: TENANT_A,
      storeId: STORE_A1,
      provider: '99food',
      connectionId: CONN_A1,
      externalOrderId: 'ext-concurrent',
      deliveryStatusCode: '130',
      courierArrivedAtStore: true,
      occurredAt: nowIso,
      signatureVerified: true,
    }),
  ]);
  const concurrentMatches = fakeDb.tables.operational_notifications.filter(
    (n) => n.order_id === '95000000-0000-4000-8000-000000000001' && n.event_type === 'courier.arrived_at_store',
  );
  assert.equal(concurrentMatches.length, 1);
});

test('Notifications: integration degradation triggers once after >=3 failures and recovers cleanly', async () => {
  const fakeDb = createNotificationsFakeDb();
  const service = new NotificationsService(createFakeSupabaseService(fakeDb));
  const getConn = () => fakeDb.tables.integration_connections[0];

  // Falhas 1 e 2: incrementam contador mas NÃO degradam
  await service.recordIntegrationFailureSafe({ connection: getConn(), reason: 'timeout 1' });
  await service.recordIntegrationFailureSafe({ connection: getConn(), reason: 'timeout 2' });
  assert.equal(getConn().consecutive_failures, 2);
  assert.equal(fakeDb.tables.operational_notifications.length, 0);

  // Falhas 3 e 4: 1 único integration.degraded ativo no episódio
  await service.recordIntegrationFailureSafe({ connection: getConn(), reason: 'timeout 3' });
  await service.recordIntegrationFailureSafe({ connection: getConn(), reason: 'timeout 4' });
  assert.equal(getConn().consecutive_failures, 4);
  const degradedAlerts = fakeDb.tables.operational_notifications.filter(
    (n) => n.event_type === 'integration.degraded',
  );
  assert.equal(degradedAlerts.length, 1);
  assert.equal(degradedAlerts[0].operational_state, 'active');

  // Recuperação resolve o alerta degraded, zera contador e emite integration.recovered
  await service.recordIntegrationRecoverySafe({ connection: getConn() });
  assert.equal(getConn().consecutive_failures, 0);
  assert.equal(getConn().degraded_since, null);
  assert.equal(degradedAlerts[0].operational_state, 'resolved');
  const recoveredAlerts = fakeDb.tables.operational_notifications.filter(
    (n) => n.event_type === 'integration.recovered',
  );
  assert.equal(recoveredAlerts.length, 1);

  // Nova recuperação sem degradação ativa não duplica evento recovered
  await service.recordIntegrationRecoverySafe({ connection: getConn() });
  assert.equal(
    fakeDb.tables.operational_notifications.filter((n) => n.event_type === 'integration.recovered').length,
    1,
  );
});

test('Notifications: failures or actions in notifications never alter order status, stock or finance', async () => {
  const fakeDb = createNotificationsFakeDb();
  const supabase = createFakeSupabaseService(fakeDb);
  const notifications = new NotificationsService(supabase);
  const adapter = new Nine9FoodAdapter();
  const integrations = new IntegrationsService(supabase, adapter, notifications);
  const conn = fakeDb.tables.integration_connections[0];

  // Simula falha total nas tabelas de notificação durante criação/processamento de pedido
  fakeDb.setFailNotifications(true);
  const inbound = await integrations.processInboundEvent({
    connection: conn,
    sourceChannel: 'webhook',
    eventId: 'evt-nonblocking-1',
    eventType: 'ORDER_CREATED',
    orderPayload: {
      externalOrderId: '99f-nonblock',
      displayId: '9901',
      fulfillmentType: 'delivery',
      deliveryOwnership: 'marketplace',
      paymentMethod: 'pix',
      customerName: 'Cliente Seguro',
      subtotalCents: 4000,
      deliveryFeeCents: 500,
      totalCents: 4500,
      items: [{ externalProductId: 'SKU-1', name: 'X-Burguer', quantity: 1, unitPriceCents: 4000 }],
    },
  });

  assert.equal(inbound.status, 'processed');
  assert.equal(fakeDb.tables.orders.length, 1);
  assert.equal(fakeDb.tables.orders[0].total_cents, 4500);
  assert.equal(fakeDb.tables.orders[0].operational_status, 'pending');

  // Restaura DB, cria notificação, lê e confirma ciência -> pedido permanece intacto
  fakeDb.setFailNotifications(false);
  await notifications.syncOrderCreatedSafe({
    tenantId: TENANT_A,
    storeId: STORE_A1,
    orderId: fakeDb.tables.orders[0].id,
    orderNumber: fakeDb.tables.orders[0].order_number,
    origin: '99food',
    fulfillmentType: 'delivery',
    operationalStatus: 'pending',
  });
  const feed = await notifications.listForUser(TENANT_A, STORE_A1, USERS.ownerA.id, 'owner', {});
  const notifId = feed.items[0].id;
  await notifications.acknowledge(TENANT_A, STORE_A1, USERS.ownerA.id, 'owner', notifId);

  assert.equal(fakeDb.tables.orders[0].operational_status, 'pending');
  assert.equal(fakeDb.tables.orders[0].total_cents, 4500);
  assert.equal(feed.items[0].title.includes('Cliente Seguro'), false);
  const prefsDefaults = await notifications.getPreferences(TENANT_A, STORE_A1, USERS.ownerA.id);
  assert.equal(prefsDefaults.soundProfile, DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES.soundProfile);
});

test('MVP-10.3 Reliability: durable recovery for courier.arrived_at_store across write failure, webhook redelivery, and restart', async () => {
  const fakeDb = createNotificationsFakeDb();
  const supabase = createFakeSupabaseService(fakeDb);
  const notifications = new NotificationsService(supabase);
  const adapter = new Nine9FoodAdapter();
  const integrations = new IntegrationsService(supabase, adapter, notifications);
  const conn = fakeDb.tables.integration_connections[0];
  const nowIso = new Date().toISOString();

  // 1. Cria pedido 99Food marketplace pronto para retirada
  await integrations.processInboundEvent({
    connection: conn,
    sourceChannel: 'webhook',
    eventId: 'evt-create-rec-1',
    eventType: 'ORDER_CREATED',
    occurredAt: nowIso,
    orderPayload: {
      externalOrderId: '99f-rec-1',
      displayId: '9101',
      fulfillmentType: 'delivery',
      deliveryOwnership: 'marketplace',
      paymentMethod: 'pix',
      customerName: 'Cliente Recuperacao',
      subtotalCents: 4500,
      deliveryFeeCents: 600,
      totalCents: 5100,
      items: [{ externalProductId: 'SKU-1', name: 'X-Burguer', quantity: 1, unitPriceCents: 4500 }],
    },
  });
  const orderId = fakeDb.tables.orders[0].id;
  fakeDb.tables.orders[0].operational_status = 'ready';

  // Verifica recusa direta quando persistência de notificações falha
  fakeDb.setFailNotifications(true);
  const directFailRes = await notifications.handleMarketplaceCourierArrivalSafe({
    tenantId: TENANT_A,
    storeId: STORE_A1,
    provider: '99food',
    connectionId: CONN_A1,
    externalOrderId: '99f-rec-1',
    deliveryStatusCode: '130',
    courierArrivedAtStore: true,
    occurredAt: nowIso,
    signatureVerified: true,
  });
  assert.equal(directFailRes.ok, false);
  assert.equal(directFailRes.retryable, true);
  assert.equal(directFailRes.emitted, false);

  // 2. Webhook deliveryStatus=130 durante falha de escrita -> integration_events fica 'failed' (NÃO 'processed')
  await assert.rejects(
    () =>
      integrations.processInboundEvent({
        connection: conn,
        sourceChannel: 'webhook',
        eventId: 'evt-arrival-fail-redelivery',
        eventType: 'STORE_AVAILABILITY_CHECK',
        nativeType: 'orderstatuschange',
        externalOrderId: '99f-rec-1',
        deliveryStatusCode: '130',
        deliveryOwnership: 'marketplace',
        courierArrivedAtStore: true,
        isInformationalOrderEvent: true,
        occurredAt: nowIso,
      }),
    ServiceUnavailableException,
  );

  const failedEv = fakeDb.tables.integration_events.find(
    (e) => e.external_event_id === 'evt-arrival-fail-redelivery',
  );
  assert.equal(failedEv?.status, 'failed');
  assert.equal(
    fakeDb.tables.operational_notifications.filter((n) => n.event_type === 'courier.arrived_at_store')
      .length,
    0,
  );

  // 3. Restaura DB e simula reentrega do webhook com o mesmo eventId -> recupera alerta e marca processed sem duplicar pedido
  fakeDb.setFailNotifications(false);
  const redeliveryRes = await integrations.processInboundEvent({
    connection: conn,
    sourceChannel: 'webhook',
    eventId: 'evt-arrival-fail-redelivery',
    eventType: 'STORE_AVAILABILITY_CHECK',
    nativeType: 'orderstatuschange',
    externalOrderId: '99f-rec-1',
    deliveryStatusCode: '130',
    deliveryOwnership: 'marketplace',
    courierArrivedAtStore: true,
    isInformationalOrderEvent: true,
    occurredAt: nowIso,
  });
  assert.equal(redeliveryRes.status, 'processed');
  assert.equal(failedEv?.status, 'processed');
  assert.equal(failedEv?.attempt_count, 2);
  assert.equal(fakeDb.tables.orders.length, 1);
  assert.equal(fakeDb.tables.orders[0].total_cents, 5100);
  const arrivalNotifsAfterRedelivery = fakeDb.tables.operational_notifications.filter(
    (n) => n.order_id === orderId && n.event_type === 'courier.arrived_at_store',
  );
  assert.equal(arrivalNotifsAfterRedelivery.length, 1);

  // 4. Simula restart da API após persistir logistics 130 + evento received sem gravar notificação
  // Nova instância executa runBackgroundTick() (worker periódico) e então listForUser lê o feed já recuperado
  fakeDb.tables.operational_notifications = fakeDb.tables.operational_notifications.filter(
    (n) => !(n.order_id === orderId && n.event_type === 'courier.arrived_at_store'),
  );
  failedEv!.status = 'received';
  const restartedNotifications = new NotificationsService(supabase);
  const restartedIntegrations = new IntegrationsService(supabase, adapter, restartedNotifications);
  await restartedIntegrations.runBackgroundTick();
  const feedAfterRestart = await restartedNotifications.listForUser(
    TENANT_A,
    STORE_A1,
    USERS.ownerA.id,
    'owner',
    {},
  );
  const recoveredInFeed = feedAfterRestart.items.filter(
    (n) => n.orderId === orderId && n.eventType === 'courier.arrived_at_store',
  );
  assert.equal(recoveredInFeed.length, 1);
  assert.equal(failedEv?.status, 'processed');

  // 5. Reprocessamento manual via reprocessEvent também recupera evento STORE_AVAILABILITY_CHECK falho
  fakeDb.tables.operational_notifications = fakeDb.tables.operational_notifications.filter(
    (n) => !(n.order_id === orderId && n.event_type === 'courier.arrived_at_store'),
  );
  failedEv!.status = 'failed';
  const reprocessed = await integrations.reprocessEvent(
    TENANT_A,
    STORE_A1,
    USERS.ownerA.id,
    failedEv!.id,
  );
  assert.equal(reprocessed.status, 'processed');
  assert.equal(failedEv?.status, 'processed');
  assert.equal(
    fakeDb.tables.operational_notifications.filter(
      (n) => n.order_id === orderId && n.event_type === 'courier.arrived_at_store',
    ).length,
    1,
  );

  // 6. Regra de homologação estrita: delivery_ownership 'merchant' ou 'unknown' NUNCA emite 130, mesmo em retry
  fakeDb.setFailNotifications(false);
  fakeDb.tables.orders.push({
    id: 'ord-flex-unk-1',
    tenant_id: TENANT_A,
    store_id: STORE_A1,
    order_number: 9102,
    source: '99food',
    external_provider: '99food',
    fulfillment_type: 'delivery',
    delivery_ownership: 'unknown',
    operational_status: 'ready',
    total_cents: 3200,
    created_at: nowIso,
  });
  fakeDb.tables.integration_external_orders.push({
    id: 'ext-flex-unk-1',
    tenant_id: TENANT_A,
    store_id: STORE_A1,
    connection_id: CONN_A1,
    provider: '99food',
    external_order_id: '99f-flex-unk-1',
    order_id: 'ord-flex-unk-1',
    raw_payload_sanitized: { logistics: { deliveryStatus: '130', updatedAt: nowIso } },
    updated_at: nowIso,
  });
  const feedFlex = await restartedNotifications.listForUser(
    TENANT_A,
    STORE_A1,
    USERS.ownerA.id,
    'owner',
    {},
  );
  assert.equal(
    feedFlex.items.some(
      (n) => n.orderId === 'ord-flex-unk-1' && n.eventType === 'courier.arrived_at_store',
    ),
    false,
  );
});

test('MVP-10.3 Recovery: official 130 arriving before ORDER_CREATED stays deferred (never processed/ACKed) and emits once upon correlation', async () => {
  const fakeDb = createNotificationsFakeDb();
  const supabase = createFakeSupabaseService(fakeDb);
  const notifications = new NotificationsService(supabase);
  const adapter = new Nine9FoodAdapter();
  const integrations = new IntegrationsService(supabase, adapter, notifications);
  const conn = fakeDb.tables.integration_connections[0];
  const nowIso = new Date().toISOString();

  // 1. Chegada oficial (130) chega ANTES da importação do pedido -> NÃO pode marcar processed
  const earlyArrival = await integrations.processInboundEvent({
    connection: conn,
    sourceChannel: 'webhook',
    eventId: 'evt-early-130-1',
    eventType: 'STORE_AVAILABILITY_CHECK',
    nativeType: 'orderstatuschange',
    externalOrderId: '99f-early-130',
    deliveryStatusCode: '130',
    deliveryOwnership: 'marketplace',
    courierArrivedAtStore: true,
    isInformationalOrderEvent: true,
    occurredAt: nowIso,
  });
  assert.equal(earlyArrival.status, 'received');

  const deferredEv = fakeDb.tables.integration_events.find(
    (e) => e.external_event_id === 'evt-early-130-1',
  );
  assert.equal(deferredEv?.status, 'received');
  assert.equal(
    fakeDb.tables.operational_notifications.filter((n) => n.event_type === 'courier.arrived_at_store')
      .length,
    0,
  );

  // Reprocessamento manual enquanto pedido não existe preserva status 'received'
  const reprocessEarly = await integrations.reprocessEvent(
    TENANT_A,
    STORE_A1,
    USERS.ownerA.id,
    deferredEv!.id,
  );
  assert.equal(reprocessEarly.status, 'received');
  assert.equal(deferredEv?.status, 'received');

  // 2. Pedido é importado posteriormente via ORDER_CREATED -> correlação imediata emite 1 alerta e finaliza evento
  await integrations.processInboundEvent({
    connection: conn,
    sourceChannel: 'webhook',
    eventId: 'evt-create-late-1',
    eventType: 'ORDER_CREATED',
    occurredAt: nowIso,
    orderPayload: {
      externalOrderId: '99f-early-130',
      displayId: '9201',
      fulfillmentType: 'delivery',
      deliveryOwnership: 'marketplace',
      paymentMethod: 'pix',
      customerName: 'Cliente Correlação Tardia',
      subtotalCents: 4000,
      deliveryFeeCents: 500,
      totalCents: 4500,
      items: [{ externalProductId: 'SKU-1', name: 'X-Burguer', quantity: 1, unitPriceCents: 4000 }],
    },
  });

  assert.equal(fakeDb.tables.orders.length, 1);
  assert.equal(fakeDb.tables.orders[0].total_cents, 4500);
  assert.equal(deferredEv?.status, 'processed');
  const orderId = fakeDb.tables.orders[0].id;
  assert.equal(
    fakeDb.tables.operational_notifications.filter(
      (n) => n.order_id === orderId && n.event_type === 'courier.arrived_at_store',
    ).length,
    1,
  );

  // 3. Reentrega do webhook 130 após correlação é idempotente (continua 1 notificação e 1 pedido)
  const redelivery = await integrations.processInboundEvent({
    connection: conn,
    sourceChannel: 'webhook',
    eventId: 'evt-early-130-1',
    eventType: 'STORE_AVAILABILITY_CHECK',
    nativeType: 'orderstatuschange',
    externalOrderId: '99f-early-130',
    deliveryStatusCode: '130',
    deliveryOwnership: 'marketplace',
    courierArrivedAtStore: true,
    isInformationalOrderEvent: true,
    occurredAt: nowIso,
  });
  assert.equal(redelivery.idempotentHit, true);
  assert.equal(fakeDb.tables.orders.length, 1);
  assert.equal(
    fakeDb.tables.operational_notifications.filter(
      (n) => n.order_id === orderId && n.event_type === 'courier.arrived_at_store',
    ).length,
    1,
  );
});

test('MVP-10.3 Recovery: paginated cursor worker drains >25 pending arrival events without starvation', async () => {
  const fakeDb = createNotificationsFakeDb();
  const supabase = createFakeSupabaseService(fakeDb);
  const notifications = new NotificationsService(supabase);
  const adapter = new Nine9FoodAdapter();
  const integrations = new IntegrationsService(supabase, adapter, notifications);
  const baseMs = Date.now() - 60_000;

  // 1. Primeiros 25 eventos pendentes SEM pedido importado ainda (deferred_correlation)
  for (let i = 1; i <= 25; i += 1) {
    const ts = new Date(baseMs + i * 100).toISOString();
    fakeDb.tables.integration_events.push({
      id: `ev-def-${i}`,
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      connection_id: CONN_A1,
      provider: '99food',
      external_event_id: `ext-ev-def-${i}`,
      external_order_id: `99f-def-${i}`,
      order_id: null,
      event_type: 'STORE_AVAILABILITY_CHECK',
      source_channel: 'webhook',
      status: 'received',
      occurred_at: ts,
      created_at: ts,
      payload_sanitized: { deliveryStatusCode: '130', courierArrivedAtStore: true },
    });
  }

  // 2. Mais 7 eventos pendentes (26..32) COM pedidos marketplace prontos para retirada
  for (let i = 26; i <= 32; i += 1) {
    const ts = new Date(baseMs + i * 100).toISOString();
    const orderId = `ord-page-${i}`;
    fakeDb.tables.orders.push({
      id: orderId,
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      order_number: 9300 + i,
      source: '99food',
      external_provider: '99food',
      fulfillment_type: 'delivery',
      delivery_ownership: 'marketplace',
      operational_status: 'ready',
      total_cents: 3000,
      created_at: ts,
    });
    fakeDb.tables.integration_external_orders.push({
      id: `ext-page-${i}`,
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      connection_id: CONN_A1,
      provider: '99food',
      external_order_id: `99f-page-${i}`,
      order_id: orderId,
      raw_payload_sanitized: { logistics: { deliveryStatus: '130', updatedAt: ts } },
      updated_at: ts,
    });
    fakeDb.tables.integration_events.push({
      id: `ev-ready-${i}`,
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      connection_id: CONN_A1,
      provider: '99food',
      external_event_id: `ext-ev-ready-${i}`,
      external_order_id: `99f-page-${i}`,
      order_id: null,
      event_type: 'STORE_AVAILABILITY_CHECK',
      source_channel: 'webhook',
      status: 'received',
      occurred_at: ts,
      created_at: ts,
      payload_sanitized: { deliveryStatusCode: '130', courierArrivedAtStore: true },
    });
  }

  // 3. Pedido com ownership 'unknown' NUNCA deve emitir mesmo na recuperação paginada
  const unkTs = new Date(baseMs + 33 * 100).toISOString();
  fakeDb.tables.orders.push({
    id: 'ord-page-unk',
    tenant_id: TENANT_A,
    store_id: STORE_A1,
    order_number: 9399,
    source: '99food',
    external_provider: '99food',
    fulfillment_type: 'delivery',
    delivery_ownership: 'unknown',
    operational_status: 'ready',
    total_cents: 2500,
    created_at: unkTs,
  });
  fakeDb.tables.integration_external_orders.push({
    id: 'ext-page-unk',
    tenant_id: TENANT_A,
    store_id: STORE_A1,
    connection_id: CONN_A1,
    provider: '99food',
    external_order_id: '99f-page-unk',
    order_id: 'ord-page-unk',
    raw_payload_sanitized: { logistics: { deliveryStatus: '130', updatedAt: unkTs } },
    updated_at: unkTs,
  });

  // Assinatura não verificada continua estritamente ignorada
  const unverified = await notifications.handleMarketplaceCourierArrivalSafe({
    tenantId: TENANT_A,
    storeId: STORE_A1,
    provider: '99food',
    connectionId: CONN_A1,
    externalOrderId: '99f-page-26',
    deliveryStatusCode: '130',
    courierArrivedAtStore: true,
    occurredAt: new Date().toISOString(),
    signatureVerified: false,
  });
  assert.equal(unverified.outcome, 'ignored');
  assert.equal(unverified.reason, 'unverified_event');

  // Executa múltiplos ciclos paginados com batchSize=10, maxPages=1 (sem starvation!)
  for (let tick = 0; tick < 5; tick += 1) {
    await notifications.reconcilePendingMarketplaceCourierArrivalsSafe(TENANT_A, STORE_A1, {
      batchSize: 10,
      maxPages: 1,
    });
  }

  // Os 25 eventos sem pedido continuam 'received' (nunca 'processed')
  for (let i = 1; i <= 25; i += 1) {
    const ev = fakeDb.tables.integration_events.find((e) => e.id === `ev-def-${i}`);
    assert.equal(ev?.status, 'received');
  }

  // Todos os 7 eventos após o índice 25 foram recuperados com 1 notificação cada
  for (let i = 26; i <= 32; i += 1) {
    const ev = fakeDb.tables.integration_events.find((e) => e.id === `ev-ready-${i}`);
    assert.equal(ev?.status, 'processed');
    const notifs = fakeDb.tables.operational_notifications.filter(
      (n) => n.order_id === `ord-page-${i}` && n.event_type === 'courier.arrived_at_store',
    );
    assert.equal(notifs.length, 1);
  }
  assert.equal(
    fakeDb.tables.operational_notifications.some(
      (n) => n.order_id === 'ord-page-unk' && n.event_type === 'courier.arrived_at_store',
    ),
    false,
  );

  // 4. Agora os 25 pedidos iniciais chegam e o worker periódico (runBackgroundTick) drena todos sem duplicidade
  for (let i = 1; i <= 25; i += 1) {
    const ts = new Date(baseMs + i * 100).toISOString();
    fakeDb.tables.orders.push({
      id: `ord-def-${i}`,
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      order_number: 9400 + i,
      source: '99food',
      external_provider: '99food',
      fulfillment_type: 'delivery',
      delivery_ownership: 'marketplace',
      operational_status: 'ready',
      total_cents: 2900,
      created_at: ts,
    });
    fakeDb.tables.integration_external_orders.push({
      id: `ext-def-${i}`,
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      connection_id: CONN_A1,
      provider: '99food',
      external_order_id: `99f-def-${i}`,
      order_id: `ord-def-${i}`,
      raw_payload_sanitized: { logistics: { deliveryStatus: '130', updatedAt: ts } },
      updated_at: ts,
    });
  }

  await integrations.runBackgroundTick();

  for (let i = 1; i <= 25; i += 1) {
    const ev = fakeDb.tables.integration_events.find((e) => e.id === `ev-def-${i}`);
    assert.equal(ev?.status, 'processed');
    const notifs = fakeDb.tables.operational_notifications.filter(
      (n) => n.order_id === `ord-def-${i}` && n.event_type === 'courier.arrived_at_store',
    );
    assert.equal(notifs.length, 1);
  }
});

test('MVP-10.3 Provenance: rejects simulation and unverified snapshots while recovering official webhook/polling arrivals after restart', async () => {
  const fakeDb = createNotificationsFakeDb();
  const supabase = createFakeSupabaseService(fakeDb);
  const notifications = new NotificationsService(supabase);
  const adapter = new Nine9FoodAdapter();
  const integrations = new IntegrationsService(supabase, adapter, notifications);
  const conn = fakeDb.tables.integration_connections[0];
  const nowIso = new Date().toISOString();

  // 1. Evento simulado (source_channel = 'simulation') antes do ORDER_CREATED + snapshot simulado
  await integrations.processInboundEvent({
    connection: conn,
    sourceChannel: 'simulation',
    eventId: 'evt-sim-early-130',
    eventType: 'STORE_AVAILABILITY_CHECK',
    nativeType: 'orderstatuschange',
    externalOrderId: '99f-sim-only',
    deliveryStatusCode: '130',
    deliveryOwnership: 'marketplace',
    courierArrivedAtStore: true,
    isInformationalOrderEvent: true,
    occurredAt: nowIso,
  });
  // Simula registro pendente na fila com source_channel = 'simulation'
  fakeDb.tables.integration_events.push({
    id: 'ev-sim-pending',
    tenant_id: TENANT_A,
    store_id: STORE_A1,
    connection_id: CONN_A1,
    provider: '99food',
    external_event_id: 'evt-sim-pending-130',
    external_order_id: '99f-sim-only',
    order_id: null,
    event_type: 'STORE_AVAILABILITY_CHECK',
    source_channel: 'simulation',
    status: 'received',
    occurred_at: nowIso,
    created_at: nowIso,
    payload_sanitized: { deliveryStatusCode: '130', courierArrivedAtStore: true },
  });

  // Importa pedido '99f-sim-only' (dispara recuperação direcionada pós-importação)
  await integrations.processInboundEvent({
    connection: conn,
    sourceChannel: 'webhook',
    eventId: 'evt-sim-order-create',
    eventType: 'ORDER_CREATED',
    occurredAt: nowIso,
    orderPayload: {
      externalOrderId: '99f-sim-only',
      displayId: '9501',
      fulfillmentType: 'delivery',
      deliveryOwnership: 'marketplace',
      paymentMethod: 'pix',
      customerName: 'Cliente Simulado',
      subtotalCents: 3000,
      deliveryFeeCents: 500,
      totalCents: 3500,
      items: [{ externalProductId: 'SKU-1', name: 'X-Burguer', quantity: 1, unitPriceCents: 3000 }],
    },
  });
  const simOrderId = fakeDb.tables.orders.find((o) => o.order_number)?.id;
  assert.ok(simOrderId);
  assert.equal(
    fakeDb.tables.operational_notifications.filter(
      (n) => n.order_id === simOrderId && n.event_type === 'courier.arrived_at_store',
    ).length,
    0,
  );

  // 2. Snapshot em integration_external_orders apenas com deliveryStatus=130 SEM evidência de origem confiável
  fakeDb.tables.orders.push({
    id: 'ord-untrusted-snap',
    tenant_id: TENANT_A,
    store_id: STORE_A1,
    order_number: 9502,
    source: '99food',
    external_provider: '99food',
    fulfillment_type: 'delivery',
    delivery_ownership: 'marketplace',
    operational_status: 'ready',
    total_cents: 4000,
    created_at: nowIso,
  });
  fakeDb.tables.integration_external_orders.push({
    id: 'ext-untrusted-snap',
    tenant_id: TENANT_A,
    store_id: STORE_A1,
    connection_id: CONN_A1,
    provider: '99food',
    external_order_id: '99f-untrusted-snap',
    order_id: 'ord-untrusted-snap',
    raw_payload_sanitized: { logistics: { deliveryStatus: '130', updatedAt: nowIso } },
    updated_at: nowIso,
  });

  // 3. Snapshot com origem oficial persistida (polling + signatureVerified: true) sem evento pendente
  fakeDb.tables.orders.push({
    id: 'ord-official-snap',
    tenant_id: TENANT_A,
    store_id: STORE_A1,
    order_number: 9503,
    source: '99food',
    external_provider: '99food',
    fulfillment_type: 'delivery',
    delivery_ownership: 'marketplace',
    operational_status: 'ready',
    total_cents: 4200,
    created_at: nowIso,
  });
  fakeDb.tables.integration_external_orders.push({
    id: 'ext-official-snap',
    tenant_id: TENANT_A,
    store_id: STORE_A1,
    connection_id: CONN_A1,
    provider: '99food',
    external_order_id: '99f-official-snap',
    order_id: 'ord-official-snap',
    raw_payload_sanitized: {
      logistics: {
        deliveryStatus: '130',
        courierArrivedAtStore: true,
        sourceChannel: 'polling',
        signatureVerified: true,
        updatedAt: nowIso,
      },
    },
    updated_at: nowIso,
  });

  // 4. Evento simulado + evento webhook oficial para o MESMO pedido na mesma página de recuperação
  fakeDb.tables.orders.push({
    id: 'ord-mixed-prov',
    tenant_id: TENANT_A,
    store_id: STORE_A1,
    order_number: 9504,
    source: '99food',
    external_provider: '99food',
    fulfillment_type: 'delivery',
    delivery_ownership: 'marketplace',
    operational_status: 'ready',
    total_cents: 4800,
    created_at: nowIso,
  });
  fakeDb.tables.integration_external_orders.push({
    id: 'ext-mixed-prov',
    tenant_id: TENANT_A,
    store_id: STORE_A1,
    connection_id: CONN_A1,
    provider: '99food',
    external_order_id: '99f-mixed-prov',
    order_id: 'ord-mixed-prov',
    raw_payload_sanitized: {},
    updated_at: nowIso,
  });
  fakeDb.tables.integration_events.push(
    {
      id: 'ev-mix-sim',
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      connection_id: CONN_A1,
      provider: '99food',
      external_event_id: 'evt-mix-sim-1',
      external_order_id: '99f-mixed-prov',
      order_id: 'ord-mixed-prov',
      event_type: 'STORE_AVAILABILITY_CHECK',
      source_channel: 'simulation',
      status: 'received',
      occurred_at: nowIso,
      created_at: nowIso,
      payload_sanitized: { deliveryStatusCode: '130', courierArrivedAtStore: true },
    },
    {
      id: 'ev-mix-webhook',
      tenant_id: TENANT_A,
      store_id: STORE_A1,
      connection_id: CONN_A1,
      provider: '99food',
      external_event_id: 'evt-mix-webhook-1',
      external_order_id: '99f-mixed-prov',
      order_id: 'ord-mixed-prov',
      event_type: 'STORE_AVAILABILITY_CHECK',
      source_channel: 'webhook',
      status: 'received',
      occurred_at: nowIso,
      created_at: nowIso,
      payload_sanitized: { deliveryStatusCode: '130', courierArrivedAtStore: true },
    },
  );

  // Simula reinício da API antes da execução do worker periódico
  const restartedNotifications = new NotificationsService(supabase);
  const restartedIntegrations = new IntegrationsService(supabase, adapter, restartedNotifications);
  await restartedIntegrations.runBackgroundTick();

  // Simulado e snapshot sem proveniência confiável NUNCA emitem
  assert.equal(
    fakeDb.tables.operational_notifications.filter(
      (n) => n.order_id === simOrderId && n.event_type === 'courier.arrived_at_store',
    ).length,
    0,
  );
  assert.equal(
    fakeDb.tables.operational_notifications.filter(
      (n) => n.order_id === 'ord-untrusted-snap' && n.event_type === 'courier.arrived_at_store',
    ).length,
    0,
  );

  // Snapshot oficial (polling + signatureVerified) e evento oficial (webhook) emitem exatamente 1 alerta cada
  assert.equal(
    fakeDb.tables.operational_notifications.filter(
      (n) => n.order_id === 'ord-official-snap' && n.event_type === 'courier.arrived_at_store',
    ).length,
    1,
  );
  assert.equal(
    fakeDb.tables.operational_notifications.filter(
      (n) => n.order_id === 'ord-mixed-prov' && n.event_type === 'courier.arrived_at_store',
    ).length,
    1,
  );
});

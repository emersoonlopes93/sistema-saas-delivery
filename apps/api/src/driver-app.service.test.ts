import test from 'node:test';
import assert from 'node:assert/strict';
import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { AuthGuard } from './core/guards/auth.guard.js';
import { TenantGuard } from './core/guards/tenant.guard.js';
import { StoreGuard } from './core/guards/store.guard.js';
import { PermissionsGuard } from './core/guards/permissions.guard.js';
import { EntitlementsGuard } from './core/guards/entitlements.guard.js';
import { SupabaseService } from './core/supabase/supabase.service.js';
import { OrdersController } from './modules/orders/orders.controller.js';
import { OrdersService } from './modules/orders/orders.service.js';
import { NotificationsController } from './modules/notifications/notifications.controller.js';
import { NotificationsService } from './modules/notifications/notifications.service.js';
import { NativePushController } from './modules/notifications/native-push.controller.js';
import { NativePushService } from './modules/notifications/native-push.service.js';
import { DeliveriesController } from './modules/deliveries/deliveries.controller.js';
import { DeliveriesService } from './modules/deliveries/deliveries.service.js';
import { DriverAppController, FleetController } from './modules/deliveries/driver-app.controller.js';
import { DriverManagementController } from './modules/deliveries/driver-management.controller.js';
import { DriverManagementService } from './modules/deliveries/driver-management.service.js';
import { DriverAppService } from './modules/deliveries/driver-app.service.js';
import { DeliveryAreasService } from './modules/delivery-areas/delivery-areas.service.js';
import { FleetService } from './modules/deliveries/fleet.service.js';
import { DeliveryRoutingProvider } from './modules/deliveries/routing.provider.js';

const T1 = '10000000-0000-4000-8000-000000000001';
const S1 = '20000000-0000-4000-8000-000000000001';
const DRIVER_ID = '30000000-0000-4000-8000-000000000001';
const MANAGER_ID = '30000000-0000-4000-8000-000000000002';
const ORDER_1 = '40000000-0000-4000-8000-000000000001';
const ORDER_2 = '40000000-0000-4000-8000-000000000002';
const ORDER_MKT = '40000000-0000-4000-8000-000000000003';
const SESSION_ID = '50000000-0000-4000-8000-000000000001';

test('MVP-20/22 RBAC HTTP: driver recebe 403 em /orders, /orders/:id, /orders/after-sales, /orders/reviews e /orders/dashboard, mas acessa /driver-app/state, /deliveries/my-orders e /notifications', async () => {
  const moduleRef = await Test.createTestingModule({
    controllers: [
      OrdersController,
      NotificationsController,
      NativePushController,
      DeliveriesController,
      DriverAppController,
      FleetController,
      DriverManagementController,
    ],
    providers: [
      PermissionsGuard,
      {
        provide: OrdersService,
        useValue: {
          listAdmin: async () => ({ items: [] }),
          adminDetail: async () => ({ id: ORDER_1 }),
          listStoreAfterSales: async () => [],
          listStoreReviews: async () => [],
          dashboardMetrics: async () => ({}),
        },
      },
      {
        provide: NotificationsService,
        useValue: { listForUser: async () => ({ items: [] }) },
      },
      {
        provide: NativePushService,
        useValue: { list: async () => [] },
      },
      {
        provide: DeliveriesService,
        useValue: { getMyOrders: async () => ({ driverId: DRIVER_ID, active: [], completed: [] }) },
      },
      {
        provide: DriverAppService,
        useValue: {
          getState: async () => ({
            driverId: DRIVER_ID,
            presence: { sessionId: null, generation: null, status: 'none', gpsConsent: false, storeId: S1, presenceTtlSeconds: 90 },
            active: [],
            completed: [],
            serverTime: new Date().toISOString(),
          }),
          getEarnings: async () => ({
            configured: false,
            rule: { enabled: false, source: 'unconfigured', payMode: 'none', dailyRateCents: 0, fixedAmountCents: 0, percentageBps: 0, rateTable: [] },
            openShift: null,
            totals: { estimatedActiveCents: 0, confirmedDeliveriesCents: 0, dailyConsolidatedCents: 0, totalAccruedCents: 0, pendingCount: 0, deliveredCount: 0 },
            disclaimer: 'ok',
            earnings: [],
            shifts: [],
          }),
        },
      },
      {
        provide: DriverManagementService,
        useValue: {
          listManagedDrivers: async () => ({ drivers: [], pendingInvitations: [], stores: [], storeDefaultRule: { enabled: false, source: 'unconfigured', payMode: 'none', dailyRateCents: 0, fixedAmountCents: 0, percentageBps: 0, rateTable: [] }, serverTime: new Date().toISOString() }),
          getRemunerationOverview: async () => ({ storeDefaultRule: { enabled: false, source: 'unconfigured', payMode: 'none', dailyRateCents: 0, fixedAmountCents: 0, percentageBps: 0, rateTable: [] }, openShifts: [], recentShifts: [], earnings: [], totals: { confirmedDeliveriesCents: 0, dailyConsolidatedCents: 0, totalAccruedCents: 0, pendingCount: 0 }, disclaimer: 'ok', serverTime: new Date().toISOString() }),
        },
      },
      {
        provide: FleetService,
        useValue: { overview: async () => ({ drivers: [], runs: [], rejections: [], etaAvailable: false, serverTime: new Date().toISOString() }), route: async () => ({available:false,geometry:[]}) },
      },
      { provide: SupabaseService, useValue: { getAdminClient: () => ({}) } },
    ],
  })
    .overrideGuard(AuthGuard)
    .useValue({
      canActivate: (ctx: any) => {
        const req = ctx.switchToHttp().getRequest();
        const role = req.headers['x-test-role'] || 'driver';
        req.user = { id: role === 'driver' ? DRIVER_ID : MANAGER_ID, email: 'u@t.local' };
        return true;
      },
    })
    .overrideGuard(TenantGuard)
    .useValue({
      canActivate: (ctx: any) => {
        const req = ctx.switchToHttp().getRequest();
        const role = req.headers['x-test-role'] || 'driver';
        req.tenant = { id: T1, role };
        return true;
      },
    })
    .overrideGuard(StoreGuard)
    .useValue({
      canActivate: (ctx: any) => {
        ctx.switchToHttp().getRequest().store = { id: S1 };
        return true;
      },
    })
    .overrideGuard(EntitlementsGuard)
    .useValue({ canActivate: () => true })
    .compile();

  const app = moduleRef.createNestApplication();
  await app.init();
  const server = app.getHttpServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const req = (path: string, role = 'driver') =>
      fetch(`${base}${path}`, { headers: { 'x-test-role': role } });

    // Driver bloqueado em todas as rotas administrativas de pedidos
    for (const p of [
      '/orders',
      `/orders/${ORDER_1}`,
      '/orders/after-sales',
      '/orders/reviews',
      '/orders/dashboard',
      '/deliveries/fleet/overview',
      '/deliveries/fleet/drivers/'+DRIVER_ID+'/route',
      '/deliveries/drivers/managed',
      '/deliveries/remuneration',
    ]) {
      const res = await req(p, 'driver');
      assert.equal(res.status, 403, `driver deve receber 403 em ${p}`);
    }

    // Driver autorizado nas próprias rotas, ganhos próprios e notificações
    for (const p of [
      '/driver-app/state',
      '/driver-app/earnings',
      '/deliveries/my-orders',
      '/notifications',
      '/notifications/native/devices',
    ]) {
      const res = await req(p, 'driver');
      assert.equal(res.status, 200, `driver deve acessar ${p}`);
    }

    // Manager acessa gestão de entregadores e remuneração, mas não /driver-app/*
    assert.equal((await req('/deliveries/drivers/managed', 'manager')).status, 200);
    assert.equal((await req('/deliveries/remuneration', 'manager')).status, 200);

    // Manager acessa /orders e /deliveries/fleet/overview, mas não /driver-app/state
    assert.equal((await req('/orders', 'manager')).status, 200);
    assert.equal((await req('/deliveries/fleet/overview', 'manager')).status, 200);
    assert.equal((await req('/deliveries/fleet/drivers/'+DRIVER_ID+'/route', 'manager')).status, 200);
    assert.equal((await req('/driver-app/state', 'manager')).status, 403);
  } finally {
    await app.close();
  }
});

test('MVP-22 DriverAppService: filtra logística própria, oculta PII em oferta, calcula valor a receber e valida GPS/fencing', async () => {
  const rpcCalls: Array<{ name: string; args: any }> = [];
  const emitted: any[] = [];
  let locOutcome: any = { ok: true, leaseExpiresAt: '2026-12-18T01:00:00.000Z', nextIntervalSeconds: 20 };

  const db = {
    from(table: string) {
      const state: any = { table, filters: {} };
      const q: any = {
        select() { return q; },
        eq(k: string, v: any) { state.filters[k] = v; return q; },
        neq() { return q; },
        in() { return q; },
        order() { return q; },
        limit() { return q; },
        maybeSingle: async () => {
          if (table === 'driver_operational_sessions') {
            return { data: { id: SESSION_ID, generation: 2, status: 'online', gps_consent_at: '2026-12-18T00:00:00Z' }, error: null };
          }
          if (table === 'orders') {
            return { data: { id: ORDER_2, order_number: 102, updated_at: '2026-12-18T00:05:00Z' }, error: null };
          }
          return { data: null, error: null };
        },
        then(resolve: any) {
          if (table === 'orders') {
            return Promise.resolve({
              data: [
                {
                  id: ORDER_1,
                  order_number: 101,
                  source: 'storefront',
                  delivery_ownership: 'merchant',
                  fulfillment_type: 'delivery',
                  customer_name: 'Maria Sigilosa',
                  customer_phone: '11999998888',
                  delivery_address: { street: 'Rua X', number: '10', neighborhood: 'Centro', city: 'SP' },
                  notes: 'Portão 2',
                  total_cents: 5000,
                  payment_method: 'cash',
                  payment_status: 'pending',
                  operational_status: 'ready',
                  assignment_version: 1,
                  order_items: [{ quantity: 1, product_name: 'Pizza', variant_name: 'Grande' }],
                },
                {
                  id: ORDER_2,
                  order_number: 102,
                  source: '99food',
                  delivery_ownership: 'merchant',
                  fulfillment_type: 'delivery',
                  customer_name: 'João Ativo',
                  customer_phone: '11988887777',
                  delivery_address: { street: 'Av Y', number: '200', neighborhood: 'Sul', city: 'SP' },
                  notes: 'Sem troco',
                  total_cents: 3200,
                  amount_to_collect_cents: 0,
                  collection_responsibility: 'marketplace',
                  external_payment_status: 'paid_online',
                  payment_method: 'pix',
                  payment_status: 'paid',
                  operational_status: 'dispatched',
                  assignment_version: 3,
                  order_items: [{ quantity: 2, product_name: 'Refri', variant_name: 'Lata' }],
                },
                {
                  // Marketplace logístico NUNCA entra na lista do entregador mesmo se assigned_driver_id estivesse preenchido
                  id: ORDER_MKT,
                  order_number: 103,
                  source: 'ifood',
                  delivery_ownership: 'marketplace',
                  fulfillment_type: 'delivery',
                  customer_name: 'Proibido',
                  customer_phone: '11900000000',
                  delivery_address: { street: 'Z' },
                  total_cents: 9900,
                  payment_method: 'pix',
                  payment_status: 'paid',
                  operational_status: 'dispatched',
                  assignment_version: 1,
                  order_items: [],
                },
              ],
              error: null,
            }).then(resolve);
          }
          if (table === 'order_delivery_runs') {
            if (state.filters.state === 'delivered') {
              return Promise.resolve({ data: [], error: null }).then(resolve);
            }
            return Promise.resolve({
              data: [
                { order_id: ORDER_1, assignment_version: 1, driver_id: DRIVER_ID, state: 'offered', stop_sequence: 2, offered_at: '2026-12-18T00:01:00Z' },
                { order_id: ORDER_2, assignment_version: 3, driver_id: DRIVER_ID, state: 'en_route', stop_sequence: 1, offered_at: '2026-12-18T00:00:00Z' },
              ],
              error: null,
            }).then(resolve);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
      return q;
    },
    async rpc(name: string, args: any) {
      rpcCalls.push({ name, args });
      if (name === 'driver_run_command') {
        return { data: { ok: true, replayed: false, runState: 'delivered', orderStatus: 'delivered', transitioned: true }, error: null };
      }
      if (name === 'driver_location_report') {
        return { data: locOutcome, error: null };
      }
      return { data: { ok: true }, error: null };
    },
  };

  const svc = new DriverAppService(
    { getAdminClient: () => db } as any,
    { emitTransitionEffects: async (p: any) => emitted.push(p) } as any,
  );

  const state = await svc.getState(T1, S1, DRIVER_ID, SESSION_ID);
  assert.equal(state.active.length, 2, 'marketplace excluído');
  assert.equal(state.active[0].orderId, ORDER_2, 'parada 1 vem primeiro');
  assert.equal(state.active[0].isCurrentStop, true);
  assert.equal(state.active[0].customerName, 'João Ativo');
  assert.equal(state.active[0].collect.mode, 'none', 'marketplace pago online não cobra');

  // Dispositivo com outro auth_session_id NÃO recebe sessionId/generation do outro aparelho
  const otherDeviceState = await svc.getState(T1, S1, DRIVER_ID, null);
  assert.equal(otherDeviceState.presence.sessionId, null);
  assert.equal(otherDeviceState.presence.generation, null);

  const offer = state.active[1];
  assert.equal(offer.runState, 'offered');
  assert.equal(offer.customerName, null, 'oferta ainda não aceita oculta nome');
  assert.equal(offer.customerPhone, null, 'oferta ainda não aceita oculta telefone');
  assert.deepEqual(offer.deliveryAddress, { neighborhood: 'Centro', city: 'SP' });
  assert.equal(offer.collect.mode, 'collect');
  assert.equal(offer.collect.amountCents, 5000);

  // Conclusão dispara efeitos canônicos
  const cmdRes = await svc.runCommand(T1, S1, DRIVER_ID, SESSION_ID, ORDER_2, {
    sessionId: SESSION_ID,
    generation: 2,
    expectedAssignmentVersion: 3,
    command: 'complete',
    idempotencyKey: 'idem-complete-0001',
  });
  assert.equal(cmdRes.runState, 'delivered');
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].nextStatus, 'delivered');

  // GPS válido
  const locOk = await svc.reportLocation(T1, S1, DRIVER_ID, SESSION_ID, {
    sessionId: SESSION_ID,
    generation: 2,
    orderId: ORDER_2,
    assignmentVersion: 3,
    latitude: -23.55,
    longitude: -46.63,
    accuracyM: 12,
    capturedAt: '2026-12-18T00:05:00Z',
  });
  assert.equal(locOk.ok, true);

  // GPS rate_limited -> 429; assignment_stale -> 409 stopCollection=true
  locOutcome = { ok: false, reason: 'rate_limited' };
  await assert.rejects(
    svc.reportLocation(T1, S1, DRIVER_ID, SESSION_ID, {
      sessionId: SESSION_ID,
      generation: 2,
      orderId: ORDER_2,
      assignmentVersion: 3,
      latitude: -23.55,
      longitude: -46.63,
      accuracyM: 12,
      capturedAt: '2026-12-18T00:05:02Z',
    }),
    (e: any) => e.getStatus?.() === 429,
  );
  locOutcome = { ok: false, reason: 'assignment_stale' };
  await assert.rejects(
    svc.reportLocation(T1, S1, DRIVER_ID, SESSION_ID, {
      sessionId: SESSION_ID,
      generation: 2,
      orderId: ORDER_2,
      assignmentVersion: 3,
      latitude: -23.55,
      longitude: -46.63,
      accuracyM: 12,
      capturedAt: '2026-12-18T00:05:05Z',
    }),
    (e: any) => e.getStatus?.() === 409 && e.getResponse?.().stopCollection === true,
  );
});

test('MVP-20 FleetService: rejeita lote offline sem justificativa, detalha erros e emite notificações de atribuição/remoção', async () => {
  const notified: any[] = [];
  let rpcRes: any = { assigned: false, reason: 'driver_offline' };
  const db: any = {
    from: () => ({ insert: async () => ({ error: null }) }),
    rpc: async () => ({ data: rpcRes, error: null }),
  };
  const fleet = new FleetService(
    { getAdminClient: () => db } as any,
    { listAuthorizedDrivers: async () => [] } as any,
    {} as DeliveryAreasService,
    { emitDriverDeliveryNotificationSafe: async (p: any) => notified.push(p) } as any,
  );

  await assert.rejects(
    fleet.batchAssign(T1, S1, MANAGER_ID, {
      driverId: DRIVER_ID,
      items: [{ orderId: ORDER_1, expectedAssignmentVersion: 0 }],
    }),
    (e: any) => e.getStatus?.() === 409 && e.getResponse?.().reason === 'driver_offline',
  );

  rpcRes = {
    assigned: false,
    reason: 'batch_rejected',
    failures: [{ orderId: ORDER_MKT, reason: 'not_own_delivery' }],
  };
  await assert.rejects(
    fleet.batchAssign(T1, S1, MANAGER_ID, {
      driverId: DRIVER_ID,
      items: [{ orderId: ORDER_MKT, expectedAssignmentVersion: 0 }],
    }),
    (e: any) => e.getStatus?.() === 409 && e.getResponse?.().failures?.[0]?.reason === 'not_own_delivery',
  );

  rpcRes = {
    assigned: true,
    driverOnline: true,
    results: [
      {
        orderId: ORDER_1,
        orderNumber: 101,
        driverId: DRIVER_ID,
        previousDriverId: MANAGER_ID,
        assignmentVersion: 2,
        isReassignment: true,
      },
    ],
  };
  const res = await fleet.batchAssign(T1, S1, MANAGER_ID, {
    driverId: DRIVER_ID,
    items: [{ orderId: ORDER_1, expectedAssignmentVersion: 1 }],
  });
  assert.equal(res.assigned.length, 1);
  assert.equal(notified.length, 2);
  assert.equal(notified[0].kind, 'assigned');
  assert.equal(notified[1].kind, 'unassigned');
  assert.equal(notified[1].driverId, MANAGER_ID);
});

test('MVP-22 AuthGuard: omitir ou adulterar x-pedehub-client em /driver-app/* não contorna exigência de sessão ativa', async () => {
  const db: any = {
    rpc: async (name: string, args: any) => ({
      data: name === 'is_operational_user_eligible' || Boolean(args.p_auth_session_id),
    }),
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: null }) }),
        }),
      }),
    }),
  };
  const guard = new AuthGuard({
    validateUserToken: async () => ({ id: DRIVER_ID }),
    getAdminClient: () => db,
  } as any);
  const noSessionJwt = Buffer.from('{}').toString('base64url');
  const run = (headers: Record<string, string>) =>
    guard.canActivate({
      switchToHttp: () => ({
        getRequest: () => ({
          path: '/api/driver-app/state',
          headers: { authorization: `Bearer a.${noSessionJwt}.b`, ...headers },
        }),
      }),
    } as any);

  await assert.rejects(run({}), /revogada/);
  await assert.rejects(run({ 'x-pedehub-client': 'web-spoof' }), /revogada/);
});

test('MVP-20/22 DeliveriesService rotas legadas: minimizam PII em ofertas/concluídas e bloqueiam bypass sem aceite', async () => {
  const db: any = {
    from(table: string) {
      const q: any = {
        select() { return q; },
        eq() { return q; },
        in() { return q; },
        order() { return q; },
        maybeSingle: async () => ({ data: { id: DRIVER_ID, full_name: 'Motoboy', email: 'm@t.local' }, error: null }),
        then(resolve: any) {
          if (table === 'orders') {
            return Promise.resolve({
              data: [
                {
                  id: ORDER_1,
                  order_number: 201,
                  source: 'storefront',
                  delivery_ownership: 'merchant',
                  fulfillment_type: 'delivery',
                  customer_name: 'Cliente Oferta',
                  customer_phone: '11999991111',
                  delivery_address: { street: 'Rua A', number: '10', neighborhood: 'Centro', city: 'SP' },
                  notes: 'Segredo',
                  total_cents: 3000,
                  payment_method: 'cash',
                  payment_status: 'pending',
                  operational_status: 'ready',
                  assigned_driver_id: DRIVER_ID,
                  assignment_version: 1,
                  created_at: '2026-12-18T00:00:00Z',
                  order_items: [{ quantity: 1, product_name: 'X-Burguer', variant_name: 'Simples' }],
                },
                {
                  id: ORDER_2,
                  order_number: 202,
                  source: 'storefront',
                  delivery_ownership: 'merchant',
                  fulfillment_type: 'delivery',
                  customer_name: 'Cliente Concluido',
                  customer_phone: '11999992222',
                  delivery_address: { street: 'Rua B', number: '20', neighborhood: 'Sul', city: 'SP' },
                  notes: 'Portão',
                  total_cents: 4000,
                  payment_method: 'pix',
                  payment_status: 'paid',
                  operational_status: 'delivered',
                  assigned_driver_id: DRIVER_ID,
                  assignment_version: 1,
                  created_at: '2026-12-18T00:00:00Z',
                  order_items: [{ quantity: 1, product_name: 'Pizza', variant_name: 'Média' }],
                },
              ],
              error: null,
            }).then(resolve);
          }
          if (table === 'order_delivery_runs') {
            return Promise.resolve({
              data: [{ order_id: ORDER_1, driver_id: DRIVER_ID, state: 'offered', assignment_version: 1 }],
              error: null,
            }).then(resolve);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve);
        },
      };
      return q;
    },
    rpc: async () => ({ data: null, error: null }),
  };

  const svc = new DeliveriesService({ getAdminClient: () => db } as any);
  const my = await svc.getMyOrders(T1, S1, DRIVER_ID);
  assert.equal(my.active.length, 1);
  assert.equal(my.active[0]!.customerName, '', 'oferta em /my-orders oculta nome');
  assert.equal(my.active[0]!.customerPhone, '', 'oferta em /my-orders oculta telefone');
  assert.deepEqual(my.active[0]!.deliveryAddress, { neighborhood: 'Centro', city: 'SP' });
  assert.equal(my.completed.length, 1);
  assert.equal(my.completed[0]!.customerPhone, '', 'histórico concluído minimiza telefone');
  assert.deepEqual(my.completed[0]!.deliveryAddress, { neighborhood: 'Sul', city: 'SP' });

  await assert.rejects(
    svc.transitionDeliveryStatus(T1, S1, ORDER_1, DRIVER_ID, 'driver', {
      expectedStatus: 'ready',
      nextStatus: 'dispatched',
    }),
    (e: any) => e.getStatus?.() === 409,
  );

  // Divergência de assignment_version fail-closed
  const dbDivergent = {
    ...db,
    from(table: string) {
      if (table === 'order_delivery_runs') {
        const q: any = {
          select: () => q,
          eq: () => q,
          in: () => q,
          then: (resolve: any) =>
            Promise.resolve({
              data: [{ order_id: ORDER_1, driver_id: DRIVER_ID, state: 'accepted', assignment_version: 99 }],
              error: null,
            }).then(resolve),
        };
        return q;
      }
      if (table === 'orders') {
        const base = db.from('orders');
        const origMaybe = base.maybeSingle;
        base.maybeSingle = () => Promise.resolve({ data: { assignment_version: 1 }, error: null });
        void origMaybe;
        return base;
      }
      return db.from(table);
    },
  };
  const svcDivergent = new DeliveriesService({ getAdminClient: () => dbDivergent } as any);
  const myDivergent = await svcDivergent.getMyOrders(T1, S1, DRIVER_ID);
  assert.equal(myDivergent.active.length, 0, 'divergência de assignment_version não expõe corrida ativa');
  await assert.rejects(
    svcDivergent.transitionDeliveryStatus(T1, S1, ORDER_1, DRIVER_ID, 'driver', {
      expectedStatus: 'ready',
      nextStatus: 'dispatched',
    }),
    (e: any) => e.getStatus?.() === 409,
  );

  // Erro de banco em order_delivery_runs falha fechado (não silencia como legado)
  const dbError = {
    ...db,
    from(table: string) {
      if (table === 'order_delivery_runs') {
        const q: any = {
          select: () => q,
          eq: () => q,
          in: () => q,
          then: (resolve: any) =>
            Promise.resolve({ data: null, error: { code: 'XX000', message: 'db down' } }).then(resolve),
        };
        return q;
      }
      return db.from(table);
    },
  };
  const svcError = new DeliveriesService({ getAdminClient: () => dbError } as any);
  await assert.rejects(
    svcError.getMyOrders(T1, S1, DRIVER_ID),
    (e: any) => e.getStatus?.() === 500,
  );
  await assert.rejects(
    svcError.transitionDeliveryStatus(T1, S1, ORDER_1, DRIVER_ID, 'driver', {
      expectedStatus: 'ready',
      nextStatus: 'dispatched',
    }),
    (e: any) => e.getStatus?.() === 500,
  );
});

test('MVP-20B DeliveryRoutingProvider: sem chave/aprovação retorna indisponível sem inventar rota ou ETA', async () => {
  const routing = new DeliveryRoutingProvider();
  const prevKey = process.env.GEOAPIFY_API_KEY;
  const prevEnabled = process.env.GEOAPIFY_ROUTING_ENABLED;
  delete process.env.GEOAPIFY_API_KEY;
  delete process.env.GEOAPIFY_ROUTING_ENABLED;
  try {
    const routeRes = await routing.getRoadRoute(
      S1,
      { latitude: -23.55, longitude: -46.63 },
      { latitude: -23.56, longitude: -46.64 },
    );
    assert.equal(routeRes.available, false);
    assert.equal(routeRes.quality, 'unavailable');
    assert.equal(routeRes.reason, 'provider_unconfigured');
  } finally {
    if (prevKey !== undefined) process.env.GEOAPIFY_API_KEY = prevKey;
    if (prevEnabled !== undefined) process.env.GEOAPIFY_ROUTING_ENABLED = prevEnabled;
  }
});

test('MVP-20B/22B DriverAppService: distância remunerada usa exclusivamente loja->cliente e não cai em GPS/erro DB', async () => {
  const storePt = { latitude: -23.55, longitude: -46.63 };
  const destPt = { latitude: -23.57, longitude: -46.65 };
  const driverPt = { latitude: -23.56, longitude: -46.64 };

  const makeDb = (opts: { existingDist: number | null; updateError?: { code: string } | null }) => {
    const updateCalls: Array<{ payload: any; filters: Array<[string, string, unknown]> }> = [];
    const db = {
      from(table: string) {
        const filters: Record<string, unknown> = {};
        const opLog: Array<[string, string, unknown]> = [];
        let updatePayload: any = null;
        const q: any = {
          select() {
            return q;
          },
          update(payload: any) {
            updatePayload = payload;
            return q;
          },
          eq(c: string, v: unknown) {
            filters[c] = v;
            opLog.push(['eq', c, v]);
            return q;
          },
          neq(c: string, v: unknown) {
            opLog.push(['neq', c, v]);
            return q;
          },
          is(c: string, v: unknown) {
            opLog.push(['is', c, v]);
            return q;
          },
          in() {
            return q;
          },
          order() {
            return q;
          },
          limit() {
            return q;
          },
          maybeSingle() {
            if (table === 'order_delivery_runs' && updatePayload) {
              updateCalls.push({ payload: updatePayload, filters: opLog });
              if (opts.updateError) {
                return Promise.resolve({ data: null, error: opts.updateError });
              }
              return Promise.resolve({
                data: {
                  route_distance_meters: updatePayload.route_distance_meters,
                  route_duration_seconds: updatePayload.route_duration_seconds,
                  estimated_earning_cents: 950,
                  estimated_earning_status: 'estimated',
                },
                error: null,
              });
            }
            if (table === 'stores') {
              return Promise.resolve({
                data: { name: 'Loja Centro', address: storePt },
                error: null,
              });
            }
            if (table === 'driver_last_locations') {
              return Promise.resolve({
                data: {
                  latitude: driverPt.latitude,
                  longitude: driverPt.longitude,
                  expires_at: new Date(Date.now() + 60_000).toISOString(),
                },
                error: null,
              });
            }
            return Promise.resolve({ data: null, error: null });
          },
          then(resolve: (v: any) => void) {
            if (table === 'orders') {
              return Promise.resolve({
                data: [
                  {
                    id: ORDER_2,
                    order_number: 202,
                    source: 'storefront',
                    external_provider: null,
                    delivery_ownership: 'merchant',
                    delivery_zone_name: 'Centro',
                    fulfillment_type: 'delivery',
                    delivery_quote_id: null,
                    customer_name: 'Maria Rota',
                    customer_phone: '11988887777',
                    delivery_address: { street: 'Rua B', ...destPt },
                    notes: null,
                    total_cents: 4500,
                    payment_method: 'pix',
                    payment_status: 'paid',
                    operational_status: 'dispatched',
                    assignment_version: 4,
                    assigned_driver_id: DRIVER_ID,
                    order_items: [],
                  },
                ],
                error: null,
              }).then(resolve);
            }
            if (table === 'order_delivery_runs') {
              if (filters.state === 'delivered') {
                return Promise.resolve({ data: [], error: null }).then(resolve);
              }
              return Promise.resolve({
                data: [
                  {
                    order_id: ORDER_2,
                    assignment_version: 4,
                    driver_id: DRIVER_ID,
                    state: 'en_route',
                    stop_sequence: 1,
                    offered_at: '2026-12-18T10:00:00Z',
                    route_distance_meters: opts.existingDist,
                    route_duration_seconds: opts.existingDist ? 420 : null,
                    estimated_earning_status: opts.existingDist ? 'estimated' : 'pending_resolution',
                    estimated_earning_cents: opts.existingDist ? 950 : null,
                  },
                ],
                error: null,
              }).then(resolve);
            }
            return Promise.resolve({ data: [], error: null }).then(resolve);
          },
        };
        return q;
      },
    };
    return { db, updateCalls };
  };

  // 1) Se loja->cliente falhar, rota dinâmica GPS->cliente serve apenas para navegação/ETA e NÃO persiste distância remunerada.
  const caseFailStore = makeDb({ existingDist: null });
  const svcFailStore = new DriverAppService(
    { getAdminClient: () => caseFailStore.db } as any,
    undefined,
    {
      getRoadRoute: async (_s: string, origin: any) => {
        if (origin && Math.abs(origin.latitude - driverPt.latitude) < 1e-6) {
          return {
            available: true,
            provider: 'geoapify',
            quality: 'road_routed',
            distanceMeters: 1250,
            durationSeconds: 180,
            geometry: [[driverPt.latitude, driverPt.longitude], [destPt.latitude, destPt.longitude]],
            reason: null,
          };
        }
        return {
          available: false,
          provider: 'geoapify',
          quality: 'unavailable',
          distanceMeters: null,
          durationSeconds: null,
          geometry: [],
          reason: 'timeout',
        };
      },
    } as any,
  );
  const resFailStore = await svcFailStore.getState(T1, S1, DRIVER_ID, SESSION_ID);
  assert.equal(resFailStore.currentRoute?.distanceMeters, 1250, 'ETA/navegação usa rota dinâmica');
  assert.equal(resFailStore.active[0].routeDistanceMeters, null, 'não cai em distância GPS na remuneração');
  assert.equal(caseFailStore.updateCalls.length, 0, 'nenhuma persistência com falha loja->cliente');

  // 2) Se erro de persistência no banco ocorrer, não falsifica distância persistida em memória.
  const caseDbErr = makeDb({ existingDist: null, updateError: { code: '40001' } });
  const svcDbErr = new DriverAppService(
    { getAdminClient: () => caseDbErr.db } as any,
    undefined,
    {
      getRoadRoute: async (_s: string, origin: any) => ({
        available: true,
        provider: 'geoapify',
        quality: 'road_routed',
        distanceMeters: origin && Math.abs(origin.latitude - storePt.latitude) < 1e-6 ? 4850 : 1250,
        durationSeconds: 510,
        geometry: [],
        reason: null,
      }),
    } as any,
  );
  const resDbErr = await svcDbErr.getState(T1, S1, DRIVER_ID, SESSION_ID);
  assert.equal(caseDbErr.updateCalls.length, 1);
  assert.equal(caseDbErr.updateCalls[0].payload.route_distance_meters, 4850);
  const filtersUsed = caseDbErr.updateCalls[0].filters.map((f) => `${f[0]}:${f[1]}=${String(f[2])}`);
  assert.ok(filtersUsed.includes('eq:assignment_version=4'));
  assert.ok(filtersUsed.includes('is:route_distance_meters=null'));
  assert.ok(filtersUsed.includes('neq:state=delivered'));
  assert.equal(resDbErr.active[0].routeDistanceMeters, null, 'erro de persistência não mascara memória');

  // 3) Distância canônica já validada (5200m) é preservada sem sobrescrita mesmo com GPS diferente.
  const casePreserve = makeDb({ existingDist: 5200 });
  const svcPreserve = new DriverAppService(
    { getAdminClient: () => casePreserve.db } as any,
    undefined,
    {
      getRoadRoute: async () => ({
        available: true,
        provider: 'geoapify',
        quality: 'road_routed',
        distanceMeters: 900,
        durationSeconds: 120,
        geometry: [],
        reason: null,
      }),
    } as any,
  );
  const resPreserve = await svcPreserve.getState(T1, S1, DRIVER_ID, SESSION_ID);
  assert.equal(resPreserve.active[0].routeDistanceMeters, 5200);
  assert.equal(casePreserve.updateCalls.length, 0);
});

test('MVP-20C fleet route verifies scope, active destination, assignment version and fresh GPS', async () => {
  const filters: Array<[string,unknown]> = [];
  let order={delivery_address:{latitude:-24.1,longitude:-46.61},assigned_driver_id:DRIVER_ID,assignment_version:2,operational_status:'dispatched'};
  const chain:any={select:()=>chain,eq:(k:string,v:unknown)=>{filters.push([k,v]);return chain},maybeSingle:async()=>({data:order,error:null})};
  let called=0;
  const route={available:true,quality:'road',geometry:[],provider:'test',distanceMeters:100,durationSeconds:60};
  const fleet=new FleetService({getAdminClient:()=>({from:()=>chain})} as any,{} as any,{} as DeliveryAreasService,undefined,{getRoadRoute:async()=>{called++;return route}} as any);
  const driver:any={userId:DRIVER_ID,location:{latitude:-24.11,longitude:-46.62,stale:false,orderId:ORDER_1}};
  fleet.overview=async()=>({drivers:[driver],runs:[{orderId:ORDER_1,driverId:DRIVER_ID,isCurrentStop:true,assignmentVersion:2}],serverTime:new Date().toISOString(),rejections:[],etaAvailable:false} as any);
  assert.equal((await fleet.route(T1,S1,DRIVER_ID)).available,true);
  assert.deepEqual(filters,[['tenant_id',T1],['store_id',S1],['id',ORDER_1]]);
  driver.location.stale=true;
  assert.equal((await fleet.route(T1,S1,DRIVER_ID)).available,false);
  driver.location.stale=false;order={...order,assignment_version:3};
  assert.equal((await fleet.route(T1,S1,DRIVER_ID)).available,false);
  await assert.rejects(()=>fleet.route(T1,S1,MANAGER_ID),(e:any)=>e.getStatus()===404);
  assert.equal(called,1);
});
test('MVP-20C fleet response returns scoped store coordinates even without any tracked driver', async()=>{
  const rows:Record<string,any>={stores:{name:'Loja',address:{latitude:-24.1,longitude:-46.61}},delivery_areas:[],driver_operational_sessions:[],order_delivery_runs:[],driver_last_locations:[],delivery_run_events:[]};
  const scopes:Record<string,Array<[string,unknown]>>={};
  const db={from:(table:string)=>{
    const q:any={select:()=>q,eq:(k:string,v:unknown)=>{(scopes[table]??=[]).push([k,v]);return q},neq:()=>q,in:()=>q,order:()=>q,limit:()=>q,gt:()=>q,gte:()=>q,maybeSingle:async()=>({data:rows[table],error:null}),then:(resolve:any)=>resolve({data:rows[table],error:null})};return q;
  }};
  const supabase={getAdminClient:()=>db} as any;
  const areas=new DeliveryAreasService(supabase);
  const fleet=new FleetService(supabase,{listAuthorizedDrivers:async()=>[]} as any,areas);
  const response=await fleet.overview(T1,S1);
  assert.deepEqual(response.storeOrigin,{latitude:-24.1,longitude:-46.61,storeName:'Loja',source:'store_address'});
  assert.deepEqual(scopes.stores,[['tenant_id',T1],['id',S1]]);
  assert.deepEqual(response.drivers,[]);
  rows.stores={name:'Loja',address:{latitude:null,longitude:null}};
  rows.delivery_areas=[{center:'SRID=4326;POINT(-46.62 -24.12)'}];
  assert.equal((await fleet.overview(T1,S1)).storeOrigin?.source,'delivery_area');
  rows.stores={name:'Loja',address:{latitude:0,longitude:0},settings:{lat:-24.2,lon:-46.7}};
  assert.deepEqual((await fleet.overview(T1,S1)).storeOrigin,{latitude:-24.2,longitude:-46.7,storeName:'Loja',source:'store_address'});
});

test('Radar resolves a text-only store address, isolates scope, and keeps the fleet available during provider outages', async()=>{
  const scopes:Array<[string,unknown,unknown]> = [];
  const rows:Record<string,any> = {
    [T1+':'+S1]: {name:'Loja',address:{street:'Rua Teste',number:'100',neighborhood:'Centro',city:'Cidade',state:'SP',zipCode:'12345-678'},settings:null},
    [T1+':outro']: {name:'Outra loja',address:{city:'Outra cidade'},settings:null},
  };
  let areaCenter:string|null = null;
  const db = {from:(table:string)=>{
    const filters:Record<string,unknown>={};
    const q:any={select:()=>q,eq:(k:string,v:unknown)=>{filters[k]=v;return q},neq:()=>q,in:()=>q,order:()=>q,limit:()=>q,gt:()=>q,gte:()=>q,
      maybeSingle:async()=>{scopes.push([table,filters.tenant_id,filters.id]);return {data:rows[`${filters.tenant_id}:${filters.id}`]??null,error:null}},
      then:(resolve:any)=>resolve({data:table==='delivery_areas'&&areaCenter?[{center:areaCenter}]:[],error:null})};return q;
  }};
  let calls=0;
  const supabase={getAdminClient:()=>db} as any;
  const areas=new DeliveryAreasService(supabase,{
    isAvailable:()=>true,
    resolveAddress:async(_address,scope)=>{
      assert.deepEqual(scope,{tenantId:T1,storeId:S1});
      calls++;
      return {status:'resolved',coordinates:{latitude:-24.02,longitude:-46.51},provider:'geoapify',precision:'rooftop',confidence:1,normalizedAddress:{}};
    },
    resolveApproximateLocation:async()=>{calls++;throw new Error('provider offline');},
  });
  const fleet=new FleetService(supabase,{listAuthorizedDrivers:async()=>[]} as any,areas);
  const expected={latitude:-24.02,longitude:-46.51,storeName:'Loja',source:'geocoding'};
  const responses=await Promise.all([fleet.overview(T1,S1),fleet.overview(T1,S1)]);
  assert.deepEqual(responses.map(r=>r.storeOrigin),[expected,expected]);
  assert.equal(calls,1);
  assert.deepEqual((await fleet.overview(T1,S1)).storeOrigin,expected);
  assert.equal(calls,1);
  assert.equal((await fleet.overview('outro-tenant',S1)).storeOrigin,null);
  assert.equal(calls,1);
  const offline=await fleet.overview(T1,'outro');
  assert.equal(offline.storeOrigin,null);
  assert.deepEqual(offline.drivers,[]);
  assert.equal(calls,2);
  areaCenter='SRID=4326;POINT(-47.2 -24.3)';
  assert.deepEqual((await fleet.overview(T1,'outro')).storeOrigin,{latitude:-24.3,longitude:-47.2,storeName:'Outra loja',source:'delivery_area'});
  assert.equal(calls,2);
  rows[T1+':'+S1].address.number='101';
  assert.deepEqual((await fleet.overview(T1,S1)).storeOrigin,expected);
  assert.equal(calls,3);
});

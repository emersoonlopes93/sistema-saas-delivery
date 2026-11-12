import test from 'node:test';
import assert from 'node:assert/strict';
import { CustomersService } from './modules/customers/customers.service.js';

function createMockSupabase(options: {
  orders?: any[];
  customers?: any[];
  customerDetail?: any;
  ordersDetail?: any[];
}) {
  const orders = options.orders || [];
  const customers = options.customers || [];
  const customerDetail = options.customerDetail || null;
  const ordersDetail = options.ordersDetail || [];

  return {
    getAdminClient: () => ({
      from: (table: string) => {
        if (table === 'orders') {
          const createQueryBuilder = () => {
            const filters: Record<string, string> = {};
            const builder: any = {
              eq: (field: string, val: string) => {
                filters[field] = val;
                return builder;
              },
              order: () => {
                const matched = ordersDetail.filter(o => {
                  return Object.entries(filters).every(([k, v]) => o[k] === v);
                });
                return Promise.resolve({ data: matched, error: null });
              },
              then: (resolve: any, reject: any) => {
                const matched = orders.filter(o => {
                  return Object.entries(filters).every(([k, v]) => o[k] === v);
                });
                return Promise.resolve({ data: matched, error: null }).then(resolve, reject);
              },
            };
            return builder;
          };

          return {
            select: () => createQueryBuilder(),
          };
        }

        if (table === 'customers') {
          const createCustBuilder = () => {
            const filters: Record<string, string> = {};
            let inList: { field: string; ids: string[] } | null = null;
            const builder: any = {
              eq: (field: string, val: string) => {
                filters[field] = val;
                return builder;
              },
              in: (field: string, ids: string[]) => {
                inList = { field, ids };
                const matched = customers.filter(c => {
                  const matchFilter = Object.entries(filters).every(([k, v]) => c[k] === v);
                  const matchIn = ids.includes(c.id);
                  return matchFilter && matchIn;
                });
                return Promise.resolve({ data: matched, error: null });
              },
              maybeSingle: () => {
                if (
                  customerDetail &&
                  Object.entries(filters).every(([k, v]) => customerDetail[k] === v)
                ) {
                  return Promise.resolve({ data: customerDetail, error: null });
                }
                return Promise.resolve({ data: null, error: null });
              },
            };
            return builder;
          };

          return {
            select: () => createCustBuilder(),
          };
        }

        throw new Error(`Unhandled mock table: ${table}`);
      },
    }),
  } as any;
}

test('CustomersService.listAdmin: computes real aggregations, excludes canceled orders from spend, and calculates avg ticket', async () => {
  const tenantId = 't-tenant-1';
  const storeId = 's-store-1';

  const mockOrders = [
    {
      id: 'ord-1',
      tenant_id: tenantId,
      store_id: storeId,
      customer_id: 'cust-1',
      operational_status: 'delivered',
      total_cents: 5000,
      created_at: '2026-11-10T12:00:00Z',
      fulfillment_type: 'delivery',
    },
    {
      id: 'ord-2',
      tenant_id: tenantId,
      store_id: storeId,
      customer_id: 'cust-1',
      operational_status: 'delivered',
      total_cents: 3000,
      created_at: '2026-11-11T12:00:00Z',
      fulfillment_type: 'delivery',
    },
    {
      id: 'ord-3',
      tenant_id: tenantId,
      store_id: storeId,
      customer_id: 'cust-1',
      operational_status: 'canceled',
      total_cents: 4000, // Canceled: MUST NOT be included in totalSpentCents
      created_at: '2026-11-12T10:00:00Z',
      fulfillment_type: 'delivery',
    },
    {
      id: 'ord-4',
      tenant_id: tenantId,
      store_id: storeId,
      customer_id: 'cust-2',
      operational_status: 'preparing',
      total_cents: 2000,
      created_at: '2026-11-12T11:00:00Z',
      fulfillment_type: 'pickup',
    },
  ];

  const mockCustomers = [
    {
      id: 'cust-1',
      tenant_id: tenantId,
      name: 'Maria Oliveira',
      phone: '11988887777',
      created_at: '2026-11-10T12:00:00Z',
      updated_at: '2026-11-10T12:00:00Z',
    },
    {
      id: 'cust-2',
      tenant_id: tenantId,
      name: 'João Santos',
      phone: '11977776666',
      created_at: '2026-11-12T11:00:00Z',
      updated_at: '2026-11-12T11:00:00Z',
    },
  ];

  const service = new CustomersService(
    createMockSupabase({ orders: mockOrders, customers: mockCustomers }),
  );

  const res = await service.listAdmin(tenantId, storeId, {
    limit: 20,
    offset: 0,
    period: 'all',
    frequency: 'all',
  });

  assert.equal(res.total, 2);
  assert.equal(res.metrics.totalCustomers, 2);
  assert.equal(res.metrics.newCustomers, 1); // cust-2 has 1 valid order
  assert.equal(res.metrics.recurrentCustomers, 1); // cust-1 has 2 valid orders
  assert.equal(res.metrics.totalOrders, 3); // 2 from cust-1, 1 from cust-2 (excl canceled)
  assert.equal(res.metrics.totalSpentCents, 10000); // 5000 + 3000 + 2000
  assert.equal(res.metrics.avgTicketCents, Math.round(10000 / 3)); // 3333

  // cust-1 checks
  const c1 = res.data.find(c => c.id === 'cust-1');
  assert.ok(c1);
  assert.equal(c1.totalOrders, 3);
  assert.equal(c1.validOrders, 2);
  assert.equal(c1.canceledOrders, 1);
  assert.equal(c1.totalSpentCents, 8000); // 5000 + 3000
  assert.equal(c1.avgTicketCents, 4000); // 8000 / 2
  assert.equal(c1.firstOrderAt, '2026-11-10T12:00:00Z');
  assert.equal(c1.lastOrderAt, '2026-11-12T10:00:00Z');
});

test('CustomersService.listAdmin: enforces tenant and store isolation', async () => {
  const tenant1 = 't-tenant-1';
  const tenant2 = 't-tenant-2';
  const store1 = 's-store-1';
  const store2 = 's-store-2';

  const mockOrders = [
    {
      id: 'ord-t1-s1',
      tenant_id: tenant1,
      store_id: store1,
      customer_id: 'cust-t1',
      operational_status: 'delivered',
      total_cents: 5000,
      created_at: '2026-11-10T12:00:00Z',
      fulfillment_type: 'delivery',
    },
    {
      id: 'ord-t1-s2',
      tenant_id: tenant1,
      store_id: store2,
      customer_id: 'cust-t1',
      operational_status: 'delivered',
      total_cents: 7000,
      created_at: '2026-11-11T12:00:00Z',
      fulfillment_type: 'delivery',
    },
    {
      id: 'ord-t2-s1',
      tenant_id: tenant2,
      store_id: store1,
      customer_id: 'cust-t2',
      operational_status: 'delivered',
      total_cents: 9000,
      created_at: '2026-11-12T12:00:00Z',
      fulfillment_type: 'delivery',
    },
  ];

  const mockCustomers = [
    {
      id: 'cust-t1',
      tenant_id: tenant1,
      name: 'Cliente T1',
      phone: '11911111111',
    },
    {
      id: 'cust-t2',
      tenant_id: tenant2,
      name: 'Cliente T2',
      phone: '11922222222',
    },
  ];

  const service = new CustomersService(
    createMockSupabase({ orders: mockOrders, customers: mockCustomers }),
  );

  // Querying store1 of tenant1 should only see ord-t1-s1 and cust-t1
  const res = await service.listAdmin(tenant1, store1, {
    limit: 20,
    offset: 0,
    period: 'all',
    frequency: 'all',
  });

  assert.equal(res.total, 1);
  assert.equal(res.data[0].id, 'cust-t1');
  assert.equal(res.data[0].totalSpentCents, 5000); // NOT 12000 (store2 isolated)
});

test('CustomersService.listAdmin: search by name and phone filters properly', async () => {
  const tenantId = 't-tenant-1';
  const storeId = 's-store-1';

  const mockOrders = [
    {
      id: 'o-1',
      tenant_id: tenantId,
      store_id: storeId,
      customer_id: 'c-1',
      operational_status: 'delivered',
      total_cents: 1000,
      created_at: '2026-11-10T10:00:00Z',
    },
    {
      id: 'o-2',
      tenant_id: tenantId,
      store_id: storeId,
      customer_id: 'c-2',
      operational_status: 'delivered',
      total_cents: 2000,
      created_at: '2026-11-10T11:00:00Z',
    },
  ];

  const mockCustomers = [
    { id: 'c-1', tenant_id: tenantId, name: 'Lucas Gabriel', phone: '11999990001' },
    { id: 'c-2', tenant_id: tenantId, name: 'Ana Paula', phone: '11988880002' },
  ];

  const service = new CustomersService(
    createMockSupabase({ orders: mockOrders, customers: mockCustomers }),
  );

  // Search by name
  const resName = await service.listAdmin(tenantId, storeId, {
    limit: 20,
    offset: 0,
    search: 'lucas',
    period: 'all',
    frequency: 'all',
  });
  assert.equal(resName.total, 1);
  assert.equal(resName.data[0].id, 'c-1');

  // Search by phone digits
  const resPhone = await service.listAdmin(tenantId, storeId, {
    limit: 20,
    offset: 0,
    search: '(11) 98888',
    period: 'all',
    frequency: 'all',
  });
  assert.equal(resPhone.total, 1);
  assert.equal(resPhone.data[0].id, 'c-2');
});

test('CustomersService.getDetail: returns customer and chronological orders, rejecting cross-tenant lookups', async () => {
  const tenantId = 't-tenant-1';
  const otherTenant = 't-tenant-2';
  const storeId = 's-store-1';
  const customerId = 'cust-123';

  const customerDetail = {
    id: customerId,
    tenant_id: tenantId,
    name: 'Carlos Alberto',
    phone: '11977778888',
    created_at: '2026-11-01T10:00:00Z',
    updated_at: '2026-11-01T10:00:00Z',
  };

  const ordersDetail = [
    {
      id: 'ord-10',
      order_number: 10,
      tenant_id: tenantId,
      store_id: storeId,
      customer_id: customerId,
      operational_status: 'delivered',
      fulfillment_type: 'delivery',
      total_cents: 4500,
      created_at: '2026-11-05T12:00:00Z',
      delivery_zone_name: 'Centro',
      order_items: [{ id: 'item-1' }, { id: 'item-2' }],
    },
  ];

  const service = new CustomersService(
    createMockSupabase({ customerDetail, ordersDetail }),
  );

  // Success path
  const detail = await service.getDetail(tenantId, storeId, customerId);
  assert.equal(detail.customer.name, 'Carlos Alberto');
  assert.equal(detail.customer.totalOrders, 1);
  assert.equal(detail.customer.validOrders, 1);
  assert.equal(detail.customer.totalSpentCents, 4500);
  assert.equal(detail.orders.length, 1);
  assert.equal(detail.orders[0].itemsCount, 2);
  assert.equal(detail.orders[0].displayId, '10');

  // Cross-tenant lookup rejection
  await assert.rejects(
    () => service.getDetail(otherTenant, storeId, customerId),
    { name: 'NotFoundException' },
  );
});

test('CustomersController: validates query parameters and invokes service', async () => {
  const tenantId = 't-tenant-1';
  const storeId = 's-store-1';

  let listCalledWith: any = null;
  const mockService = {
    listAdmin: async (t: string, s: string, q: any) => {
      listCalledWith = { t, s, q };
      return { data: [], total: 0, limit: q.limit, offset: q.offset, metrics: {} };
    },
    getDetail: async (t: string, s: string, id: string) => {
      return { customer: { id }, orders: [] };
    },
  } as any;

  const { CustomersController } = await import('./modules/customers/customers.controller.js');
  const controller = new CustomersController(mockService);

  const req = { tenant: { id: tenantId }, store: { id: storeId } };

  // Valid query
  await controller.list(req, '15', '0', 'Maria', '30d', 'recurrent');
  assert.equal(listCalledWith.t, tenantId);
  assert.equal(listCalledWith.s, storeId);
  assert.equal(listCalledWith.q.limit, 15);
  assert.equal(listCalledWith.q.search, 'Maria');
  assert.equal(listCalledWith.q.period, '30d');
  assert.equal(listCalledWith.q.frequency, 'recurrent');

  // Invalid limit -> 400
  await assert.rejects(
    () => controller.list(req, '0', '0'),
    { name: 'BadRequestException' },
  );

  // Invalid period -> 400
  await assert.rejects(
    () => controller.list(req, '20', '0', undefined, 'invalid_period'),
    { name: 'BadRequestException' },
  );
});


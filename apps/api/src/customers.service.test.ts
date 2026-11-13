import test from 'node:test';
import assert from 'node:assert/strict';
import { CustomersService } from './modules/customers/customers.service.js';

function createMockSupabase(options: {
  orders?: any[];
  customers?: any[];
  customerDetail?: any;
  ordersDetail?: any[];
}) {
  const allOrders = [...(options.orders || []), ...(options.ordersDetail || [])];
  const customers = options.customers || [];
  const customerDetail = options.customerDetail || null;

  return {
    getAdminClient: () => ({
      from: (table: string) => {
        if (table === 'orders') {
          const createQueryBuilder = () => {
            const filters: Record<string, any> = {};
            let gteFilter: { field: string; val: any } | null = null;
            let sortField: string | null = null;
            let sortAsc = false;
            let rangeSlice: [number, number] | null = null;
            let limitNum: number | null = null;

            const execute = () => {
              let matched = allOrders.filter(o => {
                const matchEq = Object.entries(filters).every(([k, v]) => o[k] === v);
                const matchGte = gteFilter ? o[gteFilter.field] >= gteFilter.val : true;
                return matchEq && matchGte;
              });

              if (sortField) {
                matched.sort((a, b) => {
                  const valA = a[sortField!];
                  const valB = b[sortField!];
                  if (valA < valB) return sortAsc ? -1 : 1;
                  if (valA > valB) return sortAsc ? 1 : -1;
                  return 0;
                });
              }

              if (rangeSlice) {
                matched = matched.slice(rangeSlice[0], rangeSlice[1] + 1);
              } else if (limitNum !== null) {
                matched = matched.slice(0, limitNum);
              }

              return { data: matched, error: null };
            };

            const builder: any = {
              eq: (field: string, val: string) => {
                filters[field] = val;
                return builder;
              },
              gte: (field: string, val: any) => {
                gteFilter = { field, val };
                return builder;
              },
              order: (field?: string, opts?: { ascending?: boolean }) => {
                if (field) {
                  sortField = field;
                  sortAsc = !!opts?.ascending;
                }
                return builder;
              },
              range: (from: number, to: number) => {
                rangeSlice = [from, to];
                return Promise.resolve(execute());
              },
              limit: (n: number) => {
                limitNum = n;
                return Promise.resolve(execute());
              },
              then: (resolve: any, reject: any) => {
                return Promise.resolve(execute()).then(resolve, reject);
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
            const builder: any = {
              eq: (field: string, val: string) => {
                filters[field] = val;
                return builder;
              },
              in: (field: string, ids: string[]) => {
                const matched = customers.filter(c => {
                  const matchFilter = Object.entries(filters).every(([k, v]) => c[k] === v);
                  const matchIn = ids.includes(c.id);
                  return matchFilter && matchIn;
                });
                return Promise.resolve({ data: matched, error: null });
              },
              maybeSingle: () => {
                const allCusts = customerDetail ? [customerDetail, ...customers] : customers;
                const found = allCusts.find(c =>
                  Object.entries(filters).every(([k, v]) => c[k] === v)
                );
                return Promise.resolve({ data: found || null, error: null });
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

test('CustomersService.getDetail: rejects access from a different store of the same tenant with 404 NotFoundException (store isolation)', async () => {
  const tenantId = 't-tenant-alpha';
  const store1 = 's-store-matriz';
  const store2 = 's-store-filial';
  const customerId = 'cust-isolated-1';

  const customerDetail = {
    id: customerId,
    tenant_id: tenantId,
    name: 'Cliente Confidencial',
    phone: '11987654321',
    created_at: '2026-11-01T10:00:00Z',
    updated_at: '2026-11-01T10:00:00Z',
  };

  // Pedido existe apenas na loja 1 (Matriz)
  const ordersDetail = [
    {
      id: 'ord-matriz-1',
      order_number: 101,
      tenant_id: tenantId,
      store_id: store1,
      customer_id: customerId,
      operational_status: 'delivered',
      fulfillment_type: 'delivery',
      total_cents: 6500,
      created_at: '2026-11-05T12:00:00Z',
      order_items: [{ id: 'item-1' }],
    },
  ];

  const service = new CustomersService(
    createMockSupabase({ customerDetail, ordersDetail }),
  );

  // Acesso pela loja 1 (Matriz) que tem pedidos deve funcionar
  const detail = await service.getDetail(tenantId, store1, customerId);
  assert.equal(detail.customer.name, 'Cliente Confidencial');
  assert.equal(detail.customer.totalOrders, 1);
  assert.equal(detail.orders.length, 1);

  // Acesso pela loja 2 (Filial) do mesmo tenant sem pedidos DEVE ser rejeitado com 404
  await assert.rejects(
    () => service.getDetail(tenantId, store2, customerId),
    (err: any) => {
      assert.equal(err.name, 'NotFoundException');
      assert.match(err.message, /Cliente não encontrado nesta unidade/i);
      return true;
    },
  );
});

test('CustomersService.listAdmin: handles volume exceeding 1,000 orders without truncating metrics', async () => {
  const tenantId = 't-large-tenant';
  const storeId = 's-large-store';

  // Gerar 1.250 pedidos simulados para testar além do limite de 1.000 da Data API
  // 800 para cust-1 e 450 para cust-2
  const largeOrders = [];
  const baseTime = new Date('2026-11-12T12:00:00Z').getTime();

  for (let i = 0; i < 800; i++) {
    largeOrders.push({
      id: `ord-c1-${i}`,
      tenant_id: tenantId,
      store_id: storeId,
      customer_id: 'cust-bulk-1',
      operational_status: 'delivered',
      total_cents: 2000,
      created_at: new Date(baseTime - i * 60000).toISOString(),
      fulfillment_type: 'delivery',
    });
  }

  for (let i = 0; i < 450; i++) {
    largeOrders.push({
      id: `ord-c2-${i}`,
      tenant_id: tenantId,
      store_id: storeId,
      customer_id: 'cust-bulk-2',
      operational_status: 'delivered',
      total_cents: 3000,
      created_at: new Date(baseTime - (800 + i) * 60000).toISOString(),
      fulfillment_type: 'pickup',
    });
  }

  const mockCustomers = [
    { id: 'cust-bulk-1', tenant_id: tenantId, name: 'Cliente Volume 1', phone: '11900000001' },
    { id: 'cust-bulk-2', tenant_id: tenantId, name: 'Cliente Volume 2', phone: '11900000002' },
  ];

  const service = new CustomersService(
    createMockSupabase({ orders: largeOrders, customers: mockCustomers }),
  );

  const res = await service.listAdmin(tenantId, storeId, {
    limit: 20,
    offset: 0,
    period: 'all',
    frequency: 'all',
  });

  // Ambas as métricas e agregação devem conter exatamente a totalidade dos 1.250 pedidos
  assert.equal(res.total, 2);
  assert.equal(res.metrics.totalCustomers, 2);
  assert.equal(res.metrics.recurrentCustomers, 2);
  assert.equal(res.metrics.totalOrders, 1250);
  // (800 * 2000) + (450 * 3000) = 1.600.000 + 1.350.000 = 2.950.000 centavos
  assert.equal(res.metrics.totalSpentCents, 2950000);
  assert.equal(res.metrics.avgTicketCents, Math.round(2950000 / 1250));

  const c1 = res.data.find(c => c.id === 'cust-bulk-1');
  assert.ok(c1);
  assert.equal(c1.totalOrders, 800);
  assert.equal(c1.totalSpentCents, 1600000);

  const c2 = res.data.find(c => c.id === 'cust-bulk-2');
  assert.ok(c2);
  assert.equal(c2.totalOrders, 450);
  assert.equal(c2.totalSpentCents, 1350000);
});

test('CustomersService.getDetail: computes customer metrics from full history (exceeding 50 orders) while capping returned list to 50', async () => {
  const tenantId = 't-metrics-tenant';
  const storeId = 's-metrics-store';
  const customerId = 'c-metrics-cust';

  const customerDetail = {
    id: customerId,
    tenant_id: tenantId,
    name: 'Cliente Histórico Longo',
    phone: '11988889999',
    created_at: '2026-10-01T10:00:00Z',
    updated_at: '2026-10-01T10:00:00Z',
  };

  // Gerar 65 pedidos no total:
  // - 55 pedidos entregues (válidos): cada um de R$ 50,00 (5000 centavos)
  // - 10 pedidos cancelados: cada um de R$ 30,00 (3000 centavos, NÃO devem somar no spend)
  const orders: any[] = [];
  const baseTime = new Date('2026-11-12T12:00:00Z').getTime();

  for (let i = 0; i < 65; i++) {
    const isCanceled: boolean = i % 6 === 0 && orders.filter(o => o.operational_status === 'canceled').length < 10;
    const createdAt = new Date(baseTime - i * 3600000).toISOString(); // a cada 1 hora no passado
    orders.push({
      id: `ord-hist-${i}`,
      order_number: 1000 + i,
      tenant_id: tenantId,
      store_id: storeId,
      customer_id: customerId,
      operational_status: isCanceled ? 'canceled' : 'delivered',
      fulfillment_type: 'delivery',
      total_cents: isCanceled ? 3000 : 5000,
      created_at: createdAt,
      delivery_zone_name: 'Centro',
      order_items: [{ id: `item-${i}` }],
    });
  }

  const canceledCount = orders.filter(o => o.operational_status === 'canceled').length;
  const validCount = orders.length - canceledCount;
  const expectedTotalSpent = validCount * 5000;
  const expectedAvgTicket = Math.round(expectedTotalSpent / validCount);

  const service = new CustomersService(
    createMockSupabase({ customerDetail, ordersDetail: orders }),
  );

  const detail = await service.getDetail(tenantId, storeId, customerId);

  // 1. A lista de pedidos para a interface DEVE ser limitada aos 50 mais recentes
  assert.equal(detail.orders.length, 50);

  // 2. As métricas do cliente DEVEM considerar o histórico COMPLETO (65 pedidos)
  assert.equal(detail.customer.totalOrders, 65);
  assert.equal(detail.customer.validOrders, validCount);
  assert.equal(detail.customer.canceledOrders, canceledCount);
  assert.equal(detail.customer.totalSpentCents, expectedTotalSpent);
  assert.equal(detail.customer.avgTicketCents, expectedAvgTicket);

  // 3. Primeira e última compra refletem os limites reais do histórico completo
  const sortedByDate = [...orders].sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
  assert.equal(detail.customer.firstOrderAt, sortedByDate[0].created_at);
  assert.equal(detail.customer.lastOrderAt, sortedByDate[sortedByDate.length - 1].created_at);
});


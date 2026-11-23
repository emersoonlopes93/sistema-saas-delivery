import assert from 'node:assert/strict';
import { test } from 'node:test';
import 'reflect-metadata';
import { PlatformAssistanceReadController } from './modules/platform-admin/platform-assistance-read.controller.js';

const T = '11111111-1111-4111-8111-111111111111';
const S = '22222222-2222-4222-8222-222222222222';
const P = '33333333-3333-4333-8333-333333333333';
const ctx = {
  scope: 'read_only', storeId: S, tenantId: T,
  sessionId: '44444444-4444-4444-8444-444444444444',
};

function setup(context = ctx) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const fake = (method: string, result: unknown) => (...args: unknown[]) => {
    calls.push({ method, args });
    return result;
  };
  const assistance: any = {
    verifyGatewaySecret: fake('verifyGatewaySecret', undefined),
    contextFromGateway: fake('contextFromGateway', context),
  };
  const catalog: any = {
    searchProducts: fake('searchProducts', { items: [{ id: P, name: 'Açaí' }], total: 1 }),
    get: fake('get', { id: P, name: 'Açaí' }),
    list: fake('list', { items: [], total: 0 }),
  };
  const orders: any = {
    listAdmin: fake('listAdmin', { items: [{
      id: P, order_number: 14, operational_status: 'pending',
      customer_name: 'Dados particulares', customer_phone: '999999999',
      delivery_address: { street: 'Rua do cliente' }, extra: { email: 'x@x.com' },
    }], total: 1 }),
    dashboardMetrics: fake('dashboardMetrics', { totalOrders: 4 }),
  };
  const entitlements: any = { getEntitlements: fake('getEntitlements', { activeModules: ['catalog', 'orders'], accessLevel: 'full', limits: { secret: 1 } }) };
  const operating: any = { getStatus: fake('getStatus', { status: 'open' }) };
  const supabase: any = { getAdminClient: () => ({ from: () => { throw Error('unexpected database call'); } }) };
  const controller = new PlatformAssistanceReadController(assistance, catalog, orders, entitlements, operating, supabase);
  const request: any = {
    headers: {
      'x-assistance-gateway-secret': 'server-only-test',
      authorization: 'Bearer opaque-assisted-token',
      'x-tenant-id': 'bad-tenant', 'x-store-id': 'bad-store',
    },
  };
  return { controller, calls, request };
}

test('MVP-15B.2: allows actual catalog service reads only using RPC-validated tenant and store', async () => {
  const { controller, calls, request } = setup();
  const result: any = await controller.read(request, '/catalog/products?limit=20&offset=0');
  assert.equal(result.total, 1);
  const call = calls.find(c => c.method === 'searchProducts')!;
  assert.equal(call.args[0], T);
  assert.equal(call.args[1], S);
  assert.deepEqual(call.args[2], { limit: 20, offset: 0, search: '' });
  assert.ok(calls.some(c => c.method === 'contextFromGateway'));
});

test('MVP-15B.2: assisted order data is PII-redacted, but order status remains visible', async () => {
  const { controller, request } = setup();
  const result: any = await controller.read(request, '/orders?limit=20&offset=0');
  assert.equal(result.items[0].order_number, 14);
  assert.equal(result.items[0].customer_name, 'Cliente protegido');
  assert.equal(result.items[0].customer_phone, null);
  assert.equal(result.items[0].delivery_address, null);
  assert.equal(result.items[0].extra, undefined);
});

test('MVP-15B.2: rejects unlisted API endpoints, raw URLs, duplicate parameters and mutation aliases', async () => {
  const { controller, request } = setup();
  for (const path of [
    '/payments', '/finance', '/catalog/image-cleanup',
    '/orders/anything/cancel', '/platform/tenants',
    '//external.invalid/catalog/products',
    '/catalog/categories?limit=5&limit=10',
    '/catalog/categories?unexpected=true',
    '/catalog/products?period=today',
  ]) {
    await assert.rejects(controller.read(request, path), undefined, path);
  }
});

test('MVP-15B.2: no store scope means no delegated data access', async () => {
  const { controller, request } = setup({ ...ctx, storeId: '' });
  await assert.rejects(controller.read(request, '/catalog/products'), /Escopo de loja/);
});

test('MVP-15B.2: no arbitrary tenant or store from client headers', async () => {
  const { controller, calls, request } = setup();
  await controller.read(request, '/orders/dashboard?period=7d');
  const call = calls.find(x => x.method === 'dashboardMetrics')!;
  assert.deepEqual(call.args, [T, S, '7d']);
});

test('MVP-15B.2: read mode does not return subscription secrets', async () => {
  const { controller, request } = setup();
  const result: any = await controller.read(request, '/entitlements');
  assert.deepEqual(result, { activeModules: ['catalog', 'orders'], accessLevel: 'full' });
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import 'reflect-metadata';
import { PlatformSupportService } from './modules/platform-admin/platform-support.service.js';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const STORE_ID = '22222222-2222-4222-8222-222222222222';
const owner: any = {
  platformUserId: 'platform-owner-1',
  userId: 'auth-owner-1',
  role: 'platform_owner',
  aal: 'aal2',
};
const reason = 'Inspecionar o cardápio para diagnosticar problema relatado.';

function fixture(options: {
  rows?: any[];
  auditRecorded?: boolean;
  rowsError?: boolean;
  validStore?: boolean;
  tenantFound?: boolean;
} = {}) {
  const calls: Array<{ table: string; name: string; args: any[] }> = [];
  const audits: any[] = [];
  const db: any = {
    from(table: string) {
      const chain: any = {
        select(...args: any[]) { calls.push({ table, name: 'select', args }); return chain; },
        eq(...args: any[]) { calls.push({ table, name: 'eq', args }); return chain; },
        or(...args: any[]) { calls.push({ table, name: 'or', args }); return chain; },
        ilike(...args: any[]) { calls.push({ table, name: 'ilike', args }); return chain; },
        order(...args: any[]) { calls.push({ table, name: 'order', args }); return chain; },
        async maybeSingle() {
          calls.push({ table, name: 'maybeSingle', args: [] });
          return {
            data: table === 'tenants'
              ? options.tenantFound === false ? null : { id: TENANT_ID }
              : options.validStore === false ? null : { id: STORE_ID },
            error: null,
          };
        },
        async range(...args: any[]) {
          calls.push({ table, name: 'range', args });
          return {
            data: options.rows ?? [],
            error: options.rowsError ? { message: 'database unavailable' } : null,
          };
        },
      };
      return chain;
    },
  };
  const service = new PlatformSupportService(
    { getAdminClient: () => db } as any,
    { record: async (entry: any) => {
      audits.push(entry);
      return { recorded: options.auditRecorded !== false, correlationId: 'trace-1' };
    } } as any,
  );
  return { service, calls, audits };
}

test('MVP-15B owner workspace: owner AAL2 can view tenant products only with audited reason', async () => {
  const product = { id: 'product-1', name: 'Açaí 440ml', status: 'active' };
  const { service, calls, audits } = fixture({ rows: [product] });
  const result = await service.inspectOwnerWorkspace(
    owner, TENANT_ID, { view: 'products', reason }, 'trace-1',
  );

  assert.equal(result.scope, 'read_only');
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].name, product.name);
  assert.equal(result.hasMore, false);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].actorPlatformUserId, owner.platformUserId);
  assert.equal(audits[0].tenantId, TENANT_ID);
  assert.equal(audits[0].reason, reason);
  assert.equal(audits[0].action, 'PLATFORM_OWNER_WORKSPACE_READ_INSPECTED');

  const selected = calls.find((call) => call.table === 'catalog_products' && call.name === 'select');
  assert.ok(selected);
  assert.equal(selected.args[0], 'id,name,category_id,status,position,updated_at');
  assert.ok(calls.some((call) => call.table === 'catalog_products' && call.name === 'eq'
    && call.args[0] === 'tenant_id' && call.args[1] === TENANT_ID));
  assert.ok(calls.some((call) => call.table === 'catalog_products' && call.name === 'range'
    && call.args[0] === 0 && call.args[1] === 20));
});

test('MVP-15B owner workspace: never allows support role or unverified MFA access', async () => {
  const { service, calls, audits } = fixture();
  for (const actor of [
    { ...owner, role: 'support' },
    { ...owner, aal: 'aal1' },
  ]) {
    await assert.rejects(
      () => service.inspectOwnerWorkspace(actor, TENANT_ID, { view: 'products', reason }),
      (error: any) => error.status === 403,
    );
  }
  assert.equal(calls.length, 0);
  assert.equal(audits.length, 0);
});

test('MVP-15B owner workspace: rejects malformed input and cross-tenant store before listing', async () => {
  const { service } = fixture();
  for (const invalid of [
    { view: 'products', reason: 'short' },
    { view: 'accounts', reason },
    { view: 'products', reason, limit: 100 },
    { view: 'products', reason, offset: -1 },
    { view: 'products', reason, arbitraryColumn: 'password_hash' },
  ]) {
    await assert.rejects(
      () => service.inspectOwnerWorkspace(owner, TENANT_ID, invalid),
      (error: any) => error.status === 400,
    );
  }
  const { service: crossStore, calls } = fixture({ validStore: false });
  await assert.rejects(
    () => crossStore.inspectOwnerWorkspace(owner, TENANT_ID,
      { view: 'orders', reason, storeId: STORE_ID }),
    (error: any) => error.status === 400,
  );
  assert.equal(calls.some((call) => call.table === 'orders'), false);
});

test('MVP-15B owner workspace: coupons are scoped to chosen store and global coupons', async () => {
  const { service, calls } = fixture();
  await service.inspectOwnerWorkspace(owner, TENANT_ID, {
    view: 'coupons', reason, storeId: STORE_ID, search: 'Promo',
  });
  assert.ok(calls.some((call) => call.table === 'stores' && call.name === 'eq'
    && call.args[0] === 'tenant_id' && call.args[1] === TENANT_ID));
  assert.ok(calls.some((call) => call.table === 'coupons' && call.name === 'eq'
    && call.args[0] === 'tenant_id' && call.args[1] === TENANT_ID));
  assert.ok(calls.some((call) => call.table === 'coupons' && call.name === 'or'
    && call.args[0] === 'store_id.eq.' + STORE_ID + ',store_id.is.null'));
  assert.ok(calls.some((call) => call.table === 'coupons' && call.name === 'ilike'
    && call.args[0] === 'name' && call.args[1] === '%Promo%'));
});

test('MVP-15B owner workspace: orders never select personal data and paginate safely', async () => {
  const { service, calls } = fixture({
    rows: Array.from({ length: 3 }, (_, index) => ({
      id: String(index), order_number: index + 1,
    })),
  });
  const result = await service.inspectOwnerWorkspace(owner, TENANT_ID, {
    view: 'orders', reason, storeId: STORE_ID, offset: 4, limit: 2,
    search: 'ignored',
  });
  assert.equal(result.items.length, 2);
  assert.equal(result.hasMore, true);
  const selected = calls.find((call) => call.table === 'orders' && call.name === 'select');
  assert.ok(selected);
  assert.equal(selected.args[0],
    'id,store_id,order_number,source,operational_status,payment_status,created_at');
  assert.ok(calls.some((call) => call.table === 'orders' && call.name === 'eq'
    && call.args[0] === 'store_id' && call.args[1] === STORE_ID));
  assert.ok(calls.some((call) => call.table === 'orders' && call.name === 'range'
    && call.args[0] === 4 && call.args[1] === 6));
  assert.equal(calls.some((call) => call.table === 'orders' && call.name === 'ilike'), false);
});

test('MVP-15B owner workspace: failures and missing audit deny access', async () => {
  const cases = [
    fixture({ auditRecorded: false }),
    fixture({ rowsError: true }),
    fixture({ tenantFound: false }),
  ];
  for (const { service } of cases) {
    await assert.rejects(
      () => service.inspectOwnerWorkspace(owner, TENANT_ID, { view: 'categories', reason }),
      (error: any) => error.status === 500 || error.status === 404,
    );
  }
  assert.equal(cases[0].audits.length, 1);
  assert.equal(cases[1].audits.length, 0);
  assert.equal(cases[2].audits.length, 0);
});

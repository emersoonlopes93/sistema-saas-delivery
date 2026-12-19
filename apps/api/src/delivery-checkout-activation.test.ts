import assert from 'node:assert/strict';
import test from 'node:test';
import { OrdersService } from './modules/orders/orders.service.js';
import { DeliveryAreasService } from './modules/delivery-areas/delivery-areas.service.js';

const scope = { tenantId: 'tenant-a', storeId: 'store-a', actorId: 'owner' };
const own = { tenant_id: scope.tenantId, store_id: scope.storeId };
const other = { tenant_id: 'tenant-b', store_id: 'store-b' };
function fixture(mode: string | null, areas: Record<string, unknown>[], zones: Record<string, unknown>[] = []) {
  const rows: Record<string, Record<string, unknown>[]> = {
    store_order_settings: [{ ...own, delivery_enabled: true, pickup_enabled: true }],
    delivery_area_modes: mode ? [{ ...own, mode }] : [],
    delivery_areas: areas,
    delivery_zones: zones,
  };
  let writes = 0;
  const db = {
    from(table: string) {
      let filtered = rows[table] ?? [];
      let bounded = Infinity;
      const query = {
        select: () => query,
        upsert: (row: Record<string,unknown>) => { writes++; rows[table] = [row]; filtered = [row]; return query; },
        single: async () => ({data:filtered[0]??null,error:null}),
        eq: (key: string, val: unknown) => { filtered = filtered.filter(row => row[key] === val); return query; },
        order: () => query,
        limit: (n: number) => { bounded = n; return query; },
        maybeSingle: async () => ({ data: filtered[0] ?? null, error: null }),
        then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: filtered.slice(0, bounded), error: null }).then(resolve),
      };
      return query;
    },
    rpc: async () => ({ data: { status: 'open' }, error: null }),
  };
  const supabase = { getAdminClient: () => db } as any;
  const orders = new OrdersService(supabase, {} as any, { resolve: async () => ({ tenant: { id: scope.tenantId }, store: { id: scope.storeId } }) } as any);
  return { checkout: () => orders.checkoutConfig('tenant-a', 'store-a'), admin: new DeliveryAreasService(supabase), writes: () => writes };
}

test('active distance bands need explicit SHADOW activation; public and admin agree', async () => {
  const bands = [{ ...own, id: 'near', active: true, effect: 'allow', kind: 'distance_band' }, { ...own, id: 'far', active: true, effect: 'allow', kind: 'distance_band' }];
  const legacy = fixture(null, bands);
  assert.equal((await legacy.checkout()).deliveryCheckoutMode, 'unavailable');
  assert.equal((await legacy.checkout()).deliveryUnavailableReason, 'geographic_not_enabled');
  assert.deepEqual(await legacy.admin.getMode(scope), { mode: 'LEGACY', hasActiveLegacyZones: false, hasActiveDeliveryAreas: true, method:null, deliveryEnabled:true });
  const shadow = fixture('SHADOW', bands);
  assert.equal((await shadow.checkout()).deliveryCheckoutMode, 'geographic');
  assert.deepEqual(await shadow.admin.getMode(scope), { mode: 'SHADOW', hasActiveLegacyZones: false, hasActiveDeliveryAreas: true, method:'distance_map', deliveryEnabled:true });
});

test('inactive, exclusion-only and foreign areas never enable a checkout', async () => {
  const f = fixture('SHADOW', [
    { ...own, id: 'off', active: false, effect: 'allow' },
    { ...own, id: 'exclude', active: true, effect: 'exclude' },
    { ...other, id: 'foreign', active: true, effect: 'allow' },
  ]);
  assert.equal((await f.checkout()).deliveryCheckoutMode, 'unavailable');
  assert.equal((await f.checkout()).deliveryUnavailableReason, 'no_delivery_regions');
  assert.equal((await f.admin.getMode(scope)).hasActiveDeliveryAreas, false);
});

test('SHADOW keeps nominal zones authoritative and does not change legacy zone prices', async () => {
  const zone = { ...own, id: 'zone-a', name: 'Local', active: true, fee_cents: 725 };
  const f = fixture('SHADOW', [{ ...own, active: true, effect: 'allow' }], [zone]);
  const config = await f.checkout();
  assert.equal(config.deliveryCheckoutMode, 'zone');
  assert.equal(config.zones[0]?.fee_cents, 725);
  assert.equal((await f.admin.getMode(scope)).hasActiveLegacyZones, true);
});

test('new store can explicitly choose distance without knowing technical modes', async () => {
  const f = fixture(null, [{ ...own, active:true, effect:'allow' }]);
  const result = await f.admin.activateCheckoutMethod(scope,'distance_map');
  assert.equal(result.method,'distance_map');
  assert.equal((await f.checkout()).deliveryCheckoutMode,'geographic');
  assert.equal(f.writes(),1);
});
test('activation blocks missing areas and mixed active regions without changing prices or mode', async () => {
  const noArea = fixture(null,[]);
  await assert.rejects(noArea.admin.activateCheckoutMethod(scope,'distance_map'));
  assert.equal(noArea.writes(),0);
  const mixed = fixture('LEGACY',[{...own,active:true,effect:'allow'}],[{...own,active:true,fee_cents:900}]);
  await assert.rejects(mixed.admin.activateCheckoutMethod(scope,'distance_map'));
  assert.equal(mixed.writes(),0);
  assert.equal((await mixed.checkout()).zones[0]?.fee_cents,900);
  assert.equal((await mixed.admin.activateCheckoutMethod(scope,'neighborhood')).method,'neighborhood');
});

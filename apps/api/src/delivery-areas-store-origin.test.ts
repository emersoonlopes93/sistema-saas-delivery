import test from 'node:test';
import assert from 'node:assert/strict';
import { DeliveryAreasService } from './modules/delivery-areas/delivery-areas.service.js';
import { GeoapifyGeocodingProvider, type GeocodingProvider } from './modules/orders/geocoding.provider.js';

function mockSupabaseForStore(storeById: Record<string, { name: string; address: unknown; settings: unknown } | null>) {
  return {
    getAdminClient: () => ({
      from: (table: string) => {
        assert.equal(table, 'stores');
        const filters: Record<string, unknown> = {};
        const builder: any = {
          select: () => builder,
          eq: (col: string, val: unknown) => {
            filters[col] = val;
            return builder;
          },
          maybeSingle: async () => {
            const key = `${filters.tenant_id}:${filters.id}`;
            return { data: storeById[key] ?? null, error: null };
          },
        };
        return builder;
      },
    }),
  } as any;
}

const scopeA = { tenantId: 't-1', storeId: 's-1', actorId: 'u-1' };
const scopeB = { tenantId: 't-2', storeId: 's-2', actorId: 'u-2' };

test('getStoreOrigin returns direct coordinates from store address without calling geocoder', async () => {
  let called = 0;
  const geocoder: GeocodingProvider = {
    isAvailable: () => true,
    resolveAddress: async () => {
      called++;
      return { status: 'not_found' };
    },
  };
  const svc = new DeliveryAreasService(
    mockSupabaseForStore({
      't-1:s-1': {
        name: 'Pizzaria Central',
        address: { street: 'Av. Paulista', number: '1000', city: 'São Paulo', state: 'SP', latitude: -23.5614, longitude: -46.6559 },
        settings: null,
      },
    }),
    geocoder,
  );

  const res = await svc.getStoreOrigin(scopeA);
  assert.equal(res.status, 'resolved');
  assert.equal(res.source, 'store_address');
  assert.deepEqual(res.coordinates, { latitude: -23.5614, longitude: -46.6559 });
  assert.equal(res.addressLabel, 'Av. Paulista, 1000 · São Paulo - SP');
  assert.equal(called, 0);
});

test('getStoreOrigin falls back to progressive approximate geocoding when exact rooftop fails and invalidates cache when address changes', async () => {
  const storeMap: Record<string, { name: string; address: unknown; settings: unknown }> = {
    't-1:s-1': {
      name: 'Loja Teste',
      address: { street: 'Rua das Flores', number: 's/n', city: 'Curitiba', state: 'PR', zipCode: '80010-000' },
      settings: null,
    },
    't-2:s-2': {
      name: 'Outra Loja',
      address: null,
      settings: null,
    },
  };

  let approxCalls = 0;
  const geocoder: GeocodingProvider = {
    isAvailable: () => true,
    resolveAddress: async () => ({ status: 'insufficient_precision', reason: 'approximate_location' }),
    resolveApproximateLocation: async (addr) => {
      approxCalls++;
      if (addr.city === 'Niterói') {
        return {
          status: 'resolved',
          coordinates: { latitude: -22.8832, longitude: -43.1034 },
          provider: 'geoapify',
          precision: 'geometric_center',
        };
      }
      return {
        status: 'resolved',
        coordinates: { latitude: -25.4284, longitude: -49.2733 },
        provider: 'geoapify',
        precision: 'geometric_center',
      };
    },
  };

  const svc = new DeliveryAreasService(mockSupabaseForStore(storeMap), geocoder);
  const first = await svc.getStoreOrigin(scopeA);
  assert.equal(first.status, 'resolved');
  assert.equal(first.source, 'geocoding');
  assert.deepEqual(first.coordinates, { latitude: -25.4284, longitude: -49.2733 });
  assert.equal(approxCalls, 1);

  // Cached hit on identical address
  const second = await svc.getStoreOrigin(scopeA);
  assert.deepEqual(second.coordinates, { latitude: -25.4284, longitude: -49.2733 });
  assert.equal(approxCalls, 1);

  // Address change invalidates cache automatically
  storeMap['t-1:s-1'] = {
    name: 'Loja Teste',
    address: { street: 'Av. Amaral Peixoto', city: 'Niterói', state: 'RJ' },
    settings: null,
  };
  const third = await svc.getStoreOrigin(scopeA);
  assert.deepEqual(third.coordinates, { latitude: -22.8832, longitude: -43.1034 });
  assert.equal(approxCalls, 2);

  // Missing address on isolated tenant/store returns missing_address
  const other = await svc.getStoreOrigin(scopeB);
  assert.equal(other.status, 'missing_address');
  assert.equal(other.coordinates, null);
});

test('GeoapifyGeocodingProvider.resolveApproximateLocation falls back from street query to city/state query', async () => {
  const urls: string[] = [];
  const provider = new GeoapifyGeocodingProvider({
    apiKey: 'test-key',
    fetchImpl: (async (input: any) => {
      const u = String(input);
      urls.push(u);
      if (u.includes('street=')) {
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          results: [
            {
              lat: -22.9194,
              lon: -42.8186,
              city: 'Maricá',
              state_code: 'RJ',
              country_code: 'br',
              result_type: 'city',
              rank: { confidence: 0.9 },
            },
          ],
        }),
        { status: 200 },
      );
    }) as typeof fetch,
  });

  const res = await provider.resolveApproximateLocation(
    { street: 'Rua Sem Cadastro', city: 'Maricá', state: 'RJ' },
    { tenantId: 't-1', storeId: 's-1' },
  );
  assert.equal(res.status, 'resolved');
  if (res.status === 'resolved') {
    assert.deepEqual(res.coordinates, { latitude: -22.9194, longitude: -42.8186 });
    assert.equal(res.precision, 'geometric_center');
  }
  assert.equal(urls.length, 2);
});

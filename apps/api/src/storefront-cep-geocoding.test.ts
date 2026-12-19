import test from 'node:test';
import assert from 'node:assert/strict';
import { GeoapifyGeocodingProvider } from './modules/orders/geocoding.provider.js';
import { OrdersService } from './modules/orders/orders.service.js';

test('resolveAddress disambiguates competing candidates using customer CEP, state, and neighborhood', async () => {
  const provider = new GeoapifyGeocodingProvider({
    apiKey: 'test-key',
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          results: [
            {
              lat: -23.5614,
              lon: -46.6559,
              street: 'Avenida Paulista',
              housenumber: '1000',
              suburb: 'Bela Vista',
              city: 'São Paulo',
              state_code: 'SP',
              postcode: '01310-100',
              country_code: 'br',
              result_type: 'building',
              match_type: 'full_match',
              rank: { confidence: 0.92, confidence_building_level: 0.92 },
            },
            {
              lat: -23.5535,
              lon: -46.6625,
              street: 'Avenida Paulista',
              housenumber: '1000',
              suburb: 'Consolação',
              city: 'São Paulo',
              state_code: 'SP',
              postcode: '01311-900',
              country_code: 'br',
              result_type: 'building',
              match_type: 'full_match',
              rank: { confidence: 0.9, confidence_building_level: 0.9 },
            },
          ],
        }),
        { status: 200 },
      )) as typeof fetch,
  });

  const res = await provider.resolveAddress(
    {
      zipCode: '01310-100',
      street: 'Avenida Paulista',
      number: '1000',
      neighborhood: 'Bela Vista',
      city: 'São Paulo',
      state: 'SP',
    },
    { tenantId: 't-1', storeId: 's-1' },
  );

  assert.equal(res.status, 'resolved');
  if (res.status === 'resolved') {
    assert.deepEqual(res.coordinates, { latitude: -23.5614, longitude: -46.6559 });
    assert.equal(res.normalizedAddress?.zipCode, '01310100');
  }
});

test('resolveAddress still returns ambiguous_results when two buildings match the same CEP, state, and neighborhood > 150m apart', async () => {
  const provider = new GeoapifyGeocodingProvider({
    apiKey: 'test-key',
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          results: [
            {
              lat: -23.5614,
              lon: -46.6559,
              street: 'Rua Ambigua',
              housenumber: '100',
              suburb: 'Centro',
              city: 'São Paulo',
              state_code: 'SP',
              postcode: '01001-000',
              country_code: 'br',
              result_type: 'building',
              match_type: 'full_match',
              rank: { confidence: 0.9, confidence_building_level: 0.9 },
            },
            {
              lat: -23.565,
              lon: -46.659,
              street: 'Rua Ambigua',
              housenumber: '100',
              suburb: 'Centro',
              city: 'São Paulo',
              state_code: 'SP',
              postcode: '01001-000',
              country_code: 'br',
              result_type: 'building',
              match_type: 'full_match',
              rank: { confidence: 0.88, confidence_building_level: 0.88 },
            },
          ],
        }),
        { status: 200 },
      )) as typeof fetch,
  });

  const res = await provider.resolveAddress(
    {
      zipCode: '01001-000',
      street: 'Rua Ambigua',
      number: '100',
      neighborhood: 'Centro',
      city: 'São Paulo',
      state: 'SP',
    },
    { tenantId: 't-1', storeId: 's-1' },
  );

  assert.equal(res.status, 'insufficient_precision');
  assert.equal(res.reason, 'ambiguous_results');
});

test('lookupPublicCep resolves via ViaCEP, caches result, and falls back to BrasilAPI on ViaCEP failure', async () => {
  const svc = new OrdersService(
    { getAdminClient: () => ({}) } as any,
    {} as any,
    { resolve: async () => ({ tenant: { id: 't-1' }, store: { id: 's-1' } }) } as any,
  );

  let viaCalls = 0;
  const first = await svc.lookupPublicCep('tenant', 'store', '01310-100', (async () => {
    viaCalls++;
    return new Response(
      JSON.stringify({
        cep: '01310-100',
        logradouro: 'Avenida Paulista',
        bairro: 'Bela Vista',
        localidade: 'São Paulo',
        uf: 'SP',
      }),
      { status: 200 },
    );
  }) as typeof fetch);

  assert.equal(first.status, 'found');
  if (first.status === 'found') {
    assert.equal(first.street, 'Avenida Paulista');
    assert.equal(first.neighborhood, 'Bela Vista');
    assert.equal(first.city, 'São Paulo');
    assert.equal(first.state, 'SP');
  }

  // Cached hit
  const second = await svc.lookupPublicCep('tenant', 'store', '01310100', (async () => {
    viaCalls++;
    throw new Error('Should not be called');
  }) as typeof fetch);
  assert.equal(second.status, 'found');
  assert.equal(viaCalls, 1);

  // Fallback to BrasilAPI when ViaCEP returns 500
  const fallback = await svc.lookupPublicCep('tenant', 'store', '20040-002', (async (url: any) => {
    if (String(url).includes('viacep')) {
      return new Response('', { status: 500 });
    }
    return new Response(
      JSON.stringify({
        cep: '20040002',
        street: 'Avenida Rio Branco',
        neighborhood: 'Centro',
        city: 'Rio de Janeiro',
        state: 'RJ',
      }),
      { status: 200 },
    );
  }) as typeof fetch);
  assert.equal(fallback.status, 'found');
  if (fallback.status === 'found') {
    assert.equal(fallback.street, 'Avenida Rio Branco');
    assert.equal(fallback.state, 'RJ');
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesBuildingAddress, rankAddressSuggestions } from './modules/orders/address-relevance.js';
import { resolveDeliveryCheckoutMode, deliveryUnavailableReason } from './modules/orders/delivery-checkout-mode.js';

const address = { street: 'Rua Antônio Humberto', number: '779', city: 'Mongaguá', state: 'SP' };
const valid = { ...address, neighborhood: 'Centro', zipCode: '11730000', confidence: .9, isConfirmableBuildingLevel: true };

test('reject same-number results from unrelated streets, cities and states', () => {
  assert.equal(matchesBuildingAddress(valid, address), true);
  for (const candidate of [
    { ...valid, street: 'Rua das Flores' },
    { ...valid, street: 'Avenida Antônio Humberto' },
    { ...valid, city: 'Praia Grande' },
    { ...valid, state: 'RJ' },
    { ...valid, number: '778' },
    { ...valid, isConfirmableBuildingLevel: false },
  ]) assert.equal(matchesBuildingAddress(candidate, address), false);
});

test('address matching understands accents, street abbreviations and retains user postal code independently', () => {
  assert.equal(matchesBuildingAddress({ ...valid, street: 'R. Antonio Humberto', city: 'Mongagua', zipCode: '11730001' }, address), true);
});

test('autocomplete relevance rejects unrelated streets, respects city and prioritizes local matches', () => {
  const foreign = { ...valid, city: 'Outra Cidade', confidence: .99 };
  const unrelated = { ...valid, street: 'Rua Silva', confidence: 1 };
  const approximate = { ...valid, number: null, isConfirmableBuildingLevel: false };
  assert.deepEqual(rankAddressSuggestions([foreign, unrelated, approximate, valid], { text: 'Rua Antonio Humberto 779' }, { city: 'Mongaguá', state: 'SP' }), [valid, approximate, foreign]);
  assert.deepEqual(rankAddressSuggestions([foreign, valid], { text: 'Rua Antônio Humberto', city: 'Mongaguá' }), [valid]);
  assert.deepEqual(rankAddressSuggestions([unrelated], { text: 'Rua Antônio Humberto' }), []);
  assert.deepEqual(rankAddressSuggestions([valid], { text: '11730-000' }), [valid]);
});

test('legacy without zones cannot enter geographic checkout; SHADOW preserves legacy fees', () => {
  assert.equal(resolveDeliveryCheckoutMode(null, 0, true), 'unavailable');
  assert.equal(resolveDeliveryCheckoutMode('LEGACY', 0, true), 'unavailable');
  assert.equal(resolveDeliveryCheckoutMode('LEGACY', 1, true), 'zone');
  assert.equal(resolveDeliveryCheckoutMode('SHADOW', 1, true), 'zone');
  assert.equal(resolveDeliveryCheckoutMode('SHADOW', 0, true), 'geographic');
  assert.equal(resolveDeliveryCheckoutMode('GEOGRAPHIC', 1, true), 'geographic');
  assert.equal(resolveDeliveryCheckoutMode('INVALID', 1, true), 'unavailable');
  assert.equal(resolveDeliveryCheckoutMode('SHADOW', 0, false), 'unavailable');
  assert.equal(resolveDeliveryCheckoutMode('GEOGRAPHIC', 0, false), 'unavailable');
  assert.equal(resolveDeliveryCheckoutMode('SHADOW', 1, false), 'zone');
  assert.equal(deliveryUnavailableReason('LEGACY', true), 'geographic_not_enabled');
  assert.equal(deliveryUnavailableReason(null, false), 'no_delivery_regions');
  assert.equal(deliveryUnavailableReason('SHADOW', false), 'no_delivery_regions');
  assert.equal(deliveryUnavailableReason('INVALID', true), 'invalid_mode');
});

test('a current CEP absent from the provider index can still resolve an exact building, preserving the customer CEP', async () => {
  const { GeoapifyGeocodingProvider } = await import('./modules/orders/geocoding.provider.js');
  const calls: URL[] = [];
  const provider = new GeoapifyGeocodingProvider({
    apiKey: 'fixture-only',
    fetchImpl: (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      calls.push(url);
      return new Response(JSON.stringify({ results: url.searchParams.has('postcode') ? [] : [{
        lat: -23.5, lon: -46.5, street: 'Rua Exemplo', housenumber: '20',
        city: 'São Paulo', state_code: 'SP', suburb: 'Centro', postcode: '01001-000',
        country_code: 'br', result_type: 'building', match_type: 'full_match',
        rank: { confidence: .99, confidence_building_level: .99 },
      }] }), { status: 200 });
    }) as typeof fetch,
  });
  const requested = { street: 'Rua Exemplo', number: '20', city: 'São Paulo', state: 'SP', neighborhood: 'Centro', zipCode: '01001-999' };
  const scope = { storeId: 'test-store', tenantId: 'test-tenant' };
  const result = await provider.resolveAddress(requested, scope);
  assert.equal(result.status, 'resolved');
  if (result.status === 'resolved') assert.equal(result.normalizedAddress?.zipCode, '01001999');
  assert.equal(calls.length, 2);
  const mismatched = await provider.resolveAddress({ ...requested, street: 'Rua Incompatível' }, scope);
  assert.notEqual(mismatched.status, 'resolved');
});

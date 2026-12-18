import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExternalNavigationUrls, formatDeliveryAddressText } from './lib/navigation.ts';
import { ApiError, apiFetch } from './lib/client.ts';

test('MVP-22 navegação externa: gera URLs seguras com coordenadas válidas e fallback textual sem coordenadas', () => {
  const withCoords = buildExternalNavigationUrls({
    street: 'Rua Augusta',
    number: '100',
    neighborhood: 'Consolação',
    city: 'São Paulo',
    latitude: -23.55052,
    longitude: -46.633308,
  });
  assert.ok(withCoords.googleMapsUrl?.includes('destination=-23.550520%2C-46.633308'));
  assert.ok(withCoords.wazeUrl?.includes('ll=-23.550520%2C-46.633308'));
  assert.equal(withCoords.fallbackText, 'Rua Augusta, 100, Consolação, São Paulo');

  const textOnly = buildExternalNavigationUrls({
    street: 'Av Brasil',
    number: '500',
    city: 'Campinas',
  });
  assert.ok(textOnly.googleMapsUrl?.includes('query=Av%20Brasil'));
  assert.ok(textOnly.wazeUrl?.includes('q=Av%20Brasil'));
  assert.equal(formatDeliveryAddressText(null), '');

  const empty = buildExternalNavigationUrls(null);
  assert.equal(empty.googleMapsUrl, null);
  assert.equal(empty.wazeUrl, null);
});

test('MVP-22 apiFetch: trata 404 Cannot GET /api/driver-app/state com mensagem amigável sem expor erro bruto', async () => {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ message: 'Cannot GET /api/driver-app/state', statusCode: 404 }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    })) as any;
  try {
    await assert.rejects(
      apiFetch('/driver-app/state', { token: 'jwt', tenantId: 't1', storeId: 's1' }),
      (e: any) =>
        e instanceof ApiError &&
        e.status === 404 &&
        !e.message.includes('Cannot GET') &&
        e.message.includes('indisponível'),
    );
  } finally {
    globalThis.fetch = prevFetch;
  }
});

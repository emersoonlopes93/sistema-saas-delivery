import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatOrderDeliveryAddress,
  formatOrderDeliveryAddressLines,
} from './order-address.ts';

test('formata endereço estruturado no padrão visual desejado sem duplicações', () => {
  const lines = formatOrderDeliveryAddressLines({
    source: '99food',
    formatted: 'Rua Orlando Ramalho, 552 • Balneário Itaguaí • Mongaguá - SP',
    street: 'Rua Orlando Ramalho',
    number: '552',
    neighborhood: 'Balneário Itaguaí',
    city: 'Mongaguá',
    state: 'SP',
    zipCode: '11730000',
    reference: 'Casa 1',
    latitude: '-24.1',
    longitude: '-46.6',
    id: 'internal-id',
    privacyProtected: false,
  });

  assert.deepEqual(lines, {
    primaryLine: 'Rua Orlando Ramalho, 552',
    secondaryLine: 'Balneário Itaguaí — Mongaguá/SP',
    complementLine: '',
    cepLine: 'CEP: 11730-000',
    referenceLine: 'Referência: Casa 1',
    isProtected: false,
    isMissing: false,
  });
});

test('99Food: rua já contém número e bairro, não os repete', () => {
  const lines = formatOrderDeliveryAddressLines({
    street: 'Rua A, 12 - Centro',
    number: '12',
    neighborhood: 'Centro',
    city: 'Santos',
    state: 'SP',
    formatted: 'Rua A, 12 - Centro • Santos - SP',
  });
  assert.equal(lines.primaryLine, 'Rua A, 12 - Centro');
  assert.equal(lines.secondaryLine, 'Santos/SP');
});

test('endereço protegido, formatado legado, sem endereço e número numérico', () => {
  assert.equal(
    formatOrderDeliveryAddress({
      formatted: 'Endereço protegido pela 99Food',
      street: '****',
      privacyProtected: true,
    }),
    'Endereço protegido pela plataforma (privacidade)',
  );
  assert.equal(
    formatOrderDeliveryAddress({
      formatted: 'Rua A, 12 • Centro • Centro',
      source: '99food',
      number: '12',
    }),
    'Rua A, 12 · Centro',
  );
  assert.equal(formatOrderDeliveryAddress({ source: '99food', lat: '123' }), 'Endereço não informado');
  assert.equal(formatOrderDeliveryAddress({ street: 'Rua B', number: 25 }), 'Rua B, 25');
});

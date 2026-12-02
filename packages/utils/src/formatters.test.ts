import test from 'node:test';
import assert from 'node:assert/strict';
import {
  slugify,
  formatCurrencyBRL,
  formatCurrencyCentsBRL,
  formatPhoneBR,
  formatCNPJ,
  formatCPF,
  parseBrlReaisToCents,
} from './formatters.js';

test('Formatters - slugify handles accents and spaces', () => {
  assert.equal(slugify('Pizzaria D’Itália & Café'), 'pizzaria-ditalia-cafe');
  assert.equal(slugify('Açaíteria & Gelateria Tropical!'), 'acaiteria-gelateria-tropical');
  assert.equal(slugify('  Hamburgueria   Artesanal  '), 'hamburgueria-artesanal');
});

test('Formatters - formatCurrencyBRL format', () => {
  const formatted = formatCurrencyBRL(49.9);
  assert.ok(formatted.includes('49,90'));
});

test('Formatters - formatCurrencyCentsBRL converts cents accurately', () => {
  // Casos obrigatórios
  const f5000 = formatCurrencyCentsBRL(5000);
  assert.ok(f5000.includes('50,00'), `Expected R$ 50,00, got ${f5000}`);

  const f10000 = formatCurrencyCentsBRL(10000);
  assert.ok(f10000.includes('100,00'), `Expected R$ 100,00, got ${f10000}`);

  const f15050 = formatCurrencyCentsBRL(15050);
  assert.ok(f15050.includes('150,50'), `Expected R$ 150,50, got ${f15050}`);

  const f0 = formatCurrencyCentsBRL(0);
  assert.ok(f0.includes('0,00'), `Expected R$ 0,00, got ${f0}`);

  const fNegative = formatCurrencyCentsBRL(-2000);
  assert.ok(fNegative.includes('20,00'), `Expected R$ 20,00, got ${fNegative}`);
});

test('Formatters - formatPhoneBR format', () => {
  assert.equal(formatPhoneBR('11987654321'), '(11) 98765-4321');
  assert.equal(formatPhoneBR('1133334444'), '(11) 3333-4444');
});

test('Formatters - formatCNPJ and formatCPF', () => {
  assert.equal(formatCNPJ('12345678000195'), '12.345.678/0001-95');
  assert.equal(formatCPF('12345678901'), '123.456.789-01');
});

test('Formatters - parseBrlReaisToCents handles reais-only inputs without floating point', () => {
  assert.deepEqual(parseBrlReaisToCents(''), { ok: true, cents: null });
  assert.deepEqual(parseBrlReaisToCents('   '), { ok: true, cents: null });
  assert.deepEqual(parseBrlReaisToCents('0'), { ok: true, cents: 0 });
  assert.deepEqual(parseBrlReaisToCents('0,00'), { ok: true, cents: 0 });
  assert.deepEqual(parseBrlReaisToCents('50'), { ok: true, cents: 5000 });
  assert.deepEqual(parseBrlReaisToCents('50,00'), { ok: true, cents: 5000 });
  assert.deepEqual(parseBrlReaisToCents('50.00'), { ok: true, cents: 5000 });
  assert.deepEqual(parseBrlReaisToCents('R$ 50,5'), { ok: true, cents: 5050 });
  assert.deepEqual(parseBrlReaisToCents('1.000,00'), { ok: true, cents: 100000 });
  assert.deepEqual(parseBrlReaisToCents('1.000'), { ok: true, cents: 100000 });
  // Precision-sensitive decimal values that float * 100 can corrupt
  assert.deepEqual(parseBrlReaisToCents('19,99'), { ok: true, cents: 1999 });
  assert.deepEqual(parseBrlReaisToCents('35,85'), { ok: true, cents: 3585 });

  assert.equal(parseBrlReaisToCents('-10').ok, false);
  assert.equal(parseBrlReaisToCents('Infinity').ok, false);
  assert.equal(parseBrlReaisToCents('1e5').ok, false);
  assert.equal(parseBrlReaisToCents('abc').ok, false);
  assert.equal(parseBrlReaisToCents('50,123').ok, false);
  assert.equal(parseBrlReaisToCents('1.000.000,01').ok, false);
  assert.deepEqual(parseBrlReaisToCents('1.000.000,00'), { ok: true, cents: 100_000_000 });
});

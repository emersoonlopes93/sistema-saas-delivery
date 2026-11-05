import test from 'node:test';
import assert from 'node:assert/strict';
import {
  slugify,
  formatCurrencyBRL,
  formatPhoneBR,
  formatCNPJ,
  formatCPF,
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

test('Formatters - formatPhoneBR format', () => {
  assert.equal(formatPhoneBR('11987654321'), '(11) 98765-4321');
  assert.equal(formatPhoneBR('1133334444'), '(11) 3333-4444');
});

test('Formatters - formatCNPJ and formatCPF', () => {
  assert.equal(formatCNPJ('12345678000195'), '12.345.678/0001-95');
  assert.equal(formatCPF('12345678901'), '123.456.789-01');
});

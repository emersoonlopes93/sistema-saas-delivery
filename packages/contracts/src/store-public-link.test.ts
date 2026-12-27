import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPublicMenuPath,
  buildPublicMenuUrl,
  buildStorePublicSlugSuggestions,
  buildStorefrontHostPrefix,
  isReservedStorePublicSlug,
  normalizeStorePublicSlugInput,
  sanitizeStorePublicSlugDraft,
  serializePreservedQueryParams,
  suggestStorePublicSlug,
  validateStorePublicSlug,
} from './store-public-link.js';

describe('store-public-link', () => {
  it('normalizes accents, uppercase, spaces and symbols', () => {
    assert.equal(normalizeStorePublicSlugInput('Pizzaria Xeque Mate!'), 'pizzaria-xeque-mate');
    assert.equal(normalizeStorePublicSlugInput('  Café_São__João  '), 'cafe-sao-joao');
    assert.equal(normalizeStorePublicSlugInput('---abc---'), 'abc');
  });

  it('sanitizes live typing while preserving a single trailing hyphen', () => {
    assert.equal(sanitizeStorePublicSlugDraft('Xeque Mate '), 'xeque-mate-');
    assert.equal(sanitizeStorePublicSlugDraft('xequemate--centro'), 'xequemate-centro');
    assert.equal(sanitizeStorePublicSlugDraft('---xequemate'), 'xequemate');
  });

  it('validates allowed format, length bounds and reserved words', () => {
    assert.deepEqual(validateStorePublicSlug('xequemate'), { valid: true, slug: 'xequemate' });
    assert.deepEqual(validateStorePublicSlug('xequemate-centro'), { valid: true, slug: 'xequemate-centro' });
    assert.deepEqual(validateStorePublicSlug('loja-24h'), { valid: true, slug: 'loja-24h' });

    assert.equal(validateStorePublicSlug('').valid, false);
    assert.equal(validateStorePublicSlug('ab').valid, false);
    assert.equal(validateStorePublicSlug('a'.repeat(41)).valid, false);
    assert.equal(validateStorePublicSlug('xeque mate').valid, false);
    assert.equal(validateStorePublicSlug('-xequemate').valid, false);
    assert.equal(validateStorePublicSlug('xequemate-').valid, false);
    assert.equal(validateStorePublicSlug('xeque--mate').valid, false);
    assert.equal(validateStorePublicSlug('xeque_mate').valid, false);

    for (const reserved of ['menu', 'order', 'api', 'admin', 'login', 'checkout', 'pedehub', 'dashboard', 'settings']) {
      assert.equal(isReservedStorePublicSlug(reserved), true);
      const res = validateStorePublicSlug(reserved);
      assert.equal(res.valid, false);
      if (!res.valid) assert.equal(res.reason, 'reserved');
    }
  });

  it('suggests valid non-reserved short slugs including multi-unit suffixes', () => {
    assert.equal(suggestStorePublicSlug('Pizzaria Xeque Mate'), 'pizzaria-xeque-mate');
    assert.equal(suggestStorePublicSlug('Xeque Mate', 'Centro'), 'xeque-mate-centro');
    assert.equal(suggestStorePublicSlug('Xeque Mate', 'Agenor'), 'xeque-mate-agenor');
    assert.equal(suggestStorePublicSlug('Menu'), 'menu-loja');
    assert.equal(suggestStorePublicSlug('AB'), 'ab-loja');

    const alts = buildStorePublicSlugSuggestions('xequemate');
    assert.equal(alts.length, 3);
    for (const alt of alts) {
      assert.equal(validateStorePublicSlug(alt).valid, true);
    }
  });

  it('builds canonical short URLs when available and falls back to legacy URLs otherwise', () => {
    assert.equal(
      buildPublicMenuPath({ tenantSlug: 'pizzaria-xeque-mate', storeSlug: 'centro', publicSlug: 'xequemate-centro' }),
      '/xequemate-centro',
    );
    assert.equal(
      buildPublicMenuUrl('https://cardapio.pedehub.com/', {
        tenantSlug: 'pizzaria-xeque-mate',
        storeSlug: 'pizzaria-xeque-mate',
        publicSlug: 'xequemate',
      }),
      'https://cardapio.pedehub.com/xequemate',
    );
    assert.equal(
      buildPublicMenuUrl('https://cardapio.pedehub.com', {
        tenantSlug: 'pizzaria-xeque-mate',
        storeSlug: 'pizzaria-xeque-mate',
        publicSlug: null,
      }),
      'https://cardapio.pedehub.com/menu/pizzaria-xeque-mate/pizzaria-xeque-mate',
    );
    // Reserved short slug must never be emitted as a root URL
    assert.equal(
      buildPublicMenuPath({ tenantSlug: 't', storeSlug: 's', publicSlug: 'admin' }),
      '/menu/t/s',
    );
  });

  it('formats display prefix cleanly and preserves query params', () => {
    assert.equal(buildStorefrontHostPrefix('https://cardapio.pedehub.com/'), 'cardapio.pedehub.com/');
    assert.equal(buildStorefrontHostPrefix('http://localhost:3002'), 'localhost:3002/');
    assert.equal(
      serializePreservedQueryParams({ mesa: '12', utm_source: 'instagram', tag: ['a', 'b'], empty: undefined }),
      '?mesa=12&utm_source=instagram&tag=a&tag=b',
    );
    assert.equal(serializePreservedQueryParams(new URLSearchParams('table=5&ref=qr')), '?table=5&ref=qr');
    assert.equal(serializePreservedQueryParams({}), '');
  });
});

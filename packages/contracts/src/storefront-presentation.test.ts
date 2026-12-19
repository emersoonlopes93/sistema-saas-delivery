import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveStorefrontPresentation, updateStoreInputSchema } from './store.js';

test('legacy store presentation preserves real cover and responsive layout', () => {
  assert.deepEqual(resolveStorefrontPresentation(null), { showCover: true, showcaseLayout: 'auto' });
  assert.deepEqual(resolveStorefrontPresentation({ showCover: true, showcaseLayout: 'unknown' }), { showCover: true, showcaseLayout: 'auto' });
});
test('presentation patch is store scoped, validated and does not expose other settings', () => {
  const expectedUpdatedAt = '2026-12-19T12:00:00.000Z';
  const value = { showCover: false, showcaseLayout: 'grid' };
  assert.equal(updateStoreInputSchema.safeParse({ expectedUpdatedAt, settings: { storefrontPresentation: value } }).success, true);
  assert.equal(updateStoreInputSchema.safeParse({ expectedUpdatedAt, settings: { storefrontPresentation: { ...value, tenantId: 'other' } } }).success, false);
  assert.equal(updateStoreInputSchema.safeParse({ expectedUpdatedAt, settings: { storefrontPresentation: { ...value, showcaseLayout: 'bad' } } }).success, false);
  assert.deepEqual(resolveStorefrontPresentation(value), value);
});

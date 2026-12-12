import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isSensitiveRouteForAutoReload } from './pwa-update-policy.ts';

test('PWA auto-reload is deferred on authentication and other sensitive routes', () => {
  assert.equal(isSensitiveRouteForAutoReload('/login'), true);
  assert.equal(isSensitiveRouteForAutoReload('/login/reset-password'), true);
  assert.equal(isSensitiveRouteForAutoReload('/pos'), true);
  assert.equal(isSensitiveRouteForAutoReload('/dashboard'), false);
});

test('PWA auto-reload is deferred for unsaved forms on any route', () => {
  assert.equal(isSensitiveRouteForAutoReload('/dashboard', true), true);
});

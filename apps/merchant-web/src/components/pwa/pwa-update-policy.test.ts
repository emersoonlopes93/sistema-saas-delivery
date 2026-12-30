import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

test('PWA startup matches the neutral launch color without changing its installed identity', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../../public/manifest.webmanifest', import.meta.url), 'utf8'));
  assert.equal(manifest.id, '/pedehub-merchant');
  assert.equal(manifest.start_url, '/dashboard');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.background_color, '#111827');
  assert.equal(manifest.theme_color, '#111827');
  assert.deepEqual(manifest.icons.map((icon: { src: string }) => icon.src), [
    '/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-512.png',
  ]);
  const css = readFileSync(new URL('../../app/globals.css', import.meta.url), 'utf8');
  assert.match(css, /@media \(display-mode: standalone\)\s*\{\s*\.pwa-launch-status\s*\{[^}]*background: #111827;/);
  const shell = readFileSync(new URL('../merchant-admin-shell.tsx', import.meta.url), 'utf8');
  assert.match(css, /\.pwa-launch-status \+ \.pwa-admin-shell\s*\{\s*display: none;/);
  assert.match(shell, /loading && !hasFinishedInitialLoad && <p role="status" className="pwa-launch-status"/);
});

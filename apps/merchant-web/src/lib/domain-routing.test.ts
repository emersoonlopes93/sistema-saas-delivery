import assert from 'node:assert/strict';
import test from 'node:test';
import { merchantAuthLink, resolveDomainDecision } from './domain-routing.ts';

const prod = { enabled: true, environment: 'production' };
const decide = (host: string, pathname = '/', search = '', method = 'GET', config = prod) =>
  resolveDomainDecision({ host, pathname, search, method }, config);

test('commercial home and www canonical home do not enter the merchant auth shell', () => {
  assert.deepEqual(decide('pedehub.com'), { kind: 'commercial' });
  assert.deepEqual(decide('www.pedehub.com', '/', '?utm_source=site'), { kind: 'redirect', location: 'https://pedehub.com/?utm_source=site' });
  assert.equal(merchantAuthLink('/login', 'pedehub.com', prod), 'https://app.pedehub.com/login');
  assert.equal(merchantAuthLink('/signup', 'pedehub.com', prod), 'https://app.pedehub.com/signup');
});

test('app root redirects into existing login/session middleware and does not loop', () => {
  assert.deepEqual(decide('app.pedehub.com'), { kind: 'redirect', location: 'https://app.pedehub.com/login' });
  for (const path of ['/login', '/signup', '/dashboard', '/orders', '/auth/callback', '/mobile/auth/callback', '/api/assistance/session']) {
    assert.deepEqual(decide('app.pedehub.com', path), { kind: 'unchanged' });
  }
});

test('commercial auth and deep links preserve the pathname and query at the fixed app origin', () => {
  for (const host of ['pedehub.com', 'www.pedehub.com']) {
    for (const path of ['/login', '/signup', '/reset-password', '/resend-confirmation', '/invite', '/orders', '/auth/callback']) {
      assert.deepEqual(decide(host, path, '?next=%2Fdashboard'), { kind: 'redirect', location: `https://app.pedehub.com${path}?next=%2Fdashboard` });
    }
  }
  const result = decide('pedehub.com', '//evil.example/p', '?next=https://evil.example');
  assert.equal(result.kind, 'redirect');
  if (result.kind === 'redirect') assert.equal(new URL(result.location).origin, 'https://app.pedehub.com');
});

test('API, native callback and PWA endpoints never cross the commercial host boundary', () => {
  for (const path of ['/api', '/api/assistance/session', '/mobile/auth/callback', '/.well-known/assetlinks.json', '/sw.js', '/manifest.webmanifest', '/sw-notifications.js', '/offline.html', '/maintenance.html']) {
    assert.deepEqual(decide('pedehub.com', path), { kind: 'reject' });
  }
  assert.deepEqual(decide('app.pedehub.com', '/.well-known/assetlinks.json'), { kind: 'reject' });
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) assert.deepEqual(decide('pedehub.com', '/login', '', method), { kind: 'reject' });
});

test('Preview, Development, disabled flag and arbitrary hosts retain isolated routing', () => {
  for (const config of [{ enabled: false, environment: 'production' }, { enabled: true, environment: 'preview' }, { enabled: true, environment: 'development' }, { enabled: true, environment: undefined }]) {
    assert.deepEqual(decide('pedehub.com', '/login', '', 'GET', config), { kind: 'unchanged' });
    assert.equal(merchantAuthLink('/login', 'pedehub.com', config), '/login');
  }
  for (const host of ['pedehub.vercel.app', 'pedehub-pv.vercel.app']) {
    assert.deepEqual(decide(host, '/login'), { kind: 'reject' });
    assert.deepEqual(decide(host, '/.well-known/assetlinks.json', '', 'GET', { enabled: true, environment: 'preview' }), { kind: 'unchanged' });
  }
  for (const host of ['localhost:3000', 'feature-preview.vercel.app', 'pedehub.com.evil.example', 'pedehub.com:8443']) assert.deepEqual(decide(host, '/login'), { kind: 'unchanged' });
});

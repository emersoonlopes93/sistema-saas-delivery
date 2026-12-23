import test from 'node:test';
import assert from 'node:assert/strict';
import { getDefaultHomeForRole, isDriverOnlyAccount, isRouteAllowedForRole, resolveDriverAppUrl } from './route-guard.ts';

test('MVP-20/22 Web Route Guard: driver só acessa /deliveries e é redirecionado de qualquer rota administrativa', () => {
  assert.equal(getDefaultHomeForRole('driver'), '/deliveries');
  assert.equal(isRouteAllowedForRole('/deliveries', 'driver'), true);

  for (const blocked of [
    '/',
    '/dashboard',
    '/deliveries/drivers',
    '/deliveries/remuneration',
    '/orders',
    '/catalog/products',
    '/pos',
    '/kds',
    '/cash',
    '/payments',
    '/finance',
    '/inventory',
    '/marketing',
    '/integrations',
    '/settings',
    '/settings/team',
    '/customers',
    '/support',
  ]) {
    assert.equal(isRouteAllowedForRole(blocked, 'driver'), false, `driver não pode acessar ${blocked}`);
  }

  // Demais papéis preservados
  assert.equal(getDefaultHomeForRole('manager'), '/dashboard');
  assert.equal(isRouteAllowedForRole('/dashboard', 'manager'), true);
  assert.equal(isRouteAllowedForRole('/orders', 'attendant'), true);
  assert.equal(isRouteAllowedForRole('/deliveries', null), false);

  // Sessões assistidas (leitura ou edição de catálogo) não possuem tenant membership (role === null)
  assert.equal(isRouteAllowedForRole('/catalog/products', null, { assisted: true }), true);
  assert.equal(isRouteAllowedForRole('/catalog/modifiers', null, { assisted: true }), true);
  assert.equal(isRouteAllowedForRole('/dashboard', null, { assisted: true }), true);
});

test('MVP-20/22 Web: conta somente entregador é identificada; vínculos administrativos preservam o painel', () => {
  assert.equal(isDriverOnlyAccount([]), false);
  assert.equal(isDriverOnlyAccount([{ role: 'driver', tenantStatus: 'active' }]), true);
  assert.equal(
    isDriverOnlyAccount([
      { role: 'driver', tenantStatus: 'active' },
      { role: 'driver', tenantStatus: 'active' },
    ]),
    true,
  );
  assert.equal(
    isDriverOnlyAccount([
      { role: 'driver', tenantStatus: 'active' },
      { role: 'manager', tenantStatus: 'active' },
    ]),
    false,
  );
  assert.equal(
    isDriverOnlyAccount([
      { role: 'driver', tenantStatus: 'active' },
      { role: 'owner', tenantStatus: 'suspended' },
    ]),
    true,
  );
  assert.equal(isDriverOnlyAccount([{ role: 'owner', tenantStatus: 'active' }]), false);
});

test('MVP-20/22 Web: URL do app do entregador aceita somente origem HTTPS limpa', () => {
  assert.equal(resolveDriverAppUrl('https://pedehub-entregador.vercel.app'), 'https://pedehub-entregador.vercel.app');
  assert.equal(resolveDriverAppUrl('https://pedehub-entregador.vercel.app/'), 'https://pedehub-entregador.vercel.app');
  for (const bad of [
    undefined,
    '',
    'http://pedehub-entregador.vercel.app',
    'https://user:pass@pedehub-entregador.vercel.app',
    'https://pedehub-entregador.vercel.app/path',
    'https://pedehub-entregador.vercel.app/?token=abc',
    'https://pedehub-entregador.vercel.app/#t',
    'javascript:alert(1)',
    'not a url',
  ]) {
    assert.equal(resolveDriverAppUrl(bad), null, String(bad));
  }
});

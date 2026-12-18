import test from 'node:test';
import assert from 'node:assert/strict';
import { getDefaultHomeForRole, isRouteAllowedForRole } from './route-guard.ts';

test('MVP-20/22 Web Route Guard: driver só acessa /deliveries e é redirecionado de qualquer rota administrativa', () => {
  assert.equal(getDefaultHomeForRole('driver'), '/deliveries');
  assert.equal(isRouteAllowedForRole('/deliveries', 'driver'), true);

  for (const blocked of [
    '/',
    '/dashboard',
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
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveCallbackErrorPath,
  resolveCallbackSuccessPath,
  resolveSafeNextPath,
} from './callback-redirect.ts';

test('auth callback redirect resolves allowed targets and blocks open redirects', () => {
  assert.equal(resolveSafeNextPath(null), '/dashboard');
  assert.equal(resolveSafeNextPath('/onboarding'), '/onboarding');
  assert.equal(resolveSafeNextPath('/reset-password'), '/reset-password');
  assert.equal(resolveSafeNextPath('https://evil.example/phish'), '/dashboard');
  assert.equal(resolveSafeNextPath('//evil.example'), '/dashboard');

  assert.equal(resolveCallbackSuccessPath('/onboarding'), '/onboarding');
  assert.equal(resolveCallbackSuccessPath('/reset-password'), '/reset-password?recovery=1');
  assert.equal(resolveCallbackSuccessPath('/unknown'), '/dashboard');

  assert.equal(resolveCallbackErrorPath('/onboarding'), '/login?auth_error=link');
  assert.equal(resolveCallbackErrorPath('/reset-password'), '/reset-password?auth_error=link');
});

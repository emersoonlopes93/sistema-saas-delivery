import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isSafeInviteNextPath,
  resolveCallbackErrorPath,
  resolveCallbackSuccessPath,
  resolveSafeNextPath,
} from './callback-redirect.ts';

test('auth callback redirect resolves allowed targets and blocks open redirects', () => {
  assert.equal(resolveSafeNextPath(null), '/dashboard');
  assert.equal(resolveSafeNextPath('/onboarding'), '/onboarding');
  assert.equal(resolveSafeNextPath('/reset-password'), '/reset-password');
  assert.equal(resolveSafeNextPath('/invite?token=Abc_123-xyz'), '/invite?token=Abc_123-xyz');
  assert.equal(resolveSafeNextPath('/invite?token=evil&next=https://evil.test'), '/dashboard');
  assert.equal(resolveSafeNextPath('https://evil.example/phish'), '/dashboard');
  assert.equal(resolveSafeNextPath('//evil.example/phish'), '/dashboard');
  assert.equal(isSafeInviteNextPath('/invite?token=Abc_123-xyz'), true);
  assert.equal(isSafeInviteNextPath('/dashboard'), false);

  assert.equal(resolveCallbackSuccessPath('/reset-password'), '/reset-password?recovery=1');
  assert.equal(resolveCallbackSuccessPath('/onboarding'), '/onboarding');
  assert.equal(resolveCallbackSuccessPath('/invite?token=Abc_123-xyz'), '/invite?token=Abc_123-xyz');
  assert.equal(resolveCallbackErrorPath('/reset-password'), '/reset-password?auth_error=link');
  assert.equal(resolveCallbackErrorPath('/onboarding'), '/login?auth_error=link');
});

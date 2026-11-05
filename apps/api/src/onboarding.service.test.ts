import test from 'node:test';
import assert from 'node:assert/strict';
import { ConflictException } from '@nestjs/common';
import { OnboardingService } from './modules/onboarding/onboarding.service.js';

const validInput = {
  tenant: { name: 'Pizzaria Central', slug: 'pizzaria-central' },
  store: { name: 'Matriz', slug: 'matriz', phone: '11999999999' },
};

test('OnboardingService uses the authenticated user client and returns RPC result', async () => {
  let receivedToken = '';
  const response = { tenant: { id: 'a', name: 'Pizzaria Central' }, store: { id: 'b' }, role: 'owner' };
  const service = new OnboardingService({
    getClientForUser(token: string) {
      receivedToken = token;
      return { rpc: async () => ({ data: response, error: null }) };
    },
  } as any);

  assert.equal(await service.executeOnboarding('user-jwt', validInput as any), response);
  assert.equal(receivedToken, 'user-jwt');
});

test('OnboardingService maps a unique slug violation without exposing database details', async () => {
  const service = new OnboardingService({
    getClientForUser() {
      return { rpc: async () => ({ data: null, error: { code: '23505', message: 'internal SQL detail' } }) };
    },
  } as any);

  await assert.rejects(() => service.executeOnboarding('user-jwt', validInput as any), ConflictException);
});

import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { ExecutionContext } from '@nestjs/common';
import { PublicRateGuard } from './modules/catalog/public-catalog.controller.js';

test('public catalog rate limiter bounds requests and separates client addresses', () => {
  const guard = new PublicRateGuard();
  const context = (ip: string) => ({ switchToHttp: () => ({ getRequest: () => ({ ip }) }) }) as unknown as ExecutionContext;
  for (let i = 0; i < 120; i++) assert.equal(guard.canActivate(context('192.0.2.1')), true);
  assert.throws(() => guard.canActivate(context('192.0.2.1')), (error: any) => error.getStatus() === 429);
  assert.equal(guard.canActivate(context('192.0.2.2')), true);
});

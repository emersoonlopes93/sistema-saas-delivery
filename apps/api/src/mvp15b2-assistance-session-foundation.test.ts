import assert from 'node:assert/strict';
import { test } from 'node:test';
import 'reflect-metadata';
import { PlatformAssistanceService } from './modules/platform-admin/platform-assistance.service.js';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const STORE_ID = '22222222-2222-4222-8222-222222222222';
const SESSION_ID = '33333333-3333-4333-8333-333333333333';
const owner: any = {
  platformUserId: 'platform-owner',
  role: 'platform_owner',
  aal: 'aal2',
};
const reason = 'Visualizar painel do restaurante para investigar erro de catálogo.';

function setup(response?: (name: string, args: any) => { data: any; error: any }) {
  const calls: Array<{ name: string; args: any }> = [];
  const client: any = {
    rpc: async (name: string, args: any) => {
      calls.push({ name, args });
      if (response) return response(name, args);
      if (name === 'start_platform_assisted_session_atomic') {
        return {
          data: [{ session_id: SESSION_ID, handoff_expires_at: '2026-11-23T08:00:00Z',
            session_expires_at: '2026-11-23T08:14:00Z' }],
          error: null,
        };
      }
      if (name === 'exchange_platform_assisted_handoff_atomic') {
        return { data: [{
          session_id: SESSION_ID, tenant_id: TENANT_ID, store_id: STORE_ID,
          expires_at: '2026-11-23T08:14:00Z',
        }], error: null };
      }
      if (name === 'validate_platform_assisted_session_atomic') {
        return { data: [{
          session_id: SESSION_ID, tenant_id: TENANT_ID, tenant_name: 'Kigula Delivery',
          tenant_slug: 'kigula-delivery', store_id: STORE_ID,
          actor_platform_user_id: 'platform-owner', scope: 'read_only',
          expires_at: '2026-11-23T08:14:00Z',
        }], error: null };
      }
      return { data: true, error: null };
    },
  };
  const service = new PlatformAssistanceService({ getAdminClient: () => client } as any);
  return { service, calls };
}

function isHexHash(value: unknown) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

test('MVP-15B.2 only owner with AAL2 can create delegated session', async () => {
  const { service, calls } = setup();
  for (const actor of [
    { ...owner, role: 'support' },
    { ...owner, role: 'saas_admin' },
    { ...owner, aal: 'aal1' },
    { ...owner, aal: 'unknown' },
  ]) {
    await assert.rejects(
      () => service.startOwnerReadOnly(actor, { tenantId: TENANT_ID, reason }),
      (e: any) => e.status === 403,
    );
  }
  assert.equal(calls.length, 0);
});

test('MVP-15B.2 start validates tenant/metadata schema without touching database', async () => {
  const { service, calls } = setup();
  for (const input of [
    { tenantId: TENANT_ID, reason: 'short' },
    { tenantId: 'another tenant', reason },
    { tenantId: TENANT_ID, reason, scope: 'catalog_edit' },
    { tenantId: TENANT_ID, reason, storeId: 'not-a-uuid' },
  ]) {
    await assert.rejects(
      () => service.startOwnerReadOnly(owner, input),
      (e: any) => e.status === 400,
    );
  }
  assert.equal(calls.length, 0);
});

test('MVP-15B.2 creation stores ONLY a handoff hash and never a merchant identity', async () => {
  const { service, calls } = setup();
  const result = await service.startOwnerReadOnly(owner,
    { tenantId: TENANT_ID, storeId: STORE_ID, reason }, 'trace-1');
  assert.equal(result.scope, 'read_only');
  assert.equal(result.sessionId, SESSION_ID);
  assert.match(result.handoffCode, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'start_platform_assisted_session_atomic');
  assert.ok(isHexHash(calls[0].args.p_handoff_hash));
  assert.ok(!JSON.stringify(calls[0].args).includes(result.handoffCode));
  assert.equal(calls[0].args.p_actor_platform_user_id, owner.platformUserId);
  assert.equal(calls[0].args.p_tenant_id, TENANT_ID);
  assert.equal(calls[0].args.p_store_id, STORE_ID);
  assert.equal(calls[0].args.p_correlation_id, 'trace-1');
});

test('MVP-15B.2 gateway fails closed if missing or incorrectly configured', () => {
  const { service } = setup();
  const original = process.env.ASSISTANCE_GATEWAY_SECRET;
  try {
    delete process.env.ASSISTANCE_GATEWAY_SECRET;
    assert.throws(() => service.verifyGatewaySecret('anything'), (e: any) => e.status === 503);
    process.env.ASSISTANCE_GATEWAY_SECRET = 'a'.repeat(40);
    assert.throws(() => service.verifyGatewaySecret(undefined), (e: any) => e.status === 403);
    assert.throws(() => service.verifyGatewaySecret('b'.repeat(40)), (e: any) => e.status === 403);
    assert.throws(() => service.verifyGatewaySecret('a'.repeat(39)), (e: any) => e.status === 403);
    assert.doesNotThrow(() => service.verifyGatewaySecret('a'.repeat(40)));
  } finally {
    if (original === undefined) delete process.env.ASSISTANCE_GATEWAY_SECRET;
    else process.env.ASSISTANCE_GATEWAY_SECRET = original;
  }
});

test('MVP-15B.2 handoff exchange receives one-time secret and mints unrelated secret', async () => {
  const { service, calls } = setup();
  const handoff = 'a'.repeat(43);
  const result = await service.exchangeFromGateway({ handoffCode: handoff }, 'trace-2');
  assert.match(result.sessionToken, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(result.sessionToken, handoff);
  assert.equal(result.scope, 'read_only');
  assert.equal(calls[0].name, 'exchange_platform_assisted_handoff_atomic');
  assert.ok(isHexHash(calls[0].args.p_handoff_hash));
  assert.ok(isHexHash(calls[0].args.p_session_token_hash));
  assert.notEqual(calls[0].args.p_handoff_hash, calls[0].args.p_session_token_hash);
  assert.ok(!JSON.stringify(calls[0].args).includes(handoff));
  assert.ok(!JSON.stringify(calls[0].args).includes(result.sessionToken));
});

test('MVP-15B.2 invalid and replayed handoff rejected', async () => {
  const { service, calls } = setup(() => ({
    data: null,
    error: { code: '42501', message: 'assistance_handoff_invalid_or_consumed' },
  }));
  await assert.rejects(
    () => service.exchangeFromGateway({ handoffCode: 'x' }),
    (e: any) => e.status === 400,
  );
  assert.equal(calls.length, 0);
  await assert.rejects(
    () => service.exchangeFromGateway({ handoffCode: 'a'.repeat(43) }),
    (e: any) => e.status === 403,
  );
});

test('MVP-15B.2 context and exit never accept a short or invalid token', async () => {
  const { service, calls } = setup();
  await assert.rejects(() => service.contextFromGateway('bad'), (e: any) => e.status === 401);
  await assert.rejects(() => service.exitFromGateway('bad'), (e: any) => e.status === 401);
  assert.equal(calls.length, 0);
  const context = await service.contextFromGateway('A'.repeat(43), 'trace-3');
  assert.equal(context.tenantId, TENANT_ID);
  assert.equal(context.actorPlatformUserId, owner.platformUserId);
  assert.equal(context.scope, 'read_only');
  assert.ok(isHexHash(calls[0].args.p_session_token_hash));
  assert.equal(calls[0].args.p_correlation_id, 'trace-3');
  const revoked = await service.exitFromGateway('A'.repeat(43));
  assert.equal(revoked.revoked, true);
  assert.equal(calls[1].name, 'revoke_platform_assisted_session_by_token_atomic');
});

test('MVP-15B.2 owner can revoke only under verified MFA', async () => {
  const { service, calls } = setup();
  await assert.rejects(
    () => service.revokeByOwner({ ...owner, aal: 'aal1' }, SESSION_ID, { reason: 'Finalizar atendimento' }),
    (e: any) => e.status === 403,
  );
  await assert.rejects(
    () => service.revokeByOwner(owner, SESSION_ID, { reason: 'bad' }),
    (e: any) => e.status === 400,
  );
  assert.equal(calls.length, 0);
  assert.deepEqual(await service.revokeByOwner(owner, SESSION_ID,
    { reason: 'Finalizar atendimento' }, 'trace-4'), { revoked: true });
  assert.equal(calls[0].args.p_actor_platform_user_id, owner.platformUserId);
  assert.equal(calls[0].args.p_session_id, SESSION_ID);
});

test('MVP-15B.2 database and audit errors deny the session without returning a secret', async () => {
  const { service } = setup(() => ({
    data: null,
    error: { code: 'P0001', message: 'audit insert failed' },
  }));
  await assert.rejects(
    () => service.startOwnerReadOnly(owner, { tenantId: TENANT_ID, reason }),
    (e: any) => e.status === 500,
  );
  await assert.rejects(
    () => service.exchangeFromGateway({ handoffCode: 'a'.repeat(43) }),
    (e: any) => e.status === 500,
  );
  await assert.rejects(
    () => service.contextFromGateway('A'.repeat(43)),
    (e: any) => e.status === 500,
  );
});

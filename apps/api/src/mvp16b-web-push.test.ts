import assert from 'node:assert/strict';
import test from 'node:test';
import { createECDH } from 'node:crypto';
import {
  assertSafePushEndpoint,
  buildVapidAuthorizationHeader,
  encryptWebPushPayload,
  generateVapidKeys,
  isPrivateOrReservedIp,
} from './modules/notifications/web-push.crypto.js';
import {
  WebPushService,
  buildGenericPushPayload,
  sanitizeTargetPath,
} from './modules/notifications/web-push.service.js';

test('VAPID ES256 signing and RFC 8291 aes128gcm encryption succeed without external deps', async () => {
  const keys = generateVapidKeys();
  assert.equal(Buffer.from(keys.publicKey, 'base64url').length, 65);
  const auth = buildVapidAuthorizationHeader({
    audience: 'https://fcm.googleapis.com',
    subject: 'mailto:suporte@pedehub.com.br',
    publicKeyBase64Url: keys.publicKey,
    privateKeyBase64Url: keys.privateKey,
    nowSeconds: 1_700_000_000,
  });
  assert.match(auth.authorization, /^vapid t=[^.]+\.[^.]+\.[^,]+, k=/);
  assert.equal(auth.cryptoKey, `p256ecdsa=${keys.publicKey}`);

  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const encrypted = encryptWebPushPayload({
    payload: JSON.stringify({ title: 'PedeHub', body: 'Você tem um novo pedido.' }),
    userPublicKeyBase64Url: ua.getPublicKey().toString('base64url'),
    userAuthSecretBase64Url: Buffer.alloc(16, 7).toString('base64url'),
  });
  // Header: 16B salt + 4B rs + 1B keylen (65) + 65B key = 86B + ciphertext + 16B GCM tag
  assert.ok(encrypted.length > 102);
});

test('SSRF guard rejects non-HTTPS, private IPs, localhost, internal hosts and private DNS', async () => {
  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('10.20.30.40'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('172.16.0.1'), true);
  assert.equal(isPrivateOrReservedIp('192.168.1.5'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('fc00::1'), true);
  assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);

  const publicDns = async () => [{ address: '142.250.79.14' }];
  const privateDns = async () => [{ address: '10.0.0.5' }];

  await assert.rejects(() => assertSafePushEndpoint('http://push.example/send', publicDns), /HTTPS/);
  await assert.rejects(() => assertSafePushEndpoint('https://user:pass@push.example/send', publicDns), /credenciais/);
  await assert.rejects(() => assertSafePushEndpoint('https://localhost/send', publicDns), /não permitido/);
  await assert.rejects(() => assertSafePushEndpoint('https://meta.internal/send', publicDns), /não permitido/);
  await assert.rejects(() => assertSafePushEndpoint('https://169.254.169.254/latest', publicDns), /privado/);
  await assert.rejects(() => assertSafePushEndpoint('https://rebind.example/send', privateDns), /privado/);

  const ok = await assertSafePushEndpoint('https://fcm.googleapis.com/fcm/send/abc', publicDns);
  assert.equal(ok.origin, 'https://fcm.googleapis.com');
});

test('lock-screen payload is generic and targetPath blocks open redirects', () => {
  const payload = buildGenericPushPayload('order.created', '//evil.example/phish');
  assert.equal(payload.title, 'PedeHub');
  assert.equal(payload.body, 'Você tem um novo pedido.');
  assert.equal(payload.targetPath, '/orders');
  assert.equal(sanitizeTargetPath('https://evil.example'), '/orders');
  assert.equal(sanitizeTargetPath('/orders?tab=pending'), '/orders?tab=pending');
});

test('WebPushService keeps push disabled by default without VAPID keys and blocks assisted sessions', async () => {
  const service = new WebPushService({ getAdminClient: () => ({}) } as never);
  assert.deepEqual(service.getPublicConfig({}), { enabled: false, workerEnabled: false, vapidPublicKey: null });

  await assert.rejects(
    () =>
      service.registerSubscription({
        tenantId: '11111111-1111-4111-8111-111111111111',
        storeId: '22222222-2222-4222-8222-222222222222',
        user: { id: '33333333-3333-4333-8333-333333333333', userMetadata: { assisted_session_id: 'sess-1' } },
        body: {},
      }),
    /Sessões assistidas/,
  );
});

test('WebPushService handles 201 sent, 410 auto-revoke, 429 Retry-After and revoked membership', async () => {
  const keys = generateVapidKeys();
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const p256dh = ua.getPublicKey().toString('base64url');
  const auth = Buffer.alloc(16, 3).toString('base64url');

  const updates: Array<{ table: string; values: Record<string, unknown> }> = [];
  let membershipActive = true;
  let transportStatus = 201;
  let retryAfter: number | undefined;

  const job = {
    id: 'del-1',
    notification_id: 'notif-1',
    subscription_id: 'sub-1',
    tenant_id: 't-1',
    store_id: 's-1',
    event_type: 'order.created',
    attempts: 1,
    lease_token: 'lease-1',
  };

  const makeBuilder = (table: string) => {
    let op = 'select';
    let payload: Record<string, unknown> = {};
    const b: any = {
      select: () => b,
      update: (v: Record<string, unknown>) => { op = 'update'; payload = v; return b; },
      eq: () => b,
      maybeSingle: async () => {
        if (table === 'web_push_subscriptions') {
          return {
            data: { id: 'sub-1', user_id: 'u-1', tenant_id: 't-1', store_id: 's-1', endpoint: 'https://142.250.79.14/push/sub1', p256dh, auth, status: 'active', categories: ['order.created'], failure_count: 0 },
            error: null,
          };
        }
        if (table === 'tenant_memberships') {
          return { data: membershipActive ? { status: 'active', roles: { code: 'owner' }, tenants: { status: 'active' } } : null, error: null };
        }
        if (table === 'user_operational_alert_preferences') return { data: null, error: null };
        if (table === 'operational_notifications') return { data: { target_path: '/orders', operational_state: 'active' }, error: null };
        return { data: null, error: null };
      },
      then: (resolve: (v: unknown) => void) => {
        if (op === 'update') updates.push({ table, values: payload });
        resolve({ data: [], error: null });
      },
    };
    return b;
  };

  const service = new WebPushService({
    getAdminClient: () => ({
      from: (table: string) => makeBuilder(table),
      rpc: async () => ({ data: [job], error: null }),
    }),
  } as never);

  const env = {
    WEB_PUSH_ENABLED: 'true',
    WEB_PUSH_VAPID_PUBLIC_KEY: keys.publicKey,
    WEB_PUSH_VAPID_PRIVATE_KEY: keys.privateKey,
    WEB_PUSH_VAPID_SUBJECT: 'mailto:suporte@pedehub.com.br',
  } as NodeJS.ProcessEnv;

  const transport = async () => ({ status: transportStatus, retryAfterSeconds: retryAfter });

  // 1) 201 Created -> sent
  await service.processPendingBatch(transport, env);
  assert.equal(updates.find((u) => u.table === 'web_push_deliveries')?.values.status, 'sent');

  // 2) 410 Gone -> expired subscription + revoked delivery
  updates.length = 0;
  transportStatus = 410;
  await service.processPendingBatch(transport, env);
  assert.equal(updates.find((u) => u.table === 'web_push_subscriptions')?.values.status, 'expired');
  assert.equal(updates.find((u) => u.table === 'web_push_deliveries')?.values.status, 'revoked');

  // 3) 429 with Retry-After -> pending retry
  updates.length = 0;
  transportStatus = 429;
  retryAfter = 45;
  await service.processPendingBatch(transport, env);
  const retryUpdate = updates.find((u) => u.table === 'web_push_deliveries');
  assert.equal(retryUpdate?.values.status, 'pending');
  assert.equal(retryUpdate?.values.http_status, 429);

  // 4) Removed membership -> never calls transport, revokes subscription
  updates.length = 0;
  membershipActive = false;
  let calledTransport = false;
  await service.processPendingBatch(async () => { calledTransport = true; return { status: 201 }; }, env);
  assert.equal(calledTransport, false);
  assert.equal(updates.find((u) => u.table === 'web_push_subscriptions')?.values.status, 'revoked');
  assert.equal(updates.find((u) => u.table === 'web_push_deliveries')?.values.status, 'revoked');
});

import assert from 'node:assert/strict';
import {
  createDecipheriv,
  createECDH,
  createPublicKey,
  createVerify,
  hkdfSync,
  randomBytes,
} from 'node:crypto';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import {
  assertSafePushEndpoint,
  buildVapidAuthorizationHeader,
  encryptWebPushPayload,
  generateVapidKeys,
  isPrivateOrReservedIp,
  parseRetryAfterSeconds,
  sendSafeWebPushRequest,
  validateSubscriptionKeyMaterial,
  validateVapidKeyPair,
} from './modules/notifications/web-push.crypto.js';
import {
  buildGenericPushPayload,
  isAssistedUser,
  sanitizeTargetPath,
  WebPushService,
} from './modules/notifications/web-push.service.js';

function decryptAes128GcmPayload(encrypted: Buffer, uaEcdh: ReturnType<typeof createECDH>, authSecret: Buffer): string {
  const salt = encrypted.subarray(0, 16);
  const rs = encrypted.readUInt32BE(16);
  assert.equal(rs, 4096);
  const idlen = encrypted[20]!;
  assert.equal(idlen, 65);
  const asPublic = encrypted.subarray(21, 21 + idlen);
  const ciphertextAndTag = encrypted.subarray(21 + idlen);
  const tag = ciphertextAndTag.subarray(ciphertextAndTag.length - 16);
  const ciphertext = ciphertextAndTag.subarray(0, ciphertextAndTag.length - 16);

  const sharedSecret = uaEcdh.computeSecret(asPublic);
  const uaPublic = uaEcdh.getPublicKey();
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12));

  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(tag);
  const plainPadded = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  assert.equal(plainPadded[plainPadded.length - 1], 0x02);
  return plainPadded.subarray(0, plainPadded.length - 1).toString('utf8');
}

test('MVP-16B crypto: VAPID ES256 JWT verifies independently and rejects mismatched keys', () => {
  const keys = generateVapidKeys();
  const otherKeys = generateVapidKeys();
  assert.throws(() => validateVapidKeyPair(keys.publicKey, otherKeys.privateKey));
  assert.throws(() => validateVapidKeyPair('bad-key', keys.privateKey));
  assert.throws(() => validateVapidKeyPair(keys.publicKey, Buffer.alloc(32, 0).toString('base64url')));
  assert.throws(() => validateVapidKeyPair(keys.publicKey, Buffer.alloc(32, 0xff).toString('base64url')));
  const flippedPub = Buffer.from(keys.publicKey, 'base64url');
  flippedPub[10] ^= 0xff;
  assert.throws(() => validateVapidKeyPair(flippedPub.toString('base64url'), keys.privateKey));

  const nowSeconds = 1_760_000_000;
  const header = buildVapidAuthorizationHeader({
    audience: 'https://fcm.googleapis.com',
    subject: 'mailto:suporte@pedehub.com.br',
    publicKeyBase64Url: keys.publicKey,
    privateKeyBase64Url: keys.privateKey,
    nowSeconds,
  });

  const match = header.authorization.match(/^vapid t=([^,]+), k=([^,]+)$/);
  assert.ok(match);
  assert.equal(match[2], keys.publicKey);

  const [jwtHeaderB64, jwtPayloadB64, jwtSigB64] = match[1]!.split('.');
  assert.ok(jwtHeaderB64 && jwtPayloadB64 && jwtSigB64);

  const decodedHeader = JSON.parse(Buffer.from(jwtHeaderB64, 'base64url').toString('utf8'));
  const decodedPayload = JSON.parse(Buffer.from(jwtPayloadB64, 'base64url').toString('utf8'));
  assert.deepEqual(decodedHeader, { typ: 'JWT', alg: 'ES256' });
  assert.deepEqual(decodedPayload, {
    aud: 'https://fcm.googleapis.com',
    exp: nowSeconds + 12 * 3600,
    sub: 'mailto:suporte@pedehub.com.br',
  });

  // Independent ES256 signature verification using ONLY public key
  const pubRaw = Buffer.from(keys.publicKey, 'base64url');
  const pubKeyObj = createPublicKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: pubRaw.subarray(1, 33).toString('base64url'),
      y: pubRaw.subarray(33, 65).toString('base64url'),
    },
    format: 'jwk',
  });
  const ok = createVerify('sha256')
    .update(`${jwtHeaderB64}.${jwtPayloadB64}`)
    .verify({ key: pubKeyObj, dsaEncoding: 'ieee-p1363' }, Buffer.from(jwtSigB64, 'base64url'));
  assert.equal(ok, true);
});

test('MVP-16B crypto: RFC 8291 aes128gcm payload decrypts independently and rejects invalid subscriber keys', () => {
  const uaEcdh = createECDH('prime256v1');
  uaEcdh.generateKeys();
  const authSecret = randomBytes(16);
  const jsonPayload = JSON.stringify(buildGenericPushPayload('order.created', '/orders?orderId=secret-should-strip'));

  const encrypted = encryptWebPushPayload({
    payload: jsonPayload,
    userPublicKeyBase64Url: uaEcdh.getPublicKey().toString('base64url'),
    userAuthSecretBase64Url: authSecret.toString('base64url'),
  });
  const decrypted = decryptAes128GcmPayload(encrypted, uaEcdh, authSecret);
  assert.equal(decrypted, jsonPayload);
  assert.equal(JSON.parse(decrypted).targetPath, '/orders');

  assert.throws(() => validateSubscriptionKeyMaterial('invalid', authSecret.toString('base64url')));
  assert.throws(() => validateSubscriptionKeyMaterial(uaEcdh.getPublicKey().toString('base64url'), 'short'));
});

test('MVP-16B SSRF & transport: enforces provider allowlist, IP pinning, redirect block and Retry-After parsing', async () => {
  for (const ip of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '100.64.0.1', '::1', 'fd00::1', '::ffff:127.0.0.1']) {
    assert.equal(isPrivateOrReservedIp(ip), true, `${ip} must be blocked`);
  }
  assert.equal(isPrivateOrReservedIp('142.250.79.10'), false);

  await assert.rejects(() => assertSafePushEndpoint('http://fcm.googleapis.com/fcm/send/1'));
  await assert.rejects(() => assertSafePushEndpoint('https://fcm.googleapis.com:8443/fcm/send/1'));
  await assert.rejects(() => assertSafePushEndpoint('https://evil.example.com/push', async () => [{ address: '142.250.79.10' }]));
  await assert.rejects(() => assertSafePushEndpoint('https://fcm.googleapis.com/fcm/send/1', async () => [{ address: '169.254.169.254' }]));

  const allowed = await assertSafePushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc', async () => [{ address: '34.120.1.5' }]);
  assert.equal(allowed.pinnedAddress, '34.120.1.5');
  assert.equal(allowed.family, 4);

  const apple = await assertSafePushEndpoint('https://api.push.apple.com/3/device/abc', async () => [{ address: '17.188.128.1' }]);
  assert.equal(apple.pinnedAddress, '17.188.128.1');

  // Verify Retry-After both seconds and HTTP-date
  assert.equal(parseRetryAfterSeconds('45'), 45);
  const futureDate = new Date(1_760_000_000_000 + 90_000).toUTCString();
  assert.equal(parseRetryAfterSeconds(futureDate, 1_760_000_000_000), 90);

  // Verify sendSafeWebPushRequest pins IP, enables TLS validation, and blocks 3xx redirects
  let capturedOpts: any = null;
  const mockRequestImpl = (opts: any, cb: any) => {
    capturedOpts = opts;
    const req: any = new EventEmitter();
    req.write = () => true;
    req.end = () => {
      const res: any = new EventEmitter();
      res.statusCode = 302;
      res.headers = { location: 'http://127.0.0.1/steal' };
      res.resume = () => {};
      cb(res);
    };
    req.destroy = () => {};
    return req;
  };

  await assert.rejects(
    () =>
      sendSafeWebPushRequest({
        endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
        body: Buffer.from('x'),
        headers: {},
        timeoutMs: 2000,
        lookup: async () => [{ address: '142.250.79.10' }],
        requestImpl: mockRequestImpl as any,
      }),
    /Redirecionamento HTTP/,
  );
  assert.equal(capturedOpts.rejectUnauthorized, true);
  assert.equal(capturedOpts.servername, 'fcm.googleapis.com');
  assert.equal(typeof capturedOpts.lookup, 'function');
  capturedOpts.lookup('fcm.googleapis.com', {}, (_err: any, addr: string, fam: number) => {
    assert.equal(addr, '142.250.79.10');
    assert.equal(fam, 4);
  });
  capturedOpts.lookup('fcm.googleapis.com', { all: true }, (_err: any, list: Array<{ address: string; family: number }>) => {
    assert.deepEqual(list, [{ address: '142.250.79.10', family: 4 }]);
  });
});

test('MVP-16B policy & sanitization: strips query strings/tokens and detects assisted sessions', () => {
  assert.equal(sanitizeTargetPath('/orders?orderId=123&token=abc'), '/orders');
  assert.equal(sanitizeTargetPath('/kds?foo=bar'), '/kds');
  assert.equal(sanitizeTargetPath('/integrations/99food?x=1'), '/integrations/99food');
  assert.equal(sanitizeTargetPath('https://evil.com/phish'), '/orders');
  assert.equal(sanitizeTargetPath('//evil.com'), '/orders');
  assert.equal(sanitizeTargetPath('/unknown/secret', 'integration.degraded'), '/integrations');

  assert.equal(isAssistedUser({ isAssisted: true }), true);
  assert.equal(isAssistedUser({ userMetadata: { assisted_session_id: 's1' } }), true);
  assert.equal(isAssistedUser({ id: 'u1' }, { 'x-assistance-gateway-secret': 'sec' }), true);
  assert.equal(isAssistedUser({ id: 'u1' }), false);
});

function makeSupabaseMock(state: {
  subs?: any[];
  notifs?: any[];
  deliveries?: any[];
  membership?: any;
  membershipError?: any;
  store?: any;
  storeMembership?: any;
  subscription?: any;
  prefs?: any;
  platformUser?: any;
}) {
  const subs = state.subs ?? [];
  const notifs = state.notifs ?? [];
  const deliveries = state.deliveries ?? [];

  const chainFor = (table: string) => {
    const filters: Array<(r: any) => boolean> = [];
    let updatePatch: any = null;
    let op: 'select' | 'update' | 'upsert' = 'select';
    let upsertRows: any[] = [];
    let rangeWindow: [number, number] | null = null;

    const api: any = {
      select: () => api,
      upsert: (rows: any) => {
        op = 'upsert';
        upsertRows = Array.isArray(rows) ? rows : [rows];
        return api;
      },
      update: (patch: any) => {
        op = 'update';
        updatePatch = patch;
        return api;
      },
      eq: (k: string, v: any) => {
        filters.push((r) => r[k] === v);
        return api;
      },
      neq: (k: string, v: any) => {
        filters.push((r) => r[k] !== v);
        return api;
      },
      gt: (k: string, v: any) => {
        filters.push((r) => Date.parse(String(r[k])) > Date.parse(String(v)));
        return api;
      },
      gte: (k: string, v: any) => {
        filters.push((r) => String(r[k]) >= String(v));
        return api;
      },
      order: () => api,
      limit: () => api,
      range: (from: number, to: number) => {
        rangeWindow = [from, to];
        return api;
      },
      maybeSingle: async () => {
        if (table === 'platform_users') return { data: state.platformUser ?? null, error: null };
        if (table === 'tenant_memberships') {
          if (state.membershipError) return { data: null, error: state.membershipError };
          return { data: state.membership ?? null, error: null };
        }
        if (table === 'stores') return { data: state.store ?? { id: 's1', status: 'active' }, error: null };
        if (table === 'store_memberships') return { data: state.storeMembership ?? { id: 'sm1' }, error: null };
        if (table === 'subscriptions') {
          return {
            data:
              state.subscription ?? {
                id: 'sub-plan-1',
                status: 'active',
                plan_versions: { module_keys: ['catalog', 'orders', 'integrations'] },
              },
            error: null,
          };
        }
        if (table === 'user_operational_alert_preferences') return { data: state.prefs ?? null, error: null };
        if (table === 'web_push_subscriptions') {
          const rows = subs.filter((r) => filters.every((f) => f(r)));
          return { data: rows[0] ?? null, error: null };
        }
        if (table === 'operational_notifications') {
          const rows = notifs.filter((r) => filters.every((f) => f(r)));
          return { data: rows[0] ?? null, error: null };
        }
        return { data: null, error: null };
      },
      then: (resolve: any) => {
        if (table === 'web_push_subscriptions') {
          if (op === 'update') {
            const matched = subs.filter((r) => filters.every((f) => f(r)));
            for (const r of matched) Object.assign(r, updatePatch);
            return Promise.resolve({ data: matched, error: null }).then(resolve);
          }
          const matched = subs.filter((r) => filters.every((f) => f(r)));
          return Promise.resolve({ data: matched, error: null }).then(resolve);
        }
        if (table === 'web_push_deliveries') {
          if (op === 'update') {
            const matched = deliveries.filter((r) => filters.every((f) => f(r)));
            for (const r of matched) Object.assign(r, updatePatch);
            return Promise.resolve({ data: matched, error: null }).then(resolve);
          }
          if (op === 'upsert') {
            const inserted: any[] = [];
            for (const row of upsertRows) {
              if (!deliveries.some((d) => d.notification_id === row.notification_id && d.subscription_id === row.subscription_id)) {
                deliveries.push({ id: `del-${deliveries.length + 1}`, ...row });
                inserted.push(row);
              }
            }
            return Promise.resolve({ data: inserted, error: null }).then(resolve);
          }
        }
        if (table === 'operational_notifications') {
          const matched = notifs.filter((r) => filters.every((f) => f(r)));
          const sliced = rangeWindow ? matched.slice(rangeWindow[0], rangeWindow[1] + 1) : matched;
          return Promise.resolve({ data: sliced, error: null }).then(resolve);
        }
        return Promise.resolve({ data: [], error: null }).then(resolve);
      },
    };
    return api;
  };

  return {
    getAdminClient: () => ({
      from: chainFor,
      rpc: async (fn: string) => {
        if (fn === 'claim_web_push_deliveries') {
          const claimed = deliveries.filter((d) => d.status === 'pending').map((d) => ({
            ...d,
            status: 'processing',
            attempts: d.attempts + 1,
            lease_token: 'lease-1',
            lease_until: new Date(Date.now() + 30_000).toISOString(),
          }));
          for (const d of deliveries) {
            if (d.status === 'pending') {
              d.status = 'processing';
              d.attempts += 1;
              d.lease_token = 'lease-1';
              d.lease_until = new Date(Date.now() + 30_000).toISOString();
            }
          }
          return { data: claimed, error: null };
        }
        return { data: null, error: null };
      },
    }),
  };
}

test('MVP-16B service: blocks assisted sessions, handles transient DB errors without revoking, and fences stale attempts', async () => {
  const vapid = generateVapidKeys();
  const uaEcdh = createECDH('prime256v1');
  uaEcdh.generateKeys();
  const auth = randomBytes(16).toString('base64url');
  const p256dh = uaEcdh.getPublicKey().toString('base64url');
  const env = {
    WEB_PUSH_ENABLED: 'true',
    WEB_PUSH_WORKER_ENABLED: 'true',
    WEB_PUSH_VAPID_PUBLIC_KEY: vapid.publicKey,
    WEB_PUSH_VAPID_PRIVATE_KEY: vapid.privateKey,
  } as NodeJS.ProcessEnv;

  const svcAssisted = new WebPushService(makeSupabaseMock({}) as any);
  await assert.rejects(
    () =>
      svcAssisted.registerSubscription({
        tenantId: 't1',
        storeId: 's1',
        user: { id: 'u1', userMetadata: { assisted_session_id: 'sess-1' } },
        body: { endpoint: 'https://fcm.googleapis.com/fcm/send/1', keys: { p256dh, auth } },
      }),
    /Sessões assistidas/,
  );

  // Transient DB error must NOT revoke subscription; must schedule retry
  const sub1 = {
    id: 'sub-1',
    user_id: 'u1',
    tenant_id: 't1',
    store_id: 's1',
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
    p256dh,
    auth,
    status: 'active',
    generation: 1,
    categories: ['order.created'],
    failure_count: 0,
  };
  const deliv1 = {
    id: 'del-1',
    notification_id: 'n1',
    subscription_id: 'sub-1',
    subscription_generation: 1,
    tenant_id: 't1',
    store_id: 's1',
    event_type: 'order.created',
    status: 'pending',
    attempts: 0,
  };
  const notif1 = {
    id: 'n1',
    tenant_id: 't1',
    store_id: 's1',
    event_type: 'order.created',
    target_path: '/orders',
    operational_state: 'active',
    occurred_at: new Date().toISOString(),
  };

  const svcTransient = new WebPushService(
    makeSupabaseMock({
      subs: [sub1],
      notifs: [notif1],
      deliveries: [deliv1],
      membershipError: { message: 'connection timeout' },
    }) as any,
  );
  await svcTransient.processPendingBatch(async () => ({ status: 201 }), env);
  assert.equal(sub1.status, 'active', 'Transient DB error must NEVER revoke legitimate subscription');
  assert.equal(deliv1.status, 'pending');

  // Stale generation (concurrent re-subscribe) must NOT let 410 expire the newer subscription
  const subReRegistered = { ...sub1, generation: 2, status: 'active' };
  const delivOldGen = { ...deliv1, status: 'pending', attempts: 0, subscription_generation: 1 };
  const svcOldGen = new WebPushService(
    makeSupabaseMock({
      subs: [subReRegistered],
      notifs: [notif1],
      deliveries: [delivOldGen],
      membership: { status: 'active', roles: { code: 'owner' }, tenants: { status: 'active' } },
      prefs: { preferences: { browserNotificationsEnabled: true } },
    }) as any,
  );
  await svcOldGen.processPendingBatch(async () => ({ status: 410 }), env);
  assert.equal(subReRegistered.status, 'active');
  assert.equal(delivOldGen.status, 'skipped');

  // 429 Retry-After sets pending retry with next_attempt_at
  const delivRetry = { ...deliv1, status: 'pending', attempts: 0, subscription_generation: 1 };
  const subRetry = { ...sub1, status: 'active', generation: 1 };
  const svcRetry = new WebPushService(
    makeSupabaseMock({
      subs: [subRetry],
      notifs: [notif1],
      deliveries: [delivRetry],
      membership: { status: 'active', roles: { code: 'owner' }, tenants: { status: 'active' } },
      prefs: { preferences: { browserNotificationsEnabled: true } },
    }) as any,
  );
  await svcRetry.processPendingBatch(async () => ({ status: 429, retryAfterSeconds: 60 }), env);
  assert.equal(delivRetry.status, 'pending');
  assert.equal(subRetry.failure_count, 1);

  // Driver role only receives order.ready when assignedDriverId === userId
  const delivDriver = { ...deliv1, status: 'pending', attempts: 0, event_type: 'order.ready', subscription_generation: 1 };
  const subDriver = { ...sub1, status: 'active', generation: 1, categories: ['order.ready'] };
  const notifDriverOther = { ...notif1, event_type: 'order.ready', metadata_sanitized: { assignedDriverId: 'other-driver' } };
  let transportCalled = false;
  const svcDriver = new WebPushService(
    makeSupabaseMock({
      subs: [subDriver],
      notifs: [notifDriverOther],
      deliveries: [delivDriver],
      membership: { status: 'active', roles: { code: 'driver' }, tenants: { status: 'active' } },
      prefs: { preferences: { browserNotificationsEnabled: true } },
    }) as any,
  );
  await svcDriver.processPendingBatch(async () => {
    transportCalled = true;
    return { status: 201 };
  }, env);
  assert.equal(transportCalled, false);
  assert.equal(delivDriver.status, 'skipped');
});

test('MVP-16B recovery: paginates beyond 50 eligible notifications across cycles without starving later items', async () => {
  const vapid = generateVapidKeys();
  const uaEcdh = createECDH('prime256v1');
  uaEcdh.generateKeys();
  const auth = randomBytes(16).toString('base64url');
  const p256dh = uaEcdh.getPublicKey().toString('base64url');
  const env = {
    WEB_PUSH_ENABLED: 'true',
    WEB_PUSH_WORKER_ENABLED: 'true',
    WEB_PUSH_VAPID_PUBLIC_KEY: vapid.publicKey,
    WEB_PUSH_VAPID_PRIVATE_KEY: vapid.privateKey,
  } as NodeJS.ProcessEnv;

  const baseMs = Date.now();
  const notifs = Array.from({ length: 65 }, (_, idx) => ({
    id: `notif-${idx + 1}`,
    tenant_id: 't1',
    store_id: 's1',
    event_type: 'order.created',
    origin: 'storefront',
    priority: 'high',
    title: 'Novo',
    message: 'Msg',
    target_path: '/orders',
    idempotency_key: `k-${idx + 1}`,
    operational_state: 'active',
    occurred_at: new Date(baseMs - (65 - idx) * 1000).toISOString(),
    created_at: new Date(baseMs - (65 - idx) * 1000).toISOString(),
  }));
  const sub = {
    id: 'sub-1',
    user_id: 'u1',
    tenant_id: 't1',
    store_id: 's1',
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
    p256dh,
    auth,
    status: 'active',
    generation: 1,
    categories: ['order.created'],
    failure_count: 0,
  };
  const deliveries: any[] = [];
  const svc = new WebPushService(
    makeSupabaseMock({ subs: [sub], notifs, deliveries }) as any,
  );

  const count1 = await svc.recoverMissedNotifications(baseMs, env);
  assert.equal(count1, 65, 'Must recover all 65 notifications across pages (> 50)');
  assert.equal(deliveries.length, 65);

  // Add a 66th notification and run a second cycle -> recovers only the new one
  notifs.push({
    id: 'notif-66',
    tenant_id: 't1',
    store_id: 's1',
    event_type: 'order.created',
    origin: 'storefront',
    priority: 'high',
    title: 'Novo',
    message: 'Msg',
    target_path: '/orders',
    idempotency_key: 'k-66',
    operational_state: 'active',
    occurred_at: new Date(baseMs + 1000).toISOString(),
    created_at: new Date(baseMs + 1000).toISOString(),
  });
  const count2 = await svc.recoverMissedNotifications(baseMs + 2000, env);
  assert.equal(count2, 1);
  assert.equal(deliveries.length, 66);
});

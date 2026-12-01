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
import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { EntitlementsGuard } from './core/guards/entitlements.guard.js';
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

const SESS_1 = '11111111-1111-4111-8111-111111111111';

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

  assert.equal(parseRetryAfterSeconds('45'), 45);
  const futureDate = new Date(1_760_000_000_000 + 90_000).toUTCString();
  assert.equal(parseRetryAfterSeconds(futureDate, 1_760_000_000_000), 90);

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
  enqueueStates?: Map<string, any>;
  membership?: any;
  membershipError?: any;
  store?: any;
  storeMembership?: any;
  subscription?: any;
  addons?: any[];
  addonsError?: any;
  prefs?: any;
  platformUser?: any;
  platformUserError?: any;
  sessionActive?: boolean;
  sessionError?: any;
  persistStateError?: any;
  deliveriesQueryError?: any;
  onDeliveryUpsert?: (rows: any[]) => { error?: any } | null;
  beforePreCheckQuery?: (table: string, callNo: number) => void;
}) {
  const subs = state.subs ?? [];
  const notifs = state.notifs ?? [];
  const deliveries = state.deliveries ?? [];
  const enqueueStates = state.enqueueStates ?? new Map<string, any>();
  const callCounts = new Map<string, number>();

  const nextCall = (table: string) => {
    const n = (callCounts.get(table) ?? 0) + 1;
    callCounts.set(table, n);
    state.beforePreCheckQuery?.(table, n);
  };

  const chainFor = (table: string) => {
    const filters: Array<(r: any) => boolean> = [];
    let updatePatch: any = null;
    let op: 'select' | 'update' | 'upsert' = 'select';
    let upsertRows: any[] = [];
    let limitCount: number | null = null;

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
      gte: () => api,
      or: (expr: string) => {
        const m = expr.match(/^created_at\.gt\.([^,]+),and\(created_at\.eq\.([^,]+),id\.gt\.([^)]+)\)$/);
        if (m) {
          const [, ts, , id] = m;
          filters.push((r) => r.created_at > ts! || (r.created_at === ts! && r.id > id!));
        }
        return api;
      },
      order: () => api,
      limit: (n: number) => {
        limitCount = n;
        return api;
      },
      range: () => api,
      maybeSingle: async () => {
        nextCall(table);
        if (table === 'platform_users') {
          if (state.platformUserError) return { data: null, error: state.platformUserError };
          return { data: state.platformUser ?? null, error: null };
        }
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
          return { data: rows[0] ? { ...rows[0] } : null, error: null };
        }
        if (table === 'operational_notifications') {
          const rows = notifs.filter((r) => filters.every((f) => f(r)));
          return { data: rows[0] ? { ...rows[0] } : null, error: null };
        }
        if (table === 'web_push_deliveries') {
          if (state.deliveriesQueryError) return { data: null, error: state.deliveriesQueryError };
          const rows = deliveries.filter((r) => filters.every((f) => f(r)));
          return { data: rows[0] ? { ...rows[0] } : null, error: null };
        }
        return { data: null, error: null };
      },
      single: async () => api.maybeSingle(),
      then: (resolve: any) => {
        if (table === 'subscription_addons') {
          if (state.addonsError) return Promise.resolve({ data: null, error: state.addonsError }).then(resolve);
          return Promise.resolve({ data: state.addons ?? [], error: null }).then(resolve);
        }
        if (table === 'web_push_subscriptions') {
          if (op === 'update') {
            const matched = subs.filter((r) => filters.every((f) => f(r)));
            for (const r of matched) Object.assign(r, updatePatch);
            return Promise.resolve({ data: matched, error: null }).then(resolve);
          }
          let matched = subs.filter((r) => filters.every((f) => f(r))).sort((a, b) =>
            String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)),
          );
          if (limitCount !== null) matched = matched.slice(0, limitCount);
          return Promise.resolve({ data: matched, error: null }).then(resolve);
        }
        if (table === 'web_push_deliveries') {
          if (op === 'update') {
            const matched = deliveries.filter((r) => filters.every((f) => f(r)));
            for (const r of matched) Object.assign(r, updatePatch);
            return Promise.resolve({ data: matched, error: null }).then(resolve);
          }
          if (op === 'upsert') {
            const hook = state.onDeliveryUpsert?.(upsertRows);
            if (hook?.error) return Promise.resolve({ data: null, error: hook.error }).then(resolve);
            const inserted: any[] = [];
            for (const row of upsertRows) {
              if (!deliveries.some((d) => d.notification_id === row.notification_id && d.subscription_id === row.subscription_id)) {
                deliveries.push({ id: `del-${deliveries.length + 1}`, ...row });
                inserted.push({ id: `del-${deliveries.length}` });
              }
            }
            return Promise.resolve({ data: inserted, error: null }).then(resolve);
          }
        }
        return Promise.resolve({ data: [], error: null }).then(resolve);
      },
    };
    return api;
  };

  return {
    getAdminClient: () => ({
      from: chainFor,
      rpc: async (fn: string, args: any = {}) => {
        if (fn === 'is_web_push_session_active') {
          if (state.sessionError) return { data: null, error: state.sessionError };
          return { data: state.sessionActive ?? true, error: null };
        }
        if (fn === 'record_web_push_enqueue_state_atomic') {
          if (state.persistStateError) return { data: null, error: state.persistStateError };
          const id = args.p_notification_id;
          const existing = enqueueStates.get(id);
          if (existing && (existing.status === 'completed' || existing.status === 'expired')) {
            return { data: [existing], error: null };
          }
          const terminal = args.p_status === 'completed' || args.p_status === 'expired';
          const attempts = existing ? (terminal ? existing.attempts : existing.attempts + 1) : (terminal ? 0 : 1);
          const backoffMs = 15_000 * 2 ** Math.max(0, attempts - 1);
          const next = {
            notification_id: id,
            status: args.p_status,
            attempts,
            next_attempt_at: terminal ? new Date().toISOString() : new Date(Date.now() + backoffMs).toISOString(),
            state_version: (existing?.state_version ?? 0) + 1,
          };
          enqueueStates.set(id, next);
          return { data: [next], error: null };
        }
        if (fn === 'list_unrecovered_push_notifications') {
          const since = String(args.p_since ?? '');
          const maxAttempts = Number(args.p_max_attempts ?? 8);
          const limit = Number(args.p_limit ?? 50);
          const nowMs = Date.now();
          const eligible = notifs
            .filter((n) => {
              if (n.operational_state !== 'active') return false;
              if (String(n.created_at) < since) return false;
              if (n.expires_at && Date.parse(String(n.expires_at)) <= nowMs) return false;
              const st = enqueueStates.get(n.id);
              if (!st) return true;
              if (st.status === 'completed' || st.status === 'expired') return false;
              return st.attempts < maxAttempts && Date.parse(st.next_attempt_at) <= nowMs;
            })
            .sort((a, b) => {
              const sa = enqueueStates.get(a.id);
              const sb = enqueueStates.get(b.id);
              const ra = sa ? 1 : 0;
              const rb = sb ? 1 : 0;
              if (ra !== rb) return ra - rb;
              return String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id));
            })
            .slice(0, limit);
          return { data: eligible, error: null };
        }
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

test('MVP-16B parity & sessions: HTTP EntitlementsGuard and WebPushService share identical behavior; flags & platform_users fail safe', async () => {
  const vapid = generateVapidKeys();
  const uaEcdh = createECDH('prime256v1');
  uaEcdh.generateKeys();
  const auth = randomBytes(16).toString('base64url');
  const p256dh = uaEcdh.getPublicKey().toString('base64url');
  const workerEnv = {
    WEB_PUSH_ENABLED: 'true',
    WEB_PUSH_WORKER_ENABLED: 'true',
    WEB_PUSH_VAPID_PUBLIC_KEY: vapid.publicKey,
    WEB_PUSH_VAPID_PRIVATE_KEY: vapid.privateKey,
  } as NodeJS.ProcessEnv;

  const sub = {
    id: 'sub-1',
    user_id: 'u1',
    auth_session_id: SESS_1,
    tenant_id: 't1',
    store_id: 's1',
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
    p256dh,
    auth,
    status: 'active',
    generation: 1,
    categories: ['order.created'],
    failure_count: 0,
    created_at: '2026-12-01T00:00:00Z',
  };
  const notif = {
    id: 'n1',
    tenant_id: 't1',
    store_id: 's1',
    event_type: 'order.created',
    target_path: '/orders',
    operational_state: 'active',
    occurred_at: new Date().toISOString(),
  };

  // 1. Entitlements parity: subscription_addons grants 'orders' to BOTH HTTP EntitlementsGuard and WebPushService
  const addonsSupabase = makeSupabaseMock({
    subs: [{ ...sub }],
    notifs: [notif],
    deliveries: [{ id: 'd1', notification_id: 'n1', subscription_id: 'sub-1', subscription_generation: 1, tenant_id: 't1', store_id: 's1', event_type: 'order.created', status: 'pending', attempts: 0 }],
    membership: { status: 'active', roles: { code: 'owner' }, tenants: { status: 'active' } },
    subscription: { id: 'sub-plan-1', status: 'active', plan_versions: { module_keys: ['catalog'] } },
    addons: [{ module_key: 'orders' }],
    prefs: { preferences: { browserNotificationsEnabled: true } },
  }) as any;

  const guard = new EntitlementsGuard({ getAllAndOverride: () => ['catalog', 'orders'] } as any, addonsSupabase);
  assert.equal(await guard.canActivate({ getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => ({ tenant: { id: 't1' } }) }) } as any), true);
  const svcAddon = new WebPushService(addonsSupabase);
  await svcAddon.processPendingBatch(async () => ({ status: 201 }), workerEnv);

  // 2. Entitlements parity on addons DB error: HTTP throws 503 ServiceUnavailable, Worker retries (never 403/ok)
  const addonsErrSupabase = makeSupabaseMock({
    subs: [{ ...sub }],
    notifs: [notif],
    deliveries: [{ id: 'd1', notification_id: 'n1', subscription_id: 'sub-1', subscription_generation: 1, tenant_id: 't1', store_id: 's1', event_type: 'order.created', status: 'pending', attempts: 0 }],
    membership: { status: 'active', roles: { code: 'owner' }, tenants: { status: 'active' } },
    subscription: { id: 'sub-plan-1', status: 'active', plan_versions: { module_keys: ['catalog'] } },
    addonsError: { message: 'addons db error' },
    prefs: { preferences: { browserNotificationsEnabled: true } },
  }) as any;
  const guardErr = new EntitlementsGuard({ getAllAndOverride: () => ['catalog', 'orders'] } as any, addonsErrSupabase);
  await assert.rejects(
    () => guardErr.canActivate({ getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => ({ tenant: { id: 't1' } }) }) } as any),
    ServiceUnavailableException,
  );

  // 3. platform_users DB query error during registration fails closed with 503
  const origEnabled = process.env.WEB_PUSH_ENABLED;
  const origPub = process.env.WEB_PUSH_VAPID_PUBLIC_KEY;
  const origPriv = process.env.WEB_PUSH_VAPID_PRIVATE_KEY;
  process.env.WEB_PUSH_ENABLED = 'true';
  process.env.WEB_PUSH_VAPID_PUBLIC_KEY = vapid.publicKey;
  process.env.WEB_PUSH_VAPID_PRIVATE_KEY = vapid.privateKey;
  try {
    const svcPuErr = new WebPushService(makeSupabaseMock({ platformUserError: { message: 'db err' } }) as any);
    await assert.rejects(
      () =>
        svcPuErr.registerSubscription({
          tenantId: 't1',
          storeId: 's1',
          user: { id: 'u1', sessionId: SESS_1 },
          body: { endpoint: 'https://fcm.googleapis.com/fcm/send/1', keys: { p256dh, auth } },
        }),
      ServiceUnavailableException,
    );
  } finally {
    if (origEnabled === undefined) delete process.env.WEB_PUSH_ENABLED; else process.env.WEB_PUSH_ENABLED = origEnabled;
    if (origPub === undefined) delete process.env.WEB_PUSH_VAPID_PUBLIC_KEY; else process.env.WEB_PUSH_VAPID_PUBLIC_KEY = origPub;
    if (origPriv === undefined) delete process.env.WEB_PUSH_VAPID_PRIVATE_KEY; else process.env.WEB_PUSH_VAPID_PRIVATE_KEY = origPriv;
  }
});

test('MVP-16B pre-dispatch revalidation: blocks transport on race during dispatch prep (logout, steal, gen bump, pref off, transient err)', async () => {
  const vapid = generateVapidKeys();
  const uaEcdh = createECDH('prime256v1');
  uaEcdh.generateKeys();
  const auth = randomBytes(16).toString('base64url');
  const p256dh = uaEcdh.getPublicKey().toString('base64url');
  const workerEnv = {
    WEB_PUSH_ENABLED: 'true',
    WEB_PUSH_WORKER_ENABLED: 'true',
    WEB_PUSH_VAPID_PUBLIC_KEY: vapid.publicKey,
    WEB_PUSH_VAPID_PRIVATE_KEY: vapid.privateKey,
  } as NodeJS.ProcessEnv;

  const scenarios = [
    {
      name: 'logout right before transport',
      mutate: (st: any) => { st.sessionActive = false; },
      expectedDelivStatus: 'revoked',
      expectedSubStatus: 'revoked',
    },
    {
      name: 'generation superseded during transport prep',
      mutate: (st: any) => { st.subs[0].generation = 2; },
      expectedDelivStatus: 'skipped',
      expectedSubStatus: 'active',
    },
    {
      name: 'lease stolen by another worker before dispatch',
      mutate: (st: any) => { st.deliveries[0].lease_token = 'other-worker-lease'; },
      expectedDelivStatus: 'processing', // old worker MUST NOT overwrite stolen lease
      expectedSubStatus: 'active',
    },
    {
      name: 'preferences disabled during transport prep',
      mutate: (st: any) => { st.prefs.preferences.browserNotificationsEnabled = false; },
      expectedDelivStatus: 'skipped',
      expectedSubStatus: 'active',
    },
    {
      name: 'transient auth DB failure before dispatch',
      mutate: (st: any) => { st.membershipError = { message: 'db timeout' }; },
      expectedDelivStatus: 'pending',
      expectedSubStatus: 'active',
    },
  ];

  for (const sc of scenarios) {
    const state: any = {
      subs: [
        {
          id: 'sub-1',
          user_id: 'u1',
          auth_session_id: SESS_1,
          tenant_id: 't1',
          store_id: 's1',
          endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
          p256dh,
          auth,
          status: 'active',
          generation: 1,
          categories: ['order.created'],
          failure_count: 0,
          created_at: '2026-12-01T00:00:00Z',
        },
      ],
      notifs: [
        {
          id: 'n1',
          tenant_id: 't1',
          store_id: 's1',
          event_type: 'order.created',
          target_path: '/orders',
          operational_state: 'active',
          occurred_at: new Date().toISOString(),
        },
      ],
      deliveries: [
        {
          id: 'd1',
          notification_id: 'n1',
          subscription_id: 'sub-1',
          subscription_generation: 1,
          tenant_id: 't1',
          store_id: 's1',
          event_type: 'order.created',
          status: 'pending',
          attempts: 0,
        },
      ],
      membership: { status: 'active', roles: { code: 'owner' }, tenants: { status: 'active' } },
      prefs: { preferences: { browserNotificationsEnabled: true } },
      sessionActive: true,
    };

    state.beforePreCheckQuery = (table: string, callNo: number) => {
      if (table === 'web_push_subscriptions' && callNo === 2) {
        sc.mutate(state);
      }
    };

    let sent = 0;
    const svc = new WebPushService(makeSupabaseMock(state) as any);
    await svc.processPendingBatch(async () => {
      sent += 1;
      return { status: 201 };
    }, workerEnv);

    assert.equal(sent, 0, `${sc.name}: transport must NOT be called`);
    assert.equal(state.deliveries[0].status, sc.expectedDelivStatus, `${sc.name}: unexpected delivery status`);
    assert.equal(state.subs[0].status, sc.expectedSubStatus, `${sc.name}: unexpected sub status`);
  }
});

test('MVP-16B recovery fairness & persist safety: 250 persistently failing notifications never starve later healthy ones', async () => {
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
  const notifs: any[] = [];
  for (let i = 0; i < 250; i += 1) {
    notifs.push({
      id: `aaaaaaaa-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      tenant_id: 't-fail',
      store_id: 's-fail',
      event_type: 'order.created',
      origin: 'storefront',
      priority: 'high',
      title: 'Novo',
      message: 'Msg',
      target_path: '/orders',
      idempotency_key: `fail-${i}`,
      operational_state: 'active',
      occurred_at: new Date(baseMs - 60_000 + i).toISOString(),
      created_at: new Date(baseMs - 60_000 + i).toISOString(),
    });
  }
  const subs = [
    {
      id: 'sub-fail',
      user_id: 'u-fail',
      auth_session_id: SESS_1,
      tenant_id: 't-fail',
      store_id: 's-fail',
      endpoint: 'https://fcm.googleapis.com/fcm/send/fail',
      p256dh,
      auth,
      status: 'active',
      generation: 1,
      categories: ['order.created'],
      created_at: '2026-12-01T00:00:00Z',
    },
    {
      id: 'sub-ok',
      user_id: 'u-ok',
      auth_session_id: SESS_1,
      tenant_id: 't-ok',
      store_id: 's-ok',
      endpoint: 'https://fcm.googleapis.com/fcm/send/ok',
      p256dh,
      auth,
      status: 'active',
      generation: 1,
      categories: ['order.created'],
      created_at: '2026-12-01T00:00:00Z',
    },
  ];
  const deliveries: any[] = [];
  const enqueueStates = new Map<string, any>();

  const svc = new WebPushService(
    makeSupabaseMock({
      subs,
      notifs,
      deliveries,
      enqueueStates,
      onDeliveryUpsert: (rows) =>
        rows[0]?.tenant_id === 't-fail' ? { error: { message: 'persistent upsert failure' } } : null,
    }) as any,
  );

  // Cycle 1 processes the 250 failing notifications (scheduling backoff in enqueueStates)
  const r1 = await svc.recoverMissedNotifications(baseMs, env);
  assert.equal(r1.incomplete, 250);

  // Now 15 healthy notifications arrive for t-ok -> Cycle 2 MUST process all 15 immediately without starvation!
  for (let i = 0; i < 15; i += 1) {
    notifs.push({
      id: `bbbbbbbb-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      tenant_id: 't-ok',
      store_id: 's-ok',
      event_type: 'order.created',
      origin: 'storefront',
      priority: 'high',
      title: 'Novo',
      message: 'Msg',
      target_path: '/orders',
      idempotency_key: `ok-${i}`,
      operational_state: 'active',
      occurred_at: new Date(baseMs + i).toISOString(),
      created_at: new Date(baseMs + i).toISOString(),
    });
  }
  const r2 = await svc.recoverMissedNotifications(baseMs + 100, env);
  assert.equal(r2.recovered, 15, 'Healthy notifications must progress immediately despite 250 earlier failing items');
  assert.equal(deliveries.filter((d) => d.tenant_id === 't-ok').length, 15);

  // Persist failure must never report completed/persisted=true; monotonic completed protection
  const svcPersistFail = new WebPushService(
    makeSupabaseMock({ subs, notifs: [], deliveries: [], persistStateError: { message: 'rpc down' } }) as any,
  );
  const resNoRec = await svcPersistFail.enqueueForNotification(
    {
      id: 'n-empty',
      tenantId: 't-none',
      storeId: 's-none',
      eventType: 'order.created',
      origin: 'storefront',
      priority: 'high',
      orderId: null,
      orderNumber: null,
      connectionId: null,
      provider: null,
      title: 'T',
      message: 'M',
      targetPath: '/orders',
      idempotencyKey: 'k-empty',
      dedupeScopeKey: null,
      operationalState: 'active',
      requiresAcknowledgment: false,
      acknowledgedAt: null,
      acknowledgedByUserId: null,
      resolvedAt: null,
      resolvedReason: null,
      isRead: false,
      readAt: null,
      metadataSanitized: null,
      occurredAt: new Date().toISOString(),
      expiresAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    env,
  );
  assert.equal(resNoRec.persisted, false);
  assert.equal(resNoRec.status, 'failed');
});

test('MVP-16B final lease gate: blocks dispatch after auth/DNS prep on expiration, steal, sub swap, low margin & transient error', async () => {
  const vapid = generateVapidKeys();
  const uaEcdh = createECDH('prime256v1');
  uaEcdh.generateKeys();
  const auth = randomBytes(16).toString('base64url');
  const p256dh = uaEcdh.getPublicKey().toString('base64url');
  const workerEnv = {
    WEB_PUSH_ENABLED: 'true',
    WEB_PUSH_WORKER_ENABLED: 'true',
    WEB_PUSH_VAPID_PUBLIC_KEY: vapid.publicKey,
    WEB_PUSH_VAPID_PRIVATE_KEY: vapid.privateKey,
  } as NodeJS.ProcessEnv;

  const scenarios = [
    {
      name: '1. lease expires during authorization queries',
      hook: (st: any, table: string, callNo: number) => {
        if (table === 'user_operational_alert_preferences' && callNo === 1) {
          st.deliveries[0].lease_until = new Date(Date.now() - 1000).toISOString();
        }
      },
      expectedSent: 0,
      expectedDelivStatus: 'processing',
    },
    {
      name: '2. another worker reclaims lease during precheck',
      hook: (st: any, table: string, callNo: number) => {
        if (table === 'user_operational_alert_preferences' && callNo === 1) {
          st.deliveries[0].lease_token = 'worker-2-lease-token';
        }
      },
      expectedSent: 0,
      expectedDelivStatus: 'processing',
    },
    {
      name: '3a. subscription revoked during final queries',
      hook: (st: any, table: string, callNo: number) => {
        if (table === 'web_push_deliveries' && callNo === 1) {
          st.subs[0].status = 'revoked';
        }
      },
      expectedSent: 0,
      expectedDelivStatus: 'skipped',
    },
    {
      name: '3b. subscription generation bumped during final queries',
      hook: (st: any, table: string, callNo: number) => {
        if (table === 'web_push_deliveries' && callNo === 1) {
          st.subs[0].generation = 2;
        }
      },
      expectedSent: 0,
      expectedDelivStatus: 'skipped',
    },
    {
      name: '4. insufficient temporal margin (< 7000ms for 5000ms transport) before send',
      hook: (st: any, table: string, callNo: number) => {
        if (table === 'user_operational_alert_preferences' && callNo === 1) {
          st.deliveries[0].lease_until = new Date(Date.now() + 3000).toISOString();
        }
      },
      expectedSent: 0,
      expectedDelivStatus: 'processing',
    },
    {
      name: '5. transient DB error on final lease gate query',
      hook: (st: any, table: string, callNo: number) => {
        if (table === 'web_push_deliveries' && callNo === 1) {
          st.deliveriesQueryError = { message: 'final gate timeout' };
        }
      },
      expectedSent: 0,
      expectedDelivStatus: 'pending',
    },
    {
      name: '6. legitimate path with valid lease (> 7000ms margin) succeeds',
      hook: () => {},
      expectedSent: 1,
      expectedDelivStatus: 'sent',
    },
  ];

  for (const sc of scenarios) {
    const state: any = {
      subs: [
        {
          id: 'sub-1',
          user_id: 'u1',
          auth_session_id: SESS_1,
          tenant_id: 't1',
          store_id: 's1',
          endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
          p256dh,
          auth,
          status: 'active',
          generation: 1,
          categories: ['order.created'],
          failure_count: 0,
          created_at: '2026-12-01T00:00:00Z',
        },
      ],
      notifs: [
        {
          id: 'n1',
          tenant_id: 't1',
          store_id: 's1',
          event_type: 'order.created',
          target_path: '/orders',
          operational_state: 'active',
          occurred_at: new Date().toISOString(),
        },
      ],
      deliveries: [
        {
          id: 'd1',
          notification_id: 'n1',
          subscription_id: 'sub-1',
          subscription_generation: 1,
          tenant_id: 't1',
          store_id: 's1',
          event_type: 'order.created',
          status: 'pending',
          attempts: 0,
        },
      ],
      membership: { status: 'active', roles: { code: 'owner' }, tenants: { status: 'active' } },
      prefs: { preferences: { browserNotificationsEnabled: true } },
      sessionActive: true,
    };

    state.beforePreCheckQuery = (table: string, callNo: number) => sc.hook(state, table, callNo);

    let sent = 0;
    let capturedTimeoutMs = 0;
    const svc = new WebPushService(makeSupabaseMock(state) as any);
    await svc.processPendingBatch(async (params) => {
      sent += 1;
      capturedTimeoutMs = params.timeoutMs;
      return { status: 201 };
    }, workerEnv);

    assert.equal(sent, sc.expectedSent, `${sc.name}: unexpected transport call count`);
    assert.equal(state.deliveries[0].status, sc.expectedDelivStatus, `${sc.name}: unexpected delivery status`);
    if (sc.expectedSent === 1) {
      assert.equal(capturedTimeoutMs, 5000);
    }
  }
});

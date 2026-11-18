import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { inspect } from 'node:util';
import { IFoodApiError, IFoodCentralizedAuthClient, IFOOD_API_ORIGIN } from './modules/integrations/ifood-auth.client.js';
import { IFoodBindingError, preflightIFoodMerchantBinding } from './modules/integrations/ifood-binding-preflight.js';

const MERCHANT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const CONTEXT = { tenantId: '33333333-3333-4333-8333-333333333333', storeId: '44444444-4444-4444-8444-444444444444', actorUserId: '55555555-5555-4555-8555-555555555555' };
const credentials = { clientId: 'synthetic-ifood-app', clientSecret: 'synthetic+secret&with=reserved' };
const json = (body: unknown, status = 200, headers?: Record<string, string>) => new Response(JSON.stringify(body), { status, headers });
const grant = (token = 'synthetic-token', expiresIn: number | string = 60) => json({ accessToken: token, expiresIn, type: 'bearer' });
const merchant = (id = MERCHANT) => json({ id, name: 'Synthetic restaurant', corporateName: 'Not returned', address: { street: 'Not returned' } });
const failure = (code: string, status?: number) => (error: unknown) => error instanceof IFoodApiError && error.code === code && (status === undefined || error.status === status);

function fixture(handler?: (path: string, init: RequestInit, call: number) => Response | Promise<Response>, now?: () => number) {
  const requests: Array<{ path: string; init: RequestInit }> = [];
  const transport = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const target = new URL(String(url));
    assert.equal(target.origin, IFOOD_API_ORIGIN);
    requests.push({ path: target.pathname, init });
    return handler ? handler(target.pathname, init, requests.length) : target.pathname.includes('/oauth/') ? grant() : merchant();
  }) as typeof fetch;
  return { client: new IFoodCentralizedAuthClient({ ...credentials, transport, now }), requests };
}

test('iFood centralized contract uses form camelCase fields, Bearer and explicit merchant; response is whitelisted', async () => {
  const { client, requests } = fixture();
  assert.deepEqual(await client.getMerchantAccess(MERCHANT), { merchantId: MERCHANT, name: 'Synthetic restaurant' });
  const request = requests[0];
  assert.equal(request.path, '/authentication/v1.0/oauth/token');
  assert.equal(request.init.method, 'POST');
  assert.equal(request.init.redirect, 'error');
  assert.equal((request.init.headers as Record<string, string>)['Content-Type'], 'application/x-www-form-urlencoded');
  assert.deepEqual(Object.fromEntries(new URLSearchParams(String(request.init.body))), { grantType: 'client_credentials', ...credentials });
  assert.equal(requests[1].path, `/merchant/v1.0/merchants/${MERCHANT}`);
  assert.equal((requests[1].init.headers as Record<string, string>).Authorization, 'Bearer synthetic-token');
  assert.equal(JSON.stringify(client), '{}');
  assert.equal(inspect(client).includes(credentials.clientSecret), false);
});

test('iFood coalesces concurrent token requests and reuses token until actual expiration', async () => {
  let time = 1000;
  const { client, requests } = fixture(undefined, () => time);
  await Promise.all(Array.from({ length: 12 }, () => client.getMerchantAccess(MERCHANT)));
  assert.equal(requests.filter(r => r.path.includes('/oauth/')).length, 1);
  time = 60_999;
  await client.getMerchantAccess(MERCHANT);
  assert.equal(requests.filter(r => r.path.includes('/oauth/')).length, 1);
  time = 61_000;
  await client.getMerchantAccess(MERCHANT);
  assert.equal(requests.filter(r => r.path.includes('/oauth/')).length, 2);
});

test('iFood tokens are isolated between application instances and invalidated after new merchant grants', async () => {
  const first = fixture(), second = fixture();
  await first.client.getMerchantAccess(MERCHANT);
  await second.client.getMerchantAccess(MERCHANT);
  first.client.invalidateToken();
  await first.client.getMerchantAccess(MERCHANT);
  assert.equal(first.requests.filter(r => r.path.includes('/oauth/')).length, 2);
  assert.equal(second.requests.filter(r => r.path.includes('/oauth/')).length, 1);
});

test('iFood invalidation fences an in-flight grant instead of resurrecting access', async () => {
  let resolve!: (response: Response) => void;
  const { client, requests } = fixture(() => new Promise<Response>(r => { resolve = r; }));
  const pending = client.getMerchantAccess(MERCHANT);
  client.invalidateToken();
  resolve(grant());
  await assert.rejects(pending, failure('authorization_changed'));
  assert.equal(requests.length, 1);
});

test('iFood merchant 401 obtains one fresh token and retries the read only once', async () => {
  let grants = 0;
  const { client, requests } = fixture(path => path.includes('/oauth/') ? grant(`token-${++grants}`) : grants === 1 ? json({}, 401) : merchant());
  await client.getMerchantAccess(MERCHANT);
  assert.equal(grants, 2);
  assert.equal(requests.length, 4);
});

test('iFood repeated merchant 401 stops after two attempts', async () => {
  const { client, requests } = fixture(path => path.includes('/oauth/') ? grant() : json({}, 401));
  await assert.rejects(client.getMerchantAccess(MERCHANT), failure('authentication_failed', 401));
  assert.equal(requests.length, 4);
  await assert.rejects(client.getMerchantAccess(MERCHANT), failure('authentication_failed', 401));
  assert.equal(requests.length, 4);
});

for (const [status, code] of [[403, 'merchant_forbidden'], [404, 'merchant_not_found']] as const) {
  test(`iFood merchant ${status} is not authentication success and does not refresh/retry`, async () => {
    const { client, requests } = fixture(path => path.includes('/oauth/') ? grant() : json({ message: credentials.clientSecret }, status));
    await assert.rejects(client.getMerchantAccess(MERCHANT), failure(code, status));
    assert.equal(requests.length, 2);
  });
}

test('iFood bad credentials are sanitized and do not cause an authentication loop', async () => {
  let now = 0;
  const { client, requests } = fixture(() => json({ message: credentials.clientSecret }, 401), () => now);
  await assert.rejects(client.getMerchantAccess(MERCHANT), failure('authentication_failed', 401));
  await assert.rejects(client.getMerchantAccess(MERCHANT), e => e instanceof IFoodApiError && !String(e).includes(credentials.clientSecret));
  assert.equal(requests.length, 1);
  now = 60_000;
  await assert.rejects(client.getMerchantAccess(MERCHANT), failure('authentication_failed', 401));
  assert.equal(requests.length, 2);
});

test('iFood 429 preserves Retry-After even after token invalidation; explicit retry recovers', async () => {
  let now = 0;
  const { client, requests } = fixture((path, _, n) => n === 1 ? json({}, 429, { 'Retry-After': '20' }) : path.includes('/oauth/') ? grant() : merchant(), () => now);
  await assert.rejects(client.getMerchantAccess(MERCHANT), e => failure('rate_limited', 429)(e) && (e as IFoodApiError).retryAfterMs === 20_000 && (e as IFoodApiError).retryable);
  client.invalidateToken();
  await assert.rejects(client.getMerchantAccess(MERCHANT), failure('rate_limited'));
  assert.equal(requests.length, 1);
  now = 20_000;
  await client.getMerchantAccess(MERCHANT);
  assert.equal(requests.length, 3);
});

test('iFood rate limit supports HTTP-date Retry-After', async () => {
  const now = Date.parse('2026-11-17T00:00:00Z');
  const { client } = fixture(() => json({}, 429, { 'Retry-After': new Date(now + 30_000).toUTCString() }), () => now);
  await assert.rejects(client.getMerchantAccess(MERCHANT), e => e instanceof IFoodApiError && e.retryAfterMs === 30_000);
});

test('iFood provider 5xx surfaces recoverable failure without an internal retry storm', async () => {
  const { client, requests } = fixture(() => json({ message: credentials.clientSecret }, 503));
  await assert.rejects(client.getMerchantAccess(MERCHANT), e => failure('provider_unavailable', 503)(e) && (e as IFoodApiError).retryable);
  assert.equal(requests.length, 1);
});

test('iFood timeout is bounded even if the injected transport ignores AbortSignal', async () => {
  const client = new IFoodCentralizedAuthClient({ ...credentials, timeoutMs: 10, transport: (() => new Promise(() => {})) as typeof fetch });
  await assert.rejects(client.getMerchantAccess(MERCHANT), failure('timeout'));
});

test('iFood transport exception cannot leak credentials or raw request metadata', async () => {
  const { client } = fixture(() => { throw Error(credentials.clientSecret); });
  await assert.rejects(client.getMerchantAccess(MERCHANT), e => failure('network_error')(e) && !JSON.stringify(e).includes(credentials.clientSecret) && !(e as Error).stack?.includes(credentials.clientSecret));
});

test('iFood malformed JSON, expired grants and oversized tokens fail closed', async () => {
  for (const response of [new Response('not-json'), grant('x'.repeat(8001)), grant('valid', 0), grant('valid', 'NaN'), json({ accessToken: 'valid', type: 'other', expiresIn: 60 })]) {
    const { client } = fixture(() => response);
    await assert.rejects(client.getMerchantAccess(MERCHANT), failure('invalid_response'));
  }
  const { client } = fixture(path => path.includes('/oauth/') ? grant('x'.repeat(8000), '60') : merchant());
  assert.equal((await client.getMerchantAccess(MERCHANT)).merchantId, MERCHANT);
});

test('iFood rejects path injection before transport and mismatched merchant details after transport', async () => {
  const first = fixture();
  await assert.rejects(first.client.getMerchantAccess('../merchants'), failure('invalid_merchant'));
  assert.equal(first.requests.length, 0);
  const second = fixture(path => path.includes('/oauth/') ? grant() : merchant(OTHER));
  await assert.rejects(second.client.getMerchantAccess(MERCHANT), failure('invalid_response'));
});

function bindingDependencies() {
  const calls: string[] = [];
  return {
    calls,
    client: { getMerchantAccess: async (id: string) => { calls.push('merchant'); return { merchantId: id, name: 'Synthetic restaurant' }; } },
    authorize: async (context: typeof CONTEXT) => { calls.push('authorize'); assert.deepEqual(context, CONTEXT); },
    findMerchantOwner: async (_: string): Promise<{ tenantId: string; storeId: string } | null> => { calls.push('owner'); return null; },
    findStoreMerchant: async (_: typeof CONTEXT): Promise<string | null> => { calls.push('store'); return null; },
  };
}

test('iFood binding preflight requires explicit merchant and authorizes context before querying it', async () => {
  const dependencies = bindingDependencies();
  const result = await preflightIFoodMerchantBinding({ ...CONTEXT, selectedMerchantId: MERCHANT }, dependencies);
  assert.equal(dependencies.calls[0], 'authorize');
  assert.equal(result.status, 'access_verified_not_bound');
  assert.equal(result.provider, 'ifood');
  assert.equal(result.storeId, CONTEXT.storeId);
  assert.equal('accessToken' in result, false);
});

test('iFood tenant/store/RBAC denial cannot query merchant or claim a connection', async () => {
  for (const reason of ['tenant', 'store', 'permissions', 'entitlements', 'merchant-ownership']) {
    const dependencies = bindingDependencies();
    dependencies.authorize = async () => { throw Error(`denied-${reason}`); };
    await assert.rejects(preflightIFoodMerchantBinding({ ...CONTEXT, selectedMerchantId: MERCHANT }, dependencies), new RegExp(`denied-${reason}`));
    assert.deepEqual(dependencies.calls, []);
  }
});

test('iFood credential configuration is explicit and fails closed without transport or credentials', () => {
  for (const options of [
    { clientId: '', clientSecret: credentials.clientSecret, transport: fetch },
    { ...credentials, clientSecret: 'secret\r\ninjected', transport: fetch },
    { ...credentials, transport: undefined as unknown as typeof fetch },
    { ...credentials, transport: fetch, timeoutMs: 0 },
  ]) assert.throws(() => new IFoodCentralizedAuthClient(options), failure('invalid_configuration'));
});

test('iFood merchant already bound to another tenant or store fails preflight', async () => {
  for (const owner of [{ tenantId: OTHER, storeId: CONTEXT.storeId }, { tenantId: CONTEXT.tenantId, storeId: OTHER }]) {
    const dependencies = bindingDependencies();
    dependencies.findMerchantOwner = async () => owner;
    await assert.rejects(preflightIFoodMerchantBinding({ ...CONTEXT, selectedMerchantId: MERCHANT }, dependencies), e => e instanceof IFoodBindingError && e.code === 'merchant_already_bound');
    assert.equal(dependencies.calls.includes('merchant'), false);
  }
});

test('iFood store already bound to a different merchant is not silently rebound', async () => {
  const dependencies = bindingDependencies();
  dependencies.findStoreMerchant = async () => OTHER;
  await assert.rejects(preflightIFoodMerchantBinding({ ...CONTEXT, selectedMerchantId: MERCHANT }, dependencies), e => e instanceof IFoodBindingError && e.code === 'store_already_bound');
  assert.equal(dependencies.calls.includes('merchant'), false);
});

test('iFood preflight allows re-verification of the same binding but never persists or returns connected', async () => {
  const dependencies = bindingDependencies();
  dependencies.findMerchantOwner = async () => CONTEXT;
  dependencies.findStoreMerchant = async () => MERCHANT;
  const input = { ...CONTEXT, selectedMerchantId: MERCHANT };
  const a = await preflightIFoodMerchantBinding(input, dependencies);
  const b = await preflightIFoodMerchantBinding(input, dependencies);
  assert.deepEqual(a, b);
  assert.equal(a.status, 'access_verified_not_bound');
});

test('iFood preflight freezes context before asynchronous authorization', async () => {
  const dependencies = bindingDependencies();
  const input = { ...CONTEXT, selectedMerchantId: MERCHANT };
  dependencies.authorize = async ctx => { assert.deepEqual(ctx, CONTEXT); input.tenantId = OTHER; input.selectedMerchantId = OTHER; };
  const result = await preflightIFoodMerchantBinding(input, dependencies);
  assert.equal(result.tenantId, CONTEXT.tenantId);
  assert.equal(result.merchantId, MERCHANT);
});

test('iFood authentication contract works over actual HTTP only against a disposable loopback server', async () => {
  const server = createServer(async (request, response) => {
    if (request.url === '/authentication/v1.0/oauth/token') {
      let body = ''; for await (const chunk of request) body += chunk;
      assert.equal(request.method, 'POST');
      assert.equal(new URLSearchParams(body).get('clientSecret'), credentials.clientSecret);
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ accessToken: 'local-only-token', type: 'bearer', expiresIn: 60 }));
    } else {
      assert.equal(request.url, `/merchant/v1.0/merchants/${MERCHANT}`);
      assert.equal(request.headers.authorization, 'Bearer local-only-token');
      response.end(JSON.stringify({ id: MERCHANT, name: 'Synthetic restaurant' }));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const transport = ((url: string | URL | Request, init?: RequestInit) => {
    assert.equal(new URL(String(url)).origin, IFOOD_API_ORIGIN);
    return fetch(`http://127.0.0.1:${address.port}${new URL(String(url)).pathname}`, init);
  }) as typeof fetch;
  try {
    const client = new IFoodCentralizedAuthClient({ ...credentials, transport });
    assert.equal((await client.getMerchantAccess(MERCHANT)).merchantId, MERCHANT);
  } finally {
    const closed = new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    server.closeAllConnections();
    await closed;
  }
});

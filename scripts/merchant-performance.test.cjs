const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { createRequire } = require('node:module');
const merchantRequire = createRequire(path.resolve(__dirname, '../apps/merchant-web/package.json'));

function load(file, imports = {}) {
  const source = fs.readFileSync(path.resolve(__dirname, '../apps/merchant-web/src/lib', file), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', js)(id => imports[id] ?? (id === './session-context' ? load('session-context.ts') : merchantRequire(id)), module, module.exports);
  return module.exports;
}
function browser() {
  global.window = new EventTarget();
  global.document = { cookie: '' };
  const data = new Map();
  global.localStorage = { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) };
}
const assisted = mode => ({ identity: mode === 'read' ? 'assisted_platform_actor' : 'assisted_catalog_editor', sessionId: 'session', tenantId: 'tenant', storeId: 'store', scope: 'read_only', expiresAt: new Date(Date.now() + 60000).toISOString() });

test('normal context is initialized once for simultaneous calls and reused', async () => {
  browser(); let calls = 0;
  global.fetch = async () => { calls++; await new Promise(r => setTimeout(r, 10)); return new Response(null, { status: 204 }); };
  const session = load('session-context.ts');
  await Promise.all(Array.from({ length: 20 }, () => session.getSessionContext()));
  assert.equal(calls, 1);
  await session.getSessionContext(); assert.equal(calls, 1);
  session.invalidateSessionContext(); await session.getSessionContext(); assert.equal(calls, 2);
});
test('combined BFF preserves gateway validation, rejects conflicts and expired-cookie fallback', async () => {
  let entries = new Map(); let reads = 0; let edits = 0;
  const route = load('../app/api/assistance/session/route.ts', {
    'next/headers': { cookies: async () => ({ has: k => entries.has(k), get: k => entries.has(k) ? { value: entries.get(k) } : undefined }) },
    'next/server': { NextResponse: Response },
    '@/lib/assistance-server': { ASSISTANCE_COOKIE: 'read', ASSISTANCE_EDIT_COOKIE: 'edit', noStoreHeaders: () => ({ 'cache-control': 'private, no-store' }) },
    '../context/route': { GET: async () => { reads++; return new Response(null, { status: 401 }); } },
    '../edit-context/route': { GET: async () => { edits++; return new Response(null, { status: 403 }); } },
  });
  assert.equal((await route.GET()).status, 204);
  entries.set('pedehub_context_epoch', 'edit:expired');
  assert.equal((await route.GET()).status, 401);
  entries.set('read', 'opaque'); entries.set('edit', 'opaque');
  assert.equal((await route.GET()).status, 401); assert.equal(reads + edits, 0);
  entries.delete('edit'); assert.equal((await route.GET()).status, 401); assert.equal(reads, 1);
  entries.delete('read'); entries.set('edit', 'opaque');
  assert.equal((await route.GET()).status, 403); assert.equal(edits, 1);
});
test('cookie epoch change, auth logout and cross-tab invalidation reject late contexts', async () => {
  browser(); let resolve;
  global.fetch = () => new Promise(r => { resolve = r; });
  const session = load('session-context.ts');
  const pending = session.getSessionContext();
  session.invalidateSessionContext(false);
  resolve(new Response(null, { status: 204 }));
  await assert.rejects(pending, { name: 'AbortError' });
  global.fetch = async () => new Response(null, { status: 204 });
  await session.getSessionContext();
  document.cookie = 'pedehub_context_epoch=edit:new';
  assert.equal((await session.getSessionContext()).mode, 'normal'); // server response remains authoritative
});
test('invalid, expired and revoked assisted contexts fail closed', async () => {
  browser();
  for (const value of [null, { ...assisted('read'), expiresAt: 'invalid' }, { ...assisted('edit'), expiresAt: new Date(0).toISOString() }]) {
    global.fetch = async () => value ? Response.json(value) : new Response(null, { status: 401 });
    await assert.rejects(load('session-context.ts').getSessionContext());
  }
});
test('assisted read-only denies writes; gateways never forward tenant headers or merchant tokens', async () => {
  browser(); const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url, options });
    if (url === '/api/assistance/session') return Response.json(assisted('read'));
    return Response.json({ items: [] });
  };
  const session = load('session-context.ts');
  const { apiClient } = load('api-client.ts', { './session-context': session, './auth': { getAccessToken: () => { throw new Error('Must not read merchant token'); } } });
  await apiClient('/catalog/products', { tenantId: 'untrusted', token: 'untrusted' });
  assert.match(calls[1].url, /^\/api\/assistance\/read\?/);
  assert.equal(calls[1].options.headers, undefined);
  await assert.rejects(apiClient('/catalog/products', { method: 'POST' }), { status: 403 });
  assert.equal(calls.length, 2);
});
test('revoked assisted gateway never falls back to a normal API request', async () => {
  browser(); let calls = 0;
  global.fetch = async url => { calls++; return url === '/api/assistance/session' ? Response.json(assisted('edit')) : new Response(null, { status: 401 }); };
  const session = load('session-context.ts');
  const { apiClient } = load('api-client.ts', { './session-context': session, './auth': { getAccessToken: () => 'normal-user-token' } });
  await assert.rejects(apiClient('/catalog/products'), { status: 401 });
  assert.equal(calls, 2);
});
test('old data response is rejected after a store/identity change', async () => {
  browser(); let resolve;
  global.fetch = async url => url === '/api/assistance/session' ? new Response(null, { status: 204 }) : new Promise(r => { resolve = r; });
  const session = load('session-context.ts');
  const { apiClient } = load('api-client.ts', { './session-context': session, './auth': { getAccessToken: async () => 'token' } });
  const pending = apiClient('/catalog/products');
  while (!resolve) await new Promise(r => setImmediate(r));
  session.invalidateSessionContext(false);
  resolve(Response.json({ items: ['previous store'] }));
  await assert.rejects(pending, { name: 'AbortError' });
});
test('old-context 401 cannot invalidate the new session', async () => {
  browser(); let resolve; let denied = 0;
  window.addEventListener('pedehub:access-denied', () => denied++);
  global.fetch = async url => url === '/api/assistance/session' ? new Response(null, { status: 204 }) : new Promise(r => { resolve = r; });
  const session = load('session-context.ts');
  const { apiClient } = load('api-client.ts', { './session-context': session, './auth': { getAccessToken: async () => 'synthetic' } });
  const pending = apiClient('/catalog/products');
  while (!resolve) await new Promise(r => setImmediate(r));
  session.invalidateSessionContext(false);
  resolve(new Response(null, { status: 401 }));
  await assert.rejects(pending, { name: 'AbortError' }); assert.equal(denied, 0);
});
test('a completed old-context mutation still invalidates reads but never returns its old payload', async () => {
  browser(); let resolve; let changed = 0;
  window.addEventListener('pedehub:data-changed', () => changed++);
  global.fetch = async url => url === '/api/assistance/session' ? new Response(null, { status: 204 }) : new Promise(r => { resolve = r; });
  const session = load('session-context.ts');
  const { apiClient } = load('api-client.ts', { './session-context': session, './auth': { getAccessToken: async () => 'synthetic' } });
  const pending = apiClient('/catalog/categories', { method: 'POST', body: '{}' });
  while (!resolve) await new Promise(r => setImmediate(r));
  session.invalidateSessionContext(false);
  resolve(Response.json({ id: 'old-store-created' }));
  await assert.rejects(pending, { name: 'AbortError' }); assert.equal(changed, 1);
});
test('imperative bridge fences cached-data revert after cancellation across stores', async () => {
  browser(); let epoch = 0; let resolve;
  const query = load('merchant-query.ts', {
    './session-context': { sessionContextVersion: () => epoch },
    './api-client': { apiClient: async () => new Promise(r => { resolve = r; }) },
  });
  const scope = { identity: 'user', tenantId: 'tenant', storeId: 'A', mode: 'normal', sessionId: '', permissions: 'owner' };
  const client = query.createMerchantQueryClient();
  const key = query.merchantKey(scope, '/pos/catalog');
  client.setQueryData(key, { store: 'A' });
  const pending = query.fetchMerchantQuery(client, scope, '/pos/catalog');
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  while (!resolve) await new Promise(r => setImmediate(r));
  epoch++; await client.cancelQueries(); client.clear();
  resolve({ store: 'A' }); await rejected;
  assert.equal(client.getQueryData(key), undefined);
});
test('query cache deduplicates, reuses visits, invalidates CRUD and cancels late responses', async () => {
  let calls = 0;
  const query = load('merchant-query.ts', { './api-client': { apiClient: async () => { calls++; await new Promise(r => setTimeout(r, 10)); return { items: [calls] }; } } });
  const scope = { identity: 'user1', tenantId: 'tenant1', storeId: 'store1', mode: 'normal', sessionId: '', permissions: 'owner' };
  const client = query.createMerchantQueryClient();
  const options = query.merchantQueryOptions(scope, '/catalog/categories?offset=0&limit=20');
  await Promise.all([client.fetchQuery(options), client.fetchQuery(options)]);
  await client.fetchQuery(options); assert.equal(calls, 1);
  for (const action of ['create', 'update', 'delete']) {
    await client.invalidateQueries(); await client.fetchQuery(options);
  }
  assert.equal(calls, 4);
  assert.deepEqual(options.queryKey, query.merchantKey(scope, '/catalog/categories?limit=20&offset=0'));
  for (const [field, value] of [['identity', 'user2'], ['tenantId', 'tenant2'], ['storeId', 'store2'], ['mode', 'edit'], ['sessionId', 'other'], ['permissions', 'attendant']]) {
    const key = query.merchantKey({ ...scope, [field]: value }, '/catalog/categories?limit=20&offset=0');
    assert.equal(client.getQueryData(key), undefined, field);
  }
  const pending = client.fetchQuery(query.merchantQueryOptions(scope, '/catalog/categories?search=late'));
  const rejected = assert.rejects(pending);
  await client.cancelQueries(); client.clear(); await rejected;
  await new Promise(r => setTimeout(r, 20));
  assert.equal(client.getQueryData(options.queryKey), undefined);
  client.clear();
});
test('operational/financial reads stay authoritative and assisted data never gets long staleTime', () => {
  const query = load('merchant-query.ts', { './api-client': { apiClient: async () => ({}) } });
  for (const endpoint of ['/orders', '/kds/orders', '/pos/catalog', '/finance', '/payments', '/cash', '/inventory']) assert.equal(query.merchantStaleTime(endpoint), 0, endpoint);
  assert.equal(query.merchantStaleTime('/catalog/categories'), 300000);
  assert.equal(query.merchantStaleTime('/catalog/products'), 60000);
  assert.equal(query.merchantStaleTime('/orders/dashboard?period=7d'), 30000);
  const options = query.merchantQueryOptions({ mode: 'edit' }, '/catalog/categories');
  assert.equal(options.staleTime, 0); assert.equal(options.gcTime, 0);
});

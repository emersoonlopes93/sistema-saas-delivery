import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { requestContextMiddleware, getRequestContext } from './core/observability/request-context.js';
import { httpObservabilityMiddleware } from './core/observability/http-observability.js';
import { measure, measuredSupabaseFetch } from './core/observability/server-timing.js';
import { StoreGuard } from './core/guards/store.guard.js';
import { createCorsOptions } from './core/cors-options.js';
import { renderMetrics } from './core/observability/metrics.js';

test('Server-Timing survives rejection, isolates simultaneous requests and contains no identifiers', async () => {
  const server = createServer((req, res) => {
    requestContextMiddleware(req as any, res as any, () => {
      httpObservabilityMiddleware(req as any, res as any, () => {
        void (async () => {
          await assert.rejects(measure('guard.auth', async () => { throw new Error('private'); }));
          if (req.url === '/slow') await measure('auth.eligibility', () => new Promise(resolve => setTimeout(resolve, 25)));
          res.statusCode = 401; res.end('rejected');
        })();
      });
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = (server.address() as { port: number }).port;
    const [slow, fast] = await Promise.all([fetch(`http://127.0.0.1:${port}/slow`), fetch(`http://127.0.0.1:${port}/fast`)]);
    assert.match(slow.headers.get('server-timing')!, /auth.eligibility;dur=/);
    assert.doesNotMatch(fast.headers.get('server-timing')!, /eligibility|private|slow|fast/);
    assert.match(fast.headers.get('server-timing')!, /guard.auth;dur=.*app;dur=/);
    assert.equal(getRequestContext(), undefined);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('Supabase timing preserves request and response semantics without cross-request cache', async () => {
  const original = global.fetch;
  let calls = 0;
  global.fetch = (async (_input, init) => { calls++; assert.equal(init?.headers && new Headers(init.headers).get('authorization'), 'Bearer synthetic'); return new Response('ok'); }) as typeof fetch;
  try {
    for (let i = 0; i < 2; i++) assert.equal(await (await measuredSupabaseFetch('http://127.0.0.1/rest/v1/private?select=secret', { headers: { authorization: 'Bearer synthetic' } })).text(), 'ok');
    assert.equal(calls, 2);
  } finally { global.fetch = original; }
});

test('StoreGuard runs independent reads together and still denies inactive or missing membership', async () => {
  for (const allowed of [false, true]) {
    const started = new Set<string>();
    const request = { headers: { 'x-store-id': 'store' }, params: {}, user: { id: 'user' }, tenant: { id: 'tenant', role: 'attendant' }, store: undefined };
    const admin = { from: (table: string) => {
      const chain: any = { select: () => chain, eq: () => chain };
      chain.single = chain.maybeSingle = async () => {
        started.add(table); await new Promise(resolve => setImmediate(resolve));
        assert.equal(started.size, 2);
        return { data: table === 'stores' ? { id: 'store', name: 'Synthetic', slug: 'synthetic', status: 'active' } : allowed ? { id: 'membership' } : null, error: null };
      };
      return chain;
    } };
    const guard = new StoreGuard({ getAdminClient: () => admin } as any);
    const ctx = { switchToHttp: () => ({ getRequest: () => request }) } as any;
    if (allowed) { assert.equal(await guard.canActivate(ctx), true); assert.ok(request.store); }
    else { await assert.rejects(guard.canActivate(ctx)); assert.equal(request.store, undefined); }
  }
});

test('production runtime retains explicit CORS and sanitized resource metrics', () => {
  assert.throws(() => createCorsOptions({ NODE_ENV: 'production', APP_ENV: 'dev' }));
  const cors = createCorsOptions({ NODE_ENV: 'production', APP_ENV: 'dev', CORS_ORIGINS: 'https://merchant.example' });
  assert.ok((cors.exposedHeaders as string[]).includes('server-timing'));
  const metrics = renderMetrics();
  for (const name of ['pedehub_process_resident_memory_bytes', 'pedehub_process_cpu_user_seconds', 'pedehub_event_loop_delay_p95_seconds']) assert.ok(metrics.includes(name));
});

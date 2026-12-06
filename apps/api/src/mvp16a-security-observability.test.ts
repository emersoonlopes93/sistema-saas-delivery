import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestException, Body, Controller, Get, InternalServerErrorException, Module, Post, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { configureApp, resolveBodyLimit } from './core/configure-app.js';
import { HealthModule, HealthService, tokenMatches } from './core/health/health.module.js';
import { REDACTED, redact, redactString } from './core/observability/redaction.js';
import { StructuredLogger, buildLogEntry } from './core/observability/structured-logger.js';
import { normalizeRoute, renderMetrics } from './core/observability/metrics.js';
import { requestContextMiddleware } from './core/observability/request-context.js';
import { MemoryRateLimitStore, createRateLimitMiddleware, defaultRatePolicies, resolveTrustProxy } from './core/security/rate-limit.js';
import { SUPABASE_DEV_PROJECT_REF, assertEnvironmentSafety, evaluateEnvironmentSafety, missingRequiredConfig, supabaseProjectRef } from './core/security/environment-guard.js';
import { PayloadComplexityError, assertPayloadWithinLimits } from './core/security/payload-complexity.js';

@Controller()
class ProbeController {
  @Get('boom') boom() { throw new Error('connect ECONNREFUSED postgres://admin:hunter2@db.internal:5432/postgres'); }
  @Get('http-500') http500() { throw new InternalServerErrorException('PostgREST error: password=secret postgres://u:hunter2@db/db'); }
  @Get('http-400') http400() { throw new BadRequestException('Campo inválido'); }
  @Post('echo') echo(@Req() req: { rawBody?: Buffer }, @Body() body: unknown) { return { raw: req.rawBody?.length ?? 0, body }; }
  @Post('upload-probe')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 1024 * 1024, files: 1 } }))
  upload(@UploadedFile() file?: { originalname: string; size: number; mimetype: string }) {
    return { name: file?.originalname ?? null, size: file?.size ?? 0, type: file?.mimetype ?? null };
  }
  @Get('who') who(@Req() req: { ip: string }) { return { ip: req.ip }; }
  @Post('public/orders/x') order() { return { ok: true }; }
  @Post('public/payments/webhooks/mercadopago') hook() { return { ok: true }; }
}
@Module({ imports: [HealthModule], controllers: [ProbeController] })
class ProbeModule { }

async function boot(env: NodeJS.ProcessEnv) {
  const moduleRef = await Test.createTestingModule({ imports: [ProbeModule] }).compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true, bodyParser: false, logger: false });
  await configureApp(app, env);
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address();
  assert.ok(address && typeof address === 'object');
  return { app, base: `http://127.0.0.1:${address.port}/api` };
}

test('redaction removes credentials, personal and financial data from strings and objects', () => {
  const text = redactString('auth Bearer abcdefghijklmnop.qrstuv jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdEFGH db postgres://u:pw@h/db cpf 123.456.789-09 mail a.b@example.com card 4111 1111 1111 1111');
  for (const leaked of ['abcdefghijklmnop', 'eyJhbGci', 'pw@h', '123.456.789-09', 'a.b@example.com', '4111 1111 1111 1111']) assert.equal(text.includes(leaked), false, leaked);
  assert.equal(redactString('https://x.test/cb?code=abc123&state=zzz&ok=1').includes('abc123'), false);
  const out = redact({ password: 'p', nested: { Authorization: 'Bearer x', customer_address: 'Rua A 1', safe: 'v', list: [{ api_key: 'k' }] }, cookie: 'c' }) as Record<string, any>;
  assert.equal(out.password, REDACTED);
  assert.equal(out.cookie, REDACTED);
  assert.equal(out.nested.Authorization, REDACTED);
  assert.equal(out.nested.customer_address, REDACTED);
  assert.equal(out.nested.safe, 'v');
  assert.equal(out.nested.list[0].api_key, REDACTED);
  const circular: Record<string, unknown> = {}; circular.self = circular;
  assert.doesNotThrow(() => redact(circular));
});

test('structured logger emits single-line JSON with service metadata and redacted content', () => {
  const lines: string[] = [];
  const logger = new StructuredLogger({ SERVICE_NAME: 'svc', APP_ENV: 'staging', GIT_SHA: 'abc123', LOG_FORMAT: 'json' }, (l) => lines.push(l));
  logger.log('token Bearer abcdefghijklmnop failed', { password: 'x', durationMs: 5 }, 'Ctx');
  logger.debug('hidden by default level?');
  const entry = JSON.parse(lines[0]!);
  assert.equal(entry.service, 'svc'); assert.equal(entry.environment, 'staging'); assert.equal(entry.version, 'abc123');
  assert.equal(entry.level, 'info'); assert.equal(entry.context, 'Ctx');
  assert.equal(entry.fields.password, REDACTED); assert.equal(entry.fields.durationMs, 5);
  assert.equal(JSON.stringify(entry).includes('abcdefghijklmnop'), false);
  assert.equal(lines.length, 1, 'debug below threshold is dropped');
  assert.ok(buildLogEntry('error', new Error('boom'), 'X', undefined, {}).timestamp);
});

test('route normalization keeps metric labels low-cardinality and free of ids', () => {
  assert.equal(normalizeRoute('/api/orders/3f2b8c1e-aaaa-bbbb-cccc-1234567890ab/items?x=1'), '/api/orders/:id/items');
  assert.equal(normalizeRoute('/api/public/orders/abcdefghijklmnopqrstuvwxyz0123'), '/api/public/orders/:token');
  assert.equal(normalizeRoute('/api/x/42'), '/api/x/:n');
});

test('rate limiter: policy selection, 429 + Retry-After, per-client isolation and bounded memory', () => {
  let now = 1_000_000;
  const store = new MemoryRateLimitStore(3);
  const mw = createRateLimitMiddleware({ policies: [{ name: 'p', match: (_m, p) => p.startsWith('/api/x'), limit: 2, windowMs: 60_000 }], store, now: () => now });
  const call = (ip: string, url = '/api/x', method = 'GET') => {
    const headers: Record<string, string> = {}; let status = 200; let nextCalled = false;
    const res: any = { setHeader: (k: string, v: string) => (headers[k] = v), status: (s: number) => { status = s; return res; }, json: () => undefined };
    mw({ ip, method, url, originalUrl: url, socket: {} } as any, res, () => (nextCalled = true));
    return { status, headers, nextCalled };
  };
  assert.equal(call('1.1.1.1').nextCalled, true);
  assert.equal(call('1.1.1.1').nextCalled, true);
  const blocked = call('1.1.1.1');
  assert.equal(blocked.status, 429); assert.equal(blocked.nextCalled, false); assert.equal(blocked.headers['Retry-After'], '60');
  assert.equal(call('2.2.2.2').nextCalled, true, 'other client unaffected');
  assert.equal(call('1.1.1.1', '/api/other').nextCalled, true, 'unmatched path not limited');
  assert.equal(call('1.1.1.1', '/api/x', 'OPTIONS').nextCalled, true, 'preflight never limited');
  now += 61_000;
  assert.equal(call('1.1.1.1').nextCalled, true, 'window resets');
  call('3.3.3.3'); call('4.4.4.4');
  assert.ok(store.size() <= 3, 'store never exceeds maxKeys');
});

test('default policies separate webhooks, public checkout, auth-heavy endpoints and exports', () => {
  const policies = defaultRatePolicies({});
  const pick = (m: string, p: string) => policies.find((x) => x.match(m, p))!;
  assert.equal(pick('POST', '/api/public/payments/webhooks/mercadopago').name, 'webhook');
  assert.equal(pick('POST', '/api/public/integrations/99food/webhook').name, 'webhook');
  assert.equal(pick('POST', '/api/public/orders/abc').name, 'public-order-write');
  assert.equal(pick('GET', '/api/public/menu/a/b').name, 'public-read');
  assert.equal(pick('POST', '/api/onboarding/start').name, 'onboarding');
  assert.equal(pick('GET', '/api/finance/dre/export').name, 'export-report');
  assert.equal(pick('POST', '/api/catalog/products/1/image').name, 'upload');
  assert.equal(pick('GET', '/api/orders').name, 'authenticated');
  assert.equal(policies.find((x) => x.match('GET', '/api/health')), undefined, 'health is never rate limited');
  assert.ok(pick('GET', '/api/orders').limit >= 1000, 'restaurants behind one NAT keep headroom at peak');
  assert.equal(defaultRatePolicies({ RATE_LIMIT_PUBLIC_PER_MIN: '5' }).find((x) => x.name === 'public-read')!.limit, 5);
});

test('trust proxy resolution is explicit, bounded and never "true"', () => {
  assert.equal(resolveTrustProxy({}), false);
  assert.equal(resolveTrustProxy({ NODE_ENV: 'production' }), 1);
  assert.equal(resolveTrustProxy({ NODE_ENV: 'production', TRUST_PROXY_HOPS: '0' }), false);
  assert.equal(resolveTrustProxy({ TRUST_PROXY_HOPS: '2' }), 2);
  assert.throws(() => resolveTrustProxy({ TRUST_PROXY_HOPS: 'true' }), /TRUST_PROXY_HOPS/);
  assert.throws(() => resolveTrustProxy({ TRUST_PROXY_HOPS: '99' }), /TRUST_PROXY_HOPS/);
  assert.equal(resolveBodyLimit({}), '256kb'); assert.equal(resolveBodyLimit({ BODY_LIMIT_JSON: '1mb' }), '1mb'); assert.equal(resolveBodyLimit({ BODY_LIMIT_JSON: 'abc' }), '256kb');
});

test('environment guard blocks wrong-environment execution without leaking values and preserves authorized DEV Pix homologation', () => {
  const devUrl = `https://${SUPABASE_DEV_PROJECT_REF}.supabase.co`;
  const otherUrl = 'https://bbbbbbbbbbbbbbbbbbbb.supabase.co';
  assert.equal(supabaseProjectRef(devUrl), SUPABASE_DEV_PROJECT_REF);
  assert.equal(supabaseProjectRef('http://127.0.0.1:54321'), null);
  assert.throws(() => assertEnvironmentSafety({ APP_ENV: 'production', ENV_GUARD_STRICT: 'true', SUPABASE_URL: devUrl }), /PRODUCTION_USES_DEV_DATABASE/);
  assert.throws(() => assertEnvironmentSafety({ APP_ENV: 'production', ENV_GUARD_STRICT: 'true', SUPABASE_URL: 'http://127.0.0.1:54321' }), /SUPABASE_PROJECT_UNVERIFIABLE/);
  assert.equal(assertEnvironmentSafety({ APP_ENV: 'production', SUPABASE_URL: devUrl }).some((f) => f.code === 'PRODUCTION_USES_DEV_DATABASE' && f.level === 'warn'), true, 'non-strict mode must not take the live API down');
  assert.throws(() => assertEnvironmentSafety({ EXPECTED_SUPABASE_PROJECT_REF: 'aaaaaaaaaaaaaaaaaaaa', SUPABASE_URL: devUrl }), /SUPABASE_PROJECT_MISMATCH/);
  assert.throws(() => assertEnvironmentSafety({ EXPECTED_SUPABASE_PROJECT_REF: SUPABASE_DEV_PROJECT_REF, SUPABASE_URL: 'http://127.0.0.1:54321' }), /SUPABASE_PROJECT_MISMATCH/);
  // Cloud DEV controlled real homologation (Kigula / Xeque Mate) is explicitly allowed:
  assert.deepEqual(assertEnvironmentSafety({ NODE_ENV: 'production', APP_ENV: 'dev', ONLINE_PIX_ENVIRONMENT: 'production', SUPABASE_URL: devUrl }), []);
  assert.deepEqual(assertEnvironmentSafety({ NODE_ENV: 'production', APP_ENV: 'development', ONLINE_PIX_ENVIRONMENT: 'production', SUPABASE_URL: devUrl }), []);
  // Staging, local, test and non-DEV refs must STILL be blocked from using production Pix:
  assert.throws(() => assertEnvironmentSafety({ APP_ENV: 'staging', ONLINE_PIX_ENVIRONMENT: 'production', SUPABASE_URL: devUrl }), /NON_PROD_WITH_PROD_PIX/);
  assert.throws(() => assertEnvironmentSafety({ APP_ENV: 'dev', ONLINE_PIX_ENVIRONMENT: 'production', SUPABASE_URL: otherUrl }), /NON_PROD_WITH_PROD_PIX/);
  assert.throws(() => assertEnvironmentSafety({ APP_ENV: 'local', ONLINE_PIX_ENVIRONMENT: 'production', SUPABASE_URL: devUrl }), /NON_PROD_WITH_PROD_PIX/);
  const invalidFindings = evaluateEnvironmentSafety({ APP_ENV: 'prod-ish' });
  assert.match(invalidFindings[0]!.message, /local, development, dev, test, staging, production/);
  assert.deepEqual(evaluateEnvironmentSafety({ APP_ENV: 'development' }), [], 'template value APP_ENV=development stays valid');
  assert.deepEqual(missingRequiredConfig({}).sort(), ['SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SECRET_KEY', 'SUPABASE_URL']);
  assert.equal(missingRequiredConfig({ NODE_ENV: 'production', SUPABASE_URL: 'u', SUPABASE_SECRET_KEY: 's', SUPABASE_PUBLISHABLE_KEY: 'p' }).join(), 'CORS_ORIGINS');
});

test('self-hosted environment requires an exact HTTPS pin and retains DEV and financial boundaries', () => {
  const url = 'https://supabase-dev.kigula.dpdns.org';
  const env = { APP_ENV: 'dev', ENV_GUARD_STRICT: 'true', SUPABASE_HOSTING: 'self-hosted', SUPABASE_URL: url, EXPECTED_SUPABASE_URL: url };
  assert.deepEqual(assertEnvironmentSafety(env), []);
  assert.deepEqual(assertEnvironmentSafety({ ...env, SUPABASE_URL: url + '/' }), []);
  for (const wrong of ['https://supabase-dev.kigula.dpdns.org.evil.example', 'http://supabase-dev.kigula.dpdns.org', url + ':8443', url + '/rest/v1', url + '?token=test', 'https://user:password@supabase-dev.kigula.dpdns.org']) {
    assert.throws(() => assertEnvironmentSafety({ ...env, SUPABASE_URL: wrong }), /SUPABASE_ORIGIN_MISMATCH/);
  }
  assert.throws(() => assertEnvironmentSafety({ ...env, EXPECTED_SUPABASE_URL: '' }), /SUPABASE_ORIGIN_MISMATCH/);
  assert.throws(() => assertEnvironmentSafety({ ...env, EXPECTED_SUPABASE_URL: url + '/auth/v1' }), /SUPABASE_ORIGIN_MISMATCH/);
  assert.throws(() => assertEnvironmentSafety({ ...env, EXPECTED_SUPABASE_PROJECT_REF: SUPABASE_DEV_PROJECT_REF }), /SUPABASE_PROJECT_MISMATCH/);
  assert.throws(() => assertEnvironmentSafety({ ...env, APP_ENV: 'production' }), /PRODUCTION_USES_DEV_DATABASE/);
  assert.throws(() => assertEnvironmentSafety({ ...env, ONLINE_PIX_ENVIRONMENT: 'production' }), /NON_PROD_WITH_PROD_PIX/);
  assert.throws(() => assertEnvironmentSafety({ ...env, SUPABASE_HOSTING: 'unknown' }), /SUPABASE_HOSTING_INVALID/);
  const cloud = `https://${SUPABASE_DEV_PROJECT_REF}.supabase.co`;
  assert.throws(() => assertEnvironmentSafety({ ...env, SUPABASE_URL: cloud, EXPECTED_SUPABASE_URL: cloud }), /SUPABASE_HOSTING_MISMATCH/);
  const findings = evaluateEnvironmentSafety({ ...env, SUPABASE_URL: 'https://user:password@wrong.example' });
  assert.equal(JSON.stringify(findings).includes('password'), false);
});

test('health service: readiness depends only on config + database, never on optional providers, and drains on shutdown', async () => {
  const env = { SUPABASE_URL: 'u', SUPABASE_SECRET_KEY: 's', SUPABASE_PUBLISHABLE_KEY: 'p', MERCADO_PAGO_CLIENT_ID: undefined, INTEGRATIONS_WORKER_ENABLED: 'false' } as NodeJS.ProcessEnv;
  const okDb = { getAdminClient: () => ({ from: () => ({ select: () => ({ limit: () => Promise.resolve({ error: null }) }) }) }) };
  const service = new HealthService(okDb as never);
  assert.equal((await service.readiness(env)).status, 'ready');
  service.beforeApplicationShutdown();
  const draining = await service.readiness(env);
  assert.equal(draining.status, 'not_ready'); assert.equal(draining.checks.shuttingDown, true);
  const badDb = new HealthService({ getAdminClient: () => { throw new Error('down'); } } as never);
  const res = await badDb.readiness(env);
  assert.equal(res.status, 'not_ready'); assert.equal(res.checks.database, 'fail');
  const noConfig = await new HealthService(okDb as never).readiness({} as NodeJS.ProcessEnv);
  assert.equal(noConfig.checks.config, 'fail'); assert.equal(noConfig.checks.database, 'skipped');
  const diag = JSON.stringify(new HealthService(okDb as never).diagnostics({ ...env, SUPABASE_SECRET_KEY: 'super-secret-value' } as NodeJS.ProcessEnv));
  assert.equal(diag.includes('super-secret-value'), false);
  assert.equal(tokenMatches('a', 'a'), true); assert.equal(tokenMatches('a', 'b'), false); assert.equal(tokenMatches(undefined, 'b'), false); assert.equal(tokenMatches('a', undefined), false);
});

test('HTTP runtime: security headers, request ids, sanitized errors, body limit, raw body and trusted-proxy rate limiting', async () => {
  const previousToken = process.env.OBSERVABILITY_TOKEN;
  delete process.env.OBSERVABILITY_TOKEN;
  const { app, base } = await boot({ NODE_ENV: 'production', APP_ENV: 'staging', CORS_ORIGINS: 'https://m.example', BODY_LIMIT_JSON: '1kb', RATE_LIMIT_PUBLIC_ORDER_PER_MIN: '2', RATE_LIMIT_WEBHOOK_PER_MIN: '1000', LOG_FORMAT: 'text' });
  try {
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('x-frame-options'), 'DENY');
    assert.match(health.headers.get('content-security-policy') ?? '', /default-src 'none'/);
    assert.match(health.headers.get('strict-transport-security') ?? '', /max-age=/);
    assert.equal(health.headers.get('x-powered-by'), null);
    assert.equal(health.headers.get('cache-control'), 'no-store');
    assert.match(health.headers.get('x-request-id') ?? '', /^[0-9a-f-]{36}$/);

    const correlated = await fetch(`${base}/health/live`, { headers: { 'x-correlation-id': 'frontend-corr-12345' } });
    assert.equal(correlated.headers.get('x-correlation-id'), 'frontend-corr-12345');
    const injected = await fetch(`${base}/health/live`, { headers: { 'x-correlation-id': 'bad id\twith spaces' } });
    assert.notEqual(injected.headers.get('x-correlation-id'), 'bad id\twith spaces');

    const boom = await fetch(`${base}/boom`);
    const boomText = await boom.text();
    assert.equal(boom.status, 500);
    for (const leaked of ['hunter2', 'ECONNREFUSED', 'postgres://', 'at Object', 'stack']) assert.equal(boomText.includes(leaked), false, leaked);
    assert.equal(JSON.parse(boomText).requestId, boom.headers.get('x-request-id'));

    const http500 = await fetch(`${base}/http-500`);
    const http500Text = await http500.text();
    assert.equal(http500.status, 500);
    for (const leaked of ['PostgREST', 'password=secret', 'hunter2', 'postgres://']) assert.equal(http500Text.includes(leaked), false, leaked);
    assert.equal(JSON.parse(http500Text).message, 'Erro interno do servidor.');

    const http400 = await fetch(`${base}/http-400`);
    assert.equal(http400.status, 400);
    assert.equal((await http400.json() as { message: string }).message, 'Campo inválido');

    const bad = await fetch(`${base}/echo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":' });
    assert.equal(bad.status, 400); assert.equal((await bad.text()).includes('SyntaxError'), false);
    const big = await fetch(`${base}/echo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ x: 'y'.repeat(4000) }) });
    assert.equal(big.status, 413);
    const raw = JSON.stringify({ ok: 1 });
    const echoed = await (await fetch(`${base}/echo`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: raw })).json() as { raw: number };
    assert.equal(echoed.raw, raw.length, 'webhook signature verification keeps access to the raw body');

    // Ready: no Supabase credentials in the test process => not ready, but generic body and 503.
    const ready = await fetch(`${base}/health/ready`);
    assert.equal(ready.status, 503);
    assert.equal(JSON.parse(await ready.text()).status, 'not_ready');

    // Observability endpoints stay hidden while no token is configured.
    assert.equal((await fetch(`${base}/metrics`)).status, 404);
    assert.equal((await fetch(`${base}/health/diagnostics`)).status, 404);
    process.env.OBSERVABILITY_TOKEN = 'test-observability-token';
    assert.equal((await fetch(`${base}/metrics`)).status, 401);
    assert.equal((await fetch(`${base}/metrics`, { headers: { authorization: 'Bearer wrong' } })).status, 401);
    const metrics = await fetch(`${base}/metrics`, { headers: { authorization: 'Bearer test-observability-token' } });
    assert.equal(metrics.status, 200);
    const metricsText = await metrics.text();
    assert.match(metricsText, /pedehub_http_requests_total/);
    assert.match(metricsText, /pedehub_http_request_duration_seconds_bucket/);
    assert.equal(/[0-9a-f]{8}-[0-9a-f]{4}-/.test(metricsText), false, 'no ids in metric labels');
    assert.equal((await fetch(`${base}/health/diagnostics`, { headers: { authorization: 'Bearer test-observability-token' } })).status, 200);
    assert.match(renderMetrics(), /pedehub_process_resident_memory_bytes/);

    // Trusted proxy: one hop => the last X-Forwarded-For entry is the client; leading spoofed entries are ignored.
    const who = async (xff: string) => (await (await fetch(`${base}/who`, { headers: { 'x-forwarded-for': xff } })).json() as { ip: string }).ip;
    assert.equal(await who('6.6.6.6, 203.0.113.9'), '203.0.113.9');

    // Rate limiting: public order writes are limited per real client; a different client is unaffected.
    const order = (xff: string) => fetch(`${base}/public/orders/x`, { method: 'POST', headers: { 'x-forwarded-for': `spoof-${Math.random()}, ${xff}` } });
    assert.equal((await order('198.51.100.1')).status, 201);
    assert.equal((await order('198.51.100.1')).status, 201);
    const limited = await order('198.51.100.1');
    assert.equal(limited.status, 429); assert.ok(Number(limited.headers.get('retry-after')) >= 1);
    assert.equal((await order('198.51.100.2')).status, 201);
    // Webhooks have their own, higher ceiling and are not affected by the order policy.
    assert.equal((await fetch(`${base}/public/payments/webhooks/mercadopago`, { method: 'POST', headers: { 'x-forwarded-for': '198.51.100.1' } })).status, 201);
  } finally {
    if (previousToken === undefined) delete process.env.OBSERVABILITY_TOKEN; else process.env.OBSERVABILITY_TOKEN = previousToken;
    await app.close();
  }
});

test('request context middleware is exported for reuse by workers and tests', () => {
  assert.equal(typeof requestContextMiddleware, 'function');
});

test('CSP report collector keeps only non-sensitive scalar fields and drops paths/queries/objects', async () => {
  const { summarizeCspReport } = await import('./core/security/csp-report.controller.js');
  const summary = summarizeCspReport({
    'csp-report': {
      'document-uri': 'https://store.example/order/SECRETTOKEN123456789?x=1#frag',
      'violated-directive': 'script-src-elem',
      'blocked-uri': 'https://cdn.evil.example/a/b/c.js?k=1',
      'effective-directive': { nested: 'object-should-be-dropped' },
      'line-number': 'not-a-number',
      'original-policy': 'default-src …',
      cookie: 'sid=1',
    },
  }) as Record<string, unknown>;
  assert.equal(summary.directive, 'script-src-elem');
  assert.equal(summary.page, 'https://store.example');
  assert.equal(summary.blocked, 'https://cdn.evil.example');
  assert.equal(summary.effective, undefined);
  assert.equal(summary.line, undefined);
  assert.equal(JSON.stringify(summary).includes('SECRETTOKEN'), false);
  assert.equal(JSON.stringify(summary).includes('/order'), false);
  assert.equal(JSON.stringify(summary).includes('k=1'), false);
  assert.equal(summary.cookie, undefined);
  assert.equal(summarizeCspReport('nope'), null);
  assert.equal(summarizeCspReport([{ body: { blockedURL: 'inline', effectiveDirective: 'script-src' } }])?.blocked, 'inline');
});

test('structured logger redacts even in text mode and never leaks stack frames', () => {
  const lines: string[] = [];
  const logger = new StructuredLogger({ LOG_FORMAT: 'text' }, (l) => lines.push(l));
  logger.error('fail Bearer abcdefghijklmnop mail a@b.com', 'Error: boom\n  at secretFrame (file.ts:1:1)', 'Ctx');
  assert.equal(lines.length, 1);
  assert.equal(lines[0]!.startsWith('{'), false, 'text mode is not JSON');
  assert.equal(lines[0]!.includes('abcdefghijklmnop'), false);
  assert.equal(lines[0]!.includes('a@b.com'), false);
  assert.equal(lines[0]!.includes('secretFrame'), false);
});

test('payload complexity guard rejects oversized collections, deep nesting and excess keys before Zod runs', async () => {
  assert.doesNotThrow(() => assertPayloadWithinLimits({ items: Array.from({ length: 30 }, (_, i) => ({ id: i, selections: [1, 2] })) }));
  assert.throws(() => assertPayloadWithinLimits({ arr: new Array(2001).fill(0) }), (e: unknown) => e instanceof PayloadComplexityError && e.reason === 'maxArrayLength');
  const wide: Record<string, number> = {};
  for (let i = 0; i < 501; i++) wide[`k${i}`] = 1;
  assert.throws(() => assertPayloadWithinLimits(wide), (e: unknown) => e instanceof PayloadComplexityError && e.reason === 'maxObjectKeys');
  let deep: unknown = 1;
  for (let i = 0; i < 21; i++) deep = { next: deep };
  assert.throws(() => assertPayloadWithinLimits(deep), (e: unknown) => e instanceof PayloadComplexityError && e.reason === 'maxDepth');

  const { app, base } = await boot({ NODE_ENV: 'production', APP_ENV: 'staging', CORS_ORIGINS: 'https://m.example', BODY_LIMIT_JSON: '256kb', LOG_FORMAT: 'text' });
  try {
    // 2500 integers is ~5 KB (well below 256 KB) yet exceeds maxArrayLength=2000 -> rejected 400 before controller/Zod.
    const res = await fetch(`${base}/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ arr: new Array(2500).fill(1) }),
    });
    assert.equal(res.status, 400);
    assert.match(await res.text(), /limites permitidos/);

    // Verify multer@2.5.0 FileInterceptor multipart upload still works alongside body-parser@1.20.9 + rawBody.
    const form = new FormData();
    form.append('file', new Blob(['hello-webp'], { type: 'image/webp' }), 'test.webp');
    const up = await fetch(`${base}/upload-probe`, { method: 'POST', body: form });
    assert.equal(up.status, 201);
    const upJson = (await up.json()) as { name: string; size: number; type: string };
    assert.equal(upJson.name, 'test.webp');
    assert.equal(upJson.size, 10);
    assert.equal(upJson.type, 'image/webp');
  } finally {
    await app.close();
  }
});

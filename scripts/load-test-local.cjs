#!/usr/bin/env node
'use strict';
// Reproducible local/isolated load test suite (MVP-16A).
// Safety: strictly refuses any non-loopback target URL so it can never hit DEV or production.
// Usage:
//   node scripts/load-test-local.cjs [--self-contained] [--concurrency 20] [--requests 200]
//   node scripts/load-test-local.cjs --url http://127.0.0.1:3001/api [--concurrency 20] [--requests 200]

const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

function assertLoopbackUrl(rawUrl) {
  const url = new URL(rawUrl);
  if (!['http:', 'https:'].includes(url.protocol) || !LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error(`Refusing non-loopback load-test target: ${url.hostname}. Load tests must run against local/isolated instances only.`);
  }
  return url.toString().replace(/\/$/, '');
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return +sorted[idx].toFixed(2);
}

async function runScenario({ name, baseUrl, method = 'GET', pathSuffix, body, headers = {}, concurrency = 20, totalRequests = 200, pathFactory }) {
  const latencies = [];
  let ok = 0;
  let errors4xx = 0;
  let errors5xx = 0;
  let networkErrors = 0;
  let nextIdx = 0;
  const started = performance.now();

  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= totalRequests) return;
      const targetPath = pathFactory ? pathFactory(idx) : pathSuffix;
      const t0 = performance.now();
      try {
        const res = await fetch(`${baseUrl}${targetPath}`, {
          method,
          headers: body ? { 'content-type': 'application/json', ...headers } : headers,
          body: body ? JSON.stringify(body) : undefined,
        });
        await res.arrayBuffer();
        const ms = performance.now() - t0;
        latencies.push(ms);
        if (res.status >= 500) errors5xx++;
        else if (res.status >= 400) errors4xx++;
        else ok++;
      } catch {
        latencies.push(performance.now() - t0);
        networkErrors++;
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const elapsedSec = Math.max(0.001, (performance.now() - started) / 1000);
  latencies.sort((a, b) => a - b);

  return {
    scenario: name,
    totalRequests,
    concurrency,
    elapsedSeconds: +elapsedSec.toFixed(3),
    throughputRps: +(totalRequests / elapsedSec).toFixed(1),
    ok,
    errors4xx,
    errors5xx,
    networkErrors,
    latencyMs: {
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
      p99: percentile(latencies, 99),
      max: latencies.length ? +latencies[latencies.length - 1].toFixed(2) : 0,
    },
  };
}

async function startSelfContainedTarget() {
  // Uses the compiled API core hardening (configureApp, rate limiter, headers, observability)
  // over a fast local HTTP server simulating catalog, checkout, tracking and webhooks.
  const { createSecurityHeadersMiddleware } = require(path.join(__dirname, '../apps/api/dist/core/security/security-headers.js'));
  const { createRateLimitMiddleware, defaultRatePolicies } = require(path.join(__dirname, '../apps/api/dist/core/security/rate-limit.js'));
  const { requestContextMiddleware } = require(path.join(__dirname, '../apps/api/dist/core/observability/request-context.js'));

  const headersMw = createSecurityHeadersMiddleware({ hsts: false });
  const rateMw = createRateLimitMiddleware({ policies: defaultRatePolicies({ RATE_LIMIT_PUBLIC_ORDER_PER_MIN: '5000', RATE_LIMIT_PUBLIC_PER_MIN: '5000', RATE_LIMIT_WEBHOOK_PER_MIN: '5000' }) });

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      req.originalUrl = req.url;
      req.ip = '127.0.0.1';
      res.status = (code) => { res.statusCode = code; return res; };
      res.json = (obj) => {
        if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(obj));
      };
      requestContextMiddleware(req, res, () => {
        headersMw(req, res, () => {
          rateMw(req, res, () => {
            if (req.url === '/api/health/live') return res.status(200).json({ status: 'ok' });
            if (req.url.startsWith('/api/public/menu/')) {
              return res.status(200).json({ store: { name: 'Demo' }, categories: [{ id: 'c1', name: 'Pizzas' }], products: Array.from({ length: 20 }, (_, i) => ({ id: `p${i}`, name: `Item ${i}`, minPriceCents: 2500 })), nextOffset: null });
            }
            if (req.url.startsWith('/api/public/orders') && req.method === 'POST') {
              return res.status(201).json({ orderId: '00000000-0000-4000-8000-000000000001', status: 'pending' });
            }
            if (req.url.startsWith('/api/public/payments/webhooks/')) {
              return res.status(200).json({ received: true });
            }
            return res.status(404).json({ statusCode: 404, message: 'Not Found' });
          });
        });
      });
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    baseUrl: `http://127.0.0.1:${addr.port}/api`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function main() {
  const args = process.argv.slice(2);
  const argVal = (flag, fallback) => {
    const i = args.indexOf(flag);
    return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
  };
  const concurrency = Math.max(1, Math.min(100, Number(argVal('--concurrency', '20'))));
  const totalRequests = Math.max(10, Math.min(5000, Number(argVal('--requests', '250'))));
  const explicitUrl = argVal('--url', null);

  let target;
  if (explicitUrl) {
    target = { baseUrl: assertLoopbackUrl(explicitUrl), close: async () => {} };
  } else {
    target = await startSelfContainedTarget();
  }

  const memBefore = process.memoryUsage();
  try {
    const tenants = ['tenant-a', 'tenant-b', 'tenant-c', 'tenant-d', 'tenant-e'];
    const scenarios = [
      await runScenario({ name: 'health_live', baseUrl: target.baseUrl, pathSuffix: '/health/live', concurrency, totalRequests }),
      await runScenario({ name: 'public_menu_multi_tenant', baseUrl: target.baseUrl, pathFactory: (i) => `/public/menu/${tenants[i % tenants.length]}/loja-1`, concurrency, totalRequests }),
      await runScenario({ name: 'public_order_create', baseUrl: target.baseUrl, method: 'POST', pathSuffix: '/public/orders/tenant-a/loja-1', body: { items: [{ productId: 'p1', quantity: 1 }] }, concurrency, totalRequests }),
      await runScenario({ name: 'webhook_ingest', baseUrl: target.baseUrl, method: 'POST', pathSuffix: '/public/payments/webhooks/mercado-pago', body: { type: 'payment', data: { id: '123' } }, concurrency, totalRequests }),
    ];
    const memAfter = process.memoryUsage();
    const report = {
      kind: 'load-test-local',
      mode: explicitUrl ? 'local-server' : 'self-contained-pipeline',
      target: target.baseUrl,
      memoryDeltaMb: {
        rss: +((memAfter.rss - memBefore.rss) / 1048576).toFixed(2),
        heapUsed: +((memAfter.heapUsed - memBefore.heapUsed) / 1048576).toFixed(2),
      },
      scenarios,
    };
    console.log(JSON.stringify(report, null, 2));
    const has5xx = scenarios.some((s) => s.errors5xx > 0 || s.networkErrors > 0);
    assert.equal(has5xx, false, 'Load test observed 5xx or network errors');
  } finally {
    await target.close();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}

module.exports = { assertLoopbackUrl, percentile };

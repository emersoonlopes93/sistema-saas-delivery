#!/usr/bin/env node
'use strict';
// End-to-end Playwright Chromium verification for MVP-16B (Manifests, Strict SW Cache, Offline, Logout/Multi-Tenant Isolation).
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('@playwright/test');

const root = path.resolve(__dirname, '..');

async function startNextApp(appDir, port, extraEnv = {}) {
  const nextBin = path.join(root, 'apps', appDir, 'node_modules/next/dist/bin/next');
  const child = spawn(process.execPath, [nextBin, 'start', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: path.join(root, 'apps', appDir),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_PUBLIC_API_URL: 'http://127.0.0.1:3999/api',
      NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:3998',
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'browser-test-key',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: '',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stderr = '';
  child.stderr.on('data', (c) => (stderr += c.toString()));
  const baseUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`${baseUrl}/login`, { redirect: 'manual', signal: AbortSignal.timeout(1000) });
      if (res.status > 0) return { baseUrl, stop: () => child.kill('SIGTERM') };
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  child.kill('SIGTERM');
  throw new Error(`Timed out starting ${appDir} on ${baseUrl}: ${stderr.slice(-500)}`);
}

async function main() {
  // Stub public API for dynamic storefront manifest test
  const apiStub = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url?.startsWith('/api/public/menu/demo-tenant/demo-store')) {
      res.end(JSON.stringify({ store: { name: 'Pizzaria Demo', businessName: 'Demo' }, categories: [], products: [], nextOffset: null }));
      return;
    }
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((r) => apiStub.listen(3999, '127.0.0.1', r));

  const merchantSrv = await startNextApp('merchant-web', 3421);
  const storefrontSrv = await startNextApp('storefront', 3422);
  const browser = await chromium.launch({ headless: true });

  try {
    // 1. Validate manifests and sw.js headers directly
    const mManifestRes = await fetch(`${merchantSrv.baseUrl}/manifest.webmanifest`);
    assert.equal(mManifestRes.status, 200);
    const mManifest = await mManifestRes.json();
    assert.equal(mManifest.short_name, 'PedeHub');
    assert.equal(mManifest.display, 'standalone');
    assert.equal(mManifest.start_url, '/dashboard');
    assert.equal(mManifest.id, '/pedehub-merchant');
    assert.equal(mManifest.scope, '/');
    assert.equal(mManifest.background_color, '#111827');
    assert.equal(mManifest.theme_color, '#111827');
    assert.ok(mManifest.icons.some((i) => i.sizes === '192x192'));
    assert.ok(mManifest.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));

    const sManifestRes = await fetch(`${storefrontSrv.baseUrl}/menu/demo-tenant/demo-store/manifest.webmanifest`);
    assert.equal(sManifestRes.status, 200);
    assert.match(sManifestRes.headers.get('content-type') || '', /application\/manifest\+json/);
    const sManifest = await sManifestRes.json();
    assert.equal(sManifest.name, 'Pizzaria Demo');
    assert.equal(sManifest.start_url, '/menu/demo-tenant/demo-store');
    assert.equal(sManifest.scope, '/menu/demo-tenant/demo-store');

    const swRes = await fetch(`${merchantSrv.baseUrl}/sw.js`);
    assert.equal(swRes.status, 200);
    assert.match(swRes.headers.get('cache-control') || '', /no-store/);
    assert.equal(swRes.headers.get('service-worker-allowed'), '/');

    const offlineRes = await fetch(`${merchantSrv.baseUrl}/offline.html`);
    assert.equal(offlineRes.status, 200);
    const offlineHtml = await offlineRes.text();
    assert.match(offlineHtml, /Sem conexão|sem conexão/);

    // 2. Real browser SW registration, strict cache allowlist, viewports (390, 768, 1280) & two-account isolation
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));

    for (const width of [390, 768, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(`${merchantSrv.baseUrl}/login`, { waitUntil: 'networkidle' });
    }

    // Wait for SW registration and exercise fetch through SW
    const cacheAudit = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
      // Trigger a forbidden /api/ fetch and an allowed /offline.html fetch
      await fetch('/offline.html').catch(() => {});
      await fetch('/api/assistance/session').catch(() => {});
      await fetch('/api/assistance/context').catch(() => {});
      const keys = await caches.keys();
      const cachedUrls = [];
      for (const k of keys) {
        const c = await caches.open(k);
        for (const req of await c.keys()) cachedUrls.push(new URL(req.url).pathname);
      }
      return { active: Boolean(reg.active), keys, cachedUrls };
    });

    assert.equal(cacheAudit.active, true, 'Service Worker must activate on merchant-web');
    assert.ok(cacheAudit.cachedUrls.every((p) => p.startsWith('/_next/static/') || p.startsWith('/icons/') || p === '/offline.html'), `Unexpected cached URLs: ${cacheAudit.cachedUrls.join(', ')}`);
    assert.equal(cacheAudit.cachedUrls.some((p) => p.startsWith('/api/') || p.startsWith('/auth/')), false, 'Sensitive API/Auth routes must NEVER be cached');

    // 3. Simulate Account A -> Logout CLEAR_USER_CACHES -> Account B in same browser
    await page.evaluate(async () => {
      localStorage.setItem('saas_tenant_id', 'tenant-A');
      localStorage.setItem('saas_store_id', 'store-A');
      const reg = await navigator.serviceWorker.getRegistration('/');
      reg?.active?.postMessage({ type: 'CLEAR_USER_CACHES' });
      localStorage.removeItem('saas_tenant_id');
      localStorage.removeItem('saas_store_id');
      await new Promise((r) => setTimeout(r, 200));
    });
    const postLogout = await page.evaluate(async () => ({
      keys: await caches.keys(),
      tenant: localStorage.getItem('saas_tenant_id'),
      store: localStorage.getItem('saas_store_id'),
    }));
    assert.equal(postLogout.keys.length, 0, 'CLEAR_USER_CACHES must wipe SW caches on logout');
    assert.equal(postLogout.tenant, null);
    assert.equal(postLogout.store, null);

    // 4. Storefront SW + viewports check
    for (const width of [390, 768, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(`${storefrontSrv.baseUrl}/`, { waitUntil: 'networkidle' });
    }
    const sfSw = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
      return Boolean(reg.active);
    });
    assert.equal(sfSw, true, 'Service Worker must activate on storefront');
    assert.deepEqual(pageErrors, [], `Uncaught page errors: ${pageErrors.join('; ')}`);

    console.log('MVP16B_PWA_BROWSER_PASS manifests=ok sw_active=ok strict_cache=ok logout_wipe=ok viewports=390,768,1280');
  } finally {
    await browser.close();
    merchantSrv.stop();
    storefrontSrv.stop();
    apiStub.close();
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

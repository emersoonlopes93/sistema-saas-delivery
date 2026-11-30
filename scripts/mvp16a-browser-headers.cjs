#!/usr/bin/env node
'use strict';
// Browser validation across all 3 Next.js apps (merchant-web, platform-admin, storefront) at 390, 768 and 1280 px.
// Verifies security headers, CSP Report-Only compatibility, Cache-Control and clean rendering without page errors.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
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
  const baseUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(baseUrl, { redirect: 'manual', signal: AbortSignal.timeout(1000) });
      if (res.status > 0) return { baseUrl, stop: () => child.kill('SIGTERM') };
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  child.kill('SIGTERM');
  throw new Error(`Timed out starting ${appDir} on ${baseUrl}`);
}

async function checkApp(browser, { appDir, port, pathCheck, expectNoStore }) {
  const srv = await startNextApp(appDir, port);
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    for (const width of [390, 768, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      const response = await page.goto(`${srv.baseUrl}${pathCheck}`, { waitUntil: 'domcontentloaded', timeout: 15000 });
      assert.ok(response, `${appDir} returned no response at ${width}px`);
      assert.ok(response.status() < 500, `${appDir} returned ${response.status()} at ${width}px`);
      const headers = response.headers();
      assert.equal(headers['x-frame-options'], 'DENY', `${appDir} missing X-Frame-Options`);
      assert.equal(headers['x-content-type-options'], 'nosniff', `${appDir} missing nosniff`);
      assert.match(headers['content-security-policy'] || '', /frame-ancestors 'none'/, `${appDir} missing baseline CSP`);
      assert.match(headers['content-security-policy-report-only'] || '', /script-src/, `${appDir} missing CSP Report-Only`);
      assert.equal(headers['x-powered-by'], undefined, `${appDir} leaked X-Powered-By`);
      if (expectNoStore) {
        assert.match(headers['cache-control'] || '', /no-store/, `${appDir} missing no-store`);
        assert.match(headers['x-robots-tag'] || '', /noindex/, `${appDir} missing X-Robots-Tag`);
      }
      await page.waitForTimeout(150);
    }
    assert.deepEqual(pageErrors, [], `${appDir} had uncaught page errors: ${pageErrors.join('; ')}`);
    await context.close();
    console.log(`BROWSER_CHECK_PASS app=${appDir} path=${pathCheck} viewports=390,768,1280`);
  } finally {
    srv.stop();
  }
}

const http = require('node:http');

async function checkMapLibreDeliveryAreas(browser) {
  const authStub = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ id: 'user-1', aud: 'authenticated', role: 'authenticated', email: 'gestor@pedehub.local' }));
  });
  await new Promise((resolve) => authStub.listen(3998, '127.0.0.1', resolve));
  const srv = await startNextApp('merchant-web', 3415);
  try {
    const context = await browser.newContext({
      geolocation: { latitude: -23.5505, longitude: -46.6333 },
      permissions: ['geolocation'],
    });
    const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
    const mockJwt = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'user-1', role: 'authenticated', aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
    await context.addCookies([{
      name: 'sb-127-auth-token',
      value: 'base64-' + Buffer.from(JSON.stringify({ access_token: mockJwt, refresh_token: 'mock', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'user-1', email: 'gestor@pedehub.local' } })).toString('base64url'),
      domain: '127.0.0.1',
      path: '/',
    }]);
    const page = await context.newPage();
    const tenant = '10000000-0000-4000-8000-000000000001';
    const storeId = '20000000-0000-4000-8000-000000000001';
    await page.addInitScript(({ tenantId, sId, token }) => {
      localStorage.setItem('saas_tenant_id', tenantId);
      localStorage.setItem('saas_store_id', sId);
      localStorage.setItem('sb-127-auth-token', JSON.stringify({
        access_token: token, refresh_token: 'mock', expires_at: Math.floor(Date.now() / 1000) + 3600,
        expires_in: 3600, token_type: 'bearer', user: { id: 'user-1', email: 'gestor@pedehub.local' },
      }));
    }, { tenantId: tenant, sId: storeId, token: mockJwt });
    const errors = [];
    page.on('pageerror', (err) => errors.push(`pageerror:${err.message}`));
    page.on('requestfailed', (req) => {
      // Next.js Link prefetch cancellations during navigation are normal; only flag real failures.
      if (req.failure()?.errorText !== 'net::ERR_ABORTED') {
        errors.push(`reqfailed:${req.url()}:${req.failure()?.errorText}`);
      }
    });
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console:${msg.text()}`);
    });
    const stores = [{ storeId, storeName: 'Unidade A', storeSlug: 'a' }];
    await page.route(/^https?:\/\//, async (route) => {
      const url = new URL(route.request().url());
      if (!['localhost', '127.0.0.1'].includes(url.hostname)) return route.fulfill({ status: 204, body: '' });
      if (url.pathname.includes('/auth/v1/user')) return route.fulfill({ json: { id: 'user-1', email: 'gestor@pedehub.local' } });
      if (url.pathname === '/api/onboarding/user-tenants') return route.fulfill({ json: [{ tenantId: tenant, tenantName: 'Empresa', tenantSlug: 't', tenantStatus: 'active', role: 'owner', stores }] });
      if (url.pathname === '/api/entitlements') return route.fulfill({ json: { activeModules: ['catalog'] } });
      if (url.pathname.startsWith('/api/stores/')) return route.fulfill({ json: { id: storeId, name: 'Unidade A', address: null, settings: null } });
      if (url.pathname === '/api/notifications') return route.fulfill({ json: { items: [], unreadCount: 0 } });
      if (url.pathname === '/api/operating-hours/status') return route.fulfill({ json: { isOpen: true } });
      if (url.pathname === '/api/delivery-areas') return route.fulfill({ json: { items: [], total: 0, limit: 20, offset: 0 } });
      if (url.pathname === '/api/delivery-areas/mode') return route.fulfill({ json: { mode: 'SHADOW' } });
      if (url.port === '3999') return route.fulfill({ json: {} });
      return route.continue();
    });

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${srv.baseUrl}/settings/delivery-areas`, { waitUntil: 'domcontentloaded', timeout: 20000 });
    const drawBtn = page.getByRole('button', { name: 'Desenhar área', exact: true });
    try {
      await drawBtn.waitFor({ state: 'visible', timeout: 8000 });
    } catch {
      const text = await page.locator('body').innerText().catch(() => '');
      throw new Error(`Desenhar área not visible at ${page.url()}: ${text.slice(0, 300)}`);
    }
    await drawBtn.click();
    const canvas = page.locator('.maplibregl-canvas');
    await canvas.scrollIntoViewIfNeeded();
    const box = await canvas.boundingBox();
    assert.ok(box && box.width > 100 && box.height > 100, 'MapLibre canvas did not render');
    for (const [x, y] of [[0.25, 0.3], [0.65, 0.3], [0.65, 0.65], [0.25, 0.3]]) {
      await page.mouse.click(box.x + box.width * x, box.y + box.height * y);
    }
    const vertices = await page.getByLabel('Vértices GeoJSON [longitude, latitude]', { exact: true }).inputValue();
    assert.ok(vertices.trim().length > 0, 'Polygon drawing did not populate GeoJSON vertices');

    await page.getByRole('button', { name: 'Selecionar ponto no mapa', exact: true }).click();
    await canvas.click({ position: { x: 100, y: 100 } });
    const testLon = await page.getByLabel('Longitude do teste', { exact: true }).inputValue();
    assert.ok(testLon.trim().length > 0, 'Point selection on map did not populate test longitude');

    const geoResult = await page.evaluate(
      () => new Promise((resolve) => navigator.geolocation.getCurrentPosition((p) => resolve({ lat: p.coords.latitude, lon: p.coords.longitude }))),
    );
    assert.equal(geoResult.lat, -23.5505);
    assert.deepEqual(errors, [], `MapLibre/browser errors: ${errors.join('; ')}`);
    await context.close();
    console.log('BROWSER_MAPLIBRE_PASS map=5.24.0 polygon_draw=ok point_pick=ok geolocation=ok errors=0');
  } finally {
    srv.stop();
  }
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    await checkApp(browser, { appDir: 'merchant-web', port: 3411, pathCheck: '/login', expectNoStore: true });
    await checkApp(browser, { appDir: 'platform-admin', port: 3412, pathCheck: '/login', expectNoStore: true });
    await checkApp(browser, { appDir: 'storefront', port: 3413, pathCheck: '/', expectNoStore: false });
    await checkApp(browser, { appDir: 'storefront', port: 3414, pathCheck: '/order/test-token', expectNoStore: true });
    await checkMapLibreDeliveryAreas(browser);
  } finally {
    await browser.close();
  }
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

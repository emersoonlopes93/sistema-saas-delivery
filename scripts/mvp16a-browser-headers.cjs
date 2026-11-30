#!/usr/bin/env node
'use strict';
// Browser validation across all 3 Next.js apps (merchant-web, platform-admin, storefront) at 390, 768 and 1280 px.
// Verifies security headers, CSP Report-Only compatibility, Cache-Control and clean rendering without page errors.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { chromium } = require('@playwright/test');

const root = path.resolve(__dirname, '..');

async function startNextApp(appDir, port) {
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

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    await checkApp(browser, { appDir: 'merchant-web', port: 3411, pathCheck: '/login', expectNoStore: true });
    await checkApp(browser, { appDir: 'platform-admin', port: 3412, pathCheck: '/login', expectNoStore: true });
    await checkApp(browser, { appDir: 'storefront', port: 3413, pathCheck: '/', expectNoStore: false });
    await checkApp(browser, { appDir: 'storefront', port: 3414, pathCheck: '/order/test-token', expectNoStore: true });
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

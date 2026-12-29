#!/usr/bin/env node
'use strict';
// MVP-16D.1 Merchant Branding Editor Playwright E2E (bounding boxes, overflow, QR, uploads, AudioContext).
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { chromium } = require('@playwright/test');
const { assertStorefrontCover } = require('./lib/assert-storefront-cover.cjs');

const root = path.resolve(__dirname, '..');

function makeSolidPng(width, height, r = 180, g = 35, b = 24, a = 0) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'ascii');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const rowSize = 1 + width * 4;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y++) {
    const off = y * rowSize;
    raw[off] = 0;
    for (let x = 0; x < width; x++) {
      const p = off + 1 + x * 4;
      raw[p] = r;
      raw[p + 1] = g;
      raw[p + 2] = b;
      raw[p + 3] = a;
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const { publicKey: rsaPub, privateKey: rsaPriv } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwkPub = { ...rsaPub.export({ format: 'jwk' }), kid: 'e2e-key', alg: 'RS256', use: 'sig' };

function makeFakeJwt(sub = '11111111-1111-4111-8111-111111111111') {
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const signingInput = `${b64({ alg: 'RS256', typ: 'JWT', kid: 'e2e-key' })}.${b64({
    sub,
    aud: 'authenticated',
    role: 'authenticated',
    email: 'owner@pedehub.local',
    iat: Math.floor(Date.now() / 1000) - 60,
    exp: Math.floor(Date.now() / 1000) + 7200,
  })}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(signingInput), rsaPriv).toString('base64url');
  return `${signingInput}.${sig}`;
}

async function waitReady(fn, label, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await fn()) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timeout waiting for ${label}`);
}

async function main() {
  const args = process.argv.slice(2);
  const ssIdx = args.indexOf('--screenshot-dir');
  const screenshotDir = ssIdx >= 0 && args[ssIdx + 1] ? args[ssIdx + 1] : path.join(os.tmpdir(), 'mvp16d1-screenshots');
  fs.mkdirSync(screenshotDir, { recursive: true });

  const tenantId = '11111111-1111-4111-8111-111111111111';
  const storeId = '22222222-2222-4222-8222-222222222222';
  const transparentPng = makeSolidPng(160, 160, 180, 35, 24, 0);
  let coverPng = makeSolidPng(1200, 400, 2, 122, 72, 255);

  let brandingState = {
    store: {
      id: storeId,
      name: 'Burger House Centro',
      slug: 'centro',
      businessName: 'Burger House Ltda',
      tenantSlug: 'burger-house',
      phone: '11999990000',
      addressSummary: 'Av. Paulista, 100',
    },
    branding: {
      displayName: 'Burger House Centro',
      description: 'Hambúrgueres artesanais na brasa',
      primaryColor: '#B42318',
      accentColor: '#027A48',
      backgroundColor: '#FFFBF7',
      surfaceColor: '#FFFFFF',
      textColor: '#18181B',
      logoUrl: null,
      coverUrl: null,
      appIconUrl: null,
      appIconMime: null,
      pwaIconUrls: { '192': null, '512': null, maskable: null, apple: null },
      shareImageUrl: null,
      hasCustomBranding: false,
      updatedAt: '2026-12-02T00:00:00.000Z',
    },
    updatedAt: '2026-12-02T00:00:00.000Z',
  };

  let showStoreCover = true;
  let apiServer;
  let nextProc;
  let browser;

  try {
    apiServer = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      res.setHeader('access-control-allow-origin', req.headers.origin || '*');
      res.setHeader('access-control-allow-credentials', 'true');
      res.setHeader('access-control-allow-headers', 'Content-Type, Authorization, x-tenant-id, x-store-id, x-expected-updated-at');
      res.setHeader('access-control-allow-methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      if (req.method === 'OPTIONS') {
        res.statusCode = 204;
        return res.end();
      }

      const chunks = [];
      for await (const ch of req) chunks.push(ch);
      const rawBody = Buffer.concat(chunks);

      if (url.pathname === '/auth/v1/.well-known/jwks.json' || url.pathname === '/.well-known/jwks.json') {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ keys: [jwkPub] }));
      }
      if (url.pathname === '/auth/v1/user') {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ id: 'u-1', email: 'owner@pedehub.local', role: 'authenticated' }));
      }
      if (url.pathname === '/assets/logo.png') {
        res.setHeader('content-type', 'image/png');
        return res.end(transparentPng);
      }
      if (url.pathname === '/assets/cover.png') {
        res.setHeader('content-type', 'image/png');
        return res.end(coverPng);
      }

      res.setHeader('content-type', 'application/json');
      if (url.pathname === '/api/onboarding/user-tenants') {
        return res.end(
          JSON.stringify([
            {
              tenantId,
              tenantName: 'Burger House Ltda',
              tenantSlug: 'burger-house',
              tenantStatus: 'active',
              role: 'owner',
              stores: [{ storeId, storeName: 'Burger House Centro', storeSlug: 'centro' }],
            },
          ]),
        );
      }
      if (url.pathname === '/api/entitlements') {
        return res.end(JSON.stringify({ activeModules: ['catalog', 'orders', 'pos', 'finance', 'marketing'] }));
      }
      if (url.pathname === '/api/operating-hours/status') {
        return res.end(JSON.stringify({ isOpen: true, manualOverride: 'none', isPaused: false }));
      }
      if (url.pathname === `/api/stores/${storeId}` && req.method === 'GET') {
        return res.end(JSON.stringify({ id: storeId, settings: { storefrontPresentation: { showCover: showStoreCover, showcaseLayout: 'auto' }, minOrderAmount: 15, defaultPrepTimeMinutes: 25 } }));
      }
      if (url.pathname === `/api/stores/${storeId}/branding` && req.method === 'GET') {
        return res.end(JSON.stringify(brandingState));
      }
      if (url.pathname === `/api/stores/${storeId}/branding` && req.method === 'PATCH') {
        const patch = JSON.parse(rawBody.toString('utf8'));
        const now = new Date().toISOString();
        brandingState = {
          ...brandingState,
          branding: {
            ...brandingState.branding,
            displayName: patch.displayName || brandingState.store.name,
            description: patch.description ?? null,
            primaryColor: patch.primaryColor || brandingState.branding.primaryColor,
            accentColor: patch.accentColor || brandingState.branding.accentColor,
            backgroundColor: patch.backgroundColor || brandingState.branding.backgroundColor,
            surfaceColor: patch.surfaceColor || brandingState.branding.surfaceColor,
            textColor: patch.textColor || brandingState.branding.textColor,
            hasCustomBranding: true,
            updatedAt: now,
          },
          updatedAt: now,
        };
        return res.end(JSON.stringify(brandingState));
      }
      if (url.pathname.startsWith(`/api/stores/${storeId}/branding/assets/`) && req.method === 'POST') {
        const slot = url.pathname.split('/').pop();
        const origin = `http://127.0.0.1:${apiServer.address().port}`;
        const now = new Date().toISOString();
        if (slot === 'logo') {
          brandingState.branding.logoUrl = `${origin}/assets/logo.png?t=${Date.now()}`;
        } else if (slot === 'cover') {
          brandingState.branding.coverUrl = `${origin}/assets/cover.png?t=${Date.now()}`;
        }
        brandingState.branding.hasCustomBranding = true;
        brandingState.branding.updatedAt = now;
        brandingState.updatedAt = now;
        return res.end(JSON.stringify(brandingState));
      }
      if (url.pathname.startsWith(`/api/stores/${storeId}/branding/assets/`) && req.method === 'DELETE') {
        const slot = url.pathname.split('/').pop();
        const now = new Date().toISOString();
        if (slot === 'logo') brandingState.branding.logoUrl = null;
        if (slot === 'cover') brandingState.branding.coverUrl = null;
        if (slot === 'app_icon') brandingState.branding.appIconUrl = null;
        if (slot === 'share_image') brandingState.branding.shareImageUrl = null;
        brandingState.branding.updatedAt = now;
        brandingState.updatedAt = now;
        return res.end(JSON.stringify(brandingState));
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ message: `Not found: ${url.pathname}` }));
    });

    await new Promise((r) => apiServer.listen(0, '127.0.0.1', r));
    const apiPort = apiServer.address().port;
    const mockOrigin = `http://127.0.0.1:${apiPort}`;

    // Pick free port for Next merchant-web
    const nextPort = await new Promise((resolve) => {
      const srv = http.createServer();
      srv.listen(0, '127.0.0.1', () => {
        const p = srv.address().port;
        srv.close(() => resolve(p));
      });
    });

    const nextBin = path.join(root, 'apps', 'merchant-web', 'node_modules', 'next', 'dist', 'bin', 'next');
    nextProc = spawn('node', [nextBin, 'dev', '-H', '127.0.0.1', '-p', String(nextPort)], {
      cwd: path.join(root, 'apps', 'merchant-web'),
      env: {
        ...process.env,
        NODE_ENV: 'test',
        NEXT_PUBLIC_API_URL: `${mockOrigin}/api`,
        NEXT_PUBLIC_STOREFRONT_URL: 'https://cardapio-pedehub.vercel.app',
        NEXT_PUBLIC_SUPABASE_URL: mockOrigin,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'test-anon-key',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let nextLogs = '';
    nextProc.stderr.on('data', (c) => (nextLogs += c.toString()));
    const merchantOrigin = `http://127.0.0.1:${nextPort}`;
    await waitReady(async () => (await fetch(`${merchantOrigin}/settings/branding`, { redirect: 'manual' })).status > 0, `merchant-web (${nextLogs.slice(-300)})`);

    browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const jwt = makeFakeJwt();

    await context.addInitScript(
      ({ token, tId, sId }) => {
        localStorage.setItem('saas_tenant_id', tId);
        localStorage.setItem('saas_tenant_name', 'Burger House Ltda');
        localStorage.setItem('saas_tenant_slug', 'burger-house');
        localStorage.setItem('saas_store_id', sId);
        localStorage.setItem('saas_store_name', 'Burger House Centro');
        localStorage.setItem('saas_store_slug', 'centro');
        const sessionPayload = JSON.stringify({
          access_token: token,
          refresh_token: 'rt-e2e',
          token_type: 'bearer',
          expires_in: 3600,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: { id: 'u-1', email: 'owner@pedehub.local', role: 'authenticated' },
        });
        localStorage.setItem('sb-127-auth-token', sessionPayload);
        localStorage.setItem('sb-zuysaglsyixtxszmrlex-auth-token', sessionPayload);
        document.cookie = `sb-zuysaglsyixtxszmrlex-auth-token=${encodeURIComponent(sessionPayload)}; path=/`;
        document.cookie = `sb-127-auth-token=${encodeURIComponent(sessionPayload)}; path=/`;
      },
      { token: jwt, tId: tenantId, sId: storeId },
    );

    const sessionJson = JSON.stringify({
      access_token: jwt,
      refresh_token: 'rt-e2e',
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: 'u-1', email: 'owner@pedehub.local', role: 'authenticated' },
    });
    const encodedSession = `base64-${Buffer.from(sessionJson).toString('base64url')}`;
    await context.addCookies([
      { name: 'sb-127-auth-token', value: encodedSession, domain: '127.0.0.1', path: '/' },
      { name: 'sb-127-auth-token', value: encodedSession, domain: 'localhost', path: '/' },
      { name: 'sb-zuysaglsyixtxszmrlex-auth-token', value: encodedSession, domain: '127.0.0.1', path: '/' },
      { name: 'sb-zuysaglsyixtxszmrlex-auth-token', value: encodedSession, domain: 'localhost', path: '/' },
    ]);

    const page = await context.newPage();
    await page.route('**/*', async (route) => {
      const reqUrl = new URL(route.request().url());
      if (
        reqUrl.origin !== merchantOrigin &&
        (reqUrl.pathname.startsWith('/api/') || reqUrl.pathname.startsWith('/auth/v1/') || reqUrl.pathname.startsWith('/assets/'))
      ) {
        const target = `${mockOrigin}${reqUrl.pathname}${reqUrl.search}`;
        const method = route.request().method();
        const headers = { ...route.request().headers() };
        delete headers.host;
        const postData = route.request().postDataBuffer();
        const proxied = await fetch(target, {
          method,
          headers,
          body: method === 'GET' || method === 'HEAD' ? undefined : postData ?? undefined,
        });
        const buf = Buffer.from(await proxied.arrayBuffer());
        const resHeaders = {};
        proxied.headers.forEach((v, k) => {
          resHeaders[k] = v;
        });
        return route.fulfill({ status: proxied.status, headers: resHeaders, body: buf });
      }
      return route.continue();
    });
    const consoleWarnings = [];
    page.on('console', (msg) => {
      if (msg.text().includes('AudioContext was not allowed to start')) {
        consoleWarnings.push(msg.text());
      }
    });

    await page.goto(`${merchantOrigin}/settings/branding`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    try {
      await page.getByTestId('branding-live-preview').waitFor({ state: 'visible', timeout: 90000 });
    } catch (err) {
      const bodyText = await page.evaluate(() => document.body?.innerText?.slice(0, 500) || '');
      throw new Error(`Preview not visible at ${page.url()}: ${bodyText} (${err.message})`);
    }

    await page.getByTestId('branding-live-preview').getByText('Preparo: 25 min', { exact: true }).waitFor();
    await page.getByTestId('branding-live-preview').getByText(/Pedido mínimo: R\$\s*15,00/).waitFor();

    // 1. Verify zero AudioContext autoplay warning
    assert.equal(consoleWarnings.length, 0, `Unexpected AudioContext warnings: ${consoleWarnings.join('; ')}`);

    // 2. Verify advanced section collapsed by default
    assert.equal(await page.getByTestId('branding-slot-app_icon').count(), 0, 'app_icon should be collapsed by default');

    // 3. Edit displayName (unsaved) + colors, then upload transparent PNG logo -> unsaved draft MUST be preserved!
    const longName = 'Hamburgueria Artesanal do Chef — Unidade Shopping Central Paulista 24h';
    await page.locator('#branding-display-name').fill(longName);
    await page.getByText('Alterações não publicadas').waitFor();

    const tmpLogoPath = path.join(os.tmpdir(), `mvp16d1-logo-${Date.now()}.png`);
    fs.writeFileSync(tmpLogoPath, transparentPng);
    await page.getByTestId('branding-slot-logo').locator('input[type="file"]').setInputFiles(tmpLogoPath);
    await page.getByText('Logotipo principal atualizado com sucesso.').waitFor();

    // Unsaved displayName MUST NOT be overwritten by hydrate()!
    assert.equal(await page.locator('#branding-display-name').inputValue(), longName);

    // Invalid SVG upload MUST show inline slot error
    const tmpSvgPath = path.join(os.tmpdir(), `mvp16d1-bad-${Date.now()}.svg`);
    fs.writeFileSync(tmpSvgPath, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    await page.getByTestId('branding-slot-cover').locator('input[type="file"]').setInputFiles(tmpSvgPath);
    await page.getByTestId('branding-slot-cover').getByRole('alert').waitFor();

    // No placeholder banner when the store has not uploaded one.
    assert.equal(await page.getByTestId('preview-banner').count(), 0);
    await page.getByTestId('branding-slot-cover').locator('input[type="file"]').setInputFiles({
      name: 'cover.png', mimeType: 'image/png', buffer: coverPng,
    });
    await page.getByText('Imagem de capa (banner opcional) atualizado com sucesso.').waitFor();
    await page.getByTestId('preview-banner').locator('img').waitFor({ state: 'visible' });

    // Uploaded art and live preview use the same geometry as the public menu.
    for (const [imageWidth, imageHeight] of [[1200, 400], [1400, 768], [480, 720]]) {
      if (imageWidth !== 1200) {
        coverPng = makeSolidPng(imageWidth, imageHeight, 122, 24, 72, 255);
        await page.getByTestId('branding-slot-cover').locator('input[type="file"]').setInputFiles({
          name: 'cover.png', mimeType: 'image/png', buffer: coverPng,
        });
        await page.getByText('Imagem de capa (banner opcional) atualizado com sucesso.').waitFor();
      }
      for (const width of [1280, 768, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        await page.getByRole('button', { name: width === 1280 ? 'Desktop' : 'Mobile', exact: true }).click();
        // The preview wrapper has a width transition when switching modes.
        await page.getByTestId('branding-live-preview').evaluate(el =>
          Promise.all(el.parentElement.getAnimations().map(animation => animation.finished.catch(() => {})))
        );
        await assertStorefrontCover(page, 'preview-banner', imageWidth, imageHeight);
        await assertStorefrontCover(page, 'branding-cover-thumbnail', imageWidth, imageHeight);
      }
    }

    await page.setViewportSize({ width: 1280, height: 900 });
    // Expand advanced section and verify "Usando logotipo principal"
    await page.getByRole('button', { name: /Personalização avançada/i }).click();
    await page.getByTestId('branding-slot-app_icon').getByText('Usando logotipo principal').waitFor();

    // 4. Verify QR Code bounding boxes & exports
    const qrContainer = page.getByTestId('merchant-storefront-qr');
    await qrContainer.locator('svg').waitFor({ state: 'visible' });
    const qrBox = await qrContainer.boundingBox();
    const svgBox = await qrContainer.locator('svg').boundingBox();
    const captionBox = await page.getByTestId('merchant-storefront-qr-caption').boundingBox();
    assert.ok(qrBox && svgBox && captionBox);
    assert.ok(Math.abs(qrBox.width - qrBox.height) <= 2, `QR container must be square: ${JSON.stringify(qrBox)}`);
    assert.ok(svgBox.width <= qrBox.width + 1 && svgBox.height <= qrBox.height + 1, 'SVG must fit inside QR container');
    assert.ok(qrBox.y + qrBox.height <= captionBox.y + 1, 'QR must NOT overlap caption');

    const pngDownloadHref = await page.locator('a[download^="qrcode-"]').getAttribute('href');
    assert.ok(pngDownloadHref && pngDownloadHref.startsWith('data:image/png;base64,'));

    // 4b. Decode and verify QR Code SVG & PNG module matrices match the official storefront URL
    const QRCode = require(path.join(root, 'packages/utils/node_modules/qrcode'));
    const sharpLib = require(path.join(root, 'apps/api/node_modules/sharp'));
    const openLinks = page.locator('a[target="_blank"]').filter({ hasText: 'Abrir cardápio' });
    const openLinkCount = await openLinks.count();
    assert.ok(openLinkCount >= 1, 'Expected at least one Abrir cardápio link');
    const officialUrl = await page.locator('a[target="_blank"]').filter({ hasText: 'Abrir cardápio público' }).getAttribute('href');
    assert.ok(officialUrl && officialUrl.includes('/menu/'));
    for (let i = 0; i < openLinkCount; i += 1) {
      assert.equal(await openLinks.nth(i).getAttribute('href'), officialUrl, 'All Abrir cardápio links must match');
    }
    const expectedQr = QRCode.create(officialUrl, { errorCorrectionLevel: 'M' });
    const qrSize = expectedQr.modules.size;
    const totalModules = qrSize + 8; // margin: 4 on each side

    const svgHtml = await qrContainer.locator('svg').evaluate((el) => ({
      viewBox: el.getAttribute('viewBox'),
      pathCount: el.querySelectorAll('path').length,
      html: el.innerHTML,
    }));
    assert.equal(svgHtml.viewBox, `0 0 ${totalModules} ${totalModules}`, `SVG viewBox must reflect margin: 4 (${totalModules})`);
    assert.ok(svgHtml.pathCount >= 1 && svgHtml.html.includes('M4 4'), 'SVG path must encode modules with margin 4');

    const pngBuf = Buffer.from(pngDownloadHref.replace(/^data:image\/png;base64,/, ''), 'base64');
    const { data: rawPixels, info } = await sharpLib(pngBuf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let mismatches = 0;
    for (let r = 0; r < qrSize; r++) {
      for (let c = 0; c < qrSize; c++) {
        const px = Math.floor(((c + 4 + 0.5) / totalModules) * info.width);
        const py = Math.floor(((r + 4 + 0.5) / totalModules) * info.height);
        const idx = (py * info.width + px) * info.channels;
        const isDark = rawPixels[idx] < 128;
        if (Boolean(expectedQr.modules.get(r, c)) !== isDark) mismatches++;
      }
    }
    assert.equal(mismatches, 0, `QR PNG must decode identically to ${officialUrl} (mismatches=${mismatches})`);

    // 5. Check bounding boxes & overflow across 1280, 768, and 390 viewports (Mobile & Desktop preview)
    for (const width of [1280, 768, 390]) {
      await page.setViewportSize({ width, height: 900 });
      if (width === 1280) {
        await page.getByRole('button', { name: 'Desktop', exact: true }).click();
      } else {
        await page.getByRole('button', { name: 'Mobile', exact: true }).click();
      }
      await page.waitForTimeout(150);

      const bannerBox = await page.getByTestId('preview-banner').boundingBox();
      const logoBox = await page.getByTestId('preview-logo').boundingBox();
      const nameBox = await page.getByTestId('preview-store-name').boundingBox();
      const headerBox = await page.getByTestId('preview-header').boundingBox();
      assert.ok(bannerBox && logoBox && nameBox && headerBox);
      assert.ok(headerBox.y + headerBox.height <= bannerBox.y + 1, `Banner must follow the complete header at ${width}px`);
      assert.ok(logoBox.y + logoBox.height <= bannerBox.y + 1, `Banner overlapped logo at ${width}px`);
      assert.ok(nameBox.x + nameBox.width <= headerBox.x + headerBox.width + 2, `Store name overflowed header at ${width}px`);

      const noOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 2);
      assert.equal(noOverflow, true, `Horizontal page overflow detected at ${width}px`);

      await page.screenshot({ path: path.join(screenshotDir, `branding-editor-${width}.png`), fullPage: false });
    }

    showStoreCover = false;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByTestId('branding-live-preview').waitFor({ state: 'visible' });
    assert.equal(await page.getByTestId('preview-banner').count(), 0, 'A stored cover must not appear when the unit hides it');

    fs.unlinkSync(tmpLogoPath);
    fs.unlinkSync(tmpSvgPath);
    console.log(`MVP16D1_BRANDING_EDITOR_E2E_PASS screenshots=${screenshotDir}`);
  } finally {
    if (browser) await browser.close();
    if (nextProc) nextProc.kill();
    if (apiServer) apiServer.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

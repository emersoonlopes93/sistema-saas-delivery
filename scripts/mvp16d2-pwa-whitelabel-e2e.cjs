#!/usr/bin/env node
'use strict';
/**
 * MVP-16D.2 — Storefront PWA White-label Multi-Store Regression Test
 * Runs against compiled `apps/storefront` (`next start`) with a mock API/Storage server.
 */
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');

const root = path.resolve(__dirname, '..');

function makeSolidPng(width, height, r, g, b) {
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
      const px = off + 1 + x * 4;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = 255;
    }
  }
  const idat = zlib.deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function startNextStorefront(port, apiPort) {
  const nextBin = path.join(root, 'apps', 'storefront', 'node_modules/next/dist/bin/next');
  const child = spawn(process.execPath, [nextBin, 'start', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: path.join(root, 'apps', 'storefront'),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      NEXT_PUBLIC_API_URL: `http://127.0.0.1:${apiPort}/api`,
      STOREFRONT_INTERNAL_API_URL: `http://127.0.0.1:${apiPort}/api`,
      // Intentionally set NEXT_PUBLIC_SUPABASE_URL to a DIFFERENT origin to verify
      // trusted API branding URLs still resolve instead of silently falling back!
      NEXT_PUBLIC_SUPABASE_URL: 'https://stale-cloud-origin.supabase.co',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stderr = '';
  child.stderr.on('data', (c) => (stderr += c.toString()));
  const baseUrl = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1000) });
      if (res.status === 200) {
        return { baseUrl, stop: () => child.kill('SIGTERM') };
      }
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  child.kill('SIGTERM');
  throw new Error(`Timed out starting storefront: ${stderr.slice(-400)}`);
}

async function main() {
  const apiPort = 4299;
  const storefrontPort = 3299;

  const TENANT_A = '11111111-1111-4111-8111-111111111111';
  const STORE_A = 'aaaa1111-0000-4000-8000-000000000001';
  const TENANT_B = '22222222-2222-4222-8222-222222222222';
  const STORE_B = 'bbbb2222-0000-4000-8000-000000000002';
  const TENANT_C = '33333333-3333-4333-8333-333333333333';
  const STORE_C = 'cccc3333-0000-4000-8000-000000000003';

  const iconRed192 = makeSolidPng(192, 192, 220, 38, 38);
  const iconRed512 = makeSolidPng(512, 512, 220, 38, 38);
  const iconRed180 = makeSolidPng(180, 180, 220, 38, 38);
  const iconGreen256 = makeSolidPng(256, 256, 16, 185, 129);
  const iconBlue192 = makeSolidPng(192, 192, 37, 99, 235);
  const iconBlue512 = makeSolidPng(512, 512, 37, 99, 235);
  const iconBlue180 = makeSolidPng(180, 180, 37, 99, 235);

  let storeAVersion = '2026-12-11T01:00:00.000Z';
  let storeAUpdated = false;

  const storageBase = `http://127.0.0.1:${apiPort}/storage/v1/object/public/store-branding`;

  const getStorePayload = (key) => {
    if (key === 'loja-alfa/matriz') {
      const suffix = storeAUpdated ? 'v2' : 'v1';
      return {
        store: {
          id: STORE_A,
          name: 'Alfa Burger',
          slug: 'matriz',
          businessName: 'Alfa Alimentos',
          tenantSlug: 'loja-alfa',
          phone: null,
          addressSummary: null,
        },
        branding: {
          displayName: 'Alfa Burger',
          description: 'Hambúrgueres artesanais',
          primaryColor: '#dc2626',
          accentColor: '#991b1b',
          backgroundColor: '#fff5f5',
          surfaceColor: '#ffffff',
          textColor: '#111827',
          logoUrl: `${storageBase}/${TENANT_A}/${STORE_A}/logo/logo-${suffix}.png`,
          coverUrl: null,
          appIconUrl: `${storageBase}/${TENANT_A}/${STORE_A}/app_icon/app-${suffix}.png`,
          appIconMime: 'image/png',
          pwaIconUrls: {
            '192': `${storageBase}/${TENANT_A}/${STORE_A}/pwa/icon-${suffix}-192.png`,
            '512': `${storageBase}/${TENANT_A}/${STORE_A}/pwa/icon-${suffix}-512.png`,
            maskable: `${storageBase}/${TENANT_A}/${STORE_A}/pwa/icon-${suffix}-maskable.png`,
            apple: `${storageBase}/${TENANT_A}/${STORE_A}/pwa/icon-${suffix}-apple.png`,
          },
          shareImageUrl: null,
          hasCustomBranding: true,
          updatedAt: storeAVersion,
        },
      };
    }
    if (key === 'loja-beta/filial-2') {
      return {
        store: {
          id: STORE_B,
          name: 'Beta Sushi',
          slug: 'filial-2',
          businessName: 'Beta Gastronomia',
          tenantSlug: 'loja-beta',
          phone: null,
          addressSummary: null,
        },
        branding: {
          displayName: 'Beta Sushi Bar',
          description: 'Culinária japonesa',
          primaryColor: '#10b981',
          accentColor: '#047857',
          backgroundColor: '#ecfdf5',
          surfaceColor: '#ffffff',
          textColor: '#064e3b',
          logoUrl: `${storageBase}/${TENANT_B}/${STORE_B}/logo/beta-logo.png`,
          coverUrl: null,
          appIconUrl: null,
          appIconMime: null,
          pwaIconUrls: { '192': null, '512': null, maskable: null, apple: null },
          shareImageUrl: null,
          hasCustomBranding: true,
          updatedAt: '2026-12-11T02:00:00.000Z',
        },
      };
    }
    if (key === 'sem-marca/unidade-1') {
      return {
        store: {
          id: STORE_C,
          name: 'Unidade Padrão',
          slug: 'unidade-1',
          businessName: 'Sem Marca',
          tenantSlug: 'sem-marca',
          phone: null,
          addressSummary: null,
        },
        branding: {
          displayName: 'Unidade Padrão',
          description: null,
          primaryColor: '#c84b31',
          accentColor: '#1f513f',
          backgroundColor: '#f7f4ef',
          surfaceColor: '#ffffff',
          textColor: '#171411',
          logoUrl: null,
          coverUrl: null,
          appIconUrl: null,
          appIconMime: null,
          pwaIconUrls: { '192': null, '512': null, maskable: null, apple: null },
          shareImageUrl: null,
          hasCustomBranding: false,
          updatedAt: null,
        },
      };
    }
    return null;
  };

  const apiServer = http.createServer((req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${apiPort}`);
    const brandingMatch = url.pathname.match(/^\/api\/public\/menu\/([^/]+)\/([^/]+)\/branding$/);
    if (brandingMatch) {
      const payload = getStorePayload(`${brandingMatch[1]}/${brandingMatch[2]}`);
      if (!payload) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Not found' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
      return;
    }

    const menuMatch = url.pathname.match(/^\/api\/public\/menu\/([^/]+)\/([^/]+)$/);
    if (menuMatch) {
      const payload = getStorePayload(`${menuMatch[1]}/${menuMatch[2]}`);
      if (!payload) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Not found' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ...payload, categories: [], products: [], combos: [], showcases: [], pizzas: [], nextOffset: null }));
      return;
    }

    // Storage assets
    if (url.pathname.startsWith(`/storage/v1/object/public/store-branding/${TENANT_A}/${STORE_A}/`)) {
      const isV2 = url.pathname.includes('-v2');
      let buf = isV2 ? iconBlue192 : iconRed192;
      if (url.pathname.includes('-512') || url.pathname.includes('-maskable')) {
        buf = isV2 ? iconBlue512 : iconRed512;
      } else if (url.pathname.includes('-apple')) {
        buf = isV2 ? iconBlue180 : iconRed180;
      }
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(buf);
      return;
    }
    if (url.pathname.startsWith(`/storage/v1/object/public/store-branding/${TENANT_B}/${STORE_B}/`)) {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(iconGreen256);
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => apiServer.listen(apiPort, '127.0.0.1', resolve));
  const storefront = await startNextStorefront(storefrontPort, apiPort);

  try {
    const default192 = fs.readFileSync(path.join(root, 'apps/storefront/public/icons/icon-192.png'));

    // 1. HTML metadata links for Store A & Store B
    const htmlA = await (await fetch(`${storefront.baseUrl}/menu/loja-alfa/matriz`)).text();
    assert.match(htmlA, /href="\/menu\/loja-alfa\/matriz\/manifest\.webmanifest\?v=/);
    assert.match(htmlA, /href="\/menu\/loja-alfa\/matriz\/pwa-icon\/192\?v=/);
    assert.match(htmlA, /href="\/menu\/loja-alfa\/matriz\/pwa-icon\/apple\?v=/);

    const htmlB = await (await fetch(`${storefront.baseUrl}/menu/loja-beta/filial-2`)).text();
    assert.match(htmlB, /href="\/menu\/loja-beta\/filial-2\/manifest\.webmanifest\?v=/);
    assert.doesNotMatch(htmlB, /loja-alfa/);

    // 2. Manifests for Store A, Store B, Store C
    const manARes = await fetch(`${storefront.baseUrl}/menu/loja-alfa/matriz/manifest.webmanifest`);
    assert.equal(manARes.status, 200);
    assert.match(manARes.headers.get('cache-control') || '', /max-age=0, must-revalidate/);
    const manA = await manARes.json();
    assert.equal(manA.id, '/menu/loja-alfa/matriz');
    assert.equal(manA.start_url, '/menu/loja-alfa/matriz');
    assert.equal(manA.scope, '/menu/loja-alfa/matriz');
    assert.equal(manA.name, 'Alfa Burger');
    assert.equal(manA.short_name, 'Alfa Burger');

    const manB = await (await fetch(`${storefront.baseUrl}/menu/loja-beta/filial-2/manifest.webmanifest`)).json();
    assert.equal(manB.id, '/menu/loja-beta/filial-2');
    assert.equal(manB.name, 'Beta Sushi Bar');
    assert.equal(manB.short_name, 'Beta Sushi B');

    const manC = await (await fetch(`${storefront.baseUrl}/menu/sem-marca/unidade-1/manifest.webmanifest`)).json();
    assert.equal(manC.id, '/menu/sem-marca/unidade-1');
    assert.equal(manC.name, 'Unidade Padrão');

    // 3. Icons via compiled Next.js server: dimensions, Content-Type, and fallback
    const expectedDims = { '192': [192, 192], '512': [512, 512], maskable: [512, 512], apple: [180, 180] };
    for (const kind of ['192', '512', 'maskable', 'apple']) {
      const resA = await fetch(`${storefront.baseUrl}/menu/loja-alfa/matriz/pwa-icon/${kind}`);
      assert.equal(resA.status, 200);
      assert.equal(resA.headers.get('content-type'), 'image/png');
      const bufA = Buffer.from(await resA.arrayBuffer());
      assert.equal(bufA.readUInt32BE(16), expectedDims[kind][0]);
      assert.equal(bufA.readUInt32BE(20), expectedDims[kind][1]);

      const resC = await fetch(`${storefront.baseUrl}/menu/sem-marca/unidade-1/pwa-icon/${kind}`);
      assert.equal(resC.status, 200);
      assert.equal(resC.headers.get('content-type'), 'image/png');
    }

    const resC192 = await fetch(`${storefront.baseUrl}/menu/sem-marca/unidade-1/pwa-icon/192`);
    const bufC192 = Buffer.from(await resC192.arrayBuffer());
    assert.equal(sha256(bufC192), sha256(default192), 'Store without custom icon must use default fallback');

    // 4. Branding update invalidation (new version param in HTML & manifest)
    storeAUpdated = true;
    storeAVersion = '2026-12-11T03:00:00.000Z';

    const htmlA2 = await (await fetch(`${storefront.baseUrl}/menu/loja-alfa/matriz`)).text();
    assert.match(htmlA2, /manifest\.webmanifest\?v=2026-12-11T03%3A00%3A00\.000Z/);

    const manA2 = await (await fetch(`${storefront.baseUrl}/menu/loja-alfa/matriz/manifest.webmanifest`)).json();
    assert.ok(manA2.icons[0].src.includes('2026-12-11T03%3A00%3A00.000Z'));

    console.log('MVP16D2_PWA_WHITELABEL_E2E_OK');
  } finally {
    storefront.stop();
    apiServer.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

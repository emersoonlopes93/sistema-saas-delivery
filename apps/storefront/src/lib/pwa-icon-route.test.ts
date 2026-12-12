import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      !path.extname(specifier) &&
      context.parentURL?.startsWith('file:')
    ) {
      const candidate = path.resolve(path.dirname(fileURLToPath(context.parentURL)), `${specifier}.ts`);
      if (fsSync.existsSync(candidate)) {
        return nextResolve(pathToFileURL(candidate).href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

const { resolvePwaIconPayload } = await import('./pwa-icon-service.ts');

function makeSolidPng(width: number, height: number, r: number, g: number, b: number): Buffer {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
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

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

test('PWA manifest and pwa-icon routes serve distinct store-specific PNGs, fallback, and branding updates', async () => {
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
  let port = 0;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    const storageBase = `http://127.0.0.1:${port}/storage/v1/object/public/store-branding`;
    const m = url.pathname.match(/^\/api\/public\/menu\/([^/]+)\/([^/]+)\/branding$/);
    if (m) {
      const key = `${m[1]}/${m[2]}`;
      if (key === 'loja-alfa/matriz') {
        const s = storeAUpdated ? 'v2' : 'v1';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            store: { id: STORE_A, name: 'Alfa Burger', slug: 'matriz', businessName: 'Alfa', tenantSlug: 'loja-alfa', phone: null, addressSummary: null },
            branding: {
              displayName: 'Alfa Burger',
              description: 'Burgers',
              primaryColor: '#dc2626',
              accentColor: '#991b1b',
              backgroundColor: '#fff5f5',
              surfaceColor: '#ffffff',
              textColor: '#111827',
              logoUrl: `${storageBase}/${TENANT_A}/${STORE_A}/logo/logo-${s}.png`,
              coverUrl: null,
              appIconUrl: `${storageBase}/${TENANT_A}/${STORE_A}/app_icon/app-${s}.png`,
              appIconMime: 'image/png',
              pwaIconUrls: {
                '192': `${storageBase}/${TENANT_A}/${STORE_A}/pwa/icon-${s}-192.png`,
                '512': `${storageBase}/${TENANT_A}/${STORE_A}/pwa/icon-${s}-512.png`,
                maskable: `${storageBase}/${TENANT_A}/${STORE_A}/pwa/icon-${s}-maskable.png`,
                apple: `${storageBase}/${TENANT_A}/${STORE_A}/pwa/icon-${s}-apple.png`,
              },
              shareImageUrl: null,
              hasCustomBranding: true,
              updatedAt: storeAVersion,
            },
          }),
        );
        return;
      }
      if (key === 'loja-beta/filial-2') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            store: { id: STORE_B, name: 'Beta Sushi', slug: 'filial-2', businessName: 'Beta', tenantSlug: 'loja-beta', phone: null, addressSummary: null },
            branding: {
              displayName: 'Beta Sushi Bar',
              description: 'Sushi',
              primaryColor: '#10b981',
              accentColor: '#047857',
              backgroundColor: '#ecfdf5',
              surfaceColor: '#ffffff',
              textColor: '#064e3b',
              logoUrl: `${storageBase}/${TENANT_B}/${STORE_B}/logo/beta.png`,
              coverUrl: null,
              appIconUrl: null,
              appIconMime: null,
              pwaIconUrls: { '192': null, '512': null, maskable: null, apple: null },
              shareImageUrl: null,
              hasCustomBranding: true,
              updatedAt: '2026-12-11T02:00:00.000Z',
            },
          }),
        );
        return;
      }
      if (key === 'sem-marca/unidade-1') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            store: { id: STORE_C, name: 'Unidade Padrão', slug: 'unidade-1', businessName: 'Sem Marca', tenantSlug: 'sem-marca', phone: null, addressSummary: null },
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
          }),
        );
        return;
      }
    }

    if (url.pathname.startsWith(`/storage/v1/object/public/store-branding/${TENANT_A}/${STORE_A}/`)) {
      const isV2 = url.pathname.includes('-v2');
      let buf = isV2 ? iconBlue192 : iconRed192;
      if (url.pathname.includes('-512') || url.pathname.includes('-maskable')) buf = isV2 ? iconBlue512 : iconRed512;
      else if (url.pathname.includes('-apple')) buf = isV2 ? iconBlue180 : iconRed180;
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

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as { port: number }).port;

  const prevApiUrl = process.env.NEXT_PUBLIC_API_URL;
  const prevInternalUrl = process.env.STOREFRONT_INTERNAL_API_URL;
  const prevSupabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const prevCwd = process.cwd();

  process.env.NEXT_PUBLIC_API_URL = `http://127.0.0.1:${port}/api`;
  process.env.STOREFRONT_INTERNAL_API_URL = `http://127.0.0.1:${port}/api`;
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://stale-cloud.supabase.co';
  process.chdir(path.resolve(import.meta.dirname, '../..'));

  try {
    const publicIconsDir = path.join(process.cwd(), 'public/icons');
    const default192 = await fs.readFile(path.join(publicIconsDir, 'icon-192.png'));

    const expectedDims: Record<string, [number, number]> = {
      '192': [192, 192],
      '512': [512, 512],
      maskable: [512, 512],
      apple: [180, 180],
    };

    const hashesA: Record<string, string> = {};
    const hashesB: Record<string, string> = {};

    for (const kind of ['192', '512', 'maskable', 'apple']) {
      const resA = await resolvePwaIconPayload({
        tenantSlug: 'loja-alfa',
        storeSlug: 'matriz',
        kind,
        requestUrl: `http://127.0.0.1/menu/loja-alfa/matriz/pwa-icon/${kind}?v=1`,
        publicIconsDir,
      });
      assert.equal(resA.ok, true);
      if (!resA.ok) throw new Error('expected ok');
      assert.equal(resA.headers['Content-Type'], 'image/png');
      const bufA = Buffer.from(resA.bytes);
      assert.equal(bufA.readUInt32BE(16), expectedDims[kind]![0]);
      assert.equal(bufA.readUInt32BE(20), expectedDims[kind]![1]);
      hashesA[kind] = sha256(bufA);

      const resB = await resolvePwaIconPayload({
        tenantSlug: 'loja-beta',
        storeSlug: 'filial-2',
        kind,
        requestUrl: `http://127.0.0.1/menu/loja-beta/filial-2/pwa-icon/${kind}?v=1`,
        publicIconsDir,
      });
      assert.equal(resB.ok, true);
      if (!resB.ok) throw new Error('expected ok');
      assert.equal(resB.headers['Content-Type'], 'image/png');
      const bufB = Buffer.from(resB.bytes);
      assert.equal(bufB.readUInt32BE(16), expectedDims[kind]![0]);
      assert.equal(bufB.readUInt32BE(20), expectedDims[kind]![1]);
      hashesB[kind] = sha256(bufB);

      assert.notEqual(hashesA[kind], hashesB[kind], `Store A and Store B ${kind} icons must differ`);
    }

    assert.notEqual(hashesA['192'], sha256(default192), 'Store A must not fall back to default PedeHub icon');
    assert.notEqual(hashesB['192'], sha256(default192), 'Store B must not fall back to default PedeHub icon');

    const resC = await resolvePwaIconPayload({
      tenantSlug: 'sem-marca',
      storeSlug: 'unidade-1',
      kind: '192',
      requestUrl: 'http://127.0.0.1/menu/sem-marca/unidade-1/pwa-icon/192',
      publicIconsDir,
    });
    assert.equal(resC.ok, true);
    if (!resC.ok) throw new Error('expected ok');
    assert.equal(sha256(Buffer.from(resC.bytes)), sha256(default192), 'Store without custom icon must use default fallback');

    // Branding update invalidation
    storeAUpdated = true;
    storeAVersion = '2026-12-11T03:00:00.000Z';

    const resA2 = await resolvePwaIconPayload({
      tenantSlug: 'loja-alfa',
      storeSlug: 'matriz',
      kind: '192',
      requestUrl: `http://127.0.0.1/menu/loja-alfa/matriz/pwa-icon/192?v=${encodeURIComponent(storeAVersion)}`,
      publicIconsDir,
    });
    assert.equal(resA2.ok, true);
    if (!resA2.ok) throw new Error('expected ok');
    const bufA2 = Buffer.from(resA2.bytes);
    assert.equal(bufA2.readUInt32BE(16), 192);
    assert.equal(bufA2.readUInt32BE(20), 192);
    assert.notEqual(sha256(bufA2), hashesA['192'], 'Updated branding must return new icon bytes');

    // Legitimate absence of branding -> must-revalidate (not no-store)
    assert.equal(resC.headers['Cache-Control'], 'public, max-age=0, must-revalidate');
  } finally {
    process.chdir(prevCwd);
    if (prevApiUrl === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = prevApiUrl;
    if (prevInternalUrl === undefined) delete process.env.STOREFRONT_INTERNAL_API_URL;
    else process.env.STOREFRONT_INTERNAL_API_URL = prevInternalUrl;
    if (prevSupabaseUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevSupabaseUrl;
    server.close();
  }
});

test('PWA icon route enforces identity, fallback chain, and no-store on transient/unverified failures', async () => {
  const TENANT_A = '11111111-1111-4111-8111-111111111111';
  const STORE_A = 'aaaa1111-0000-4000-8000-000000000001';
  const STORE_OTHER = 'dddd4444-0000-4000-8000-000000000004';
  const iconFallbackPurple = makeSolidPng(256, 256, 147, 51, 234);

  let mode: 'legacy-no-id' | 'wrong-slug' | 'pregen-500-app-ok' | 'all-storage-500' | 'api-500' = 'legacy-no-id';
  let storageRequests = 0;
  let port = 0;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    const storageBase = `http://127.0.0.1:${port}/storage/v1/object/public/store-branding`;

    if (url.pathname === '/api/public/menu/loja-alfa/matriz/branding') {
      if (mode === 'legacy-no-id' || mode === 'api-500') {
        res.writeHead(500);
        res.end();
        return;
      }
      if (mode === 'wrong-slug') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            store: { id: STORE_OTHER, name: 'Outra Loja', slug: 'outra', businessName: 'Outro', tenantSlug: 'outro-tenant' },
            branding: {
              displayName: 'Outra Loja',
              primaryColor: '#000000',
              accentColor: '#000000',
              backgroundColor: '#ffffff',
              surfaceColor: '#ffffff',
              textColor: '#000000',
              logoUrl: `${storageBase}/${TENANT_A}/${STORE_OTHER}/logo/other.png`,
              appIconUrl: null,
              pwaIconUrls: { '192': null, '512': null, maskable: null, apple: null },
              hasCustomBranding: true,
              updatedAt: '2026-12-11T04:00:00.000Z',
            },
          }),
        );
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          store: { id: STORE_A, name: 'Alfa', slug: 'matriz', businessName: 'Alfa', tenantSlug: 'loja-alfa' },
          branding: {
            displayName: 'Alfa',
            primaryColor: '#dc2626',
            accentColor: '#991b1b',
            backgroundColor: '#ffffff',
            surfaceColor: '#ffffff',
            textColor: '#111827',
            logoUrl: `${storageBase}/${TENANT_A}/${STORE_A}/logo/logo.png`,
            appIconUrl: `${storageBase}/${TENANT_A}/${STORE_A}/app_icon/app.png`,
            pwaIconUrls: {
              '192': `${storageBase}/${TENANT_A}/${STORE_A}/pwa/pregen-192.png`,
              '512': null,
              maskable: null,
              apple: null,
            },
            hasCustomBranding: true,
            updatedAt: '2026-12-11T04:00:00.000Z',
          },
        }),
      );
      return;
    }

    if (url.pathname === '/api/public/menu/loja-alfa/matriz') {
      if (mode === 'legacy-no-id') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            store: { name: 'Alfa Legacy', slug: 'matriz', tenantSlug: 'loja-alfa' },
            branding: {
              displayName: 'Alfa Legacy',
              logoUrl: `${storageBase}/${TENANT_A}/${STORE_A}/logo/logo.png`,
              pwaIconUrls: { '192': `${storageBase}/${TENANT_A}/${STORE_A}/pwa/pregen-192.png` },
            },
          }),
        );
        return;
      }
      res.writeHead(500);
      res.end();
      return;
    }

    if (url.pathname.startsWith('/storage/v1/object/public/store-branding/')) {
      storageRequests += 1;
      if (mode === 'all-storage-500' || url.pathname.includes('pregen-192.png')) {
        res.writeHead(500);
        res.end();
        return;
      }
      if (url.pathname.includes('app.png')) {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(iconFallbackPurple);
        return;
      }
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as { port: number }).port;

  const prevApiUrl = process.env.NEXT_PUBLIC_API_URL;
  const prevInternalUrl = process.env.STOREFRONT_INTERNAL_API_URL;
  const prevCwd = process.cwd();
  process.env.NEXT_PUBLIC_API_URL = `http://127.0.0.1:${port}/api`;
  process.env.STOREFRONT_INTERNAL_API_URL = `http://127.0.0.1:${port}/api`;
  process.chdir(path.resolve(import.meta.dirname, '../..'));

  try {
    const publicIconsDir = path.join(process.cwd(), 'public/icons');
    const default192 = await fs.readFile(path.join(publicIconsDir, 'icon-192.png'));

    // 1. Legacy endpoint without store.id -> must NOT fetch storage, returns default with no-store
    mode = 'legacy-no-id';
    storageRequests = 0;
    const legacyRes = await resolvePwaIconPayload({
      tenantSlug: 'loja-alfa',
      storeSlug: 'matriz',
      kind: '192',
      requestUrl: 'http://127.0.0.1/menu/loja-alfa/matriz/pwa-icon/192',
      publicIconsDir,
    });
    assert.equal(legacyRes.ok, true);
    if (!legacyRes.ok) throw new Error('expected ok');
    assert.equal(storageRequests, 0, 'Must not fetch storage when store.id is missing');
    assert.equal(legacyRes.headers['Cache-Control'], 'no-store');
    assert.equal(sha256(Buffer.from(legacyRes.bytes)), sha256(default192));

    // 2. Response belonging to another store/slug -> must NOT fetch storage, returns default with no-store
    mode = 'wrong-slug';
    storageRequests = 0;
    const wrongSlugRes = await resolvePwaIconPayload({
      tenantSlug: 'loja-alfa',
      storeSlug: 'matriz',
      kind: '192',
      requestUrl: 'http://127.0.0.1/menu/loja-alfa/matriz/pwa-icon/192',
      publicIconsDir,
    });
    assert.equal(wrongSlugRes.ok, true);
    if (!wrongSlugRes.ok) throw new Error('expected ok');
    assert.equal(storageRequests, 0, 'Must not fetch storage when slugs mismatch');
    assert.equal(wrongSlugRes.headers['Cache-Control'], 'no-store');

    // 3. Pre-generated 500 -> falls back to appIconUrl and renders 192x192 custom PNG
    mode = 'pregen-500-app-ok';
    const chainedRes = await resolvePwaIconPayload({
      tenantSlug: 'loja-alfa',
      storeSlug: 'matriz',
      kind: '192',
      requestUrl: 'http://127.0.0.1/menu/loja-alfa/matriz/pwa-icon/192?v=1',
      publicIconsDir,
    });
    assert.equal(chainedRes.ok, true);
    if (!chainedRes.ok) throw new Error('expected ok');
    const chainedBuf = Buffer.from(chainedRes.bytes);
    assert.equal(chainedBuf.readUInt32BE(16), 192);
    assert.equal(chainedBuf.readUInt32BE(20), 192);
    assert.notEqual(sha256(chainedBuf), sha256(default192), 'Chained fallback to appIconUrl must render custom icon');

    // 4. All storage assets fail -> fallback with no-store
    mode = 'all-storage-500';
    const storageFailRes = await resolvePwaIconPayload({
      tenantSlug: 'loja-alfa',
      storeSlug: 'matriz',
      kind: '192',
      requestUrl: 'http://127.0.0.1/menu/loja-alfa/matriz/pwa-icon/192',
      publicIconsDir,
    });
    assert.equal(storageFailRes.ok, true);
    if (!storageFailRes.ok) throw new Error('expected ok');
    assert.equal(storageFailRes.headers['Cache-Control'], 'no-store');

    // 5. API completely unavailable -> fallback with no-store
    mode = 'api-500';
    const apiFailRes = await resolvePwaIconPayload({
      tenantSlug: 'loja-alfa',
      storeSlug: 'matriz',
      kind: '192',
      requestUrl: 'http://127.0.0.1/menu/loja-alfa/matriz/pwa-icon/192',
      publicIconsDir,
    });
    assert.equal(apiFailRes.ok, true);
    if (!apiFailRes.ok) throw new Error('expected ok');
    assert.equal(apiFailRes.headers['Cache-Control'], 'no-store');
  } finally {
    process.chdir(prevCwd);
    if (prevApiUrl === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = prevApiUrl;
    if (prevInternalUrl === undefined) delete process.env.STOREFRONT_INTERNAL_API_URL;
    else process.env.STOREFRONT_INTERNAL_API_URL = prevInternalUrl;
    server.close();
  }
});

#!/usr/bin/env node
'use strict';
// MVP-16D Visual, Functional, White-label, PWA, SSR & Consumer Portal E2E Verification (Playwright Chromium).
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { chromium } = require('@playwright/test');
const { assertStorefrontCover } = require('./lib/assert-storefront-cover.cjs');

const root = path.resolve(__dirname, '..');

function makeSolidPng(width, height, r = 200, g = 75, b = 49) {
  // Minimal valid RGBA PNG generator using zlib.deflateSync (zero external deps)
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
  ihdr[9] = 6; // RGBA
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

async function startNextApp(appDir, port, extraEnv = {}) {
  const nextBin = path.join(root, 'apps', appDir, 'node_modules/next/dist/bin/next');
  const child = spawn(process.execPath, [nextBin, 'start', '-p', String(port), '-H', '127.0.0.1'], {
    cwd: path.join(root, 'apps', appDir),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      NEXT_PUBLIC_API_URL: 'http://127.0.0.1:4199/api',
      STOREFRONT_INTERNAL_API_URL: 'http://127.0.0.1:4199/api',
      NEXT_PUBLIC_STOREFRONT_URL: `http://127.0.0.1:${port}`,
      NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:4199',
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
      const res = await fetch(`${baseUrl}/api/health`, { redirect: 'manual', signal: AbortSignal.timeout(1000) });
      if (res.status > 0) return { baseUrl, stop: () => child.kill('SIGTERM') };
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  child.kill('SIGTERM');
  throw new Error(`Timed out starting ${appDir} on ${baseUrl}: ${stderr.slice(-500)}`);
}

async function main() {
  const { issueDeviceCheckoutTicket, exchangeDeviceTicket, readDeviceProfile } = require('../apps/api/dist/modules/orders/device-profile.js');
  process.env.CONSUMER_CLAIM_PROOF_SECRET = 'synthetic-storefront-device-e2e-only';
  const argIdx = process.argv.indexOf('--screenshot-dir');
  const screenshotDir =
    argIdx !== -1 && process.argv[argIdx + 1]
      ? path.resolve(process.argv[argIdx + 1])
      : path.join(os.tmpdir(), 'pedehub-mvp16d-screenshots');
  fs.mkdirSync(screenshotDir, { recursive: true });

  // Tall 360x720 portrait PNG specifically to verify .detail-image never distorts or crops!
  const portraitPng = makeSolidPng(360, 720, 185, 28, 28);
  const squarePng = makeSolidPng(256, 256, 30, 58, 138);
  const coverPng = makeSolidPng(1200, 400, 24, 48, 36);

  const STORES = {
    'kigula-delivery/kigula-delivery': {
      store: {
        id: 'aaaa1111-0000-4000-8000-000000000001',
        name: 'Kigula Burger',
        slug: 'kigula-delivery',
        businessName: 'Kigula Alimentos',
        tenantSlug: 'kigula-delivery',
        phone: '11999990001',
        addressSummary: 'Av. Brasil, 500 · Centro · São Paulo/SP',
      },
      branding: {
        displayName: 'Kigula Burger',
        description: 'Burgers artesanais na brasa com entrega rápida.',
        primaryColor: '#b91c1c',
        accentColor: '#1e3a8a',
        backgroundColor: '#faf7f2',
        surfaceColor: '#ffffff',
        textColor: '#171411',
        logoUrl: 'http://127.0.0.1:4199/storage/v1/object/public/store-branding/11111111-1111-4111-8111-111111111111/aaaa1111-0000-4000-8000-000000000001/logo/portrait.png',
        coverUrl: 'http://127.0.0.1:4199/storage/v1/object/public/store-branding/11111111-1111-4111-8111-111111111111/aaaa1111-0000-4000-8000-000000000001/cover/cover.png',
        appIconUrl: 'http://127.0.0.1:4199/storage/v1/object/public/store-branding/11111111-1111-4111-8111-111111111111/aaaa1111-0000-4000-8000-000000000001/app_icon/icon.png',
        appIconMime: 'image/png',
        shareImageUrl: 'http://127.0.0.1:4199/storage/v1/object/public/store-branding/11111111-1111-4111-8111-111111111111/aaaa1111-0000-4000-8000-000000000001/cover/cover.png',
        hasCustomBranding: true,
        updatedAt: '2026-12-01T12:00:00.000Z',
      },
    },
    'xeque-mate/matriz': {
      store: {
        id: 'bbbb2222-0000-4000-8000-000000000002',
        name: 'Xeque Mate Pizzaria',
        slug: 'matriz',
        publicSlug: 'xeque-mate',
        businessName: 'Xeque Mate LTDA',
        tenantSlug: 'xeque-mate',
        phone: '11988880002',
        addressSummary: 'Rua das Flores, 120 · Jardins · São Paulo/SP',
      },
      branding: {
        displayName: 'Xeque Mate Pizzaria',
        description: 'Pizzas napolitanas fermentação 48h.',
        primaryColor: '#047857',
        accentColor: '#0f172a',
        backgroundColor: '#f0fdf4',
        surfaceColor: '#ffffff',
        textColor: '#0f172a',
        logoUrl: null,
        coverUrl: null,
        appIconUrl: null,
        appIconMime: null,
        shareImageUrl: null,
        hasCustomBranding: true,
        updatedAt: '2026-12-01T12:00:00.000Z',
      },
    },
    'sem-marca/unidade-1': {
      store: {
        id: 'cccc3333-0000-4000-8000-000000000003',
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
        shareImageUrl: null,
        hasCustomBranding: false,
        updatedAt: null,
      },
    },
  };

  const CAT_ID = '11111111-1111-4111-8111-111111111111';
  const PROD_A = '22222222-2222-4222-8222-222222222221';
  const PROD_B = '22222222-2222-4222-8222-222222222222';
  const VAR_A = '33333333-3333-4333-8333-333333333331';
  const OPT_A = '44444444-4444-4444-8444-444444444441';
  const ORDER_TOKEN = '55555555-5555-4555-8555-555555555551';
  const ORDER_ID = '66666666-6666-4666-8666-666666666661';

  const consumerProfile = {
    id: 'ca-e2e-1',
    fullName: 'Ana Consumidora',
    email: 'ana@cliente.test',
    phone: '11999991234',
    phoneVerified: true,
    emailVerified: true,
    marketingOptIn: true,
    whatsappOptIn: false,
    pushOptIn: false,
    privacyAcceptedAt: '2026-12-01T12:00:00.000Z',
    createdAt: '2026-12-01T12:00:00.000Z',
  };

  const apiStub = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1:4199');
    if (url.pathname.startsWith('/storage/v1/object/public/store-branding/')) {
      res.setHeader('Content-Type', 'image/png');
      if (url.pathname.endsWith('portrait.png')) return res.end(portraitPng);
      if (url.pathname.endsWith('cover.png')) return res.end(coverPng);
      return res.end(squarePng);
    }

    let bodyRaw = '';
    req.on('data', (chunk) => (bodyRaw += chunk));
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (url.pathname === '/api/public/links/resolve/xeque-mate' || url.pathname === '/api/public/links/resolve/xeque-antigo') {
        return res.end(JSON.stringify({ tenantSlug: 'xeque-mate', storeSlug: 'matriz', publicSlug: 'xeque-mate', canonicalPath: '/xeque-mate', isHistoricalAlias: url.pathname.endsWith('xeque-antigo') }));
      }
      const menuMatch = /^\/api\/public\/menu\/([^/]+)\/([^/]+)(\/.*)?$/.exec(url.pathname);
      if (menuMatch) {
        const key = `${decodeURIComponent(menuMatch[1])}/${decodeURIComponent(menuMatch[2])}`;
        const sub = menuMatch[3] || '';
        const storeEntry = STORES[key];
        if (!storeEntry) {
          res.statusCode = 404;
          return res.end(JSON.stringify({ message: 'Loja indisponível' }));
        }
        if (sub === '/branding') {
          return res.end(JSON.stringify(storeEntry));
        }
        if (sub === '' || sub === '/') {
          return res.end(
            JSON.stringify({
              store: storeEntry.store,
              branding: storeEntry.branding,
              categories: [{ id: CAT_ID, name: 'Burgers na Brasa', description: 'Feitos na hora' }],
              products: [
                {
                  id: PROD_A,
                  name: 'X-Bacon Duplo',
                  description: 'Dois blends de 160g, cheddar e bacon crocante.',
                  categoryId: CAT_ID,
                  available: true,
                  minPriceCents: 3490,
                  imageUrl: 'http://127.0.0.1:4199/storage/v1/object/public/store-branding/a/portrait.png',
                },
                {
                  id: PROD_B,
                  name: 'Combo Clássico Esgotado',
                  description: 'Temporariamente indisponível nesta unidade.',
                  categoryId: CAT_ID,
                  available: false,
                  minPriceCents: null,
                  imageUrl: null,
                },
              ],
              nextOffset: null,
            }),
          );
        }
        if (sub === `/products/${PROD_A}`) {
          return res.end(
            JSON.stringify({
              id: PROD_A,
              name: 'X-Bacon Duplo',
              description: 'Dois blends de 160g, cheddar e bacon crocante.',
              imageUrl: 'http://127.0.0.1:4199/storage/v1/object/public/store-branding/a/portrait.png',
              variants: [{ id: VAR_A, name: 'Individual', priceCents: 3490 }],
              groups: [
                {
                  id: 'g1',
                  name: 'Adicionais',
                  description: null,
                  min: 0,
                  max: 2,
                  free: 0,
                  maxPerOption: 2,
                  options: [{ id: OPT_A, name: 'Extra Cheddar', description: null, priceCents: 400, max: 2 }],
                },
              ],
            }),
          );
        }
        if (sub === `/products/${PROD_A}/price`) {
          const parsed = JSON.parse(bodyRaw || '{}');
          const extras = (parsed.selections || []).reduce((n, s) => n + s.quantity * 400, 0);
          return res.end(JSON.stringify({ baseCents: 3490, extrasCents: extras, totalCents: 3490 + extras }));
        }
        if (sub === '/checkout') {
          return res.end(
            JSON.stringify({
              deliveryEnabled: true,
              pickupEnabled: true,
              minOrderCents: 1500,
              defaultPrepTimeMinutes: 25,
              deliveryCheckoutMode: 'zone',
              payments: { cash: true, card: true, pix: true },
              onlinePixEnabled: false,
              zones: [{ id: 'z1', name: 'Centro', fee_cents: 600 }],
              operating: {
                status: 'open',
                reason: 'scheduled_open',
                manualOverride: 'none',
                manualOverrideUntil: null,
                isPaused: false,
                pauseReason: null,
                pauseUntil: null,
                scheduleEnforced: true,
                deliveryOutsideHoursPolicy: 'reject',
                pickupOutsideHoursPolicy: 'reject',
                nextOpeningAt: null,
              },
            }),
          );
        }
        const scope = { tenantId: key.split('/')[0], storeId: storeEntry.store.id };
        if (sub === '/device-profile' && req.method === 'POST') {
          const { ticket, token } = JSON.parse(bodyRaw || '{}');
          return res.end(JSON.stringify(ticket !== undefined
            ? exchangeDeviceTicket(scope, ticket, token)
            : { profile: readDeviceProfile(scope, token) }));
        }
        if (sub === '/orders' && req.method === 'POST') {
          const deviceProfileTicket = issueDeviceCheckoutTicket(scope, JSON.parse(bodyRaw || '{}'), { publicToken: ORDER_TOKEN, orderNumber: 201 });
          return res.end(
            JSON.stringify({
              id: ORDER_ID,
              deviceProfileTicket,
              publicToken: ORDER_TOKEN,
              orderNumber: 201,
              subtotalCents: 3490,
              discountCents: 0,
              totalCents: 3490,
              deliveryFeeCents: 0,
              operationalStatus: 'pending',
              paymentStatus: 'pending',
            }),
          );
        }
      }

      if (url.pathname === '/api/public/customer-auth/login' && req.method === 'POST') {
        return res.end(
          JSON.stringify({
            accessToken: 'consumer.jwt.e2e',
            refreshToken: 'consumer.refresh.e2e',
            expiresAt: Math.floor(Date.now() / 1000) + 3600,
            consumer: consumerProfile,
            jar: {
              jarId: '00000000-0000-4000-8000-000000000e2e',
              jarGen: 1,
            },
          }),
        );
      }

      if (url.pathname === '/api/public/customer-auth/jar-check' && req.method === 'POST') {
        return res.end(
          JSON.stringify({
            valid: true,
            currentGeneration: 1,
            consumerId: consumerProfile.id,
          }),
        );
      }

      if (url.pathname === '/api/public/customer-auth/logout' && req.method === 'POST') {
        return res.end(JSON.stringify({ ok: true, remoteRevoked: true }));
      }

      if (url.pathname.startsWith('/api/customer-portal/')) {
        if (req.headers.authorization !== 'Bearer consumer.jwt.e2e') {
          res.statusCode = 401;
          return res.end(JSON.stringify({ message: 'Unauthorized' }));
        }
        if (url.pathname === '/api/customer-portal/me') {
          return res.end(JSON.stringify(consumerProfile));
        }
        if (url.pathname === '/api/customer-portal/addresses') {
          return res.end(
            JSON.stringify({
              items: [
                {
                  id: 'addr-1',
                  label: 'Casa',
                  zipCode: '01310100',
                  street: 'Av. Paulista',
                  number: '1000',
                  complement: 'Apto 12',
                  neighborhood: 'Bela Vista',
                  city: 'São Paulo',
                  state: 'SP',
                  isDefault: true,
                },
              ],
            }),
          );
        }
        if (url.pathname.endsWith('/favorites')) {
          return res.end(JSON.stringify({ items: [{ productId: PROD_A, name: 'X-Bacon Duplo', available: true, minPriceCents: 3490 }] }));
        }
        if (url.pathname.endsWith('/orders')) {
          return res.end(
            JSON.stringify({
              activeOrders: [],
              historyOrders: [
                {
                  id: ORDER_ID,
                  publicToken: ORDER_TOKEN,
                  orderNumber: 201,
                  fulfillmentType: 'pickup',
                  totalCents: 3490,
                  paymentStatus: 'paid',
                  operationalStatus: 'delivered',
                  isActive: false,
                  createdAt: '2026-12-01T10:00:00.000Z',
                },
              ],
            }),
          );
        }
        if (url.pathname.endsWith(`/orders/${ORDER_ID}/rebuy`) && req.method === 'POST') {
          return res.end(
            JSON.stringify({
              orderId: ORDER_ID,
              items: [
                {
                  key: `${PROD_A}:${VAR_A}:`,
                  productId: PROD_A,
                  name: 'X-Bacon Duplo',
                  variantId: VAR_A,
                  variantName: 'Individual',
                  selections: [],
                  quantity: 1,
                  price: 3490,
                  previousUnitTotalCents: 3290,
                  priceChanged: true,
                  valid: true,
                },
              ],
              unavailableItems: [],
              priceChangedCount: 1,
              notice: 'Preços revalidados com o cardápio atual.',
            }),
          );
        }
        if (url.pathname.endsWith('/benefits')) {
          return res.end(
            JSON.stringify({
              enabled: true,
              policy: {
                sharedAcrossBranches: false,
                sharedAcrossTenants: false,
                note: 'Cupons, cashback e pontos são exclusivos desta unidade.',
              },
              coupons: [
                {
                  id: 'c1',
                  code: 'BEMVINDO10',
                  name: '10% de boas-vindas',
                  discountType: 'percentage',
                  discountValue: 10,
                  minOrderCents: 2000,
                },
              ],
              cashback: {
                enabled: true,
                balanceCents: 500,
                expiringSoonCents: 200,
                history: [{ id: 'cb1', type: 'earn', amountCents: 500, description: 'Pedido #201' }],
              },
              loyalty: {
                enabled: true,
                pointsBalance: 80,
                pointsPerReal: 1,
                rewards: [{ id: 'r1', name: 'Desconto R$ 5', pointsCost: 50, discountCents: 500, redeemable: true }],
              },
            }),
          );
        }
        if (url.pathname.endsWith('/after-sales')) {
          return res.end(JSON.stringify({ items: [] }));
        }
      }

      if (url.pathname === `/api/public/orders/${ORDER_TOKEN}`) {
        return res.end(
          JSON.stringify({
            publicToken: ORDER_TOKEN,
            orderNumber: 201,
            fulfillmentType: 'pickup',
            subtotalCents: 3490,
            deliveryFeeCents: 0,
            totalCents: 3490,
            paymentMethod: 'cash',
            paymentStatus: 'pending',
            operationalStatus: 'pending',
            createdAt: '2026-12-01T12:00:00.000Z',
            updatedAt: '2026-12-01T12:00:00.000Z',
            storeName: 'Kigula Burger',
            storePhone: '11999990001',
            items: [{ product_name: 'X-Bacon Duplo', variant_name: 'Individual', quantity: 1, total_cents: 3490 }],
            delivery: null,
            statusHistory: [{ status: 'pending', previousStatus: null, timestamp: '2026-12-01T12:00:00.000Z', reason: null }],
          }),
        );
      }

      res.end(JSON.stringify({ ok: true }));
    });
  });

  await new Promise((r) => apiStub.listen(4199, '127.0.0.1', r));
  const storefrontSrv = await startNextApp('storefront', 4122);
  // Exercise the real same-origin BFF route even when Chromium is unavailable.
  try {
    const host = storefrontSrv.baseUrl;
    const devicePath = '/api/consumer/device/kigula-delivery/kigula-delivery';
    const scope = { tenantId: 'kigula-delivery', storeId: STORES['kigula-delivery/kigula-delivery'].store.id };
    const ticket = issueDeviceCheckoutTicket(scope, { customer: { name: 'HTTP Visitante', phone: '11999990001' }, fulfillmentType: 'pickup' }, { publicToken: ORDER_TOKEN, orderNumber: 201 });
    const body = JSON.stringify({ ticket });
    const headers = { Origin: host, 'x-device-profile': '1', 'Content-Type': 'application/json' };
    const invalidOrigin = await fetch(host + devicePath, { method: 'POST', headers: { ...headers, Origin: 'https://foreign.invalid' }, body });
    assert.equal(invalidOrigin.status, 403);
    const noCustomHeader = await fetch(host + devicePath, { method: 'POST', headers: { Origin: host, 'Content-Type': 'application/json' }, body });
    assert.equal(noCustomHeader.status, 403);
    const invalid = await fetch(host + devicePath, { method: 'POST', headers, body: JSON.stringify({ ticket: 'invalid' }) });
    assert.equal(invalid.status, 400);
    const saved = await fetch(host + devicePath, { method: 'POST', headers, body });
    assert.equal(saved.status, 200);
    const data = await saved.json();
    assert.equal(data.profile.name, 'HTTP Visitante');
    assert.ok(!data.token);
    assert.match(saved.headers.get('cache-control'), /no-store/i);
    const setCookie = saved.headers.get('set-cookie');
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);
    const cookie = setCookie.split(';')[0];
    const read = await fetch(host + devicePath, { headers: { Cookie: cookie } });
    assert.equal((await read.json()).profile.orders[0].publicToken, ORDER_TOKEN);
    const fresh = await fetch(host + devicePath);
    assert.equal((await fresh.json()).profile, null);
    const wrongScope = await fetch(host + '/api/consumer/device/xeque-mate/matriz', { headers: { Cookie: cookie } });
    assert.equal((await wrongScope.json()).profile, null);
    const verified = await fetch(host + devicePath, { headers: { Cookie: cookie + '; pedehub_consumer_at=synthetic' } });
    assert.equal((await verified.json()).profile, null);
    const blocked = await fetch(host + devicePath, { method: 'POST', headers: { ...headers, Cookie: 'pedehub_consumer_at=synthetic' }, body });
    assert.equal(blocked.status, 409);
    const forgotten = await fetch(host + devicePath, { method: 'DELETE', headers: { ...headers, Cookie: cookie } });
    assert.equal(forgotten.status, 200);
    assert.match(forgotten.headers.get('set-cookie'), /Max-Age=0/i);
    console.log('DEVICE_PROFILE_HTTP_PASS');
  } catch (error) {
    storefrontSrv.stop();
    apiStub.close();
    throw error;
  }
  if (process.argv.includes('--device-http-only')) {
    storefrontSrv.stop();
    apiStub.close();
    return;
  }
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });

  const forwardBuiltApiOrigin = async (context) => {
    await context.route('http://localhost:3001/**', async (route) => {
      const req = route.request();
      const target = req.url().replace('http://localhost:3001', 'http://127.0.0.1:4199');
      const headers = { ...req.headers() };
      delete headers.host;
      const upstream = await fetch(target, {
        method: req.method(),
        headers,
        body: req.postDataBuffer() ?? undefined,
      });
      const body = Buffer.from(await upstream.arrayBuffer());
      const resHeaders = {};
      upstream.headers.forEach((v, k) => {
        if (k.toLowerCase() !== 'transfer-encoding') resHeaders[k] = v;
      });
      await route.fulfill({ status: upstream.status, headers: resHeaders, body });
    });
  };

  try {
    // 1. Validate SSR HTML (without JS), OpenGraph, Canonical, Manifest & Store-Isolated Icons
    const ssrRes = await fetch(`${storefrontSrv.baseUrl}/menu/kigula-delivery/kigula-delivery`);
    assert.equal(ssrRes.status, 200);
    const ssrHtml = await ssrRes.text();
    assert.match(ssrHtml, /Kigula Burger — Cardápio Digital/);
    assert.equal((ssrHtml.match(/aria-label="Compartilhar \/ QR Code"/g) || []).length, 1);
    assert.match(ssrHtml, /<header[^>]*>[\s\S]*?aria-label="Compartilhar \/ QR Code"[\s\S]*?<\/header>/);
    assert.match(ssrHtml, /property="og:image"/);
    assert.match(ssrHtml, /rel="canonical"/);
    assert.match(ssrHtml, /manifest\.webmanifest/);

    const mARes = await fetch(`${storefrontSrv.baseUrl}/menu/kigula-delivery/kigula-delivery/manifest.webmanifest`);
    assert.equal(mARes.status, 200);
    const mA = await mARes.json();
    assert.equal(mA.name, 'Kigula Burger');
    assert.notEqual(mA.name, 'Cardápio Digital — PedeHub');
    assert.equal(mA.theme_color, '#b91c1c');
    assert.equal(mA.id, '/menu/kigula-delivery/kigula-delivery');
    assert.ok(mA.icons.some((i) => i.sizes === '192x192' && i.src.includes('/menu/kigula-delivery/kigula-delivery/pwa-icon/192')));
    assert.ok(mA.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));

    const mBRes = await fetch(`${storefrontSrv.baseUrl}/menu/xeque-mate/matriz/manifest.webmanifest`);
    const mB = await mBRes.json();
    assert.equal(mB.name, 'Xeque Mate Pizzaria');
    assert.equal(mB.theme_color, '#047857');

    const mCRes = await fetch(`${storefrontSrv.baseUrl}/menu/sem-marca/unidade-1/manifest.webmanifest`);
    const mC = await mCRes.json();
    assert.equal(mC.name, 'Unidade Padrão');
    assert.equal(mC.theme_color, '#c84b31');

    const expectedIconSizes = { '192': [192, 192], '512': [512, 512], maskable: [512, 512], apple: [180, 180] };
    for (const kind of ['192', '512', 'maskable', 'apple']) {
      const iconRes = await fetch(`${storefrontSrv.baseUrl}/menu/kigula-delivery/kigula-delivery/pwa-icon/${kind}`);
      assert.equal(iconRes.status, 200);
      assert.match(iconRes.headers.get('content-type') || '', /^image\/png/);
      const iconBuf = Buffer.from(await iconRes.arrayBuffer());
      assert.equal(iconBuf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `pwa-icon/${kind} must return real PNG`);
      assert.equal(iconBuf.readUInt32BE(16), expectedIconSizes[kind][0], `pwa-icon/${kind} width mismatch`);
      assert.equal(iconBuf.readUInt32BE(20), expectedIconSizes[kind][1], `pwa-icon/${kind} height mismatch`);

      const fbIconRes = await fetch(`${storefrontSrv.baseUrl}/menu/sem-marca/unidade-1/pwa-icon/${kind}`);
      assert.equal(fbIconRes.status, 200);
      const fbBuf = Buffer.from(await fbIconRes.arrayBuffer());
      assert.equal(fbBuf.readUInt32BE(16), expectedIconSizes[kind][0], `fallback pwa-icon/${kind} width mismatch`);
      assert.equal(fbBuf.readUInt32BE(20), expectedIconSizes[kind][1], `fallback pwa-icon/${kind} height mismatch`);
    }

    // Verify BFF rejects mutating requests without CSRF token
    const noCsrfRes = await fetch(`${storefrontSrv.baseUrl}/api/consumer/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: storefrontSrv.baseUrl },
      body: JSON.stringify({ email: 'ana@cliente.test', password: 'SenhaSegura123' }),
    });
    assert.equal(noCsrfRes.status, 403, 'BFF must block POST without CSRF token');

    const orderHeadersRes = await fetch(`${storefrontSrv.baseUrl}/order/${ORDER_TOKEN}`);
    assert.equal(orderHeadersRes.status, 200);
    assert.match(orderHeadersRes.headers.get('x-robots-tag') || '', /noindex/);
    assert.equal(orderHeadersRes.headers.get('referrer-policy'), 'no-referrer');

    // 2. Playwright Visual & Functional E2E at 390px, 768px, 1280px
    const consoleErrors = [];
    const context390 = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await forwardBuiltApiOrigin(context390);
    const page = await context390.newPage();
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => consoleErrors.push(err.message));

    await page.goto(`${storefrontSrv.baseUrl}/menu/kigula-delivery/kigula-delivery`, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: 'Kigula Burger' }).waitFor();

    // Both requested source ratios fill the content width, including the desktop
    // 3:1 banner that previously hit the fixed 240px height limit.
    const coverImages = [
      { width: 1400, height: 768, png: makeSolidPng(1400, 768, 56, 24, 48) },
      { width: 1200, height: 400, png: coverPng },
      { width: 480, height: 720, png: makeSolidPng(480, 720, 48, 24, 56) },
    ];
    const coverContext = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    await forwardBuiltApiOrigin(coverContext);
    const coverPage = await coverContext.newPage();
    try {
      for (const fixture of coverImages) {
        await coverPage.route('**/cover/cover.png', route => route.fulfill({ contentType: 'image/png', body: fixture.png }));
        await coverPage.goto(`${storefrontSrv.baseUrl}/menu/kigula-delivery/kigula-delivery`, { waitUntil: 'networkidle' });
        for (const width of [320, 390, 768, 1280]) {
          await coverPage.setViewportSize({ width, height: 900 });
          await assertStorefrontCover(coverPage, 'storefront-cover', fixture.width, fixture.height);
        }
        await coverPage.unroute('**/cover/cover.png');
      }
    } finally {
      await coverContext.close();
    }

    // The previous API fixture intentionally omits priceFrom. The minimum must remain conservative.
    assert.match(await page.locator('button.product', { hasText: 'X-Bacon Duplo' }).locator('b').innerText(), /^A partir de /);

    await page.getByText('Preparo: 25 min', { exact: true }).waitFor();
    await page.getByText(/Pedido mínimo: R\$\s*15,00/).waitFor();
    await page.getByText('Entrega · prazo conforme endereço', { exact: true }).waitFor();

    // The favorite is an independent control sitting on the thumbnail (not a third layout column).
    const thumbnail = page.locator('button.product', { hasText: 'X-Bacon Duplo' }).locator('img');
    const favorite = page.getByRole('button', { name: 'Favoritar X-Bacon Duplo' });
    const thumbBox = await thumbnail.boundingBox();
    const favBox = await favorite.boundingBox();
    assert.ok(thumbBox && favBox && favBox.x >= thumbBox.x && favBox.x + favBox.width <= thumbBox.x + thumbBox.width + 1);
    assert.equal(await thumbnail.evaluate(el => getComputedStyle(el).objectFit), 'contain');

    async function assertMobileSheet() {
      for (const width of [320, 390, 768]) {
        await page.setViewportSize({ width, height: 844 });
        const sheet = page.locator('dialog[open]').last();
        await sheet.waitFor({ state: 'visible' });
        const box = await sheet.boundingBox();
        assert.ok(box && Math.abs(box.x) <= 1 && Math.abs(box.width - width) <= 1, `Sheet must be edge-to-edge at ${width}px: ${JSON.stringify(box)}`);
      }
      await page.setViewportSize({ width: 390, height: 844 });
    }

    // Check no horizontal overflow at 390px
    const overflow390 = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflow390, false, 'Zero horizontal overflow at 390px');
    await page.screenshot({ path: path.join(screenshotDir, 'storefront-390.png'), fullPage: false });

    // Open product detail modal and check .detail-image aspect ratio (360x720 portrait -> ratio 0.5)
    await page.locator('button.product', { hasText: 'X-Bacon Duplo' }).click();
    const detailImg = page.locator('img.detail-image');
    await detailImg.waitFor({ state: 'visible' });
    await assertMobileSheet();
    const imgMetrics = await detailImg.evaluate((img) => ({
      complete: img.complete,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
      clientWidth: img.clientWidth,
      clientHeight: img.clientHeight,
    }));
    assert.equal(imgMetrics.complete, true);
    assert.equal(imgMetrics.naturalWidth, 360);
    assert.equal(imgMetrics.naturalHeight, 720);
    const naturalRatio = imgMetrics.naturalWidth / imgMetrics.naturalHeight;
    const renderedRatio = imgMetrics.clientWidth / imgMetrics.clientHeight;
    assert.ok(Math.abs(naturalRatio - renderedRatio) < 0.06, `Expected full uncropped ratio ${naturalRatio}, got ${renderedRatio}`);
    await page.screenshot({ path: path.join(screenshotDir, 'storefront-detail-390.png') });

    // Add to cart -> Guest checkout
    await page.getByRole('button', { name: /Adicionar/i }).click();
    await page.getByRole('button', { name: /Sacola \(1\)/i }).click();
    await assertMobileSheet();
    await page.getByRole('button', { name: 'Finalizar pedido' }).click();
    await page.locator('input[name="name"]').fill('Visitante E2E');
    await page.locator('input[name="phone"]').fill('11999990001');
    await page.getByRole('button', { name: 'Confirmar pedido' }).click();
    await page.getByText('Seu pedido foi enviado para a loja.').waitFor();
    const whatsappLink = page.getByRole('link', { name: 'Enviar pedido pelo WhatsApp' });
    await whatsappLink.waitFor({state:'visible'});
    const whatsappUrl = new URL(await whatsappLink.getAttribute('href'));
    const whatsappMessage = whatsappUrl.searchParams.get('text');
    assert.equal(whatsappUrl.origin,'https://wa.me');
    assert.equal(whatsappUrl.pathname,'/5511999990001');
    assert.match(whatsappMessage,/#201/);
    assert.match(whatsappMessage,/X-Bacon Duplo/);
    assert.match(whatsappMessage,/34,90/);
    assert.ok(!whatsappMessage.includes(ORDER_TOKEN));
    assert.ok(!whatsappMessage.includes('Visitante E2E'));
    // Layout regression: all three actions occupy independent, full-width touch targets.
    for (const [width,height] of [[320,568],[358,800],[390,844],[1280,900]]) {
      await page.setViewportSize({width,height});
      const layout = await page.getByTestId('checkout-confirmation-actions').evaluate(group=>{
        const bounds = el => {const {x,y,width,height}=el.getBoundingClientRect();return {x,y,width,height};};
        const dialog=group.closest('dialog');
        return {
          group:bounds(group),
          actions:[...group.querySelectorAll('a,button')].map(bounds),
          overflow:dialog.scrollWidth-dialog.clientWidth,
        };
      });
      assert.equal(layout.actions.length,3);
      assert.ok(layout.overflow<=1,`Confirmation overflows at ${width}px`);
      for (const [index,box] of layout.actions.entries()) {
        assert.ok(box.height>=44,`Action ${index} too short at ${width}px`);
        assert.ok(Math.abs(box.x-layout.group.x)<=1 && Math.abs(box.width-layout.group.width)<=1,`Action ${index} not full width at ${width}px`);
        if(index>0) {
          const prior=layout.actions[index-1];
          assert.ok(box.y>=prior.y+prior.height+8,`Overlapping actions at ${width}px`);
        }
      }
    }
    await page.setViewportSize({width:390,height:844});
    await page.screenshot({path:path.join(screenshotDir,'storefront-confirmation-390.png')});
    const orderPage = await context390.newPage();
    await orderPage.goto(`${storefrontSrv.baseUrl}/order/${ORDER_TOKEN}`);
    const trackingWhatsapp = orderPage.getByRole('link',{name:'Enviar pedido pelo WhatsApp'});
    await trackingWhatsapp.waitFor({state:'visible'});
    assert.equal(new URL(await trackingWhatsapp.getAttribute('href')).searchParams.get('text'),whatsappMessage);
    const trackingButton = await trackingWhatsapp.evaluate(el=>({height:el.getBoundingClientRect().height,width:el.getBoundingClientRect().width,parentWidth:el.parentElement.clientWidth,display:getComputedStyle(el).display}));
    assert.ok(trackingButton.height >= 44 && trackingButton.width <= trackingButton.parentWidth && trackingButton.display==='flex','Tracking WhatsApp link must be a full-sized action');
    await orderPage.close();
    await page.getByRole('button', { name: 'Voltar ao cardápio' }).click();

    // Device profile survives reload, remains guest-only, is scoped and cannot be
    // discovered by a different browser. The BFF never exposes the session token.
    await page.reload();
    const deviceEndpoint = '/api/consumer/device/kigula-delivery/kigula-delivery';
    const mobileProfileTrigger = page.getByRole('navigation', { name: 'Navegação rápida' })
      .getByRole('button', { name: 'Minha conta', exact: true });
    await mobileProfileTrigger.waitFor({ state: 'visible' });
    // The header account button is deliberately hidden on mobile. Verify the
    // returning customer's name on desktop, then exercise the actual mobile entry point.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByTestId('storefront-portal-trigger').filter({ hasText: 'Visitante' }).waitFor({ state: 'visible' });
    await page.setViewportSize({ width: 390, height: 844 });
    await mobileProfileTrigger.waitFor({ state: 'visible' });
    const deviceCookie = (await context390.cookies()).find(cookie => cookie.name === 'pedehub_device_profile');
    assert.ok(deviceCookie?.httpOnly && deviceCookie.sameSite === 'Strict');
    assert.equal(deviceCookie.path, deviceEndpoint);
    assert.equal(await page.evaluate(() => document.cookie.includes('pedehub_device_profile')), false);
    const profileData = await page.evaluate(async path => (await fetch(path)).json(), deviceEndpoint);
    assert.equal(profileData.profile.name, 'Visitante E2E');
    assert.equal(profileData.profile.orders[0].publicToken, ORDER_TOKEN);
    assert.ok(!profileData.token);
    const foreignData = await page.evaluate(async () => (await fetch('/api/consumer/device/xeque-mate/matriz')).json());
    assert.equal(foreignData.profile, null);
    const freshContext = await browser.newContext();
    try {
      const fresh = await freshContext.request.get(storefrontSrv.baseUrl + deviceEndpoint);
      assert.equal((await fresh.json()).profile, null);
    } finally { await freshContext.close(); }
    await mobileProfileTrigger.click();
    await page.getByTestId('device-profile-portal').getByRole('link', { name: 'Acompanhar pedido' }).waitFor();
    await page.getByRole('button', { name: 'Continuar comprando' }).click();
    await page.locator('button.product', { hasText: 'X-Bacon Duplo' }).click();
    await page.getByRole('button', { name: /Adicionar/i }).click();
    await page.getByRole('button', { name: /Sacola \(1\)/i }).click();
    await page.getByRole('button', { name: 'Finalizar pedido' }).click();
    await page.waitForFunction(() => document.querySelector('input[name="name"]')?.value === 'Visitante E2E' &&
      document.querySelector('input[name="phone"]')?.value === '11999990001');
    assert.equal(await page.locator('input[name="name"]').inputValue(), 'Visitante E2E');
    assert.equal(await page.locator('input[name="phone"]').inputValue(), '11999990001');
    await page.getByRole('button', { name: /Fechar checkout/i }).click();
    await page.locator('dialog.checkout-sheet input[name="name"]').waitFor({ state: 'detached' });
    await page.locator('dialog.checkout-sheet input[name="phone"]').waitFor({ state: 'detached' });
    await mobileProfileTrigger.click();
    await page.getByRole('button', { name: 'Sair deste dispositivo' }).click();
    await page.locator('.portal-auth-tabs').waitFor();
    await page.getByRole('button', { name: 'Fechar portal' }).click();
    assert.equal((await context390.cookies()).some(cookie => cookie.name === 'pedehub_device_profile'), false);
    // Opt-out on a shared browser never installs a new device capability.
    // Wait for the actual guest identity and the fresh checkout, not an old form
    // that may still exist while the dialog is opening / configuration reloads.
    const checkoutRequests = [];
    const checkoutResponse = response => {
      const pathname = new URL(response.url()).pathname;
      if (/\/public\/menu\/kigula-delivery\/kigula-delivery\/(checkout|orders)$/.test(pathname) || pathname === deviceEndpoint) {
        checkoutRequests.push({ pathname, method: response.request().method(), status: response.status() });
      }
    };
    page.on('response', checkoutResponse);
    try {
      const guestTrigger = page.getByRole('navigation', { name: 'Navegação rápida' })
        .getByRole('button', { name: 'Entrar', exact: true });
      await guestTrigger.waitFor({ state: 'visible' });
      assert.equal((await page.evaluate(async path => (await fetch(path)).json(), deviceEndpoint)).profile, null);
      await page.getByRole('button', { name: /Sacola \(1\)/i }).click();
      const [freshCheckout] = await Promise.all([
        page.waitForResponse(response => response.request().method() === 'GET' &&
          new URL(response.url()).pathname.endsWith('/public/menu/kigula-delivery/kigula-delivery/checkout')),
        page.getByRole('button', { name: 'Finalizar pedido' }).click(),
      ]);
      assert.equal(freshCheckout.status(), 200);
      const checkout = page.locator('dialog.checkout-sheet[open]');
      const name = checkout.locator('input[name="name"]');
      const phone = checkout.locator('input[name="phone"]');
      await name.waitFor({ state: 'visible' });
      assert.equal(await name.inputValue(), '', 'Previous customer name must not survive logout/reopen');
      assert.equal(await phone.inputValue(), '', 'Previous customer phone must not survive logout/reopen');
      await name.fill('Visitante Compartilhado');
      await phone.fill('11999990001');
      const remember = checkout.getByLabel('Lembrar meus dados e pedidos neste dispositivo');
      await remember.uncheck();
      assert.equal(await remember.isChecked(), false);
      assert.equal(await name.inputValue(), 'Visitante Compartilhado');
      assert.equal(await phone.inputValue(), '11999990001');
      assert.deepEqual(await checkout.locator('form').evaluate(form => [...form.elements]
        .filter(el => el.willValidate && !el.validity.valid)
        .map(el => ({ name: el.name, message: el.validationMessage }))), [], 'Checkout must be natively valid before submit');
      const [orderResponse] = await Promise.all([
        page.waitForResponse(response => response.request().method() === 'POST' &&
          new URL(response.url()).pathname.endsWith('/public/menu/kigula-delivery/kigula-delivery/orders')),
        checkout.getByRole('button', { name: 'Confirmar pedido' }).click(),
      ]);
      assert.equal(orderResponse.status(), 200, 'Opt-out must not block the order');
      assert.deepEqual(orderResponse.request().postDataJSON().customer, { name: 'Visitante Compartilhado', phone: '11999990001' });
      await checkout.getByText('Seu pedido foi enviado para a loja.').waitFor();
      assert.ok(checkoutRequests.some(response => response.pathname === deviceEndpoint && response.method === 'DELETE' && response.status === 200), 'Opt-out must clear the device capability');
      assert.ok(!checkoutRequests.some(response => response.pathname === deviceEndpoint && response.method === 'POST'), 'Opt-out must not exchange the ticket');
      assert.equal((await context390.cookies()).some(cookie => cookie.name === 'pedehub_device_profile'), false);
      await checkout.getByRole('button', { name: 'Voltar ao cardápio' }).click();
      console.log('DEVICE_PROFILE_BROWSER_OPT_OUT_PASS');
    } catch (error) {
      const diagnostics = await page.evaluate(() => {
        const checkout = document.querySelector('dialog.checkout-sheet');
        return { open: checkout?.open, text: checkout?.innerText,
          fields: [...(checkout?.querySelectorAll('input,select,textarea') || [])].map(el => ({
            name: el.name, valid: el.validity.valid, message: el.validationMessage,
            ...(el.type === 'checkbox' || el.type === 'radio' ? { checked: el.checked } : {}),
          })) };
      }).catch(() => null);
      console.error('DEVICE_PROFILE_BROWSER_OPT_OUT_DIAGNOSTICS', JSON.stringify({ checkoutRequests, diagnostics, consoleErrors }));
      await page.screenshot({ path: path.join(screenshotDir, 'device-profile-opt-out-failure.png') }).catch(() => {});
      throw error;
    } finally {
      page.off('response', checkoutResponse);
    }

    // Share / QR modal: the compact header keeps a single accessible trigger.
    const shareButton = page.getByRole('button', { name: 'Compartilhar / QR Code', exact: true });
    assert.equal(await shareButton.count(), 1, 'Share trigger must not be duplicated');
    assert.equal(await page.locator('header').getByRole('button', { name: 'Compartilhar / QR Code', exact: true }).count(), 1);
    await shareButton.click();
    await page.getByTestId('storefront-qr-code').locator('svg').waitFor({ state: 'visible' });
    await assertMobileSheet();
    assert.equal(await page.getByRole('textbox', { name: 'Link do cardápio' }).inputValue(), `${storefrontSrv.baseUrl}/menu/kigula-delivery/kigula-delivery`);
    await page.getByRole('button', { name: 'Fechar compartilhamento' }).click();

    // Consumer Portal Login, Benefits, Rebuy
    await page.getByRole('button', { name: 'Entrar' }).last().click();
    await page.locator('.portal-form input[type="email"]').fill('ana@cliente.test');
    await page.locator('.portal-form input[type="password"]').fill('SenhaSegura123');
    await page.getByRole('button', { name: 'Entrar na minha conta' }).click();
    await page.locator('dialog.portal-sheet .portal-card-head strong', { hasText: /^Pedido #201$/ }).first().waitFor({ state: 'visible' });
    await page.screenshot({ path: path.join(screenshotDir, 'storefront-portal-390.png') });

    // Check Benefits tab
    await page.getByRole('button', { name: 'Cupons & Cashback' }).click();
    await page.getByText('BEMVINDO10').waitFor();
    await page.getByText(/R\$\s*5,00/).first().waitFor();

    // Rebuy from Orders tab
    await page.locator('.portal-nav').getByRole('button', { name: 'Pedidos' }).click();
    await page.getByRole('button', { name: 'Pedir novamente' }).click();
    await page.getByText(/Preços revalidados/).waitFor();
    await page.getByRole('button', { name: 'Fechar carrinho' }).click();

    // Verify zero accessToken / refreshToken persisted in localStorage (BFF HttpOnly cookies only)
    const lsSnapshot = await page.evaluate(() => JSON.stringify(window.localStorage));
    assert.doesNotMatch(lsSnapshot, /consumer\.jwt\.e2e|consumer\.refresh\.e2e|pedehub_consumer_session_v1/);
    const browserCookies = await context390.cookies();
    const atCookie = browserCookies.find((c) => c.name === 'pedehub_consumer_at');
    assert.ok(atCookie && atCookie.httpOnly === true, 'Consumer access token must be HttpOnly cookie');

    // Strict Cache Storage check: never store /api/*, /customer-portal/*, /order/*
    const cachedKeys = await page.evaluate(async () => {
      if (!('caches' in window)) return [];
      const names = await caches.keys();
      const urls = [];
      for (const n of names) {
        const c = await caches.open(n);
        const reqs = await c.keys();
        urls.push(...reqs.map((r) => r.url));
      }
      return urls;
    });
    for (const u of cachedKeys) {
      const cachedUrl = new URL(u);
      // A static Next.js route chunk may contain /app/order/ in its path; it holds no order data.
      // Keep the sensitive route check anchored at the URL root and enforce the SW allowlist.
      assert.doesNotMatch(cachedUrl.pathname, /^\/(api|customer-portal|order)(?:\/|$)/);
      assert.equal(cachedUrl.origin,new URL(storefrontSrv.baseUrl).origin);
      assert.ok(cachedUrl.pathname.startsWith('/_next/static/') || cachedUrl.pathname.startsWith('/icons/') || cachedUrl.pathname==='/offline.html',`Unexpected cached URL: ${u}`);
      assert.ok(!cachedUrl.searchParams.has('_rsc'),`RSC response stored in cache: ${u}`);
    }
    await context390.close();

    // 768px Tablet
    const ctx768 = await browser.newContext({ viewport: { width: 768, height: 1024 } });
    await forwardBuiltApiOrigin(ctx768);
    const page768 = await ctx768.newPage();
    await page768.goto(`${storefrontSrv.baseUrl}/menu/kigula-delivery/kigula-delivery`, { waitUntil: 'networkidle' });
    await page768.getByRole('heading', { name: 'Kigula Burger' }).waitFor();
    assert.equal(await page768.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    await page768.screenshot({ path: path.join(screenshotDir, 'storefront-768.png') });
    await ctx768.close();

    // 1280px Desktop (Store A + Store B white-label isolation)
    const ctx1280 = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await forwardBuiltApiOrigin(ctx1280);
    const page1280 = await ctx1280.newPage();
    await page1280.goto(`${storefrontSrv.baseUrl}/menu/kigula-delivery/kigula-delivery`, { waitUntil: 'networkidle' });
    await page1280.getByRole('heading', { name: 'Kigula Burger' }).waitFor();
    assert.equal(await page1280.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
    const colorA = await page1280.locator('.site').evaluate((el) => el.style.getPropertyValue('--brand-primary'));
    assert.equal(colorA, '#b91c1c');
    await page1280.screenshot({ path: path.join(screenshotDir, 'storefront-1280.png') });

    await page1280.goto(`${storefrontSrv.baseUrl}/menu/xeque-mate/matriz`, { waitUntil: 'networkidle' });
    assert.equal(new URL(page1280.url()).pathname, '/xeque-mate');
    await page1280.getByRole('button', { name: 'Compartilhar / QR Code' }).click();
    await page1280.getByTestId('storefront-qr-code').locator('svg').waitFor();
    assert.equal(await page1280.getByRole('textbox', { name: 'Link do cardápio' }).inputValue(), `${storefrontSrv.baseUrl}/xeque-mate`);
    const { generateQrCodeSvg } = require('../packages/utils/dist');
    const expectedShortQr = await generateQrCodeSvg(`${storefrontSrv.baseUrl}/xeque-mate`, { width: 220, darkColor: '#171411', lightColor: '#ffffff' });
    // Compare the module path, not serialized attribute order/whitespace.
    const expectedPaths = [...expectedShortQr.matchAll(/<path[^>]*d="([^"]+)"/g)].map(match => match[1]);
    const actualPaths = await page1280.getByTestId('storefront-qr-code').locator('path').evaluateAll(paths => paths.map(path => path.getAttribute('d')));
    assert.deepEqual(actualPaths, expectedPaths);
    await page1280.getByRole('button', { name: 'Fechar compartilhamento' }).click();
    await page1280.goto(`${storefrontSrv.baseUrl}/xeque-antigo?utm_source=teste`);
    assert.equal(new URL(page1280.url()).pathname, '/xeque-mate');
    assert.equal(new URL(page1280.url()).searchParams.get('utm_source'), 'teste');
    await page1280.getByRole('button', { name: 'Compartilhar / QR Code' }).click();
    await page1280.getByTestId('storefront-qr-code').locator('svg').waitFor();
    assert.equal(await page1280.getByRole('textbox', { name: 'Link do cardápio' }).inputValue(), `${storefrontSrv.baseUrl}/xeque-mate`);
    await page1280.getByRole('button', { name: 'Fechar compartilhamento' }).click();
    await page1280.getByRole('heading', { name: 'Xeque Mate Pizzaria' }).waitFor();
    const colorB = await page1280.locator('.site').evaluate((el) => el.style.getPropertyValue('--brand-primary'));
    assert.equal(colorB, '#047857');
    await page1280.screenshot({ path: path.join(screenshotDir, 'storefront-storeb-1280.png') });
    await ctx1280.close();

    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`);
    console.log(`MVP16D_STOREFRONT_E2E_PASS screenshots=${screenshotDir}`);
  } finally {
    await browser.close();
    storefrontSrv.stop();
    apiStub.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

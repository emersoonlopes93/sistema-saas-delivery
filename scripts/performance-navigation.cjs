/* Production-build synthetic benchmark. No credentials, external API or database. */
const { chromium } = require('@playwright/test');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const app = path.join(root, 'apps/merchant-web');
const evidenceDir = process.env.MERCHANT_PERFORMANCE_EVIDENCE_DIR || path.join(root, 'docs/evidence/mvp17.1.2');
const appRequire = createRequire(path.join(app, 'package.json'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const port = 3192;
const origin = `http://localhost:${port}`;
const stage = process.argv[2] || 'after';
const samples = Number(process.env.PERF_SAMPLES || 10);
const tenant = '10000000-0000-4000-8000-000000000001';
const store = '20000000-0000-4000-8000-000000000001';
const category = { id: '30000000-0000-4000-8000-000000000001', name: 'Categoria de ensaio', slug: 'ensaio', active: true, position: 0, description: null, default_product_kind: 'simple' };
const modifierGroup = { id: '50000000-0000-4000-8000-000000000001', name: 'Bordas de ensaio', description: null, min_quantity: 0, max_quantity: 1, free_quantity: 0, max_per_option: 1, active: true, position: 0, options_count: 3, active_options_count: 3, option_preview_names: ['Catupiry', 'Cheddar', 'Chocolate'], linked_products_count: 2, linked_product_names: ['Pizza Tradicional', 'Pizza Especial'], is_shared: true, duplicate_name_count: 1 };
const products = Array.from({ length: 20 }, (_, i) => ({ id: `40000000-0000-4000-8000-${String(i).padStart(12, '0')}`, product_kind: 'simple', sales_mode: 'single', name: `Produto de ensaio ${i}`, category_id: category.id, category_name: category.name, category_active: true, category_position: 0, category_default_kind: 'simple', min_price_cents: 1000, max_price_cents: 1000, price_from: false, savings_cents: 0, available_in_store: true, sellable_now: true, unavailable_reason: null, raw_status: 'active', commercial_status: 'active', has_unpublished_changes: false, variants_count: 1, modifier_groups_count: 1, sizes_count: 0, flavors_count: 0, active_flavors_count: 0, revision: 1, published_version: 1, pricing_policy: null, store_revision: 1, combo_base_price_cents: null, combo_store_override_cents: null, combo_groups_count: 0, combo_summary: null, image_url: null, position: i, description: null, draft_name: null }));
function fixture(url) {
  const p = new URL(url).pathname;
  if (p.endsWith('/onboarding/user-tenants')) return [{ tenantId: tenant, tenantName: 'Ensaio', tenantSlug: 'ensaio', tenantStatus: 'active', role: 'owner', stores: [{ storeId: store, storeName: 'Loja de ensaio', storeSlug: 'ensaio' }] }];
  if (p.endsWith('/entitlements')) return { activeModules: ['catalog', 'orders'] };
  if (p.endsWith('/operating-hours/status')) return {};
  if (p.endsWith('/catalog/categories/overview')) return { items: [{ ...category, product_count: products.length, active_product_count: products.length, simple_count: products.length, pizza_count: 0, combo_count: 0 }], counts: { total: products.length, active: products.length, paused: 0, draft: 0, archived: 0, unavailable_in_store: 0, simple: products.length, pizza: 0, combo: 0, flavors_total: 4, flavors_active: 4 } };
  if (p.endsWith('/catalog/categories')) return { items: [category], total: 1 };
  if (p.endsWith('/catalog/organization') && new URL(url).searchParams.get('section') === 'categories') {
    return { items: [{ id: category.id, name: category.name, position: category.position, status: 'active', kind: 'category', updated_at: '2026-12-26T00:00:00Z', item_count: products.length, category_name: null }], complete: true, canReorder: true, canManage: true, canCommercial: true };
  }
  if (p.endsWith('/catalog/unified')) return { items: products, total: products.length };
  if (p.endsWith('/catalog/products')) return { items: products, total: products.length };
  if (p.endsWith('/catalog/modifier-groups/overview')) return { items: [modifierGroup] };
  if (p.endsWith('/image')) return { url: null };
  return { items: [], total: 0 };
}
function percentile(values, p) { const v = [...values].sort((a, b) => a - b); return v[Math.ceil(v.length * p) - 1]; }
async function verifyPosContext(browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const storeB = '20000000-0000-4000-8000-000000000002';
  let oldRequest; let callsA = 0;
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const catalog = name => ({
    categories: [], products: [{ id: 'synthetic-product', categoryId: category.id, name, description: null, imageUrl: null, available: true, minPriceCents: 1000, variants: [{ id: 'variant', name: 'Unico', available: true, priceCents: 1000 }], modifierGroups: [] }],
    storeOrderSettings: { pickupEnabled: true, cashEnabled: true, pixEnabled: false, cardEnabled: false },
    openCashSession: null, capabilities: { fractionalPizzaEnabled: false, fractionalPizzaLimitationNote: 'Ensaio' },
  });
  await page.route('**/api/assistance/**', route => route.fulfill({ status: 204 }));
  await page.route('http://localhost:3001/api/**', async route => {
    const request = route.request(); const pathname = new URL(request.url()).pathname;
    let data = fixture(request.url());
    if (pathname.endsWith('/onboarding/user-tenants')) data = [{ ...data[0], stores: [...data[0].stores, { storeId: storeB, storeName: 'Loja B', storeSlug: 'b' }] }];
    if (pathname.endsWith('/entitlements')) data = { activeModules: ['catalog', 'orders', 'pos'] };
    if (pathname.endsWith('/rewards')) data = [];
    if (pathname.endsWith('/pos/catalog')) {
      const isA = request.headers()['x-store-id'] === store;
      if (isA && ++callsA === 2) { oldRequest = route; return; }
      data = catalog(isA ? 'Exclusivo loja A' : 'Exclusivo loja B');
    }
    await route.fulfill({ json: data, headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  try {
    await page.goto(`${origin}/pos`);
    await page.getByText('Exclusivo loja A', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Atualizar', exact: true }).click();
    for (let i = 0; !oldRequest && i < 100; i++) await delay(20);
    assert.ok(oldRequest, 'old-store refresh must be in flight');
    await page.locator('#shell-store').selectOption(storeB);
    await page.getByText('Exclusivo loja B', { exact: true }).waitFor();
    await oldRequest.fulfill({ json: catalog('Exclusivo loja A') }).catch(() => {});
    await page.waitForTimeout(250);
    assert.equal(await page.getByText('Exclusivo loja A', { exact: true }).count(), 0);
    assert.equal(await page.getByText('Exclusivo loja B', { exact: true }).count(), 1);
    assert.deepEqual(errors, []);
    console.log('MERCHANT_POS_CONTEXT_BROWSER_PASS cached_refresh_A_to_B');
  } finally { await context.close(); }
}
async function main() {
  if (!fs.existsSync(path.join(app, '.next/BUILD_ID'))) throw new Error('Build de produção obrigatório.');
  const server = spawn(process.execPath, [appRequire.resolve('next/dist/bin/next'), 'start', '-p', String(port)], { cwd: app, stdio: 'ignore', windowsHide: true, env: { ...process.env, NODE_ENV: 'production' } });
  let browser;
  try {
    for (let n = 0; n < 100; n++) { if (await fetch(origin).then(r => r.ok).catch(() => false)) break; if (n === 99) throw new Error('Servidor indisponível'); await delay(300); }
    browser = await chromium.launch();
    const rows = [];
    for (const mobile of [false, true]) {
      for (let n = 0; n < samples; n++) {
        const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 } });
        const page = await context.newPage();
        const requests = [];
        const resources = [];
        page.on('requestfinished', async request => {
          const timing = request.timing();
          const sizes = await request.sizes().catch(() => ({}));
          resources.push({ path: new URL(request.url()).pathname, type: request.resourceType(), ttfbMs: timing.responseStart >= 0 ? timing.responseStart - timing.requestStart : null, durationMs: timing.responseEnd >= 0 ? timing.responseEnd : null, ...sizes });
        });
        page.on('pageerror', err => { throw err; });
        await page.route('**/api/assistance/**', async route => { requests.push({ kind: 'context', path: new URL(route.request().url()).pathname }); await delay(150); await route.fulfill({ status: 204 }); });
        await page.route('http://localhost:3001/api/**', async route => { requests.push({ kind: 'data', path: new URL(route.request().url()).pathname }); await delay(250); await route.fulfill({ json: fixture(route.request().url()), headers: { 'Access-Control-Allow-Origin': '*' } }); });
        await page.goto(`${origin}/catalog/modifiers`);
        await page.getByText(modifierGroup.name, { exact: true }).first().waitFor();
        await page.waitForTimeout(150);
        for (const [route, marker, kind] of [['/catalog/products', products[0].name, 'cold'], ['/catalog/modifiers', modifierGroup.name, 'warm'], ['/catalog/products', products[0].name, 'warm']]) {
          // Dispatch a real Next Link click without hover prefetch; keep identical conditions in both builds.
          const startCount = requests.length;
          const started = Date.now();
          await page.locator(`a[href="${route}"]`).first().evaluate(el => el.click());
          await page.getByText(marker, { exact: true }).first().waitFor();
          const usefulMs = Date.now() - started;
          await page.waitForTimeout(650); // include secondary images/count requests
          rows.push({ mobile, sample: n, route, kind, usefulMs, requests: requests.length - startCount, waterfall: requests.slice(startCount) });
        }
        if (stage !== 'before' && n === 0) {
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'horizontal overflow');
          fs.mkdirSync(evidenceDir, { recursive: true });
          await page.screenshot({ path: path.join(evidenceDir, `${mobile ? 'mobile' : 'desktop'}.png`), fullPage: true });
          if (mobile) {
            await page.getByRole('button', { name: 'Abrir navegação' }).click();
            await page.getByRole('dialog').getByRole('link', { name: 'Complementos', exact: true }).click();
            await page.getByText(modifierGroup.name, { exact: true }).first().waitFor();
            await page.getByRole('dialog').waitFor({ state: 'hidden' });
          }
          fs.writeFileSync(path.join(evidenceDir, `resources-${mobile ? 'mobile' : 'desktop'}.json`), JSON.stringify(resources, null, 2) + '\n');
          if (!mobile) await verifyPosContext(browser);
        }
        await context.close();
      }
    }
    const summary = [false, true].flatMap(mobile => ['cold', 'warm'].map(kind => {
      const set = rows.filter(r => r.mobile === mobile && r.kind === kind);
      return { mobile, kind, samples: set.length, p50Ms: percentile(set.map(r => r.usefulMs), .5), p95Ms: percentile(set.map(r => r.usefulMs), .95), requestsP50: percentile(set.map(r => r.requests), .5) };
    }));
    const result = { stage, buildId: fs.readFileSync(path.join(app, '.next/BUILD_ID'), 'utf8').trim(), database: 'none: synthetic HTTP fixtures', contextLatencyMs: 150, apiLatencyMs: 250, summary, rows };
    if (stage !== 'before') {
      for (const row of rows.filter(r => r.kind === 'warm')) assert.equal(row.waterfall.filter(r => r.path.startsWith('/api/assistance/')).length, 0, 'No redundant assistance context checks on warm navigation');
    }
    // Lossless dictionary encoding of identical request sequences keeps evidence reviewable.
    result.waterfalls = [];
    const sequences = new Map();
    for (const row of rows) {
      const key = JSON.stringify(row.waterfall);
      if (!sequences.has(key)) { sequences.set(key, result.waterfalls.length); result.waterfalls.push(row.waterfall); }
      row.waterfallIndex = sequences.get(key); delete row.waterfall;
    }
    fs.mkdirSync(evidenceDir, { recursive: true });
    fs.writeFileSync(path.join(evidenceDir, `${stage}.json`), JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify(summary, null, 2));
  } finally { await browser?.close(); server.kill(); }
}
main().catch(err => { console.error(err); process.exitCode = 1; });

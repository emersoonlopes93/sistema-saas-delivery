'use strict';
// Guards against drift between the three byte-identical Next.js security header modules and
// pins the invariants of the CSP strategy (enforced baseline, report-only full policy).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const apps = ['merchant-web', 'platform-admin', 'storefront'];
const file = (app) => path.join(root, 'apps', app, 'security-headers.mjs');

test('security-headers.mjs is identical across the three Next.js apps', () => {
  const [first, ...others] = apps.map((a) => fs.readFileSync(file(a), 'utf8'));
  for (const other of others) assert.equal(other, first);
});

test('every app wires security headers and disables X-Powered-By', () => {
  for (const app of apps) {
    const cfg = fs.readFileSync(path.join(root, 'apps', app, 'next.config.mjs'), 'utf8');
    assert.match(cfg, /createSecurityHeaders\(\{ app: '/);
    assert.match(cfg, /poweredByHeader: false/);
  }
});

test('CSP strategy: enforced baseline now, full policy in Report-Only until CSP_MODE=enforce', async () => {
  const { createSecurityHeaders, buildContentSecurityPolicy } = await import(pathToFileUrl(file('merchant-web')));
  const env = { NODE_ENV: 'production', NEXT_PUBLIC_API_URL: 'https://api.example.com', NEXT_PUBLIC_SUPABASE_URL: 'https://abc.supabase.co' };
  const header = (rules, name) => rules[0].headers.find((h) => h.key === name)?.value;

  const report = createSecurityHeaders({ app: 'merchant-web', env });
  assert.match(header(report, 'Content-Security-Policy'), /frame-ancestors 'none'/);
  assert.doesNotMatch(header(report, 'Content-Security-Policy'), /script-src/);
  const ro = header(report, 'Content-Security-Policy-Report-Only');
  assert.match(ro, /connect-src 'self' https:\/\/api\.example\.com https:\/\/abc\.supabase\.co wss:\/\/abc\.supabase\.co/);
  assert.match(ro, /report-uri https:\/\/api\.example\.com\/api\/public\/security\/csp-report/);
  assert.doesNotMatch(ro, /unsafe-eval/);

  const enforced = createSecurityHeaders({ app: 'merchant-web', env: { ...env, CSP_MODE: 'enforce' } });
  assert.match(header(enforced, 'Content-Security-Policy'), /script-src/);
  assert.equal(header(enforced, 'Content-Security-Policy-Report-Only'), undefined);

  assert.match(buildContentSecurityPolicy({ isDev: true }), /unsafe-eval/);
  assert.equal(header(report, 'X-Frame-Options'), 'DENY');
  assert.equal(header(report, 'X-Content-Type-Options'), 'nosniff');
  assert.match(header(report, 'Strict-Transport-Security'), /max-age=\d+/);
});

test('authenticated shells are never cached; public order tracking leaks no referrer', async () => {
  const { createSecurityHeaders } = await import(pathToFileUrl(file('merchant-web')));
  const env = { NODE_ENV: 'production' };
  const merchant = createSecurityHeaders({ app: 'merchant-web', env });
  assert.ok(merchant.some((r) => r.headers.some((h) => h.key === 'Cache-Control' && /no-store/.test(h.value))));
  const admin = createSecurityHeaders({ app: 'platform-admin', env });
  assert.ok(admin.some((r) => r.headers.some((h) => h.key === 'X-Robots-Tag')));
  const storefront = createSecurityHeaders({ app: 'storefront', env });
  const order = storefront.find((r) => r.source === '/order/:path*');
  assert.ok(order);
  assert.equal(order.headers.find((h) => h.key === 'Referrer-Policy').value, 'no-referrer');
  assert.equal(storefront.some((r) => r.source.startsWith('/((?!')), false, 'public menu stays cacheable');
});

function pathToFileUrl(p) {
  return require('node:url').pathToFileURL(p).href;
}

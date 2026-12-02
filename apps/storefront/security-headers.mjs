// Shared by merchant-web, platform-admin and storefront. The three copies MUST stay byte-identical
// (enforced by scripts/security-headers-sync.test.cjs). Pure ESM, no dependencies, so it works in next.config.mjs.
//
// Strategy (MVP-16A):
//  * ENFORCED now: directives that cannot break existing flows (clickjacking, base-uri, object-src, nosniff, referrer, permissions).
//  * REPORT-ONLY first: the full CSP (scripts/styles/connect/img), reported to the API collector, so real traffic
//    proves compatibility (Supabase, maps, catalog images) before it is enforced. Flip with CSP_MODE=enforce.

const originOf = (value) => {
  try {
    return value ? new URL(value).origin : null;
  } catch {
    return null;
  }
};

export function buildContentSecurityPolicy({ isDev = false, apiUrl, supabaseUrl, mapStyleUrl, extraConnect = [], extraImg = [] } = {}) {
  const api = originOf(apiUrl);
  const supabase = originOf(supabaseUrl);
  const mapOrigin = originOf(mapStyleUrl);
  const connect = ["'self'", api, supabase, supabase && supabase.replace(/^https:/, 'wss:'), mapOrigin, 'https://nominatim.openstreetmap.org', 'https://www.mercadopago.com', ...extraConnect];
  if (isDev) connect.push('ws://localhost:*', 'http://localhost:*', 'http://127.0.0.1:*');
  const img = ["'self'", 'data:', 'blob:', supabase, mapOrigin, 'https://*.supabase.co', ...extraImg];
  const directives = {
    'default-src': ["'self'"],
    // Next.js App Router injects inline bootstrap scripts; a nonce-based policy needs middleware per request.
    // Tracked as a follow-up: tighten to nonces once Report-Only shows no violations.
    'script-src': ["'self'", "'unsafe-inline'", 'https://www.mercadopago.com', ...(isDev ? ["'unsafe-eval'"] : [])],
    'style-src': ["'self'", "'unsafe-inline'"],
    'img-src': img,
    'font-src': ["'self'", 'data:'],
    'connect-src': connect,
    'worker-src': ["'self'", 'blob:'],
    'manifest-src': ["'self'"],
    'frame-src': ["'none'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  };
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${[...new Set(values.filter(Boolean))].join(' ')}`)
    .join('; ');
}

const ENFORCED_BASELINE = "frame-ancestors 'none'; base-uri 'self'; object-src 'none'";

/**
 * @param {{ app: 'merchant-web' | 'platform-admin' | 'storefront', env?: Record<string, string | undefined> }} options
 */
export function createSecurityHeaders({ app, env = process.env }) {
  const isDev = env.NODE_ENV !== 'production';
  const enforce = env.CSP_MODE === 'enforce';
  const apiUrl = env.NEXT_PUBLIC_API_URL;
  const csp = buildContentSecurityPolicy({
    isDev,
    apiUrl,
    supabaseUrl: env.NEXT_PUBLIC_SUPABASE_URL,
    mapStyleUrl: env.NEXT_PUBLIC_DELIVERY_MAP_STYLE_URL,
  });
  const reportUri = originOf(apiUrl) ? `; report-uri ${originOf(apiUrl)}/api/public/security/csp-report` : '';
  const authenticatedShell = app !== 'storefront';

  const base = [
    { key: 'X-Content-Type-Options', value: 'nosniff' },
    { key: 'X-Frame-Options', value: 'DENY' },
    { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
    { key: 'Permissions-Policy', value: 'camera=(), microphone=(), payment=(), usb=(), geolocation=(self)' },
    { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' },
    { key: 'X-DNS-Prefetch-Control', value: 'off' },
    { key: 'Strict-Transport-Security', value: 'max-age=15552000; includeSubDomains' },
    enforce
      ? { key: 'Content-Security-Policy', value: `${csp}${reportUri}` }
      : { key: 'Content-Security-Policy', value: ENFORCED_BASELINE },
    ...(enforce ? [] : [{ key: 'Content-Security-Policy-Report-Only', value: `${csp}${reportUri}` }]),
  ];

  const rules = [
    { source: '/:path*', headers: base },
    {
      source: '/sw.js',
      headers: [
        { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
        { key: 'Service-Worker-Allowed', value: '/' },
      ],
    },
  ];

  if (authenticatedShell) {
    // Authenticated/admin HTML must never be stored by shared caches or the back/forward cache after logout.
    rules.push({
      source: '/((?!_next/static|_next/image|favicon.ico).*)',
      headers: [
        { key: 'Cache-Control', value: 'private, no-store, max-age=0' },
        { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
      ],
    });
  } else {
    // Public order tracking carries a bearer-like token in the URL: no referrer leakage, no caching, no indexing.
    rules.push({
      source: '/order/:path*',
      headers: [
        { key: 'Referrer-Policy', value: 'no-referrer' },
        { key: 'Cache-Control', value: 'private, no-store, max-age=0' },
        { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
      ],
    });
    rules.push({
      source: '/portal/:path*',
      headers: [
        { key: 'Cache-Control', value: 'private, no-store, max-age=0' },
        { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
      ],
    });
  }
  return rules;
}

/** Fixed public origins: never build a cross-origin redirect from a request header. */
export const COMMERCIAL_ORIGIN = 'https://pedehub.com';
export const MERCHANT_ORIGIN = 'https://app.pedehub.com';

export interface DomainRoutingConfig {
  enabled: boolean;
  environment: string | undefined;
}

export type DomainDecision =
  | { kind: 'unchanged' | 'commercial' | 'reject' }
  | { kind: 'redirect'; location: string };

export function isCommercialHost(host: string | null): boolean {
  return host?.toLowerCase() === 'pedehub.com' || host?.toLowerCase() === 'www.pedehub.com';
}

export function canonicalDomainsEnabled(config: DomainRoutingConfig): boolean {
  // Explicit opt-in and real Vercel Production target. Preview and local builds
  // cannot redirect test authentication flows into the live application.
  return config.enabled && config.environment === 'production';
}

export function resolveDomainDecision(input: {
  host: string | null;
  pathname: string;
  search: string;
  method: string;
}, config: DomainRoutingConfig): DomainDecision {
  if (!canonicalDomainsEnabled(config)) return { kind: 'unchanged' };
  const host = input.host?.toLowerCase();
  const isRead = input.method === 'GET' || input.method === 'HEAD';
  // Known DEV aliases must never silently expose the PROD app if an alias
  // was accidentally left assigned to a Production deployment.
  if (host === 'pedehub.vercel.app' || host === 'pedehub-pv.vercel.app') return { kind: 'reject' };
  if (host === 'app.pedehub.com') {
    // The checked-in association is DEV-only; do not advertise that certificate on PROD.
    if (input.pathname === '/.well-known/assetlinks.json') return { kind: 'reject' };
    if (input.pathname !== '/' || !isRead) return { kind: 'unchanged' };
    return redirect(MERCHANT_ORIGIN, '/login', input.search);
  }
  if (!isCommercialHost(input.host)) return { kind: 'unchanged' };
  // Do not forward writes or BFF/worker requests across origins; they are not
  // public website routes. The native callback belongs to the app's own origin.
  if (!isRead || input.pathname === '/api' || input.pathname.startsWith('/api/') ||
      input.pathname === '/mobile/auth/callback' || input.pathname === '/.well-known/assetlinks.json' ||
      ['/sw.js', '/sw-notifications.js', '/manifest.webmanifest', '/offline.html', '/maintenance.html'].includes(input.pathname)) {
    return { kind: 'reject' };
  }
  if (input.pathname === '/') {
    return host === 'www.pedehub.com'
      ? redirect(COMMERCIAL_ORIGIN, '/', input.search)
      : { kind: 'commercial' };
  }
  return redirect(MERCHANT_ORIGIN, input.pathname, input.search);
}

function redirect(origin: string, pathname: string, search: string): DomainDecision {
  const target = new URL(origin);
  // Assign components instead of resolving untrusted //host paths as URLs.
  target.pathname = pathname;
  target.search = search;
  return { kind: 'redirect', location: target.toString() };
}

export function merchantAuthLink(path: '/login' | '/signup', host: string | null, config: DomainRoutingConfig): string {
  return canonicalDomainsEnabled(config) && isCommercialHost(host)
    ? `${MERCHANT_ORIGIN}${path}` : path;
}

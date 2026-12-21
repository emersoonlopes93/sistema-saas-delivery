import { createServerClient, type SetAllCookies } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { resolveDomainDecision } from './lib/domain-routing';
import { isSafeWebContextNextPath } from './app/auth/callback/callback-redirect';

const protectedPaths = [
  '/dashboard', '/onboarding', '/catalog', '/orders', '/pos', '/kds',
  '/deliveries', '/customers', '/payments', '/cash', '/inventory',
  '/finance', '/marketing', '/integrations', '/settings', '/support',
];
const matches = (pathname: string, prefix: string) =>
  pathname === prefix || pathname.startsWith(prefix + '/');
const guestOnlyPaths = ['/login', '/signup'];

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });
  const { pathname, search } = request.nextUrl;
  const domain = resolveDomainDecision({ host: request.headers.get('host'), pathname, search, method: request.method }, {
    enabled: process.env.PEDEHUB_CANONICAL_DOMAINS_ENABLED === 'true',
    environment: process.env.VERCEL_ENV,
  });
  if (domain.kind === 'redirect') {
    return NextResponse.redirect(domain.location, { status: 307, headers: {
      'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer',
    } });
  }
  if (domain.kind === 'reject') return new NextResponse(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  // Public marketing content must not refresh the merchant's auth session.
  // Preserve the previous auth bypass for native callbacks, assistance BFFs and
  // static PWA resources after enforcing the production host boundary.
  if (domain.kind === 'commercial' || pathname.startsWith('/api/assistance/') ||
      pathname === '/mobile/auth/callback' || pathname === '/.well-known/assetlinks.json' ||
      ['/sw.js', '/sw-notifications.js', '/manifest.webmanifest', '/offline.html', '/maintenance.html'].includes(pathname)) {
    return response;
  }
  const assistedCookie = process.env.NODE_ENV === 'production'
    ? '__Host-pedehub_assisted' : 'pedehub_assisted_dev';
  const assistedEditCookie = process.env.NODE_ENV === 'production'
    ? '__Host-pedehub_assisted_edit' : 'pedehub_assisted_edit_dev';
  // Presence only enables rendering the shell. NOT authorization.
  // Every assisted data request validates the token on the backend via RPC.
  if ((request.cookies.has(assistedCookie) || request.cookies.has(assistedEditCookie)) &&
      protectedPaths.some(prefix => matches(pathname, prefix))) {
    return NextResponse.next({
      request,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  // Keep a local, non-configured build usable while the app displays its configuration error.
  if (!url || !key) return response;

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(cookiesToSet: Parameters<SetAllCookies>[0]) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  // Verify signed claims instead of trusting the cookie-backed session object.
  const { data: claimsData } = await supabase.auth.getClaims();
  const user = claimsData?.claims?.sub ? { id: claimsData.claims.sub } : null;
  if (!user && protectedPaths.some((path) => matches(pathname, path))) {
    const redirectUrl = request.nextUrl.clone();
    redirectUrl.pathname = '/login';
    const candidateNext = request.nextUrl.search ? `${pathname}${request.nextUrl.search}` : pathname;
    redirectUrl.search = '';
    redirectUrl.searchParams.set('next', isSafeWebContextNextPath(candidateNext) ? candidateNext : pathname);
    const redirect = NextResponse.redirect(redirectUrl);
    response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
    return redirect;
  }

  if (user && guestOnlyPaths.includes(pathname)) {
    const redirectUrl = request.nextUrl.clone();
    redirectUrl.pathname = '/dashboard';
    const redirect = NextResponse.redirect(redirectUrl);
    response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
    return redirect;
  }

  return response;
}

export const config = {
  // Domain routing also covers BFFs and PWA resources; their auth bypass is
  // applied above. Only static UI assets stay excluded.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icons/).*)'],
};

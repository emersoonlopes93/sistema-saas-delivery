import { createServerClient, type SetAllCookies } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';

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
  const { pathname } = request.nextUrl;
  // Android verifies this public association and opens this exact PKCE callback.
  // Neither endpoint should refresh a merchant session or redirect to login.
  if (pathname === '/.well-known/assetlinks.json' || pathname === '/mobile/auth/callback') return response;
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
    redirectUrl.searchParams.set('next', pathname);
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
  // Assistance BFFs validate HttpOnly sessions at their gateways (and Origin on
  // writes). They do not use the merchant's Supabase identity. Public PWA assets
  // carry no administrative data. All private pages keep the refresh middleware.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icons/|manifest.webmanifest|sw.js|api/assistance/).*)'],
};

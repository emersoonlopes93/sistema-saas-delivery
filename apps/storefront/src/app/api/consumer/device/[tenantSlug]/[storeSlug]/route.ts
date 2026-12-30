import {
  bffJson, CONSUMER_ACCESS_COOKIE, CONSUMER_REFRESH_COOKIE,
  isHttpsRequest, readCookieStore, resolveBffApiBase, resolveRequestOrigin,
} from '@/lib/consumer-bff';

export const dynamic = 'force-dynamic';
const COOKIE = 'pedehub_device_profile';
const MAX_TOKEN = 3600;
const TTL = 30 * 86400;
type Context = { params: Promise<{ tenantSlug: string; storeSlug: string }> };

async function scope(ctx: Context) {
  const { tenantSlug, storeSlug } = await ctx.params;
  if (![tenantSlug, storeSlug].every(s => s.length <= 120 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s))) return null;
  const suffix = `${tenantSlug}/${storeSlug}`;
  return {
    path: `/api/consumer/device/${suffix}`,
    upstream: `${resolveBffApiBase()}/public/menu/${suffix}/device-profile`,
  };
}

function sameOrigin(req: Request) {
  // No cross-origin form submission; require both browser Origin and a custom header.
  return req.headers.get('origin') === resolveRequestOrigin(req) &&
    req.headers.get('x-device-profile') === '1';
}

function cookieOptions(req: Request, path: string) {
  return { httpOnly: true, secure: isHttpsRequest(req), sameSite: 'strict' as const, path };
}

export async function GET(_req: Request, ctx: Context) {
  const store = await scope(ctx);
  if (!store) return bffJson({ profile: null }, 404);
  const cookies = await readCookieStore();
  if (cookies.get(CONSUMER_ACCESS_COOKIE)?.value || cookies.get(CONSUMER_REFRESH_COOKIE)?.value) {
    return bffJson({ profile: null });
  }
  const token = cookies.get(COOKIE)?.value;
  if (!token || token.length > MAX_TOKEN) return bffJson({ profile: null });
  try {
    const response = await fetch(store.upstream, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }), cache: 'no-store', signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return bffJson({ profile: null }, 503);
    const data = await response.json();
    return bffJson({ profile: data?.profile ?? null });
  } catch {
    return bffJson({ profile: null }, 503);
  }
}

export async function POST(req: Request, ctx: Context) {
  const store = await scope(ctx);
  if (!store) return bffJson({ profile: null }, 404);
  if (!sameOrigin(req)) return bffJson({ profile: null }, 403);
  const cookies = await readCookieStore();
  if (cookies.get(CONSUMER_ACCESS_COOKIE)?.value || cookies.get(CONSUMER_REFRESH_COOKIE)?.value) {
    return bffJson({ profile: null }, 409);
  }
  const body = await req.json().catch(() => null);
  if (typeof body?.ticket !== 'string' || body.ticket.length > MAX_TOKEN) {
    return bffJson({ profile: null }, 400);
  }
  try {
    const response = await fetch(store.upstream, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket: body.ticket, token: cookies.get(COOKIE)?.value }),
      cache: 'no-store', signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return bffJson({ profile: null }, 503);
    const data = await response.json();
    if (!data?.profile || typeof data.token !== 'string' || data.token.length > MAX_TOKEN) {
      return bffJson({ profile: null }, 400);
    }
    const res = bffJson({ profile: data.profile });
    res.cookies.set(COOKIE, data.token, { ...cookieOptions(req, store.path), maxAge: TTL });
    return res;
  } catch {
    return bffJson({ profile: null }, 503);
  }
}

export async function DELETE(req: Request, ctx: Context) {
  const store = await scope(ctx);
  if (!store) return bffJson({ profile: null }, 404);
  if (!sameOrigin(req)) return bffJson({ profile: null }, 403);
  const res = bffJson({ profile: null });
  res.cookies.set(COOKIE, '', { ...cookieOptions(req, store.path), maxAge: 0 });
  return res;
}

import {
  attachConsumerCookies,
  bffJson,
  clearConsumerCookies,
  CONSUMER_ACCESS_COOKIE,
  CONSUMER_REFRESH_COOKIE,
  ensureCsrfTokenValue,
  readCookieStore,
  refreshWithSingleFlight,
  resolveBffApiBase,
  verifySameOriginAndCsrf,
} from '@/lib/consumer-bff';

export const dynamic = 'force-dynamic';

function buildSafePortalSubpath(segments: string[]): string | null {
  if (!segments || segments.length === 0 || segments.length > 8) return null;
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || seg.includes('\\') || /[^a-zA-Z0-9._~%-]/.test(seg)) {
      return null;
    }
  }
  return segments.join('/');
}

async function handleProxy(
  req: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  const { path } = await context.params;
  const subpath = buildSafePortalSubpath(path);
  if (!subpath) {
    return bffJson({ message: 'Caminho inválido no portal.' }, 400);
  }

  const cookieStore = await readCookieStore();
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const guard = verifySameOriginAndCsrf(req, cookieStore);
    if (!guard.ok) {
      return bffJson({ message: guard.message }, 403);
    }
  }

  let accessToken = cookieStore.get(CONSUMER_ACCESS_COOKIE)?.value;
  const refreshToken = cookieStore.get(CONSUMER_REFRESH_COOKIE)?.value;

  if (!accessToken && refreshToken) {
    const refreshed = await refreshWithSingleFlight(refreshToken);
    if (refreshed.ok) {
      accessToken = refreshed.accessToken;
    }
  }

  if (!accessToken) {
    return bffJson({ message: 'Sessão de consumidor ausente. Faça login para continuar.' }, 401);
  }

  const rawBody =
    req.method === 'GET' || req.method === 'HEAD'
      ? undefined
      : await req.text();

  const url = new URL(req.url);
  const querySuffix = url.search || '';
  const apiBase = resolveBffApiBase();
  const targetUrl = `${apiBase}/customer-portal/${subpath}${querySuffix}`;

  const exec = (token: string) =>
    fetch(targetUrl, {
      method: req.method,
      cache: 'no-store',
      headers: {
        ...(rawBody !== undefined ? { 'Content-Type': 'application/json' } : {}),
        Authorization: `Bearer ${token}`,
      },
      ...(rawBody !== undefined ? { body: rawBody } : {}),
      signal: AbortSignal.timeout(8000),
    });

  let upstream = await exec(accessToken);
  let refreshedTokens: { accessToken: string; refreshToken: string | null } | null = null;

  if (upstream.status === 401 && refreshToken) {
    const refreshed = await refreshWithSingleFlight(refreshToken);
    if (refreshed.ok) {
      refreshedTokens = {
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken,
      };
      upstream = await exec(refreshed.accessToken);
    }
  }

  const data = await upstream.json().catch(() => null);
  const res = bffJson(data ?? { ok: upstream.ok }, upstream.status);

  if (upstream.status === 401 || (subpath === 'me/deactivate' && upstream.ok)) {
    clearConsumerCookies(res, req);
  } else if (refreshedTokens) {
    attachConsumerCookies(res, req, {
      ...refreshedTokens,
      csrfToken: ensureCsrfTokenValue(cookieStore),
    });
  }

  return res;
}

export async function GET(req: Request, context: { params: Promise<{ path: string[] }> }) {
  return handleProxy(req, context);
}

export async function POST(req: Request, context: { params: Promise<{ path: string[] }> }) {
  return handleProxy(req, context);
}

export async function PATCH(req: Request, context: { params: Promise<{ path: string[] }> }) {
  return handleProxy(req, context);
}

export async function DELETE(req: Request, context: { params: Promise<{ path: string[] }> }) {
  return handleProxy(req, context);
}

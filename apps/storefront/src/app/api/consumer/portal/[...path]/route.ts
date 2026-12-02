import {
  attachConsumerCookies,
  bffJson,
  clearConsumerCookies,
  CONSUMER_ACCESS_COOKIE,
  CONSUMER_ID_COOKIE,
  CONSUMER_REFRESH_COOKIE,
  ensureCsrfTokenValue,
  readCookieStore,
  refreshWithCoordination,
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

  const expectedCid = req.headers.get('x-consumer-id')?.trim();
  const cookieCid = cookieStore.get(CONSUMER_ID_COOKIE)?.value;
  if (expectedCid && cookieCid && expectedCid !== cookieCid) {
    return bffJson({ message: 'Sessão alterada em outra guia ou janela. Atualizando…' }, 409);
  }

  let accessToken = cookieStore.get(CONSUMER_ACCESS_COOKIE)?.value;
  const refreshToken = cookieStore.get(CONSUMER_REFRESH_COOKIE)?.value;
  let refreshedTokens: { accessToken: string; refreshToken: string | null; consumerId: string | null } | null = null;

  if (!accessToken && refreshToken) {
    const refreshed = await refreshWithCoordination(refreshToken);
    if (refreshed.ok) {
      if (expectedCid && refreshed.consumerId && expectedCid !== refreshed.consumerId) {
        return bffJson({ message: 'Sessão alterada em outra guia ou janela. Atualizando…' }, 409);
      }
      accessToken = refreshed.accessToken;
      refreshedTokens = {
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken,
        consumerId: refreshed.consumerId,
      };
    }
  }

  if (!accessToken) {
    const res = bffJson({ message: 'Sessão de consumidor ausente. Faça login para continuar.' }, 401);
    if (refreshToken || cookieCid) clearConsumerCookies(res, req);
    return res;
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

  if (upstream.status === 401 && refreshToken && !refreshedTokens) {
    const refreshed = await refreshWithCoordination(refreshToken);
    if (refreshed.ok) {
      if (expectedCid && refreshed.consumerId && expectedCid !== refreshed.consumerId) {
        return bffJson({ message: 'Sessão alterada em outra guia ou janela. Atualizando…' }, 409);
      }
      refreshedTokens = {
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken,
        consumerId: refreshed.consumerId,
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

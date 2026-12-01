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

export async function POST(req: Request) {
  const cookieStore = await readCookieStore();
  const guard = verifySameOriginAndCsrf(req, cookieStore);
  if (!guard.ok) {
    return bffJson({ message: guard.message }, 403);
  }

  const body = await req.json().catch(() => null);
  let accessToken = cookieStore.get(CONSUMER_ACCESS_COOKIE)?.value;
  const refreshToken = cookieStore.get(CONSUMER_REFRESH_COOKIE)?.value;
  const apiBase = resolveBffApiBase();

  if (!accessToken && refreshToken) {
    const refreshed = await refreshWithSingleFlight(refreshToken);
    if (refreshed.ok) {
      accessToken = refreshed.accessToken;
    }
  }

  if (!accessToken) {
    return bffJson({ message: 'Sessão ausente para redefinir senha.' }, 401);
  }

  const exec = (token: string) =>
    fetch(`${apiBase}/public/customer-auth/update-password`, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(7000),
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

  const payload = await upstream.json().catch(() => null);
  const res = bffJson(payload ?? { ok: upstream.ok }, upstream.status);
  if (upstream.status === 401) {
    clearConsumerCookies(res, req);
  } else if (refreshedTokens) {
    attachConsumerCookies(res, req, {
      ...refreshedTokens,
      csrfToken: ensureCsrfTokenValue(cookieStore),
    });
  }
  return res;
}

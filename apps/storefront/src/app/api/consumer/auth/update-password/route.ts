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

export async function POST(req: Request) {
  const cookieStore = await readCookieStore();
  const guard = verifySameOriginAndCsrf(req, cookieStore);
  if (!guard.ok) {
    return bffJson({ message: guard.message }, 403);
  }

  const expectedCid = req.headers.get('x-consumer-id')?.trim();
  const cookieCid = cookieStore.get(CONSUMER_ID_COOKIE)?.value;
  if (expectedCid && cookieCid && expectedCid !== cookieCid) {
    return bffJson({ message: 'Sessão alterada em outra guia. Atualize antes de prosseguir.' }, 409);
  }

  const body = await req.json().catch(() => null);
  let accessToken = cookieStore.get(CONSUMER_ACCESS_COOKIE)?.value;
  const refreshToken = cookieStore.get(CONSUMER_REFRESH_COOKIE)?.value;
  const apiBase = resolveBffApiBase();
  let refreshedTokens: { accessToken: string; refreshToken: string | null; consumerId: string | null } | null = null;

  if (!accessToken && refreshToken) {
    const refreshed = await refreshWithCoordination(refreshToken);
    if (refreshed.ok) {
      if (expectedCid && refreshed.consumerId && expectedCid !== refreshed.consumerId) {
        return bffJson({ message: 'Sessão alterada em outra guia. Atualize antes de prosseguir.' }, 409);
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
    const res = bffJson({ message: 'Sessão ausente para redefinir senha.' }, 401);
    if (refreshToken || cookieCid) clearConsumerCookies(res, req);
    return res;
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
  if (upstream.status === 401 && refreshToken && !refreshedTokens) {
    const refreshed = await refreshWithCoordination(refreshToken);
    if (refreshed.ok) {
      if (expectedCid && refreshed.consumerId && expectedCid !== refreshed.consumerId) {
        return bffJson({ message: 'Sessão alterada em outra guia. Atualize antes de prosseguir.' }, 409);
      }
      refreshedTokens = {
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken,
        consumerId: refreshed.consumerId,
      };
      upstream = await exec(refreshed.accessToken);
    }
  }

  const payload = await upstream.json().catch(() => null);
  const res = bffJson(payload ?? { ok: upstream.ok }, upstream.status);
  if (upstream.status === 401 || (upstream.ok && payload?.sessionsRevoked)) {
    clearConsumerCookies(res, req);
  } else if (refreshedTokens) {
    attachConsumerCookies(res, req, {
      ...refreshedTokens,
      csrfToken: ensureCsrfTokenValue(cookieStore),
    });
  }
  return res;
}

import {
  attachJarCookie,
  bffJson,
  clearConsumerCookies,
  CONSUMER_ACCESS_COOKIE,
  CONSUMER_ID_COOKIE,
  CONSUMER_REFRESH_COOKIE,
  parseJarCookie,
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

  const body = await req.json().catch(() => ({}));
  const scope = body?.scope === 'global' ? 'global' : 'local';
  const jar = parseJarCookie(cookieStore);
  const accessToken = cookieStore.get(CONSUMER_ACCESS_COOKIE)?.value;
  const refreshToken = cookieStore.get(CONSUMER_REFRESH_COOKIE)?.value;
  const cookieConsumerId = cookieStore.get(CONSUMER_ID_COOKIE)?.value;
  const hadSession = Boolean(accessToken || refreshToken || cookieConsumerId);

  if (!hadSession) {
    const res = bffJson({ ok: true, localCleared: true, remoteRevoked: false, scope });
    clearConsumerCookies(res, req);
    return res;
  }

  const apiBase = resolveBffApiBase();
  const callLogout = (token: string) =>
    fetch(`${apiBase}/public/customer-auth/logout`, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ scope, ...(jar ? { jarId: jar.jarId } : {}) }),
      signal: AbortSignal.timeout(5000),
    });

  let remoteRevoked = false;
  let nextJar: { jarId: string; jarGen: number } | null = null;
  let failureMessage = 'Cookies locais limpos, mas não foi possível confirmar a revogação remota.';
  let activeToken = accessToken;
  let alreadyRefreshed = false;

  if (!activeToken && refreshToken) {
    const refreshed = await refreshWithCoordination(refreshToken, jar);
    alreadyRefreshed = true;
    if (refreshed.ok) {
      activeToken = refreshed.accessToken;
    }
  }

  if (activeToken) {
    try {
      let upstream = await callLogout(activeToken);
      if (upstream.status === 401 && refreshToken && !alreadyRefreshed) {
        const refreshed = await refreshWithCoordination(refreshToken, jar);
        if (refreshed.ok) {
          upstream = await callLogout(refreshed.accessToken);
        }
      }
      const payload = await upstream.json().catch(() => null);
      if (payload?.jar && typeof payload.jar.jarId === 'string') {
        nextJar = payload.jar;
      }
      if (upstream.ok && payload?.remoteRevoked === true) {
        remoteRevoked = true;
      } else if (payload?.message) {
        failureMessage = String(payload.message);
      }
    } catch {
      remoteRevoked = false;
    }
  }

  const res = remoteRevoked
    ? bffJson({ ok: true, localCleared: true, remoteRevoked: true, scope }, 200)
    : bffJson(
        {
          ok: false,
          localCleared: true,
          remoteRevoked: false,
          scope,
          message: failureMessage,
        },
        502,
      );
  clearConsumerCookies(res, req);
  if (nextJar) attachJarCookie(res, req, nextJar);
  return res;
}

import {
  attachConsumerCookies,
  attachCsrfCookieIfMissing,
  bffJson,
  bffStaleConflict,
  clearConsumerCookies,
  CONSUMER_ACCESS_COOKIE,
  CONSUMER_ID_COOKIE,
  CONSUMER_REFRESH_COOKIE,
  ensureCsrfTokenValue,
  parseJarCookie,
  readCookieStore,
  refreshWithCoordination,
  resolveBffApiBase,
  verifyJarFenceRemote,
} from '@/lib/consumer-bff';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const cookieStore = await readCookieStore();
  const csrfToken = ensureCsrfTokenValue(cookieStore);
  const accessToken = cookieStore.get(CONSUMER_ACCESS_COOKIE)?.value;
  const refreshToken = cookieStore.get(CONSUMER_REFRESH_COOKIE)?.value;
  const cookieConsumerId = cookieStore.get(CONSUMER_ID_COOKIE)?.value;
  const expectedCid = req.headers.get('x-consumer-id')?.trim();
  const jar = parseJarCookie(cookieStore);
  const apiBase = resolveBffApiBase();

  if (expectedCid && cookieConsumerId && expectedCid !== cookieConsumerId) {
    return bffStaleConflict();
  }

  if (accessToken) {
    try {
      const meRes = await fetch(`${apiBase}/customer-portal/me`, {
        method: 'GET',
        cache: 'no-store',
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(5000),
      });
      if (meRes.ok) {
        const consumer = await meRes.json();
        const resolvedId = typeof consumer?.id === 'string' ? consumer.id : null;
        if (
          (expectedCid && resolvedId && expectedCid !== resolvedId) ||
          (cookieConsumerId && resolvedId && cookieConsumerId !== resolvedId)
        ) {
          return bffStaleConflict();
        }
        if (jar && !(await verifyJarFenceRemote(jar))) {
          return bffStaleConflict();
        }
        const res = bffJson({ authenticated: true, consumer, csrfToken });
        attachCsrfCookieIfMissing(res, req, csrfToken);
        return res;
      }
    } catch {
      // Fall through to coordinated refresh attempt
    }
  }

  if (refreshToken) {
    const refreshed = await refreshWithCoordination(refreshToken, jar);
    if (!refreshed.ok && refreshed.stale) {
      return bffStaleConflict();
    }
    if (refreshed.ok) {
      if (
        (expectedCid && refreshed.consumerId && expectedCid !== refreshed.consumerId) ||
        (cookieConsumerId && refreshed.consumerId && cookieConsumerId !== refreshed.consumerId)
      ) {
        return bffStaleConflict();
      }
      if (jar && !(await verifyJarFenceRemote(jar))) {
        return bffStaleConflict();
      }
      const res = bffJson({
        authenticated: true,
        consumer: refreshed.consumer,
        csrfToken,
      });
      attachConsumerCookies(res, req, {
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken,
        consumerId: refreshed.consumerId,
        csrfToken,
      });
      return res;
    }
  }

  if (jar && (accessToken || refreshToken || cookieConsumerId) && !(await verifyJarFenceRemote(jar))) {
    return bffStaleConflict();
  }

  const res = bffJson({ authenticated: false, consumer: null, csrfToken });
  if (accessToken || refreshToken || cookieConsumerId) {
    clearConsumerCookies(res, req);
  }
  attachCsrfCookieIfMissing(res, req, csrfToken);
  return res;
}

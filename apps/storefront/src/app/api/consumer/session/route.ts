import {
  attachConsumerCookies,
  attachCsrfCookieIfMissing,
  bffJson,
  clearConsumerCookies,
  CONSUMER_ACCESS_COOKIE,
  CONSUMER_REFRESH_COOKIE,
  ensureCsrfTokenValue,
  readCookieStore,
  refreshWithSingleFlight,
  resolveBffApiBase,
} from '@/lib/consumer-bff';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const cookieStore = await readCookieStore();
  const csrfToken = ensureCsrfTokenValue(cookieStore);
  const accessToken = cookieStore.get(CONSUMER_ACCESS_COOKIE)?.value;
  const refreshToken = cookieStore.get(CONSUMER_REFRESH_COOKIE)?.value;
  const apiBase = resolveBffApiBase();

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
        const res = bffJson({ authenticated: true, consumer, csrfToken });
        attachCsrfCookieIfMissing(res, req, csrfToken);
        return res;
      }
    } catch {
      // Fall through to refresh attempt
    }
  }

  if (refreshToken) {
    const refreshed = await refreshWithSingleFlight(refreshToken);
    if (refreshed.ok) {
      const res = bffJson({
        authenticated: true,
        consumer: refreshed.consumer,
        csrfToken,
      });
      attachConsumerCookies(res, req, {
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken,
        csrfToken,
      });
      return res;
    }
  }

  const res = bffJson({ authenticated: false, consumer: null, csrfToken });
  if (accessToken || refreshToken) {
    clearConsumerCookies(res, req);
  }
  attachCsrfCookieIfMissing(res, req, csrfToken);
  return res;
}

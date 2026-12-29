import { buildTrustedBffIpHeaders, checkBffVisitorOtpRateLimit } from '@/lib/bff-client-ip';
import {
  attachConsumerCookies,
  bffJson,
  bffReauthRequired,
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
  verifySameOriginAndCsrf,
} from '@/lib/consumer-bff';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const cookieStore = await readCookieStore();
  const guard = verifySameOriginAndCsrf(req, cookieStore);
  if (!guard.ok) {
    return bffJson({ message: guard.message }, 403);
  }
  if (!checkBffVisitorOtpRateLimit(req, 30)) {
    return bffJson({ message: 'Muitas tentativas. Aguarde um minuto antes de verificar novamente.' }, 429);
  }

  const expectedCid = req.headers.get('x-consumer-id')?.trim();
  const cookieCid = cookieStore.get(CONSUMER_ID_COOKIE)?.value;
  const jar = parseJarCookie(cookieStore);
  if (!jar) {
    return bffReauthRequired(req, 'Vínculo de sessão ausente. Faça login novamente.');
  }
  if (expectedCid && cookieCid && expectedCid !== cookieCid) {
    return bffStaleConflict();
  }

  const body = await req.json().catch(() => null);
  let accessToken = cookieStore.get(CONSUMER_ACCESS_COOKIE)?.value;
  const refreshToken = cookieStore.get(CONSUMER_REFRESH_COOKIE)?.value;
  const apiBase = resolveBffApiBase();
  let refreshedTokens: { accessToken: string; refreshToken: string | null; consumerId: string | null } | null = null;

  if (accessToken) {
    const preCheck = await verifyJarFenceRemote(jar, accessToken);
    if (!preCheck.valid) {
      if (preCheck.reason === 'stale_generation') return bffStaleConflict();
      if (
        preCheck.reason === 'consumer_mismatch' ||
        preCheck.reason === 'session_mismatch' ||
        preCheck.reason === 'jar_logged_out' ||
        preCheck.reason === 'jar_not_found'
      ) {
        return bffReauthRequired(req);
      }
      accessToken = undefined;
    } else if (cookieCid && preCheck.consumerId && cookieCid !== preCheck.consumerId) {
      return bffReauthRequired(req);
    }
  }

  if (!accessToken && refreshToken) {
    const refreshed = await refreshWithCoordination(refreshToken, jar);
    if (!refreshed.ok && refreshed.stale) return bffStaleConflict();
    if (refreshed.ok) {
      if (expectedCid && refreshed.consumerId && expectedCid !== refreshed.consumerId) return bffStaleConflict();
      if (cookieCid && refreshed.consumerId && cookieCid !== refreshed.consumerId) return bffReauthRequired(req);
      const postCheck = await verifyJarFenceRemote(jar, refreshed.accessToken);
      if (!postCheck.valid) {
        return postCheck.reason === 'stale_generation' ? bffStaleConflict() : bffReauthRequired(req);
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
    return bffReauthRequired(req);
  }

  let upstream = await fetch(`${apiBase}/public/customer-auth/phone/link/verify-otp`, {
    method: 'POST',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
      ...buildTrustedBffIpHeaders(req),
    },
    body: JSON.stringify({
      ...(body && typeof body === 'object' ? body : {}),
      jarId: jar.jarId,
    }),
    signal: AbortSignal.timeout(10000),
  });

  const payload = await upstream.json().catch(() => null);
  const csrfToken = ensureCsrfTokenValue(cookieStore);

  if (!upstream.ok) {
    const res = bffJson(
      {
        message: payload?.message || 'Código inválido ou expirado.',
        ...(typeof payload?.code === 'string' ? { code: payload.code } : {}),
      },
      upstream.status >= 400 ? upstream.status : 400,
    );
    // Only clear cookies on genuine session 401; preserve session & jar on OTP 400 errors.
    if (upstream.status === 401) {
      clearConsumerCookies(res, req);
    } else if (refreshedTokens) {
      attachConsumerCookies(res, req, { ...refreshedTokens, csrfToken });
    }
    return res;
  }

  // Never expose accessToken / refreshToken to browser JS; keep them solely in HttpOnly cookies.
  const res = bffJson({
    linked: Boolean(payload?.linked),
    consumer: payload?.consumer ?? null,
    csrfToken,
  });

  if (payload?.accessToken && payload?.jar?.jarId && payload?.jar?.jarGen) {
    attachConsumerCookies(res, req, {
      accessToken: payload.accessToken,
      refreshToken: payload.refreshToken ?? null,
      consumerId: typeof payload.consumer?.id === 'string' ? payload.consumer.id : null,
      csrfToken,
      jar: payload.jar,
    });
  } else if (refreshedTokens) {
    attachConsumerCookies(res, req, { ...refreshedTokens, csrfToken });
  }
  return res;
}

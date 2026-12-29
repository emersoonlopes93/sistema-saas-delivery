import { buildTrustedBffIpHeaders, checkBffVisitorOtpRateLimit } from '@/lib/bff-client-ip';
import {
  attachConsumerCookies,
  bffJson,
  ensureCsrfTokenValue,
  parseJarCookie,
  readCookieStore,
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

  if (!checkBffVisitorOtpRateLimit(req, 30)) {
    return bffJson({ message: 'Muitas tentativas. Aguarde um minuto antes de verificar novamente.' }, 429);
  }

  const jar = parseJarCookie(cookieStore);
  const body = await req.json().catch(() => null);
  const apiBase = resolveBffApiBase();
  const upstream = await fetch(`${apiBase}/public/customer-auth/phone/verify-otp`, {
    method: 'POST',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      ...buildTrustedBffIpHeaders(req),
    },
    body: JSON.stringify({
      ...(body && typeof body === 'object' ? body : {}),
      ...(jar ? { jarId: jar.jarId } : {}),
    }),
    signal: AbortSignal.timeout(9000),
  });

  const payload = await upstream.json().catch(() => null);
  if (!upstream.ok || !payload?.accessToken || !payload?.consumer) {
    return bffJson(
      { message: payload?.message || 'Código inválido ou expirado.' },
      upstream.status >= 400 ? upstream.status : 401,
    );
  }
  if (!payload?.jar?.jarId || !payload?.jar?.jarGen) {
    return bffJson({ message: 'Não foi possível vincular a sessão com segurança.' }, 503);
  }

  const csrfToken = ensureCsrfTokenValue(cookieStore);
  const res = bffJson({
    authenticated: true,
    consumer: payload.consumer,
    csrfToken,
    ...(payload.claimedOrder ? { claimedOrder: payload.claimedOrder } : {}),
    ...(payload.claimOrderError ? { claimOrderError: payload.claimOrderError } : {}),
  });
  attachConsumerCookies(res, req, {
    accessToken: payload.accessToken,
    refreshToken: payload.refreshToken ?? null,
    consumerId: typeof payload.consumer?.id === 'string' ? payload.consumer.id : null,
    csrfToken,
    jar: payload.jar,
  });
  return res;
}

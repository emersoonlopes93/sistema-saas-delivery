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

  const jar = parseJarCookie(cookieStore);
  const body = await req.json().catch(() => null);
  const apiBase = resolveBffApiBase();
  const upstream = await fetch(`${apiBase}/public/customer-auth/register`, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(body && typeof body === 'object' ? body : {}),
      ...(jar ? { jarId: jar.jarId } : {}),
    }),
    signal: AbortSignal.timeout(7000),
  });

  const payload = await upstream.json().catch(() => null);
  if (!upstream.ok) {
    return bffJson(
      { message: payload?.message || 'Não foi possível concluir o cadastro.' },
      upstream.status,
    );
  }

  const csrfToken = ensureCsrfTokenValue(cookieStore);
  if (payload?.accessToken && payload?.consumer) {
    if (!payload?.jar?.jarId || !payload?.jar?.jarGen) {
      return bffJson({ message: 'Não foi possível vincular a sessão com segurança.' }, 503);
    }
    const res = bffJson({
      requiresEmailVerification: Boolean(payload.requiresEmailVerification),
      authenticated: true,
      consumer: payload.consumer,
      message: payload.message || 'Cadastro concluído com sucesso.',
      csrfToken,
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

  return bffJson({
    requiresEmailVerification: true,
    authenticated: false,
    consumer: null,
    message:
      payload?.message ||
      'Se o e-mail for elegível e ainda não estiver ativo, enviamos as instruções para confirmar o cadastro.',
    csrfToken,
  });
}

import {
  attachConsumerCookies,
  bffJson,
  ensureCsrfTokenValue,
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

  const body = await req.json().catch(() => null);
  const apiBase = resolveBffApiBase();
  const upstream = await fetch(`${apiBase}/public/customer-auth/register`, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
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
      csrfToken,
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

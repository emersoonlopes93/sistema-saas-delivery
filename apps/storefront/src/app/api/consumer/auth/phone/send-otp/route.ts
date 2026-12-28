import {
  bffJson,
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
  const upstream = await fetch(`${apiBase}/public/customer-auth/phone/send-otp`, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body && typeof body === 'object' ? body : {}),
    signal: AbortSignal.timeout(9000),
  });

  const payload = await upstream.json().catch(() => null);
  if (!upstream.ok) {
    return bffJson(
      { message: payload?.message || 'Não foi possível enviar o código de verificação.' },
      upstream.status >= 400 ? upstream.status : 503,
    );
  }
  return bffJson(payload, 200);
}

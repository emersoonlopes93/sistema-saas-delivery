import {
  bffJson,
  clearConsumerCookies,
  CONSUMER_ACCESS_COOKIE,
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

  const body = await req.json().catch(() => ({}));
  const scope = body?.scope === 'global' ? 'global' : 'local';
  const accessToken = cookieStore.get(CONSUMER_ACCESS_COOKIE)?.value;

  if (accessToken) {
    const apiBase = resolveBffApiBase();
    await fetch(`${apiBase}/public/customer-auth/logout`, {
      method: 'POST',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ scope }),
      signal: AbortSignal.timeout(5000),
    }).catch(() => undefined);
  }

  const res = bffJson({ ok: true, scope });
  clearConsumerCookies(res, req);
  return res;
}

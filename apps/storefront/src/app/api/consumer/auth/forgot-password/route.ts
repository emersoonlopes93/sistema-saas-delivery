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
  const upstream = await fetch(`${apiBase}/public/customer-auth/forgot-password`, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout(7000),
  });

  const payload = await upstream.json().catch(() => null);
  return bffJson(
    payload ?? { ok: upstream.ok },
    upstream.status,
  );
}

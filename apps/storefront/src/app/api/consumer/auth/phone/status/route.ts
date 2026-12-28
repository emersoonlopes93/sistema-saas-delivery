import { bffJson, resolveBffApiBase } from '@/lib/consumer-bff';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const qs = new URLSearchParams();
    const tenantSlug = url.searchParams.get('tenantSlug');
    const storeSlug = url.searchParams.get('storeSlug');
    if (tenantSlug) qs.set('tenantSlug', tenantSlug);
    if (storeSlug) qs.set('storeSlug', storeSlug);

    const apiBase = resolveBffApiBase();
    const upstream = await fetch(
      `${apiBase}/public/customer-auth/phone/status${qs.toString() ? `?${qs.toString()}` : ''}`,
      {
        method: 'GET',
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
      },
    );
    const payload = await upstream.json().catch(() => null);
    if (!upstream.ok) {
      return bffJson({ phoneAuthAvailable: false }, 200);
    }
    return bffJson({ phoneAuthAvailable: Boolean(payload?.phoneAuthAvailable) }, 200);
  } catch {
    return bffJson({ phoneAuthAvailable: false }, 200);
  }
}

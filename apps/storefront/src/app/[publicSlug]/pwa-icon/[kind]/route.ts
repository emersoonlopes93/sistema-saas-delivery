import { NextResponse } from 'next/server';
import { resolvePwaIconPayload } from '@/lib/pwa-icon-service';
import { fetchResolvedPublicSlugSSR } from '@/lib/storefront-ssr';

export const dynamic = 'force-dynamic';

export async function GET(
  req: Request,
  context: { params: Promise<{ publicSlug: string; kind: string }> },
) {
  const { publicSlug, kind } = await context.params;
  const resolved = await fetchResolvedPublicSlugSSR(publicSlug);
  if (!resolved) {
    return NextResponse.json({ error: 'Loja inválida' }, { status: 404 });
  }

  const result = await resolvePwaIconPayload({
    tenantSlug: resolved.tenantSlug,
    storeSlug: resolved.storeSlug,
    kind,
    requestUrl: req.url,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return new NextResponse(new Uint8Array(result.bytes), {
    status: result.status,
    headers: result.headers,
  });
}

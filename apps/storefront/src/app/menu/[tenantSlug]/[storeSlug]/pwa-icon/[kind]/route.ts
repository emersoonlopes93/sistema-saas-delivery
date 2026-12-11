import { NextResponse } from 'next/server';
import { resolvePwaIconPayload } from '@/lib/pwa-icon-service';

export const dynamic = 'force-dynamic';

export async function GET(
  req: Request,
  context: { params: Promise<{ tenantSlug: string; storeSlug: string; kind: string }> },
) {
  const { tenantSlug, storeSlug, kind } = await context.params;
  const result = await resolvePwaIconPayload({
    tenantSlug,
    storeSlug,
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

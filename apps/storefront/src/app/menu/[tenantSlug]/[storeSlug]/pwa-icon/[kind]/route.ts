import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NextResponse } from 'next/server';
import { fetchStoreIdentitySSR, isValidStorefrontSlug } from '@/lib/storefront-ssr';

export const dynamic = 'force-dynamic';

const FALLBACK_FILE_MAP: Record<string, string> = {
  '192': 'icon-192.png',
  '512': 'icon-512.png',
  maskable: 'icon-maskable-512.png',
  apple: 'apple-touch-icon.png',
};

function isAllowedBrandingOrigin(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    if (!['http:', 'https:'].includes(u.protocol)) return false;
    return (
      u.pathname.includes('/storage/v1/object/public/store-branding/') ||
      u.hostname.endsWith('.supabase.co') ||
      u.hostname === 'localhost' ||
      u.hostname === '127.0.0.1'
    );
  } catch {
    return false;
  }
}

export async function GET(
  _req: Request,
  context: { params: Promise<{ tenantSlug: string; storeSlug: string; kind: string }> },
) {
  const { tenantSlug, storeSlug, kind } = await context.params;
  const fallbackFile = FALLBACK_FILE_MAP[kind];
  if (!fallbackFile || !isValidStorefrontSlug(tenantSlug) || !isValidStorefrontSlug(storeSlug)) {
    return NextResponse.json({ error: 'Ícone inválido' }, { status: 404 });
  }

  const { identity, resolvedFromApi } = await fetchStoreIdentitySSR(tenantSlug, storeSlug);
  const candidateUrl =
    resolvedFromApi
      ? identity.branding.appIconUrl || identity.branding.logoUrl
      : null;

  if (candidateUrl && isAllowedBrandingOrigin(candidateUrl)) {
    try {
      const upstream = await fetch(candidateUrl, {
        signal: AbortSignal.timeout(2500),
        cache: 'no-store',
      });
      const contentType = upstream.headers.get('content-type') || '';
      if (
        upstream.ok &&
        ['image/png', 'image/jpeg', 'image/webp'].some((m) => contentType.toLowerCase().startsWith(m))
      ) {
        const buffer = await upstream.arrayBuffer();
        return new NextResponse(buffer, {
          status: 200,
          headers: {
            'Content-Type': contentType.split(';')[0]!,
            'Cache-Control': 'public, max-age=300',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }
    } catch {
      // Fallback to default local PNG
    }
  }

  const filePath = join(process.cwd(), 'public', 'icons', fallbackFile);
  const bytes = await readFile(filePath);
  return new NextResponse(bytes, {
    status: 200,
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

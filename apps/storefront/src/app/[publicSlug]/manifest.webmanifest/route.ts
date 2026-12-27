import { NextResponse } from 'next/server';
import { buildStoreBasePath, resolveBrandingVersionParam } from '@/lib/pwa-branding';
import { fetchResolvedPublicSlugSSR, fetchStoreIdentitySSR } from '@/lib/storefront-ssr';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: Request,
  context: { params: Promise<{ publicSlug: string }> },
) {
  const { publicSlug } = await context.params;
  const resolved = await fetchResolvedPublicSlugSSR(publicSlug);
  if (!resolved) {
    return NextResponse.json({ error: 'Loja inválida' }, { status: 404 });
  }

  const { identity, resolvedFromApi } = await fetchStoreIdentitySSR(
    resolved.tenantSlug,
    resolved.storeSlug,
  );
  const { branding, store } = identity;

  const storeName = resolvedFromApi
    ? (branding.displayName || store.name || 'Cardápio Digital — PedeHub').slice(0, 45)
    : 'Cardápio Digital — PedeHub';
  const shortName = resolvedFromApi ? storeName.slice(0, 12) : 'Cardápio';
  const description = branding.description || `Cardápio digital de ${storeName}`;

  const startUrl = buildStoreBasePath(resolved.tenantSlug, resolved.storeSlug, resolved.publicSlug);
  const versionParam = resolvedFromApi ? resolveBrandingVersionParam(branding) : '';

  const manifest = {
    id: startUrl,
    name: storeName,
    short_name: shortName,
    description,
    start_url: startUrl,
    scope: startUrl,
    display: 'standalone',
    background_color: branding.backgroundColor,
    theme_color: branding.primaryColor,
    lang: 'pt-BR',
    icons: [
      {
        src: `${startUrl}/pwa-icon/192${versionParam}`,
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: `${startUrl}/pwa-icon/512${versionParam}`,
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: `${startUrl}/pwa-icon/maskable${versionParam}`,
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
  };

  return new NextResponse(JSON.stringify(manifest), {
    status: 200,
    headers: {
      'Content-Type': 'application/manifest+json; charset=utf-8',
      'Cache-Control': resolvedFromApi ? 'public, max-age=0, must-revalidate' : 'no-store',
    },
  });
}

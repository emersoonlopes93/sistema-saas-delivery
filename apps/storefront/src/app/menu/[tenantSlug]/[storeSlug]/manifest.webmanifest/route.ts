import { NextResponse } from 'next/server';
import { buildStoreBasePath, resolveBrandingVersionParam } from '@/lib/pwa-branding';
import { fetchStoreIdentitySSR, isValidStorefrontSlug } from '@/lib/storefront-ssr';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: Request,
  context: { params: Promise<{ tenantSlug: string; storeSlug: string }> },
) {
  const { tenantSlug, storeSlug } = await context.params;
  if (!isValidStorefrontSlug(tenantSlug) || !isValidStorefrontSlug(storeSlug)) {
    return NextResponse.json({ error: 'Loja inválida' }, { status: 404 });
  }

  const { identity, resolvedFromApi } = await fetchStoreIdentitySSR(tenantSlug, storeSlug);
  const { branding, store } = identity;

  const storeName = resolvedFromApi
    ? (branding.displayName || store.name || 'Cardápio Digital — PedeHub').slice(0, 45)
    : 'Cardápio Digital — PedeHub';
  const shortName = resolvedFromApi ? storeName.slice(0, 12) : 'Cardápio';
  const description = branding.description || `Cardápio digital de ${storeName}`;

  const startUrl = buildStoreBasePath(tenantSlug, storeSlug);
  const versionParam = resolvedFromApi ? resolveBrandingVersionParam(branding) : '';
  const iconType = 'image/png';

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
        type: iconType,
        purpose: 'any',
      },
      {
        src: `${startUrl}/pwa-icon/512${versionParam}`,
        sizes: '512x512',
        type: iconType,
        purpose: 'any',
      },
      {
        src: `${startUrl}/pwa-icon/maskable${versionParam}`,
        sizes: '512x512',
        type: iconType,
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

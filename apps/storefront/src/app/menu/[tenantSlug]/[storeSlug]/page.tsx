import type { Metadata, Viewport } from 'next';
import { redirect } from 'next/navigation';
import { serializePreservedQueryParams } from '@saas/contracts';
import { buildStoreBasePath, resolveBrandingVersionParam } from '@/lib/pwa-branding';
import { fetchInitialMenuSSR, fetchStoreIdentitySSR } from '@/lib/storefront-ssr';
import Menu from './storefront';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ tenantSlug: string; storeSlug: string }>;
}): Promise<Metadata> {
  const { tenantSlug, storeSlug } = await params;
  const { identity, resolvedFromApi } = await fetchStoreIdentitySSR(tenantSlug, storeSlug);
  const { branding, store } = identity;

  const displayName = resolvedFromApi ? branding.displayName || store.name : 'Cardápio digital — PedeHub';
  const title = resolvedFromApi ? `${displayName} — Cardápio Digital` : 'Cardápio digital — PedeHub';
  const description =
    branding.description ||
    (resolvedFromApi
      ? `Confira o cardápio digital de ${displayName} e faça seu pedido online.`
      : 'Escolha seus produtos e monte seu carrinho.');

  const canonicalPath = buildStoreBasePath(tenantSlug, storeSlug);
  const versionParam = resolvedFromApi ? resolveBrandingVersionParam(branding) : '';
  const icon192 = `${canonicalPath}/pwa-icon/192${versionParam}`;
  const icon512 = `${canonicalPath}/pwa-icon/512${versionParam}`;
  const iconApple = `${canonicalPath}/pwa-icon/apple${versionParam}`;
  const ogImage = branding.shareImageUrl || branding.coverUrl || branding.logoUrl || undefined;

  return {
    title,
    description,
    manifest: `${canonicalPath}/manifest.webmanifest${versionParam}`,
    alternates: {
      canonical: canonicalPath,
    },
    appleWebApp: {
      capable: true,
      statusBarStyle: 'default',
      title: displayName.slice(0, 12),
    },
    icons: {
      icon: [
        { url: icon192, sizes: '192x192', type: 'image/png' },
        { url: icon512, sizes: '512x512', type: 'image/png' },
      ],
      apple: [{ url: iconApple, sizes: '180x180', type: 'image/png' }],
    },
    openGraph: {
      title,
      description,
      type: 'website',
      locale: 'pt_BR',
      url: canonicalPath,
      siteName: displayName,
      ...(ogImage
        ? {
            images: [{ url: ogImage, alt: displayName }],
          }
        : {}),
    },
    twitter: {
      card: ogImage ? 'summary_large_image' : 'summary',
      title,
      description,
      ...(ogImage ? { images: [ogImage] } : {}),
    },
  };
}

export async function generateViewport({
  params,
}: {
  params: Promise<{ tenantSlug: string; storeSlug: string }>;
}): Promise<Viewport> {
  const { tenantSlug, storeSlug } = await params;
  const { identity } = await fetchStoreIdentitySSR(tenantSlug, storeSlug);
  return {
    themeColor: identity.branding.primaryColor,
    viewportFit: 'cover',
  };
}

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ tenantSlug: string; storeSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { tenantSlug, storeSlug } = await params;
  const identityRes = await fetchStoreIdentitySSR(tenantSlug, storeSlug);
  const shortSlug = identityRes.resolvedFromApi ? identityRes.identity.store.publicSlug : null;
  if (shortSlug) {
    const canonicalPath = buildStoreBasePath(tenantSlug, storeSlug, shortSlug);
    const legacyPath = buildStoreBasePath(tenantSlug, storeSlug);
    if (canonicalPath !== legacyPath) {
      const query = serializePreservedQueryParams(await searchParams);
      // Use 307 temporary redirect to prevent stale browser-cached redirects across renames.
      redirect(`${canonicalPath}${query}`);
    }
  }
  const initialMenu = await fetchInitialMenuSSR(tenantSlug, storeSlug);

  return (
    <Menu
      key={`${tenantSlug}/${storeSlug}`}
      tenantSlug={tenantSlug}
      storeSlug={storeSlug}
      initialIdentity={identityRes.resolvedFromApi ? identityRes.identity : null}
      initialMenu={initialMenu}
    />
  );
}

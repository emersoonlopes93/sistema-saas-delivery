import type { Metadata, Viewport } from 'next';
import { notFound, redirect } from 'next/navigation';
import { serializePreservedQueryParams } from '@saas/contracts';
import { buildStoreBasePath, resolveBrandingVersionParam } from '@/lib/pwa-branding';
import {
  fetchInitialMenuSSR,
  fetchResolvedPublicSlugSSR,
  fetchStoreIdentitySSR,
} from '@/lib/storefront-ssr';
import Menu from '../menu/[tenantSlug]/[storeSlug]/storefront';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ publicSlug: string }>;
}): Promise<Metadata> {
  const { publicSlug } = await params;
  const resolved = await fetchResolvedPublicSlugSSR(publicSlug);
  if (!resolved) {
    return { title: 'Cardápio não encontrado — PedeHub' };
  }

  const { identity, resolvedFromApi } = await fetchStoreIdentitySSR(
    resolved.tenantSlug,
    resolved.storeSlug,
  );
  const { branding, store } = identity;

  const displayName = resolvedFromApi ? branding.displayName || store.name : 'Cardápio digital — PedeHub';
  const title = resolvedFromApi ? `${displayName} — Cardápio Digital` : 'Cardápio digital — PedeHub';
  const description =
    branding.description ||
    (resolvedFromApi
      ? `Confira o cardápio digital de ${displayName} e faça seu pedido online.`
      : 'Escolha seus produtos e monte seu carrinho.');

  const canonicalPath = buildStoreBasePath(resolved.tenantSlug, resolved.storeSlug, resolved.publicSlug);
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
  params: Promise<{ publicSlug: string }>;
}): Promise<Viewport> {
  const { publicSlug } = await params;
  const resolved = await fetchResolvedPublicSlugSSR(publicSlug);
  if (!resolved) {
    return { viewportFit: 'cover' };
  }
  const { identity } = await fetchStoreIdentitySSR(resolved.tenantSlug, resolved.storeSlug);
  return {
    themeColor: identity.branding.primaryColor,
    viewportFit: 'cover',
  };
}

export default async function ShortMenuPage({
  params,
  searchParams,
}: {
  params: Promise<{ publicSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { publicSlug } = await params;
  const resolved = await fetchResolvedPublicSlugSSR(publicSlug);
  if (!resolved) {
    notFound();
  }

  const normalizedIncoming = publicSlug.trim().toLowerCase();
  if (
    resolved.isHistoricalAlias &&
    resolved.publicSlug.toLowerCase() !== normalizedIncoming
  ) {
    const query = serializePreservedQueryParams(await searchParams);
    // Use 307 temporary redirect so successive renames or reclaiming an old link
    // never cause cached permanent redirect (308) loops in consumer browsers.
    redirect(`${resolved.canonicalPath}${query}`);
  }

  const [identityRes, initialMenu] = await Promise.all([
    fetchStoreIdentitySSR(resolved.tenantSlug, resolved.storeSlug),
    fetchInitialMenuSSR(resolved.tenantSlug, resolved.storeSlug),
  ]);

  return (
    <Menu
      key={`${resolved.tenantSlug}/${resolved.storeSlug}`}
      tenantSlug={resolved.tenantSlug}
      storeSlug={resolved.storeSlug}
      publicSlug={resolved.publicSlug}
      initialIdentity={identityRes.resolvedFromApi ? identityRes.identity : null}
      initialMenu={initialMenu}
    />
  );
}

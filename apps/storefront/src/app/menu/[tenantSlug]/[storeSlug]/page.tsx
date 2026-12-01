import type { Metadata } from 'next';
import Menu from './storefront';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ tenantSlug: string; storeSlug: string }>;
}): Promise<Metadata> {
  const { tenantSlug, storeSlug } = await params;
  return {
    manifest: `/menu/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(storeSlug)}/manifest.webmanifest`,
  };
}

export default async function Page({ params }: { params: Promise<{ tenantSlug: string; storeSlug: string }> }) { const { tenantSlug, storeSlug } = await params; return <Menu key={`${tenantSlug}/${storeSlug}`} tenantSlug={tenantSlug} storeSlug={storeSlug} />; }

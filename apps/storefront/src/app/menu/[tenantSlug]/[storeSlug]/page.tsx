import Menu from './storefront';
export default async function Page({ params }: { params: Promise<{ tenantSlug: string; storeSlug: string }> }) { const { tenantSlug, storeSlug } = await params; return <Menu key={`${tenantSlug}/${storeSlug}`} tenantSlug={tenantSlug} storeSlug={storeSlug} />; }

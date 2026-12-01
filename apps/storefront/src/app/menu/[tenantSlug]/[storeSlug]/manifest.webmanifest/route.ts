import { NextResponse } from 'next/server';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export async function GET(
  _req: Request,
  context: { params: Promise<{ tenantSlug: string; storeSlug: string }> },
) {
  const { tenantSlug, storeSlug } = await context.params;
  if (!SLUG.test(tenantSlug) || !SLUG.test(storeSlug)) {
    return NextResponse.json({ error: 'Loja inválida' }, { status: 404 });
  }

  let storeName = 'Cardápio Digital — PedeHub';
  let shortName = 'Cardápio';
  const apiUrl = (process.env.NEXT_PUBLIC_API_URL || '').replace(/\/$/, '');
  if (apiUrl) {
    try {
      const base = apiUrl.endsWith('/api') ? apiUrl : `${apiUrl}/api`;
      const res = await fetch(
        `${base}/public/menu/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(storeSlug)}?offset=0`,
        { signal: AbortSignal.timeout(2500), cache: 'no-store' },
      );
      if (res.ok) {
        const data = (await res.json()) as { store?: { name?: string } };
        if (data?.store?.name) {
          storeName = data.store.name.slice(0, 45);
          shortName = data.store.name.slice(0, 12);
        }
      }
    } catch {
      // Fallback safely to default PedeHub identity when API is unreachable.
    }
  }

  const startUrl = `/menu/${tenantSlug}/${storeSlug}`;
  const manifest = {
    id: startUrl,
    name: storeName,
    short_name: shortName,
    description: `Cardápio digital de ${storeName}`,
    start_url: startUrl,
    scope: startUrl,
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#e11d48',
    lang: 'pt-BR',
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };

  return new NextResponse(JSON.stringify(manifest), {
    status: 200,
    headers: {
      'Content-Type': 'application/manifest+json; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
    },
  });
}

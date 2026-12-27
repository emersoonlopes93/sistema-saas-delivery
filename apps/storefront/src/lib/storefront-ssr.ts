import {
  DEFAULT_STORE_BRANDING_COLORS,
  isReservedStorePublicSlug,
  STORE_PUBLIC_SLUG_REGEX,
  type StorePublicIdentityResponse,
  type StorePublicLinkResolveResponse,
} from '@saas/contracts';
import { UUID_RE } from './pwa-branding';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function slugsMatch(
  store: { tenantSlug?: string | null; slug?: string | null } | undefined,
  expectedTenantSlug: string,
  expectedStoreSlug: string,
): boolean {
  if (store?.tenantSlug && store.tenantSlug !== expectedTenantSlug) return false;
  if (store?.slug && store.slug !== expectedStoreSlug) return false;
  return true;
}

export function isValidStorefrontSlug(slug: string): boolean {
  return slug.length > 0 && slug.length <= 120 && SLUG.test(slug);
}

export function resolveStorefrontApiBase(): string {
  const raw = (process.env.STOREFRONT_INTERNAL_API_URL || process.env.NEXT_PUBLIC_API_URL || '')
    .trim()
    .replace(/\/$/, '');
  if (!raw) return '';
  return raw.endsWith('/api') ? raw : `${raw}/api`;
}

export function buildFallbackIdentity(tenantSlug: string, storeSlug: string): StorePublicIdentityResponse {
  return {
    store: {
      id: '',
      name: 'Cardápio Digital — PedeHub',
      slug: storeSlug,
      businessName: 'PedeHub',
      tenantSlug,
      phone: null,
      addressSummary: null,
    },
    branding: {
      displayName: 'Cardápio Digital — PedeHub',
      description: 'Escolha seus produtos e monte seu carrinho.',
      primaryColor: DEFAULT_STORE_BRANDING_COLORS.primaryColor,
      accentColor: DEFAULT_STORE_BRANDING_COLORS.accentColor,
      backgroundColor: DEFAULT_STORE_BRANDING_COLORS.backgroundColor,
      surfaceColor: DEFAULT_STORE_BRANDING_COLORS.surfaceColor,
      textColor: DEFAULT_STORE_BRANDING_COLORS.textColor,
      logoUrl: null,
      coverUrl: null,
      appIconUrl: null,
      appIconMime: null,
      shareImageUrl: null,
      hasCustomBranding: false,
      updatedAt: null,
    },
  };
}

export async function fetchStoreIdentitySSR(
  tenantSlug: string,
  storeSlug: string,
): Promise<{ identity: StorePublicIdentityResponse; resolvedFromApi: boolean }> {
  if (!isValidStorefrontSlug(tenantSlug) || !isValidStorefrontSlug(storeSlug)) {
    return { identity: buildFallbackIdentity(tenantSlug, storeSlug), resolvedFromApi: false };
  }

  const base = resolveStorefrontApiBase();
  if (!base) {
    return { identity: buildFallbackIdentity(tenantSlug, storeSlug), resolvedFromApi: false };
  }

  try {
    const res = await fetch(
      `${base}/public/menu/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(storeSlug)}/branding`,
      { signal: AbortSignal.timeout(3000), cache: 'no-store' },
    );
    if (res.ok) {
      const json = (await res.json()) as StorePublicIdentityResponse;
      if (
        json?.store?.name &&
        UUID_RE.test(String(json.store.id || '')) &&
        json?.branding?.displayName &&
        slugsMatch(json.store, tenantSlug, storeSlug)
      ) {
        return { identity: json, resolvedFromApi: true };
      }
    }
  } catch {
    // Fallback below when API is unreachable
  }

  // Fallback to legacy /public/menu/:t/:s if /branding is temporarily unavailable
  try {
    const res = await fetch(
      `${base}/public/menu/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(storeSlug)}?offset=0`,
      { signal: AbortSignal.timeout(2500), cache: 'no-store' },
    );
    if (res.ok) {
      const json = (await res.json()) as {
        store?: { id?: string; name?: string; slug?: string; businessName?: string; tenantSlug?: string };
        branding?: StorePublicIdentityResponse['branding'];
      };
      if (json?.store?.name && slugsMatch(json.store, tenantSlug, storeSlug)) {
        const fallback = buildFallbackIdentity(tenantSlug, storeSlug);
        fallback.store.id = UUID_RE.test(String(json.store.id || '')) ? String(json.store.id) : '';
        fallback.store.name = json.store.name;
        fallback.store.businessName = json.store.businessName || json.store.name;
        fallback.branding.displayName = json.branding?.displayName || json.store.name;
        if (json.branding) {
          fallback.branding = { ...fallback.branding, ...json.branding };
        }
        return { identity: fallback, resolvedFromApi: true };
      }
    }
  } catch {
    // Ignore and return default fallback
  }

  return { identity: buildFallbackIdentity(tenantSlug, storeSlug), resolvedFromApi: false };
}

export async function fetchResolvedPublicSlugSSR(
  publicSlug: string,
): Promise<StorePublicLinkResolveResponse | null> {
  const normalized = publicSlug.trim().toLowerCase();
  if (
    normalized.length < 3 ||
    normalized.length > 40 ||
    !STORE_PUBLIC_SLUG_REGEX.test(normalized) ||
    isReservedStorePublicSlug(normalized)
  ) {
    return null;
  }
  const base = resolveStorefrontApiBase();
  if (!base) return null;
  try {
    const res = await fetch(
      `${base}/public/links/resolve/${encodeURIComponent(normalized)}`,
      { signal: AbortSignal.timeout(3000), cache: 'no-store' },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as Partial<StorePublicLinkResolveResponse>;
    if (
      typeof json?.tenantSlug === 'string' &&
      typeof json?.storeSlug === 'string' &&
      typeof json?.publicSlug === 'string' &&
      typeof json?.canonicalPath === 'string'
    ) {
      return {
        tenantSlug: json.tenantSlug,
        storeSlug: json.storeSlug,
        publicSlug: json.publicSlug,
        canonicalPath: json.canonicalPath,
        isHistoricalAlias: Boolean(json.isHistoricalAlias),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function fetchInitialMenuSSR(tenantSlug: string, storeSlug: string): Promise<any | null> {
  if (!isValidStorefrontSlug(tenantSlug) || !isValidStorefrontSlug(storeSlug)) return null;
  const base = resolveStorefrontApiBase();
  if (!base) return null;
  try {
    const res = await fetch(
      `${base}/public/menu/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(storeSlug)}?offset=0`,
      { signal: AbortSignal.timeout(3000), cache: 'no-store' },
    );
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

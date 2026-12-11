import { createHash } from 'node:crypto';
import type { StoreBrandingPublic } from '@saas/contracts';

export type PwaIconKind = '192' | '512' | 'maskable' | 'apple';

export const BRANDING_STORAGE_PATH_RE =
  /^\/storage\/v1\/object\/public\/store-branding\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/(logo|app_icon|pwa)\/[a-zA-Z0-9._-]+$/i;

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const clean = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (clean === 'localhost' || clean === '127.0.0.1' || clean === '::1' || clean === '0.0.0.0') {
    return true;
  }
  if (/^10\./.test(clean) || /^192\.168\./.test(clean) || /^169\.254\./.test(clean)) {
    return true;
  }
  const m172 = clean.match(/^172\.(\d+)\./);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) {
    return true;
  }
  return false;
}

export function resolveAllowedStorageOrigins(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const origins = new Set<string>();
  for (const raw of [
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.SUPABASE_URL,
    env.STOREFRONT_BRANDING_STORAGE_ORIGIN,
  ]) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    try {
      origins.add(new URL(trimmed).origin);
    } catch {
      // Ignore invalid URL
    }
  }
  const apiBase = env.STOREFRONT_INTERNAL_API_URL?.trim() || env.NEXT_PUBLIC_API_URL?.trim();
  if (env.NODE_ENV !== 'production' && apiBase) {
    try {
      origins.add(new URL(apiBase).origin);
    } catch {
      // Ignore invalid dev origin
    }
  }
  return origins;
}

export function isAuthorizedBrandingAssetUrl(
  urlStr: string,
  options: {
    expectedStoreId?: string;
    trustedFromApi?: boolean;
    nodeEnv?: string;
    allowedOrigins?: Set<string>;
  } = {},
): boolean {
  try {
    const u = new URL(urlStr);
    if (u.username || u.password) return false;
    const isProd = (options.nodeEnv ?? process.env.NODE_ENV) === 'production';
    if (isProd && u.protocol !== 'https:') return false;
    if (!['http:', 'https:'].includes(u.protocol)) return false;
    if (isProd && isPrivateOrLoopbackHost(u.hostname)) return false;

    if (!BRANDING_STORAGE_PATH_RE.test(u.pathname)) {
      return false;
    }

    if (options.expectedStoreId && !u.pathname.includes(`/${options.expectedStoreId}/`)) {
      return false;
    }

    const allowedOrigins = options.allowedOrigins ?? resolveAllowedStorageOrigins();
    if (allowedOrigins.has(u.origin)) {
      return true;
    }

    // URLs returned directly by the trusted Storefront SSR API may originate from
    // self-hosted Supabase Storage when NEXT_PUBLIC_SUPABASE_URL is unset or differs.
    return Boolean(options.trustedFromApi);
  } catch {
    return false;
  }
}

export function resolveBrandingVersionParam(branding: StoreBrandingPublic): string {
  const updatedAt = typeof branding.updatedAt === 'string' ? branding.updatedAt.trim() : '';
  if (updatedAt) {
    return `?v=${encodeURIComponent(updatedAt)}`;
  }

  const iconInputs = [
    branding.pwaIconUrls?.['192'],
    branding.pwaIconUrls?.['512'],
    branding.pwaIconUrls?.maskable,
    branding.pwaIconUrls?.apple,
    branding.appIconUrl,
    branding.logoUrl,
  ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);

  if (iconInputs.length === 0) {
    return '';
  }

  const digest = createHash('sha256').update(iconInputs.join('|')).digest('hex').slice(0, 12);
  return `?v=${digest}`;
}

export function buildStoreBasePath(tenantSlug: string, storeSlug: string): string {
  return `/menu/${encodeURIComponent(tenantSlug)}/${encodeURIComponent(storeSlug)}`;
}

export function resolveBrandingIconCandidates(
  branding: StoreBrandingPublic,
  kind: PwaIconKind,
): Array<{ url: string; isPreGenerated: boolean }> {
  const seen = new Set<string>();
  const out: Array<{ url: string; isPreGenerated: boolean }> = [];

  const push = (url: string | null | undefined, isPreGenerated: boolean) => {
    const trimmed = typeof url === 'string' ? url.trim() : '';
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push({ url: trimmed, isPreGenerated });
  };

  push(branding.pwaIconUrls?.[kind], true);
  push(branding.appIconUrl, false);
  push(branding.logoUrl, false);

  return out;
}

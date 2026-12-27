import { createHash } from 'node:crypto';
import { buildPublicMenuPath, type StoreBrandingPublic } from '@saas/contracts';

export type PwaIconKind = '192' | '512' | 'maskable' | 'apple';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const BRANDING_STORAGE_PATH_RE =
  /^\/storage\/v1\/object\/public\/store-branding\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(logo|app_icon|pwa)\/([a-zA-Z0-9._-]+)$/i;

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
  const addOrigin = (raw: string | undefined) => {
    const trimmed = raw?.trim();
    if (!trimmed) return;
    try {
      origins.add(new URL(trimmed).origin);
    } catch {
      // Ignore invalid URL
    }
  };

  addOrigin(env.NEXT_PUBLIC_SUPABASE_URL);

  const extraOrigins = env.STOREFRONT_BRANDING_STORAGE_ORIGIN?.trim();
  if (extraOrigins) {
    for (const entry of extraOrigins.split(',')) {
      addOrigin(entry);
    }
  }

  const apiBase = env.STOREFRONT_INTERNAL_API_URL?.trim() || env.NEXT_PUBLIC_API_URL?.trim();
  if (env.NODE_ENV !== 'production' && apiBase) {
    addOrigin(apiBase);
  }
  return origins;
}

export function isAuthorizedBrandingAssetUrl(
  urlStr: string,
  options: {
    expectedStoreId: string;
    nodeEnv?: string;
    allowedOrigins?: Set<string>;
  },
): boolean {
  try {
    if (!UUID_RE.test(options.expectedStoreId)) return false;

    const u = new URL(urlStr);
    if (u.username || u.password) return false;

    const isProd = (options.nodeEnv ?? process.env.NODE_ENV) === 'production';
    if (isProd && u.protocol !== 'https:') return false;
    if (!['http:', 'https:'].includes(u.protocol)) return false;
    if (isProd && isPrivateOrLoopbackHost(u.hostname)) return false;

    const allowedOrigins = options.allowedOrigins ?? resolveAllowedStorageOrigins();
    if (allowedOrigins.size === 0 || !allowedOrigins.has(u.origin)) {
      return false;
    }

    const match = BRANDING_STORAGE_PATH_RE.exec(u.pathname);
    if (!match) return false;

    // Exact match on the store segment (group 2), never substring or tenant segment
    const storeSegment = match[2];
    if (!storeSegment || storeSegment.toLowerCase() !== options.expectedStoreId.toLowerCase()) {
      return false;
    }

    return true;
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

export function buildStoreBasePath(
  tenantSlug: string,
  storeSlug: string,
  publicSlug?: string | null,
): string {
  return buildPublicMenuPath({ tenantSlug, storeSlug, publicSlug });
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

import { z } from 'zod';

export const STORE_PUBLIC_SLUG_MIN_LENGTH = 3;
export const STORE_PUBLIC_SLUG_MAX_LENGTH = 40;
export const STORE_PUBLIC_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Canonical reserved words that cannot be claimed as a short public menu link.
 * Mirrored in PostgreSQL (`public.is_reserved_public_slug`) to guarantee enforcement
 * at both API and database layers.
 */
export const STORE_PUBLIC_SLUG_RESERVED_WORDS = [
  'menu', 'order', 'orders', 'api', 'app', 'admin', 'platform',
  'auth', 'login', 'logout', 'signup', 'signin', 'register', 'cadastro',
  'entrar', 'onboarding', 'dashboard', 'settings', 'config', 'configuracoes',
  'catalog', 'catalogo', 'cardapio', 'store', 'stores', 'loja', 'lojas',
  'tenant', 'tenants', 'checkout', 'cart', 'carrinho', 'payment', 'payments',
  'pagamento', 'pagamentos', 'pix', 'webhook', 'webhooks', 'health', 'status',
  'metrics', 'docs', 'help', 'ajuda', 'support', 'suporte', 'privacy',
  'privacidade', 'terms', 'termos', 'about', 'sobre', 'contact', 'contato',
  'blog', 'pricing', 'planos', 'plans', 'static', 'assets', 'public', 'icons',
  'images', 'img', 'css', 'js', 'fonts', 'favicon', 'robots', 'sitemap',
  'manifest', 'sw', 'service-worker', 'pwa', 'pwa-icon', 'consumer',
  'customer', 'cliente', 'clientes', 'portal', 'account', 'conta', 'profile',
  'perfil', 'pedido', 'pedidos', 'mesa', 'mesas', 'qr', 'qrcode', 'delivery',
  'entregador', 'driver', 'drivers', 'pdv', 'pos', 'kds', 'finance',
  'financeiro', 'marketing', 'crm', 'loyalty', 'fidelidade', 'coupon',
  'coupons', 'cupom', 'cupons', 'inventory', 'estoque', 'staff', 'team',
  'equipe', 'employees', 'funcionarios', 'pedehub', 'www', 'mail', 'email',
  'ftp', 'cdn', 'dev', 'staging', 'prod', 'production', 'test', 'demo',
  'sandbox', 'null', 'undefined', 'true', 'false',
] as const;

const RESERVED_SET = new Set<string>(STORE_PUBLIC_SLUG_RESERVED_WORDS);

export function isReservedStorePublicSlug(slug: string): boolean {
  return RESERVED_SET.has(slug.trim().toLowerCase());
}

/**
 * Normalizes free text into a URL-safe short link candidate (lowercase letters,
 * numbers, and single hyphens, without leading/trailing hyphens).
 */
export function normalizeStorePublicSlugInput(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, STORE_PUBLIC_SLUG_MAX_LENGTH)
    .replace(/-+$/g, '');
}

/**
 * Live-input sanitizer that keeps a single trailing hyphen while the user is typing
 * (e.g. "xequemate-"), while blocking uppercase, accents, spaces, and symbols.
 */
export function sanitizeStorePublicSlugDraft(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-+/, '')
    .slice(0, STORE_PUBLIC_SLUG_MAX_LENGTH);
}

export function suggestStorePublicSlug(name: string, unitName?: string | null): string {
  const base = normalizeStorePublicSlugInput(name);
  const unit = unitName ? normalizeStorePublicSlugInput(unitName) : '';
  let candidate = base;
  if (unit && unit !== base && !base.endsWith(`-${unit}`)) {
    const maxBase = Math.max(3, STORE_PUBLIC_SLUG_MAX_LENGTH - unit.length - 1);
    candidate = `${base.slice(0, maxBase).replace(/-+$/g, '')}-${unit}`;
  }
  candidate = candidate.slice(0, STORE_PUBLIC_SLUG_MAX_LENGTH).replace(/-+$/g, '');
  if (candidate.length < STORE_PUBLIC_SLUG_MIN_LENGTH) {
    candidate = candidate ? `${candidate}-loja` : 'minha-loja';
  }
  if (isReservedStorePublicSlug(candidate)) {
    candidate = `${candidate}-loja`.slice(0, STORE_PUBLIC_SLUG_MAX_LENGTH).replace(/-+$/g, '');
  }
  return candidate;
}

export function buildStorePublicSlugSuggestions(baseSlug: string): string[] {
  const clean = normalizeStorePublicSlugInput(baseSlug) || 'minha-loja';
  const suffixes = ['oficial', 'delivery', 'loja', 'cardapio', 'online'];
  const out: string[] = [];
  for (const suffix of suffixes) {
    const maxBase = Math.max(1, STORE_PUBLIC_SLUG_MAX_LENGTH - suffix.length - 1);
    const candidate = `${clean.slice(0, maxBase).replace(/-+$/g, '')}-${suffix}`;
    if (
      candidate !== clean &&
      STORE_PUBLIC_SLUG_REGEX.test(candidate) &&
      !isReservedStorePublicSlug(candidate) &&
      !out.includes(candidate)
    ) {
      out.push(candidate);
    }
    if (out.length >= 3) break;
  }
  return out;
}

export type StorePublicSlugValidationReason =
  | 'empty'
  | 'too_short'
  | 'too_long'
  | 'invalid_format'
  | 'reserved';

export type StorePublicSlugValidationResult =
  | { valid: true; slug: string }
  | { valid: false; reason: StorePublicSlugValidationReason; message: string };

export function validateStorePublicSlug(raw: string): StorePublicSlugValidationResult {
  const slug = raw.trim().toLowerCase();
  if (!slug) {
    return {
      valid: false,
      reason: 'empty',
      message: 'Informe um endereço para o seu cardápio.',
    };
  }
  if (slug.length < STORE_PUBLIC_SLUG_MIN_LENGTH) {
    return {
      valid: false,
      reason: 'too_short',
      message: `Use pelo menos ${STORE_PUBLIC_SLUG_MIN_LENGTH} caracteres.`,
    };
  }
  if (slug.length > STORE_PUBLIC_SLUG_MAX_LENGTH) {
    return {
      valid: false,
      reason: 'too_long',
      message: `Use no máximo ${STORE_PUBLIC_SLUG_MAX_LENGTH} caracteres.`,
    };
  }
  if (!STORE_PUBLIC_SLUG_REGEX.test(slug)) {
    return {
      valid: false,
      reason: 'invalid_format',
      message: 'Use apenas letras minúsculas, números e hífens (sem espaços ou símbolos).',
    };
  }
  if (isReservedStorePublicSlug(slug)) {
    return {
      valid: false,
      reason: 'reserved',
      message: 'Este endereço não está disponível. Escolha outro nome para sua loja.',
    };
  }
  return { valid: true, slug };
}

export const storePublicSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .superRefine((value, ctx) => {
    const result = validateStorePublicSlug(value);
    if (!result.valid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: result.message,
      });
    }
  });

export const updateStorePublicSlugSchema = z
  .object({
    publicSlug: storePublicSlugSchema,
  })
  .strict();

export type UpdateStorePublicSlugInput = z.infer<typeof updateStorePublicSlugSchema>;

export interface StorePublicSlugAvailabilityResponse {
  slug: string;
  available: boolean;
  reason?:
    | StorePublicSlugValidationReason
    | 'taken'
    | 'historical_reserved'
    | 'current';
  message: string;
  suggestions: string[];
}

export interface StorePublicLinkResponse {
  storeId: string;
  storeSlug: string;
  tenantSlug: string;
  publicSlug: string | null;
  canonicalPath: string;
  legacyPath: string;
  history: Array<{
    slug: string;
    createdAt: string;
  }>;
  updatedAt: string | null;
}

export interface StorePublicLinkResolveResponse {
  tenantSlug: string;
  storeSlug: string;
  publicSlug: string;
  canonicalPath: string;
  isHistoricalAlias: boolean;
}

export interface PublicMenuUrlTarget {
  tenantSlug: string;
  storeSlug: string;
  publicSlug?: string | null;
}

/**
 * Centralized path builder for public digital menu links.
 * Returns `/:publicSlug` when configured, falling back to legacy `/menu/:tenantSlug/:storeSlug`.
 */
export function buildPublicMenuPath(target: PublicMenuUrlTarget): string {
  const shortSlug = typeof target.publicSlug === 'string' ? target.publicSlug.trim().toLowerCase() : '';
  if (shortSlug && STORE_PUBLIC_SLUG_REGEX.test(shortSlug) && !isReservedStorePublicSlug(shortSlug)) {
    return `/${encodeURIComponent(shortSlug)}`;
  }
  return `/menu/${encodeURIComponent(target.tenantSlug)}/${encodeURIComponent(target.storeSlug)}`;
}

/**
 * Centralized full URL builder for public digital menu links (Web, Mobile, QR Codes, WhatsApp, sharing).
 */
export function buildPublicMenuUrl(baseOrigin: string, target: PublicMenuUrlTarget): string {
  const cleanOrigin = baseOrigin.trim().replace(/\/+$/, '');
  return `${cleanOrigin}${buildPublicMenuPath(target)}`;
}

/**
 * Extracts a clean display prefix like `cardapio.pedehub.com/` from a configured storefront origin.
 */
export function buildStorefrontHostPrefix(baseOrigin: string): string {
  const clean = baseOrigin.trim().replace(/\/+$/, '');
  if (!clean) return 'cardapio.pedehub.com/';
  try {
    const parsed = new URL(clean);
    const path = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.host}${path}/`;
  } catch {
    return `${clean.replace(/^https?:\/\//i, '')}/`;
  }
}

/**
 * Builds a query string preserving campaign/table/tracking params across redirects.
 */
export function serializePreservedQueryParams(
  searchParams: Record<string, string | string[] | undefined> | URLSearchParams | null | undefined,
): string {
  if (!searchParams) return '';
  if (searchParams instanceof URLSearchParams) {
    const str = searchParams.toString();
    return str ? `?${str}` : '';
  }
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string') params.append(key, item);
      }
    } else if (typeof value === 'string') {
      params.append(key, value);
    }
  }
  const str = params.toString();
  return str ? `?${str}` : '';
}

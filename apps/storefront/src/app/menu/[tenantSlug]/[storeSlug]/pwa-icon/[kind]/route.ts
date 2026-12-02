import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NextResponse } from 'next/server';
import sharp from 'sharp';
import { fetchStoreIdentitySSR, isValidStorefrontSlug } from '@/lib/storefront-ssr';

export const dynamic = 'force-dynamic';

const MAX_UPSTREAM_ICON_BYTES = 2 * 1024 * 1024;
const MAX_INPUT_PIXELS = 16_777_216;
const BRANDING_PATH_RE =
  /^\/storage\/v1\/object\/public\/store-branding\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/(logo|app_icon|pwa)\/[a-zA-Z0-9._-]+$/i;

const FALLBACK_FILE_MAP: Record<string, string> = {
  '192': 'icon-192.png',
  '512': 'icon-512.png',
  maskable: 'icon-maskable-512.png',
  apple: 'apple-touch-icon.png',
};

const TARGET_SIZE_MAP: Record<string, number> = {
  '192': 192,
  '512': 512,
  maskable: 512,
  apple: 180,
};

function isPrivateOrLoopbackHost(hostname: string): boolean {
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

function resolveAllowedStorageOrigins(): Set<string> {
  const origins = new Set<string>();
  const supabaseRaw = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  if (supabaseRaw) {
    try {
      origins.add(new URL(supabaseRaw).origin);
    } catch {
      // Ignore invalid URL
    }
  }
  const apiBase = process.env.STOREFRONT_INTERNAL_API_URL?.trim() || process.env.NEXT_PUBLIC_API_URL?.trim();
  if (process.env.NODE_ENV !== 'production' && apiBase) {
    try {
      origins.add(new URL(apiBase).origin);
    } catch {
      // Ignore invalid dev origin
    }
  }
  return origins;
}

function isAuthorizedBrandingAssetUrl(
  urlStr: string,
  expectedStoreId?: string,
): boolean {
  try {
    const u = new URL(urlStr);
    const isProd = process.env.NODE_ENV === 'production';
    if (isProd && u.protocol !== 'https:') return false;
    if (!['http:', 'https:'].includes(u.protocol)) return false;
    if (isProd && isPrivateOrLoopbackHost(u.hostname)) return false;

    const allowedOrigins = resolveAllowedStorageOrigins();
    if (allowedOrigins.size === 0 || !allowedOrigins.has(u.origin)) {
      return false;
    }

    if (!BRANDING_PATH_RE.test(u.pathname)) {
      return false;
    }

    if (expectedStoreId && !u.pathname.includes(`/${expectedStoreId}/`)) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

async function readLimitedResponseBytes(res: Response, maxBytes: number): Promise<Buffer | null> {
  const declaredLen = Number(res.headers.get('content-length') || 0);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    return null;
  }
  if (!res.body) {
    const ab = await res.arrayBuffer();
    return ab.byteLength <= maxBytes ? Buffer.from(ab) : null;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        chunks.push(value);
      }
    }
  } catch {
    return null;
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}

function parseHexRgba(hex: string | undefined, fallback: string) {
  const clean = /^#[0-9a-fA-F]{6}$/.test(String(hex || '')) ? String(hex) : fallback;
  return {
    r: Number.parseInt(clean.slice(1, 3), 16),
    g: Number.parseInt(clean.slice(3, 5), 16),
    b: Number.parseInt(clean.slice(5, 7), 16),
    alpha: 1,
  };
}

async function renderExactPngIcon(
  sourceBuffer: Buffer,
  kind: '192' | '512' | 'maskable' | 'apple',
  colors: { primaryColor: string; surfaceColor: string },
): Promise<Buffer> {
  const targetSize = TARGET_SIZE_MAP[kind]!;
  const meta = await sharp(sourceBuffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' }).metadata();

  if (
    meta.format === 'png' &&
    meta.width === targetSize &&
    meta.height === targetSize &&
    (kind === '192' || kind === '512')
  ) {
    return sharp(sourceBuffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
      .png({ compressionLevel: 9 })
      .toBuffer();
  }

  if (kind === 'maskable') {
    const inner = await sharp(sourceBuffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
      .rotate()
      .resize(368, 368, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png()
      .toBuffer();
    return sharp({
      create: {
        width: 512,
        height: 512,
        channels: 4,
        background: parseHexRgba(colors.primaryColor, '#c84b31'),
      },
    })
      .composite([{ input: inner, gravity: 'center' }])
      .png({ compressionLevel: 9 })
      .toBuffer();
  }

  if (kind === 'apple') {
    const inner = await sharp(sourceBuffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
      .rotate()
      .resize(152, 152, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png()
      .toBuffer();
    return sharp({
      create: {
        width: 180,
        height: 180,
        channels: 4,
        background: parseHexRgba(colors.surfaceColor, '#ffffff'),
      },
    })
      .composite([{ input: inner, gravity: 'center' }])
      .png({ compressionLevel: 9 })
      .toBuffer();
  }

  return sharp(sourceBuffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' })
    .rotate()
    .resize(targetSize, targetSize, {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

export async function GET(
  _req: Request,
  context: { params: Promise<{ tenantSlug: string; storeSlug: string; kind: string }> },
) {
  const { tenantSlug, storeSlug, kind } = await context.params;
  const fallbackFile = FALLBACK_FILE_MAP[kind];
  if (!fallbackFile || !isValidStorefrontSlug(tenantSlug) || !isValidStorefrontSlug(storeSlug)) {
    return NextResponse.json({ error: 'Ícone inválido' }, { status: 404 });
  }

  const iconKind = kind as '192' | '512' | 'maskable' | 'apple';
  const { identity, resolvedFromApi } = await fetchStoreIdentitySSR(tenantSlug, storeSlug);
  const preGeneratedUrl = resolvedFromApi ? identity.branding.pwaIconUrls?.[iconKind] ?? null : null;
  const sourceFallbackUrl = resolvedFromApi ? identity.branding.appIconUrl || identity.branding.logoUrl : null;
  const candidateUrl = preGeneratedUrl || sourceFallbackUrl;

  if (candidateUrl && isAuthorizedBrandingAssetUrl(candidateUrl, identity.store.id || undefined)) {
    try {
      const upstream = await fetch(candidateUrl, {
        signal: AbortSignal.timeout(2500),
        redirect: 'error',
        cache: 'no-store',
      });
      const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
      if (
        upstream.ok &&
        ['image/png', 'image/jpeg', 'image/webp'].some((m) => contentType.startsWith(m))
      ) {
        const rawBytes = await readLimitedResponseBytes(upstream, MAX_UPSTREAM_ICON_BYTES);
        if (rawBytes && rawBytes.length > 0) {
          const outPng = await renderExactPngIcon(rawBytes, iconKind, {
            primaryColor: identity.branding.primaryColor,
            surfaceColor: identity.branding.surfaceColor,
          });
          return new NextResponse(new Uint8Array(outPng), {
            status: 200,
            headers: {
              'Content-Type': 'image/png',
              'Cache-Control': 'public, max-age=300',
              'X-Content-Type-Options': 'nosniff',
            },
          });
        }
      }
    } catch {
      // Fallback para ícone local estático
    }
  }

  const filePath = join(process.cwd(), 'public', 'icons', fallbackFile);
  const bytes = await readFile(filePath);
  return new NextResponse(bytes, {
    status: 200,
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import {
  isAuthorizedBrandingAssetUrl,
  resolveBrandingIconCandidates,
  UUID_RE,
  type PwaIconKind,
} from './pwa-branding';
import { fetchStoreIdentitySSR, isValidStorefrontSlug } from './storefront-ssr';

const MAX_UPSTREAM_ICON_BYTES = 2 * 1024 * 1024;
const MAX_INPUT_PIXELS = 16_777_216;

const FALLBACK_FILE_MAP: Record<string, string> = {
  '192': 'icon-192.png',
  '512': 'icon-512.png',
  maskable: 'icon-maskable-512.png',
  apple: 'apple-touch-icon.png',
};

const TARGET_SIZE_MAP: Record<PwaIconKind, number> = {
  '192': 192,
  '512': 512,
  maskable: 512,
  apple: 180,
};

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
  kind: PwaIconKind,
  colors: { primaryColor: string; surfaceColor: string },
  isPreGenerated: boolean,
): Promise<Buffer> {
  const targetSize = TARGET_SIZE_MAP[kind];
  const meta = await sharp(sourceBuffer, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error' }).metadata();

  if (
    meta.format === 'png' &&
    meta.width === targetSize &&
    meta.height === targetSize &&
    (isPreGenerated || kind === '192' || kind === '512')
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

export async function resolvePwaIconPayload(params: {
  tenantSlug: string;
  storeSlug: string;
  kind: string;
  requestUrl: string;
  publicIconsDir?: string;
}): Promise<
  | { ok: false; status: 404; error: string }
  | { ok: true; status: 200; bytes: Uint8Array; headers: Record<string, string> }
> {
  const { tenantSlug, storeSlug, kind, requestUrl, publicIconsDir } = params;
  const fallbackFile = FALLBACK_FILE_MAP[kind];
  if (!fallbackFile || !isValidStorefrontSlug(tenantSlug) || !isValidStorefrontSlug(storeSlug)) {
    return { ok: false, status: 404, error: 'Ícone inválido' };
  }

  const hasVersionParam = new URL(requestUrl).searchParams.has('v');
  const iconKind = kind as PwaIconKind;
  const { identity, resolvedFromApi } = await fetchStoreIdentitySSR(tenantSlug, storeSlug);
  const hasVerifiedIdentity =
    resolvedFromApi &&
    UUID_RE.test(identity.store.id || '') &&
    (!identity.store.tenantSlug || identity.store.tenantSlug === tenantSlug) &&
    (!identity.store.slug || identity.store.slug === storeSlug);

  const candidates = hasVerifiedIdentity ? resolveBrandingIconCandidates(identity.branding, iconKind) : [];

  for (const candidate of candidates) {
    if (
      !isAuthorizedBrandingAssetUrl(candidate.url, {
        expectedStoreId: identity.store.id,
      })
    ) {
      continue;
    }

    try {
      const upstream = await fetch(candidate.url, {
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
          const outPng = await renderExactPngIcon(
            rawBytes,
            iconKind,
            {
              primaryColor: identity.branding.primaryColor,
              surfaceColor: identity.branding.surfaceColor,
            },
            candidate.isPreGenerated,
          );
          return {
            ok: true,
            status: 200,
            bytes: new Uint8Array(outPng),
            headers: {
              'Content-Type': 'image/png',
              'Cache-Control': hasVersionParam
                ? 'public, max-age=300, must-revalidate'
                : 'public, max-age=0, must-revalidate',
              'X-Content-Type-Options': 'nosniff',
            },
          };
        }
      }
    } catch {
      // Try next branding candidate before falling back to static icon
    }
  }

  const iconsDir = publicIconsDir ?? join(process.cwd(), 'public', 'icons');
  const bytes = await readFile(join(iconsDir, fallbackFile));
  const isGenuineNoCustomIcon = hasVerifiedIdentity && candidates.length === 0;
  return {
    ok: true,
    status: 200,
    bytes: new Uint8Array(bytes),
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': isGenuineNoCustomIcon ? 'public, max-age=0, must-revalidate' : 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  };
}

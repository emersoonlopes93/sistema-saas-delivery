import type { BrandingAssetSlot } from '@saas/contracts';

export const BRANDING_CLIENT_RULES: Record<
  BrandingAssetSlot,
  { maxBytes: number; minWidth: number; minHeight: number; maxDimension: number; requireSquareRatio?: boolean; label: string }
> = {
  logo: { maxBytes: 2 * 1024 * 1024, minWidth: 96, minHeight: 96, maxDimension: 4096, label: 'Logotipo' },
  cover: { maxBytes: 5 * 1024 * 1024, minWidth: 480, minHeight: 160, maxDimension: 4096, label: 'Imagem de capa' },
  app_icon: {
    maxBytes: 2 * 1024 * 1024,
    minWidth: 192,
    minHeight: 192,
    maxDimension: 4096,
    requireSquareRatio: true,
    label: 'Ícone do aplicativo (PWA)',
  },
  share_image: {
    maxBytes: 5 * 1024 * 1024,
    minWidth: 300,
    minHeight: 200,
    maxDimension: 4096,
    label: 'Imagem de compartilhamento',
  },
};

export interface BrandingImagePrecheckResult {
  ok: boolean;
  error?: string;
  needsCompression?: boolean;
  reason?: string;
  width?: number;
  height?: number;
  sizeBytes: number;
}

const ALLOWED_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const ALLOWED_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp']);

async function readImageDimensions(file: File): Promise<{ width: number; height: number } | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const dims = { width: bitmap.width, height: bitmap.height };
      bitmap.close();
      return dims;
    } catch {
      return null;
    }
  }
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

export async function precheckBrandingImageClient(
  slot: BrandingAssetSlot,
  file: File,
): Promise<BrandingImagePrecheckResult> {
  const rule = BRANDING_CLIENT_RULES[slot];
  const ext = file.name.toLowerCase().split('.').pop() || '';
  const mime = file.type.toLowerCase();

  if (mime === 'image/svg+xml' || ext === 'svg' || ext === 'html' || ext === 'htm' || ext === 'exe') {
    return {
      ok: false,
      sizeBytes: file.size,
      error: `${rule.label}: arquivos SVG, HTML ou executáveis não são permitidos. Envie PNG, JPEG ou WebP.`,
    };
  }

  if (!ALLOWED_EXTS.has(ext) || (mime && !ALLOWED_MIMES.has(mime))) {
    return {
      ok: false,
      sizeBytes: file.size,
      error: `${rule.label}: formato inválido (.${ext || 'desconhecido'}). Envie apenas PNG, JPEG ou WebP.`,
    };
  }

  if (
    (ext === 'png' && mime && mime !== 'image/png') ||
    ((ext === 'jpg' || ext === 'jpeg') && mime && mime !== 'image/jpeg') ||
    (ext === 'webp' && mime && mime !== 'image/webp')
  ) {
    return {
      ok: false,
      sizeBytes: file.size,
      error: `${rule.label}: extensão (.${ext}) divergente do tipo MIME (${mime}).`,
    };
  }

  const dims = await readImageDimensions(file);
  if (!dims || dims.width <= 0 || dims.height <= 0) {
    return {
      ok: false,
      sizeBytes: file.size,
      error: `${rule.label}: arquivo corrompido ou ilegível no navegador.`,
    };
  }

  if (dims.width < rule.minWidth || dims.height < rule.minHeight) {
    return {
      ok: false,
      width: dims.width,
      height: dims.height,
      sizeBytes: file.size,
      error: `${rule.label}: resolução mínima recomendada é ${rule.minWidth}×${rule.minHeight} px (enviado ${dims.width}×${dims.height} px).`,
    };
  }

  if (rule.requireSquareRatio) {
    const ratio = dims.width / dims.height;
    if (ratio < 0.8 || ratio > 1.25) {
      return {
        ok: false,
        width: dims.width,
        height: dims.height,
        sizeBytes: file.size,
        error: `${rule.label}: utilize uma imagem aproximadamente quadrada (recebido ${dims.width}×${dims.height} px).`,
      };
    }
  }

  const exceedsBytes = file.size > rule.maxBytes;
  const exceedsDim = dims.width > rule.maxDimension || dims.height > rule.maxDimension;
  if (exceedsBytes || exceedsDim) {
    const maxMb = (rule.maxBytes / (1024 * 1024)).toFixed(0);
    const actualMb = (file.size / (1024 * 1024)).toFixed(2);
    return {
      ok: true,
      needsCompression: true,
      width: dims.width,
      height: dims.height,
      sizeBytes: file.size,
      reason: exceedsBytes
        ? `O arquivo tem ${actualMb} MB (limite de ${maxMb} MB) e resolução ${dims.width}×${dims.height} px.`
        : `A resolução ${dims.width}×${dims.height} px excede o limite de ${rule.maxDimension}×${rule.maxDimension} px.`,
    };
  }

  return {
    ok: true,
    needsCompression: false,
    width: dims.width,
    height: dims.height,
    sizeBytes: file.size,
  };
}

export async function resizeAndCompressBrandingImage(
  slot: BrandingAssetSlot,
  file: File,
): Promise<File> {
  const rule = BRANDING_CLIENT_RULES[slot];
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    let targetW = bitmap.width;
    let targetH = bitmap.height;
    const maxSide = Math.min(rule.maxDimension, slot === 'logo' || slot === 'app_icon' ? 1024 : 1920);
    if (targetW > maxSide || targetH > maxSide) {
      const scale = Math.min(maxSide / targetW, maxSide / targetH);
      targetW = Math.max(rule.minWidth, Math.round(targetW * scale));
      targetH = Math.max(rule.minHeight, Math.round(targetH * scale));
    }

    const mime =
      file.type === 'image/png' || file.name.toLowerCase().endsWith('.png')
        ? 'image/png'
        : file.type === 'image/webp' || file.name.toLowerCase().endsWith('.webp')
          ? 'image/webp'
          : 'image/jpeg';

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D indisponível para redimensionamento.');

    let quality = 0.9;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      canvas.width = targetW;
      canvas.height = targetH;
      ctx.clearRect(0, 0, targetW, targetH);
      ctx.drawImage(bitmap, 0, 0, targetW, targetH);

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, mime === 'image/png' && attempt >= 2 ? 'image/webp' : mime, quality),
      );
      if (blob && blob.size <= rule.maxBytes) {
        const outMime = blob.type || mime;
        const outExt = outMime === 'image/png' ? 'png' : outMime === 'image/webp' ? 'webp' : 'jpg';
        const baseName = file.name.replace(/\.[^.]+$/, '') || slot;
        return new File([blob], `${baseName}.${outExt}`, { type: outMime });
      }
      quality = Math.max(0.6, quality - 0.1);
      targetW = Math.max(rule.minWidth, Math.round(targetW * 0.8));
      targetH = Math.max(rule.minHeight, Math.round(targetH * 0.8));
    }
    throw new Error(`${rule.label}: não foi possível reduzir a imagem para abaixo do limite permitido.`);
  } finally {
    bitmap.close();
  }
}

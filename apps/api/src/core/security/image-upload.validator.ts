import { BadRequestException } from '@nestjs/common';
import type { BrandingAssetSlot } from '@saas/contracts';
import sharp from 'sharp';

export interface ValidatedImageUpload {
  format: 'png' | 'jpeg' | 'webp';
  ext: 'png' | 'jpg' | 'webp';
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  width: number;
  height: number;
}

export interface SanitizedImageUpload extends ValidatedImageUpload {
  buffer: Buffer;
}

export interface GeneratedPwaIconBuffers {
  '192': Buffer;
  '512': Buffer;
  maskable: Buffer;
  apple: Buffer;
}

const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const JPEG_MAGIC = Buffer.from([255, 216, 255]);
const MAX_DIMENSION = 4096;
const MAX_PIXELS = 16_777_216;

const SLOT_RULES: Record<
  BrandingAssetSlot,
  { maxBytes: number; minWidth: number; minHeight: number; requireSquareRatio?: boolean; label: string }
> = {
  logo: { maxBytes: 2 * 1024 * 1024, minWidth: 96, minHeight: 96, label: 'Logo' },
  app_icon: {
    maxBytes: 2 * 1024 * 1024,
    minWidth: 192,
    minHeight: 192,
    requireSquareRatio: true,
    label: 'Ícone do aplicativo',
  },
  cover: { maxBytes: 5 * 1024 * 1024, minWidth: 480, minHeight: 160, label: 'Imagem de capa' },
  share_image: { maxBytes: 5 * 1024 * 1024, minWidth: 300, minHeight: 200, label: 'Imagem de compartilhamento' },
};

function hasExecutableOrMarkupSignature(buffer: Buffer): boolean {
  if (buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) return true; // MZ
  if (buffer.length >= 2 && buffer[0] === 0x23 && buffer[1] === 0x21) return true; // #!
  if (buffer.length >= 4 && buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) return true; // ELF
  const head = buffer.subarray(0, 256).toString('utf8').toLowerCase();
  if (head.includes('<svg') || head.includes('<script') || head.includes('<html') || head.includes('<?php')) {
    return true;
  }
  return false;
}

function parsePngDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 24) return null;
  if (buffer.subarray(12, 16).toString('ascii') !== 'IHDR') return null;
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  return { width, height };
}

function parseJpegDimensions(buffer: Buffer): { width: number; height: number } | null {
  let offset = 2;
  while (offset + 4 < buffer.length) {
    if (buffer[offset] !== 0xff) return null;
    while (offset < buffer.length && buffer[offset] === 0xff) offset += 1;
    if (offset >= buffer.length) return null;
    const marker = buffer[offset];
    offset += 1;
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      continue;
    }
    if (offset + 2 > buffer.length) return null;
    const length = buffer.readUInt16BE(offset);
    if (length < 2 || offset + length > buffer.length) return null;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (length < 7) return null;
      const height = buffer.readUInt16BE(offset + 3);
      const width = buffer.readUInt16BE(offset + 5);
      return { width, height };
    }
    offset += length;
  }
  return null;
}

function parseWebpDimensions(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 30) return null;
  if (buffer.subarray(0, 4).toString('ascii') !== 'RIFF' || buffer.subarray(8, 12).toString('ascii') !== 'WEBP') {
    return null;
  }
  const chunk = buffer.subarray(12, 16).toString('ascii');
  if (chunk === 'VP8X' && buffer.length >= 30) {
    const width = 1 + buffer.readUIntLE(24, 3);
    const height = 1 + buffer.readUIntLE(27, 3);
    return { width, height };
  }
  if (chunk === 'VP8L' && buffer.length >= 25 && buffer[20] === 0x2f) {
    const b0 = buffer[21];
    const b1 = buffer[22];
    const b2 = buffer[23];
    const b3 = buffer[24];
    const width = 1 + (((b1 & 0x3f) << 8) | b0);
    const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    return { width, height };
  }
  if (chunk === 'VP8 ' && buffer.length >= 30) {
    if (buffer[23] !== 0x9d || buffer[24] !== 0x01 || buffer[25] !== 0x2a) return null;
    const width = buffer.readUInt16LE(26) & 0x3fff;
    const height = buffer.readUInt16LE(28) & 0x3fff;
    return { width, height };
  }
  return null;
}

export function validateBrandingImageUpload(
  slot: BrandingAssetSlot,
  file?: { buffer?: Buffer; originalname?: string; mimetype?: string },
): ValidatedImageUpload {
  const rule = SLOT_RULES[slot];
  if (!file || !file.buffer || file.buffer.length === 0) {
    throw new BadRequestException(`${rule.label}: arquivo de imagem obrigatório.`);
  }
  if (file.buffer.length > rule.maxBytes) {
    const mb = (rule.maxBytes / (1024 * 1024)).toFixed(0);
    const actualMb = (file.buffer.length / (1024 * 1024)).toFixed(2);
    throw new BadRequestException(
      `${rule.label}: arquivo com ${actualMb} MB excede o limite máximo de ${mb} MB.`,
    );
  }
  if (hasExecutableOrMarkupSignature(file.buffer)) {
    throw new BadRequestException(
      `${rule.label}: conteúdo não permitido (SVG, HTML ou executáveis são bloqueados). Envie apenas PNG, JPEG ou WebP.`,
    );
  }

  const ext = String(file.originalname || '')
    .toLowerCase()
    .split('.')
    .pop();
  const mime = String(file.mimetype || '').toLowerCase();

  const supportedExt = ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'webp';
  const supportedMime = mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/webp';
  if (!supportedExt || !supportedMime) {
    throw new BadRequestException(
      `${rule.label}: formato inválido (.${ext || 'desconhecido'} / ${mime || 'sem MIME'}). Envie apenas PNG, JPEG ou WebP.`,
    );
  }

  const isPng =
    ext === 'png' &&
    mime === 'image/png' &&
    file.buffer.length >= 24 &&
    file.buffer.subarray(0, 8).equals(PNG_MAGIC);
  const isJpeg =
    (ext === 'jpg' || ext === 'jpeg') &&
    mime === 'image/jpeg' &&
    file.buffer.length >= 16 &&
    file.buffer.subarray(0, 3).equals(JPEG_MAGIC);
  const isWebp =
    ext === 'webp' &&
    mime === 'image/webp' &&
    file.buffer.length >= 30 &&
    file.buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    file.buffer.subarray(8, 12).toString('ascii') === 'WEBP';

  if (!isPng && !isJpeg && !isWebp) {
    throw new BadRequestException(
      `${rule.label}: tipo MIME ou assinatura do arquivo divergente (extensão .${ext}, MIME ${mime}).`,
    );
  }

  const dimensions = isPng
    ? parsePngDimensions(file.buffer)
    : isJpeg
      ? parseJpegDimensions(file.buffer)
      : parseWebpDimensions(file.buffer);

  if (!dimensions || dimensions.width <= 0 || dimensions.height <= 0) {
    throw new BadRequestException(
      `${rule.label}: arquivo corrompido ou truncado (não foi possível ler as dimensões reais).`,
    );
  }
  if (
    dimensions.width > MAX_DIMENSION ||
    dimensions.height > MAX_DIMENSION ||
    dimensions.width * dimensions.height > MAX_PIXELS
  ) {
    throw new BadRequestException(
      `${rule.label}: dimensões máximas excedidas (até ${MAX_DIMENSION}x${MAX_DIMENSION}px).`,
    );
  }
  if (dimensions.width < rule.minWidth || dimensions.height < rule.minHeight) {
    throw new BadRequestException(
      `${rule.label}: resolução mínima recomendada é ${rule.minWidth}x${rule.minHeight}px (enviado ${dimensions.width}x${dimensions.height}px).`,
    );
  }
  if (rule.requireSquareRatio) {
    const ratio = dimensions.width / dimensions.height;
    if (ratio < 0.8 || ratio > 1.25) {
      throw new BadRequestException(
        `${rule.label}: utilize uma imagem aproximadamente quadrada (recebido ${dimensions.width}x${dimensions.height}px).`,
      );
    }
  }

  return {
    format: isPng ? 'png' : isJpeg ? 'jpeg' : 'webp',
    ext: isPng ? 'png' : isJpeg ? 'jpg' : 'webp',
    mimeType: isPng ? 'image/png' : isJpeg ? 'image/jpeg' : 'image/webp',
    width: dimensions.width,
    height: dimensions.height,
  };
}

/**
 * Decodifica integralmente a imagem via libvips (captura arquivos truncados/corrompidos/bombas)
 * e re-codifica sem metadados pessoais EXIF/XMP/IPTC/GPS.
 */
export async function decodeAndSanitizeBrandingImage(
  slot: BrandingAssetSlot,
  file?: { buffer?: Buffer; originalname?: string; mimetype?: string },
): Promise<SanitizedImageUpload> {
  const precheck = validateBrandingImageUpload(slot, file);
  const rule = SLOT_RULES[slot];

  try {
    const pipeline = sharp(file!.buffer!, {
      limitInputPixels: MAX_PIXELS,
      failOn: 'error',
    });
    const meta = await pipeline.metadata();
    const width = Number(meta.width ?? 0);
    const height = Number(meta.height ?? 0);

    if (
      width < rule.minWidth ||
      height < rule.minHeight ||
      width > MAX_DIMENSION ||
      height > MAX_DIMENSION ||
      width * height > MAX_PIXELS
    ) {
      throw new BadRequestException(`${rule.label}: dimensões fora dos limites permitidos.`);
    }

    const rotated = pipeline.rotate();
    const cleanBuffer =
      precheck.format === 'png'
        ? await rotated.png({ compressionLevel: 9 }).toBuffer()
        : precheck.format === 'jpeg'
          ? await rotated.jpeg({ quality: 90, mozjpeg: true }).toBuffer()
          : await rotated.webp({ quality: 90 }).toBuffer();

    const cleanMeta = await sharp(cleanBuffer, { limitInputPixels: MAX_PIXELS, failOn: 'error' }).metadata();
    return {
      ...precheck,
      width: Number(cleanMeta.width ?? width),
      height: Number(cleanMeta.height ?? height),
      buffer: cleanBuffer,
    };
  } catch (err) {
    if (err instanceof BadRequestException) throw err;
    throw new BadRequestException(
      `${rule.label}: arquivo de imagem inválido, truncado ou corrompido.`,
    );
  }
}

function parseHexColorRgb(hex?: string | null, fallback = '#ffffff'): { r: number; g: number; b: number; alpha: number } {
  const clean = /^#[0-9a-fA-F]{6}$/.test(String(hex || '')) ? String(hex) : fallback;
  return {
    r: Number.parseInt(clean.slice(1, 3), 16),
    g: Number.parseInt(clean.slice(3, 5), 16),
    b: Number.parseInt(clean.slice(5, 7), 16),
    alpha: 1,
  };
}

/**
 * Gera os 4 ícones PNG reais (192x192, 512x512, 512x512 maskable com safe-zone 72%
 * e 180x180 Apple Touch Icon) preservando integralmente a proporção sem distorção.
 */
export async function generatePwaIconVariants(
  sourceBuffer: Buffer,
  options?: { backgroundColor?: string | null; primaryColor?: string | null },
): Promise<GeneratedPwaIconBuffers> {
  const surfaceBg = parseHexColorRgb(options?.backgroundColor, '#ffffff');
  const maskableBg = parseHexColorRgb(options?.primaryColor, '#c84b31');

  const renderContain = (size: number, innerSize: number, background: { r: number; g: number; b: number; alpha: number }) =>
    sharp(sourceBuffer, { limitInputPixels: MAX_PIXELS, failOn: 'error' })
      .rotate()
      .resize(innerSize, innerSize, {
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .png()
      .toBuffer()
      .then((innerPng) =>
        sharp({
          create: {
            width: size,
            height: size,
            channels: 4,
            background,
          },
        })
          .composite([{ input: innerPng, gravity: 'center' }])
          .png({ compressionLevel: 9 })
          .toBuffer(),
      );

  const [icon192, icon512, maskable, apple] = await Promise.all([
    sharp(sourceBuffer, { limitInputPixels: MAX_PIXELS, failOn: 'error' })
      .rotate()
      .resize(192, 192, {
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .png({ compressionLevel: 9 })
      .toBuffer(),
    sharp(sourceBuffer, { limitInputPixels: MAX_PIXELS, failOn: 'error' })
      .rotate()
      .resize(512, 512, {
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .png({ compressionLevel: 9 })
      .toBuffer(),
    // Safe zone W3C maskable (80% círculo seguro): arte enquadrada em 368x368 (~72%) sobre fundo sólido
    renderContain(512, 368, maskableBg),
    // Apple Touch Icon: fundo opaco com respiro interno para evitar transparência preta no iOS
    renderContain(180, 152, surfaceBg),
  ]);

  return {
    '192': icon192,
    '512': icon512,
    maskable,
    apple,
  };
}

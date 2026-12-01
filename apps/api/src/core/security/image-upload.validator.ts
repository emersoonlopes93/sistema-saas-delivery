import { BadRequestException } from '@nestjs/common';
import type { BrandingAssetSlot } from '@saas/contracts';

export interface ValidatedImageUpload {
  format: 'png' | 'jpeg' | 'webp';
  ext: 'png' | 'jpg' | 'webp';
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  width: number;
  height: number;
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
    const mb = Math.round(rule.maxBytes / (1024 * 1024));
    throw new BadRequestException(`${rule.label}: tamanho máximo permitido é ${mb} MB.`);
  }
  if (hasExecutableOrMarkupSignature(file.buffer)) {
    throw new BadRequestException(`${rule.label}: conteúdo não permitido. Envie apenas PNG, JPEG ou WebP.`);
  }

  const ext = String(file.originalname || '')
    .toLowerCase()
    .split('.')
    .pop();
  const mime = String(file.mimetype || '').toLowerCase();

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
    throw new BadRequestException(`${rule.label}: use uma imagem PNG, JPEG ou WebP válida.`);
  }

  const dimensions = isPng
    ? parsePngDimensions(file.buffer)
    : isJpeg
      ? parseJpegDimensions(file.buffer)
      : parseWebpDimensions(file.buffer);

  if (!dimensions || dimensions.width <= 0 || dimensions.height <= 0) {
    throw new BadRequestException(`${rule.label}: não foi possível ler as dimensões reais da imagem.`);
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
        `${rule.label}: utilize uma imagem quadrada (proporção próxima de 1:1).`,
      );
    }
  }

  if (isPng) {
    return { format: 'png', ext: 'png', mimeType: 'image/png', ...dimensions };
  }
  if (isJpeg) {
    return { format: 'jpeg', ext: 'jpg', mimeType: 'image/jpeg', ...dimensions };
  }
  return { format: 'webp', ext: 'webp', mimeType: 'image/webp', ...dimensions };
}

import { BadRequestException } from '@nestjs/common';
import * as crypto from 'node:crypto';
import {
  SUPPORT_ATTACHMENT_ALLOWED_MIME_TYPES,
  SUPPORT_ATTACHMENT_MAX_BYTES,
} from '@saas/contracts';

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
};

export function sanitizeAttachmentFileName(rawName: string): string {
  const base = rawName.replaceAll('\\', '/').split('/').pop() ?? 'anexo';
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/\.{2,}/g, '.');
  return cleaned.slice(0, 120) || 'anexo';
}

function matchesMagicBytes(buf: Buffer, contentType: string): boolean {
  if (contentType === 'image/png') {
    return (
      buf.length >= 8
      && buf[0] === 0x89
      && buf[1] === 0x50
      && buf[2] === 0x4e
      && buf[3] === 0x47
      && buf[4] === 0x0d
      && buf[5] === 0x0a
      && buf[6] === 0x1a
      && buf[7] === 0x0a
    );
  }
  if (contentType === 'image/jpeg') {
    return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (contentType === 'image/webp') {
    return (
      buf.length >= 12
      && buf.subarray(0, 4).toString('ascii') === 'RIFF'
      && buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  if (contentType === 'application/pdf') {
    return buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (contentType === 'text/plain') {
    // Rejeita executáveis (MZ/ELF) e bytes NUL binários
    if (buf.includes(0x00)) return false;
    if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) return false;
    if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) {
      return false;
    }
    return true;
  }
  return false;
}

export function validateAndDecodeSupportAttachment(input: {
  fileName: string;
  contentType: string;
  contentBase64: string;
}): {
  safeFileName: string;
  extension: string;
  contentType: string;
  buffer: Buffer;
  sizeBytes: number;
  sha256: string;
} {
  if (!(SUPPORT_ATTACHMENT_ALLOWED_MIME_TYPES as readonly string[]).includes(input.contentType)) {
    throw new BadRequestException('Tipo de arquivo não permitido para anexo de suporte.');
  }

  const normalizedB64 = input.contentBase64.replace(/^data:[^;]+;base64,/, '').trim();
  const buffer = Buffer.from(normalizedB64, 'base64');

  if (buffer.length === 0) {
    throw new BadRequestException('Anexo vazio.');
  }
  if (buffer.length > SUPPORT_ATTACHMENT_MAX_BYTES) {
    throw new BadRequestException(
      `Anexo excede o limite máximo de ${SUPPORT_ATTACHMENT_MAX_BYTES / (1024 * 1024)} MB.`,
    );
  }
  if (!matchesMagicBytes(buffer, input.contentType)) {
    throw new BadRequestException('Conteúdo binário do anexo não corresponde ao tipo informado.');
  }

  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  return {
    safeFileName: sanitizeAttachmentFileName(input.fileName),
    extension: EXT_BY_MIME[input.contentType] ?? 'bin',
    contentType: input.contentType,
    buffer,
    sizeBytes: buffer.length,
    sha256,
  };
}

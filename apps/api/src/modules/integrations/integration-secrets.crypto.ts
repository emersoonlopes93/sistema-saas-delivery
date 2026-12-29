import { InternalServerErrorException } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export type IntegrationSecretField =
  | 'client_secret_enc'
  | 'webhook_secret_enc'
  | 'oauth_access_token_enc'
  | 'oauth_refresh_token_enc'
  | 'whatsapp_instance_token_enc'
  | 'central_auth_whatsapp_token_enc';

export interface IntegrationSecretContext {
  tenantId: string;
  storeId: string;
  provider: string;
  field: IntegrationSecretField;
}

const CIPHER_ALGORITHM = 'aes-256-gcm';
const FORMAT_VERSION = 'v1';
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const KEY_LENGTH_BYTES = 32;

function buildAad(context: IntegrationSecretContext): Buffer {
  return Buffer.from(
    `${context.tenantId}:${context.storeId}:${context.provider}:${context.field}`,
    'utf8',
  );
}

function parseKeyMaterial(rawValue: string): Buffer {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    throw new InternalServerErrorException(
      'Chave de criptografia de integrações vazia (INTEGRATIONS_ENCRYPTION_KEY).',
    );
  }

  if (trimmed.startsWith('hex:')) {
    const hex = trimmed.slice(4).trim();
    if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
      throw new InternalServerErrorException(
        'INTEGRATIONS_ENCRYPTION_KEY com prefixo hex: deve possuir 64 caracteres hexadecimais (32 bytes).',
      );
    }
    return Buffer.from(hex, 'hex');
  }

  if (trimmed.startsWith('base64:')) {
    const b64 = trimmed.slice(7).trim();
    const buf = Buffer.from(b64, 'base64');
    if (buf.length !== KEY_LENGTH_BYTES) {
      throw new InternalServerErrorException(
        'INTEGRATIONS_ENCRYPTION_KEY com prefixo base64: deve decodificar exatamente 32 bytes.',
      );
    }
    return buf;
  }

  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }

  const base64Candidate = Buffer.from(trimmed, 'base64');
  if (
    base64Candidate.length === KEY_LENGTH_BYTES &&
    base64Candidate.toString('base64').replace(/=+$/, '') === trimmed.replace(/=+$/, '')
  ) {
    return base64Candidate;
  }

  throw new InternalServerErrorException(
    'INTEGRATIONS_ENCRYPTION_KEY inválida: informe exatamente 32 bytes em hex (64 chars) ou base64.',
  );
}

function getPrimaryEncryptionKey(): Buffer {
  const raw = process.env.INTEGRATIONS_ENCRYPTION_KEY;
  if (!raw || !raw.trim()) {
    throw new InternalServerErrorException(
      'INTEGRATIONS_ENCRYPTION_KEY não configurada: operação bloqueada (fail-closed) para proteger credenciais.',
    );
  }
  return parseKeyMaterial(raw);
}

function getDecryptionKeyRing(): Buffer[] {
  const keys: Buffer[] = [getPrimaryEncryptionKey()];
  const prevRaw = process.env.INTEGRATIONS_ENCRYPTION_PREVIOUS_KEYS;
  if (prevRaw && prevRaw.trim()) {
    for (const part of prevRaw.split(',')) {
      if (part.trim()) {
        keys.push(parseKeyMaterial(part));
      }
    }
  }
  return keys;
}

export function isEncryptedIntegrationSecret(value: string | null | undefined): boolean {
  if (!value) return false;
  const parts = value.split(':');
  return parts.length === 4 && parts[0] === FORMAT_VERSION;
}

export function encryptIntegrationSecret(
  plaintext: string | null | undefined,
  context: IntegrationSecretContext,
): string | null {
  if (plaintext == null || plaintext === '') {
    return null;
  }

  const key = getPrimaryEncryptionKey();
  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv(CIPHER_ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  cipher.setAAD(buildAad(context));

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${FORMAT_VERSION}:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptIntegrationSecret(
  stored: string | null | undefined,
  context: IntegrationSecretContext,
): string | null {
  if (stored == null || stored === '') {
    return null;
  }

  const parts = stored.split(':');
  if (parts.length !== 4 || parts[0] !== FORMAT_VERSION) {
    throw new InternalServerErrorException(
      'Segredo de integração em formato não autenticado ou inválido.',
    );
  }

  const iv = Buffer.from(parts[1], 'base64');
  const authTag = Buffer.from(parts[2], 'base64');
  const ciphertext = Buffer.from(parts[3], 'base64');

  if (iv.length !== IV_LENGTH_BYTES || authTag.length !== AUTH_TAG_LENGTH_BYTES) {
    throw new InternalServerErrorException(
      'Envelope criptográfico de integração corrompido (IV ou AuthTag inválido).',
    );
  }

  const aad = buildAad(context);
  const keys = getDecryptionKeyRing();

  for (const key of keys) {
    try {
      const decipher = createDecipheriv(CIPHER_ALGORITHM, key, iv, {
        authTagLength: AUTH_TAG_LENGTH_BYTES,
      });
      decipher.setAAD(aad);
      decipher.setAuthTag(authTag);
      const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
      return decrypted.toString('utf8');
    } catch {
      // Tenta próxima chave configurada no ring de rotação.
    }
  }

  throw new InternalServerErrorException(
    'Falha ao descriptografar segredo de integração (chave incorreta, AAD divergente ou dado adulterado).',
  );
}

export function reencryptIntegrationSecret(
  stored: string | null | undefined,
  context: IntegrationSecretContext,
): string | null {
  if (stored == null || stored === '') {
    return null;
  }
  const plaintext = decryptIntegrationSecret(stored, context);
  return encryptIntegrationSecret(plaintext, context);
}


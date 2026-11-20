import { InternalServerErrorException } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export type PaymentSecretField =
  | 'oauth_access_token_enc'
  | 'oauth_refresh_token_enc'
  | 'oauth_webhook_secret_enc'
  | 'oauth_code_verifier_enc';

export interface PaymentSecretContext {
  tenantId: string;
  storeId?: string | null;
  providerCode: string;
  field: PaymentSecretField;
}

const CIPHER_ALGORITHM = 'aes-256-gcm';
const FORMAT_VERSION = 'v1';
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const KEY_LENGTH_BYTES = 32;

function buildAad(context: PaymentSecretContext): Buffer {
  const scope = context.storeId ? context.storeId : 'tenant';
  return Buffer.from(
    `${context.tenantId}:${scope}:${context.providerCode}:${context.field}`,
    'utf8',
  );
}

function parseKeyMaterial(rawValue: string, envName: string): Buffer {
  const trimmed = rawValue.trim();
  if (!trimmed) {
    throw new InternalServerErrorException(
      `Chave de criptografia de pagamentos vazia (${envName}).`,
    );
  }

  if (trimmed.startsWith('hex:')) {
    const hex = trimmed.slice(4).trim();
    if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
      throw new InternalServerErrorException(
        `${envName} com prefixo hex: deve possuir 64 caracteres hexadecimais (32 bytes).`,
      );
    }
    return Buffer.from(hex, 'hex');
  }

  if (trimmed.startsWith('base64:')) {
    const b64 = trimmed.slice(7).trim();
    const buf = Buffer.from(b64, 'base64');
    if (buf.length !== KEY_LENGTH_BYTES) {
      throw new InternalServerErrorException(
        `${envName} com prefixo base64: deve decodificar exatamente 32 bytes.`,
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
    `${envName} inválida: informe exatamente 32 bytes em hex (64 chars) ou base64.`,
  );
}

function getPrimaryKey(): { key: Buffer; keyId: string } {
  const paymentsKey = process.env.PAYMENTS_ENCRYPTION_KEY;
  if (paymentsKey && paymentsKey.trim()) {
    return {
      key: parseKeyMaterial(paymentsKey, 'PAYMENTS_ENCRYPTION_KEY'),
      keyId: (process.env.PAYMENTS_ENCRYPTION_KEY_ID || 'v1').trim(),
    };
  }

  const integrationsKey = process.env.INTEGRATIONS_ENCRYPTION_KEY;
  if (integrationsKey && integrationsKey.trim()) {
    return {
      key: parseKeyMaterial(integrationsKey, 'INTEGRATIONS_ENCRYPTION_KEY'),
      keyId: (process.env.PAYMENTS_ENCRYPTION_KEY_ID || 'v1').trim(),
    };
  }

  throw new InternalServerErrorException(
    'PAYMENTS_ENCRYPTION_KEY (ou INTEGRATIONS_ENCRYPTION_KEY) não configurada: operação bloqueada (fail-closed) para proteger tokens OAuth.',
  );
}

function getDecryptionKeyRing(): Buffer[] {
  const keys: Buffer[] = [getPrimaryKey().key];
  const prevRaw =
    process.env.PAYMENTS_ENCRYPTION_PREVIOUS_KEYS ||
    process.env.INTEGRATIONS_ENCRYPTION_PREVIOUS_KEYS;

  if (prevRaw && prevRaw.trim()) {
    for (const part of prevRaw.split(',')) {
      if (part.trim()) {
        keys.push(parseKeyMaterial(part, 'PAYMENTS_ENCRYPTION_PREVIOUS_KEYS'));
      }
    }
  }
  return keys;
}

export function isEncryptedPaymentSecret(value: string | null | undefined): boolean {
  if (!value) return false;
  return value.startsWith(`${FORMAT_VERSION}:`);
}

export function encryptPaymentSecret(
  plaintext: string,
  context: PaymentSecretContext,
): { ciphertext: string; keyId: string } {
  if (!plaintext) {
    throw new InternalServerErrorException('Segredo de pagamento vazio não pode ser criptografado.');
  }

  const { key, keyId } = getPrimaryKey();
  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv(CIPHER_ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  cipher.setAAD(buildAad(context));

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    ciphertext: [
      FORMAT_VERSION,
      iv.toString('base64'),
      authTag.toString('base64'),
      encrypted.toString('base64'),
    ].join(':'),
    keyId,
  };
}

export function decryptPaymentSecret(
  ciphertext: string,
  context: PaymentSecretContext,
): string {
  if (!isEncryptedPaymentSecret(ciphertext)) {
    throw new InternalServerErrorException(
      'Token OAuth armazenado em formato inválido ou não criptografado.',
    );
  }

  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== FORMAT_VERSION) {
    throw new InternalServerErrorException('Formato de segredo criptografado inválido.');
  }

  const iv = Buffer.from(parts[1]!, 'base64');
  const authTag = Buffer.from(parts[2]!, 'base64');
  const payload = Buffer.from(parts[3]!, 'base64');
  const aad = buildAad(context);

  for (const key of getDecryptionKeyRing()) {
    try {
      const decipher = createDecipheriv(CIPHER_ALGORITHM, key, iv, {
        authTagLength: AUTH_TAG_LENGTH_BYTES,
      });
      decipher.setAAD(aad);
      decipher.setAuthTag(authTag);
      const decrypted = Buffer.concat([decipher.update(payload), decipher.final()]);
      return decrypted.toString('utf8');
    } catch {
      // Tenta próxima chave do keyring em caso de rotação
    }
  }

  throw new InternalServerErrorException(
    'Falha ao descriptografar token OAuth de pagamento com o keyring configurado.',
  );
}

export function maskSecretForLogs(value: string | null | undefined): string {
  if (!value) return '[empty]';
  if (value.length <= 8) return '***';
  return `${value.slice(0, 4)}***${value.slice(-4)}`;
}

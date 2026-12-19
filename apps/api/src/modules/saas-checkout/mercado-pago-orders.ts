import { createHmac, timingSafeEqual } from 'node:crypto';

export function centsToAmount(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents <= 0) throw new Error('Invalid invoice amount');
  return Math.floor(cents / 100) + '.' + String(cents % 100).padStart(2, '0');
}
export function amountToCents(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d+(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
}
export function validOrderId(value: unknown): value is string {
  return typeof value === 'string' && /^ORD[A-Z0-9]{8,80}$/i.test(value);
}
export function checkoutUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !['mercadopago.com.br','www.mercadopago.com.br','mercadopago.com','www.mercadopago.com'].includes(url.hostname)) return null;
    return url.href;
  } catch { return null; }
}
export function validSignature(secret: string, id: string, requestId: string | undefined, signature: string | undefined): boolean {
  if (!secret || !validOrderId(id) || !requestId || !signature) return false;
  const parts = Object.fromEntries(signature.split(',').map((part) => part.trim().split('=')));
  if (!/^\d+$/.test(parts.ts ?? '') || !/^[a-f0-9]{64}$/i.test(parts.v1 ?? '')) return false;
  const expected = createHmac('sha256', secret).update(`id:${id.toLowerCase()};request-id:${requestId};ts:${parts.ts};`).digest();
  return timingSafeEqual(expected, Buffer.from(parts.v1, 'hex'));
}

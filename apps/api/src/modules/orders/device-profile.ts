import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { CheckoutInput } from '@saas/contracts';

const DAY = 86400;
export const DEVICE_PROFILE_TTL = 30 * DAY;
const TICKET_TTL = 5 * 60;
const MAX_TOKEN_SIZE = 3600;
const MAX_ORDERS = 5;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Scope = { tenantId: string; storeId: string };
type DeviceOrder = { publicToken: string; orderNumber: number };
export type DeviceProfile = {
  name: string;
  phone: string;
  address: CheckoutInput['deliveryAddress'] | null;
  orders: DeviceOrder[];
};
type Sealed = Scope & { v: 1; kind: 'ticket' | 'device'; exp: number; profile: DeviceProfile };

function key() {
  // Separate encryption domain; never use these capabilities as account JWTs or claim proofs.
  const secret = process.env.CONSUMER_CLAIM_PROOF_SECRET?.trim() ||
    process.env.SUPABASE_SECRET_KEY?.trim() || process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  return secret ? createHash('sha256').update('pedehub-device-profile-v1:' + secret).digest() : null;
}

function seal(scope: Scope, kind: Sealed['kind'], profile: DeviceProfile, now: number): string | null {
  const material = key();
  if (!material) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', material, iv);
  const data: Sealed = { ...scope, v: 1, kind, exp: now + (kind === 'ticket' ? TICKET_TTL : DEVICE_PROFILE_TTL), profile };
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
  const token = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64url');
  return token.length <= MAX_TOKEN_SIZE ? token : null;
}

function open(token: unknown, kind: Sealed['kind'], scope: Scope, now: number): DeviceProfile | null {
  const material = key();
  if (!material || typeof token !== 'string' || token.length > MAX_TOKEN_SIZE || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
  try {
    const bytes = Buffer.from(token, 'base64url');
    if (bytes.length <= 28 || bytes.toString('base64url') !== token) return null;
    const cipher = createDecipheriv('aes-256-gcm', material, bytes.subarray(0, 12));
    cipher.setAuthTag(bytes.subarray(12, 28));
    const data = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8')) as Sealed;
    if (data.v !== 1 || data.kind !== kind || data.exp <= now ||
      data.tenantId !== scope.tenantId || data.storeId !== scope.storeId) return null;
    return data.profile;
  } catch {
    return null;
  }
}

/** Issued only for a successful guest order/replay authorized by the original order fingerprint. */
export function issueDeviceCheckoutTicket(scope: Scope, input: CheckoutInput, result: unknown, now = Math.floor(Date.now()/1000)): string | null {
  const order = result as { publicToken?: string; public_token?: string; orderNumber?: number; order_number?: number } | null;
  const publicToken = order?.publicToken ?? order?.public_token;
  const orderNumber = Number(order?.orderNumber ?? order?.order_number);
  if (!publicToken || !uuid.test(publicToken) || !Number.isSafeInteger(orderNumber) || orderNumber <= 0) return null;
  const profile: DeviceProfile = {
    name: input.customer.name,
    phone: input.customer.phone,
    address: input.fulfillmentType === 'delivery' ? input.deliveryAddress ?? null : null,
    orders: [{ publicToken, orderNumber }],
  };
  // The order remains valid even with an unexpectedly large optional address.
  return seal(scope, 'ticket', profile, now) ?? seal(scope, 'ticket', { ...profile, address: null }, now);
}

export function readDeviceProfile(scope: Scope, token: unknown, now = Math.floor(Date.now()/1000)) {
  return open(token, 'device', scope, now);
}

export function exchangeDeviceTicket(scope: Scope, ticket: unknown, previous: unknown, now = Math.floor(Date.now()/1000)) {
  const next = open(ticket, 'ticket', scope, now);
  if (!next) return null;
  const existing = readDeviceProfile(scope, previous, now);
  // Never import another profile just because their phone matches. A previous device
  // capability AND matching entered identity are required to retain its orders.
  if (existing && existing.name.trim().toLocaleLowerCase('pt-BR') === next.name.trim().toLocaleLowerCase('pt-BR') &&
      existing.phone.replace(/\D/g, '') === next.phone.replace(/\D/g, '')) {
    next.address ??= existing.address;
    const seen = new Set(next.orders.map(o => o.publicToken));
    next.orders = [...next.orders, ...existing.orders.filter(o => !seen.has(o.publicToken))].slice(0, MAX_ORDERS);
  }
  const token = seal(scope, 'device', next, now) ?? seal(scope, 'device', { ...next, address: null }, now);
  return token ? { token, profile: readDeviceProfile(scope, token, now), expiresIn: DEVICE_PROFILE_TTL } : null;
}

import { createHash } from 'node:crypto';

// A pilot is a narrowly scoped exception, not evidence of provider capability.
// The unique payment_charges (tenant_id, provider_code, idempotency_key)
// constraint reserves one charge for each pilot ID across concurrent requests.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PIX_SPLIT_PILOT_GROSS_CENTS = 500;
export const PIX_SPLIT_PILOT_FEE_CENTS = 20;
export function resolvePixSplitPilot(raw: string | undefined, context: {
  tenantId: string;
  storeId: string;
  accountId: string;
  oauthGeneration: number;
  clientId: string | undefined;
  environment: string;
  source: string;
  payerEmail: string | null;
  grossCents: number;
  normalSplitDisabled: boolean;
  nativeSplitUnknown: boolean;
}, now = Date.now()): { pilotId: string; idempotencyKey: string } | null {
  if (!raw || raw.length > 4096 || !context.payerEmail || !context.clientId
    || context.environment !== 'production' || context.source !== 'storefront'
    || context.grossCents !== PIX_SPLIT_PILOT_GROSS_CENTS
    || !context.normalSplitDisabled || !context.nativeSplitUnknown) return null;
  try {
    const c = JSON.parse(raw);
    if (!c || typeof c !== 'object' || Array.isArray(c)
      || typeof c.pilotId !== 'string' || !uuid.test(c.pilotId)
      || typeof c.tenantId !== 'string' || !uuid.test(c.tenantId)
      || typeof c.storeId !== 'string' || !uuid.test(c.storeId)
      || typeof c.accountId !== 'string' || !uuid.test(c.accountId)
      || !Number.isSafeInteger(c.oauthGeneration) || c.oauthGeneration < 1
      || typeof c.payerEmailSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(c.payerEmailSha256)
      || typeof c.expiresAt !== 'string' || typeof c.applicationClientId !== 'string') return null;
    const until = Date.parse(c.expiresAt);
    if (!Number.isFinite(until) || until <= now || until - now > 2 * 60 * 60_000
      || c.tenantId !== context.tenantId || c.storeId !== context.storeId
      || c.accountId !== context.accountId || c.oauthGeneration !== context.oauthGeneration
      || c.applicationClientId !== context.clientId
      || c.payerEmailSha256 !== createHash('sha256').update(context.payerEmail.trim().toLowerCase()).digest('hex')) return null;
    return { pilotId: c.pilotId, idempotencyKey: 'split-pilot:' + c.pilotId };
  } catch {
    return null;
  }
}

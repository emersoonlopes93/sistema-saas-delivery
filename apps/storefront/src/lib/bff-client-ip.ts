import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';

const bffIpBuckets = new Map<string, { until: number; count: number }>();

function parseValidIp(raw: string | null): string | null {
  if (!raw) return null;
  const candidate = raw.trim();
  if (!candidate || candidate.length > 64) return null;
  return isIP(candidate) ? candidate : null;
}

/**
 * Extracts the visitor IP from edge/proxy headers on the Storefront BFF.
 * Never forwarded to the API unless authenticated with HMAC (`CONSUMER_BFF_INTERNAL_SECRET`).
 */
export function extractVisitorIp(req: Request): string {
  const cf = parseValidIp(req.headers.get('cf-connecting-ip'));
  if (cf) return cf;

  const realIp = parseValidIp(req.headers.get('x-real-ip'));
  if (realIp) return realIp;

  const vercelXff = req.headers.get('x-vercel-forwarded-for');
  if (vercelXff) {
    const first = parseValidIp(vercelXff.split(',')[0] ?? null);
    if (first) return first;
  }

  const xff = req.headers.get('x-forwarded-for');
  if (xff) {
    const first = parseValidIp(xff.split(',')[0] ?? null);
    if (first) return first;
  }

  return 'unknown';
}

export function buildTrustedBffIpHeaders(req: Request): Record<string, string> {
  const secret = process.env.CONSUMER_BFF_INTERNAL_SECRET?.trim();
  const ip = extractVisitorIp(req);
  if (!secret || secret.length < 16 || ip === 'unknown') {
    return {};
  }
  const ts = String(Date.now());
  const sig = createHmac('sha256', secret).update(`${ts}:${ip}`, 'utf8').digest('hex');
  return {
    'x-pedehub-bff-client-ip': ip,
    'x-pedehub-bff-ts': ts,
    'x-pedehub-bff-sig': sig,
  };
}

export function checkBffVisitorOtpRateLimit(req: Request, maxPerMinute = 15): boolean {
  if (process.env.NODE_ENV === 'test') {
    return true;
  }
  const ip = extractVisitorIp(req);
  if (ip === 'unknown') return true;
  const now = Date.now();
  let bucket = bffIpBuckets.get(ip);
  if (!bucket || bucket.until <= now) {
    if (bffIpBuckets.size >= 10000) {
      for (const [k, v] of bffIpBuckets) {
        if (v.until <= now) bffIpBuckets.delete(k);
      }
    }
    bucket = { until: now + 60_000, count: 0 };
    bffIpBuckets.set(ip, bucket);
  }
  return ++bucket.count <= maxPerMinute;
}

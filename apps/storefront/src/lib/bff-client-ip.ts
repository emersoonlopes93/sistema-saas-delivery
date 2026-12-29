import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';

const MAX_BFF_IP_BUCKETS = 10_000;
const UNTRUSTED_IP_BUCKET_KEY = '__untrusted_ip__';
const bffIpBuckets = new Map<string, { until: number; count: number }>();

type TrustedProxyHeader = 'cf-connecting-ip' | 'x-vercel-forwarded-for' | 'x-real-ip';

const ALLOWED_TRUSTED_HEADERS = new Set<TrustedProxyHeader>([
  'cf-connecting-ip',
  'x-vercel-forwarded-for',
  'x-real-ip',
]);

function parseValidIp(raw: string | null): string | null {
  if (!raw) return null;
  const candidate = raw.trim();
  if (!candidate || candidate.length > 64) return null;
  return isIP(candidate) ? candidate : null;
}

function parseSingleOrRightmostEdgeIp(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Never accept leftmost client-controlled entries; require a single valid IP or
  // the last hop written directly by the configured edge proxy.
  const parts = trimmed.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length !== 1) return null;
  return parseValidIp(parts[0] ?? null);
}

/**
 * Extracts the visitor IP ONLY from an infrastructure-authenticated header.
 *
 * - Never reads or signs arbitrary `X-Forwarded-For` values supplied by clients.
 * - Requires an explicit `TRUSTED_PROXY_IP_HEADER` in
 *   {'cf-connecting-ip', 'x-vercel-forwarded-for', 'x-real-ip'}
 *   guaranteed and overwritten by the edge/proxy infrastructure.
 * - Returns `null` when no trustworthy infrastructure header is guaranteed.
 */
export function extractTrustedVisitorIp(req: Request): string | null {
  const configured = process.env.TRUSTED_PROXY_IP_HEADER?.trim().toLowerCase() as TrustedProxyHeader | undefined;
  if (!configured || !ALLOWED_TRUSTED_HEADERS.has(configured)) {
    return null;
  }
  return configured === 'x-vercel-forwarded-for'
    ? parseSingleOrRightmostEdgeIp(req.headers.get(configured))
    : parseValidIp(req.headers.get(configured));
}

/**
 * Builds HMAC-signed internal headers for the Storefront BFF -> API hop.
 * Returns `{}` whenever the IP is not guaranteed by infrastructure or the secret is absent.
 */
export function buildTrustedBffIpHeaders(req: Request): Record<string, string> {
  const secret = process.env.CONSUMER_BFF_INTERNAL_SECRET?.trim();
  const ip = extractTrustedVisitorIp(req);
  if (!secret || secret.length < 16 || !ip) {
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

/**
 * Bounded in-memory defense-in-depth rate limit on the Storefront BFF.
 * - Enforces a hard cap of MAX_BFF_IP_BUCKETS to prevent memory exhaustion.
 * - Falls back to a shared bounded bucket when no trusted IP is available.
 */
export function checkBffVisitorOtpRateLimit(req: Request, maxPerMinute = 15): boolean {
  if (process.env.NODE_ENV === 'test') {
    return true;
  }
  const trustedIp = extractTrustedVisitorIp(req);
  const bucketKey = trustedIp ?? UNTRUSTED_IP_BUCKET_KEY;
  const limit = trustedIp ? maxPerMinute : Math.max(maxPerMinute * 2, 30);
  const now = Date.now();
  let bucket = bffIpBuckets.get(bucketKey);
  if (!bucket || bucket.until <= now) {
    if (bffIpBuckets.size >= MAX_BFF_IP_BUCKETS) {
      for (const [k, v] of bffIpBuckets) {
        if (v.until <= now) bffIpBuckets.delete(k);
      }
    }
    if (bffIpBuckets.size >= MAX_BFF_IP_BUCKETS && !bffIpBuckets.has(bucketKey)) {
      return false;
    }
    bucket = { until: now + 60_000, count: 0 };
    bffIpBuckets.set(bucketKey, bucket);
  }
  return ++bucket.count <= limit;
}

/** Test-only helper to clear in-memory buckets deterministically. */
export function __resetBffIpBucketsForTests(): void {
  bffIpBuckets.clear();
}

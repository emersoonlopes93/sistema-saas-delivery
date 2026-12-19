import type { NextFunction, Request, Response } from 'express';
import { rateLimitedTotal } from '../observability/metrics.js';

/**
 * In-memory fixed-window rate limiter with bounded memory.
 *
 * IMPORTANT (multi-replica): counters live in each process. With N replicas the effective
 * limit is up to N× the configured value. This is acceptable as an abuse brake, not as a
 * precise quota. If the API is scaled horizontally, enforce the same policies at the edge
 * (Traefik rateLimit middleware / Cloudflare) or move the store to a shared backend by
 * implementing `RateLimitStore`. See docs/OBSERVABILIDADE_E_SLOS.md and docs/SEGURANCA_E_PRIVACIDADE.md.
 */
export interface RateLimitPolicy {
  name: string;
  /** Returns true when this policy governs the request. First matching policy wins. */
  match: (method: string, path: string) => boolean;
  limit: number;
  windowMs: number;
}

export interface RateLimitStore {
  hit(key: string, windowMs: number, now: number): { count: number; resetAt: number };
}

export class MemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();
  constructor(private readonly maxKeys = 50_000) {}

  hit(key: string, windowMs: number, now: number) {
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      if (this.buckets.size >= this.maxKeys) this.sweep(now);
      if (this.buckets.size >= this.maxKeys) {
        // Memory guard: when saturated by unique keys, fail closed for new keys only.
        return { count: Number.MAX_SAFE_INTEGER, resetAt: now + windowMs };
      }
      bucket = { count: 0, resetAt: now + windowMs };
      this.buckets.set(key, bucket);
    }
    bucket.count += 1;
    return bucket;
  }

  size(): number {
    return this.buckets.size;
  }

  private sweep(now: number): void {
    for (const [key, bucket] of this.buckets) if (bucket.resetAt <= now) this.buckets.delete(key);
  }
}

const startsWith = (prefix: string) => (_m: string, p: string) => p === prefix || p.startsWith(`${prefix}/`);

/**
 * Policy table. Limits are per client IP (after trusted-proxy resolution) per window and are
 * deliberately generous for authenticated traffic: one restaurant shares a single NAT address
 * across several devices polling the order manager during peak hours.
 */
export function defaultRatePolicies(env: NodeJS.ProcessEnv = process.env): RateLimitPolicy[] {
  const n = (value: string | undefined, fallback: number) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
  };
  const minute = 60_000;
  return [
    { name: 'native-revocation', match: (m,p)=>m==='POST'&&p==='/api/notifications/native/devices/revoke-capability', limit:30, windowMs:minute },
    // Provider callbacks: signature + idempotency are enforced in the services; this only bounds abuse.
    { name: 'webhook', match: (_m, p) => p.startsWith('/api/public/saas-billing/webhooks') || p.startsWith('/api/public/payments/webhooks') || p.startsWith('/api/public/integrations'), limit: n(env.RATE_LIMIT_WEBHOOK_PER_MIN, 600), windowMs: minute },
    { name: 'onboarding', match: startsWith('/api/onboarding'), limit: n(env.RATE_LIMIT_ONBOARDING_PER_MIN, 20), windowMs: minute },
    { name: 'public-order-write', match: (m, p) => m === 'POST' && p.startsWith('/api/public/orders'), limit: n(env.RATE_LIMIT_PUBLIC_ORDER_PER_MIN, 30), windowMs: minute },
    { name: 'payment-write', match: (m, p) => m === 'POST' && (p.startsWith('/api/billing/checkout') || p.startsWith('/api/payments/online') || p.startsWith('/api/public/payments')), limit: n(env.RATE_LIMIT_PAYMENT_WRITE_PER_MIN, 60), windowMs: minute },
    { name: 'csp-report', match: (m, p) => m === 'POST' && p.startsWith('/api/public/security'), limit: n(env.RATE_LIMIT_CSP_REPORT_PER_MIN, 60), windowMs: minute },
    { name: 'public-read', match: startsWith('/api/public'), limit: n(env.RATE_LIMIT_PUBLIC_PER_MIN, 300), windowMs: minute },
    { name: 'export-report', match: (m, p) => m === 'GET' && /\/(export|exports|report|reports|csv|dre)(\/|$)/.test(p), limit: n(env.RATE_LIMIT_EXPORT_PER_MIN, 30), windowMs: minute },
    { name: 'upload', match: (m, p) => m !== 'GET' && /\/(upload|image|import)(\/|$)/.test(p), limit: n(env.RATE_LIMIT_UPLOAD_PER_MIN, 30), windowMs: minute },
    { name: 'platform-admin', match: startsWith('/api/platform'), limit: n(env.RATE_LIMIT_PLATFORM_PER_MIN, 240), windowMs: minute },
    { name: 'print-agent', match: startsWith('/api/print-agent'), limit: n(env.RATE_LIMIT_PRINT_AGENT_PER_MIN, 600), windowMs: minute },
    { name: 'authenticated', match: (_m, p) => p.startsWith('/api/') && !p.startsWith('/api/health'), limit: n(env.RATE_LIMIT_AUTHENTICATED_PER_MIN, 1200), windowMs: minute },
  ];
}

export interface RateLimitMiddlewareOptions {
  policies: RateLimitPolicy[];
  store?: RateLimitStore;
  now?: () => number;
  enabled?: boolean;
}

export function createRateLimitMiddleware(options: RateLimitMiddlewareOptions) {
  const store = options.store ?? new MemoryRateLimitStore();
  const now = options.now ?? Date.now;
  return function rateLimit(req: Request, res: Response, next: NextFunction): void {
    if (options.enabled === false || req.method === 'OPTIONS') return next();
    const rawPath = (req.originalUrl || req.url || '').split('?')[0] ?? '';
    const path = rawPath.toLowerCase().replace(/\/+/g, '/');
    const policy = options.policies.find((candidate) => candidate.match(req.method, path));
    if (!policy) return next();
    const ip = String(req.ip || req.socket?.remoteAddress || 'unknown');
    const current = now();
    const bucket = store.hit(`${policy.name}:${ip}`, policy.windowMs, current);
    const remaining = Math.max(0, policy.limit - bucket.count);
    const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - current) / 1000));
    res.setHeader('RateLimit-Limit', String(policy.limit));
    res.setHeader('RateLimit-Remaining', String(remaining));
    res.setHeader('RateLimit-Reset', String(retryAfter));
    if (bucket.count > policy.limit) {
      rateLimitedTotal.inc({ policy: policy.name });
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({ statusCode: 429, error: 'Too Many Requests', message: 'Muitas requisições. Tente novamente em instantes.' });
      return;
    }
    next();
  };
}

/** Parses TRUST_PROXY_HOPS. Production default is 1 hop (Traefik/Dokploy); elsewhere none. */
export function resolveTrustProxy(env: NodeJS.ProcessEnv = process.env): number | false {
  const raw = env.TRUST_PROXY_HOPS;
  if (raw !== undefined && raw !== '') {
    const hops = Number(raw);
    if (!Number.isInteger(hops) || hops < 0 || hops > 5) throw new Error('TRUST_PROXY_HOPS must be an integer between 0 and 5.');
    return hops === 0 ? false : hops;
  }
  return env.NODE_ENV === 'production' || env.APP_ENV === 'production' ? 1 : false;
}

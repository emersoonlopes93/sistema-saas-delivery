import type { CorsOptions } from '@nestjs/common/interfaces/external/cors-options.interface';

const localOrigins = new Set([
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:3003',
  'http://127.0.0.1:3003',
]);

function configuredOrigins(value: string | undefined): Set<string> {
  const origins = new Set<string>();
  for (const candidate of (value ?? '').split(',').map((origin) => origin.trim()).filter(Boolean)) {
    let origin: URL;
    try {
      origin = new URL(candidate);
    } catch {
      throw new Error('CORS_ORIGINS must contain comma-separated absolute origins.');
    }
    if (
      !['http:', 'https:'].includes(origin.protocol) ||
      origin.username ||
      origin.password ||
      origin.hostname.includes('*') ||
      origin.pathname !== '/' ||
      origin.search ||
      origin.hash
    ) {
      throw new Error('CORS_ORIGINS must contain origins only, without wildcards, credentials, paths, queries, or fragments.');
    }
    origins.add(origin.origin);
  }
  return origins;
}

/**
 * Credentialed browser requests must never reflect arbitrary origins. Production
 * requires an explicit allowlist; development is intentionally limited to the
 * local merchant application used by this monorepo.
 */
export function createCorsOptions(env: NodeJS.ProcessEnv = process.env): CorsOptions {
  const configured = configuredOrigins(env.CORS_ORIGINS);
  const production = env.NODE_ENV === 'production' || env.APP_ENV === 'production';
  if (production && configured.size === 0) {
    throw new Error('CORS_ORIGINS is required when NODE_ENV or APP_ENV is production.');
  }
  const allowed = configured.size > 0 ? configured : localOrigins;

  return {
    origin(origin, callback) {
      if (!origin || allowed.has(origin)) {
        callback(null, true);
        return;
      }
      // `false` deliberately omits Access-Control-Allow-Origin. Browsers then
      // reject the credentialed response without turning an expected policy
      // denial into an application-level 500 error.
      callback(null, false);
    },
    credentials: true,
    exposedHeaders: ['x-request-id', 'x-correlation-id', 'retry-after', 'ratelimit-limit', 'ratelimit-remaining', 'ratelimit-reset', 'server-timing'],
    maxAge: 600,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'x-tenant-id',
      'x-store-id',
      'x-pedehub-client',
      'Idempotency-Key',
      'x-idempotency-key',
      'x-correlation-id',
      'x-expected-updated-at',
    ],
  };
}

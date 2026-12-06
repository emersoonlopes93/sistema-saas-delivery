import type { INestApplication } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createCorsOptions } from './cors-options.js';
import { assertEnvironmentSafety } from './security/environment-guard.js';
import { createMaintenanceMiddleware } from './security/maintenance.js';
import { createSecurityHeadersMiddleware } from './security/security-headers.js';
import { createRateLimitMiddleware, defaultRatePolicies, resolveTrustProxy } from './security/rate-limit.js';
import { SafeExceptionFilter, parserErrorHandler } from './security/safe-exception.filter.js';
import { createPayloadComplexityMiddleware } from './security/payload-complexity.js';
import { requestContextMiddleware } from './observability/request-context.js';
import { httpObservabilityMiddleware } from './observability/http-observability.js';
import { StructuredLogger, shouldUseJsonLogs } from './observability/structured-logger.js';

export function resolveBodyLimit(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.BODY_LIMIT_JSON?.trim();
  return raw && /^\d+(b|kb|mb)$/i.test(raw) ? raw : '256kb';
}

/**
 * Single place that wires HTTP hardening, observability and environment protection.
 * Order matters: context -> observability -> headers -> rate limit -> (Nest body parsing) -> routes.
 */
export async function configureApp(app: INestApplication, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const logger = new Logger('Bootstrap');
  for (const finding of assertEnvironmentSafety(env)) logger.warn(`[${finding.code}] ${finding.message}`);

  const express = app as unknown as NestExpressApplication;
  const production = env.NODE_ENV === 'production' || env.APP_ENV === 'production';

  express.disable('x-powered-by');
  // Behind Traefik/Dokploy the client address is the last trusted X-Forwarded-For hop. A fixed hop count
  // (never `true`) prevents clients from spoofing their address to dodge rate limits.
  express.set('trust proxy', resolveTrustProxy(env));

  express.use(requestContextMiddleware);
  express.use(httpObservabilityMiddleware);
  express.use(createSecurityHeadersMiddleware({ hsts: production }));
  express.use(createRateLimitMiddleware({ policies: defaultRatePolicies(env), enabled: env.RATE_LIMIT_ENABLED !== 'false' }));

  // Webhooks verify signatures against the raw body: Nest keeps `rawBody` when parsers are registered this way.
  express.useBodyParser('json', {
    limit: resolveBodyLimit(env),
    // CSP reports arrive as application/csp-report or application/reports+json.
    type: ['application/json', 'application/*+json', 'application/csp-report', 'application/reports+json'],
  });
  express.useBodyParser('urlencoded', { limit: '100kb', extended: true });
  // Bound collection length, object keys, nesting depth and total nodes before Zod/controllers run.
  express.use(createPayloadComplexityMiddleware());

  app.enableShutdownHooks();
  app.setGlobalPrefix('api');
  app.enableCors(createCorsOptions(env));
  // Keep maintenance errors readable by authorized browser origins; CORS must
  // run before the early 503 response, while the gate still precedes controllers.
  express.use(createMaintenanceMiddleware(env));
  app.useGlobalFilters(new SafeExceptionFilter());

  await app.init();
  // After init so JSON-parse / payload-too-large errors raised by body parsers are sanitized too.
  express.use(parserErrorHandler);
}

export function selectLogger(env: NodeJS.ProcessEnv = process.env) {
  // Always use StructuredLogger so centralized redaction applies in both JSON and text modes.
  return new StructuredLogger(env);
}

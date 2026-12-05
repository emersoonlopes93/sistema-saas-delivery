import type { NextFunction, Request, Response } from 'express';
import { Logger } from '@nestjs/common';
import { httpRequestDuration, httpRequestsTotal, normalizeRoute, webhooksReceivedTotal } from './metrics.js';
import { getRequestContext } from './request-context.js';

const SKIP_LOG_PATHS = new Set(['/api/health', '/api/health/live', '/api/health/ready']);
const logger = new Logger('HttpAccess');

export function routeGroup(path: string): string {
  const p = normalizeRoute(path);
  if (p.startsWith('/api/public/payments/webhooks') || p.startsWith('/api/public/integrations')) return 'webhook';
  if (p.startsWith('/api/public/')) return 'public';
  if (p.startsWith('/api/platform')) return 'platform';
  if (p.startsWith('/api/print-agent')) return 'print-agent';
  if (p.startsWith('/api/health')) return 'health';
  return 'authenticated';
}

/**
 * Access log + RED metrics. Logs normalized path only (no query string, ids collapsed),
 * never headers, cookies or bodies. Tenant/store ids are intentionally not logged here.
 */
export function httpObservabilityMiddleware(req: Request, res: Response, next: NextFunction): void {
  const started = process.hrtime.bigint();
  const context = getRequestContext();
  const writeHead = res.writeHead;
  res.writeHead = function (this: Response, ...args: unknown[]) {
    const timings = context?.timings ?? {};
    const total = Number(process.hrtime.bigint() - started) / 1e6;
    this.setHeader('Server-Timing', [...Object.entries(timings).map(([name, ms]) => `${name};dur=${ms.toFixed(1)}`), `app;dur=${total.toFixed(1)}`].join(', '));
    return Reflect.apply(writeHead, this, args) as Response;
  };
  res.on('finish', () => {
    const seconds = Number(process.hrtime.bigint() - started) / 1e9;
    const rawPath = (req.originalUrl || req.url || '').split('?')[0] ?? '';
    const group = routeGroup(rawPath);
    const statusClass = `${Math.floor(res.statusCode / 100)}xx`;
    httpRequestsTotal.inc({ method: req.method, group, status: statusClass });
    httpRequestDuration.observe({ group }, seconds);
    if (group === 'webhook') webhooksReceivedTotal.inc({ group: normalizeRoute(rawPath).split('/').slice(3, 5).join('/') });
    if (SKIP_LOG_PATHS.has(rawPath) && res.statusCode < 400) return;
    const line = {
      category: 'http',
      method: req.method,
      path: normalizeRoute(rawPath),
      status: res.statusCode,
      durationMs: Math.round(seconds * 1000),
      timings: context?.timings,
      result: res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'rejected' : 'ok',
    };
    if (res.statusCode >= 500) logger.error('http_request', line);
    else logger.log('http_request', line);
  });
  next();
}

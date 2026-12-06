import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export interface RequestContext {
  requestId: string;
  correlationId: string;
  timings?: Record<string, number>;
}

const storage = new AsyncLocalStorage<RequestContext>();
const SAFE_ID = /^[A-Za-z0-9._:-]{8,128}$/;

export function getRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

function pickId(raw: unknown): string | undefined {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && SAFE_ID.test(value) ? value : undefined;
}

/**
 * Preserves a well-formed inbound x-correlation-id (already used by the frontends
 * and 99Food client), generates the server-side request id and exposes both.
 * Untrusted ids are length/charset restricted to prevent log injection.
 */
export function requestContextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const requestId = randomUUID();
  const correlationId = pickId(req.headers['x-correlation-id']) ?? pickId(req.headers['x-request-id']) ?? requestId;
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('X-Correlation-Id', correlationId);
  storage.run({ requestId, correlationId }, next);
}

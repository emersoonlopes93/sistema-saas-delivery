import type { NextFunction, Request, Response } from 'express';

export interface SecurityHeadersOptions {
  hsts: boolean;
}

/**
 * Security headers for a JSON API (no HTML is ever served here).
 * - CSP `default-src 'none'` is safe because the API returns no documents.
 * - Cache-Control defaults to no-store so authenticated payloads are never cached by
 *   intermediaries; controllers that set their own Cache-Control keep it.
 */
export function createSecurityHeadersMiddleware(options: SecurityHeadersOptions) {
  return function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
    res.removeHeader('X-Powered-By');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    if (options.hsts) res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    const originalWriteHead = res.writeHead.bind(res);
    res.writeHead = ((...args: Parameters<typeof res.writeHead>) => {
      if (!res.getHeader('Cache-Control')) res.setHeader('Cache-Control', 'no-store');
      return originalWriteHead(...args);
    }) as typeof res.writeHead;
    next();
  };
}

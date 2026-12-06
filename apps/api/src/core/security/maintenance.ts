import type { NextFunction, Request, Response } from 'express';

export const maintenanceWorkerFlags = [
  'ONLINE_PIX_CHECKOUT_ENABLED', 'INTEGRATIONS_WORKER_ENABLED', 'NINE9FOOD_POLLING_ENABLED',
  'NINE9FOOD_FINANCIAL_API_ENABLED', 'NINE9FOOD_FINANCIAL_AUTO_SYNC_ENABLED',
  'NINE9FOOD_FINANCIAL_WORKER_ENABLED', 'MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED',
  'MERCADO_PAGO_SPLIT_HOMOLOGATION_ENABLED', 'FINANCE_LEDGER_POSTING_ENABLED',
  'WEB_PUSH_ENABLED', 'WEB_PUSH_WORKER_ENABLED',
] as const;

export function assertMaintenanceConfiguration(env: NodeJS.ProcessEnv): void {
  if ([env.MAINTENANCE_MODE, env.EXTERNAL_OPERATIONS_BLOCKED].some(value => value !== undefined && !['true', 'false'].includes(value))) {
    throw new Error('Maintenance and external operation flags must be true or false');
  }
  if (env.MAINTENANCE_MODE !== 'true' && env.EXTERNAL_OPERATIONS_BLOCKED !== 'true') return;
  if (env.NODE_ENV !== 'production' || env.APP_ENV !== 'dev' || env.ONLINE_PIX_ENVIRONMENT !== 'sandbox' ||
      env.EXTERNAL_OPERATIONS_BLOCKED !== 'true' ||
      maintenanceWorkerFlags.some(name => env[name] !== 'false')) {
    throw new Error('MAINTENANCE_CONFIGURATION_UNSAFE: DEV sandbox and explicitly disabled workers required');
  }
}

/** Fail closed: even GET endpoints may perform OAuth or remote synchronization. */
export function createMaintenanceMiddleware(env: NodeJS.ProcessEnv) {
  assertMaintenanceConfiguration(env);
  const active = env.MAINTENANCE_MODE === 'true';
  const externalBlocked = env.EXTERNAL_OPERATIONS_BLOCKED === 'true';
  const health = new Set(['/api/health', '/api/health/live', '/api/health/ready']);
  // Exact audited local query only; existing Auth/Tenant/Store/RBAC guards still run.
  health.add('/api/orders');
  return (req: Request, res: Response, next: NextFunction): void => {
    const externalRoute = /^\/api\/(?:integrations|payments|public\/(?:integrations|payments)|platform\/integrations|finance\/marketplaces\/99food)(?:\/|$)/i.test(req.path)
      || /^\/api\/public\/orders\/[^/]+\/pix-charge(?:\/|$)/i.test(req.path);
    if ((!active && !(externalBlocked && externalRoute)) || (req.method === 'GET' && health.has(req.path))) { next(); return; }
    res.setHeader('Retry-After', '60');
    res.setHeader('Cache-Control', 'no-store');
    res.status(503).json({ code: active ? 'MAINTENANCE_MODE' : 'EXTERNAL_OPERATIONS_BLOCKED', message: active ? 'Sistema em manutenção. Tente novamente em alguns minutos.' : 'Operações externas temporariamente indisponíveis.' });
  };
}

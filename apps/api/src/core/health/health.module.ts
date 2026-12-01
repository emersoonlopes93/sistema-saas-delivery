import { Controller, Get, Header, HttpCode, Injectable, Module, NotFoundException, Req, Res, UnauthorizedException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { timingSafeEqual, createHash } from 'node:crypto';
import { SupabaseService } from '../supabase/supabase.service.js';
import { SupabaseModule } from '../supabase/supabase.module.js';
import { missingRequiredConfig, resolveAppEnv } from '../security/environment-guard.js';
import { readinessFailuresTotal, renderMetrics } from '../observability/metrics.js';
import { resolveServiceMeta } from '../observability/structured-logger.js';

export interface ReadinessResult {
  status: 'ready' | 'not_ready';
  checks: { config: 'ok' | 'fail'; database: 'ok' | 'fail' | 'skipped'; shuttingDown: boolean };
}

/** Constant-time bearer comparison; hashes first so lengths never leak. */
export function tokenMatches(provided: string | undefined, expected: string | undefined): boolean {
  if (!expected || !provided) return false;
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

function bearer(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) return header.slice(7);
  const alt = req.headers['x-observability-token'];
  return typeof alt === 'string' ? alt : undefined;
}

@Injectable()
export class HealthService {
  private shuttingDown = false;
  private cache: { at: number; value: boolean } | null = null;
  private readonly startedAt = Date.now();

  constructor(private readonly supabase: SupabaseService) {}

  onApplicationShutdown(): void {
    this.shuttingDown = true;
  }

  beforeApplicationShutdown(): void {
    // Readiness flips first so the proxy drains traffic before connections close.
    this.shuttingDown = true;
  }

  private async pingDatabase(): Promise<boolean> {
    const now = Date.now();
    if (this.cache && now - this.cache.at < 5000) return this.cache.value;
    let ok = false;
    try {
      const admin = this.supabase.getAdminClient();
      const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 3000).unref());
      const query = admin.from('tenants').select('id').limit(1).then((r) => !r.error);
      ok = await Promise.race([query, timeout]);
    } catch {
      ok = false;
    }
    this.cache = { at: now, value: ok };
    return ok;
  }

  /** Readiness covers only hard dependencies. Optional providers (Mercado Pago, 99Food) are never checked here. */
  async readiness(env: NodeJS.ProcessEnv = process.env): Promise<ReadinessResult> {
    const config = missingRequiredConfig(env).length === 0 ? 'ok' : 'fail';
    const database = config === 'ok' ? ((await this.pingDatabase()) ? 'ok' : 'fail') : 'skipped';
    if (config === 'fail') readinessFailuresTotal.inc({ check: 'config' });
    if (database === 'fail') readinessFailuresTotal.inc({ check: 'database' });
    const ready = config === 'ok' && database === 'ok' && !this.shuttingDown;
    return { status: ready ? 'ready' : 'not_ready', checks: { config, database, shuttingDown: this.shuttingDown } };
  }

  diagnostics(env: NodeJS.ProcessEnv = process.env) {
    const mem = process.memoryUsage();
    const flag = (name: string) => env[name] === 'true';
    return {
      ...resolveServiceMeta(env),
      appEnv: resolveAppEnv(env),
      uptimeSeconds: Math.round((Date.now() - this.startedAt) / 1000),
      node: process.version,
      memoryMb: { rss: Math.round(mem.rss / 1048576), heapUsed: Math.round(mem.heapUsed / 1048576) },
      missingConfig: missingRequiredConfig(env),
      // Flag NAMES and booleans only — never values of secrets.
      flags: {
        integrationsWorker: flag('INTEGRATIONS_WORKER_ENABLED'),
        onlinePixCheckout: flag('ONLINE_PIX_CHECKOUT_ENABLED'),
        financeLedgerPosting: flag('FINANCE_LEDGER_POSTING_ENABLED'),
        platformMfaRequired: env.PLATFORM_MFA_REQUIRED !== 'false',
        webPush: flag('WEB_PUSH_ENABLED'),
        webPushWorker: flag('WEB_PUSH_WORKER_ENABLED'),
      },
      shuttingDown: this.shuttingDown,
    };
  }
}

@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  /** Liveness (kept at the historical path used by Docker/Dokploy): the process answers. */
  @Get()
  @Header('Cache-Control', 'no-store')
  check() {
    return { status: 'ok' };
  }

  @Get('live')
  @Header('Cache-Control', 'no-store')
  live() {
    return { status: 'ok' };
  }

  /** Readiness: 200 only when config + database are usable and the process is not draining. */
  @Get('ready')
  @Header('Cache-Control', 'no-store')
  async ready(@Res({ passthrough: true }) res: Response) {
    const result = await this.health.readiness();
    if (result.status !== 'ready') res.status(503);
    return result;
  }

  /** Internal diagnostics. Disabled (404) unless OBSERVABILITY_TOKEN is configured. */
  @Get('diagnostics')
  @Header('Cache-Control', 'no-store')
  diagnostics(@Req() req: Request) {
    const expected = process.env.OBSERVABILITY_TOKEN;
    if (!expected) throw new NotFoundException();
    if (!tokenMatches(bearer(req), expected)) throw new UnauthorizedException();
    return this.health.diagnostics();
  }
}

@Controller('metrics')
export class MetricsController {
  /** Prometheus text. Disabled (404) unless OBSERVABILITY_TOKEN is configured; never public. */
  @Get()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  metrics(@Req() req: Request) {
    const expected = process.env.OBSERVABILITY_TOKEN;
    if (!expected) throw new NotFoundException();
    if (!tokenMatches(bearer(req), expected)) throw new UnauthorizedException();
    return renderMetrics();
  }
}

@Module({
  imports: [SupabaseModule],
  controllers: [HealthController, MetricsController],
  providers: [HealthService],
})
export class HealthModule {}

import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

const DEFAULT_ALERT_SCAN_INTERVAL_MS = 30_000;
const STORE_BATCH_SIZE = 100;

@Injectable()
export class OperationalAlertsWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OperationalAlertsWorker.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private shuttingDown = false;
  private activeRun: Promise<{ evaluatedStores: number }> | null = null;

  constructor(private readonly supabase: SupabaseService) {}

  onModuleInit(): void {
    if (
      process.env.NODE_ENV === 'test' ||
      process.env.MAINTENANCE_MODE === 'true' ||
      process.env.OPERATIONAL_ALERTS_WORKER_ENABLED === 'false'
    ) {
      return;
    }

    const parsedInterval = Number(process.env.OPERATIONAL_ALERTS_SCAN_INTERVAL_MS);
    const intervalMs =
      Number.isFinite(parsedInterval) && parsedInterval >= 10_000
        ? Math.trunc(parsedInterval)
        : DEFAULT_ALERT_SCAN_INTERVAL_MS;

    this.timer = setInterval(() => {
      void this.runCycle().catch((err) => {
        this.logger.warn(
          `Ciclo de alertas operacionais falhou: ${err instanceof Error ? err.message : 'erro_desconhecido'}`,
        );
      });
    }, intervalMs);
    this.timer.unref?.();
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.activeRun) {
      try {
        await this.activeRun;
      } catch {
        // Ignora erro ao drenar ciclo final no desligamento
      }
    }
  }

  async runCycle(): Promise<{ evaluatedStores: number }> {
    if (this.shuttingDown || this.running) {
      return { evaluatedStores: 0 };
    }

    this.running = true;
    const task = this.evaluateActiveStores();
    this.activeRun = task;

    try {
      return await task;
    } finally {
      this.running = false;
      this.activeRun = null;
    }
  }

  private async evaluateActiveStores(): Promise<{ evaluatedStores: number }> {
    const db = this.supabase.getAdminClient();
    const { data: stores, error } = await db
      .from('stores')
      .select('id, tenant_id')
      .neq('status', 'archived')
      .limit(STORE_BATCH_SIZE);

    if (error || !Array.isArray(stores) || stores.length === 0) {
      return { evaluatedStores: 0 };
    }

    let evaluatedStores = 0;
    for (const store of stores) {
      if (this.shuttingDown) break;
      if (!store?.id || !store?.tenant_id) continue;

      const { error: rpcError } = await db.rpc('evaluate_store_operational_alerts', {
        p_tenant_id: store.tenant_id,
        p_store_id: store.id,
        p_now: new Date().toISOString(),
        p_limit: 200,
      });

      if (rpcError) {
        this.logger.warn(
          `Falha ao avaliar alertas da loja ${String(store.id)}: ${rpcError.message}`,
        );
      } else {
        evaluatedStores += 1;
      }
    }

    return { evaluatedStores };
  }
}

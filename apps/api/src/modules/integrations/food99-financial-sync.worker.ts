import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { getNine9FoodFinancialRuntimeConfig } from './financial-sync-policy.js';
import { Food99FinancialReconciliationService } from './food99-financial-reconciliation.service.js';

/**
 * Worker dedicado exclusivamente à sincronização financeira da 99Food (MVP-10.5).
 * Executa com mutex, flags, intervalo e fila durável próprios, garantindo que
 * backfills ou atrasos da Financial API nunca bloqueiem pedidos/webhooks/polling operacionais.
 */
@Injectable()
export class Food99FinancialSyncWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(Food99FinancialSyncWorker.name);
  private timer: NodeJS.Timeout | null = null;
  private financialTickRunning = false;
  private activeTickPromise: Promise<void> | null = null;
  private destroyed = false;

  constructor(private readonly financial: Food99FinancialReconciliationService) {}

  onModuleInit(): void {
    const cfg = getNine9FoodFinancialRuntimeConfig();
    if (!cfg.workerEnabled) {
      this.logger.log(
        'Food99FinancialSyncWorker desabilitado por padrão (exige NINE9FOOD_FINANCIAL_API_ENABLED=true e NINE9FOOD_FINANCIAL_WORKER_ENABLED=true).',
      );
      return;
    }

    this.timer = setInterval(() => {
      void this.runFinancialTick();
    }, cfg.workerIntervalMs);
    this.timer.unref?.();

    this.logger.log(
      `Food99FinancialSyncWorker iniciado (intervalo=${cfg.workerIntervalMs}ms, autoSync=${cfg.autoSyncEnabled}, maxRunsPorCiclo=${cfg.maxRunsPerTick}).`,
    );
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.activeTickPromise) {
      await this.activeTickPromise.catch(() => undefined);
    }
  }

  isRunning(): boolean {
    return this.financialTickRunning;
  }

  async runFinancialTick(workerId = 'food99-financial-worker'): Promise<{
    skipped: boolean;
    enqueuedScheduled: number;
    runsProcessed: number;
  }> {
    const cfg = getNine9FoodFinancialRuntimeConfig();
    if (!cfg.featureEnabled || this.destroyed) {
      return { skipped: true, enqueuedScheduled: 0, runsProcessed: 0 };
    }

    if (this.financialTickRunning) {
      return { skipped: true, enqueuedScheduled: 0, runsProcessed: 0 };
    }

    this.financialTickRunning = true;
    let enqueuedScheduled = 0;
    let runsProcessed = 0;

    const runPromise = (async () => {
      try {
        if (cfg.autoSyncEnabled) {
          enqueuedScheduled = await this.financial.enqueueScheduledReconciliationAutoSync();
        }

        for (let i = 0; i < cfg.maxRunsPerTick; i++) {
          if (this.destroyed) break;
          const res = await this.financial.processNextSyncRun(workerId);
          if (!res.claimed) break;
          runsProcessed += 1;
        }
      } catch (err) {
        this.logger.warn(
          `Falha isolada no Food99FinancialSyncWorker: ${err instanceof Error ? err.message : 'erro_desconhecido'}`,
        );
      } finally {
        this.financialTickRunning = false;
        this.activeTickPromise = null;
      }
    })();

    this.activeTickPromise = runPromise;
    await runPromise;
    return { skipped: false, enqueuedScheduled, runsProcessed };
  }
}

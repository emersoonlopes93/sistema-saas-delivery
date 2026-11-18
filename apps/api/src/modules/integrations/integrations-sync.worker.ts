import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { IntegrationsService } from './integrations.service.js';

@Injectable()
export class IntegrationsSyncWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(IntegrationsSyncWorker.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly integrations: IntegrationsService) {}

  onModuleInit(): void {
    if (
      process.env.NODE_ENV === 'test' ||
      process.env.INTEGRATIONS_WORKER_ENABLED === 'false'
    ) {
      return;
    }

    const configuredMs = Number(process.env.INTEGRATIONS_SYNC_INTERVAL_MS ?? 30_000);
    const intervalMs =
      Number.isFinite(configuredMs) && configuredMs >= 5000 ? configuredMs : 30_000;

    this.timer = setInterval(() => {
      void this.integrations.runBackgroundTick().catch((err) => {
        this.logger.warn(
          `Ciclo em background de integrações falhou: ${
            err instanceof Error ? err.message : 'erro_desconhecido'
          }`,
        );
      });
    }, intervalMs);

    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}


import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { PixPaymentsService } from './modules/payments/pix-payments.service.js';

async function run(): Promise<void> {
  const rawLimit = Number(process.env.PIX_WEBHOOK_RECOVERY_LIMIT ?? 25);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100) : 25;
  // Application context creates no HTTP listener; supervisors invoke this once.
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn', 'log'] });
  try {
    const result = await app.get(PixPaymentsService).runMercadoPagoWebhookRecovery(limit);
    process.stdout.write(JSON.stringify({ worker: 'pix-webhook-recovery', ...result }) + '\n');
  } finally {
    await app.close();
  }
}

run().catch((error) => {
  process.stderr.write(`pix-webhook-recovery failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});

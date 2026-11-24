import { Module } from '@nestjs/common';
import { EntitlementsModule } from '../entitlements/entitlements.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PrintingModule } from '../printing/printing.module.js';
import { IntegrationsController } from './integrations.controller.js';
import { IntegrationsSyncWorker } from './integrations-sync.worker.js';
import { IntegrationsWebhookController } from './integrations-webhook.controller.js';
import { IntegrationsService } from './integrations.service.js';
import { Nine9FoodAdapter } from './nine9food.adapter.js';
import { Food99FinancialTokenService } from './food99-financial-token.service.js';
import { Food99FinancialClientService } from './food99-financial-client.service.js';
import { Food99FinancialReconciliationService } from './food99-financial-reconciliation.service.js';
import { Food99FinancialSyncWorker } from './food99-financial-sync.worker.js';
import { Food99FinancialController } from './food99-financial.controller.js';

@Module({
  imports: [EntitlementsModule, NotificationsModule, PrintingModule],
  controllers: [IntegrationsController, IntegrationsWebhookController, Food99FinancialController],
  providers: [
    Nine9FoodAdapter,
    IntegrationsService,
    IntegrationsSyncWorker,
    Food99FinancialTokenService,
    Food99FinancialClientService,
    Food99FinancialReconciliationService,
    Food99FinancialSyncWorker,
  ],
  exports: [
    IntegrationsService,
    Nine9FoodAdapter,
    Food99FinancialReconciliationService,
    Food99FinancialSyncWorker,
  ],
})
export class IntegrationsModule {}


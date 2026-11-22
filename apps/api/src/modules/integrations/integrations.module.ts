import { Module } from '@nestjs/common';
import { EntitlementsModule } from '../entitlements/entitlements.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PrintingModule } from '../printing/printing.module.js';
import { IntegrationsController } from './integrations.controller.js';
import { IntegrationsSyncWorker } from './integrations-sync.worker.js';
import { IntegrationsWebhookController } from './integrations-webhook.controller.js';
import { IntegrationsService } from './integrations.service.js';
import { Nine9FoodAdapter } from './nine9food.adapter.js';

@Module({
  imports: [EntitlementsModule, NotificationsModule, PrintingModule],
  controllers: [IntegrationsController, IntegrationsWebhookController],
  providers: [Nine9FoodAdapter, IntegrationsService, IntegrationsSyncWorker],
  exports: [IntegrationsService, Nine9FoodAdapter],
})
export class IntegrationsModule {}


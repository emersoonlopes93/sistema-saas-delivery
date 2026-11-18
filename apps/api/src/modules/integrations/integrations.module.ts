import { Module } from '@nestjs/common';
import { EntitlementsModule } from '../entitlements/entitlements.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { IntegrationsController } from './integrations.controller.js';
import { IntegrationsSyncWorker } from './integrations-sync.worker.js';
import { IntegrationsWebhookController } from './integrations-webhook.controller.js';
import { IntegrationsService } from './integrations.service.js';
import { Nine9FoodAdapter } from './nine9food.adapter.js';
import { IFoodConnectionsController } from './ifood-connections.controller.js';
import { IFoodConnectionsService } from './ifood-connections.service.js';

@Module({
  imports: [EntitlementsModule, NotificationsModule],
  controllers: [IntegrationsController, IntegrationsWebhookController, IFoodConnectionsController],
  providers: [Nine9FoodAdapter, IntegrationsService, IntegrationsSyncWorker, IFoodConnectionsService],
  exports: [IntegrationsService, Nine9FoodAdapter],
})
export class IntegrationsModule {}


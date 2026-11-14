import { Module } from '@nestjs/common';
import { EntitlementsModule } from '../entitlements/entitlements.module.js';
import { IntegrationsController } from './integrations.controller.js';
import { IntegrationsWebhookController } from './integrations-webhook.controller.js';
import { IntegrationsService } from './integrations.service.js';
import { Nine9FoodAdapter } from './nine9food.adapter.js';

@Module({
  imports: [EntitlementsModule],
  controllers: [IntegrationsController, IntegrationsWebhookController],
  providers: [Nine9FoodAdapter, IntegrationsService],
  exports: [IntegrationsService, Nine9FoodAdapter],
})
export class IntegrationsModule {}


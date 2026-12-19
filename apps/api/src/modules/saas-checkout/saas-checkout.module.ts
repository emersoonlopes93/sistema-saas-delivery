import { Module } from '@nestjs/common';
import { SaasCheckoutService } from './saas-checkout.service.js';
import { PlatformCheckoutController, TenantCheckoutController, SaasCheckoutWebhookController } from './saas-checkout.controller.js';
@Module({providers:[SaasCheckoutService],controllers:[PlatformCheckoutController,TenantCheckoutController,SaasCheckoutWebhookController]})
export class SaasCheckoutModule {}

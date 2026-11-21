import { Module } from '@nestjs/common';
import { MarketingModule } from '../marketing/marketing.module.js';
import { PaymentProviderRegistry } from './payment-provider.registry.js';
import { PaymentWebhooksController } from './payment-webhooks.controller.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';
import { PixPaymentsController } from './pix-payments.controller.js';
import { PixPaymentsService } from './pix-payments.service.js';
import { PixReconciliationService } from './pix-reconciliation.service.js';

@Module({
  imports: [MarketingModule],
  controllers: [PaymentsController, PixPaymentsController, PaymentWebhooksController],
  providers: [PaymentsService, PaymentProviderRegistry, PixPaymentsService, PixReconciliationService],
  exports: [PaymentsService, PaymentProviderRegistry, PixPaymentsService, PixReconciliationService],
})
export class PaymentsModule {}


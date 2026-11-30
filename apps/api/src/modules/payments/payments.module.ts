import { Module } from '@nestjs/common';
import { FinanceModule } from '../finance/finance.module.js';
import { MarketingModule } from '../marketing/marketing.module.js';
import { MercadoPagoFinanceBridgeService } from './mercado-pago-finance-bridge.service.js';
import { PaymentProviderRegistry } from './payment-provider.registry.js';
import { PaymentWebhooksController } from './payment-webhooks.controller.js';
import { PaymentsController } from './payments.controller.js';
import { PaymentsService } from './payments.service.js';
import { PixOAuthCallbackController, PixPaymentsController } from './pix-payments.controller.js';
import { PixPaymentsService } from './pix-payments.service.js';
import { PixReconciliationService } from './pix-reconciliation.service.js';
import { ReleaseReportService } from './release-report.service.js';

@Module({
  imports: [MarketingModule, FinanceModule],
  controllers: [PaymentsController, PixPaymentsController, PixOAuthCallbackController, PaymentWebhooksController],
  providers: [
    ReleaseReportService,
    PaymentsService,
    PaymentProviderRegistry,
    MercadoPagoFinanceBridgeService,
    PixPaymentsService,
    PixReconciliationService,
  ],
  exports: [
    PaymentsService,
    PaymentProviderRegistry,
    MercadoPagoFinanceBridgeService,
    PixPaymentsService,
    PixReconciliationService,
  ],
})
export class PaymentsModule {}


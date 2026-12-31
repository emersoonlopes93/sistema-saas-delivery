import { WhatsappOutboxWorker } from '../transactional-whatsapp/outbox.worker.js';
import { PublicWhatsappController, TransactionalWhatsappController, TransactionalWhatsappService } from '../transactional-whatsapp/whatsapp.controller.js';
import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module.js';
import { ConversionModule } from '../conversion/conversion.module.js';
import { EntitlementsModule } from '../entitlements/entitlements.module.js';
import { IntegrationsModule } from '../integrations/integrations.module.js';
import { MarketingModule } from '../marketing/marketing.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { PrintingModule } from '../printing/printing.module.js';
import { createDefaultGeocodingProvider, GEOCODING_PROVIDER } from './geocoding.provider.js';
import { OrdersController, PublicOrderTrackingController, PublicOrdersController } from './orders.controller.js';
import { OrderEditingService } from './order-editing.service.js';
import { OrdersService } from './orders.service.js';
@Module({
  imports: [CatalogModule, ConversionModule, EntitlementsModule, MarketingModule, IntegrationsModule, NotificationsModule, PrintingModule, PaymentsModule],
  controllers: [OrdersController, PublicOrdersController, PublicOrderTrackingController, TransactionalWhatsappController, PublicWhatsappController],
  providers: [
    OrdersService,
    OrderEditingService,
    TransactionalWhatsappService,
    WhatsappOutboxWorker,
    { provide: GEOCODING_PROVIDER, useFactory: () => createDefaultGeocodingProvider() },
  ],
  exports: [OrdersService, OrderEditingService],
})
export class OrdersModule {}

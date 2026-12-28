import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module.js';
import { EntitlementsModule } from '../entitlements/entitlements.module.js';
import { MarketingModule } from '../marketing/marketing.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { CentralAuthWhatsappService } from '../central-auth-whatsapp/central-auth-whatsapp.service.js';
import { ConsumerAuthController } from './consumer-auth.controller.js';
import { ConsumerAuthGuard, ConsumerAuthRateGuard } from './consumer-auth.guard.js';
import { ConsumerAuthService } from './consumer-auth.service.js';
import { ConsumerPortalController } from './consumer-portal.controller.js';
import { ConsumerPortalService } from './consumer-portal.service.js';

@Module({
  imports: [CatalogModule, EntitlementsModule, MarketingModule, OrdersModule],
  controllers: [ConsumerAuthController, ConsumerPortalController],
  providers: [
    CentralAuthWhatsappService,
    ConsumerAuthGuard,
    ConsumerAuthRateGuard,
    ConsumerAuthService,
    ConsumerPortalService,
  ],
  exports: [CentralAuthWhatsappService, ConsumerAuthGuard, ConsumerAuthService, ConsumerPortalService],
})
export class ConsumerPortalModule {}

import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module.js';
import { ConversionModule } from '../conversion/conversion.module.js';
import { DeliveryAreasModule } from '../delivery-areas/delivery-areas.module.js';
import { EntitlementsModule } from '../entitlements/entitlements.module.js';
import { MarketingModule } from '../marketing/marketing.module.js';
import { OrdersModule } from '../orders/orders.module.js';
import { OperatingHoursModule } from '../operating-hours/operating-hours.module.js';
import { StoresModule } from '../stores/stores.module.js';
import { PlatformAssistanceReadController } from './platform-assistance-read.controller.js';
import { PlatformAssistedCatalogEditController } from './platform-assisted-catalog-edit.controller.js';
import { PlatformAssistedCatalogConsentService } from './platform-assisted-catalog-consent.service.js';
import { PlatformCatalogConsentController, TenantCatalogConsentController } from './platform-assisted-catalog-consent.controller.js';
import { PlatformAuthGuard } from '../../core/guards/platform-auth.guard.js';
import { PlatformPermissionsGuard } from '../../core/guards/platform-permissions.guard.js';
import {
  PlatformAdminController,
  PlatformInviteAcceptController,
} from './platform-admin.controller.js';
import { PlatformAuditService } from './platform-audit.service.js';
import {
  PlatformAssistanceGatewayController,
  PlatformAssistanceOwnerController,
} from './platform-assistance.controller.js';
import { PlatformAssistanceService } from './platform-assistance.service.js';
import { PlatformBillingService } from './platform-billing.service.js';
import { PlatformPlansService } from './platform-plans.service.js';
import { PlatformSettingsService } from './platform-settings.service.js';
import { PlatformStaffService } from './platform-staff.service.js';
import { PlatformSubscriptionsService } from './platform-subscriptions.service.js';
import { PlatformSupportService } from './platform-support.service.js';
import { PlatformTenantsService } from './platform-tenants.service.js';
import { PlatformFood99FinancialController } from './platform-food99-financial.controller.js';
import { PlatformFood99FinancialService } from './platform-food99-financial.service.js';

@Module({
  imports: [
    CatalogModule,
    ConversionModule,
    DeliveryAreasModule,
    EntitlementsModule,
    MarketingModule,
    OrdersModule,
    OperatingHoursModule,
    StoresModule,
  ],
  controllers: [
    PlatformAdminController,
    PlatformInviteAcceptController,
    PlatformAssistanceOwnerController,
    PlatformAssistanceGatewayController,
    PlatformAssistanceReadController,
    PlatformAssistedCatalogEditController,
    PlatformCatalogConsentController,
    TenantCatalogConsentController,
    PlatformFood99FinancialController,
  ],
  providers: [
    PlatformAuthGuard,
    PlatformPermissionsGuard,
    PlatformAuditService,
    PlatformAssistanceService,
    PlatformAssistedCatalogConsentService,
    PlatformStaffService,
    PlatformTenantsService,
    PlatformPlansService,
    PlatformSubscriptionsService,
    PlatformBillingService,
    PlatformSupportService,
    PlatformSettingsService,
    PlatformFood99FinancialService,
  ],
  exports: [PlatformAuditService],
})
export class PlatformAdminModule {}

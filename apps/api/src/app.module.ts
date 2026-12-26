import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { SupabaseModule } from './core/supabase/supabase.module.js';
import { OnboardingModule } from './modules/onboarding/onboarding.module.js';
import { TenantsModule } from './modules/tenants/tenants.module.js';
import { StoresModule } from './modules/stores/stores.module.js';
import { EntitlementsModule } from './modules/entitlements/entitlements.module.js';
import { CatalogModule } from './modules/catalog/catalog.module.js';
import { OrdersModule } from './modules/orders/orders.module.js';
import { DeliveryAreasModule } from './modules/delivery-areas/delivery-areas.module.js';
import { TeamModule } from './modules/team/team.module.js';
import { DeliveriesModule } from './modules/deliveries/deliveries.module.js';
import { CustomersModule } from './modules/customers/customers.module.js';
import { PaymentsModule } from './modules/payments/payments.module.js';
import { CashModule } from './modules/cash/cash.module.js';
import { PosModule } from './modules/pos/pos.module.js';
import { KdsModule } from './modules/kds/kds.module.js';
import { InventoryModule } from './modules/inventory/inventory.module.js';
import { FinanceModule } from './modules/finance/finance.module.js';
import { EmployeesModule } from './modules/employees/employees.module.js';
import { MarketingModule } from './modules/marketing/marketing.module.js';
import { IntegrationsModule } from './modules/integrations/integrations.module.js';
import { OperatingHoursModule } from './modules/operating-hours/operating-hours.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { PrintingModule } from './modules/printing/printing.module.js';
import { PlatformAdminModule } from './modules/platform-admin/platform-admin.module.js';
import { SupportModule } from './modules/support/support.module.js';
import { HealthModule } from './core/health/health.module.js';
import { SecurityModule } from './core/security/csp-report.controller.js';
import { ConsumerPortalModule } from './modules/consumer-portal/consumer-portal.module.js';
import { SaasCheckoutModule } from './modules/saas-checkout/saas-checkout.module.js';
import { ConversionModule } from './modules/conversion/conversion.module.js';
import { CommercialModule } from './modules/commercial/commercial.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env.local', '.env'],
    }),
    SupabaseModule,
    HealthModule,
    SecurityModule,
    OnboardingModule,
    TenantsModule,
    StoresModule,
    EntitlementsModule,
    CatalogModule,
    OrdersModule,
    DeliveryAreasModule,
    TeamModule,
    DeliveriesModule,
    CustomersModule,
    PaymentsModule,
    CashModule,
    PosModule,
    KdsModule,
    InventoryModule,
    FinanceModule,
    EmployeesModule,
    MarketingModule,
    IntegrationsModule,
    OperatingHoursModule,
    NotificationsModule,
    PrintingModule,
    PlatformAdminModule,
    SaasCheckoutModule,
    SupportModule,
    ConsumerPortalModule,
    ConversionModule,
    CommercialModule,
  ],
})
export class AppModule {}

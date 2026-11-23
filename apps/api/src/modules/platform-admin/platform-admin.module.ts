import { Module } from '@nestjs/common';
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

@Module({
  controllers: [
    PlatformAdminController,
    PlatformInviteAcceptController,
    PlatformAssistanceOwnerController,
    PlatformAssistanceGatewayController,
  ],
  providers: [
    PlatformAuthGuard,
    PlatformPermissionsGuard,
    PlatformAuditService,
    PlatformAssistanceService,
    PlatformStaffService,
    PlatformTenantsService,
    PlatformPlansService,
    PlatformSubscriptionsService,
    PlatformBillingService,
    PlatformSupportService,
    PlatformSettingsService,
  ],
  exports: [PlatformAuditService],
})
export class PlatformAdminModule {}

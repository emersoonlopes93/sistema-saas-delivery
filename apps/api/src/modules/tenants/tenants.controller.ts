import { Controller, Get, UseGuards } from '@nestjs/common';
import { TenantsService } from './tenants.service.js';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { CurrentTenant } from '../../core/decorators/current-user.decorator.js';
import { Permissions } from '@saas/permissions';

@Controller('tenants')
@UseGuards(AuthGuard, TenantGuard, PermissionsGuard)
export class TenantsController {
  constructor(private readonly tenantsService: TenantsService) {}

  @Get('current')
  @RequirePermissions(Permissions.TENANT_VIEW)
  async getCurrent(@CurrentTenant() tenant: any) {
    return this.tenantsService.getDetails(tenant.id);
  }
}

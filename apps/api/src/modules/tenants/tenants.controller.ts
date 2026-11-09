import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Patch,
  UseGuards,
} from '@nestjs/common';
import { TenantsService } from './tenants.service.js';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { CurrentTenant, CurrentUser } from '../../core/decorators/current-user.decorator.js';
import { updateTenantInputSchema } from '@saas/contracts';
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

  @Patch('current')
  @RequirePermissions(Permissions.TENANT_UPDATE)
  async updateCurrent(
    @CurrentTenant() tenant: any,
    @CurrentUser() user: any,
    @Body() body: unknown
  ) {
    const parseResult = updateTenantInputSchema.safeParse(body);
    if (!parseResult.success) {
      const flattened = parseResult.error.flatten();
      throw new BadRequestException({
        message: 'Dados de empresa inválidos',
        errors: flattened.fieldErrors,
        formErrors: flattened.formErrors,
      });
    }

    return this.tenantsService.updateTenant(tenant.id, user.id, parseResult.data);
  }
}

import { Controller, Get, UseGuards } from '@nestjs/common';
import { EntitlementsService } from './entitlements.service.js';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { CurrentTenant } from '../../core/decorators/current-user.decorator.js';

@Controller('entitlements')
@UseGuards(AuthGuard, TenantGuard)
export class EntitlementsController {
  constructor(private readonly entitlementsService: EntitlementsService) {}

  @Get()
  async getStatus(@CurrentTenant() tenant: any) {
    return this.entitlementsService.getEntitlements(tenant.id);
  }
}

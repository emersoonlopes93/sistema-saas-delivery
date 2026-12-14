import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { ReplenishmentService } from './replenishment.service.js';

@Controller('inventory/replenishment')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('inventory')
export class ReplenishmentController {
  constructor(private readonly replenishment: ReplenishmentService) {}

  @Get()
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  getSuggestions(@Req() req: any) {
    return this.replenishment.getSuggestions(req.tenant.id, req.store.id);
  }
}

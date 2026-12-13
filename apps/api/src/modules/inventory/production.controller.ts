import { BadRequestException, Body, Controller, Get, Post, Put, Req, UseGuards } from '@nestjs/common';
import { ConfirmProductionSchema, ProductionSchema, ConfigurePreparationStockSchema, CorrectProductionSchema } from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { ProductionService } from './production.service.js';

@Controller('inventory/production')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('inventory')
export class ProductionController {
  constructor(private readonly production: ProductionService) {}
  @Get()
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  list(@Req() req: any) { return this.production.list(req.tenant.id, req.store.id); }
  @Post('quote')
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  quote(@Req() req: any, @Body() body: unknown) {
    const parsed = ProductionSchema.safeParse(body); if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message);
    return this.production.quote(req.tenant.id, req.store.id, parsed.data);
  }
  @Post('confirm')
  @RequirePermissions(Permissions.INVENTORY_ADJUST)
  confirm(@Req() req: any, @Body() body: unknown) {
    const parsed = ConfirmProductionSchema.safeParse(body); if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message);
    return this.production.confirm(req.tenant.id, req.store.id, req.user.id, parsed.data.idempotencyKey, parsed.data.production);
  }
  @Put('mode')
  @RequirePermissions(Permissions.INVENTORY_MANAGE)
  mode(@Req() req: any, @Body() body: unknown) {
    const parsed = ConfigurePreparationStockSchema.safeParse(body); if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message);
    return this.production.configure(req.tenant.id, req.store.id, parsed.data.preparationId, parsed.data.mode);
  }
  @Post('correct')
  @RequirePermissions(Permissions.INVENTORY_ADJUST)
  correct(@Req() req: any, @Body() body: unknown) {
    const parsed = CorrectProductionSchema.safeParse(body); if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message);
    return this.production.correct(req.tenant.id, req.store.id, req.user.id, parsed.data.productionId, parsed.data.reason);
  }
}

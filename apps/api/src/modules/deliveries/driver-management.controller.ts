import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { RoleCode } from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { DriverManagementService } from './driver-management.service.js';

/**
 * Gestão dedicada de entregadores, remuneração, turnos e apuração operacional (MVP-20B).
 * Reutiliza Auth, Tenant, Store, Permissions e entitlement `delivery_fleet`.
 */
@Controller('deliveries')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('catalog', 'delivery_fleet')
export class DriverManagementController {
  constructor(private readonly mgmt: DriverManagementService) {}

  @Get('drivers/managed')
  @Header('Cache-Control', 'no-store')
  @RequirePermissions(Permissions.DELIVERIES_DRIVERS_MANAGE)
  listManaged(
    @Req() req: any,
    @Query('storeFilter') storeFilter?: string,
    @Query('status') status?: string,
    @Query('q') q?: string,
  ) {
    return this.mgmt.listManagedDrivers(req.tenant.id, req.store.id, { storeFilter, status, q });
  }

  @Post('drivers/managed')
  @RequirePermissions(Permissions.DELIVERIES_DRIVERS_MANAGE)
  createOrInvite(@Req() req: any, @Body() body: unknown) {
    return this.mgmt.createOrInviteDriver(
      req.tenant.id,
      req.store.id,
      req.user.id,
      req.tenant.role as RoleCode,
      body,
    );
  }

  @Patch('drivers/managed/:userId')
  @RequirePermissions(Permissions.DELIVERIES_DRIVERS_MANAGE)
  updateManaged(
    @Req() req: any,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() body: unknown,
  ) {
    return this.mgmt.updateManagedDriver(
      req.tenant.id,
      req.store.id,
      req.user.id,
      req.tenant.role as RoleCode,
      userId,
      body,
    );
  }

  @Post('drivers/managed/:userId/deactivate')
  @RequirePermissions(Permissions.DELIVERIES_DRIVERS_MANAGE)
  deactivateManaged(
    @Req() req: any,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() body: unknown,
  ) {
    return this.mgmt.deactivateManagedDriver(
      req.tenant.id,
      req.store.id,
      req.user.id,
      req.tenant.role as RoleCode,
      userId,
      body,
    );
  }

  @Get('remuneration')
  @Header('Cache-Control', 'no-store')
  @RequirePermissions(Permissions.DELIVERIES_PAY_MANAGE)
  remunerationOverview(@Req() req: any) {
    return this.mgmt.getRemunerationOverview(req.tenant.id, req.store.id);
  }

  @Put('remuneration/settings')
  @RequirePermissions(Permissions.DELIVERIES_PAY_MANAGE)
  saveStorePaySettings(@Req() req: any, @Body() body: unknown) {
    return this.mgmt.upsertStorePaySettings(req.tenant.id, req.store.id, req.user.id, body);
  }

  @Post('remuneration/shifts/open')
  @RequirePermissions(Permissions.DELIVERIES_PAY_MANAGE)
  openShift(@Req() req: any, @Body() body: unknown) {
    return this.mgmt.openPayShift(req.tenant.id, req.store.id, req.user.id, body);
  }

  @Post('remuneration/shifts/:shiftId/close')
  @RequirePermissions(Permissions.DELIVERIES_PAY_MANAGE)
  closeShift(
    @Req() req: any,
    @Param('shiftId', ParseUUIDPipe) shiftId: string,
    @Body() body: unknown,
  ) {
    return this.mgmt.closePayShift(req.tenant.id, req.store.id, shiftId, req.user.id, body);
  }

  @Post('remuneration/earnings/:earningId/resolve')
  @RequirePermissions(Permissions.DELIVERIES_PAY_MANAGE)
  resolvePendingEarning(
    @Req() req: any,
    @Param('earningId', ParseUUIDPipe) earningId: string,
    @Body() body: unknown,
  ) {
    return this.mgmt.resolvePendingEarning(req.tenant.id, req.store.id, earningId, req.user.id, body);
  }
}

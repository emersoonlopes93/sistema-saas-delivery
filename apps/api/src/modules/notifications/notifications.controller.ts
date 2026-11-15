import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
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
import { NotificationsService } from './notifications.service.js';

@Controller('notifications')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('catalog')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @RequirePermissions(Permissions.ORDERS_VIEW)
  list(@Req() req: any, @Query() query: Record<string, unknown>) {
    return this.notifications.listForUser(
      req.tenant.id,
      req.store.id,
      req.user.id,
      req.tenant.role as RoleCode,
      query,
    );
  }

  @Get('preferences')
  @RequirePermissions(Permissions.ORDERS_VIEW)
  getPreferences(@Req() req: any) {
    return this.notifications.getPreferences(
      req.tenant.id,
      req.store.id,
      req.user.id,
    );
  }

  @Put('preferences')
  @RequirePermissions(Permissions.ORDERS_VIEW)
  updatePreferences(@Req() req: any, @Body() body: unknown) {
    return this.notifications.updatePreferences(
      req.tenant.id,
      req.store.id,
      req.user.id,
      body,
    );
  }

  @Post('read-all')
  @RequirePermissions(Permissions.ORDERS_VIEW)
  markAllRead(@Req() req: any) {
    return this.notifications.markAllAsRead(
      req.tenant.id,
      req.store.id,
      req.user.id,
      req.tenant.role as RoleCode,
    );
  }

  @Post(':id/read')
  @RequirePermissions(Permissions.ORDERS_VIEW)
  markRead(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.notifications.markAsRead(
      req.tenant.id,
      req.store.id,
      req.user.id,
      req.tenant.role as RoleCode,
      id,
    );
  }

  @Post(':id/acknowledge')
  @RequirePermissions(Permissions.ORDERS_VIEW)
  acknowledge(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.notifications.acknowledge(
      req.tenant.id,
      req.store.id,
      req.user.id,
      req.tenant.role as RoleCode,
      id,
    );
  }
}

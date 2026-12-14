import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Optional,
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
import { NotificationsService } from './notifications.service.js';
import { WebPushService } from './web-push.service.js';

@Controller('notifications')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('catalog', 'orders')
export class NotificationsController {
  constructor(
    private readonly notifications: NotificationsService,
    @Optional() private readonly webPush?: WebPushService,
  ) { }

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

  @Get('store-settings')
  @RequirePermissions(Permissions.ORDERS_VIEW)
  getStoreSettings(@Req() req: any) {
    return this.notifications.getStoreAlertSettings(req.tenant.id, req.store.id);
  }

  @Put('store-settings')
  @RequirePermissions(Permissions.STORE_SETTINGS_MANAGE)
  updateStoreSettings(@Req() req: any, @Body() body: unknown) {
    return this.notifications.updateStoreAlertSettings(
      req.tenant.id,
      req.store.id,
      req.user.id,
      body,
    );
  }

  @Get('push/config')
  @RequirePermissions(Permissions.ORDERS_VIEW)
  getPushConfig() {
    return this.webPush ? this.webPush.getPublicConfig() : { enabled: false, workerEnabled: false, vapidPublicKey: null };
  }

  @Get('push/subscriptions')
  @RequirePermissions(Permissions.ORDERS_VIEW)
  listPushSubscriptions(@Req() req: any) {
    return this.webPush ? this.webPush.listSubscriptions(req.tenant.id, req.store.id, req.user.id) : [];
  }

  @Post('push/subscriptions')
  @RequirePermissions(Permissions.ORDERS_VIEW)
  registerPushSubscription(@Req() req: any, @Body() body: unknown) {
    if (!this.webPush) throw new NotFoundException('Web Push indisponível.');
    return this.webPush.registerSubscription({
      tenantId: req.tenant.id,
      storeId: req.store.id,
      user: req.user,
      headers: req.headers,
      body,
    });
  }

  @Patch('push/subscriptions/:id')
  @RequirePermissions(Permissions.ORDERS_VIEW)
  updatePushSubscriptionCategories(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    if (!this.webPush) throw new NotFoundException('Web Push indisponível.');
    return this.webPush.updateSubscriptionCategories(req.tenant.id, req.store.id, req.user.id, id, body);
  }

  @Post('push/subscriptions/revoke-current')
  @RequirePermissions(Permissions.ORDERS_VIEW)
  revokeCurrentPushSubscription(@Req() req: any, @Body() body: unknown) {
    return this.webPush ? this.webPush.revokeCurrentEndpoint(req.tenant.id, req.store.id, req.user.id, body) : { revokedCount: 0 };
  }

  @Delete('push/subscriptions/:id')
  @RequirePermissions(Permissions.ORDERS_VIEW)
  revokePushSubscription(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    if (!this.webPush) throw new NotFoundException('Web Push indisponível.');
    return this.webPush.revokeSubscriptionById(req.tenant.id, req.store.id, req.user.id, id);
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

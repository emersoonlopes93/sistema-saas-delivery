import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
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
import { DeliveriesService } from './deliveries.service.js';

@Controller('deliveries')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('catalog')
export class DeliveriesController {
  constructor(private readonly deliveriesService: DeliveriesService) {}

  @Get('overview')
  @RequirePermissions(Permissions.DELIVERIES_VIEW)
  getOverview(@Req() req: any) {
    return this.deliveriesService.getOverview(
      req.tenant.id,
      req.store.id,
      req.user.id,
      req.tenant.role as RoleCode,
    );
  }

  @Get('drivers')
  @RequirePermissions(Permissions.DELIVERIES_DISPATCH)
  listDrivers(@Req() req: any) {
    return this.deliveriesService.listAuthorizedDrivers(req.tenant.id, req.store.id);
  }

  @Get('my-orders')
  @RequirePermissions(Permissions.DELIVERIES_VIEW)
  getMyOrders(@Req() req: any) {
    return this.deliveriesService.getMyOrders(req.tenant.id, req.store.id, req.user.id);
  }

  @Get('orders/:orderId')
  @RequirePermissions(Permissions.DELIVERIES_VIEW)
  getOrderDetail(@Req() req: any, @Param('orderId', ParseUUIDPipe) orderId: string) {
    return this.deliveriesService.getDeliveryOrderDetail(
      req.tenant.id,
      req.store.id,
      orderId,
      req.user.id,
      req.tenant.role as RoleCode,
    );
  }

  @Post('orders/:orderId/assign')
  @RequirePermissions(Permissions.DELIVERIES_DISPATCH)
  assignDriver(
    @Req() req: any,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() body: unknown,
  ) {
    return this.deliveriesService.assignDriver(
      req.tenant.id,
      req.store.id,
      orderId,
      req.user.id,
      body,
    );
  }

  @Patch('orders/:orderId/status')
  @RequirePermissions(Permissions.DELIVERIES_VIEW)
  transitionStatus(
    @Req() req: any,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() body: unknown,
  ) {
    return this.deliveriesService.transitionDeliveryStatus(
      req.tenant.id,
      req.store.id,
      orderId,
      req.user.id,
      req.tenant.role as RoleCode,
      body,
    );
  }

  @Post('orders/:orderId/courier-arrived')
  @RequirePermissions(Permissions.DELIVERIES_VIEW)
  reportCourierArrived(
    @Req() req: any,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.deliveriesService.reportOwnCourierArrival(
      req.tenant.id,
      req.store.id,
      orderId,
      req.user.id,
      req.tenant.role as RoleCode,
    );
  }
}


import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { kdsOrdersQuerySchema, kdsTransitionInputSchema } from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { KdsService } from './kds.service.js';

@Controller('kds')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('kds')
export class KdsController {
  constructor(private readonly kds: KdsService) {}

  @Get('orders')
  @RequirePermissions(Permissions.KDS_VIEW)
  async listOrders(
    @Req() req: any,
    @Query('status') status = 'all',
    @Query('fulfillment') fulfillment = 'all',
  ) {
    const parsed = kdsOrdersQuerySchema.safeParse({ status, fulfillment });
    if (!parsed.success) {
      throw new BadRequestException('Filtros inválidos para consulta do KDS');
    }
    return this.kds.listOrders(req.tenant.id, req.store.id, parsed.data);
  }

  @Get('orders/:id')
  @RequirePermissions(Permissions.KDS_VIEW)
  async detail(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.kds.getOrderDetail(req.tenant.id, req.store.id, id);
  }

  @Patch('orders/:id/status')
  @RequirePermissions(Permissions.KDS_VIEW, Permissions.KDS_UPDATE_STATUS)
  async transition(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = kdsTransitionInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(
        'Transição de status inválida para o KDS: ' + parsed.error.issues[0]?.message,
      );
    }
    return this.kds.transitionOrder(req.tenant.id, req.store.id, id, req.user.id, parsed.data);
  }
}


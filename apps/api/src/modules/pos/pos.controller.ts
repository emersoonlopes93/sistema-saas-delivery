import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  posCreateOrderInputSchema,
  posCustomerSearchQuerySchema,
  posQuoteInputSchema,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { PosService } from './pos.service.js';

@Controller('pos')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('pos')
export class PosController {
  constructor(private readonly pos: PosService) {}

  @Get('catalog')
  @RequirePermissions(Permissions.POS_ACCESS)
  async catalog(@Req() req: any) {
    return this.pos.getCatalog(req.tenant.id, req.store.id);
  }

  @Get('customers')
  @RequirePermissions(Permissions.POS_ACCESS)
  async customers(
    @Req() req: any,
    @Query('q') q?: string,
    @Query('limit') limit = '10',
  ) {
    const parsed = posCustomerSearchQuerySchema.safeParse({ q, limit });
    if (!parsed.success) {
      throw new BadRequestException('Parâmetros inválidos na busca de clientes do PDV');
    }
    return this.pos.searchCustomers(req.tenant.id, parsed.data);
  }

  @Get('customers/:customerId/loyalty')
  @RequirePermissions(Permissions.POS_ACCESS)
  async customerLoyalty(
    @Req() req: any,
    @Param('customerId', ParseUUIDPipe) customerId: string,
  ) {
    return this.pos.getCustomerLoyaltyForPos(req.tenant.id, req.store.id, customerId);
  }

  @Get('rewards')
  @RequirePermissions(Permissions.POS_ACCESS)
  async rewards(@Req() req: any) {
    return this.pos.getRewardsForPos(req.tenant.id, req.store.id);
  }

  @Post('quote')
  @RequirePermissions(Permissions.POS_ACCESS)
  async quote(@Req() req: any, @Body() body: unknown) {
    const parsed = posQuoteInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(
        'Itens inválidos para simulação no PDV: ' + parsed.error.issues[0]?.message,
      );
    }
    return this.pos.quoteOrder(req.tenant.id, req.store.id, parsed.data);
  }

  @Post('orders')
  @RequirePermissions(Permissions.POS_ACCESS, Permissions.POS_CREATE_ORDER)
  async createOrder(@Req() req: any, @Body() body: unknown) {
    const parsed = posCreateOrderInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(
        'Dados inválidos para pedido no PDV: ' + parsed.error.issues[0]?.message,
      );
    }
    return this.pos.createOrder(req.tenant.id, req.store.id, req.user.id, parsed.data);
  }

  @Get('orders/:id')
  @RequirePermissions(Permissions.POS_ACCESS)
  async detail(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.pos.getOrderDetail(req.tenant.id, req.store.id, id);
  }
}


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
  addCashMovementInputSchema,
  cashSessionsQuerySchema,
  closeCashSessionInputSchema,
  openCashSessionInputSchema,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { CashService } from './cash.service.js';

@Controller('cash')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('catalog')
export class CashController {
  constructor(private readonly cash: CashService) {}

  @Get('current')
  @RequirePermissions(Permissions.CASH_VIEW)
  async getCurrent(@Req() req: any) {
    return this.cash.getCurrentSession(req.tenant.id, req.store.id);
  }

  @Post(['sessions', 'open'])
  @RequirePermissions(Permissions.CASH_MANAGE)
  async openSession(@Req() req: any, @Body() body: any) {
    const parsed = openCashSessionInputSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException('Dados inválidos para abertura de caixa: ' + parsed.error.issues[0]?.message);
    }
    return this.cash.openSession(req.tenant.id, req.store.id, req.user.id, parsed.data);
  }

  @Post('movements')
  @RequirePermissions(Permissions.CASH_MANAGE)
  async addMovementDirect(
    @Req() req: any,
    @Body() body: any,
  ) {
    const parsed = addCashMovementInputSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException('Dados de movimentação inválidos: ' + parsed.error.issues[0]?.message);
    }
    return this.cash.addMovementToCurrent(req.tenant.id, req.store.id, req.user.id, parsed.data);
  }

  @Post('close')
  @RequirePermissions(Permissions.CASH_MANAGE)
  async closeCurrent(
    @Req() req: any,
    @Body() body: any,
  ) {
    const parsed = closeCashSessionInputSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException('Dados de fechamento inválidos: ' + parsed.error.issues[0]?.message);
    }
    return this.cash.closeCurrent(req.tenant.id, req.store.id, req.user.id, parsed.data);
  }

  @Get('sessions')
  @RequirePermissions(Permissions.CASH_VIEW)
  async listSessions(
    @Req() req: any,
    @Query('limit') limit = '20',
    @Query('offset') offset = '0',
    @Query('status') status = 'all',
    @Query('period') period = 'all',
  ) {
    const parsed = cashSessionsQuerySchema.safeParse({ limit, offset, status, period });
    if (!parsed.success) {
      throw new BadRequestException('Parâmetros de consulta de sessões inválidos');
    }
    return this.cash.listSessions(req.tenant.id, req.store.id, parsed.data);
  }

  @Get('sessions/:id')
  @RequirePermissions(Permissions.CASH_VIEW)
  async getSessionDetail(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.cash.getSessionDetail(req.tenant.id, req.store.id, id);
  }

  @Post('sessions/:id/movements')
  @RequirePermissions(Permissions.CASH_MANAGE)
  async addMovement(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: any,
  ) {
    const parsed = addCashMovementInputSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException('Dados de movimentação inválidos: ' + parsed.error.issues[0]?.message);
    }
    return this.cash.addMovement(req.tenant.id, req.store.id, id, req.user.id, parsed.data);
  }

  @Post('sessions/:id/close')
  @RequirePermissions(Permissions.CASH_MANAGE)
  async closeSession(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: any,
  ) {
    const parsed = closeCashSessionInputSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException('Dados de fechamento inválidos: ' + parsed.error.issues[0]?.message);
    }
    return this.cash.closeSession(req.tenant.id, req.store.id, id, req.user.id, parsed.data);
  }
}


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
  confirmPaymentInputSchema,
  paymentsQuerySchema,
  refundPaymentInputSchema,
} from '@saas/contracts';
import { hasPermission, Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { PaymentsService } from './payments.service.js';

@Controller('payments')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('catalog')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get()
  @RequirePermissions(Permissions.CASH_VIEW)
  async list(
    @Req() req: any,
    @Query('limit') limit = '20',
    @Query('offset') offset = '0',
    @Query('search') search?: string,
    @Query('status') status = 'all',
    @Query('method') method = 'all',
    @Query('period') period = 'all',
  ) {
    const parsed = paymentsQuerySchema.safeParse({
      limit,
      offset,
      search,
      status,
      method,
      period,
    });

    if (!parsed.success) {
      throw new BadRequestException('Parâmetros de consulta de pagamentos inválidos');
    }

    return this.payments.listAdmin(req.tenant.id, req.store.id, parsed.data);
  }

  @Get(':orderId')
  @RequirePermissions(Permissions.CASH_VIEW)
  async detail(
    @Req() req: any,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.payments.getDetail(req.tenant.id, req.store.id, orderId);
  }

  @Post(':orderId/confirm')
  @RequirePermissions(Permissions.CASH_MANAGE)
  async confirm(
    @Req() req: any,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() body: any,
  ) {
    const parsed = confirmPaymentInputSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException('Dados inválidos para confirmação de pagamento: ' + parsed.error.issues[0]?.message);
    }

    return this.payments.confirmPayment(
      req.tenant.id,
      req.store.id,
      orderId,
      req.user.id,
      parsed.data,
    );
  }

  @Post([':orderId/refund', ':orderId/record-refund'])
  @RequirePermissions(Permissions.CASH_MANAGE)
  async recordRefund(
    @Req() req: any,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() body: any,
  ) {
    const parsed = refundPaymentInputSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException('Dados inválidos para estorno: ' + parsed.error.issues[0]?.message);
    }

    return this.payments.recordRefund(
      req.tenant.id,
      req.store.id,
      orderId,
      req.user.id,
      parsed.data,
      hasPermission(req.tenant.role, Permissions.FINANCE_MANAGE),
    );
  }
}


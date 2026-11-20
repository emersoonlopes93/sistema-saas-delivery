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
import { z } from 'zod';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { PixPaymentsService } from './pix-payments.service.js';

const environmentSchema = z.enum(['sandbox', 'production']).default('sandbox');

const completeOAuthSchema = z.object({
  code: z.string().min(1).max(500),
  state: z.string().min(8).max(500),
  environment: environmentSchema.optional(),
});

const createChargeSchema = z.object({
  orderId: z.string().uuid(),
  idempotencyKey: z.string().min(1).max(200).optional(),
  description: z.string().min(1).max(255).optional(),
  payerEmail: z.string().email().optional(),
  expiresInSeconds: z.number().int().min(300).max(2592000).optional(),
});

const refundChargeSchema = z.object({
  amountCents: z.number().int().positive().optional(),
  reason: z.string().min(3).max(500).optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
});

@Controller('payments/online')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('catalog')
export class PixPaymentsController {
  constructor(private readonly pixPayments: PixPaymentsService) {}

  @Get('providers/:providerCode/account')
  @RequirePermissions(Permissions.INTEGRATIONS_VIEW)
  async getAccountStatus(
    @Req() req: any,
    @Param('providerCode') providerCode: string,
    @Query('environment') environment?: string,
  ) {
    const env = environmentSchema.safeParse(environment ?? 'sandbox');
    if (!env.success) {
      throw new BadRequestException('Parâmetro environment inválido');
    }

    return this.pixPayments.getProviderAccountStatus(
      req.tenant.id,
      req.store.id,
      providerCode,
      env.data,
    );
  }

  @Post('providers/mercado_pago/oauth/start')
  @RequirePermissions(Permissions.INTEGRATIONS_MANAGE)
  async startMercadoPagoOAuth(
    @Req() req: any,
    @Body() body: { environment?: 'sandbox' | 'production' },
  ) {
    const env = environmentSchema.safeParse(body?.environment ?? 'sandbox');
    if (!env.success) {
      throw new BadRequestException('Parâmetro environment inválido');
    }

    return this.pixPayments.startMercadoPagoAuthorization(req.tenant.id, req.store.id, {
      environment: env.data,
    });
  }

  @Post('providers/mercado_pago/oauth/complete')
  @RequirePermissions(Permissions.INTEGRATIONS_MANAGE)
  async completeMercadoPagoOAuth(@Req() req: any, @Body() body: unknown) {
    const parsed = completeOAuthSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Dados inválidos para callback OAuth: ' + parsed.error.issues[0]?.message,
      );
    }

    return this.pixPayments.completeMercadoPagoAuthorization(
      req.tenant.id,
      req.store.id,
      parsed.data,
    );
  }

  @Post('providers/:providerCode/revoke')
  @RequirePermissions(Permissions.INTEGRATIONS_MANAGE)
  async revokeProvider(
    @Req() req: any,
    @Param('providerCode') providerCode: string,
    @Body() body: { environment?: 'sandbox' | 'production' },
  ) {
    const env = environmentSchema.safeParse(body?.environment ?? 'sandbox');
    if (!env.success) {
      throw new BadRequestException('Parâmetro environment inválido');
    }

    return this.pixPayments.revokeProviderAccount(
      req.tenant.id,
      req.store.id,
      providerCode,
      env.data,
    );
  }

  @Post('pix/charges')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  async createCharge(@Req() req: any, @Body() body: unknown) {
    const parsed = createChargeSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Dados inválidos para cobrança Pix online: ' + parsed.error.issues[0]?.message,
      );
    }

    return this.pixPayments.createOnlinePixCharge(req.tenant.id, req.store.id, parsed.data);
  }

  @Post('pix/charges/:chargeId/refund')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  async refundCharge(
    @Req() req: any,
    @Param('chargeId', ParseUUIDPipe) chargeId: string,
    @Body() body: unknown,
  ) {
    const parsed = refundChargeSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Dados inválidos para estorno Pix online: ' + parsed.error.issues[0]?.message,
      );
    }

    return this.pixPayments.refundOnlinePixCharge(
      req.tenant.id,
      req.store.id,
      chargeId,
      req.user.id,
      parsed.data,
    );
  }
}

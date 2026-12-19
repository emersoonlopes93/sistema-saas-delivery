import { Body, Controller, ForbiddenException, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, UseGuards, BadRequestException } from '@nestjs/common';
import { PlatformPermissions } from '@saas/contracts';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { CurrentTenant, CurrentUser } from '../../core/decorators/current-user.decorator.js';
import { PlatformAuthGuard } from '../../core/guards/platform-auth.guard.js';
import { PlatformPermissionsGuard, RequirePlatformPermissions, RequirePrivilegedMfa } from '../../core/guards/platform-permissions.guard.js';
import { SaasCheckoutService } from './saas-checkout.service.js';

@Controller('billing/checkout')
@UseGuards(AuthGuard,TenantGuard)
export class TenantCheckoutController {
  constructor(private readonly checkout: SaasCheckoutService) {}
  private authorize(tenant:{role:string}) { if (tenant.role!=='owner') throw new ForbiddenException('Somente o proprietário pode pagar a assinatura.'); }
  @Get('availability')
  async availability(@CurrentTenant() tenant:{role:string}) {
    const settings=await this.checkout.settings();
    return {available:tenant.role==='owner' && settings.available,environment:settings.environment};
  }
  @Post(':invoiceId')
  create(@CurrentTenant() tenant:{id:string;role:string}, @CurrentUser() user:{id:string}, @Param('invoiceId',ParseUUIDPipe) invoiceId:string) {
    this.authorize(tenant); return this.checkout.create(tenant.id,user.id,invoiceId);
  }
}
@Controller('platform/billing/checkout')
@UseGuards(PlatformAuthGuard,PlatformPermissionsGuard)
@RequirePlatformPermissions(PlatformPermissions.BILLING_MANAGE)
@RequirePrivilegedMfa()
export class PlatformCheckoutController {
  constructor(private readonly checkout:SaasCheckoutService) {}
  @Get('settings') settings(){return this.checkout.settings();}
  @Post('settings') configure(@Req() req:any,@Body() body:unknown) {
    if (!body || typeof (body as {enabled?:unknown}).enabled!=='boolean') throw new BadRequestException('Informe enabled booleano.');
    return this.checkout.setEnabled(req.platformUser,(body as {enabled:boolean}).enabled);
  }
  @Get('invoices/:id') invoice(@Param('id',ParseUUIDPipe) id:string){return this.checkout.listForAdmin(id);}
  @Post('attempts/:id/sync') sync(@Param('id',ParseUUIDPipe) id:string,@Body() body?:{orderId?:unknown}){return this.checkout.sync(id,body?.orderId);}
}
@Controller('public/saas-billing/webhooks')
export class SaasCheckoutWebhookController {
  constructor(private readonly checkout:SaasCheckoutService){}
  @Post('mercado-pago')
  @HttpCode(200)
  webhook(@Query('data.id') id:string,@Headers('x-request-id') requestId:string|undefined,@Headers('x-signature') signature:string|undefined){
    return this.checkout.webhook(id,requestId,signature);
  }
}

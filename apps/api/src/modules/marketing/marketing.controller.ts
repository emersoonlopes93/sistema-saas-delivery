import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  cashbackSettingsInputSchema,
  createCampaignInputSchema,
  createCouponInputSchema,
  createLoyaltyRewardInputSchema,
  crmSegmentsQuerySchema,
  loyaltyPointsSettingsInputSchema,
  updateCampaignInputSchema,
  updateCouponInputSchema,
  updateLoyaltyRewardInputSchema,
  validateCouponInputSchema,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { CurrentStore, CurrentTenant, CurrentUser } from '../../core/decorators/current-user.decorator.js';
import { MarketingService } from './marketing.service.js';

@Controller('marketing')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, EntitlementsGuard, PermissionsGuard)
@RequireModule('crm_loyalty')
export class MarketingController {
  constructor(private readonly marketing: MarketingService) {}

  @Get('overview')
  @RequirePermissions(Permissions.CRM_VIEW)
  async overview(@CurrentTenant() tenant: any, @CurrentStore() store: any) {
    return this.marketing.getOverview(tenant.id, store.id);
  }

  @Get('coupons')
  @RequirePermissions(Permissions.CRM_VIEW)
  async listCoupons(@CurrentTenant() tenant: any, @CurrentStore() store: any) {
    return this.marketing.listCoupons(tenant.id, store.id);
  }

  @Post('coupons')
  @RequirePermissions(Permissions.CRM_MANAGE)
  async createCoupon(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Body() body: unknown,
  ) {
    const parsed = createCouponInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Dados do cupom inválidos',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.marketing.createCoupon(tenant.id, store.id, user.id, parsed.data);
  }

  @Patch('coupons/:couponId')
  @RequirePermissions(Permissions.CRM_MANAGE)
  async updateCoupon(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Param('couponId', ParseUUIDPipe) couponId: string,
    @Body() body: unknown,
  ) {
    const parsed = updateCouponInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Atualização de cupom inválida',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.marketing.updateCoupon(tenant.id, store.id, couponId, user.id, parsed.data);
  }

  @Post('coupons/validate')
  @RequirePermissions(Permissions.CRM_VIEW)
  async validateCoupon(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @Body() body: unknown,
  ) {
    const parsed = validateCouponInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Payload de validação de cupom inválido',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.marketing.validateCouponForStore(tenant.id, store.id, parsed.data);
  }

  @Get('loyalty/cashback/settings')
  @RequirePermissions(Permissions.LOYALTY_VIEW)
  async getCashbackSettings(@CurrentTenant() tenant: any, @CurrentStore() store: any) {
    return this.marketing.getCashbackSettings(tenant.id, store.id);
  }

  @Put('loyalty/cashback/settings')
  @RequirePermissions(Permissions.LOYALTY_MANAGE)
  async updateCashbackSettings(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Body() body: unknown,
  ) {
    const parsed = cashbackSettingsInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Configuração de cashback inválida',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.marketing.upsertCashbackSettings(tenant.id, store.id, user.id, parsed.data);
  }

  @Get('loyalty/points/settings')
  @RequirePermissions(Permissions.LOYALTY_VIEW)
  async getPointsSettings(@CurrentTenant() tenant: any, @CurrentStore() store: any) {
    return this.marketing.getPointsSettings(tenant.id, store.id);
  }

  @Put('loyalty/points/settings')
  @RequirePermissions(Permissions.LOYALTY_MANAGE)
  async updatePointsSettings(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Body() body: unknown,
  ) {
    const parsed = loyaltyPointsSettingsInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Configuração de pontos inválida',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.marketing.upsertPointsSettings(tenant.id, store.id, user.id, parsed.data);
  }

  @Get('loyalty/rewards')
  @RequirePermissions(Permissions.LOYALTY_VIEW)
  async listRewards(@CurrentTenant() tenant: any, @CurrentStore() store: any) {
    return this.marketing.listRewards(tenant.id, store.id);
  }

  @Post('loyalty/rewards')
  @RequirePermissions(Permissions.LOYALTY_MANAGE)
  async createReward(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Body() body: unknown,
  ) {
    const parsed = createLoyaltyRewardInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Dados da recompensa inválidos',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.marketing.createReward(tenant.id, store.id, user.id, parsed.data);
  }

  @Patch('loyalty/rewards/:rewardId')
  @RequirePermissions(Permissions.LOYALTY_MANAGE)
  async updateReward(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Param('rewardId', ParseUUIDPipe) rewardId: string,
    @Body() body: unknown,
  ) {
    const parsed = updateLoyaltyRewardInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Atualização de recompensa inválida',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.marketing.updateReward(tenant.id, store.id, rewardId, user.id, parsed.data);
  }

  @Get('customers/:customerId/wallet')
  @RequirePermissions(Permissions.LOYALTY_VIEW)
  async getCustomerWallet(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @Param('customerId', ParseUUIDPipe) customerId: string,
  ) {
    return this.marketing.getCustomerWallet(tenant.id, store.id, customerId);
  }

  @Get('segments')
  @RequirePermissions(Permissions.CRM_VIEW)
  async getSegments(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @Query() query: Record<string, unknown>,
  ) {
    const parsed = crmSegmentsQuerySchema.safeParse(query);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Filtros de segmentação inválidos',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.marketing.getSegments(tenant.id, store.id, parsed.data);
  }

  @Get('campaigns')
  @RequirePermissions(Permissions.CRM_VIEW)
  async listCampaigns(@CurrentTenant() tenant: any, @CurrentStore() store: any) {
    return this.marketing.listCampaigns(tenant.id, store.id);
  }

  @Post('campaigns')
  @RequirePermissions(Permissions.CRM_MANAGE)
  async createCampaign(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Body() body: unknown,
  ) {
    const parsed = createCampaignInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Dados da campanha inválidos',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.marketing.createCampaign(tenant.id, store.id, user.id, parsed.data);
  }

  @Patch('campaigns/:campaignId')
  @RequirePermissions(Permissions.CRM_MANAGE)
  async updateCampaign(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Param('campaignId', ParseUUIDPipe) campaignId: string,
    @Body() body: unknown,
  ) {
    const parsed = updateCampaignInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Atualização de campanha inválida',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.marketing.updateCampaign(tenant.id, store.id, campaignId, user.id, parsed.data);
  }
}


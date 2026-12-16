import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApplyCatalogPriceInputSchema,
  ListPricingCatalogQuerySchema,
  PRICING_CHANNELS,
  PRICING_COST_REFERENCE_MODES,
  PricingChannelProfileInputSchema,
  PricingProductSettingsInputSchema,
  PricingSimulateBasketInputSchema,
  PricingSimulateUnitInputSchema,
  type PricingChannel,
  type PricingCostReferenceMode,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PricingService } from './pricing.service.js';

@Controller('inventory/pricing')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('inventory')
export class PricingController {
  constructor(private readonly pricingService: PricingService) {}

  @Get('overview')
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  async overview(@Req() req: any, @Query('channel') channel?: string) {
    const validChannel: PricingChannel = (PRICING_CHANNELS as readonly string[]).includes(channel ?? '')
      ? (channel as PricingChannel)
      : 'storefront';
    return this.pricingService.getOverview(req.tenant.id, req.store.id, validChannel);
  }

  @Get('profiles')
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  async listProfiles(@Req() req: any, @Query('includeArchived') includeArchived?: string) {
    return this.pricingService.listProfiles(req.tenant.id, req.store.id, includeArchived === 'true');
  }

  @Post('profiles')
  @RequirePermissions(Permissions.INVENTORY_MANAGE)
  async createProfile(@Req() req: any, @Body() body: unknown) {
    const parsed = PricingChannelProfileInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Dados de perfil inválidos.');
    }
    return this.pricingService.createProfile(req.tenant.id, req.store.id, req.user.id, parsed.data);
  }

  @Put('profiles/:id')
  @RequirePermissions(Permissions.INVENTORY_MANAGE)
  async updateProfile(@Req() req: any, @Param('id') id: string, @Body() body: unknown) {
    const parsed = PricingChannelProfileInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Dados de perfil inválidos.');
    }
    return this.pricingService.updateProfile(req.tenant.id, req.store.id, id, req.user.id, parsed.data);
  }

  @Delete('profiles/:id')
  @RequirePermissions(Permissions.INVENTORY_MANAGE)
  async archiveProfile(@Req() req: any, @Param('id') id: string) {
    return this.pricingService.archiveProfile(req.tenant.id, req.store.id, id, req.user.id);
  }

  @Put('product-settings')
  @RequirePermissions(Permissions.INVENTORY_MANAGE)
  async upsertProductSettings(@Req() req: any, @Body() body: unknown) {
    const parsed = PricingProductSettingsInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Custos adicionais inválidos.');
    }
    return this.pricingService.upsertProductSettings(req.tenant.id, req.store.id, req.user.id, parsed.data);
  }

  @Get('catalog')
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  async getCatalog(@Req() req: any, @Query() rawQuery: Record<string, unknown>) {
    const parsed = ListPricingCatalogQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Filtros de precificação inválidos.');
    }
    return this.pricingService.getCatalogProfitability(req.tenant.id, req.store.id, parsed.data);
  }

  @Post('simulate')
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  async simulateUnit(@Req() req: any, @Body() body: unknown) {
    const parsed = PricingSimulateUnitInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Parâmetros de simulação inválidos.');
    }
    return this.pricingService.simulateUnit(req.tenant.id, req.store.id, req.user.id, parsed.data);
  }

  @Post('simulate-basket')
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  async simulateBasket(@Req() req: any, @Body() body: unknown) {
    const parsed = PricingSimulateBasketInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Parâmetros de simulação de cesta inválidos.');
    }
    return this.pricingService.simulateBasket(req.tenant.id, req.store.id, req.user.id, parsed.data);
  }

  @Get('compare/:productId')
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  async compareChannels(
    @Req() req: any,
    @Param('productId') productId: string,
    @Query('variantId') variantId?: string,
    @Query('costReferenceMode') costReferenceMode?: string,
  ) {
    const mode: PricingCostReferenceMode = (PRICING_COST_REFERENCE_MODES as readonly string[]).includes(
      costReferenceMode ?? '',
    )
      ? (costReferenceMode as PricingCostReferenceMode)
      : 'store_average_cost';
    return this.pricingService.compareChannels(req.tenant.id, req.store.id, productId, variantId ?? null, mode);
  }

  @Post('apply-price')
  @RequirePermissions(Permissions.INVENTORY_VIEW, Permissions.CATALOG_UPDATE)
  async applyPrice(@Req() req: any, @Body() body: unknown) {
    const parsed = ApplyCatalogPriceInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Parâmetros de aplicação de preço inválidos.');
    }
    return this.pricingService.applyCatalogPrice(
      req.tenant.id,
      req.store.id,
      req.user.id,
      req.tenant?.role,
      parsed.data,
    );
  }

  @Get('simulations')
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  async listSimulations(@Req() req: any, @Query('limit') limit?: string) {
    return this.pricingService.listSimulations(req.tenant.id, req.store.id, limit ? Number(limit) : 30);
  }

  @Get('mappings')
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  async getMappings(@Req() req: any) {
    return this.pricingService.getMappingsCoverage(req.tenant.id, req.store.id);
  }
}

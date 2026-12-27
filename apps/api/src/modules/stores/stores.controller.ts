import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  BadRequestException,
  Optional,
  ParseUUIDPipe,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { StoresService } from './stores.service.js';
import { BrandingService } from './branding.service.js';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { CurrentTenant, CurrentUser } from '../../core/decorators/current-user.decorator.js';
import {
  brandingAssetSlotSchema,
  createStoreSchema,
  storeBrandingUpdateSchema,
  updateStoreInputSchema,
  updateStorePublicSlugSchema,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';

@Controller('stores')
@UseGuards(AuthGuard, TenantGuard, PermissionsGuard)
export class StoresController {
  constructor(
    private readonly storesService: StoresService,
    @Optional() private readonly brandingService?: BrandingService,
  ) {}

  @Get()
  @RequirePermissions(Permissions.STORE_VIEW)
  async list(@CurrentTenant() tenant: any, @CurrentUser() user: any) {
    return this.storesService.listByTenant(tenant.id, user.accessToken);
  }

  @Get('public-link/availability')
  @RequirePermissions(Permissions.STORE_VIEW)
  async checkPublicLinkAvailability(
    @CurrentTenant() tenant: any,
    @Query('slug') slug = '',
    @Query('storeId') storeId?: string,
  ) {
    const safeStoreId =
      storeId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(storeId)
        ? storeId
        : undefined;
    return this.storesService.checkPublicLinkAvailability(tenant.id, String(slug), safeStoreId);
  }

  @Get(':storeId/public-link')
  @UseGuards(StoreGuard)
  @RequirePermissions(Permissions.STORE_VIEW)
  async getPublicLink(
    @CurrentTenant() tenant: any,
    @Param('storeId', ParseUUIDPipe) storeId: string,
  ) {
    return this.storesService.getPublicLink(tenant.id, storeId);
  }

  @Patch(':storeId/public-link')
  @UseGuards(StoreGuard)
  @RequirePermissions(Permissions.STORE_SETTINGS_MANAGE)
  async updatePublicLink(
    @CurrentTenant() tenant: any,
    @CurrentUser() user: any,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() body: unknown,
  ) {
    const parsed = updateStorePublicSlugSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: parsed.error.issues[0]?.message || 'Endereço do cardápio inválido.',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.storesService.updatePublicLink(tenant.id, storeId, user.id, parsed.data.publicSlug);
  }

  @Get(':storeId')
  @UseGuards(StoreGuard)
  @RequirePermissions(Permissions.STORE_VIEW)
  async findById(
    @CurrentTenant() tenant: any,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @CurrentUser() user: any
  ) {
    return this.storesService.findById(tenant.id, storeId, user.accessToken);
  }

  @Post()
  @RequirePermissions(Permissions.STORE_CREATE)
  async create(
    @CurrentTenant() tenant: any,
    @CurrentUser() user: any,
    @Body() body: any
  ) {
    const parseResult = createStoreSchema.safeParse(body);
    if (!parseResult.success) {
      const flattened = parseResult.error.flatten();
      throw new BadRequestException({
        message: 'Dados de loja inválidos',
        errors: flattened.fieldErrors,
        formErrors: flattened.formErrors,
      });
    }

    return this.storesService.create(tenant.id, user.id, parseResult.data);
  }

  @Patch(':storeId')
  @UseGuards(StoreGuard)
  @RequirePermissions(Permissions.STORE_UPDATE)
  async update(
    @CurrentTenant() tenant: any,
    @CurrentUser() user: any,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() body: any
  ) {
    const parseResult = updateStoreInputSchema.safeParse(body);
    if (!parseResult.success) {
      const flattened = parseResult.error.flatten();
      throw new BadRequestException({
        message: 'Dados de loja inválidos',
        errors: flattened.fieldErrors,
        formErrors: flattened.formErrors,
      });
    }

    return this.storesService.update(tenant.id, storeId, user.id, parseResult.data);
  }

  @Get(':storeId/branding')
  @UseGuards(StoreGuard)
  @RequirePermissions(Permissions.STORE_VIEW)
  async getBranding(
    @CurrentTenant() tenant: any,
    @Param('storeId', ParseUUIDPipe) storeId: string,
  ) {
    if (!this.brandingService) throw new BadRequestException('Serviço de branding indisponível');
    return this.brandingService.getStoreIdentityAndBrandingByIds(tenant.id, storeId);
  }

  @Patch(':storeId/branding')
  @UseGuards(StoreGuard)
  @RequirePermissions(Permissions.STORE_SETTINGS_MANAGE)
  async updateBranding(
    @CurrentTenant() tenant: any,
    @CurrentUser() user: any,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Body() body: unknown,
  ) {
    if (!this.brandingService) throw new BadRequestException('Serviço de branding indisponível');
    const parseResult = storeBrandingUpdateSchema.safeParse(body);
    if (!parseResult.success) {
      const flattened = parseResult.error.flatten();
      throw new BadRequestException({
        message: parseResult.error.issues[0]?.message || 'Dados de identidade visual inválidos',
        errors: flattened.fieldErrors,
        formErrors: flattened.formErrors,
      });
    }
    return this.brandingService.updateBranding(tenant.id, storeId, user.id, parseResult.data);
  }

  @Post(':storeId/branding/assets/:slot')
  @UseGuards(StoreGuard)
  @RequirePermissions(Permissions.STORE_SETTINGS_MANAGE)
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  async uploadBrandingAsset(
    @CurrentTenant() tenant: any,
    @CurrentUser() user: any,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('slot') slotParam: string,
    @UploadedFile() file: { buffer?: Buffer; originalname?: string; mimetype?: string } | undefined,
  ) {
    if (!this.brandingService) throw new BadRequestException('Serviço de branding indisponível');
    const slot = brandingAssetSlotSchema.safeParse(slotParam);
    if (!slot.success) {
      throw new BadRequestException('Tipo de imagem de branding inválido');
    }
    return this.brandingService.uploadAsset(tenant.id, storeId, user.id, slot.data, file);
  }

  @Delete(':storeId/branding/assets/:slot')
  @UseGuards(StoreGuard)
  @RequirePermissions(Permissions.STORE_SETTINGS_MANAGE)
  async removeBrandingAsset(
    @CurrentTenant() tenant: any,
    @CurrentUser() user: any,
    @Param('storeId', ParseUUIDPipe) storeId: string,
    @Param('slot') slotParam: string,
  ) {
    if (!this.brandingService) throw new BadRequestException('Serviço de branding indisponível');
    const slot = brandingAssetSlotSchema.safeParse(slotParam);
    if (!slot.success) {
      throw new BadRequestException('Tipo de imagem de branding inválido');
    }
    return this.brandingService.removeAsset(tenant.id, storeId, user.id, slot.data);
  }
}

import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Body,
  UseGuards,
  BadRequestException,
  ParseUUIDPipe,
} from '@nestjs/common';
import { StoresService } from './stores.service.js';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { CurrentTenant, CurrentUser } from '../../core/decorators/current-user.decorator.js';
import { createStoreSchema, updateStoreInputSchema } from '@saas/contracts';
import { Permissions } from '@saas/permissions';

@Controller('stores')
@UseGuards(AuthGuard, TenantGuard, PermissionsGuard)
export class StoresController {
  constructor(private readonly storesService: StoresService) {}

  @Get()
  @RequirePermissions(Permissions.STORE_VIEW)
  async list(@CurrentTenant() tenant: any, @CurrentUser() user: any) {
    return this.storesService.listByTenant(tenant.id, user.accessToken);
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
}

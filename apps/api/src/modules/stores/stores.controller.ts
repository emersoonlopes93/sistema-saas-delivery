import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { StoresService } from './stores.service.js';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { CurrentTenant, CurrentUser } from '../../core/decorators/current-user.decorator.js';
import { createStoreSchema } from '@saas/contracts';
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

  @Get(':id')
  @RequirePermissions(Permissions.STORE_VIEW)
  async findById(@CurrentTenant() tenant: any, @Param('id') storeId: string, @CurrentUser() user: any) {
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
      throw new BadRequestException({
        message: 'Dados de loja inválidos',
        errors: parseResult.error.flatten().fieldErrors,
      });
    }

    return this.storesService.create(tenant.id, user.id, parseResult.data);
  }
}

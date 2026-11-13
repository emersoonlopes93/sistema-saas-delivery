import {
  BadRequestException,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { customersQuerySchema } from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { CustomersService } from './customers.service.js';

@Controller('customers')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('catalog')
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Get()
  @RequirePermissions(Permissions.CUSTOMERS_VIEW)
  async list(
    @Req() req: any,
    @Query('limit') limit = '20',
    @Query('offset') offset = '0',
    @Query('search') search?: string,
    @Query('period') period = 'all',
    @Query('frequency') frequency = 'all',
  ) {
    const parsed = customersQuerySchema.safeParse({
      limit,
      offset,
      search,
      period,
      frequency,
    });

    if (!parsed.success) {
      throw new BadRequestException('Parâmetros de consulta de clientes inválidos');
    }

    return this.customers.listAdmin(req.tenant.id, req.store.id, parsed.data);
  }

  @Get(':id')
  @RequirePermissions(Permissions.CUSTOMERS_VIEW)
  async detail(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.customers.getDetail(req.tenant.id, req.store.id, id);
  }
}


import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  CreateSupplierSchema,
  ListSuppliersQuerySchema,
  UpdateSupplierSchema,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { SuppliersService } from './suppliers.service.js';

@Controller('inventory/suppliers')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('inventory')
export class SuppliersController {
  constructor(private readonly suppliers: SuppliersService) {}

  @Get()
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  list(
    @Req() req: any,
    @Query('search') search?: string,
    @Query('category') category?: string,
    @Query('activeOnly') activeOnly?: string,
  ) {
    const parsed = ListSuppliersQuerySchema.safeParse({ search, category, activeOnly });
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Filtro inválido.');
    }
    return this.suppliers.list(req.tenant.id, req.store.id, parsed.data);
  }

  @Get(':id')
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  getDetail(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.suppliers.getDetail(req.tenant.id, req.store.id, id);
  }

  @Post()
  @RequirePermissions(Permissions.INVENTORY_MANAGE)
  create(@Req() req: any, @Body() body: unknown) {
    const parsed = CreateSupplierSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Dados do fornecedor inválidos.');
    }
    return this.suppliers.create(req.tenant.id, req.user.id, parsed.data);
  }

  @Patch(':id')
  @RequirePermissions(Permissions.INVENTORY_MANAGE)
  update(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = UpdateSupplierSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Dados inválidos.');
    }
    return this.suppliers.update(req.tenant.id, id, parsed.data);
  }

  @Delete(':id')
  @RequirePermissions(Permissions.INVENTORY_MANAGE)
  remove(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.suppliers.remove(req.tenant.id, id);
  }
}

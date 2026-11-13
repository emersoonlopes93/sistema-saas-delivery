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
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  CreateIngredientSchema,
  ListIngredientsQuerySchema,
  ListInventoryMovementsQuerySchema,
  RecordInventoryMovementSchema,
  UpdateIngredientSchema,
  UpdateStoreIngredientMinQtySchema,
  UpdateStoreInventorySettingsSchema,
  UpsertRecipeSchema,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { InventoryService } from './inventory.service.js';

@Controller('inventory')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('inventory')
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get('overview')
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  async overview(@Req() req: any) {
    return this.inventory.getOverview(req.tenant.id, req.store.id);
  }

  @Patch('settings')
  @RequirePermissions(Permissions.INVENTORY_MANAGE)
  async updateSettings(@Req() req: any, @Body() body: unknown) {
    const parsed = UpdateStoreInventorySettingsSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Configuração inválida.');
    }
    return this.inventory.updateStoreSettings(req.tenant.id, req.store.id, parsed.data);
  }

  @Get('ingredients')
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  async listIngredients(
    @Req() req: any,
    @Query('search') search?: string,
    @Query('activeOnly') activeOnly?: string,
  ) {
    const parsed = ListIngredientsQuerySchema.safeParse({ search, activeOnly });
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Filtro inválido.');
    }
    return this.inventory.listIngredients(req.tenant.id, req.store.id, parsed.data);
  }

  @Post('ingredients')
  @RequirePermissions(Permissions.INVENTORY_MANAGE)
  async createIngredient(@Req() req: any, @Body() body: unknown) {
    const parsed = CreateIngredientSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Dados do ingrediente inválidos.');
    }
    return this.inventory.createIngredient(req.tenant.id, req.store.id, parsed.data);
  }

  @Patch('ingredients/:id')
  @RequirePermissions(Permissions.INVENTORY_MANAGE)
  async updateIngredient(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = UpdateIngredientSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Dados inválidos.');
    }
    return this.inventory.updateIngredient(req.tenant.id, req.store.id, id, parsed.data);
  }

  @Patch('ingredients/:id/min-qty')
  @RequirePermissions(Permissions.INVENTORY_ADJUST)
  async updateMinQty(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = UpdateStoreIngredientMinQtySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Estoque mínimo inválido.');
    }
    return this.inventory.updateStoreIngredientMinQty(req.tenant.id, req.store.id, id, parsed.data);
  }

  @Post('movements')
  @RequirePermissions(Permissions.INVENTORY_ADJUST)
  async recordMovement(@Req() req: any, @Body() body: unknown) {
    const parsed = RecordInventoryMovementSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Movimentação inválida.');
    }
    return this.inventory.recordMovement(
      req.tenant.id,
      req.store.id,
      req.user.id,
      parsed.data,
    );
  }

  @Get('movements')
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  async listMovements(
    @Req() req: any,
    @Query('ingredientId') ingredientId?: string,
    @Query('movementType') movementType?: string,
    @Query('orderId') orderId?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const parsed = ListInventoryMovementsQuerySchema.safeParse({
      ingredientId,
      movementType,
      orderId,
      limit,
      offset,
    });
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Filtros de histórico inválidos.');
    }
    return this.inventory.listMovements(req.tenant.id, req.store.id, parsed.data);
  }

  @Get('recipes')
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  async listRecipes(@Req() req: any) {
    return this.inventory.listRecipes(req.tenant.id);
  }

  @Put('recipes')
  @RequirePermissions(Permissions.INVENTORY_MANAGE)
  async upsertRecipe(@Req() req: any, @Body() body: unknown) {
    const parsed = UpsertRecipeSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Ficha técnica inválida.');
    }
    return this.inventory.upsertRecipe(req.tenant.id, parsed.data);
  }

  @Delete('recipes/:id')
  @RequirePermissions(Permissions.INVENTORY_MANAGE)
  async deleteRecipe(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.inventory.deleteRecipe(req.tenant.id, id);
  }
}


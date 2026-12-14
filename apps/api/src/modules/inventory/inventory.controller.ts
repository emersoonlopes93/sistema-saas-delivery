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
  CancelInventoryCountSessionSchema,
  CloseInventoryCountSessionSchema,
  CorrectInventoryValuationSchema,
  CreateIngredientSchema,
  CreateInventoryCountSessionSchema,
  ListIngredientsQuerySchema,
  ListInventoryMovementsQuerySchema,
  OpenInventoryStockSchema,
  RecordInventoryCountItemSchema,
  RecordInventoryMovementSchema,
  UpdateIngredientSchema,
  UpdateStoreIngredientMinQtySchema,
  UpdateStoreIngredientThresholdsSchema,
  UpdateStoreInventorySettingsSchema,
  UpsertPresentationSchema,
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
    if (parsed.data.opening) {
      return this.createIngredientWithOpening(req, parsed.data);
    }
    return this.inventory.createIngredient(req.tenant.id, req.store.id, req.user.id, parsed.data);
  }

  @Post('ingredients/with-opening')
  @RequirePermissions(Permissions.INVENTORY_MANAGE, Permissions.INVENTORY_ADJUST)
  async createIngredientWithOpeningEndpoint(@Req() req: any, @Body() body: unknown) {
    const parsed = CreateIngredientSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Dados do ingrediente inválidos.');
    }
    return this.inventory.createIngredient(req.tenant.id, req.store.id, req.user.id, parsed.data);
  }

  private async createIngredientWithOpening(req: any, data: ReturnType<typeof CreateIngredientSchema.parse>) {
    // Operação combinada exige também inventory:adjust além de inventory:manage
    const role = req.tenant?.role as string | undefined;
    const { hasPermission } = await import('@saas/permissions');
    if (!role || !hasPermission(role as any, Permissions.INVENTORY_ADJUST)) {
      const { ForbiddenException } = await import('@nestjs/common');
      throw new ForbiddenException('Permissão insuficiente. Requer: inventory:adjust');
    }
    return this.inventory.createIngredient(req.tenant.id, req.store.id, req.user.id, data);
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

  @Post('ingredients/:id/presentations')
  @RequirePermissions(Permissions.INVENTORY_MANAGE)
  async createPresentation(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = UpsertPresentationSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Apresentação inválida.');
    }
    return this.inventory.upsertPresentation(req.tenant.id, id, null, req.user.id, parsed.data);
  }

  @Patch('ingredients/:id/presentations/:presentationId')
  @RequirePermissions(Permissions.INVENTORY_MANAGE)
  async updatePresentation(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('presentationId', ParseUUIDPipe) presentationId: string,
    @Body() body: unknown,
  ) {
    const parsed = UpsertPresentationSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Apresentação inválida.');
    }
    return this.inventory.upsertPresentation(req.tenant.id, id, presentationId, req.user.id, parsed.data);
  }

  @Patch('ingredients/:id/presentations/:presentationId/status')
  @RequirePermissions(Permissions.INVENTORY_MANAGE)
  async setPresentationStatus(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('presentationId', ParseUUIDPipe) presentationId: string,
    @Body() body: { active?: boolean },
  ) {
    if (typeof body?.active !== 'boolean') {
      throw new BadRequestException('Informe o campo active (boolean).');
    }
    return this.inventory.setPresentationActive(req.tenant.id, id, presentationId, body.active);
  }

  @Post('ingredients/:id/opening')
  @RequirePermissions(Permissions.INVENTORY_ADJUST)
  async openStock(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = OpenInventoryStockSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Dados de abertura inválidos.');
    }
    return this.inventory.openStock(req.tenant.id, req.store.id, id, req.user.id, parsed.data);
  }

  @Post('ingredients/:id/valuation')
  @RequirePermissions(Permissions.INVENTORY_ADJUST)
  async correctValuation(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = CorrectInventoryValuationSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Dados de valorização inválidos.');
    }
    return this.inventory.correctValuation(req.tenant.id, req.store.id, id, req.user.id, parsed.data);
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

  @Patch('ingredients/:id/thresholds')
  @RequirePermissions(Permissions.INVENTORY_ADJUST)
  async updateThresholds(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = UpdateStoreIngredientThresholdsSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Parâmetros de reposição inválidos.');
    }
    return this.inventory.updateStoreIngredientThresholds(req.tenant.id, req.store.id, id, parsed.data);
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

  @Get('counts')
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  async listCountSessions(@Req() req: any) {
    return this.inventory.listCountSessions(req.tenant.id, req.store.id);
  }

  @Post('counts')
  @RequirePermissions(Permissions.INVENTORY_ADJUST)
  async createCountSession(@Req() req: any, @Body() body: unknown) {
    const parsed = CreateInventoryCountSessionSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Dados de inventário inválidos.');
    }
    return this.inventory.createCountSession(req.tenant.id, req.store.id, req.user.id, parsed.data);
  }

  @Get('counts/:sessionId')
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  async getCountSession(
    @Req() req: any,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
  ) {
    return this.inventory.getCountSession(req.tenant.id, req.store.id, sessionId);
  }

  @Put('counts/:sessionId/items/:ingredientId')
  @RequirePermissions(Permissions.INVENTORY_ADJUST)
  async recordCountItem(
    @Req() req: any,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Param('ingredientId', ParseUUIDPipe) ingredientId: string,
    @Body() body: unknown,
  ) {
    const parsed = RecordInventoryCountItemSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Contagem inválida.');
    }
    return this.inventory.recordCountItem(
      req.tenant.id,
      req.store.id,
      sessionId,
      ingredientId,
      req.user.id,
      parsed.data,
    );
  }

  @Post('counts/:sessionId/refresh')
  @RequirePermissions(Permissions.INVENTORY_ADJUST)
  async refreshCountSession(
    @Req() req: any,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
  ) {
    return this.inventory.refreshCountSession(req.tenant.id, req.store.id, sessionId, req.user.id);
  }

  @Post('counts/:sessionId/close')
  @RequirePermissions(Permissions.INVENTORY_ADJUST)
  async closeCountSession(
    @Req() req: any,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() body: unknown,
  ) {
    const parsed = CloseInventoryCountSessionSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Chave de idempotência obrigatória.');
    }
    return this.inventory.closeCountSession(
      req.tenant.id,
      req.store.id,
      sessionId,
      req.user.id,
      parsed.data,
    );
  }

  @Post('counts/:sessionId/cancel')
  @RequirePermissions(Permissions.INVENTORY_ADJUST)
  async cancelCountSession(
    @Req() req: any,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() body: unknown,
  ) {
    const parsed = CancelInventoryCountSessionSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Motivo inválido.');
    }
    return this.inventory.cancelCountSession(
      req.tenant.id,
      req.store.id,
      sessionId,
      req.user.id,
      parsed.data,
    );
  }

  @Get('recipes')
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  async listRecipes(@Req() req: any) {
    return this.inventory.listRecipes(req.tenant.id, req.store.id);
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

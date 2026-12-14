import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  CancelPurchaseDraftSchema,
  ConfirmPurchaseSchema,
  CorrectPurchaseSchema,
  ListPurchasesQuerySchema,
  PriceHistoryQuerySchema,
  SavePurchaseDraftSchema,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { PurchasesService } from './purchases.service.js';

@Controller('inventory/purchases')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('inventory')
export class PurchasesController {
  constructor(private readonly purchases: PurchasesService) {}

  @Get()
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  list(
    @Req() req: any,
    @Query('status') status?: string,
    @Query('supplierId') supplierId?: string,
    @Query('ingredientId') ingredientId?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('search') search?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const parsed = ListPurchasesQuerySchema.safeParse({
      status,
      supplierId,
      ingredientId,
      startDate,
      endDate,
      search,
      limit,
      offset,
    });
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Filtros de compra inválidos.');
    }
    return this.purchases.list(req.tenant.id, req.store.id, parsed.data);
  }

  @Get('price-history')
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  priceHistory(
    @Req() req: any,
    @Query('ingredientId') ingredientId?: string,
    @Query('supplierId') supplierId?: string,
    @Query('presentationId') presentationId?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
    @Query('limit') limit?: string,
  ) {
    const parsed = PriceHistoryQuerySchema.safeParse({
      ingredientId,
      supplierId,
      presentationId,
      startDate,
      endDate,
      limit,
    });
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Filtros de comparação inválidos.');
    }
    return this.purchases.getPriceHistoryAndComparison(req.tenant.id, req.store.id, parsed.data);
  }

  @Get(':id')
  @RequirePermissions(Permissions.INVENTORY_VIEW)
  getOne(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    return this.purchases.getOne(req.tenant.id, req.store.id, id);
  }

  @Post('draft')
  @RequirePermissions(Permissions.INVENTORY_ADJUST)
  saveDraft(@Req() req: any, @Body() body: unknown) {
    const parsed = SavePurchaseDraftSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Dados inválidos no rascunho da compra.');
    }
    return this.purchases.saveDraft(
      req.tenant.id,
      req.store.id,
      req.user.id,
      req.tenant?.role,
      parsed.data,
    );
  }

  @Post('confirm')
  @RequirePermissions(Permissions.INVENTORY_ADJUST)
  confirmDirect(@Req() req: any, @Body() body: unknown) {
    const parsed = ConfirmPurchaseSchema.safeParse(body);
    if (!parsed.success || !parsed.data.payload) {
      throw new BadRequestException(
        parsed.success
          ? 'Informe os itens da compra para confirmação direta.'
          : (parsed.error.issues[0]?.message ?? 'Dados de confirmação inválidos.'),
      );
    }
    return this.purchases.confirm(
      req.tenant.id,
      req.store.id,
      parsed.data.payload.purchaseId ?? null,
      req.user.id,
      req.tenant?.role,
      parsed.data,
    );
  }

  @Post(':id/confirm')
  @RequirePermissions(Permissions.INVENTORY_ADJUST)
  confirmDraft(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = ConfirmPurchaseSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Chave de confirmação inválida.');
    }
    return this.purchases.confirm(
      req.tenant.id,
      req.store.id,
      id,
      req.user.id,
      req.tenant?.role,
      parsed.data,
    );
  }

  @Post(':id/cancel')
  @RequirePermissions(Permissions.INVENTORY_ADJUST)
  cancelDraft(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = CancelPurchaseDraftSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Motivo inválido.');
    }
    return this.purchases.cancelDraft(req.tenant.id, req.store.id, id, req.user.id, parsed.data);
  }

  @Post(':id/correct')
  @RequirePermissions(Permissions.INVENTORY_ADJUST)
  correct(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = CorrectPurchaseSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Dados de correção inválidos.');
    }
    return this.purchases.correct(
      req.tenant.id,
      req.store.id,
      id,
      req.user.id,
      req.tenant?.role,
      parsed.data,
    );
  }
}

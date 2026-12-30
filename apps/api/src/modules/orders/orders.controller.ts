import { isOrderCursor, isOrderSourceFilter } from './order-source-filter.js';
import { BadRequestException, Body, Controller, Get, Header, Logger, Optional, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { checkoutInputSchema, dashboardQuerySchema, deliveryAddressAutocompleteQuerySchema, deliveryQuoteInputSchema, formatCheckoutZodError, merchantAfterSalesUpdateSchema, comboQuoteRequestSchema, orderEditInputSchema, orderEditPreviewInputSchema, orderStatusTransitionSchema, pizzaSelectionSchema, printDestinationEnum, printDocumentTypeEnum, updateOrderDeliveryOwnershipSchema, validateCouponInputSchema } from '@saas/contracts';
import { hasPermission, Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { getRequestContext } from '../../core/observability/request-context.js';
import { PublicRateGuard } from '../catalog/public-catalog.controller.js';
import { PixPaymentsService } from '../payments/pix-payments.service.js';
import { OrderEditingService } from './order-editing.service.js';
import { OrdersService } from './orders.service.js';

@Controller('public/menu/:tenantSlug/:storeSlug') @UseGuards(PublicRateGuard)
export class PublicOrdersController {
  private readonly logger = new Logger(PublicOrdersController.name);
  constructor(private readonly orders: OrdersService, @Optional() private readonly orderEditing?: OrderEditingService) {}
  @Get('checkout') checkout(@Param('tenantSlug') tenant: string, @Param('storeSlug') store: string) { return this.orders.checkoutConfig(tenant, store); }
  @Get('cep/:cep') lookupCep(@Param('tenantSlug') tenant: string, @Param('storeSlug') store: string, @Param('cep') cep: string) { return this.orders.lookupPublicCep(tenant, store, cep); }
  @Post('address-autocomplete') autocomplete(@Param('tenantSlug') tenant: string, @Param('storeSlug') store: string, @Body() body: unknown) { const parsed = deliveryAddressAutocompleteQuerySchema.safeParse(body); if (!parsed.success) throw new BadRequestException('Consulta de endereço inválida'); return this.orders.autocompletePublicDeliveryAddress(tenant, store, parsed.data); }
  @Post('delivery-quote') quote(@Param('tenantSlug') tenant: string, @Param('storeSlug') store: string, @Body() body: unknown) { const parsed = deliveryQuoteInputSchema.safeParse(body); if (!parsed.success) throw new BadRequestException('Endereço ou solicitação de cotação inválida'); return this.orders.quotePublicDelivery(tenant, store, parsed.data); }
  @Post('coupons/validate') validateCoupon(@Param('tenantSlug') tenant: string, @Param('storeSlug') store: string, @Body() body: unknown) { const parsed = validateCouponInputSchema.safeParse(body); if (!parsed.success) throw new BadRequestException('Dados inválidos para validar cupom'); return this.orders.validatePublicCoupon(tenant, store, parsed.data); }
  @Post('device-profile') @Header('Cache-Control', 'private, no-store')
  deviceProfile(@Param('tenantSlug') tenant: string, @Param('storeSlug') store: string, @Body() body: { token?: unknown; ticket?: unknown } | null) {
    return this.orders.publicDeviceProfile(tenant, store, body?.token, body?.ticket);
  }
  @Post('orders') @Header('Cache-Control', 'private, no-store') create(@Param('tenantSlug') tenant: string, @Param('storeSlug') store: string, @Body() body: unknown) {
    const ctx = getRequestContext();
    const requestId = ctx?.requestId ?? randomUUID();
    const correlationId = ctx?.correlationId ?? requestId;
    const parsed = checkoutInputSchema.safeParse(body);
    if (!parsed.success) {
      const paths = parsed.error.issues.map((i) => i.path.join('.') || i.code).join(', ');
      this.logger.warn(`Checkout validation failed [requestId=${requestId} correlationId=${correlationId}] store=${tenant}/${store} issues=[${paths}]`);
      throw new BadRequestException(formatCheckoutZodError(parsed.error));
    }
    return this.orders.createPublicOrder(tenant, store, parsed.data, undefined, requestId);
  }
}
@Controller('public/orders') @UseGuards(PublicRateGuard)
export class PublicOrderTrackingController {
  constructor(
    private readonly orders: OrdersService,
    @Optional() private readonly pixPayments?: PixPaymentsService,
  ) {}
  @Get(':token')
  @Header('Cache-Control', 'no-store')
  track(@Param('token', ParseUUIDPipe) token: string) { return this.orders.publicTracking(token); }
  @Get(':token/pix-charge') getPixCharge(@Param('token', ParseUUIDPipe) token: string) {
    if (!this.pixPayments) throw new BadRequestException('Pix online indisponível.');
    return this.pixPayments.getPublicOnlinePixCharge(token);
  }
  @Post(':token/pix-charge') createPixCharge(@Param('token', ParseUUIDPipe) token: string, @Body() body?: { payerEmail?: string; deviceSessionId?: unknown }) {
    if (!this.pixPayments) throw new BadRequestException('Pix online indisponível.');
    return this.pixPayments.createPublicOnlinePixCharge(token, body);
  }
}
@Controller('orders') @UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard) @RequireModule('catalog')
export class OrdersController {
  constructor(private readonly orders: OrdersService, @Optional() private readonly orderEditing?: OrderEditingService) {}
  @Get() @RequirePermissions(Permissions.ORDERS_VIEW) list(@Req() req: any, @Query('limit') limit = '20', @Query('offset') offset = '0', @Query('status') status?: string, @Query('fulfillment') fulfillment?: string, @Query('search') search?: string, @Query('active') active?: string, @Query('source') source?: string, @Query('beforeCreatedAt') beforeCreatedAt?: string, @Query('beforeId') beforeId?: string) { const take = Number(limit); const skip = Number(offset); if (!Number.isInteger(take) || take < 1 || take > 100 || !Number.isInteger(skip) || skip < 0) throw new BadRequestException('Paginação inválida'); if (status && !['pending','accepted','preparing','ready','dispatched','delivered','canceled'].includes(status)) throw new BadRequestException('Status inválido'); if (fulfillment && !['delivery','pickup'].includes(fulfillment)) throw new BadRequestException('Modalidade inválida'); if (active && active !== 'true' && active !== 'false') throw new BadRequestException('Filtro operacional inválido'); if (source !== undefined && !isOrderSourceFilter(source)) throw new BadRequestException('Origem inválida'); if ((beforeCreatedAt !== undefined || beforeId !== undefined) && (active !== 'true' || skip !== 0 || !isOrderCursor(beforeCreatedAt, beforeId))) throw new BadRequestException('Cursor invalido'); const canViewFinance = Boolean(req.tenant?.role && hasPermission(req.tenant.role, Permissions.FINANCE_VIEW)); return this.orders.listAdmin(req.tenant.id, req.store.id, { limit: take, offset: skip, status, fulfillment, search: search?.trim().slice(0, 160), activeOnly: active === 'true', source: isOrderSourceFilter(source) ? source : undefined, beforeCreatedAt, beforeId, canViewFinance }); }
  @Get('dashboard') @RequirePermissions(Permissions.ORDERS_VIEW, Permissions.STORE_SETTINGS_MANAGE) dashboard(@Req() req: any, @Query('period') period = '7d') { const parsed = dashboardQuerySchema.safeParse({ period }); if (!parsed.success) throw new BadRequestException('Período inválido'); return this.orders.dashboardMetrics(req.tenant.id, req.store.id, parsed.data.period); }
  @Get('settings') @RequirePermissions(Permissions.STORE_SETTINGS_MANAGE) settingsGet(@Req() req: any) { return this.orders.checkoutConfigByAdmin(req.tenant.id, req.store.id); }
  @Get('delivery-zones') @RequirePermissions(Permissions.STORE_SETTINGS_MANAGE) zones(@Req() req: any) { return this.orders.zones(req.tenant.id, req.store.id); }
  @Put('settings') @RequirePermissions(Permissions.STORE_SETTINGS_MANAGE) settings(@Req() req: any, @Body() body: Record<string, unknown>) { return this.orders.updateSettings(req.tenant.id, req.store.id, body); }
  @Post('delivery-zones') @RequirePermissions(Permissions.STORE_SETTINGS_MANAGE) zone(@Req() req: any, @Body() body: Record<string, unknown>) { return this.orders.addZone(req.tenant.id, req.store.id, body); }
  @Put('delivery-zones/:id') @RequirePermissions(Permissions.STORE_SETTINGS_MANAGE) updateZone(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown>) { return this.orders.updateZone(req.tenant.id, req.store.id, id, body); }
  @Patch(':id/status') @RequirePermissions(Permissions.ORDERS_UPDATE_STATUS) transition(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { const input = orderStatusTransitionSchema.safeParse(body); if (!input.success || input.data.nextStatus === 'canceled') throw new BadRequestException('Transição de pedido inválida'); return this.orders.transition(req.tenant.id, req.store.id, id, req.user.id, input.data); }
  @Patch(':id/delivery-ownership') @RequirePermissions(Permissions.ORDERS_UPDATE_STATUS) updateDeliveryOwnership(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { const input = updateOrderDeliveryOwnershipSchema.safeParse(body); if (!input.success) throw new BadRequestException('Definição de responsabilidade da entrega inválida'); return this.orders.updateDeliveryOwnership(req.tenant.id, req.store.id, id, req.user.id, input.data); }
  @Patch(':id/cancel') @RequirePermissions(Permissions.ORDERS_CANCEL) cancel(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { const input = orderStatusTransitionSchema.safeParse(body); if (!input.success || input.data.nextStatus !== 'canceled') throw new BadRequestException('Cancelamento inválido'); return this.orders.cancel(req.tenant.id, req.store.id, id, req.user.id, input.data); }
  @Get('after-sales') @RequirePermissions(Permissions.ORDERS_VIEW) listAfterSales(@Req() req: any, @Query('status') status?: string) { return this.orders.listStoreAfterSales(req.tenant.id, req.store.id, status); }
  @Patch('after-sales/:requestId') @RequirePermissions(Permissions.ORDERS_CANCEL) updateAfterSales(@Req() req: any, @Param('requestId', ParseUUIDPipe) requestId: string, @Body() body: unknown) { const input = merchantAfterSalesUpdateSchema.safeParse(body); if (!input.success) throw new BadRequestException(input.error.issues[0]?.message || 'Dados inválidos'); return this.orders.updateStoreAfterSales(req.tenant.id, req.store.id, requestId, req.user.id, input.data); }
  @Get('reviews') @RequirePermissions(Permissions.ORDERS_VIEW) listReviews(@Req() req: any) { return this.orders.listStoreReviews(req.tenant.id, req.store.id); }
  @Get('edit-catalog') @RequirePermissions(Permissions.ORDERS_EDIT) editCatalog(@Req() req: any) { if (!this.orderEditing) throw new BadRequestException('Edição de pedidos indisponível.'); return this.orderEditing.listEditCatalog(req.tenant.id, req.store.id); }
  @Get('edit-catalog/pizzas/:productId') @RequirePermissions(Permissions.ORDERS_EDIT) editPizzaDetail(@Req() req: any, @Param('productId', ParseUUIDPipe) productId: string) { if (!this.orderEditing) throw new BadRequestException('Edição de pedidos indisponível.'); return this.orderEditing.getEditPizzaDetail(req.tenant.id, req.store.id, productId); }
  @Post('edit-catalog/pizzas/:productId/quote') @RequirePermissions(Permissions.ORDERS_EDIT) editPizzaQuote(@Req() req: any, @Param('productId', ParseUUIDPipe) productId: string, @Body() body: unknown) { if (!this.orderEditing) throw new BadRequestException('Edição de pedidos indisponível.'); const parsed = pizzaSelectionSchema.safeParse(body); if (!parsed.success) throw new BadRequestException('Configuração de pizza inválida'); return this.orderEditing.quoteEditPizza(req.tenant.id, req.store.id, productId, parsed.data); }
  @Get('edit-catalog/combos/:productId') @RequirePermissions(Permissions.ORDERS_EDIT) editComboDetail(@Req() req: any, @Param('productId', ParseUUIDPipe) productId: string) { if (!this.orderEditing) throw new BadRequestException('Edição de pedidos indisponível.'); return this.orderEditing.getEditComboDetail(req.tenant.id, req.store.id, productId); }
  @Post('edit-catalog/combos/:productId/quote') @RequirePermissions(Permissions.ORDERS_EDIT) editComboQuote(@Req() req: any, @Param('productId', ParseUUIDPipe) productId: string, @Body() body: unknown) { if (!this.orderEditing) throw new BadRequestException('Edição de pedidos indisponível.'); const parsed = comboQuoteRequestSchema.safeParse(body); if (!parsed.success) throw new BadRequestException('Configuração de combo inválida'); return this.orderEditing.quoteEditCombo(req.tenant.id, req.store.id, productId, parsed.data); }
  @Post(':id/edit/preview') @RequirePermissions(Permissions.ORDERS_EDIT) previewEdit(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { if (!this.orderEditing) throw new BadRequestException('Edição de pedidos indisponível.'); const parsed = orderEditPreviewInputSchema.safeParse(body); if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message || 'Dados de edição inválidos'); return this.orderEditing.previewEdit(req.tenant.id, req.store.id, id, parsed.data); }
  @Post(':id/edit') @RequirePermissions(Permissions.ORDERS_EDIT) edit(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) { if (!this.orderEditing) throw new BadRequestException('Edição de pedidos indisponível.'); const parsed = orderEditInputSchema.safeParse(body); if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message || 'Dados de edição inválidos'); return this.orderEditing.editOrder(req.tenant.id, req.store.id, id, req.user.id, parsed.data); }
  @Get(':id/revisions') @RequirePermissions(Permissions.ORDERS_VIEW) revisions(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { if (!this.orderEditing) return { items: [] }; return this.orderEditing.listRevisions(req.tenant.id, req.store.id, id); }
  @Post(':id/reprint-edit') @RequirePermissions(Permissions.PRINTING_PRINT) reprintEdit(@Req() req: any, @Param('id', ParseUUIDPipe) id: string, @Body() body?: { revisionNumber?: number; destination?: string; documentType?: string; printerId?: string }) { if (!this.orderEditing) throw new BadRequestException('Impressão de alteração indisponível.'); const rev = typeof body?.revisionNumber === 'number' && Number.isInteger(body.revisionNumber) && body.revisionNumber > 0 ? body.revisionNumber : undefined; const dest = body?.destination !== undefined ? printDestinationEnum.safeParse(body.destination) : undefined; if (dest && !dest.success) throw new BadRequestException('Destino de impressão inválido'); const doc = body?.documentType !== undefined ? printDocumentTypeEnum.safeParse(body.documentType) : undefined; if (doc && !doc.success) throw new BadRequestException('Tipo de documento inválido'); return this.orderEditing.reprintEditedOrder(req.tenant.id, req.store.id, id, req.user.id, { revisionNumber: rev, destination: dest?.data, documentType: doc?.data, printerId: typeof body?.printerId === 'string' && body.printerId.trim() ? body.printerId.trim() : undefined }); }
  @Get(':id') @RequirePermissions(Permissions.ORDERS_VIEW) detail(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) { const canViewFinance = Boolean(req.tenant?.role && hasPermission(req.tenant.role, Permissions.FINANCE_VIEW)); const canViewAudit = Boolean(req.tenant?.role && hasPermission(req.tenant.role, Permissions.AUDIT_VIEW)); return this.orders.adminDetail(req.tenant.id, req.store.id, id, { canViewFinance, canViewAudit }); }
}

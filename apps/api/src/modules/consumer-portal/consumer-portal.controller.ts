import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Logger,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  authenticatedCheckoutInputSchema,
  claimGuestOrderSchema,
  consumerAddressInputSchema,
  consumerAfterSalesCreateSchema,
  consumerDeactivateAccountSchema,
  consumerProfileUpdateSchema,
  consumerReviewInputSchema,
  formatCheckoutZodError,
  validateCouponInputSchema,
} from '@saas/contracts';
import { randomUUID } from 'node:crypto';
import { PublicRateGuard } from '../catalog/public-catalog.controller.js';
import { getRequestContext } from '../../core/observability/request-context.js';
import { ConsumerAuthGuard } from './consumer-auth.guard.js';
import { ConsumerPortalService } from './consumer-portal.service.js';

@Controller('customer-portal')
@UseGuards(ConsumerAuthGuard, PublicRateGuard)
export class ConsumerPortalController {
  private readonly logger = new Logger(ConsumerPortalController.name);
  constructor(private readonly portal: ConsumerPortalService) {}

  @Get('me')
  @Header('Cache-Control', 'no-store')
  getMe(@Req() req: any) {
    return this.portal.getMe(req.consumer.id);
  }

  @Patch('me')
  @Header('Cache-Control', 'no-store')
  updateMe(@Req() req: any, @Body() body: unknown) {
    const parsed = consumerProfileUpdateSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || 'Dados de perfil inválidos');
    }
    return this.portal.updateMe(req.consumer.id, parsed.data);
  }

  @Post('me/deactivate')
  @Header('Cache-Control', 'no-store')
  deactivateMe(@Req() req: any, @Body() body?: unknown) {
    const parsed = consumerDeactivateAccountSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException('Parâmetros inválidos para encerramento de conta');
    }
    return this.portal.deactivateAccount(
      req.consumer.id,
      req.consumer.authUserId,
      req.consumer.accessToken,
      parsed.data.anonymize,
    );
  }

  @Get('addresses')
  @Header('Cache-Control', 'no-store')
  listAddresses(@Req() req: any) {
    return this.portal.listAddresses(req.consumer.id);
  }

  @Post('addresses')
  @Header('Cache-Control', 'no-store')
  createAddress(@Req() req: any, @Body() body: unknown) {
    const parsed = consumerAddressInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || 'Endereço inválido');
    }
    return this.portal.saveAddress(req.consumer.id, null, parsed.data);
  }

  @Patch('addresses/:addressId')
  @Header('Cache-Control', 'no-store')
  updateAddress(
    @Req() req: any,
    @Param('addressId', ParseUUIDPipe) addressId: string,
    @Body() body: unknown,
  ) {
    const parsed = consumerAddressInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || 'Endereço inválido');
    }
    return this.portal.saveAddress(req.consumer.id, addressId, parsed.data);
  }

  @Delete('addresses/:addressId')
  @Header('Cache-Control', 'no-store')
  deleteAddress(@Req() req: any, @Param('addressId', ParseUUIDPipe) addressId: string) {
    return this.portal.deleteAddress(req.consumer.id, addressId);
  }

  @Get('menu/:tenantSlug/:storeSlug/overview')
  @Header('Cache-Control', 'no-store')
  overview(
    @Req() req: any,
    @Param('tenantSlug') tenantSlug: string,
    @Param('storeSlug') storeSlug: string,
  ) {
    return this.portal.getStoreOverview(req.consumer.id, tenantSlug, storeSlug);
  }

  @Get('menu/:tenantSlug/:storeSlug/favorites')
  @Header('Cache-Control', 'no-store')
  listFavorites(
    @Req() req: any,
    @Param('tenantSlug') tenantSlug: string,
    @Param('storeSlug') storeSlug: string,
  ) {
    return this.portal.listFavorites(req.consumer.id, tenantSlug, storeSlug);
  }

  @Post('menu/:tenantSlug/:storeSlug/favorites/:productId')
  @Header('Cache-Control', 'no-store')
  addFavorite(
    @Req() req: any,
    @Param('tenantSlug') tenantSlug: string,
    @Param('storeSlug') storeSlug: string,
    @Param('productId', ParseUUIDPipe) productId: string,
  ) {
    return this.portal.addFavorite(req.consumer.id, tenantSlug, storeSlug, productId);
  }

  @Delete('menu/:tenantSlug/:storeSlug/favorites/:productId')
  @Header('Cache-Control', 'no-store')
  removeFavorite(
    @Req() req: any,
    @Param('tenantSlug') tenantSlug: string,
    @Param('storeSlug') storeSlug: string,
    @Param('productId', ParseUUIDPipe) productId: string,
  ) {
    return this.portal.removeFavorite(req.consumer.id, tenantSlug, storeSlug, productId);
  }

  @Get('menu/:tenantSlug/:storeSlug/orders')
  @Header('Cache-Control', 'no-store')
  listOrders(
    @Req() req: any,
    @Param('tenantSlug') tenantSlug: string,
    @Param('storeSlug') storeSlug: string,
  ) {
    return this.portal.listOrders(req.consumer.id, tenantSlug, storeSlug);
  }

  @Post('menu/:tenantSlug/:storeSlug/orders/claim')
  @Header('Cache-Control', 'no-store')
  claimOrder(
    @Req() req: any,
    @Param('tenantSlug') tenantSlug: string,
    @Param('storeSlug') storeSlug: string,
    @Body() body: unknown,
  ) {
    const parsed = claimGuestOrderSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || 'Dados de vínculo inválidos');
    }
    return this.portal.claimGuestOrder(req.consumer.id, tenantSlug, storeSlug, parsed.data);
  }

  @Get('menu/:tenantSlug/:storeSlug/orders/:orderId')
  @Header('Cache-Control', 'no-store')
  orderDetail(
    @Req() req: any,
    @Param('tenantSlug') tenantSlug: string,
    @Param('storeSlug') storeSlug: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.portal.getOrderDetail(req.consumer.id, tenantSlug, storeSlug, orderId);
  }

  @Post('menu/:tenantSlug/:storeSlug/orders/:orderId/rebuy')
  @Header('Cache-Control', 'no-store')
  rebuyOrder(
    @Req() req: any,
    @Param('tenantSlug') tenantSlug: string,
    @Param('storeSlug') storeSlug: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.portal.rebuyOrder(req.consumer.id, tenantSlug, storeSlug, orderId);
  }

  @Post('menu/:tenantSlug/:storeSlug/orders/:orderId/review')
  @Header('Cache-Control', 'no-store')
  createReview(
    @Req() req: any,
    @Param('tenantSlug') tenantSlug: string,
    @Param('storeSlug') storeSlug: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() body: unknown,
  ) {
    const parsed = consumerReviewInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || 'Avaliação inválida');
    }
    return this.portal.createReview(req.consumer.id, tenantSlug, storeSlug, orderId, parsed.data);
  }

  @Get('menu/:tenantSlug/:storeSlug/after-sales')
  @Header('Cache-Control', 'no-store')
  listAfterSales(
    @Req() req: any,
    @Param('tenantSlug') tenantSlug: string,
    @Param('storeSlug') storeSlug: string,
  ) {
    return this.portal.listAfterSales(req.consumer.id, tenantSlug, storeSlug);
  }

  @Post('menu/:tenantSlug/:storeSlug/after-sales')
  @Header('Cache-Control', 'no-store')
  createAfterSales(
    @Req() req: any,
    @Param('tenantSlug') tenantSlug: string,
    @Param('storeSlug') storeSlug: string,
    @Body() body: unknown,
  ) {
    const parsed = consumerAfterSalesCreateSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || 'Solicitação inválida');
    }
    return this.portal.createAfterSales(req.consumer.id, tenantSlug, storeSlug, parsed.data);
  }

  @Get('menu/:tenantSlug/:storeSlug/benefits')
  @Header('Cache-Control', 'no-store')
  getBenefits(
    @Req() req: any,
    @Param('tenantSlug') tenantSlug: string,
    @Param('storeSlug') storeSlug: string,
  ) {
    return this.portal.getBenefits(req.consumer.id, tenantSlug, storeSlug);
  }

  @Post('menu/:tenantSlug/:storeSlug/coupons/validate')
  @Header('Cache-Control', 'no-store')
  validateCoupon(
    @Req() req: any,
    @Param('tenantSlug') tenantSlug: string,
    @Param('storeSlug') storeSlug: string,
    @Body() body: unknown,
  ) {
    const parsed = validateCouponInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Dados inválidos para validar cupom');
    }
    return this.portal.validateCoupon(req.consumer.id, tenantSlug, storeSlug, parsed.data);
  }

  @Post('menu/:tenantSlug/:storeSlug/orders')
  @Header('Cache-Control', 'no-store')
  createAuthenticatedOrder(
    @Req() req: any,
    @Param('tenantSlug') tenantSlug: string,
    @Param('storeSlug') storeSlug: string,
    @Body() body: unknown,
  ) {
    const ctx = getRequestContext();
    const requestId = ctx?.requestId ?? randomUUID();
    const correlationId = ctx?.correlationId ?? requestId;
    const parsed = authenticatedCheckoutInputSchema.safeParse(body);
    if (!parsed.success) {
      const paths = parsed.error.issues.map((i) => i.path.join('.') || i.code).join(', ');
      this.logger.warn(
        `Authenticated checkout validation failed [requestId=${requestId} correlationId=${correlationId}] store=${tenantSlug}/${storeSlug} issues=[${paths}]`,
      );
      throw new BadRequestException(formatCheckoutZodError(parsed.error));
    }
    return this.portal.createAuthenticatedOrder(req.consumer.id, tenantSlug, storeSlug, parsed.data, requestId);
  }
}

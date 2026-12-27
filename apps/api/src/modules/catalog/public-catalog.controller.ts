import { BadRequestException, Body, CanActivate, Controller, ExecutionContext, Get, Header, HttpException, Injectable, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { comboQuoteRequestSchema, pricingRequestSchema, pizzaSelectionSchema } from '@saas/contracts';
import { PublicCatalogService } from './public-catalog.service.js';

/** Per-process fallback. A distributed edge limiter is required for multi-instance deployments. */
@Injectable()
export class PublicRateGuard implements CanActivate {
  private readonly buckets = new Map<string, { until: number; count: number }>();
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest(); const now = Date.now(); const ip = String(request.ip || request.socket?.remoteAddress || 'unknown');
    let bucket = this.buckets.get(ip);
    if (!bucket || bucket.until <= now) {
      if (this.buckets.size >= 10000) for (const [key, value] of this.buckets) if (value.until <= now) this.buckets.delete(key);
      if (this.buckets.size >= 10000 && !this.buckets.has(ip)) throw new HttpException('Muitas requisições', 429);
      bucket = { until: now + 60000, count: 0 }; this.buckets.set(ip, bucket);
    }
    if (++bucket.count > 120) throw new HttpException('Muitas requisições', 429);
    return true;
  }
}
@Controller('public/menu/:tenantSlug/:storeSlug')
@UseGuards(PublicRateGuard)
export class PublicCatalogController {
  constructor(private readonly publicCatalog: PublicCatalogService) {}
  @Get() @Header('Cache-Control', 'no-store') menu(@Param('tenantSlug') tenant: string, @Param('storeSlug') store: string, @Query('offset') offset = '0') {
    if (!/^\d{1,5}$/.test(offset) || Number(offset) > 10000) throw new BadRequestException('Página inválida');
    return this.publicCatalog.menu(tenant, store, Number(offset));
  }
  @Get('branding') @Header('Cache-Control', 'no-store') branding(@Param('tenantSlug') tenant: string, @Param('storeSlug') store: string) {
    return this.publicCatalog.branding(tenant, store);
  }
  @Get('products/:productId') @Header('Cache-Control', 'no-store') product(@Param('tenantSlug') tenant: string, @Param('storeSlug') store: string, @Param('productId', ParseUUIDPipe) id: string) { return this.publicCatalog.product(tenant, store, id); }
  @Post('products/:productId/price') @Header('Cache-Control', 'no-store') price(@Param('tenantSlug') tenant: string, @Param('storeSlug') store: string, @Param('productId', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const parsed = pricingRequestSchema.safeParse(body); if (!parsed.success) throw new BadRequestException('Seleção inválida');
    return this.publicCatalog.price(tenant, store, id, parsed.data.variantId, parsed.data.selections);
  }
  @Get('combos/:productId') @Header('Cache-Control', 'no-store') combo(@Param('tenantSlug') tenant: string, @Param('storeSlug') store: string, @Param('productId', ParseUUIDPipe) id: string) {
    return this.publicCatalog.combo(tenant, store, id);
  }
  @Get('pizzas/:productId') @Header('Cache-Control','no-store') pizza(@Param('tenantSlug') tenant:string,@Param('storeSlug') store:string,@Param('productId',ParseUUIDPipe) id:string) { return this.publicCatalog.pizza(tenant,store,id); }
  @Post('pizzas/:productId/price') @Header('Cache-Control','no-store') pizzaPrice(@Param('tenantSlug') tenant:string,@Param('storeSlug') store:string,@Param('productId',ParseUUIDPipe) id:string,@Body() body:unknown) {
    const input=pizzaSelectionSchema.safeParse(body); if(!input.success) throw new BadRequestException('Complete a configuração da pizza.');
    return this.publicCatalog.pizzaPrice(tenant,store,id,input.data);
  }
  @Post('combos/:productId/price') @Header('Cache-Control', 'no-store') comboPrice(@Param('tenantSlug') tenant: string, @Param('storeSlug') store: string, @Param('productId', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const parsed = comboQuoteRequestSchema.safeParse(body); if (!parsed.success) throw new BadRequestException('Seleção de combo inválida');
    return this.publicCatalog.comboPrice(tenant, store, id, parsed.data);
  }
}

@Controller('public/links')
@UseGuards(PublicRateGuard)
export class PublicLinksController {
  constructor(private readonly publicCatalog: PublicCatalogService) {}

  @Get('resolve/:publicSlug')
  @Header('Cache-Control', 'no-store')
  resolve(@Param('publicSlug') publicSlug: string) {
    return this.publicCatalog.resolvePublicSlug(publicSlug);
  }
}

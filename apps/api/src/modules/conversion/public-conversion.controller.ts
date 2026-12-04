import {
  BadRequestException,
  Body,
  CanActivate,
  Controller,
  ExecutionContext,
  Header,
  HttpException,
  Injectable,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { publicConversionEventsBatchSchema, publicRecommendationsRequestSchema } from '@saas/contracts';
import { ConversionService } from './conversion.service.js';

/**
 * Rate limit por IP + loja + ação para proteger rotas públicas de recomendação e telemetria.
 * Limite distribuído adicional na borda é recomendado para topologias multi-instância.
 */
@Injectable()
export class PublicConversionRateGuard implements CanActivate {
  private readonly buckets = new Map<string, { until: number; count: number }>();

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const now = Date.now();
    const ip = String(request.ip || request.socket?.remoteAddress || 'unknown');
    const tenantSlug = String(request.params?.tenantSlug ?? '');
    const storeSlug = String(request.params?.storeSlug ?? '');
    const url = String(request.url ?? '');
    const isEvents = url.endsWith('/events');
    const maxPerMinute = isEvents ? 60 : 120;
    const key = `${isEvents ? 'evt' : 'rec'}:${ip}:${tenantSlug}:${storeSlug}`;

    let bucket = this.buckets.get(key);
    if (!bucket || bucket.until <= now) {
      if (this.buckets.size >= 10_000) {
        for (const [k, v] of this.buckets) {
          if (v.until <= now) this.buckets.delete(k);
        }
      }
      if (this.buckets.size >= 10_000 && !this.buckets.has(key)) {
        throw new HttpException('Muitas requisições', 429);
      }
      bucket = { until: now + 60_000, count: 0 };
      this.buckets.set(key, bucket);
    }

    if (++bucket.count > maxPerMinute) {
      throw new HttpException('Muitas requisições', 429);
    }
    return true;
  }
}

@Controller('public/menu/:tenantSlug/:storeSlug/conversion')
@UseGuards(PublicConversionRateGuard)
export class PublicConversionController {
  constructor(private readonly conversion: ConversionService) {}

  @Post('recommendations')
  @Header('Cache-Control', 'no-store')
  recommendations(@Param('tenantSlug') tenantSlug: string, @Param('storeSlug') storeSlug: string, @Body() body: unknown) {
    const parsed = publicRecommendationsRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || 'Contexto de recomendação inválido');
    }
    return this.conversion.getPublicRecommendations(tenantSlug, storeSlug, parsed.data);
  }

  @Post('events')
  @Header('Cache-Control', 'no-store')
  events(@Param('tenantSlug') tenantSlug: string, @Param('storeSlug') storeSlug: string, @Body() body: unknown) {
    const parsed = publicConversionEventsBatchSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || 'Lote de telemetria inválido');
    }
    return this.conversion.ingestPublicEvents(tenantSlug, storeSlug, parsed.data);
  }
}

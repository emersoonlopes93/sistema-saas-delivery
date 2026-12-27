import {
  Controller,
  Post,
  Put,
  Get,
  Body,
  Param,
  Query,
  UseGuards,
  BadRequestException,
  CanActivate,
  ExecutionContext,
  HttpException,
  Injectable,
} from '@nestjs/common';
import { OnboardingService } from './onboarding.service.js';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { CurrentUser } from '../../core/decorators/current-user.decorator.js';
import {
  onboardingCompleteInputSchema,
  onboardingDraftSchema,
} from '@saas/contracts';
import { z } from 'zod';

const autocompleteQuerySchema = z.object({
  q: z.string().trim().min(3).max(160),
  city: z.string().trim().max(80).optional(),
  state: z.string().trim().max(2).optional(),
}).strict();

const geocodeBodySchema = z.object({
  street: z.string().trim().max(160).optional(),
  number: z.string().trim().max(30).optional(),
  neighborhood: z.string().trim().max(120).optional(),
  city: z.string().trim().max(80).optional(),
  state: z.string().trim().max(2).optional(),
  zipCode: z.string().trim().max(12).optional(),
}).strict();

@Injectable()
export class OnboardingGeoRateGuard implements CanActivate {
  private readonly buckets = new Map<string, { until: number; count: number }>();

  canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest();
    const key = String(req.user?.id ?? 'anon');
    const now = Date.now();
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.until <= now) {
      if (this.buckets.size >= 10000) {
        for (const [k, v] of this.buckets) {
          if (v.until <= now) this.buckets.delete(k);
        }
      }
      if (this.buckets.size >= 10000 && !this.buckets.has(key)) {
        throw new HttpException('Muitas solicitações de busca de endereço.', 429);
      }
      bucket = { until: now + 60000, count: 0 };
      this.buckets.set(key, bucket);
    }
    if (++bucket.count > 30) {
      throw new HttpException('Muitas solicitações de busca de endereço. Aguarde um instante.', 429);
    }
    return true;
  }
}

const publicLinkSlugQuerySchema = z.object({
  slug: z.string().max(120).optional().default(''),
}).strict();

@Injectable()
export class OnboardingPublicLinkRateGuard implements CanActivate {
  private readonly buckets = new Map<string, { until: number; count: number }>();

  canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest();
    const key = String(req.user?.id ?? 'anon');
    const now = Date.now();
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.until <= now) {
      if (this.buckets.size >= 10000) {
        for (const [k, v] of this.buckets) {
          if (v.until <= now) this.buckets.delete(k);
        }
      }
      if (this.buckets.size >= 10000 && !this.buckets.has(key)) {
        throw new HttpException('Muitas verificações de disponibilidade. Aguarde um instante.', 429);
      }
      bucket = { until: now + 60000, count: 0 };
      this.buckets.set(key, bucket);
    }
    if (++bucket.count > 60) {
      throw new HttpException('Muitas verificações de disponibilidade. Aguarde um instante.', 429);
    }
    return true;
  }
}

@Controller('onboarding')
@UseGuards(AuthGuard)
export class OnboardingController {
  constructor(private readonly onboardingService: OnboardingService) {}

  @Post()
  async setup(@CurrentUser() user: any, @Body() body: any) {
    const parseResult = onboardingCompleteInputSchema.safeParse(body);
    if (!parseResult.success) {
      throw new BadRequestException({
        message: 'Dados de onboarding inválidos',
        errors: parseResult.error.flatten().fieldErrors,
      });
    }

    return this.onboardingService.executeOnboarding(user.accessToken, parseResult.data, user.id);
  }

  @Get('draft')
  async getDraft(@CurrentUser() user: any) {
    return this.onboardingService.getDraft(user.id);
  }

  @Put('draft')
  async saveDraft(@CurrentUser() user: any, @Body() body: unknown) {
    const parsed = onboardingDraftSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Dados da configuração inválidos.');
    const { expectedUpdatedAt, ...draft } = parsed.data;
    return this.onboardingService.saveDraft(user.id, draft, expectedUpdatedAt ?? null);
  }

  @Get('public-link/availability')
  @UseGuards(OnboardingPublicLinkRateGuard)
  async checkPublicLinkAvailability(@CurrentUser() user: any, @Query() query: unknown) {
    const parsed = publicLinkSlugQuerySchema.safeParse(query);
    if (!parsed.success) {
      throw new BadRequestException('Informe um endereço válido para verificar a disponibilidade.');
    }
    return this.onboardingService.checkPublicLinkAvailability(user.id, parsed.data.slug);
  }

  @Get('cep/:cep')
  async lookupCep(@Param('cep') cep: string) {
    return this.onboardingService.lookupCep(cep);
  }

  @Get('address-autocomplete')
  @UseGuards(OnboardingGeoRateGuard)
  async autocompleteAddress(@CurrentUser() user: any, @Query() query: unknown) {
    const parsed = autocompleteQuerySchema.safeParse(query);
    if (!parsed.success) {
      throw new BadRequestException('Informe pelo menos 3 caracteres para pesquisar o endereço.');
    }
    return this.onboardingService.autocompleteAddress(user.id, parsed.data);
  }

  @Post('address-geocode')
  @UseGuards(OnboardingGeoRateGuard)
  async geocodeAddress(@CurrentUser() user: any, @Body() body: unknown) {
    const parsed = geocodeBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Endereço inválido para localização no mapa.');
    }
    return this.onboardingService.geocodeAddress(user.id, parsed.data);
  }

  @Get('user-tenants')
  async listUserTenants(@CurrentUser() user: any) {
    return this.onboardingService.getUserTenants(user.id, user.accessToken);
  }
}

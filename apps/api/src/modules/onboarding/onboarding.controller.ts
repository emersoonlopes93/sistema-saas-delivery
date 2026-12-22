import {
  Controller,
  Post,
  Put,
  Get,
  Body,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { OnboardingService } from './onboarding.service.js';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { CurrentUser } from '../../core/decorators/current-user.decorator.js';
import { onboardingInputSchema } from '@saas/contracts';
import { z } from 'zod';

const setupSchema = z.object({
  delivery: z.boolean(), pickup: z.boolean(), cash: z.boolean(), card: z.boolean(), pix: z.boolean(),
  days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  opening: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  closing: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  neighborhood: z.string().trim().max(100), feeCents: z.number().int().min(0).max(100000000),
}).strict().refine(v => (v.delivery || v.pickup) && (v.cash || v.card || v.pix) &&
  v.opening !== v.closing && (!v.delivery || v.neighborhood.length >= 2), 'Revise horários, modalidades, região e pagamentos.');

const draftSchema = z.object({
  step: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  tenantName: z.string().max(120), tenantSlug: z.string().max(120),
  storeName: z.string().max(120), storeSlug: z.string().max(120),
  storeCity: z.string().max(80), storeState: z.string().max(2),
  setup: setupSchema.optional(),
  expectedUpdatedAt: z.string().datetime({offset:true}).nullable().optional(),
}).strict();

@Controller('onboarding')
@UseGuards(AuthGuard)
export class OnboardingController {
  constructor(private readonly onboardingService: OnboardingService) {}

  @Post()
  async setup(@CurrentUser() user: any, @Body() body: any) {
    const parseResult = onboardingInputSchema.extend({ setup: setupSchema.optional() }).safeParse(body);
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
    const parsed = draftSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Dados da configuração inválidos.');
    const { expectedUpdatedAt, ...draft } = parsed.data;
    return this.onboardingService.saveDraft(user.id, draft, expectedUpdatedAt ?? null);
  }

  @Get('user-tenants')
  async listUserTenants(@CurrentUser() user: any) {
    return this.onboardingService.getUserTenants(user.id, user.accessToken);
  }
}

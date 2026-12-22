import {
  Controller,
  Post,
  Put,
  Get,
  Body,
  Param,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { OnboardingService } from './onboarding.service.js';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { CurrentUser } from '../../core/decorators/current-user.decorator.js';
import {
  onboardingCompleteInputSchema,
  onboardingDraftSchema,
} from '@saas/contracts';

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

  @Get('cep/:cep')
  async lookupCep(@Param('cep') cep: string) {
    return this.onboardingService.lookupCep(cep);
  }

  @Get('user-tenants')
  async listUserTenants(@CurrentUser() user: any) {
    return this.onboardingService.getUserTenants(user.id, user.accessToken);
  }
}

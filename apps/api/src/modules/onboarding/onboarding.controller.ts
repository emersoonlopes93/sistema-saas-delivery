import {
  Controller,
  Post,
  Get,
  Body,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';
import { OnboardingService } from './onboarding.service.js';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { CurrentUser } from '../../core/decorators/current-user.decorator.js';
import { onboardingInputSchema } from '@saas/contracts';

@Controller('onboarding')
@UseGuards(AuthGuard)
export class OnboardingController {
  constructor(private readonly onboardingService: OnboardingService) {}

  @Post()
  async setup(@CurrentUser() user: any, @Body() body: any) {
    const parseResult = onboardingInputSchema.safeParse(body);
    if (!parseResult.success) {
      throw new BadRequestException({
        message: 'Dados de onboarding inválidos',
        errors: parseResult.error.flatten().fieldErrors,
      });
    }

    return this.onboardingService.executeOnboarding(user.accessToken, parseResult.data, user.id);
  }

  @Get('user-tenants')
  async listUserTenants(@CurrentUser() user: any) {
    return this.onboardingService.getUserTenants(user.id, user.accessToken);
  }
}

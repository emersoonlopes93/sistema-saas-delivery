import { BadRequestException, Body, Controller, Header, Post, Req, UseGuards } from '@nestjs/common';
import {
  consumerForgotPasswordSchema,
  consumerLoginSchema,
  consumerLogoutSchema,
  consumerRefreshSchema,
  consumerRegisterSchema,
  consumerUpdatePasswordSchema,
  consumerVerifyCallbackSchema,
} from '@saas/contracts';
import { ConsumerAuthGuard, ConsumerAuthRateGuard } from './consumer-auth.guard.js';
import { ConsumerAuthService } from './consumer-auth.service.js';

@Controller('public/customer-auth')
@UseGuards(ConsumerAuthRateGuard)
export class ConsumerAuthController {
  constructor(private readonly consumerAuth: ConsumerAuthService) {}

  @Post('register')
  @Header('Cache-Control', 'no-store')
  register(@Body() body: unknown) {
    const parsed = consumerRegisterSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || 'Dados de cadastro inválidos');
    }
    return this.consumerAuth.register(parsed.data);
  }

  @Post('login')
  @Header('Cache-Control', 'no-store')
  login(@Body() body: unknown) {
    const parsed = consumerLoginSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || 'Dados de login inválidos');
    }
    return this.consumerAuth.login(parsed.data);
  }

  @Post('refresh')
  @Header('Cache-Control', 'no-store')
  refresh(@Body() body: unknown) {
    const parsed = consumerRefreshSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Refresh token inválido');
    }
    return this.consumerAuth.refresh(parsed.data);
  }

  @Post('forgot-password')
  @Header('Cache-Control', 'no-store')
  forgotPassword(@Body() body: unknown) {
    const parsed = consumerForgotPasswordSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || 'E-mail inválido');
    }
    return this.consumerAuth.forgotPassword(parsed.data);
  }

  @Post('verify-callback')
  @Header('Cache-Control', 'no-store')
  verifyCallback(@Body() body: unknown) {
    const parsed = consumerVerifyCallbackSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || 'Parâmetros de verificação inválidos');
    }
    return this.consumerAuth.verifyCallback(parsed.data);
  }

  @Post('update-password')
  @UseGuards(ConsumerAuthGuard)
  @Header('Cache-Control', 'no-store')
  updatePassword(@Req() req: any, @Body() body: unknown) {
    const parsed = consumerUpdatePasswordSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || 'Nova senha inválida');
    }
    return this.consumerAuth.updatePassword(req.consumer.authUserId, parsed.data);
  }

  @Post('logout')
  @UseGuards(ConsumerAuthGuard)
  @Header('Cache-Control', 'no-store')
  logout(@Req() req: any, @Body() body?: unknown) {
    const parsed = consumerLogoutSchema.safeParse(body ?? {});
    return this.consumerAuth.logout(
      req.consumer.id,
      req.consumer.accessToken,
      parsed.success ? parsed.data : { scope: 'local' },
    );
  }
}

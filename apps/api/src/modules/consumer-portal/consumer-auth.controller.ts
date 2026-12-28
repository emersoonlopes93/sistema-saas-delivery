import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Post,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  consumerForgotPasswordSchema,
  consumerJarCheckSchema,
  consumerLinkPhoneSendSchema,
  consumerLinkPhoneVerifySchema,
  consumerLoginSchema,
  consumerLogoutSchema,
  consumerPhoneOtpSendSchema,
  consumerPhoneOtpVerifySchema,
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

  @Post('jar-check')
  @Header('Cache-Control', 'no-store')
  jarCheck(@Body() body: unknown) {
    const parsed = consumerJarCheckSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Parâmetros de sessão inválidos');
    }
    return this.consumerAuth.verifyJarFence(
      parsed.data.jarId,
      parsed.data.jarGen,
      parsed.data.accessToken,
    );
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
    return this.consumerAuth.updatePassword(req.consumer, parsed.data);
  }

  @Post('logout')
  @UseGuards(ConsumerAuthGuard)
  @Header('Cache-Control', 'no-store')
  logout(@Req() req: any, @Body() body?: unknown) {
    const parsed = consumerLogoutSchema.safeParse(body ?? {});
    return this.consumerAuth.logout(
      req.consumer,
      parsed.success ? parsed.data : { scope: 'local' },
    );
  }

  @Get('phone/status')
  @Header('Cache-Control', 'no-store')
  phoneStatus(@Query('tenantSlug') tenantSlug?: string, @Query('storeSlug') storeSlug?: string) {
    return this.consumerAuth.getPhoneAuthStatus(tenantSlug, storeSlug);
  }

  @Post('phone/send-otp')
  @Header('Cache-Control', 'no-store')
  sendPhoneOtp(@Req() req: any, @Body() body: unknown) {
    const parsed = consumerPhoneOtpSendSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || 'Número de celular inválido');
    }
    const clientIp = String(req.ip || req.socket?.remoteAddress || 'unknown');
    return this.consumerAuth.sendPhoneOtp(parsed.data, clientIp);
  }

  @Post('phone/verify-otp')
  @Header('Cache-Control', 'no-store')
  verifyPhoneOtp(@Body() body: unknown) {
    const parsed = consumerPhoneOtpVerifySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || 'Código de verificação inválido');
    }
    return this.consumerAuth.verifyPhoneOtp(parsed.data);
  }

  @Post('phone/link/send-otp')
  @UseGuards(ConsumerAuthGuard)
  @Header('Cache-Control', 'no-store')
  sendLinkPhoneOtp(@Req() req: any, @Body() body: unknown) {
    const parsed = consumerLinkPhoneSendSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || 'Número de celular inválido');
    }
    const clientIp = String(req.ip || req.socket?.remoteAddress || 'unknown');
    return this.consumerAuth.sendLinkPhoneOtp(req.consumer, parsed.data, clientIp);
  }

  @Post('phone/link/verify-otp')
  @UseGuards(ConsumerAuthGuard)
  @Header('Cache-Control', 'no-store')
  verifyLinkPhoneOtp(@Req() req: any, @Body() body: unknown) {
    const rawBody = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
    const jarId = typeof rawBody.jarId === 'string' ? rawBody.jarId : null;
    const { jarId: _ignored, ...rest } = rawBody;
    const parsed = consumerLinkPhoneVerifySchema.safeParse(rest);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message || 'Código de verificação inválido');
    }
    return this.consumerAuth.verifyLinkPhoneOtp(req.consumer, parsed.data, jarId);
  }

  @Post('hooks/send-sms')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  sendSmsHook(@Req() req: any) {
    if (!Buffer.isBuffer(req.rawBody) || req.rawBody.length === 0 || req.rawBody.length > 32768) {
      throw new UnauthorizedException('Payload bruto do webhook ausente ou inválido.');
    }
    return this.consumerAuth.handleGotrueSendSmsHook(
      req.headers ?? {},
      req.rawBody.toString('utf8'),
    );
  }
}

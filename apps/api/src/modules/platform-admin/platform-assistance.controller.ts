import {
  Body,
  Controller,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { PlatformPermissions } from '@saas/contracts';
import {
  PlatformAuthGuard,
  type PlatformAuthenticatedUser,
} from '../../core/guards/platform-auth.guard.js';
import {
  PlatformPermissionsGuard,
  RequirePlatformPermissions,
  RequirePrivilegedMfa,
} from '../../core/guards/platform-permissions.guard.js';
import { PlatformAssistanceService } from './platform-assistance.service.js';

/**
 * Owner-only privileged lifecycle. This NEVER creates a merchant membership
 * or a merchant Supabase Auth session.
 */
@Controller('platform/assistance')
@UseGuards(PlatformAuthGuard, PlatformPermissionsGuard)
export class PlatformAssistanceOwnerController {
  constructor(private readonly assistance: PlatformAssistanceService) {}

  @Post('sessions')
  @RequirePlatformPermissions(PlatformPermissions.SUPPORT_ACCESS_APPROVE)
  @RequirePrivilegedMfa()
  @Header('Cache-Control', 'no-store')
  start(@Req() req: any, @Body() body: unknown) {
    return this.assistance.startOwnerReadOnly(
      req.platformUser as PlatformAuthenticatedUser,
      body,
      req.correlationId,
    );
  }

  @Post('sessions/:sessionId/revoke')
  @RequirePlatformPermissions(PlatformPermissions.SUPPORT_ACCESS_APPROVE)
  @RequirePrivilegedMfa()
  @Header('Cache-Control', 'no-store')
  revoke(
    @Req() req: any,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() body: unknown,
  ) {
    return this.assistance.revokeByOwner(
      req.platformUser as PlatformAuthenticatedUser,
      sessionId,
      body,
      req.correlationId,
    );
  }
}

/**
 * For server-to-server requests from the future merchant-web proxy.
 * An independent gateway secret is required, in addition to the one-time
 * handoff or opaque session token. No tenant endpoints are exposed here.
 */
@Controller('platform/assistance/gateway')
export class PlatformAssistanceGatewayController {
  constructor(private readonly assistance: PlatformAssistanceService) {}

  private authorize(req: any): void {
    this.assistance.verifyGatewaySecret(req.headers?.['x-assistance-gateway-secret']);
  }

  private sessionToken(req: any): string {
    const authorization = req.headers?.authorization;
    if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) {
      return '';
    }
    return authorization.slice(7);
  }

  @Post('exchange')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  exchange(@Req() req: any, @Body() body: unknown) {
    this.authorize(req);
    return this.assistance.exchangeFromGateway(body);
  }

  @Post('context')
  @Header('Cache-Control', 'no-store')
  context(@Req() req: any) {
    this.authorize(req);
    return this.assistance.contextFromGateway(this.sessionToken(req));
  }

  @Post('exit')
  @Header('Cache-Control', 'no-store')
  exit(@Req() req: any) {
    this.authorize(req);
    return this.assistance.exitFromGateway(this.sessionToken(req));
  }
}

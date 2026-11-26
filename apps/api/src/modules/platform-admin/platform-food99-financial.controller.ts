import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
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
import { PlatformFood99FinancialService } from './platform-food99-financial.service.js';

@Controller('platform/integrations/99food/financial')
@UseGuards(PlatformAuthGuard, PlatformPermissionsGuard)
@RequirePrivilegedMfa(true)
export class PlatformFood99FinancialController {
  constructor(private readonly service: PlatformFood99FinancialService) {}

  private actor(req: any): PlatformAuthenticatedUser {
    return req.platformUser as PlatformAuthenticatedUser;
  }

  @Get('connections')
  @RequirePlatformPermissions(PlatformPermissions.TENANTS_VIEW)
  listConnections(
    @Query('tenantId') tenantId?: string,
    @Query('onlyAuthorized') onlyAuthorized?: string,
  ) {
    return this.service.listConnections({
      tenantId: tenantId?.trim() || undefined,
      onlyAuthorized:
        onlyAuthorized === 'true' ? true : onlyAuthorized === 'false' ? false : undefined,
    });
  }

  @Get('connections/:connectionId/audit')
  @RequirePlatformPermissions(PlatformPermissions.AUDIT_VIEW)
  getConnectionAudit(@Param('connectionId', ParseUUIDPipe) connectionId: string) {
    return this.service.getConnectionAudit(connectionId);
  }

  @Post('connections/:connectionId/authorize')
  @RequirePlatformPermissions(PlatformPermissions.INTEGRATIONS_FINANCIAL_MANAGE)
  authorizeConnection(
    @Req() req: any,
    @Param('connectionId', ParseUUIDPipe) connectionId: string,
    @Body() body: unknown,
  ) {
    return this.service.authorizeConnection(this.actor(req), connectionId, body, req.correlationId);
  }

  @Post('connections/:connectionId/revoke')
  @RequirePlatformPermissions(PlatformPermissions.INTEGRATIONS_FINANCIAL_MANAGE)
  revokeConnection(
    @Req() req: any,
    @Param('connectionId', ParseUUIDPipe) connectionId: string,
    @Body() body: unknown,
  ) {
    return this.service.revokeConnection(this.actor(req), connectionId, body, req.correlationId);
  }

  @Post('connections/:connectionId/emergency-block')
  @RequirePlatformPermissions(PlatformPermissions.INTEGRATIONS_FINANCIAL_MANAGE)
  emergencyBlockConnection(
    @Req() req: any,
    @Param('connectionId', ParseUUIDPipe) connectionId: string,
    @Body() body: unknown,
  ) {
    return this.service.setEmergencyBlock(this.actor(req), connectionId, body, req.correlationId);
  }
}

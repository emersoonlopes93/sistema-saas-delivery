import {
  Body, Controller, Get, Header, Param, ParseUUIDPipe, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import { PlatformPermissions } from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import {
  PlatformAuthGuard, type PlatformAuthenticatedUser,
} from '../../core/guards/platform-auth.guard.js';
import {
  PlatformPermissionsGuard, RequirePlatformPermissions, RequirePrivilegedMfa,
} from '../../core/guards/platform-permissions.guard.js';
import { PlatformAssistedCatalogConsentService } from './platform-assisted-catalog-consent.service.js';

/** Platform owner can REQUEST, never approve a tenant's consent. */
@Controller('platform/assistance/catalog-consent')
@UseGuards(PlatformAuthGuard, PlatformPermissionsGuard)
export class PlatformCatalogConsentController {
  constructor(private readonly consent: PlatformAssistedCatalogConsentService) {}

  @Post('direct-sessions')
  @RequirePlatformPermissions(PlatformPermissions.SUPPORT_ACCESS_APPROVE)
  @RequirePrivilegedMfa()
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  startDirect(@Req() req: any, @Body() body: unknown) {
    return this.consent.startDirectSession(
      req.platformUser as PlatformAuthenticatedUser,
      body, req.headers['x-idempotency-key'], req.correlationId,
    );
  }

  @Post('requests')
  @RequirePlatformPermissions(PlatformPermissions.SUPPORT_ACCESS_APPROVE)
  @RequirePrivilegedMfa()
  @Header('Cache-Control', 'private, no-store')
  request(@Req() req: any, @Body() body: unknown) {
    return this.consent.request(
      req.platformUser as PlatformAuthenticatedUser,
      body, req.headers['x-idempotency-key'], req.correlationId,
    );
  }

  @Get('requests')
  @RequirePlatformPermissions(PlatformPermissions.SUPPORT_ACCESS_APPROVE)
  @RequirePrivilegedMfa()
  @Header('Cache-Control', 'private, no-store')
  list(@Req() req: any, @Query('status') status?: string) {
    return this.consent.listForPlatform(req.platformUser as PlatformAuthenticatedUser, status);
  }

  @Post('requests/:requestId/open')
  @RequirePlatformPermissions(PlatformPermissions.SUPPORT_ACCESS_APPROVE)
  @RequirePrivilegedMfa()
  @Header('Cache-Control', 'private, no-store')
  @Header('Referrer-Policy', 'no-referrer')
  open(@Req() req: any, @Param('requestId', ParseUUIDPipe) id: string) {
    return this.consent.openSession(req.platformUser as PlatformAuthenticatedUser, id, req.correlationId);
  }

  @Post('sessions/:sessionId/revoke')
  @RequirePlatformPermissions(PlatformPermissions.SUPPORT_ACCESS_APPROVE)
  @RequirePrivilegedMfa()
  @Header('Cache-Control', 'private, no-store')
  revokeSession(@Req() req: any, @Param('sessionId', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.consent.revokeSessionByOwner(req.platformUser as PlatformAuthenticatedUser, id, body, req.correlationId);
  }

  @Get('requests/:requestId/audit')
  @RequirePlatformPermissions(PlatformPermissions.SUPPORT_ACCESS_APPROVE)
  @RequirePrivilegedMfa()
  @Header('Cache-Control', 'private, no-store')
  audit(@Req() req: any, @Param('requestId', ParseUUIDPipe) id: string) {
    return this.consent.listAuditForPlatform(req.platformUser as PlatformAuthenticatedUser, id);
  }
}

/**
 * Tenant identity is ALWAYS the verified auth.uid() from AuthGuard + TenantGuard.
 * Never accept a tenant/approver id from a POST body or x-store-id bypass.
 * Approval is separate from Super Admin/platform authentication.
 */
@Controller('support/assistance/catalog-consent')
@UseGuards(AuthGuard, TenantGuard, PermissionsGuard)
export class TenantCatalogConsentController {
  constructor(private readonly consent: PlatformAssistedCatalogConsentService) {}

  @Get('requests')
  @RequirePermissions(Permissions.STORE_VIEW)
  @Header('Cache-Control', 'private, no-store')
  list(@Req() req: any, @Query('status') status?: string) {
    return this.consent.listForTenant(req.tenant.id, req.tenant.role, status);
  }

  @Post('requests/:requestId/decision')
  @RequirePermissions(Permissions.STORE_VIEW)
  @Header('Cache-Control', 'private, no-store')
  decide(@Req() req: any, @Param('requestId', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.consent.decide(req.tenant.id, req.user.id, req.tenant.role, id, body, req.correlationId);
  }

  @Post('requests/:requestId/revoke')
  @RequirePermissions(Permissions.STORE_VIEW)
  @Header('Cache-Control', 'private, no-store')
  revoke(@Req() req: any, @Param('requestId', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.consent.revoke(req.tenant.id, req.user.id, req.tenant.role, id, body, req.correlationId);
  }

  @Get('requests/:requestId/audit')
  @RequirePermissions(Permissions.STORE_VIEW)
  @Header('Cache-Control', 'private, no-store')
  audit(@Req() req: any, @Param('requestId', ParseUUIDPipe) id: string) {
    return this.consent.listAuditForTenant(req.tenant.id, req.tenant.role, id);
  }
}

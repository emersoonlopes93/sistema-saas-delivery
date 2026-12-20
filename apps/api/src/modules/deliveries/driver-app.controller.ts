import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { DriverAppService } from './driver-app.service.js';
import { FleetService } from './fleet.service.js';

/**
 * App do entregador (MVP-22). Usuário/loja/tenant derivam SEMPRE da sessão e memberships;
 * nada enviado pelo cliente autoriza por si só. Exige o módulo comercial `delivery_fleet`.
 */
@Controller('driver-app')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('catalog', 'delivery_fleet')
@RequirePermissions(Permissions.DELIVERIES_DRIVER_APP, Permissions.DELIVERIES_VIEW)
export class DriverAppController {
  constructor(private readonly app: DriverAppService) {}

  @Get('state')
  @Header('Cache-Control', 'no-store')
  state(@Req() req: any) {
    return this.app.getState(req.tenant.id, req.store.id, req.user.id, req.user.sessionId ?? null);
  }

  @Get('earnings')
  @Header('Cache-Control', 'no-store')
  earnings(@Req() req: any) {
    return this.app.getEarnings(req.tenant.id, req.store.id, req.user.id);
  }

  @Post('session/start')
  @Header('Cache-Control', 'no-store')
  start(@Req() req: any, @Body() body: unknown) {
    return this.app.startSession(req.tenant.id, req.store.id, req.user.id, req.user.sessionId ?? null, body);
  }

  @Post('session/heartbeat')
  @Header('Cache-Control', 'no-store')
  heartbeat(@Req() req: any, @Body() body: unknown) {
    return this.app.heartbeat(req.tenant.id, req.store.id, req.user.id, req.user.sessionId ?? null, body);
  }

  @Post('session/state')
  @Header('Cache-Control', 'no-store')
  setState(@Req() req: any, @Body() body: unknown) {
    return this.app.setSessionState(req.tenant.id, req.store.id, req.user.id, req.user.sessionId ?? null, body);
  }

  @Post('session/gps-consent')
  @Header('Cache-Control', 'no-store')
  gpsConsent(@Req() req: any, @Body() body: unknown) {
    return this.app.setGpsConsent(req.tenant.id, req.store.id, req.user.id, req.user.sessionId ?? null, body);
  }

  @Post('runs/:orderId/command')
  @Header('Cache-Control', 'no-store')
  command(@Req() req: any, @Param('orderId', ParseUUIDPipe) orderId: string, @Body() body: unknown) {
    return this.app.runCommand(req.tenant.id, req.store.id, req.user.id, req.user.sessionId ?? null, orderId, body);
  }

  @Post('location')
  @Header('Cache-Control', 'no-store')
  location(@Req() req: any, @Body() body: unknown) {
    return this.app.reportLocation(req.tenant.id, req.store.id, req.user.id, req.user.sessionId ?? null, body);
  }

  @Post('location/stop')
  @Header('Cache-Control', 'no-store')
  stopLocation(@Req() req: any, @Body() body: unknown) {
    return this.app.stopLocation(req.tenant.id, req.user.id, req.user.sessionId ?? null, body);
  }
}

/** Gestão de frota (MVP-20): presença, lote, sequência e resolução de ocorrências. */
@Controller('deliveries/fleet')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('catalog', 'delivery_fleet')
@RequirePermissions(Permissions.DELIVERIES_DISPATCH)
export class FleetController {
  constructor(private readonly fleet: FleetService) {}

  @Get('overview')
  @Header('Cache-Control', 'no-store')
  overview(@Req() req: any) {
    return this.fleet.overview(req.tenant.id, req.store.id);
  }

  @Get('drivers/:driverId/route')
  @Header('Cache-Control', 'no-store')
  route(@Req() req: any, @Param('driverId', ParseUUIDPipe) driverId: string) {
    return this.fleet.route(req.tenant.id, req.store.id, driverId);
  }

  @Post('batch-assign')
  batchAssign(@Req() req: any, @Body() body: unknown) {
    return this.fleet.batchAssign(req.tenant.id, req.store.id, req.user.id, body);
  }

  @Post('resequence')
  resequence(@Req() req: any, @Body() body: unknown) {
    return this.fleet.resequence(req.tenant.id, req.store.id, req.user.id, body);
  }

  @Post('orders/:orderId/resolve-exception')
  resolveException(
    @Req() req: any,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() body: unknown,
  ) {
    return this.fleet.resolveException(req.tenant.id, req.store.id, orderId, req.user.id, body);
  }
}

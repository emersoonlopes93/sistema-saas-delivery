import { BadRequestException, Body, Controller, Get, Headers, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { changeIFoodConnectionSchema, requestIFoodBindingSchema } from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { CurrentStore, CurrentTenant, CurrentUser } from '../../core/decorators/current-user.decorator.js';
import { IFoodConnectionsService } from './ifood-connections.service.js';

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new BadRequestException('IFOOD_INVALID_INPUT');
  return result.data;
}
function context(tenant: { id: string }, store: { id: string }, user: { id: string }) {
  return { tenantId: tenant.id, storeId: store.id, actorUserId: user.id };
}
const keySchema = z.string().uuid();

@Controller('integrations/ifood/connection')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, EntitlementsGuard, PermissionsGuard)
@RequireModule('integrations')
export class IFoodConnectionsController {
  constructor(private readonly connections: IFoodConnectionsService) {}

  @Get()
  @RequirePermissions(Permissions.INTEGRATIONS_VIEW)
  get(@CurrentTenant() tenant: any, @CurrentStore() store: any, @CurrentUser() user: any) {
    return this.connections.getConnection(context(tenant, store, user));
  }

  @Post('request')
  @RequirePermissions(Permissions.INTEGRATIONS_MANAGE)
  request(@CurrentTenant() tenant: any, @CurrentStore() store: any, @CurrentUser() user: any, @Body() body: unknown, @Headers('idempotency-key') key: unknown) {
    return this.connections.requestBinding(context(tenant, store, user), parse(requestIFoodBindingSchema, body), parse(keySchema, key));
  }

  @Post('disconnect')
  @RequirePermissions(Permissions.INTEGRATIONS_MANAGE)
  disconnect(@CurrentTenant() tenant: any, @CurrentStore() store: any, @CurrentUser() user: any, @Body() body: unknown, @Headers('idempotency-key') key: unknown) {
    return this.connections.changeConnection(context(tenant, store, user), 'disconnect', parse(changeIFoodConnectionSchema, body).expectedVersion, parse(keySchema, key));
  }

  @Post('revoke')
  @RequirePermissions(Permissions.INTEGRATIONS_MANAGE)
  revoke(@CurrentTenant() tenant: any, @CurrentStore() store: any, @CurrentUser() user: any, @Body() body: unknown, @Headers('idempotency-key') key: unknown) {
    return this.connections.changeConnection(context(tenant, store, user), 'revoke', parse(changeIFoodConnectionSchema, body).expectedVersion, parse(keySchema, key));
  }

  @Post('expire')
  @RequirePermissions(Permissions.INTEGRATIONS_MANAGE)
  expire(@CurrentTenant() tenant: any, @CurrentStore() store: any, @CurrentUser() user: any, @Body() body: unknown, @Headers('idempotency-key') key: unknown) {
    return this.connections.changeConnection(context(tenant, store, user), 'expire', parse(changeIFoodConnectionSchema, body).expectedVersion, parse(keySchema, key));
  }
}

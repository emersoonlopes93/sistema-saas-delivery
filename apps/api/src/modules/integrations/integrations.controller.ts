import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  bind99FoodShopSchema,
  integrationEventsQuerySchema,
  integrationMappingsQuerySchema,
  resolveUnmappedOrderItemSchema,
  simulate99FoodOrderSchema,
  start99FoodAuthorizationSchema,
  syncAvailabilitySchema,
  trigger99FoodPollSchema,
  update99FoodOperationalSettingsSchema,
  upsert99FoodConnectionSchema,
  upsertIntegrationProductMappingSchema,
  verify99FoodAuthorizationSchema,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { CurrentStore, CurrentTenant, CurrentUser } from '../../core/decorators/current-user.decorator.js';
import { IntegrationsService } from './integrations.service.js';

@Controller('integrations')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, EntitlementsGuard, PermissionsGuard)
@RequireModule('integrations')
export class IntegrationsController {
  constructor(private readonly integrations: IntegrationsService) {}

  @Get('overview')
  @RequirePermissions(Permissions.INTEGRATIONS_VIEW)
  async overview(@CurrentTenant() tenant: any, @CurrentStore() store: any) {
    return this.integrations.getOverview(tenant.id, store.id);
  }

  @Get('99food/connection')
  @RequirePermissions(Permissions.INTEGRATIONS_VIEW)
  async get99FoodConnection(@CurrentTenant() tenant: any, @CurrentStore() store: any) {
    return this.integrations.get99FoodConnection(tenant.id, store.id);
  }

  @Put('99food/connection')
  @RequirePermissions(Permissions.INTEGRATIONS_MANAGE)
  async upsert99FoodConnection(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Body() body: unknown,
  ) {
    const parsed = upsert99FoodConnectionSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Configuração da integração 99Food inválida',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.integrations.upsert99FoodConnection(tenant.id, store.id, user.id, parsed.data);
  }

  @Post('99food/disconnect')
  @RequirePermissions(Permissions.INTEGRATIONS_MANAGE)
  async disconnect99Food(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
  ) {
    return this.integrations.disconnect99Food(tenant.id, store.id, user.id);
  }

  @Post('99food/self-service/start')
  @RequirePermissions(Permissions.INTEGRATIONS_MANAGE)
  async start99FoodSelfService(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Body() body: unknown,
  ) {
    const parsed = start99FoodAuthorizationSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Parâmetros inválidos para iniciar conexão com a 99Food',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.integrations.start99FoodSelfService(tenant.id, store.id, user.id, parsed.data);
  }

  @Post('99food/self-service/verify')
  @RequirePermissions(Permissions.INTEGRATIONS_MANAGE)
  async verify99FoodSelfService(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Body() body: unknown,
  ) {
    const parsed = verify99FoodAuthorizationSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Parâmetros inválidos ao verificar autorização da 99Food',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.integrations.verify99FoodSelfService(tenant.id, store.id, user.id, parsed.data);
  }

  @Post('99food/self-service/bind')
  @RequirePermissions(Permissions.INTEGRATIONS_MANAGE)
  async bind99FoodSelfServiceShop(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Body() body: unknown,
  ) {
    const parsed = bind99FoodShopSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Seleção de loja 99Food inválida',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.integrations.bind99FoodSelfServiceShop(tenant.id, store.id, user.id, parsed.data);
  }

  @Post('99food/reconnect')
  @RequirePermissions(Permissions.INTEGRATIONS_MANAGE)
  async reconnect99Food(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
  ) {
    return this.integrations.reconnect99Food(tenant.id, store.id, user.id);
  }

  @Patch('99food/settings')
  @RequirePermissions(Permissions.INTEGRATIONS_MANAGE)
  async update99FoodSettings(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Body() body: unknown,
  ) {
    const parsed = update99FoodOperationalSettingsSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Configurações operacionais 99Food inválidas',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.integrations.update99FoodOperationalSettings(tenant.id, store.id, user.id, parsed.data);
  }

  @Post('99food/poll')
  @RequirePermissions(Permissions.INTEGRATIONS_SYNC)
  async trigger99FoodPoll(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Body() body: unknown,
  ) {
    const parsed = trigger99FoodPollSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Parâmetros de sincronização/polling inválidos',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.integrations.triggerPolling(tenant.id, store.id, user.id, parsed.data);
  }

  @Post('99food/simulate-order')
  @RequirePermissions(Permissions.INTEGRATIONS_SYNC)
  async simulate99FoodOrder(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Body() body: unknown,
  ) {
    const parsed = simulate99FoodOrderSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Dados da simulação 99Food inválidos',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.integrations.simulate99FoodOrder(tenant.id, store.id, user.id, parsed.data);
  }

  @Post('99food/availability')
  @RequirePermissions(Permissions.INTEGRATIONS_SYNC)
  async syncStoreAvailability(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Body() body: unknown,
  ) {
    const parsed = syncAvailabilitySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Dados de disponibilidade da loja inválidos',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.integrations.syncStoreAvailability(tenant.id, store.id, user.id, parsed.data);
  }

  @Get('mappings')
  @RequirePermissions(Permissions.INTEGRATIONS_VIEW)
  async listMappings(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @Query() query: Record<string, unknown>,
  ) {
    const parsed = integrationMappingsQuerySchema.safeParse(query);
    if (!parsed.success) {
      throw new BadRequestException('Filtros de mapeamento inválidos');
    }
    return this.integrations.listMappings(tenant.id, store.id, parsed.data);
  }

  @Post('mappings')
  @RequirePermissions(Permissions.INTEGRATIONS_MANAGE)
  async upsertMapping(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Body() body: unknown,
  ) {
    const parsed = upsertIntegrationProductMappingSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Dados do mapeamento inválidos',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.integrations.upsertMapping(tenant.id, store.id, user.id, parsed.data);
  }

  @Delete('mappings/:mappingId')
  @RequirePermissions(Permissions.INTEGRATIONS_MANAGE)
  async deleteMapping(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Param('mappingId', ParseUUIDPipe) mappingId: string,
  ) {
    return this.integrations.deleteMapping(tenant.id, store.id, user.id, mappingId);
  }

  @Get('events')
  @RequirePermissions(Permissions.INTEGRATIONS_VIEW)
  async listEvents(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @Query() query: Record<string, unknown>,
  ) {
    const parsed = integrationEventsQuerySchema.safeParse(query);
    if (!parsed.success) {
      throw new BadRequestException('Parâmetros de consulta de eventos inválidos');
    }
    return this.integrations.listEvents(tenant.id, store.id, parsed.data);
  }

  @Post('events/:eventId/reprocess')
  @RequirePermissions(Permissions.INTEGRATIONS_SYNC)
  async reprocessEvent(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Param('eventId', ParseUUIDPipe) eventId: string,
  ) {
    return this.integrations.reprocessEvent(tenant.id, store.id, user.id, eventId);
  }

  @Get('sync-jobs')
  @RequirePermissions(Permissions.INTEGRATIONS_VIEW)
  async listSyncJobs(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @Query() query: Record<string, unknown>,
  ) {
    const parsed = integrationEventsQuerySchema.safeParse(query);
    if (!parsed.success) {
      throw new BadRequestException('Parâmetros de consulta de fila inválidos');
    }
    return this.integrations.listSyncJobs(tenant.id, store.id, {
      provider: parsed.data.provider,
      limit: parsed.data.limit,
      offset: parsed.data.offset,
    });
  }

  @Post('sync-jobs/:jobId/retry')
  @RequirePermissions(Permissions.INTEGRATIONS_SYNC)
  async retrySyncJob(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Param('jobId', ParseUUIDPipe) jobId: string,
  ) {
    return this.integrations.retrySyncJob(tenant.id, store.id, user.id, jobId);
  }

  @Get('unmapped-items')
  @RequirePermissions(Permissions.INTEGRATIONS_VIEW)
  async listUnmappedItems(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @Query('orderId') orderId?: string,
  ) {
    const trimmedOrderId =
      typeof orderId === 'string' && orderId.trim().length > 0 ? orderId.trim() : undefined;
    if (
      trimmedOrderId &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmedOrderId)
    ) {
      throw new BadRequestException('Identificador de pedido inválido');
    }
    return this.integrations.listUnmappedOrderItems(tenant.id, store.id, trimmedOrderId);
  }

  @Post('unmapped-items/resolve')
  @RequirePermissions(Permissions.INTEGRATIONS_MANAGE)
  async resolveUnmappedItem(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Body() body: unknown,
  ) {
    const parsed = resolveUnmappedOrderItemSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Dados inválidos para resolver item do pedido',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.integrations.resolveUnmappedOrderItem(tenant.id, store.id, user.id, parsed.data);
  }
}


import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  nine9foodFinancialAuthorizationRequestSchema,
  nine9foodFinancialListQuerySchema,
  nine9foodFinancialSyncRequestSchema,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import {
  CurrentStore,
  CurrentTenant,
  CurrentUser,
} from '../../core/decorators/current-user.decorator.js';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { Food99FinancialReconciliationService } from './food99-financial-reconciliation.service.js';

@Controller('finance/marketplaces/99food')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, EntitlementsGuard, PermissionsGuard)
@RequireModule('finance')
export class Food99FinancialController {
  constructor(private readonly service: Food99FinancialReconciliationService) {}

  @Get('status')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  async getStatus(
    @CurrentTenant() tenant: { id: string },
    @CurrentStore() store: { id: string },
    @Query('connectionId') connectionId?: string,
  ) {
    return this.service.getStatus(tenant.id, store.id, connectionId);
  }

  @Get('reconciliation')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  async getReconciliation(
    @CurrentTenant() tenant: { id: string },
    @CurrentStore() store: { id: string },
    @Query() rawQuery: Record<string, unknown>,
  ) {
    const parsed = nine9foodFinancialListQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Parâmetros inválidos.');
    }
    return this.service.getReconciliation(tenant.id, store.id, parsed.data);
  }

  @Get('settlements/:id')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  async getSettlementDetail(
    @CurrentTenant() tenant: { id: string },
    @CurrentStore() store: { id: string },
    @Param('id', new ParseUUIDPipe()) settlementId: string,
  ) {
    return this.service.getSettlementDetail(tenant.id, store.id, settlementId);
  }

  @Get('sync-runs')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  async listSyncRuns(
    @CurrentTenant() tenant: { id: string },
    @CurrentStore() store: { id: string },
    @Query('limit') limit?: string,
  ) {
    const parsedLimit = limit ? Number(limit) : 20;
    return this.service.listSyncRuns(
      tenant.id,
      store.id,
      Number.isFinite(parsedLimit) ? parsedLimit : 20,
    );
  }

  @Put('connections/:connectionId/financial-authorization')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  async updateFinancialAuthorization(
    @CurrentTenant() tenant: { id: string },
    @CurrentStore() store: { id: string },
    @CurrentUser() user: { id: string },
    @Param('connectionId', new ParseUUIDPipe()) connectionId: string,
    @Body() body: unknown,
  ) {
    const parsed = nine9foodFinancialAuthorizationRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Payload inválido.');
    }
    return this.service.updateFinancialAuthorization(
      tenant.id,
      store.id,
      connectionId,
      parsed.data,
      user.id,
    );
  }

  @Post('sync')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  async enqueueManualSync(
    @CurrentTenant() tenant: { id: string },
    @CurrentStore() store: { id: string },
    @CurrentUser() user: { id: string },
    @Body() body: unknown,
  ) {
    const parsed = nine9foodFinancialSyncRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Payload inválido.');
    }
    return this.service.enqueueManualSync(tenant.id, store.id, parsed.data, user.id);
  }
}


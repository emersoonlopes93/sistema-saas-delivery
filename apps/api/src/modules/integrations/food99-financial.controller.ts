import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  confirmNine9FoodSettlementBankSchema,
  createNine9FoodBankAccountSchema,
  nine9FoodApiVsXlsxComparisonQuerySchema,
  nine9foodFinancialListQuerySchema,
  nine9foodFinancialPreferenceRequestSchema,
  nine9foodFinancialSyncRequestSchema,
  selfAuthorizeNine9FoodFinancialSchema,
  updateNine9FoodAutoSyncConfigSchema,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { CurrentStore, CurrentTenant, CurrentUser } from '../../core/decorators/current-user.decorator.js';
import { Food99FinancialReconciliationService } from './food99-financial-reconciliation.service.js';

@Controller('finance/marketplaces/99food')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, EntitlementsGuard, PermissionsGuard)
@RequireModule('finance', 'integrations')
export class Food99FinancialController {
  constructor(private readonly service: Food99FinancialReconciliationService) {}

  @Get('status')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  async status(@CurrentTenant() tenant: any, @CurrentStore() store: any) {
    return this.service.getStatus(tenant.id, store.id);
  }

  @Get('reconciliation')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  async reconciliation(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @Query() rawQuery: Record<string, unknown>,
  ) {
    const parsed = nine9foodFinancialListQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Parâmetros de filtro inválidos para conciliação 99Food.',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.service.getReconciliation(tenant.id, store.id, parsed.data);
  }

  @Get('comparison')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  async comparison(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @Query() rawQuery: Record<string, unknown>,
  ) {
    const parsed = nine9FoodApiVsXlsxComparisonQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Parâmetros inválidos para comparativo API × Planilha XLSX 99Food.',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.service.getApiVsXlsxComparison(tenant.id, store.id, parsed.data);
  }

  @Get('bills/:billId/revisions')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  async billRevisions(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @Param('billId', ParseUUIDPipe) billId: string,
  ) {
    return this.service.getBillRevisions(tenant.id, store.id, billId);
  }

  @Get('settlements/:settlementId')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  async settlementDetail(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @Param('settlementId', ParseUUIDPipe) settlementId: string,
  ) {
    return this.service.getSettlementDetail(tenant.id, store.id, settlementId);
  }

  @Get('bank-accounts')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  async listBankAccounts(@CurrentTenant() tenant: any, @CurrentStore() store: any) {
    return this.service.listBankAccounts(tenant.id, store.id);
  }

  @Post('bank-accounts')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  async createBankAccount(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Body() body: unknown,
  ) {
    const parsed = createNine9FoodBankAccountSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Dados inválidos para conta bancária de destino.',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.service.createBankAccount(tenant.id, store.id, user.id, parsed.data);
  }

  @Post('settlements/:settlementId/confirm-bank')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  async confirmSettlementBank(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Param('settlementId', ParseUUIDPipe) settlementId: string,
    @Headers('x-idempotency-key') headerIdempotencyKey: string | undefined,
    @Body() body: unknown,
  ) {
    const parsed = confirmNine9FoodSettlementBankSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Dados inválidos para confirmação bancária do repasse.',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.service.confirmSettlementBankReceipt(
      tenant.id,
      store.id,
      settlementId,
      user.id,
      parsed.data,
      headerIdempotencyKey,
    );
  }

  @Get('sync-runs')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  async listSyncRuns(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @Query('limit') rawLimit?: string,
  ) {
    const parsedLimit = rawLimit ? Number(rawLimit) : 20;
    const limit = Number.isFinite(parsedLimit) ? Math.min(Math.max(Math.trunc(parsedLimit), 1), 100) : 20;
    return this.service.listSyncRuns(tenant.id, store.id, limit);
  }

  @Put('connections/:connectionId/financial-preference')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  async updatePreference(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Param('connectionId', ParseUUIDPipe) connectionId: string,
    @Body() body: unknown,
  ) {
    const parsed = nine9foodFinancialPreferenceRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Preferência financeira da 99Food inválida.',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.service.updateFinancialPreference(
      tenant.id,
      store.id,
      connectionId,
      parsed.data,
      user.id,
    );
  }

  @Post('connections/:connectionId/self-authorize')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  async selfAuthorize(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Param('connectionId', ParseUUIDPipe) connectionId: string,
    @Body() body: unknown,
  ) {
    const parsed = selfAuthorizeNine9FoodFinancialSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Confirmação inválida para auto-autorização financeira da 99Food.',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.service.selfAuthorizeConnection(
      tenant.id,
      store.id,
      connectionId,
      user.id,
      parsed.data,
    );
  }

  @Put('connections/:connectionId/auto-sync-config')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  async updateAutoSyncConfig(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Param('connectionId', ParseUUIDPipe) connectionId: string,
    @Body() body: unknown,
  ) {
    const parsed = updateNine9FoodAutoSyncConfigSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Configuração inválida de sincronização automática 99Food.',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.service.updateAutoSyncConfig(
      tenant.id,
      store.id,
      connectionId,
      user.id,
      parsed.data,
    );
  }

  @Post('sync')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  async manualSync(
    @CurrentTenant() tenant: any,
    @CurrentStore() store: any,
    @CurrentUser() user: any,
    @Body() body: unknown,
  ) {
    const parsed = nine9foodFinancialSyncRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Solicitação de sincronização financeira 99Food inválida.',
        errors: parsed.error.flatten().fieldErrors,
      });
    }
    return this.service.enqueueManualSync(tenant.id, store.id, parsed.data, user.id);
  }
}

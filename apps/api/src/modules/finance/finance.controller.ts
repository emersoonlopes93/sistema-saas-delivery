import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  cancelFinanceItemSchema,
  createFinanceCategorySchema,
  createManualReceivableSchema,
  createPayableSchema,
  financePeriodQuerySchema,
  listPayablesQuerySchema,
  listReconciliationQuerySchema,
  listReceivablesQuerySchema,
  reconcileOrderPaymentSchema,
  settleManualReceivableSchema,
  settlePayableSchema,
  updateFinanceCategorySchema,
  updatePayableSchema,
} from '@saas/contracts';
import { hasPermission, Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { FinanceService } from './finance.service.js';
import {
  MarketplaceStatementsService,
  StatementAdapterKind,
  StatementProvider,
} from './marketplace-statements.service.js';
import { MAX_STATEMENT_FILE_BYTES } from './statement-file-validator.js';

function parseOrThrow<T>(schema: { safeParse: (d: unknown) => any }, data: unknown, msg: string): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new BadRequestException(parsed.error?.issues?.[0]?.message || msg);
  }
  return parsed.data as T;
}

@Controller('finance')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('finance')
export class FinanceController {
  constructor(
    private readonly financeService: FinanceService,
    private readonly marketplaceStatements: MarketplaceStatementsService,
  ) {}

  @Get('overview')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  getOverview(@Req() req: any, @Query() query: Record<string, unknown>) {
    const parsed = parseOrThrow(financePeriodQuerySchema, query, 'Parâmetros de período inválidos');
    const canViewEmployeeComp = hasPermission(req.tenant.role, Permissions.EMPLOYEES_COMPENSATION_VIEW);
    return this.financeService.getOverview(req.tenant.id, req.store.id, parsed as any, new Date(), { canViewEmployeeComp });
  }

  @Get('categories')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  listCategories(@Req() req: any) {
    return this.financeService.listCategories(req.tenant.id);
  }

  @Post('categories')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  createCategory(@Req() req: any, @Body() body: unknown) {
    const parsed = parseOrThrow(createFinanceCategorySchema, body, 'Dados da categoria inválidos');
    return this.financeService.createCategory(req.tenant.id, req.user.id, parsed as any);
  }

  @Patch('categories/:id')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  updateCategory(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(updateFinanceCategorySchema, body, 'Dados de atualização inválidos');
    return this.financeService.updateCategory(req.tenant.id, id, req.user.id, parsed as any);
  }

  @Get('payables')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  listPayables(@Req() req: any, @Query() query: Record<string, unknown>) {
    const parsed = parseOrThrow(listPayablesQuerySchema, query, 'Filtros de contas a pagar inválidos');
    const canViewEmployeeComp = hasPermission(req.tenant.role, Permissions.EMPLOYEES_COMPENSATION_VIEW);
    return this.financeService.listPayables(req.tenant.id, req.store.id, parsed as any, { canViewEmployeeComp });
  }

  @Get('payables/:id')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  getPayableDetail(@Req() req: any, @Param('id', ParseUUIDPipe) id: string) {
    const canViewEmployeeComp = hasPermission(req.tenant.role, Permissions.EMPLOYEES_COMPENSATION_VIEW);
    return this.financeService.getPayableDetail(req.tenant.id, req.store.id, id, { canViewEmployeeComp });
  }

  @Post('payables')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  createPayable(@Req() req: any, @Body() body: unknown) {
    const parsed = parseOrThrow(createPayableSchema, body, 'Dados da conta a pagar inválidos');
    return this.financeService.createPayable(req.tenant.id, req.store.id, req.user.id, parsed as any);
  }

  @Patch('payables/:id')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  updatePayable(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(updatePayableSchema, body, 'Dados de atualização inválidos');
    const canManageEmployeePayments = hasPermission(req.tenant.role, Permissions.EMPLOYEES_PAYMENTS_MANAGE);
    return this.financeService.updatePayable(req.tenant.id, req.store.id, id, req.user.id, parsed as any, { canManageEmployeePayments });
  }

  @Post('payables/:id/settle')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  settlePayable(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(settlePayableSchema, body, 'Dados de baixa inválidos');
    const canManageEmployeePayments = hasPermission(req.tenant.role, Permissions.EMPLOYEES_PAYMENTS_MANAGE);
    return this.financeService.settlePayable(req.tenant.id, req.store.id, id, req.user.id, parsed as any, { canManageEmployeePayments });
  }

  @Post('payables/:id/cancel')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  cancelPayable(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(cancelFinanceItemSchema, body, 'Motivo de cancelamento inválido');
    const canManageEmployeePayments = hasPermission(req.tenant.role, Permissions.EMPLOYEES_PAYMENTS_MANAGE);
    return this.financeService.cancelPayable(req.tenant.id, req.store.id, id, req.user.id, parsed as any, { canManageEmployeePayments });
  }

  @Get('receivables')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  listReceivables(@Req() req: any, @Query() query: Record<string, unknown>) {
    const parsed = parseOrThrow(listReceivablesQuerySchema, query, 'Filtros de recebíveis inválidos');
    return this.financeService.listReceivables(req.tenant.id, req.store.id, parsed as any);
  }

  @Post('receivables/manual')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  createManualReceivable(@Req() req: any, @Body() body: unknown) {
    const parsed = parseOrThrow(createManualReceivableSchema, body, 'Dados do recebível manual inválidos');
    return this.financeService.createManualReceivable(
      req.tenant.id,
      req.store.id,
      req.user.id,
      parsed as any,
    );
  }

  @Post('receivables/manual/:id/settle')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  settleManualReceivable(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(settleManualReceivableSchema, body, 'Dados de baixa inválidos');
    return this.financeService.settleManualReceivable(
      req.tenant.id,
      req.store.id,
      id,
      req.user.id,
      parsed as any,
    );
  }

  @Post('receivables/manual/:id/cancel')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  cancelManualReceivable(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(cancelFinanceItemSchema, body, 'Motivo de cancelamento inválido');
    return this.financeService.cancelManualReceivable(
      req.tenant.id,
      req.store.id,
      id,
      req.user.id,
      parsed as any,
    );
  }

  @Get('reconciliation')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  listReconciliation(@Req() req: any, @Query() query: Record<string, unknown>) {
    const parsed = parseOrThrow(listReconciliationQuerySchema, query, 'Filtros de conciliação inválidos');
    return this.financeService.listReconciliation(req.tenant.id, req.store.id, parsed as any);
  }

  @Post('reconciliation/orders/:orderId')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  reconcileOrder(
    @Req() req: any,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(reconcileOrderPaymentSchema, body, 'Dados de conciliação inválidos');
    return this.financeService.reconcileOrder(
      req.tenant.id,
      req.store.id,
      orderId,
      req.user.id,
      parsed as any,
    );
  }

  @Get('cash-flow')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  getCashFlow(@Req() req: any, @Query() query: Record<string, unknown>) {
    const parsed = parseOrThrow(financePeriodQuerySchema, query, 'Parâmetros de período inválidos');
    const canViewEmployeeComp = hasPermission(req.tenant.role, Permissions.EMPLOYEES_COMPENSATION_VIEW);
    return this.financeService.getCashFlow(req.tenant.id, req.store.id, parsed as any, new Date(), { canViewEmployeeComp });
  }

  @Get('dre')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  getDre(@Req() req: any, @Query() query: Record<string, unknown>) {
    const parsed = parseOrThrow(financePeriodQuerySchema, query, 'Parâmetros de período inválidos');
    return this.financeService.getDre(req.tenant.id, req.store.id, parsed as any);
  }

  @Get('marketplace-statements')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  listMarketplaceStatements(@Req() req: any, @Query('limit') limitRaw?: string, @Query('offset') offsetRaw?: string) {
    const limit = limitRaw === undefined ? 25 : Number(limitRaw);
    const offset = offsetRaw === undefined ? 0 : Number(offsetRaw);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0) {
      throw new BadRequestException('Paginação inválida.');
    }
    return this.marketplaceStatements.listMarketplaceStatements(req.tenant.id, req.store.id, limit, offset);
  }

  @Get('marketplace-statements/sessions/:id')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  getMarketplaceImportSessionStatus(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.marketplaceStatements.getImportSessionStatus(
      req.tenant.id,
      req.store.id,
      req.user.id,
      id,
    );
  }

  @Get('marketplace-statements/:id')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  getMarketplaceStatementDetail(
    @Req() req: any,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('limit') limitRaw?: string,
    @Query('offset') offsetRaw?: string,
  ) {
    const limit = limitRaw === undefined ? 25 : Number(limitRaw);
    const offset = offsetRaw === undefined ? 0 : Number(offsetRaw);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0) {
      throw new BadRequestException('Paginação inválida.');
    }
    return this.marketplaceStatements.getMarketplaceStatementDetail(
      req.tenant.id,
      req.store.id,
      id,
      limit,
      offset,
    );
  }

  @Post('marketplace-statements/validate-file')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_STATEMENT_FILE_BYTES, files: 1 } }),
  )
  validateMarketplaceStatementFile(
    @Body() body: Record<string, unknown>,
    @UploadedFile() file?: { buffer?: Buffer; originalname?: string; mimetype?: string; size?: number },
  ) {
    const provider = body?.provider === 'ifood' ? 'ifood' : '99food';
    const adapterKind: StatementAdapterKind =
      body?.adapterKind === '99food_csv'
        ? '99food_csv'
        : body?.adapterKind === 'canonical_statement_v1'
          ? 'canonical_statement_v1'
          : '99food_xlsx';
    return this.marketplaceStatements.validateUploadedStatementFile(
      provider as StatementProvider,
      adapterKind,
      file,
    );
  }

  @Post('marketplace-statements/99food-xlsx/preview')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_STATEMENT_FILE_BYTES, files: 1 } }),
  )
  previewNinetyNineFoodXlsx(
    @Req() req: any,
    @UploadedFile() file?: { buffer?: Buffer; originalname?: string; mimetype?: string; size?: number },
  ) {
    return this.marketplaceStatements.previewNinetyNineFoodXlsxUpload(
      req.tenant.id,
      req.store.id,
      req.user.id,
      file,
    );
  }

  @Post('marketplace-statements/preview')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  previewMarketplaceStatement(@Req() req: any, @Body() body: unknown) {
    return this.marketplaceStatements.previewFromHttpRequest(
      req.tenant.id,
      req.store.id,
      req.user.id,
      body,
    );
  }

  @Post('marketplace-statements/confirm')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  confirmMarketplaceStatement(@Req() req: any, @Body() body: unknown) {
    return this.marketplaceStatements.confirmFromHttpRequest(
      req.tenant.id,
      req.store.id,
      req.user.id,
      body,
    );
  }
}


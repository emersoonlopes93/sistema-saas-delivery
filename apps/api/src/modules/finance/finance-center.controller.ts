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
  UseGuards,
} from '@nestjs/common';
import {
  courierDeliverySettlementSchema,
  createDriverPayoutSchema,
  createFinancialAccountSchema,
  createFinancialManualMovementSchema,
  createFinancialTransferSchema,
  profitabilityQuerySchema,
  reconcileFinancialAccountSchema,
  reverseLedgerTransactionSchema,
  updateFinancialAccountSchema,
  upsertOrderPaymentAllocationsSchema,
  upsertReceiptRoutingRuleSchema,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { z } from 'zod';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { FinanceLedgerService } from './finance-ledger.service.js';
import { FinanceRoutingService } from './finance-routing.service.js';
import { OrderProjectionAndProfitabilityService } from './order-projection-and-profitability.service.js';

function parseOrThrow<T>(schema: { safeParse: (d: unknown) => any }, data: unknown, msg: string): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new BadRequestException(parsed.error?.issues?.[0]?.message || msg);
  }
  return parsed.data as T;
}

const resolveRoutingIssueSchema = z
  .object({
    accountId: z.string().uuid('Conta de destino inválida'),
  })
  .strict();

@Controller('finance')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('finance')
export class FinanceCenterController {
  constructor(
    private readonly ledgerService: FinanceLedgerService,
    private readonly routingService: FinanceRoutingService,
    private readonly profitabilityService: OrderProjectionAndProfitabilityService,
  ) {}

  // ===========================================================================
  // Contas, Caixas, Carteiras e Saldos
  // ===========================================================================

  @Get('accounts')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  listAccounts(@Req() req: any, @Query('includeArchived') includeArchived?: string) {
    return this.ledgerService.listAccounts(
      req.tenant.id,
      req.store.id,
      includeArchived === 'true',
    );
  }

  @Post('accounts')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  createAccount(@Req() req: any, @Body() body: unknown) {
    const parsed = parseOrThrow(
      createFinancialAccountSchema,
      body,
      'Dados inválidos para criação de conta financeira.',
    );
    return this.ledgerService.createAccount(req.tenant.id, req.store.id, req.user.id, parsed as any);
  }

  @Patch('accounts/:accountId')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  updateAccount(
    @Req() req: any,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(
      updateFinancialAccountSchema,
      body,
      'Dados inválidos para atualização da conta financeira.',
    );
    return this.ledgerService.updateAccount(req.tenant.id, req.store.id, accountId, parsed as any);
  }

  @Get('accounts/:accountId/statement')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  getAccountStatement(
    @Req() req: any,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Query('limit') rawLimit?: string,
    @Query('offset') rawOffset?: string,
  ) {
    const limit = rawLimit ? Number(rawLimit) : 50;
    const offset = rawOffset ? Number(rawOffset) : 0;
    return this.ledgerService.getAccountStatement(
      req.tenant.id,
      req.store.id,
      accountId,
      Number.isFinite(limit) ? limit : 50,
      Number.isFinite(offset) ? offset : 0,
    );
  }

  @Post('accounts/:accountId/reconcile')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  reconcileAccount(
    @Req() req: any,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(
      reconcileFinancialAccountSchema,
      body,
      'Dados inválidos para conciliação de conta.',
    );
    return this.ledgerService.reconcileAccountStatement(
      req.tenant.id,
      req.store.id,
      req.user.id,
      accountId,
      parsed as any,
    );
  }

  // ===========================================================================
  // Ledger Centralizado, Transferências, Estornos e Migração Segura
  // ===========================================================================

  @Post('ledger/transfers')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  postTransfer(@Req() req: any, @Body() body: unknown) {
    const parsed = parseOrThrow(
      createFinancialTransferSchema,
      body,
      'Dados inválidos para transferência entre contas.',
    );
    return this.ledgerService.postTransfer(req.tenant.id, req.store.id, req.user.id, parsed as any);
  }

  @Post('ledger/movements')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  postManualMovement(@Req() req: any, @Body() body: unknown) {
    const parsed = parseOrThrow(
      createFinancialManualMovementSchema,
      body,
      'Dados inválidos para movimentação no ledger.',
    );
    return this.ledgerService.postManualMovement(
      req.tenant.id,
      req.store.id,
      req.user.id,
      parsed as any,
    );
  }

  @Post('ledger/transactions/:transactionId/reverse')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  reverseTransaction(
    @Req() req: any,
    @Param('transactionId', ParseUUIDPipe) transactionId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(
      reverseLedgerTransactionSchema,
      body,
      'Justificativa obrigatória para estorno.',
    );
    return this.ledgerService.reverseTransaction(
      req.tenant.id,
      req.store.id,
      req.user.id,
      transactionId,
      parsed as any,
    );
  }

  @Get('ledger/backfill-preview')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  previewBackfill(@Req() req: any) {
    return this.ledgerService.previewBackfill(req.tenant.id, req.store.id);
  }

  @Post('ledger/shadow-reconcile')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  runShadowReconcile(@Req() req: any) {
    return this.ledgerService.previewBackfill(req.tenant.id, req.store.id, req.user.id, true);
  }

  @Get('ledger/rollout-policy')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  getRolloutPolicy(@Req() req: any) {
    return this.ledgerService.getRolloutPolicy(req.tenant.id, req.store.id);
  }

  @Post('ledger/rollout-policy')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  updateRolloutPolicy(@Req() req: any, @Body() body: unknown) {
    const schema = z
      .object({
        ledgerPostingEnabled: z.boolean(),
        allowNegativeCashBalance: z.boolean().optional(),
        notes: z.string().trim().max(500).optional().nullable(),
      })
      .strict();
    const parsed = parseOrThrow<{
      ledgerPostingEnabled: boolean;
      allowNegativeCashBalance?: boolean;
      notes?: string | null;
    }>(schema, body, 'Política de ativação do ledger inválida.');
    return this.ledgerService.updateRolloutPolicy(req.tenant.id, req.store.id, req.user.id, parsed);
  }

  @Post('ledger/outbox/retry')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  retryOutbox(@Req() req: any) {
    return this.ledgerService.retryPendingOutbox(req.tenant.id, req.store.id);
  }

  @Post('ledger/opening')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  confirmOpening(@Req() req: any, @Body() body: unknown) {
    const schema = z
      .object({
        cutoffAt: z.string().datetime(),
        cutoffTimezone: z.string().trim().min(3).max(80).optional(),
        openingEvidenceRef: z.string().trim().max(200).optional().nullable(),
        openingNotes: z.string().trim().max(500).optional().nullable(),
        activatePosting: z.boolean().optional(),
        allowNegativeCashBalance: z.boolean().optional(),
        balances: z
          .array(
            z
              .object({
                accountId: z.string().uuid(),
                balanceBucket: z.enum(['available', 'projected', 'in_transit', 'blocked']),
                openingBalanceCents: z.number().int(),
                evidenceRef: z.string().trim().max(200).optional().nullable(),
                notes: z.string().trim().max(500).optional().nullable(),
              })
              .strict(),
          )
          .max(100),
      })
      .strict();
    const parsed = parseOrThrow<{
      cutoffAt: string;
      cutoffTimezone?: string;
      openingEvidenceRef?: string | null;
      openingNotes?: string | null;
      activatePosting?: boolean;
      allowNegativeCashBalance?: boolean;
      balances: Array<{
        accountId: string;
        balanceBucket: 'available' | 'projected' | 'in_transit' | 'blocked';
        openingBalanceCents: number;
        evidenceRef?: string | null;
        notes?: string | null;
      }>;
    }>(schema, body, 'Dados de abertura financeira inválidos.');
    return this.ledgerService.confirmFinancialOpening(req.tenant.id, req.store.id, req.user.id, parsed);
  }

  // ===========================================================================
  // Roteamento Automático, Pagamentos Divididos e Entregas Próprias
  // ===========================================================================

  @Get('routing/rules')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  listRoutingRules(@Req() req: any) {
    return this.routingService.listRules(req.tenant.id, req.store.id);
  }

  @Post('routing/rules')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  upsertRoutingRule(@Req() req: any, @Body() body: unknown) {
    const parsed = parseOrThrow(
      upsertReceiptRoutingRuleSchema,
      body,
      'Regra de roteamento inválida.',
    );
    return this.routingService.upsertRule(req.tenant.id, req.store.id, req.user.id, parsed as any);
  }

  @Get('routing/issues')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  listRoutingIssues(
    @Req() req: any,
    @Query('status') status: 'open' | 'resolved' | 'ignored' | 'all' = 'open',
  ) {
    return this.routingService.listRoutingIssues(req.tenant.id, req.store.id, status);
  }

  @Post('routing/issues/:issueId/resolve')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  resolveRoutingIssue(
    @Req() req: any,
    @Param('issueId', ParseUUIDPipe) issueId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow<{ accountId: string }>(
      resolveRoutingIssueSchema,
      body,
      'Conta de destino inválida.',
    );
    return this.routingService.resolveRoutingIssue(
      req.tenant.id,
      req.store.id,
      req.user.id,
      issueId,
      parsed.accountId,
    );
  }

  @Post('orders/:orderId/payment-allocations')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  upsertOrderAllocations(
    @Req() req: any,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() body: unknown,
  ) {
    const parsed = parseOrThrow(
      upsertOrderPaymentAllocationsSchema,
      body,
      'Alocação de pagamento dividida inválida.',
    );
    return this.routingService.upsertOrderPaymentAllocations(
      req.tenant.id,
      req.store.id,
      req.user.id,
      orderId,
      parsed as any,
    );
  }

  @Get('courier/holdings')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  listCourierHoldings(@Req() req: any, @Query('status') status = 'all') {
    return this.routingService.listCourierHoldings(req.tenant.id, req.store.id, status);
  }

  @Post('courier/settlements')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  settleCourierBatch(@Req() req: any, @Body() body: unknown) {
    const parsed = parseOrThrow(
      courierDeliverySettlementSchema,
      body,
      'Dados inválidos para prestação de contas do entregador.',
    );
    return this.routingService.settleCourierBatch(
      req.tenant.id,
      req.store.id,
      req.user.id,
      parsed as any,
    );
  }

  @Get('courier/payouts')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  listDriverPayouts(@Req() req: any) {
    return this.routingService.listDriverPayouts(req.tenant.id, req.store.id);
  }

  @Post('courier/payouts')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  createDriverPayout(@Req() req: any, @Body() body: unknown) {
    const parsed = parseOrThrow(
      createDriverPayoutSchema,
      body,
      'Dados inválidos para pagamento ao entregador.',
    );
    return this.routingService.createDriverPayout(
      req.tenant.id,
      req.store.id,
      req.user.id,
      parsed as any,
    );
  }

  // ===========================================================================
  // Rentabilidade Multicanal e Projeções Canônicas
  // ===========================================================================

  @Get('profitability')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  getProfitability(@Req() req: any, @Query() rawQuery: Record<string, unknown>) {
    const parsed = parseOrThrow(
      profitabilityQuerySchema,
      rawQuery,
      'Parâmetros de filtro inválidos para rentabilidade.',
    );
    return this.profitabilityService.getMultichannelProfitability(
      req.tenant.id,
      req.store.id,
      parsed as any,
      true,
    );
  }
}

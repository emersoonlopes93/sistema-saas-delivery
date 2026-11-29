import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Optional,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { PixPaymentsService } from './pix-payments.service.js';
import { PixReconciliationService } from './pix-reconciliation.service.js';
import { ReleaseReportService } from './release-report.service.js';

const environmentSchema = z.enum(['sandbox', 'production']).default('production');

const completeOAuthSchema = z.object({
  code: z.string().min(1).max(500),
  state: z.string().min(8).max(500),
  environment: z.enum(['sandbox', 'production']).optional(),
});

const createChargeSchema = z.object({
  orderId: z.string().uuid(),
  idempotencyKey: z.string().min(1).max(200).optional(),
  description: z.string().min(1).max(255).optional(),
  payerEmail: z.string().email().optional(),
  deviceSessionId: z.unknown().optional(),
  expiresInSeconds: z.number().int().min(300).max(2592000).optional(),
});

const refundChargeSchema = z.object({
  amountCents: z.number().int().positive().optional(),
  reason: z.string().min(3).max(500).optional(),
  idempotencyKey: z.string().min(1).max(200).optional(),
});

const reconcileSettlementSchema = z.object({
  settlementReference: z.string().min(1).max(200),
  evidenceSource: z.enum([
    'provider_api_fee_details',
    'provider_settlement_report',
    'sandbox_synthetic_fixture',
  ]),
  grossCents: z.number().int().positive().max(100000000),
  gatewayFeeCents: z.number().int().min(0).max(100000000).nullable(),
  settledPlatformCommissionCents: z.number().int().min(0).max(100000000).nullable(),
  settledMerchantNetCents: z.number().int().min(0).max(100000000).nullable(),
  settledAt: z.string().datetime({ offset: true }).nullable(),
});

@Controller('payments/online')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequireModule('catalog')
export class PixPaymentsController {
  constructor(
    private readonly pixPayments: PixPaymentsService,
    private readonly pixReconciliation: PixReconciliationService,
    @Optional() private readonly releaseReports?: ReleaseReportService,
  ) { }

  @Get('providers/:providerCode/account')
  @RequirePermissions(Permissions.INTEGRATIONS_VIEW)
  async getAccountStatus(
    @Req() req: any,
    @Param('providerCode') providerCode: string,
    @Query('environment') environment?: string,
  ) {
    const env = environmentSchema.safeParse(environment ?? 'production');
    if (!env.success) {
      throw new BadRequestException('Parâmetro environment inválido');
    }

    return this.pixPayments.getProviderAccountStatus(
      req.tenant.id,
      req.store.id,
      providerCode,
      env.data,
    );
  }

  @Post('providers/mercado_pago/oauth/start')
  @RequirePermissions(Permissions.INTEGRATIONS_MANAGE)
  async startMercadoPagoOAuth(
    @Req() req: any,
    @Body() body: { environment?: 'sandbox' | 'production' },
  ) {
    const env = environmentSchema.safeParse(body?.environment ?? 'production');
    if (!env.success) {
      throw new BadRequestException('Parâmetro environment inválido');
    }

    return this.pixPayments.startMercadoPagoAuthorization(req.tenant.id, req.store.id, {
      environment: env.data,
      actorUserId: req.user?.id,
    });
  }

  @Post('providers/:providerCode/configure')
  @RequirePermissions(Permissions.INTEGRATIONS_MANAGE)
  async configureProvider(
    @Req() req: any,
    @Param('providerCode') providerCode: string,
    @Body() body: { environment?: 'sandbox' | 'production'; pixEnabled?: boolean },
  ) {
    const env = environmentSchema.safeParse(body?.environment ?? 'production');
    if (!env.success || typeof body?.pixEnabled !== 'boolean') {
      throw new BadRequestException('Parâmetros inválidos para configuração do provedor');
    }

    return this.pixPayments.configureSelfServicePix(
      req.tenant.id,
      req.store.id,
      providerCode,
      { environment: env.data, pixEnabled: body.pixEnabled },
    );
  }

  @Post('providers/:providerCode/revoke')
  @RequirePermissions(Permissions.INTEGRATIONS_MANAGE)
  async revokeProvider(
    @Req() req: any,
    @Param('providerCode') providerCode: string,
    @Body() body: { environment?: 'sandbox' | 'production' },
  ) {
    const env = environmentSchema.safeParse(body?.environment ?? 'production');
    if (!env.success) {
      throw new BadRequestException('Parâmetro environment inválido');
    }

    return this.pixPayments.revokeProviderAccount(
      req.tenant.id,
      req.store.id,
      providerCode,
      env.data,
    );
  }

  @Post('pix/charges')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  async createCharge(@Req() req: any, @Body() body: unknown) {
    const parsed = createChargeSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Dados inválidos para cobrança Pix online: ' + parsed.error.issues[0]?.message,
      );
    }

    return this.pixPayments.createOnlinePixCharge(req.tenant.id, req.store.id, parsed.data);
  }

  @Post('pix/charges/:chargeId/refund')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  async refundCharge(
    @Req() req: any,
    @Param('chargeId', ParseUUIDPipe) chargeId: string,
    @Body() body: unknown,
  ) {
    const parsed = refundChargeSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Dados inválidos para estorno Pix online: ' + parsed.error.issues[0]?.message,
      );
    }

    return this.pixPayments.refundOnlinePixCharge(
      req.tenant.id,
      req.store.id,
      chargeId,
      req.user.id,
      parsed.data,
    );
  }

  @Post('pix/charges/:chargeId/sync')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  async syncCharge(
    @Req() req: any,
    @Param('chargeId', ParseUUIDPipe) chargeId: string,
  ) {
    return this.pixPayments.syncChargeWithProvider(req.tenant.id, req.store.id, chargeId);
  }

  @Get('pix/reconciliation/overview')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  async getReconciliationOverview(
    @Req() req: any,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('q') q?: string,
  ) {
    return this.pixReconciliation.listStorePixReconciliationOverview(
      req.tenant.id,
      req.store.id,
      status,
      limit ? Number(limit) : 50,
      offset ? Number(offset) : 0,
      { from, to, q },
    );
  }

  @Post('pix/reconciliation/reports/ingest')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  async ingestReconciliationReport(@Req() req: any, @Body() body: unknown) {
    const schema = z.object({
      providerCode: z.string().min(2).max(40).default('mercado_pago'),
      reportType: z.enum(['release_report', 'account_money_report', 'sandbox_synthetic_fixture']).optional(),
      externalReportId: z.string().min(1).max(200),
      sourceOrigin: z
        .enum(['provider_api_async_task', 'manual_upload_fixture', 'sandbox_synthetic_fixture'])
        .optional(),
      receivingAccountId: z.string().max(120).nullable().optional(),
      periodStart: z.string().datetime({ offset: true }).nullable().optional(),
      periodEnd: z.string().datetime({ offset: true }).nullable().optional(),
      rawCsv: z.string().min(1),
    });
    const parsed = schema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Dados inválidos para ingestão de relatório: ' + parsed.error.issues[0]?.message,
      );
    }

    if (
      parsed.data.sourceOrigin &&
      parsed.data.sourceOrigin !== 'manual_upload_fixture'
    ) {
      throw new ForbiddenException(
        'Relatórios verificados do provedor ou fixtures sintéticas não podem ser declarados pelo cliente HTTP',
      );
    }

    if (parsed.data.reportType === 'account_money_report') {
      throw new BadRequestException(
        'Layout de Relatório de Dinheiro em Conta não é suportado pelo parser de Relatório de Liberações',
      );
    }

    // Upload HTTP é sempre registrado como importação manual não verificada (apenas quarentena/auditoria)
    return this.pixReconciliation.ingestSettlementReport(req.tenant.id, req.store.id, {
      providerCode: parsed.data.providerCode,
      reportType: 'release_report',
      externalReportId: parsed.data.externalReportId,
      sourceOrigin: 'manual_upload_fixture',
      receivingAccountId: parsed.data.receivingAccountId ?? null,
      periodStart: parsed.data.periodStart ?? null,
      periodEnd: parsed.data.periodEnd ?? null,
      rawCsv: parsed.data.rawCsv,
    });
  }

  @Get('pix/reconciliation/reports/jobs')
  @RequireModule('finance')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  listReportJobs(@Req() req:any) { return this.releaseReports!.list(req.tenant.id,req.store.id); }

  @Post('pix/reconciliation/reports/jobs')
  @RequireModule('finance')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  requestReport(@Req() req:any,@Body() body:unknown) {
    const input=z.union([z.object({from:z.string().datetime({offset:true}),to:z.string().datetime({offset:true})}).strict(),z.object({fromDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),toDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/)}).strict()]).safeParse(body);
    if(!input.success) throw new BadRequestException('Período inválido.');
    return 'fromDate' in input.data
      ? this.releaseReports!.request(req.tenant.id,req.store.id,input.data.fromDate,input.data.toDate,true)
      : this.releaseReports!.request(req.tenant.id,req.store.id,input.data.from,input.data.to);
  }

  @Post('pix/reconciliation/reports/jobs/:id/retry')
  @RequireModule('finance')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  retryReport(@Req() req:any,@Param('id',ParseUUIDPipe) id:string,@Body() body:unknown) {
    const input=z.object({authorizeGeneration:z.literal(true).optional()}).strict().safeParse(body??{});
    if(!input.success)throw new BadRequestException('Autorização inválida.');
    return this.releaseReports!.retry(req.tenant.id,req.store.id,id,input.data.authorizeGeneration===true);
  }

  @Get('pix/reconciliation/reports/config')
  @RequireModule('finance')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  reportConfiguration(@Req() req:any){return this.releaseReports!.inspectConfiguration(req.tenant.id,req.store.id);}

  @Post('pix/reconciliation/reports/config/prepare')
  @RequireModule('finance')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  prepareReportConfiguration(@Req() req:any,@Body() body:unknown){
    const input=z.object({confirm:z.literal(true),expectedVersion:z.string().regex(/^[a-f0-9]{64}$/)}).strict().safeParse(body);
    if(!input.success)throw new BadRequestException('Confirmação explícita e versão da configuração obrigatórias.');
    return this.releaseReports!.prepareConfiguration(req.tenant.id,req.store.id,input.data.expectedVersion);
  }

  @Get('pix/reconciliation/reports/:id')
  @RequireModule('finance')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  reportDetails(@Req() req:any,@Param('id',ParseUUIDPipe) id:string) {return this.pixReconciliation.getReportDetails(req.tenant.id,req.store.id,id);}

  @Get('pix/charges/:chargeId/reconciliation')
  @RequirePermissions(Permissions.FINANCE_VIEW)
  async getReconciliationSummary(
    @Req() req: any,
    @Param('chargeId', ParseUUIDPipe) chargeId: string,
  ) {
    return this.pixReconciliation.getChargeReconciliationSummary(
      req.tenant.id,
      req.store.id,
      chargeId,
    );
  }

  @Post('pix/charges/:chargeId/reconcile')
  @RequirePermissions(Permissions.FINANCE_MANAGE)
  async reconcileChargeSettlement(
    @Req() _req: any,
    @Param('chargeId', ParseUUIDPipe) _chargeId: string,
    @Body() body: unknown,
  ) {
    const parsed = reconcileSettlementSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Dados inválidos para conciliação Pix: ' + parsed.error.issues[0]?.message,
      );
    }

    throw new ForbiddenException(
      'Dados financeiros declarados pelo cliente não são aceitos como prova de liquidação do Mercado Pago',
    );
  }
}

@Controller('payments/online')
@UseGuards(AuthGuard)
export class PixOAuthCallbackController {
  constructor(private readonly pixPayments: PixPaymentsService) {}

  @Post('providers/mercado_pago/oauth/complete')
  async completeMercadoPagoOAuth(@Req() req: any, @Body() body: unknown) {
    const parsed = completeOAuthSchema.safeParse(body || {});
    if (!parsed.success) {
      throw new BadRequestException(
        'Dados inválidos para callback OAuth: ' + parsed.error.issues[0]?.message,
      );
    }

    return this.pixPayments.completeMercadoPagoAuthorizationFromCallback(
      String(req.user?.id ?? ''),
      parsed.data,
    );
  }
}

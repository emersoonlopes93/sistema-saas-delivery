import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { decimalBrlToCents } from './mercado-pago.pix.provider.js';
import { MercadoPagoFinanceBridgeService } from './mercado-pago-finance-bridge.service.js';

export type SettlementEvidenceSource =
  | 'provider_api_fee_details'
  | 'provider_settlement_report'
  | 'sandbox_synthetic_fixture';

export interface ReconcilePixSettlementInput {
  chargeId: string;
  settlementReference: string;
  evidenceSource: SettlementEvidenceSource;
  grossCents: number;
  gatewayFeeCents: number | null;
  settledPlatformCommissionCents: number | null;
  settledMerchantNetCents: number | null;
  settledAt: string | null;
  rawEvidence?: Record<string, unknown>;
}

export interface NormalizedMercadoPagoSettlementEvidence {
  allocatedPlatformCommissionCents?:number|null;
  merchantGatewayFeeCents?: number | null;
  providerChargeId: string;
  grossCents: number;
  gatewayFeeCents: number | null;
  settledPlatformCommissionCents: number | null;
  settledMerchantNetCents: number | null;
  settledAt: string | null;
}

/**
 * Extrai evidências financeiras autoritativas de uma resposta do Mercado Pago.
 * Valores desconhecidos permanecem `null` — nunca inventa tarifas nem presume
 * liquidação a partir de pagamento apenas pendente/criado.
 */
export function extractMercadoPagoSettlementEvidence(
  rawPayment: Record<string, any>,
): NormalizedMercadoPagoSettlementEvidence {
  const providerChargeId = String(rawPayment?.id ?? '').trim();
  if (!providerChargeId) {
    throw new BadRequestException('Resposta de pagamento sem identificador do provedor');
  }

  const grossCents = decimalBrlToCents(rawPayment.transaction_amount);
  const status = String(rawPayment.status || '').toLowerCase();
  const isFinanciallySettledCandidate =
    status === 'approved' || status === 'refunded' || status === 'partially_refunded';

  if (!isFinanciallySettledCandidate) {
    return {
      providerChargeId,
      grossCents,
      gatewayFeeCents: null,
      settledPlatformCommissionCents: null,
      settledMerchantNetCents: null,
      settledAt: null,
    };
  }

  const feeDetails = Array.isArray(rawPayment.fee_details) ? rawPayment.fee_details : [];
  let gatewayFeeCents: number | null = null;
  let merchantGatewayFeeCents: number | null = null;
  let allocatedPlatformCommissionCents:number|null=null;
  let knownBearer=true;
  let settledPlatformCommissionCents: number | null = null;

  for (const item of feeDetails) {
    if (!item || typeof item !== 'object') continue;
    const type = String(item.type || '').toLowerCase();
    if (typeof item.amount !== 'number' || !Number.isFinite(item.amount) || item.amount < 0) {
      continue;
    }
    const feeCents = decimalBrlToCents(item.amount);
    if (type === 'mercadopago_fee') {
      gatewayFeeCents = (gatewayFeeCents ?? 0) + feeCents;
      if (item.fee_payer === 'collector' || feeCents===0) merchantGatewayFeeCents = (merchantGatewayFeeCents ?? 0) + feeCents;
      else if (item.fee_payer === 'payer') merchantGatewayFeeCents = merchantGatewayFeeCents ?? 0;
      else knownBearer=false;
    }
    if(type==='application_fee') allocatedPlatformCommissionCents=(allocatedPlatformCommissionCents??0)+feeCents;
  }

  // `transaction_details.net_received_amount` isolado NÃO prova liquidação financeira:
  // somente quando `money_release_status === 'released'` E `money_release_date` válido.
  const isReleased = String(rawPayment.money_release_status || '').toLowerCase() === 'released';
  const rawReleaseDate =
    typeof rawPayment.money_release_date === 'string' ? rawPayment.money_release_date.trim() : '';
  const hasValidReleaseDate =
    rawReleaseDate.length > 0 && Number.isFinite(Date.parse(rawReleaseDate)) && Date.parse(rawReleaseDate)<=Date.now();
  const netReceivedRaw = rawPayment.transaction_details?.net_received_amount;
  const hasValidNetReceived =
    typeof netReceivedRaw === 'number' && Number.isFinite(netReceivedRaw) && netReceivedRaw >= 0;

  const isConsistentRelease = isReleased && hasValidReleaseDate && hasValidNetReceived;
  const settledMerchantNetCents = isConsistentRelease ? decimalBrlToCents(netReceivedRaw) : null;
  const settledAt = isConsistentRelease ? rawReleaseDate : null;

  return {
    providerChargeId,
    grossCents,
    gatewayFeeCents,
    merchantGatewayFeeCents:knownBearer?merchantGatewayFeeCents:null,
    allocatedPlatformCommissionCents,
    settledPlatformCommissionCents,
    settledMerchantNetCents,
    settledAt,
  };
}

export function computeSettlementEvidenceHash(payload: {
  providerCode: string;
  providerChargeId: string;
  settlementReference: string;
  evidenceSource: SettlementEvidenceSource;
  grossCents: number;
  gatewayFeeCents: number | null;
  settledPlatformCommissionCents: number | null;
  settledMerchantNetCents: number | null;
  settledAt: string | null;
}): string {
  const canonical = JSON.stringify({
    providerCode: payload.providerCode,
    providerChargeId: payload.providerChargeId,
    settlementReference: payload.settlementReference,
    evidenceSource: payload.evidenceSource,
    grossCents: payload.grossCents,
    gatewayFeeCents: payload.gatewayFeeCents,
    settledPlatformCommissionCents: payload.settledPlatformCommissionCents,
    settledMerchantNetCents: payload.settledMerchantNetCents,
    settledAt: payload.settledAt,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

@Injectable()
export class PixReconciliationService {
  constructor(
    private readonly supabase: SupabaseService,
    @Optional() @Inject(MercadoPagoFinanceBridgeService) private readonly financeBridge?: MercadoPagoFinanceBridgeService,
  ) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  async reconcileChargeWithEvidence(
    tenantId: string,
    storeId: string,
    input: ReconcilePixSettlementInput,
  ) {
    const { data: charge, error: chargeErr } = await this.db
      .from('payment_charges')
      .select('id, provider_code, provider_charge_id, gross_cents')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', input.chargeId)
      .single();

    if (chargeErr || !charge) {
      throw new NotFoundException('Cobrança Pix não encontrada nesta loja');
    }
    if (!charge.provider_charge_id) {
      throw new ConflictException('Cobrança ainda não possui identificador no provedor');
    }

    const evidenceHash = computeSettlementEvidenceHash({
      providerCode: charge.provider_code,
      providerChargeId: charge.provider_charge_id,
      settlementReference: input.settlementReference,
      evidenceSource: input.evidenceSource,
      grossCents: input.grossCents,
      gatewayFeeCents: input.gatewayFeeCents,
      settledPlatformCommissionCents: input.settledPlatformCommissionCents,
      settledMerchantNetCents: input.settledMerchantNetCents,
      settledAt: input.settledAt,
    });

    const { data, error } = await this.db.rpc('reconcile_online_pix_settlement_with_outbox', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_charge_id: charge.id,
      p_provider_code: charge.provider_code,
      p_provider_charge_id: charge.provider_charge_id,
      p_settlement_reference: input.settlementReference,
      p_evidence_source: input.evidenceSource,
      p_evidence_hash: evidenceHash,
      p_gross_cents: input.grossCents,
      p_gateway_fee_cents: input.gatewayFeeCents,
      p_settled_platform_commission_cents: input.settledPlatformCommissionCents,
      p_settled_merchant_net_cents: input.settledMerchantNetCents,
      p_settled_at: input.settledAt,
      p_raw_evidence: input.rawEvidence ?? {},
    });

    if (error) {
      const msg = error.message || '';
      if (
        msg.includes('conflicting_settlement_evidence') ||
        msg.includes('settlement_gross_mismatch') ||
        msg.includes('cannot_reconcile_unconfirmed_charge') ||
        msg.includes('stale_out_of_order_settlement') ||
        msg.includes('settlement_provider_identity_mismatch')
      ) {
        throw new ConflictException(msg);
      }
      if (msg.includes('payment_charge_not_found')) {
        throw new NotFoundException('Cobrança Pix não encontrada nesta loja');
      }
      throw new InternalServerErrorException('Falha ao conciliar cobrança Pix: ' + msg);
    }

    if (this.financeBridge && input.settledMerchantNetCents !== null && input.settledAt && data?.reconciliationStatus !== 'pending_settlement') {
      await this.financeBridge.onPixChargeReleased({
        tenantId,
        storeId,
        chargeId: charge.id,
        settledMerchantNetCents: input.settledMerchantNetCents,
        gatewayFeeCents: input.gatewayFeeCents,
        settledPlatformCommissionCents: input.settledPlatformCommissionCents,
        settlementReference: input.settlementReference,
        evidenceHash,
        settledAt: input.settledAt,
        providerCode: charge.provider_code,
      });
    }

    return data;
  }

  async getChargeReconciliationSummary(tenantId: string, storeId: string, chargeId: string) {
    const { data: charge, error: chargeErr } = await this.db
      .from('payment_charges')
      .select(
        'id, order_id, provider_code, provider_charge_id, status, gross_cents, commission_cents, merchant_net_cents, gateway_fee_cents, settled_platform_commission_cents, settled_merchant_net_cents, refunded_cents, reconciliation_status, reconciliation_divergence_cents, settled_at, financial_sync_status, allocated_platform_commission_cents, split_strategy, last_provider_status, last_provider_status_detail',
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', chargeId)
      .single();

    if (chargeErr || !charge) {
      throw new NotFoundException('Cobrança Pix não encontrada nesta loja');
    }

    const { data: reconciliations } = await this.db
      .from('payment_settlement_reconciliations')
      .select(
        'id, settlement_reference, evidence_source, gross_cents, gateway_fee_cents, settled_platform_commission_cents, settled_merchant_net_cents, estimated_merchant_net_cents, net_divergence_cents, refunded_cents, reconciliation_status, settled_at, created_at',
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('charge_id', chargeId)
      .order('created_at', { ascending: false });

    const { data: ledgerEntries } = await this.db
      .from('platform_commission_entries')
      .select('id, entry_type, amount_cents, currency, idempotency_key, notes, created_at')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('charge_id', chargeId)
      .order('created_at', { ascending: true });

    const rejectedByProvider = charge.last_provider_status?.toLowerCase() === 'rejected';
    return {
      chargeId: charge.id,
      orderId: charge.order_id,
      providerCode: charge.provider_code,
      providerChargeId: charge.provider_charge_id,
      chargeStatus: charge.status,
      rejectedByProvider,
      rejectionDetail: rejectedByProvider ? charge.last_provider_status_detail : null,
      splitStrategy: charge.split_strategy,
      allocatedPlatformCommissionCents: charge.allocated_platform_commission_cents ?? null,
      financialSyncStatus:charge.financial_sync_status ?? 'pending',
      // Separação rigorosa dos 6 componentes financeiros (NULL preservado quando desconhecido)
      grossCents: Number(charge.gross_cents),
      contractualCommissionCents: Number(charge.commission_cents),
      gatewayFeeCents:
        charge.gateway_fee_cents === null || charge.gateway_fee_cents === undefined
          ? null
          : Number(charge.gateway_fee_cents),
      estimatedMerchantNetCents: Number(charge.merchant_net_cents),
      settledMerchantNetCents:
        charge.settled_merchant_net_cents === null ||
        charge.settled_merchant_net_cents === undefined
          ? null
          : Number(charge.settled_merchant_net_cents),
      refundedCents: Number(charge.refunded_cents ?? 0),
      settledPlatformCommissionCents:
        charge.settled_platform_commission_cents === null ||
        charge.settled_platform_commission_cents === undefined
          ? null
          : Number(charge.settled_platform_commission_cents),
      netDivergenceCents:
        charge.reconciliation_divergence_cents === null ||
        charge.reconciliation_divergence_cents === undefined
          ? null
          : Number(charge.reconciliation_divergence_cents),
      reconciliationStatus: charge.reconciliation_status,
      settledAt: charge.settled_at,
      reconciliations: reconciliations || [],
      ledgerEntries: ledgerEntries || [],
    };
  }

  async listStorePixReconciliationOverview(
    tenantId: string,
    storeId: string,
    statusFilter?: string,
    limitRaw = 50,
    offsetRaw = 0,
    filters?: { from?: string; to?: string; q?: string },
  ) {
    const limit = Math.min(Math.max(Number.isFinite(limitRaw) ? Math.trunc(limitRaw) : 50, 1), 200);
    const offset = Math.max(Number.isFinite(offsetRaw) ? Math.trunc(offsetRaw) : 0, 0);
    const rawSearch = filters?.q?.trim() ?? '';
    // Sanitização estrita para evitar injeção de operadores PostgREST (.or())
    const safeSearch = rawSearch.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
    const fromIso = filters?.from?.trim() || null;
    const toIso = filters?.to?.trim() || null;

    let chargesQuery = this.db
      .from('payment_charges')
      .select(
        'id, order_id, provider_code, provider_charge_id, status, gross_cents, commission_cents, merchant_net_cents, gateway_fee_cents, settled_platform_commission_cents, settled_merchant_net_cents, refunded_cents, reconciliation_status, reconciliation_divergence_cents, settled_at, receiving_account_id, created_at',
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + limit - 1);

    if (statusFilter && statusFilter !== 'all') {
      chargesQuery = chargesQuery.eq('reconciliation_status', statusFilter);
    }
    if (fromIso) {
      chargesQuery = chargesQuery.gte('created_at', fromIso);
    }
    if (toIso) {
      chargesQuery = chargesQuery.lt('created_at', toIso);
    }
    if (safeSearch) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(safeSearch);
      chargesQuery = isUuid
        ? chargesQuery.or(`provider_charge_id.ilike.%${safeSearch}%,id.eq.${safeSearch},order_id.eq.${safeSearch}`)
        : chargesQuery.ilike('provider_charge_id', `%${safeSearch}%`);
    }

    const useFilteredSummary = Boolean(fromIso || toIso || safeSearch);
    const [{ data: charges, error: chargesErr }, { data: summaryData, error: summaryErr }] =
      await Promise.all([
        chargesQuery,
        this.db.rpc(
          useFilteredSummary ? 'get_store_pix_reconciliation_summary_filtered' : 'get_store_pix_reconciliation_summary',
          useFilteredSummary
            ? {
                p_tenant_id: tenantId,
                p_store_id: storeId,
                p_status_filter: statusFilter && statusFilter !== 'all' ? statusFilter : null,
                p_from: fromIso,
                p_to: toIso,
                p_search: safeSearch || null,
              }
            : {
                p_tenant_id: tenantId,
                p_store_id: storeId,
                p_status_filter: statusFilter && statusFilter !== 'all' ? statusFilter : null,
              },
        ),
      ]);

    if (chargesErr) {
      throw new InternalServerErrorException('Erro ao listar conciliações Pix: ' + chargesErr.message);
    }
    if (summaryErr || !summaryData) {
      throw new InternalServerErrorException(
        'Erro ao agregar indicadores de conciliação Pix: ' + (summaryErr?.message || 'sem resposta'),
      );
    }

    const { data: reports } = await this.db
      .from('payment_settlement_reports')
      .select(
        'id, provider_code, report_type, external_report_id, source_origin, status, period_start, period_end, total_rows, reconciled_rows, quarantined_rows, duplicate_rows, created_at, completed_at',
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('created_at', { ascending: false })
      .limit(50);

    const { data: latestEvidences } = await this.db
      .from('payment_settlement_reconciliations')
      .select('charge_id, evidence_source, settled_at, created_at')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('created_at', { ascending: false })
      .limit(500);

    const evidenceByCharge = new Map<string, { evidenceSource: string; settledAt: string | null; recordedAt: string }>();
    for (const ev of latestEvidences || []) {
      if (!evidenceByCharge.has(ev.charge_id)) {
        evidenceByCharge.set(ev.charge_id, {
          evidenceSource: ev.evidence_source,
          settledAt: ev.settled_at,
          recordedAt: ev.created_at,
        });
      }
    }

    const mappedCharges = (charges || []).map((c: any) => {
      const gross = Number(c.gross_cents);
      const comm = Number(c.commission_cents ?? 0);
      const estNet = Number(c.merchant_net_cents ?? 0);
      const fee = c.gateway_fee_cents === null || c.gateway_fee_cents === undefined ? null : Number(c.gateway_fee_cents);
      const settledNet =
        c.settled_merchant_net_cents === null || c.settled_merchant_net_cents === undefined
          ? null
          : Number(c.settled_merchant_net_cents);
      const div =
        c.reconciliation_divergence_cents === null || c.reconciliation_divergence_cents === undefined
          ? null
          : Number(c.reconciliation_divergence_cents);
      const refunded = Number(c.refunded_cents ?? 0);

      const ev = evidenceByCharge.get(c.id);
      return {
        chargeId: c.id,
        orderId: c.order_id,
        providerCode: c.provider_code,
        providerChargeId: c.provider_charge_id,
        chargeStatus: c.status,
        reconciliationStatus: c.reconciliation_status,
        grossCents: gross,
        contractualCommissionCents: comm,
        gatewayFeeCents: fee,
        estimatedMerchantNetCents: estNet,
        settledMerchantNetCents: settledNet,
        netDivergenceCents: div,
        refundedCents: refunded,
        settledAt: c.settled_at,
        evidenceSource: ev?.evidenceSource ?? null,
        evidenceRecordedAt: ev?.recordedAt ?? null,
        createdAt: c.created_at,
      };
    });

    const totalMatchingCharges = Number(summaryData.totalMatchingCharges ?? mappedCharges.length);

    const chargeIds = mappedCharges.map((c: any) => c.chargeId);
    let syncEvents: any[] = [];
    if (chargeIds.length > 0) {
      const eventsChain: any = this.db
        .from('payment_provider_events')
        .select('id, charge_id, provider_code, provider_event_id, event_type, processing_status, quarantine_reason, signature_verified, created_at, processed_at');
      if (typeof eventsChain?.in === 'function') {
        const { data: evData } = await eventsChain
          .in('charge_id', chargeIds)
          .order('created_at', { ascending: false })
          .limit(50);
        syncEvents = evData || [];
      }
    }

    const reportIds = (reports || []).map((r: any) => r.id).filter(Boolean);
    const linesByReport = await this.aggregateReportLineCounts(tenantId, storeId, reportIds);
    const jobByReport = new Map<string, { providerReportId: string | null; providerTaskId: string | null }>();

    if (reportIds.length > 0) {
      const jobsChain: any = this.db
        .from('payment_release_report_jobs')
        .select('report_id, provider_report_id, provider_task_id')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId);
      if (typeof jobsChain?.in === 'function') {
        const { data: repJobs, error: jobsErr } = await jobsChain.in('report_id', reportIds);
        if (jobsErr) {
          throw new InternalServerErrorException('Falha ao consultar metadados dos demonstrativos: ' + jobsErr.message);
        }
        for (const j of repJobs || []) {
          if (j.report_id && !jobByReport.has(j.report_id)) {
            jobByReport.set(j.report_id, {
              providerReportId: j.provider_report_id ?? null,
              providerTaskId: j.provider_task_id ?? null,
            });
          }
        }
      }
    }

    const enrichedReports = (reports || []).map((rep: any) => {
      const counts = linesByReport.get(rep.id);
      const jobMeta = jobByReport.get(rep.id);
      return this.formatReportSummary(rep, counts, jobMeta);
    });

    return {
      summary: {
        settledKnownCount: Number(summaryData.settledKnownCount ?? 0),
        pendingCount: Number(summaryData.pendingCount ?? 0),
        confirmedCount: Number(summaryData.confirmedCount ?? 0),
        expiredCount: Number(summaryData.expiredCount ?? 0),
        reconciledCount: Number(summaryData.reconciledCount ?? 0),
        divergentCount: Number(summaryData.divergentCount ?? 0),
        refundedCount: Number(summaryData.refundedCount ?? 0),
        gatewayFeeKnownCount: Number(summaryData.gatewayFeeKnownCount ?? 0),
        totalGrossCents: Number(summaryData.totalGrossCents ?? 0),
        unpaidGrossCents: Number(summaryData.unpaidGrossCents ?? 0),
        totalCommissionCents: Number(summaryData.totalCommissionCents ?? 0),
        totalGatewayFeeCents: Number(summaryData.totalGatewayFeeCents ?? 0),
        totalEstimatedNetCents: Number(summaryData.totalEstimatedNetCents ?? 0),
        totalSettledNetCents: Number(summaryData.totalSettledNetCents ?? 0),
        totalRefundedCents: Number(summaryData.totalRefundedCents ?? 0),
        totalDivergenceCents: Number(summaryData.totalDivergenceCents ?? 0),
      },
      pagination: {
        limit,
        offset,
        totalMatchingCharges,
        hasMore: offset + mappedCharges.length < totalMatchingCharges,
        isPartialSummary: false,
      },
      charges: mappedCharges,
      reports: enrichedReports,
      syncEvents: syncEvents || [],
    };
  }

  async ingestSettlementReport(
    tenantId: string,
    storeId: string,
    input: {
      providerCode: string;
      reportType: 'release_report' | 'account_money_report' | 'sandbox_synthetic_fixture';
      externalReportId: string;
      sourceOrigin: 'provider_api_async_task' | 'manual_upload_fixture' | 'sandbox_synthetic_fixture';
      providerAccountId?: string | null;
      receivingAccountId?: string | null;
      periodStart?: string | null;
      periodEnd?: string | null;
      rawCsv?: string;
      jobLease?: { id: string; token: string };
      sourceChecksum?: string;
      lines?: Array<{
        lineKey: string;
        recordType: string;
        providerChargeId: string | null;
        externalReference: string | null;
        grossCents: number | null;
        gatewayFeeCents: number | null;
        settledPlatformCommissionCents: number | null;
        settledMerchantNetCents: number | null;
        refundedCents: number | null;
        settledAt: string | null;
        rawLine?: Record<string, unknown>;
      }>;
    },
  ) {
    if (input.reportType === 'account_money_report') {
      throw new BadRequestException(
        'Relatório de Dinheiro em Conta possui layout distinto e não é compatível com o parser de Relatório de Liberações',
      );
    }

    if (input.sourceOrigin === 'provider_api_async_task' && !input.providerAccountId) {
      throw new BadRequestException(
        'Relatório proveniente do provedor exige providerAccountId verificado',
      );
    }

    const parsedLines = input.rawCsv
      ? parseMercadoPagoReleaseReportCsv(input.rawCsv)
      : (input.lines || []);

    if(input.sourceChecksum && !/^[a-f0-9]{64}$/.test(input.sourceChecksum)) throw new BadRequestException('Checksum inválido');
    const reportChecksum = input.sourceChecksum ?? createHash('sha256')
      .update(input.rawCsv ?? JSON.stringify(parsedLines), 'utf8')
      .digest('hex');

    const { data: beginRes, error: beginErr } = await this.db.rpc(
      'begin_pix_settlement_report_ingestion',
      {
        p_tenant_id: tenantId,
        p_store_id: storeId,
        p_provider_code: input.providerCode,
        p_external_report_id: input.externalReportId,
        p_report_checksum: reportChecksum,
        p_report_type: input.reportType,
        p_source_origin: input.sourceOrigin,
        p_receiving_account_id: input.receivingAccountId ?? null,
        p_provider_account_id: input.providerAccountId ?? null,
        p_period_start: input.periodStart ?? null,
        p_period_end: input.periodEnd ?? null,
        p_total_rows: parsedLines.length,
      },
    );

    if (beginErr) {
      if (beginErr.message?.includes('conflicting_report_checksum')) {
        throw new ConflictException('Relatório já ingerido com checksum divergente');
      }
      if (
        beginErr.message?.includes('invalid_or_unauthorized_provider_account') ||
        beginErr.message?.includes('provider_account_required_for_verified_report')
      ) {
        throw new BadRequestException('Conta recebedora do provedor não autorizada ou incompatível');
      }
      throw new InternalServerErrorException('Falha ao iniciar ingestão de relatório: ' + beginErr.message);
    }

    if (beginRes?.idempotentReplay) {
      return beginRes;
    }

    const reportId = beginRes.reportId as string;
    const lineCounts = {
      reconciledRows: 0,
      quarantinedRows: 0,
      skippedRows: 0,
      duplicateRows: 0,
      conflictingRows: 0,
      rejectedRows: 0,
    };
    try {
      let heartbeatAt=Date.now()+30000;
      for (const line of parsedLines) {
        if(input.jobLease && Date.now()>=heartbeatAt) {
          const {error}=await this.db.rpc('renew_release_report_job',{p_job:input.jobLease.id,p_token:input.jobLease.token});
          if(error)throw new Error('stale_report_lease');
          heartbeatAt=Date.now()+30000;
        }
        const lineHash = createHash('sha256').update(JSON.stringify(line), 'utf8').digest('hex');
        const lineArgs = {
          p_report_id: reportId,
          p_tenant_id: tenantId,
          p_store_id: storeId,
          p_provider_code: input.providerCode,
          p_line_key: line.lineKey,
          p_line_hash: lineHash,
          p_record_type: line.recordType,
          p_provider_charge_id: line.providerChargeId,
          p_external_reference: line.externalReference,
          p_gross_cents: line.grossCents,
          p_gateway_fee_cents: line.gatewayFeeCents,
          p_settled_platform_commission_cents: line.settledPlatformCommissionCents,
          p_settled_merchant_net_cents: line.settledMerchantNetCents,
          p_refunded_cents: line.refundedCents,
          p_settled_at: line.settledAt,
          p_raw_line: line.rawLine ?? line,
        };
        const { data: lineRes, error: lineErr } = input.jobLease
          ? await this.db.rpc('ingest_pix_settlement_report_line_leased', { p_job: input.jobLease.id, p_token: input.jobLease.token, p_args: lineArgs })
          : await this.db.rpc('ingest_pix_settlement_report_line', lineArgs);
        if (lineErr) {
          throw new Error(lineErr.message);
        }
        const st = String((lineRes as any)?.status ?? '');
        if (st === 'reconciled') lineCounts.reconciledRows++;
        else if (st === 'quarantined') lineCounts.quarantinedRows++;
        else if (st === 'skipped_non_charge') lineCounts.skippedRows++;
        else if (st === 'ignored_duplicate') lineCounts.duplicateRows++;
        else if (st === 'conflicting_duplicate') lineCounts.conflictingRows++;
      }

      const { data: finRes, error: finErr } = await this.db.rpc('finalize_pix_settlement_report', {
        p_report_id: reportId,
        p_tenant_id: tenantId,
        p_store_id: storeId,
        p_failed_reason: null,
      });
      if (finErr) {
        throw new Error(finErr.message);
      }
      return {
        ...finRes,
        totalRows: parsedLines.length,
        reconciledRows: lineCounts.reconciledRows,
        quarantinedRows: lineCounts.quarantinedRows,
        skippedRows: lineCounts.skippedRows,
        duplicateRows: Math.max(Number((finRes as any)?.duplicateRows ?? 0), lineCounts.duplicateRows),
        conflictingRows: lineCounts.conflictingRows,
        rejectedRows: lineCounts.rejectedRows,
        unclassifiedRows: 0,
      };
    } catch (err) {
      await this.db.rpc('finalize_pix_settlement_report', {
        p_report_id: reportId,
        p_tenant_id: tenantId,
        p_store_id: storeId,
        p_failed_reason: err instanceof Error ? err.message : 'report_ingestion_failed',
      });
      throw new InternalServerErrorException(
        'Falha durante ingestão de linhas do relatório: ' +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  private async aggregateReportLineCounts(
    tenantId: string,
    storeId: string,
    reportIds: string[],
  ) {
    const linesByReport = new Map<
      string,
      { persisted: number; reconciled: number; quarantined: number; skipped: number; conflicting: number; duplicate: number }
    >();
    if (reportIds.length === 0) {
      return linesByReport;
    }

    const pageSize = 1000;
    let offset = 0;

    while (true) {
      const baseChain: any = this.db
        .from('payment_settlement_report_lines')
        .select('report_id, processing_status')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId);

      if (typeof baseChain?.in !== 'function') {
        break;
      }

      let query = baseChain.in('report_id', reportIds);
      const supportsPagination = typeof query?.range === 'function';
      if (typeof query?.order === 'function') {
        query = query.order('id', { ascending: true });
      }
      if (supportsPagination) {
        query = query.range(offset, offset + pageSize - 1);
      }

      const { data: repLines, error: linesErr } = await query;
      if (linesErr) {
        throw new InternalServerErrorException('Falha ao agregar linhas dos demonstrativos: ' + linesErr.message);
      }

      const batch = repLines || [];
      for (const l of batch) {
        const acc = linesByReport.get(l.report_id) ?? {
          persisted: 0,
          reconciled: 0,
          quarantined: 0,
          skipped: 0,
          conflicting: 0,
          duplicate: 0,
        };
        acc.persisted++;
        if (l.processing_status === 'reconciled') acc.reconciled++;
        else if (l.processing_status === 'quarantined') acc.quarantined++;
        else if (l.processing_status === 'skipped_non_charge') acc.skipped++;
        else if (l.processing_status === 'conflicting_duplicate') acc.conflicting++;
        else if (l.processing_status === 'ignored_duplicate') acc.duplicate++;
        linesByReport.set(l.report_id, acc);
      }

      if (!supportsPagination || batch.length < pageSize) {
        break;
      }
      offset += pageSize;
    }

    return linesByReport;
  }

  private formatReportSummary(
    rep: any,
    counts: { persisted: number; reconciled: number; quarantined: number; skipped: number; conflicting: number; duplicate: number } | undefined,
    jobMeta?: { providerReportId: string | null; providerTaskId: string | null },
  ) {
    const totalRows = Number(rep.total_rows ?? 0);
    const storedDuplicates = Number(rep.duplicate_rows ?? 0);
    if (!counts) {
      return {
        ...rep,
        provider_report_id: jobMeta?.providerReportId ?? null,
        provider_task_id: jobMeta?.providerTaskId ?? null,
        skipped_rows: 0,
        conflicting_rows: 0,
        rejected_rows: 0,
        unclassified_rows: Math.max(0, totalRows - Number(rep.reconciled_rows ?? 0) - Number(rep.quarantined_rows ?? 0) - storedDuplicates),
      };
    }

    const provenDuplicates = Math.max(storedDuplicates, counts.duplicate);
    const unpersistedStoredDuplicates = Math.max(0, storedDuplicates - counts.duplicate);
    const unclassifiedRows = Math.max(0, totalRows - counts.persisted - unpersistedStoredDuplicates);

    return {
      ...rep,
      provider_report_id: jobMeta?.providerReportId ?? null,
      provider_task_id: jobMeta?.providerTaskId ?? null,
      total_rows: totalRows,
      persisted_rows: counts.persisted,
      reconciled_rows: counts.reconciled,
      quarantined_rows: counts.quarantined,
      skipped_rows: counts.skipped,
      conflicting_rows: counts.conflicting,
      duplicate_rows: provenDuplicates,
      rejected_rows: 0,
      unclassified_rows: unclassifiedRows,
    };
  }

  async getReportDetails(tenantId:string,storeId:string,id:string) {
    const {data:report,error}=await this.db.from('payment_settlement_reports').select('id,external_report_id,source_origin,status,period_start,period_end,total_rows,reconciled_rows,quarantined_rows,duplicate_rows,created_at,completed_at')
      .eq('tenant_id',tenantId).eq('store_id',storeId).eq('id',id).maybeSingle();
    if(error || !report) throw new NotFoundException('Relatório não encontrado nesta loja.');
    const countsByReport = await this.aggregateReportLineCounts(tenantId, storeId, [id]);
    const {data:lines,error:lineError}=await this.db.from('payment_settlement_report_lines')
      .select('id,line_key,record_type,provider_charge_id,external_reference,charge_id,processing_status,quarantine_reason,gross_cents,gateway_fee_cents,settled_platform_commission_cents,settled_merchant_net_cents,settled_at,raw_line')
      .eq('tenant_id',tenantId).eq('store_id',storeId).eq('report_id',id).order('created_at').limit(200);
    if(lineError)throw new InternalServerErrorException('Linhas do relatório indisponíveis.');
    const allowedReasons = new Set([
      'reserve_report_requires_review',
      'not_linked_to_this_store_or_period',
      'conflicts_with_newer_payment_api',
    ]);
    const sanitizedLines = (lines ?? []).map((l: any) => {
      const rawReason = typeof l.raw_line?.reason === 'string' && allowedReasons.has(l.raw_line.reason)
        ? l.raw_line.reason
        : null;
      return {
        id: l.id,
        line_key: l.line_key,
        record_type: l.record_type,
        provider_charge_id: l.provider_charge_id,
        external_reference: l.external_reference,
        charge_id: l.charge_id,
        processing_status: l.processing_status,
        quarantine_reason: l.quarantine_reason,
        diagnosticReason: rawReason,
        gross_cents: l.gross_cents,
        gateway_fee_cents: l.gateway_fee_cents,
        settled_platform_commission_cents: l.settled_platform_commission_cents,
        settled_merchant_net_cents: l.settled_merchant_net_cents,
        settled_at: l.settled_at,
      };
    });
    return {
      report: this.formatReportSummary(report, countsByReport.get(id)),
      lines: sanitizedLines,
      limit: 200,
    };
  }
}

function parseOptionalDecimalCents(raw: string | undefined): number | null {
  if (!raw || !raw.trim()) return null;
  const normalized = raw.trim().replace(',', '.');
  if(!/^-?\d+(?:\.\d{1,2})?$/.test(normalized)) throw new BadRequestException('Valor monetário inválido no CSV');
  const n = Number(normalized);
  if (!Number.isFinite(n) || !Number.isSafeInteger(Math.round(n*100))) {
    throw new BadRequestException(`Valor decimal inválido em relatório de liquidação: "${raw}"`);
  }
  return Math.round(n * 100);
}

function splitCsvRow(line: string, delimiter: string, rowNumber: number): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }

  if (inQuotes) {
    throw new BadRequestException(`Linha ${rowNumber} com aspas não fechadas no relatório CSV`);
  }
  cells.push(current.trim());
  return cells;
}

/**
 * Faz parsing seguro de CSV do Relatório de Liberações do Mercado Pago.
 * Rejeita layout de Dinheiro em Conta, cabeçalhos malformados, moedas incompatíveis,
 * datas inválidas e valores conflitantes.
 */
export function parseMercadoPagoReleaseReportCsv(csvText: string, displayTimezone?: string) {
  if (Buffer.byteLength(csvText, 'utf8') > 5_000_000 || csvText.includes('\u0000')) throw new BadRequestException('CSV inválido ou excede 5 MB');
  const rows = csvText
    .split(/\r?\n/)
    .map(r => r.trim())
    .filter(Boolean);
  if (rows.length > 10001) throw new BadRequestException('CSV excede 10000 linhas');
  if (rows.length < 2) {
    throw new BadRequestException('Relatório CSV vazio ou sem linhas de dados');
  }

  const delimiter = rows[0]!.includes(';') ? ';' : ',';
  const headers = splitCsvRow(rows[0]!, delimiter, 1).map(h => h.toUpperCase());
  if (new Set(headers).size !== headers.length) {
    throw new BadRequestException('Cabeçalho CSV inválido: colunas duplicadas');
  }
  const idx = (name: string) => headers.indexOf(name);

  if (idx('RECORD_TYPE') < 0 && idx('TRANSACTION_TYPE') >= 0 && idx('TRANSACTION_AMOUNT') >= 0) {
    throw new BadRequestException(
      'Layout incompatível: arquivo aparenta ser Relatório de Dinheiro em Conta e não Relatório de Liberações',
    );
  }

  const hasAmountColumn =
    idx('GROSS_AMOUNT') >= 0 || idx('NET_CREDIT_AMOUNT') >= 0 || idx('NET_DEBIT_AMOUNT') >= 0;
  if (idx('RECORD_TYPE') < 0 || idx('DATE') < 0 || idx('SOURCE_ID') < 0 || !hasAmountColumn) {
    throw new BadRequestException(
      'Cabeçalho CSV inválido: colunas obrigatórias DATE, SOURCE_ID, RECORD_TYPE e coluna de valor ausentes',
    );
  }

  const nonChargeTypes = new Set(['initial_available_balance', 'available_balance', 'total']);

  return rows.slice(1).map((line, i) => {
    const rowNum = i + 2;
    const cols = splitCsvRow(line, delimiter, rowNum);
    if (cols.length !== headers.length) {
      throw new BadRequestException(`Linha ${rowNum} malformada no relatório CSV`);
    }
    const get = (name: string) => {
      const p = idx(name);
      return p >= 0 ? cols[p] : undefined;
    };

    const currency = (get('CURRENCY') || get('CURRENCY_ID') || '').toUpperCase();
    if (currency && currency !== 'BRL') {
      throw new BadRequestException(`Moeda incompatível na linha ${rowNum}: "${currency}"`);
    }

    let dateVal = get('DATE') || '';
    if (dateVal && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(dateVal)) {
      if (!/^GMT[+-]\d{2}$/.test(displayTimezone??'')) throw new BadRequestException(`Fuso ausente na data da linha ${rowNum}`);
      dateVal=dateVal.replace(' ','T')+displayTimezone!.replace('GMT','')+':00';
    }
    const sourceId = get('SOURCE_ID') || null;
    let recordType = (get('RECORD_TYPE') || '').toLowerCase();
    if (!recordType) {
      throw new BadRequestException(`RECORD_TYPE ausente na linha ${rowNum}`);
    }
    const description=(get('DESCRIPTION')||'').toLowerCase();
    if(recordType==='release' && description && description!=='payment') recordType='financial_adjustment';

    if (dateVal && !Number.isFinite(Date.parse(dateVal))) {
      throw new BadRequestException(`Data inválida na linha ${rowNum}: "${dateVal}"`);
    }
    if (!nonChargeTypes.has(recordType) && !dateVal) {
      throw new BadRequestException(`Data obrigatória ausente na linha ${rowNum}`);
    }

    const extRef = get('EXTERNAL_REFERENCE') || null;
    const grossCents = parseOptionalDecimalCents(get('GROSS_AMOUNT'));
    const gatewayFeeCents = parseOptionalDecimalCents(get('MP_FEE_AMOUNT')?.replace(/^-/, ''));
    const settledPlatformCommissionCents = parseOptionalDecimalCents(get('APPLICATION_FEE_AMOUNT'));
    const settledMerchantNetCents = parseOptionalDecimalCents(get('NET_CREDIT_AMOUNT'));
    const refundedCents = parseOptionalDecimalCents(get('NET_DEBIT_AMOUNT'));
    const sellerAmountCents=parseOptionalDecimalCents(get('SELLER_AMOUNT'));
    if((grossCents??0)<0 || (sellerAmountCents??0)<0 || (settledMerchantNetCents??0)<0 || ((refundedCents??0)!==0 && !nonChargeTypes.has(recordType))) recordType='financial_adjustment';

    if (
      settledMerchantNetCents !== null &&
      settledMerchantNetCents > 0 &&
      refundedCents !== null &&
      refundedCents > 0
    ) {
      throw new BadRequestException(
        `Valores conflitantes na linha ${rowNum}: crédito e débito líquidos simultâneos`,
      );
    }

    if (
      (recordType === 'release' || recordType === 'payment') &&
      grossCents !== null &&
      gatewayFeeCents !== null &&
      settledPlatformCommissionCents !== null &&
      settledMerchantNetCents !== null
    ) {
      const expectedNet =
        grossCents - gatewayFeeCents - (settledPlatformCommissionCents ?? 0);
      if (Math.abs(expectedNet - settledMerchantNetCents) > 1) {
        throw new BadRequestException(
          `Valores conflitantes na linha ${rowNum}: líquido não corresponde a bruto menos tarifas`,
        );
      }
    }

    const lineKey = nonChargeTypes.has(recordType)
      ? `${recordType}:${dateVal || i + 1}`
      : `${sourceId || 'missing'}:${recordType}:${dateVal}`;

    return {
      lineKey,
      recordType,
      providerChargeId: sourceId,
      externalReference: extRef,
      grossCents:grossCents===null?null:Math.abs(grossCents),
      gatewayFeeCents,
      settledPlatformCommissionCents,
      settledMerchantNetCents:settledMerchantNetCents===null?null:Math.abs(settledMerchantNetCents),
      refundedCents:refundedCents===null?null:Math.abs(refundedCents),
      sellerAmountCents,
      settledAt: dateVal || null,
      rawLine: { ...Object.fromEntries(headers.map((h, colIdx) => [h, cols[colIdx] ?? '']).filter(([h]) =>
        ['DATE','TRANSACTION_APPROVAL_DATE','TRANSACTION_DATE','SOURCE_ID','EXTERNAL_REFERENCE','RECORD_TYPE','GROSS_AMOUNT','MP_FEE_AMOUNT','APPLICATION_FEE_AMOUNT','SELLER_AMOUNT','NET_CREDIT_AMOUNT','NET_DEBIT_AMOUNT','CURRENCY','CURRENCY_ID','PAYMENT_METHOD','PAYMENT_METHOD_TYPE','APPLICATION_ID','USER_ID'].includes(h))),
        ...(description && /^[a-z_]+$/.test(description)?{DESCRIPTION:description}:{}),
        ...(gatewayFeeCents===null?{}:{merchantGatewayFeeCents:gatewayFeeCents}),
      },
    };
  });
}

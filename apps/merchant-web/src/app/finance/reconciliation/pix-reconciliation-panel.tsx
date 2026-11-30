'use client';

import * as React from 'react';
import { Permissions } from '@saas/permissions';
import { releaseReportDateLabel } from '@saas/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ModalForm,
} from '@saas/ui';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { apiClient } from '@/lib/api-client';
import { formatCentsBRL } from '../finance-shared';
import { useReconciliationResource } from './use-reconciliation-resource';

type PixChargeReconciliationRow = {
  chargeId: string;
  orderId: string;
  providerCode: string;
  providerChargeId: string | null;
  chargeStatus: string;
  reconciliationStatus: string;
  grossCents: number;
  contractualCommissionCents: number;
  gatewayFeeCents: number | null;
  estimatedMerchantNetCents: number;
  settledMerchantNetCents: number | null;
  netDivergenceCents: number | null;
  refundedCents: number;
  settledAt: string | null;
  evidenceSource: string | null;
  evidenceRecordedAt: string | null;
  createdAt: string;
};

type PixSettlementReportRow = {
  id: string;
  provider_code: string;
  report_type: string;
  external_report_id: string;
  provider_report_id?: string | null;
  provider_task_id?: string | null;
  source_origin: string;
  status: string;
  period_start: string | null;
  period_end: string | null;
  total_rows: number;
  reconciled_rows: number;
  quarantined_rows: number;
  skipped_rows?: number;
  conflicting_rows?: number;
  duplicate_rows: number;
  rejected_rows?: number;
  unclassified_rows?: number;
  created_at: string;
  completed_at: string | null;
};

type PixSyncEventRow = {
  id: string;
  charge_id: string | null;
  provider_code: string;
  provider_event_id: string;
  event_type: string;
  processing_status: string;
  quarantine_reason: string | null;
  signature_verified: boolean;
  created_at: string;
  processed_at: string | null;
};

type PixOverviewResponse = {
  summary: {
    pendingCount: number;
    confirmedCount?: number;
    expiredCount?: number;
    reconciledCount: number;
    divergentCount: number;
    refundedCount: number;
    gatewayFeeKnownCount?: number;
    totalGrossCents: number;
    unpaidGrossCents?: number;
    totalCommissionCents: number;
    totalGatewayFeeCents: number;
    totalEstimatedNetCents: number;
    totalSettledNetCents: number;
    settledKnownCount?:number;
    totalRefundedCents: number;
    totalDivergenceCents: number;
  };
  pagination?: {
    limit: number;
    offset: number;
    totalMatchingCharges: number;
    hasMore: boolean;
    isPartialSummary: boolean;
  };
  charges: PixChargeReconciliationRow[];
  reports: PixSettlementReportRow[];
  syncEvents?: PixSyncEventRow[];
};

type ChargeDetailResponse = {
  chargeId: string;
  orderId: string;
  providerCode: string;
  providerChargeId: string | null;
  chargeStatus: string;
  rejectedByProvider?: boolean;
  rejectionDetail?: string | null;
  splitStrategy: string;
  grossCents: number;
  contractualCommissionCents: number;
  gatewayFeeCents: number | null;
  estimatedMerchantNetCents: number;
  settledMerchantNetCents: number | null;
  refundedCents: number;
  settledPlatformCommissionCents: number | null;
  allocatedPlatformCommissionCents?:number|null;
  financialSyncStatus?:string;
  netDivergenceCents: number | null;
  reconciliationStatus: string;
  settledAt: string | null;
  reconciliations: Array<{
    id: string;
    settlement_reference: string;
    evidence_source: string;
    gross_cents: number;
    gateway_fee_cents: number | null;
    settled_merchant_net_cents: number | null;
    net_divergence_cents: number | null;
    reconciliation_status: string;
    settled_at: string | null;
    created_at: string;
  }>;
  ledgerEntries: Array<{
    id: string;
    entry_type: string;
    amount_cents: number;
    currency: string;
    notes: string | null;
    created_at: string;
  }>;
};

const PIX_REC_STATUS_LABELS: Record<string, string> = {
  pending_settlement: 'Pendente de liquidação',
  reconciled: 'Conciliada',
  divergent: 'Divergente',
  partially_refunded: 'Estorno parcial',
  refunded: 'Estornada',
};

const EVIDENCE_SOURCE_LABELS: Record<string, string> = {
  provider_api_fee_details: 'API Provedor (taxas)',
  provider_settlement_report: 'Relatório de Liberações',
  sandbox_synthetic_fixture: 'Fixture Sandbox',
};

const REPORT_ORIGIN_LABELS: Record<string, string> = {
  provider_api_async_task: 'Importação automática',
  manual_upload_fixture: 'Upload manual (quarentena)',
  sandbox_synthetic_fixture: 'Simulação sandbox',
};

const REPORT_STATUS_LABELS: Record<string, string> = {
  completed: 'Processado',
  partially_quarantined: 'Parcialmente conciliado',
  quarantined: 'Aguardando revisão',
  failed: 'Falha no processamento',
  processing: 'Em processamento',
};

function formatReportTitle(rep: Pick<PixSettlementReportRow, 'external_report_id' | 'provider_report_id'>): string {
  if (rep.provider_report_id) {
    return `Relatório nº ${rep.provider_report_id}`;
  }
  return rep.external_report_id.length > 28
    ? `${rep.external_report_id.slice(0, 24)}…`
    : rep.external_report_id;
}

function formatReportLineStatus(line: {
  processing_status: string;
  quarantine_reason?: string | null;
  diagnosticReason?: string | null;
  raw_line?: Record<string, unknown> | null;
}): { label: string; detail: string | null } {
  const statusMap: Record<string, string> = {
    reconciled: 'Conciliado',
    quarantined: 'Aguardando revisão',
    skipped_non_charge: 'Registro informativo',
    ignored_duplicate: 'Duplicado ignorado',
    conflicting_duplicate: 'Duplicidade conflitante',
  };
  const label = statusMap[line.processing_status] ?? line.processing_status;
  if (!line.quarantine_reason) {
    return { label, detail: null };
  }
  if (line.quarantine_reason === 'missing_provider_charge_id') {
    return { label, detail: 'Sem vínculo com pagamento desta loja' };
  }
  if (line.quarantine_reason === 'unsupported_record_type') {
    const rawReason = String(line.diagnosticReason ?? line.raw_line?.reason ?? '');
    if (rawReason === 'reserve_report_requires_review') {
      return { label, detail: 'Modelo de relatório requer validação financeira' };
    }
    if (rawReason === 'conflicts_with_newer_payment_api') {
      return { label, detail: 'Conflito com evidência mais recente da API' };
    }
    return { label, detail: 'Tipo de registro não suportado para conciliação automática' };
  }
  if (line.quarantine_reason === 'conflicting_line_payload') {
    return { label, detail: 'Payload divergente para mesma chave de linha' };
  }
  return { label, detail: line.quarantine_reason };
}

type ReconTab =
  | 'overview'
  | 'charges'
  | 'receivables'
  | 'fees'
  | 'refunds'
  | 'statements'
  | 'divergences'
  | 'syncs';

const RECON_TABS: Array<{ key: ReconTab; label: string }> = [
  { key: 'overview', label: 'Visão geral' },
  { key: 'charges', label: 'Cobranças' },
  { key: 'receivables', label: 'Recebíveis e liberações' },
  { key: 'fees', label: 'Taxas e comissões' },
  { key: 'refunds', label: 'Reembolsos' },
  { key: 'statements', label: 'Demonstrativos' },
  { key: 'divergences', label: 'Divergências' },
  { key: 'syncs', label: 'Histórico de sincronizações' },
];

const PAGE_LIMIT = 25;
type ReportDiagnostic = {providerPeriod?:{from:string;to:string};periodNormalized?:boolean;stage:string;httpStatus:number|null;officialCode:string|null;category:string;recoverable:boolean;attemptedAt:string;creationOutcome:string;integrityChecks?:string[];integrityReason?:string};
type ReportJobs = { enabled: boolean; timezone?:string; jobs: Array<{id:string;status:string;attempts?:number;period_start:string;period_end:string;period_timezone?:string|null;last_error:string|null;provider_task_id?:string|null;provider_report_id?:string|null;creation_outcome?:string;diagnostic?:ReportDiagnostic|null}>; events?:Array<{id:string;job_id:string;status:string;attempt:number;error_code:string|null;created_at:string;diagnostic?:ReportDiagnostic|null}> };
type ReportConfiguration = {status:string;enabled:boolean;timezone:string;version?:string;canPrepare?:boolean;sharedSettings?:boolean;missingColumns?:string[];issues?:string[]};
const EMPTY_REPORT_JOBS: ReportJobs = { enabled: false, jobs: [] };

const PIX_RECONCILIATION_PANEL_ENABLED =
  process.env.NEXT_PUBLIC_PIX_RECONCILIATION_PANEL_ENABLED === 'true';

export function PixReconciliationPanel() {
  if (!PIX_RECONCILIATION_PANEL_ENABLED) {
    return null;
  }
  return <PixReconciliationPanelContent />;
}

function PixReconciliationPanelContent() {
  const { tenantId, storeId } = useMerchantAdmin();
  // A scope switch clears all data, forms and dialogs in the same render.
  return <ScopedPixReconciliationPanel key={JSON.stringify([tenantId, storeId])} />;
}

function ScopedPixReconciliationPanel() {
  const { tenantId, storeId, can } = useMerchantAdmin();
  const canManage = can(Permissions.FINANCE_MANAGE);

  const [activeTab, setActiveTab] = React.useState<ReconTab>('overview');
  const [statusFilter, setStatusFilter] = React.useState('all');
  const [searchQ, setSearchQ] = React.useState('');
  const [fromDate, setFromDate] = React.useState('');
  const [toDate, setToDate] = React.useState('');
  const [offset, setOffset] = React.useState(0);

  const [error, setError] = React.useState<string | null>(null);

  const [showImport, setShowImport] = React.useState(false);
  const [externalReportId, setExternalReportId] = React.useState('');
  const [rawCsv, setRawCsv] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);
  const [importMessage, setImportMessage] = React.useState<string | null>(null);
  const [reportFrom,setReportFrom]=React.useState('');
  const [reportDetail,setReportDetail]=React.useState<{report?:Partial<PixSettlementReportRow>;lines:Array<{id:string;line_key?:string;record_type?:string;processing_status:string;quarantine_reason:string|null;diagnosticReason?:string|null;provider_charge_id:string|null;gross_cents?:number|null;gateway_fee_cents?:number|null;settled_merchant_net_cents?:number|null}>}|null>(null);
  const reportDetailRequest = React.useRef(0);
  const [reportTo,setReportTo]=React.useState('');
  async function reportAction(id?:string,authorizeGeneration=false) {
    if(!tenantId || !storeId) return;
    setSubmitting(true);setError(null);
    try {
      const result=await apiClient<{queued:boolean;rejected?:boolean}>(`/payments/online/pix/reconciliation/reports/jobs${id?`/${id}/retry`:''}`,{
        tenantId,storeId,method:'POST',...(!id?{body:JSON.stringify({fromDate:reportFrom,toDate:reportTo})}:authorizeGeneration?{body:JSON.stringify({authorizeGeneration:true})}:{}),
      });
      void refreshJobs(true);
      void refreshOverview(true);
      setImportMessage(result.rejected?'Geração rejeitada. Autorize uma nova geração se desejar.':!result.queued?'Já existe uma solicitação para este período.':id&&!authorizeGeneration?'Consulta agendada. Nenhuma nova geração será enviada.':'Solicitação agendada para processamento.');
    } catch(err) {setError(err instanceof Error?err.message:'Falha ao agendar relatório.');}
    finally{setSubmitting(false);}
  }
  async function prepareReports() {
    if(!tenantId||!storeId||!configuration.data?.version)return;
    if(!window.confirm('Autorizar a preparação das colunas, idioma e fuso do relatório desta conta Mercado Pago? As notificações e preferências existentes serão preservadas. A configuração pode ser compartilhada com outros sistemas.'))return;
    setSubmitting(true);setError(null);
    try{
      await apiClient('/payments/online/pix/reconciliation/reports/config/prepare',{tenantId,storeId,method:'POST',body:JSON.stringify({confirm:true,expectedVersion:configuration.data.version})});
      setImportMessage('Configuração enviada. Confira o resultado da verificação antes de solicitar o relatório.');
    }catch(err){setError(err instanceof Error?err.message:'Falha ao preparar configuração.');}
    finally{setSubmitting(false);void refreshConfiguration(true);}
  }
  async function showReport(id:string) {
    if(!tenantId || !storeId) return;
    const request = ++reportDetailRequest.current;
    try {
      const detail = await apiClient<typeof reportDetail>(`/payments/online/pix/reconciliation/reports/${id}`,{tenantId,storeId});
      if (request === reportDetailRequest.current) setReportDetail(detail);
    } catch { if (request === reportDetailRequest.current) setError('Não foi possível consultar as linhas do relatório.'); }
  }

  const [selectedChargeId, setSelectedChargeId] = React.useState<string | null>(null);
  const [chargeDetail, setChargeDetail] = React.useState<ChargeDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = React.useState(false);
  const [syncingChargeId, setSyncingChargeId] = React.useState<string | null>(null);
  const detailRequest = React.useRef(0);

  const [refundTarget, setRefundTarget] = React.useState<PixChargeReconciliationRow | null>(null);
  const [refundAmountReais, setRefundAmountReais] = React.useState('');
  const [refundReason, setRefundReason] = React.useState('');
  const [refundBusy, setRefundBusy] = React.useState(false);

  const effectiveStatus = React.useMemo(() => {
    if (activeTab === 'divergences') return 'divergent';
    if (activeTab === 'refunds') return 'refunded';
    return statusFilter;
  }, [activeTab, statusFilter]);

  const query = React.useMemo(() => {
    const qs = new URLSearchParams({
      status: effectiveStatus,
      limit: String(PAGE_LIMIT),
      offset: String(offset),
    });
    if (searchQ.trim()) qs.set('q', searchQ.trim());
    if (fromDate) qs.set('from', `${fromDate}T00:00:00.000Z`);
    if (toDate) qs.set('to', `${toDate}T23:59:59.999Z`);

    return qs.toString();
  }, [effectiveStatus, offset, searchQ, fromDate, toDate]);
  const scope = tenantId && storeId ? JSON.stringify([tenantId, storeId]) : null;
  const loadOverview = React.useCallback((signal: AbortSignal) => apiClient<PixOverviewResponse>(
    `/payments/online/pix/reconciliation/overview?${query}`, { tenantId: tenantId!, storeId: storeId!, signal },
  ), [tenantId, storeId, query]);
  const overview = useReconciliationResource(scope ? `${scope}:${query}` : null, loadOverview);
  const { data, loading, refresh: refreshOverview } = overview;
  const reportTab = activeTab === 'statements' || activeTab === 'syncs';
  const loadJobs = React.useCallback((signal: AbortSignal) => apiClient<ReportJobs>(
    '/payments/online/pix/reconciliation/reports/jobs', { tenantId: tenantId!, storeId: storeId!, signal },
  ), [tenantId, storeId]);
  const jobs = useReconciliationResource(scope, loadJobs, reportTab);
  const { refresh: refreshJobs } = jobs;
  const loadConfiguration=React.useCallback((signal:AbortSignal)=>apiClient<ReportConfiguration>('/payments/online/pix/reconciliation/reports/config',{tenantId:tenantId!,storeId:storeId!,signal}),[tenantId,storeId]);
  const configuration=useReconciliationResource(scope,loadConfiguration,reportTab);
  const {refresh:refreshConfiguration}=configuration;
  const reportJobs = jobs.data ?? EMPTY_REPORT_JOBS;
  const hasActiveJobs = reportJobs.enabled && reportJobs.jobs.some(job => ['queued','submitting','unknown','processing','ready'].includes(job.status) && (job.attempts ?? 0) < 12);
  const [visible, setVisible] = React.useState(true);

  React.useEffect(() => {
    const resume = () => {
      const isVisible = document.visibilityState === 'visible';
      setVisible(isVisible);
      if (isVisible) { void refreshOverview(); if (reportTab) {void refreshJobs();void refreshConfiguration();} }
    };
    setVisible(document.visibilityState === 'visible');
    window.addEventListener('focus', resume);
    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.removeEventListener('focus', resume);
      window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [reportTab, refreshOverview, refreshJobs, refreshConfiguration]);

  React.useEffect(() => {
    if (!reportTab || !visible || !hasActiveJobs) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => { timer = setTimeout(async () => {
      if (!active || document.visibilityState !== 'visible') return;
      await Promise.all([refreshOverview(), refreshJobs()]);
      if (active) schedule();
    }, 10000); };
    schedule();
    return () => { active = false; clearTimeout(timer); };
  }, [reportTab, visible, hasActiveJobs, refreshOverview, refreshJobs]);

  async function openChargeDetail(chargeId: string) {
    if (!tenantId || !storeId) return;
    const request = ++detailRequest.current;
    setSelectedChargeId(chargeId);
    if (selectedChargeId !== chargeId) {
      setDetailLoading(true);
      setChargeDetail(null);
    }
    try {
      const detail = await apiClient<ChargeDetailResponse>(
        `/payments/online/pix/charges/${chargeId}/reconciliation`,
        { tenantId, storeId },
      );
      if (request === detailRequest.current) setChargeDetail(detail);
    } catch (err) {
      if (request === detailRequest.current) setError(err instanceof Error ? err.message : 'Erro ao carregar detalhes da cobrança');
    } finally {
      if (request === detailRequest.current) setDetailLoading(false);
    }
  }

  function closeChargeDetail() {
    detailRequest.current++;
    setSelectedChargeId(null);
    setChargeDetail(null);
    setDetailLoading(false);
  }

  async function handleSyncCharge(chargeId: string) {
    if (!canManage || !tenantId || !storeId) return;
    setSyncingChargeId(chargeId);
    setError(null);
    try {
      const res = await apiClient<{ providerStatus: string; financialEvidenceRecorded?: boolean;settlementStatus?:string }>(
        `/payments/online/pix/charges/${chargeId}/sync`,
        { method: 'POST', tenantId, storeId },
      );
      setImportMessage(`Cobrança consultada: ${res.providerStatus}. ${res.financialEvidenceRecorded
        ? res.settlementStatus==='reconciled'?'Liquidação conciliada com evidência do provedor.':'Evidências atualizadas; consulte o estado e eventuais pendências nos detalhes.'
        : 'Sem nova evidência financeira persistida.'}`);
      void refreshOverview(true);
      void refreshJobs(true);
      if (selectedChargeId === chargeId) {
        await openChargeDetail(chargeId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao consultar cobrança no provedor');
    } finally {
      setSyncingChargeId(null);
    }
  }

  async function handleRefundSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canManage || !tenantId || !storeId || !refundTarget) return;
    setRefundBusy(true);
    setError(null);
    try {
      const parsedAmountCents = refundAmountReais.trim()
        ? Math.round(Number(refundAmountReais.replace(',', '.')) * 100)
        : undefined;
      await apiClient(`/payments/online/pix/charges/${refundTarget.chargeId}/refund`, {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          ...(parsedAmountCents && parsedAmountCents > 0 ? { amountCents: parsedAmountCents } : {}),
          reason: refundReason.trim() || 'Estorno solicitado pela conciliação',
          idempotencyKey: `ui-refund:${refundTarget.chargeId}:${Date.now()}`,
        }),
      });
      setImportMessage('Estorno registrado com sucesso.');
      setRefundTarget(null);
      setRefundAmountReais('');
      setRefundReason('');
      void refreshOverview(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao solicitar estorno');
    } finally {
      setRefundBusy(false);
    }
  }

  async function handleManualCsvImport(event: React.FormEvent) {
    event.preventDefault();
    if (!canManage || !tenantId || !storeId) return;
    setSubmitting(true);
    setError(null);
    setImportMessage(null);
    try {
      await apiClient('/payments/online/pix/reconciliation/reports/ingest', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          providerCode: 'mercado_pago',
          reportType: 'release_report',
          sourceOrigin: 'manual_upload_fixture',
          externalReportId: externalReportId.trim(),
          rawCsv,
        }),
      });
      setImportMessage(
        'Relatório importado em quarentena para auditoria (sem alterar liquidações definitivas).',
      );
      setExternalReportId('');
      setRawCsv('');
      void refreshOverview(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao importar CSV para auditoria');
    } finally {
      setSubmitting(false);
    }
  }

  const summary = data?.summary;
  const charges = data?.charges ?? [];
  const reports = data?.reports ?? [];
  const syncEvents = data?.syncEvents ?? [];
  const pagination = data?.pagination;

  return (
    <Card data-testid="pix-reconciliation-panel">
      <CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle>Conciliação Pix Online (Gateway e Liquidações)</CardTitle>
          <CardDescription>
            Separação auditável entre venda reconhecida, comissão contratual, tarifa efetiva do
            gateway, recebível antes das tarifas, carteira liberada e estornos.
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canManage && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid="pix-import-csv-toggle"
              onClick={() => setShowImport((v) => !v)}
            >
              {showImport ? 'Fechar importação' : 'Importar CSV (Quarentena)'}
            </Button>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-6">
        <div className="flex flex-wrap gap-1.5 border-b border-border pb-3">
          {RECON_TABS.map((tab) => (
            <Button
              key={tab.key}
              type="button"
              size="sm"
              variant={activeTab === tab.key ? 'primary' : 'outline'}
              onClick={() => {
                setActiveTab(tab.key);
                setOffset(0);
              }}
            >
              {tab.label}
            </Button>
          ))}
        </div>

        {(error || (!data && overview.error)) && (
          <div
            data-testid="pix-reconciliation-error"
            className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"
          >
            {error || overview.error}
          </div>
        )}
        {((data && overview.error) || jobs.error) && (
          <div role="status" data-testid="pix-refresh-warning" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>Não foi possível atualizar agora. Os últimos dados disponíveis foram mantidos.</span>
            <Button size="sm" variant="outline" onClick={() => { void refreshOverview(true); void refreshJobs(true); }}>Tentar atualizar</Button>
          </div>
        )}
        {importMessage && (
          <div
            data-testid="pix-reconciliation-import-success"
            className="rounded-md border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-700 dark:text-emerald-300"
          >
            {importMessage}
          </div>
        )}

        {canManage && showImport && (
          <form
            onSubmit={handleManualCsvImport}
            data-testid="pix-manual-import-form"
            className="space-y-3 rounded-lg border bg-muted/20 p-4"
          >
            <p className="text-xs text-muted-foreground">
              Importação manual sem verificação do provedor: as linhas entram exclusivamente em{' '}
              <strong>quarentena para auditoria</strong> e não alteram liquidações definitivas,
              comissões, tarifas ou estornos.
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs font-medium">
                <span>ID do Relatório</span>
                <input
                  type="text"
                  required
                  value={externalReportId}
                  onChange={(e) => setExternalReportId(e.target.value)}
                  placeholder="ex: mp-release-2026-11-20"
                  className="w-full rounded-md border bg-background px-3 py-2 text-sm"
                />
              </label>
            </div>
            <label className="block space-y-1 text-xs font-medium">
              <span>CSV do Relatório de Liberações</span>
              <textarea
                required
                rows={4}
                value={rawCsv}
                onChange={(e) => setRawCsv(e.target.value)}
                placeholder="DATE;SOURCE_ID;EXTERNAL_REFERENCE;RECORD_TYPE;GROSS_AMOUNT;MP_FEE_AMOUNT;APPLICATION_FEE_AMOUNT;NET_CREDIT_AMOUNT;NET_DEBIT_AMOUNT"
                className="w-full rounded-md border bg-background px-3 py-2 font-mono text-xs"
              />
            </label>
            <Button type="submit" size="sm" variant="primary" disabled={submitting}>
              {submitting ? 'Importando...' : 'Enviar para Quarentena'}
            </Button>
          </form>
        )}

        {summary && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-2 text-xs">
                <Badge variant="outline">Pendentes: {summary.pendingCount}</Badge>
                <Badge variant="outline">Conciliadas: {summary.reconciledCount}</Badge>
                <Badge variant={summary.divergentCount > 0 ? 'destructive' : 'outline'}>
                  Divergentes: {summary.divergentCount} ({formatCentsBRL(summary.totalDivergenceCents)})
                </Badge>
                <Badge variant="outline">Estornadas: {summary.refundedCount}</Badge>
              </div>
              <span className="text-[11px] text-muted-foreground">
                Indicadores agregados sobre todo o período filtrado
              </span>
            </div>

            <div
              data-testid="pix-six-metrics-grid"
              className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6"
            >
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Bruto Total (Apurado)</p>
                <p className="mt-1 text-lg font-semibold">{formatCentsBRL(summary.totalGrossCents)}</p>
              </div>
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Comissão PedeHub</p>
                <p className="mt-1 text-lg font-semibold">
                  {formatCentsBRL(summary.totalCommissionCents)}
                </p>
              </div>
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Tarifas Gateway</p>
                <p className="mt-1 text-lg font-semibold">
                  {summary.confirmedCount !== undefined &&
                  summary.confirmedCount > 0 &&
                  (summary.gatewayFeeKnownCount ?? 0) === 0
                    ? 'Indisponível'
                    : formatCentsBRL(summary.totalGatewayFeeCents)}
                </p>
                {summary.confirmedCount !== undefined && summary.confirmedCount > 0 && (
                  <p className="text-[10px] text-muted-foreground">
                    Cobertura: {summary.gatewayFeeKnownCount ?? 0}/{summary.confirmedCount}
                  </p>
                )}
              </div>
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Recebível antes das tarifas</p>
                <p className="mt-1 text-lg font-semibold">
                  {formatCentsBRL(summary.totalEstimatedNetCents)}
                </p>
              </div>
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Liberado Carteira MP</p>
                <p className="mt-1 text-lg font-semibold">
                  {(summary.settledKnownCount ?? 0) === 0 && (summary.confirmedCount ?? 0) > 0
                    ? 'Aguardando liberação'
                    : formatCentsBRL(summary.totalSettledNetCents)}
                </p>
              </div>
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Estornos</p>
                <p className="mt-1 text-lg font-semibold">
                  {formatCentsBRL(summary.totalRefundedCents)}
                </p>
              </div>
            </div>
          </div>
        )}

        {(activeTab === 'overview' ||
          activeTab === 'charges' ||
          activeTab === 'receivables' ||
          activeTab === 'fees' ||
          activeTab === 'refunds' ||
          activeTab === 'divergences') && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              {activeTab !== 'divergences' && activeTab !== 'refunds' && (
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { key: 'all', label: 'Todas' },
                    { key: 'pending_settlement', label: 'Pendentes' },
                    { key: 'reconciled', label: 'Conciliadas' },
                    { key: 'divergent', label: 'Divergentes' },
                    { key: 'partially_refunded', label: 'Estorno parcial' },
                    { key: 'refunded', label: 'Estornadas' },
                  ].map((opt) => (
                    <Button
                      key={opt.key}
                      type="button"
                      size="sm"
                      variant={statusFilter === opt.key ? 'primary' : 'outline'}
                      onClick={() => {
                        setStatusFilter(opt.key);
                        setOffset(0);
                      }}
                    >
                      {opt.label}
                    </Button>
                  ))}
                </div>
              )}
              <input
                type="search"
                value={searchQ}
                onChange={(e) => {
                  setSearchQ(e.target.value);
                  setOffset(0);
                }}
                placeholder="Buscar ID cobrança MP ou UUID..."
                className="h-8 rounded-md border bg-background px-2.5 text-xs"
              />
              <input
                type="date"
                value={fromDate}
                onChange={(e) => {
                  setFromDate(e.target.value);
                  setOffset(0);
                }}
                className="h-8 rounded-md border bg-background px-2 text-xs"
              />
              <input
                type="date"
                value={toDate}
                onChange={(e) => {
                  setToDate(e.target.value);
                  setOffset(0);
                }}
                className="h-8 rounded-md border bg-background px-2 text-xs"
              />
            </div>

            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-left text-sm">
                <thead className="border-b bg-muted/40 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">Cobrança</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Bruto</th>
                    <th className="px-3 py-2">Comissão</th>
                    <th className="px-3 py-2">Tarifa Gateway</th>
                    <th className="px-3 py-2">Recebível antes das tarifas</th>
                    <th className="px-3 py-2">Liberado MP</th>
                    <th className="px-3 py-2">Divergência</th>
                    <th className="px-3 py-2">Estornos</th>
                    <th className="px-3 py-2">Evidência / Data</th>
                    <th className="px-3 py-2 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {loading && (
                    <tr>
                      <td colSpan={11} className="px-3 py-6 text-center text-muted-foreground">
                        Carregando conciliação Pix...
                      </td>
                    </tr>
                  )}
                  {!loading && charges.length === 0 && (
                    <tr>
                      <td colSpan={11} className="px-3 py-6 text-center text-muted-foreground">
                        Nenhuma cobrança Pix online registrada para esta unidade neste filtro.
                      </td>
                    </tr>
                  )}
                  {!loading &&
                    charges.map((row) => (
                      <tr key={row.chargeId} className="hover:bg-muted/20">
                        <td className="px-3 py-2 font-mono text-xs">
                          {row.providerChargeId || row.chargeId.slice(0, 8)}
                        </td>
                        <td className="px-3 py-2">
                          <Badge
                            variant={
                              row.reconciliationStatus === 'divergent' ? 'destructive' : 'secondary'
                            }
                          >
                            {PIX_REC_STATUS_LABELS[row.reconciliationStatus] ??
                              row.reconciliationStatus}
                          </Badge>
                        </td>
                        <td className="px-3 py-2">{formatCentsBRL(row.grossCents)}</td>
                        <td className="px-3 py-2">
                          {formatCentsBRL(row.contractualCommissionCents)}
                        </td>
                        <td className="px-3 py-2">
                          {row.gatewayFeeCents === null ? (
                            <span className="text-xs text-muted-foreground">Indisponível</span>
                          ) : (
                            formatCentsBRL(row.gatewayFeeCents)
                          )}
                        </td>
                        <td className="px-3 py-2">
                          {formatCentsBRL(row.estimatedMerchantNetCents)}
                        </td>
                        <td className="px-3 py-2">
                          {row.settledMerchantNetCents === null ? (
                            <span className="text-xs text-muted-foreground">Aguardando liberação</span>
                          ) : (
                            formatCentsBRL(row.settledMerchantNetCents)
                          )}
                        </td>
                        <td className="px-3 py-2">
                          {row.netDivergenceCents === null
                            ? '—'
                            : formatCentsBRL(row.netDivergenceCents)}
                        </td>
                        <td className="px-3 py-2">{formatCentsBRL(row.refundedCents)}</td>
                        <td className="px-3 py-2 text-xs text-muted-foreground">
                          <div>
                            {row.evidenceSource
                              ? (EVIDENCE_SOURCE_LABELS[row.evidenceSource] ?? row.evidenceSource)
                              : 'Sem evidência externa'}
                          </div>
                          <div>
                            {row.settledAt
                              ? new Date(row.settledAt).toLocaleDateString('pt-BR')
                              : new Date(row.createdAt).toLocaleDateString('pt-BR')}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right">
                          <div className="flex justify-end gap-1">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => void openChargeDetail(row.chargeId)}
                            >
                              Detalhes
                            </Button>
                            {canManage &&
                              row.providerChargeId &&
                              row.chargeStatus === 'confirmed' && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => setRefundTarget(row)}
                                >
                                  Estornar
                                </Button>
                              )}
                          </div>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>

            {pagination && (
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>
                  Exibindo {charges.length} de {pagination.totalMatchingCharges} cobranças
                </span>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={offset === 0}
                    onClick={() => setOffset((o) => Math.max(0, o - PAGE_LIMIT))}
                  >
                    Anterior
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!pagination.hasMore}
                    onClick={() => setOffset((o) => o + PAGE_LIMIT)}
                  >
                    Próxima
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab==='statements' && <section className="space-y-3 rounded-lg border p-4">
          <h3 className="text-sm font-semibold">Relatório oficial Mercado Pago</h3>
          <div className="space-y-2 text-sm" data-testid="pix-report-configuration">
            <p>{({configured:'Relatórios configurados',missing:'Configuração inicial necessária',incompatible:'Configuração incompatível',permission_denied:'Permissão insuficiente para relatórios',unavailable:'Não foi possível verificar a configuração'} as Record<string,string>)[configuration.data?.status??'']??'Verificando configuração do relatório…'}</p>
            <p className="text-xs text-muted-foreground">Os dias selecionados usam o fuso {configuration.data?.timezone??reportJobs.timezone??'da loja'}. Configurações compartilhadas exigem revisão antes de qualquer mudança.</p>
            {configuration.data?.sharedSettings && <p className="text-xs">Há integração externa ou cabeçalhos personalizados. Revise a configuração no Mercado Pago para preservá-los.</p>}
            {canManage&&configuration.data?.canPrepare&&configuration.data.status!=='configured'&&<Button variant="outline" disabled={submitting||!configuration.data.enabled} onClick={()=>void prepareReports()}>Preparar integração</Button>}
            {configuration.data?.missingColumns?.length ? <details className="text-xs"><summary>Ver colunas necessárias</summary>{configuration.data.missingColumns.join(', ')}</details>:null}
            {(configuration.error||['unavailable','permission_denied'].includes(configuration.data?.status??''))&&<Button size="sm" variant="outline" onClick={()=>void refreshConfiguration(true)}>Verificar configuração</Button>}
          </div>
          {!reportJobs.enabled && <p className="text-sm text-muted-foreground">Sincronização oficial desativada. Importações manuais permanecem em quarentena.</p>}
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-sm">De <input aria-label="Início do relatório" type="date" value={reportFrom} onChange={e=>setReportFrom(e.target.value)} className="rounded border p-2" /></label>
            <label className="text-sm">Até <input aria-label="Fim do relatório" type="date" value={reportTo} onChange={e=>setReportTo(e.target.value)} className="rounded border p-2" /></label>
            {canManage && <Button disabled={!reportJobs.enabled || submitting || !reportFrom || !reportTo || configuration.data?.status!=='configured'} onClick={()=>void reportAction()}>Solicitar relatório oficial</Button>}
          </div>
          <p className="text-xs text-muted-foreground">Período passado de até 31 dias. O andamento é atualizado automaticamente.</p>
          {reportJobs.jobs.map(job=><div key={job.id} className="flex flex-wrap items-center justify-between gap-2 border-t py-2 text-sm">
            <span>{releaseReportDateLabel(job.period_start,job.period_timezone||'UTC')} – {releaseReportDateLabel(job.period_end,job.period_timezone||'UTC')}{!job.period_timezone&&<small className="block text-muted-foreground">UTC · período legado preservado</small>}</span>
            <span>{job.creation_outcome==='rejected'&&['failed','unknown'].includes(job.status)?'Geração rejeitada':(({queued:'Agendado',submitting:'Solicitando',processing:'Gerando / sincronizando',ready:'Disponível',completed:'Processado',unknown:'Aguardando confirmação do provedor',failed:'Falha na sincronização'} as Record<string,string>)[job.status] ?? job.status)}</span>
            {canManage && ['failed','unknown'].includes(job.status) && <Button variant="outline" disabled={!reportJobs.enabled || submitting} onClick={()=>void reportAction(job.id)}>Retomar consulta</Button>}
            {(job.provider_task_id||job.provider_report_id)&&<small className="w-full break-all text-muted-foreground">Task ID: {job.provider_task_id??'não confirmado'} · Report ID: {job.provider_report_id??'não confirmado'}</small>}
            {job.diagnostic?.periodNormalized&&job.diagnostic.providerPeriod&&<small className="w-full text-muted-foreground">Período confirmado pelo provedor: {releaseReportDateLabel(job.diagnostic.providerPeriod.from,reportJobs.timezone)} – {releaseReportDateLabel(job.diagnostic.providerPeriod.to,reportJobs.timezone)}</small>}
            {job.creation_outcome==='rejected'&&<p className="w-full text-xs">{(job.diagnostic?.officialCode==='invalid_begin_date'||(reportJobs.events??[]).some(e=>e.job_id===job.id&&e.diagnostic?.officialCode==='invalid_begin_date'))?'Data inicial rejeitada pelo Mercado Pago. A solicitação não foi criada.':'A geração foi rejeitada pelo Mercado Pago.'}</p>}
            {job.diagnostic&&job.diagnostic.category!=='success'&&<details className="w-full text-xs text-muted-foreground"><summary>Detalhes técnicos</summary>
              Etapa: {job.diagnostic.stage} · {job.diagnostic.category}{job.diagnostic.httpStatus?` · HTTP ${job.diagnostic.httpStatus}`:''}{job.diagnostic.officialCode?` · ${job.diagnostic.officialCode}`:''}{job.diagnostic.integrityReason?` · ${job.diagnostic.integrityReason}`:''}{job.diagnostic.integrityChecks?.length?` · ${job.diagnostic.integrityChecks.join(', ')}`:''}. {job.creation_outcome==='unknown'?'Criação não confirmada; uma nova geração automática está bloqueada.':''}
            </details>}
            {canManage&&['failed','unknown'].includes(job.status)&&['not_submitted','rejected'].includes(job.creation_outcome??'')&&!job.provider_task_id&&!job.provider_report_id&&<Button variant="outline" disabled={submitting||!reportJobs.enabled||configuration.data?.status!=='configured'} onClick={()=>{if(window.confirm('A tentativa anterior foi rejeitada ou não foi enviada. Autorizar uma nova geração para o mesmo período?'))void reportAction(job.id,true);}}>Autorizar nova geração</Button>}
          </div>)}
        </section>}
        {(activeTab === 'overview' || activeTab === 'statements') && reports.length > 0 && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Demonstrativos importados</h3>
              <span className="text-xs text-muted-foreground">
                Processamento técnico concluído não libera automaticamente itens em revisão financeira.
              </span>
            </div>
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-left text-xs">
                <thead className="border-b bg-muted/40 uppercase text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">Demonstrativo</th>
                    <th className="px-3 py-2">Período</th>
                    <th className="px-3 py-2">Importado em</th>
                    <th className="px-3 py-2">Origem</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Registros</th>
                    <th className="px-3 py-2">Detalhes</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {reports.map((rep) => (
                    <tr key={rep.id}>
                      <td className="px-3 py-2">
                        <div className="font-medium">{formatReportTitle(rep)}</div>
                        <details className="text-[11px] text-muted-foreground">
                          <summary className="cursor-pointer">Identificadores técnicos</summary>
                          <div className="mt-1 space-y-0.5 font-mono break-all">
                            <div>ID interno: {rep.id}</div>
                            <div>Chave externa: {rep.external_report_id}</div>
                            {rep.provider_task_id && <div>Task ID: {rep.provider_task_id}</div>}
                            {rep.provider_report_id && <div>Report ID: {rep.provider_report_id}</div>}
                            <div>Origem original: {rep.source_origin}</div>
                            <div>Status original: {rep.status}</div>
                          </div>
                        </details>
                      </td>
                      <td className="px-3 py-2">
                        {rep.period_start && rep.period_end
                          ? `${releaseReportDateLabel(rep.period_start, reportJobs.timezone || 'UTC')} – ${releaseReportDateLabel(rep.period_end, reportJobs.timezone || 'UTC')}`
                          : '—'}
                      </td>
                      <td className="px-3 py-2">
                        {new Date(rep.completed_at ?? rep.created_at).toLocaleString('pt-BR')}
                      </td>
                      <td className="px-3 py-2">{REPORT_ORIGIN_LABELS[rep.source_origin] ?? rep.source_origin}</td>
                      <td className="px-3 py-2">
                        <Badge variant={rep.status === 'quarantined' || rep.status === 'failed' ? 'destructive' : 'secondary'}>
                          {REPORT_STATUS_LABELS[rep.status] ?? rep.status}
                        </Badge>
                      </td>
                      <td className="px-3 py-2">
                        <div className="space-y-0.5">
                          <div>Recebidas: <strong>{rep.total_rows}</strong></div>
                          <div className="text-[11px] text-muted-foreground">
                            Conciliadas: {rep.reconciled_rows} · Revisão: {rep.quarantined_rows} · Informativas: {rep.skipped_rows ?? 0} · Duplicadas: {rep.duplicate_rows}{(rep.conflicting_rows ?? 0) > 0 ? ` · Conflitantes: ${rep.conflicting_rows}` : ''}{(rep.unclassified_rows ?? 0) > 0 ? ` · Não classificadas (histórico): ${rep.unclassified_rows}` : ''}
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-2"><Button variant="outline" size="sm" onClick={()=>void showReport(rep.id)}>Ver linhas</Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {(activeTab==='statements' || activeTab==='overview') && reportDetail && <div className="space-y-3 rounded-lg border p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-semibold">Detalhamento das linhas do demonstrativo (até 200)</h3>
              <p className="text-xs text-muted-foreground">
                Recebidas: {reportDetail.report?.total_rows ?? 0} · Conciliadas: {reportDetail.report?.reconciled_rows ?? 0} · Aguardando revisão: {reportDetail.report?.quarantined_rows ?? 0} · Informativos: {reportDetail.report?.skipped_rows ?? 0} · Duplicadas: {reportDetail.report?.duplicate_rows ?? 0}{(reportDetail.report?.unclassified_rows ?? 0) > 0 ? ` · Não classificadas (histórico): ${reportDetail.report?.unclassified_rows}` : ''}
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={()=>{reportDetailRequest.current++;setReportDetail(null);}}>Fechar</Button>
          </div>
          <div className="space-y-2">
            {reportDetail.lines.map((line) => {
              const info = formatReportLineStatus(line);
              return (
                <div key={line.id} className="rounded border p-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">
                      {line.provider_charge_id ? `Pagamento ${line.provider_charge_id}` : 'Registro sem pagamento vinculado'}
                      {' — '}
                      {info.label}
                      {info.detail ? ` (${info.detail})` : ''}
                    </span>
                    <span className="text-muted-foreground">
                      {line.gross_cents != null ? `Bruto: ${formatCentsBRL(line.gross_cents)}` : 'Sem valor bruto'}
                      {line.gateway_fee_cents != null ? ` · Tarifa: ${formatCentsBRL(line.gateway_fee_cents)}` : ''}
                      {line.settled_merchant_net_cents != null ? ` · Líquido lojista: ${formatCentsBRL(line.settled_merchant_net_cents)}` : ''}
                    </span>
                  </div>
                  <details className="mt-1 text-[11px] text-muted-foreground">
                    <summary className="cursor-pointer">Detalhes técnicos da linha</summary>
                    <div className="mt-1 font-mono break-all">
                      ID: {line.id}{line.record_type ? ` · record_type: ${line.record_type}` : ''} · processing_status: {line.processing_status}
                      {line.quarantine_reason ? ` · quarantine_reason: ${line.quarantine_reason}` : ''}
                      {line.line_key ? ` · line_key: ${line.line_key}` : ''}
                    </div>
                  </details>
                </div>
              );
            })}
          </div>
        </div>}
        {activeTab === 'syncs' && (
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">Histórico de Webhooks e Sincronizações</h3>
            {(reportJobs.events??[]).length>0 && <div className="rounded border p-3 text-xs">
              <h4 className="mb-2 font-semibold">Sincronizações de demonstrativos oficiais</h4>
              {(reportJobs.events??[]).map(event=><p key={event.id}>{new Date(event.created_at).toLocaleString('pt-BR')} — {({queued:'Agendado',submitting:'Solicitação em andamento',processing:'Processando',completed:'Concluído',failed:'Falha na sincronização',unknown:'Aguardando confirmação do provedor'} as Record<string,string>)[event.status] ?? event.status} · tentativa {event.attempt}</p>)}
            </div>}
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-left text-xs">
                <thead className="border-b bg-muted/40 uppercase text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2">Evento Provedor</th>
                    <th className="px-3 py-2">Tipo</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Assinatura</th>
                    <th className="px-3 py-2">Motivo Quarentena</th>
                    <th className="px-3 py-2">Recebido em</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {syncEvents.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-3 py-6 text-center text-muted-foreground">
                        Nenhum evento de webhook registrado para as cobranças exibidas.
                      </td>
                    </tr>
                  ) : (
                    syncEvents.map((ev) => (
                      <tr key={ev.id}>
                        <td className="px-3 py-2 font-mono">{ev.provider_event_id}</td>
                        <td className="px-3 py-2">{ev.event_type}</td>
                        <td className="px-3 py-2">
                          <Badge
                            variant={
                              ev.processing_status === 'quarantined' ||
                              ev.processing_status === 'failed'
                                ? 'destructive'
                                : 'secondary'
                            }
                          >
                            {ev.processing_status}
                          </Badge>
                        </td>
                        <td className="px-3 py-2">{ev.signature_verified ? 'Válida' : 'Não'}</td>
                        <td className="px-3 py-2">{ev.quarantine_reason ?? '—'}</td>
                        <td className="px-3 py-2">
                          {new Date(ev.created_at).toLocaleString('pt-BR')}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {selectedChargeId && (
          <div
            role="dialog"
            aria-label="Detalhes da cobrança Pix"
            className="fixed inset-0 z-50 flex justify-end bg-black/40"
            onClick={closeChargeDetail}
          >
            <div
              className="h-full w-full max-w-lg overflow-y-auto bg-background p-6 shadow-xl space-y-5"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b pb-3">
                <div>
                  <h3 className="text-base font-bold">Detalhes da Cobrança Pix</h3>
                  <p className="text-xs font-mono text-muted-foreground">{selectedChargeId}</p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={closeChargeDetail}
                >
                  Fechar
                </Button>
              </div>

              {detailLoading && (
                <p className="text-sm text-muted-foreground">Carregando detalhes...</p>
              )}

              {chargeDetail && (
                <div className="space-y-4 text-xs">
                  {chargeDetail.rejectedByProvider && (
                    <div className="rounded-lg border p-2.5">
                      <p className="font-semibold">Cobrança recusada pelo Mercado Pago</p>
                      <p className="text-muted-foreground">
                        {chargeDetail.rejectionDetail === 'rejected_high_risk' && 'A operação foi recusada na avaliação de risco. '}
                        {chargeDetail.rejectionDetail ? (
                          <>Código do Mercado Pago <code>{chargeDetail.rejectionDetail}</code></>
                        ) : 'O motivo da recusa ainda está indisponível.'}
                      </p>
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-lg border p-2.5">
                      <span className="text-muted-foreground">Bruto</span>
                      <p className="text-sm font-semibold">
                        {formatCentsBRL(chargeDetail.grossCents)}
                      </p>
                    </div>
                    <div className="rounded-lg border p-2.5">
                      <span className="text-muted-foreground">Comissão PedeHub</span>
                      <p className="text-sm font-semibold">
                        {formatCentsBRL(chargeDetail.contractualCommissionCents)}
                      </p>
                    </div>
                    <div className="rounded-lg border p-2.5">
                      <span className="text-muted-foreground">Tarifa Gateway</span>
                      <p className="text-sm font-semibold">
                        {chargeDetail.gatewayFeeCents === null
                          ? 'Indisponível'
                          : formatCentsBRL(chargeDetail.gatewayFeeCents)}
                      </p>
                    </div>
                    <div className="rounded-lg border p-2.5">
                      <span className="text-muted-foreground">Recebível antes das tarifas</span>
                      <p className="text-sm font-semibold">
                        {formatCentsBRL(chargeDetail.estimatedMerchantNetCents)}
                      </p>
                    </div>
                    <div className="rounded-lg border p-2.5">
                      <span className="text-muted-foreground">Liberado Carteira MP</span>
                      <p className="text-sm font-semibold">
                        {chargeDetail.settledMerchantNetCents === null
                          ? 'Aguardando liberação'
                          : formatCentsBRL(chargeDetail.settledMerchantNetCents)}
                      </p>
                    </div>
                    <div className="rounded-lg border p-2.5">
                      <span className="text-muted-foreground">Estornado</span>
                      <p className="text-sm font-semibold">
                        {formatCentsBRL(chargeDetail.refundedCents)}
                      </p>
                    </div>
                  </div>

                  {canManage && chargeDetail.providerChargeId && (
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={syncingChargeId === chargeDetail.chargeId}
                        onClick={() => void handleSyncCharge(chargeDetail.chargeId)}
                      >
                        {syncingChargeId === chargeDetail.chargeId
                          ? 'Consultando...'
                          : 'Consultar no Mercado Pago'}
                      </Button>
                    </div>
                  )}

                  <p className="text-xs text-muted-foreground">Comissão destinada à plataforma: {chargeDetail.allocatedPlatformCommissionCents == null ? 'Indisponível' : formatCentsBRL(chargeDetail.allocatedPlatformCommissionCents)}. Comissão liquidada na plataforma: {chargeDetail.settledPlatformCommissionCents === null ? 'Aguardando comprovação' : formatCentsBRL(chargeDetail.settledPlatformCommissionCents)}.</p>
                  <div className="space-y-2">
                    <p className="text-xs text-muted-foreground">Escrituração: {({pending:'Aguardando contabilização',outbox_queued:'Encaminhado à outbox financeira',routing_issue:'Configurar roteamento financeiro',not_applicable:'Não aplicável'} as Record<string,string>)[chargeDetail.financialSyncStatus??'pending']}.</p>
                    <h4 className="font-semibold">Lançamentos de Comissão</h4>
                    {chargeDetail.ledgerEntries.length === 0 ? (
                      <p className="text-muted-foreground">Nenhum lançamento registrado.</p>
                    ) : (
                      <div className="space-y-1">
                        {chargeDetail.ledgerEntries.map((le) => (
                          <div
                            key={le.id}
                            className="flex items-center justify-between rounded border px-2.5 py-1.5"
                          >
                            <span>{le.entry_type}</span>
                            <span className="font-semibold">{formatCentsBRL(le.amount_cents)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        <ModalForm
          open={Boolean(refundTarget)}
          onOpenChange={(next) => {
            if (!next) setRefundTarget(null);
          }}
          title="Solicitar Estorno Pix Online"
          description="Informe o valor parcial em reais ou deixe em branco para estorno total do saldo restante."
          submitLabel="Confirmar Estorno"
          isLoading={refundBusy}
          onSubmit={handleRefundSubmit}
        >
          <div className="space-y-3 text-xs">
            <label className="block space-y-1">
              <span className="font-medium">Valor em R$ (opcional para parcial)</span>
              <input
                type="text"
                value={refundAmountReais}
                onChange={(e) => setRefundAmountReais(e.target.value)}
                placeholder="Ex: 15,00 (vazio = total)"
                className="w-full rounded-md border bg-background px-3 py-2 text-sm"
              />
            </label>
            <label className="block space-y-1">
              <span className="font-medium">Motivo do estorno</span>
              <input
                type="text"
                required
                minLength={3}
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                placeholder="Ex: Cancelamento a pedido do cliente"
                className="w-full rounded-md border bg-background px-3 py-2 text-sm"
              />
            </label>
          </div>
        </ModalForm>
      </CardContent>
    </Card>
  );
}

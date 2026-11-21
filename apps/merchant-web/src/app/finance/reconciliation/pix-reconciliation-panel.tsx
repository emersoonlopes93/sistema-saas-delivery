'use client';

import * as React from 'react';
import { Permissions } from '@saas/permissions';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@saas/ui';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { apiClient } from '@/lib/api-client';
import { formatCentsBRL } from '../finance-shared';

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
  source_origin: string;
  status: string;
  period_start: string | null;
  period_end: string | null;
  total_rows: number;
  reconciled_rows: number;
  quarantined_rows: number;
  duplicate_rows: number;
  created_at: string;
  completed_at: string | null;
};

type PixOverviewResponse = {
  summary: {
    pendingCount: number;
    reconciledCount: number;
    divergentCount: number;
    refundedCount: number;
    totalGrossCents: number;
    totalCommissionCents: number;
    totalGatewayFeeCents: number;
    totalEstimatedNetCents: number;
    totalSettledNetCents: number;
    totalRefundedCents: number;
    totalDivergenceCents: number;
  };
  charges: PixChargeReconciliationRow[];
  reports: PixSettlementReportRow[];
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

const PIX_RECONCILIATION_PANEL_ENABLED =
  process.env.NEXT_PUBLIC_PIX_RECONCILIATION_PANEL_ENABLED === 'true';

export function PixReconciliationPanel() {
  if (!PIX_RECONCILIATION_PANEL_ENABLED) {
    return null;
  }
  return <PixReconciliationPanelContent />;
}

function PixReconciliationPanelContent() {
  const { tenantId, storeId, can } = useMerchantAdmin();
  const canManage = can(Permissions.FINANCE_MANAGE);
  const [statusFilter, setStatusFilter] = React.useState('all');
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [data, setData] = React.useState<PixOverviewResponse | null>(null);
  const [showImport, setShowImport] = React.useState(false);
  const [externalReportId, setExternalReportId] = React.useState('');
  const [rawCsv, setRawCsv] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);
  const [importMessage, setImportMessage] = React.useState<string | null>(null);
  const [reloadSeq, setReloadSeq] = React.useState(0);

  React.useEffect(() => {
    setData(null);
    if (!tenantId || !storeId) return;
    let active = true;
    setLoading(true);
    setError(null);

    apiClient<PixOverviewResponse>(
      `/payments/online/pix/reconciliation/overview?status=${encodeURIComponent(statusFilter)}`,
      { tenantId, storeId },
    )
      .then(res => {
        if (active) setData(res);
      })
      .catch(err => {
        if (active) setError(err instanceof Error ? err.message : 'Erro ao carregar conciliação Pix');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [tenantId, storeId, statusFilter, reloadSeq]);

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
      setImportMessage('Relatório importado em quarentena para auditoria (sem alterar liquidações definitivas).');
      setExternalReportId('');
      setRawCsv('');
      setReloadSeq(s => s + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao importar CSV para auditoria');
    } finally {
      setSubmitting(false);
    }
  }

  const summary = data?.summary;

  return (
    <Card data-testid="pix-reconciliation-panel">
      <CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle>Conciliação Pix Online (Gateway e Liquidações)</CardTitle>
          <CardDescription>
            Separação auditável entre bruto, comissão contratual, tarifa efetiva do gateway, líquido
            estimado, líquido liquidado e estornos da unidade selecionada.
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {[
            { key: 'all', label: 'Todas' },
            { key: 'pending_settlement', label: 'Pendentes' },
            { key: 'reconciled', label: 'Conciliadas' },
            { key: 'divergent', label: 'Divergentes' },
            { key: 'partially_refunded', label: 'Estorno parcial' },
            { key: 'refunded', label: 'Estornadas' },
          ].map(opt => (
            <Button
              key={opt.key}
              type="button"
              size="sm"
              variant={statusFilter === opt.key ? 'primary' : 'outline'}
              onClick={() => setStatusFilter(opt.key)}
            >
              {opt.label}
            </Button>
          ))}
          {canManage && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid="pix-import-csv-toggle"
              onClick={() => setShowImport(v => !v)}
            >
              {showImport ? 'Fechar importação' : 'Importar CSV (Quarentena)'}
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        {error && (
          <div
            data-testid="pix-reconciliation-error"
            className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"
          >
            {error}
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
                  onChange={e => setExternalReportId(e.target.value)}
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
                onChange={e => setRawCsv(e.target.value)}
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
            <div className="flex flex-wrap gap-2 text-xs">
              <Badge variant="outline">Pendentes: {summary.pendingCount}</Badge>
              <Badge variant="outline">Conciliadas: {summary.reconciledCount}</Badge>
              <Badge variant={summary.divergentCount > 0 ? 'destructive' : 'outline'}>
                Divergentes: {summary.divergentCount} ({formatCentsBRL(summary.totalDivergenceCents)})
              </Badge>
              <Badge variant="outline">Estornadas: {summary.refundedCount}</Badge>
            </div>
            <div
              data-testid="pix-six-metrics-grid"
              className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6"
            >
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Bruto Total</p>
                <p className="mt-1 text-lg font-semibold">{formatCentsBRL(summary.totalGrossCents)}</p>
              </div>
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Comissão Plataforma</p>
                <p className="mt-1 text-lg font-semibold">{formatCentsBRL(summary.totalCommissionCents)}</p>
              </div>
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Tarifas Gateway</p>
                <p className="mt-1 text-lg font-semibold">{formatCentsBRL(summary.totalGatewayFeeCents)}</p>
              </div>
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Líquido Estimado</p>
                <p className="mt-1 text-lg font-semibold">{formatCentsBRL(summary.totalEstimatedNetCents)}</p>
              </div>
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Líquido Liquidado</p>
                <p className="mt-1 text-lg font-semibold">{formatCentsBRL(summary.totalSettledNetCents)}</p>
              </div>
              <div className="rounded-lg border p-3">
                <p className="text-xs text-muted-foreground">Estornos</p>
                <p className="mt-1 text-lg font-semibold">{formatCentsBRL(summary.totalRefundedCents)}</p>
              </div>
            </div>
          </div>
        )}

        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-left text-sm">
            <thead className="border-b bg-muted/40 text-xs uppercase text-muted-foreground">
              <tr>
                <th className="px-3 py-2">Cobrança</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Bruto</th>
                <th className="px-3 py-2">Comissão</th>
                <th className="px-3 py-2">Tarifa Gateway</th>
                <th className="px-3 py-2">Líquido Estimado</th>
                <th className="px-3 py-2">Líquido Liquidado</th>
                <th className="px-3 py-2">Divergência</th>
                <th className="px-3 py-2">Estornos</th>
                <th className="px-3 py-2">Evidência / Data</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {loading && (
                <tr>
                  <td colSpan={10} className="px-3 py-6 text-center text-muted-foreground">
                    Carregando conciliação Pix...
                  </td>
                </tr>
              )}
              {!loading && (!data || data.charges.length === 0) && (
                <tr>
                  <td colSpan={10} className="px-3 py-6 text-center text-muted-foreground">
                    Nenhuma cobrança Pix online registrada para esta unidade neste filtro.
                  </td>
                </tr>
              )}
              {!loading &&
                data?.charges.map(row => (
                  <tr key={row.chargeId} className="hover:bg-muted/20">
                    <td className="px-3 py-2 font-mono text-xs">
                      {row.providerChargeId || row.chargeId.slice(0, 8)}
                    </td>
                    <td className="px-3 py-2">
                      <Badge variant={row.reconciliationStatus === 'divergent' ? 'destructive' : 'secondary'}>
                        {PIX_REC_STATUS_LABELS[row.reconciliationStatus] || row.reconciliationStatus}
                      </Badge>
                    </td>
                    <td className="px-3 py-2">{formatCentsBRL(row.grossCents)}</td>
                    <td className="px-3 py-2">{formatCentsBRL(row.contractualCommissionCents)}</td>
                    <td className="px-3 py-2">
                      {row.gatewayFeeCents === null ? (
                        <span className="text-xs text-muted-foreground">Pendente</span>
                      ) : (
                        formatCentsBRL(row.gatewayFeeCents)
                      )}
                    </td>
                    <td className="px-3 py-2">{formatCentsBRL(row.estimatedMerchantNetCents)}</td>
                    <td className="px-3 py-2">
                      {row.settledMerchantNetCents === null ? (
                        <span className="text-xs text-muted-foreground">Aguardando liquidação</span>
                      ) : (
                        formatCentsBRL(row.settledMerchantNetCents)
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {row.netDivergenceCents === null ? (
                        <span className="text-xs text-muted-foreground">—</span>
                      ) : (
                        formatCentsBRL(row.netDivergenceCents)
                      )}
                    </td>
                    <td className="px-3 py-2">{formatCentsBRL(row.refundedCents)}</td>
                    <td className="px-3 py-2 text-xs text-muted-foreground">
                      <div>
                        {row.evidenceSource
                          ? EVIDENCE_SOURCE_LABELS[row.evidenceSource] || row.evidenceSource
                          : 'Sem evidência'}
                      </div>
                      <div>{row.settledAt ? new Date(row.settledAt).toLocaleString('pt-BR') : '—'}</div>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>

        <div className="space-y-2">
          <h4 className="text-sm font-medium">Relatórios de Liquidação Ingeridos</h4>
          {(!data || data.reports.length === 0) ? (
            <p className="text-xs text-muted-foreground">
              Nenhum relatório de liquidação ingerido para esta loja até o momento.
            </p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {data.reports.map(rep => (
                <div key={rep.id} className="rounded-md border p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-medium">{rep.external_report_id}</span>
                    <Badge variant="outline">{rep.status}</Badge>
                  </div>
                  <div className="mt-1 text-muted-foreground">
                    {rep.report_type} · {rep.source_origin}
                  </div>
                  <div className="mt-1">
                    Linhas: {rep.total_rows} · Conciliadas: {rep.reconciled_rows} · Quarentena:{' '}
                    {rep.quarantined_rows} · Duplicadas: {rep.duplicate_rows}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

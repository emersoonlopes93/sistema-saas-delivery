'use client';

import * as React from 'react';
import type {
  FinancePeriodPreset,
  ReconciliationItem,
  ReconciliationResponse,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
} from '@saas/ui';
import { CheckCircle2, Scale } from 'lucide-react';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';
import { StatementDetail } from './statement-detail';
import { StatementCounters } from './statement-counters';
import { PixReconciliationPanel } from './pix-reconciliation-panel';
import { Food99FinancialPanel } from './food99-financial-panel';
import {
  FinanceAccessGuard,
  FinanceNavTabs,
  FinancePeriodBar,
  formatCentsBRL,
  parseReaisToCents,
  PAYMENT_METHOD_LABELS,
} from '../finance-shared';

const REC_STATUS_LABELS: Record<string, string> = {
  pending: 'Não conferido',
  reconciled: 'Conciliado',
  divergent: 'Divergente',
};

const STATEMENT_STATUS_LABELS: Record<string, string> = {
  reconciled: 'Conciliado',
  partially_reconciled: 'Conciliação parcial',
  imported: 'Importado',
  superseded: 'Substituído',
};

function ReconciliationContent() {
  const { tenantId, storeId, can } = useMerchantAdmin();
  const canManage = can(Permissions.FINANCE_MANAGE);

  const [period, setPeriod] = React.useState<FinancePeriodPreset>('30d');
  const [startDate, setStartDate] = React.useState('');
  const [endDate, setEndDate] = React.useState('');
  const [method, setMethod] = React.useState('all');
  const [reconciliationStatus, setReconciliationStatus] = React.useState('all');

  const [data, setData] = React.useState<ReconciliationResponse | null>(null);
  const [statementOffset, setStatementOffset] = React.useState(0);
  const [statementsData, setStatementsData] = React.useState<{
    hasMore?: boolean;
    statements: Array<{
      id: string;
      provider: string;
      statement_ref: string;
      document_revision: number;
      period_start: string | null;
      period_end: string | null;
      status: string;
      expected_period_payout_cents: number | null;
      captured_at: string;
      metadata_sanitized?: {
        importedOrdersCount?: number;
        reconciledOrdersCount?: number;
        unmatchedOrdersCount?: number;
        importedEntriesCount?: number;
        supersededRevisionsCount?: number;
        skippedDuplicateCount?: number;
        reviewRequiredRowsCount?: number;
        rejectedReconciliationCount?: number;
        divergencesCount?: number;
      } | null;
    }>;
    batches: Array<{
      id: string;
      provider: string;
      batch_ref: string;
      statement_ref: string | null;
      net_transfer_cents: number;
      transfer_status: string;
      transferred_at: string | null;
    }>;
  } | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [statementDetailId, setStatementDetailId] = React.useState<string | null>(null);
  const loadEpoch = React.useRef(0);

  const [target, setTarget] = React.useState<ReconciliationItem | null>(null);
  const [idemKey, setIdemKey] = React.useState('');
  const [informedInput, setInformedInput] = React.useState('');
  const [notes, setNotes] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);

  const [selectedXlsxFile, setSelectedXlsxFile] = React.useState<File | null>(null);
  const [previewLoading, setPreviewLoading] = React.useState(false);
  const [confirmLoading, setConfirmLoading] = React.useState(false);
  const [previewError, setPreviewError] = React.useState('');
  const [importSuccess, setImportSuccess] = React.useState('');
  const [xlsxPreview, setXlsxPreview] = React.useState<{
    sessionState: 'previewed' | 'duplicate_completed';
    importSessionId: string;
    previewToken: string | null;
    summary: {
      totalRows: number;
      earningsCount: number;
      refundsCount: number;
      netDemonstratedGainCents: number;
      totalRefundsCents: number;
      netPaymentProcessingFeeCents: number;
      netLogisticsCostCents: number;
      formulaMismatchCount: number;
    };
    reconciliationPreview: {
      matchedOrdersCount: number;
      unmatchedOrdersCount: number;
      alreadyKnownRowsCount: number;
      newRowsCount: number;
    };
    bankSettlementVerified: boolean;
    pendingBankProofCents: number;
    canConfirmPersistence: boolean;
    confirmBlockedReason: string | null;
  } | null>(null);

  const load = React.useCallback(async () => {
    if (!tenantId || !storeId) return;
    if (period === 'custom' && (!startDate || !endDate || startDate > endDate)) return;
    const epoch = ++loadEpoch.current;
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({
        period,
        method,
        reconciliationStatus,
      });
      if (period === 'custom') {
        qs.set('startDate', startDate);
        qs.set('endDate', endDate);
      }
      const [res, stmtRes] = await Promise.all([
        apiClient<ReconciliationResponse>(`/finance/reconciliation?${qs.toString()}`, {
          tenantId,
          storeId,
        }),
        apiClient<{ statements: any[]; batches: any[]; hasMore?: boolean }>(`/finance/marketplace-statements?limit=25&offset=${statementOffset}`, {
          tenantId,
          storeId,
        }),
      ]);
      if (epoch !== loadEpoch.current) return;
      setData(res);
      setStatementsData(stmtRes);
    } catch (err) {
      if (epoch !== loadEpoch.current) return;
      setStatementsData(null);
      setError(err instanceof Error ? err.message : 'Erro ao carregar conciliação');
    } finally {
      if (epoch === loadEpoch.current) setLoading(false);
    }
  }, [tenantId, storeId, period, startDate, endDate, method, reconciliationStatus, statementOffset]);

  React.useEffect(() => {
    void load();
  }, [load]);

  React.useEffect(() => {
    setStatementsData(null); setStatementDetailId(null); setStatementOffset(0);
  }, [tenantId, storeId]);

  async function handlePreview99FoodXlsx(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedXlsxFile || !tenantId || !storeId) return;
    setPreviewLoading(true);
    setPreviewError('');
    setImportSuccess('');
    setXlsxPreview(null);
    try {
      const formData = new FormData();
      formData.append('file', selectedXlsxFile);
      const res = await apiClient<typeof xlsxPreview>(
        '/finance/marketplace-statements/99food-xlsx/preview',
        {
          method: 'POST',
          tenantId,
          storeId,
          body: formData,
        },
      );
      setXlsxPreview(res);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : 'Falha ao pré-visualizar planilha XLSX.');
    } finally {
      setPreviewLoading(false);
    }
  }

  async function handleConfirm99FoodXlsx() {
    if (!xlsxPreview?.importSessionId || !xlsxPreview?.previewToken || !tenantId || !storeId) return;
    setConfirmLoading(true);
    setPreviewError('');
    setImportSuccess('');
    try {
      const res = await apiClient<{
        status: string;
        idempotentHit?: boolean;
        importedEntriesCount?: number;
        skippedDuplicateCount?: number;
        supersededRevisionsCount?: number;
      }>('/finance/marketplace-statements/confirm', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          importSessionId: xlsxPreview.importSessionId,
          previewToken: xlsxPreview.previewToken,
          confirm: true,
        }),
      });
      setImportSuccess(
        res.idempotentHit
          ? 'Documento já importado anteriormente (nenhum lançamento duplicado).'
          : `Importação concluída: ${res.importedEntriesCount ?? 0} novo(s), ${res.supersededRevisionsCount ?? 0} revisão(ões), ${res.skippedDuplicateCount ?? 0} já conhecido(s).`,
      );
      setXlsxPreview(null);
      setSelectedXlsxFile(null);
      await load();
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : 'Falha recuperável ao confirmar importação.');
    } finally {
      setConfirmLoading(false);
    }
  }

  async function handleReconcile(e: React.FormEvent) {
    e.preventDefault();
    if (!target) return;
    const cents = parseReaisToCents(informedInput);
    if (cents === null || cents < 0) {
      setError('Informe um valor conferido válido.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await apiClient(`/finance/reconciliation/orders/${target.orderId}`, {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          informedCents: cents,
          notes: notes.trim() || null,
          idempotencyKey: idemKey,
        }),
      });
      setTarget(null);
      setNotice('Conciliação registrada.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao registrar conciliação');
    } finally {
      setSubmitting(false);
    }
  }

  const sum = data?.summary;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Conciliação Operacional"
        description="Conferência manual de recebimentos em dinheiro, Pix e cartão com registro de diferenças."
      />
      <FinanceNavTabs active="/finance/reconciliation" />

      <FinancePeriodBar
        period={period}
        startDate={startDate}
        endDate={endDate}
        onChange={(next) => {
          setPeriod(next.period);
          if (next.startDate !== undefined) setStartDate(next.startDate);
          if (next.endDate !== undefined) setEndDate(next.endDate);
        }}
        timezone={data?.timezone}
        periodStart={data?.periodStart}
        periodEnd={data?.periodEnd}
      />

      {notice && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-2.5 text-sm text-destructive">
          {error}
        </div>
      )}

      {sum && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Dinheiro esperado</CardDescription>
              <CardTitle className="text-xl">{formatCentsBRL(sum.cashExpectedCents)}</CardTitle>
            </CardHeader>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Pix esperado</CardDescription>
              <CardTitle className="text-xl">{formatCentsBRL(sum.pixExpectedCents)}</CardTitle>
            </CardHeader>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Cartão esperado</CardDescription>
              <CardTitle className="text-xl">{formatCentsBRL(sum.cardExpectedCents)}</CardTitle>
            </CardHeader>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>
                Diferença apurada ({sum.divergentCount} divergente(s))
              </CardDescription>
              <CardTitle
                className={`text-xl ${
                  sum.totalDifferenceCents === 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive'
                }`}
              >
                {formatCentsBRL(sum.totalDifferenceCents)}
              </CardTitle>
            </CardHeader>
          </Card>
        </div>
      )}

      <Card>
        <CardContent className="pt-5 flex flex-wrap gap-3">
          <select
            value={method}
            onChange={(e) => setMethod(e.target.value)}
            className="h-10 rounded-lg border border-border bg-card px-3 text-sm"
          >
            <option value="all">Todos os métodos</option>
            <option value="cash">Dinheiro</option>
            <option value="pix">Pix</option>
            <option value="card">Cartão</option>
          </select>
          <select
            value={reconciliationStatus}
            onChange={(e) => setReconciliationStatus(e.target.value)}
            className="h-10 rounded-lg border border-border bg-card px-3 text-sm"
          >
            <option value="all">Todos os estados</option>
            <option value="pending">Não conferido</option>
            <option value="reconciled">Conciliado</option>
            <option value="divergent">Divergente</option>
          </select>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="py-12 text-center text-sm text-muted-foreground">Carregando...</div>
          ) : !data?.items.length ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              Nenhum pagamento encontrado para conciliação no período.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-border bg-muted/40 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="px-4 py-3 text-left">Pedido</th>
                    <th className="px-4 py-3 text-left">Método / Pagamento</th>
                    <th className="px-4 py-3 text-right">Esperado</th>
                    <th className="px-4 py-3 text-right">Informado</th>
                    <th className="px-4 py-3 text-right">Diferença</th>
                    <th className="px-4 py-3 text-left">Conciliação</th>
                    <th className="px-4 py-3 text-right">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.items.map((item) => (
                    <tr key={item.orderId} className="hover:bg-muted/30">
                      <td className="px-4 py-3">
                        <div className="font-medium">#{item.orderNumber}</div>
                        <div className="text-xs text-muted-foreground">
                          {item.customerName || 'Balcão'}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <div>{PAYMENT_METHOD_LABELS[item.method] ?? item.method}</div>
                        <div className="text-muted-foreground">
                          Status: {item.paymentStatus}
                          {(item.financialReconciliationStatus === 'refund_pending' ||
                            item.externalPaymentStatus === 'refund_pending') &&
                            ' · Estorno pendente'}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right font-medium">
                        {formatCentsBRL(item.expectedCents)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {item.informedCents !== null ? formatCentsBRL(item.informedCents) : '—'}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold">
                        {item.differenceCents !== null ? formatCentsBRL(item.differenceCents) : '—'}
                      </td>
                      <td className="px-4 py-3">
                        <Badge
                          variant={
                            item.reconciliationStatus === 'reconciled'
                              ? 'default'
                              : item.reconciliationStatus === 'divergent'
                                ? 'destructive'
                                : 'secondary'
                          }
                        >
                          {REC_STATUS_LABELS[item.reconciliationStatus] ?? item.reconciliationStatus}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-right">
                        {canManage && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setTarget(item);
                              setIdemKey(crypto.randomUUID());
                              setInformedInput(
                                ((item.informedCents ?? item.expectedCents) / 100)
                                  .toFixed(2)
                                  .replace('.', ','),
                              );
                              setNotes(item.notes ?? '');
                            }}
                          >
                            <Scale className="mr-1 h-3.5 w-3.5" />
                            Conferir
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Demonstrativos e Extratos de Marketplace</CardTitle>
          <CardDescription>
            Histórico de extratos financeiros oficiais e lotes de repasse vinculados à loja.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <form onSubmit={handlePreview99FoodXlsx} className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-3">
            <input
              type="file"
              accept=".xlsx"
              onChange={(e) => {
                setSelectedXlsxFile(e.target.files?.[0] ?? null);
                setXlsxPreview(null);
                setPreviewError('');
              }}
              className="text-xs file:mr-3 file:rounded file:border-0 file:bg-muted file:px-3 file:py-1.5 file:text-xs file:font-medium"
            />
            <Button type="submit" size="sm" variant="outline" disabled={!selectedXlsxFile || previewLoading}>
              {previewLoading ? 'Validando XLSX...' : 'Validar e Pré-visualizar 99Food (.xlsx)'}
            </Button>
            <span className="text-xs text-muted-foreground">
              Somente leitura e conferência. Importação CSV continua bloqueada.
            </span>
          </form>

          {previewError ? (
            <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
              {previewError}
            </div>
          ) : null}

          {importSuccess ? (
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-900 dark:text-emerald-200">
              {importSuccess}
            </div>
          ) : null}

          {xlsxPreview ? (
            <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium">
                  {xlsxPreview.sessionState === 'duplicate_completed'
                    ? 'Documento duplicado (já importado anteriormente)'
                    : confirmLoading
                      ? 'Importação em andamento...'
                      : 'Prévia disponível (aguardando confirmação)'}
                </p>
                <Badge variant="secondary">Sem comprovação bancária</Badge>
              </div>
              <div className="grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded border border-border bg-background p-2.5">
                  <p className="text-muted-foreground">Lançamentos</p>
                  <p className="mt-1 font-semibold">
                    {xlsxPreview.summary.totalRows} ({xlsxPreview.summary.earningsCount} ganhos / {xlsxPreview.summary.refundsCount} reembolsos)
                  </p>
                </div>
                <div className="rounded border border-border bg-background p-2.5">
                  <p className="text-muted-foreground">Total líquido demonstrado</p>
                  <p className="mt-1 font-semibold">{formatCentsBRL(xlsxPreview.summary.netDemonstratedGainCents)}</p>
                </div>
                <div className="rounded border border-border bg-background p-2.5">
                  <p className="text-muted-foreground">Reembolsos</p>
                  <p className="mt-1 font-semibold">{formatCentsBRL(xlsxPreview.summary.totalRefundsCents)}</p>
                </div>
                <div className="rounded border border-border bg-background p-2.5">
                  <p className="text-muted-foreground">Taxas de processamento / Logística</p>
                  <p className="mt-1 font-semibold">
                    {formatCentsBRL(xlsxPreview.summary.netPaymentProcessingFeeCents)} / {formatCentsBRL(xlsxPreview.summary.netLogisticsCostCents)}
                  </p>
                </div>
                <div className="rounded border border-border bg-background p-2.5">
                  <p className="text-muted-foreground">Já conhecidos vs. Novos</p>
                  <p className="mt-1 font-semibold">
                    {xlsxPreview.reconciliationPreview.alreadyKnownRowsCount} conhecidos / {xlsxPreview.reconciliationPreview.newRowsCount} novos
                  </p>
                </div>
                <div className="rounded border border-border bg-background p-2.5">
                  <p className="text-muted-foreground">Divergências de fórmula</p>
                  <p className="mt-1 font-semibold">{xlsxPreview.summary.formulaMismatchCount}</p>
                </div>
                <div className="rounded border border-border bg-background p-2.5 sm:col-span-2">
                  <p className="text-muted-foreground">Pendente de comprovação bancária</p>
                  <p className="mt-1 font-semibold">{formatCentsBRL(xlsxPreview.pendingBankProofCents)}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-950 dark:text-amber-200">
                <span>
                  {xlsxPreview.confirmBlockedReason ??
                    'Conferência pronta. A confirmação grava os demonstrativos sem marcar repasse bancário como transferido.'}
                </span>
                <Button
                  type="button"
                  size="sm"
                  disabled={!xlsxPreview.canConfirmPersistence || !xlsxPreview.previewToken || confirmLoading}
                  onClick={handleConfirm99FoodXlsx}
                >
                  {confirmLoading ? 'Importando...' : 'Confirmar importação'}
                </Button>
              </div>
            </div>
          ) : null}
          {loading ? <p role="status">Carregando demonstrativos…</p> : !statementsData || statementsData.statements.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nenhum demonstrativo financeiro importado para esta loja até o momento.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-muted-foreground">
                    <th className="py-2 pr-3">Plataforma</th>
                    <th className="py-2 pr-3">Documento</th>
                    <th className="py-2 pr-3">Período</th>
                    <th className="py-2 pr-3">Pedidos conciliados</th>
                    <th className="py-2 pr-3">Pedidos não localizados</th>
                    <th className="py-2 pr-3">Lançamentos</th>
                    <th className="py-2 pr-3">Divergências</th>
                    <th className="py-2">Situação</th>
                  </tr>
                </thead>
                <tbody>
                  {statementsData.statements.map((st) => (
                    <tr key={st.id} className="border-b border-border/60">
                      <td className="py-2 pr-3 font-medium uppercase">{st.provider}</td>
                      <td className="py-2 pr-3">
                        {st.statement_ref} (rev. {st.document_revision})
                        <Button variant="outline" size="sm" className="ml-2" onClick={() => setStatementDetailId(st.id)}>Ver detalhes</Button>
                      </td>
                      <td className="py-2 pr-3 text-xs text-muted-foreground">
                        {st.period_start && st.period_end
                          ? `${st.period_start} — ${st.period_end}`
                          : '—'}
                      </td>
                      <StatementCounters summary={st.metadata_sanitized} />
                      <td className="py-2 pr-3 text-xs">
                        <div>Novos: {st.metadata_sanitized?.importedEntriesCount ?? 'Não informado'}</div>
                        <div>Revisados: {st.metadata_sanitized?.supersededRevisionsCount ?? 'Não informado'}</div>
                        <div>Já conhecidos: {st.metadata_sanitized?.skippedDuplicateCount ?? 'Não informado'}</div>
                      </td>
                      <td className="py-2 pr-3">{st.metadata_sanitized?.divergencesCount ?? st.metadata_sanitized?.reviewRequiredRowsCount ?? 'Não informado'}</td>
                      <td className="py-2">
                        <Badge variant="outline">{STATEMENT_STATUS_LABELS[st.status] ?? 'Em conferência'}</Badge>
                        <div className="mt-1 text-xs text-muted-foreground">Comprovação bancária separada do demonstrativo</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {statementDetailId && tenantId && storeId && <StatementDetail key={`${tenantId}:${storeId}:${statementDetailId}`} id={statementDetailId} tenantId={tenantId} storeId={storeId} onClose={() => setStatementDetailId(null)} />}
      <div className="flex items-center gap-3">
        <Button variant="outline" disabled={statementOffset === 0 || loading} onClick={() => setStatementOffset(value => Math.max(0, value - 25))}>Demonstrativos anteriores</Button>
        <Button variant="outline" disabled={!statementsData?.hasMore || loading} onClick={() => setStatementOffset(value => value + 25)}>Próximos demonstrativos</Button>
      </div>
      {target && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <div className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-2xl border border-border bg-card p-5 shadow-xl sm:rounded-2xl sm:p-6">
            <h2 className="text-lg font-semibold mb-1">Conferir Pedido #{target.orderNumber}</h2>
            <p className="text-xs text-muted-foreground mb-4">
              Valor esperado ({PAYMENT_METHOD_LABELS[target.method]}):{' '}
              <strong>{formatCentsBRL(target.expectedCents)}</strong>
            </p>
            <form onSubmit={(e) => void handleReconcile(e)} className="space-y-3">
              <div>
                <label className="text-xs font-medium">Valor conferido / informado (R$)</label>
                <Input
                  required
                  value={informedInput}
                  onChange={(e) => {
                    setInformedInput(e.target.value);
                    setIdemKey(crypto.randomUUID());
                  }}
                />
              </div>
              <div>
                <label className="text-xs font-medium">Observações (opcional)</label>
                <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setTarget(null)}>
                  Cancelar
                </Button>
                <Button type="submit" disabled={submitting}>
                  <CheckCircle2 className="mr-1.5 h-4 w-4" />
                  {submitting ? 'Salvando...' : 'Salvar conferência'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      <PixReconciliationPanel />
      <Food99FinancialPanel />
    </div>
  );
}

export default function FinanceReconciliationPage() {
  return (
    <FinanceAccessGuard>
      <ReconciliationContent />
    </FinanceAccessGuard>
  );
}


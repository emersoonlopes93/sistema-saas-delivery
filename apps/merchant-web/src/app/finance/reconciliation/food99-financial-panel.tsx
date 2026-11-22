'use client';

import * as React from 'react';
import type {
  Nine9FoodFinancialReconciliationResponse,
  Nine9FoodFinancialSettlementDetailDto,
  Nine9FoodFinancialStatusResponse,
  Nine9FoodFinancialSyncRunDto,
} from '@saas/contracts';
import {
  NINE9FOOD_FINANCIAL_ORDER_TYPES,
  NINE9FOOD_FINANCIAL_ORDER_TYPE_LABELS,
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
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { apiClient } from '@/lib/api-client';
import { formatCentsBRL } from '../finance-shared';

function defaultDateRange(): { start: string; end: string } {
  const end = new Date();
  const start = new Date(end.getTime() - 6 * 86_400_000);
  return {
    start: start.toISOString().slice(0, 10),
    end: end.toISOString().slice(0, 10),
  };
}

export function Food99FinancialPanel() {
  const { tenantId, storeId, can } = useMerchantAdmin();
  const canManage = can(Permissions.FINANCE_MANAGE);

  const initialDates = React.useMemo(() => defaultDateRange(), []);
  const [startDate, setStartDate] = React.useState(initialDates.start);
  const [endDate, setEndDate] = React.useState(initialDates.end);
  const [orderTypeFilter, setOrderTypeFilter] = React.useState<string>('all');
  const [linkFilter, setLinkFilter] = React.useState<'all' | 'linked' | 'unlinked'>('all');
  const [discrepancyOnly, setDiscrepancyOnly] = React.useState(false);

  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [actionMessage, setActionMessage] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const [reloadSeq, setReloadSeq] = React.useState(0);

  const [statusData, setStatusData] = React.useState<Nine9FoodFinancialStatusResponse | null>(null);
  const [reconData, setReconData] = React.useState<Nine9FoodFinancialReconciliationResponse | null>(
    null,
  );
  const [syncRuns, setSyncRuns] = React.useState<Nine9FoodFinancialSyncRunDto[]>([]);
  const [selectedSettlement, setSelectedSettlement] =
    React.useState<Nine9FoodFinancialSettlementDetailDto | null>(null);
  const [detailLoading, setDetailLoading] = React.useState(false);

  React.useEffect(() => {
    setActionMessage(null);
  }, [tenantId, storeId]);

  React.useEffect(() => {
    setStatusData(null);
    setReconData(null);
    setSyncRuns([]);
    setSelectedSettlement(null);
    if (!tenantId || !storeId) return;

    let active = true;
    setLoading(true);
    setError(null);

    const qs = new URLSearchParams();
    if (startDate) qs.set('startDate', startDate);
    if (endDate) qs.set('endDate', endDate);
    if (orderTypeFilter !== 'all') qs.set('orderType', orderTypeFilter);
    if (linkFilter === 'linked') qs.set('linkedOnly', 'true');
    if (linkFilter === 'unlinked') qs.set('unlinkedOnly', 'true');
    if (discrepancyOnly) qs.set('discrepancyOnly', 'true');

    Promise.all([
      apiClient<Nine9FoodFinancialStatusResponse>('/finance/marketplaces/99food/status', {
        tenantId,
        storeId,
      }),
      apiClient<Nine9FoodFinancialReconciliationResponse>(
        `/finance/marketplaces/99food/reconciliation?${qs.toString()}`,
        { tenantId, storeId },
      ),
      apiClient<Nine9FoodFinancialSyncRunDto[]>('/finance/marketplaces/99food/sync-runs?limit=10', {
        tenantId,
        storeId,
      }),
    ])
      .then(([st, rec, runs]) => {
        if (!active) return;
        setStatusData(st);
        setReconData(rec);
        setSyncRuns(runs);
      })
      .catch((err) => {
        if (!active) return;
        setError(
          err instanceof Error
            ? err.message
            : 'Erro ao carregar conciliação automática da 99Food.',
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [tenantId, storeId, startDate, endDate, orderTypeFilter, linkFilter, discrepancyOnly, reloadSeq]);

  async function handleManualSync(e: React.FormEvent) {
    e.preventDefault();
    if (!canManage || !tenantId || !storeId) return;
    setSubmitting(true);
    setActionMessage(null);
    setError(null);
    try {
      const res = await apiClient<{ coalesced: boolean; runId: string; status: string }>(
        '/finance/marketplaces/99food/sync',
        {
          method: 'POST',
          tenantId,
          storeId,
          body: JSON.stringify({
            startDate,
            endDate,
            connectionId: statusData?.connection?.connectionId,
          }),
        },
      );
      setActionMessage(
        res.coalesced
          ? `Execução coalescida na fila durável (ID ${res.runId.slice(0, 8)}).`
          : `Sincronização financeira 99Food enfileirada (ID ${res.runId.slice(0, 8)}).`,
      );
      setReloadSeq((s) => s + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao enfileirar sincronização 99Food.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleTogglePreference(enable: boolean) {
    if (!canManage || !tenantId || !storeId || !statusData?.connection?.connectionId) return;
    setSubmitting(true);
    setActionMessage(null);
    setError(null);
    try {
      await apiClient(
        `/finance/marketplaces/99food/connections/${statusData.connection.connectionId}/financial-preference`,
        {
          method: 'PUT',
          tenantId,
          storeId,
          body: JSON.stringify({
            financialApiEnabled: enable,
            financialContractVersion: 'v3',
          }),
        },
      );
      setActionMessage(
        enable
          ? 'Solicitação de habilitação financeira registrada. A sincronização permanece bloqueada até comprovação externa da 99Food.'
          : 'Solicitação de habilitação financeira desativada para esta loja.',
      );
      setReloadSeq((s) => s + 1);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Erro ao atualizar preferência financeira 99Food.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleOpenSettlement(settlementId: string) {
    if (!tenantId || !storeId) return;
    setDetailLoading(true);
    setError(null);
    try {
      const detail = await apiClient<Nine9FoodFinancialSettlementDetailDto>(
        `/finance/marketplaces/99food/settlements/${settlementId}`,
        { tenantId, storeId },
      );
      setSelectedSettlement(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar composição do repasse.');
    } finally {
      setDetailLoading(false);
    }
  }

  const conn = statusData?.connection ?? null;
  const canSync =
    canManage &&
    statusData?.authorizationState === 'ready' &&
    Boolean(statusData?.featureEnabled) &&
    Boolean(conn?.financialApiEnabled && conn?.financialApiAuthorized && conn?.externalStoreId);

  return (
    <Card className="mt-6" data-testid="food99-financial-panel">
      <CardHeader className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>99Food — Financial API Automática</CardTitle>
            <Badge variant={statusData?.featureEnabled ? 'default' : 'secondary'}>
              {statusData?.featureEnabled ? 'API Habilitada' : 'API Desligada por Flag'}
            </Badge>
            <Badge
              variant={statusData?.authorizationState === 'ready' ? 'default' : 'secondary'}
              data-testid="food99-auth-state-badge"
            >
              {statusData?.authorizationState === 'ready'
                ? 'Autorização Externa Comprovada'
                : 'authorization_required'}
            </Badge>
            <Badge variant="outline">Processado ≠ Confirmado em Banco</Badge>
          </div>
          <CardDescription>
            Demonstrativos oficiais (Bill Data) e repasses processados (Settlements Data) da
            99Food. A confirmação bancária exige evidência de extrato/OFX e nunca é marcada
            automaticamente pela API.
          </CardDescription>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {conn && canManage && (
            <Button
              type="button"
              variant={conn.financialApiEnabled ? 'outline' : 'secondary'}
              size="sm"
              disabled={submitting}
              onClick={() => handleTogglePreference(!conn.financialApiEnabled)}
              data-testid="food99-toggle-pref-btn"
            >
              {conn.financialApiEnabled
                ? 'Desativar Solicitação'
                : 'Solicitar Habilitação Financeira'}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={() => setReloadSeq((s) => s + 1)}
          >
            Atualizar
          </Button>
        </div>
      </CardHeader>

      <CardContent className="space-y-5">
        {error && (
          <div
            className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
            role="alert"
          >
            {error}
          </div>
        )}
        {actionMessage && (
          <div className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
            {actionMessage}
          </div>
        )}

        {/* Barra de Filtros + Sincronização Manual */}
        <form
          onSubmit={handleManualSync}
          className="grid grid-cols-1 gap-3 rounded-lg border bg-muted/20 p-3 sm:grid-cols-2 lg:grid-cols-6"
        >
          <label className="flex flex-col gap-1 text-xs font-medium">
            Início
            <Input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              data-testid="food99-start-date"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium">
            Fim
            <Input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              data-testid="food99-end-date"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium">
            Tipo de Evento
            <select
              className="h-9 rounded-md border bg-background px-2 text-sm"
              value={orderTypeFilter}
              onChange={(e) => setOrderTypeFilter(e.target.value)}
              data-testid="food99-order-type-filter"
            >
              <option value="all">Todos os tipos</option>
              {NINE9FOOD_FINANCIAL_ORDER_TYPES.map((t) => (
                <option key={t} value={String(t)}>
                  {t} — {NINE9FOOD_FINANCIAL_ORDER_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium">
            Vínculo de Pedido
            <select
              className="h-9 rounded-md border bg-background px-2 text-sm"
              value={linkFilter}
              onChange={(e) => setLinkFilter(e.target.value as 'all' | 'linked' | 'unlinked')}
              data-testid="food99-link-filter"
            >
              <option value="all">Todos</option>
              <option value="linked">Vinculados</option>
              <option value="unlinked">Pendentes de vínculo</option>
            </select>
          </label>
          <label className="flex items-center gap-2 pt-5 text-xs font-medium">
            <input
              type="checkbox"
              checked={discrepancyOnly}
              onChange={(e) => setDiscrepancyOnly(e.target.checked)}
              data-testid="food99-discrepancy-filter"
            />
            Apenas divergências
          </label>
          <div className="flex items-end">
            <Button
              type="submit"
              className="w-full"
              disabled={!canSync || submitting}
              data-testid="food99-manual-sync-btn"
            >
              {submitting ? 'Enfileirando...' : 'Sincronizar Período'}
            </Button>
          </div>
        </form>

        {/* Indicadores */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-lg border p-3">
            <div className="text-xs text-muted-foreground">Lançamentos (Bill Data)</div>
            <div className="mt-1 text-lg font-semibold" data-testid="food99-kpi-bills">
              {reconData?.summary.billEntryCount ?? 0}
            </div>
            <div className="text-xs text-muted-foreground">
              {reconData?.summary.linkedOrderCount ?? 0} vinculados ·{' '}
              {reconData?.summary.unlinkedOrderCount ?? 0} pendentes
            </div>
          </div>
          <div className="rounded-lg border p-3">
            <div className="text-xs text-muted-foreground">Líquido Demonstrado (API)</div>
            <div className="mt-1 text-lg font-semibold">
              {formatCentsBRL(reconData?.summary.apiSettlementNetCents ?? 0)}
            </div>
            <div className="text-xs text-muted-foreground">
              Comissão API: {formatCentsBRL(reconData?.summary.apiCommissionCents ?? 0)}
            </div>
          </div>
          <div className="rounded-lg border p-3">
            <div className="text-xs text-muted-foreground">Repasses Processados (99Food)</div>
            <div className="mt-1 text-lg font-semibold" data-testid="food99-kpi-processed">
              {formatCentsBRL(reconData?.summary.processedByProviderCents ?? 0)}
            </div>
            <div className="text-xs text-muted-foreground">
              {reconData?.summary.settlementCount ?? 0} repasse(s) ·{' '}
              {reconData?.summary.discrepancyCount ?? 0} divergência(s)
            </div>
          </div>
          <div className="rounded-lg border bg-amber-50/40 p-3">
            <div className="text-xs text-muted-foreground">Confirmado em Banco</div>
            <div className="mt-1 text-lg font-semibold" data-testid="food99-kpi-bank">
              {formatCentsBRL(0)}
            </div>
            <div className="text-xs text-amber-800">
              Requer evidência bancária (extrato/OFX)
            </div>
          </div>
        </div>

        {/* Repasses (Settlements Data) */}
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">Repasses Processados (Settlements Data)</h3>
          {!reconData || reconData.settlements.length === 0 ? (
            <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
              Nenhum repasse 99Food registrado para os filtros atuais.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-left text-xs">
                <thead className="bg-muted/40 text-muted-foreground">
                  <tr>
                    <th className="p-2">Week Payment ID</th>
                    <th className="p-2">Data Saque</th>
                    <th className="p-2">Janela</th>
                    <th className="p-2 text-right">Processado 99Food</th>
                    <th className="p-2 text-right">Soma Bill</th>
                    <th className="p-2 text-right">Diferença</th>
                    <th className="p-2">Status</th>
                    <th className="p-2">Banco</th>
                    <th className="p-2 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {reconData.settlements.map((s) => (
                    <tr key={s.id} data-testid={`food99-settlement-row-${s.weekPaymentId}`}>
                      <td className="p-2 font-mono">{s.weekPaymentId}</td>
                      <td className="p-2">{s.withdrawDate}</td>
                      <td className="p-2">
                        {s.settleStartDate} → {s.settleEndDate}
                      </td>
                      <td className="p-2 text-right font-medium">
                        {formatCentsBRL(s.withdrawAmountCents)}
                      </td>
                      <td className="p-2 text-right">
                        {formatCentsBRL(s.linkedSettlementAmountCents)}
                      </td>
                      <td
                        className={`p-2 text-right font-medium ${
                          s.hasCompositionDiscrepancy ? 'text-red-600' : 'text-muted-foreground'
                        }`}
                      >
                        {formatCentsBRL(s.compositionDifferenceCents)}
                      </td>
                      <td className="p-2">
                        <Badge
                          variant={
                            s.hasCompositionDiscrepancy ||
                            s.providerStatus === 'reconciliation_discrepancy'
                              ? 'destructive'
                              : 'secondary'
                          }
                        >
                          {s.hasCompositionDiscrepancy ||
                          s.providerStatus === 'reconciliation_discrepancy'
                            ? 'Divergência'
                            : 'Processado na 99Food'}
                        </Badge>
                      </td>
                      <td className="p-2">
                        <Badge variant="outline">Não confirmado em banco</Badge>
                      </td>
                      <td className="p-2 text-right">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={detailLoading}
                          onClick={() => handleOpenSettlement(s.id)}
                          data-testid={`food99-detail-btn-${s.weekPaymentId}`}
                        >
                          Composição
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Modal/Detalhe de Composição do Repasse */}
        {selectedSettlement && (
          <div
            className="space-y-2 rounded-lg border bg-muted/15 p-4"
            data-testid="food99-settlement-detail"
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-semibold">
                  Composição do Repasse {selectedSettlement.settlement.weekPaymentId}
                </h4>
                <p className="text-xs text-muted-foreground">
                  `dayPaymentIds`: {selectedSettlement.dayPaymentIds.join(', ') || 'nenhum'} ·
                  Confirmação bancária pendente (extrato/OFX obrigatório)
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setSelectedSettlement(null)}
              >
                Fechar
              </Button>
            </div>
            <div className="overflow-x-auto rounded border bg-background">
              <table className="w-full text-left text-xs">
                <thead className="bg-muted/40 text-muted-foreground">
                  <tr>
                    <th className="p-2">Pedido Externo</th>
                    <th className="p-2">Tipo</th>
                    <th className="p-2">Day Payment</th>
                    <th className="p-2 text-right">Líquido API</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {selectedSettlement.billEntries.map((b) => (
                    <tr key={b.id}>
                      <td className="p-2 font-mono">{b.externalOrderId}</td>
                      <td className="p-2">{b.orderTypeLabel}</td>
                      <td className="p-2 font-mono">{b.dayPaymentId}</td>
                      <td className="p-2 text-right">{formatCentsBRL(b.settlementAmountCents)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Lançamentos (Bill Data) */}
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">Lançamentos Detalhados (Bill Data)</h3>
          {!reconData || reconData.billEntries.length === 0 ? (
            <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
              Nenhum lançamento financeiro 99Food encontrado.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-left text-xs">
                <thead className="bg-muted/40 text-muted-foreground">
                  <tr>
                    <th className="p-2">Pedido Externo</th>
                    <th className="p-2">Tipo</th>
                    <th className="p-2">Day Payment ID</th>
                    <th className="p-2">Vínculo</th>
                    <th className="p-2 text-right">Bruto</th>
                    <th className="p-2 text-right">Comissão</th>
                    <th className="p-2 text-right">Líquido API</th>
                    <th className="p-2 text-right">Rev</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {reconData.billEntries.map((b) => (
                    <tr key={b.id} data-testid={`food99-bill-row-${b.externalOrderId}`}>
                      <td className="p-2 font-mono">{b.externalOrderId}</td>
                      <td className="p-2">{b.orderTypeLabel}</td>
                      <td className="p-2 font-mono">{b.dayPaymentId}</td>
                      <td className="p-2">
                        <Badge variant={b.orderId ? 'default' : 'secondary'}>
                          {b.orderId ? 'Vinculado' : 'Aguardando pedido'}
                        </Badge>
                      </td>
                      <td className="p-2 text-right">{formatCentsBRL(b.orderAmountCents)}</td>
                      <td className="p-2 text-right">{formatCentsBRL(b.commissionAmountCents)}</td>
                      <td className="p-2 text-right font-medium">
                        {formatCentsBRL(b.settlementAmountCents)}
                      </td>
                      <td className="p-2 text-right">v{b.revision}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Histórico de Sync Runs */}
        {syncRuns.length > 0 && (
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">Execuções de Sincronização</h3>
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-left text-xs">
                <thead className="bg-muted/40 text-muted-foreground">
                  <tr>
                    <th className="p-2">Origem</th>
                    <th className="p-2">Período</th>
                    <th className="p-2">Status</th>
                    <th className="p-2 text-right">Tentativas</th>
                    <th className="p-2 text-right">Bills</th>
                    <th className="p-2 text-right">Settlements</th>
                    <th className="p-2">Erro</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {syncRuns.map((r) => (
                    <tr key={r.id}>
                      <td className="p-2">{r.triggerSource}</td>
                      <td className="p-2">
                        {r.startDate} → {r.endDate}
                      </td>
                      <td className="p-2">
                        <Badge variant={r.status === 'dead_letter' ? 'destructive' : 'secondary'}>
                          {r.status}
                        </Badge>
                      </td>
                      <td className="p-2 text-right">
                        {r.attemptCount}/{r.maxAttempts}
                      </td>
                      <td className="p-2 text-right">{r.billEntriesUpserted}</td>
                      <td className="p-2 text-right">{r.settlementsUpserted}</td>
                      <td className="p-2 text-muted-foreground">{r.lastErrorMessage ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

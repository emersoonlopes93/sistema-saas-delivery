'use client';

import * as React from 'react';
import type {
  Nine9FoodApiVsXlsxComparisonResponse,
  Nine9FoodBankAccountDto,
  Nine9FoodFinancialBillRevisionDto,
  Nine9FoodFinancialReconciliationResponse,
  Nine9FoodFinancialSettlementDetailDto,
  Nine9FoodFinancialSettlementDto,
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
  Label,
  ModalForm,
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

const SYNC_STATUS_LABELS: Record<string, string> = {
  pending: 'Na fila',
  processing: 'Sincronizando',
  completed: 'Concluída',
  failed: 'Em nova tentativa',
  dead_letter: 'Falha definitiva',
  canceled: 'Cancelada',
};

const COMPARISON_STATUS_LABELS: Record<string, { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' }> = {
  matched: { label: 'Conciliado', variant: 'secondary' },
  monetary_divergence: { label: 'Divergência de valor', variant: 'destructive' },
  api_only: { label: 'Somente na API', variant: 'outline' },
  xlsx_only: { label: 'Somente na Planilha XLSX', variant: 'outline' },
  ambiguous_correlation: { label: 'Correlação ambígua', variant: 'destructive' },
};

function formatOptionalCentsBRL(cents: number | null | undefined): string {
  return cents === null || cents === undefined ? 'Ausente' : formatCentsBRL(cents);
}

export function Food99FinancialPanel() {
  const { tenantId, storeId, can } = useMerchantAdmin();
  const canManage = can(Permissions.FINANCE_MANAGE);

  const initialDates = React.useMemo(() => defaultDateRange(), []);
  const [activeTab, setActiveTab] = React.useState<'overview' | 'bills' | 'settlements' | 'comparison' | 'issues' | 'history'>('overview');
  const [settlementDateScope, setSettlementDateScope] = React.useState<'either' | 'settlement_window' | 'withdraw_date'>('either');
  const [startDate, setStartDate] = React.useState(initialDates.start);
  const [endDate, setEndDate] = React.useState(initialDates.end);
  const [orderTypeFilter, setOrderTypeFilter] = React.useState<string>('all');
  const [linkFilter, setLinkFilter] = React.useState<'all' | 'linked' | 'unlinked'>('all');
  const [discrepancyOnly, setDiscrepancyOnly] = React.useState(false);

  const [billOffset, setBillOffset] = React.useState(0);
  const [settlementOffset, setSettlementOffset] = React.useState(0);
  const [comparisonOffset, setComparisonOffset] = React.useState(0);

  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [actionMessage, setActionMessage] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  const [reloadSeq, setReloadSeq] = React.useState(0);

  const [statusData, setStatusData] = React.useState<Nine9FoodFinancialStatusResponse | null>(null);
  const [reconData, setReconData] = React.useState<Nine9FoodFinancialReconciliationResponse | null>(null);
  const [syncRuns, setSyncRuns] = React.useState<Nine9FoodFinancialSyncRunDto[]>([]);
  const [comparisonData, setComparisonData] = React.useState<Nine9FoodApiVsXlsxComparisonResponse | null>(null);
  const [bankAccounts, setBankAccounts] = React.useState<Nine9FoodBankAccountDto[]>([]);

  const [selectedSettlement, setSelectedSettlement] =
    React.useState<Nine9FoodFinancialSettlementDetailDto | null>(null);
  const [detailLoading, setDetailLoading] = React.useState(false);

  const [billRevisions, setBillRevisions] = React.useState<Nine9FoodFinancialBillRevisionDto[] | null>(null);
  const [billRevisionsOrderId, setBillRevisionsOrderId] = React.useState<string | null>(null);

  // Modal confirmação bancária manual
  const [confirmModalSettlement, setConfirmModalSettlement] =
    React.useState<Nine9FoodFinancialSettlementDto | null>(null);
  const [confBankAccountId, setConfBankAccountId] = React.useState('');
  const [confAmountReais, setConfAmountReais] = React.useState('');
  const [confDate, setConfDate] = React.useState('');
  const [confBankRef, setConfBankRef] = React.useState('');
  const [confNotes, setConfNotes] = React.useState('');
  const confirmIdempotencyRef = React.useRef<string | null>(null);

  // Modal cadastro rápido de conta bancária
  const [newBankOpen, setNewBankOpen] = React.useState(false);
  const [newBankName, setNewBankName] = React.useState('');
  const [newBankCode, setNewBankCode] = React.useState('');
  const [newBankAccountMasked, setNewBankAccountMasked] = React.useState('');

  React.useEffect(() => {
    setActionMessage(null);
    setBillOffset(0);
    setSettlementOffset(0);
    setComparisonOffset(0);
  }, [tenantId, storeId]);

  React.useEffect(() => {
    setStatusData(null);
    setReconData(null);
    setSyncRuns([]);
    setSelectedSettlement(null);
    setComparisonData(null);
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
    qs.set('settlementDateScope', settlementDateScope);
    qs.set('limit', '50');
    qs.set('offset', String(billOffset));
    qs.set('settlementLimit', '25');
    qs.set('settlementOffset', String(settlementOffset));

    const cmpQs = new URLSearchParams();
    if (startDate) cmpQs.set('startDate', startDate);
    if (endDate) cmpQs.set('endDate', endDate);
    cmpQs.set('limit', '50');
    cmpQs.set('offset', String(comparisonOffset));

    const shouldLoadComparison = activeTab === 'comparison' || activeTab === 'issues';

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
      apiClient<Nine9FoodBankAccountDto[]>('/finance/marketplaces/99food/bank-accounts', {
        tenantId,
        storeId,
      }),
      shouldLoadComparison
        ? apiClient<Nine9FoodApiVsXlsxComparisonResponse>(
            `/finance/marketplaces/99food/comparison?${cmpQs.toString()}`,
            { tenantId, storeId },
          )
        : Promise.resolve(comparisonData),
    ])
      .then(([st, rec, runs, accounts, cmp]) => {
        if (!active) return;
        setStatusData(st);
        setReconData(rec);
        setSyncRuns(runs);
        setBankAccounts(accounts);
        setComparisonData(cmp);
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
  }, [
    tenantId,
    storeId,
    startDate,
    endDate,
    orderTypeFilter,
    linkFilter,
    discrepancyOnly,
    billOffset,
    settlementOffset,
    settlementDateScope,
    activeTab,
    comparisonOffset,
    reloadSeq,
  ]);

  async function handleManualSync(e: React.FormEvent) {
    e.preventDefault();
    if (!canManage || !tenantId || !storeId) return;
    setSubmitting(true);
    setActionMessage(null);
    setError(null);
    try {
      const res = await apiClient<{ coalesced: boolean; runId: string; status: string; executedInline?: boolean }>(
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
        res.executedInline && res.status === 'completed'
          ? `Sincronização financeira 99Food executada com sucesso (ID ${res.runId.slice(0, 8)}).`
          : res.coalesced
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
          body: JSON.stringify({ financialApiEnabled: enable }),
        },
      );
      setActionMessage(
        enable
          ? 'Preferência financeira da loja ativada. A execução efetiva depende de autorização administrativa no Control Plane.'
          : 'Preferência financeira da loja desativada.',
      );
      setReloadSeq((s) => s + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao atualizar preferência 99Food.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSelfAuthorize() {
    if (!canManage || !tenantId || !storeId || !statusData?.connection?.connectionId) return;
    setSubmitting(true);
    setActionMessage(null);
    setError(null);
    try {
      await apiClient(
        `/finance/marketplaces/99food/connections/${statusData.connection.connectionId}/self-authorize`,
        {
          method: 'POST',
          tenantId,
          storeId,
          body: JSON.stringify({ contractVersion: 'v3-self-service', acknowledgeTerms: true }),
        },
      );
      setActionMessage('Conciliação financeira 99Food auto-ativada com sucesso após validação do vínculo da loja.');
      setReloadSeq((s) => s + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha na auto-ativação financeira 99Food.');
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

  async function handleOpenBillRevisions(billId: string, externalOrderId: string) {
    if (!tenantId || !storeId) return;
    setDetailLoading(true);
    setError(null);
    try {
      const rows = await apiClient<Nine9FoodFinancialBillRevisionDto[]>(
        `/finance/marketplaces/99food/bills/${billId}/revisions`,
        { tenantId, storeId },
      );
      setBillRevisions(rows);
      setBillRevisionsOrderId(externalOrderId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar histórico de revisões.');
    } finally {
      setDetailLoading(false);
    }
  }

  function openConfirmBankModal(s: Nine9FoodFinancialSettlementDto) {
    confirmIdempotencyRef.current = crypto.randomUUID();
    setConfirmModalSettlement(s);
    setConfBankAccountId(bankAccounts.find((a) => a.active)?.id ?? '');
    setConfAmountReais((s.withdrawAmountCents / 100).toFixed(2));
    setConfDate(s.withdrawDate);
    setConfBankRef('');
    setConfNotes('');
  }

  async function handleConfirmBankReceipt(e: React.FormEvent) {
    e.preventDefault();
    if (!confirmModalSettlement || !tenantId || !storeId || !canManage) return;
    setSubmitting(true);
    setError(null);
    setActionMessage(null);
    try {
      const parsedAmount = Math.round(Number(confAmountReais.replace(',', '.')) * 100);
      if (!Number.isSafeInteger(parsedAmount)) {
        throw new Error('Informe um valor confirmado válido em reais (ex.: 150.00).');
      }
      if (!confBankAccountId) {
        throw new Error('Selecione uma conta bancária de destino antes de confirmar.');
      }
      if (!confirmIdempotencyRef.current) {
        confirmIdempotencyRef.current = crypto.randomUUID();
      }
      const res = await apiClient<{ replayed?: boolean; status?: string }>(
        `/finance/marketplaces/99food/settlements/${confirmModalSettlement.id}/confirm-bank`,
        {
          method: 'POST',
          tenantId,
          storeId,
          headers: { 'x-idempotency-key': confirmIdempotencyRef.current },
          body: JSON.stringify({
            bankAccountId: confBankAccountId,
            confirmedAmountCents: parsedAmount,
            confirmedDate: confDate,
            bankReference: confBankRef.trim(),
            notes: confNotes.trim() || null,
            idempotencyKey: confirmIdempotencyRef.current,
          }),
        },
      );
      setConfirmModalSettlement(null);
      confirmIdempotencyRef.current = null;
      setActionMessage(
        res.status === 'post_confirm_divergence'
          ? 'Confirmação bancária registrada com sinalização de divergência em relação ao valor/data do provedor.'
          : 'Confirmação bancária registrada e auditada com sucesso.',
      );
      setReloadSeq((s) => s + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao confirmar repasse no banco.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCreateBankAccount(e: React.FormEvent) {
    e.preventDefault();
    if (!tenantId || !storeId || !canManage) return;
    setSubmitting(true);
    setError(null);
    try {
      const created = await apiClient<Nine9FoodBankAccountDto>(
        '/finance/marketplaces/99food/bank-accounts',
        {
          method: 'POST',
          tenantId,
          storeId,
          body: JSON.stringify({
            name: newBankName.trim(),
            bankCode: newBankCode.trim() || null,
            accountMasked: newBankAccountMasked.trim(),
            accountType: 'checking',
          }),
        },
      );
      setBankAccounts((prev) => [...prev, created]);
      setConfBankAccountId(created.id);
      setNewBankOpen(false);
      setNewBankName('');
      setNewBankCode('');
      setNewBankAccountMasked('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao cadastrar conta bancária.');
    } finally {
      setSubmitting(false);
    }
  }

  const conn = statusData?.connection ?? null;
  const canSync =
    canManage &&
    statusData?.authorizationState === 'ready' &&
    Boolean(statusData?.featureEnabled) &&
    Boolean(conn?.financialApiEnabled && conn?.financialApiAuthorized && conn?.externalStoreId);

  const billsPageCount = reconData?.billEntries.length ?? 0;
  const totalBills = reconData?.totalBillEntries ?? 0;
  const totalSettlements = reconData?.totalSettlements ?? reconData?.settlements.length ?? 0;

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
            Demonstrativos oficiais (Bill Data), repasses (Settlements Data) e comparativo com
            planilha XLSX. Fuso da loja: {reconData?.storeTimezone ?? 'America/Sao_Paulo'}.
          </CardDescription>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {conn && canManage && !conn.financialApiAuthorized && !conn.financialEmergencyBlocked && (
            <Button
              type="button"
              size="sm"
              disabled={submitting || !conn.operationalEnabled}
              onClick={handleSelfAuthorize}
              data-testid="food99-self-authorize-btn"
            >
              Auto-Ativar Financeiro
            </Button>
          )}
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

        {/* Abas de visualização */}
        <div className="flex flex-wrap gap-2 border-b pb-3">
          <Button
            type="button"
            size="sm"
            variant={activeTab === 'overview' ? 'primary' : 'outline'}
            onClick={() => setActiveTab('overview')}
            data-testid="food99-tab-overview"
          >
            Visão geral
          </Button>
          <Button
            type="button"
            size="sm"
            variant={activeTab === 'bills' ? 'primary' : 'outline'}
            onClick={() => setActiveTab('bills')}
          >
            Pedidos e lançamentos ({totalBills})
          </Button>
          <Button
            type="button"
            size="sm"
            variant={activeTab === 'settlements' ? 'primary' : 'outline'}
            onClick={() => setActiveTab('settlements')}
          >
            Repasses ({totalSettlements})
          </Button>
          <Button
            type="button"
            size="sm"
            variant={activeTab === 'comparison' ? 'primary' : 'outline'}
            onClick={() => setActiveTab('comparison')}
            data-testid="food99-tab-comparison"
          >
            Extratos e comparação ({comparisonData?.summary.monetaryDivergenceCount ?? 0} div.)
          </Button>
          <Button
            type="button"
            size="sm"
            variant={activeTab === 'issues' ? 'primary' : 'outline'}
            onClick={() => setActiveTab('issues')}
          >
            Divergências ({(reconData?.summary.unlinkedOrderCount ?? 0) + (reconData?.summary.discrepancyCount ?? 0)})
          </Button>
          <Button
            type="button"
            size="sm"
            variant={activeTab === 'history' ? 'primary' : 'outline'}
            onClick={() => setActiveTab('history')}
          >
            Histórico ({syncRuns.length})
          </Button>
        </div>

        {/* Filtros + Sincronização Manual */}
        <form
          onSubmit={handleManualSync}
          className="grid grid-cols-1 gap-3 rounded-lg border bg-muted/20 p-3 sm:grid-cols-2 lg:grid-cols-6"
        >
          <label className="flex flex-col gap-1 text-xs font-medium">
            Início
            <Input
              type="date"
              value={startDate}
              onChange={(e) => {
                setBillOffset(0);
                setSettlementOffset(0);
                setComparisonOffset(0);
                setStartDate(e.target.value);
              }}
              data-testid="food99-start-date"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium">
            Fim
            <Input
              type="date"
              value={endDate}
              onChange={(e) => {
                setBillOffset(0);
                setSettlementOffset(0);
                setComparisonOffset(0);
                setEndDate(e.target.value);
              }}
              data-testid="food99-end-date"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium">
            Tipo de Evento
            <select
              className="h-9 rounded-md border bg-background px-2 text-sm"
              value={orderTypeFilter}
              onChange={(e) => {
                setBillOffset(0);
                setOrderTypeFilter(e.target.value);
              }}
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
            Vínculo do Pedido
            <select
              className="h-9 rounded-md border bg-background px-2 text-sm"
              value={linkFilter}
              onChange={(e) => {
                setBillOffset(0);
                setLinkFilter(e.target.value as 'all' | 'linked' | 'unlinked');
              }}
            >
              <option value="all">Todos</option>
              <option value="linked">Vinculados</option>
              <option value="unlinked">Não vinculados</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium">
            Janela de Repasses
            <select
              className="h-9 rounded-md border bg-background px-2 text-sm"
              value={settlementDateScope}
              onChange={(e) => {
                setSettlementOffset(0);
                setSettlementDateScope(e.target.value as 'either' | 'settlement_window' | 'withdraw_date');
              }}
              data-testid="food99-settlement-scope"
            >
              <option value="either">Apuração ou Saque</option>
              <option value="settlement_window">Período apurado</option>
              <option value="withdraw_date">Data de saque</option>
            </select>
          </label>
          <label className="flex items-center gap-2 pt-5 text-xs font-medium">
            <input
              type="checkbox"
              checked={discrepancyOnly}
              onChange={(e) => {
                setSettlementOffset(0);
                setDiscrepancyOnly(e.target.checked);
              }}
            />
            Apenas divergências
          </label>
          <div className="flex items-end">
            <Button
              type="submit"
              size="sm"
              className="w-full"
              disabled={!canSync || submitting}
              data-testid="food99-manual-sync-btn"
            >
              {submitting ? 'Enfileirando...' : 'Sincronizar Agora'}
            </Button>
          </div>
        </form>

        {/* KPIs em 5 estágios (agregados no servidor sobre TODOS os registros filtrados) */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="rounded-lg border p-3">
            <div className="text-xs text-muted-foreground">Bruto / GMV API</div>
            <div className="mt-1 text-lg font-semibold" data-testid="food99-kpi-gross">
              {formatCentsBRL(reconData?.summary.grossSalesCents ?? reconData?.summary.grossOrderAmountCents ?? 0)}
            </div>
            <div className="text-xs text-muted-foreground">
              Líquido Pedido (orderAmount): {formatCentsBRL(reconData?.summary.grossOrderAmountCents ?? 0)} · {reconData?.summary.billEntryCount ?? 0} lanç.
            </div>
          </div>
          <div className="rounded-lg border p-3">
            <div className="text-xs text-muted-foreground">Taxas & Comissões API</div>
            <div className="mt-1 text-lg font-semibold">
              {formatCentsBRL(reconData?.summary.apiCommissionCents ?? 0)}
            </div>
            <div className="text-xs text-muted-foreground">
              Desc./Subsídios: {formatCentsBRL(reconData?.summary.discountsAndSubsidiesCents ?? 0)}
            </div>
          </div>
          <div className="rounded-lg border p-3">
            <div className="text-xs text-muted-foreground">Líquido & Reembolsos (Bill)</div>
            <div className="mt-1 text-lg font-semibold" data-testid="food99-kpi-net">
              {formatCentsBRL(reconData?.summary.apiSettlementNetCents ?? 0)}
            </div>
            <div className="text-xs text-muted-foreground">
              Reembolsos/Ajustes: {formatCentsBRL(reconData?.summary.refundsAndAdjustmentsCents ?? 0)}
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
            <div className="text-xs text-muted-foreground">Recebimento Declarado (Manual)</div>
            <div className="mt-1 text-lg font-semibold" data-testid="food99-kpi-bank">
              {formatCentsBRL(reconData?.summary.confirmedBankCents ?? 0)}
            </div>
            <div className="text-xs text-amber-800">
              {(reconData?.summary.confirmedSettlementCount ?? 0) > 0
                ? `${reconData?.summary.confirmedSettlementCount} declarado(s) pelo lojista · sem efeito automático no Caixa/DRE`
                : 'Declaração manual do lojista (sem comprovação bancária automática)'}
            </div>
          </div>
        </div>

        {activeTab === 'overview' || activeTab === 'bills' || activeTab === 'settlements' || activeTab === 'issues' ? (
          <>
            {/* Repasses (Settlements Data) */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">
                  Repasses Processados (Settlements Data · {totalSettlements})
                </h3>
                {totalSettlements > 25 && (
                  <div className="flex items-center gap-2 text-xs">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={settlementOffset === 0}
                      onClick={() => setSettlementOffset(Math.max(0, settlementOffset - 25))}
                    >
                      Anterior
                    </Button>
                    <span>
                      {settlementOffset + 1}–{Math.min(settlementOffset + 25, totalSettlements)} de {totalSettlements}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={settlementOffset + 25 >= totalSettlements}
                      onClick={() => setSettlementOffset(settlementOffset + 25)}
                    >
                      Próxima
                    </Button>
                  </div>
                )}
              </div>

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
                        <th className="p-2">Status Provedor</th>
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
                                : `Processado (v${s.revision})`}
                            </Badge>
                          </td>
                          <td className="p-2">
                            {s.bankConfirmation ? (
                              <div className="space-y-0.5">
                                <Badge
                                  variant={
                                    s.bankConfirmation.status === 'post_confirm_divergence'
                                      ? 'destructive'
                                      : 'default'
                                  }
                                >
                                  {s.bankConfirmation.status === 'post_confirm_divergence'
                                    ? 'Divergência Pós-Confirm.'
                                    : 'Confirmado em Banco'}
                                </Badge>
                                <div className="text-[11px] text-muted-foreground">
                                  {s.bankConfirmation.bankAccountName} · {formatCentsBRL(s.bankConfirmation.confirmedAmountCents)}
                                </div>
                              </div>
                            ) : (
                              <Badge variant="outline">Não confirmado em banco</Badge>
                            )}
                          </td>
                          <td className="p-2 text-right space-x-1 whitespace-nowrap">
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
                            {canManage &&
                              !s.bankConfirmation &&
                              s.providerStatus !== 'reconciliation_discrepancy' && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={submitting}
                                  onClick={() => openConfirmBankModal(s)}
                                  data-testid={`food99-confirm-bank-btn-${s.weekPaymentId}`}
                                >
                                  Confirmar Banco
                                </Button>
                              )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Composição Detalhada do Repasse Selecionado */}
            {selectedSettlement && (
              <div
                className="space-y-3 rounded-lg border bg-muted/20 p-4"
                data-testid="food99-settlement-detail"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-semibold">
                      Composição do Repasse #{selectedSettlement.settlement.weekPaymentId}
                    </h4>
                    <p className="text-xs text-muted-foreground">
                      Responsável: {selectedSettlement.settlement.liabilityParty} ·{' '}
                      {selectedSettlement.dayPaymentIds.length} dayPaymentId(s) ·{' '}
                      {selectedSettlement.billEntries.length} lançamento(s)
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setSelectedSettlement(null)}
                  >
                    Fechar
                  </Button>
                </div>

                {selectedSettlement.dayPaymentIds.length > 0 && (
                  <div className="rounded border bg-background p-3 text-xs space-y-1">
                    <div className="font-semibold">dayPaymentIds vinculados</div>
                    <p className="font-mono text-[11px] break-all">
                      {selectedSettlement.dayPaymentIds.join(', ')}
                    </p>
                  </div>
                )}

                {selectedSettlement.billEntries.length > 0 && (
                  <div className="rounded border bg-background p-3 text-xs space-y-1">
                    <div className="font-semibold">Lançamentos da composição</div>
                    {selectedSettlement.billEntries.map((entry) => (
                      <div key={entry.id} className="flex flex-wrap justify-between gap-2 border-t pt-1">
                        <span>
                          Pedido #{entry.externalOrderId} · {entry.orderTypeLabel} (dayPaymentId {entry.dayPaymentId ?? '—'})
                        </span>
                        <span className="font-medium">{formatCentsBRL(entry.settlementAmountCents)}</span>
                      </div>
                    ))}
                  </div>
                )}

                {selectedSettlement.revisions && selectedSettlement.revisions.length > 0 && (
                  <div className="rounded border bg-background p-3 text-xs space-y-1">
                    <div className="font-semibold">Histórico de Revisões do Repasse</div>
                    {selectedSettlement.revisions.map((rev) => (
                      <div key={rev.id} className="flex flex-wrap justify-between gap-2 border-t pt-1">
                        <span>
                          v{rev.revision}: {formatCentsBRL(rev.newWithdrawAmountCents)} ({rev.newWithdrawDate})
                        </span>
                        <span className="text-muted-foreground">
                          {new Date(rev.recordedAt).toLocaleString('pt-BR')}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {selectedSettlement.confirmationAudits &&
                  selectedSettlement.confirmationAudits.length > 0 && (
                    <div className="rounded border bg-background p-3 text-xs space-y-1">
                      <div className="font-semibold">Auditoria de Confirmação Bancária</div>
                      {selectedSettlement.confirmationAudits.map((aud) => (
                        <div key={aud.id} className="flex flex-wrap justify-between gap-2 border-t pt-1">
                          <span>{aud.action} · Ref: {String(aud.payloadJson?.bankReference ?? '—')}</span>
                          <span className="text-muted-foreground">
                            {new Date(aud.createdAt).toLocaleString('pt-BR')}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
              </div>
            )}

            {/* Lançamentos por Pedido (Bill Data) */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">
                  Demonstrativo por Pedido / Evento (Bill Data · {totalBills})
                </h3>
                {totalBills > 50 && (
                  <div className="flex items-center gap-2 text-xs">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={billOffset === 0}
                      onClick={() => setBillOffset(Math.max(0, billOffset - 50))}
                    >
                      Anterior
                    </Button>
                    <span>
                      {billOffset + 1}–{billOffset + billsPageCount} de {totalBills}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={billOffset + billsPageCount >= totalBills}
                      onClick={() => setBillOffset(billOffset + 50)}
                    >
                      Próxima
                    </Button>
                  </div>
                )}
              </div>

              {!reconData || reconData.billEntries.length === 0 ? (
                <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
                  Nenhum lançamento de Bill Data sincronizado para o período selecionado.
                </p>
              ) : (
                <div className="overflow-x-auto rounded-md border">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-muted/40 text-muted-foreground">
                      <tr>
                        <th className="p-2">Pedido Externo</th>
                        <th className="p-2">Tipo</th>
                        <th className="p-2">Vínculo</th>
                        <th className="p-2">Day Payment ID</th>
                        <th className="p-2 text-right">Bruto (GMV)</th>
                        <th className="p-2 text-right">Líquido Pedido</th>
                        <th className="p-2 text-right">Base Comissão</th>
                        <th className="p-2 text-right">Comissão</th>
                        <th className="p-2 text-right">Líquido API</th>
                        <th className="p-2 text-right">Rev.</th>
                        <th className="p-2 text-right">Histórico</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {reconData.billEntries.map((b) => (
                        <tr key={b.id} data-testid={`food99-bill-row-${b.externalOrderId}`}>
                          <td className="p-2 font-mono">{b.externalOrderId}</td>
                          <td className="p-2">{b.orderTypeLabel}</td>
                          <td className="p-2">
                            <Badge variant={b.orderId ? 'default' : 'outline'}>
                              {b.orderId ? 'Vinculado' : b.orderType === 5 ? 'Não aplicável (Tipo 5)' : 'Não vinculado'}
                            </Badge>
                          </td>
                          <td className="p-2 font-mono">{b.dayPaymentId}</td>
                          <td className="p-2 text-right">{formatCentsBRL(b.gmvCents ?? b.mealOriginalAmountCents ?? b.orderAmountCents)}</td>
                          <td className="p-2 text-right text-muted-foreground">{formatCentsBRL(b.orderAmountCents)}</td>
                          <td className="p-2 text-right text-muted-foreground">
                            {b.commissionBaseAmountCents !== null && b.commissionBaseAmountCents !== undefined
                              ? formatCentsBRL(b.commissionBaseAmountCents)
                              : '—'}
                          </td>
                          <td className="p-2 text-right">{formatCentsBRL(b.commissionAmountCents)}</td>
                          <td className="p-2 text-right font-medium">
                            {formatCentsBRL(b.settlementAmountCents)}
                          </td>
                          <td className="p-2 text-right">v{b.revision}</td>
                          <td className="p-2 text-right">
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={detailLoading}
                              onClick={() => void handleOpenBillRevisions(b.id, b.externalOrderId)}
                            >
                              Revisões
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {billRevisions && (
              <div className="space-y-2 rounded-lg border bg-muted/20 p-4 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">
                    Revisões do Pedido #{billRevisionsOrderId} ({billRevisions.length})
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setBillRevisions(null)}
                  >
                    Fechar
                  </Button>
                </div>
                {billRevisions.map((r) => (
                  <div key={r.id} className="flex flex-wrap justify-between border-t pt-1.5">
                    <span>
                      v{r.revision}: líquido {r.previousSettlementAmountCents !== null ? formatCentsBRL(r.previousSettlementAmountCents) : '—'} → {formatCentsBRL(r.newSettlementAmountCents)}
                    </span>
                    <span className="text-muted-foreground">
                      {new Date(r.recordedAt).toLocaleString('pt-BR')}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : (
          /* Aba Comparativo API × Planilha XLSX */
          <div className="space-y-4" data-testid="food99-comparison-section">
            {comparisonData?.summary.incompleteXlsxPeriod && (
              <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                Aviso: não há planilha XLSX cobrindo integralmente o período filtrado. Itens
                marcados como “Somente na API” podem decorrer de período parcial sem importação manual.
              </div>
            )}

            {comparisonData?.summary.overlappingXlsxStatements && (
              <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                Atenção: foram detectados múltiplos relatórios XLSX sobrepostos no período. Pedidos
                com componentes conflitantes permanecem marcados como “Correlação ambígua” e não são
                deduplicados automaticamente.
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 lg:grid-cols-6 text-xs">
              <div className="rounded border p-3">
                <div className="text-muted-foreground">Conciliados</div>
                <div className="mt-1 text-base font-semibold">
                  {comparisonData?.summary.matchedCount ?? 0}
                </div>
              </div>
              <div className="rounded border p-3">
                <div className="text-muted-foreground">Divergências Monetárias</div>
                <div className="mt-1 text-base font-semibold text-red-600">
                  {comparisonData?.summary.monetaryDivergenceCount ?? 0}
                </div>
              </div>
              <div className="rounded border p-3">
                <div className="text-muted-foreground">Correlação Ambígua</div>
                <div className="mt-1 text-base font-semibold text-amber-700">
                  {comparisonData?.summary.ambiguousCorrelationCount ?? 0}
                </div>
              </div>
              <div className="rounded border p-3">
                <div className="text-muted-foreground">Somente na API</div>
                <div className="mt-1 text-base font-semibold">
                  {comparisonData?.summary.apiOnlyCount ?? 0}
                </div>
              </div>
              <div className="rounded border p-3">
                <div className="text-muted-foreground">Somente na Planilha</div>
                <div className="mt-1 text-base font-semibold">
                  {comparisonData?.summary.xlsxOnlyCount ?? 0}
                </div>
              </div>
              <div className="rounded border p-3">
                <div className="text-muted-foreground">Diferença Líquida (API − XLSX)</div>
                <div className="mt-1 text-base font-semibold">
                  {formatCentsBRL(comparisonData?.summary.totalDeltaCents ?? 0)}
                </div>
              </div>
            </div>

            {!comparisonData || comparisonData.items.length === 0 ? (
              <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
                Nenhum pedido encontrado na comparação API × XLSX para o período atual.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-md border">
                <table className="w-full text-left text-xs">
                  <thead className="bg-muted/40 text-muted-foreground">
                    <tr>
                      <th className="p-2">Pedido Externo</th>
                      <th className="p-2">Status Comparativo</th>
                      <th className="p-2 text-right">Bruto API / XLSX</th>
                      <th className="p-2 text-right">Base Comissão</th>
                      <th className="p-2 text-right">Taxas API / XLSX</th>
                      <th className="p-2 text-right">Líquido API</th>
                      <th className="p-2 text-right">Líquido XLSX</th>
                      <th className="p-2 text-right">Diferença</th>
                      <th className="p-2">Observação</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {comparisonData.items.map((item) => {
                      const badgeCfg = COMPARISON_STATUS_LABELS[item.comparisonStatus] ?? {
                        label: item.comparisonStatus,
                        variant: 'secondary' as const,
                      };
                      return (
                        <tr key={item.externalOrderId}>
                          <td className="p-2 font-mono">{item.externalOrderId}</td>
                          <td className="p-2">
                            <Badge variant={badgeCfg.variant}>{badgeCfg.label}</Badge>
                          </td>
                          <td className="p-2 text-right">
                            {formatOptionalCentsBRL(item.apiGrossCents)} /{' '}
                            {formatOptionalCentsBRL(item.xlsxGrossCents)}
                          </td>
                          <td className="p-2 text-right text-muted-foreground">
                            {formatOptionalCentsBRL(item.apiCommissionBaseCents)} /{' '}
                            {formatOptionalCentsBRL(item.xlsxCommissionBaseCents)}
                          </td>
                          <td className="p-2 text-right">
                            {formatOptionalCentsBRL(item.apiFeesCents ?? Math.abs(item.apiCommissionCents))} /{' '}
                            {formatOptionalCentsBRL(item.xlsxFeesCents)}
                          </td>
                          <td className="p-2 text-right">{formatCentsBRL(item.apiNetCents)}</td>
                          <td className="p-2 text-right">{formatCentsBRL(item.xlsxNetCents)}</td>
                          <td
                            className={`p-2 text-right font-medium ${
                              item.netDeltaCents !== 0 || (item.feesDeltaCents ?? 0) !== 0
                                ? 'text-red-600'
                                : 'text-muted-foreground'
                            }`}
                          >
                            {formatCentsBRL(item.netDeltaCents)}
                          </td>
                          <td className="p-2 text-muted-foreground">
                            {item.ambiguityReason
                              ? `Ambiguidade: ${item.ambiguityReason}`
                              : item.missingComponents && item.missingComponents.length > 0
                                ? `Ausente: ${item.missingComponents.join(', ')}`
                                : item.hasApiRevision
                                  ? `Revisado (v${item.maxApiRevision})`
                                  : 'Original'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Histórico de Sincronizações */}
        {(activeTab === 'overview' || activeTab === 'history') && syncRuns.length > 0 && (
          <div className="space-y-2">
            <h3 className="text-sm font-semibold">Execuções Recentes (Fila Durável)</h3>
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
                        <Badge variant={r.status === 'dead_letter' || r.status === 'canceled' ? 'destructive' : 'secondary'}>
                          {SYNC_STATUS_LABELS[r.status] ?? r.status}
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

      {/* Modal Confirmação Bancária Manual */}
      <ModalForm
        open={Boolean(confirmModalSettlement)}
        onOpenChange={(open) => !open && setConfirmModalSettlement(null)}
        title="Registrar Recebimento Declarado do Repasse 99Food"
        description="Registra apenas a evidência declarada pelo lojista (extrato/OFX/TED/Pix) vinculada a uma conta de destino. Não constitui validação bancária automática e não gera lançamentos automáticos no Caixa, DRE ou Ledger."
        submitLabel="Confirmar Recebimento"
        isLoading={submitting}
        onSubmit={handleConfirmBankReceipt}
      >
        <div className="space-y-3">
          <div>
            <div className="flex items-center justify-between">
              <Label htmlFor="f99-conf-account" required>
                Conta Bancária de Destino
              </Label>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setNewBankOpen(true)}
              >
                + Nova conta
              </Button>
            </div>
            <select
              id="f99-conf-account"
              required
              value={confBankAccountId}
              onChange={(e) => setConfBankAccountId(e.target.value)}
              className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="">Selecione a conta...</option>
              {bankAccounts
                .filter((a) => a.active)
                .map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name} ({acc.accountMasked})
                  </option>
                ))}
            </select>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="f99-conf-amount" required>
                Valor Confirmado (R$)
              </Label>
              <Input
                id="f99-conf-amount"
                required
                value={confAmountReais}
                onChange={(e) => setConfAmountReais(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="f99-conf-date" required>
                Data do Crédito em Banco
              </Label>
              <Input
                id="f99-conf-date"
                type="date"
                required
                value={confDate}
                onChange={(e) => setConfDate(e.target.value)}
              />
            </div>
          </div>
          <div>
            <Label htmlFor="f99-conf-ref" required>
              Referência do Extrato / TED / Pix / OFX
            </Label>
            <Input
              id="f99-conf-ref"
              required
              minLength={3}
              placeholder="Ex.: OFX-ITAU-20261126-991"
              value={confBankRef}
              onChange={(e) => setConfBankRef(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="f99-conf-notes">Observações (opcional)</Label>
            <Input
              id="f99-conf-notes"
              value={confNotes}
              onChange={(e) => setConfNotes(e.target.value)}
            />
          </div>
        </div>
      </ModalForm>

      {/* Modal Cadastro Rápido de Conta Bancária */}
      <ModalForm
        open={newBankOpen}
        onOpenChange={setNewBankOpen}
        title="Cadastrar Conta Bancária"
        description="Conta de destino explícita da loja para conciliação de repasses."
        submitLabel="Salvar Conta"
        isLoading={submitting}
        onSubmit={handleCreateBankAccount}
      >
        <div className="space-y-3">
          <div>
            <Label htmlFor="f99-bank-name" required>
              Nome da Conta
            </Label>
            <Input
              id="f99-bank-name"
              required
              placeholder="Ex.: Itaú Matriz"
              value={newBankName}
              onChange={(e) => setNewBankName(e.target.value)}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="f99-bank-code">Código do Banco (opcional)</Label>
              <Input
                id="f99-bank-code"
                placeholder="Ex.: 341"
                value={newBankCode}
                onChange={(e) => setNewBankCode(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="f99-bank-mask" required>
                Conta Mascarada
              </Label>
              <Input
                id="f99-bank-mask"
                required
                placeholder="Ex.: ****1234"
                value={newBankAccountMasked}
                onChange={(e) => setNewBankAccountMasked(e.target.value)}
              />
            </div>
          </div>
        </div>
      </ModalForm>
    </Card>
  );
}

'use client';

import * as React from 'react';
import type {
  FinancePeriodPreset,
  ReceivableItem,
  ReceivablesListResponse,
} from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  CardContent,
  Input,
} from '@saas/ui';
import { CheckCircle2, Eye, Plus, Search } from 'lucide-react';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';
import {
  FinanceAccessGuard,
  FinanceNavTabs,
  FinancePeriodBar,
  formatCentsBRL,
  parseReaisToCents,
  PAYMENT_METHOD_LABELS,
} from '../finance-shared';

const RECEIVABLE_STATUS_LABELS: Record<string, string> = {
  pending: 'Pendente',
  paid: 'Recebido',
  partially_received: 'Parcialmente recebido',
  refund_pending: 'Estorno pendente',
  refunded: 'Estornado',
  canceled: 'Cancelado',
  unknown: 'Não informado',
};

function ReceivablesContent() {
  const { tenantId, storeId, can } = useMerchantAdmin();
  const canManage = can(Permissions.FINANCE_MANAGE);

  const [period, setPeriod] = React.useState<FinancePeriodPreset>('30d');
  const [startDate, setStartDate] = React.useState('');
  const [endDate, setEndDate] = React.useState('');
  const [source, setSource] = React.useState('all');
  const [method, setMethod] = React.useState('all');
  const [status, setStatus] = React.useState('all');
  const [search, setSearch] = React.useState('');

  const [data, setData] = React.useState<ReceivablesListResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');

  const [selected, setSelected] = React.useState<ReceivableItem | null>(null);

  // Modal recebível avulso
  const [createOpen, setCreateOpen] = React.useState(false);
  const [createIdemKey, setCreateIdemKey] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [amountInput, setAmountInput] = React.useState('');
  const [competenceDate, setCompetenceDate] = React.useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [dueDate, setDueDate] = React.useState(() => new Date().toISOString().slice(0, 10));
  const [paymentMethod, setPaymentMethod] = React.useState('pix');
  const [submitting, setSubmitting] = React.useState(false);

  // Modal baixa manual
  const [settling, setSettling] = React.useState<ReceivableItem | null>(null);
  const [settleIdemKey, setSettleIdemKey] = React.useState('');
  const [settleAmountInput, setSettleAmountInput] = React.useState('');
  const [settleMethod, setSettleMethod] = React.useState('pix');

  const load = React.useCallback(async () => {
    if (!tenantId || !storeId) return;
    if (period === 'custom' && (!startDate || !endDate || startDate > endDate)) return;
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ period, source, method, status });
      if (period === 'custom') {
        qs.set('startDate', startDate);
        qs.set('endDate', endDate);
      }
      if (search.trim()) qs.set('search', search.trim());

      const res = await apiClient<ReceivablesListResponse>(`/finance/receivables?${qs.toString()}`, {
        tenantId,
        storeId,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar contas a receber');
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId, period, startDate, endDate, source, method, status, search]);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function handleCreateManual(e: React.FormEvent) {
    e.preventDefault();
    const cents = parseReaisToCents(amountInput);
    if (!cents || cents <= 0) {
      setError('Valor inválido.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await apiClient('/finance/receivables/manual', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          description: description.trim(),
          amountCents: cents,
          competenceDate,
          dueDate,
          paymentMethod,
          idempotencyKey: createIdemKey,
        }),
      });
      setCreateOpen(false);
      setDescription('');
      setAmountInput('');
      setNotice('Recebível avulso cadastrado.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao cadastrar recebível');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSettleManual(e: React.FormEvent) {
    e.preventDefault();
    if (!settling) return;
    const cents = parseReaisToCents(settleAmountInput);
    if (!cents || cents <= 0 || cents > settling.pendingAmountCents) {
      setError('Valor inválido ou superior ao saldo pendente.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await apiClient(`/finance/receivables/manual/${settling.id}/settle`, {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          amountCents: cents,
          paymentMethod: settleMethod,
          idempotencyKey: settleIdemKey,
        }),
      });
      setSettling(null);
      setNotice('Recebimento registrado.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao registrar recebimento');
    } finally {
      setSubmitting(false);
    }
  }

  const ov = data?.overview;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Contas a Receber"
        description="Central de recebíveis integrada aos pedidos (MVP-05) e lançamentos avulsos."
        action={
          canManage ? (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setCreateIdemKey(crypto.randomUUID());
                setCreateOpen(true);
              }}
            >
              <Plus className="mr-1.5 h-4 w-4" />
              Recebível avulso
            </Button>
          ) : null
        }
      />
      <FinanceNavTabs active="/finance/receivables" />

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

      {ov && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Valor original</CardDescription>
              <CardTitle className="text-xl">{formatCentsBRL(ov.originalTotalCents)}</CardTitle>
            </CardHeader>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Recebido</CardDescription>
              <CardTitle className="text-xl text-emerald-600 dark:text-emerald-400">
                {formatCentsBRL(ov.receivedTotalCents)}
              </CardTitle>
            </CardHeader>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Saldo pendente</CardDescription>
              <CardTitle className="text-xl text-amber-600 dark:text-amber-400">
                {formatCentsBRL(ov.pendingTotalCents)}
              </CardTitle>
            </CardHeader>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Estornado</CardDescription>
              <CardTitle className="text-xl text-destructive">
                {formatCentsBRL(ov.refundedTotalCents)}
              </CardTitle>
            </CardHeader>
          </Card>
        </div>
      )}

      <Card>
        <CardContent className="pt-5 flex flex-wrap gap-3">
          <div className="relative flex-1 min-w-52">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Buscar pedido ou cliente..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>
          <select
            value={source}
            onChange={(e) => setSource(e.target.value)}
            className="h-10 rounded-lg border border-border bg-card px-3 text-sm"
          >
            <option value="all">Todas as origens</option>
            <option value="order">Pedidos</option>
            <option value="manual">Avulsos</option>
          </select>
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
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="h-10 rounded-lg border border-border bg-card px-3 text-sm"
          >
            <option value="all">Todos os status</option>
            <option value="pending">Pendente</option>
            <option value="paid">Recebido</option>
            <option value="refund_pending">Estorno pendente</option>
            <option value="refunded">Estornado</option>
            <option value="canceled">Cancelado</option>
          </select>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="py-12 text-center text-sm text-muted-foreground">Carregando...</div>
          ) : !data?.items.length ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              Nenhum recebível encontrado no período.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-border bg-muted/40 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="px-4 py-3 text-left">Origem</th>
                    <th className="px-4 py-3 text-left">Cliente</th>
                    <th className="px-4 py-3 text-left">Método</th>
                    <th className="px-4 py-3 text-right">Original</th>
                    <th className="px-4 py-3 text-right">Recebido</th>
                    <th className="px-4 py-3 text-right">Pendente</th>
                    <th className="px-4 py-3 text-left">Situação</th>
                    <th className="px-4 py-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.items.map((item) => (
                    <tr key={`${item.source}-${item.id}`} className="hover:bg-muted/30">
                      <td className="px-4 py-3">
                        <div className="font-medium">{item.description}</div>
                        <div className="text-xs text-muted-foreground">{item.competenceDate}</div>
                      </td>
                      <td className="px-4 py-3 text-xs">{item.customerName || '—'}</td>
                      <td className="px-4 py-3 text-xs">
                        {PAYMENT_METHOD_LABELS[item.paymentMethod] ?? item.paymentMethod}
                      </td>
                      <td className="px-4 py-3 text-right">{formatCentsBRL(item.originalAmountCents)}</td>
                      <td className="px-4 py-3 text-right text-emerald-600 dark:text-emerald-400">
                        {formatCentsBRL(item.receivedAmountCents)}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold">
                        {formatCentsBRL(item.pendingAmountCents)}
                      </td>
                      <td className="px-4 py-3">
                        <Badge
                          variant={
                            item.status === 'paid'
                              ? 'default'
                              : item.status === 'refund_pending'
                                ? 'destructive'
                                : 'secondary'
                          }
                        >
                          {RECEIVABLE_STATUS_LABELS[item.status] ?? item.status}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-right space-x-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setSelected(item)}
                        >
                          <Eye className="h-4 w-4" />
                        </Button>
                        {canManage && item.source === 'manual' && item.pendingAmountCents > 0 && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setSettling(item);
                              setSettleIdemKey(crypto.randomUUID());
                              setSettleAmountInput(
                                (item.pendingAmountCents / 100).toFixed(2).replace('.', ','),
                              );
                              setSettleMethod(item.paymentMethod || 'pix');
                            }}
                          >
                            <CheckCircle2 className="mr-1 h-3.5 w-3.5" />
                            Receber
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

      {selected && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <div className="max-h-[92dvh] w-full max-w-lg space-y-4 overflow-y-auto rounded-t-2xl border border-border bg-card p-5 shadow-xl sm:rounded-2xl sm:p-6">
            <div className="flex items-start justify-between">
              <div>
                <h2 className="text-lg font-semibold">{selected.description}</h2>
                <p className="text-xs text-muted-foreground">
                  {selected.customerName || 'Sem cliente vinculado'}
                </p>
              </div>
              <Button type="button" size="sm" variant="ghost" onClick={() => setSelected(null)}>
                Fechar
              </Button>
            </div>
            {(selected.status === 'refund_pending' ||
              selected.externalPaymentStatus === 'refund_pending' ||
              selected.financialReconciliationStatus === 'refund_pending') && (
              <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                Pedido cancelado com estorno pendente (<code>refund_pending</code>). Nenhuma saída de
                caixa foi gerada automaticamente até confirmação oficial do marketplace ou devolução
                registrada no caixa.
              </p>
            )}
            <div>
              <h3 className="text-xs font-semibold uppercase text-muted-foreground mb-2">
                Histórico de eventos financeiros
              </h3>
              {selected.events.length === 0 ? (
                <p className="text-xs text-muted-foreground">Nenhum evento de liquidação ou estorno registrado.</p>
              ) : (
                <div className="space-y-1.5 text-xs">
                  {selected.events.map((ev) => (
                    <div key={ev.id} className="rounded-lg border border-border p-2 flex justify-between">
                      <div>
                        <span className="font-semibold uppercase">{ev.action}</span> ({ev.method}) —{' '}
                        {new Date(ev.createdAt).toLocaleString('pt-BR')}
                        {ev.reason && <div className="text-muted-foreground">{ev.reason}</div>}
                      </div>
                      <strong>{formatCentsBRL(ev.amountCents)}</strong>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <div className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-2xl border border-border bg-card p-5 shadow-xl sm:rounded-2xl sm:p-6">
            <h2 className="text-lg font-semibold mb-3">Novo Recebível Avulso</h2>
            <form onSubmit={(e) => void handleCreateManual(e)} className="space-y-3">
              <div>
                <label className="text-xs font-medium">Descrição</label>
                <Input required value={description} onChange={(e) => setDescription(e.target.value)} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium">Valor (R$)</label>
                  <Input required placeholder="100,00" value={amountInput} onChange={(e) => setAmountInput(e.target.value)} />
                </div>
                <div>
                  <label className="text-xs font-medium">Método</label>
                  <select
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value)}
                    className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm"
                  >
                    <option value="pix">Pix</option>
                    <option value="cash">Dinheiro</option>
                    <option value="card">Cartão</option>
                    <option value="bank_transfer">Transferência</option>
                    <option value="other">Outro</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium">Competência</label>
                  <Input type="date" required value={competenceDate} onChange={(e) => setCompetenceDate(e.target.value)} />
                </div>
                <div>
                  <label className="text-xs font-medium">Vencimento</label>
                  <Input type="date" required value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
                  Cancelar
                </Button>
                <Button type="submit" disabled={submitting}>
                  Salvar
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {settling && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <div className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-2xl border border-border bg-card p-5 shadow-xl sm:rounded-2xl sm:p-6">
            <h2 className="text-lg font-semibold mb-2">Registrar Recebimento Avulso</h2>
            <form onSubmit={(e) => void handleSettleManual(e)} className="space-y-3">
              <div>
                <label className="text-xs font-medium">Valor recebido (R$)</label>
                <Input required value={settleAmountInput} onChange={(e) => setSettleAmountInput(e.target.value)} />
              </div>
              <div>
                <label className="text-xs font-medium">Método</label>
                <select
                  value={settleMethod}
                  onChange={(e) => setSettleMethod(e.target.value)}
                  className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm"
                >
                  <option value="pix">Pix</option>
                  <option value="cash">Dinheiro</option>
                  <option value="card">Cartão</option>
                  <option value="bank_transfer">Transferência</option>
                  <option value="other">Outro</option>
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setSettling(null)}>
                  Cancelar
                </Button>
                <Button type="submit" disabled={submitting}>
                  Confirmar recebimento
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default function FinanceReceivablesPage() {
  return (
    <FinanceAccessGuard>
      <ReceivablesContent />
    </FinanceAccessGuard>
  );
}


'use client';

import * as React from 'react';
import type {
  FinanceCategory,
  FinancePaymentMethod,
  PayableDetail,
  PayablesListResponse,
  PayableSummary,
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
import { CheckCircle2, Plus, Search, Tag, XCircle } from 'lucide-react';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';
import {
  FinanceAccessGuard,
  FinanceNavTabs,
  formatCentsBRL,
  parseReaisToCents,
  PAYABLE_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
} from '../finance-shared';

function PayablesContent() {
  const { tenantId, storeId, can } = useMerchantAdmin();
  const canManage = can(Permissions.FINANCE_MANAGE);

  const [data, setData] = React.useState<PayablesListResponse | null>(null);
  const [categories, setCategories] = React.useState<FinanceCategory[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');

  // Filtros
  const [statusFilter, setStatusFilter] = React.useState('all');
  const [categoryFilter, setCategoryFilter] = React.useState('');
  const [supplierFilter, setSupplierFilter] = React.useState('');

  // Modal Cadastro
  const [createOpen, setCreateOpen] = React.useState(false);
  const [createIdemKey, setCreateIdemKey] = React.useState('');
  const [supplierName, setSupplierName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [categoryId, setCategoryId] = React.useState('');
  const [amountInput, setAmountInput] = React.useState('');
  const [competenceDate, setCompetenceDate] = React.useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [dueDate, setDueDate] = React.useState(() => new Date().toISOString().slice(0, 10));
  const [documentRef, setDocumentRef] = React.useState('');
  const [notes, setNotes] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);

  // Modal Baixa
  const [settling, setSettling] = React.useState<PayableSummary | null>(null);
  const [settleIdemKey, setSettleIdemKey] = React.useState('');
  const [settleAmountInput, setSettleAmountInput] = React.useState('');
  const [settleMethod, setSettleMethod] = React.useState<FinancePaymentMethod>('pix');
  const [settleProof, setSettleProof] = React.useState('');
  const [settleNotes, setSettleNotes] = React.useState('');

  // Modal Cancelar
  const [canceling, setCanceling] = React.useState<PayableSummary | null>(null);
  const [cancelReason, setCancelReason] = React.useState('');

  // Modal Detalhe
  const [detail, setDetail] = React.useState<PayableDetail | null>(null);

  // Modal Categoria
  const [catModalOpen, setCatModalOpen] = React.useState(false);
  const [newCatName, setNewCatName] = React.useState('');
  const [newCatGroup, setNewCatGroup] = React.useState<
    'operating_expense' | 'inventory_purchase' | 'non_operating'
  >('operating_expense');

  const load = React.useCallback(async () => {
    if (!tenantId || !storeId) return;
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ status: statusFilter });
      if (categoryFilter) qs.set('categoryId', categoryFilter);
      if (supplierFilter.trim()) qs.set('supplier', supplierFilter.trim());

      const [payablesRes, catsRes] = await Promise.all([
        apiClient<PayablesListResponse>(`/finance/payables?${qs.toString()}`, {
          tenantId,
          storeId,
        }),
        apiClient<FinanceCategory[]>('/finance/categories', { tenantId, storeId }),
      ]);
      setData(payablesRes);
      setCategories(catsRes);
      if (!categoryId && catsRes.length > 0) {
        const firstExpense = catsRes.find((c) => c.kind === 'expense' && c.active);
        if (firstExpense) setCategoryId(firstExpense.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar contas a pagar');
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId, statusFilter, categoryFilter, supplierFilter, categoryId]);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function handleCreatePayable(e: React.FormEvent) {
    e.preventDefault();
    const cents = parseReaisToCents(amountInput);
    if (!cents || cents <= 0) {
      setError('Informe um valor válido maior que zero.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await apiClient('/finance/payables', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          categoryId,
          supplierName: supplierName.trim(),
          description: description.trim(),
          amountCents: cents,
          competenceDate,
          dueDate,
          documentRef: documentRef.trim() || null,
          notes: notes.trim() || null,
          idempotencyKey: createIdemKey,
        }),
      });
      setCreateOpen(false);
      setSupplierName('');
      setDescription('');
      setAmountInput('');
      setDocumentRef('');
      setNotes('');
      setNotice('Conta a pagar cadastrada com sucesso.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao cadastrar conta');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSettle(e: React.FormEvent) {
    e.preventDefault();
    if (!settling) return;
    const cents = parseReaisToCents(settleAmountInput);
    if (!cents || cents <= 0 || cents > settling.remainingCents) {
      setError('Valor de baixa inválido ou maior que o saldo em aberto.');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await apiClient(`/finance/payables/${settling.id}/settle`, {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          amountCents: cents,
          paymentMethod: settleMethod,
          proofReference: settleProof.trim() || null,
          notes: settleNotes.trim() || null,
          idempotencyKey: settleIdemKey,
        }),
      });
      setSettling(null);
      setNotice('Pagamento registrado com sucesso.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao registrar pagamento');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCancel(e: React.FormEvent) {
    e.preventDefault();
    if (!canceling) return;
    setSubmitting(true);
    setError('');
    try {
      await apiClient(`/finance/payables/${canceling.id}/cancel`, {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({ reason: cancelReason.trim() }),
      });
      setCanceling(null);
      setCancelReason('');
      setNotice('Conta a pagar cancelada.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao cancelar conta');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCreateCategory(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      await apiClient('/finance/categories', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          name: newCatName.trim(),
          kind: 'expense',
          dreGroup: newCatGroup,
        }),
      });
      setNewCatName('');
      setCatModalOpen(false);
      setNotice('Categoria criada.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar categoria');
    } finally {
      setSubmitting(false);
    }
  }

  async function openDetail(id: string) {
    try {
      const res = await apiClient<PayableDetail>(`/finance/payables/${id}`, {
        tenantId,
        storeId,
      });
      setDetail(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar detalhe');
    }
  }

  const overview = data?.overview;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Contas a Pagar"
        description="Gerencie despesas, fornecedores, vencimentos e baixas parciais ou totais."
        action={
          canManage ? (
            <div className="flex gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setCatModalOpen(true)}>
                <Tag className="mr-1.5 h-4 w-4" />
                Nova categoria
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  setCreateIdemKey(crypto.randomUUID());
                  setCreateOpen(true);
                }}
              >
                <Plus className="mr-1.5 h-4 w-4" />
                Nova conta a pagar
              </Button>
            </div>
          ) : null
        }
      />
      <FinanceNavTabs active="/finance/payables" />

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

      {overview && (
        <div className="grid gap-4 sm:grid-cols-3">
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Total em aberto</CardDescription>
              <CardTitle className="text-2xl">{formatCentsBRL(overview.openTotalCents)}</CardTitle>
            </CardHeader>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Vencidas ({overview.overdueCount})</CardDescription>
              <CardTitle className="text-2xl text-destructive">
                {formatCentsBRL(overview.overdueTotalCents)}
              </CardTitle>
            </CardHeader>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Total pago</CardDescription>
              <CardTitle className="text-2xl text-emerald-600 dark:text-emerald-400">
                {formatCentsBRL(overview.paidTotalCents)}
              </CardTitle>
            </CardHeader>
          </Card>
        </div>
      )}

      <Card>
        <CardContent className="pt-5">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-52">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Buscar fornecedor..."
                value={supplierFilter}
                onChange={(e) => setSupplierFilter(e.target.value)}
                className="pl-9"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="h-10 rounded-lg border border-border bg-card px-3 text-sm"
            >
              <option value="all">Todos os status</option>
              <option value="open">Em aberto</option>
              <option value="partially_paid">Parcialmente pago</option>
              <option value="overdue">Vencidas</option>
              <option value="paid">Pagas</option>
              <option value="canceled">Canceladas</option>
            </select>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="h-10 rounded-lg border border-border bg-card px-3 text-sm"
            >
              <option value="">Todas as categorias</option>
              {categories
                .filter((c) => c.kind === 'expense')
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
            </select>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="py-12 text-center text-sm text-muted-foreground">Carregando...</div>
          ) : !data?.items.length ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              Nenhuma conta a pagar encontrada para os filtros selecionados.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-border bg-muted/40 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="px-4 py-3 text-left">Vencimento</th>
                    <th className="px-4 py-3 text-left">Fornecedor / Descrição</th>
                    <th className="px-4 py-3 text-left">Categoria</th>
                    <th className="px-4 py-3 text-right">Valor</th>
                    <th className="px-4 py-3 text-right">Saldo</th>
                    <th className="px-4 py-3 text-left">Status</th>
                    <th className="px-4 py-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.items.map((item) => (
                    <tr key={item.id} className="hover:bg-muted/30">
                      <td className="px-4 py-3 whitespace-nowrap">
                        <div>{item.dueDate}</div>
                        {item.isOverdue && (
                          <Badge variant="destructive" className="mt-0.5 text-[10px]">
                            Vencida
                          </Badge>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => void openDetail(item.id)}
                          className="text-left hover:underline font-medium"
                        >
                          {item.supplierName}
                        </button>
                        <div className="text-xs text-muted-foreground">{item.description}</div>
                      </td>
                      <td className="px-4 py-3 text-xs">{item.categoryName}</td>
                      <td className="px-4 py-3 text-right font-medium">
                        {formatCentsBRL(item.amountCents)}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold">
                        {formatCentsBRL(item.remainingCents)}
                      </td>
                      <td className="px-4 py-3">
                        <Badge
                          variant={
                            item.status === 'paid'
                              ? 'default'
                              : item.status === 'canceled'
                                ? 'outline'
                                : 'secondary'
                          }
                        >
                          {PAYABLE_STATUS_LABELS[item.status] ?? item.status}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap space-x-1.5">
                        {canManage && (item.status === 'open' || item.status === 'partially_paid') && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setSettling(item);
                              setSettleIdemKey(crypto.randomUUID());
                              setSettleAmountInput((item.remainingCents / 100).toFixed(2).replace('.', ','));
                              setSettleMethod('pix');
                              setSettleProof('');
                              setSettleNotes('');
                            }}
                          >
                            <CheckCircle2 className="mr-1 h-3.5 w-3.5" />
                            Baixar
                          </Button>
                        )}
                        {canManage && item.status === 'open' && item.paidAmountCents === 0 && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setCanceling(item);
                              setCancelReason('');
                            }}
                          >
                            <XCircle className="h-4 w-4 text-destructive" />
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

      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-border bg-card p-5 shadow-xl sm:rounded-2xl sm:p-6">
            <h2 className="text-lg font-semibold mb-4">Nova Conta a Pagar</h2>
            <form onSubmit={(e) => void handleCreatePayable(e)} className="space-y-3">
              <div>
                <label className="text-xs font-medium">Fornecedor / Beneficiário</label>
                <Input
                  required
                  value={supplierName}
                  onChange={(e) => {
                    setSupplierName(e.target.value);
                    setCreateIdemKey(crypto.randomUUID());
                  }}
                />
              </div>
              <div>
                <label className="text-xs font-medium">Descrição</label>
                <Input
                  required
                  value={description}
                  onChange={(e) => {
                    setDescription(e.target.value);
                    setCreateIdemKey(crypto.randomUUID());
                  }}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium">Categoria</label>
                  <select
                    required
                    value={categoryId}
                    onChange={(e) => setCategoryId(e.target.value)}
                    className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm"
                  >
                    {categories
                      .filter((c) => c.kind === 'expense' && c.active)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="text-xs font-medium">Valor (R$)</label>
                  <Input
                    required
                    placeholder="150,00"
                    value={amountInput}
                    onChange={(e) => {
                      setAmountInput(e.target.value);
                      setCreateIdemKey(crypto.randomUUID());
                    }}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium">Competência</label>
                  <Input
                    type="date"
                    required
                    value={competenceDate}
                    onChange={(e) => setCompetenceDate(e.target.value)}
                  />
                </div>
                <div>
                  <label className="text-xs font-medium">Vencimento</label>
                  <Input
                    type="date"
                    required
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <label className="text-xs font-medium">Documento / Comprovante (opcional)</label>
                <Input value={documentRef} onChange={(e) => setDocumentRef(e.target.value)} />
              </div>
              <div>
                <label className="text-xs font-medium">Observações (opcional)</label>
                <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
              </div>
              <div className="flex justify-end gap-2 pt-3">
                <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
                  Cancelar
                </Button>
                <Button type="submit" disabled={submitting}>
                  {submitting ? 'Salvando...' : 'Salvar conta'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {settling && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <div className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-2xl border border-border bg-card p-5 shadow-xl sm:rounded-2xl sm:p-6">
            <h2 className="text-lg font-semibold mb-1">Registrar Pagamento</h2>
            <p className="text-xs text-muted-foreground mb-4">
              {settling.supplierName} — Saldo restante: {formatCentsBRL(settling.remainingCents)}
            </p>
            <form onSubmit={(e) => void handleSettle(e)} className="space-y-3">
              <div>
                <label className="text-xs font-medium">Valor pago (R$)</label>
                <Input
                  required
                  value={settleAmountInput}
                  onChange={(e) => {
                    setSettleAmountInput(e.target.value);
                    setSettleIdemKey(crypto.randomUUID());
                  }}
                />
              </div>
              <div>
                <label className="text-xs font-medium">Forma de pagamento</label>
                <select
                  value={settleMethod}
                  onChange={(e) => {
                    setSettleMethod(e.target.value as FinancePaymentMethod);
                    setSettleIdemKey(crypto.randomUUID());
                  }}
                  className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm"
                >
                  {Object.entries(PAYMENT_METHOD_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs font-medium">Comprovante (opcional)</label>
                <Input value={settleProof} onChange={(e) => setSettleProof(e.target.value)} />
              </div>
              <div>
                <label className="text-xs font-medium">Observações (opcional)</label>
                <Input value={settleNotes} onChange={(e) => setSettleNotes(e.target.value)} />
              </div>
              <div className="flex justify-end gap-2 pt-3">
                <Button type="button" variant="outline" onClick={() => setSettling(null)}>
                  Fechar
                </Button>
                <Button type="submit" disabled={submitting}>
                  {submitting ? 'Processando...' : 'Confirmar baixa'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {canceling && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <div className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-2xl border border-border bg-card p-5 shadow-xl sm:rounded-2xl sm:p-6">
            <h2 className="text-lg font-semibold mb-2">Cancelar Conta a Pagar</h2>
            <form onSubmit={(e) => void handleCancel(e)} className="space-y-3">
              <div>
                <label className="text-xs font-medium">Motivo do cancelamento</label>
                <Input
                  required
                  minLength={3}
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setCanceling(null)}>
                  Voltar
                </Button>
                <Button type="submit" variant="destructive" disabled={submitting}>
                  Confirmar cancelamento
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {detail && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <div className="max-h-[92dvh] w-full max-w-lg space-y-4 overflow-y-auto rounded-t-2xl border border-border bg-card p-5 shadow-xl sm:rounded-2xl sm:p-6">
            <div className="flex items-start justify-between">
              <div>
                <h2 className="text-lg font-semibold">{detail.supplierName}</h2>
                <p className="text-xs text-muted-foreground">{detail.description}</p>
              </div>
              <Button type="button" size="sm" variant="ghost" onClick={() => setDetail(null)}>
                Fechar
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <div>Valor: <strong>{formatCentsBRL(detail.amountCents)}</strong></div>
              <div>Pago: <strong>{formatCentsBRL(detail.paidAmountCents)}</strong></div>
              <div>Competência: {detail.competenceDate}</div>
              <div>Vencimento: {detail.dueDate}</div>
            </div>
            <div>
              <h3 className="text-xs font-semibold uppercase text-muted-foreground mb-2">
                Histórico de liquidações
              </h3>
              {detail.settlements.length === 0 ? (
                <p className="text-xs text-muted-foreground">Nenhuma baixa registrada.</p>
              ) : (
                <div className="space-y-1.5 text-xs">
                  {detail.settlements.map((s) => (
                    <div key={s.id} className="flex justify-between rounded-lg border border-border p-2">
                      <span>
                        {PAYMENT_METHOD_LABELS[s.paymentMethod] ?? s.paymentMethod} —{' '}
                        {new Date(s.settledAt).toLocaleString('pt-BR')}
                      </span>
                      <strong>{formatCentsBRL(s.amountCents)}</strong>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {catModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <div className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-2xl border border-border bg-card p-5 shadow-xl sm:rounded-2xl sm:p-6">
            <h2 className="text-lg font-semibold mb-3">Nova Categoria de Despesa</h2>
            <form onSubmit={(e) => void handleCreateCategory(e)} className="space-y-3">
              <div>
                <label className="text-xs font-medium">Nome da categoria</label>
                <Input required value={newCatName} onChange={(e) => setNewCatName(e.target.value)} />
              </div>
              <div>
                <label className="text-xs font-medium">Classificação no DRE</label>
                <select
                  value={newCatGroup}
                  onChange={(e) => setNewCatGroup(e.target.value as any)}
                  className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm"
                >
                  <option value="operating_expense">Despesa Operacional (entra no DRE)</option>
                  <option value="inventory_purchase">Compra de Estoque/Insumos (não duplica CMV)</option>
                  <option value="non_operating">Não Operacional</option>
                </select>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setCatModalOpen(false)}>
                  Cancelar
                </Button>
                <Button type="submit" disabled={submitting}>
                  Salvar categoria
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default function FinancePayablesPage() {
  return (
    <FinanceAccessGuard>
      <PayablesContent />
    </FinanceAccessGuard>
  );
}


'use client';

import * as React from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  Banknote,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  Info,
  QrCode,
  RefreshCw,
  Search,
  ShieldAlert,
  Wallet,
  X,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
} from '@saas/ui';
import { Permissions } from '@saas/permissions';
import type {
  PaymentListItem,
  PaymentMethod,
  PaymentsListResponse,
  PaymentStatus,
} from '@saas/contracts';
import { formatCurrencyCentsBRL } from '@saas/utils';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';

const PAYMENT_STATUS_LABELS: Record<string, string> = {
  pending: 'Pendente',
  paid: 'Confirmado',
  refunded: 'Estornado',
  canceled: 'Cancelado',
};

const PAYMENT_STATUS_BADGE_VARIANT: Record<
  string,
  'default' | 'secondary' | 'outline' | 'destructive' | 'success'
> = {
  pending: 'default',
  paid: 'success',
  refunded: 'secondary',
  canceled: 'destructive',
};

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'Dinheiro',
  pix: 'Pix',
  card: 'Cartão',
};

function formatDate(isoString: string | null | undefined): string {
  if (!isoString) return '—';
  try {
    const d = new Date(isoString);
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(d);
  } catch {
    return '—';
  }
}

export default function PaymentsPage() {
  const { tenantId, storeId, can, loading: shellLoading } = useMerchantAdmin();
  const canViewPayments = can(Permissions.CASH_VIEW);
  const canManagePayments = can(Permissions.CASH_MANAGE);

  const [data, setData] = React.useState<PaymentsListResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState('');
  const [actionNotice, setActionNotice] = React.useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Filtros
  const [statusFilter, setStatusFilter] = React.useState<PaymentStatus | 'all'>('all');
  const [methodFilter, setMethodFilter] = React.useState<PaymentMethod | 'all'>('all');
  const [periodFilter, setPeriodFilter] = React.useState<'all' | 'today' | '7d' | '30d'>('today');
  const [search, setSearch] = React.useState('');
  const [searchInput, setSearchInput] = React.useState('');
  const [page, setPage] = React.useState(1);
  const limit = 20;

  // Modais e ações
  const [selectedPayment, setSelectedPayment] = React.useState<PaymentListItem | null>(null);
  const [confirmingPayment, setConfirmingPayment] = React.useState<PaymentListItem | null>(null);
  const [confirmProofRef, setConfirmProofRef] = React.useState('');
  const [confirmBusy, setConfirmBusy] = React.useState(false);

  const [refundingPayment, setRefundingPayment] = React.useState<PaymentListItem | null>(null);
  const [refundReason, setRefundReason] = React.useState('');
  const [refundBusy, setRefundBusy] = React.useState(false);

  // Idempotência por intenção
  const confirmIntentRef = React.useRef<{ key: string; signature: string } | null>(null);
  const refundIntentRef = React.useRef<{ key: string; signature: string } | null>(null);

  const getOrRenewKey = (
    ref: React.MutableRefObject<{ key: string; signature: string } | null>,
    signature: string
  ): string => {
    if (ref.current && ref.current.signature === signature) {
      return ref.current.key;
    }
    const key = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2) + Date.now().toString(36);
    ref.current = { key, signature };
    return key;
  };

  const loadPayments = React.useCallback(
    async (isBackground = false) => {
      if (!storeId || !tenantId) return;
      if (isBackground) setRefreshing(true);
      else setLoading(true);
      setError('');

      try {
        const query = new URLSearchParams();
        query.set('period', periodFilter);
        if (statusFilter !== 'all') query.set('status', statusFilter);
        if (methodFilter !== 'all') query.set('method', methodFilter);
        if (search.trim()) query.set('search', search.trim());
        query.set('limit', String(limit));
        query.set('offset', String((page - 1) * limit));

        const res = await apiClient<PaymentsListResponse>(`/payments?${query.toString()}`);
        setData(res);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Falha ao carregar pagamentos.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [storeId, tenantId, periodFilter, statusFilter, methodFilter, search, page]
  );

  React.useEffect(() => {
    void loadPayments();
  }, [loadPayments]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSearch(searchInput);
    setPage(1);
  };

  const handleClearSearch = () => {
    setSearchInput('');
    setSearch('');
    setPage(1);
  };

  const handleConfirmSubmit = async () => {
    if (!confirmingPayment) return;
    const signature = `${confirmingPayment.orderId}:${confirmProofRef.trim()}`;
    const idempotencyKey = getOrRenewKey(confirmIntentRef, signature);

    setConfirmBusy(true);
    setActionNotice(null);
    try {
      await apiClient(`/payments/${confirmingPayment.orderId}/confirm`, {
        method: 'POST',
        body: JSON.stringify({
          proofReference: confirmProofRef.trim() || undefined,
          idempotencyKey,
        }),
      });
      setActionNotice({
        type: 'success',
        message: `Pagamento do pedido #${confirmingPayment.orderNumber} confirmado com sucesso.`,
      });
      confirmIntentRef.current = null;
      setConfirmingPayment(null);
      setConfirmProofRef('');
      await loadPayments(true);
    } catch (err) {
      setActionNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Falha ao confirmar recebimento.',
      });
    } finally {
      setConfirmBusy(false);
    }
  };

  const handleRefundSubmit = async () => {
    if (!refundingPayment) return;
    if (refundReason.trim().length < 3) {
      setActionNotice({
        type: 'error',
        message: 'O motivo do estorno é obrigatório (mínimo de 3 caracteres).',
      });
      return;
    }
    const signature = `${refundingPayment.orderId}:${refundReason.trim()}`;
    const idempotencyKey = getOrRenewKey(refundIntentRef, signature);

    setRefundBusy(true);
    setActionNotice(null);
    try {
      await apiClient(`/payments/${refundingPayment.orderId}/refund`, {
        method: 'POST',
        body: JSON.stringify({
          reason: refundReason.trim(),
          idempotencyKey,
        }),
      });
      setActionNotice({
        type: 'success',
        message: `Pagamento do pedido #${refundingPayment.orderNumber} estornado com sucesso.`,
      });
      refundIntentRef.current = null;
      setRefundingPayment(null);
      setRefundReason('');
      await loadPayments(true);
    } catch (err) {
      setActionNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Falha ao estornar pagamento.',
      });
    } finally {
      setRefundBusy(false);
    }
  };

  if (shellLoading) {
    return <LoadingState message="Carregando contexto..." />;
  }

  if (!canViewPayments) {
    return (
      <ErrorState
        title="Acesso não autorizado"
        message="Você não tem permissão para visualizar o controle financeiro e pagamentos da loja."
      />
    );
  }

  const overview = data?.metrics;
  const totalPages = data ? Math.max(1, Math.ceil(data.total / limit)) : 1;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Central de Pagamentos"
        description="Acompanhamento em tempo real de recebimentos, conciliação e estornos operacionais da loja."
        action={
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadPayments(true)}
            disabled={refreshing}
            className="gap-2"
          >
            <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
            Atualizar
          </Button>
        }
      />

      {actionNotice && (
        <div
          role="alert"
          className={`flex items-center justify-between rounded-lg p-4 text-sm font-medium ${
            actionNotice.type === 'success'
              ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20'
              : 'bg-destructive/10 text-destructive border border-destructive/20'
          }`}
        >
          <div className="flex items-center gap-2">
            {actionNotice.type === 'success' ? (
              <CheckCircle2 className="h-5 w-5 shrink-0" />
            ) : (
              <AlertTriangle className="h-5 w-5 shrink-0" />
            )}
            <span>{actionNotice.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            className="p-1 opacity-70 hover:opacity-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
              Total Confirmado
            </CardTitle>
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-4 w-4" />
            </span>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tracking-tight text-foreground">
              {formatCurrencyCentsBRL(overview?.paidTotalCents ?? 0)}
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              {overview?.paidCount ?? 0} {overview?.paidCount === 1 ? 'recebimento confirmado' : 'recebimentos confirmados'}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
              Total Pendente
            </CardTitle>
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-amber-500/10 text-amber-600 dark:text-amber-400">
              <Clock className="h-4 w-4" />
            </span>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tracking-tight text-foreground">
              {formatCurrencyCentsBRL(overview?.pendingTotalCents ?? 0)}
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              {overview?.pendingCount ?? 0} {overview?.pendingCount === 1 ? 'pedido aguardando' : 'pedidos aguardando'}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
              Estornos
            </CardTitle>
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-purple-500/10 text-purple-600 dark:text-purple-400">
              <ArrowDownLeft className="h-4 w-4" />
            </span>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tracking-tight text-foreground">
              {formatCurrencyCentsBRL(overview?.refundedTotalCents ?? 0)}
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              {overview?.refundedCount ?? 0} {overview?.refundedCount === 1 ? 'estorno registrado' : 'estornos registrados'}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wider">
              Métodos de Pagamento
            </CardTitle>
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400">
              <Wallet className="h-4 w-4" />
            </span>
          </CardHeader>
          <CardContent>
            <div className="space-y-1 text-xs">
              <div className="flex justify-between text-muted-foreground">
                <span className="flex items-center gap-1.5"><Banknote className="h-3.5 w-3.5" /> Dinheiro:</span>
                <span className="font-semibold text-foreground">{formatCurrencyCentsBRL(overview?.cashPaidCents ?? 0)}</span>
              </div>
              <div className="flex justify-between text-muted-foreground">
                <span className="flex items-center gap-1.5"><QrCode className="h-3.5 w-3.5" /> Pix:</span>
                <span className="font-semibold text-foreground">{formatCurrencyCentsBRL(overview?.pixPaidCents ?? 0)}</span>
              </div>
              <div className="flex justify-between text-muted-foreground">
                <span className="flex items-center gap-1.5"><CreditCard className="h-3.5 w-3.5" /> Cartão:</span>
                <span className="font-semibold text-foreground">{formatCurrencyCentsBRL(overview?.cardPaidCents ?? 0)}</span>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Filtros e Busca */}
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 sm:flex-row sm:items-center sm:justify-between">
        <form onSubmit={handleSearchSubmit} className="flex flex-1 items-center gap-2 max-w-md">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="text"
              placeholder="Buscar por pedido (#123) ou cliente..."
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              className="pl-9 pr-8 text-sm"
            />
            {searchInput && (
              <button
                type="button"
                onClick={handleClearSearch}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <Button type="submit" size="sm" variant="secondary">
            Filtrar
          </Button>
        </form>

        <div className="flex flex-wrap items-center gap-2">
          {/* Status */}
          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as PaymentStatus | 'all');
              setPage(1);
            }}
            aria-label="Filtro de status do pagamento"
            className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
          >
            <option value="all">Todos os status</option>
            <option value="pending">Pendente</option>
            <option value="paid">Confirmado</option>
            <option value="refunded">Estornado</option>
            <option value="canceled">Cancelado</option>
          </select>

          {/* Método */}
          <select
            value={methodFilter}
            onChange={(e) => {
              setMethodFilter(e.target.value as PaymentMethod | 'all');
              setPage(1);
            }}
            aria-label="Filtro de método de pagamento"
            className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
          >
            <option value="all">Todos os métodos</option>
            <option value="cash">Dinheiro</option>
            <option value="pix">Pix</option>
            <option value="card">Cartão</option>
          </select>

          {/* Período */}
          <select
            value={periodFilter}
            onChange={(e) => {
              setPeriodFilter(e.target.value as 'all' | 'today' | '7d' | '30d');
              setPage(1);
            }}
            aria-label="Filtro de período"
            className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
          >
            <option value="all">Todo o período</option>
            <option value="today">Hoje</option>
            <option value="7d">Últimos 7 dias</option>
            <option value="30d">Últimos 30 dias</option>
          </select>
        </div>
      </div>

      {/* Tabela de Pagamentos */}
      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="py-16">
              <LoadingState message="Carregando pagamentos..." />
            </div>
          ) : error ? (
            <div className="p-6">
              <ErrorState title="Erro ao carregar pagamentos" message={error} />
            </div>
          ) : !data?.data.length ? (
            <div className="py-16">
              <EmptyState
                title="Nenhum pagamento encontrado"
                description={
                  search || statusFilter !== 'all' || methodFilter !== 'all'
                    ? 'Tente ajustar os filtros ou termo de busca.'
                    : 'Nenhum pedido ou pagamento registrado para o período selecionado.'
                }
              />
            </div>
          ) : (
            <>
              <div className="divide-y divide-border md:hidden">
                {data.data.map((item) => (
                  <div key={item.id} className="space-y-3 p-4 text-sm">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-bold text-foreground">
                          #{item.orderNumber} · {item.customerName}
                        </p>
                        <p className="text-xs text-muted-foreground">{item.customerPhone}</p>
                      </div>
                      <Badge variant={PAYMENT_STATUS_BADGE_VARIANT[item.status] ?? 'outline'}>
                        {PAYMENT_STATUS_LABELS[item.status] ?? item.status}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5 font-medium">
                        {item.method === 'cash' && <Banknote className="h-4 w-4 text-emerald-600" />}
                        {item.method === 'pix' && <QrCode className="h-4 w-4 text-cyan-600" />}
                        {item.method === 'card' && <CreditCard className="h-4 w-4 text-indigo-600" />}
                        {PAYMENT_METHOD_LABELS[item.method] ?? item.method}
                      </span>
                      <span className="text-base font-bold text-foreground">
                        {formatCurrencyCentsBRL(item.amountCents)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <span className="text-xs text-muted-foreground">{formatDate(item.createdAt)}</span>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setSelectedPayment(item)}
                        >
                          <Info className="mr-1 h-3.5 w-3.5" />
                          Detalhes
                        </Button>
                        {canManagePayments && item.status === 'pending' && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="text-emerald-600 border-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950"
                            onClick={() => {
                              setConfirmingPayment(item);
                              setConfirmProofRef('');
                            }}
                          >
                            Confirmar
                          </Button>
                        )}
                        {canManagePayments && item.status === 'paid' && (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-destructive hover:bg-destructive/10"
                            onClick={() => {
                              setRefundingPayment(item);
                              setRefundReason('');
                            }}
                          >
                            Estornar
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full text-left text-sm">
                <thead className="border-b border-border bg-muted/40 text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  <tr>
                    <th className="px-4 py-3">Pedido</th>
                    <th className="px-4 py-3">Cliente</th>
                    <th className="px-4 py-3">Método</th>
                    <th className="px-4 py-3">Valor</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Horário</th>
                    <th className="px-4 py-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.data.map((item) => (
                    <tr key={item.id} className="hover:bg-muted/30 transition-colors">
                      <td className="px-4 py-3 font-semibold text-foreground">
                        #{item.orderNumber}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium text-foreground">{item.customerName}</div>
                        <div className="text-xs text-muted-foreground">{item.customerPhone}</div>
                      </td>
                      <td className="px-4 py-3">
                        <span className="inline-flex items-center gap-1.5 font-medium text-xs text-muted-foreground">
                          {item.method === 'cash' && <Banknote className="h-4 w-4 text-emerald-600" />}
                          {item.method === 'pix' && <QrCode className="h-4 w-4 text-cyan-600" />}
                          {item.method === 'card' && <CreditCard className="h-4 w-4 text-indigo-600" />}
                          {PAYMENT_METHOD_LABELS[item.method] ?? item.method}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-semibold text-foreground">
                        {formatCurrencyCentsBRL(item.amountCents)}
                      </td>
                      <td className="px-4 py-3">
                        <Badge variant={PAYMENT_STATUS_BADGE_VARIANT[item.status] ?? 'outline'}>
                          {PAYMENT_STATUS_LABELS[item.status] ?? item.status}
                        </Badge>
                      </td>
                      <td className="px-4 py-3 text-xs text-muted-foreground whitespace-nowrap">
                        {formatDate(item.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setSelectedPayment(item)}
                            title="Ver detalhes"
                          >
                            <Info className="h-4 w-4" />
                          </Button>

                          {canManagePayments && item.status === 'pending' && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="text-emerald-600 border-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950"
                              onClick={() => {
                                setConfirmingPayment(item);
                                setConfirmProofRef('');
                              }}
                            >
                              Confirmar
                            </Button>
                          )}

                          {canManagePayments && item.status === 'paid' && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-destructive hover:bg-destructive/10"
                              onClick={() => {
                                setRefundingPayment(item);
                                setRefundReason('');
                              }}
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
            </>
          )}

          {/* Paginação */}
          {data && totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-border px-4 py-3 text-xs text-muted-foreground">
              <div>
                Mostrando {(page - 1) * limit + 1} a {Math.min(page * limit, data.total)} de {data.total} pagamentos
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.max(p - 1, 1))}
                  disabled={page <= 1}
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <span>Página {page} de {totalPages}</span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.min(p + 1, totalPages))}
                  disabled={page >= totalPages}
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Modal de Detalhes do Pagamento */}
      {selectedPayment && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
        >
          <div className="max-h-[92dvh] w-full max-w-lg space-y-4 overflow-y-auto rounded-t-2xl border border-border bg-card p-5 shadow-2xl sm:rounded-2xl sm:p-6">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <h3 className="text-lg font-bold text-foreground">
                Detalhes do Pagamento — Pedido #{selectedPayment.orderNumber}
              </h3>
              <button
                type="button"
                onClick={() => setSelectedPayment(null)}
                className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-sm">
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Cliente</p>
                <p className="font-semibold text-foreground">{selectedPayment.customerName}</p>
                <p className="text-xs text-muted-foreground">{selectedPayment.customerPhone}</p>
              </div>

              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Status do Pagamento</p>
                <Badge variant={PAYMENT_STATUS_BADGE_VARIANT[selectedPayment.status] ?? 'outline'}>
                  {PAYMENT_STATUS_LABELS[selectedPayment.status] ?? selectedPayment.status}
                </Badge>
              </div>

              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Valor Total</p>
                <p className="text-lg font-bold text-foreground">{formatCurrencyCentsBRL(selectedPayment.amountCents)}</p>
              </div>

              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">Método Escolhido</p>
                <p className="font-semibold text-foreground">
                  {PAYMENT_METHOD_LABELS[selectedPayment.method] ?? selectedPayment.method}
                </p>
              </div>

              {selectedPayment.proofReference && (
                <div className="col-span-2">
                  <p className="text-xs text-muted-foreground">Comprovante / NSU / Ref. Externa</p>
                  <p className="font-mono text-xs font-semibold text-foreground bg-muted p-2 rounded">
                    {selectedPayment.proofReference}
                  </p>
                </div>
              )}

              <div className="col-span-2 text-xs text-muted-foreground">
                <p>Criado em: {formatDate(selectedPayment.createdAt)}</p>
                <p>Atualizado em: {formatDate(selectedPayment.updatedAt)}</p>
              </div>
            </div>

            <div className="pt-2 flex justify-end">
              <Button variant="outline" onClick={() => setSelectedPayment(null)}>
                Fechar
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Confirmação de Recebimento */}
      {confirmingPayment && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
        >
          <div className="max-h-[92dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-t-2xl border border-border bg-card p-5 shadow-2xl sm:rounded-2xl sm:p-6">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <h3 className="text-lg font-bold text-foreground">Confirmar Recebimento</h3>
              <button
                type="button"
                onClick={() => {
                  confirmIntentRef.current = null;
                  setConfirmingPayment(null);
                }}
                className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-3 text-sm">
              <div className="rounded-lg bg-muted/40 p-3 space-y-1">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Pedido:</span>
                  <span className="font-bold">#{confirmingPayment.orderNumber}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Cliente:</span>
                  <span>{confirmingPayment.customerName}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Valor a receber:</span>
                  <span className="text-base font-bold text-emerald-600">
                    {formatCurrencyCentsBRL(confirmingPayment.amountCents)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Método:</span>
                  <span className="font-semibold">
                    {PAYMENT_METHOD_LABELS[confirmingPayment.method] ?? confirmingPayment.method}
                  </span>
                </div>
              </div>

              {confirmingPayment.method === 'cash' && (
                <div className="rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-400 flex gap-2">
                  <Info className="h-4 w-4 shrink-0 mt-0.5" />
                  <div>
                    Pagamento em dinheiro exige que o caixa da loja esteja <strong>aberto</strong>. O valor de{' '}
                    <strong>{formatCurrencyCentsBRL(confirmingPayment.amountCents)}</strong> será somado ao saldo físico esperado.
                  </div>
                </div>
              )}

              <div>
                <label className="text-xs font-medium text-foreground block mb-1">
                  Comprovante / NSU / Código da Transação (opcional)
                </label>
                <Input
                  type="text"
                  placeholder="Ex: NSU 123456 ou ID do comprovante Pix"
                  value={confirmProofRef}
                  onChange={(e) => setConfirmProofRef(e.target.value)}
                  className="text-sm"
                />
              </div>
            </div>

            <div className="pt-2 flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  confirmIntentRef.current = null;
                  setConfirmingPayment(null);
                }}
                disabled={confirmBusy}
              >
                Cancelar
              </Button>
              <Button
                variant="primary"
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
                onClick={handleConfirmSubmit}
                disabled={confirmBusy}
              >
                {confirmBusy ? 'Confirmando...' : 'Confirmar Recebimento'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Estorno */}
      {refundingPayment && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
        >
          <div className="max-h-[92dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-t-2xl border border-border bg-card p-5 shadow-2xl sm:rounded-2xl sm:p-6">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2 text-destructive">
                <ShieldAlert className="h-5 w-5" />
                <h3 className="text-lg font-bold">Registrar Estorno</h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  refundIntentRef.current = null;
                  setRefundingPayment(null);
                }}
                className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-3 text-sm">
              <div className="rounded-lg bg-destructive/10 p-3 text-xs text-destructive space-y-1">
                <p className="font-semibold">Atenção: Ação Irreversível e Auditada</p>
                <p>
                  Para Pix online, o valor será solicitado ao provedor e só será exibido como estornado após confirmação.
                  Para pagamentos manuais, registre aqui apenas uma devolução efetivamente realizada. Pedido #{refundingPayment.orderNumber}.
                </p>
              </div>

              <div className="flex justify-between text-sm py-1">
                <span className="text-muted-foreground">Valor a estornar:</span>
                <span className="font-bold text-destructive">
                  {formatCurrencyCentsBRL(refundingPayment.amountCents)}
                </span>
              </div>

              <div>
                <label className="text-xs font-medium text-foreground block mb-1">
                  Motivo do estorno (obrigatório, mín. 3 caracteres) *
                </label>
                <textarea
                  rows={3}
                  required
                  placeholder="Informe detalhadamente o motivo do estorno..."
                  value={refundReason}
                  onChange={(e) => setRefundReason(e.target.value)}
                  className="w-full rounded-md border border-border bg-background p-2 text-sm focus:outline-none focus:ring-2 focus:ring-destructive"
                />
              </div>
            </div>

            <div className="pt-2 flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => {
                  refundIntentRef.current = null;
                  setRefundingPayment(null);
                }}
                disabled={refundBusy}
              >
                Cancelar
              </Button>
              <Button
                variant="destructive"
                onClick={handleRefundSubmit}
                disabled={refundBusy || refundReason.trim().length < 3}
              >
                {refundBusy ? 'Estornando...' : 'Confirmar Estorno'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

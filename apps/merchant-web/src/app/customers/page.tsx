'use client';

import * as React from 'react';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  History,
  Phone,
  RefreshCw,
  Search,
  ShoppingBag,
  TrendingUp,
  UserCheck,
  Users,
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
  CustomerDetail,
  CustomerFrequencyFilter,
  CustomerLoyaltyWallet,
  CustomerPeriodFilter,
  CustomersListResponse,
} from '@saas/contracts';
import { formatCurrencyBRL, formatCurrencyCentsBRL, formatPhoneBR } from '@saas/utils';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';

const ORDER_STATUS_LABELS: Record<string, string> = {
  pending: 'Pendente',
  accepted: 'Confirmado',
  preparing: 'Em preparo',
  ready: 'Pronto',
  dispatched: 'Em entrega',
  delivered: 'Entregue',
  canceled: 'Cancelado',
};

const ORDER_STATUS_BADGE_VARIANT: Record<
  string,
  'default' | 'secondary' | 'outline' | 'destructive' | 'success'
> = {
  pending: 'default',
  accepted: 'secondary',
  preparing: 'secondary',
  ready: 'default',
  dispatched: 'default',
  delivered: 'success',
  canceled: 'destructive',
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

function formatDateOnly(isoString: string | null | undefined): string {
  if (!isoString) return '—';
  try {
    const d = new Date(isoString);
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).format(d);
  } catch {
    return '—';
  }
}

export default function CustomersPage() {
  const { tenantId, storeId, crmLoyaltyEnabled, can, loading: shellLoading } = useMerchantAdmin();
  const canViewCustomers = can(Permissions.CUSTOMERS_VIEW);
  const canViewLoyalty = crmLoyaltyEnabled && can(Permissions.LOYALTY_VIEW);

  const [data, setData] = React.useState<CustomersListResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState('');

  // Filtros e busca
  const [search, setSearch] = React.useState('');
  const [debouncedSearch, setDebouncedSearch] = React.useState('');
  const [period, setPeriod] = React.useState<CustomerPeriodFilter>('all');
  const [frequency, setFrequency] = React.useState<CustomerFrequencyFilter>('all');
  const [page, setPage] = React.useState(1);
  const limit = 20;

  // Modal / Drawer de Detalhes
  const [selectedCustomerId, setSelectedCustomerId] = React.useState<string | null>(null);
  const [customerDetail, setCustomerDetail] = React.useState<CustomerDetail | null>(null);
  const [customerWallet, setCustomerWallet] = React.useState<CustomerLoyaltyWallet | null>(null);
  const [detailLoading, setDetailLoading] = React.useState(false);
  const [detailError, setDetailError] = React.useState('');

  // Debounce da busca
  React.useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(handler);
  }, [search]);

  // Carregar lista de clientes
  const loadCustomers = React.useCallback(async (isRefresh = false) => {
    if (!tenantId || !storeId || !canViewCustomers) return;

    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError('');

    try {
      const offset = (page - 1) * limit;
      const params = new URLSearchParams({
        limit: String(limit),
        offset: String(offset),
        period,
        frequency,
      });
      if (debouncedSearch) {
        params.set('search', debouncedSearch);
      }

      const res = await apiClient<CustomersListResponse>(`/customers?${params.toString()}`, {
        tenantId,
        storeId,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao carregar a lista de clientes');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [tenantId, storeId, canViewCustomers, page, limit, period, frequency, debouncedSearch]);

  React.useEffect(() => {
    void loadCustomers();
  }, [loadCustomers]);

  // Carregar detalhes do cliente selecionado
  const loadCustomerDetail = React.useCallback(async (customerId: string) => {
    if (!tenantId || !storeId) return;

    setDetailLoading(true);
    setDetailError('');
    setCustomerWallet(null);
    try {
      const [res, wallet] = await Promise.all([
        apiClient<CustomerDetail>(`/customers/${customerId}`, {
          tenantId,
          storeId,
        }),
        canViewLoyalty
          ? apiClient<CustomerLoyaltyWallet>(`/marketing/customers/${customerId}/wallet`, {
              tenantId,
              storeId,
            }).catch(() => null)
          : Promise.resolve(null),
      ]);
      setCustomerDetail(res);
      setCustomerWallet(wallet);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : 'Falha ao carregar detalhes do cliente');
    } finally {
      setDetailLoading(false);
    }
  }, [tenantId, storeId, canViewLoyalty]);

  const handleOpenDetail = (customerId: string) => {
    setSelectedCustomerId(customerId);
    void loadCustomerDetail(customerId);
  };

  const handleCloseDetail = () => {
    setSelectedCustomerId(null);
    setCustomerDetail(null);
    setCustomerWallet(null);
    setDetailError('');
  };

  if (shellLoading) {
    return <LoadingState message="Carregando ambiente administrativo..." />;
  }

  if (!canViewCustomers) {
    return (
      <ErrorState
        title="Acesso restrito"
        message="Seu perfil de acesso não possui permissão para visualizar a central de clientes."
      />
    );
  }

  const metrics = data?.metrics ?? {
    totalCustomers: 0,
    newCustomers: 0,
    recurrentCustomers: 0,
    totalOrders: 0,
    totalSpentCents: 0,
    avgTicketCents: 0,
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / limit)) : 1;
  const startItem = data && data.total > 0 ? (page - 1) * limit + 1 : 0;
  const endItem = data ? Math.min(page * limit, data.total) : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <PageHeader
          title="Gestão de Clientes"
          description="Histórico de compras, fidelidade e ticket médio específico por loja."
        />
        <Button
          variant="outline"
          size="sm"
          onClick={() => void loadCustomers(true)}
          disabled={loading || refreshing}
          className="gap-2"
        >
          <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
          Atualizar
        </Button>
      </div>

      {/* Cards de Resumo */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="shadow-sm">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Total de Clientes
            </CardTitle>
            <Users className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">{metrics.totalCustomers}</div>
            <p className="text-xs text-muted-foreground mt-1">
              Clientes com compras registradas na loja
            </p>
          </CardContent>
        </Card>

        <Card className="shadow-sm">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Fidelidade
            </CardTitle>
            <UserCheck className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-bold">{metrics.recurrentCustomers}</span>
              <span className="text-xs text-muted-foreground">recorrentes (2+ pedidos)</span>
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              {metrics.newCustomers} novos clientes cadastrados
            </p>
          </CardContent>
        </Card>

        <Card className="shadow-sm">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Ticket Médio
            </CardTitle>
            <TrendingUp className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">
              {formatCurrencyBRL(metrics.avgTicketCents / 100)}
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              Baseado em {metrics.totalOrders} pedidos válidos
            </p>
          </CardContent>
        </Card>

        <Card className="shadow-sm">
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Volume em Pedidos
            </CardTitle>
            <ShoppingBag className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold">
              {formatCurrencyBRL(metrics.totalSpentCents / 100)}
            </div>
            <p className="text-[11px] text-muted-foreground mt-1 font-medium text-amber-600 dark:text-amber-400">
              * Total dos pedidos gerados. Não representa pagamentos recebidos.
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Barra de Filtros e Busca */}
      <Card className="shadow-sm">
        <CardContent className="pt-6">
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div className="relative flex-1 max-w-md">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="text"
                placeholder="Buscar por nome ou telefone..."
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="pl-9 pr-8"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground font-medium">Período:</span>
                <select
                  aria-label="Filtro de período"
                  value={period}
                  onChange={e => {
                    setPeriod(e.target.value as CustomerPeriodFilter);
                    setPage(1);
                  }}
                  className="rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs text-foreground shadow-sm"
                >
                  <option value="all">Todo o período</option>
                  <option value="7d">Últimos 7 dias</option>
                  <option value="30d">Últimos 30 dias</option>
                  <option value="90d">Últimos 90 dias</option>
                  <option value="180d">Últimos 180 dias</option>
                </select>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground font-medium">Frequência:</span>
                <select
                  aria-label="Filtro de frequência"
                  value={frequency}
                  onChange={e => {
                    setFrequency(e.target.value as CustomerFrequencyFilter);
                    setPage(1);
                  }}
                  className="rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs text-foreground shadow-sm"
                >
                  <option value="all">Todas as frequências</option>
                  <option value="recurrent">Recorrentes (2+ pedidos)</option>
                  <option value="new">Novos clientes (1 pedido)</option>
                  <option value="inactive">Inativos (&gt; 30 dias)</option>
                </select>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Tabela de Clientes */}
      {error ? (
        <ErrorState
          title="Erro ao carregar clientes"
          message={error}
          onRetry={() => void loadCustomers()}
        />
      ) : loading && !data ? (
        <LoadingState message="Buscando clientes..." />
      ) : data && data.data.length === 0 ? (
        <EmptyState
          icon={Users}
          title="Nenhum cliente encontrado"
          description={
            debouncedSearch || period !== 'all' || frequency !== 'all'
              ? 'Tente ajustar os filtros ou o termo de busca pesquisado.'
              : 'Quando os clientes fizerem pedidos no cardápio desta loja, eles aparecerão aqui com o histórico completo de compras.'
          }
        />
      ) : (
        <Card className="shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-muted/50 text-xs font-medium text-muted-foreground uppercase tracking-wider">
                <tr>
                  <th className="px-4 py-3 sm:px-6">Cliente</th>
                  <th className="px-4 py-3">Telefone</th>
                  <th className="px-4 py-3 text-center">Pedidos</th>
                  <th className="px-4 py-3 text-right">Volume em Pedidos</th>
                  <th className="px-4 py-3 text-right">Ticket Médio</th>
                  <th className="px-4 py-3 text-center">Última Compra</th>
                  <th className="px-4 py-3 text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data?.data.map(customer => {
                  const isRecurrent = customer.validOrders >= 2;
                  const isNew = customer.validOrders === 1;

                  return (
                    <tr
                      key={customer.id}
                      className="hover:bg-muted/30 transition-colors"
                    >
                      <td className="px-4 py-3.5 sm:px-6 font-medium">
                        <div className="flex items-center gap-2">
                          <span className="truncate max-w-[180px] sm:max-w-[240px]">
                            {customer.name}
                          </span>
                          {isRecurrent && (
                            <Badge variant="success" className="text-[10px] px-1.5 py-0">
                              Fiel
                            </Badge>
                          )}
                          {isNew && (
                            <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                              Novo
                            </Badge>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 text-muted-foreground whitespace-nowrap">
                        {formatPhoneBR(customer.phone)}
                      </td>
                      <td className="px-4 py-3.5 text-center whitespace-nowrap">
                        <span className="font-semibold">{customer.validOrders}</span>
                        {customer.canceledOrders > 0 && (
                          <span className="text-xs text-destructive ml-1">
                            ({customer.canceledOrders} canc.)
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-right font-medium whitespace-nowrap">
                        {formatCurrencyBRL(customer.totalSpentCents / 100)}
                      </td>
                      <td className="px-4 py-3.5 text-right text-muted-foreground whitespace-nowrap">
                        {formatCurrencyBRL(customer.avgTicketCents / 100)}
                      </td>
                      <td className="px-4 py-3.5 text-center text-xs text-muted-foreground whitespace-nowrap">
                        {formatDateOnly(customer.lastOrderAt)}
                      </td>
                      <td className="px-4 py-3.5 text-right whitespace-nowrap">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => handleOpenDetail(customer.id)}
                          className="h-8 gap-1.5 text-xs text-primary hover:text-primary"
                        >
                          <History className="h-3.5 w-3.5" />
                          Ver histórico
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Paginação */}
          {data && data.total > 0 && (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-t border-border px-4 py-3 sm:px-6 bg-card text-xs text-muted-foreground">
              <div>
                Exibindo <span className="font-medium text-foreground">{startItem}</span> a{' '}
                <span className="font-medium text-foreground">{endItem}</span> de{' '}
                <span className="font-medium text-foreground">{data.total}</span> clientes
              </div>
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page <= 1 || loading}
                  onClick={() => setPage(p => Math.max(1, p - 1))}
                  className="h-8 gap-1"
                >
                  <ChevronLeft className="h-4 w-4" />
                  Anterior
                </Button>
                <span className="px-2">
                  Página {page} de {totalPages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page >= totalPages || loading}
                  onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                  className="h-8 gap-1"
                >
                  Próxima
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}

      {/* Modal / Drawer de Detalhes do Cliente */}
      {selectedCustomerId && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <div
            className="relative flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-border bg-card shadow-2xl animate-in fade-in zoom-in-95 duration-150 sm:rounded-2xl"
            role="dialog"
            aria-modal="true"
          >
            {/* Header do Modal */}
            <div className="flex items-center justify-between border-b border-border px-6 py-4 bg-muted/30">
              <div className="flex items-center gap-3">
                <div className="grid h-10 w-10 place-items-center rounded-full bg-primary/10 text-primary">
                  <Users className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold tracking-tight text-foreground">
                    {customerDetail?.customer.name || 'Histórico do Cliente'}
                  </h2>
                  <p className="text-xs text-muted-foreground flex items-center gap-1.5 mt-0.5">
                    <Phone className="h-3 w-3" />
                    {customerDetail ? formatPhoneBR(customerDetail.customer.phone) : '...'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleCloseDetail}
                className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                aria-label="Fechar histórico"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Conteúdo do Modal */}
            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {detailLoading ? (
                <LoadingState message="Carregando compras do cliente..." />
              ) : detailError ? (
                <ErrorState
                  title="Erro ao carregar detalhes"
                  message={detailError}
                  onRetry={() => loadCustomerDetail(selectedCustomerId)}
                />
              ) : customerDetail ? (
                <>
                  {/* Resumo do Cliente nesta loja */}
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-lg border border-border bg-muted/20 p-3">
                      <p className="text-xs text-muted-foreground">Pedidos Válidos</p>
                      <p className="text-lg font-bold mt-1 text-foreground">
                        {customerDetail.customer.validOrders}
                      </p>
                    </div>
                    <div className="rounded-lg border border-border bg-muted/20 p-3">
                      <p className="text-xs text-muted-foreground">Volume em Pedidos</p>
                      <p className="text-lg font-bold mt-1 text-foreground">
                        {formatCurrencyBRL(customerDetail.customer.totalSpentCents / 100)}
                      </p>
                    </div>
                    <div className="rounded-lg border border-border bg-muted/20 p-3">
                      <p className="text-xs text-muted-foreground">Ticket Médio</p>
                      <p className="text-lg font-bold mt-1 text-foreground">
                        {formatCurrencyBRL(customerDetail.customer.avgTicketCents / 100)}
                      </p>
                    </div>
                    <div className="rounded-lg border border-border bg-muted/20 p-3">
                      <p className="text-xs text-muted-foreground">Primeira Compra</p>
                      <p className="text-xs font-semibold mt-1 text-foreground">
                        {formatDateOnly(customerDetail.customer.firstOrderAt)}
                      </p>
                    </div>
                  </div>

                  {customerWallet ? (
                    <div className="rounded-lg border border-border bg-muted/10 p-4 space-y-3">
                      <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                        <Wallet className="h-4 w-4 text-emerald-600" />
                        Carteira de Fidelidade e Cupons
                      </h3>
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 text-xs">
                        <div className="rounded border border-border bg-card p-2.5">
                          <p className="text-muted-foreground">Cashback disponível</p>
                          <p className="text-sm font-bold text-emerald-700 mt-0.5">
                            {formatCurrencyCentsBRL(customerWallet.cashbackBalanceCents)}
                          </p>
                        </div>
                        <div className="rounded border border-border bg-card p-2.5">
                          <p className="text-muted-foreground">Saldo em pontos</p>
                          <p className="text-sm font-bold text-indigo-700 mt-0.5">
                            {customerWallet.pointsBalance} pts
                          </p>
                        </div>
                        <div className="rounded border border-border bg-card p-2.5">
                          <p className="text-muted-foreground">Cupons utilizados</p>
                          <p className="text-sm font-bold text-foreground mt-0.5">
                            {customerWallet.couponsUsed.length}
                          </p>
                        </div>
                      </div>
                      {customerWallet.couponsUsed.length > 0 ? (
                        <div className="text-xs text-muted-foreground">
                          Últimos cupons:{' '}
                          {customerWallet.couponsUsed
                            .slice(0, 5)
                            .map((u) => `${u.code} (-${formatCurrencyCentsBRL(u.discountCents)})`)
                            .join(', ')}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {/* Lista de Pedidos */}
                  <div className="space-y-3">
                    <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                      <History className="h-4 w-4 text-muted-foreground" />
                      Histórico Cronológico de Pedidos ({customerDetail.orders.length})
                    </h3>

                    {customerDetail.orders.length === 0 ? (
                      <p className="text-xs text-muted-foreground py-4 text-center">
                        Nenhum pedido registrado para este cliente nesta loja.
                      </p>
                    ) : (
                      <div className="space-y-2.5">
                        {customerDetail.orders.map(order => {
                          const statusVariant =
                            ORDER_STATUS_BADGE_VARIANT[order.operationalStatus] || 'default';
                          const statusLabel =
                            ORDER_STATUS_LABELS[order.operationalStatus] || order.operationalStatus;

                          return (
                            <div
                              key={order.id}
                              className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border border-border bg-card p-3.5 hover:bg-muted/20 transition-colors"
                            >
                              <div className="space-y-1">
                                <div className="flex items-center gap-2">
                                  <span className="font-semibold text-xs tracking-tight text-foreground">
                                    #{order.displayId}
                                  </span>
                                  <Badge variant={statusVariant} className="text-[10px] px-2 py-0">
                                    {statusLabel}
                                  </Badge>
                                  <span className="text-[11px] text-muted-foreground">
                                    {order.fulfillmentType === 'delivery'
                                      ? `Entrega${order.deliveryZoneName ? ` (${order.deliveryZoneName})` : ''}`
                                      : 'Retirada'}
                                  </span>
                                </div>
                                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                                  <Calendar className="h-3 w-3" />
                                  <span>{formatDate(order.createdAt)}</span>
                                  {order.itemsCount > 0 && (
                                    <>
                                      <span>•</span>
                                      <span>
                                        {order.itemsCount}{' '}
                                        {order.itemsCount === 1 ? 'item' : 'itens'}
                                      </span>
                                    </>
                                  )}
                                </div>
                              </div>

                              <div className="flex items-center justify-between sm:justify-end gap-3 border-t sm:border-t-0 pt-2 sm:pt-0">
                                <span className="font-bold text-sm text-foreground">
                                  {formatCurrencyBRL(order.totalCents / 100)}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </>
              ) : null}
            </div>

            {/* Footer do Modal */}
            <div className="flex justify-end border-t border-border px-6 py-3 bg-muted/20">
              <Button variant="outline" size="sm" onClick={handleCloseDetail}>
                Fechar
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}


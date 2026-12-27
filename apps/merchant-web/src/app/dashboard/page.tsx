'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  ArrowRight,
  BarChart3,
  Building2,
  CheckCircle2,
  Clock,
  FileSpreadsheet,
  Info,
  Package,
  PauseCircle,
  Plus,
  Receipt,
  ShoppingBag,
  Store,
  Truck,
  XCircle,
} from 'lucide-react';
import {
  buildPublicMenuUrl,
  CommercialDashboardResponse,
  DashboardPeriod,
  describeStoreOperatingState,
  ORDER_OPERATIONAL_STATUSES,
  OrderOperationalStatus,
} from '@saas/contracts';
import { Button, Card, CardContent, Input, Label, ModalForm } from '@saas/ui';
import { Permissions } from '@saas/permissions';
import { formatCurrencyBRL, slugify } from '@saas/utils';
import { apiClient } from '@/lib/api-client';
import { useMerchantQuery } from '@/components/merchant-query-provider';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';

const PERIOD_OPTIONS: Array<{ value: DashboardPeriod; label: string }> = [
  { value: 'today', label: 'Hoje' },
  { value: '7d', label: '7 dias' },
  { value: '30d', label: '30 dias' },
];

const STATUS_LABELS: Record<OrderOperationalStatus, string> = {
  pending: 'Pendente',
  accepted: 'Aceito',
  preparing: 'Em preparo',
  ready: 'Pronto',
  dispatched: 'Em entrega',
  delivered: 'Entregue',
  canceled: 'Cancelado',
};

const STATUS_BADGE_CLASSES: Record<OrderOperationalStatus, string> = {
  pending: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  accepted: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
  preparing: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300',
  ready: 'bg-teal-500/15 text-teal-700 dark:text-teal-300',
  dispatched: 'bg-purple-500/15 text-purple-700 dark:text-purple-300',
  delivered: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  canceled: 'bg-destructive/15 text-destructive',
};

function formatCents(cents: number): string {
  return formatCurrencyBRL((cents || 0) / 100);
}

export default function DashboardPage() {
  const {
    assisted,
    tenantName,
    tenantSlug,
    tenantId,
    stores,
    storeId,
    loading,
    error,
    catalogEnabled,
    operatingState,
    operatingStatusState,
    can,
    changeStore,
    reload,
  } = useMerchantAdmin();

  const [open, setOpen] = React.useState(false);
  const [showOnboardingBanner, setShowOnboardingBanner] = React.useState(false);
  const [name, setName] = React.useState('');
  const [phone, setPhone] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [formError, setFormError] = React.useState('');
  const busy = React.useRef(false);

  const [period, setPeriod] = React.useState<DashboardPeriod>('7d');
  const canViewOrders =
    catalogEnabled && can(Permissions.ORDERS_VIEW) && (Boolean(assisted) || can(Permissions.STORE_SETTINGS_MANAGE));
  const selected = stores.find((store) => store.id === storeId);
  const storefrontOrigin =
    process.env.NEXT_PUBLIC_STOREFRONT_URL ||
    (process.env.NODE_ENV === 'development' ? 'http://localhost:3002' : '');
  const storefrontUrl =
    storefrontOrigin && tenantSlug && selected?.slug
      ? buildPublicMenuUrl(storefrontOrigin, {
          tenantSlug,
          storeSlug: selected.slug,
          publicSlug: (selected as { public_slug?: string | null }).public_slug ?? null,
        })
      : '';

  const metricsQuery = useMerchantQuery<CommercialDashboardResponse>(`/orders/dashboard?period=${encodeURIComponent(period)}`, !loading && !error && !!tenantId && !!storeId && canViewOrders, 15000);
  const metrics = metricsQuery.data ?? null;
  const metricsLoading = metricsQuery.isLoading;
  const metricsError = metricsQuery.error?.message ?? '';
  const loadMetrics = async (..._args: unknown[]) => { await metricsQuery.refetch(); };

  function close() {
    if (busy.current) return;
    if ((name || phone) && !window.confirm('Descartar as alterações não salvas?')) return;
    setOpen(false);
    setFormError('');
  }

  async function createStore(event: React.FormEvent) {
    event.preventDefault();
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setFormError('');
    try {
      const store = await apiClient<{ id: string; name: string }>('/stores', {
        method: 'POST',
        tenantId,
        body: JSON.stringify({ name: name.trim(), slug: slugify(name), phone: phone.trim() }),
      });
      localStorage.setItem('saas_store_id', store.id);
      localStorage.setItem('saas_store_name', store.name);
      setOpen(false);
      setName('');
      setPhone('');
      await reload();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Não foi possível cadastrar a loja.');
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  const maxDailyCents = React.useMemo(() => {
    if (!metrics) return 0;
    return metrics.dailySeries.reduce(
      (max, item) => (item.eligibleTotalCents > max ? item.eligibleTotalCents : max),
      0,
    );
  }, [metrics]);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('onboarding') === 'done') {
      setShowOnboardingBanner(true);
    }
  }, []);

  return (
    <div className="space-y-8">
      <PageHeader
        eyebrow="Visão geral"
        title={`Olá, ${tenantName || 'bem-vindo'}`}
        description="Acompanhe os indicadores comerciais da loja ativa e encontre rapidamente as tarefas disponíveis."
        action={
          can(Permissions.STORE_CREATE) ? (
            <Button variant="outline" onClick={() => setOpen(true)} className="gap-2">
              <Plus className="h-4 w-4" />
              Nova loja
            </Button>
          ) : undefined
        }
      />

      {loading && <p className="text-sm text-muted-foreground">Carregando seu painel...</p>}

      {showOnboardingBanner && catalogEnabled && !assisted && can(Permissions.CATALOG_CREATE) && can(Permissions.CATALOG_UPDATE) && (
        <Card data-testid="onboarding-import-shortcut" className="border-primary/30 bg-primary/5">
          <CardContent className="flex flex-col gap-4 py-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <FileSpreadsheet className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-foreground">
                  Sua loja está pronta! Cadastre seu cardápio mais rápido
                </p>
                <p className="text-xs text-muted-foreground">
                  Envie uma planilha CSV com suas categorias e produtos, revise tudo antes de confirmar ou cadastre manualmente no catálogo.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Link href="/catalog/import">
                <Button size="sm" className="gap-1.5">
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  Importar cardápio (CSV)
                </Button>
              </Link>
              <Link href="/catalog/products">
                <Button size="sm" variant="outline">
                  Cadastrar manualmente
                </Button>
              </Link>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setShowOnboardingBanner(false)}
              >
                Agora não
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {storeId && can(Permissions.STORE_VIEW) && (() => {
        const described = operatingState ? describeStoreOperatingState(operatingState) : null;
        const activeStoreName = stores.find((item) => item.id === storeId)?.name || 'Loja ativa';
        const statusLabel =
          operatingStatusState === 'error'
            ? 'Disponibilidade indisponível'
            : operatingStatusState === 'loading' && !operatingState
              ? 'Consultando disponibilidade'
              : described?.panelLabel ?? 'Consultando disponibilidade';
        const reasonText =
          operatingStatusState === 'error'
            ? 'Não foi possível consultar o estado operacional da loja no momento.'
            : described?.reasonText ?? 'Verificando horários e bloqueios operacionais da loja.';
        const toneClasses =
          operatingStatusState === 'error' || (operatingStatusState === 'loading' && !operatingState)
            ? 'border-border bg-card text-foreground'
            : operatingState?.status === 'open'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-900 dark:text-emerald-200'
              : operatingState?.status === 'paused'
                ? 'border-amber-500/30 bg-amber-500/10 text-amber-900 dark:text-amber-200'
                : 'border-destructive/30 bg-destructive/10 text-destructive';
        const StatusIcon =
          operatingStatusState === 'error' || (operatingStatusState === 'loading' && !operatingState)
            ? AlertCircle
            : operatingState?.status === 'open'
              ? CheckCircle2
              : operatingState?.status === 'paused'
                ? PauseCircle
                : XCircle;
        return (
          <Card data-testid="dashboard-operating-status" className={`border ${toneClasses}`}>
            <CardContent className="flex flex-col gap-4 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-start gap-3">
                <StatusIcon className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium uppercase tracking-wide opacity-80">
                      Estado operacional · {activeStoreName}
                    </span>
                    <span className="rounded-full border border-current/25 px-2.5 py-0.5 text-xs font-semibold">
                      {statusLabel}
                    </span>
                  </div>
                  <p className="text-sm">{reasonText}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">

                {can(Permissions.STORE_SETTINGS_MANAGE) && (
                  <Link href="/settings/hours">
                    <Button type="button" size="sm" className="gap-1.5">
                      <Clock className="h-3.5 w-3.5" />
                      Gerenciar horários
                    </Button>
                  </Link>
                )}
              </div>
            </CardContent>
          </Card>
        );
      })()}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive"
        >
          {error}{' '}
          <button className="underline" onClick={() => void reload()}>
            Tentar novamente
          </button>
        </div>
      )}

      {!loading && !error && (
        <>
          {canViewOrders && storeId ? (
            <section aria-label="Dashboard comercial" className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold">
                    Desempenho comercial — {selected?.name || 'Loja selecionada'}
                  </h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Indicadores calculados no servidor sobre os pedidos desta unidade
                    {metrics ? ` · Fuso horário: ${metrics.timezone}` : ''}.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div
                    role="group"
                    aria-label="Período do dashboard"
                    className="inline-flex rounded-lg border border-border bg-card p-1"
                  >
                    {PERIOD_OPTIONS.map((option) => {
                      const active = period === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          onClick={() => setPeriod(option.value)}
                          aria-pressed={active}
                          className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                            active
                              ? 'bg-primary text-primary-foreground'
                              : 'text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>


                </div>
              </div>

              {metricsLoading && !metrics && (
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4" aria-busy="true">
                  {[0, 1, 2, 3].map((idx) => (
                    <Card key={idx}>
                      <CardContent className="space-y-3 p-5">
                        <div className="h-3 w-24 animate-pulse rounded bg-muted" />
                        <div className="h-7 w-32 animate-pulse rounded bg-muted" />
                        <div className="h-3 w-40 animate-pulse rounded bg-muted" />
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}

              {metricsError && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive"
                >
                  <div className="flex items-center gap-2">
                    <AlertCircle className="h-4 w-4 shrink-0" />
                    <span>{metricsError}</span>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void loadMetrics(tenantId, storeId, period)}
                  >
                    Tentar novamente
                  </Button>
                </div>
              )}

              {metrics && (
                <>
                  <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                    <Card>
                      <CardContent className="p-5">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium text-muted-foreground">
                            Pedidos no período
                          </span>
                          <ShoppingBag className="h-4 w-4 text-muted-foreground" />
                        </div>
                        <p
                          data-testid="kpi-total-orders"
                          className="mt-2 text-2xl font-bold tracking-tight"
                        >
                          {metrics.summary.totalOrders}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {metrics.summary.activeOrders} em andamento · {metrics.summary.completedOrders}{' '}
                          entregues · {metrics.summary.canceledOrders} cancelados
                        </p>
                      </CardContent>
                    </Card>

                    <Card>
                      <CardContent className="p-5">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium text-muted-foreground">
                            Valor de pedidos elegíveis
                          </span>
                          <Receipt className="h-4 w-4 text-muted-foreground" />
                        </div>
                        <p
                          data-testid="kpi-eligible-total"
                          className="mt-2 text-2xl font-bold tracking-tight"
                        >
                          {formatCents(metrics.summary.eligibleTotalCents)}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {metrics.summary.eligibleOrders}{' '}
                          {metrics.summary.eligibleOrders === 1
                            ? 'pedido não cancelado'
                            : 'pedidos não cancelados'}{' '}
                          (não representa receita paga)
                        </p>
                      </CardContent>
                    </Card>

                    <Card>
                      <CardContent className="p-5">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium text-muted-foreground">
                            Ticket médio elegível
                          </span>
                          <BarChart3 className="h-4 w-4 text-muted-foreground" />
                        </div>
                        <p
                          data-testid="kpi-average-ticket"
                          className="mt-2 text-2xl font-bold tracking-tight"
                        >
                          {formatCents(metrics.summary.averageTicketCents)}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Média sobre pedidos não cancelados no período
                        </p>
                      </CardContent>
                    </Card>

                    <Card>
                      <CardContent className="p-5">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium text-muted-foreground">
                            Entrega vs Retirada
                          </span>
                          <Truck className="h-4 w-4 text-muted-foreground" />
                        </div>
                        <p
                          data-testid="kpi-fulfillment"
                          className="mt-2 text-2xl font-bold tracking-tight"
                        >
                          {metrics.fulfillment.deliveryOrders} / {metrics.fulfillment.pickupOrders}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {metrics.fulfillment.deliveryOrders} entrega · {metrics.fulfillment.pickupOrders}{' '}
                          retirada · Cancelados: {formatCents(metrics.summary.canceledTotalCents)}
                        </p>
                      </CardContent>
                    </Card>
                  </div>

                  <Card>
                    <CardContent className="space-y-4 p-5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-semibold">
                            Situação financeira dos pedidos
                          </h3>
                          <p className="text-xs text-muted-foreground">
                            Separação explícita entre pedidos criados e pagamentos confirmados.
                          </p>
                        </div>
                        <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
                          <Clock className="h-3 w-3" />
                          Atualizado agora
                        </span>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-3">
                        <div className="rounded-lg border border-border bg-muted/30 p-3.5">
                          <p className="text-xs text-muted-foreground">Pagamentos pendentes</p>
                          <p
                            data-testid="financial-pending"
                            className="mt-1 text-lg font-semibold"
                          >
                            {formatCents(metrics.financial.pendingPaymentTotalCents)}
                          </p>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {metrics.financial.pendingPaymentOrdersCount}{' '}
                            {metrics.financial.pendingPaymentOrdersCount === 1 ? 'pedido' : 'pedidos'}{' '}
                            aguardando confirmação
                          </p>
                        </div>

                        <div className="rounded-lg border border-border bg-muted/30 p-3.5">
                          <p className="text-xs text-muted-foreground">Pagamentos confirmados</p>
                          <p data-testid="financial-paid" className="mt-1 text-lg font-semibold">
                            {formatCents(metrics.financial.paidTotalCents)}
                          </p>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {metrics.financial.paidOrdersCount}{' '}
                            {metrics.financial.paidOrdersCount === 1 ? 'pedido' : 'pedidos'} com
                            pagamento pago
                          </p>
                        </div>

                        <div className="rounded-lg border border-border bg-muted/30 p-3.5">
                          <p className="text-xs text-muted-foreground">Cancelados e estornados</p>
                          <p
                            data-testid="financial-canceled"
                            className="mt-1 text-lg font-semibold"
                          >
                            {formatCents(
                              metrics.financial.canceledPaymentTotalCents +
                                metrics.financial.refundedTotalCents,
                            )}
                          </p>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            Excluídos do valor de pedidos elegíveis
                          </p>
                        </div>
                      </div>

                      {!metrics.financial.hasOnlinePaymentConfirmation && (
                        <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200">
                          <Info className="mt-0.5 h-4 w-4 shrink-0" />
                          <span>
                            Os pedidos do checkout atual permanecem com pagamento pendente até
                            integração com gateway de pagamento ou confirmação financeira. O valor
                            elegível acima não representa receita recebida em caixa.
                          </span>
                        </div>
                      )}
                    </CardContent>
                  </Card>

                  {metrics.summary.totalOrders === 0 && (
                    <Card>
                      <CardContent className="p-6 text-center">
                        <p className="text-sm font-medium">
                          Nenhum pedido registrado neste período para esta loja.
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Assim que novos pedidos chegarem pelo cardápio digital, os gráficos e
                          totais serão atualizados automaticamente.
                        </p>
                      </CardContent>
                    </Card>
                  )}

                  <div className="grid gap-5 lg:grid-cols-[1.6fr_1fr]">
                    <Card className="min-w-0">
                      <CardContent className="p-5">
                        <div className="mb-4 flex items-center justify-between gap-2">
                          <div>
                            <h3 className="text-sm font-semibold">Evolução diária</h3>
                            <p className="text-xs text-muted-foreground">
                              Valor elegível e volume de pedidos por dia ({metrics.dailySeries.length}{' '}
                              {metrics.dailySeries.length === 1 ? 'dia' : 'dias'}).
                            </p>
                          </div>
                        </div>

                        <div className="overflow-x-auto pb-2">
                          <div
                            className="flex h-44 items-end gap-2"
                            style={{
                              minWidth:
                                metrics.dailySeries.length > 10
                                  ? `${metrics.dailySeries.length * 36}px`
                                  : undefined,
                            }}
                          >
                            {metrics.dailySeries.map((day) => {
                              const ratio =
                                maxDailyCents > 0 ? day.eligibleTotalCents / maxDailyCents : 0;
                              const heightPct =
                                day.eligibleTotalCents > 0
                                  ? Math.max(12, Math.round(ratio * 100))
                                  : day.ordersCount > 0
                                    ? 8
                                    : 4;
                              return (
                                <div
                                  key={day.date}
                                  className="flex min-w-[28px] flex-1 flex-col items-center justify-end gap-1.5"
                                >
                                  <span className="text-[10px] font-medium text-muted-foreground">
                                    {day.ordersCount}
                                  </span>
                                  <div className="flex h-28 w-full items-end justify-center">
                                    <div
                                      role="img"
                                      aria-label={`${day.label}: ${day.ordersCount} pedidos, ${formatCents(day.eligibleTotalCents)} elegíveis`}
                                      title={`${day.label} — ${day.ordersCount} pedido(s), ${formatCents(day.eligibleTotalCents)} elegíveis`}
                                      className={`w-full max-w-[32px] rounded-t-md transition-all ${
                                        day.eligibleTotalCents > 0
                                          ? 'bg-primary'
                                          : day.ordersCount > 0
                                            ? 'bg-destructive/50'
                                            : 'bg-muted'
                                      }`}
                                      style={{ height: `${heightPct}%` }}
                                    />
                                  </div>
                                  <span className="text-[10px] text-muted-foreground">
                                    {day.label}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      </CardContent>
                    </Card>

                    <Card className="min-w-0">
                      <CardContent className="flex h-full flex-col justify-between p-5">
                        <div>
                          <h3 className="text-sm font-semibold">Pedidos por status operacional</h3>
                          <p className="text-xs text-muted-foreground">
                            Distribuição atual dos pedidos criados no período.
                          </p>
                          <div className="mt-4 space-y-2.5">
                            {ORDER_OPERATIONAL_STATUSES.map((status) => (
                              <div
                                key={status}
                                className="flex items-center justify-between text-sm"
                              >
                                <span
                                  className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_BADGE_CLASSES[status]}`}
                                >
                                  {STATUS_LABELS[status]}
                                </span>
                                <span
                                  data-testid={`status-count-${status}`}
                                  className="font-semibold tabular-nums"
                                >
                                  {metrics.byStatus[status] ?? 0}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>

                        <Link
                          href="/orders"
                          className="mt-5 inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline"
                        >
                          Abrir Central de Pedidos <ArrowRight className="h-3.5 w-3.5" />
                        </Link>
                      </CardContent>
                    </Card>
                  </div>
                </>
              )}
            </section>
          ) : (
            catalogEnabled &&
            !canViewOrders && (
              <Card>
                <CardContent className="p-5 text-sm text-muted-foreground">
                  Os indicadores comerciais da loja estão disponíveis apenas para perfis com
                  permissão gerencial.
                </CardContent>
              </Card>
            )
          )}

          <section className="grid gap-5 lg:grid-cols-[1.6fr_1fr]">
            <Card className="overflow-hidden">
              <CardContent className="p-6 sm:p-8">
                <div className="flex items-start gap-4">
                  <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-primary/10 text-primary">
                    <Store className="h-6 w-6" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm text-muted-foreground">Você está trabalhando em</p>
                    <h2 className="mt-1 text-2xl font-semibold tracking-tight">
                      {selected?.name || 'Selecione uma loja'}
                    </h2>
                    <p className="mt-2 text-sm text-muted-foreground">
                      Os preços e a disponibilidade do cardápio são exibidos para esta unidade.
                    </p>
                  </div>
                </div>
                {catalogEnabled && can(Permissions.CATALOG_VIEW) && (
                  <Link
                    href="/catalog/products"
                    className="mt-7 inline-flex items-center gap-2 text-sm font-semibold text-primary hover:underline"
                  >
                    Acessar produtos <ArrowRight className="h-4 w-4" />
                  </Link>
                )}
                {catalogEnabled && storefrontUrl && (
                  <a
                    href={storefrontUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="ml-5 inline-flex text-sm font-semibold text-primary hover:underline"
                  >
                    Visualizar cardápio ↗
                  </a>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-6 sm:p-8">
                <div className="flex items-center justify-between">
                  <span className="grid h-11 w-11 place-items-center rounded-xl bg-muted text-foreground">
                    <Building2 className="h-5 w-5" />
                  </span>
                  <span className="rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
                    {stores.length} {stores.length === 1 ? 'unidade' : 'unidades'}
                  </span>
                </div>
                <h2 className="mt-5 text-lg font-semibold">Suas lojas</h2>
                <p className="mt-2 text-sm leading-6 text-muted-foreground">
                  Alterne entre unidades pelo seletor no topo ou escolha uma loja abaixo.
                </p>
              </CardContent>
            </Card>
          </section>

          <section>
            <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">Unidades</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Selecione a loja que deseja gerenciar.
                </p>
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {stores.map((store) => (
                <button
                  type="button"
                  key={store.id}
                  onClick={() => changeStore(store.id)}
                  className={`flex min-h-20 items-center gap-4 rounded-xl border bg-card p-4 text-left transition-colors hover:border-primary/50 ${
                    store.id === storeId
                      ? 'border-primary/60 ring-1 ring-primary/20'
                      : 'border-border'
                  }`}
                >
                  <span className="grid h-10 w-10 place-items-center rounded-lg bg-muted">
                    <Store className="h-5 w-5 text-muted-foreground" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{store.name}</span>
                    <span className="mt-1 block text-xs text-muted-foreground">
                      {store.id === storeId ? 'Loja selecionada' : 'Clique para selecionar'}
                    </span>
                  </span>
                  {store.id === storeId && <span className="h-2 w-2 rounded-full bg-primary" />}
                </button>
              ))}
            </div>
          </section>

          {catalogEnabled && can(Permissions.CATALOG_VIEW) && (
            <section>
              <h2 className="mb-4 text-lg font-semibold">Acesso rápido</h2>
              <Link
                href="/catalog/products"
                className="group flex items-center gap-4 rounded-xl border border-border bg-card p-5 transition-colors hover:border-primary/50"
              >
                <span className="grid h-11 w-11 place-items-center rounded-xl bg-primary/10 text-primary">
                  <Package className="h-5 w-5" />
                </span>
                <span className="flex-1">
                  <span className="block text-sm font-semibold">Organizar o cardápio</span>
                  <span className="mt-1 block text-sm text-muted-foreground">
                    Produtos, categorias e complementos.
                  </span>
                </span>
                <ArrowRight className="h-4 w-4 text-muted-foreground group-hover:text-primary" />
              </Link>
            </section>
          )}
        </>
      )}

      <ModalForm
        open={open}
        onOpenChange={(value) => {
          if (!value) close();
        }}
        title="Nova loja"
        description="Adicione uma unidade à sua empresa."
        submitLabel="Criar Loja"
        isLoading={saving}
        onSubmit={createStore}
      >
        {formError && (
          <p role="alert" className="text-sm text-destructive">
            {formError}
          </p>
        )}
        <div>
          <Label htmlFor="modalStoreName" required>
            Nome da loja
          </Label>
          <Input
            id="modalStoreName"
            required
            minLength={2}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Ex.: Unidade Centro"
          />
        </div>
        <div>
          <Label htmlFor="modalStorePhone" required>
            Telefone ou WhatsApp
          </Label>
          <Input
            id="modalStorePhone"
            required
            minLength={8}
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            placeholder="(11) 99999-9999"
          />
        </div>
      </ModalForm>
    </div>
  );
}

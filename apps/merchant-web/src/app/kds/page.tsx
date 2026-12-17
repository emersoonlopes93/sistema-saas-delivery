'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  CheckCircle2,
  ChefHat,
  Clock,
  Flame,
  Pause,
  Play,
  RefreshCw,
  ShoppingBag,
  Truck,
  WifiOff,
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
  LoadingState,
  cn,
} from '@saas/ui';
import { Permissions } from '@saas/permissions';
import type {
  KdsOrderCard,
  KdsOrdersResponse,
  KdsTransitionInput,
} from '@saas/contracts';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { PrintActionButton } from '@/components/printing/print-trigger-button';
import { apiClient } from '@/lib/api-client';
import { useMerchantFetch } from '@/components/merchant-query-provider';

const KDS_POLL_MS = 4000;
const WARNING_MINUTES = 10;
const CRITICAL_MINUTES = 20;

function formatTimeHHMM(isoString: string): string {
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(isoString));
  } catch {
    return '--:--';
  }
}

function getElapsedInfo(
  referenceIso: string,
  nowMs: number,
): { label: string; minutes: number; severity: 'normal' | 'warning' | 'critical' } {
  const startMs = new Date(referenceIso).getTime();
  const diffSec = Math.max(0, Math.floor((nowMs - startMs) / 1000));
  const minutes = Math.floor(diffSec / 60);
  const seconds = diffSec % 60;
  const label =
    minutes >= 60
      ? `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
      : `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;

  const severity =
    minutes >= CRITICAL_MINUTES
      ? 'critical'
      : minutes >= WARNING_MINUTES
        ? 'warning'
        : 'normal';

  return { label, minutes, severity };
}

type KdsColumnConfig = {
  status: 'accepted' | 'preparing' | 'ready';
  title: string;
  emptyText: string;
  accentClass: string;
  badgeVariant: 'default' | 'secondary' | 'outline' | 'destructive' | 'success';
};

const KDS_COLUMNS: readonly KdsColumnConfig[] = [
  {
    status: 'accepted',
    title: 'Na Fila (Aceitos)',
    emptyText: 'Nenhum pedido aguardando início de preparo.',
    accentClass: 'border-t-4 border-t-sky-500',
    badgeVariant: 'secondary',
  },
  {
    status: 'preparing',
    title: 'Em Preparo',
    emptyText: 'Nenhum pedido em preparação no momento.',
    accentClass: 'border-t-4 border-t-amber-500',
    badgeVariant: 'default',
  },
  {
    status: 'ready',
    title: 'Prontos',
    emptyText: 'Nenhum pedido pronto aguardando retirada/entrega.',
    accentClass: 'border-t-4 border-t-emerald-500',
    badgeVariant: 'success',
  },
];

export default function KdsPage() {
  const {
    tenantId,
    storeId,
    kdsEnabled,
    can,
    loading: shellLoading,
    error: shellError,
  } = useMerchantAdmin();

  const canViewKds = can(Permissions.KDS_VIEW);
  const canUpdateKds = can(Permissions.KDS_UPDATE_STATUS);

  const [data, setData] = React.useState<KdsOrdersResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [connectionError, setConnectionError] = React.useState('');
  const [actionError, setActionError] = React.useState('');
  const [fulfillmentFilter, setFulfillmentFilter] = React.useState<'all' | 'pickup' | 'delivery'>(
    'all',
  );
  const [autoRefresh, setAutoRefresh] = React.useState(true);
  const [busyOrderIds, setBusyOrderIds] = React.useState<Record<string, boolean>>({});
  const [nowMs, setNowMs] = React.useState(() => Date.now());
  const [lastUpdatedAt, setLastUpdatedAt] = React.useState<string | null>(null);
  const [mobileStage, setMobileStage] = React.useState<'all' | 'accepted' | 'preparing' | 'ready'>('all');

  const scopeKey = `${tenantId}:${storeId}:${fulfillmentFilter}`;
  const activeScopeRef = React.useRef(scopeKey);
  activeScopeRef.current = scopeKey;
  const inFlightRef = React.useRef(false);
  const abortControllerRef = React.useRef<AbortController | null>(null);

  // Live timer every 10s for elapsed counters
  React.useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 10000);
    return () => clearInterval(timer);
  }, []);

  React.useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const fetchQuery = useMerchantFetch();
  const fetchOrders = React.useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!tenantId || !storeId || !kdsEnabled || !canViewKds) {
        setLoading(false);
        return;
      }
      if (inFlightRef.current && opts?.silent) return;

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      inFlightRef.current = true;

      const requestedScope = `${tenantId}:${storeId}:${fulfillmentFilter}`;
      if (opts?.silent) {
        setRefreshing(true);
      } else {
        setLoading((prev) => (data === null ? true : prev));
      }

      try {
        const res = await fetchQuery<KdsOrdersResponse>(
          `/kds/orders?status=all&fulfillment=${encodeURIComponent(fulfillmentFilter)}`,
          {
            tenantId,
            storeId,
            signal: controller.signal,
          },
        );
        if (activeScopeRef.current !== requestedScope) return;
        setData(res);
        setConnectionError('');
        setLastUpdatedAt(new Date().toISOString());
      } catch (err) {
        if (controller.signal.aborted) return;
        if (activeScopeRef.current !== requestedScope) return;
        setConnectionError(
          err instanceof Error
            ? err.message
            : 'Falha ao sincronizar com o servidor. Tentando reconectar...',
        );
      } finally {
        if (abortControllerRef.current === controller) {
          inFlightRef.current = false;
        }
        setLoading(false);
        setRefreshing(false);
      }
    },
    [tenantId, storeId, kdsEnabled, canViewKds, fulfillmentFilter, fetchQuery],
  );

  // Reset and reload on store or filter change
  React.useEffect(() => {
    abortControllerRef.current?.abort();
    inFlightRef.current = false;
    setData(null);
    setConnectionError('');
    setActionError('');
    if (!shellLoading) {
      void fetchOrders();
    }
  }, [shellLoading, tenantId, storeId, fulfillmentFilter, fetchOrders]);

  // Continuous background-safe polling
  React.useEffect(() => {
    if (!autoRefresh || shellLoading || !tenantId || !storeId || !kdsEnabled || !canViewKds) {
      return;
    }

    const tick = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void fetchOrders({ silent: true });
    };

    const interval = setInterval(tick, KDS_POLL_MS);
    const onVisibility = () => {
      if (!document.hidden) {
        void fetchOrders({ silent: true });
      }
    };
    const onOnline = () => {
      void fetchOrders({ silent: true });
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
  }, [autoRefresh, shellLoading, tenantId, storeId, kdsEnabled, canViewKds, fetchOrders]);

  const handleTransition = async (
    order: KdsOrderCard,
    nextStatus: KdsTransitionInput['nextStatus'],
  ) => {
    if (!canUpdateKds || busyOrderIds[order.id]) return;
    if (order.operationalStatus !== 'accepted' && order.operationalStatus !== 'preparing') return;

    setActionError('');
    setBusyOrderIds((prev) => ({ ...prev, [order.id]: true }));
    try {
      await apiClient(`/kds/orders/${order.id}/status`, {
        method: 'PATCH',
        tenantId,
        storeId,
        body: JSON.stringify({
          expectedStatus: order.operationalStatus,
          nextStatus,
        }),
      });
      await fetchOrders({ silent: true });
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : 'Não foi possível atualizar o status do pedido.',
      );
      await fetchOrders({ silent: true });
    } finally {
      setBusyOrderIds((prev) => {
        const next = { ...prev };
        delete next[order.id];
        return next;
      });
    }
  };

  if (shellLoading) {
    return <LoadingState message="Carregando contexto do KDS..." />;
  }

  if (shellError) {
    return <ErrorState message={shellError} />;
  }

  if (!kdsEnabled) {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Operação"
          title="KDS — Monitor de Cozinha"
          description="Monitor em tempo real para preparação dos pedidos."
        />
        <ErrorState
          title="Módulo KDS não habilitado"
          message="O plano atual da sua empresa não inclui o módulo KDS (kds) ou sua dependência (orders)."
        />
      </div>
    );
  }

  if (!canViewKds) {
    return (
      <div className="space-y-6">
        <PageHeader
          eyebrow="Operação"
          title="KDS — Monitor de Cozinha"
          description="Monitor em tempo real para preparação dos pedidos."
        />
        <ErrorState
          title="Acesso restrito"
          message="Seu perfil de usuário não possui permissão para visualizar o KDS."
        />
      </div>
    );
  }

  if (loading && !data) {
    return <LoadingState message="Sincronizando fila de preparo da cozinha..." />;
  }

  if (connectionError && !data) {
    return (
      <ErrorState
        message={connectionError}
        onRetry={() => void fetchOrders()}
      />
    );
  }

  const orders = data?.items ?? [];
  const counts = data?.counts ?? { pending: 0, accepted: 0, preparing: 0, ready: 0 };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Cozinha em Tempo Real"
        title="KDS — Monitor de Preparo"
        description="Acompanhe os pedidos confirmados, controle tempos de cozinha e sinalize quando estiverem prontos."
        action={
          <div className="flex flex-wrap items-center gap-2">
            {lastUpdatedAt && (
              <span className="text-xs text-muted-foreground">
                Atualizado às {formatTimeHHMM(lastUpdatedAt)}
              </span>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setAutoRefresh((v) => !v)}
            >
              {autoRefresh ? (
                <>
                  <Pause className="mr-1.5 h-3.5 w-3.5" />
                  Pausar auto-sync
                </>
              ) : (
                <>
                  <Play className="mr-1.5 h-3.5 w-3.5" />
                  Retomar auto-sync
                </>
              )}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void fetchOrders({ silent: true })}
              disabled={refreshing}
            >
              <RefreshCw className={cn('mr-1.5 h-3.5 w-3.5', refreshing && 'animate-spin')} />
              Atualizar
            </Button>
          </div>
        }
      />

      {/* Status Summary & Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant={fulfillmentFilter === 'all' ? 'primary' : 'outline'}
            onClick={() => setFulfillmentFilter('all')}
          >
            Todas modalidades
          </Button>
          <Button
            type="button"
            size="sm"
            variant={fulfillmentFilter === 'pickup' ? 'primary' : 'outline'}
            onClick={() => setFulfillmentFilter('pickup')}
          >
            <ShoppingBag className="mr-1.5 h-3.5 w-3.5" />
            Balcão / Retirada
          </Button>
          <Button
            type="button"
            size="sm"
            variant={fulfillmentFilter === 'delivery' ? 'primary' : 'outline'}
            onClick={() => setFulfillmentFilter('delivery')}
          >
            <Truck className="mr-1.5 h-3.5 w-3.5" />
            Entrega
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {counts.pending > 0 && (
            <Link href="/orders">
              <Badge variant="default" className="bg-amber-500 text-slate-950 hover:bg-amber-500">
                {counts.pending} pendente(s) aguardando aceite
              </Badge>
            </Link>
          )}
          <Badge variant="secondary">Na fila: {counts.accepted}</Badge>
          <Badge variant="default">Em preparo: {counts.preparing}</Badge>
          <Badge variant="success">Prontos: {counts.ready}</Badge>
        </div>
      </div>

      {connectionError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/50 bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-300"
        >
          <div className="flex items-center gap-2">
            <WifiOff className="h-4 w-4 shrink-0" />
            <span>
              Instabilidade na sincronização: {connectionError} Exibindo últimos pedidos
              carregados.
            </span>
          </div>
          <Button size="sm" variant="outline" onClick={() => void fetchOrders()}>
            Reconectar agora
          </Button>
        </div>
      )}

      {actionError && (
        <div
          role="alert"
          className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          {actionError}
        </div>
      )}

      {orders.length === 0 ? (
        <EmptyState
          title="Cozinha em dia!"
          description="Não há pedidos na fila de preparo ou prontos para esta unidade no momento."
        />
      ) : (
        <>
          <div className="flex gap-2 overflow-x-auto pb-1 lg:hidden" role="tablist" aria-label="Filtrar etapa da cozinha no celular">
            <Button
              type="button"
              size="sm"
              className="shrink-0"
              variant={mobileStage === 'all' ? 'primary' : 'outline'}
              onClick={() => setMobileStage('all')}
            >
              Todas ({orders.length})
            </Button>
            {KDS_COLUMNS.map((col) => {
              const count = orders.filter((o) => o.operationalStatus === col.status).length;
              return (
                <Button
                  key={col.status}
                  type="button"
                  size="sm"
                  className="shrink-0"
                  variant={mobileStage === col.status ? 'primary' : 'outline'}
                  onClick={() => setMobileStage(col.status)}
                >
                  {col.title} ({count})
                </Button>
              );
            })}
          </div>
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
            {KDS_COLUMNS.map((col) => {
              const colOrders = orders.filter((o) => o.operationalStatus === col.status);
              return (
                <section
                  key={col.status}
                  aria-label={col.title}
                  className={cn(
                    'flex flex-col rounded-2xl border border-border bg-card/70 p-3.5',
                    mobileStage !== 'all' && mobileStage !== col.status ? 'hidden lg:flex' : 'flex',
                  )}
                >
                <div className={cn('mb-3 rounded-xl bg-card p-3 shadow-sm', col.accentClass)}>
                  <div className="flex items-center justify-between">
                    <h2 className="text-base font-bold tracking-tight text-foreground">
                      {col.title}
                    </h2>
                    <Badge variant={col.badgeVariant} className="text-xs font-bold">
                      {colOrders.length}
                    </Badge>
                  </div>
                </div>

                {colOrders.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border/80 p-6 text-center text-sm text-muted-foreground">
                    {col.emptyText}
                  </div>
                ) : (
                  <div className="space-y-3.5">
                    {colOrders.map((order) => {
                      const timerRef =
                        order.operationalStatus === 'preparing' && order.preparingStartedAt
                          ? order.preparingStartedAt
                          : order.acceptedAt || order.createdAt;
                      const elapsed = getElapsedInfo(timerRef, nowMs);
                      const isBusy = Boolean(busyOrderIds[order.id]);

                      return (
                        <Card
                          key={order.id}
                          data-testid={`kds-order-${order.orderNumber}`}
                          className={cn(
                            'overflow-hidden transition-all',
                            order.operationalStatus !== 'ready' &&
                              elapsed.severity === 'critical' &&
                              'border-2 border-destructive bg-destructive/[0.04] shadow-md',
                            order.operationalStatus !== 'ready' &&
                              elapsed.severity === 'warning' &&
                              'border-2 border-amber-500/80 bg-amber-500/[0.04]',
                          )}
                        >
                          <CardHeader className="border-b border-border/70 bg-muted/30 px-4 py-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <CardTitle className="text-xl font-extrabold text-foreground">
                                  #{order.orderNumber}
                                </CardTitle>
                                {order.source === '99food' && (
                                  <Badge
                                    variant="default"
                                    data-testid={`kds-source-99food-${order.orderNumber}`}
                                    className="bg-amber-400 text-slate-950 hover:bg-amber-400 text-xs font-bold"
                                  >
                                    99Food
                                  </Badge>
                                )}
                                {order.hasUnmappedItems && (
                                  <Badge
                                    variant="outline"
                                    className="border-amber-500/50 bg-amber-500/15 text-xs font-medium text-amber-900 dark:text-amber-200"
                                  >
                                    Item sem associação
                                  </Badge>
                                )}
                                <Badge variant="outline" className="text-xs font-semibold">
                                  {order.fulfillmentType === 'delivery' ? (
                                    <>
                                      <Truck className="mr-1 h-3 w-3" />
                                      Entrega
                                    </>
                                  ) : (
                                    <>
                                      <ShoppingBag className="mr-1 h-3 w-3" />
                                      {order.source === 'pos' ? 'Balcão PDV' : 'Retirada'}
                                    </>
                                  )}
                                </Badge>
                              </div>

                              {order.operationalStatus !== 'ready' ? (
                                <Badge
                                  variant={
                                    elapsed.severity === 'critical'
                                      ? 'destructive'
                                      : elapsed.severity === 'warning'
                                        ? 'default'
                                        : 'secondary'
                                  }
                                  className={cn(
                                    'gap-1 px-2.5 py-1 font-mono text-xs font-bold',
                                    elapsed.severity === 'warning' &&
                                      'bg-amber-500 text-slate-950',
                                  )}
                                >
                                  {elapsed.severity !== 'normal' ? (
                                    <AlertTriangle className="h-3.5 w-3.5" />
                                  ) : (
                                    <Clock className="h-3.5 w-3.5" />
                                  )}
                                  {elapsed.label}
                                </Badge>
                              ) : (
                                <Badge variant="success" className="gap-1 text-xs">
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  Pronto
                                </Badge>
                              )}
                            </div>

                            <div className="mt-1 flex items-center justify-between text-xs text-muted-foreground">
                              <span className="truncate font-medium text-foreground/80">
                                {order.customerName}
                              </span>
                              <span>Entrada: {formatTimeHHMM(order.createdAt)}</span>
                            </div>
                          </CardHeader>

                          <CardContent className="space-y-3 p-4">
                            <ul className="space-y-2.5">
                              {order.items.map((item) => (
                                <li
                                  key={item.id}
                                  className="rounded-lg border border-border/70 bg-background px-3 py-2"
                                >
                                  <div className="flex items-baseline gap-2">
                                    <span className="text-lg font-extrabold text-primary">
                                      {item.quantity}×
                                    </span>
                                    <div className="min-w-0 flex-1">
                                      <p className="text-base font-bold leading-snug text-foreground">
                                        {item.productName}
                                      </p>
                                      <p className="text-xs font-medium text-muted-foreground">
                                        {item.variantName}
                                      </p>
                                    </div>
                                  </div>

                                  {item.comboComponents && item.comboComponents.length > 0 && (
                                    <ul className="mt-1.5 space-y-1 border-l-2 border-primary/50 pl-2.5 text-sm text-foreground">
                                      {item.comboComponents.map((comp, cIdx) => (
                                        <li key={`${item.id}-c-${cIdx}`}>
                                          <span className="font-semibold">• {comp.productName}</span>
                                          {comp.variantName ? ` (${comp.variantName})` : ''}
                                          {comp.modifiers && comp.modifiers.length > 0 && (
                                            <ul className="pl-3 text-xs text-muted-foreground">
                                              {comp.modifiers.map((m, mIdx) => (
                                                <li key={`${item.id}-m-${cIdx}-${mIdx}`}>
                                                  + {m.quantity}× {m.optionName}
                                                </li>
                                              ))}
                                            </ul>
                                          )}
                                        </li>
                                      ))}
                                    </ul>
                                  )}

                                  {item.modifiers.length > 0 && (
                                    <ul className="mt-1.5 space-y-0.5 border-l-2 border-primary/40 pl-2.5 text-sm text-foreground/90">
                                      {item.modifiers.map((mod) => (
                                        <li key={mod.id}>
                                          + {mod.quantity}× {mod.optionName}
                                        </li>
                                      ))}
                                    </ul>
                                  )}

                                  {item.notes && (
                                    <p className="mt-1.5 rounded bg-amber-500/15 px-2 py-1 text-xs font-semibold text-amber-900 dark:text-amber-200">
                                      Obs. item: {item.notes}
                                    </p>
                                  )}
                                </li>
                              ))}
                            </ul>

                            {order.notes && (
                              <div className="rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm font-semibold text-amber-900 dark:text-amber-200">
                                Obs. pedido: {order.notes}
                              </div>
                            )}

                            {can(Permissions.PRINTING_PRINT) && tenantId && storeId && (
                              <div className="pt-1">
                                <PrintActionButton
                                  mode="order"
                                  targetId={order.id}
                                  tenantId={tenantId}
                                  storeId={storeId}
                                  destination="kitchen"
                                  documentType="kitchen_ticket"
                                  label="Imprimir comanda"
                                  data-testid={`kds-print-${order.orderNumber}`}
                                />
                              </div>
                            )}

                            {canUpdateKds && order.operationalStatus === 'accepted' && (
                              <Button
                                type="button"
                                size="lg"
                                className="min-h-12 w-full text-base font-bold"
                                disabled={isBusy}
                                data-testid={`kds-start-${order.orderNumber}`}
                                onClick={() => void handleTransition(order, 'preparing')}
                              >
                                <Flame className="mr-2 h-5 w-5" />
                                {isBusy ? 'Iniciando...' : 'Iniciar Preparo'}
                              </Button>
                            )}

                            {canUpdateKds && order.operationalStatus === 'preparing' && (
                              <Button
                                type="button"
                                size="lg"
                                className="min-h-12 w-full bg-emerald-600 text-base font-bold text-white hover:bg-emerald-700"
                                disabled={isBusy}
                                data-testid={`kds-ready-${order.orderNumber}`}
                                onClick={() => void handleTransition(order, 'ready')}
                              >
                                <ChefHat className="mr-2 h-5 w-5" />
                                {isBusy ? 'Concluindo...' : 'Marcar como Pronto'}
                              </Button>
                            )}
                          </CardContent>
                        </Card>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>
        </>
      )}
    </div>
  );
}

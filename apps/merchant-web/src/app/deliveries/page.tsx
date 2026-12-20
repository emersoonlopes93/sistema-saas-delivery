'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Bike,
  CheckCircle2,
  Clock,
  History,
  Layers,
  Map as MapIcon,
  MapPin,
  Package,
  RefreshCw,
  Truck,
  UserCheck,
  Users,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorState,
  LoadingState,
} from '@saas/ui';
import { Permissions } from '@saas/permissions';
import {
  DELIVERY_AVAILABILITY_LABELS,
  DELIVERY_BATCH_MAX_ORDERS,
  getNextDeliveryAction,
  type DeliveriesOverviewResponse,
  type DeliveryOrderItem,
  type FleetOverviewResponse,
  type DeliveryRouteSnapshot,
  type OrderOperationalStatus,
} from '@saas/contracts';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';
import {
  formatAddressLine,
  formatMoney,
  ORDER_STATUS_LABELS,
  type OrderAddress,
} from '../orders/order-kanban';
import { OrderAssignDriverModal, type AssignDriverTarget } from '../orders/order-modals';
import { BatchAssignModal, DriverFleetBoard } from './fleet-controls';
import { FleetMap } from './fleet-map';
import { LogisticsNav } from './logistics-nav';

const POLL_INTERVAL_MS = 5000;

const ORDER_STATUS_BADGE_VARIANT: Record<
  OrderOperationalStatus,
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

export default function DeliveriesPage() {
  const { tenantId, storeId, userId, role, loading: contextLoading, error: contextError, can } =
    useMerchantAdmin();
  const canViewDeliveries = can(Permissions.DELIVERIES_VIEW);
  const canDispatchDeliveries = can(Permissions.DELIVERIES_DISPATCH);
  const canCompleteDeliveries = can(Permissions.DELIVERIES_COMPLETE);

  const [overview, setOverview] = React.useState<DeliveriesOverviewResponse | null>(null);
  const [fleet, setFleet] = React.useState<FleetOverviewResponse | null>(null);
  const [fleetUnavailableReason, setFleetUnavailableReason] = React.useState<string | null>(null);
  const [showMap, setShowMap] = React.useState(true);
  const [selectedBatchIds, setSelectedBatchIds] = React.useState<string[]>([]);
  const [batchModalOpen, setBatchModalOpen] = React.useState(false);
  const [batchBusy, setBatchBusy] = React.useState(false);
  const [batchError, setBatchError] = React.useState('');
  const [batchFailures, setBatchFailures] = React.useState<Array<{ orderId: string; message: string }>>([]);
  const [fleetBusyKey, setFleetBusyKey] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [busyOrderId, setBusyOrderId] = React.useState<string | null>(null);

  const [assignTarget, setAssignTarget] = React.useState<AssignDriverTarget | null>(null);
  const [assignBusy, setAssignBusy] = React.useState(false);
  const [assignError, setAssignError] = React.useState('');

  const scopeKey = `${tenantId}:${storeId}`;
  const activeScopeRef = React.useRef(scopeKey);
  activeScopeRef.current = scopeKey;
  const abortControllerRef = React.useRef<AbortController | null>(null);

  React.useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  React.useEffect(() => {
    abortControllerRef.current?.abort();
    setOverview(null);
    setFleet(null);
    setFleetUnavailableReason(null);
    setSelectedBatchIds([]);
    setBatchModalOpen(false);
    setAssignTarget(null);
    setAssignError('');
    setError('');
    setNotice('');
  }, [scopeKey]);

  const loadOverview = React.useCallback(
    async (silent = false) => {
      if (!tenantId || !storeId || !canViewDeliveries) {
        setLoading(false);
        return;
      }

      const capturedScope = `${tenantId}:${storeId}`;
      if (!silent) {
        abortControllerRef.current?.abort();
        setLoading(true);
        setError('');
      } else {
        setRefreshing(true);
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        const [res, fleetRes] = await Promise.all([
          apiClient<DeliveriesOverviewResponse>('/deliveries/overview', {
            tenantId,
            storeId,
            signal: controller.signal,
          }),
          canDispatchDeliveries
            ? apiClient<FleetOverviewResponse>('/deliveries/fleet/overview', {
                tenantId,
                storeId,
                signal: controller.signal,
              }).catch((err) => {
                if (!controller.signal.aborted && activeScopeRef.current === capturedScope) {
                  setFleetUnavailableReason(
                    err instanceof Error ? err.message : 'Módulo de frota indisponível no plano atual.',
                  );
                }
                return null;
              })
            : Promise.resolve(null),
        ]);
        if (controller.signal.aborted || activeScopeRef.current !== capturedScope) return;
        setOverview(res);
        if (fleetRes) {
          setFleet(fleetRes);
          setFleetUnavailableReason(null);
        }
        setError('');
      } catch (caught) {
        if (controller.signal.aborted || activeScopeRef.current !== capturedScope) return;
        setError(
          caught instanceof Error
            ? caught.message
            : 'Não foi possível carregar o painel de entregas.',
        );
      } finally {
        if (!controller.signal.aborted && activeScopeRef.current === capturedScope) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [tenantId, storeId, canViewDeliveries, canDispatchDeliveries],
  );

  React.useEffect(() => {
    void loadOverview(false);
  }, [loadOverview]);

  React.useEffect(() => {
    if (!canViewDeliveries || !storeId) return;
    const interval = setInterval(() => {
      if (!document.hidden) void loadOverview(true);
    }, POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [canViewDeliveries, storeId, loadOverview]);

  const openAssignModal = (order: DeliveryOrderItem) => {
    setAssignError('');
    setAssignTarget({
      id: order.id,
      orderNumber: order.orderNumber,
      assignedDriverId: order.assignedDriverId,
      assignedDriverName:
        order.assignedDriver?.fullName || order.assignedDriver?.email || null,
      assignmentVersion: order.assignmentVersion,
    });
  };

  const handleConfirmAssign = async (driverId: string, reason: string) => {
    if (!tenantId || !storeId || !assignTarget) return;
    setAssignBusy(true);
    setAssignError('');
    try {
      await apiClient(`/deliveries/orders/${assignTarget.id}/assign`, {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          driverId,
          expectedAssignmentVersion: assignTarget.assignmentVersion,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
        }),
      });
      setNotice(
        assignTarget.assignedDriverId
          ? `Entregador do pedido #${assignTarget.orderNumber} reatribuído com sucesso.`
          : `Entregador atribuído ao pedido #${assignTarget.orderNumber}.`,
      );
      setAssignTarget(null);
      await loadOverview(true);
    } catch (caught) {
      setAssignError(
        caught instanceof Error ? caught.message : 'Não foi possível atribuir o entregador.',
      );
      await loadOverview(true);
    } finally {
      setAssignBusy(false);
    }
  };

  const handleProgressStatus = async (
    order: DeliveryOrderItem,
    nextStatus: 'dispatched' | 'delivered',
  ) => {
    if (!tenantId || !storeId) return;
    setBusyOrderId(order.id);
    setError('');
    try {
      await apiClient(`/deliveries/orders/${order.id}/status`, {
        method: 'PATCH',
        tenantId,
        storeId,
        body: JSON.stringify({
          expectedStatus: order.operationalStatus,
          nextStatus,
        }),
      });
      setNotice(
        `Pedido #${order.orderNumber} atualizado para ${ORDER_STATUS_LABELS[nextStatus]}.`,
      );
      await loadOverview(true);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Não foi possível avançar a entrega.',
      );
      await loadOverview(true);
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleResolveUnknownOwnership = async (
    order: DeliveryOrderItem,
    deliveryOwnership: 'merchant' | 'marketplace',
  ) => {
    if (!tenantId || !storeId) return;
    setBusyOrderId(order.id);
    setError('');
    try {
      await apiClient(`/orders/${order.id}/delivery-ownership`, {
        method: 'PATCH',
        tenantId,
        storeId,
        body: JSON.stringify({ deliveryOwnership }),
      });
      setNotice(
        `Pedido #${order.orderNumber} classificado como ${deliveryOwnership === 'merchant' ? 'Entrega própria da loja' : 'Entrega parceira'}.`,
      );
      await loadOverview(true);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Não foi possível identificar a logística do pedido.',
      );
    } finally {
      setBusyOrderId(null);
    }
  };

  const toggleBatchOrder = (orderId: string) => {
    setSelectedBatchIds((prev) => {
      if (prev.includes(orderId)) return prev.filter((id) => id !== orderId);
      if (prev.length >= DELIVERY_BATCH_MAX_ORDERS) {
        setError(`Selecione no máximo ${DELIVERY_BATCH_MAX_ORDERS} pedidos por lote.`);
        return prev;
      }
      return [...prev, orderId];
    });
  };

  const handleConfirmBatchAssign = async (payload: {
    driverId: string;
    allowOffline: boolean;
    reason?: string;
  }) => {
    if (!tenantId || !storeId || !overview) return;
    const items = selectedBatchIds
      .map((id) => overview.awaitingAssignment.find((o) => o.id === id))
      .filter((o): o is DeliveryOrderItem => Boolean(o))
      .map((o) => ({ orderId: o.id, expectedAssignmentVersion: o.assignmentVersion }));
    if (items.length === 0) return;

    setBatchBusy(true);
    setBatchError('');
    setBatchFailures([]);
    try {
      const res = await apiClient<{ assigned: Array<{ orderNumber: number }> }>(
        '/deliveries/fleet/batch-assign',
        {
          method: 'POST',
          tenantId,
          storeId,
          body: JSON.stringify({
            driverId: payload.driverId,
            items,
            allowOffline: payload.allowOffline,
            ...(payload.reason ? { reason: payload.reason } : {}),
          }),
        },
      );
      setNotice(`${res.assigned.length} pedido(s) atribuído(s) em lote com sucesso.`);
      setSelectedBatchIds([]);
      setBatchModalOpen(false);
      await loadOverview(true);
    } catch (caught: any) {
      setBatchError(caught instanceof Error ? caught.message : 'Falha na atribuição em lote.');
      if (Array.isArray(caught?.failures)) {
        setBatchFailures(caught.failures);
      }
      await loadOverview(true);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleSaveRunOrder = async (driverId: string, orderIds: string[]) => {
    if (!tenantId || !storeId) return;
    setFleetBusyKey(`reseq:${driverId}`);
    setError('');
    try {
      await apiClient('/deliveries/fleet/resequence', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({ driverId, orderIds }),
      });
      setNotice('Sequência de paradas salva.');
      await loadOverview(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Não foi possível salvar a sequência.');
    } finally {
      setFleetBusyKey(null);
    }
  };

  const handleResolveException = async (
    orderId: string,
    expectedAssignmentVersion: number,
    resolution: 'resume' | 'unassign',
  ) => {
    if (!tenantId || !storeId) return;
    setFleetBusyKey(`exc:${orderId}`);
    setError('');
    try {
      await apiClient(`/deliveries/fleet/orders/${orderId}/resolve-exception`, {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({ expectedAssignmentVersion, resolution }),
      });
      setNotice(
        resolution === 'resume'
          ? 'Entrega retomada para o entregador.'
          : 'Entrega devolvida à fila para reatribuição.',
      );
      await loadOverview(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Não foi possível resolver a ocorrência.');
    } finally {
      setFleetBusyKey(null);
    }
  };

  const loadRoute = React.useCallback((id:string, signal:AbortSignal)=>apiClient<DeliveryRouteSnapshot>("/deliveries/fleet/drivers/"+encodeURIComponent(id)+"/route",{tenantId,storeId,signal}),[tenantId,storeId]);
  if (contextLoading) {
    return <LoadingState message="Carregando contexto da loja..." />;
  }
  if (contextError) {
    return <ErrorState message={contextError} />;
  }
  if (!storeId) {
    return (
      <EmptyState
        title="Selecione uma loja"
        description="Escolha uma loja ativa para gerenciar entregadores e atribuições."
      />
    );
  }
  if (!canViewDeliveries) {
    return (
      <EmptyState
        title="Acesso restrito"
        description="Seu perfil atual não possui permissão para acessar entregas nesta unidade."
      />
    );
  }

  const isDriverScope = overview?.scope === 'driver' || role === 'driver';
  const drivers = overview?.drivers ?? [];
  const awaitingAssignment = overview?.awaitingAssignment ?? [];
  const unknownOwnershipDeliveries = overview?.unknownOwnershipDeliveries ?? [];
  const activeDeliveries = overview?.activeDeliveries ?? [];
  const completedDeliveries = overview?.completedDeliveries ?? [];
  const assignmentHistory = overview?.assignmentHistory ?? [];
  const selfDriverSummary = drivers.find((d) => d.userId === userId) ?? drivers[0];
  const ordersById = (() => {
    const m = new Map<string, DeliveryOrderItem>();
    for (const o of awaitingAssignment) m.set(o.id, o);
    for (const o of activeDeliveries) m.set(o.id, o);
    for (const o of completedDeliveries) m.set(o.id, o);
    return m;
  })();
  const selectedBatchOrders = awaitingAssignment.filter((o) => selectedBatchIds.includes(o.id));

  return (
    <div className="space-y-6">
      <PageHeader
        title={isDriverScope ? 'Minhas Entregas' : 'Gestão de Entregadores e Entregas'}
        description={
          isDriverScope
            ? 'Acompanhe os pedidos atribuídos a você e atualize o andamento da rota.'
            : 'Gerencie a disponibilidade dos entregadores da loja, atribua pedidos e acompanhe entregas em andamento.'
        }
        action={
          <div className="flex flex-wrap items-center gap-2">
            {!isDriverScope && can(Permissions.DELIVERIES_DRIVERS_MANAGE) ? (
              <Link
                href="/deliveries/drivers"
                className="inline-flex h-9 items-center rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground hover:bg-muted"
              >
                <Users className="mr-2 h-4 w-4" />
                Entregadores
              </Link>
            ) : null}
            {!isDriverScope && fleet ? (
              <Button
                type="button"
                variant={showMap ? 'primary' : 'outline'}
                onClick={() => setShowMap((v) => !v)}
              >
                <MapIcon className="mr-2 h-4 w-4" />
                {showMap ? 'Ocultar mapa' : 'Mapa da frota'}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              onClick={() => void loadOverview(false)}
              disabled={loading || refreshing}
            >
              <RefreshCw className={`mr-2 h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
              Atualizar
            </Button>
          </div>
        }
      />
      {!isDriverScope ? <LogisticsNav /> : null}

      {notice ? (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-lg border border-success/40 bg-success/10 px-4 py-3 text-sm text-foreground"
        >
          <span>{notice}</span>
          <Button type="button" variant="ghost" size="sm" onClick={() => setNotice('')}>
            Fechar
          </Button>
        </div>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-lg border border-destructive/50 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          <span>{error}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void loadOverview(false)}>
            Tentar novamente
          </Button>
        </div>
      ) : null}

      {loading && !overview ? (
        <LoadingState message="Carregando entregas e entregadores da unidade..." />
      ) : isDriverScope ? (
        <div className="space-y-6">
          {selfDriverSummary ? (
            <Card data-testid={`driver-card-${selfDriverSummary.userId}`}>
              <CardContent className="flex flex-wrap items-center justify-between gap-4 p-5">
                <div className="flex items-center gap-3">
                  <div className="flex h-11 w-11 items-center justify-center rounded-full bg-primary/10 text-primary">
                    <Bike className="h-5 w-5" />
                  </div>
                  <div>
                    <p className="font-semibold text-foreground">{selfDriverSummary.fullName}</p>
                    <p className="text-xs text-muted-foreground">{selfDriverSummary.email}</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <Badge
                    variant={
                      selfDriverSummary.availability === 'on_delivery' ? 'default' : 'success'
                    }
                  >
                    {DELIVERY_AVAILABILITY_LABELS[selfDriverSummary.availability]}
                  </Badge>
                  <span className="text-xs text-muted-foreground">
                    Ativas: <strong>{selfDriverSummary.activeAssignedCount}</strong> | Concluídas:{' '}
                    <strong>{selfDriverSummary.completedCount}</strong>
                  </span>
                </div>
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-lg">
                <Truck className="h-5 w-5 text-primary" />
                Minhas entregas ativas ({activeDeliveries.length})
              </CardTitle>
              <CardDescription>
                Pedidos de delivery atribuídos a você nesta loja.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {activeDeliveries.length === 0 ? (
                <EmptyState
                  title="Nenhuma entrega ativa"
                  description="Você está disponível e não possui entregas pendentes no momento."
                />
              ) : (
                <div className="grid gap-3 md:grid-cols-2">
                  {activeDeliveries.map((order) => {
                    const nextAction = getNextDeliveryAction(
                      order.operationalStatus,
                      Boolean(order.assignedDriverId),
                    );
                    const canProgress =
                      nextAction && (canCompleteDeliveries || canDispatchDeliveries);
                    return (
                      <div
                        key={order.id}
                        data-testid={`active-delivery-${order.id}`}
                        className="space-y-3 rounded-xl border border-border bg-card p-4 shadow-sm"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-base font-bold text-foreground">
                            Pedido #{order.orderNumber}
                          </span>
                          <Badge variant={ORDER_STATUS_BADGE_VARIANT[order.operationalStatus]}>
                            {ORDER_STATUS_LABELS[order.operationalStatus]}
                          </Badge>
                        </div>

                        <div className="space-y-1 text-sm">
                          <p className="font-medium text-foreground">
                            {order.customerName || 'Cliente'}
                          </p>
                          {order.customerPhone ? (
                            <p className="text-xs text-muted-foreground">{order.customerPhone}</p>
                          ) : null}
                          <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                            <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span>
                              {formatAddressLine(order.deliveryAddress as OrderAddress | null) ||
                                'Endereço conforme pedido'}
                            </span>
                          </p>
                        </div>

                        <div className="flex items-center justify-between border-t border-border/60 pt-2 text-xs">
                          <span className="text-muted-foreground">
                            Total: <strong>{formatMoney(order.totalCents)}</strong>
                          </span>
                          {order.operationalStatus !== 'ready' &&
                          order.operationalStatus !== 'dispatched' ? (
                            <span className="text-muted-foreground">
                              Aguardando preparo finalizar na cozinha
                            </span>
                          ) : null}
                        </div>

                        {canProgress && nextAction ? (
                          <Button
                            type="button"
                            className="w-full"
                            disabled={busyOrderId === order.id}
                            onClick={() =>
                              void handleProgressStatus(order, nextAction.nextStatus)
                            }
                          >
                            {nextAction.label}
                          </Button>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-lg">
                <CheckCircle2 className="h-5 w-5 text-success" />
                Minhas entregas concluídas ({completedDeliveries.length})
              </CardTitle>
            </CardHeader>
            <CardContent>
              {completedDeliveries.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Nenhuma entrega concluída recentemente.
                </p>
              ) : (
                <div className="grid gap-3 md:grid-cols-2">
                  {completedDeliveries.map((order) => (
                    <div
                      key={order.id}
                      data-testid={`completed-delivery-${order.id}`}
                      className="flex items-center justify-between rounded-lg border border-border p-3 text-sm"
                    >
                      <div>
                        <p className="font-semibold text-foreground">
                          Pedido #{order.orderNumber}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {order.customerName || 'Cliente'} • {formatMoney(order.totalCents)}
                        </p>
                      </div>
                      <Badge variant="success">Entregue</Badge>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      ) : (
        <div className="space-y-6">
          {fleetUnavailableReason ? (
            <div className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-xs text-muted-foreground">
              Recursos avançados de frota (jornada, lote, mapa e app do entregador): {fleetUnavailableReason}
            </div>
          ) : null}

          {fleet && fleet.rejections.length > 0 ? (
            <div
              data-testid="fleet-rejections-banner"
              className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
              <div className="space-y-0.5">
                <p className="font-semibold text-foreground">
                  Recusas recentes de corridas ({fleet.rejections.length})
                </p>
                {fleet.rejections.slice(0, 3).map((rej, idx) => (
                  <p key={`${rej.orderId}-${idx}`} className="text-muted-foreground">
                    Pedido #{rej.orderNumber ?? '—'}: {rej.reason || 'Sem motivo informado'}
                  </p>
                ))}
              </div>
            </div>
          ) : null}

          {showMap && fleet ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-lg">Mapa operacional em tempo real</CardTitle>
                <CardDescription>
                  Posições mais recentes com consentimento e destinos com coordenadas verificadas.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <FleetMap key={storeId} drivers={fleet.drivers} runs={fleet.runs} ordersById={ordersById} storeOrigin={fleet.storeOrigin} loadRoute={loadRoute} />
              </CardContent>
            </Card>
          ) : null}

          {fleet ? (
            <DriverFleetBoard
              drivers={fleet.drivers}
              runs={fleet.runs}
              ordersById={ordersById}
              busyKey={fleetBusyKey}
              onSaveOrder={handleSaveRunOrder}
              onResolveException={handleResolveException}
            />
          ) : null}

          {/* Section 1: Authorized Drivers */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-lg">
                <Bike className="h-5 w-5 text-primary" />
                Entregadores autorizados ({drivers.length})
              </CardTitle>
              <CardDescription>
                Entregadores ativos com vínculo nesta unidade e disponibilidade operacional em tempo real.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {drivers.length === 0 ? (
                <EmptyState
                  title="Nenhum entregador vinculado a esta loja"
                  description="Convide ou vincule entregadores em Equipe para atribuir pedidos de delivery."
                />
              ) : (
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {drivers.map((driver) => (
                    <div
                      key={driver.userId}
                      data-testid={`driver-card-${driver.userId}`}
                      className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-card p-4 shadow-sm"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="font-semibold text-foreground">{driver.fullName}</p>
                          <p className="text-xs text-muted-foreground">{driver.email}</p>
                        </div>
                        <Badge
                          variant={
                            driver.availability === 'on_delivery' ? 'default' : 'success'
                          }
                        >
                          {DELIVERY_AVAILABILITY_LABELS[driver.availability]}
                        </Badge>
                      </div>

                      <div className="grid grid-cols-3 gap-2 border-t border-border/60 pt-3 text-center text-xs">
                        <div className="rounded-md bg-muted/50 px-2 py-1.5">
                          <p className="text-muted-foreground">Ativas</p>
                          <p className="font-semibold text-foreground">
                            {driver.activeAssignedCount}
                          </p>
                        </div>
                        <div className="rounded-md bg-muted/50 px-2 py-1.5">
                          <p className="text-muted-foreground">Em rota</p>
                          <p className="font-semibold text-foreground">
                            {driver.dispatchedCount}
                          </p>
                        </div>
                        <div className="rounded-md bg-muted/50 px-2 py-1.5">
                          <p className="text-muted-foreground">Entregues</p>
                          <p className="font-semibold text-foreground">
                            {driver.completedCount}
                          </p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Section 1.5: Entregas com logística pendente de identificação */}
          {unknownOwnershipDeliveries.length > 0 && (
            <Card className="border-amber-500/40 bg-amber-500/[0.04]">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg">
                  <Clock className="h-5 w-5 text-amber-500" />
                  Logística não identificada ({unknownOwnershipDeliveries.length})
                </CardTitle>
                <CardDescription>
                  Pedidos recebidos sem confirmação automática do entregador (próprio vs plataforma). Confirme a operação antes de atribuir motoboy da loja.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3 md:grid-cols-2">
                {unknownOwnershipDeliveries.map((order) => (
                  <div
                    key={order.id}
                    data-testid={`unknown-ownership-order-${order.id}`}
                    className="space-y-3 rounded-xl border border-amber-500/30 bg-card p-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-foreground">Pedido #{order.orderNumber}</span>
                      <Badge variant="outline">Logística não identificada</Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {order.customerName || 'Cliente'} • {formatMoney(order.totalCents)}
                    </p>
                    {canDispatchDeliveries && (
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busyOrderId === order.id}
                          onClick={() => void handleResolveUnknownOwnership(order, 'merchant')}
                        >
                          Entrega própria
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busyOrderId === order.id}
                          onClick={() => void handleResolveUnknownOwnership(order, 'marketplace')}
                        >
                          Entrega parceira
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {/* Section 2: Awaiting Assignment & Active Deliveries */}
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="flex items-center gap-2 text-lg">
                    <Clock className="h-5 w-5 text-amber-500" />
                    Aguardando atribuição ({awaitingAssignment.length})
                  </CardTitle>
                  {canDispatchDeliveries && fleet && selectedBatchOrders.length > 0 ? (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => {
                        setBatchError('');
                        setBatchFailures([]);
                        setBatchModalOpen(true);
                      }}
                    >
                      <Layers className="mr-1.5 h-4 w-4" />
                      Atribuir em lote ({selectedBatchOrders.length})
                    </Button>
                  ) : null}
                </div>
                <CardDescription>
                  Pedidos de delivery aceitos, em preparo ou prontos que ainda não possuem entregador atribuído.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {awaitingAssignment.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
                    Nenhum pedido aguardando entregador no momento.
                  </p>
                ) : (
                  awaitingAssignment.map((order) => (
                    <div
                      key={order.id}
                      data-testid={`awaiting-order-${order.id}`}
                      className="space-y-3 rounded-xl border border-border bg-card p-4"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          {canDispatchDeliveries && fleet ? (
                            <input
                              type="checkbox"
                              aria-label={`Selecionar pedido #${order.orderNumber} para lote`}
                              checked={selectedBatchIds.includes(order.id)}
                              onChange={() => toggleBatchOrder(order.id)}
                            />
                          ) : null}
                          <span className="font-bold text-foreground">
                            Pedido #{order.orderNumber}
                          </span>
                          <Badge variant={ORDER_STATUS_BADGE_VARIANT[order.operationalStatus]}>
                            {ORDER_STATUS_LABELS[order.operationalStatus]}
                          </Badge>
                        </div>
                        <Badge variant="outline">Sem entregador</Badge>
                      </div>

                      <div className="space-y-1 text-xs text-muted-foreground">
                        <p className="font-medium text-foreground">
                          {order.customerName || 'Cliente'}
                        </p>
                        <p>
                          {formatAddressLine(order.deliveryAddress as OrderAddress | null) ||
                            'Endereço de entrega'}
                        </p>
                        <p>Total: {formatMoney(order.totalCents)}</p>
                      </div>

                      {canDispatchDeliveries ? (
                        <Button
                          type="button"
                          size="sm"
                          className="w-full"
                          onClick={() => openAssignModal(order)}
                        >
                          <UserCheck className="mr-1.5 h-4 w-4" />
                          Atribuir entregador
                        </Button>
                      ) : null}
                    </div>
                  ))
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg">
                  <Package className="h-5 w-5 text-primary" />
                  Entregas em andamento ({activeDeliveries.length})
                </CardTitle>
                <CardDescription>
                  Pedidos atribuídos a entregadores da unidade (em preparo, prontos para saída ou em rota).
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {activeDeliveries.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
                    Nenhuma entrega atribuída em andamento.
                  </p>
                ) : (
                  activeDeliveries.map((order) => {
                    const nextAction = getNextDeliveryAction(
                      order.operationalStatus,
                      Boolean(order.assignedDriverId),
                    );
                    const canProgress =
                      nextAction && (canDispatchDeliveries || canCompleteDeliveries);
                    return (
                      <div
                        key={order.id}
                        data-testid={`active-delivery-${order.id}`}
                        className="space-y-3 rounded-xl border border-border bg-card p-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-foreground">
                              Pedido #{order.orderNumber}
                            </span>
                            <Badge variant={ORDER_STATUS_BADGE_VARIANT[order.operationalStatus]}>
                              {ORDER_STATUS_LABELS[order.operationalStatus]}
                            </Badge>
                          </div>
                          <Badge variant="default">
                            Entregador:{' '}
                            {order.assignedDriver?.fullName ||
                              order.assignedDriver?.email ||
                              'Atribuído'}
                          </Badge>
                        </div>

                        <div className="space-y-1 text-xs text-muted-foreground">
                          <p className="font-medium text-foreground">
                            {order.customerName || 'Cliente'}
                          </p>
                          <p>
                            {formatAddressLine(order.deliveryAddress as OrderAddress | null) ||
                              'Endereço de entrega'}
                          </p>
                          <p>Total: {formatMoney(order.totalCents)}</p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          {canDispatchDeliveries ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busyOrderId === order.id}
                              onClick={() => openAssignModal(order)}
                            >
                              Reatribuir
                            </Button>
                          ) : null}

                          {canProgress && nextAction ? (
                            <Button
                              type="button"
                              size="sm"
                              disabled={busyOrderId === order.id}
                              onClick={() =>
                                void handleProgressStatus(order, nextAction.nextStatus)
                              }
                            >
                              {nextAction.label}
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    );
                  })
                )}
              </CardContent>
            </Card>
          </div>

          {/* Section 3: Completed & Assignment History */}
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg">
                  <CheckCircle2 className="h-5 w-5 text-success" />
                  Entregas concluídas ({completedDeliveries.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {completedDeliveries.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Nenhuma entrega concluída recentemente.
                  </p>
                ) : (
                  completedDeliveries.map((order) => (
                    <div
                      key={order.id}
                      data-testid={`completed-delivery-${order.id}`}
                      className="flex items-center justify-between rounded-lg border border-border p-3 text-sm"
                    >
                      <div>
                        <p className="font-semibold text-foreground">
                          Pedido #{order.orderNumber}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Entregador:{' '}
                          {order.assignedDriver?.fullName ||
                            order.assignedDriver?.email ||
                            'N/A'}{' '}
                          • {formatMoney(order.totalCents)}
                        </p>
                      </div>
                      <Badge variant="success">Entregue</Badge>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg">
                  <History className="h-5 w-5 text-primary" />
                  Histórico de atribuições ({assignmentHistory.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                {assignmentHistory.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Nenhuma atribuição registrada nesta loja até o momento.
                  </p>
                ) : (
                  assignmentHistory.map((item) => (
                    <div
                      key={item.id}
                      data-testid={`assignment-history-${item.id}`}
                      className="space-y-1 rounded-lg border border-border p-3 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-foreground">
                          Pedido #{item.orderNumber ?? '—'} (v{item.assignmentVersion})
                        </span>
                        <Badge variant="secondary">
                          {item.previousDriverId ? 'Reatribuição' : 'Atribuição inicial'}
                        </Badge>
                      </div>
                      <p className="text-foreground">
                        {item.previousDriverName
                          ? `${item.previousDriverName} → ${item.driverName || item.driverId}`
                          : `Atribuído a ${item.driverName || item.driverId}`}
                      </p>
                      {item.reason ? (
                        <p className="text-muted-foreground">Motivo: {item.reason}</p>
                      ) : null}
                      <p className="text-muted-foreground">
                        Por {item.assignedByName || item.assignedByUserId} •{' '}
                        {new Date(item.createdAt).toLocaleString('pt-BR')}
                      </p>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      <OrderAssignDriverModal
        target={assignTarget}
        drivers={drivers}
        busy={assignBusy}
        error={assignError}
        onClose={() => {
          setAssignTarget(null);
          setAssignError('');
        }}
        onConfirm={(driverId, reason) => void handleConfirmAssign(driverId, reason)}
      />

      {fleet ? (
        <BatchAssignModal
          open={batchModalOpen}
          orders={selectedBatchOrders}
          drivers={fleet.drivers}
          busy={batchBusy}
          error={batchError}
          failures={batchFailures}
          onClose={() => {
            setBatchModalOpen(false);
            setBatchError('');
            setBatchFailures([]);
          }}
          onConfirm={(payload) => void handleConfirmBatchAssign(payload)}
        />
      ) : null}
    </div>
  );
}

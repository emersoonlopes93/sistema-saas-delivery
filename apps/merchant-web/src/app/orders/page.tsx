'use client';

import * as React from 'react';
import {
  Bell,
  Columns3,
  List,
  MessageSquare,
  Pause,
  Play,
  RefreshCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  Badge,
  DispatchDialog,
  Button,
  Card,
  CardContent,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  cn,
} from '@saas/ui';
import { Permissions } from '@saas/permissions';
import type { DeliveriesOverviewResponse, FleetOverviewResponse, DeliveryDriverSummary, OrderOperationalStatus } from '@saas/contracts';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { apiClient } from '@/lib/api-client';
import { useMerchantFetch } from '@/components/merchant-query-provider';
import { PageHeader } from '@/components/page-header';
import {
  DEFAULT_ORDER_CENTER_PREFERENCES,
  emitOperationalAlertPrefsUpdated,
  emitOperationalNotificationsRefreshRequest,
  loadCachedOperationalAlertPreferences,
  loadOrderCenterPreferences,
  OPEN_ORDER_DETAIL_EVENT,
  OPERATIONAL_ALERT_PREFS_EVENT,
  OrderAlertController,
  saveCachedOperationalAlertPreferences,
  saveOrderCenterPreferences,
  type OpenOrderDetailPayload,
  type OperationalAlertPrefsSyncPayload,
  type OrderAudioState,
} from './order-alerts';
import { OrderCard } from './order-card';
import { FleetMap } from '../deliveries/fleet-map';
import {
  canMoveOrderToStage,
  detectNewPendingOrderIds,
  ORDER_KANBAN_COLUMNS,
  ORDER_STATUS_LABELS,
  type OrderRecord,
} from './order-kanban';
import {
  OrderAssignDriverModal,
  OrderCancelModal,
  OrderDetailModal,
  type AssignDriverTarget,
} from './order-modals';
import { ResolveUnmappedProductModal } from '@/components/integrations/resolve-unmapped-product-modal';
import { ConsumerAfterSalesDrawer } from './after-sales-panel';

type ViewMode = 'kanban' | 'list';
const LIST_PAGE_SIZE = 20;
const POLL_INTERVAL_MS = 5000;

export default function OrdersPage() {
  const {
    tenantId,
    storeId,
    userId,
    integrationsEnabled,
    financeEnabled,
    loading: contextLoading,
    error: contextError,
    can,
  } = useMerchantAdmin();
  const canViewOrders = can(Permissions.ORDERS_VIEW);
  const canUpdateStatus = can(Permissions.ORDERS_UPDATE_STATUS);
  const canCancel = can(Permissions.ORDERS_CANCEL);
  const canDispatchDeliveries = can(Permissions.DELIVERIES_DISPATCH);
  const canResolveUnmapped = integrationsEnabled && can(Permissions.INTEGRATIONS_MANAGE);
  const canViewFinance = can(Permissions.FINANCE_VIEW);

  const [dispatchOpen,setDispatchOpen]=React.useState(false);
  React.useEffect(()=>setDispatchOpen(false),[tenantId,storeId]);
  const loadDispatch=React.useCallback(async(signal:AbortSignal)=>{
    const [overview,fleet]=await Promise.all([apiClient<DeliveriesOverviewResponse>('/deliveries/overview',{tenantId,storeId,signal}),apiClient<FleetOverviewResponse>('/deliveries/fleet/overview',{tenantId,storeId,signal})]);
    return {orders:overview.awaitingAssignment,drivers:fleet.drivers,storeOrigin:fleet.storeOrigin};
  },[tenantId,storeId]);
  const submitDispatch=React.useCallback((payload:unknown)=>apiClient('/deliveries/fleet/batch-assign',{method:'POST',tenantId,storeId,body:JSON.stringify(payload)}),[tenantId,storeId]);
  const [viewMode, setViewMode] = React.useState<ViewMode>(DEFAULT_ORDER_CENTER_PREFERENCES.viewMode);
  const [showClosed, setShowClosed] = React.useState(DEFAULT_ORDER_CENTER_PREFERENCES.showClosed);
  const [autoRefresh, setAutoRefresh] = React.useState(DEFAULT_ORDER_CENTER_PREFERENCES.autoRefresh);
  const [hydratedPrefsScope, setHydratedPrefsScope] = React.useState('');

  const [items, setItems] = React.useState<OrderRecord[]>([]);
  const [total, setTotal] = React.useState(0);
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [lastUpdatedAt, setLastUpdatedAt] = React.useState<string | null>(null);

  const [searchInput, setSearchInput] = React.useState('');
  const [appliedSearch, setAppliedSearch] = React.useState('');
  const [fulfillmentFilter, setFulfillmentFilter] = React.useState<string>('');
  const [statusFilter, setStatusFilter] = React.useState<string>('');
  const [offset, setOffset] = React.useState(0);
  const [afterSalesOpen, setAfterSalesOpen] = React.useState(false);
  const [mobileStage, setMobileStage] = React.useState<OrderOperationalStatus>('pending');

  const [highlightedIds, setHighlightedIds] = React.useState<Set<string>>(() => new Set());
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [detail, setDetail] = React.useState<OrderRecord | null>(null);
  const [cancelTarget, setCancelTarget] = React.useState<OrderRecord | null>(null);
  const [cancelReason, setCancelReason] = React.useState('');
  const [storeDrivers, setStoreDrivers] = React.useState<DeliveryDriverSummary[]>([]);
  const [assignTarget, setAssignTarget] = React.useState<AssignDriverTarget | null>(null);
  const [assignBusy, setAssignBusy] = React.useState(false);
  const [assignError, setAssignError] = React.useState('');
  const [resolveOrderId, setResolveOrderId] = React.useState<string | null>(null);
  const [draggingOrder, setDraggingOrder] = React.useState<OrderRecord | null>(null);
  const [dragOverStage, setDragOverStage] = React.useState<OrderOperationalStatus | null>(null);

  const [soundEnabled, setSoundEnabled] = React.useState(DEFAULT_ORDER_CENTER_PREFERENCES.soundEnabled);
  const [soundVolume, setSoundVolume] = React.useState(DEFAULT_ORDER_CENTER_PREFERENCES.soundVolume);
  const soundVolumeRef = React.useRef(soundVolume);
  soundVolumeRef.current = soundVolume;
  const [audioState, setAudioState] = React.useState<OrderAudioState>('off');
  const [nowMs, setNowMs] = React.useState(() => Date.now());

  const scopeKey = `${tenantId}:${storeId}`;
  const prefsScopeKey = !contextLoading && tenantId && storeId ? `${userId || 'anon'}:${tenantId}:${storeId}` : '';
  const activeScopeRef = React.useRef(scopeKey);
  activeScopeRef.current = scopeKey;

  const generationRef = React.useRef(0);
  const inFlightRef = React.useRef(false);
  const abortControllerRef = React.useRef<AbortController | null>(null);
  const knownIdsRef = React.useRef<Set<string> | null>(null);
  const handledQueryOrderRef = React.useRef('');
  const prevScopeKeyRef = React.useRef(scopeKey);
  const detailRequestGenRef = React.useRef(0);
  const volumeSyncTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const alertControllerRef = React.useRef<OrderAlertController | null>(null);
  if (!alertControllerRef.current) {
    alertControllerRef.current = new OrderAlertController();
  }

  React.useEffect(() => {
    return () => {
      if (volumeSyncTimerRef.current) {
        clearTimeout(volumeSyncTimerRef.current);
      }
      abortControllerRef.current?.abort();
      alertControllerRef.current?.dispose();
    };
  }, []);

  React.useEffect(() => {
    if (!prefsScopeKey) {
      setHydratedPrefsScope('');
      return;
    }
    const loaded = loadOrderCenterPreferences({ userId, tenantId, storeId });
    const cachedOp = loadCachedOperationalAlertPreferences({ userId, tenantId, storeId });
    setViewMode(loaded.viewMode);
    setShowClosed(loaded.showClosed);
    setAutoRefresh(loaded.autoRefresh);
    setSoundEnabled(loaded.soundEnabled);
    setSoundVolume(loaded.soundVolume);
    alertControllerRef.current!.syncOperationalPreferences({
      ...cachedOp,
      soundEnabled: loaded.soundEnabled,
      soundVolume: loaded.soundVolume,
    });
    const nextAudioState = alertControllerRef.current!.syncPreference(
      loaded.soundEnabled,
      loaded.soundVolume,
    );
    setAudioState(nextAudioState);
    setHydratedPrefsScope(prefsScopeKey);
  }, [prefsScopeKey, userId, tenantId, storeId]);

  React.useEffect(() => {
    if (!tenantId || !storeId) return;
    const onPrefsUpdated = (event: Event) => {
      const detail = (event as CustomEvent<OperationalAlertPrefsSyncPayload>).detail;
      if (!detail || detail.tenantId !== tenantId || detail.storeId !== storeId) return;
      setSoundEnabled(detail.preferences.soundEnabled);
      setSoundVolume(detail.preferences.soundVolume);
      const nextAudioState = alertControllerRef.current!.syncOperationalPreferences(detail.preferences);
      setAudioState(nextAudioState);
    };
    window.addEventListener(OPERATIONAL_ALERT_PREFS_EVENT, onPrefsUpdated);
    return () => window.removeEventListener(OPERATIONAL_ALERT_PREFS_EVENT, onPrefsUpdated);
  }, [tenantId, storeId]);

  React.useEffect(() => {
    if (!prefsScopeKey || hydratedPrefsScope !== prefsScopeKey) return;
    saveOrderCenterPreferences(
      { userId, tenantId, storeId },
      { viewMode, showClosed, autoRefresh, soundEnabled, soundVolume },
    );
    const nextAudioState = alertControllerRef.current!.syncPreference(soundEnabled, soundVolume);
    setAudioState(nextAudioState);
  }, [prefsScopeKey, hydratedPrefsScope, userId, tenantId, storeId, viewMode, showClosed, autoRefresh, soundEnabled, soundVolume]);

  React.useEffect(() => {
    const controller = alertControllerRef.current;
    if (!controller || !soundEnabled || audioState !== 'blocked') return;
    return controller.attachGestureUnlock((nextState) => {
      setAudioState(nextState);
    });
  }, [soundEnabled, audioState]);

  React.useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  React.useEffect(() => {
    const scopeChanged = prevScopeKeyRef.current !== scopeKey;
    prevScopeKeyRef.current = scopeKey;
    abortControllerRef.current?.abort();
    inFlightRef.current = false;
    knownIdsRef.current = null;
    if (scopeChanged) {
      handledQueryOrderRef.current = '';
      detailRequestGenRef.current += 1;
    }
    setHighlightedIds(new Set());
    setItems([]);
    setTotal(0);
    setDetail(null);
    setCancelTarget(null);
    setCancelReason('');
    setStoreDrivers([]);
    setAssignTarget(null);
    setAssignError('');
    setResolveOrderId(null);
    setNotice('');
    setError('');
    setLastUpdatedAt(null);
  }, [scopeKey]);

  const loadStoreDrivers = React.useCallback(async () => {
    if (!tenantId || !storeId || !canDispatchDeliveries) return;
    const capturedScope = `${tenantId}:${storeId}`;
    try {
      const drivers = await apiClient<DeliveryDriverSummary[]>('/deliveries/drivers', {
        tenantId,
        storeId,
      });
      if (activeScopeRef.current !== capturedScope) return;
      setStoreDrivers(Array.isArray(drivers) ? drivers : []);
    } catch {
      // Non-blocking for orders page
    }
  }, [tenantId, storeId, canDispatchDeliveries]);

  React.useEffect(() => {
    void loadStoreDrivers();
  }, [loadStoreDrivers]);

  const fetchQuery = useMerchantFetch();
  const loadOrders = React.useCallback(
    async (silent = false) => {
      if (!tenantId || !storeId || !canViewOrders) {
        setLoading(false);
        return;
      }
      if (silent && inFlightRef.current) return;

      const capturedScope = `${tenantId}:${storeId}`;
      if (!silent) {
        abortControllerRef.current?.abort();
        setLoading(true);
      } else {
        setRefreshing(true);
      }

      const controller = new AbortController();
      abortControllerRef.current = controller;
      const gen = ++generationRef.current;
      inFlightRef.current = true;

      try {
        let fetchedItems: OrderRecord[] = [];
        let fetchedTotal = 0;

        if (viewMode === 'kanban') {
          const buildQuery = (params: Record<string, string>) =>
            new URLSearchParams({
              ...params,
              ...(fulfillmentFilter ? { fulfillment: fulfillmentFilter } : {}),
              ...(appliedSearch ? { search: appliedSearch } : {}),
            }).toString();

          const activeRequest = fetchQuery<{ items: OrderRecord[]; total: number }>(
            `/orders?${buildQuery({ active: 'true', limit: '100', offset: '0' })}`,
            { tenantId, storeId, signal: controller.signal },
          );

          if (showClosed) {
            const [activeData, deliveredData, canceledData] = await Promise.all([
              activeRequest,
              fetchQuery<{ items: OrderRecord[]; total: number }>(
                `/orders?${buildQuery({ status: 'delivered', limit: '10', offset: '0' })}`,
                { tenantId, storeId, signal: controller.signal },
              ),
              fetchQuery<{ items: OrderRecord[]; total: number }>(
                `/orders?${buildQuery({ status: 'canceled', limit: '10', offset: '0' })}`,
                { tenantId, storeId, signal: controller.signal },
              ),
            ]);
            const byId = new Map<string, OrderRecord>();
            for (const row of [...activeData.items, ...deliveredData.items, ...canceledData.items]) {
              byId.set(row.id, row);
            }
            fetchedItems = Array.from(byId.values());
            fetchedTotal = activeData.total;
          } else {
            const activeData = await activeRequest;
            fetchedItems = activeData.items;
            fetchedTotal = activeData.total;
          }
        } else {
          const query = new URLSearchParams({
            limit: String(LIST_PAGE_SIZE),
            offset: String(offset),
            ...(statusFilter ? { status: statusFilter } : {}),
            ...(fulfillmentFilter ? { fulfillment: fulfillmentFilter } : {}),
            ...(appliedSearch ? { search: appliedSearch } : {}),
          });
          const data = await fetchQuery<{ items: OrderRecord[]; total: number }>(
            `/orders?${query}`,
            { tenantId, storeId, signal: controller.signal },
          );
          fetchedItems = data.items;
          fetchedTotal = data.total;
        }

        if (gen !== generationRef.current || activeScopeRef.current !== capturedScope) return;

        const { nextKnownIds, newlyArrivedIds } = detectNewPendingOrderIds(
          knownIdsRef.current,
          fetchedItems,
        );
        knownIdsRef.current = nextKnownIds;

        if (!statusFilter && !fulfillmentFilter && !appliedSearch) {
          alertControllerRef.current?.reconcileActiveOrderRepeats(
            fetchedItems
              .filter((order) => order.operational_status === 'pending')
              .map((order) => order.id),
          );
        }

        if (newlyArrivedIds.length > 0) {
          setHighlightedIds((prev) => {
            const next = new Set(prev);
            for (const newId of newlyArrivedIds) next.add(newId);
            return next;
          });
          const audioResult = await alertControllerRef.current!.playNewOrderAlertForOrders(
            tenantId,
            storeId,
            newlyArrivedIds,
          );
          setAudioState(audioResult.state);
          if (soundEnabled && !audioResult.played && audioResult.state === 'blocked') {
            setNotice(
              `${newlyArrivedIds.length} novo(s) pedido(s) recebido(s). O navegador bloqueou a reprodução automática do som.`,
            );
          } else {
            setNotice(`${newlyArrivedIds.length} novo(s) pedido(s) recebido(s).`);
          }
          emitOperationalNotificationsRefreshRequest();
        }

        setItems(fetchedItems);
        setTotal(fetchedTotal);
        setError('');
        setLastUpdatedAt(new Date().toLocaleTimeString('pt-BR'));
      } catch (caught) {
        if ((caught as { name?: string })?.name === 'AbortError') return;
        if (gen !== generationRef.current || activeScopeRef.current !== capturedScope) return;
        setError(caught instanceof Error ? caught.message : 'Não foi possível carregar pedidos.');
      } finally {
        if (abortControllerRef.current === controller) {
          inFlightRef.current = false;
        }
        if (gen === generationRef.current && activeScopeRef.current === capturedScope) {
          setRefreshing(false);
          if (!silent) setLoading(false);
        }
      }
    },
    [
      fetchQuery,
      tenantId,
      storeId,
      canViewOrders,
      viewMode,
      showClosed,
      fulfillmentFilter,
      appliedSearch,
      statusFilter,
      offset,
      soundEnabled,
    ],
  );

  React.useEffect(() => {
    void loadOrders(false);
  }, [loadOrders]);

  React.useEffect(() => {
    if (!autoRefresh || !canViewOrders || !storeId) return;
    const interval = setInterval(() => {
      if (!document.hidden) void loadOrders(true);
    }, POLL_INTERVAL_MS);
    const onVisible = () => {
      if (!document.hidden) void loadOrders(true);
    };
    const onOnline = () => {
      void loadOrders(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, [autoRefresh, canViewOrders, storeId, loadOrders]);

  const dismissHighlight = React.useCallback((orderId: string) => {
    setHighlightedIds((prev) => {
      if (!prev.has(orderId)) return prev;
      const next = new Set(prev);
      next.delete(orderId);
      return next;
    });
  }, []);

  const handleUnlockSound = async () => {
    const res = await alertControllerRef.current!.unlockFromGesture(true);
    setAudioState(res.state);
    if (res.unlocked) {
      setNotice('Áudio liberado no navegador para novos pedidos.');
    } else if (res.message) {
      setNotice(res.message);
    }
  };

  const syncSoundPrefsToBackend = React.useCallback(
    (partial: { soundEnabled?: boolean; soundVolume?: number }) => {
      if (!tenantId || !storeId || !canViewOrders) return;
      const updated = saveCachedOperationalAlertPreferences(
        { userId, tenantId, storeId },
        partial,
      );
      emitOperationalAlertPrefsUpdated({
        tenantId,
        storeId,
        userId,
        preferences: updated,
      });
      void apiClient('/notifications/preferences', {
        method: 'PUT',
        tenantId,
        storeId,
        keepalive: true,
        body: JSON.stringify(partial),
      }).catch(() => {});
    },
    [tenantId, storeId, userId, canViewOrders],
  );

  const handleTestSound = async () => {
    if (volumeSyncTimerRef.current) {
      clearTimeout(volumeSyncTimerRef.current);
      volumeSyncTimerRef.current = null;
    }
    syncSoundPrefsToBackend({ soundVolume: soundVolumeRef.current });
    const res = await alertControllerRef.current!.testSound();
    setAudioState(res.state);
    if (!res.played && res.message) {
      setNotice(res.message);
    }
  };

  const handleToggleSound = async () => {
    const controller = alertControllerRef.current!;
    if (volumeSyncTimerRef.current) {
      clearTimeout(volumeSyncTimerRef.current);
      volumeSyncTimerRef.current = null;
    }
    if (soundEnabled && audioState === 'blocked') {
      syncSoundPrefsToBackend({ soundEnabled: true, soundVolume: soundVolumeRef.current });
      await handleUnlockSound();
      return;
    }
    if (soundEnabled) {
      const result = controller.disable();
      setSoundEnabled(result.enabled);
      setAudioState(result.state);
      syncSoundPrefsToBackend({ soundEnabled: false, soundVolume: soundVolumeRef.current });
      return;
    }
    const result = await controller.enableFromGesture(true);
    setSoundEnabled(result.enabled);
    setAudioState(result.state);
    if (result.enabled) {
      syncSoundPrefsToBackend({ soundEnabled: true, soundVolume: soundVolumeRef.current });
    }
    if (result.message) {
      setNotice(result.message);
    } else if (result.enabled) {
      setNotice('Alerta sonoro ativado para novos pedidos.');
    }
  };

  const closeDetail = React.useCallback(() => {
    detailRequestGenRef.current += 1;
    setDetail(null);
    if (typeof window !== 'undefined' && window.location.search.includes('orderId=')) {
      const params = new URLSearchParams(window.location.search);
      if (params.has('orderId')) {
        params.delete('orderId');
        const nextQuery = params.toString();
        const nextUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ''}${window.location.hash}`;
        window.history.replaceState(window.history.state, '', nextUrl);
      }
    }
  }, []);

  const openOrderById = React.useCallback(
    async (orderId: string) => {
      if (!tenantId || !storeId || !canViewOrders || !orderId) return;
      const capturedScope = `${tenantId}:${storeId}`;
      const reqGen = ++detailRequestGenRef.current;
      dismissHighlight(orderId);
      alertControllerRef.current?.stopOrderRepeat(orderId);
      try {
        const fullOrder = await apiClient<OrderRecord>(
          `/orders/${encodeURIComponent(orderId)}`,
          {
            tenantId,
            storeId,
          },
        );
        if (activeScopeRef.current !== capturedScope || reqGen !== detailRequestGenRef.current) {
          return;
        }
        setDetail(fullOrder);
      } catch (caught) {
        if (activeScopeRef.current !== capturedScope || reqGen !== detailRequestGenRef.current) {
          return;
        }
        setError(
          caught instanceof Error
            ? caught.message
            : 'Não foi possível abrir os detalhes do pedido.',
        );
      }
    },
    [tenantId, storeId, canViewOrders, dismissHighlight],
  );

  React.useEffect(() => {
    if (contextLoading || !tenantId || !storeId || !canViewOrders) return;
    if (typeof window !== 'undefined') {
      const queryOrderId = new URLSearchParams(window.location.search).get('orderId')?.trim();
      if (queryOrderId && handledQueryOrderRef.current !== `${scopeKey}:${queryOrderId}`) {
        handledQueryOrderRef.current = `${scopeKey}:${queryOrderId}`;
        void openOrderById(queryOrderId);
      }
    }
    const onOpenOrderDetail = (event: Event) => {
      const payload = (event as CustomEvent<OpenOrderDetailPayload>).detail;
      if (!payload?.orderId) return;
      if (payload.tenantId && payload.tenantId !== tenantId) return;
      if (payload.storeId && payload.storeId !== storeId) return;
      void openOrderById(payload.orderId);
    };
    window.addEventListener(OPEN_ORDER_DETAIL_EVENT, onOpenOrderDetail);
    return () => window.removeEventListener(OPEN_ORDER_DETAIL_EVENT, onOpenOrderDetail);
  }, [contextLoading, tenantId, storeId, canViewOrders, scopeKey, openOrderById]);

  const openDetail = async (order: OrderRecord) => {
    await openOrderById(order.id);
  };

  const transitionOrder = async (
    order: OrderRecord,
    nextStatus: OrderOperationalStatus,
    reason?: string,
  ) => {
    if (!tenantId || !storeId) return;
    setBusyId(order.id);
    try {
      const endpoint = nextStatus === 'canceled' ? 'cancel' : 'status';
      await apiClient(`/orders/${order.id}/${endpoint}`, {
        method: 'PATCH',
        tenantId,
        storeId,
        body: JSON.stringify({
          expectedStatus: order.operational_status,
          nextStatus,
          ...(reason ? { reason } : {}),
        }),
      });
      dismissHighlight(order.id);
      alertControllerRef.current?.stopOrderRepeat(order.id);
      emitOperationalNotificationsRefreshRequest();
      setNotice(`Pedido #${order.order_number} atualizado para ${ORDER_STATUS_LABELS[nextStatus]}.`);
      setCancelTarget(null);
      setCancelReason('');
      await loadOrders(true);
      if (detail?.id === order.id) {
        const updatedDetail = await apiClient<OrderRecord>(`/orders/${order.id}`, {
          tenantId,
          storeId,
        });
        setDetail(updatedDetail);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Atualização recusada.');
      await loadOrders(true);
    } finally {
      setBusyId(null);
    }
  };

  const updateDeliveryOwnership = async (
    order: OrderRecord,
    deliveryOwnership: 'merchant' | 'marketplace',
  ) => {
    if (!tenantId || !storeId) return;
    setBusyId(order.id);
    try {
      await apiClient(`/orders/${order.id}/delivery-ownership`, {
        method: 'PATCH',
        tenantId,
        storeId,
        body: JSON.stringify({ deliveryOwnership }),
      });
      setNotice(
        `Responsabilidade logística do pedido #${order.order_number} definida como ${deliveryOwnership === 'merchant' ? 'Entrega própria da loja' : 'Entrega parceira'}.`,
      );
      await loadOrders(true);
      if (detail?.id === order.id) {
        const updatedDetail = await apiClient<OrderRecord>(`/orders/${order.id}`, {
          tenantId,
          storeId,
        });
        setDetail(updatedDetail);
      }
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Não foi possível atualizar a responsabilidade logística do pedido.',
      );
    } finally {
      setBusyId(null);
    }
  };

  const requestCancel = (order: OrderRecord) => {
    dismissHighlight(order.id);
    setCancelReason('');
    setCancelTarget(order);
  };

  const requestAssignDriver = (order: OrderRecord) => {
    dismissHighlight(order.id);
    setAssignError('');
    void loadStoreDrivers();
    setAssignTarget({
      id: order.id,
      orderNumber: order.order_number,
      assignedDriverId: order.assigned_driver_id ?? null,
      assignedDriverName: order.assigned_driver?.full_name || order.assigned_driver?.email || null,
      assignmentVersion: typeof order.assignment_version === 'number' ? order.assignment_version : 0,
    });
  };

  const handleConfirmAssignDriver = async (driverId: string, reason: string) => {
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
      const targetOrderId = assignTarget.id;
      setAssignTarget(null);
      await Promise.all([loadOrders(true), loadStoreDrivers()]);
      if (detail?.id === targetOrderId) {
        const updatedDetail = await apiClient<OrderRecord>(`/orders/${targetOrderId}`, {
          tenantId,
          storeId,
        });
        setDetail(updatedDetail);
      }
    } catch (caught) {
      setAssignError(
        caught instanceof Error ? caught.message : 'Não foi possível atribuir o entregador.',
      );
      await Promise.all([loadOrders(true), loadStoreDrivers()]);
    } finally {
      setAssignBusy(false);
    }
  };

  const applySearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setOffset(0);
    setAppliedSearch(searchInput.trim());
  };

  const clearFilters = () => {
    setSearchInput('');
    setAppliedSearch('');
    setFulfillmentFilter('');
    setStatusFilter('');
    setOffset(0);
  };

  const visibleColumns = React.useMemo(
    () => (showClosed ? ORDER_KANBAN_COLUMNS : ORDER_KANBAN_COLUMNS.filter((c) => !c.isClosed)),
    [showClosed],
  );

  const visibleHighlightedCount = React.useMemo(
    () => items.filter((o) => highlightedIds.has(o.id) && o.operational_status === 'pending').length,
    [items, highlightedIds],
  );

  const soundLabel =
    audioState === 'unsupported'
      ? 'Som indisponível'
      : soundEnabled
        ? audioState === 'blocked'
          ? 'Liberar som'
          : 'Som ligado'
        : 'Ativar som';

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Operação"
        title="Central de pedidos"
        description={
          lastUpdatedAt
            ? `Pedidos atualizados automaticamente · última leitura às ${lastUpdatedAt}.`
            : 'Pedidos atualizados automaticamente.'
        }
        action={
          <div className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto sm:justify-end">
            {canDispatchDeliveries&&<Button type="button" onClick={()=>setDispatchOpen(true)}>Montar rota</Button>}
            <div className="flex max-w-full flex-wrap items-center gap-2 rounded-md border border-border bg-card px-2.5 py-1.5">
              <Button
                type="button"
                size="sm"
                variant={soundEnabled ? 'secondary' : 'outline'}
                disabled={audioState === 'unsupported'}
                data-testid="orders-sound-toggle"
                onClick={() => void handleToggleSound()}
              >
                {soundEnabled ? (
                  <Volume2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
                ) : (
                  <VolumeX className="mr-1.5 h-4 w-4" aria-hidden="true" />
                )}
                {soundLabel}
              </Button>
              <label htmlFor="orders-sound-volume" className="sr-only">
                Volume do alerta sonoro
              </label>
              <input
                id="orders-sound-volume"
                data-testid="orders-sound-volume"
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={soundVolume}
                aria-label="Volume do alerta sonoro"
                title={`Volume: ${Math.round(soundVolume * 100)}%`}
                disabled={audioState === 'unsupported'}
                onChange={(event) => {
                  const clamped = alertControllerRef.current!.setVolume(Number(event.target.value));
                  setSoundVolume(clamped);
                  if (volumeSyncTimerRef.current) {
                    clearTimeout(volumeSyncTimerRef.current);
                  }
                  volumeSyncTimerRef.current = setTimeout(() => {
                    syncSoundPrefsToBackend({ soundVolume: clamped });
                  }, 80);
                }}
                className="h-6 w-24 cursor-pointer accent-primary sm:h-2 sm:w-20"
              />
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={audioState === 'unsupported'}
                data-testid="orders-sound-test"
                onClick={() => void handleTestSound()}
              >
                Testar som
              </Button>
              {soundEnabled && audioState === 'blocked' && (
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  data-testid="orders-sound-unlock"
                  onClick={() => void handleUnlockSound()}
                >
                  Liberar áudio
                </Button>
              )}
            </div>
            <Button
              type="button"
              variant={autoRefresh ? 'outline' : 'secondary'}
              data-testid="orders-auto-refresh-toggle"
              className={cn(
                !autoRefresh && 'border-amber-500/60 bg-amber-500/15 text-amber-800 dark:text-amber-300',
              )}
              onClick={() => setAutoRefresh((v) => !v)}
              title="Alternar atualização automática a cada 5 segundos"
            >
              {autoRefresh ? (
                <Pause className="mr-2 h-4 w-4" aria-hidden="true" />
              ) : (
                <Play className="mr-2 h-4 w-4" aria-hidden="true" />
              )}
              {autoRefresh ? 'Auto 5s' : 'Auto pausado'}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setAfterSalesOpen(true)}
            >
              <MessageSquare className="mr-2 h-4 w-4" aria-hidden="true" />
              Pós-venda
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={loading || refreshing}
              onClick={() => void loadOrders(false)}
            >
              <RefreshCw
                className={cn('mr-2 h-4 w-4', refreshing && 'animate-spin')}
                aria-hidden="true"
              />
              Atualizar
            </Button>
          </div>
        }
      />

      {notice && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/20 bg-primary/10 px-4 py-3 text-sm text-foreground"
        >
          <span>{notice}</span>
          <div className="flex items-center gap-2">
            {visibleHighlightedCount > 0 && viewMode === 'kanban' && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setMobileStage('pending')}
              >
                Ver novos ({visibleHighlightedCount})
              </Button>
            )}
            <Button type="button" size="sm" variant="ghost" onClick={() => setNotice('')}>
              Dispensar
            </Button>
          </div>
        </div>
      )}

      {(error || contextError) && (
        <div role="alert">
          <ErrorState
            message={error || contextError}
            onRetry={() => void loadOrders(false)}
          />
        </div>
      )}

      <Card>
        <CardContent className="flex flex-col gap-3 p-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant={viewMode === 'kanban' ? 'primary' : 'outline'}
              onClick={() => setViewMode('kanban')}
            >
              <Columns3 className="mr-2 h-4 w-4" aria-hidden="true" />
              Kanban
            </Button>
            <Button
              type="button"
              variant={viewMode === 'list' ? 'primary' : 'outline'}
              onClick={() => {
                setOffset(0);
                setViewMode('list');
              }}
            >
              <List className="mr-2 h-4 w-4" aria-hidden="true" />
              Lista / Histórico
            </Button>
            {viewMode === 'kanban' && (
              <Button
                type="button"
                size="sm"
                variant={showClosed ? 'secondary' : 'outline'}
                onClick={() => setShowClosed((v) => !v)}
              >
                {showClosed ? 'Ocultar finalizados' : 'Mostrar finalizados'}
              </Button>
            )}
            {visibleHighlightedCount > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setHighlightedIds(new Set())}
              >
                <Bell className="mr-1.5 h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
                Marcar {visibleHighlightedCount} novo(s) visto(s)
              </Button>
            )}
          </div>

          <form
            onSubmit={applySearchSubmit}
            className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center"
          >
            <Input
              aria-label="Buscar pedido por número ou cliente"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Número (#101) ou cliente"
              className="sm:w-52"
            />
            <select
              aria-label="Modalidade"
              value={fulfillmentFilter}
              onChange={(e) => {
                setFulfillmentFilter(e.target.value);
                setOffset(0);
              }}
              className="h-10 rounded-md border border-input bg-background px-3 text-sm text-foreground"
            >
              <option value="">Todas as modalidades</option>
              <option value="delivery">Entrega</option>
              <option value="pickup">Retirada</option>
            </select>
            {viewMode === 'list' && (
              <select
                aria-label="Status"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setOffset(0);
                }}
                className="h-10 rounded-md border border-input bg-background px-3 text-sm text-foreground"
              >
                <option value="">Todos os status</option>
                {Object.entries(ORDER_STATUS_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            )}
            <Button type="submit" size="sm" variant="secondary">
              Buscar
            </Button>
            {(appliedSearch || fulfillmentFilter || statusFilter) && (
              <Button type="button" size="sm" variant="ghost" onClick={clearFilters}>
                Limpar filtros
              </Button>
            )}
          </form>
        </CardContent>
      </Card>

      {loading || contextLoading ? (
        <LoadingState message="Carregando pedidos..." />
      ) : !storeId ? (
        <EmptyState
          title="Nenhuma unidade selecionada"
          description="Selecione uma loja no topo para acompanhar os pedidos."
        />
      ) : !canViewOrders ? (
        <EmptyState
          title="Acesso restrito"
          description="Seu perfil nesta empresa não possui permissão para visualizar pedidos."
        />
      ) : viewMode === 'kanban' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>{total} pedido(s) ativo(s) em operação</span>
            <span>
              {canUpdateStatus
                ? 'Use os botões nos cards ou arraste para a próxima coluna válida.'
                : 'Modo somente leitura: seu perfil possui apenas visualização de pedidos.'}
            </span>
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1 md:hidden">
            {visibleColumns.map((col) => {
              const count = items.filter((o) => o.operational_status === col.status).length;
              return (
                <Button
                  key={col.status}
                  type="button"
                  size="sm"
                  variant={mobileStage === col.status ? 'primary' : 'outline'}
                  onClick={() => setMobileStage(col.status)}
                >
                  {col.shortLabel} ({count})
                </Button>
              );
            })}
          </div>

          <div className="md:overflow-x-auto md:pb-3">
            <div
              data-testid="orders-kanban-board"
              className={cn(
                'grid gap-4',
                showClosed ? 'md:min-w-[1960px] md:grid-cols-7' : 'md:min-w-[1250px] md:grid-cols-5',
              )}
            >
              {visibleColumns.map((col) => {
                const columnOrders = items.filter((o) => o.operational_status === col.status);
                const canDropHere =
                  draggingOrder !== null &&
                  canMoveOrderToStage(draggingOrder, col.status, canUpdateStatus, canCancel);
                const isDropActive = canDropHere && dragOverStage === col.status;

                return (
                  <section
                    key={col.status}
                    aria-label={`Coluna ${col.label}`}
                    onDragOver={(event) => {
                      if (!canDropHere) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = 'move';
                      if (dragOverStage !== col.status) setDragOverStage(col.status);
                    }}
                    onDragLeave={() => {
                      if (dragOverStage === col.status) setDragOverStage(null);
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      setDragOverStage(null);
                      const dropped = draggingOrder;
                      setDraggingOrder(null);
                      if (!dropped) return;
                      if (!canMoveOrderToStage(dropped, col.status, canUpdateStatus, canCancel)) {
                        return;
                      }
                      if (col.status === 'canceled') {
                        requestCancel(dropped);
                      } else {
                        void transitionOrder(dropped, col.status);
                      }
                    }}
                    className={cn(
                      'min-h-[260px] flex-col gap-3 rounded-xl border border-border/70 bg-muted/40 p-3 transition-colors',
                      col.accentClass,
                      mobileStage === col.status ? 'flex' : 'hidden md:flex',
                      isDropActive && 'border-primary bg-primary/10 ring-2 ring-primary/40',
                    )}
                  >
                    <header className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-semibold text-foreground">{col.label}</h2>
                      <Badge variant={col.badgeVariant}>{columnOrders.length}</Badge>
                    </header>

                    <div className="space-y-3">
                      {columnOrders.length === 0 ? (
                        <p className="rounded-lg border border-dashed border-border/70 px-3 py-6 text-center text-xs text-muted-foreground">
                          {col.emptyText}
                        </p>
                      ) : (
                        columnOrders.map((order) => (
                          <OrderCard
                            key={order.id}
                            order={order}
                            busy={busyId === order.id}
                            isNewArrival={
                              order.operational_status === 'pending' && highlightedIds.has(order.id)
                            }
                            canUpdateStatus={canUpdateStatus}
                            canCancel={canCancel}
                            canDispatchDeliveries={canDispatchDeliveries}
                            canResolveUnmapped={canResolveUnmapped}
                            nowMs={nowMs}
                            onOpenDetail={(target) => void openDetail(target)}
                            onTransition={(target, next) => void transitionOrder(target, next)}
                            onRequestCancel={requestCancel}
                            onRequestAssignDriver={requestAssignDriver}
                            onRequestResolveUnmapped={(target) => setResolveOrderId(target.id)}
                            onDismissHighlight={dismissHighlight}
                            onDragStartOrder={setDraggingOrder}
                            onDragEndOrder={() => {
                              setDraggingOrder(null);
                              setDragOverStage(null);
                            }}
                          />
                        ))
                      )}
                    </div>
                  </section>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        <Card>
          <CardContent className="space-y-4 p-5">
            {items.length === 0 ? (
              <EmptyState
                title="Nenhum pedido encontrado"
                description="Ajuste os filtros ou aguarde novos pedidos nesta unidade."
              />
            ) : (
              <div className="grid gap-3 md:grid-cols-2">
                {items.map((order) => (
                  <OrderCard
                    key={order.id}
                    order={order}
                    busy={busyId === order.id}
                    isNewArrival={
                      order.operational_status === 'pending' && highlightedIds.has(order.id)
                    }
                    showStatusBadge
                    canUpdateStatus={canUpdateStatus}
                    canCancel={canCancel}
                    canDispatchDeliveries={canDispatchDeliveries}
                    canResolveUnmapped={canResolveUnmapped}
                    nowMs={nowMs}
                    onOpenDetail={(target) => void openDetail(target)}
                    onTransition={(target, next) => void transitionOrder(target, next)}
                    onRequestCancel={requestCancel}
                    onRequestAssignDriver={requestAssignDriver}
                    onRequestResolveUnmapped={(target) => setResolveOrderId(target.id)}
                    onDismissHighlight={dismissHighlight}
                  />
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3 text-sm">
              <p className="text-muted-foreground">{total} pedido(s) encontrado(s)</p>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={offset === 0}
                  onClick={() => setOffset((v) => Math.max(0, v - LIST_PAGE_SIZE))}
                >
                  Anterior
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={offset + items.length >= total}
                  onClick={() => setOffset((v) => v + LIST_PAGE_SIZE)}
                >
                  Próxima
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <OrderDetailModal
        detail={detail}
        busy={busyId === detail?.id}
        canUpdateStatus={canUpdateStatus}
        canCancel={canCancel}
        canDispatchDeliveries={canDispatchDeliveries}
        canResolveUnmapped={canResolveUnmapped}
        canViewFinance={canViewFinance}
        canPrint={can(Permissions.PRINTING_PRINT)}
        tenantId={tenantId}
        storeId={storeId}
        financeEnabled={financeEnabled}
        onClose={closeDetail}
        onTransition={(target, next) => void transitionOrder(target, next)}
        onRequestCancel={requestCancel}
        onRequestAssignDriver={requestAssignDriver}
        onRequestResolveUnmapped={(target) => {
          closeDetail();
          setResolveOrderId(target.id);
        }}
        onUpdateDeliveryOwnership={(target, ownership) =>
          void updateDeliveryOwnership(target, ownership)
        }
      />

      <OrderCancelModal
        target={cancelTarget}
        reason={cancelReason}
        busy={busyId === cancelTarget?.id}
        onReasonChange={setCancelReason}
        onClose={() => {
          setCancelTarget(null);
          setCancelReason('');
        }}
        onConfirm={(target, reason) => void transitionOrder(target, 'canceled', reason)}
      />

      {canDispatchDeliveries&&<DispatchDialog open={dispatchOpen} onClose={()=>setDispatchOpen(false)} load={loadDispatch} submit={submitDispatch} onDone={()=>void loadOrders(true)} renderPreview={(snapshot,orders)=><FleetMap drivers={[]} runs={[]} storeOrigin={snapshot.storeOrigin} ordersById={new Map(orders.map(o=>[o.id,o]))}/>}/> }
      <OrderAssignDriverModal
        target={assignTarget}
        drivers={storeDrivers}
        busy={assignBusy}
        error={assignError}
        onClose={() => {
          setAssignTarget(null);
          setAssignError('');
        }}
        onConfirm={(driverId, reason) => void handleConfirmAssignDriver(driverId, reason)}
      />

      {tenantId && storeId && (
        <ResolveUnmappedProductModal
          open={!!resolveOrderId}
          orderId={resolveOrderId}
          onClose={() => setResolveOrderId(null)}
          tenantId={tenantId}
          storeId={storeId}
          canManage={canResolveUnmapped}
          onResolved={() => loadOrders(true)}
        />
      )}

      {tenantId && storeId && (
        <ConsumerAfterSalesDrawer
          open={afterSalesOpen}
          onClose={() => setAfterSalesOpen(false)}
          tenantId={tenantId}
          storeId={storeId}
          canRespond={canCancel}
        />
      )}
    </div>
  );
}

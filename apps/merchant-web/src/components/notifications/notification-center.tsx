'use client';

import * as React from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  AlertTriangle,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  Clock,
  ExternalLink,
  RefreshCw,
  SlidersHorizontal,
  Volume2,
  X,
} from 'lucide-react';
import { Badge, Button, EmptyState, ModalForm, cn } from '@saas/ui';
import { Permissions, type PermissionCode } from '@saas/permissions';
import {
  ALERT_DELIVERY_MODES,
  ALERT_DELIVERY_MODE_LABELS,
  ALERT_EVENT_GROUPS,
  ALERT_SOUND_PROFILES,
  ALERT_SOUND_PROFILE_LABELS,
  DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
  getEffectiveEventAlertMode,
  OPERATIONAL_NOTIFICATION_EVENT_LABELS,
  type AlertDeliveryMode,
  type AlertSoundProfile,
  type OperationalNotificationModule,
  type OperationalNotificationOrigin,
  type OperationalNotificationRecord,
  type OperationalNotificationsFeedResponse,
  type RoleCode,
  type StoreOperationalAlertSettings,
  type UserOperationalAlertPreferences,
} from '@saas/contracts';
import { apiClient } from '@/lib/api-client';
import { WebPushPanel } from './web-push-panel';
import {
  claimBrowserNotificationDedupeKey,
  detectNewOperationalNotifications,
  emitOpenOrderDetailRequest,
  emitOperationalAlertPrefsUpdated,
  ensureNotificationServiceWorkerRegistration,
  getBrowserNotificationCapability,
  getNotificationPollDecision,
  getOrderPrefsStorageKey,
  isAlertSnoozed,
  loadCachedOperationalAlertPreferences,
  loadOrderCenterPreferences,
  normalizeUserOperationalAlertPreferences,
  OPERATIONAL_ALERT_PREFS_EVENT,
  OPERATIONAL_NOTIFICATIONS_REFRESH_EVENT,
  OrderAlertController,
  resolveDeviceNotificationUiState,
  saveCachedOperationalAlertPreferences,
  saveOrderCenterPreferences,
  shouldEmitNativeBrowserNotification,
  showNativeBrowserNotification,
  VISIBLE_NOTIFICATION_POLL_INTERVAL_MS,
  type OperationalAlertPrefsSyncPayload,
  type OrderAudioState,
} from '@/app/orders/order-alerts';

export type NotificationCenterProps = {
  tenantId: string;
  storeId: string;
  userId: string;
  role: RoleCode | null;
  catalogEnabled: boolean;
  can: (permission: PermissionCode) => boolean;
};

type FeedFilter = 'all' | 'unread' | 'critical';
type InboxView = 'pending' | 'history';
type ModuleFilter = 'all' | OperationalNotificationModule;

const DEFAULT_STORE_ALERT_SETTINGS: StoreOperationalAlertSettings = {
  acceptanceDelayMinutes: 2,
  courierPickupDelayMinutes: 5,
  preparationDelayToleranceMinutes: 5,
  defaultPreparationMinutes: 25,
  inventoryAlertsEnabled: true,
  delayAlertsEnabled: true,
  printingAlertsEnabled: true,
  marginAlertsEnabled: false,
  marginAlertToleranceBps: 200,
  delaysMonitoringStartedAt: '',
  updatedAt: null,
};

function formatOriginLabel(origin: OperationalNotificationOrigin): string {
  switch (origin) {
    case '99food':
      return '99Food';
    case 'ifood':
      return 'iFood';
    case 'storefront':
      return 'Cardápio';
    case 'pos':
      return 'PDV';
    case 'inventory':
      return 'Estoque';
    case 'pricing':
      return 'Precificação';
    case 'printing':
      return 'Impressão';
    case 'system':
    default:
      return 'Sistema';
  }
}

function formatNotificationTime(iso: string, nowMs: number): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSec < 45) return 'agora';
  if (diffSec < 3600) return `há ${Math.floor(diffSec / 60)} min`;
  return new Date(parsed).toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getPriorityToneClasses(priority: OperationalNotificationRecord['priority'], unread: boolean): string {
  if (priority === 'critical') {
    return unread
      ? 'border-rose-500/40 bg-rose-500/5 dark:bg-rose-950/20'
      : 'border-rose-500/25 bg-card';
  }
  if (priority === 'high') {
    return unread
      ? 'border-amber-500/40 bg-amber-500/5 dark:bg-amber-950/20'
      : 'border-amber-500/20 bg-card';
  }
  return unread ? 'border-primary/35 bg-primary/5' : 'border-border bg-card';
}

function getOriginBadgeClasses(origin: OperationalNotificationOrigin): string {
  if (origin === '99food') {
    return 'bg-amber-500/15 text-amber-800 border-amber-500/30 dark:text-amber-300';
  }
  if (origin === 'ifood') {
    return 'bg-rose-500/15 text-rose-800 border-rose-500/30 dark:text-rose-300';
  }
  if (origin === 'inventory') {
    return 'bg-emerald-500/15 text-emerald-800 border-emerald-500/30 dark:text-emerald-300';
  }
  if (origin === 'pricing') {
    return 'bg-violet-500/15 text-violet-800 border-violet-500/30 dark:text-violet-300';
  }
  if (origin === 'printing') {
    return 'bg-indigo-500/15 text-indigo-800 border-indigo-500/30 dark:text-indigo-300';
  }
  return 'bg-muted text-muted-foreground border-border';
}

function getBrowserNotificationPermission(): 'unsupported' | NotificationPermission {
  return getBrowserNotificationCapability().permission;
}

export function NotificationCenter({
  tenantId,
  storeId,
  userId,
  role,
  catalogEnabled,
  can,
}: NotificationCenterProps) {
  const router = useRouter();
  const pathname = usePathname();
  const canViewOrders = can(Permissions.ORDERS_VIEW);
  const canIntegrationsView = can(Permissions.INTEGRATIONS_VIEW) || can(Permissions.INTEGRATIONS_MANAGE);
  const canInventoryView = can(Permissions.INVENTORY_VIEW);
  const canPrintingView = can(Permissions.PRINTING_VIEW);
  const canStoreSettings = can(Permissions.STORE_SETTINGS_MANAGE);
  const canUpdateOrders = can(Permissions.ORDERS_UPDATE_STATUS);
  const enabled = Boolean(tenantId && storeId && catalogEnabled && canViewOrders);

  const [open, setOpen] = React.useState(false);
  const [inboxView, setInboxView] = React.useState<InboxView>('pending');
  const [moduleFilter, setModuleFilter] = React.useState<ModuleFilter>('all');
  const [pageLimit, setPageLimit] = React.useState(25);
  const [filter, setFilter] = React.useState<FeedFilter>('all');
  const [items, setItems] = React.useState<OperationalNotificationRecord[]>([]);
  const [unreadCount, setUnreadCount] = React.useState(0);
  const [inboxPendingCount, setInboxPendingCount] = React.useState(0);
  const [inboxHistoryCount, setInboxHistoryCount] = React.useState(0);
  const [totalMatchingCount, setTotalMatchingCount] = React.useState(0);
  const [storeAlertSettings, setStoreAlertSettings] = React.useState<StoreOperationalAlertSettings>(
    DEFAULT_STORE_ALERT_SETTINGS,
  );
  const [storeAlertDraft, setStoreAlertDraft] = React.useState<StoreOperationalAlertSettings>(
    DEFAULT_STORE_ALERT_SETTINGS,
  );
  const [preferences, setPreferences] = React.useState<UserOperationalAlertPreferences>(
    DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
  );
  const [audioState, setAudioState] = React.useState<OrderAudioState>('off');
  const [loading, setLoading] = React.useState(false);
  const [busyActionId, setBusyActionId] = React.useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [feedback, setFeedback] = React.useState('');
  const [nowMs, setNowMs] = React.useState(() => Date.now());

  const [prefsOpen, setPrefsOpen] = React.useState(false);
  const [prefsDraft, setPrefsDraft] = React.useState<UserOperationalAlertPreferences>(
    DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES,
  );
  const [savingPrefs, setSavingPrefs] = React.useState(false);
  const [browserPerm, setBrowserPerm] = React.useState<'unsupported' | NotificationPermission>(() =>
    getBrowserNotificationPermission(),
  );

  const containerRef = React.useRef<HTMLDivElement>(null);
  const seenIdsRef = React.useRef<Set<string> | null>(null);
  const prevServerPrefsJsonRef = React.useRef('');
  const inFlightRef = React.useRef(false);
  const lastPollStartedAtRef = React.useRef(0);
  const prefsRef = React.useRef<UserOperationalAlertPreferences>(preferences);
  prefsRef.current = preferences;
  const abortControllerRef = React.useRef<AbortController | null>(null);
  const generationRef = React.useRef(0);
  const storeDraftDirtyRef = React.useRef(false);
  const scopeKey = `${tenantId}:${storeId}`;
  const activeScopeRef = React.useRef(scopeKey);
  activeScopeRef.current = scopeKey;

  const alertControllerRef = React.useRef<OrderAlertController | null>(null);
  if (!alertControllerRef.current) {
    alertControllerRef.current = new OrderAlertController();
  }

  React.useEffect(() => {
    const controller = alertControllerRef.current;
    return () => {
      abortControllerRef.current?.abort();
      controller?.dispose();
    };
  }, []);

  React.useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  React.useEffect(() => {
    if (open) {
      setBrowserPerm(getBrowserNotificationPermission());
    }
  }, [open]);

  // Reset limpo ao trocar de empresa ou loja: evita mistura de histórico ou disparo sonoro no baseline
  React.useEffect(() => {
    generationRef.current += 1;
    abortControllerRef.current?.abort();
    inFlightRef.current = false;
    lastPollStartedAtRef.current = 0;
    seenIdsRef.current = null;
    prevServerPrefsJsonRef.current = '';
    setItems([]);
    setUnreadCount(0);
    setInboxPendingCount(0);
    setInboxHistoryCount(0);
    setTotalMatchingCount(0);
    setInboxView('pending');
    setModuleFilter('all');
    setPageLimit(25);
    setStoreAlertSettings(DEFAULT_STORE_ALERT_SETTINGS);
    setStoreAlertDraft(DEFAULT_STORE_ALERT_SETTINGS);
    setError('');
    setFeedback('');
    setOpen(false);
    setPrefsOpen(false);

    if (!enabled) {
      alertControllerRef.current?.disable();
      setPreferences(DEFAULT_USER_OPERATIONAL_ALERT_PREFERENCES);
      setAudioState(alertControllerRef.current?.getAudioState() ?? 'off');
      return;
    }

    const cached = loadCachedOperationalAlertPreferences({ userId, tenantId, storeId });
    setPreferences(cached);
    setPrefsDraft(cached);
    const nextAudioState = alertControllerRef.current!.syncOperationalPreferences(cached);
    setAudioState(nextAudioState);
  }, [enabled, tenantId, storeId, userId, scopeKey]);

  // Liberação de áudio após primeiro gesto quando o navegador iniciou bloqueado
  React.useEffect(() => {
    const controller = alertControllerRef.current;
    if (!controller || !preferences.soundEnabled || audioState !== 'blocked') return;
    return controller.attachGestureUnlock((nextState) => {
      setAudioState(nextState);
    });
  }, [preferences.soundEnabled, audioState]);

  // Escuta sincronização de preferências vindas da Central de Pedidos ou de outras ações
  React.useEffect(() => {
    const onPrefsEvent = (event: Event) => {
      const detail = (event as CustomEvent<OperationalAlertPrefsSyncPayload>).detail;
      if (!detail || detail.tenantId !== tenantId || detail.storeId !== storeId) return;
      const normalized = normalizeUserOperationalAlertPreferences(detail.preferences);
      setPreferences(normalized);
      setPrefsDraft(normalized);
      saveCachedOperationalAlertPreferences({ userId, tenantId, storeId }, normalized);
      const nextAudioState = alertControllerRef.current?.syncOperationalPreferences(normalized) ?? 'off';
      setAudioState(nextAudioState);
    };
    window.addEventListener(OPERATIONAL_ALERT_PREFS_EVENT, onPrefsEvent);
    return () => window.removeEventListener(OPERATIONAL_ALERT_PREFS_EVENT, onPrefsEvent);
  }, [tenantId, storeId, userId]);

  const canAcknowledgeItem = React.useCallback(
    (item: OperationalNotificationRecord): boolean => {
      if (item.eventType === 'integration.degraded' || item.eventType === 'integration.recovered') {
        return canIntegrationsView;
      }
      if (item.eventType.startsWith('inventory.')) {
        return canInventoryView;
      }
      if (item.eventType === 'printing.job_failed') {
        return canPrintingView || canUpdateOrders;
      }
      if (item.eventType === 'courier.arrived_at_store') {
        return role !== 'kitchen' && role !== 'driver' && canUpdateOrders;
      }
      return role !== 'driver' && canUpdateOrders;
    },
    [canIntegrationsView, canInventoryView, canPrintingView, canUpdateOrders, role],
  );

  const fetchNotifications = React.useCallback(
    async (silent = false, options?: { isVisibilityReturnCatchUp?: boolean }) => {
      if (!enabled) return;
      if (silent && inFlightRef.current) return;

      lastPollStartedAtRef.current = Date.now();
      const capturedScope = `${tenantId}:${storeId}`;
      const gen = ++generationRef.current;
      if (!silent) {
        abortControllerRef.current?.abort();
        setLoading(true);
      }
      const abort = new AbortController();
      abortControllerRef.current = abort;
      inFlightRef.current = true;

      try {
        const params = new URLSearchParams({
          view: inboxView,
          limit: String(pageLimit),
          offset: '0',
        });
        if (moduleFilter !== 'all') {
          params.set('module', moduleFilter);
        }
        const res = await apiClient<OperationalNotificationsFeedResponse>(
          `/notifications?${params.toString()}`,
          { tenantId, storeId, signal: abort.signal },
        );
        if (gen !== generationRef.current || activeScopeRef.current !== capturedScope) return;

        const nextItems = Array.isArray(res.items) ? res.items : [];
        const realtimeList =
          Array.isArray(res.realtimeEvents) && res.realtimeEvents.length > 0
            ? res.realtimeEvents
            : nextItems;
        const normalizedPrefs = normalizeUserOperationalAlertPreferences(res.preferences);
        const serverJson = JSON.stringify(normalizedPrefs);
        const isFirstServerPollForScope = prevServerPrefsJsonRef.current === '';
        const serverChanged = !isFirstServerPollForScope && prevServerPrefsJsonRef.current !== serverJson;
        prevServerPrefsJsonRef.current = serverJson;

        const orderPrefsKey = getOrderPrefsStorageKey({ userId, tenantId, storeId });
        let hasLocalOrderPrefs = false;
        if (orderPrefsKey && typeof window !== 'undefined') {
          try {
            hasLocalOrderPrefs = window.localStorage.getItem(orderPrefsKey) !== null;
          } catch {
            hasLocalOrderPrefs = false;
          }
        }

        const localOrderPrefs = loadOrderCenterPreferences({ userId, tenantId, storeId });
        const preserveLocalOrderSound = isFirstServerPollForScope && hasLocalOrderPrefs && !serverChanged;
        const mergedPrefs = preserveLocalOrderSound
          ? normalizeUserOperationalAlertPreferences({
              ...normalizedPrefs,
              soundEnabled: localOrderPrefs.soundEnabled,
              soundVolume: localOrderPrefs.soundVolume,
            })
          : normalizedPrefs;
        setPreferences(mergedPrefs);
        saveCachedOperationalAlertPreferences({ userId, tenantId, storeId }, mergedPrefs);
        if (!preserveLocalOrderSound && (serverChanged || !hasLocalOrderPrefs)) {
          saveOrderCenterPreferences(
            { userId, tenantId, storeId },
            {
              soundEnabled: mergedPrefs.soundEnabled,
              soundVolume: mergedPrefs.soundVolume,
            },
          );
          emitOperationalAlertPrefsUpdated({
            tenantId,
            storeId,
            userId,
            preferences: mergedPrefs,
          });
        }
        const controller = alertControllerRef.current!;
        const syncedState = controller.syncOperationalPreferences(mergedPrefs);
        setAudioState(syncedState);

        // Interrompe repetição de pedidos já aceitos/resolvidos/reconhecidos na loja
        const activePendingNewOrderIds = realtimeList
          .filter(
            (n) =>
              n.eventType === 'order.created' &&
              n.operationalState === 'active' &&
              n.orderId,
          )
          .map((n) => n.orderId!);
        controller.reconcileActiveOrderRepeats(activePendingNewOrderIds);

        const { nextSeenIds, newlyArrived, isInitialLoad } = detectNewOperationalNotifications(
          seenIdsRef.current,
          realtimeList,
        );
        seenIdsRef.current = nextSeenIds;

        if (!isInitialLoad && newlyArrived.length > 0) {
          for (const arrived of newlyArrived) {
            const alertRes = await controller.playOperationalNotificationAlert(arrived, {
              tenantId,
              storeId,
            });
            setAudioState(alertRes.state);

            const currentPermission = getBrowserNotificationPermission();
            setBrowserPerm(currentPermission);
            const documentHidden =
              typeof document !== 'undefined' ? Boolean(document.hidden) : false;

            if (
              shouldEmitNativeBrowserNotification({
                preferences: mergedPrefs,
                notificationPermission: currentPermission,
                documentHidden,
                isVisibilityReturnCatchUp: options?.isVisibilityReturnCatchUp,
                nowMs: Date.now(),
              })
            ) {
              const browserDedupeKey = `browser-notif:${tenantId}:${storeId}:${arrived.dedupeScopeKey ?? arrived.id}`;
              if (claimBrowserNotificationDedupeKey(browserDedupeKey)) {
                const emitRes = await showNativeBrowserNotification({
                  title: arrived.title,
                  body: arrived.message,
                  tag: arrived.dedupeScopeKey ?? arrived.id,
                  targetPath: arrived.targetPath || '/orders',
                  onNavigate: (nextPath) => router.push(nextPath),
                });
                if (!emitRes.shown && emitRes.errorMessage) {
                  setFeedback(emitRes.errorMessage);
                }
              }
            }
          }
        }

        setItems(nextItems);
        setUnreadCount(Number(res.unreadCount ?? 0));
        setInboxPendingCount(Number(res.inboxPendingCount ?? res.activeActionableCount ?? 0));
        setInboxHistoryCount(Number(res.inboxHistoryCount ?? 0));
        setTotalMatchingCount(Number(res.totalMatchingCount ?? nextItems.length));
        setError('');
      } catch (caught) {
        if ((caught as { name?: string })?.name === 'AbortError') return;
        if (gen !== generationRef.current || activeScopeRef.current !== capturedScope) return;
        setError(caught instanceof Error ? caught.message : 'Não foi possível carregar os alertas.');
      } finally {
        if (abortControllerRef.current === abort) {
          inFlightRef.current = false;
        }
        if (gen === generationRef.current && activeScopeRef.current === capturedScope) {
          setLoading(false);
        }
      }
    },
    [enabled, tenantId, storeId, userId, router, inboxView, moduleFilter, pageLimit],
  );

  React.useEffect(() => {
    if (!enabled) return;
    void fetchNotifications(false);
  }, [enabled, fetchNotifications]);

  React.useEffect(() => {
    if (!enabled) return;
    const interval = setInterval(() => {
      const now = Date.now();
      const decision = getNotificationPollDecision({
        documentHidden: typeof document !== 'undefined' ? Boolean(document.hidden) : false,
        elapsedSinceLastPollMs: now - lastPollStartedAtRef.current,
        preferences: prefsRef.current,
        notificationPermission: getBrowserNotificationPermission(),
        nowMs: now,
      });
      if (decision.shouldPoll) {
        void fetchNotifications(true);
      }
    }, VISIBLE_NOTIFICATION_POLL_INTERVAL_MS);

    const onVisible = () => {
      setBrowserPerm(getBrowserNotificationPermission());
      if (!document.hidden) {
        void fetchNotifications(true, { isVisibilityReturnCatchUp: true });
      }
    };
    const onOnline = () => {
      void fetchNotifications(true);
    };
    const onRefreshRequested = () => {
      void fetchNotifications(true);
    };

    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    window.addEventListener(OPERATIONAL_NOTIFICATIONS_REFRESH_EVENT, onRefreshRequested);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
      window.removeEventListener(OPERATIONAL_NOTIFICATIONS_REFRESH_EVENT, onRefreshRequested);
    };
  }, [enabled, fetchNotifications]);

  // Fecha popover ao clicar fora ou apertar Escape (sem fechar enquanto o modal de preferências estiver aberto)
  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !prefsOpen) {
        setOpen(false);
      }
    };
    const onPointerDown = (event: MouseEvent) => {
      if (prefsOpen) return;
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open, prefsOpen]);

  const persistPreferences = React.useCallback(
    async (nextPartial: Partial<UserOperationalAlertPreferences>, successMessage?: string) => {
      if (!tenantId || !storeId) return null;
      const updated = await apiClient<UserOperationalAlertPreferences>('/notifications/preferences', {
        method: 'PUT',
        tenantId,
        storeId,
        body: JSON.stringify(nextPartial),
      });
      const normalized = normalizeUserOperationalAlertPreferences(updated);
      prevServerPrefsJsonRef.current = JSON.stringify(normalized);
      setPreferences(normalized);
      setPrefsDraft(normalized);
      saveCachedOperationalAlertPreferences({ userId, tenantId, storeId }, normalized);
      saveOrderCenterPreferences(
        { userId, tenantId, storeId },
        {
          soundEnabled: normalized.soundEnabled,
          soundVolume: normalized.soundVolume,
        },
      );
      const nextAudioState = alertControllerRef.current!.syncOperationalPreferences(normalized);
      setAudioState(nextAudioState);
      emitOperationalAlertPrefsUpdated({
        tenantId,
        storeId,
        userId,
        preferences: normalized,
      });
      if (successMessage) {
        setFeedback(successMessage);
      }
      return normalized;
    },
    [tenantId, storeId, userId],
  );

  const handleQuickEnableAudio = async () => {
    const controller = alertControllerRef.current!;
    const result = await controller.enableFromGesture(true);
    setAudioState(result.state);
    if (!result.enabled) {
      setFeedback(result.message ?? 'Não foi possível ativar o áudio neste navegador.');
      return;
    }
    try {
      await persistPreferences(
        { soundEnabled: true },
        result.state === 'blocked'
          ? 'Alertas sonoros ativados. Clique em "Liberar áudio" para concluir o desbloqueio.'
          : 'Alertas sonoros ativados para esta loja.',
      );
    } catch (caught) {
      setFeedback(caught instanceof Error ? caught.message : 'Falha ao salvar preferência de som.');
    }
  };

  const handleUnlockAudio = async () => {
    const res = await alertControllerRef.current!.unlockFromGesture(true);
    setAudioState(res.state);
    setFeedback(res.unlocked ? 'Áudio liberado neste navegador.' : res.message ?? 'Áudio ainda bloqueado.');
  };

  const handleToggleSnooze15Min = async () => {
    setBulkBusy(true);
    setFeedback('');
    try {
      const snoozed = isAlertSnoozed(preferences.snoozedUntil, Date.now());
      const nextUntil = snoozed ? null : new Date(Date.now() + 15 * 60 * 1000).toISOString();
      await persistPreferences(
        { snoozedUntil: nextUntil },
        nextUntil ? 'Alertas sonoros silenciados por 15 minutos.' : 'Alertas reativados.',
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Não foi possível atualizar o silenciamento.');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleMarkAllRead = async () => {
    if (unreadCount === 0 || bulkBusy) return;
    setBulkBusy(true);
    setError('');
    try {
      await apiClient('/notifications/read-all', {
        method: 'POST',
        tenantId,
        storeId,
      });
      const nowIso = new Date().toISOString();
      setItems((prev) =>
        prev.map((item) => (item.isRead ? item : { ...item, isRead: true, readAt: nowIso })),
      );
      setUnreadCount(0);
      setFeedback('Todas as notificações visíveis foram marcadas como lidas.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Não foi possível marcar todas como lidas.');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleMarkRead = async (item: OperationalNotificationRecord) => {
    if (item.isRead) return;
    setBusyActionId(item.id);
    try {
      const res = await apiClient<{ id: string; isRead: boolean; readAt: string }>(
        `/notifications/${item.id}/read`,
        {
          method: 'POST',
          tenantId,
          storeId,
        },
      );
      setItems((prev) =>
        prev.map((row) =>
          row.id === item.id ? { ...row, isRead: true, readAt: res.readAt } : row,
        ),
      );
      setUnreadCount((prev) => Math.max(0, prev - 1));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Falha ao marcar notificação como lida.');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleAcknowledge = async (item: OperationalNotificationRecord) => {
    setBusyActionId(item.id);
    setError('');
    try {
      const updated = await apiClient<OperationalNotificationRecord>(
        `/notifications/${item.id}/acknowledge`,
        {
          method: 'POST',
          tenantId,
          storeId,
        },
      );
      if (item.orderId) {
        alertControllerRef.current?.stopOrderRepeat(item.orderId);
      }
      setItems((prev) => prev.map((row) => (row.id === item.id ? updated : row)));
      if (!item.isRead) {
        setUnreadCount((prev) => Math.max(0, prev - 1));
      }
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Não foi possível confirmar ciência deste alerta.',
      );
    } finally {
      setBusyActionId(null);
    }
  };

  const handleOpenNotificationTarget = async (item: OperationalNotificationRecord) => {
    if (!item.isRead) {
      void handleMarkRead(item);
    }
    setOpen(false);
    if (item.orderId) {
      alertControllerRef.current?.stopOrderRepeat(item.orderId);
      const orderUrl = `/orders?orderId=${encodeURIComponent(item.orderId)}`;
      if (pathname === '/orders') {
        router.replace(orderUrl, { scroll: false });
        emitOpenOrderDetailRequest({ orderId: item.orderId, tenantId, storeId });
      } else {
        router.push(orderUrl);
      }
      return;
    }
    router.push(item.targetPath || '/orders');
  };

  const updateStoreAlertDraft = (
    updater: (prev: StoreOperationalAlertSettings) => StoreOperationalAlertSettings,
  ) => {
    storeDraftDirtyRef.current = true;
    setStoreAlertDraft(updater);
  };

  const openPreferencesModal = () => {
    storeDraftDirtyRef.current = false;
    setPrefsDraft({ ...preferences });
    setStoreAlertDraft({ ...storeAlertSettings });
    setBrowserPerm(getBrowserNotificationPermission());
    setPrefsOpen(true);
    if (tenantId && storeId) {
      void apiClient<StoreOperationalAlertSettings>('/notifications/store-settings', {
        tenantId,
        storeId,
      })
        .then((res) => {
          setStoreAlertSettings(res);
          if (!storeDraftDirtyRef.current) {
            setStoreAlertDraft(res);
          }
        })
        .catch(() => {
          // Mantém valores atuais caso loja ainda esteja carregando
        });
    }
  };

  const handleSavePreferences = async (event: React.FormEvent) => {
    event.preventDefault();
    setSavingPrefs(true);
    setError('');
    try {
      await persistPreferences(prefsDraft, 'Preferências de alerta salvas.');
      if (canStoreSettings && tenantId && storeId) {
        const updatedStore = await apiClient<StoreOperationalAlertSettings>(
          '/notifications/store-settings',
          {
            method: 'PUT',
            tenantId,
            storeId,
            body: JSON.stringify({
              acceptanceDelayMinutes: storeAlertDraft.acceptanceDelayMinutes,
              courierPickupDelayMinutes: storeAlertDraft.courierPickupDelayMinutes,
              preparationDelayToleranceMinutes: storeAlertDraft.preparationDelayToleranceMinutes,
              defaultPreparationMinutes: storeAlertDraft.defaultPreparationMinutes,
              inventoryAlertsEnabled: storeAlertDraft.inventoryAlertsEnabled,
              delayAlertsEnabled: storeAlertDraft.delayAlertsEnabled,
              printingAlertsEnabled: storeAlertDraft.printingAlertsEnabled,
              marginAlertsEnabled: Boolean(storeAlertDraft.marginAlertsEnabled),
              marginAlertToleranceBps: storeAlertDraft.marginAlertToleranceBps ?? 200,
            }),
          },
        );
        setStoreAlertSettings(updatedStore);
        setStoreAlertDraft(updatedStore);
        storeDraftDirtyRef.current = false;
        void fetchNotifications(true);
      }
      setPrefsOpen(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Não foi possível salvar preferências.');
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleRequestDeviceNotificationPermission = async () => {
    const capability = getBrowserNotificationCapability();
    if (!capability.supported) {
      setBrowserPerm('unsupported');
      setFeedback('Notificações nativas não são suportadas neste navegador.');
      return;
    }
    if (capability.permission === 'denied') {
      setBrowserPerm('denied');
      setFeedback(
        'Notificações bloqueadas neste navegador. Libere a permissão nas configurações do site.',
      );
      return;
    }
    try {
      const permission =
        Notification.permission === 'granted'
          ? 'granted'
          : await Notification.requestPermission();
      setBrowserPerm(permission);
      if (permission === 'granted') {
        await ensureNotificationServiceWorkerRegistration();
        setPrefsDraft((prev) => ({ ...prev, browserNotificationsEnabled: true }));
        if (!preferences.browserNotificationsEnabled) {
          await persistPreferences(
            { browserNotificationsEnabled: true },
            'Notificações autorizadas neste aparelho e ativadas na conta.',
          );
        } else {
          setFeedback('Notificações autorizadas neste aparelho.');
        }
      } else if (permission === 'denied') {
        setFeedback(
          'Permissão bloqueada neste aparelho. A preferência da sua conta foi preservada para outros dispositivos.',
        );
      }
    } catch (caught) {
      setFeedback(
        caught instanceof Error
          ? caught.message
          : 'Não foi possível solicitar permissão de notificação neste aparelho.',
      );
    }
  };

  const handleToggleAccountBrowserNotifications = () => {
    setPrefsDraft((prev) => ({
      ...prev,
      browserNotificationsEnabled: !prev.browserNotificationsEnabled,
    }));
  };

  if (!enabled) return null;

  const snoozed = isAlertSnoozed(preferences.snoozedUntil, nowMs);
  const filteredItems = items.filter((item) => {
    if (filter === 'unread') return !item.isRead;
    if (filter === 'critical') {
      return (
        item.priority === 'critical' ||
        item.priority === 'high' ||
        (item.requiresAcknowledgment && item.operationalState === 'active')
      );
    }
    return true;
  });

  const badgeCount = inboxPendingCount;
  const badgeText = badgeCount > 99 ? '99+' : badgeCount > 9 ? `${badgeCount}` : String(badgeCount);

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        data-testid="notification-center-trigger"
        aria-label={
          badgeCount > 0
            ? `Notificações operacionais (${badgeCount} pendências ativas)`
            : 'Notificações operacionais'
        }
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) void fetchNotifications(true);
        }}
        className={cn(
          'relative grid h-9 w-9 place-items-center rounded-lg border border-border bg-card text-foreground transition-colors hover:bg-muted',
          open && 'border-primary/50 bg-primary/10 text-primary',
        )}
      >
        {snoozed ? (
          <BellOff className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
        ) : (
          <Bell className="h-4 w-4" aria-hidden="true" />
        )}
        {badgeCount > 0 && (
          <span
            data-testid="notification-unread-badge"
            className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold leading-none text-white shadow-sm"
          >
            {badgeText}
          </span>
        )}
        {badgeCount === 0 && unreadCount > 0 && !snoozed && (
          <span
            aria-hidden="true"
            className="absolute right-1 top-1 h-2 w-2 rounded-full bg-amber-500"
          />
        )}
      </button>

      {open && (
        <>
          <div
            aria-hidden="true"
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-40 bg-black/40 sm:hidden"
          />
          <section
            role="dialog"
            aria-label="Central de notificações operacionais"
            data-testid="notification-center-panel"
            className="fixed inset-x-0 bottom-0 z-50 flex max-h-[82vh] w-full flex-col rounded-t-2xl border-t border-border bg-popover text-popover-foreground shadow-2xl sm:absolute sm:inset-auto sm:right-0 sm:top-11 sm:max-h-[min(80vh,620px)] sm:w-[420px] sm:max-w-[calc(100vw-1.5rem)] sm:rounded-2xl sm:border"
          >
            <div className="flex items-start justify-between gap-2 border-b border-border px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-semibold text-foreground">Central de Alertas</h2>
                  {inboxPendingCount > 0 && (
                    <Badge
                      variant="outline"
                      className="border-amber-500/40 bg-amber-500/15 text-[10px] text-amber-800 dark:text-amber-300"
                    >
                      {inboxPendingCount} pendência{inboxPendingCount > 1 ? 's' : ''}
                    </Badge>
                  )}
                </div>
                <p className="truncate text-xs text-muted-foreground">
                  {inboxPendingCount > 0
                    ? `${unreadCount} não lida${unreadCount === 1 ? '' : 's'} neste recorte`
                    : 'Nenhuma pendência operacional aberta nesta loja'}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label="Atualizar alertas"
                  onClick={() => void fetchNotifications(false)}
                  className="h-8 w-8 p-0"
                >
                  <RefreshCw className={cn('h-4 w-4', loading && 'animate-spin')} />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  data-testid="notification-prefs-open"
                  aria-label="Configurar preferências de alerta"
                  onClick={openPreferencesModal}
                  className="h-8 w-8 p-0"
                >
                  <SlidersHorizontal className="h-4 w-4" />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label="Fechar central de alertas"
                  onClick={() => setOpen(false)}
                  className="h-8 w-8 p-0"
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
            </div>

            <div className="space-y-2 border-b border-border bg-muted/40 px-4 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    data-testid="notification-view-pending"
                    onClick={() => {
                      setInboxView('pending');
                      setPageLimit(25);
                    }}
                    className={cn(
                      'rounded-md px-2.5 py-1 text-xs font-semibold transition-colors',
                      inboxView === 'pending'
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                    )}
                  >
                    Pendências ({inboxPendingCount})
                  </button>
                  <button
                    type="button"
                    data-testid="notification-view-history"
                    onClick={() => {
                      setInboxView('history');
                      setPageLimit(25);
                    }}
                    className={cn(
                      'rounded-md px-2.5 py-1 text-xs font-semibold transition-colors',
                      inboxView === 'history'
                        ? 'bg-primary text-primary-foreground'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                    )}
                  >
                    Histórico ({inboxHistoryCount})
                  </button>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant={snoozed ? 'secondary' : 'outline'}
                    data-testid="notification-snooze-toggle"
                    disabled={bulkBusy}
                    onClick={() => void handleToggleSnooze15Min()}
                    className="h-7 px-2 text-xs"
                  >
                    {snoozed ? (
                      <>
                        <Volume2 className="mr-1 h-3.5 w-3.5" />
                        Reativar
                      </>
                    ) : (
                      <>
                        <Clock className="mr-1 h-3.5 w-3.5" />
                        Silenciar 15 min
                      </>
                    )}
                  </Button>
                  {unreadCount > 0 && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      data-testid="notification-mark-all-read"
                      disabled={bulkBusy}
                      onClick={() => void handleMarkAllRead()}
                      className="h-7 px-2 text-xs"
                    >
                      <CheckCheck className="mr-1 h-3.5 w-3.5" />
                      Ler todas
                    </Button>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {(
                    [
                      { id: 'all', label: 'Todos módulos' },
                      { id: 'orders', label: 'Pedidos' },
                      ...(canInventoryView
                        ? [
                            { id: 'inventory', label: 'Estoque' },
                            { id: 'pricing', label: 'Precificação' },
                          ]
                        : []),
                      ...(canIntegrationsView ? [{ id: 'integrations', label: 'Integrações' }] : []),
                      ...(canPrintingView ? [{ id: 'printing', label: 'Impressão' }] : []),
                    ] as const
                  ).map((mod) => (
                    <button
                      key={mod.id}
                      type="button"
                      data-testid={`notification-module-${mod.id}`}
                      onClick={() => {
                        setModuleFilter(mod.id as ModuleFilter);
                        setPageLimit(25);
                      }}
                      className={cn(
                        'rounded border px-2 py-0.5 text-[11px] font-medium transition-colors',
                        moduleFilter === mod.id
                          ? 'border-primary/50 bg-primary/15 text-primary'
                          : 'border-border bg-background/60 text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {mod.label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1">
                  {(
                    [
                      { id: 'all', label: 'Todas' },
                      { id: 'unread', label: 'Não lidas' },
                      { id: 'critical', label: 'Críticas' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      data-testid={`notification-filter-${tab.id}`}
                      onClick={() => setFilter(tab.id)}
                      className={cn(
                        'rounded px-2 py-0.5 text-[11px] font-medium transition-colors',
                        filter === tab.id
                          ? 'bg-foreground text-background'
                          : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                      )}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {snoozed && (
              <div className="flex items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-900 dark:text-amber-200">
                <span>
                  Alertas silenciados até{' '}
                  {new Date(preferences.snoozedUntil!).toLocaleTimeString('pt-BR', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
                <button
                  type="button"
                  onClick={() => void handleToggleSnooze15Min()}
                  className="font-semibold underline"
                >
                  Reativar
                </button>
              </div>
            )}

            {preferences.browserNotificationsEnabled && browserPerm === 'default' && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-900 dark:text-amber-200">
                <span className="min-w-0 flex-1">
                  Alertas ativos na conta, mas este aparelho ainda não foi autorizado.
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="notification-drawer-device-allow"
                  onClick={() => void handleRequestDeviceNotificationPermission()}
                  className="h-7 shrink-0 px-2 text-xs"
                >
                  Permitir notificações neste aparelho
                </Button>
              </div>
            )}

            {!snoozed && preferences.soundEnabled && audioState === 'blocked' && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-900 dark:text-rose-200">
                <span className="min-w-0 flex-1">
                  Áudio bloqueado pelo navegador. Toque para liberar neste aparelho.
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  data-testid="notification-audio-unlock"
                  onClick={() => void handleUnlockAudio()}
                  className="h-7 shrink-0 px-2 text-xs"
                >
                  Ativar som neste aparelho
                </Button>
              </div>
            )}

            {!snoozed && !preferences.soundEnabled && !preferences.voiceEnabled && (
              <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/20 px-4 py-2 text-xs text-muted-foreground">
                <span>Som e voz estão desligados nesta loja.</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="notification-audio-quick-enable"
                  onClick={() => void handleQuickEnableAudio()}
                  className="h-7 px-2 text-xs"
                >
                  <Volume2 className="mr-1 h-3.5 w-3.5" />
                  Ativar som
                </Button>
              </div>
            )}

            {(error || feedback) && (
              <div
                className={cn(
                  'border-b px-4 py-2 text-xs',
                  error
                    ? 'border-rose-500/30 bg-rose-500/10 text-rose-800 dark:text-rose-200'
                    : 'border-border bg-muted/40 text-foreground',
                )}
              >
                {error || feedback}
              </div>
            )}

            <div
              data-testid="notification-feed-list"
              className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3"
            >
              {filteredItems.length === 0 ? (
                <div className="py-6">
                  <EmptyState
                    icon={AlertTriangle}
                    title="Nenhum alerta neste filtro"
                    description={
                      filter === 'all'
                        ? 'Novos pedidos, chegadas de entregador e avisos de integração aparecerão aqui.'
                        : 'Altere o filtro acima para ver outros alertas recentes.'
                    }
                  />
                </div>
              ) : (
                filteredItems.map((item) => {
                  const busy = busyActionId === item.id;
                  const eventLabel =
                    OPERATIONAL_NOTIFICATION_EVENT_LABELS[item.eventType] ?? item.eventType;
                  return (
                    <article
                      key={item.id}
                      data-testid={`notification-item-${item.id}`}
                      data-event-type={item.eventType}
                      data-unread={item.isRead ? 'false' : 'true'}
                      className={cn(
                        'rounded-xl border p-3 transition-colors',
                        getPriorityToneClasses(item.priority, !item.isRead),
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          {!item.isRead && (
                            <span
                              aria-label="Não lida"
                              className="h-2 w-2 shrink-0 rounded-full bg-primary"
                            />
                          )}
                          <span className="rounded-md border border-border bg-background/80 px-1.5 py-0.5 text-[11px] font-medium text-foreground">
                            {eventLabel}
                          </span>
                          <span
                            className={cn(
                              'rounded-md border px-1.5 py-0.5 text-[11px] font-medium',
                              getOriginBadgeClasses(item.origin),
                            )}
                          >
                            {formatOriginLabel(item.origin)}
                          </span>
                          {item.acknowledgedAt && (
                            <Badge variant="success" className="text-[10px]">
                              Confirmado
                            </Badge>
                          )}
                          {!item.acknowledgedAt && item.operationalState === 'resolved' && (
                            <Badge variant="secondary" className="text-[10px]">
                              Resolvido
                            </Badge>
                          )}
                        </div>
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          {formatNotificationTime(item.occurredAt, nowMs)}
                        </span>
                      </div>

                      <h3 className="mt-1.5 text-sm font-semibold text-foreground">{item.title}</h3>
                      <p className="mt-0.5 text-xs text-muted-foreground">{item.message}</p>

                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                        {item.orderId ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="primary"
                            data-testid={`notification-open-order-${item.orderId}`}
                            disabled={busy}
                            onClick={() => void handleOpenNotificationTarget(item)}
                            className="h-7 px-2.5 text-xs"
                          >
                            <ExternalLink className="mr-1 h-3.5 w-3.5" />
                            Abrir pedido
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            data-testid={`notification-open-target-${item.id}`}
                            disabled={busy}
                            onClick={() => void handleOpenNotificationTarget(item)}
                            className="h-7 px-2.5 text-xs"
                          >
                            <ExternalLink className="mr-1 h-3.5 w-3.5" />
                            {item.eventType.startsWith('inventory.')
                              ? item.eventType === 'inventory.production_needed'
                                ? 'Ir para produção'
                                : 'Ver reposição'
                              : item.eventType === 'printing.job_failed'
                                ? 'Ver impressão'
                                : 'Ver integração'}
                          </Button>
                        )}

                        {item.requiresAcknowledgment &&
                          item.operationalState === 'active' &&
                          canAcknowledgeItem(item) && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              data-testid={`notification-ack-${item.id}`}
                              disabled={busy}
                              onClick={() => void handleAcknowledge(item)}
                              className="h-7 px-2.5 text-xs"
                            >
                              <Check className="mr-1 h-3.5 w-3.5" />
                              Confirmar ciência
                            </Button>
                          )}

                        {!item.isRead && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            data-testid={`notification-read-${item.id}`}
                            disabled={busy}
                            onClick={() => void handleMarkRead(item)}
                            className="h-7 px-2 text-xs text-muted-foreground"
                          >
                            Marcar lida
                          </Button>
                        )}
                      </div>
                    </article>
                  );
                })
              )}
              {totalMatchingCount > items.length && pageLimit < 100 && (
                <div className="pt-2 text-center">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="notification-load-more"
                    onClick={() => setPageLimit((prev) => Math.min(100, prev + 25))}
                    className="h-7 text-xs"
                  >
                    Carregar mais ({items.length} de {totalMatchingCount})
                  </Button>
                </div>
              )}
            </div>
          </section>
        </>
      )}

      <ModalForm
        open={prefsOpen}
        onOpenChange={setPrefsOpen}
        title="Preferências de alertas operacionais"
        description="Personalize os sons, voz e repetições para esta loja no seu usuário."
        submitLabel="Salvar preferências"
        isLoading={savingPrefs}
        maxWidth="lg"
        disableDirtyGuard
        onSubmit={handleSavePreferences}
      >
        <div data-testid="notification-prefs-modal" className="space-y-5 text-sm">
          <section className="space-y-3 rounded-xl border border-border bg-muted/20 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex cursor-pointer items-center gap-2 font-medium text-foreground">
                <input
                  type="checkbox"
                  data-testid="prefs-sound-enabled"
                  checked={prefsDraft.soundEnabled}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setPrefsDraft((prev) => ({ ...prev, soundEnabled: checked }));
                    if (checked) {
                      void alertControllerRef.current?.enableFromGesture(false).then((res) => {
                        setAudioState(res.state);
                      });
                    }
                  }}
                  className="h-4 w-4 rounded border-border accent-primary"
                />
                <span>Ativar alertas sonoros nesta loja</span>
              </label>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="notification-prefs-test-sound"
                onClick={() => {
                  alertControllerRef.current?.setVolume(prefsDraft.soundVolume);
                  void alertControllerRef.current?.testSound(prefsDraft.soundProfile, 'order.created');
                }}
              >
                <Volume2 className="mr-1.5 h-3.5 w-3.5" />
                Testar som
              </Button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="prefs-sound-profile" className="mb-1 block text-xs font-medium text-muted-foreground">
                  Perfil do toque
                </label>
                <select
                  id="prefs-sound-profile"
                  data-testid="prefs-sound-profile"
                  value={prefsDraft.soundProfile}
                  onChange={(e) =>
                    setPrefsDraft((prev) => ({
                      ...prev,
                      soundProfile: e.target.value as AlertSoundProfile,
                    }))
                  }
                  className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
                >
                  {ALERT_SOUND_PROFILES.map((profile) => (
                    <option key={profile} value={profile}>
                      {ALERT_SOUND_PROFILE_LABELS[profile]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="prefs-sound-volume" className="mb-1 block text-xs font-medium text-muted-foreground">
                  Volume do som ({Math.round(prefsDraft.soundVolume * 100)}%)
                </label>
                <input
                  id="prefs-sound-volume"
                  data-testid="prefs-sound-volume"
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={prefsDraft.soundVolume}
                  onChange={(e) =>
                    setPrefsDraft((prev) => ({
                      ...prev,
                      soundVolume: Number(e.target.value),
                    }))
                  }
                  className="mt-2 w-full cursor-pointer accent-primary"
                />
              </div>
            </div>
          </section>

          <section className="space-y-3 rounded-xl border border-border bg-muted/20 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex cursor-pointer items-center gap-2 font-medium text-foreground">
                <input
                  type="checkbox"
                  data-testid="prefs-voice-enabled"
                  checked={prefsDraft.voiceEnabled}
                  onChange={(e) =>
                    setPrefsDraft((prev) => ({ ...prev, voiceEnabled: e.target.checked }))
                  }
                  className="h-4 w-4 rounded border-border accent-primary"
                />
                <span>Anúncio por voz em português</span>
              </label>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="notification-prefs-test-voice"
                onClick={() => void alertControllerRef.current?.testVoice(prefsDraft.voiceVolume)}
              >
                Testar voz
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Lê apenas avisos curtos de operação (ex.: &ldquo;Novo pedido recebido&rdquo; ou &ldquo;Entregador da 99Food chegou&rdquo;), sem expor dados do cliente.
            </p>
            <div>
              <label htmlFor="prefs-voice-volume" className="mb-1 block text-xs font-medium text-muted-foreground">
                Volume da voz ({Math.round(prefsDraft.voiceVolume * 100)}%)
              </label>
              <input
                id="prefs-voice-volume"
                data-testid="prefs-voice-volume"
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={prefsDraft.voiceVolume}
                onChange={(e) =>
                  setPrefsDraft((prev) => ({
                    ...prev,
                    voiceVolume: Number(e.target.value),
                  }))
                }
                className="w-full cursor-pointer accent-primary"
              />
            </div>
          </section>

          <section className="space-y-2.5 rounded-xl border border-border bg-muted/20 p-3.5">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Modo de alerta por evento
            </p>
            <p className="text-xs text-muted-foreground">
              Defina som e voz de forma independente para cada categoria operacional.
            </p>
            <div className="space-y-2">
              {ALERT_EVENT_GROUPS.filter((group) => {
                if (group.moduleKey === 'deliveries') return false;
                if (group.moduleKey === 'inventory' || group.moduleKey === 'pricing') {
                  return canInventoryView;
                }
                return true;
              }).map((group) => {
                const primaryEvent = group.events[0]!;
                const currentMode = getEffectiveEventAlertMode(primaryEvent, prefsDraft);
                return (
                  <div
                    key={group.id}
                    className="flex flex-col gap-1.5 rounded-lg border border-border/70 bg-background/80 p-2.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">{group.label}</p>
                      <p className="text-xs text-muted-foreground">{group.description}</p>
                    </div>
                    <select
                      aria-label={`Modo de alerta para ${group.label}`}
                      value={currentMode}
                      onChange={(e) => {
                        const mode = e.target.value as AlertDeliveryMode;
                        setPrefsDraft((prev) => {
                          const nextModes = { ...(prev.eventModes ?? {}) };
                          for (const ev of group.events) {
                            nextModes[ev] = mode;
                          }
                          return { ...prev, eventModes: nextModes };
                        });
                      }}
                      className="h-9 shrink-0 rounded-md border border-input bg-background px-2.5 text-sm text-foreground"
                    >
                      {ALERT_DELIVERY_MODES.map((m) => (
                        <option key={m} value={m}>
                          {ALERT_DELIVERY_MODE_LABELS[m]}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="space-y-2.5 rounded-xl border border-border bg-muted/20 p-3.5">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Eventos que tocam alerta sonoro (compatibilidade)
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              {(
                [
                  { key: 'newOrderSoundEnabled', label: 'Novo pedido' },
                  { key: 'orderDelaySoundEnabled', label: 'Atraso de pedido / retirada' },
                  { key: 'printingFailedSoundEnabled', label: 'Falha na impressão' },
                  { key: 'courierArrivedSoundEnabled', label: 'Entregador chegou à loja' },
                  { key: 'orderReadySoundEnabled', label: 'Pedido pronto' },
                  { key: 'orderCanceledSoundEnabled', label: 'Pedido cancelado' },
                  { key: 'integrationDegradedSoundEnabled', label: 'Falha / recuperação de integração' },
                  ...(canInventoryView
                    ? ([
                        { key: 'inventorySoundEnabled', label: 'Alertas de estoque (opcional)' },
                        { key: 'pricingSoundEnabled', label: 'Alertas de margem / precificação (opcional)' },
                      ] as const)
                    : []),
                ] as const
              ).map((item) => (
                <label key={item.key} className="flex cursor-pointer items-center gap-2 text-sm text-foreground">
                  <input
                    type="checkbox"
                    checked={Boolean(prefsDraft[item.key])}
                    onChange={(e) =>
                      setPrefsDraft((prev) => ({ ...prev, [item.key]: e.target.checked }))
                    }
                    className="h-4 w-4 rounded border-border accent-primary"
                  />
                  <span>{item.label}</span>
                </label>
              ))}
            </div>
          </section>

          <section className="space-y-3 rounded-xl border border-border bg-muted/20 p-3.5">
            <label className="flex cursor-pointer items-center gap-2 font-medium text-foreground">
              <input
                type="checkbox"
                data-testid="prefs-repeat-enabled"
                checked={prefsDraft.repeatNewOrderUntilAccepted}
                onChange={(e) =>
                  setPrefsDraft((prev) => ({
                    ...prev,
                    repeatNewOrderUntilAccepted: e.target.checked,
                  }))
                }
                className="h-4 w-4 rounded border-border accent-primary"
              />
              <span>Repetir alerta para pedidos aguardando aceite</span>
            </label>

            {prefsDraft.repeatNewOrderUntilAccepted && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="prefs-repeat-interval" className="mb-1 block text-xs font-medium text-muted-foreground">
                    Repetir a cada
                  </label>
                  <select
                    id="prefs-repeat-interval"
                    value={prefsDraft.repeatIntervalSeconds}
                    onChange={(e) =>
                      setPrefsDraft((prev) => ({
                        ...prev,
                        repeatIntervalSeconds: Number(e.target.value),
                      }))
                    }
                    className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
                  >
                    <option value={15}>15 segundos</option>
                    <option value={25}>25 segundos</option>
                    <option value={45}>45 segundos</option>
                    <option value={60}>60 segundos</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="prefs-repeat-max" className="mb-1 block text-xs font-medium text-muted-foreground">
                    Limite de repetições
                  </label>
                  <select
                    id="prefs-repeat-max"
                    value={prefsDraft.maxRepeatCount}
                    onChange={(e) =>
                      setPrefsDraft((prev) => ({
                        ...prev,
                        maxRepeatCount: Number(e.target.value),
                      }))
                    }
                    className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
                  >
                    <option value={1}>1 repetição</option>
                    <option value={2}>2 repetições</option>
                    <option value={3}>3 repetições</option>
                    <option value={5}>5 repetições</option>
                  </select>
                </div>
              </div>
            )}

            {prefsDraft.soundEnabled && audioState === 'blocked' && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-900 dark:text-rose-200">
                <span className="min-w-0 flex-1">
                  Áudio bloqueado neste aparelho. O desbloqueio local não altera suas preferências em outros dispositivos.
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  data-testid="notification-prefs-audio-unlock"
                  onClick={() => void handleUnlockAudio()}
                  className="shrink-0"
                >
                  Ativar som neste aparelho
                </Button>
              </div>
            )}

            <div className="flex flex-col gap-2.5 border-t border-border pt-3">
              <div className="min-w-0">
                <p className="text-xs font-medium text-foreground">
                  Notificações do navegador (preferência da conta × permissão deste aparelho)
                </p>
                {(() => {
                  const deviceUiState = resolveDeviceNotificationUiState({
                    accountEnabled: prefsDraft.browserNotificationsEnabled,
                    permission: browserPerm,
                  });
                  if (deviceUiState === 'account_on_device_default') {
                    return (
                      <p className="mt-0.5 text-xs text-amber-700 dark:text-amber-300" data-testid="device-notif-status">
                        Ativado na conta, mas ainda sem permissão neste aparelho.
                      </p>
                    );
                  }
                  if (deviceUiState === 'granted_account_on') {
                    return (
                      <p className="mt-0.5 text-xs text-emerald-700 dark:text-emerald-300" data-testid="device-notif-status">
                        Permissão concedida neste aparelho (ativo na conta).
                      </p>
                    );
                  }
                  if (deviceUiState === 'granted_account_off') {
                    return (
                      <p className="mt-0.5 text-xs text-muted-foreground" data-testid="device-notif-status">
                        Permissão concedida neste aparelho, mas desativado nas preferências da conta.
                      </p>
                    );
                  }
                  if (deviceUiState === 'denied') {
                    return (
                      <p className="mt-0.5 text-xs text-rose-700 dark:text-rose-300" data-testid="device-notif-status">
                        Permissão bloqueada neste navegador. Abra as configurações do site (ícone de cadeado na barra de endereço) e permita Notificações.
                      </p>
                    );
                  }
                  if (deviceUiState === 'unsupported') {
                    return (
                      <p className="mt-0.5 text-xs text-muted-foreground" data-testid="device-notif-status">
                        Notificações nativas não são suportadas neste navegador (ou exigem instalar o app na tela inicial no iOS).
                      </p>
                    );
                  }
                  return (
                    <p className="mt-0.5 text-xs text-muted-foreground" data-testid="device-notif-status">
                      Não solicitada neste aparelho.
                    </p>
                  );
                })()}
                <p className="mt-1 text-[11px] text-muted-foreground">
                  Exibe alertas nativos com a aba em segundo plano ou ao retomar a visibilidade (requer ao menos uma aba aberta; não funciona com o navegador fechado).
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {(browserPerm === 'default' || browserPerm === 'granted') && (
                  <Button
                    type="button"
                    size="sm"
                    variant={browserPerm === 'default' ? 'primary' : 'outline'}
                    data-testid="notification-device-allow"
                    onClick={() => {
                      if (browserPerm === 'default') {
                        void handleRequestDeviceNotificationPermission();
                      } else {
                        handleToggleAccountBrowserNotifications();
                      }
                    }}
                  >
                    {browserPerm === 'default'
                      ? 'Permitir notificações neste aparelho'
                      : prefsDraft.browserNotificationsEnabled
                        ? 'Desativar na minha conta (todos os aparelhos)'
                        : 'Ativar avisos na minha conta'}
                  </Button>
                )}
                {browserPerm === 'default' && prefsDraft.browserNotificationsEnabled && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    data-testid="notification-account-toggle"
                    onClick={handleToggleAccountBrowserNotifications}
                  >
                    Desativar na minha conta (todos os aparelhos)
                  </Button>
                )}
              </div>
            </div>

            <WebPushPanel
              tenantId={tenantId}
              storeId={storeId}
              browserNotificationsEnabled={prefsDraft.browserNotificationsEnabled}
              onEnsureBrowserPreferenceEnabled={async () => {
                setPrefsDraft((prev) => ({ ...prev, browserNotificationsEnabled: true }));
                await persistPreferences(
                  { browserNotificationsEnabled: true },
                  'Preferência de notificações no navegador ativada.',
                );
              }}
            />

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
              <div className="text-xs text-muted-foreground">
                {isAlertSnoozed(prefsDraft.snoozedUntil, Date.now())
                  ? `Silenciado até ${new Date(prefsDraft.snoozedUntil!).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
                  : 'Alertas sonoros ativos (não silenciados)'}
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setPrefsDraft((prev) => ({
                      ...prev,
                      snoozedUntil: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
                    }))
                  }
                >
                  Silenciar 15 min
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setPrefsDraft((prev) => ({
                      ...prev,
                      snoozedUntil: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
                    }))
                  }
                >
                  Silenciar 1 h
                </Button>
                {prefsDraft.snoozedUntil && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setPrefsDraft((prev) => ({ ...prev, snoozedUntil: null }))}
                  >
                    Reativar
                  </Button>
                )}
              </div>
            </div>
          </section>

          {canStoreSettings && (
            <section
              data-testid="store-alert-thresholds-section"
              className="space-y-3 rounded-xl border border-border bg-muted/20 p-3.5"
            >
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  Limites operacionais de alertas desta loja
                </p>
                <p className="text-xs text-muted-foreground">
                  Configurações da unidade separadas das suas preferências pessoais de som. Pedidos anteriores à ativação não geram retroativo.
                </p>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="store-delay-accept" className="mb-1 block text-xs font-medium text-muted-foreground">
                    Aceite atrasado após (min)
                  </label>
                  <input
                    id="store-delay-accept"
                    type="number"
                    min={1}
                    max={120}
                    value={storeAlertDraft.acceptanceDelayMinutes}
                    onChange={(e) =>
                      updateStoreAlertDraft((p) => ({
                        ...p,
                        acceptanceDelayMinutes: Math.max(1, Math.min(120, Number(e.target.value) || 1)),
                      }))
                    }
                    className="w-full rounded-lg border border-border bg-card px-3 py-1.5 text-sm text-foreground"
                  />
                </div>
                <div>
                  <label htmlFor="store-delay-pickup" className="mb-1 block text-xs font-medium text-muted-foreground">
                    Aguardando retirada após (min)
                  </label>
                  <input
                    id="store-delay-pickup"
                    type="number"
                    min={1}
                    max={180}
                    value={storeAlertDraft.courierPickupDelayMinutes}
                    onChange={(e) =>
                      updateStoreAlertDraft((p) => ({
                        ...p,
                        courierPickupDelayMinutes: Math.max(1, Math.min(180, Number(e.target.value) || 1)),
                      }))
                    }
                    className="w-full rounded-lg border border-border bg-card px-3 py-1.5 text-sm text-foreground"
                  />
                </div>
                <div>
                  <label htmlFor="store-delay-prep-tol" className="mb-1 block text-xs font-medium text-muted-foreground">
                    Tolerância de preparo (min)
                  </label>
                  <input
                    id="store-delay-prep-tol"
                    type="number"
                    min={0}
                    max={120}
                    value={storeAlertDraft.preparationDelayToleranceMinutes}
                    onChange={(e) =>
                      updateStoreAlertDraft((p) => ({
                        ...p,
                        preparationDelayToleranceMinutes: Math.max(0, Math.min(120, Number(e.target.value) || 0)),
                      }))
                    }
                    className="w-full rounded-lg border border-border bg-card px-3 py-1.5 text-sm text-foreground"
                  />
                </div>
                <div>
                  <label htmlFor="store-delay-prep-default" className="mb-1 block text-xs font-medium text-muted-foreground">
                    Prazo padrão de preparo (min)
                  </label>
                  <input
                    id="store-delay-prep-default"
                    type="number"
                    min={5}
                    max={240}
                    value={storeAlertDraft.defaultPreparationMinutes}
                    onChange={(e) =>
                      updateStoreAlertDraft((p) => ({
                        ...p,
                        defaultPreparationMinutes: Math.max(5, Math.min(240, Number(e.target.value) || 5)),
                      }))
                    }
                    className="w-full rounded-lg border border-border bg-card px-3 py-1.5 text-sm text-foreground"
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-4 pt-1">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                  <input
                    type="checkbox"
                    checked={storeAlertDraft.delayAlertsEnabled}
                    onChange={(e) =>
                      updateStoreAlertDraft((p) => ({ ...p, delayAlertsEnabled: e.target.checked }))
                    }
                    className="h-4 w-4 rounded border-border accent-primary"
                  />
                  <span>Alertas de atraso de pedido</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                  <input
                    type="checkbox"
                    checked={storeAlertDraft.inventoryAlertsEnabled}
                    onChange={(e) =>
                      updateStoreAlertDraft((p) => ({ ...p, inventoryAlertsEnabled: e.target.checked }))
                    }
                    className="h-4 w-4 rounded border-border accent-primary"
                  />
                  <span>Alertas automáticos de estoque</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                  <input
                    type="checkbox"
                    checked={storeAlertDraft.printingAlertsEnabled}
                    onChange={(e) =>
                      updateStoreAlertDraft((p) => ({ ...p, printingAlertsEnabled: e.target.checked }))
                    }
                    className="h-4 w-4 rounded border-border accent-primary"
                  />
                  <span>Alertas de falha de impressão</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                  <input
                    type="checkbox"
                    checked={Boolean(storeAlertDraft.marginAlertsEnabled)}
                    onChange={(e) =>
                      updateStoreAlertDraft((p) => ({ ...p, marginAlertsEnabled: e.target.checked }))
                    }
                    className="h-4 w-4 rounded border-border accent-primary"
                  />
                  <span>Alertas de margem / precificação (opt-in)</span>
                </label>
              </div>
              {storeAlertDraft.marginAlertsEnabled && (
                <div className="pt-2">
                  <label className="block text-xs font-medium text-muted-foreground">
                    Tolerância abaixo da meta para disparar alerta (pontos percentuais, ex.: 2%)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={50}
                    step={0.5}
                    value={((storeAlertDraft.marginAlertToleranceBps ?? 200) / 100).toFixed(1)}
                    onChange={(e) => {
                      const pct = Number(e.target.value);
                      updateStoreAlertDraft((p) => ({
                        ...p,
                        marginAlertToleranceBps: Number.isFinite(pct) ? Math.max(0, Math.min(5000, Math.round(pct * 100))) : 200,
                      }));
                    }}
                    className="mt-1 h-8 w-28 rounded-md border border-border bg-background px-2 text-xs"
                  />
                </div>
              )}
            </section>
          )}
        </div>
      </ModalForm>
    </div>
  );
}

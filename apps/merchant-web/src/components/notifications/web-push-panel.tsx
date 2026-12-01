'use client';

import * as React from 'react';
import { Bell, BellOff, Smartphone, Trash2 } from 'lucide-react';
import {
  WEB_PUSH_DEFAULT_CATEGORIES,
  type OperationalNotificationEventType,
  type WebPushPublicConfig,
  type WebPushSubscriptionSummary,
} from '@saas/contracts';
import { apiClient } from '@/lib/api-client';

const CATEGORY_LABELS: Record<OperationalNotificationEventType, string> = {
  'order.created': 'Novo pedido',
  'order.canceled': 'Pedido cancelado',
  'order.ready': 'Pedido pronto',
  'courier.arrived_at_store': 'Entregador na loja',
  'integration.degraded': 'Integração degradada',
  'integration.recovered': 'Integração recuperada',
};

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buf = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buf);
  for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

function arrayBufferToBase64Url(buf: ArrayBuffer | null): string {
  if (!buf) return '';
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]!);
  return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function computeEndpointFingerprint(endpoint: string): Promise<string> {
  const encoded = new TextEncoder().encode(endpoint);
  const digest = await window.crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 12);
}

export function WebPushPanel({
  tenantId,
  storeId,
  browserNotificationsEnabled,
  onEnsureBrowserPreferenceEnabled,
  isAssisted = false,
}: {
  tenantId: string;
  storeId: string;
  browserNotificationsEnabled: boolean;
  onEnsureBrowserPreferenceEnabled?: () => Promise<void>;
  isAssisted?: boolean;
}) {
  const [config, setConfig] = React.useState<WebPushPublicConfig | null>(null);
  const [subs, setSubs] = React.useState<WebPushSubscriptionSummary[]>([]);
  const [permission, setPermission] = React.useState<NotificationPermission | 'unsupported'>('default');
  const [currentFingerprint, setCurrentFingerprint] = React.useState<string | null>(null);
  const [selectedCategories, setSelectedCategories] = React.useState<OperationalNotificationEventType[]>([
    ...WEB_PUSH_DEFAULT_CATEGORIES,
  ]);
  const [busy, setBusy] = React.useState(false);
  const [feedback, setFeedback] = React.useState<string | null>(null);

  const supported =
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window &&
    Boolean(window.crypto?.subtle);

  const refresh = React.useCallback(async () => {
    if (!tenantId || !storeId || isAssisted) return;
    setPermission(supported ? Notification.permission : 'unsupported');
    try {
      const [cfg, list] = await Promise.all([
        apiClient<WebPushPublicConfig>('/notifications/push/config', { tenantId, storeId }),
        apiClient<WebPushSubscriptionSummary[]>('/notifications/push/subscriptions', { tenantId, storeId }),
      ]);
      setConfig(cfg);
      setSubs(list);
      if (supported) {
        const reg = await navigator.serviceWorker.getRegistration('/');
        const localSub = await reg?.pushManager?.getSubscription().catch(() => null);
        if (localSub?.endpoint) {
          const fp = await computeEndpointFingerprint(localSub.endpoint);
          setCurrentFingerprint(fp);
          const matched = list.find((s) => s.endpointFingerprint === fp);
          if (matched?.categories?.length) setSelectedCategories(matched.categories);
        } else {
          setCurrentFingerprint(null);
        }
      }
    } catch {
      setConfig({ enabled: false, workerEnabled: false, vapidPublicKey: null });
    }
  }, [tenantId, storeId, supported, isAssisted]);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  const matchedSub = currentFingerprint ? subs.find((s) => s.endpointFingerprint === currentFingerprint) : undefined;
  const isDeviceActivelyDelivering = Boolean(
    config?.enabled &&
      config?.workerEnabled &&
      browserNotificationsEnabled &&
      permission === 'granted' &&
      matchedSub,
  );

  const enableOnThisDevice = async () => {
    if (!supported || !config?.enabled || !config.vapidPublicKey || isAssisted) return;
    setBusy(true);
    setFeedback(null);
    try {
      const result = await Notification.requestPermission();
      setPermission(result);
      if (result !== 'granted') {
        setFeedback('Permissão de notificação não concedida no navegador.');
        return;
      }
      if (!browserNotificationsEnabled && onEnsureBrowserPreferenceEnabled) {
        await onEnsureBrowserPreferenceEnabled();
      }
      const reg = (await navigator.serviceWorker.getRegistration('/')) ?? (await navigator.serviceWorker.register('/sw.js', { scope: '/' }));
      await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      const sub =
        existing ??
        (await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(config.vapidPublicKey),
        }));
      await apiClient('/notifications/push/subscriptions', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          endpoint: sub.endpoint,
          keys: {
            p256dh: arrayBufferToBase64Url(sub.getKey('p256dh')),
            auth: arrayBufferToBase64Url(sub.getKey('auth')),
          },
          userAgentLabel: navigator.userAgent.includes('Mobile') ? 'Dispositivo móvel' : 'Navegador desktop',
          categories: selectedCategories,
        }),
      });
      const fp = await computeEndpointFingerprint(sub.endpoint);
      setCurrentFingerprint(fp);
      setFeedback(
        config.workerEnabled
          ? 'Notificações Web Push ativadas neste dispositivo.'
          : 'Dispositivo registrado, mas o worker de Web Push está desligado neste ambiente.',
      );
      await refresh();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Falha ao ativar Web Push.');
    } finally {
      setBusy(false);
    }
  };

  const disableOnThisDevice = async () => {
    if (!supported) return;
    setBusy(true);
    setFeedback(null);
    try {
      const reg = await navigator.serviceWorker.getRegistration('/');
      const sub = await reg?.pushManager?.getSubscription();
      if (sub) {
        await apiClient('/notifications/push/subscriptions/revoke-current', {
          method: 'POST',
          tenantId,
          storeId,
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
        await sub.unsubscribe().catch(() => undefined);
      }
      setCurrentFingerprint(null);
      setFeedback('Web Push desativado apenas neste dispositivo.');
      await refresh();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Falha ao desativar Web Push neste dispositivo.');
    } finally {
      setBusy(false);
    }
  };

  const toggleCategory = async (category: OperationalNotificationEventType) => {
    const exists = selectedCategories.includes(category);
    const next = exists
      ? selectedCategories.filter((c) => c !== category)
      : [...selectedCategories, category];
    if (next.length === 0) {
      setFeedback('Selecione pelo menos uma categoria para receber Web Push.');
      return;
    }
    setSelectedCategories(next);
    if (matchedSub) {
      setBusy(true);
      try {
        await apiClient(`/notifications/push/subscriptions/${matchedSub.id}`, {
          method: 'PATCH',
          tenantId,
          storeId,
          body: JSON.stringify({ categories: next }),
        });
        await refresh();
      } catch (err) {
        setFeedback(err instanceof Error ? err.message : 'Falha ao atualizar categorias.');
      } finally {
        setBusy(false);
      }
    }
  };

  const revokeById = async (id: string) => {
    setBusy(true);
    try {
      await apiClient(`/notifications/push/subscriptions/${id}`, { method: 'DELETE', tenantId, storeId });
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const statusLabel = isAssisted
    ? 'Desabilitado em modo assistido'
    : !config?.enabled
      ? 'Desativado no servidor'
      : !config?.workerEnabled
        ? 'Worker desligado no servidor'
        : !supported
          ? 'Navegador incompatível'
          : permission === 'denied'
            ? 'Bloqueado no navegador'
            : !browserNotificationsEnabled
              ? 'Preferência da conta desativada'
              : isDeviceActivelyDelivering
                ? 'Ativo neste dispositivo'
                : 'Inativo neste dispositivo';

  return (
    <div className="space-y-2.5 rounded-xl border border-border bg-muted/30 p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
          <Smartphone className="h-3.5 w-3.5 text-primary" /> Web Push (Segundo Plano)
        </span>
        <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
          {statusLabel}
        </span>
      </div>

      {!isAssisted && (
        <div className="grid grid-cols-2 gap-1.5 pt-1">
          {WEB_PUSH_DEFAULT_CATEGORIES.map((category) => (
            <label key={category} className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <input
                type="checkbox"
                checked={selectedCategories.includes(category)}
                disabled={busy}
                onChange={() => void toggleCategory(category)}
              />
              <span>{CATEGORY_LABELS[category]}</span>
            </label>
          ))}
        </div>
      )}

      {!isAssisted && config?.enabled && supported && permission !== 'denied' && (
        <div className="flex flex-wrap gap-2">
          {!matchedSub ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void enableOnThisDevice()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-2.5 py-1.5 font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              <Bell className="h-3.5 w-3.5" /> Ativar neste dispositivo
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void disableOnThisDevice()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 font-medium text-foreground hover:bg-muted disabled:opacity-50"
            >
              <BellOff className="h-3.5 w-3.5" /> Desativar neste dispositivo
            </button>
          )}
        </div>
      )}

      {feedback && <p className="text-[11px] text-muted-foreground">{feedback}</p>}

      {subs.length > 0 && (
        <div className="space-y-1 border-t border-border pt-2">
          <p className="font-medium text-muted-foreground">Dispositivos registrados ({subs.length})</p>
          {subs.map((s) => (
            <div key={s.id} className="flex items-center justify-between gap-2 rounded-lg bg-background/60 px-2 py-1">
              <span className="truncate">
                {s.userAgentLabel || 'Navegador'} · <span className="text-muted-foreground">{s.endpointHint}</span>
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void revokeById(s.id)}
                className="inline-flex items-center gap-1 text-destructive hover:underline disabled:opacity-50"
                title="Revogar dispositivo"
              >
                <Trash2 className="h-3 w-3" /> Revogar
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

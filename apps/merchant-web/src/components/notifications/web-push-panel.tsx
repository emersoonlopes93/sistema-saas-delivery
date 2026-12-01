'use client';

import * as React from 'react';
import { Bell, BellOff, Smartphone, Trash2 } from 'lucide-react';
import type { WebPushPublicConfig, WebPushSubscriptionSummary } from '@saas/contracts';
import { apiClient } from '@/lib/api-client';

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

export function WebPushPanel({ tenantId, storeId }: { tenantId: string; storeId: string }) {
  const [config, setConfig] = React.useState<WebPushPublicConfig | null>(null);
  const [subs, setSubs] = React.useState<WebPushSubscriptionSummary[]>([]);
  const [permission, setPermission] = React.useState<NotificationPermission | 'unsupported'>('default');
  const [currentEndpoint, setCurrentEndpoint] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [feedback, setFeedback] = React.useState<string | null>(null);

  const supported =
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window;

  const refresh = React.useCallback(async () => {
    if (!tenantId || !storeId) return;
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
        setCurrentEndpoint(localSub?.endpoint ?? null);
      }
    } catch {
      setConfig({ enabled: false, workerEnabled: false, vapidPublicKey: null });
    }
  }, [tenantId, storeId, supported]);

  React.useEffect(() => {
    void refresh();
  }, [refresh]);

  const enableOnThisDevice = async () => {
    if (!supported || !config?.enabled || !config.vapidPublicKey) return;
    setBusy(true);
    setFeedback(null);
    try {
      const result = await Notification.requestPermission();
      setPermission(result);
      if (result !== 'granted') {
        setFeedback('Permissão de notificação não concedida no navegador.');
        return;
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
        }),
      });
      setCurrentEndpoint(sub.endpoint);
      setFeedback('Notificações Web Push ativadas neste dispositivo.');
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
        }).catch(() => undefined);
        await sub.unsubscribe().catch(() => undefined);
      }
      setCurrentEndpoint(null);
      setFeedback('Web Push desativado neste dispositivo.');
      await refresh();
    } finally {
      setBusy(false);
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

  const isDeviceRegistered = Boolean(currentEndpoint && subs.some((s) => s.endpointHint.endsWith(currentEndpoint.slice(-8))));

  return (
    <div className="space-y-2.5 rounded-xl border border-border bg-muted/30 p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
          <Smartphone className="h-3.5 w-3.5 text-primary" /> Web Push (Segundo Plano)
        </span>
        <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
          {!config?.enabled
            ? 'Desativado no servidor'
            : !supported
              ? 'Navegador incompatível'
              : permission === 'denied'
                ? 'Bloqueado no navegador'
                : isDeviceRegistered
                  ? 'Ativo neste dispositivo'
                  : 'Inativo neste dispositivo'}
        </span>
      </div>

      <p className="text-[11px] text-muted-foreground">
        Receba alertas genéricos de novos pedidos quando o painel estiver em segundo plano. No iOS/iPadOS, requer iOS 16.4+ com o app instalado na Tela de Início; a entrega depende das políticas de economia de energia do sistema.
      </p>

      {config?.enabled && supported && permission !== 'denied' && (
        <div className="flex flex-wrap gap-2">
          {!isDeviceRegistered ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void enableOnThisDevice()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              <Bell className="h-3.5 w-3.5" /> Ativar Web Push neste dispositivo
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void disableOnThisDevice()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 font-medium text-foreground hover:bg-muted disabled:opacity-50"
            >
              <BellOff className="h-3.5 w-3.5" /> Desativar neste dispositivo
            </button>
          )}
        </div>
      )}

      {feedback && <p className="text-[11px] text-foreground">{feedback}</p>}

      {subs.length > 0 && (
        <div className="space-y-1 pt-1">
          <p className="text-[11px] font-medium text-muted-foreground">Dispositivos registrados nesta loja ({subs.length}):</p>
          {subs.map((s) => (
            <div key={s.id} className="flex items-center justify-between rounded-lg border border-border bg-card px-2.5 py-1.5">
              <span className="truncate text-[11px]">
                {s.userAgentLabel || 'Dispositivo'} · <code className="text-[10px] text-muted-foreground">{s.endpointHint}</code>
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void revokeById(s.id)}
                aria-label="Revogar dispositivo"
                className="p-1 text-muted-foreground hover:text-destructive"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

'use client';

import * as React from 'react';
import { usePathname } from 'next/navigation';
import { Download, RefreshCw, WifiOff, X } from 'lucide-react';
import { apiClient } from '@/lib/api-client';

const INSTALL_DISMISSED_KEY = 'pedehub_pwa_install_dismissed_v1';
const SENSITIVE_UPDATE_ROUTES = ['/pos', '/cash', '/orders'];

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export function isSensitiveRouteForAutoReload(pathname: string | null): boolean {
  if (!pathname) return false;
  return SENSITIVE_UPDATE_ROUTES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

export function isIosSafari(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS/i.test(ua);
  return isIos && isSafari;
}

export function isStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    Boolean((window.navigator as { standalone?: boolean }).standalone)
  );
}

/** Clears SW static/user caches and unsubscribes local PushManager on logout. */
export async function clearPwaOnLogout(tenantId?: string, storeId?: string): Promise<void> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    if (reg) {
      const sub = await reg.pushManager?.getSubscription().catch(() => null);
      if (sub) {
        if (tenantId && storeId) {
          await Promise.race([
            apiClient('/notifications/push/subscriptions/revoke-current', {
              method: 'POST',
              tenantId,
              storeId,
              body: JSON.stringify({ endpoint: sub.endpoint, allStoresForUser: true }),
            }).catch(() => undefined),
            new Promise((r) => setTimeout(r, 1500)),
          ]);
        }
        await sub.unsubscribe().catch(() => undefined);
      }
      reg.active?.postMessage({ type: 'CLEAR_USER_CACHES' });
    }
  } catch {
    // Best-effort cleanup; logout must always complete even offline.
  }
}

export function PwaRuntimeManager() {
  const pathname = usePathname();
  const [offline, setOffline] = React.useState(false);
  const [waitingWorker, setWaitingWorker] = React.useState<ServiceWorker | null>(null);
  const [installPrompt, setInstallPrompt] = React.useState<BeforeInstallPromptEvent | null>(null);
  const [showIosHint, setShowIosHint] = React.useState(false);
  const [dismissed, setDismissed] = React.useState(true);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    setOffline(!navigator.onLine);
    setDismissed(localStorage.getItem(INSTALL_DISMISSED_KEY) === '1');
    if (isIosSafari() && !isStandaloneMode()) setShowIosHint(true);

    const onOffline = () => setOffline(true);
    const onOnline = () => {
      setOffline(false);
      window.dispatchEvent(new CustomEvent('pedehub:reconnected'));
    };
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };

    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    window.addEventListener('beforeinstallprompt', onBeforeInstall);

    let refreshing = false;
    const onControllerChange = () => {
      if (refreshing) return;
      refreshing = true;
      if (!isSensitiveRouteForAutoReload(window.location.pathname)) {
        window.location.reload();
      }
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .then((reg) => {
          if (reg.waiting) setWaitingWorker(reg.waiting);
          reg.addEventListener('updatefound', () => {
            const installing = reg.installing;
            if (!installing) return;
            installing.addEventListener('statechange', () => {
              if (installing.state === 'installed' && navigator.serviceWorker.controller) {
                setWaitingWorker(reg.waiting || installing);
              }
            });
          });
        })
        .catch(() => undefined);
    }

    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
      }
    };
  }, []);

  const dismissInstall = () => {
    setDismissed(true);
    setInstallPrompt(null);
    setShowIosHint(false);
    try {
      localStorage.setItem(INSTALL_DISMISSED_KEY, '1');
    } catch {
      // ignore storage errors
    }
  };

  const triggerInstall = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice.catch(() => ({ outcome: 'dismissed' as const }));
    if (choice.outcome === 'dismissed') dismissInstall();
    else setInstallPrompt(null);
  };

  const applyUpdate = () => {
    if (!waitingWorker) return;
    waitingWorker.postMessage({ type: 'SKIP_WAITING' });
    setWaitingWorker(null);
  };

  const suppressUpdate = isSensitiveRouteForAutoReload(pathname);
  const canShowInstall = !dismissed && !isStandaloneMode() && (Boolean(installPrompt) || showIosHint);

  if (!offline && (!waitingWorker || suppressUpdate) && !canShowInstall) return null;

  return (
    <div className="fixed bottom-3 right-3 z-50 flex max-w-sm flex-col gap-2" role="region" aria-label="Status do aplicativo">
      {offline && (
        <div className="flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-950/95 px-3 py-2 text-xs text-amber-100 shadow-lg">
          <WifiOff className="h-4 w-4 shrink-0 text-amber-400" />
          <span>Sem conexão. Pedidos, pagamentos e caixa exigem internet.</span>
        </div>
      )}
      {waitingWorker && !suppressUpdate && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-primary/40 bg-card px-3 py-2 text-xs text-foreground shadow-lg">
          <span>Nova versão do PedeHub disponível.</span>
          <button
            type="button"
            onClick={applyUpdate}
            className="inline-flex items-center gap-1 rounded-lg bg-primary px-2.5 py-1 font-medium text-primary-foreground hover:opacity-90"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Atualizar
          </button>
        </div>
      )}
      {canShowInstall && (
        <div className="flex items-start justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2.5 text-xs text-foreground shadow-lg">
          <div className="space-y-1">
            <p className="font-semibold">Instalar PedeHub</p>
            {installPrompt ? (
              <button
                type="button"
                onClick={() => void triggerInstall()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-2.5 py-1 font-medium text-primary-foreground hover:opacity-90"
              >
                <Download className="h-3.5 w-3.5" /> Instalar aplicativo
              </button>
            ) : (
              <p className="text-muted-foreground">
                No Safari (iOS/iPadOS), toque em <strong>Compartilhar</strong> e depois em <strong>Adicionar à Tela de Início</strong>.
              </p>
            )}
          </div>
          <button type="button" onClick={dismissInstall} aria-label="Dispensar instalação" className="p-1 text-muted-foreground hover:text-foreground">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

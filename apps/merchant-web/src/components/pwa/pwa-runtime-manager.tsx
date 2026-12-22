'use client';

import * as React from 'react';
import { usePathname } from 'next/navigation';
import { Download, RefreshCw, WifiOff, X } from 'lucide-react';
import { apiClient } from '@/lib/api-client';
import { getSupabaseBrowserClient } from '@/lib/supabase';
import { isCommercialHost } from '@/lib/domain-routing';
import { isSensitiveRouteForAutoReload } from './pwa-update-policy';
import { isInstallEligiblePath } from './pwa-install-policy';

const INSTALL_DISMISSED_KEY = 'pedehub_pwa_install_dismissed_v1';
const PWA_BROADCAST_CHANNEL = 'pedehub-pwa';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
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

async function clearSwCachesWithAck(activeWorker: ServiceWorker | null): Promise<void> {
  if (!activeWorker) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 1500);
    try {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        clearTimeout(timer);
        resolve();
      };
      activeWorker.postMessage({ type: 'CLEAR_USER_CACHES' }, [channel.port2]);
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

/** Clears SW static/user caches (with ack), unsubscribes local PushManager, and notifies other tabs on logout. */
export async function clearPwaOnLogout(tenantId?: string, storeId?: string, broadcast = true): Promise<void> {
  if (typeof window === 'undefined') return;
  if (broadcast && 'BroadcastChannel' in window) {
    try {
      const bc = new BroadcastChannel(PWA_BROADCAST_CHANNEL);
      bc.postMessage({ type: 'LOGOUT' });
      bc.close();
    } catch {
      // ignore BroadcastChannel errors
    }
  }
  if (!('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    if (reg) {
      const sub = await reg.pushManager?.getSubscription().catch(() => null);
      if (sub) {
        if (tenantId && storeId && navigator.onLine) {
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
      await clearSwCachesWithAck(reg.active);
    }
  } catch {
    // Best-effort cleanup; logout must always complete even offline.
  }
}

export function PwaRuntimeManager() {
  const pathname = usePathname();
  const [authenticated, setAuthenticated] = React.useState(false);
  const [offline, setOffline] = React.useState(false);
  const [waitingWorker, setWaitingWorker] = React.useState<ServiceWorker | null>(null);
  const [installPrompt, setInstallPrompt] = React.useState<BeforeInstallPromptEvent | null>(null);
  const [showIosHint, setShowIosHint] = React.useState(false);
  const [dismissed, setDismissed] = React.useState(true);

  React.useEffect(() => {
    if (typeof window === 'undefined' || isCommercialHost(window.location.host)) return;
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
      const hasDirtyForm = Boolean(document.querySelector('form[data-dirty="true"], [data-unsaved-changes="true"]'));
      if (!isSensitiveRouteForAutoReload(window.location.pathname, hasDirtyForm)) {
        window.location.reload();
      }
    };

    const onSwMessage = (event: MessageEvent) => {
      if (event.data?.type === 'PEDEHUB_PUSH_NAVIGATE') {
        window.dispatchEvent(new CustomEvent('pedehub:push-navigate', { detail: event.data.targetPath }));
      }
    };

    let bc: BroadcastChannel | null = null;
    if ('BroadcastChannel' in window) {
      bc = new BroadcastChannel(PWA_BROADCAST_CHANNEL);
      bc.onmessage = (event) => {
        if (event.data?.type === 'LOGOUT') {
          void clearPwaOnLogout(undefined, undefined, false);
        }
      };
    }

    const supabase = getSupabaseBrowserClient();
    let authRevision = 0;
    let disposed = false;
    const checkUser = () => {
      const revision = ++authRevision;
      void supabase?.auth.getUser().then(({ data, error }) => {
        if (!disposed && revision === authRevision) setAuthenticated(!error && Boolean(data.user));
      }).catch(() => { if (!disposed && revision === authRevision) setAuthenticated(false); });
    };
    const authSub = supabase?.auth.onAuthStateChange((eventName) => {
      if (eventName === 'SIGNED_OUT') {
        authRevision++;
        setAuthenticated(false);
        void clearPwaOnLogout(undefined, undefined, false);
      } else if (eventName === 'SIGNED_IN' || eventName === 'USER_UPDATED' || eventName === 'TOKEN_REFRESHED') {
        setTimeout(checkUser, 0);
      }
    });
    checkUser();

    let registeredReg: ServiceWorkerRegistration | null = null;
    const onUpdateFound = () => {
      const installing = registeredReg?.installing;
      if (!installing) return;
      installing.addEventListener('statechange', () => {
        if (installing.state === 'installed' && navigator.serviceWorker.controller) {
          setWaitingWorker(registeredReg?.waiting || installing);
        }
      });
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
      navigator.serviceWorker.addEventListener('message', onSwMessage);
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .then((reg) => {
          registeredReg = reg;
          if (reg.waiting) setWaitingWorker(reg.waiting);
          reg.addEventListener('updatefound', onUpdateFound);
        })
        .catch(() => undefined);
    }

    return () => {
      disposed = true;
      authRevision++;
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
        navigator.serviceWorker.removeEventListener('message', onSwMessage);
      }
      registeredReg?.removeEventListener('updatefound', onUpdateFound);
      bc?.close();
      authSub?.data.subscription.unsubscribe();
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
    const hasDirtyForm = Boolean(document.querySelector('form[data-dirty="true"], [data-unsaved-changes="true"]'));
    if (!waitingWorker || isSensitiveRouteForAutoReload(pathname, hasDirtyForm)) return;
    waitingWorker.postMessage({ type: 'SKIP_WAITING' });
    setWaitingWorker(null);
  };

  const suppressUpdate = isSensitiveRouteForAutoReload(pathname);
  const canShowInstall = authenticated && isInstallEligiblePath(pathname) && typeof window !== 'undefined' && !isCommercialHost(window.location.host) && !dismissed && !isStandaloneMode() && (Boolean(installPrompt) || showIosHint);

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

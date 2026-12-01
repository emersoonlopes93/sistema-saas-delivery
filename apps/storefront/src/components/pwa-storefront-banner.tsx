'use client';

import * as React from 'react';
import { usePathname } from 'next/navigation';

const DISMISS_KEY = 'pedehub_storefront_install_dismissed_v1';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export function PwaStorefrontBanner() {
  const pathname = usePathname();
  const [offline, setOffline] = React.useState(false);
  const [waitingWorker, setWaitingWorker] = React.useState<ServiceWorker | null>(null);
  const [installPrompt, setInstallPrompt] = React.useState<BeforeInstallPromptEvent | null>(null);
  const [dismissed, setDismissed] = React.useState(true);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    setOffline(!navigator.onLine);
    setDismissed(localStorage.getItem(DISMISS_KEY) === '1');

    const onOffline = () => setOffline(true);
    const onOnline = () => setOffline(false);
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };

    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    window.addEventListener('beforeinstallprompt', onBeforeInstall);

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .then((reg) => {
          if (reg.waiting) setWaitingWorker(reg.waiting);
          reg.addEventListener('updatefound', () => {
            const inst = reg.installing;
            if (!inst) return;
            inst.addEventListener('statechange', () => {
              if (inst.state === 'installed' && navigator.serviceWorker.controller) {
                setWaitingWorker(reg.waiting || inst);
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
    };
  }, []);

  const isOrderOrCheckout = Boolean(pathname?.startsWith('/order/') || pathname?.includes('checkout'));
  const standalone =
    typeof window !== 'undefined' &&
    (window.matchMedia?.('(display-mode: standalone)').matches || Boolean((window.navigator as { standalone?: boolean }).standalone));

  const showInstall = !dismissed && !standalone && Boolean(installPrompt);
  const showUpdate = Boolean(waitingWorker) && !isOrderOrCheckout;

  if (!offline && !showInstall && !showUpdate) return null;

  return (
    <div style={{ position: 'fixed', bottom: 12, right: 12, zIndex: 50, display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 320 }}>
      {offline && (
        <div style={{ background: '#451a03', color: '#fef3c7', padding: '8px 12px', borderRadius: 10, fontSize: 12 }}>
          Sem conexão. Não é possível enviar pedidos offline.
        </div>
      )}
      {showUpdate && (
        <div style={{ background: '#0f172a', color: '#f8fafc', padding: '8px 12px', borderRadius: 10, fontSize: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <span>Nova versão disponível.</span>
          <button
            type="button"
            onClick={() => {
              waitingWorker?.postMessage({ type: 'SKIP_WAITING' });
              setWaitingWorker(null);
              window.location.reload();
            }}
            style={{ background: '#e11d48', color: '#fff', border: 0, borderRadius: 6, padding: '4px 10px', cursor: 'pointer' }}
          >
            Atualizar
          </button>
        </div>
      )}
      {showInstall && (
        <div style={{ background: '#ffffff', color: '#0f172a', border: '1px solid #e2e8f0', padding: '10px 12px', borderRadius: 10, fontSize: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, boxShadow: '0 4px 12px rgba(0,0,0,0.08)' }}>
          <button
            type="button"
            onClick={async () => {
              await installPrompt?.prompt();
              setInstallPrompt(null);
            }}
            style={{ background: '#e11d48', color: '#fff', border: 0, borderRadius: 6, padding: '6px 10px', fontWeight: 600, cursor: 'pointer' }}
          >
            Instalar cardápio
          </button>
          <button
            type="button"
            aria-label="Dispensar"
            onClick={() => {
              setDismissed(true);
              setInstallPrompt(null);
              try { localStorage.setItem(DISMISS_KEY, '1'); } catch {}
            }}
            style={{ background: 'transparent', border: 0, cursor: 'pointer', color: '#64748b' }}
          >
            ✕
          </button>
        </div>
      )}
    </div>
  );
}

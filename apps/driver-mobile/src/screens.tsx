import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bike,
  CheckCircle2,
  Clock,
  LogOut,
  MapPin,
  Moon,
  Navigation,
  Package,
  Phone,
  Power,
  RefreshCw,
  Shield,
  Sun,
  WifiOff,
  XCircle,
} from 'lucide-react';
import {
  DELIVERY_EXCEPTION_LABELS,
  DELIVERY_RUN_STATE_LABELS,
  DRIVER_HEARTBEAT_INTERVAL_SECONDS,
  DRIVER_LOCATION_INTERVAL_SECONDS,
  type DeliveryExceptionKind,
  type DriverAppRun,
  type DriverAppStateResponse,
  type DriverRunCommand,
} from '@saas/contracts';
import { apiFetch, getApiBaseUrl, getSupabase } from './lib/client';
import { getDriverLocationPlugin, isNativeAndroid } from './lib/native';
import { buildExternalNavigationUrls, formatDeliveryAddressText } from './lib/navigation';
import { getDriverInstallationId } from './lib/push';
import { useDriverSession } from './lib/session';

const money = (cents: number | null | undefined) =>
  typeof cents === 'number'
    ? new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100)
    : '—';

export function LoginScreen() {
  const { login, error: sessionError } = useDriverSession();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [info, setInfo] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    setInfo('');
    try {
      await login(email.trim(), password);
    } catch (caught: any) {
      setErr(caught?.message || 'Não foi possível entrar.');
    } finally {
      setBusy(false);
    }
  };

  const handleRecover = async () => {
    if (!email.trim()) {
      setErr('Informe seu e-mail para recuperar a senha.');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      await getSupabase().auth.resetPasswordForEmail(email.trim());
      setInfo('Se o e-mail estiver cadastrado, enviamos instruções de recuperação.');
    } catch {
      setErr('Não foi possível solicitar a recuperação agora.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="safe-top safe-bottom flex min-h-full flex-col justify-center px-5 py-8">
      <div className="mx-auto w-full max-w-sm space-y-6 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-6 shadow-sm">
        <div className="space-y-1 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-orange-500/15 text-orange-500">
            <Bike className="h-6 w-6" />
          </div>
          <h1 className="text-xl font-bold">PedeHub Entregador</h1>
          <p className="text-xs text-[var(--muted)]">
            Entre com sua conta vinculada à loja para receber e acompanhar suas corridas.
          </p>
        </div>

        {(err || sessionError) && (
          <div className="rounded-lg bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400">
            {err || sessionError}
          </div>
        )}
        {info && (
          <div className="rounded-lg bg-emerald-500/10 p-3 text-xs text-emerald-600 dark:text-emerald-400">
            {info}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3">
          <label className="block space-y-1 text-sm">
            <span className="font-medium">E-mail</span>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-transparent px-3 py-2.5 text-sm"
              placeholder="entregador@loja.com"
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Senha</span>
            <input
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-transparent px-3 py-2.5 text-sm"
            />
          </label>
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-[var(--accent)] px-4 py-3 text-sm font-semibold text-white disabled:opacity-60"
          >
            {busy ? 'Entrando...' : 'Entrar'}
          </button>
        </form>

        <button
          type="button"
          disabled={busy}
          onClick={() => void handleRecover()}
          className="w-full text-center text-xs font-medium text-[var(--muted)] underline"
        >
          Esqueci minha senha
        </button>
      </div>
    </div>
  );
}

export function ContextScreen() {
  const { memberships, selectScope, logout, error } = useDriverSession();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState('');

  return (
    <div className="safe-top safe-bottom mx-auto max-w-md space-y-5 px-4 py-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold">Selecione a unidade</h1>
          <p className="text-xs text-[var(--muted)]">Apenas lojas com vínculo ativo de entregador.</p>
        </div>
        <button
          type="button"
          onClick={() => void logout()}
          className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-medium"
        >
          Sair
        </button>
      </div>

      {(err || error) && (
        <div className="rounded-lg bg-red-500/10 p-3 text-xs text-red-600">{err || error}</div>
      )}

      {memberships.length === 0 ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-5 text-sm text-[var(--muted)]">
          Nenhuma unidade ativa encontrada para o perfil entregador. Solicite ao gestor da loja o convite ou ativação em Equipe.
        </div>
      ) : (
        <div className="space-y-3">
          {memberships.map((m) => (
            <div key={m.tenantId} className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
                {m.tenantName}
              </p>
              <div className="space-y-2">
                {m.stores.map((s) => (
                  <button
                    key={s.storeId}
                    type="button"
                    disabled={busyId !== null}
                    onClick={async () => {
                      setBusyId(s.storeId);
                      setErr('');
                      try {
                        await selectScope(m, s.storeId);
                      } catch (e: any) {
                        setErr(e?.message || 'Não foi possível abrir esta unidade.');
                      } finally {
                        setBusyId(null);
                      }
                    }}
                    className="flex w-full items-center justify-between rounded-lg border border-[var(--border)] px-3.5 py-3 text-left text-sm font-medium hover:bg-black/5 dark:hover:bg-white/5"
                  >
                    <span>{s.storeName}</span>
                    <span className="text-xs text-[var(--accent)]">
                      {busyId === s.storeId ? 'Abrindo...' : 'Selecionar'}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function DriverShell({ dark, onToggleTheme }: { dark: boolean; onToggleTheme: () => void }) {
  const { session, scope, clearScope, logout, revalidate, setActiveShiftRef } = useDriverSession();
  const [tab, setTab] = useState<'home' | 'runs' | 'history' | 'account'>('home');
  const [state, setState] = useState<DriverAppStateResponse | null>(null);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [notice, setNotice] = useState('');
  const [onlineNet, setOnlineNet] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  const [gpsRunning, setGpsRunning] = useState(false);
  const [gpsLastError, setGpsLastError] = useState<string | null>(null);

  // Modais leves de confirmação/motivo
  const [rejectOrder, setRejectOrder] = useState<DriverAppRun | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [exceptionOrder, setExceptionOrder] = useState<DriverAppRun | null>(null);
  const [exceptionKind, setExceptionKind] = useState<DeliveryExceptionKind>('customer_absent');
  const [exceptionReason, setExceptionReason] = useState('');
  const [completeOrder, setCompleteOrder] = useState<DriverAppRun | null>(null);
  const [confirmEndShift, setConfirmEndShift] = useState(false);

  const token = session?.access_token ?? '';
  const tenantId = scope?.tenantId ?? '';
  const storeId = scope?.storeId ?? '';

  const onUnauth = useCallback(() => {
    void revalidate();
  }, [revalidate]);

  useEffect(() => {
    const up = () => setOnlineNet(true);
    const down = () => setOnlineNet(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);

  const loadState = useCallback(
    async (silent = false) => {
      if (!token || !tenantId || !storeId) return;
      if (!silent) setLoading(true);
      try {
        const res = await apiFetch<DriverAppStateResponse>('/driver-app/state', {
          token,
          tenantId,
          storeId,
          onUnauthorized: onUnauth,
        });
        setState(res);
        setErr('');
      } catch (e: any) {
        if (!silent) setErr(e?.message || 'Sem conexão com o servidor.');
      } finally {
        setLoading(false);
      }
    },
    [token, tenantId, storeId, onUnauth],
  );

  useEffect(() => {
    void loadState(false);
    const iv = setInterval(() => {
      if (!document.hidden) void loadState(true);
    }, 6000);
    return () => clearInterval(iv);
  }, [loadState]);

  // Heartbeat da jornada quando online ou em pausa
  const presence = state?.presence;
  useEffect(() => {
    if (presence?.sessionId && presence.generation && (presence.status === 'online' || presence.status === 'paused')) {
      setActiveShiftRef({ sessionId: presence.sessionId, generation: presence.generation });
    } else {
      setActiveShiftRef(null);
    }
  }, [presence?.sessionId, presence?.generation, presence?.status, setActiveShiftRef]);
  useEffect(() => {
    if (!presence?.sessionId || !presence.generation || (presence.status !== 'online' && presence.status !== 'paused')) {
      return;
    }
    const iv = setInterval(() => {
      if (!onlineNet) return;
      void apiFetch('/driver-app/session/heartbeat', {
        method: 'POST',
        token,
        tenantId,
        storeId,
        body: JSON.stringify({ sessionId: presence.sessionId, generation: presence.generation }),
        onUnauthorized: onUnauth,
      }).catch(() => undefined);
    }, DRIVER_HEARTBEAT_INTERVAL_SECONDS * 1000);
    return () => clearInterval(iv);
  }, [presence?.sessionId, presence?.generation, presence?.status, onlineNet, token, tenantId, storeId, onUnauth]);

  // Controle autoritativo do serviço nativo de GPS (apenas online + consentimento + parada en_route atual)
  const currentEnRouteRun = useMemo(
    () => state?.active.find((r) => r.isCurrentStop && r.runState === 'en_route') ?? null,
    [state],
  );
  const lastGpsKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const plugin = getDriverLocationPlugin();
    if (!plugin) return;
    const shouldTrack =
      Boolean(presence?.sessionId && presence?.generation) &&
      presence?.status === 'online' &&
      Boolean(presence?.gpsConsent) &&
      Boolean(currentEnRouteRun);

    const key = shouldTrack
      ? `${presence!.sessionId}:${presence!.generation}:${currentEnRouteRun!.orderId}:${currentEnRouteRun!.assignmentVersion}`
      : null;

    if (!key) {
      if (lastGpsKeyRef.current !== null) {
        lastGpsKeyRef.current = null;
        void plugin.stopTracking().catch(() => undefined);
        setGpsRunning(false);
      }
      return;
    }
    if (lastGpsKeyRef.current === key) return;
    lastGpsKeyRef.current = key;
    void plugin
      .startTracking({
        apiUrl: getApiBaseUrl(),
        accessToken: token,
        tenantId,
        storeId,
        sessionId: presence!.sessionId!,
        generation: presence!.generation!,
        orderId: currentEnRouteRun!.orderId,
        assignmentVersion: currentEnRouteRun!.assignmentVersion,
        intervalSeconds: DRIVER_LOCATION_INTERVAL_SECONDS,
      })
      .then((res) => {
        setGpsRunning(Boolean(res.started));
        setGpsLastError(null);
      })
      .catch((e: any) => {
        lastGpsKeyRef.current = null;
        setGpsRunning(false);
        setGpsLastError(e?.message || 'Permissão ou GPS indisponível.');
      });
  }, [
    presence?.sessionId,
    presence?.generation,
    presence?.status,
    presence?.gpsConsent,
    currentEnRouteRun?.orderId,
    currentEnRouteRun?.assignmentVersion,
    token,
    tenantId,
    storeId,
  ]);

  const startShift = async () => {
    setBusy(true);
    setErr('');
    try {
      const installationId = await getDriverInstallationId();
      await apiFetch('/driver-app/session/start', {
        method: 'POST',
        token,
        tenantId,
        storeId,
        body: JSON.stringify({ installationId }),
        onUnauthorized: onUnauth,
      });
      setNotice('Jornada iniciada. Você está disponível para receber corridas.');
      await loadState(true);
    } catch (e: any) {
      setErr(e?.message || 'Não foi possível iniciar a jornada.');
    } finally {
      setBusy(false);
    }
  };

  const setShiftState = async (next: 'online' | 'paused' | 'ended' | 'returned') => {
    if (!presence?.sessionId || !presence?.generation) return;
    setBusy(true);
    setErr('');
    try {
      if (next === 'paused' || next === 'ended') {
        await getDriverLocationPlugin()?.stopTracking().catch(() => undefined);
        setGpsRunning(false);
      }
      await apiFetch('/driver-app/session/state', {
        method: 'POST',
        token,
        tenantId,
        storeId,
        body: JSON.stringify({
          sessionId: presence.sessionId,
          generation: presence.generation,
          next,
        }),
        onUnauthorized: onUnauth,
      });
      setNotice(
        next === 'returned'
          ? 'Retorno à loja registrado.'
          : next === 'ended'
            ? 'Jornada encerrada.'
            : next === 'paused'
              ? 'Jornada pausada.'
              : 'Você está online novamente.',
      );
      setConfirmEndShift(false);
      await loadState(true);
    } catch (e: any) {
      setErr(e?.message || 'Não foi possível atualizar a jornada.');
    } finally {
      setBusy(false);
    }
  };

  const toggleGpsConsent = async () => {
    if (!presence?.sessionId || !presence?.generation) return;
    const nextGranted = !presence.gpsConsent;
    if (nextGranted && !isNativeAndroid()) {
      // Navegador não oferece rastreamento em segundo plano autorizado: não registra consentimento sem coleta real.
      setErr('Localização em segundo plano só está disponível no aplicativo Android. A entrega continua operando manualmente.');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      if (nextGranted && isNativeAndroid()) {
        const perm = await getDriverLocationPlugin()?.requestLocationPermission();
        if (perm && !perm.fine && !perm.coarse) {
          setErr('Permissão de localização negada no Android. A entrega continua operável manualmente.');
          setBusy(false);
          return;
        }
      } else if (!nextGranted) {
        await getDriverLocationPlugin()?.stopTracking().catch(() => undefined);
        setGpsRunning(false);
      }
      await apiFetch('/driver-app/session/gps-consent', {
        method: 'POST',
        token,
        tenantId,
        storeId,
        body: JSON.stringify({
          sessionId: presence.sessionId,
          generation: presence.generation,
          granted: nextGranted,
        }),
        onUnauthorized: onUnauth,
      });
      setNotice(nextGranted ? 'Compartilhamento de localização autorizado.' : 'Localização desligada.');
      await loadState(true);
    } catch (e: any) {
      setErr(e?.message || 'Não foi possível alterar a localização.');
    } finally {
      setBusy(false);
    }
  };

  const sendRunCommand = async (
    run: DriverAppRun,
    command: DriverRunCommand,
    extra?: { reason?: string; exceptionKind?: DeliveryExceptionKind },
  ) => {
    if (!presence?.sessionId || !presence?.generation) {
      setErr('Inicie sua jornada (Online) para operar corridas no aplicativo.');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      const idempotencyKey = `drv-${run.orderId.slice(0, 8)}-v${run.assignmentVersion}-${command}-${Date.now().toString(36)}`;
      await apiFetch(`/driver-app/runs/${run.orderId}/command`, {
        method: 'POST',
        token,
        tenantId,
        storeId,
        body: JSON.stringify({
          sessionId: presence.sessionId,
          generation: presence.generation,
          expectedAssignmentVersion: run.assignmentVersion,
          command,
          ...(extra?.reason ? { reason: extra.reason } : {}),
          ...(extra?.exceptionKind ? { exceptionKind: extra.exceptionKind } : {}),
          idempotencyKey,
        }),
        onUnauthorized: onUnauth,
      });
      setRejectOrder(null);
      setRejectReason('');
      setExceptionOrder(null);
      setExceptionReason('');
      setCompleteOrder(null);
      if (command === 'reject' || command === 'complete') {
        setSelectedOrderId(null);
      }
      setNotice('Atualização confirmada.');
      await loadState(true);
    } catch (e: any) {
      setErr(e?.message || 'Não foi possível concluir a ação.');
      await loadState(true);
    } finally {
      setBusy(false);
    }
  };

  const notifyStoreArrival = async (run: DriverAppRun) => {
    setBusy(true);
    setErr('');
    try {
      await apiFetch(`/deliveries/orders/${run.orderId}/courier-arrived`, {
        method: 'POST',
        token,
        tenantId,
        storeId,
        onUnauthorized: onUnauth,
      });
      setNotice('Loja avisada da sua chegada.');
    } catch (e: any) {
      setErr(e?.message || 'Não foi possível avisar a loja.');
    } finally {
      setBusy(false);
    }
  };

  const selectedRun = state?.active.find((r) => r.orderId === selectedOrderId) ?? null;
  const isOnline = presence?.status === 'online';
  const isPaused = presence?.status === 'paused';

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <header className="safe-top flex items-center justify-between border-b border-[var(--border)] bg-[var(--card)] px-4 py-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-bold">{scope?.storeName}</p>
          <p className="truncate text-[11px] text-[var(--muted)]">{scope?.tenantName}</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadState(false)}
            className="rounded-lg border border-[var(--border)] p-2"
            aria-label="Atualizar"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={onToggleTheme}
            className="rounded-lg border border-[var(--border)] p-2"
            aria-label="Alternar tema"
          >
            {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </header>

      {/* Banners */}
      <main className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {!onlineNet && (
          <div className="flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
            <WifiOff className="h-4 w-4 shrink-0 text-amber-500" />
            <span>Sem conexão de rede. Comandos aguardam conexão com o servidor.</span>
          </div>
        )}
        {err && (
          <div className="flex items-center justify-between gap-2 rounded-xl bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400">
            <span>{err}</span>
            <button type="button" onClick={() => setErr('')} className="font-semibold">
              Fechar
            </button>
          </div>
        )}
        {notice && (
          <div className="flex items-center justify-between gap-2 rounded-xl bg-emerald-500/10 p-3 text-xs text-emerald-700 dark:text-emerald-400">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice('')} className="font-semibold">
              OK
            </button>
          </div>
        )}

        {/* Detalhe da corrida */}
        {selectedRun ? (
          <div className="space-y-4">
            <button
              type="button"
              onClick={() => setSelectedOrderId(null)}
              className="text-xs font-semibold text-[var(--accent)]"
            >
              ← Voltar para corridas
            </button>

            <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-lg font-bold">Pedido #{selectedRun.orderNumber}</span>
                <span className="rounded-full bg-orange-500/15 px-2.5 py-0.5 text-xs font-semibold text-orange-600 dark:text-orange-400">
                  {DELIVERY_RUN_STATE_LABELS[selectedRun.runState]}
                </span>
              </div>

              {selectedRun.customerName ? (
                <div className="space-y-1 text-sm">
                  <p className="font-semibold">{selectedRun.customerName}</p>
                  {selectedRun.customerPhone && (
                    <a
                      href={`tel:${selectedRun.customerPhone.replace(/\D+/g, '')}`}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--accent)]"
                    >
                      <Phone className="h-3.5 w-3.5" />
                      {selectedRun.customerPhone}
                    </a>
                  )}
                </div>
              ) : (
                <p className="text-xs text-[var(--muted)]">
                  Aceite a corrida para visualizar os dados completos de entrega.
                </p>
              )}

              <div className="rounded-xl border border-[var(--border)] p-3 text-xs space-y-1">
                <p className="font-semibold flex items-center gap-1">
                  <MapPin className="h-3.5 w-3.5 text-[var(--accent)]" /> Endereço
                </p>
                <p className="text-sm">
                  {formatDeliveryAddressText(selectedRun.deliveryAddress) || 'Endereço conforme loja'}
                </p>
              </div>

              {selectedRun.runState !== 'offered' && (() => {
                const nav = buildExternalNavigationUrls(selectedRun.deliveryAddress);
                return nav.googleMapsUrl || nav.wazeUrl ? (
                  <div className="grid grid-cols-2 gap-2">
                    {nav.googleMapsUrl && (
                      <a
                        href={nav.googleMapsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] py-2.5 text-xs font-semibold"
                      >
                        <Navigation className="h-4 w-4 text-blue-500" />
                        Google Maps
                      </a>
                    )}
                    {nav.wazeUrl && (
                      <a
                        href={nav.wazeUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] py-2.5 text-xs font-semibold"
                      >
                        <Navigation className="h-4 w-4 text-cyan-500" />
                        Waze
                      </a>
                    )}
                  </div>
                ) : null;
              })()}

              {/* Valor a receber */}
              <div className="rounded-xl bg-black/5 p-3 text-xs dark:bg-white/5 space-y-0.5">
                <p className="font-semibold">{selectedRun.collect.label}</p>
                {selectedRun.collect.mode === 'collect' && (
                  <p className="text-base font-bold text-emerald-600 dark:text-emerald-400">
                    {money(selectedRun.collect.amountCents)}
                  </p>
                )}
              </div>

              {selectedRun.notes && (
                <p className="rounded-xl border border-[var(--border)] p-3 text-xs">
                  <strong>Obs.:</strong> {selectedRun.notes}
                </p>
              )}

              {selectedRun.items.length > 0 && (
                <div className="space-y-1 text-xs">
                  <p className="font-semibold text-[var(--muted)]">Itens</p>
                  {selectedRun.items.map((it, i) => (
                    <p key={i}>
                      {it.quantity}x {it.productName} {it.variantName ? `(${it.variantName})` : ''}
                    </p>
                  ))}
                </div>
              )}

              {selectedRun.exception && (
                <div className="rounded-xl bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400">
                  <strong>Ocorrência:</strong> {DELIVERY_EXCEPTION_LABELS[selectedRun.exception.kind]}
                  {selectedRun.exception.reason ? ` — ${selectedRun.exception.reason}` : ''}
                </div>
              )}

              {/* Ações da corrida */}
              <div className="space-y-2 pt-2">
                {selectedRun.allowedCommands.includes('accept') && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void sendRunCommand(selectedRun, 'accept')}
                    className="w-full rounded-xl bg-emerald-600 py-3 text-sm font-semibold text-white"
                  >
                    Aceitar corrida
                  </button>
                )}
                {selectedRun.runState === 'accepted' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void notifyStoreArrival(selectedRun)}
                    className="w-full rounded-xl border border-[var(--border)] py-2.5 text-xs font-semibold"
                  >
                    Avisar chegada na loja
                  </button>
                )}
                {selectedRun.allowedCommands.includes('pickup') && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void sendRunCommand(selectedRun, 'pickup')}
                    className="w-full rounded-xl border border-[var(--border)] py-2.5 text-sm font-semibold"
                  >
                    Confirmar retirada
                  </button>
                )}
                {selectedRun.allowedCommands.includes('depart') && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void sendRunCommand(selectedRun, 'depart')}
                    className="w-full rounded-xl bg-[var(--accent)] py-3 text-sm font-semibold text-white"
                  >
                    Saiu para entrega
                  </button>
                )}
                {selectedRun.allowedCommands.includes('arrive_destination') && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void sendRunCommand(selectedRun, 'arrive_destination')}
                    className="w-full rounded-xl border border-[var(--border)] py-2.5 text-sm font-semibold"
                  >
                    Cheguei ao destino
                  </button>
                )}
                {selectedRun.allowedCommands.includes('complete') && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setCompleteOrder(selectedRun)}
                    className="w-full rounded-xl bg-emerald-600 py-3 text-sm font-semibold text-white"
                  >
                    Concluir entrega
                  </button>
                )}
                {selectedRun.allowedCommands.includes('resume') && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void sendRunCommand(selectedRun, 'resume')}
                    className="w-full rounded-xl bg-[var(--accent)] py-3 text-sm font-semibold text-white"
                  >
                    Retomar tentativa
                  </button>
                )}
                <div className="grid grid-cols-2 gap-2">
                  {selectedRun.allowedCommands.includes('reject') && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setRejectOrder(selectedRun)}
                      className="rounded-xl border border-red-500/40 py-2.5 text-xs font-semibold text-red-600 dark:text-red-400"
                    >
                      Recusar
                    </button>
                  )}
                  {selectedRun.allowedCommands.includes('exception') && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setExceptionOrder(selectedRun)}
                      className="rounded-xl border border-amber-500/40 py-2.5 text-xs font-semibold text-amber-600 dark:text-amber-400"
                    >
                      Registrar ocorrência
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        ) : tab === 'home' ? (
          <div className="space-y-4">
            {/* Jornada */}
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs text-[var(--muted)]">Jornada operacional</p>
                  <p className="text-base font-bold">
                    {isOnline ? 'Online (Disponível)' : isPaused ? 'Em pausa' : 'Offline'}
                  </p>
                </div>
                <Power className={`h-6 w-6 ${isOnline ? 'text-emerald-500' : 'text-[var(--muted)]'}`} />
              </div>

              {!isOnline && !isPaused ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void startShift()}
                  className="w-full rounded-xl bg-emerald-600 py-3 text-sm font-semibold text-white"
                >
                  Ficar Online
                </button>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void setShiftState(isPaused ? 'online' : 'paused')}
                    className="rounded-xl border border-[var(--border)] py-2.5 text-xs font-semibold"
                  >
                    {isPaused ? 'Retomar online' : 'Pausar'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmEndShift(true)}
                    className="rounded-xl border border-red-500/40 py-2.5 text-xs font-semibold text-red-600 dark:text-red-400"
                  >
                    Encerrar jornada
                  </button>
                  {isOnline && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void setShiftState('returned')}
                      className="col-span-2 rounded-xl border border-[var(--border)] py-2 text-xs font-medium"
                    >
                      Informar retorno à loja
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* GPS */}
            {(isOnline || isPaused) && (
              <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold">Localização na rota (GPS)</p>
                    <p className="text-xs text-[var(--muted)]">
                      {!isNativeAndroid() && !presence?.gpsConsent
                        ? 'Indisponível no navegador. Use o aplicativo Android para compartilhar a localização na rota.'
                        : presence?.gpsConsent
                        ? gpsRunning
                          ? 'Compartilhando na corrida atual (segundo plano ativo).'
                          : 'Autorizado. Coleta inicia somente ao sair para entrega.'
                        : 'Desligado. Só coleta quando você autorizar e estiver em rota.'}
                    </p>
                    {!isNativeAndroid() && (
                      <p data-testid="web-limits-note" className="mt-1 text-xs text-[var(--muted)]">
                        Versão web: sem notificações nativas (FCM) e sem GPS em segundo plano. Mantenha esta aba aberta e atualize a lista para ver novas corridas.
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={busy || !isOnline || (!isNativeAndroid() && !presence?.gpsConsent)}
                    onClick={() => void toggleGpsConsent()}
                    className={`rounded-lg px-3 py-2 text-xs font-semibold ${
                      presence?.gpsConsent
                        ? 'bg-emerald-600 text-white'
                        : 'border border-[var(--border)]'
                    }`}
                  >
                    {presence?.gpsConsent ? 'Desligar' : 'Autorizar'}
                  </button>
                </div>
                {gpsLastError && <p className="text-xs text-amber-600">{gpsLastError}</p>}
              </div>
            )}

            {/* Resumo corridas ativas */}
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold">
                  Corridas ativas ({state?.active.length ?? 0})
                </p>
                <button
                  type="button"
                  onClick={() => setTab('runs')}
                  className="text-xs font-semibold text-[var(--accent)]"
                >
                  Ver todas
                </button>
              </div>
              {currentEnRouteRun ? (
                <button
                  type="button"
                  onClick={() => setSelectedOrderId(currentEnRouteRun.orderId)}
                  className="w-full rounded-xl border border-[var(--accent)]/40 bg-orange-500/5 p-3 text-left text-xs space-y-1"
                >
                  <p className="font-bold text-sm">
                    Parada atual: Pedido #{currentEnRouteRun.orderNumber}
                  </p>
                  <p className="text-[var(--muted)]">
                    {formatDeliveryAddressText(currentEnRouteRun.deliveryAddress) || 'Toque para abrir'}
                  </p>
                </button>
              ) : (
                <p className="text-xs text-[var(--muted)]">
                  {state?.active.length
                    ? 'Toque em Corridas para aceitar ou iniciar sua próxima entrega.'
                    : 'Nenhuma corrida ativa no momento.'}
                </p>
              )}
            </div>
          </div>
        ) : tab === 'runs' ? (
          <div className="space-y-3">
            <h2 className="text-base font-bold">Minhas corridas ({state?.active.length ?? 0})</h2>
            {!state?.active.length ? (
              <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-6 text-center text-xs text-[var(--muted)]">
                Nenhuma corrida atribuída neste momento.
              </div>
            ) : (
              state.active.map((run) => (
                <button
                  key={run.orderId}
                  type="button"
                  onClick={() => setSelectedOrderId(run.orderId)}
                  className="w-full rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 text-left space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold">
                      {run.stopSequence}. Pedido #{run.orderNumber}
                    </span>
                    <span className="rounded-full bg-orange-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-orange-600 dark:text-orange-400">
                      {DELIVERY_RUN_STATE_LABELS[run.runState]}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--muted)]">
                    {formatDeliveryAddressText(run.deliveryAddress) || 'Toque para detalhes'}
                  </p>
                  <div className="flex items-center justify-between text-xs">
                    <span>{run.collect.label}</span>
                    {run.collect.mode === 'collect' && (
                      <strong className="text-emerald-600">{money(run.collect.amountCents)}</strong>
                    )}
                  </div>
                </button>
              ))
            )}
          </div>
        ) : tab === 'history' ? (
          <div className="space-y-3">
            <h2 className="text-base font-bold">Histórico recente</h2>
            {!state?.completed.length ? (
              <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-6 text-center text-xs text-[var(--muted)]">
                Nenhuma entrega concluída recentemente nesta unidade.
              </div>
            ) : (
              state.completed.map((c) => (
                <div
                  key={c.orderId}
                  className="flex items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--card)] p-3 text-sm"
                >
                  <span className="font-semibold">Pedido #{c.orderNumber}</span>
                  <span className="text-xs text-[var(--muted)]">
                    {c.completedAt ? new Date(c.completedAt).toLocaleString('pt-BR') : 'Concluído'}
                  </span>
                </div>
              ))
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 space-y-2 text-sm">
              <p className="font-bold flex items-center gap-2">
                <Shield className="h-4 w-4 text-[var(--accent)]" /> Conta e permissões
              </p>
              <p className="text-xs text-[var(--muted)]">{session?.user.email}</p>
              <p className="text-xs">
                Unidade: <strong>{scope?.storeName}</strong>
              </p>
            </div>
            <button
              type="button"
              onClick={() => void clearScope()}
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--card)] py-3 text-sm font-semibold"
            >
              Trocar de unidade
            </button>
            <button
              type="button"
              onClick={() => void logout()}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-red-500/40 py-3 text-sm font-semibold text-red-600 dark:text-red-400"
            >
              <LogOut className="h-4 w-4" /> Sair da conta
            </button>
          </div>
        )}
      </main>

      {/* Bottom Nav */}
      {!selectedRun && (
        <nav className="safe-bottom grid grid-cols-4 border-t border-[var(--border)] bg-[var(--card)] text-[11px]">
          {[
            { id: 'home', label: 'Início', icon: Bike },
            { id: 'runs', label: `Corridas (${state?.active.length ?? 0})`, icon: Package },
            { id: 'history', label: 'Histórico', icon: Clock },
            { id: 'account', label: 'Conta', icon: Shield },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as any)}
                className={`flex flex-col items-center gap-1 py-2.5 font-medium ${
                  active ? 'text-[var(--accent)]' : 'text-[var(--muted)]'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      )}

      {/* Modais de ação */}
      {rejectOrder && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 space-y-3">
            <h3 className="font-bold flex items-center gap-2">
              <XCircle className="h-5 w-5 text-red-500" /> Recusar corrida #{rejectOrder.orderNumber}
            </h3>
            <input
              type="text"
              placeholder="Informe o motivo da recusa"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-transparent px-3 py-2 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectOrder(null)}
                className="rounded-lg border border-[var(--border)] px-3 py-2 text-xs font-semibold"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={busy || !rejectReason.trim()}
                onClick={() => void sendRunCommand(rejectOrder, 'reject', { reason: rejectReason.trim() })}
                className="rounded-lg bg-red-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
              >
                Confirmar recusa
              </button>
            </div>
          </div>
        </div>
      )}

      {exceptionOrder && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 space-y-3">
            <h3 className="font-bold flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-500" /> Registrar ocorrência
            </h3>
            <select
              value={exceptionKind}
              onChange={(e) => setExceptionKind(e.target.value as DeliveryExceptionKind)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-sm"
            >
              {Object.entries(DELIVERY_EXCEPTION_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
            <input
              type="text"
              placeholder="Detalhes (obrigatório para problema/outro)"
              value={exceptionReason}
              onChange={(e) => setExceptionReason(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-transparent px-3 py-2 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setExceptionOrder(null)}
                className="rounded-lg border border-[var(--border)] px-3 py-2 text-xs font-semibold"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void sendRunCommand(exceptionOrder, 'exception', {
                    exceptionKind,
                    reason: exceptionReason.trim() || undefined,
                  })
                }
                className="rounded-lg bg-amber-600 px-3 py-2 text-xs font-semibold text-white"
              >
                Enviar
              </button>
            </div>
          </div>
        </div>
      )}

      {completeOrder && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 space-y-3">
            <h3 className="font-bold flex items-center gap-2">
              <CheckCircle2 className="h-5 w-5 text-emerald-500" /> Confirmar entrega #{completeOrder.orderNumber}?
            </h3>
            <p className="text-xs text-[var(--muted)]">{completeOrder.collect.label}</p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCompleteOrder(null)}
                className="rounded-lg border border-[var(--border)] px-3 py-2 text-xs font-semibold"
              >
                Voltar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void sendRunCommand(completeOrder, 'complete')}
                className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white"
              >
                Confirmar entrega
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmEndShift && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 space-y-3">
            <h3 className="font-bold">Encerrar jornada?</h3>
            <p className="text-xs text-[var(--muted)]">
              O compartilhamento de localização será desligado imediatamente. Pedidos em andamento permanecem abertos para a loja acompanhar.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmEndShift(false)}
                className="rounded-lg border border-[var(--border)] px-3 py-2 text-xs font-semibold"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void setShiftState('ended')}
                className="rounded-lg bg-red-600 px-3 py-2 text-xs font-semibold text-white"
              >
                Encerrar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

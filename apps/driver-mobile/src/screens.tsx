import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Bike,
  CheckCircle2,
  ChevronRight,
  Coins,
  HelpCircle,
  Home,
  LogOut,
  MapPin,
  Moon,
  Navigation,
  Package,
  Phone,
  Power,
  RefreshCw,
  RotateCcw,
  Shield,
  Sun,
  User,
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
import { DriverRouteMap } from './components/DriverRouteMap';
import { apiFetch, getApiBaseUrl, getNativeAuthConfiguration, getSupabase } from './lib/client';
import {
  ensureNativePushPermission,
  getDriverLocationPlugin,
  isNativeAndroid,
} from './lib/native';
import { buildExternalNavigationUrls, formatDeliveryAddressText } from './lib/navigation';
import { getDriverInstallationId } from './lib/push';
import { useDriverSession } from './lib/session';

const NOTIF_PROMPTED_KEY = 'pedehub_driver_notif_prompted_v1';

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
        <div className="space-y-1.5 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-orange-500/15 text-orange-500">
            <Bike className="h-6 w-6" />
          </div>
          <h1 className="text-xl font-bold tracking-tight">PedeHub Entregador</h1>
          <p className="text-xs leading-relaxed text-[var(--muted)]">
            Entre com sua conta vinculada à loja para receber e acompanhar suas corridas.
          </p>
        </div>

        {(err || sessionError) && (
          <div className="rounded-xl bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400">
            {err || sessionError}
          </div>
        )}
        {info && (
          <div className="rounded-xl bg-emerald-500/10 p-3 text-xs text-emerald-600 dark:text-emerald-400">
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
              className="w-full rounded-xl border border-[var(--border)] bg-transparent px-3.5 py-2.5 text-sm"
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
              className="w-full rounded-xl border border-[var(--border)] bg-transparent px-3.5 py-2.5 text-sm"
            />
          </label>
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-xl bg-[var(--accent)] px-4 py-3 text-sm font-semibold text-white disabled:opacity-60"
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
          <h1 className="text-lg font-bold">Escolha sua unidade</h1>
          <p className="text-xs text-[var(--muted)]">Lojas com acesso ativo para entregas.</p>
        </div>
        <button
          type="button"
          onClick={() => void logout()}
          className="rounded-xl border border-[var(--border)] px-3 py-1.5 text-xs font-medium"
        >
          Sair
        </button>
      </div>

      {(err || error) && (
        <div className="rounded-xl bg-red-500/10 p-3 text-xs text-red-600">{err || error}</div>
      )}

      {memberships.length === 0 ? (
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 text-sm text-[var(--muted)]">
          Nenhuma unidade ativa encontrada para esta conta. Peça ao gestor da loja para enviar ou ativar seu convite de entregador.
        </div>
      ) : (
        <div className="space-y-3">
          {memberships.map((m) => (
            <div key={m.tenantId} className="space-y-2 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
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
                    className="flex w-full items-center justify-between rounded-xl border border-[var(--border)] px-3.5 py-3 text-left text-sm font-semibold hover:bg-black/5 dark:hover:bg-white/5"
                  >
                    <span>{s.storeName}</span>
                    <span className="text-xs font-semibold text-[var(--accent)]">
                      {busyId === s.storeId ? 'Abrindo...' : 'Entrar'}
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

function getPrimaryRunAction(run: DriverAppRun): { command: DriverRunCommand; label: string } | null {
  if (run.runState === 'offered' && run.allowedCommands.includes('accept')) {
    return { command: 'accept', label: 'Aceitar corrida' };
  }
  if (run.runState === 'accepted') {
    if (run.allowedCommands.includes('pickup')) return { command: 'pickup', label: 'Confirmar retirada' };
    if (run.allowedCommands.includes('depart')) return { command: 'depart', label: 'Iniciar entrega' };
  }
  if (run.runState === 'picked_up' && run.allowedCommands.includes('depart')) {
    return { command: 'depart', label: 'Iniciar entrega' };
  }
  if (run.runState === 'en_route') {
    if (run.allowedCommands.includes('arrive_destination')) {
      return { command: 'arrive_destination', label: 'Cheguei ao endereço' };
    }
    if (run.allowedCommands.includes('complete')) return { command: 'complete', label: 'Concluir entrega' };
  }
  if (run.runState === 'at_destination' && run.allowedCommands.includes('complete')) {
    return { command: 'complete', label: 'Concluir entrega' };
  }
  if (run.runState === 'exception' && run.allowedCommands.includes('resume')) {
    return { command: 'resume', label: 'Retomar tentativa' };
  }
  return null;
}

export function DriverShell({ dark, onToggleTheme }: { dark: boolean; onToggleTheme: () => void }) {
  const { session, memberships, scope, clearScope, logout, revalidate, setActiveShiftRef } = useDriverSession();
  const [tab, setTab] = useState<'home' | 'deliveries' | 'earnings' | 'profile'>('home');
  const [state, setState] = useState<DriverAppStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [notice, setNotice] = useState('');
  const [onlineNet, setOnlineNet] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);

  const [permState, setPermState] = useState({
    fine: false,
    coarse: false,
    background: false,
    notifications: false,
  });
  const [showNotifPrompt, setShowNotifPrompt] = useState(false);
  const permsOnboardedRef = useRef(false);
  const autoConsentRequestedRef = useRef<string | null>(null);
  const [pendingLocationPrompt, setPendingLocationPrompt] = useState<{
    run: DriverAppRun;
    command: DriverRunCommand;
  } | null>(null);
  const voluntaryGpsRevokedRef = useRef(false);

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

  const refreshPermissions = useCallback(async () => {
    if (!isNativeAndroid()) return;
    const plugin = getDriverLocationPlugin();
    if (!plugin) return;
    try {
      const p = await plugin.getPermissionState();
      setPermState({
        fine: Boolean(p.fine),
        coarse: Boolean(p.coarse),
        background: Boolean(p.background),
        notifications: Boolean(p.notifications),
      });
      const alreadyPrompted =
        typeof localStorage !== 'undefined' && localStorage.getItem(NOTIF_PROMPTED_KEY) === '1';
      if (!p.notifications && !alreadyPrompted) {
        setShowNotifPrompt(true);
      } else if (p.notifications) {
        setShowNotifPrompt(false);
      }
    } catch {
      /* noop */
    }
  }, []);

  // Solicitação automática de todas as permissões necessárias no primeiro login
  useEffect(() => {
    if (!isNativeAndroid() || !session?.user?.id || permsOnboardedRef.current) return;
    const onboardKey = `pedehub_driver_perms_onboarded_v1:${session.user.id}`;
    const alreadyDone = typeof localStorage !== 'undefined' && localStorage.getItem(onboardKey) === '1';
    if (alreadyDone) {
      permsOnboardedRef.current = true;
      return;
    }
    permsOnboardedRef.current = true;
    void (async () => {
      try {
        const plugin = getDriverLocationPlugin();
        if (!plugin) return;
        const current = await plugin.getPermissionState();
        if (!current.notifications) {
          await ensureNativePushPermission();
        }
        let locState = current;
        if (!current.fine && !current.coarse) {
          locState = await plugin.requestLocationPermission();
        }
        if ((locState.fine || locState.coarse) && !locState.background) {
          await plugin.requestBackgroundLocationPermission().catch(() => undefined);
        }
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(onboardKey, '1');
          localStorage.setItem(NOTIF_PROMPTED_KEY, '1');
        }
      } finally {
        await refreshPermissions();
      }
    })();
  }, [session?.user?.id, refreshPermissions]);

  useEffect(() => {
    void refreshPermissions();
    const onFocus = () => void refreshPermissions();
    window.addEventListener('focus', onFocus);
    const up = () => setOnlineNet(true);
    const down = () => setOnlineNet(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, [refreshPermissions]);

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

  const currentEnRouteRun = useMemo(
    () => state?.active.find((r) => r.isCurrentStop && r.runState === 'en_route') ?? null,
    [state],
  );
  const lastGpsKeyRef = useRef<string | null>(null);
  const [gpsRetry,setGpsRetry]=useState(0);
  const [gpsStatus,setGpsStatus]=useState<{running:boolean;lastSentAt:string|null;lastError:string|null}|null>(null);
  useEffect(()=>{
    const plugin=getDriverLocationPlugin();
    if(!plugin)return;
    const check=()=>{
      if(document.hidden||presence?.status!=='online'||!presence.gpsConsent)return;
      void plugin.getTrackingStatus().then(status=>{
        setGpsStatus(status);
        if(status.notificationRevokedSession===presence.sessionId+':'+presence.generation){
          voluntaryGpsRevokedRef.current=true;lastGpsKeyRef.current=null;return;
        }
        if(!status.running&&!voluntaryGpsRevokedRef.current){lastGpsKeyRef.current=null;setGpsRetry(r=>r+1)}
      }).catch(()=>undefined)
    };
    check();const timer=setInterval(check,15000);document.addEventListener('visibilitychange',check);
    return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',check)};
  },[presence?.sessionId,presence?.generation,presence?.status,presence?.gpsConsent]);

  // Quando online com permissão de localização concedida, sincroniza o consentimento GPS
  // automaticamente para que o entregador permaneça rastreável mesmo sem entrega ativa.
  useEffect(() => {
    const hasOsPerm = permState.fine || permState.coarse;
    if (
      !isNativeAndroid() ||
      !hasOsPerm ||
      voluntaryGpsRevokedRef.current ||
      !presence?.sessionId ||
      !presence?.generation ||
      presence.status !== 'online' ||
      presence.gpsConsent
    ) {
      return;
    }
    const consentKey = `${presence.sessionId}:${presence.generation}`;
    if (autoConsentRequestedRef.current === consentKey) return;
    autoConsentRequestedRef.current = consentKey;
    void apiFetch('/driver-app/session/gps-consent', {
      method: 'POST',
      token,
      tenantId,
      storeId,
      body: JSON.stringify({
        sessionId: presence.sessionId,
        generation: presence.generation,
        granted: true,
      }),
      onUnauthorized: onUnauth,
    })
      .then(() => loadState(true))
      .catch(() => {
        autoConsentRequestedRef.current = null;
      });
  }, [
    permState.fine,
    permState.coarse,
    presence?.sessionId,
    presence?.generation,
    presence?.status,
    presence?.gpsConsent,
    token,
    tenantId,
    storeId,
    onUnauth,
    loadState,
  ]);

  useEffect(() => {
    const plugin = getDriverLocationPlugin();
    if (!plugin) return;
    const hasOsPerm = permState.fine || permState.coarse;
    // Rastreamento contínuo enquanto online com consentimento GPS, com ou sem entrega ativa.
    const shouldTrack =
      Boolean(presence?.sessionId && presence?.generation) &&
      presence?.status === 'online' &&
      Boolean(presence?.gpsConsent) &&
      !voluntaryGpsRevokedRef.current &&
      hasOsPerm;

    const activeOrderId = currentEnRouteRun?.orderId ?? null;
    const activeAssignmentVersion = currentEnRouteRun?.assignmentVersion ?? null;

    const key = shouldTrack
      ? `${presence!.sessionId}:${presence!.generation}:${activeOrderId ?? 'idle'}:${activeAssignmentVersion ?? 0}`
      : null;

    if (!key) {
      if (lastGpsKeyRef.current !== null) {
        lastGpsKeyRef.current = null;
        void plugin.stopTracking({ revokeConsent: false }).catch(() => undefined);
      }
      return;
    }
    if (lastGpsKeyRef.current === key) return;
    lastGpsKeyRef.current = key;
    void plugin
      .startTracking({
        apiUrl: getApiBaseUrl(),
        ...getNativeAuthConfiguration(),
        accessToken: token,
        tenantId,
        storeId,
        sessionId: presence!.sessionId!,
        generation: presence!.generation!,
        ...(activeOrderId ? { orderId: activeOrderId, assignmentVersion: activeAssignmentVersion! } : {}),
        intervalSeconds: DRIVER_LOCATION_INTERVAL_SECONDS,
      })
      .catch(() => {
        lastGpsKeyRef.current = null;
      });
  }, [
    presence?.sessionId,
    presence?.generation,
    presence?.status,
    presence?.gpsConsent,
    permState.fine,
    permState.coarse,
    currentEnRouteRun?.orderId,
    currentEnRouteRun?.assignmentVersion,
    gpsRetry,
    token,
    tenantId,
    storeId,
  ]);

  const startOnline = async () => {
    setBusy(true);
    setErr('');
    try {
      voluntaryGpsRevokedRef.current = false;
      const installationId = await getDriverInstallationId();
      await apiFetch('/driver-app/session/start', {
        method: 'POST',
        token,
        tenantId,
        storeId,
        body: JSON.stringify({ installationId }),
        onUnauthorized: onUnauth,
      });
      setNotice('Você está online para receber entregas.');
      await loadState(true);
    } catch (e: any) {
      setErr(e?.message || 'Não foi possível ficar online agora.');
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
        lastGpsKeyRef.current = null;
        await getDriverLocationPlugin()?.stopTracking({ revokeConsent: true }).catch(() => undefined);
      }
      await apiFetch('/driver-app/session/state', {
        method: 'POST',
        token,
        tenantId,
        storeId,
        body: JSON.stringify({ sessionId: presence.sessionId, generation: presence.generation, next }),
        onUnauthorized: onUnauth,
      });
      setNotice(
        next === 'returned'
          ? 'Retorno à loja registrado.'
          : next === 'ended'
            ? 'Você ficou offline.'
            : next === 'paused'
              ? 'Disponibilidade pausada.'
              : 'Você está online.',
      );
      setConfirmEndShift(false);
      await loadState(true);
    } catch (e: any) {
      setErr(e?.message || 'Não foi possível atualizar sua disponibilidade.');
    } finally {
      setBusy(false);
    }
  };

  const revokeLocationSharing = async () => {
    if (!presence?.sessionId || !presence?.generation) return;
    setBusy(true);
    voluntaryGpsRevokedRef.current = true;
    lastGpsKeyRef.current = null;
    try {
      await getDriverLocationPlugin()?.stopTracking({ revokeConsent: true }).catch(() => undefined);
      await apiFetch('/driver-app/location/stop', {
        method: 'POST',
        token,
        tenantId,
        storeId,
        body: JSON.stringify({
          sessionId: presence.sessionId,
          generation: presence.generation,
          revokeConsent: true,
        }),
        onUnauthorized: onUnauth,
      });
      setNotice('Compartilhamento de localização interrompido.');
      await loadState(true);
    } catch (e: any) {
      setErr(e?.message || 'Interrompido localmente; tente sincronizar ao reconectar.');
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
      setErr('Fique online para atualizar suas corridas.');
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
      setNotice('Entrega atualizada.');
      await loadState(true);
    } catch (e: any) {
      setErr(e?.message || 'Não foi possível concluir a ação.');
      await loadState(true);
    } finally {
      setBusy(false);
    }
  };

  const handlePrimaryRunAction = async (run: DriverAppRun, command: DriverRunCommand) => {
    if (command === 'complete') {
      setCompleteOrder(run);
      return;
    }
    if (
      isNativeAndroid() &&
      (command === 'pickup' || command === 'depart') &&
      !voluntaryGpsRevokedRef.current &&
      (!presence?.gpsConsent || (!permState.fine && !permState.coarse))
    ) {
      setPendingLocationPrompt({ run, command });
      return;
    }
    await sendRunCommand(run, command);
  };

  const handleConfirmLocationAndContinue = async (grantGps: boolean) => {
    const pending = pendingLocationPrompt;
    setPendingLocationPrompt(null);
    if (!pending || !presence?.sessionId || !presence?.generation) return;

    if (grantGps) {
      try {
        voluntaryGpsRevokedRef.current = false;
        const perm = await getDriverLocationPlugin()?.requestLocationPermission();
        if (perm) {
          setPermState((prev) => ({ ...prev, fine: Boolean(perm.fine), coarse: Boolean(perm.coarse) }));
        }
        if (!perm || perm.fine || perm.coarse) {
          await apiFetch('/driver-app/session/gps-consent', {
            method: 'POST',
            token,
            tenantId,
            storeId,
            body: JSON.stringify({ sessionId: presence.sessionId, generation: presence.generation, granted: true }),
            onUnauthorized: onUnauth,
          });
        }
      } catch {
        /* fallback manual transparente */
      }
    }
    await sendRunCommand(pending.run, pending.command);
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

  const activeRuns = state?.active ?? [];
  const offers = activeRuns.filter((r) => r.runState === 'offered');
  const ongoingRuns = activeRuns.filter((r) => r.runState !== 'offered');
  const currentRun =
    ongoingRuns.find((r) => r.isCurrentStop) ?? ongoingRuns[0] ?? offers[0] ?? null;

  const isOnline = presence?.status === 'online';
  const isPaused = presence?.status === 'paused';
  const totalStoresCount = memberships.reduce((acc, m) => acc + m.stores.length, 0);
  const earningsSummary = state?.earningsSummary;

  const statusChip = isOnline
    ? ongoingRuns.some((r) => r.runState === 'en_route' || r.runState === 'at_destination')
      ? { label: 'Em entrega', cls: 'bg-sky-500/15 text-sky-600 dark:text-sky-400' }
      : { label: 'Online', cls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' }
    : isPaused
      ? { label: 'Em pausa', cls: 'bg-amber-500/15 text-amber-600 dark:text-amber-400' }
      : { label: 'Offline', cls: 'bg-slate-500/15 text-[var(--muted)]' };

  return (
    <div className="flex h-full flex-col">
      <header className="safe-top flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--card)] px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <p className="truncate text-sm font-bold">{scope?.storeName}</p>
            <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${statusChip.cls}`}>
              {statusChip.label}
            </span>
          </div>
          <p className="truncate text-[11px] text-[var(--muted)]">{scope?.tenantName}</p>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void loadState(false)}
            className="rounded-xl border border-[var(--border)] p-2"
            aria-label="Atualizar"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={onToggleTheme}
            className="rounded-xl border border-[var(--border)] p-2"
            aria-label="Alternar tema"
          >
            {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
        </div>
      </header>

      <main className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {!onlineNet && (
          <div className="flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
            <WifiOff className="h-4 w-4 shrink-0 text-amber-500" />
            <span>Sem conexão no momento. Suas atualizações aguardam o retorno da rede.</span>
          </div>
        )}
        {err && (
          <div className="flex items-center justify-between gap-2 rounded-xl bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400">
            <span>{err}</span>
            <button type="button" onClick={() => setErr('')} className="font-semibold">Fechar</button>
          </div>
        )}
        {notice && (
          <div className="flex items-center justify-between gap-2 rounded-xl bg-emerald-500/10 p-3 text-xs text-emerald-700 dark:text-emerald-400">
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice('')} className="font-semibold">OK</button>
          </div>
        )}

        {tab === 'home' && (
          <div className="space-y-4">
            {!isNativeAndroid() && (
              <div data-testid="web-limits-note" className="rounded-xl border border-[var(--border)] bg-[var(--card)] px-3.5 py-2.5 text-xs text-[var(--muted)]">
                Versão web: sem notificações nativas (FCM) e sem GPS em segundo plano. Mantenha a aba aberta e atualize para ver novas corridas.
              </div>
            )}

            {isNativeAndroid() && presence?.status==='online' && presence.gpsConsent && <div role="status" className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3 text-xs">
              <strong>{gpsStatus?.running && gpsStatus.lastSentAt && Date.now()-Date.parse(gpsStatus.lastSentAt)<120000?'Localização compartilhada':'Aguardando sinal de localização'}</strong>
              {gpsStatus?.lastSentAt&&<p>Último envio: {new Date(gpsStatus.lastSentAt).toLocaleTimeString('pt-BR')}</p>}
              {gpsStatus?.lastError&&<p>{gpsStatus.lastError}</p>}
              <p>O compartilhamento continua enquanto estiver online, inclusive com a tela bloqueada, se o Android mantiver o serviço e a rede disponíveis.</p>
            </div>}
            {isNativeAndroid() && showNotifPrompt && (
              <div className="space-y-2 rounded-2xl border border-orange-500/40 bg-orange-500/10 p-4">
                <div className="flex items-start gap-2.5">
                  <Bell className="mt-0.5 h-5 w-5 shrink-0 text-orange-500" />
                  <div>
                    <p className="text-sm font-bold">Receber alertas de novas corridas</p>
                    <p className="text-xs text-[var(--muted)]">
                      Ative as notificações para saber na hora quando a loja enviar uma entrega para você.
                    </p>
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      localStorage.setItem(NOTIF_PROMPTED_KEY, '1');
                      await ensureNativePushPermission();
                      await refreshPermissions();
                      setShowNotifPrompt(false);
                    }}
                    className="rounded-xl bg-[var(--accent)] px-3.5 py-2 text-xs font-semibold text-white"
                  >
                    Ativar notificações
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      localStorage.setItem(NOTIF_PROMPTED_KEY, '1');
                      setShowNotifPrompt(false);
                    }}
                    className="rounded-xl border border-[var(--border)] px-3 py-2 text-xs font-semibold"
                  >
                    Agora não
                  </button>
                </div>
              </div>
            )}

            <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs text-[var(--muted)]">Sua disponibilidade</p>
                  <p className="text-lg font-bold">
                    {isOnline ? 'Pronto para entregar' : isPaused ? 'Pausa na operação' : 'Você está offline'}
                  </p>
                </div>
                <div className={`flex h-11 w-11 items-center justify-center rounded-2xl ${isOnline ? 'bg-emerald-500/15 text-emerald-500' : 'bg-slate-500/15 text-[var(--muted)]'}`}>
                  <Power className="h-5 w-5" />
                </div>
              </div>

              {!isOnline && !isPaused ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void startOnline()}
                  className="w-full rounded-xl bg-[var(--accent)] py-3.5 text-sm font-bold text-white shadow-sm disabled:opacity-60"
                >
                  Ficar online
                </button>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  {isPaused ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void setShiftState('online')}
                      className="rounded-xl bg-[var(--accent)] py-3 text-sm font-bold text-white"
                    >
                      Voltar online
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void setShiftState('paused')}
                      className="rounded-xl border border-[var(--border)] py-3 text-sm font-semibold"
                    >
                      Pausar
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmEndShift(true)}
                    className="rounded-xl border border-red-500/40 py-3 text-sm font-semibold text-red-600 dark:text-red-400"
                  >
                    Ficar offline
                  </button>
                </div>
              )}

              {(isOnline || isPaused) && activeRuns.length === 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void setShiftState('returned')}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-[var(--border)] py-2.5 text-xs font-semibold"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Confirmar retorno à loja
                </button>
              )}
            </div>

            {offers.length > 0 && (
              <button
                type="button"
                onClick={() => setTab('deliveries')}
                className="flex w-full items-center justify-between rounded-2xl border border-orange-500/40 bg-orange-500/10 p-4 text-left"
              >
                <div>
                  <p className="text-sm font-bold text-orange-600 dark:text-orange-400">
                    {offers.length} nova(s) entrega(s) aguardando aceite
                  </p>
                  <p className="text-xs text-[var(--muted)]">Toque para revisar e aceitar</p>
                </div>
                <ChevronRight className="h-5 w-5 text-orange-500" />
              </button>
            )}

            {ongoingRuns.length > 0 ? (
              <button
                type="button"
                onClick={() => setTab('deliveries')}
                className="w-full rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 text-left space-y-1.5"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-orange-500">
                    Entrega em andamento
                  </span>
                  <ChevronRight className="h-4 w-4 text-[var(--muted)]" />
                </div>
                <p className="text-base font-bold">
                  Pedido #{ongoingRuns[0]!.orderNumber} · {ongoingRuns[0]!.customerName || 'Cliente'}
                </p>
                <p className="text-xs text-[var(--muted)]">
                  {DELIVERY_RUN_STATE_LABELS[ongoingRuns[0]!.runState]} · {formatDeliveryAddressText(ongoingRuns[0]!.deliveryAddress) || 'Ver endereço'}
                </p>
              </button>
            ) : (
              offers.length === 0 && (
                <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 text-center space-y-1">
                  <Package className="mx-auto h-6 w-6 text-[var(--muted)]" />
                  <p className="text-sm font-semibold">Nenhuma entrega atribuída no momento</p>
                  <p className="text-xs text-[var(--muted)]">
                    {isOnline
                      ? 'Mantenha-se online. Assim que a loja atribuir um pedido, ele aparece aqui.'
                      : 'Fique online quando estiver pronto para receber pedidos da loja.'}
                  </p>
                </div>
              )
            )}

            <button
              type="button"
              onClick={() => setTab('earnings')}
              className="flex w-full items-center justify-between rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 text-left"
            >
              <div className="space-y-0.5">
                <p className="text-xs text-[var(--muted)]">Resumo de ganhos (30 dias)</p>
                {earningsSummary?.configured ? (
                  <p className="text-base font-bold">
                    {money(earningsSummary.totals.totalAccruedCents)}{' '}
                    <span className="text-xs font-normal text-[var(--muted)]">
                      ({earningsSummary.totals.deliveredCount} entrega(s))
                    </span>
                  </p>
                ) : (
                  <p className="text-sm font-medium text-[var(--muted)]">
                    {state?.completed.length ?? 0} entrega(s) concluída(s) recentemente
                  </p>
                )}
              </div>
              <ChevronRight className="h-5 w-5 text-[var(--muted)]" />
            </button>
          </div>
        )}

        {tab === 'deliveries' && (
          <div className="space-y-4">
            {offers.length > 0 && (
              <div className="space-y-2">
                <h2 className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
                  Novas ofertas ({offers.length})
                </h2>
                {offers.map((run) => (
                  <div key={`${run.orderId}-${run.assignmentVersion}`} className="rounded-2xl border border-orange-500/40 bg-[var(--card)] p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-base font-bold">Pedido #{run.orderNumber}</p>
                        <p className="text-xs text-[var(--muted)]">
                          Bairro: {formatDeliveryAddressText(run.deliveryAddress) || 'Consulte na loja'}
                        </p>
                      </div>
                      {run.estimatedEarning?.status === 'estimated' && (
                        <span className="rounded-lg bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                          Ganho est. {money(run.estimatedEarning.amountCents)}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[var(--muted)]">
                      {run.collect.label}
                      {run.collect.mode === 'collect' ? `: ${money(run.collect.amountCents)}` : ''}
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={busy || !isOnline}
                        onClick={() => void handlePrimaryRunAction(run, 'accept')}
                        className="rounded-xl bg-[var(--accent)] py-2.5 text-sm font-bold text-white disabled:opacity-50"
                      >
                        Aceitar
                      </button>
                      <button
                        type="button"
                        disabled={busy || !isOnline}
                        onClick={() => setRejectOrder(run)}
                        className="rounded-xl border border-[var(--border)] py-2.5 text-sm font-semibold disabled:opacity-50"
                      >
                        Recusar
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {(ongoingRuns.length > 0 || (activeRuns.length === 0 && state?.storeOrigin)) && (
              <DriverRouteMap
                runs={ongoingRuns}
                currentRun={currentRun && currentRun.runState !== 'offered' ? currentRun : null}
                storeOrigin={state?.storeOrigin ?? null}
                route={state?.currentRoute ?? null}
                returnRoute={state?.returnRoute ?? null}
              />
            )}

            {ongoingRuns.length > 0 && (
              <div className="space-y-3">
                <h2 className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
                  Paradas em andamento ({ongoingRuns.length})
                </h2>
                {ongoingRuns.map((run) => {
                  const primary = getPrimaryRunAction(run);
                  const navAddr: Record<string, unknown> = { ...(run.deliveryAddress ?? {}) };
                  if (run.destinationCoordinates) {
                    navAddr.latitude = run.destinationCoordinates.latitude;
                    navAddr.longitude = run.destinationCoordinates.longitude;
                  }
                  const nav = buildExternalNavigationUrls(navAddr);

                  return (
                    <div
                      key={`${run.orderId}-${run.assignmentVersion}`}
                      className={`rounded-2xl border bg-[var(--card)] p-4 space-y-3 ${
                        run.isCurrentStop ? 'border-orange-500/60 shadow-sm' : 'border-[var(--border)]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="rounded-md bg-slate-500/15 px-2 py-0.5 text-[11px] font-bold">
                              Parada {run.stopSequence}
                            </span>
                            <span className="text-base font-bold">Pedido #{run.orderNumber}</span>
                          </div>
                          <p className="text-xs font-medium text-[var(--accent)]">
                            {DELIVERY_RUN_STATE_LABELS[run.runState]}
                          </p>
                        </div>
                        {run.estimatedEarning?.status === 'estimated' && (
                          <span className="rounded-lg bg-emerald-500/10 px-2 py-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                            Est.: {money(run.estimatedEarning.amountCents)}
                          </span>
                        )}
                      </div>

                      <div className="space-y-1 text-sm">
                        <p className="font-semibold">{run.customerName || 'Cliente'}</p>
                        <p className="text-xs text-[var(--muted)]">
                          {formatDeliveryAddressText(run.deliveryAddress) || 'Endereço não informado'}
                        </p>
                        {run.notes && (
                          <p className="rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-xs">
                            Obs.: {run.notes}
                          </p>
                        )}
                        {run.customerPhone && (
                          <a
                            href={`tel:${run.customerPhone}`}
                            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)] pt-1"
                          >
                            <Phone className="h-3.5 w-3.5" />
                            {run.customerPhone}
                          </a>
                        )}
                      </div>

                      {run.items.length > 0 && (
                        <div className="rounded-xl border border-[var(--border)] px-3 py-2 text-xs space-y-0.5">
                          {run.items.map((item, idx) => (
                            <p key={idx}>
                              {item.quantity}x {item.productName} {item.variantName ? `(${item.variantName})` : ''}
                            </p>
                          ))}
                        </div>
                      )}

                      <div
                        className={`rounded-xl px-3 py-2 text-xs font-semibold ${
                          run.collect.mode === 'collect'
                            ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                            : run.collect.mode === 'unknown'
                              ? 'bg-red-500/10 text-red-600'
                              : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                        }`}
                      >
                        {run.collect.label}
                        {run.collect.mode === 'collect' ? `: ${money(run.collect.amountCents)}` : ''}
                      </div>

                      {primary && (
                        <button
                          type="button"
                          disabled={busy || !isOnline}
                          onClick={() => void handlePrimaryRunAction(run, primary.command)}
                          className="w-full rounded-xl bg-[var(--accent)] py-3 text-sm font-bold text-white disabled:opacity-50"
                        >
                          {primary.label}
                        </button>
                      )}

                      <div className="flex flex-wrap gap-2">
                        {(run.runState === 'accepted' || run.runState === 'picked_up') && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void notifyStoreArrival(run)}
                            className="rounded-xl border border-[var(--border)] px-3 py-2 text-xs font-semibold"
                          >
                            Cheguei na loja
                          </button>
                        )}
                        {run.allowedCommands.includes('exception') && (
                          <button
                            type="button"
                            disabled={busy || !isOnline}
                            onClick={() => setExceptionOrder(run)}
                            className="rounded-xl border border-amber-500/40 px-3 py-2 text-xs font-semibold text-amber-600"
                          >
                            Reportar problema
                          </button>
                        )}
                        {run.allowedCommands.includes('reject') && (
                          <button
                            type="button"
                            disabled={busy || !isOnline}
                            onClick={() => setRejectOrder(run)}
                            className="rounded-xl border border-[var(--border)] px-3 py-2 text-xs font-semibold"
                          >
                            Recusar
                          </button>
                        )}
                        {nav.googleMapsUrl && (
                          <a
                            href={nav.googleMapsUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-xl border border-[var(--border)] px-3 py-2 text-xs font-semibold"
                          >
                            <Navigation className="h-3.5 w-3.5" /> Maps
                          </a>
                        )}
                        {nav.wazeUrl && (
                          <a
                            href={nav.wazeUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-xl border border-[var(--border)] px-3 py-2 text-xs font-semibold"
                          >
                            <Navigation className="h-3.5 w-3.5" /> Waze
                          </a>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {activeRuns.length === 0 && (
              <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 text-center space-y-1">
                <p className="text-sm font-semibold">Sem corridas ativas agora</p>
                <p className="text-xs text-[var(--muted)]">
                  Novas entregas enviadas pela loja aparecerão aqui automaticamente.
                </p>
              </div>
            )}

            {(state?.completed.length ?? 0) > 0 && (
              <div className="space-y-2 pt-2">
                <h2 className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
                  Concluídas recentemente
                </h2>
                {state!.completed.map((c) => (
                  <div
                    key={c.orderId}
                    className="flex items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--card)] px-3.5 py-2.5 text-sm"
                  >
                    <span className="font-semibold">Pedido #{c.orderNumber}</span>
                    <span className="text-xs text-[var(--muted)]">
                      {c.completedAt ? new Date(c.completedAt).toLocaleString('pt-BR') : 'Entregue'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'earnings' && (
          <div className="space-y-4">
            {!earningsSummary || !earningsSummary.configured ? (
              <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5 space-y-2">
                <div className="flex items-center gap-2">
                  <Coins className="h-5 w-5 text-[var(--muted)]" />
                  <h2 className="text-base font-bold">Ganhos da operação</h2>
                </div>
                <p className="text-sm text-[var(--muted)]">
                  Esta unidade ainda não configurou regra de remuneração para sua conta. Suas entregas concluídas continuam registradas normalmente.
                </p>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4">
                    <p className="text-xs text-[var(--muted)]">Total apurado (30d)</p>
                    <p className="mt-1 text-xl font-bold">{money(earningsSummary.totals.totalAccruedCents)}</p>
                  </div>
                  <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4">
                    <p className="text-xs text-[var(--muted)]">Estimado em aberto</p>
                    <p className="mt-1 text-xl font-bold text-orange-500">
                      {money(earningsSummary.totals.estimatedActiveCents)}
                    </p>
                  </div>
                </div>

                {earningsSummary.openShift && (
                  <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs">
                    <p className="font-semibold text-emerald-700 dark:text-emerald-300">
                      Turno remunerado aberto ({earningsSummary.openShift.competenceDate})
                    </p>
                    <p className="text-[var(--muted)]">
                      Diária prevista: {money(earningsSummary.openShift.dailyRateCents)} (consolidada ao fechar o turno pela loja).
                    </p>
                  </div>
                )}

                {earningsSummary.totals.pendingCount > 0 && (
                  <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">
                    Você possui {earningsSummary.totals.pendingCount} entrega(s) aguardando confirmação de distância/taxa pela loja.
                  </div>
                )}

                <p className="text-[11px] text-[var(--muted)]">{earningsSummary.disclaimer}</p>

                <div className="space-y-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
                    Lançamentos das entregas
                  </h3>
                  {earningsSummary.earnings.length === 0 ? (
                    <p className="rounded-xl border border-[var(--border)] bg-[var(--card)] p-4 text-xs text-[var(--muted)]">
                      Nenhum ganho apurado nos últimos 30 dias.
                    </p>
                  ) : (
                    earningsSummary.earnings.map((e) => (
                      <div
                        key={e.id}
                        className="flex items-center justify-between rounded-xl border border-[var(--border)] bg-[var(--card)] px-3.5 py-3 text-sm"
                      >
                        <div>
                          <p className="font-semibold">Pedido #{e.orderNumber ?? '—'}</p>
                          <p className="text-xs text-[var(--muted)]">
                            {new Date(e.completedAt).toLocaleString('pt-BR')}
                            {e.status === 'pending_resolution' ? ' · Aguardando conferência da loja' : ''}
                          </p>
                        </div>
                        <span className="font-bold">
                          {e.status === 'pending_resolution' ? 'Pendente' : money(e.amountCents)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {tab === 'profile' && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 space-y-2">
              <p className="text-xs text-[var(--muted)]">Conta e unidade</p>
              <p className="text-sm font-bold">{session?.user?.email}</p>
              <p className="text-xs text-[var(--muted)]">
                Unidade ativa: <strong className="text-[var(--fg)]">{scope?.storeName}</strong> ({scope?.tenantName})
              </p>
              {totalStoresCount > 1 && (
                <button
                  type="button"
                  onClick={() => void clearScope()}
                  className="mt-2 w-full rounded-xl border border-[var(--border)] py-2.5 text-xs font-semibold"
                >
                  Trocar unidade
                </button>
              )}
            </div>

            <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 space-y-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
                Preferências
              </p>
              <button
                type="button"
                onClick={onToggleTheme}
                className="flex w-full items-center justify-between rounded-xl border border-[var(--border)] px-3.5 py-2.5 text-sm font-medium"
              >
                <span>Aparência</span>
                <span className="text-xs text-[var(--muted)]">{dark ? 'Escuro' : 'Claro'}</span>
              </button>
            </div>

            {(() => {
              const hasLocPerm = permState.fine || permState.coarse;
              const pendingItems: Array<{ id: string; label: string; actionLabel: string; onRequest: () => Promise<void> }> = [];
              if (isNativeAndroid()) {
                if (!permState.notifications) {
                  pendingItems.push({
                    id: 'notifications',
                    label: 'Notificações de novas corridas',
                    actionLabel: 'Permitir',
                    onRequest: async () => {
                      await ensureNativePushPermission();
                      await refreshPermissions();
                    },
                  });
                }
                if (!hasLocPerm) {
                  pendingItems.push({
                    id: 'location',
                    label: 'Localização (GPS)',
                    actionLabel: 'Permitir',
                    onRequest: async () => {
                      await getDriverLocationPlugin()?.requestLocationPermission();
                      await refreshPermissions();
                    },
                  });
                } else if (!permState.background) {
                  pendingItems.push({
                    id: 'background_location',
                    label: 'Localização em segundo plano (Permitir o tempo todo)',
                    actionLabel: 'Configurar',
                    onRequest: async () => {
                      await getDriverLocationPlugin()?.openAppLocationSettings();
                      await refreshPermissions();
                    },
                  });
                }
                if (hasLocPerm && presence?.sessionId && presence?.status === 'online' && !presence?.gpsConsent) {
                  pendingItems.push({
                    id: 'gps_consent',
                    label: 'Compartilhamento de localização na operação',
                    actionLabel: 'Ativar',
                    onRequest: async () => {
                      voluntaryGpsRevokedRef.current = false;
                      await apiFetch('/driver-app/session/gps-consent', {
                        method: 'POST',
                        token,
                        tenantId,
                        storeId,
                        body: JSON.stringify({
                          sessionId: presence.sessionId,
                          generation: presence.generation,
                          granted: true,
                        }),
                        onUnauthorized: onUnauth,
                      });
                      await getDriverLocationPlugin()?.allowTrackingAgain({sessionId:presence.sessionId!,generation:presence.generation!});
                      setGpsRetry(r=>r+1);
                      await loadState(true);
                    },
                  });
                }
              }

              // No Android, oculta permissões já concedidas: só exibe o card quando houver pendências ou controle de revogação ativo.
              if (isNativeAndroid() && pendingItems.length === 0 && !presence?.gpsConsent) {
                return null;
              }

              return (
                <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 space-y-3">
                  <div className="flex items-center gap-2">
                    <Shield className="h-4 w-4 text-[var(--accent)]" />
                    <p className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
                      {pendingItems.length > 0 ? 'Permissões pendentes' : 'Privacidade'}
                    </p>
                  </div>
                  {isNativeAndroid() ? (
                    <div className="space-y-2 text-xs">
                      {pendingItems.map((item) => (
                        <div
                          key={item.id}
                          className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/5 px-3 py-2.5"
                        >
                          <span className="font-medium">{item.label}</span>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void item.onRequest()}
                            className="shrink-0 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-xs font-semibold text-white"
                          >
                            {item.actionLabel}
                          </button>
                        </div>
                      ))}
                      {presence?.gpsConsent && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void revokeLocationSharing()}
                          className="w-full rounded-xl border border-amber-500/40 py-2.5 text-xs font-semibold text-amber-600"
                        >
                          Interromper compartilhamento de localização
                        </button>
                      )}
                    </div>
                  ) : (
                    <p className="text-xs text-[var(--muted)]">
                      No navegador, o compartilhamento automático de localização em segundo plano e as notificações nativas ficam desativados. Para esses recursos, use o aplicativo Android PedeHub Entregador.
                    </p>
                  )}
                </div>
              );
            })()}

            <div className="rounded-2xl border border-[var(--border)] bg-[var(--card)] p-4 space-y-1.5 text-xs text-[var(--muted)]">
              <p className="flex items-center gap-1.5 font-semibold text-[var(--fg)]">
                <HelpCircle className="h-4 w-4" /> Ajuda rápida
              </p>
              <p>
                Caso tenha dificuldade com algum pedido ou endereço, use "Reportar problema" na corrida ou fale diretamente com a equipe da loja.
              </p>
            </div>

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

      <nav className="safe-bottom grid grid-cols-4 border-t border-[var(--border)] bg-[var(--card)]">
        {[
          { id: 'home' as const, label: 'Início', icon: Home },
          { id: 'deliveries' as const, label: offers.length ? `Entregas (${offers.length})` : 'Entregas', icon: MapPin },
          { id: 'earnings' as const, label: 'Ganhos', icon: Coins },
          { id: 'profile' as const, label: 'Perfil', icon: User },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`flex flex-col items-center gap-0.5 py-2.5 text-[11px] font-semibold ${
                active ? 'text-[var(--accent)]' : 'text-[var(--muted)]'
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {pendingLocationPrompt && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center">
          <div className="w-full max-w-sm space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5">
            <div className="flex items-center gap-2 text-[var(--accent)]">
              <MapPin className="h-5 w-5" />
              <h3 className="font-bold">Compartilhar localização na entrega</h3>
            </div>
            <p className="text-xs leading-relaxed text-[var(--muted)]">
              Autorize a localização enquanto estiver em rota para que a loja e o cliente acompanhem apenas a entrega atual. Você pode interromper em Perfil &gt; Privacidade ou na notificação.
            </p>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirmLocationAndContinue(true)}
                className="w-full rounded-xl bg-[var(--accent)] py-2.5 text-sm font-bold text-white"
              >
                Permitir e continuar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirmLocationAndContinue(false)}
                className="w-full rounded-xl border border-[var(--border)] py-2.5 text-xs font-semibold"
              >
                Continuar sem localização
              </button>
            </div>
          </div>
        </div>
      )}

      {rejectOrder && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center">
          <div className="w-full max-w-sm space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5">
            <h3 className="flex items-center gap-2 font-bold">
              <XCircle className="h-5 w-5 text-red-500" /> Recusar pedido #{rejectOrder.orderNumber}
            </h3>
            <input
              type="text"
              placeholder="Informe o motivo da recusa"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              className="w-full rounded-xl border border-[var(--border)] bg-transparent px-3 py-2 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRejectOrder(null)} className="rounded-xl border border-[var(--border)] px-3 py-2 text-xs font-semibold">Cancelar</button>
              <button
                type="button"
                disabled={busy || !rejectReason.trim()}
                onClick={() => void sendRunCommand(rejectOrder, 'reject', { reason: rejectReason.trim() })}
                className="rounded-xl bg-red-600 px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
              >
                Confirmar recusa
              </button>
            </div>
          </div>
        </div>
      )}

      {exceptionOrder && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center">
          <div className="w-full max-w-sm space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5">
            <h3 className="flex items-center gap-2 font-bold">
              <AlertTriangle className="h-5 w-5 text-amber-500" /> Reportar problema
            </h3>
            <select
              value={exceptionKind}
              onChange={(e) => setExceptionKind(e.target.value as DeliveryExceptionKind)}
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-sm"
            >
              {Object.entries(DELIVERY_EXCEPTION_LABELS).map(([k, label]) => (
                <option key={k} value={k}>{label}</option>
              ))}
            </select>
            <input
              type="text"
              placeholder="Descreva o ocorrido"
              value={exceptionReason}
              onChange={(e) => setExceptionReason(e.target.value)}
              className="w-full rounded-xl border border-[var(--border)] bg-transparent px-3 py-2 text-sm"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setExceptionOrder(null)} className="rounded-xl border border-[var(--border)] px-3 py-2 text-xs font-semibold">Cancelar</button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void sendRunCommand(exceptionOrder, 'exception', { exceptionKind, reason: exceptionReason.trim() || undefined })}
                className="rounded-xl bg-amber-600 px-3 py-2 text-xs font-semibold text-white"
              >
                Enviar
              </button>
            </div>
          </div>
        </div>
      )}

      {completeOrder && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center">
          <div className="w-full max-w-sm space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5">
            <h3 className="flex items-center gap-2 font-bold">
              <CheckCircle2 className="h-5 w-5 text-emerald-500" /> Concluir pedido #{completeOrder.orderNumber}?
            </h3>
            <p className="text-xs text-[var(--muted)]">
              {completeOrder.collect.label}
              {completeOrder.collect.mode === 'collect' ? `: ${money(completeOrder.collect.amountCents)}` : ''}
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setCompleteOrder(null)} className="rounded-xl border border-[var(--border)] px-3 py-2 text-xs font-semibold">Voltar</button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void sendRunCommand(completeOrder, 'complete')}
                className="rounded-xl bg-emerald-600 px-3 py-2 text-xs font-semibold text-white"
              >
                Confirmar conclusão
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmEndShift && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center">
          <div className="w-full max-w-sm space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--card)] p-5">
            <h3 className="font-bold">Ficar offline?</h3>
            <p className="text-xs text-[var(--muted)]">
              O compartilhamento de localização é encerrado na hora. Pedidos em andamento continuam abertos para acompanhamento da loja.
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setConfirmEndShift(false)} className="rounded-xl border border-[var(--border)] px-3 py-2 text-xs font-semibold">Cancelar</button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void setShiftState('ended')}
                className="rounded-xl bg-red-600 px-3 py-2 text-xs font-semibold text-white"
              >
                Ficar offline
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

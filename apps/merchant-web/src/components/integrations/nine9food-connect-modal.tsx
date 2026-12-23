'use client';

import * as React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Loader2,
  RefreshCw,
  Settings2,
  Store,
  Unplug,
  X,
} from 'lucide-react';
import { Badge, Button, Input, Label } from '@saas/ui';
import type {
  IntegrationConnectionSummary,
  Nine9FoodAuthorizedShopCandidate,
  Start99FoodAuthorizationResponse,
  Verify99FoodAuthorizationResponse,
} from '@saas/contracts';
import { apiClient } from '@/lib/api-client';

interface Props {
  open: boolean;
  onClose: () => void;
  tenantId: string;
  storeId: string;
  connection: IntegrationConnectionSummary | null;
  canManage: boolean;
  canSync: boolean;
  onUpdated: () => Promise<void> | void;
}

const SESSION_KEY_PREFIX = 'saas_99food_auth_';

function loadPendingAuth(storeId: string): { state: string; authorizationUrl: string } | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(`${SESSION_KEY_PREFIX}${storeId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { state?: string; authorizationUrl?: string };
    if (parsed.state && parsed.authorizationUrl) {
      return { state: parsed.state, authorizationUrl: parsed.authorizationUrl };
    }
    return null;
  } catch {
    return null;
  }
}

function savePendingAuth(storeId: string, state: string, authorizationUrl: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(
      `${SESSION_KEY_PREFIX}${storeId}`,
      JSON.stringify({ state, authorizationUrl }),
    );
  } catch {
    // ignore storage errors
  }
}

function clearPendingAuth(storeId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(`${SESSION_KEY_PREFIX}${storeId}`);
  } catch {
    // ignore storage errors
  }
}

function sanitizeErrorMessage(raw: string): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .replace(/(token|secret|password|apikey)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
    .trim();
}

function formatNine9FoodError(
  err: unknown,
  context: 'start' | 'verify' | 'bind' | 'reconnect' | 'sync' | 'settings' | 'disconnect',
): string {
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : undefined;
  const rawMessage = err instanceof Error ? err.message : '';
  const lower = rawMessage.toLowerCase();

  if (
    (err instanceof Error && err.name === 'AbortError') ||
    status === 408 ||
    status === 504 ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('tempo limite') ||
    lower.includes('etimedout')
  ) {
    return 'A 99Food demorou para responder (tempo limite excedido). Sua sessão foi mantida; aguarde alguns segundos e tente novamente.';
  }

  if (
    err instanceof TypeError ||
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('err_network') ||
    lower.includes('econnrefused') ||
    lower.includes('network request failed')
  ) {
    return 'Falha de rede ao comunicar com o servidor. Verifique sua conexão e tente novamente.';
  }

  if (
    status === 429 ||
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('muitas requisições') ||
    lower.includes('limite de requisições')
  ) {
    return 'Muitas tentativas em sequência. Aguarde alguns segundos antes de tentar novamente.';
  }

  if (lower.includes('10101') || lower.includes('ainda não disponibilizou o token')) {
    return 'A 99Food ainda não disponibilizou o token da loja (código 10101). Conclua a autorização no portal da 99Food e clique em Confirmar autorização novamente.';
  }

  if (
    lower.includes('sessão') && lower.includes('expirad') ||
    lower.includes('state') && lower.includes('expirad') ||
    lower.includes('session expired')
  ) {
    return 'Sessão de autorização expirada. Clique em "Tentar novamente" para gerar um novo link de conexão.';
  }

  if (
    lower.includes('autorização pendente') ||
    lower.includes('awaiting_authorization') ||
    lower.includes('ainda não autoriz')
  ) {
    return 'Autorização ainda pendente na 99Food. Conclua a aprovação na página oficial e tente confirmar novamente.';
  }

  if (
    status === 404 ||
    lower.includes('não encontrad') ||
    lower.includes('not found')
  ) {
    return 'Loja não encontrada entre os estabelecimentos autorizados da 99Food. Confira o shop_id informado e tente novamente.';
  }

  if (
    status === 409 ||
    lower.includes('já está vinculad') ||
    lower.includes('vínculo existente') ||
    lower.includes('already bound')
  ) {
    const safe = sanitizeErrorMessage(rawMessage);
    return safe || 'Este estabelecimento já possui um vínculo existente. Verifique o shop_id ou desconecte a integração anterior.';
  }

  const safe = sanitizeErrorMessage(rawMessage);
  if (safe) return safe;

  switch (context) {
    case 'start':
      return 'Não foi possível iniciar a conexão com a 99Food. Tente novamente.';
    case 'verify':
      return 'Não conseguimos confirmar a autorização ainda. Tente novamente.';
    case 'bind':
      return 'Erro ao vincular estabelecimento selecionado.';
    case 'reconnect':
      return 'Não foi possível reconectar automaticamente. Tente conectar novamente.';
    case 'sync':
      return 'Falha ao sincronizar com a 99Food.';
    case 'settings':
      return 'Não foi possível salvar preferências.';
    case 'disconnect':
      return 'Erro ao desconectar 99Food.';
  }
}

export function Nine9FoodConnectModal({
  open,
  onClose,
  tenantId,
  storeId,
  connection,
  canManage,
  canSync,
  onUpdated,
}: Props) {
  const titleId = React.useId();
  const dialogRef = React.useRef<HTMLElement>(null);
  const restoreFocusRef = React.useRef<HTMLElement | null>(null);

  const [busy, setBusy] = React.useState(false);
  const [feedback, setFeedback] = React.useState<string>('');
  const [errorMsg, setErrorMsg] = React.useState<string>('');
  const [pendingAuth, setPendingAuth] = React.useState<{
    state: string;
    authorizationUrl: string;
  } | null>(null);
  const [candidates, setCandidates] = React.useState<Nine9FoodAuthorizedShopCandidate[]>([]);
  const [selectedShopId, setSelectedShopId] = React.useState<string>('');
  const [requiresShopIdInput, setRequiresShopIdInput] = React.useState(false);
  const [confirmedShopId, setConfirmedShopId] = React.useState('');
  const [selectedEnvironment, setSelectedEnvironment] = React.useState<'sandbox' | 'production'>(() => {
    if (connection?.environment === 'production') return 'production';
    if (connection?.mode === 'live_api' && connection?.sandboxEndpointConfigured === false) {
      return 'production';
    }
    return 'sandbox';
  });
  const [showConfig, setShowConfig] = React.useState(false);
  const [showSupportAssociate, setShowSupportAssociate] = React.useState(false);

  const [localConnection, setLocalConnection] = React.useState<IntegrationConnectionSummary | null>(
    connection,
  );
  const busyRef = React.useRef(busy);
  const onCloseRef = React.useRef(onClose);

  React.useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  React.useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const [autoAcceptOrders, setAutoAcceptOrders] = React.useState(
    connection?.autoAcceptOrders ?? false,
  );
  const [syncMenuAvailability, setSyncMenuAvailability] = React.useState(
    connection?.syncMenuAvailability ?? true,
  );
  const [manualStoreId, setManualStoreId] = React.useState('');
  const [manualStoreName, setManualStoreName] = React.useState('');

  React.useEffect(() => {
    setLocalConnection(connection);
  }, [connection]);

  React.useEffect(() => {
    setAutoAcceptOrders(connection?.autoAcceptOrders ?? false);
    setSyncMenuAvailability(connection?.syncMenuAvailability ?? true);
    const activeConn = localConnection ?? connection;
    const sandboxAvailable =
      Boolean(activeConn?.sandboxEndpointConfigured) ||
      activeConn?.mode === 'sandbox_simulation';
    if (!sandboxAvailable && activeConn?.mode === 'live_api') {
      setSelectedEnvironment('production');
    } else if (connection?.environment === 'production' || connection?.environment === 'sandbox') {
      setSelectedEnvironment(connection.environment);
    }
  }, [
    connection?.autoAcceptOrders,
    connection?.syncMenuAvailability,
    connection?.environment,
    connection?.mode,
    connection?.sandboxEndpointConfigured,
    localConnection,
  ]);

  // Inicializa ou restaura a sessão apenas ao abrir o modal ou trocar a loja ativa.
  React.useEffect(() => {
    if (!open) return;
    setErrorMsg('');
    setFeedback('');
    setCandidates([]);
    setSelectedShopId('');
    setRequiresShopIdInput(false);
    setConfirmedShopId('');
    setShowConfig(false);
    setShowSupportAssociate(false);
    setLocalConnection(connection);
    setPendingAuth(loadPendingAuth(storeId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, storeId]);

  // Gerencia foco, bloqueio de scroll e tecla Escape sem reiniciar o estado da autorização.
  React.useEffect(() => {
    if (!open) return;

    restoreFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialogRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busyRef.current) {
        event.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
      restoreFocusRef.current?.focus();
    };
  }, [open]);

  if (!open) return null;

  const effectiveConnection = localConnection ?? connection;
  const status = effectiveConnection?.status ?? 'not_configured';
  const isConnected = status === 'connected';
  const isAwaiting = status === 'awaiting_authorization' || Boolean(pendingAuth);
  const isError = status === 'error';

  const modalTitle = isConnected
    ? '99Food conectada'
    : requiresShopIdInput
      ? 'Confirmar ID do estabelecimento 99Food'
      : candidates.length > 1
        ? 'Escolha sua loja da 99Food'
        : isAwaiting && !isError
          ? 'Concluir autorização na 99Food'
          : 'Conectar sua loja à 99Food';

  const handleStartAuthorization = async () => {
    setBusy(true);
    setErrorMsg('');
    setFeedback('');
    setCandidates([]);
    setRequiresShopIdInput(false);
    try {
      const res = await apiClient<Start99FoodAuthorizationResponse>(
        '/integrations/99food/self-service/start',
        {
          method: 'POST',
          tenantId,
          storeId,
          body: JSON.stringify({ environment: selectedEnvironment }),
        },
      );
      savePendingAuth(storeId, res.state, res.authorizationUrl);
      setPendingAuth({ state: res.state, authorizationUrl: res.authorizationUrl });
      setLocalConnection(res.connection);
      setFeedback(
        'Abrimos a página oficial da 99Food. Autorize o acesso e depois clique em Confirmar autorização.',
      );
      if (typeof window !== 'undefined') {
        try {
          window.open(res.authorizationUrl, '_blank', 'noopener,noreferrer');
        } catch {
          // fallback visível no botão "Abrir página da 99Food"
        }
      }
      await onUpdated();
    } catch (err) {
      setErrorMsg(formatNine9FoodError(err, 'start'));
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyAuthorization = async () => {
    if (!pendingAuth?.state) {
      setErrorMsg('Sessão de autorização não encontrada nesta aba. Clique em Tentar novamente para gerar um novo link.');
      return;
    }
    setBusy(true);
    setErrorMsg('');
    setFeedback('');
    try {
      const res = await apiClient<Verify99FoodAuthorizationResponse>(
        '/integrations/99food/self-service/verify',
        {
          method: 'POST',
          tenantId,
          storeId,
          body: JSON.stringify({ state: pendingAuth.state }),
        },
      );
      if (res.authorized && res.state === 'CONNECTED') {
        clearPendingAuth(storeId);
        setPendingAuth(null);
        setCandidates([]);
        setRequiresShopIdInput(false);
        setConfirmedShopId('');
        setLocalConnection(res.connection);
        setFeedback(res.message || 'Loja conectada com sucesso à 99Food.');
        await onUpdated();
      } else if (res.state === 'AUTHORIZED_SHOP_SELECTION_REQUIRED') {
        setLocalConnection(res.connection);
        if (res.requiresShopIdConfirmation || res.candidates.length === 0) {
          setCandidates([]);
          setRequiresShopIdInput(true);
          setFeedback(res.message);
        } else {
          setCandidates(res.candidates);
          setSelectedShopId(res.candidates[0]?.shopId ?? '');
          setRequiresShopIdInput(false);
          setFeedback(res.message);
        }
      } else {
        setLocalConnection(res.connection);
        setFeedback(res.message);
      }
    } catch (err) {
      setErrorMsg(formatNine9FoodError(err, 'verify'));
    } finally {
      setBusy(false);
    }
  };

  const handleBindSelectedShop = async (explicitShopId?: string) => {
    const targetShopId = (explicitShopId ?? selectedShopId).trim();
    if (!targetShopId) return;
    if (!pendingAuth?.state) {
      setErrorMsg('Sessão de autorização expirada ou ausente. Gere um novo link de conexão.');
      return;
    }
    setBusy(true);
    setErrorMsg('');
    setFeedback('');
    try {
      const chosen = candidates.find((c) => c.shopId === targetShopId);
      const res = await apiClient<Verify99FoodAuthorizationResponse>(
        '/integrations/99food/self-service/bind',
        {
          method: 'POST',
          tenantId,
          storeId,
          body: JSON.stringify({
            shopId: targetShopId,
            shopName: chosen?.shopName ?? undefined,
            state: pendingAuth.state,
          }),
        },
      );
      clearPendingAuth(storeId);
      setPendingAuth(null);
      setCandidates([]);
      setRequiresShopIdInput(false);
      setConfirmedShopId('');
      setLocalConnection(res.connection);
      setFeedback(res.message || 'Loja vinculada com sucesso.');
      await onUpdated();
    } catch (err) {
      setErrorMsg(formatNine9FoodError(err, 'bind'));
    } finally {
      setBusy(false);
    }
  };

  const handleReconnect = async () => {
    setBusy(true);
    setErrorMsg('');
    setFeedback('');
    try {
      const res = await apiClient<IntegrationConnectionSummary>('/integrations/99food/reconnect', {
        method: 'POST',
        tenantId,
        storeId,
      });
      setLocalConnection(res);
      setFeedback('Conexão com a 99Food restaurada com sucesso.');
      await onUpdated();
    } catch (err) {
      setErrorMsg(formatNine9FoodError(err, 'reconnect'));
    } finally {
      setBusy(false);
    }
  };

  const handleSyncNow = async () => {
    setBusy(true);
    setErrorMsg('');
    setFeedback('');
    try {
      const res = await apiClient<{
        importedCount?: number;
        processedCount?: number;
        mode?: string;
        message?: string;
      }>(
        '/integrations/99food/poll',
        {
          method: 'POST',
          tenantId,
          storeId,
          body: JSON.stringify({}),
        },
      );
      const count = Number(res.importedCount ?? res.processedCount ?? 0);
      if (count > 0) {
        setFeedback(`Sincronização concluída: ${count} pedido(s)/evento(s) atualizado(s).`);
      } else if (res.message) {
        setFeedback(res.message);
      } else {
        setFeedback('Sincronização concluída. Nenhum pedido pendente no momento.');
      }
      await onUpdated();
    } catch (err) {
      setErrorMsg(formatNine9FoodError(err, 'sync'));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveOperationalSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErrorMsg('');
    setFeedback('');
    try {
      await apiClient('/integrations/99food/settings', {
        method: 'PATCH',
        tenantId,
        storeId,
        body: JSON.stringify({
          autoAcceptOrders,
          syncMenuAvailability,
          ...(manualStoreId.trim() ? { externalStoreId: manualStoreId.trim() } : {}),
          ...(manualStoreName.trim() ? { externalStoreName: manualStoreName.trim() } : {}),
        }),
      });
      setFeedback('Preferências da loja atualizadas com sucesso.');
      setShowConfig(false);
      setShowSupportAssociate(false);
      await onUpdated();
    } catch (err) {
      setErrorMsg(formatNine9FoodError(err, 'settings'));
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    if (
      typeof window !== 'undefined' &&
      !window.confirm('Deseja realmente desconectar sua loja da 99Food?')
    ) {
      return;
    }
    setBusy(true);
    setErrorMsg('');
    setFeedback('');
    try {
      await apiClient('/integrations/99food/disconnect', {
        method: 'POST',
        tenantId,
        storeId,
      });
      clearPendingAuth(storeId);
      setPendingAuth(null);
      setCandidates([]);
      setRequiresShopIdInput(false);
      setConfirmedShopId('');
      setLocalConnection(null);
      setFeedback('Sua loja foi desconectada da 99Food.');
      await onUpdated();
    } catch (err) {
      setErrorMsg(formatNine9FoodError(err, 'disconnect'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <section
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="max-h-[90dvh] w-full overflow-y-auto rounded-t-3xl border border-border bg-card text-foreground shadow-2xl outline-none sm:max-w-lg sm:rounded-2xl"
      >
        <header className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-border bg-card px-6 py-4">
          <div className="flex items-center gap-3 min-w-0">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-amber-400 text-slate-950 font-black text-sm">
              99
            </span>
            <div className="min-w-0">
              <h2 id={titleId} className="truncate text-lg font-bold text-foreground">
                {modalTitle}
              </h2>
              <p className="text-xs text-muted-foreground">Integração oficial 99Food</p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Fechar janela"
            className="rounded-lg p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
          >
            <X className="h-5 w-5" />
          </button>
        </header>

        <div className="space-y-5 p-6">
          {feedback && (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3.5 text-sm text-emerald-700 dark:text-emerald-300"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{feedback}</span>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-destructive/40 bg-destructive/10 p-3.5 text-sm text-destructive"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {isConnected && effectiveConnection ? (
            <div className="space-y-5">
              <div className="rounded-xl border border-border bg-muted/30 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Store className="h-4 w-4 shrink-0 text-amber-500" />
                    <span className="truncate font-semibold text-foreground">
                      {effectiveConnection.externalStoreName || 'Loja vinculada na 99Food'}
                    </span>
                  </div>
                  <Badge variant="success">Conectado</Badge>
                </div>

                {effectiveConnection.mode === 'sandbox_simulation' && (
                  <p className="text-xs text-amber-700 dark:text-amber-300">
                    Ambiente em validação controlada antes da homologação comercial.
                  </p>
                )}

                <div className="grid grid-cols-1 gap-2 text-xs text-muted-foreground sm:grid-cols-2">
                  <div>
                    <span className="block font-medium text-foreground">Recebimento de pedidos</span>
                    <span>Ativo na central de pedidos</span>
                  </div>
                  <div>
                    <span className="block font-medium text-foreground">Sincronização de status</span>
                    <span>
                      {effectiveConnection.autoAcceptOrders
                        ? 'Com aceite automático'
                        : 'Aceite manual na central'}
                    </span>
                  </div>
                  <div className="sm:col-span-2">
                    <span className="font-medium text-foreground">Última sincronização: </span>
                    {effectiveConnection.lastSyncAt
                      ? new Date(effectiveConnection.lastSyncAt).toLocaleString('pt-BR')
                      : 'Aguardando primeiro pedido ou sincronização'}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {canSync && (
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy}
                    onClick={() => void handleSyncNow()}
                  >
                    {busy ? (
                      <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                    ) : (
                      <RefreshCw className="mr-1.5 h-4 w-4" />
                    )}
                    Sincronizar
                  </Button>
                )}

                {canManage && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => setShowConfig((v) => !v)}
                  >
                    <Settings2 className="mr-1.5 h-4 w-4" />
                    Configurar
                  </Button>
                )}

                {canManage && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => void handleDisconnect()}
                    className="text-destructive hover:bg-destructive/10"
                  >
                    <Unplug className="mr-1.5 h-4 w-4" />
                    Desconectar
                  </Button>
                )}
              </div>

              {showConfig && canManage && (
                <form
                  onSubmit={handleSaveOperationalSettings}
                  className="space-y-4 rounded-xl border border-border bg-muted/20 p-4"
                >
                  <p className="text-sm font-semibold text-foreground">Preferências operacionais</p>
                  <label className="flex items-center justify-between gap-3 text-sm">
                    <span>Aceitar novos pedidos da 99Food automaticamente</span>
                    <input
                      type="checkbox"
                      checked={autoAcceptOrders}
                      onChange={(e) => setAutoAcceptOrders(e.target.checked)}
                      className="h-4 w-4 rounded border-border accent-primary"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-3 text-sm">
                    <span>Sincronizar abertura e fechamento da loja</span>
                    <input
                      type="checkbox"
                      checked={syncMenuAvailability}
                      onChange={(e) => setSyncMenuAvailability(e.target.checked)}
                      className="h-4 w-4 rounded border-border accent-primary"
                    />
                  </label>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border">
                    <span className="text-xs text-muted-foreground">
                      Os produtos são identificados pelo SKU cadastrado no Cardápio.
                    </span>
                    <Button type="submit" size="sm" disabled={busy}>
                      Salvar preferências
                    </Button>
                  </div>
                </form>
              )}
            </div>
          ) : requiresShopIdInput ? (
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                void handleBindSelectedShop(confirmedShopId);
              }}
            >
              <p className="text-sm text-muted-foreground">
                Quando a 99Food não envia a confirmação automática para esta sessão, basta informar o{' '}
                <strong className="text-foreground">ID da loja (shop_id)</strong> visível no Portal
                de Parceiros da 99Food para concluir o vínculo com segurança.
              </p>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-foreground" htmlFor="nine9food-confirm-shop-id">
                  ID da loja na 99Food (shop_id)
                </label>
                <Input
                  id="nine9food-confirm-shop-id"
                  value={confirmedShopId}
                  onChange={(e) => setConfirmedShopId(e.target.value)}
                  placeholder="Ex.: 72057594037927999"
                  required
                />
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void handleStartAuthorization()}
                >
                  Tentar novamente
                </Button>
                <Button type="submit" disabled={busy || !confirmedShopId.trim()}>
                  {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                  Comprovar e vincular loja
                </Button>
              </div>
            </form>
          ) : candidates.length > 1 ? (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Encontramos mais de um estabelecimento autorizado na sua conta 99Food. Selecione qual
                corresponde a esta loja:
              </p>
              <div className="space-y-2">
                {candidates.map((cand) => (
                  <label
                    key={cand.shopId}
                    className={`flex cursor-pointer items-center justify-between gap-3 rounded-xl border p-3.5 transition-colors ${
                      selectedShopId === cand.shopId
                        ? 'border-primary bg-primary/5'
                        : 'border-border hover:bg-muted/40'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <input
                        type="radio"
                        name="nine9food_shop_choice"
                        value={cand.shopId}
                        checked={selectedShopId === cand.shopId}
                        onChange={() => setSelectedShopId(cand.shopId)}
                        className="h-4 w-4 accent-primary"
                      />
                      <div className="min-w-0">
                        <p className="truncate font-medium text-foreground">
                          {cand.shopName || 'Estabelecimento 99Food'}
                        </p>
                        <p className="text-xs text-muted-foreground">Código: {cand.shopId}</p>
                      </div>
                    </div>
                  </label>
                ))}
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void handleStartAuthorization()}
                >
                  Tentar novamente
                </Button>
                <Button
                  type="button"
                  disabled={busy || !selectedShopId}
                  onClick={() => void handleBindSelectedShop()}
                >
                  {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                  Vincular loja selecionada
                </Button>
              </div>
            </div>
          ) : isAwaiting || isError ? (
            <div className="space-y-4">
              <div className="flex items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4">
                <Loader2
                  className={`mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400 ${
                    isError ? '' : 'animate-spin'
                  }`}
                />
                <div className="space-y-1 text-sm">
                  <p className="font-semibold text-foreground">
                    {isError
                      ? 'Não conseguimos concluir a autorização'
                      : 'Aguardando confirmação da 99Food'}
                  </p>
                  <p className="text-muted-foreground">
                    {effectiveConnection?.lastError ||
                      'Conclua a autorização da sua loja no site da 99Food e depois clique no botão abaixo para ativar.'}
                  </p>
                </div>
              </div>

              {pendingAuth?.authorizationUrl && (
                <a
                  href={pendingAuth.authorizationUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Abrir página de autorização da 99Food
                </a>
              )}

              <div className="flex flex-wrap items-center gap-2">
                {canManage && (
                  <Button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleVerifyAuthorization()}
                  >
                    {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                    Confirmar autorização
                  </Button>
                )}
                {canManage && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void handleStartAuthorization()}
                  >
                    Tentar novamente
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              <div className="space-y-2">
                <p className="text-sm text-foreground">
                  Receba seus pedidos da 99Food diretamente na sua central de pedidos.
                </p>
                <p className="text-xs text-muted-foreground">
                  Você será direcionado à 99Food para autorizar o acesso à sua loja.
                </p>
              </div>

              {(Boolean(effectiveConnection?.sandboxEndpointConfigured) ||
                effectiveConnection?.mode === 'sandbox_simulation') && (
                <div className="space-y-2 rounded-xl border border-border bg-muted/20 p-3">
                  <p className="text-xs font-semibold text-foreground">Ambiente de conexão</p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedEnvironment('sandbox')}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                        selectedEnvironment === 'sandbox'
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-border text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      Sandbox / Homologação (padrão)
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedEnvironment('production')}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                        selectedEnvironment === 'production'
                          ? 'border-amber-500 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                          : 'border-border text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      Produção
                    </button>
                  </div>
                  {selectedEnvironment === 'production' && (
                    <p className="text-xs text-amber-700 dark:text-amber-300">
                      Atenção: o ambiente de Produção conecta diretamente à API oficial de pedidos
                      reais da 99Food.
                    </p>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                {canManage && (
                  <Button
                    type="button"
                    size="md"
                    disabled={busy}
                    onClick={() => void handleStartAuthorization()}
                  >
                    {busy ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : (
                      <ExternalLink className="mr-2 h-4 w-4" />
                    )}
                    Conectar com 99Food
                  </Button>
                )}

                {canManage && effectiveConnection?.externalStoreId && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void handleReconnect()}
                  >
                    Reconectar loja
                  </Button>
                )}
              </div>

              {canManage && (
                <div className="border-t border-border pt-3">
                  <button
                    type="button"
                    onClick={() => setShowSupportAssociate((v) => !v)}
                    className="flex w-full items-center justify-between text-xs text-muted-foreground hover:text-foreground"
                  >
                    <span>Precisa informar a loja manualmente com apoio do suporte?</span>
                    {showSupportAssociate ? (
                      <ChevronUp className="h-4 w-4" />
                    ) : (
                      <ChevronDown className="h-4 w-4" />
                    )}
                  </button>

                  {showSupportAssociate && (
                    <form
                      onSubmit={handleSaveOperationalSettings}
                      className="mt-3 space-y-3 rounded-xl border border-border bg-muted/20 p-3.5"
                    >
                      <div className="space-y-1">
                        <Label htmlFor="support-store-id">Código da loja na 99Food</Label>
                        <Input
                          id="support-store-id"
                          value={manualStoreId}
                          onChange={(e) => setManualStoreId(e.target.value)}
                          placeholder="Informe apenas se orientado pelo suporte"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor="support-store-name">Nome da loja (opcional)</Label>
                        <Input
                          id="support-store-name"
                          value={manualStoreName}
                          onChange={(e) => setManualStoreName(e.target.value)}
                          placeholder="Ex: Matriz Centro"
                        />
                      </div>
                      <Button type="submit" size="sm" variant="outline" disabled={busy}>
                        Associar loja
                      </Button>
                    </form>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}


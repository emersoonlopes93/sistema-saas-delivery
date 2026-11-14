'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  Activity,
  CheckCircle2,
  GitMerge,
  Play,
  PowerOff,
  RefreshCw,
  Save,
  ShieldAlert,
  Store,
} from 'lucide-react';
import { Badge, Button, Card, CardContent, EmptyState, ErrorState, LoadingState } from '@saas/ui';
import { Permissions } from '@saas/permissions';
import type { IntegrationConnectionSummary } from '@saas/contracts';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';

export default function Nine9FoodIntegrationPage() {
  const {
    tenantId,
    storeId,
    integrationsEnabled,
    can,
    loading: shellLoading,
    error: shellError,
  } = useMerchantAdmin();

  const [conn, setConn] = React.useState<IntegrationConnectionSummary | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [actionBusy, setActionBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [feedback, setFeedback] = React.useState('');

  // Form states
  const [enabled, setEnabled] = React.useState(true);
  const [environment, setEnvironment] = React.useState<'sandbox' | 'production'>('sandbox');
  const [mode, setMode] = React.useState<'sandbox_simulation' | 'live_api'>('sandbox_simulation');
  const [externalStoreId, setExternalStoreId] = React.useState('');
  const [externalStoreName, setExternalStoreName] = React.useState('');
  const [clientId, setClientId] = React.useState('');
  const [clientSecret, setClientSecret] = React.useState('');
  const [webhookSecret, setWebhookSecret] = React.useState('');
  const [autoAcceptOrders, setAutoAcceptOrders] = React.useState(false);
  const [pollingEnabled, setPollingEnabled] = React.useState(true);
  const [syncMenuAvailability, setSyncMenuAvailability] = React.useState(true);
  const [providerFeeRatePercent, setProviderFeeRatePercent] = React.useState('12');

  const canView = integrationsEnabled && can(Permissions.INTEGRATIONS_VIEW);
  const canManage = integrationsEnabled && can(Permissions.INTEGRATIONS_MANAGE);
  const canSync = integrationsEnabled && can(Permissions.INTEGRATIONS_SYNC);

  const load = React.useCallback(async () => {
    if (!tenantId || !storeId || !canView) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await apiClient<IntegrationConnectionSummary>('/integrations/99food/connection', {
        tenantId,
        storeId,
      });
      setConn(res);
      setEnabled(res.enabled || res.status === 'not_configured');
      setEnvironment(res.environment);
      setMode(res.mode);
      setExternalStoreId(res.externalStoreId ?? '');
      setExternalStoreName(res.externalStoreName ?? '');
      setAutoAcceptOrders(res.autoAcceptOrders);
      setPollingEnabled(res.pollingEnabled);
      setSyncMenuAvailability(res.syncMenuAvailability);
      setProviderFeeRatePercent(String(res.providerFeeRateBps / 100));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar configuração 99Food.');
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId, canView]);

  React.useEffect(() => {
    if (!shellLoading) void load();
  }, [shellLoading, load]);

  React.useEffect(() => {
    const onStoreChange = () => void load();
    window.addEventListener('saas:store-change', onStoreChange);
    return () => window.removeEventListener('saas:store-change', onStoreChange);
  }, [load]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!canManage) return;
    setSaving(true);
    setError('');
    setFeedback('');
    try {
      const parsedFeeBps = Math.max(
        0,
        Math.min(5000, Math.round((Number(providerFeeRatePercent) || 0) * 100)),
      );
      const saved = await apiClient<IntegrationConnectionSummary>('/integrations/99food/connection', {
        method: 'PUT',
        tenantId,
        storeId,
        body: JSON.stringify({
          enabled,
          environment,
          mode,
          externalStoreId: externalStoreId.trim(),
          externalStoreName: externalStoreName.trim() || undefined,
          clientId: clientId.trim() || undefined,
          clientSecret: clientSecret.trim() || undefined,
          webhookSecret: webhookSecret.trim() || undefined,
          autoAcceptOrders,
          pollingEnabled,
          syncMenuAvailability,
          providerFeeRateBps: parsedFeeBps,
          markAuthorized: true,
        }),
      });
      setConn(saved);
      setClientSecret('');
      setWebhookSecret('');
      setFeedback('Configuração 99Food salva com segurança.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar conexão 99Food.');
    } finally {
      setSaving(false);
    }
  }

  async function handleManualPoll() {
    if (!canSync) return;
    setActionBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await apiClient<{ processedCount: number; simulated: boolean }>(
        '/integrations/99food/poll',
        { method: 'POST', tenantId, storeId, body: JSON.stringify({}) },
      );
      setFeedback(
        res.simulated
          ? `Polling executado em modo simulação (${res.processedCount} evento(s) reconciliado(s)).`
          : `Polling 99Food concluído (${res.processedCount} evento(s) processado(s)).`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao executar polling.');
    } finally {
      setActionBusy(false);
    }
  }

  async function handleSimulateOrder() {
    if (!canSync) return;
    setActionBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await apiClient<{ orderNumber?: number; externalOrderId: string }>(
        '/integrations/99food/simulate-order',
        { method: 'POST', tenantId, storeId, body: JSON.stringify({}) },
      );
      setFeedback(
        `Pedido simulado 99Food #${res.orderNumber ?? '-'} (${res.externalOrderId}) importado na Central de Pedidos e KDS.`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao simular pedido 99Food.');
    } finally {
      setActionBusy(false);
    }
  }

  async function handleSyncAvailability(storeOpen: boolean) {
    if (!canSync) return;
    setActionBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await apiClient<{ simulated: boolean }>('/integrations/99food/availability', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({ storeOpen }),
      });
      setFeedback(
        `Status da loja (${storeOpen ? 'ABERTA' : 'FECHADA'}) sincronizado com a 99Food${res.simulated ? ' (simulação local)' : ''}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao atualizar disponibilidade da loja.');
    } finally {
      setActionBusy(false);
    }
  }

  async function handleDisconnect() {
    if (!canManage) return;
    setActionBusy(true);
    setError('');
    setFeedback('');
    try {
      const res = await apiClient<IntegrationConnectionSummary>('/integrations/99food/disconnect', {
        method: 'POST',
        tenantId,
        storeId,
      });
      setConn(res);
      setEnabled(false);
      setFeedback('Integração 99Food desconectada e tokens locais revogados.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao desconectar 99Food.');
    } finally {
      setActionBusy(false);
    }
  }

  if (shellLoading || loading) return <LoadingState message="Carregando conector 99Food..." />;
  if (shellError) return <ErrorState message={shellError} />;
  if (!integrationsEnabled) {
    return (
      <EmptyState
        icon={Store}
        title="Módulo Integrações não habilitado"
        description="Habilite o módulo integrations no plano para configurar a 99Food."
      />
    );
  }
  if (!canView) {
    return <ErrorState message="Você não possui permissão para visualizar a integração 99Food." />;
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Conector Oficial 99Food"
        description="Configuração por loja, credenciais OAuth/HMAC protegidas no servidor, diagnóstico e sincronização manual."
        action={
          <div className="flex flex-wrap gap-2">
            <Link href="/integrations">
              <Button variant="outline" size="sm">Voltar ao Hub</Button>
            </Link>
            <Link href="/integrations/mappings">
              <Button variant="outline" size="sm">
                <GitMerge className="mr-1.5 h-4 w-4" />
                Mapeamentos
              </Button>
            </Link>
            <Link href="/integrations/events">
              <Button variant="outline" size="sm">
                <Activity className="mr-1.5 h-4 w-4" />
                Histórico & Fila
              </Button>
            </Link>
          </div>
        }
      />

      {error && (
        <div role="alert" className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      )}
      {feedback && (
        <div role="status" className="flex items-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{feedback}</span>
        </div>
      )}

      {conn && (
        <Card>
          <CardContent className="flex flex-col gap-4 p-5 lg:flex-row lg:items-center lg:justify-between">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge className="bg-amber-400 text-slate-950 font-bold">99Food</Badge>
                {conn.mode === 'sandbox_simulation' ? (
                  <Badge
                    variant="outline"
                    className="border-amber-500/50 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                  >
                    Simulação Local — sem conexão real
                  </Badge>
                ) : (
                  <Badge
                    variant={
                      conn.status === 'connected'
                        ? 'success'
                        : conn.status === 'error'
                          ? 'destructive'
                          : 'outline'
                    }
                  >
                    {conn.status === 'connected'
                      ? conn.environment === 'production'
                        ? 'Produção Autorizada'
                        : 'Sandbox Oficial Conectado'
                      : conn.status === 'awaiting_authorization'
                        ? 'Aguardando Autorização'
                        : conn.status === 'error'
                          ? 'Erro de Conexão'
                          : conn.status === 'disconnected'
                            ? 'Desconectado'
                            : 'Não Configurado'}
                  </Badge>
                )}
                <Badge variant="outline">Ambiente: {conn.environment}</Badge>
                <Badge variant="outline">
                  {conn.mode === 'live_api' ? 'Live API Oficial' : 'Simulação Local'}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                Última sincronização:{' '}
                {conn.lastSyncAt ? new Date(conn.lastSyncAt).toLocaleString('pt-BR') : 'Nenhuma ainda'}
                {conn.webhookUrl ? ` · Endpoint webhook HTTPS: ${conn.webhookUrl}` : ''}
              </p>
              {conn.lastError && (
                <p className="text-xs text-destructive">Último erro diagnosticado: {conn.lastError}</p>
              )}
            </div>

            {canSync && (
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={actionBusy || !conn.enabled}
                  onClick={() => void handleManualPoll()}
                >
                  <RefreshCw className="mr-1.5 h-4 w-4" />
                  Sincronizar agora (Polling)
                </Button>
                {conn.mode === 'sandbox_simulation' && (
                  <Button
                    size="sm"
                    disabled={actionBusy || !conn.enabled}
                    onClick={() => void handleSimulateOrder()}
                  >
                    <Play className="mr-1.5 h-4 w-4" />
                    Simular pedido 99Food
                  </Button>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="p-6">
          <form onSubmit={(e) => void handleSave(e)} className="space-y-5">
            <div className="grid gap-4 md:grid-cols-2">
              <label className="space-y-1.5 text-sm">
                <span className="font-medium">ID da loja na 99Food (externalStoreId) *</span>
                <input
                  required
                  value={externalStoreId}
                  onChange={(e) => setExternalStoreId(e.target.value)}
                  placeholder="ex.: 99f-store-kigula-01"
                  disabled={!canManage}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                />
              </label>

              <label className="space-y-1.5 text-sm">
                <span className="font-medium">Nome da loja na 99Food</span>
                <input
                  value={externalStoreName}
                  onChange={(e) => setExternalStoreName(e.target.value)}
                  placeholder="ex.: Kigula Delivery (99Food)"
                  disabled={!canManage}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                />
              </label>

              <label className="space-y-1.5 text-sm">
                <span className="font-medium">Ambiente</span>
                <select
                  value={environment}
                  onChange={(e) => setEnvironment(e.target.value as 'sandbox' | 'production')}
                  disabled={!canManage}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                >
                  <option value="sandbox">Sandbox / Homologação</option>
                  <option value="production">Produção</option>
                </select>
              </label>

              <label className="space-y-1.5 text-sm">
                <span className="font-medium">Modo de Operação</span>
                <select
                  value={mode}
                  onChange={(e) =>
                    setMode(e.target.value as 'sandbox_simulation' | 'live_api')
                  }
                  disabled={!canManage}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                >
                  <option value="sandbox_simulation">
                    Simulação Local Controlada (sem credenciais produtivas 99Food)
                  </option>
                  <option value="live_api">API Oficial 99Food (exige Client ID + Secret)</option>
                </select>
              </label>

              <label className="space-y-1.5 text-sm">
                <span className="font-medium">
                  OAuth Client ID {conn?.clientIdPreview ? `(atual: ${conn.clientIdPreview})` : ''}
                </span>
                <input
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  placeholder="Opcional em simulação; obrigatório em live_api"
                  disabled={!canManage}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                />
              </label>

              <label className="space-y-1.5 text-sm">
                <span className="font-medium">
                  OAuth Client Secret {conn?.hasClientSecret ? '(configurado e protegido)' : ''}
                </span>
                <input
                  type="password"
                  value={clientSecret}
                  onChange={(e) => setClientSecret(e.target.value)}
                  placeholder={conn?.hasClientSecret ? '•••••••• (deixe vazio para manter)' : 'Informe para live_api'}
                  disabled={!canManage}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                />
              </label>

              <label className="space-y-1.5 text-sm">
                <span className="font-medium">
                  Segredo HMAC Webhook {conn?.hasWebhookSecret ? '(configurado e protegido)' : ''}
                </span>
                <input
                  type="password"
                  value={webhookSecret}
                  onChange={(e) => setWebhookSecret(e.target.value)}
                  placeholder={conn?.hasWebhookSecret ? '•••••••• (deixe vazio para manter)' : 'Mínimo 8 caracteres'}
                  disabled={!canManage}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                />
              </label>

              <label className="space-y-1.5 text-sm">
                <span className="font-medium">Taxa média da plataforma 99Food (%)</span>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  max="50"
                  value={providerFeeRatePercent}
                  onChange={(e) => setProviderFeeRatePercent(e.target.value)}
                  disabled={!canManage}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                />
              </label>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  disabled={!canManage}
                />
                <span>Integração ativa</span>
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={autoAcceptOrders}
                  onChange={(e) => setAutoAcceptOrders(e.target.checked)}
                  disabled={!canManage}
                />
                <span>Auto-aceitar pedidos 99Food</span>
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={pollingEnabled}
                  onChange={(e) => setPollingEnabled(e.target.checked)}
                  disabled={!canManage}
                />
                <span>Reconciliação por polling</span>
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={syncMenuAvailability}
                  onChange={(e) => setSyncMenuAvailability(e.target.checked)}
                  disabled={!canManage}
                />
                <span>Sincronizar disponibilidade</span>
              </label>
            </div>

            <div className="rounded-lg border border-border/80 bg-muted/40 p-3 text-xs text-muted-foreground">
              <p className="inline-flex items-center gap-1.5 font-medium text-foreground">
                <ShieldAlert className="h-4 w-4 text-amber-500" />
                Segurança de credenciais e fluxo oficial
              </p>
              <p className="mt-1">
                Segredos OAuth e HMAC nunca retornam nas respostas da API nem são expostos ao navegador. Webhooks não assinados são recusados com HTTP 401.
              </p>
            </div>

            {canManage && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" disabled={saving}>
                    <Save className="mr-1.5 h-4 w-4" />
                    {saving ? 'Salvando...' : 'Salvar configuração'}
                  </Button>
                  {canSync && conn?.enabled && (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={actionBusy}
                        onClick={() => void handleSyncAvailability(true)}
                      >
                        Abrir loja na 99Food
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={actionBusy}
                        onClick={() => void handleSyncAvailability(false)}
                      >
                        Fechar loja na 99Food
                      </Button>
                    </>
                  )}
                </div>

                {conn && conn.status !== 'not_configured' && conn.status !== 'disconnected' && (
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    disabled={actionBusy}
                    onClick={() => void handleDisconnect()}
                  >
                    <PowerOff className="mr-1.5 h-4 w-4" />
                    Desconectar 99Food
                  </Button>
                )}
              </div>
            )}
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Plug,
  Printer,
  QrCode,
  RefreshCw,
  ShoppingBag,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  EmptyState,
  ErrorState,
  LoadingState,
} from '@saas/ui';
import { Permissions } from '@saas/permissions';
import type { IntegrationConnectionStatus, IntegrationsOverviewResponse } from '@saas/contracts';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { Nine9FoodConnectModal } from '@/components/integrations/nine9food-connect-modal';
import {
  MercadoPagoConnectModal,
  type MercadoPagoAccountStatus,
} from '@/components/integrations/mercadopago-connect-modal';
import { ResolveUnmappedProductModal } from '@/components/integrations/resolve-unmapped-product-modal';
import { apiClient } from '@/lib/api-client';

const STATUS_META: Record<
  IntegrationConnectionStatus,
  { label: string; variant: 'success' | 'default' | 'secondary' | 'destructive' | 'outline' }
> = {
  connected: { label: 'Conectado', variant: 'success' },
  awaiting_authorization: { label: 'Aguardando autorização', variant: 'default' },
  not_configured: { label: 'Não conectado', variant: 'outline' },
  error: { label: 'Atenção necessária', variant: 'destructive' },
  disconnected: { label: 'Desconectado', variant: 'secondary' },
};

export default function IntegrationsHubPage() {
  const {
    tenantId,
    storeId,
    integrationsEnabled,
    can,
    loading: shellLoading,
    error: shellError,
  } = useMerchantAdmin();

  const [data, setData] = React.useState<IntegrationsOverviewResponse | null>(null);
  const [mpAccounts, setMpAccounts] = React.useState<{
    production: MercadoPagoAccountStatus | null;
    sandbox: MercadoPagoAccountStatus | null;
  }>({ production: null, sandbox: null });
  const [mpEnv, setMpEnv] = React.useState<'production' | 'sandbox'>('production');
  const mpAccount = mpAccounts[mpEnv] ?? mpAccounts.production ?? mpAccounts.sandbox;
  const [loading, setLoading] = React.useState(true);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState('');
  const [modalOpen, setModalOpen] = React.useState(false);
  const [mpModalOpen, setMpModalOpen] = React.useState(false);
  const [resolveModalOpen, setResolveModalOpen] = React.useState(false);
  const [showAdvanced, setShowAdvanced] = React.useState(false);
  const hasLoadedRef = React.useRef(false);

  const canView = integrationsEnabled && can(Permissions.INTEGRATIONS_VIEW);
  const canManage = integrationsEnabled && can(Permissions.INTEGRATIONS_MANAGE);
  const canSync = integrationsEnabled && can(Permissions.INTEGRATIONS_SYNC);

  const load = React.useCallback(
    async (options?: { background?: boolean }) => {
      if (!tenantId || !storeId || !canView) {
        setLoading(false);
        setRefreshing(false);
        return;
      }
      const isBackground = Boolean(options?.background) || hasLoadedRef.current;
      if (isBackground) {
        setRefreshing(true);
      } else {
        setLoading(true);
        setError('');
      }
      try {
        const [res, mpProdRes, mpSandboxRes] = await Promise.all([
          apiClient<IntegrationsOverviewResponse>('/integrations/overview', {
            tenantId,
            storeId,
          }),
          apiClient<MercadoPagoAccountStatus>(
            '/payments/online/providers/mercado_pago/account?environment=production',
            { tenantId, storeId },
          ).catch(() => null),
          apiClient<MercadoPagoAccountStatus>(
            '/payments/online/providers/mercado_pago/account?environment=sandbox',
            { tenantId, storeId },
          ).catch(() => null),
        ]);
        hasLoadedRef.current = true;
        setData(res);
        setMpAccounts({ production: mpProdRes, sandbox: mpSandboxRes });
        if (mpProdRes?.authStatus !== 'authorized' && mpSandboxRes?.authStatus === 'authorized') {
          setMpEnv('sandbox');
        }
        setError('');
      } catch (err) {
        if (!hasLoadedRef.current) {
          setError(err instanceof Error ? err.message : 'Erro ao carregar integrações.');
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [tenantId, storeId, canView],
  );

  const handleBackgroundRefresh = React.useCallback(() => load({ background: true }), [load]);
  const handleCloseModal = React.useCallback(() => setModalOpen(false), []);
  const handleCloseResolveModal = React.useCallback(() => setResolveModalOpen(false), []);

  React.useEffect(() => {
    hasLoadedRef.current = false;
  }, [tenantId, storeId]);

  React.useEffect(() => {
    if (!shellLoading) void load();
  }, [shellLoading, load]);

  React.useEffect(() => {
    const onStoreChange = () => void load({ background: true });
    window.addEventListener('saas:store-change', onStoreChange);
    return () => window.removeEventListener('saas:store-change', onStoreChange);
  }, [load]);

  if (shellLoading || loading) return <LoadingState message="Carregando integrações..." />;
  if (shellError) return <ErrorState message={shellError} />;
  if (!integrationsEnabled) {
    return (
      <EmptyState
        icon={Plug}
        title="Integrações não habilitadas"
        description="Este módulo não está disponível no plano atual desta empresa."
      />
    );
  }
  if (!canView) {
    return <ErrorState message="Você não tem permissão para visualizar integrações." />;
  }
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;

  const nine9 = data?.nine9Food ?? null;
  const connStatus = nine9?.status ?? 'not_configured';
  const statusMeta = STATUS_META[connStatus];
  const is99Connected = connStatus === 'connected';
  const unmappedOrdersCount = data?.metrics.unmappedOrdersCount ?? 0;

  const actionLabel =
    connStatus === 'connected'
      ? 'Gerenciar'
      : connStatus === 'awaiting_authorization'
        ? 'Continuar conexão'
        : connStatus === 'error'
          ? 'Verificar conexão'
          : 'Conectar';

  return (
    <div className="space-y-6">
      <PageHeader
        title="Hub de Integrações"
        description="Conecte os canais de venda e ferramentas operacionais da sua loja com segurança."
        action={
          <Button
            variant="outline"
            size="sm"
            disabled={refreshing}
            onClick={() => void handleBackgroundRefresh()}
          >
            <RefreshCw className={`mr-1.5 h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
            Atualizar
          </Button>
        }
      />

      {unmappedOrdersCount > 0 && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-5 py-4"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
            <div className="space-y-1">
              <p className="text-sm font-semibold text-foreground">
                Itens aguardando associação no cardápio
              </p>
              <p className="text-xs text-muted-foreground">
                {unmappedOrdersCount} pedido(s) recebido(s) possui(em) item(ns) ainda não vinculados
                ao cardápio da loja. O preparo e a entrega seguem liberados normalmente.
              </p>
            </div>
          </div>
          {canManage && (
            <Button size="sm" variant="outline" onClick={() => setResolveModalOpen(true)}>
              Associar produto
            </Button>
          )}
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        {/* Card 1: 99Food (Prioridade Ativa) */}
        <Card className="min-w-0 border-amber-500/40 transition-shadow hover:shadow-md">
          <CardContent className="flex h-full flex-col justify-between gap-5 p-5">
            <div className="min-w-0 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-amber-400 text-slate-950 font-black text-base shadow-sm">
                    99
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-base font-bold text-foreground">99Food</h2>
                    <p className="text-xs text-muted-foreground">Marketplace de delivery</p>
                  </div>
                </div>
                <Badge variant={statusMeta.variant} className="shrink-0">{statusMeta.label}</Badge>
              </div>

              <p className="text-sm text-muted-foreground leading-relaxed">
                Receba seus pedidos da 99Food diretamente na sua central de pedidos e acompanhe o
                preparo em tempo real.
              </p>

              {is99Connected && nine9?.externalStoreName && (
                <p className="break-words text-xs font-medium text-emerald-700 dark:text-emerald-300">
                  Loja vinculada: {nine9.externalStoreName}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-4">
              <span className="text-xs text-muted-foreground">
                {data && data.metrics.totalExternalOrders > 0
                  ? `${data.metrics.totalExternalOrders} pedido(s) recebido(s)`
                  : 'Conexão oficial por autorização'}
              </span>
              <Button
                size="sm"
                variant={is99Connected ? 'outline' : 'primary'}
                onClick={() => setModalOpen(true)}
              >
                {actionLabel}
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* Card 2: iFood (Planejado) */}
        <Card className="min-w-0 opacity-85">
          <CardContent className="flex h-full flex-col justify-between gap-5 p-5">
            <div className="min-w-0 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-rose-500/15 text-rose-600 dark:text-rose-400">
                    <ShoppingBag className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-base font-bold text-foreground">iFood</h2>
                    <p className="text-xs text-muted-foreground">Marketplace de delivery</p>
                  </div>
                </div>
                <Badge variant="outline" className="shrink-0">Planejado</Badge>
              </div>

              <p className="text-sm text-muted-foreground leading-relaxed">
                Recepção automática de pedidos, catálogo integrado e atualização de status no iFood.
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-4">
              <span className="text-xs text-muted-foreground">Disponível nas próximas etapas</span>
              <Button size="sm" variant="outline" disabled>
                Em breve
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* Card 3: Mercado Pago · Pix Online */}
        <Card className="min-w-0 border-sky-500/40 transition-shadow hover:shadow-md">
          <CardContent className="flex h-full flex-col justify-between gap-5 p-5">
            <div className="min-w-0 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400">
                    <QrCode className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-base font-bold text-foreground">
                      Mercado Pago · Pix Online
                    </h2>
                    <p className="text-xs text-muted-foreground">Gateway de pagamentos e conciliação</p>
                  </div>
                </div>
                <Badge
                  variant={
                    mpAccount?.emergencyBlocked
                      ? 'destructive'
                      : mpAccount?.authStatus === 'authorized'
                        ? 'success'
                        : mpAccount?.authStatus === 'pending'
                          ? 'default'
                          : 'outline'
                  }
                  className="shrink-0"
                >
                  {mpAccount?.emergencyBlocked
                    ? 'Bloqueado'
                    : mpAccount?.authStatus === 'authorized'
                      ? 'Conectado'
                      : mpAccount?.authStatus === 'pending'
                        ? 'Aguardando OAuth'
                        : mpAccount?.authStatus === 'revoked'
                          ? 'Desconectado'
                          : 'Não conectado'}
                </Badge>
              </div>

              <p className="text-sm text-muted-foreground leading-relaxed">
                Receba pagamentos Pix na própria conta Mercado Pago com geração automática de QR Code,
                confirmação via webhook e conciliação financeira.
              </p>

              {mpAccount?.externalAccountId && (
                <p className="break-words text-xs font-medium text-sky-700 dark:text-sky-300">
                  Conta vinculada: {mpAccount.externalAccountId} ({mpAccount.environment})
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-4">
              <Link href="/finance/reconciliation/gateways/mercadopago" className="text-xs font-medium text-primary hover:underline">
                Abrir conciliação financeira
              </Link>
              <Button
                size="sm"
                variant={mpAccount?.authStatus === 'authorized' ? 'outline' : 'primary'}
                onClick={() => setMpModalOpen(true)}
              >
                {mpAccount?.authStatus === 'authorized' ? 'Gerenciar' : 'Conectar'}
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* Card 4: Impressoras Térmicas (Reutiliza /settings/printing) */}
        <Card className="min-w-0">
          <CardContent className="flex h-full flex-col justify-between gap-5 p-5">
            <div className="min-w-0 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-sky-500/15 text-sky-600 dark:text-sky-400">
                    <Printer className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-base font-bold text-foreground">Impressoras Térmicas</h2>
                    <p className="text-xs text-muted-foreground">ESC/POS 58mm/80mm e agente local</p>
                  </div>
                </div>
                <Badge variant="outline" className="shrink-0">Configurável</Badge>
              </div>

              <p className="text-sm text-muted-foreground leading-relaxed">
                Impressão automática de comandas de preparo na cozinha, balcão e fechamento de caixa via agente Windows.
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-4">
              <span className="text-xs text-muted-foreground">Gerenciado em Configurações</span>
              {can(Permissions.PRINTING_VIEW) ? (
                <Link
                  href="/settings/printing"
                  className="inline-flex h-9 items-center justify-center rounded-lg border border-border bg-background px-3 text-xs font-semibold hover:bg-muted"
                >
                  Configurar impressão
                </Link>
              ) : (
                <Button size="sm" variant="outline" disabled>
                  Sem permissão
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Área avançada recolhível para diagnóstico e mapeamento */}
      {(canManage || canSync || canView) && (
        <div className="rounded-2xl border border-border bg-card">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            aria-expanded={showAdvanced}
            className="flex w-full items-center justify-between px-5 py-4 text-left text-sm font-medium text-muted-foreground hover:text-foreground"
          >
            <span>Diagnóstico e ferramentas avançadas</span>
            {showAdvanced ? (
              <ChevronUp className="h-4 w-4 shrink-0" />
            ) : (
              <ChevronDown className="h-4 w-4 shrink-0" />
            )}
          </button>

          {showAdvanced && (
            <div className="border-t border-border px-5 py-4 space-y-4">
              {data && (
                <div className="grid gap-3 text-sm sm:grid-cols-3">
                  <div className="rounded-xl border border-border bg-muted/30 p-3">
                    <p className="text-xs text-muted-foreground">Pedidos 99Food recebidos</p>
                    <p className="mt-1 text-lg font-bold">{data.metrics.totalExternalOrders}</p>
                  </div>
                  <div className="rounded-xl border border-border bg-muted/30 p-3">
                    <p className="text-xs text-muted-foreground">Itens aguardando vínculo</p>
                    <p className="mt-1 text-lg font-bold">{data.metrics.unmappedOrdersCount}</p>
                  </div>
                  <div className="rounded-xl border border-border bg-muted/30 p-3">
                    <p className="text-xs text-muted-foreground">Pendências de sincronização</p>
                    <p className="mt-1 text-lg font-bold">
                      {data.metrics.failedSyncJobsCount + data.metrics.failedEventsCount}
                    </p>
                  </div>
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                {unmappedOrdersCount > 0 && canManage && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setResolveModalOpen(true)}
                  >
                    <AlertTriangle className="mr-1.5 h-4 w-4 text-amber-500" />
                    Associar produto
                  </Button>
                )}
                <Link href="/integrations/events">
                  <Button variant="outline" size="sm">
                    <Activity className="mr-1.5 h-4 w-4" />
                    Histórico técnico de sincronização
                  </Button>
                </Link>
              </div>
            </div>
          )}
        </div>
      )}

      {tenantId && storeId && (
        <Nine9FoodConnectModal
          open={modalOpen}
          onClose={handleCloseModal}
          tenantId={tenantId}
          storeId={storeId}
          connection={nine9}
          canManage={canManage}
          canSync={canSync}
          onUpdated={handleBackgroundRefresh}
        />
      )}

      {tenantId && storeId && (
        <MercadoPagoConnectModal
          open={mpModalOpen}
          onClose={() => setMpModalOpen(false)}
          tenantId={tenantId}
          storeId={storeId}
          account={mpAccounts[mpEnv]}
          environment={mpEnv}
          onEnvironmentChange={setMpEnv}
          canManage={canManage}
          onUpdated={handleBackgroundRefresh}
        />
      )}

      {tenantId && storeId && (
        <ResolveUnmappedProductModal
          open={resolveModalOpen}
          onClose={handleCloseResolveModal}
          tenantId={tenantId}
          storeId={storeId}
          canManage={canManage}
          onResolved={handleBackgroundRefresh}
        />
      )}
    </div>
  );
}

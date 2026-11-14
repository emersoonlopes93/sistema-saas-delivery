'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  GitMerge,
  Link2,
  Plug,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import { Badge, Button, Card, CardContent, EmptyState, ErrorState, LoadingState } from '@saas/ui';
import { Permissions } from '@saas/permissions';
import type { IntegrationConnectionStatus, IntegrationsOverviewResponse } from '@saas/contracts';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';

const STATUS_META: Record<
  IntegrationConnectionStatus,
  { label: string; variant: 'success' | 'default' | 'secondary' | 'destructive' | 'outline' }
> = {
  connected: { label: 'Conectado', variant: 'success' },
  awaiting_authorization: { label: 'Aguardando autorização', variant: 'default' },
  not_configured: { label: 'Não configurado', variant: 'outline' },
  error: { label: 'Com erro', variant: 'destructive' },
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
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');

  const allowed = integrationsEnabled && can(Permissions.INTEGRATIONS_VIEW);

  const load = React.useCallback(async () => {
    if (!tenantId || !storeId || !allowed) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await apiClient<IntegrationsOverviewResponse>('/integrations/overview', {
        tenantId,
        storeId,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar Hub de Integrações.');
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId, allowed]);

  React.useEffect(() => {
    if (!shellLoading) void load();
  }, [shellLoading, load]);

  React.useEffect(() => {
    const onStoreChange = () => void load();
    window.addEventListener('saas:store-change', onStoreChange);
    return () => window.removeEventListener('saas:store-change', onStoreChange);
  }, [load]);

  if (shellLoading || loading) return <LoadingState message="Carregando Hub de Integrações..." />;
  if (shellError) return <ErrorState message={shellError} />;
  if (!integrationsEnabled) {
    return (
      <EmptyState
        icon={Plug}
        title="Hub de Integrações não habilitado"
        description="O módulo integrations (dependente de orders) não está ativo no plano desta empresa."
      />
    );
  }
  if (!can(Permissions.INTEGRATIONS_VIEW)) {
    return <ErrorState message="Você não tem permissão para visualizar o Hub de Integrações." />;
  }
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;

  const nine9 = data?.nine9Food;
  const connBadge = nine9 ? STATUS_META[nine9.status] : STATUS_META.not_configured;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Hub de Integrações Externas"
        description="Conectores multi-provider da loja com prioridade oficial na 99Food antes de iFood, gateways Pix e impressoras térmicas."
        action={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => void load()}>
              <RefreshCw className="mr-1.5 h-4 w-4" />
              Atualizar
            </Button>
            <Link href="/integrations/99food">
              <Button size="sm">
                <Link2 className="mr-1.5 h-4 w-4" />
                Configurar 99Food
              </Button>
            </Link>
          </div>
        }
      />

      {nine9 && (
        <Card className="border-amber-500/40 bg-amber-500/[0.04]">
          <CardContent className="flex flex-col gap-4 p-5 lg:flex-row lg:items-center lg:justify-between">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <Badge className="bg-amber-400 text-slate-950 font-bold">
                  Prioridade 1 · Ativo no MVP-10
                </Badge>
                <Badge variant={connBadge.variant}>{connBadge.label}</Badge>
                <Badge variant="outline">
                  {nine9.mode === 'live_api' ? 'API Oficial 99Food' : 'Modo Simulação Local'}
                </Badge>
              </div>
              <h2 className="text-lg font-bold text-foreground">Integração Oficial 99Food</h2>
              <p className="text-sm text-muted-foreground">
                {nine9.externalStoreId
                  ? `Loja externa vinculada: ${nine9.externalStoreName || nine9.externalStoreId} (${nine9.externalStoreId})`
                  : 'Configure o ID externo da loja e os segredos OAuth/HMAC para iniciar recepção de pedidos 99Food.'}
              </p>
              {nine9.mode === 'sandbox_simulation' && (
                <p className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-300">
                  <ShieldAlert className="h-4 w-4 shrink-0" />
                  Operando em simulação local controlada. Conexão produtiva exige Client ID, Client Secret e homologação no portal 99Food.
                </p>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Link href="/integrations/99food">
                <Button size="sm">Abrir conector 99Food</Button>
              </Link>
              <Link href="/integrations/mappings">
                <Button variant="outline" size="sm">
                  <GitMerge className="mr-1.5 h-4 w-4" />
                  Mapear produtos
                </Button>
              </Link>
              <Link href="/integrations/events">
                <Button variant="outline" size="sm">
                  <Activity className="mr-1.5 h-4 w-4" />
                  Eventos & Fila
                </Button>
              </Link>
            </div>
          </CardContent>
        </Card>
      )}

      {data && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardContent className="p-4">
              <p className="text-xs font-medium text-muted-foreground">Pedidos 99Food importados</p>
              <p className="mt-1 text-2xl font-bold">{data.metrics.totalExternalOrders}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Últimas 24h: {data.metrics.ordersLast24h}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs font-medium text-muted-foreground">Produtos mapeados</p>
              <p className="mt-1 text-2xl font-bold">{data.metrics.mappedProductsCount}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Pedidos com item sem vínculo: {data.metrics.unmappedOrdersCount}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs font-medium text-muted-foreground">Fila de sincronização</p>
              <p className="mt-1 text-2xl font-bold">{data.metrics.pendingSyncJobsCount}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Jobs com falha/retry: {data.metrics.failedSyncJobsCount}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs font-medium text-muted-foreground">Eventos com erro</p>
              <p className="mt-1 text-2xl font-bold">{data.metrics.failedEventsCount}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Inbox idempotente de webhooks/polling
              </p>
            </CardContent>
          </Card>
        </div>
      )}

      <div className="space-y-3">
        <h3 className="text-base font-semibold">Ordem Oficial de Conectores no Hub</h3>
        <div className="grid gap-4 md:grid-cols-2">
          {(data?.priorityOrder ?? []).map((item) => {
            const isActive = item.status === 'active_priority';
            return (
              <Card key={item.provider} className={isActive ? 'border-primary/40' : 'opacity-90'}>
                <CardContent className="space-y-3 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Badge variant={isActive ? 'default' : 'secondary'}>#{item.rank}</Badge>
                      <h4 className="font-semibold">{item.name}</h4>
                    </div>
                    {isActive ? (
                      <Badge variant={STATUS_META[item.connectionStatus].variant}>
                        {STATUS_META[item.connectionStatus].label}
                      </Badge>
                    ) : (
                      <Badge variant="outline">Planejado (Roadmap)</Badge>
                    )}
                  </div>
                  <p className="text-sm text-muted-foreground">{item.description}</p>
                  {isActive && (
                    <Link href="/integrations/99food" className="inline-block">
                      <Button variant="outline" size="sm">
                        Gerenciar 99Food
                      </Button>
                    </Link>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      </div>

      {data && (
        <Card>
          <CardContent className="space-y-2 p-4">
            <div className="flex items-center gap-2 text-sm font-semibold">
              {nine9?.mode === 'live_api' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-amber-500" />
              )}
              Pré-requisitos Oficiais para Produção 99Food (Open Platform / Open Delivery)
            </div>
            <ul className="list-disc space-y-1 pl-5 text-xs text-muted-foreground">
              {data.officialPrerequisites.map((req, idx) => (
                <li key={idx}>{req}</li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );
}


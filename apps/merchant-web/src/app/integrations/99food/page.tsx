'use client';

import * as React from 'react';
import Link from 'next/link';
import { ArrowLeft, GitMerge, Plug, RefreshCw } from 'lucide-react';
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
import type { IntegrationConnectionSummary } from '@saas/contracts';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { Nine9FoodConnectModal } from '@/components/integrations/nine9food-connect-modal';
import { apiClient } from '@/lib/api-client';

export default function Nine9FoodPage() {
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
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState('');
  const [modalOpen, setModalOpen] = React.useState(false);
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
        const res = await apiClient<IntegrationConnectionSummary>('/integrations/99food/connection', {
          tenantId,
          storeId,
        });
        hasLoadedRef.current = true;
        setConn(res);
        setError('');
      } catch (err) {
        if (!hasLoadedRef.current) {
          setError(err instanceof Error ? err.message : 'Erro ao carregar status da 99Food.');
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

  if (shellLoading || loading) return <LoadingState message="Carregando integração 99Food..." />;
  if (shellError) return <ErrorState message={shellError} />;
  if (!integrationsEnabled) {
    return (
      <EmptyState
        icon={Plug}
        title="Hub de Integrações não habilitado"
        description="Habilite o módulo de integrações no plano da empresa."
      />
    );
  }
  if (!canView) {
    return <ErrorState message="Você não tem permissão para visualizar integrações." />;
  }
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;

  const isConnected = conn?.status === 'connected';

  return (
    <div className="space-y-6">
      <PageHeader
        title="99Food"
        description="Conecte sua loja oficial para receber pedidos diretamente na central de pedidos."
        action={
          <div className="flex flex-wrap gap-2">
            <Link href="/integrations">
              <Button variant="outline" size="sm">
                <ArrowLeft className="mr-1.5 h-4 w-4" />
                Voltar para Integrações
              </Button>
            </Link>
            <Button
              variant="outline"
              size="sm"
              disabled={refreshing}
              onClick={() => void handleBackgroundRefresh()}
            >
              <RefreshCw className={`mr-1.5 h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
              Atualizar
            </Button>
          </div>
        }
      />

      <Card className="border-amber-500/40">
        <CardContent className="flex flex-col gap-5 p-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge className="bg-amber-400 text-slate-950 font-bold">99Food</Badge>
              <Badge
                variant={
                  isConnected ? 'success' : conn?.status === 'error' ? 'destructive' : 'outline'
                }
              >
                {isConnected
                  ? 'Conectado'
                  : conn?.status === 'awaiting_authorization'
                    ? 'Aguardando autorização'
                    : conn?.status === 'error'
                      ? 'Atenção necessária'
                      : 'Não conectado'}
              </Badge>
            </div>
            <h2 className="text-lg font-bold text-foreground">
              {isConnected
                ? conn?.externalStoreName || 'Loja conectada à 99Food'
                : 'Conectar sua loja à 99Food'}
            </h2>
            <p className="text-sm text-muted-foreground">
              {isConnected
                ? 'Sua loja está pronta para receber pedidos e sincronizar status automaticamente.'
                : 'Receba seus pedidos da 99Food diretamente na sua central de pedidos.'}
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setModalOpen(true)}>
              {isConnected ? 'Gerenciar conexão' : 'Conectar 99Food'}
            </Button>
            <Link href="/integrations/mappings">
              <Button variant="outline">
                <GitMerge className="mr-1.5 h-4 w-4" />
                Mapear produtos
              </Button>
            </Link>
          </div>
        </CardContent>
      </Card>

      {tenantId && storeId && (
        <Nine9FoodConnectModal
          open={modalOpen}
          onClose={handleCloseModal}
          tenantId={tenantId}
          storeId={storeId}
          connection={conn}
          canManage={canManage}
          canSync={canSync}
          onUpdated={handleBackgroundRefresh}
        />
      )}
    </div>
  );
}

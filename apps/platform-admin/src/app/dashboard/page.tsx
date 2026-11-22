'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  Activity,
  Building2,
  LifeBuoy,
  Store,
  TrendingUp,
} from 'lucide-react';
import { Badge, Card, CardContent, ErrorState, LoadingState } from '@saas/ui';
import { formatCurrencyCentsBRL } from '@saas/utils';
import { PlatformPermissions } from '@saas/contracts';
import { PageHeader } from '@/components/page-header';
import { usePlatformAdmin } from '@/components/platform-shell';
import { platformApiClient } from '@/lib/api-client';

interface DashboardData {
  tenants: { total: number; active: number };
  stores: { active: number };
  subscriptions: Record<string, number>;
  support: { openTickets: number; urgentTickets: number; pendingAccessGrants: number };
  platformFinance?: {
    invoicedTotalCents: number;
    paidTotalCents: number;
    externalBillingEnabled: boolean;
  };
  recentAudit?: Array<{
    id: string;
    action: string;
    entity_type: string;
    actor_role: string | null;
    correlation_id: string;
    created_at: string;
  }>;
}

export default function PlatformDashboardPage() {
  const { can } = usePlatformAdmin();
  const [data, setData] = React.useState<DashboardData | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');

  const load = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await platformApiClient<DashboardData>('/platform/dashboard');
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar dashboard da plataforma.');
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  if (loading) return <LoadingState message="Carregando indicadores do Control Plane..." />;
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return null;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Control Plane SaaS"
        title="Visão Geral da Plataforma"
        description="Monitoramento de tenants, assinaturas, suporte ao cliente e receita exclusiva do SaaS PedeHub."
      />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="p-5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Tenants
              </span>
              <Building2 className="h-4 w-4 text-primary" />
            </div>
            <p className="mt-2 text-2xl font-bold">{data.tenants.total}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {data.tenants.active} ativos
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Lojas Ativas
              </span>
              <Store className="h-4 w-4 text-emerald-500" />
            </div>
            <p className="mt-2 text-2xl font-bold">{data.stores.active}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Assinaturas ativas: {data.subscriptions.active ?? 0} · Trial: {data.subscriptions.trialing ?? 0}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                Suporte
              </span>
              <LifeBuoy className="h-4 w-4 text-amber-500" />
            </div>
            <p className="mt-2 text-2xl font-bold">{data.support.openTickets}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Urgentes: {data.support.urgentTickets} · Acessos pendentes: {data.support.pendingAccessGrants}
            </p>
          </CardContent>
        </Card>

        {can(PlatformPermissions.REVENUE_VIEW) && data.platformFinance && (
          <Card>
            <CardContent className="p-5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  Faturado SaaS
                </span>
                <TrendingUp className="h-4 w-4 text-blue-500" />
              </div>
              <p className="mt-2 text-2xl font-bold">
                {formatCurrencyCentsBRL(data.platformFinance.invoicedTotalCents)}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Pago: {formatCurrencyCentsBRL(data.platformFinance.paidTotalCents)}
              </p>
            </CardContent>
          </Card>
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardContent className="space-y-4 p-6">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">Ciclo de Vida das Assinaturas</h2>
              <Link href="/tenants" className="text-xs font-medium text-primary hover:underline">
                Gerenciar tenants
              </Link>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {Object.entries(data.subscriptions).map(([status, total]) => (
                <div key={status} className="rounded-lg border border-border p-3">
                  <p className="text-xs uppercase text-muted-foreground">{status}</p>
                  <p className="mt-1 text-xl font-semibold">{total}</p>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        {can(PlatformPermissions.AUDIT_VIEW) && (
          <Card>
            <CardContent className="space-y-4 p-6">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Activity className="h-4 w-4 text-primary" />
                  <h2 className="text-base font-semibold">Eventos Administrativos Recentes</h2>
                </div>
                <Link href="/audit" className="text-xs font-medium text-primary hover:underline">
                  Ver trilha completa
                </Link>
              </div>
              {!data.recentAudit || data.recentAudit.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Nenhum evento registrado ainda.
                </p>
              ) : (
                <div className="divide-y divide-border">
                  {data.recentAudit.map((evt) => (
                    <div key={evt.id} className="flex items-center justify-between gap-3 py-2.5 text-xs">
                      <div className="min-w-0">
                        <p className="truncate font-medium text-foreground">{evt.action}</p>
                        <p className="text-muted-foreground">
                          {evt.entity_type} · {evt.actor_role || 'system'}
                        </p>
                      </div>
                      <Badge variant="outline">
                        {new Date(evt.created_at).toLocaleString('pt-BR')}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}

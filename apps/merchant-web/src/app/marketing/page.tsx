'use client';

import * as React from 'react';
import Link from 'next/link';
import { Award, Megaphone, Sparkles, TicketPercent, Users } from 'lucide-react';
import { Badge, Button, Card, CardContent, EmptyState, ErrorState, LoadingState } from '@saas/ui';
import { Permissions } from '@saas/permissions';
import type { MarketingOverview } from '@saas/contracts';
import { formatCurrencyCentsBRL } from '@saas/utils';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';

export default function MarketingOverviewPage() {
  const { tenantId, storeId, crmLoyaltyEnabled, can, loading: shellLoading, error: shellError } =
    useMerchantAdmin();
  const [data, setData] = React.useState<MarketingOverview | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');

  const allowed = crmLoyaltyEnabled && can(Permissions.CRM_VIEW);

  const load = React.useCallback(async () => {
    if (!tenantId || !storeId || !allowed) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await apiClient<MarketingOverview>('/marketing/overview', { tenantId, storeId });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar visão geral de marketing.');
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId, allowed]);

  React.useEffect(() => {
    if (!shellLoading) void load();
  }, [shellLoading, load]);

  if (shellLoading || loading) return <LoadingState message="Carregando painel de marketing..." />;
  if (shellError) return <ErrorState message={shellError} />;
  if (!crmLoyaltyEnabled) {
    return (
      <EmptyState
        icon={Sparkles}
        title="Módulo Marketing & Fidelidade não habilitado"
        description="Seu plano atual não inclui o módulo crm_loyalty."
      />
    );
  }
  if (!can(Permissions.CRM_VIEW)) {
    return <ErrorState message="Você não tem permissão para visualizar marketing e CRM." />;
  }
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Marketing, CRM & Fidelidade"
        title="Visão geral"
        description="Acompanhe cupons, descontos concedidos, cashback, pontos e recorrência da unidade ativa."
        action={
          <div className="flex flex-wrap gap-2">
            <Link href="/marketing/coupons">
              <Button variant="outline" size="sm">
                <TicketPercent className="mr-1.5 h-4 w-4" />
                Cupons
              </Button>
            </Link>
            <Link href="/marketing/loyalty">
              <Button variant="outline" size="sm">
                <Award className="mr-1.5 h-4 w-4" />
                Fidelidade
              </Button>
            </Link>
            <Link href="/marketing/segments">
              <Button size="sm">
                <Megaphone className="mr-1.5 h-4 w-4" />
                Segmentos e campanhas
              </Button>
            </Link>
          </div>
        }
      />

      {data && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardContent className="p-5">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Cupons ativos
                </p>
                <p className="mt-2 text-2xl font-bold">{data.activeCouponsCount}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {data.totalCouponRedemptions} utilizações registradas
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-5">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Descontos concedidos
                </p>
                <p className="mt-2 text-2xl font-bold text-primary">
                  {formatCurrencyCentsBRL(data.totalDiscountGrantedCents)}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">Em cupons aplicados</p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-5">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Cashback disponível
                </p>
                <p className="mt-2 text-2xl font-bold text-emerald-600 dark:text-emerald-400">
                  {formatCurrencyCentsBRL(data.availableCashbackCents)}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {data.participatingCustomersCount} clientes participantes
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-5">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Pontos e recorrência
                </p>
                <p className="mt-2 text-2xl font-bold">
                  {data.totalPointsEarned - data.totalPointsRedeemed} pts
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {data.totalPointsEarned} ganhos · {data.totalPointsRedeemed} resgatados ·{' '}
                  {data.recurringCustomersCount} recorrentes
                </p>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardContent className="space-y-4 p-5">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-semibold">Cupons recentes</h2>
                <Link href="/marketing/coupons" className="text-sm text-primary underline">
                  Ver todos
                </Link>
              </div>
              {data.recentCoupons.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Nenhum cupom cadastrado nesta unidade ainda.
                </p>
              ) : (
                <div className="divide-y divide-border">
                  {data.recentCoupons.map((coupon) => (
                    <div
                      key={coupon.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
                    >
                      <div>
                        <span className="font-mono font-semibold">{coupon.code}</span>{' '}
                        <span className="text-muted-foreground">· {coupon.name}</span>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="text-xs text-muted-foreground">
                          {coupon.totalRedemptions} usos ·{' '}
                          {formatCurrencyCentsBRL(coupon.totalDiscountGrantedCents)}
                        </span>
                        <Badge variant={coupon.active ? 'default' : 'outline'}>
                          {coupon.active ? 'Ativo' : 'Inativo'}
                        </Badge>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardContent className="flex items-start gap-3 p-4 text-xs text-muted-foreground">
              <Users className="mt-0.5 h-4 w-4 shrink-0" />
              <p>{data.capabilities.publicCashbackRedeemNote}</p>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

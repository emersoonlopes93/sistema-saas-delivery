'use client';

import * as React from 'react';
import Link from 'next/link';
import { ArrowLeft, CreditCard, ShieldAlert } from 'lucide-react';
import {
  Badge,
  Card,
  CardContent,
  ErrorState,
  LoadingState,
} from '@saas/ui';
import { formatCurrencyCentsBRL } from '@saas/utils';
import { PageHeader } from '@/components/page-header';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { apiClient } from '@/lib/api-client';

export default function TenantBillingOverviewPage() {
  const { tenantId } = useMerchantAdmin();
  const [data, setData] = React.useState<any>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');

  const load = React.useCallback(async () => {
    if (!tenantId) return;
    setLoading(true);
    setError('');
    try {
      const res = await apiClient<any>('/billing/subscription-overview', { tenantId });
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar dados do plano e assinatura.');
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  React.useEffect(() => {
    void load();
  }, [load]);

  if (loading) return <LoadingState message="Carregando plano e faturamento..." />;
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return null;

  const { subscription, currentCompetence, invoices } = data;

  return (
    <div className="space-y-6">
      <Link
        href="/settings"
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        Voltar para configurações
      </Link>

      <PageHeader
        eyebrow="Assinatura SaaS PedeHub"
        title="Plano, Recursos e Faturamento"
        description="Acompanhe seu plano contratado, módulos habilitados, faturamento elegível apurado na competência e faturas emitidas."
      />

      {subscription?.accessLevel && subscription.accessLevel !== 'full' && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
          <div>
            <p className="font-semibold">
              Status de acesso: {subscription.accessLevel} ({subscription.status})
            </p>
            <p className="text-xs text-muted-foreground">
              Caso precise regularizar sua assinatura ou esclarecer dúvidas, acesse{' '}
              <Link href="/support" className="underline">
                Ajuda e Suporte
              </Link>
              .
            </p>
          </div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardContent className="space-y-4 p-6">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CreditCard className="h-4 w-4 text-primary" />
                <h2 className="text-base font-semibold">Plano Contratado</h2>
              </div>
              {subscription && (
                <Badge variant={subscription.status === 'active' ? 'success' : 'secondary'}>
                  {subscription.status}
                </Badge>
              )}
            </div>

            {subscription ? (
              <div className="space-y-3 text-sm">
                <p className="text-lg font-bold">
                  {subscription.plan?.name}{' '}
                  {subscription.planVersion ? `(v${subscription.planVersion.version})` : ''}
                </p>
                <p className="text-xs text-muted-foreground">
                  Lojas ativas: {subscription.usage.stores}
                  {subscription.limits?.stores != null ? ` / ${subscription.limits.stores}` : ' (ilimitado)'}
                  {' · '}
                  Usuários: {subscription.usage.users}
                  {subscription.limits?.users != null ? ` / ${subscription.limits.users}` : ' (ilimitado)'}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {(subscription.planVersion?.moduleKeys ?? []).map((m: string) => (
                    <Badge key={m} variant="outline">
                      {m}
                    </Badge>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">Nenhuma assinatura ativa.</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardContent className="space-y-4 p-6">
            <h2 className="text-base font-semibold">
              Previsão da Competência ({currentCompetence.competence})
            </h2>
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div className="rounded-lg border border-border p-3">
                <p className="text-xs text-muted-foreground">Faturamento Elegível</p>
                <p className="mt-1 font-bold">
                  {formatCurrencyCentsBRL(currentCompetence.eligibleRevenueCents)}
                </p>
              </div>
              <div className="rounded-lg border border-border p-3">
                <p className="text-xs text-muted-foreground">Valor Previsto do Plano</p>
                <p className="mt-1 font-bold">
                  {formatCurrencyCentsBRL(currentCompetence.estimatedTotalCents)}
                </p>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Pedidos elegíveis apurados: {currentCompetence.includedOrderCount} · Fuso: {currentCompetence.timezone}
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardContent className="space-y-3 p-6">
          <h2 className="text-base font-semibold">Histórico de Faturas SaaS</h2>
          {!invoices || invoices.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhuma fatura emitida até o momento.</p>
          ) : (
            <div className="divide-y divide-border text-sm">
              {invoices.map((inv: any) => (
                <div key={inv.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div>
                    <p className="font-medium">{inv.invoice_number}</p>
                    <p className="text-xs text-muted-foreground">
                      Competência {inv.competence} · Vencimento {inv.due_date}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-semibold">{formatCurrencyCentsBRL(inv.total_cents)}</span>
                    <Badge variant="outline">{inv.status}</Badge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

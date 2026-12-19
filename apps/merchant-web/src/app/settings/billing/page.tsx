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
import type { TenantBillingOverview } from '@saas/contracts';

const billingStatuses: Record<string, string> = {
  active: 'Ativa', trialing: 'Em teste', grace: 'Em carência', past_due: 'Em atraso',
  suspended: 'Suspensa', canceled: 'Cancelada', issued: 'Emitida', pending_payment: 'Aguardando pagamento',
  paid: 'Paga', overdue: 'Vencida', voided: 'Anulada', superseded: 'Substituída', no_payment_due: 'Sem valor a pagar',
};
const billingOrigins: Record<string, string> = { storefront: 'Cardápio', pos: 'PDV', ifood: 'iFood', '99food': '99Food', marketplace: 'Outros marketplaces', unknown: 'Canal a identificar' };
const exclusionLabels: Record<string, string> = {
  origin_excluded: 'Canal fora da regra', unknown_origin: 'Canal a identificar', status_excluded: 'Situação fora da regra',
  canceled_status: 'Pedidos cancelados', full_refund_excluded: 'Estornos integrais ou cancelamentos',
  missing_payment_confirmation_timestamp: 'Confirmação sem data registrada', refund_deduction: 'Estornos deduzidos',
  duplicate_order: 'Duplicidades removidas',
};
const lineLabels: Record<string, string> = { base_fee: 'Mensalidade', tier_fee: 'Faixa de faturamento', usage_overage: 'Excedente', addon_fee: 'Adicional', pix_commission: 'Comissão Pix', adjustment: 'Ajuste' };

function displayMoney(cents: number | null | undefined) {
  return cents == null ? 'Indisponível' : formatCurrencyCentsBRL(cents);
}

function dateLabel(value: string) {
  return new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short' }).format(new Date(value.length === 10 ? value + 'T12:00:00Z' : value));
}
import { PageHeader } from '@/components/page-header';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { apiClient } from '@/lib/api-client';
import { InvoiceCheckout } from './invoice-checkout';

export default function TenantBillingOverviewPage() {
  const { tenantId } = useMerchantAdmin();
  const [checkout, setCheckout] = React.useState<{available:boolean;environment:string;tenantId:string}|null>(null);
  const [data, setData] = React.useState<TenantBillingOverview | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');

  const load = React.useCallback(async () => {
    if (!tenantId) return;
    setLoading(true);
    setError('');
    try {
      const res = await apiClient<TenantBillingOverview>('/billing/subscription-overview', { tenantId });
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

  React.useEffect(() => {
    let active = true;
    setCheckout(null);
    if (tenantId) void apiClient<{available:boolean;environment:string}>('/billing/checkout/availability',{tenantId})
      .then(value => {if(active)setCheckout({...value,tenantId});}).catch(()=>{});
    return ()=>{active=false;};
  }, [tenantId]);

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
        title="Meu plano e assinatura"
        description="Consulte o plano contratado, a previsão do mês e suas faturas."
      />

      {subscription?.accessLevel && subscription.accessLevel !== 'full' && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
          <div>
            <p className="font-semibold">
              Acesso limitado · {billingStatuses[subscription.status] ?? subscription.status}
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
                  {billingStatuses[subscription.status] ?? subscription.status}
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
                  Lojas ativas {subscription.usage.stores ?? 'indisponível'} · Limite {subscription.limits.stores ?? 'ilimitado'}
                  {' · '}
                  Usuários {subscription.usage.users ?? 'indisponível'} · Limite {subscription.limits.users ?? 'ilimitado'}
                </p>
                {subscription.currentPeriodEnd && <p>Fim do período {dateLabel(subscription.currentPeriodEnd)}</p>}
                {subscription.trialEndsAt && <p>Fim do teste {dateLabel(subscription.trialEndsAt)}</p>}
                {subscription.graceEndsAt && <p>Fim da carência {dateLabel(subscription.graceEndsAt)}</p>}
                {subscription.scheduledChangeEffectiveAt && <p>Mudança agendada para {dateLabel(subscription.scheduledChangeEffectiveAt)}</p>}
                {(subscription.activeAddOns ?? []).map((addon) => <p key={addon.code}>{addon.name} · {displayMoney(addon.monthlyFeeCents)} por mês</p>)}
                <div className="flex flex-wrap gap-1.5">
                  {(subscription.planVersion?.moduleKeys ?? []).map((m: string) => (
                    <Badge key={m} variant="outline">
                      {m.replaceAll('_', ' ')}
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
                  {displayMoney(currentCompetence.eligibleRevenueCents)}
                </p>
              </div>
              <div className="rounded-lg border border-border p-3">
                <p className="text-xs text-muted-foreground">Valor Previsto do Plano</p>
                <p className="mt-1 font-bold">
                  {displayMoney(currentCompetence.estimatedTotalCents)}
                </p>
              </div>
            </div>
            {currentCompetence.reconciliationRequired && <p role="status" className="text-sm">Apuração em conciliação.</p>}
            <p className="text-sm">Total de vendas apuradas {displayMoney(currentCompetence.totalSalesCents)}</p>
            <p className="text-xs text-muted-foreground">
              Pedidos elegíveis {currentCompetence.includedOrderCount ?? 'indisponível'} · {currentCompetence.timezone}
            </p>
            {Object.entries(currentCompetence.salesByOrigin ?? {}).map(([origin, cents]) => (
              <p key={origin} className="text-sm">{billingOrigins[origin] ?? origin} · {displayMoney(cents)} em vendas
                {currentCompetence.eligibleByOrigin?.[origin] != null && ' · ' + displayMoney(currentCompetence.eligibleByOrigin[origin]) + ' elegíveis'}</p>
            ))}
            {Object.entries(currentCompetence.exclusions ?? {}).map(([reason, entry]) => (
              <p key={reason} className="text-xs text-muted-foreground">{exclusionLabels[reason] ?? 'Exclusão'} · {entry.count} · {displayMoney(entry.amountCents)}</p>
            ))}
            {currentCompetence.selectedTier && <p className="text-sm">
              Faixa atual a partir de {displayMoney(currentCompetence.selectedTier.fromCents)}
              {currentCompetence.selectedTier.upToCents !== null && currentCompetence.eligibleRevenueCents !== null &&
                ' · Faltam ' + displayMoney(currentCompetence.selectedTier.upToCents - currentCompetence.eligibleRevenueCents) + ' para a próxima faixa'}
            </p>}
            {(currentCompetence.estimatedLines ?? []).map((line) => <p className="text-sm" key={line.kind + ':' + line.code}>
              {line.description ?? line.code} · {displayMoney(line.amountCents)}
            </p>)}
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
              {invoices.map((inv) => (
                <details key={inv.id} className="py-3">
                  <summary className="cursor-pointer">
                    <span className="font-semibold">{inv.invoice_number} · {displayMoney(inv.total_cents)}</span>
                    <span className="ml-2"><Badge variant="outline">{inv.status === 'paid' && inv.total_cents === 0 && !inv.paid_at ? 'Sem valor a pagar' : billingStatuses[inv.status] ?? inv.status}</Badge></span>
                    <span className="mt-1 block text-xs text-muted-foreground">
                      Competência {inv.competence} · Revisão {inv.revision}
                      {inv.due_date && ' · Vencimento ' + dateLabel(inv.due_date)}
                    </span>
                  </summary>
                  <div className="mt-3 space-y-1">
                    {(inv.saas_invoice_lines ?? []).map((line) => <p key={line.id}>{line.code === 'refund_credit' ? 'Crédito por estorno' : lineLabels[line.line_category] ?? 'Item da fatura'} · {displayMoney(line.amount_cents)}</p>)}
                    {inv.paid_at && <p>Baixa registrada em {dateLabel(inv.paid_at)}</p>}
                    {inv.payment_instructions && <div className="my-2 rounded-md border p-3">
                      <p className="font-medium">Como pagar</p>
                      <p className="whitespace-pre-wrap break-words">{inv.payment_instructions}</p>
                    </div>}
                    {tenantId && checkout?.tenantId === tenantId && checkout.available && inv.total_cents > 0 &&
                      ['issued','pending_payment','overdue'].includes(inv.status) &&
                      <InvoiceCheckout key={tenantId+inv.id} tenantId={tenantId} invoiceId={inv.id} environment={checkout.environment} onRefresh={()=>void load()} />}
                    <Link href="/support" className="underline">Suporte sobre esta fatura</Link>
                  </div>
                </details>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

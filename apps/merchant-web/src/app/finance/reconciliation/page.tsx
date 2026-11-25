'use client';

import * as React from 'react';
import Link from 'next/link';
import type {
  FinancePeriodPreset,
  Nine9FoodFinancialReconciliationResponse,
  ReconciliationResponse,
} from '@saas/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@saas/ui';
import {
  AlertTriangle,
  ArrowRight,
  Banknote,
  Building2,
  CheckCircle2,
  CreditCard,
  FileSpreadsheet,
  Scale,
  Store,
} from 'lucide-react';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';
import {
  FinanceAccessGuard,
  FinanceNavTabs,
  FinancePeriodBar,
  formatCentsBRL,
} from '../finance-shared';

function ReconciliationHubContent() {
  const { tenantId, storeId } = useMerchantAdmin();
  const [period, setPeriod] = React.useState<FinancePeriodPreset>('30d');
  const [startDate, setStartDate] = React.useState('');
  const [endDate, setEndDate] = React.useState('');

  const [ownSummary, setOwnSummary] = React.useState<ReconciliationResponse | null>(null);
  const [food99Summary, setFood99Summary] = React.useState<Nine9FoodFinancialReconciliationResponse | null>(null);
  const [pixSummary, setPixSummary] = React.useState<any>(null);
  const [routingOpenCount, setRoutingOpenCount] = React.useState(0);
  const [loading, setLoading] = React.useState(true);

  React.useEffect(() => {
    if (!tenantId || !storeId) return;
    if (period === 'custom' && (!startDate || !endDate || startDate > endDate)) return;

    let active = true;
    setLoading(true);
    const qs = new URLSearchParams({ period, limit: '5', offset: '0' });
    if (period === 'custom') {
      qs.set('startDate', startDate);
      qs.set('endDate', endDate);
    }

    const effectiveEnd = endDate || new Date().toISOString().slice(0, 10);
    const effectiveStart =
      startDate || new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10);

    Promise.all([
      apiClient<ReconciliationResponse>(`/finance/reconciliation?${qs.toString()}`, { tenantId, storeId }).catch(() => null),
      apiClient<Nine9FoodFinancialReconciliationResponse>(
        `/finance/marketplaces/99food/reconciliation?startDate=${effectiveStart}&endDate=${effectiveEnd}&limit=1&settlementLimit=1`,
        { tenantId, storeId },
      ).catch(() => null),
      apiClient<any>('/payments/online/pix/reconciliation/overview?status=all', { tenantId, storeId }).catch(() => null),
      apiClient<any[]>('/finance/routing/issues?status=open', { tenantId, storeId }).catch(() => []),
    ])
      .then(([own, f99, pix, rIssues]) => {
        if (!active) return;
        setOwnSummary(own);
        setFood99Summary(f99);
        setPixSummary(pix);
        setRoutingOpenCount(Array.isArray(rIssues) ? rIssues.length : 0);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [tenantId, storeId, period, startDate, endDate]);

  const totalPendingIssues =
    (ownSummary?.summary.divergentCount ?? 0) +
    (food99Summary?.summary.discrepancyCount ?? 0) +
    (food99Summary?.summary.unlinkedOrderCount ?? 0) +
    (pixSummary?.summary?.divergentCount ?? 0) +
    routingOpenCount;

  const cards = [
    {
      href: '/finance/reconciliation/own-sales',
      title: 'Vendas Próprias',
      subtitle: 'Dinheiro, Pix direto e Cartão no PDV/Cardápio',
      badge: `${ownSummary?.summary.pendingCount ?? 0} pendentes`,
      metric: formatCentsBRL(ownSummary?.summary.totalExpectedCents ?? 0),
      icon: Store,
      available: true,
    },
    {
      href: '/finance/reconciliation/marketplaces/99food',
      title: '99Food Financeiro',
      subtitle: 'Bill Data oficial, repasses semanais e comparativo API × XLSX',
      badge: `${food99Summary?.summary.billEntryCount ?? 0} lançamentos`,
      metric: formatCentsBRL(food99Summary?.summary.apiSettlementNetCents ?? 0),
      icon: Building2,
      available: true,
    },
    {
      href: '/finance/reconciliation/marketplaces/ifood',
      title: 'iFood Financeiro',
      subtitle: 'Integração ainda não disponibilizada',
      badge: 'Indisponível',
      metric: 'Em breve',
      icon: Building2,
      available: false,
    },
    {
      href: '/finance/reconciliation/gateways/mercadopago',
      title: 'Pagamentos Online · Mercado Pago',
      subtitle: 'Cobranças Pix, webhooks, split e extratos de liquidação',
      badge: `${pixSummary?.summary?.reconciledCount ?? 0} conciliados`,
      metric: formatCentsBRL(pixSummary?.summary?.reconciledNetCents ?? 0),
      icon: CreditCard,
      available: true,
    },
    {
      href: '/finance/reconciliation/statements',
      title: 'Demonstrativos (XLSX / OFX)',
      subtitle: 'Importação e histórico de planilhas oficiais de marketplaces',
      badge: 'Upload XLSX',
      metric: 'Ver demonstrativos',
      icon: FileSpreadsheet,
      available: true,
    },
    {
      href: '/finance/reconciliation/settlements',
      title: 'Repasses e Confirmações Bancárias',
      subtitle: 'Repasses processados e declarações de crédito em banco',
      badge: `${food99Summary?.summary.confirmedSettlementCount ?? 0} confirmados`,
      metric: formatCentsBRL(food99Summary?.summary.processedByProviderCents ?? 0),
      icon: Banknote,
      available: true,
    },
    {
      href: '/finance/reconciliation/issues',
      title: 'Pendências e Divergências',
      subtitle: 'Pedidos sem vínculo, divergências monetárias e falhas de roteamento',
      badge: `${totalPendingIssues} itens`,
      metric: totalPendingIssues > 0 ? 'Requer atenção' : 'Tudo em ordem',
      icon: AlertTriangle,
      available: true,
    },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Central de Conciliação Financeira"
        description="Resumo executivo multicanal e atalhos especializados por origem, demonstrativo e pendência."
      />

      <FinanceNavTabs active="/finance/reconciliation" />

      <FinancePeriodBar
        period={period}
        startDate={startDate}
        endDate={endDate}
        onChange={(next) => {
          setPeriod(next.period);
          if (next.startDate !== undefined) setStartDate(next.startDate);
          if (next.endDate !== undefined) setEndDate(next.endDate);
        }}
      />

      {/* Indicadores clicáveis de alto nível */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Link href="/finance/reconciliation/own-sales">
          <Card className="hover:border-primary/50 transition-colors cursor-pointer">
            <CardHeader className="pb-2">
              <CardDescription>Vendas Próprias a Conferir</CardDescription>
              <CardTitle className="text-2xl">{ownSummary?.summary.pendingCount ?? 0}</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">
              Previsto: {formatCentsBRL(ownSummary?.summary.totalExpectedCents ?? 0)}
            </CardContent>
          </Card>
        </Link>
        <Link href="/finance/reconciliation/marketplaces/99food">
          <Card className="hover:border-primary/50 transition-colors cursor-pointer">
            <CardHeader className="pb-2">
              <CardDescription>99Food Líquido Apurado</CardDescription>
              <CardTitle className="text-2xl">
                {formatCentsBRL(food99Summary?.summary.apiSettlementNetCents ?? 0)}
              </CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">
              Repasses: {food99Summary?.summary.settlementCount ?? 0} · Não vinculados: {food99Summary?.summary.unlinkedOrderCount ?? 0}
            </CardContent>
          </Card>
        </Link>
        <Link href="/finance/reconciliation/gateways/mercadopago">
          <Card className="hover:border-primary/50 transition-colors cursor-pointer">
            <CardHeader className="pb-2">
              <CardDescription>Mercado Pago Pix Líquido</CardDescription>
              <CardTitle className="text-2xl">
                {formatCentsBRL(pixSummary?.summary?.reconciledNetCents ?? 0)}
              </CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">
              Pendentes: {pixSummary?.summary?.pendingCount ?? 0} · Divergentes: {pixSummary?.summary?.divergentCount ?? 0}
            </CardContent>
          </Card>
        </Link>
        <Link href="/finance/reconciliation/issues">
          <Card className="hover:border-primary/50 transition-colors cursor-pointer">
            <CardHeader className="pb-2">
              <CardDescription>Pendências Relevantes</CardDescription>
              <CardTitle className="text-2xl" data-testid="recon-hub-issues-count">
                {totalPendingIssues}
              </CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">
              Roteamento: {routingOpenCount} · Divergências: {(ownSummary?.summary.divergentCount ?? 0) + (food99Summary?.summary.discrepancyCount ?? 0)}
            </CardContent>
          </Card>
        </Link>
      </div>

      {/* Cards de Navegação Especializada */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        {cards.map((c) => {
          const Icon = c.icon;
          return (
            <Card key={c.href} className={!c.available ? 'opacity-70' : ''}>
              <CardHeader className="pb-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Icon className="h-5 w-5 text-primary" />
                    <CardTitle className="text-base">{c.title}</CardTitle>
                  </div>
                  <Badge variant={c.available ? 'outline' : 'secondary'}>{c.badge}</Badge>
                </div>
                <CardDescription>{c.subtitle}</CardDescription>
              </CardHeader>
              <CardContent className="flex items-center justify-between pt-2">
                <span className="text-sm font-semibold">{loading ? '...' : c.metric}</span>
                <Link href={c.href}>
                  <Button size="sm" variant={c.available ? 'outline' : 'ghost'}>
                    {c.available ? 'Abrir módulo' : 'Ver status'} <ArrowRight className="ml-1.5 h-3.5 w-3.5" />
                  </Button>
                </Link>
              </CardContent>
            </Card>
          );
        })}
      </div>

      {/* Resumo enxuto de pendências imediatas */}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-base flex items-center gap-2">
                <Scale className="h-4 w-4 text-primary" /> Pendências Prioritárias
              </CardTitle>
              <CardDescription>
                Apenas anomalias relevantes exigindo ação; abra cada workspace para auditoria completa.
              </CardDescription>
            </div>
            <Link href="/finance/reconciliation/issues">
              <Button size="sm" variant="outline">Ver todas</Button>
            </Link>
          </div>
        </CardHeader>
        <CardContent>
          {totalPendingIssues === 0 ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground py-3">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              Nenhuma divergência crítica detectada no período selecionado.
            </div>
          ) : (
            <div className="space-y-2 text-xs">
              {(food99Summary?.summary.unlinkedOrderCount ?? 0) > 0 && (
                <div className="flex items-center justify-between rounded-lg border p-3">
                  <span>{food99Summary?.summary.unlinkedOrderCount} lançamento(s) 99Food sem pedido interno vinculado</span>
                  <Link href="/finance/reconciliation/marketplaces/99food"><Button size="sm" variant="outline">Analisar 99Food</Button></Link>
                </div>
              )}
              {(ownSummary?.summary.divergentCount ?? 0) > 0 && (
                <div className="flex items-center justify-between rounded-lg border p-3">
                  <span>{ownSummary?.summary.divergentCount} pedido(s) de vendas próprias com diferença na conferência</span>
                  <Link href="/finance/reconciliation/own-sales"><Button size="sm" variant="outline">Conferir vendas</Button></Link>
                </div>
              )}
              {routingOpenCount > 0 && (
                <div className="flex items-center justify-between rounded-lg border p-3">
                  <span>{routingOpenCount} recebimento(s) aguardando regra de conta de destino</span>
                  <Link href="/finance/accounts"><Button size="sm" variant="outline">Configurar roteamento</Button></Link>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default function FinanceReconciliationHubPage() {
  return (
    <FinanceAccessGuard>
      <ReconciliationHubContent />
    </FinanceAccessGuard>
  );
}

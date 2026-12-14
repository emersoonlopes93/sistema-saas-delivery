'use client';

import * as React from 'react';
import type {
  FinancePeriodPreset,
  MoneyFactDto,
  MultichannelProfitabilityResponse,
  OrderFinancialProjectionDto,
} from '@saas/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
} from '@saas/ui';
import { AlertTriangle, X } from 'lucide-react';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';
import {
  FinanceAccessGuard,
  FinanceNavTabs,
  FinancePeriodBar,
  formatCentsBRL,
} from '../finance-shared';

const STATE_BADGE: Record<string, { label: string; variant: 'default' | 'secondary' | 'outline' | 'destructive' }> = {
  known: { label: 'Apurado', variant: 'secondary' },
  estimated: { label: 'Estimado', variant: 'outline' },
  partial: { label: 'Parcial', variant: 'outline' },
  unavailable: { label: 'Indisponível', variant: 'destructive' },
  not_applicable: { label: 'N/A', variant: 'outline' },
};

function renderFactAmount(f: MoneyFactDto): string {
  if (f.state === 'unavailable' || f.amountCents === null || f.amountCents === undefined) {
    return f.state === 'not_applicable' ? 'N/A' : 'Indisponível';
  }
  return formatCentsBRL(f.amountCents);
}

function ProfitabilityContent() {
  const { tenantId, storeId } = useMerchantAdmin();
  const [period, setPeriod] = React.useState<FinancePeriodPreset>('30d');
  const [startDate, setStartDate] = React.useState('');
  const [endDate, setEndDate] = React.useState('');
  const [channel, setChannel] = React.useState('all');
  const [deliveryMode, setDeliveryMode] = React.useState<'all' | 'delivery' | 'pickup'>('all');
  const [search, setSearch] = React.useState('');
  const [offset, setOffset] = React.useState(0);
  const [tab, setTab] = React.useState<'channels' | 'delivery' | 'products' | 'orders'>('channels');

  const [data, setData] = React.useState<MultichannelProfitabilityResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [selectedOrder, setSelectedOrder] = React.useState<OrderFinancialProjectionDto | null>(null);

  React.useEffect(() => {
    if (!tenantId || !storeId) return;
    if (period === 'custom' && (!startDate || !endDate || startDate > endDate)) return;

    let active = true;
    setLoading(true);
    setError('');

    const qs = new URLSearchParams({
      period,
      deliveryMode,
      limit: '50',
      offset: String(offset),
    });
    if (channel !== 'all') qs.set('channel', channel);
    if (search.trim()) qs.set('search', search.trim());
    if (period === 'custom') {
      qs.set('startDate', startDate);
      qs.set('endDate', endDate);
    }

    apiClient<MultichannelProfitabilityResponse>(`/finance/profitability?${qs.toString()}`, {
      tenantId,
      storeId,
    })
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) setError(err?.message || 'Erro ao carregar rentabilidade multicanal.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [tenantId, storeId, period, startDate, endDate, channel, deliveryMode, search, offset]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Rentabilidade Multicanal & CMV Histórico"
        description="Análise econômica em competência separando preço anunciado, recebível líquido efetivo, taxas de canal e CMV histórico imutável."
        action={
          <a
            href="/inventory/pricing"
            className="inline-flex h-9 items-center rounded-md border border-border bg-background px-3 text-xs font-medium text-foreground hover:bg-muted"
          >
            Abrir Central de Precificação
          </a>
        }
      />

      <FinanceNavTabs active="/finance/profitability" />

      <FinancePeriodBar
        period={period}
        startDate={startDate}
        endDate={endDate}
        timezone={data?.timezone}
        periodStart={data?.periodStart}
        periodEnd={data?.periodEnd}
        onChange={(next) => {
          setOffset(0);
          setPeriod(next.period);
          if (next.startDate !== undefined) setStartDate(next.startDate);
          if (next.endDate !== undefined) setEndDate(next.endDate);
        }}
      />

      {data?.coverage.isPartial && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <div>
            <strong>Relatório parcial:</strong> Cobertura de CMV histórico em{' '}
            <strong>{data.coverage.cmvCoveragePercent}%</strong> ({data.coverage.knownCmvOrdersCount} de{' '}
            {data.coverage.totalOrdersCount} pedidos com snapshot;{' '}
            {data.coverage.unavailableCmvOrdersCount} sem CMV) e cobertura financeira em{' '}
            <strong>{data.coverage.financialCoveragePercent}%</strong> (
            {data.coverage.unavailableFinancialOrdersCount} sem cobertura financeira suficiente). Pedidos sem ficha técnica ou projeção confirmada são
            marcados como indisponíveis (nunca zerados).
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-2 text-sm text-destructive">
          {error}
        </div>
      )}

      {/* Filtros de canal/modalidade/busca */}
      <div className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-card p-3 sm:grid-cols-3">
        <select
          className="h-9 rounded-md border bg-background px-2 text-sm"
          value={channel}
          onChange={(e) => {
            setOffset(0);
            setChannel(e.target.value);
          }}
        >
          <option value="all">Todos os canais</option>
          <option value="99food">99Food</option>
          <option value="ifood">iFood</option>
          <option value="storefront">Cardápio Digital</option>
          <option value="pos">PDV / Balcão</option>
        </select>
        <select
          className="h-9 rounded-md border bg-background px-2 text-sm"
          value={deliveryMode}
          onChange={(e) => {
            setOffset(0);
            setDeliveryMode(e.target.value as any);
          }}
        >
          <option value="all">Todas as modalidades</option>
          <option value="delivery">Entrega</option>
          <option value="pickup">Retirada</option>
        </select>
        <Input
          placeholder="Buscar por número de pedido ou canal..."
          value={search}
          onChange={(e) => {
            setOffset(0);
            setSearch(e.target.value);
          }}
        />
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Recebível Líquido Apurado</CardDescription>
            <CardTitle className="text-xl" data-testid="prof-kpi-net">
              {formatCentsBRL(data?.summary.netReceivableTotalCents ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Anunciado: {formatCentsBRL(data?.summary.announcedPriceTotalCents ?? 0)} · Venda efetiva:{' '}
            {formatCentsBRL(data?.summary.effectiveGrossSaleCents ?? 0)}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>CMV Histórico (Snapshots)</CardDescription>
            <CardTitle className="text-xl" data-testid="prof-kpi-cmv">
              {formatCentsBRL(data?.summary.historicalCmvTotalCents ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Cobertura: {data?.coverage.cmvCoveragePercent ?? 100}%
            {data?.summary.coveredEffectiveGrossSaleCents !== undefined && (
              <> · Receita coberta: {formatCentsBRL(data.summary.coveredEffectiveGrossSaleCents)}</>
            )}
            {data?.summary.uncoveredEffectiveGrossSaleCents !== undefined &&
              data.summary.uncoveredEffectiveGrossSaleCents > 0 && (
                <> · Sem CMV completo: {formatCentsBRL(data.summary.uncoveredEffectiveGrossSaleCents)}</>
              )}
            {' · '}Cancelados não recuperáveis:{' '}
            {formatCentsBRL(data?.summary.unrecoverableCancelledCmvCents ?? 0)}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Margem de Contribuição (Pós-CMV)</CardDescription>
            <CardTitle className="text-xl" data-testid="prof-kpi-contribution">
              {formatCentsBRL(data?.summary.contributionMarginAfterCmvCents ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Antes de despesas operacionais fixas (não equivale a lucro líquido)
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Resultado Operacional Estimado</CardDescription>
            <CardTitle className="text-xl" data-testid="prof-kpi-op-result">
              {formatCentsBRL(data?.summary.estimatedOperatingResultCents ?? 0)}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Despesas operacionais: {formatCentsBRL(data?.summary.fixedOperatingExpensesCents ?? 0)}
          </CardContent>
        </Card>
      </div>

      {/* Abas */}
      <div className="flex flex-wrap gap-2 border-b border-border pb-3">
        {[
          { id: 'channels', label: 'Por Canal' },
          { id: 'delivery', label: 'Por Modalidade' },
          { id: 'products', label: 'Por Produto e Categoria' },
          { id: 'orders', label: `Por Pedido (${data?.orders.total ?? 0})` },
        ].map((t) => (
          <Button
            key={t.id}
            type="button"
            size="sm"
            variant={tab === t.id ? 'primary' : 'outline'}
            onClick={() => setTab(t.id as any)}
          >
            {t.label}
          </Button>
        ))}
      </div>

      {loading ? (
        <div className="py-10 text-center text-sm text-muted-foreground">Calculando rentabilidade...</div>
      ) : tab === 'channels' ? (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-left text-xs">
            <thead className="bg-muted/40 text-muted-foreground">
              <tr>
                <th className="p-2.5">Canal</th>
                <th className="p-2.5 text-right">Pedidos</th>
                <th className="p-2.5 text-right">Anunciado</th>
                <th className="p-2.5 text-right">Comissão / Taxas</th>
                <th className="p-2.5 text-right">Recebível Líquido</th>
                <th className="p-2.5 text-right">CMV Histórico</th>
                <th className="p-2.5 text-right">Contribuição Pós-CMV</th>
                <th className="p-2.5 text-right">Cobertura CMV</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {(data?.byChannel ?? []).map((ch) => (
                <tr key={ch.channel}>
                  <td className="p-2.5 font-medium">{ch.channelLabel}</td>
                  <td className="p-2.5 text-right">{ch.ordersCount}</td>
                  <td className="p-2.5 text-right">{formatCentsBRL(ch.announcedPriceCents ?? 0)}</td>
                  <td className="p-2.5 text-right">{formatCentsBRL(ch.commissionCents + ch.paymentFeesCents + ch.logisticsCostsCents)}</td>
                  <td className="p-2.5 text-right font-medium">{formatCentsBRL(ch.netReceivableCents)}</td>
                  <td className="p-2.5 text-right">
                    {ch.historicalCmvCents === null ? 'Indisponível' : formatCentsBRL(ch.historicalCmvCents)}
                  </td>
                  <td className="p-2.5 text-right font-semibold">
                    {ch.contributionAfterCmvCents === null ? 'Parcial' : formatCentsBRL(ch.contributionAfterCmvCents)}
                  </td>
                  <td className="p-2.5 text-right">{ch.cmvCoveragePercent}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : tab === 'delivery' ? (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-left text-xs">
            <thead className="bg-muted/40 text-muted-foreground">
              <tr>
                <th className="p-2.5">Modalidade</th>
                <th className="p-2.5 text-right">Pedidos</th>
                <th className="p-2.5 text-right">Venda Efetiva</th>
                <th className="p-2.5 text-right">Custos Logísticos</th>
                <th className="p-2.5 text-right">Recebível Líquido</th>
                <th className="p-2.5 text-right">CMV Histórico</th>
                <th className="p-2.5 text-right">Contribuição</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {(data?.byDeliveryMode ?? []).map((m) => (
                <tr key={m.deliveryMode}>
                  <td className="p-2.5 font-medium">{m.label}</td>
                  <td className="p-2.5 text-right">{m.ordersCount}</td>
                  <td className="p-2.5 text-right">{formatCentsBRL(m.effectiveGrossSaleCents)}</td>
                  <td className="p-2.5 text-right">{formatCentsBRL(m.logisticsCostsCents)}</td>
                  <td className="p-2.5 text-right font-medium">{formatCentsBRL(m.netReceivableCents)}</td>
                  <td className="p-2.5 text-right">{m.historicalCmvCents === null ? 'Indisponível' : formatCentsBRL(m.historicalCmvCents)}</td>
                  <td className="p-2.5 text-right font-semibold">{m.contributionAfterCmvCents === null ? 'Indisponível' : formatCentsBRL(m.contributionAfterCmvCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : tab === 'products' ? (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-left text-xs">
            <thead className="bg-muted/40 text-muted-foreground">
              <tr>
                <th className="p-2.5">Produto / Categoria</th>
                <th className="p-2.5">Metodologia de Alocação</th>
                <th className="p-2.5 text-right">Qtd</th>
                <th className="p-2.5 text-right">Recebível Est.</th>
                <th className="p-2.5 text-right">CMV Alocado</th>
                <th className="p-2.5 text-right">Contribuição Pós-CMV</th>
                <th className="p-2.5 text-right">Cobertura</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {(data?.byProduct ?? []).map((p) => (
                <tr key={p.productId}>
                  <td className="p-2.5">
                    <div className="font-medium">{p.productName}</div>
                    <div className="text-muted-foreground">{p.categoryName ?? 'Sem categoria'}</div>
                  </td>
                  <td className="p-2.5">
                    <Badge variant={p.isEstimatedAllocation ? 'outline' : 'secondary'}>
                      {p.allocationMethodology === 'direct_single_item'
                        ? 'Direta (pedido 1 item)'
                        : p.allocationMethodology === 'proportional_net_sale'
                          ? 'Rateio proporcional (estimativa)'
                          : 'Mista (contém rateio)'}
                    </Badge>
                  </td>
                  <td className="p-2.5 text-right">{p.unitsSold}</td>
                  <td className="p-2.5 text-right">{p.estimatedNetReceivableCents === null ? 'Indisponível' : formatCentsBRL(p.estimatedNetReceivableCents)}</td>
                  <td className="p-2.5 text-right">{p.historicalCmvCents === null ? 'Indisponível' : formatCentsBRL(p.historicalCmvCents)}</td>
                  <td className="p-2.5 text-right font-semibold">{p.postCmvContributionCents === null ? 'Indisponível' : formatCentsBRL(p.postCmvContributionCents)}</td>
                  <td className="p-2.5 text-right">{p.cmvCoveragePercent}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-left text-xs">
              <thead className="bg-muted/40 text-muted-foreground">
                <tr>
                  <th className="p-2.5">Pedido</th>
                  <th className="p-2.5">Canal</th>
                  <th className="p-2.5">Fonte / Estado</th>
                  <th className="p-2.5 text-right">Anunciado</th>
                  <th className="p-2.5 text-right">Recebível</th>
                  <th className="p-2.5 text-right">CMV</th>
                  <th className="p-2.5 text-right">Contribuição</th>
                  <th className="p-2.5 text-right">Detalhes</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {(data?.orders.items ?? []).map((o) => (
                  <tr key={o.id}>
                    <td className="p-2.5 font-medium">#{o.orderNumber ?? o.orderId.slice(0, 6)}</td>
                    <td className="p-2.5">{o.salesChannel}</td>
                    <td className="p-2.5">
                      <Badge variant={STATE_BADGE[o.financialState]?.variant ?? 'outline'}>
                        {STATE_BADGE[o.financialState]?.label ?? o.financialState}
                      </Badge>
                    </td>
                    <td className="p-2.5 text-right">{renderFactAmount(o.facts.announcedPrice)}</td>
                    <td className="p-2.5 text-right font-medium">{renderFactAmount(o.facts.calculatedReceivable)}</td>
                    <td className="p-2.5 text-right">{renderFactAmount(o.facts.historicalCmv)}</td>
                    <td className="p-2.5 text-right font-semibold">{renderFactAmount(o.facts.contributionMargin)}</td>
                    <td className="p-2.5 text-right">
                      <Button size="sm" variant="ghost" onClick={() => setSelectedOrder(o)}>
                        15 Fatos
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {(data?.orders.total ?? 0) > 50 && (
            <div className="flex items-center justify-end gap-2 text-xs">
              <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))}>
                Anterior
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={offset + 50 >= (data?.orders.total ?? 0)}
                onClick={() => setOffset(offset + 50)}
              >
                Próxima
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Drawer lateral com os 15 fatos canônicos e proveniência */}
      {selectedOrder && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-xs">
          <div className="flex h-full w-full max-w-xl flex-col border-l border-border bg-card shadow-2xl">
            <div className="flex items-center justify-between border-b border-border px-5 py-4">
              <div>
                <h3 className="font-semibold text-base">
                  Projeção Canônica · Pedido #{selectedOrder.orderNumber ?? selectedOrder.orderId.slice(0, 6)}
                </h3>
                <p className="text-xs text-muted-foreground">
                  Canal: {selectedOrder.salesChannel} · Fonte: {selectedOrder.primaryFinancialSource} · Rev. v{selectedOrder.revision}
                </p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setSelectedOrder(null)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-2 text-xs">
              {[
                ['Preço anunciado', selectedOrder.facts.announcedPrice],
                ['Venda bruta efetiva', selectedOrder.facts.effectiveGrossSale],
                ['Pago pelo consumidor', selectedOrder.facts.customerPaid],
                ['Descontos da loja', selectedOrder.facts.merchantDiscounts],
                ['Subsídios do marketplace', selectedOrder.facts.marketplaceSubsidies],
                ['Comissão do canal', selectedOrder.facts.commission],
                ['Taxas de pagamento / gateway', selectedOrder.facts.paymentFees],
                ['Custos logísticos', selectedOrder.facts.logisticsCosts],
                ['Outros ajustes', selectedOrder.facts.otherAdjustments],
                ['Recebível estimado', selectedOrder.facts.estimatedReceivable],
                ['Recebível apurado', selectedOrder.facts.calculatedReceivable],
                ['Repasse processado', selectedOrder.facts.processedPayout],
                ['Recebimento bancário confirmado', selectedOrder.facts.confirmedBankReceipt],
                ['CMV histórico (snapshot)', selectedOrder.facts.historicalCmv],
                ['Margem de contribuição pós-CMV', selectedOrder.facts.contributionMargin],
              ].map(([label, item]) => {
                const mf = item as MoneyFactDto;
                const badge = STATE_BADGE[mf.state] ?? { label: mf.state, variant: 'outline' as const };
                return (
                  <div key={String(label)} className="flex items-center justify-between rounded-lg border p-2.5">
                    <div>
                      <div className="font-medium">{String(label)}</div>
                      <div className="text-muted-foreground text-[11px]">Origem: {mf.source ?? '—'}</div>
                    </div>
                    <div className="text-right space-y-1">
                      <div className="font-semibold text-sm">{renderFactAmount(mf)}</div>
                      <Badge variant={badge.variant}>{badge.label}</Badge>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function FinanceProfitabilityPage() {
  return (
    <FinanceAccessGuard>
      <ProfitabilityContent />
    </FinanceAccessGuard>
  );
}

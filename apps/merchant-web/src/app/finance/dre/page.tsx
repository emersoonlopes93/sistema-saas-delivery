'use client';

import * as React from 'react';
import type { DreResponse, FinancePeriodPreset } from '@saas/contracts';
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@saas/ui';
import { AlertTriangle, FileSpreadsheet, Info } from 'lucide-react';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';
import {
  FinanceAccessGuard,
  FinanceNavTabs,
  FinancePeriodBar,
  formatCentsBRL,
} from '../finance-shared';

function DreContent() {
  const { tenantId, storeId } = useMerchantAdmin();
  const [period, setPeriod] = React.useState<FinancePeriodPreset>('current_month');
  const [startDate, setStartDate] = React.useState('');
  const [endDate, setEndDate] = React.useState('');
  const [data, setData] = React.useState<DreResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');

  const load = React.useCallback(async () => {
    if (!tenantId || !storeId) return;
    if (period === 'custom' && (!startDate || !endDate || startDate > endDate)) return;
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ period });
      if (period === 'custom') {
        qs.set('startDate', startDate);
        qs.set('endDate', endDate);
      }
      const res = await apiClient<DreResponse>(`/finance/dre?${qs.toString()}`, {
        tenantId,
        storeId,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar DRE operacional');
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId, period, startDate, endDate]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const dre = data?.dre;
  const cov = data?.cmvCoverage;
  const unrecCancelledCents = dre?.unrecoverableCancelledCmvCents ?? 0;
  const hasIncompleteCancelledLoss = Boolean(cov?.unrecoverableCancelledCmvIsPartial);
  const showCancelledLossLine = unrecCancelledCents > 0 || hasIncompleteCancelledLoss;
  const downstreamOperatingProvisional = Boolean(cov?.isPartial || hasIncompleteCancelledLoss);

  return (
    <div className="space-y-6">
      <PageHeader
        title="DRE Operacional"
        description="Demonstrativo gerencial de resultados por competência com CMV histórico do estoque."
      />
      <FinanceNavTabs active="/finance/dre" />

      <FinancePeriodBar
        period={period}
        startDate={startDate}
        endDate={endDate}
        onChange={(next) => {
          setPeriod(next.period);
          if (next.startDate !== undefined) setStartDate(next.startDate);
          if (next.endDate !== undefined) setEndDate(next.endDate);
        }}
        timezone={data?.timezone}
        periodStart={data?.periodStart}
        periodEnd={data?.periodEnd}
      />

      {error && (
        <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      )}

      {cov && cov.isPartial && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-300">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <div>
            <strong>Cobertura parcial de CMV ({cov.coveragePercent.toFixed(1)}%):</strong>{' '}
            {cov.uncostedOrdersCount} de {cov.eligibleOrdersCount} pedido(s) elegíveis (
            {formatCentsBRL(cov.uncostedRevenueCents)}) não possuem ficha técnica ou cobertura integral de custo.
            Lucro bruto, margem de contribuição e resultado operacional abaixo são <strong>provisórios / parciais</strong>.
          </div>
        </div>
      )}

      {cov && !cov.isPartial && hasIncompleteCancelledLoss && (
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-300">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <div>
            <strong>Perdas pós-preparo com custo incompleto:</strong> existem cancelamentos pós-preparo sem valorização integral.
            A margem de contribuição e o resultado operacional abaixo são <strong>provisórios</strong>.
          </div>
        </div>
      )}

      {loading && !data ? (
        <div className="py-12 text-center text-sm text-muted-foreground">Calculando DRE...</div>
      ) : dre ? (
        <div className="grid gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <FileSpreadsheet className="h-4 w-4 text-primary" />
                Demonstrativo de Resultado Operacional
              </CardTitle>
              <CardDescription>{data.accountingPolicy}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <div className="flex justify-between py-2 border-b border-border font-semibold">
                <span>1. Receita Bruta Operacional</span>
                <span>{formatCentsBRL(dre.grossRevenueCents)}</span>
              </div>
              <div className="flex justify-between py-1.5 pl-4 text-muted-foreground">
                <span>(-) Descontos concedidos</span>
                <span>-{formatCentsBRL(dre.discountsCents)}</span>
              </div>
              <div className="flex justify-between py-1.5 pl-4 text-muted-foreground">
                <span>(-) Pedidos cancelados</span>
                <span>-{formatCentsBRL(dre.canceledOrdersCents)}</span>
              </div>
              <div className="flex justify-between py-1.5 pl-4 text-muted-foreground border-b border-border">
                <span>(-) Estornos financeiros (pedidos ativos)</span>
                <span>-{formatCentsBRL(dre.refundedOrdersCents)}</span>
              </div>
              <div className="flex justify-between py-2 border-b border-border font-semibold">
                <span>2. Receita Líquida Operacional</span>
                <span>{formatCentsBRL(dre.netRevenueCents)}</span>
              </div>
              {dre.otherRevenueCents > 0 && (
                <div className="flex justify-between py-1.5 pl-4 text-emerald-600 dark:text-emerald-400">
                  <span>(+) Outras receitas operacionais</span>
                  <span>+{formatCentsBRL(dre.otherRevenueCents)}</span>
                </div>
              )}
              <div className="flex justify-between py-2 border-b border-border text-destructive">
                <span>
                  3. (-) CMV — Custo das Mercadorias Vendidas{' '}
                  {cov?.isPartial && <Badge variant="secondary">Parcial</Badge>}
                </span>
                <span>-{formatCentsBRL(dre.cmvCents)}</span>
              </div>
              <div className="flex justify-between py-2 border-b border-border font-semibold">
                <span>
                  4. Lucro Bruto{' '}
                  {cov?.isPartial && <Badge variant="secondary">Provisório</Badge>}
                </span>
                <span>
                  {formatCentsBRL(dre.grossProfitCents)} ({dre.grossMarginPercent.toFixed(2)}%)
                </span>
              </div>
              {(dre.marketplaceSubsidiesCents ?? 0) > 0 && (
                <div className="flex justify-between py-1.5 pl-4 text-emerald-600 dark:text-emerald-400">
                  <span>(+) Subsídios de marketplaces</span>
                  <span>+{formatCentsBRL(dre.marketplaceSubsidiesCents ?? 0)}</span>
                </div>
              )}
              {(dre.marketplaceFeesCents ?? 0) > 0 && (
                <div className="flex justify-between py-1.5 pl-4 text-destructive">
                  <span>(-) Comissões e taxas de marketplaces</span>
                  <span>-{formatCentsBRL(dre.marketplaceFeesCents ?? 0)}</span>
                </div>
              )}
              {(dre.gatewayFeesCents ?? 0) > 0 && (
                <div className="flex justify-between py-1.5 pl-4 text-destructive">
                  <span>(-) Tarifas de gateways / pagamento</span>
                  <span>-{formatCentsBRL(dre.gatewayFeesCents ?? 0)}</span>
                </div>
              )}
              {(dre.logisticsCostsCents ?? 0) > 0 && (
                <div className="flex justify-between py-1.5 pl-4 text-destructive">
                  <span>(-) Custos logísticos de canais</span>
                  <span>-{formatCentsBRL(dre.logisticsCostsCents ?? 0)}</span>
                </div>
              )}
              {showCancelledLossLine && (
                <div className="flex justify-between py-1.5 pl-4 text-destructive">
                  <span>
                    (-) Insumos consumidos em cancelamentos pós-preparo{' '}
                    {hasIncompleteCancelledLoss && (
                      <Badge variant="secondary">
                        {unrecCancelledCents > 0
                          ? 'Parcela conhecida (total desconhecido)'
                          : 'Custo desconhecido'}
                      </Badge>
                    )}
                  </span>
                  <span>
                    {unrecCancelledCents > 0
                      ? `-${formatCentsBRL(unrecCancelledCents)}`
                      : 'Custo não apurado'}
                  </span>
                </div>
              )}
              <div className="flex justify-between py-2 border-b border-border font-semibold">
                <span>
                  5. Margem de Contribuição (antes de despesas fixas){' '}
                  {downstreamOperatingProvisional && <Badge variant="secondary">Provisória</Badge>}
                </span>
                <span>
                  {formatCentsBRL(dre.contributionMarginCents ?? dre.grossProfitCents)} (
                  {(dre.contributionMarginPercent ?? dre.grossMarginPercent).toFixed(2)}%)
                </span>
              </div>
              <div className="flex justify-between py-2 border-b border-border text-destructive">
                <span>6. (-) Despesas Operacionais Fixas</span>
                <span>-{formatCentsBRL(dre.operatingExpensesCents)}</span>
              </div>
              {data.operatingExpensesByCategory.map((cat) => (
                <div
                  key={cat.categoryId}
                  className="flex justify-between py-1 pl-4 text-xs text-muted-foreground"
                >
                  <span>{cat.categoryName}</span>
                  <span>-{formatCentsBRL(cat.amountCents)}</span>
                </div>
              ))}
              <div className="flex justify-between pt-3 text-base font-bold border-t border-border">
                <span>
                  7. Resultado Operacional Estimado{' '}
                  {downstreamOperatingProvisional && <Badge variant="secondary">Provisório</Badge>}
                </span>
                <span
                  className={
                    dre.operatingResultCents >= 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-destructive'
                  }
                >
                  {formatCentsBRL(dre.operatingResultCents)} ({dre.operatingMarginPercent.toFixed(2)}%)
                </span>
              </div>

              {dre.inventoryPurchasesExcludedCents > 0 && (
                <div className="mt-4 rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
                  Nota: Compras de insumos/estoque registradas no período (
                  <strong>{formatCentsBRL(dre.inventoryPurchasesExcludedCents)}</strong>) não são
                  somadas às despesas operacionais para evitar dupla contagem com o CMV apurado na venda.
                </div>
              )}
            </CardContent>
          </Card>

          <div className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Margens e Cobertura de CMV</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Margem Bruta</span>
                  <span className="font-semibold">{dre.grossMarginPercent.toFixed(2)}%</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Margem Operacional</span>
                  <span className="font-semibold">{dre.operatingMarginPercent.toFixed(2)}%</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Pedidos com CMV apurado</span>
                  <span className="font-semibold">
                    {cov?.costedOrdersCount ?? 0} / {cov?.eligibleOrdersCount ?? 0}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Cobertura de CMV</span>
                  <Badge variant={cov?.isPartial ? 'secondary' : 'outline'}>
                    {cov?.coveragePercent.toFixed(1) ?? '100.0'}%
                  </Badge>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Cobertura Financeira</span>
                  <Badge variant={dre.financialIsPartial ? 'secondary' : 'outline'}>
                    {(dre.financialCoveragePercent ?? 100).toFixed(1)}%
                  </Badge>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="flex items-start gap-2 pt-5 text-xs text-muted-foreground">
                <Info className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{data.disclaimer}</span>
              </CardContent>
            </Card>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default function FinanceDrePage() {
  return (
    <FinanceAccessGuard>
      <DreContent />
    </FinanceAccessGuard>
  );
}


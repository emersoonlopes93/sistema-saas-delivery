'use client';

import * as React from 'react';
import type { FinanceOverviewResponse, FinancePeriodPreset } from '@saas/contracts';
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@saas/ui';
import {
  AlertTriangle,
  ArrowDownCircle,
  ArrowUpCircle,
  BarChart3,
  Clock,
  DollarSign,
  Percent,
  TrendingUp,
} from 'lucide-react';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';
import {
  FinanceAccessGuard,
  FinanceNavTabs,
  FinancePeriodBar,
  formatCentsBRL,
} from './finance-shared';

function FinanceOverviewContent() {
  const { tenantId, storeId } = useMerchantAdmin();
  const [period, setPeriod] = React.useState<FinancePeriodPreset>('30d');
  const [startDate, setStartDate] = React.useState('');
  const [endDate, setEndDate] = React.useState('');
  const [data, setData] = React.useState<FinanceOverviewResponse | null>(null);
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
      const res = await apiClient<FinanceOverviewResponse>(`/finance/overview?${qs.toString()}`, {
        tenantId,
        storeId,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar visão financeira');
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId, period, startDate, endDate]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const kpis = data?.kpis;
  const maxTrend = React.useMemo(() => {
    if (!data?.trend.length) return 1;
    return Math.max(
      1,
      ...data.trend.map((t) =>
        Math.max(t.recognizedRevenueCents, t.receivedCents, t.expensesPaidCents),
      ),
    );
  }, [data]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Gestão Financeira"
        description="Visão consolidada de receita operacional, recebimentos, obrigações, CMV e resultado."
      />
      <FinanceNavTabs active="/finance" />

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

      {kpis && kpis.overduePayablesCount > 0 && (
        <div className="flex items-center gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-700 dark:text-amber-300">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            Existem <strong>{kpis.overduePayablesCount}</strong> conta(s) a pagar vencida(s) totalizando{' '}
            <strong>{formatCentsBRL(kpis.overduePayablesCents)}</strong>.
          </span>
        </div>
      )}

      {loading && !data ? (
        <div className="py-12 text-center text-sm text-muted-foreground">
          Consolidando indicadores financeiros...
        </div>
      ) : kpis ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardHeader className="pb-2">
                <CardDescription className="flex items-center justify-between">
                  <span>Receita operacional (competência)</span>
                  <DollarSign className="h-4 w-4 text-muted-foreground" />
                </CardDescription>
                <CardTitle className="text-2xl">
                  {formatCentsBRL(kpis.recognizedRevenueCents)}
                </CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground">
                Pedidos líquidos no período (exclui cancelados e estornados)
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardDescription className="flex items-center justify-between">
                  <span>Valores recebidos (caixa)</span>
                  <ArrowDownCircle className="h-4 w-4 text-emerald-500" />
                </CardDescription>
                <CardTitle className="text-2xl text-emerald-600 dark:text-emerald-400">
                  {formatCentsBRL(kpis.receivedCents)}
                </CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground">
                Entradas efetivamente liquidadas no período
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardDescription className="flex items-center justify-between">
                  <span>Pendente de recebimento</span>
                  <Clock className="h-4 w-4 text-amber-500" />
                </CardDescription>
                <CardTitle className="text-2xl text-amber-600 dark:text-amber-400">
                  {formatCentsBRL(kpis.pendingReceivablesCents)}
                </CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground">
                Pedidos e recebíveis em aberto no período
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardDescription className="flex items-center justify-between">
                  <span>Contas a pagar em aberto</span>
                  <ArrowUpCircle className="h-4 w-4 text-destructive" />
                </CardDescription>
                <CardTitle className="text-2xl text-destructive">
                  {formatCentsBRL(kpis.openPayablesCents)}
                </CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground">
                Despesas pagas no período: {formatCentsBRL(kpis.paidExpensesCents)}
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card>
              <CardHeader className="pb-2">
                <CardDescription className="flex items-center justify-between">
                  <span>CMV dos produtos vendidos</span>
                  <BarChart3 className="h-4 w-4 text-muted-foreground" />
                </CardDescription>
                <CardTitle className="text-2xl">{formatCentsBRL(kpis.cmvCents)}</CardTitle>
              </CardHeader>
              <CardContent className="flex items-center gap-2 text-xs text-muted-foreground">
                <Badge variant={kpis.cmvIsPartial ? 'secondary' : 'outline'}>
                  Cobertura {kpis.cmvCoveragePercent.toFixed(1)}%
                </Badge>
                {kpis.cmvIsPartial && <span>Parcial</span>}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardDescription className="flex items-center justify-between">
                  <span className="flex items-center gap-2">
                    <span>Lucro bruto &amp; Margem bruta</span>
                    {kpis.cmvIsPartial && <Badge variant="secondary">Provisório</Badge>}
                  </span>
                  <Percent className="h-4 w-4 text-muted-foreground" />
                </CardDescription>
                <CardTitle className="text-2xl">{formatCentsBRL(kpis.grossProfitCents)}</CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground">
                Margem bruta: <strong>{kpis.grossMarginPercent.toFixed(2)}%</strong>
                {kpis.cmvIsPartial && ' (CMV parcial)'}
              </CardContent>
            </Card>

            <Card className="sm:col-span-2">
              <CardHeader className="pb-2">
                <CardDescription className="flex items-center justify-between">
                  <span className="flex items-center gap-2">
                    <span>Resultado operacional estimado (DRE)</span>
                    {(kpis.cmvIsPartial || kpis.unrecoverableCancelledCmvIsPartial) && (
                      <Badge variant="secondary">Provisório</Badge>
                    )}
                  </span>
                  <TrendingUp className="h-4 w-4 text-primary" />
                </CardDescription>
                <CardTitle
                  className={`text-2xl ${
                    kpis.estimatedOperatingResultCents >= 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-destructive'
                  }`}
                >
                  {formatCentsBRL(kpis.estimatedOperatingResultCents)}
                </CardTitle>
              </CardHeader>
              <CardContent className="text-xs text-muted-foreground">
                Margem operacional: <strong>{kpis.operatingMarginPercent.toFixed(2)}%</strong>
                {(kpis.cmvIsPartial || kpis.unrecoverableCancelledCmvIsPartial) && ' (provisória)'} —
                Receita líquida menos CMV e despesas operacionais por competência.
                {kpis.unrecoverableCancelledCmvIsPartial && (
                  <>
                    {' '}
                    Inclui perda pós-preparo com custo{' '}
                    {(kpis.unrecoverableCancelledCmvCents ?? 0) > 0
                      ? `parcial (${formatCentsBRL(kpis.unrecoverableCancelledCmvCents ?? 0)} conhecidos)`
                      : 'desconhecido'}
                    .
                  </>
                )}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Evolução financeira no período</CardTitle>
              <CardDescription>
                Comparativo diário entre receita reconhecida, recebimentos liquidados e despesas pagas.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {data.trend.length === 0 ? (
                <p className="text-sm text-muted-foreground">Sem dados no período selecionado.</p>
              ) : (
                <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                  {data.trend.slice(-15).map((pt) => (
                    <div key={pt.date} className="grid grid-cols-12 items-center gap-2 text-xs">
                      <span className="col-span-2 font-medium text-muted-foreground">{pt.label}</span>
                      <div className="col-span-10 space-y-1">
                        <div className="flex items-center gap-2">
                          <div
                            className="h-2 rounded bg-primary"
                            style={{
                              width: `${Math.max(2, Math.round((pt.recognizedRevenueCents / maxTrend) * 100))}%`,
                            }}
                          />
                          <span className="text-[11px] text-muted-foreground">
                            Rec: {formatCentsBRL(pt.recognizedRevenueCents)}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <div
                            className="h-2 rounded bg-emerald-500"
                            style={{
                              width: `${Math.max(2, Math.round((pt.receivedCents / maxTrend) * 100))}%`,
                            }}
                          />
                          <span className="text-[11px] text-muted-foreground">
                            Caixa: {formatCentsBRL(pt.receivedCents)}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <div
                            className="h-2 rounded bg-destructive/80"
                            style={{
                              width: `${Math.max(2, Math.round((pt.expensesPaidCents / maxTrend) * 100))}%`,
                            }}
                          />
                          <span className="text-[11px] text-muted-foreground">
                            Saídas: {formatCentsBRL(pt.expensesPaidCents)}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </>
      ) : null}
    </div>
  );
}

export default function FinanceOverviewPage() {
  return (
    <FinanceAccessGuard>
      <FinanceOverviewContent />
    </FinanceAccessGuard>
  );
}


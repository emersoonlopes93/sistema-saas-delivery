'use client';

import * as React from 'react';
import type { CashFlowResponse, FinancePeriodPreset } from '@saas/contracts';
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@saas/ui';
import { Info } from 'lucide-react';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';
import {
  FinanceAccessGuard,
  FinanceNavTabs,
  FinancePeriodBar,
  formatCentsBRL,
  PAYMENT_METHOD_LABELS,
} from '../finance-shared';

const KIND_LABELS: Record<string, string> = {
  realized_inflow: 'Entrada realizada',
  realized_outflow: 'Saída realizada',
  expected_inflow: 'Entrada prevista',
  expected_outflow: 'Saída prevista',
};

function CashFlowContent() {
  const { tenantId, storeId } = useMerchantAdmin();
  const [period, setPeriod] = React.useState<FinancePeriodPreset>('30d');
  const [startDate, setStartDate] = React.useState('');
  const [endDate, setEndDate] = React.useState('');
  const [data, setData] = React.useState<CashFlowResponse | null>(null);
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
      const res = await apiClient<CashFlowResponse>(`/finance/cash-flow?${qs.toString()}`, {
        tenantId,
        storeId,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar fluxo de caixa');
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId, period, startDate, endDate]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const sum = data?.summary;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Fluxo de Caixa"
        description="Movimentações financeiras realizadas e previstas no período selecionado."
      />
      <FinanceNavTabs active="/finance/cash-flow" />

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

      {data && (
        <div className="flex items-start gap-2 rounded-xl border border-border bg-muted/40 px-4 py-3 text-xs text-muted-foreground">
          <Info className="h-4 w-4 shrink-0 mt-0.5" />
          <span>
            {data.disclaimer} Movimentações internas de gaveta no período (Suprimentos:{' '}
            <strong>{formatCentsBRL(data.summary.internalCashSuppliesCents)}</strong> / Sangrias:{' '}
            <strong>{formatCentsBRL(data.summary.internalCashBleedsCents)}</strong>) não são somadas
            como receitas ou despesas.
          </span>
        </div>
      )}

      {sum && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Entradas realizadas</CardDescription>
              <CardTitle className="text-xl text-emerald-600 dark:text-emerald-400">
                {formatCentsBRL(sum.realizedInflowsCents)}
              </CardTitle>
            </CardHeader>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Saídas realizadas</CardDescription>
              <CardTitle className="text-xl text-destructive">
                {formatCentsBRL(sum.realizedOutflowsCents)}
              </CardTitle>
            </CardHeader>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>A receber (previsto)</CardDescription>
              <CardTitle className="text-xl">{formatCentsBRL(sum.expectedInflowsCents)}</CardTitle>
            </CardHeader>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>A pagar (previsto)</CardDescription>
              <CardTitle className="text-xl">{formatCentsBRL(sum.expectedOutflowsCents)}</CardTitle>
            </CardHeader>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Saldo estimado do período</CardDescription>
              <CardTitle
                className={`text-xl ${
                  sum.estimatedPeriodBalanceCents >= 0
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-destructive'
                }`}
              >
                {formatCentsBRL(sum.estimatedPeriodBalanceCents)}
              </CardTitle>
            </CardHeader>
          </Card>
        </div>
      )}

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <div className="py-12 text-center text-sm text-muted-foreground">Carregando...</div>
          ) : !data?.entries.length ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              Nenhuma movimentação financeira encontrada neste período.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-border bg-muted/40 text-xs uppercase text-muted-foreground">
                  <tr>
                    <th className="px-4 py-3 text-left">Data</th>
                    <th className="px-4 py-3 text-left">Tipo</th>
                    <th className="px-4 py-3 text-left">Descrição</th>
                    <th className="px-4 py-3 text-left">Método</th>
                    <th className="px-4 py-3 text-right">Valor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.entries.map((entry) => {
                    const isInflow =
                      entry.kind === 'realized_inflow' || entry.kind === 'expected_inflow';
                    return (
                      <tr key={`${entry.source}-${entry.id}`} className="hover:bg-muted/30">
                        <td className="px-4 py-3 whitespace-nowrap">{entry.date}</td>
                        <td className="px-4 py-3">
                          <Badge variant={entry.kind.startsWith('realized') ? 'default' : 'outline'}>
                            {KIND_LABELS[entry.kind] ?? entry.kind}
                          </Badge>
                        </td>
                        <td className="px-4 py-3">{entry.description}</td>
                        <td className="px-4 py-3 text-xs">
                          {PAYMENT_METHOD_LABELS[entry.method] ?? entry.method}
                        </td>
                        <td
                          className={`px-4 py-3 text-right font-semibold ${
                            isInflow ? 'text-emerald-600 dark:text-emerald-400' : 'text-destructive'
                          }`}
                        >
                          {isInflow ? '+' : '-'}
                          {formatCentsBRL(entry.amountCents)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default function FinanceCashFlowPage() {
  return (
    <FinanceAccessGuard>
      <CashFlowContent />
    </FinanceAccessGuard>
  );
}


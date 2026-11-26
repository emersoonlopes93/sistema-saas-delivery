'use client';

import * as React from 'react';
import Link from 'next/link';
import type { Nine9FoodFinancialReconciliationResponse } from '@saas/contracts';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input } from '@saas/ui';
import { ArrowLeft } from 'lucide-react';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';
import { FinanceAccessGuard, FinanceNavTabs, formatCentsBRL } from '../../finance-shared';

function SettlementsWorkspaceContent() {
  const { tenantId, storeId } = useMerchantAdmin();
  const [startDate, setStartDate] = React.useState(() => new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10));
  const [endDate, setEndDate] = React.useState(() => new Date().toISOString().slice(0, 10));
  const [dateScope, setDateScope] = React.useState<'either' | 'withdraw_date' | 'settlement_window'>('either');
  const [data, setData] = React.useState<Nine9FoodFinancialReconciliationResponse | null>(null);
  const [loading, setLoading] = React.useState(true);

  React.useEffect(() => {
    if (!tenantId || !storeId) return;
    let active = true;
    setLoading(true);
    apiClient<Nine9FoodFinancialReconciliationResponse>(
      `/finance/marketplaces/99food/reconciliation?startDate=${startDate}&endDate=${endDate}&settlementDateScope=${dateScope}&limit=10&settlementLimit=100`,
      { tenantId, storeId },
    )
      .then((res) => {
        if (active) setData(res);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [tenantId, storeId, startDate, endDate, dateScope]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Repasses Processados & Confirmação Bancária"
        description="Acompanhe lotes processados pelo provedor e confirmações bancárias declaradas pelo lojista."
        action={
          <div className="flex gap-2">
            <Link href="/finance/reconciliation/marketplaces/99food">
              <Button size="sm" variant="outline">Abrir 99Food</Button>
            </Link>
            <Link href="/finance/reconciliation">
              <Button size="sm" variant="outline"><ArrowLeft className="mr-1.5 h-4 w-4" /> Central</Button>
            </Link>
          </div>
        }
      />

      <FinanceNavTabs active="/finance/reconciliation" />

      <div className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-3">
        <label className="text-xs font-medium flex flex-col gap-1">
          Início
          <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="w-40" />
        </label>
        <label className="text-xs font-medium flex flex-col gap-1">
          Fim
          <Input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="w-40" />
        </label>
        <label className="text-xs font-medium flex flex-col gap-1">
          Critério de Data
          <select className="h-9 rounded-md border bg-background px-2 text-sm" value={dateScope} onChange={(e) => setDateScope(e.target.value as any)}>
            <option value="either">Janela apurada OU data do saque</option>
            <option value="settlement_window">Somente janela apurada</option>
            <option value="withdraw_date">Somente data do saque</option>
          </select>
        </label>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Card><CardHeader className="pb-2"><CardDescription>Processado pelo Provedor</CardDescription><CardTitle className="text-xl">{formatCentsBRL(data?.summary.processedByProviderCents ?? 0)}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Confirmado em Banco</CardDescription><CardTitle className="text-xl">{formatCentsBRL(data?.summary.confirmedBankCents ?? 0)}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Aguardando Confirmação</CardDescription><CardTitle className="text-xl">{formatCentsBRL(data?.summary.pendingConfirmationWithdrawCents ?? 0)}</CardTitle></CardHeader></Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Repasses 99Food</CardTitle></CardHeader>
        <CardContent>
          {loading ? (
            <p className="text-sm text-muted-foreground py-6 text-center">Carregando repasses...</p>
          ) : (data?.settlements ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">Nenhum repasse encontrado para os filtros aplicados.</p>
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-left text-xs">
                <thead className="bg-muted/40 text-muted-foreground">
                  <tr>
                    <th className="p-2.5">Week Payment ID</th>
                    <th className="p-2.5">Janela Apurada</th>
                    <th className="p-2.5">Data Saque</th>
                    <th className="p-2.5 text-right">Valor Repasse</th>
                    <th className="p-2.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {(data?.settlements ?? []).map((s) => (
                    <tr key={s.id}>
                      <td className="p-2.5 font-mono">{s.weekPaymentId}</td>
                      <td className="p-2.5">{s.settleStartDate} a {s.settleEndDate}</td>
                      <td className="p-2.5">{s.withdrawDate}</td>
                      <td className="p-2.5 text-right font-semibold">{formatCentsBRL(s.withdrawAmountCents)}</td>
                      <td className="p-2.5">
                        <Badge variant={s.bankConfirmed ? 'secondary' : s.hasCompositionDiscrepancy ? 'destructive' : 'outline'}>
                          {s.bankConfirmed ? 'Confirmado no banco' : s.hasCompositionDiscrepancy ? 'Divergência' : 'Processado (pendente)'}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default function ReconciliationSettlementsPage() {
  return (
    <FinanceAccessGuard>
      <SettlementsWorkspaceContent />
    </FinanceAccessGuard>
  );
}

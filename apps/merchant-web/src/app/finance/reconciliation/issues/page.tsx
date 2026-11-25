'use client';

import * as React from 'react';
import Link from 'next/link';
import type { FinanceRoutingIssueDto, Nine9FoodApiVsXlsxComparisonResponse } from '@saas/contracts';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle } from '@saas/ui';
import { ArrowLeft } from 'lucide-react';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';
import { FinanceAccessGuard, FinanceNavTabs, formatCentsBRL } from '../../finance-shared';

function IssuesWorkspaceContent() {
  const { tenantId, storeId } = useMerchantAdmin();
  const [routingIssues, setRoutingIssues] = React.useState<FinanceRoutingIssueDto[]>([]);
  const [comparison, setComparison] = React.useState<Nine9FoodApiVsXlsxComparisonResponse | null>(null);
  const [loading, setLoading] = React.useState(true);

  React.useEffect(() => {
    if (!tenantId || !storeId) return;
    let active = true;
    setLoading(true);
    const end = new Date().toISOString().slice(0, 10);
    const start = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);

    Promise.all([
      apiClient<FinanceRoutingIssueDto[]>('/finance/routing/issues?status=open', { tenantId, storeId }).catch(() => []),
      apiClient<Nine9FoodApiVsXlsxComparisonResponse>(
        `/finance/marketplaces/99food/comparison?startDate=${start}&endDate=${end}&limit=100`,
        { tenantId, storeId },
      ).catch(() => null),
    ])
      .then(([ri, cmp]) => {
        if (!active) return;
        setRoutingIssues(ri);
        setComparison(cmp);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [tenantId, storeId]);

  const anomalousItems = (comparison?.items ?? []).filter(
    (i) => i.comparisonStatus !== 'matched' || !i.orderId,
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Pendências & Divergências Financeiras"
        description="Central de exceções: lançamentos não vinculados a pedidos internos, diferenças API × XLSX e falhas de roteamento."
        action={
          <Link href="/finance/reconciliation">
            <Button size="sm" variant="outline"><ArrowLeft className="mr-1.5 h-4 w-4" /> Central</Button>
          </Link>
        }
      />

      <FinanceNavTabs active="/finance/reconciliation" />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Pendências de Roteamento ({routingIssues.length})</CardTitle>
            <CardDescription>Recebimentos sem regra ativa de conta de destino.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {loading ? (
              <p className="text-muted-foreground">Carregando...</p>
            ) : routingIssues.length === 0 ? (
              <p className="text-muted-foreground">Nenhuma pendência de roteamento.</p>
            ) : (
              routingIssues.map((r) => (
                <div key={r.id} className="flex items-center justify-between rounded border p-2.5">
                  <div>
                    <div className="font-medium">{r.reasonMessage}</div>
                    <div className="text-muted-foreground">{r.originDomain} · {formatCentsBRL(r.amountCents)}</div>
                  </div>
                  <Link href="/finance/accounts"><Button size="sm" variant="outline">Configurar</Button></Link>
                </div>
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Divergências & Vínculos 99Food ({anomalousItems.length})</CardTitle>
            <CardDescription>Lançamentos sem pedido interno, eventos não-pedido (tipo 5) ou divergências API × XLSX.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {loading ? (
              <p className="text-muted-foreground">Carregando...</p>
            ) : anomalousItems.length === 0 ? (
              <p className="text-muted-foreground">Nenhuma divergência detectada nos últimos 30 dias.</p>
            ) : (
              anomalousItems.slice(0, 30).map((it) => (
                <div key={it.externalOrderId} className="flex items-center justify-between rounded border p-2.5">
                  <div>
                    <div className="font-mono font-medium">{it.externalOrderId}</div>
                    <div className="text-muted-foreground">
                      Status: {it.comparisonStatus} · Vínculo: {it.linkDiagnosis ?? (it.orderId ? 'linked' : 'missing_internal_order')}
                    </div>
                  </div>
                  <Badge variant={it.comparisonStatus === 'monetary_divergence' ? 'destructive' : 'outline'}>
                    Delta {formatCentsBRL(it.netDeltaCents)}
                  </Badge>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export default function ReconciliationIssuesPage() {
  return (
    <FinanceAccessGuard>
      <IssuesWorkspaceContent />
    </FinanceAccessGuard>
  );
}

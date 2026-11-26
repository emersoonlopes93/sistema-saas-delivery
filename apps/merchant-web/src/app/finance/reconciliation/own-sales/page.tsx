'use client';

import * as React from 'react';
import Link from 'next/link';
import type { FinancePeriodPreset, ReconciliationItem, ReconciliationResponse } from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
  ModalForm,
} from '@saas/ui';
import { ArrowLeft } from 'lucide-react';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';
import {
  FinanceAccessGuard,
  FinanceNavTabs,
  FinancePeriodBar,
  formatCentsBRL,
  parseReaisToCents,
  PAYMENT_METHOD_LABELS,
} from '../../finance-shared';

const REC_STATUS_LABELS: Record<string, string> = {
  pending: 'Não conferido',
  reconciled: 'Conciliado',
  divergent: 'Divergente',
};

function OwnSalesReconciliationContent() {
  const { tenantId, storeId, can } = useMerchantAdmin();
  const canManage = can(Permissions.FINANCE_MANAGE);

  const [period, setPeriod] = React.useState<FinancePeriodPreset>('30d');
  const [startDate, setStartDate] = React.useState('');
  const [endDate, setEndDate] = React.useState('');
  const [method, setMethod] = React.useState('all');
  const [reconciliationStatus, setReconciliationStatus] = React.useState('all');
  const [offset, setOffset] = React.useState(0);

  const [data, setData] = React.useState<ReconciliationResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');

  const [selected, setSelected] = React.useState<ReconciliationItem | null>(null);
  const [informedReais, setInformedReais] = React.useState('');
  const [notes, setNotes] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);

  const load = React.useCallback(async () => {
    if (!tenantId || !storeId) return;
    if (period === 'custom' && (!startDate || !endDate || startDate > endDate)) return;
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({
        period,
        method,
        reconciliationStatus,
        limit: '50',
        offset: String(offset),
      });
      if (period === 'custom') {
        qs.set('startDate', startDate);
        qs.set('endDate', endDate);
      }
      const res = await apiClient<ReconciliationResponse>(`/finance/reconciliation?${qs.toString()}`, {
        tenantId,
        storeId,
      });
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar conciliação de vendas próprias.');
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId, period, startDate, endDate, method, reconciliationStatus, offset]);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function handleReconcile(e: React.FormEvent) {
    e.preventDefault();
    if (!selected) return;
    const cents = parseReaisToCents(informedReais);
    if (cents === null) {
      setError('Valor conferido inválido.');
      return;
    }
    setSubmitting(true);
    try {
      await apiClient(`/finance/reconciliation/orders/${selected.orderId}`, {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          informedCents: cents,
          notes: notes.trim() || null,
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      setSelected(null);
      setNotice('Pedido conferido com sucesso.');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Erro ao registrar conferência.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Conciliação · Vendas Próprias"
        description="Conferência de caixa, Pix direto e cartão para pedidos de balcão e cardápio digital."
        action={
          <Link href="/finance/reconciliation">
            <Button size="sm" variant="outline">
              <ArrowLeft className="mr-1.5 h-4 w-4" /> Central de Conciliação
            </Button>
          </Link>
        }
      />

      <FinanceNavTabs active="/finance/reconciliation" />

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

      {error && <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-2 text-sm text-destructive">{error}</div>}
      {notice && <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-sm text-emerald-700 dark:text-emerald-300">{notice}</div>}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card><CardHeader className="pb-2"><CardDescription>Dinheiro Previsto</CardDescription><CardTitle className="text-xl">{formatCentsBRL(data?.summary.cashExpectedCents ?? 0)}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Pix Previsto</CardDescription><CardTitle className="text-xl">{formatCentsBRL(data?.summary.pixExpectedCents ?? 0)}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Cartão Previsto</CardDescription><CardTitle className="text-xl">{formatCentsBRL(data?.summary.cardExpectedCents ?? 0)}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Diferença Apurada</CardDescription><CardTitle className="text-xl">{formatCentsBRL(data?.summary.totalDifferenceCents ?? 0)}</CardTitle></CardHeader></Card>
      </div>

      <div className="flex flex-wrap gap-3">
        <select className="h-9 rounded-md border bg-background px-2 text-sm" value={method} onChange={(e) => { setOffset(0); setMethod(e.target.value); }}>
          <option value="all">Todos os métodos</option>
          <option value="cash">Dinheiro</option>
          <option value="pix">Pix</option>
          <option value="card">Cartão</option>
        </select>
        <select className="h-9 rounded-md border bg-background px-2 text-sm" value={reconciliationStatus} onChange={(e) => { setOffset(0); setReconciliationStatus(e.target.value); }}>
          <option value="all">Todos os status</option>
          <option value="pending">Não conferido</option>
          <option value="reconciled">Conciliado</option>
          <option value="divergent">Divergente</option>
        </select>
      </div>

      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-left text-xs">
          <thead className="bg-muted/40 text-muted-foreground">
            <tr>
              <th className="p-2.5">Pedido</th>
              <th className="p-2.5">Cliente</th>
              <th className="p-2.5">Método</th>
              <th className="p-2.5 text-right">Previsto</th>
              <th className="p-2.5 text-right">Conferido</th>
              <th className="p-2.5">Status</th>
              <th className="p-2.5 text-right">Ação</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {loading ? (
              <tr><td colSpan={7} className="p-6 text-center text-muted-foreground">Carregando...</td></tr>
            ) : (data?.items ?? []).length === 0 ? (
              <tr><td colSpan={7} className="p-6 text-center text-muted-foreground">Nenhum pedido encontrado no período.</td></tr>
            ) : (
              (data?.items ?? []).map((item) => (
                <tr key={item.orderId}>
                  <td className="p-2.5 font-medium">#{item.orderNumber}</td>
                  <td className="p-2.5">{item.customerName ?? 'Consumidor'}</td>
                  <td className="p-2.5">{PAYMENT_METHOD_LABELS[item.method] ?? item.method}</td>
                  <td className="p-2.5 text-right">{formatCentsBRL(item.expectedCents)}</td>
                  <td className="p-2.5 text-right">{item.informedCents === null ? '—' : formatCentsBRL(item.informedCents)}</td>
                  <td className="p-2.5">
                    <Badge variant={item.reconciliationStatus === 'divergent' ? 'destructive' : item.reconciliationStatus === 'reconciled' ? 'secondary' : 'outline'}>
                      {REC_STATUS_LABELS[item.reconciliationStatus] ?? item.reconciliationStatus}
                    </Badge>
                  </td>
                  <td className="p-2.5 text-right">
                    {canManage && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setSelected(item);
                          setInformedReais(((item.informedCents ?? item.expectedCents) / 100).toFixed(2).replace('.', ','));
                          setNotes(item.notes ?? '');
                        }}
                      >
                        Conferir
                      </Button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <ModalForm
        open={Boolean(selected)}
        onOpenChange={(open) => !open && setSelected(null)}
        title={selected ? `Conferência Pedido #${selected.orderNumber}` : 'Conferir'}
        onSubmit={handleReconcile}
        isLoading={submitting}
      >
        <div className="space-y-3">
          <div>
            <Label>Valor conferido (R$)</Label>
            <Input value={informedReais} onChange={(e) => setInformedReais(e.target.value)} required />
          </div>
          <div>
            <Label>Observação</Label>
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Opcional" />
          </div>
        </div>
      </ModalForm>
    </div>
  );
}

export default function OwnSalesReconciliationPage() {
  return (
    <FinanceAccessGuard>
      <OwnSalesReconciliationContent />
    </FinanceAccessGuard>
  );
}

'use client';

import type { MarketplaceStatementDetail as Detail } from '@saas/contracts';
import * as React from 'react';
import { Button, Card, CardContent, CardHeader, CardTitle } from '@saas/ui';
import { apiClient } from '@/lib/api-client';
import { formatCentsBRL } from '../finance-shared';

const labels: Record<string, string> = {
  demonstrated_payout: 'Ganho demonstrado', payment_processing_fee: 'Taxas de processamento',
  logistics_cost: 'Custos logísticos', refund: 'Reembolsos', adjustment: 'Ajustes',
  confirmed_payout: 'Recebimento comprovado', commission: 'Comissão',
};
const statusLabels: Record<string, string> = {
  statement_reconciled: 'Conciliado por demonstrativo', api_reconciled: 'Conciliado pela API',
  partially_reconciled: 'Conciliação parcial', reconciled: 'Conciliado', settled: 'Recebimento comprovado',
};
export function StatementDetail({ id, tenantId, storeId, onClose }: { id: string; tenantId: string; storeId: string; onClose: () => void }) {
  const [offset, setOffset] = React.useState(0);
  const [data, setData] = React.useState<Detail | null>(null);
  const [error, setError] = React.useState('');
  const [loading, setLoading] = React.useState(true);
  React.useEffect(() => {
    let active = true;
    setLoading(true); setError('');
    apiClient<Detail>(`/finance/marketplace-statements/${id}?limit=25&offset=${offset}`, { tenantId, storeId })
      .then(value => { if (active) setData(value); })
      .catch(err => { if (active) setError(err instanceof Error ? err.message : 'Não foi possível consultar o demonstrativo.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [id, tenantId, storeId, offset]);
  return <Card aria-label="Detalhamento do demonstrativo">
    <CardHeader className="flex flex-row items-center justify-between"><CardTitle>Detalhamento do demonstrativo</CardTitle><Button variant="outline" onClick={onClose}>Fechar detalhes</Button></CardHeader>
    <CardContent className="space-y-4">
      {error && <p role="alert">{error}</p>}
      {loading ? <p role="status">Carregando detalhes…</p> : data && <>
        <p className="font-medium">{data.statement.statement_ref} · {statusLabels[data.statement.status] ?? 'Em conferência'}</p>
        <div className="grid gap-2 sm:grid-cols-3">
          <p>Linhas do documento: {data.counts.documentRows ?? 'Não informado'}</p><p>{data.counts.distinctOrders} pedidos distintos</p><p>{data.counts.matchedOrders} pedidos associados</p><p>{data.counts.unmatchedOrders} pedidos não localizados</p>
          <p>{data.counts.effectiveEvents} eventos financeiros efetivos</p><p>{data.counts.historicalEntries} registros históricos fora dos totais</p><p>{data.counts.reviewEntries} componentes para conferência</p>
        </div>
        <dl className="grid gap-3 sm:grid-cols-3">{Object.entries(data.totals).map(([component, cents]) => <div key={component}><dt className="text-sm text-muted-foreground">{labels[component] ?? 'Outro componente financeiro'}</dt><dd className="font-semibold">{formatCentsBRL(cents)}</dd></div>)}</dl>
        <p className="text-sm text-muted-foreground">Valores demonstrados não comprovam recebimento bancário. {data.bankEvidenceRequired ? 'Este documento enviado pela loja exige comprovação independente.' : 'Consulte a evidência oficial de recebimento separadamente.'} Repasse processado não é inferido da planilha.</p>
        <dl className="grid gap-3 sm:grid-cols-3">
          <div><dt>Repasse demonstrado</dt><dd>{data.receipts.demonstratedCents === null ? 'Não informado' : formatCentsBRL(data.receipts.demonstratedCents)}</dd></div>
          <div><dt>Repasse processado</dt><dd>{data.receipts.processedCents === null ? 'Sem evidência oficial neste documento' : formatCentsBRL(data.receipts.processedCents)}</dd></div>
          <div><dt>Recebimento bancário confirmado</dt><dd>{data.receipts.confirmedCents === null ? 'Sem comprovação independente neste documento' : formatCentsBRL(data.receipts.confirmedCents)}</dd></div>
        </dl>
        <div className="overflow-x-auto"><table className="w-full text-sm"><caption className="text-left py-2">Pedidos, pendências e histórico de componentes</caption><thead><tr>{['Pedido','Componente','Valor','Origem','Conferência','Revisão'].map(label => <th key={label} className="p-2 text-left">{label}</th>)}</tr></thead><tbody>
          {data.entries.map(entry => <tr key={entry.id} className="border-t border-border"><td className="p-2"><div>{entry.order_number ? `#${entry.order_number}` : 'Pedido não localizado'}</div><div className="text-xs">{entry.external_order_id}</div></td><td className="p-2">{labels[entry.component_type] ?? 'Outro componente'}</td><td className="p-2">{formatCentsBRL(entry.amount_cents)}</td><td className="p-2">{entry.entry_trust_level === 'user_uploaded_validated_layout' ? 'Planilha enviada pela loja' : 'Fonte financeira oficial'}</td><td className="p-2">{entry.recovery_state === 'pending' && (entry.recovery_attempts ?? 0) > 0 ? 'Falha recuperável; nova tentativa automática' : entry.recovery_state === 'review_required' ? 'Requer conferência' : entry.decision === 'skipped_precedence' ? 'Valor preservado pela confiança da fonte' : entry.decision === 'rejected_unverified_source' ? 'Evidência rejeitada; conferir' : entry.review_status !== 'verified' ? 'Conferência necessária' : !entry.included_in_totals ? 'Histórico; não soma nos totais' : !entry.order_id ? 'Aguardando importação do pedido' : statusLabels[entry.financial_reconciliation_status ?? ''] ?? 'Associação em processamento'}</td><td className="p-2">{entry.entry_revision}</td></tr>)}
        </tbody></table></div>
        <div className="flex items-center gap-3"><Button variant="outline" disabled={offset === 0} onClick={() => setOffset(value => Math.max(0, value - 25))}>Página anterior</Button><span>{offset + 1}–{Math.min(offset + 25, data.total)} de {data.total}</span><Button variant="outline" disabled={offset + 25 >= data.total} onClick={() => setOffset(value => value + 25)}>Próxima página</Button></div>
      </>}
    </CardContent>
  </Card>;
}

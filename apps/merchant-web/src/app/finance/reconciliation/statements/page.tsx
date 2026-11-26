'use client';

import * as React from 'react';
import Link from 'next/link';
import { Permissions } from '@saas/permissions';
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input } from '@saas/ui';
import { ArrowLeft, Upload } from 'lucide-react';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';
import { FinanceAccessGuard, FinanceNavTabs, formatCentsBRL } from '../../finance-shared';
import { StatementDetail } from '../statement-detail';

function StatementsWorkspaceContent() {
  const { tenantId, storeId, can } = useMerchantAdmin();
  const canManage = can(Permissions.FINANCE_MANAGE);

  const [offset, setOffset] = React.useState(0);
  const [data, setData] = React.useState<{ statements: any[]; hasMore?: boolean } | null>(null);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [uploading, setUploading] = React.useState(false);

  const load = React.useCallback(async () => {
    if (!tenantId || !storeId) return;
    setLoading(true);
    setError('');
    try {
      const res = await apiClient<any>(`/finance/marketplace-statements?limit=25&offset=${offset}`, {
        tenantId,
        storeId,
      });
      setData(res);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar demonstrativos importados.');
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId, offset]);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !tenantId || !storeId || !canManage) return;
    setUploading(true);
    setError('');
    setNotice('');
    try {
      const form = new FormData();
      form.append('file', file);
      const preview = await apiClient<{ session: { id: string } }>(
        '/finance/marketplace-statements/99food/preview',
        {
          method: 'POST',
          tenantId,
          storeId,
          body: form,
        },
      );
      await apiClient(`/finance/marketplace-statements/sessions/${preview.session.id}/commit`, {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({}),
      });
      setNotice(`Planilha "${file.name}" validada e importada com sucesso.`);
      await load();
    } catch (err: any) {
      setError(err?.message || 'Erro ao importar demonstrativo XLSX.');
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Demonstrativos & Extratos Importados"
        description="Importação auditável de planilhas XLSX oficiais (99Food) e histórico de documentos."
        action={
          <div className="flex flex-wrap items-center gap-2">
            {canManage && (
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90">
                <Upload className="h-3.5 w-3.5" />
                {uploading ? 'Importando...' : 'Importar XLSX 99Food'}
                <Input type="file" accept=".xlsx" className="hidden" onChange={handleFileUpload} disabled={uploading} />
              </label>
            )}
            <Link href="/finance/reconciliation">
              <Button size="sm" variant="outline">
                <ArrowLeft className="mr-1.5 h-4 w-4" /> Central
              </Button>
            </Link>
          </div>
        }
      />

      <FinanceNavTabs active="/finance/reconciliation" />

      {error && <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-2 text-sm text-destructive">{error}</div>}
      {notice && <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-sm text-emerald-700 dark:text-emerald-300">{notice}</div>}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Demonstrativos Importados</CardTitle>
          <CardDescription>Clique em um demonstrativo para auditar pedidos, componentes e revisões.</CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="text-sm text-muted-foreground py-6 text-center">Carregando...</p>
          ) : (data?.statements ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">Nenhum demonstrativo importado até o momento.</p>
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-left text-xs">
                <thead className="bg-muted/40 text-muted-foreground">
                  <tr>
                    <th className="p-2.5">Referência</th>
                    <th className="p-2.5">Provedor</th>
                    <th className="p-2.5">Período</th>
                    <th className="p-2.5 text-right">Previsto Líquido</th>
                    <th className="p-2.5">Status</th>
                    <th className="p-2.5 text-right">Detalhes</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {(data?.statements ?? []).map((s) => (
                    <tr key={s.id}>
                      <td className="p-2.5 font-mono">{s.statement_ref} (v{s.document_revision})</td>
                      <td className="p-2.5 uppercase">{s.provider}</td>
                      <td className="p-2.5">{s.period_start ?? '—'} a {s.period_end ?? '—'}</td>
                      <td className="p-2.5 text-right">{s.expected_period_payout_cents !== null ? formatCentsBRL(s.expected_period_payout_cents) : '—'}</td>
                      <td className="p-2.5"><Badge variant="outline">{s.status}</Badge></td>
                      <td className="p-2.5 text-right">
                        <Button size="sm" variant="ghost" onClick={() => setSelectedId(s.id)}>Auditar</Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="mt-4 flex items-center justify-between text-xs text-muted-foreground">
            <span>Exibindo a partir do registro {offset + 1}</span>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => setOffset((p) => Math.max(0, p - 25))}>
                Anterior
              </Button>
              <Button size="sm" variant="outline" disabled={!data?.hasMore} onClick={() => setOffset((p) => p + 25)}>
                Próxima
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {selectedId && tenantId && storeId && (
        <StatementDetail
          id={selectedId}
          tenantId={tenantId}
          storeId={storeId}
          onClose={() => setSelectedId(null)}
        />
      )}
    </div>
  );
}

export default function ReconciliationStatementsPage() {
  return (
    <FinanceAccessGuard>
      <StatementsWorkspaceContent />
    </FinanceAccessGuard>
  );
}

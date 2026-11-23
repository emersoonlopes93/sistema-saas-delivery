'use client';

import * as React from 'react';
import { CheckCircle2, FileText, RefreshCw } from 'lucide-react';
import { PlatformPermissions } from '@saas/contracts';
import {
  Badge,
  Button,
  Card,
  CardContent,
  EmptyState,
  ErrorState,
  Input,
  Label,
  LoadingState,
  ModalForm,
} from '@saas/ui';
import { formatCurrencyCentsBRL } from '@saas/utils';
import { PageHeader } from '@/components/page-header';
import { usePlatformAdmin } from '@/components/platform-shell';
import { platformApiClient } from '@/lib/api-client';

export default function PlatformBillingPage() {
  const { can } = usePlatformAdmin();
  const canManage = can(PlatformPermissions.BILLING_MANAGE);

  const [invoices, setInvoices] = React.useState<any[]>([]);
  const [tenants, setTenants] = React.useState<any[]>([]);
  const [competenceFilter, setCompetenceFilter] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState('all');
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');

  // Generate / Recalculate modal
  const [genOpen, setGenOpen] = React.useState(false);
  const [genTenantId, setGenTenantId] = React.useState('');
  const [genCompetence, setGenCompetence] = React.useState(() => new Date().toISOString().slice(0, 7));
  const [genRecalculate, setGenRecalculate] = React.useState(false);
  const [genReason, setGenReason] = React.useState('');
  const [genBusy, setGenBusy] = React.useState(false);

  // Detail modal
  const [detail, setDetail] = React.useState<any>(null);

  // Manual paid confirmation modal
  const [manualPayInvoice, setManualPayInvoice] = React.useState<any>(null);
  const [manualEvidenceRef, setManualEvidenceRef] = React.useState('');
  const [manualPayReason, setManualPayReason] = React.useState('');
  const [manualPayBusy, setManualPayBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ status: statusFilter });
      if (competenceFilter.trim()) qs.set('competence', competenceFilter.trim());
      // Invoice visibility must not depend on an auxiliary tenant selector request.
      const [invoicesResult, tenantsResult] = await Promise.allSettled([
        platformApiClient<{ items: any[] }>(`/platform/billing/invoices?${qs.toString()}`),
        platformApiClient<{ items: any[] }>('/platform/tenants?limit=100'),
      ]);
      if (invoicesResult.status === 'rejected') throw invoicesResult.reason;
      setInvoices(invoicesResult.value.items ?? []);
      if (tenantsResult.status === 'fulfilled') {
        setTenants(tenantsResult.value.items ?? []);
      } else {
        setTenants([]);
        setGenTenantId('');
        setError('Faturas carregadas, mas não foi possível carregar os tenants para seleção. Tente atualizar a página.');
      }
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar faturas SaaS.');
    } finally {
      setLoading(false);
    }
  }, [competenceFilter, statusFilter]);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function handleGenerate(e: React.FormEvent) {
    e.preventDefault();
    if (!genTenantId) return;
    setGenBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await platformApiClient<any>('/platform/billing/generate', {
        method: 'POST',
        body: JSON.stringify({
          tenantId: genTenantId,
          competence: genCompetence,
          recalculate: genRecalculate,
          ...(genReason.trim() ? { reason: genReason.trim() } : {}),
        }),
      });
      setGenOpen(false);
      setGenReason('');
      setNotice(
        res.idempotentReplay
          ? `Replay idempotente: fatura ${res.invoiceNumber} já emitida para esta competência.`
          : `Fatura ${res.invoiceNumber} gerada (${formatCurrencyCentsBRL(res.totalCents)}).`,
      );
      await load();
    } catch (err: any) {
      setError(err?.message || 'Falha ao apurar/gerar fatura.');
    } finally {
      setGenBusy(false);
    }
  }

  async function openDetail(invoiceId: string) {
    try {
      const data = await platformApiClient<any>(`/platform/billing/invoices/${invoiceId}`);
      setDetail(data);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar memória de cálculo da fatura.');
    }
  }

  async function reviewInvoice(invoiceId: string, action: string, extra?: { reason?: string; manualEvidenceRef?: string }) {
    setError('');
    try {
      await platformApiClient(`/platform/billing/invoices/${invoiceId}/review`, {
        method: 'POST',
        body: JSON.stringify({
          action,
          reason: extra?.reason?.trim() || `Revisão administrativa (${action}) no Control Plane`,
          ...(extra?.manualEvidenceRef ? { manualEvidenceRef: extra.manualEvidenceRef.trim() } : {}),
        }),
      });
      setDetail(null);
      setNotice('Status da fatura atualizado.');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Erro ao atualizar fatura.');
    }
  }

  async function handleManualPaidSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!manualPayInvoice) return;
    setManualPayBusy(true);
    try {
      await reviewInvoice(manualPayInvoice.id, 'mark_paid', {
        reason: manualPayReason,
        manualEvidenceRef,
      });
      setManualPayInvoice(null);
      setManualEvidenceRef('');
      setManualPayReason('');
    } finally {
      setManualPayBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Billing SaaS (Control Plane)"
        title="Faturas e Apuração por Competência"
        description="Apuração idempotente de faturamento elegível por tenant, memória de cálculo versionada e histórico de cobranças internas (cobrança externa desativada por padrão)."
        action={
          canManage && (
            <Button onClick={() => setGenOpen(true)}>
              <RefreshCw className="mr-2 h-4 w-4" />
              Apurar / Gerar Fatura
            </Button>
          )
        }
      />

      {notice && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm">
          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          <span>{notice}</span>
        </div>
      )}
      {error && <ErrorState message={error} onRetry={() => void load()} />}

      <Card>
        <CardContent className="grid gap-3 p-4 sm:grid-cols-3">
          <Input
            placeholder="Competência (YYYY-MM)"
            value={competenceFilter}
            onChange={(e) => setCompetenceFilter(e.target.value)}
          />
          <select
            aria-label="Filtrar status da fatura"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-10 rounded-md border border-input bg-background px-3 text-sm"
          >
            <option value="all">Todos os status</option>
            <option value="issued">Emitida</option>
            <option value="pending_payment">Aguardando pagamento</option>
            <option value="paid">Paga</option>
            <option value="overdue">Em atraso</option>
            <option value="superseded">Substituída (Recálculo)</option>
            <option value="voided">Anulada</option>
          </select>
        </CardContent>
      </Card>

      {loading ? (
        <LoadingState message="Carregando faturas SaaS..." />
      ) : invoices.length === 0 ? (
        <EmptyState
          title="Nenhuma fatura SaaS encontrada"
          description="Use 'Apurar / Gerar Fatura' para consolidar a competência de um tenant."
          icon={FileText}
        />
      ) : (
        <div className="space-y-3">
          {invoices.map((inv) => (
            <Card key={inv.id}>
              <CardContent className="flex flex-col gap-3 p-5 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{inv.invoice_number}</span>
                    <Badge variant="outline">{inv.competence}</Badge>
                    <Badge variant="secondary">Rev {inv.revision}</Badge>
                    <Badge variant={inv.status === 'paid' ? 'success' : inv.status === 'overdue' ? 'destructive' : 'outline'}>
                      {inv.status}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Tenant: {inv.tenants?.name || inv.tenant_id} · Plano: {inv.plan_versions?.plan_code} v{inv.plan_versions?.version} · Vencimento: {inv.due_date}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-base font-bold">{formatCurrencyCentsBRL(inv.total_cents)}</span>
                  <Button size="sm" variant="outline" onClick={() => void openDetail(inv.id)}>
                    Memória de Cálculo
                  </Button>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {detail && (
        <Card className="border-primary/40">
          <CardContent className="space-y-4 p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold">
                Memória de Cálculo · {detail.invoice_number} (Rev {detail.revision})
              </h2>
              <Button size="sm" variant="ghost" onClick={() => setDetail(null)}>
                Fechar
              </Button>
            </div>
            {detail.saas_revenue_statements && (
              <div className="grid gap-3 rounded-lg border border-border p-4 text-xs sm:grid-cols-4">
                <div>
                  <p className="text-muted-foreground">Faturamento Elegível (Insumo)</p>
                  <p className="mt-1 font-semibold">
                    {formatCurrencyCentsBRL(detail.saas_revenue_statements.eligible_revenue_cents)}
                  </p>
                </div>
                <div>
                  <p className="text-muted-foreground">Excluído / Deduções</p>
                  <p className="mt-1 font-semibold">
                    {formatCurrencyCentsBRL(detail.saas_revenue_statements.excluded_revenue_cents)}
                  </p>
                </div>
                <div>
                  <p className="text-muted-foreground">Pedidos Considerados / Excluídos</p>
                  <p className="mt-1 font-semibold">
                    {detail.saas_revenue_statements.included_order_count} / {detail.saas_revenue_statements.excluded_order_count}
                  </p>
                </div>
                <div>
                  <p className="text-muted-foreground">Deduplicados</p>
                  <p className="mt-1 font-semibold">
                    {detail.saas_revenue_statements.deduplicated_order_count}
                  </p>
                </div>
              </div>
            )}
            <div className="divide-y divide-border rounded-lg border border-border p-3 text-sm">
              {(detail.saas_invoice_lines ?? []).map((line: any) => (
                <div key={line.id} className="flex items-center justify-between py-2">
                  <div>
                    <p className="font-medium">{line.description}</p>
                    <p className="text-xs text-muted-foreground">
                      {line.revenue_kind} · {line.line_category} · {line.quantity}x
                    </p>
                  </div>
                  <span className="font-semibold">{formatCurrencyCentsBRL(line.amount_cents)}</span>
                </div>
              ))}
            </div>
            {canManage && detail.status !== 'voided' && detail.status !== 'superseded' && (
              <div className="flex flex-wrap gap-2">
                {detail.status !== 'paid' && (
                  <Button
                    size="sm"
                    onClick={() => {
                      setManualPayInvoice(detail);
                      setManualEvidenceRef('');
                      setManualPayReason('');
                    }}
                  >
                    Marcar como Paga (Manual)
                  </Button>
                )}
                {detail.status === 'issued' && (
                  <Button size="sm" variant="outline" onClick={() => void reviewInvoice(detail.id, 'mark_overdue')}>
                    Marcar Em Atraso
                  </Button>
                )}
                <Button size="sm" variant="destructive" onClick={() => void reviewInvoice(detail.id, 'void')}>
                  Anular Fatura
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      <ModalForm
        open={genOpen}
        onOpenChange={setGenOpen}
        title="Apurar Faturamento Elegível e Gerar Fatura"
        description="Execução idempotente por (tenant, competência). Recálculos geram nova revisão sem sobrescrever histórico."
        submitLabel="Executar Apuração"
        isLoading={genBusy}
        onSubmit={handleGenerate}
      >
        <div className="space-y-3">
          <div>
            <Label htmlFor="gen-tenant" required>Tenant</Label>
            <select
              id="gen-tenant"
              required
              value={genTenantId}
              onChange={(e) => setGenTenantId(e.target.value)}
              className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="">Selecione um tenant...</option>
              {tenants.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.slug})
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="gen-comp" required>Competência (YYYY-MM)</Label>
            <Input
              id="gen-comp"
              required
              pattern="\d{4}-\d{2}"
              value={genCompetence}
              onChange={(e) => setGenCompetence(e.target.value)}
            />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={genRecalculate}
              onChange={(e) => setGenRecalculate(e.target.checked)}
            />
            <span>Recalcular gerando nova revisão (se já existir fatura aberta)</span>
          </label>
          <div>
            <Label htmlFor="gen-reason" required={genRecalculate}>Motivo / Observação</Label>
            <Input
              id="gen-reason"
              required={genRecalculate}
              value={genReason}
              onChange={(e) => setGenReason(e.target.value)}
              placeholder="Apuração mensal de competência..."
            />
          </div>
        </div>
      </ModalForm>

      <ModalForm
        open={Boolean(manualPayInvoice)}
        onOpenChange={(open) => {
          if (!open) setManualPayInvoice(null);
        }}
        title={`Registrar Baixa Manual · ${manualPayInvoice?.invoice_number ?? ''}`}
        description="Atenção: este registro caracteriza confirmação administrativa manual e NÃO comprova liquidação bancária automática."
        submitLabel="Confirmar Baixa Manual"
        isLoading={manualPayBusy}
        onSubmit={handleManualPaidSubmit}
      >
        <div className="space-y-3">
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200">
            Registro auditado como <strong>manual_platform_review</strong> com{' '}
            <code>bankSettlementVerified = false</code>. Não equivale a confirmação bancária/Pix automática.
          </div>
          <div>
            <Label htmlFor="manual-evidence-ref" required>
              Referência do Comprovante / Protocolo Manual
            </Label>
            <Input
              id="manual-evidence-ref"
              required
              minLength={3}
              value={manualEvidenceRef}
              onChange={(e) => setManualEvidenceRef(e.target.value)}
              placeholder="Ex.: COMPROVANTE-TED-20261122-01"
            />
          </div>
          <div>
            <Label htmlFor="manual-pay-reason" required>Justificativa Administrativa</Label>
            <Input
              id="manual-pay-reason"
              required
              minLength={5}
              value={manualPayReason}
              onChange={(e) => setManualPayReason(e.target.value)}
              placeholder="Conciliação manual conferida com documento externo..."
            />
          </div>
        </div>
      </ModalForm>
    </div>
  );
}

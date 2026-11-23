'use client';

import * as React from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, CheckCircle2, Eye, ShieldAlert, Store } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardContent,
  ErrorState,
  Input,
  Label,
  LoadingState,
  ModalForm,
} from '@saas/ui';
import { formatCurrencyCentsBRL } from '@saas/utils';
import { PlatformPermissions } from '@saas/contracts';
import { PageHeader } from '@/components/page-header';
import { usePlatformAdmin } from '@/components/platform-shell';
import { platformApiClient } from '@/lib/api-client';
import { OwnerInspectionWorkspace } from './owner-inspection-workspace';

export default function PlatformTenantDetailPage() {
  const params = useParams<{ tenantId: string }>();
  const tenantId = params?.tenantId;
  const { can, profile } = usePlatformAdmin();
  const isPlatformOwner = profile?.role === 'platform_owner';

  const [detail, setDetail] = React.useState<any>(null);
  const [plans, setPlans] = React.useState<any[]>([]);
  const [grants, setGrants] = React.useState<any[]>([]);
  const [inspection, setInspection] = React.useState<any>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');

  // Subscription action modal
  const [subModalOpen, setSubModalOpen] = React.useState(false);
  const [subAction, setSubAction] = React.useState('change_plan');
  const [selectedPlanId, setSelectedPlanId] = React.useState('');
  const [subReason, setSubReason] = React.useState('');
  const [subBusy, setSubBusy] = React.useState(false);

  // Support access request modal
  const [grantModalOpen, setGrantModalOpen] = React.useState(false);
  const [grantReason, setGrantReason] = React.useState('');
  const [grantDuration, setGrantDuration] = React.useState(60);
  const [grantBusy, setGrantBusy] = React.useState(false);

  // Direct audited read-only inspection for the platform owner (not a support grant).
  const [ownerInspectOpen, setOwnerInspectOpen] = React.useState(false);
  const [ownerInspectReason, setOwnerInspectReason] = React.useState('');
  const [ownerInspectionReason, setOwnerInspectionReason] = React.useState('');
  const [ownerInspectBusy, setOwnerInspectBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    if (!tenantId) return;
    setLoading(true);
    setError('');
    try {
      const [det, plansRes, grantsRes] = await Promise.all([
        platformApiClient<any>(`/platform/tenants/${tenantId}`),
        can(PlatformPermissions.PLANS_VIEW)
          ? platformApiClient<{ plans: any[] }>('/platform/plans')
          : Promise.resolve({ plans: [] }),
        can(PlatformPermissions.SUPPORT_TICKETS_VIEW)
          ? platformApiClient<any[]>(`/platform/support/access-grants?tenantId=${tenantId}`)
          : Promise.resolve([]),
      ]);
      setDetail(det);
      setPlans(plansRes.plans ?? []);
      setGrants(grantsRes ?? []);
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar detalhes do tenant.');
    } finally {
      setLoading(false);
    }
  }, [tenantId, can]);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function handleSubAction(e: React.FormEvent) {
    e.preventDefault();
    if (!tenantId) return;
    setSubBusy(true);
    setError('');
    setNotice('');
    try {
      await platformApiClient(`/platform/tenants/${tenantId}/subscription`, {
        method: 'POST',
        body: JSON.stringify({
          action: subAction,
          ...(subAction === 'change_plan' && selectedPlanId ? { planId: selectedPlanId } : {}),
          reason: subReason.trim(),
        }),
      });
      setSubModalOpen(false);
      setSubReason('');
      setNotice('Operação de assinatura aplicada e auditada com sucesso.');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Falha ao atualizar assinatura.');
    } finally {
      setSubBusy(false);
    }
  }

  async function handleRequestGrant(e: React.FormEvent) {
    e.preventDefault();
    if (!tenantId) return;
    setGrantBusy(true);
    setError('');
    try {
      await platformApiClient('/platform/support/access-grants', {
        method: 'POST',
        body: JSON.stringify({
          tenantId,
          reason: grantReason.trim(),
          durationMinutes: Number(grantDuration),
        }),
      });
      setGrantModalOpen(false);
      setGrantReason('');
      setNotice('Solicitação de acesso temporário registrada para aprovação do responsável.');
      await load();
    } catch (err: any) {
      setError(err?.message || 'Erro ao solicitar acesso temporário.');
    } finally {
      setGrantBusy(false);
    }
  }

  async function inspectAsOwner(e: React.FormEvent) {
    e.preventDefault();
    if (!tenantId || !isPlatformOwner) return;
    setOwnerInspectBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await platformApiClient<any>(
        `/platform/support/tenants/${tenantId}/owner-inspect`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: ownerInspectReason.trim() }),
        },
      );
      setInspection(response);
      setOwnerInspectionReason(ownerInspectReason.trim());
      setOwnerInspectOpen(false);
      setOwnerInspectReason('');
      setNotice('Inspeção somente-leitura registrada na auditoria.');
    } catch (err: any) {
      setError(err?.message || 'Não foi possível realizar a inspeção administrativa.');
    } finally {
      setOwnerInspectBusy(false);
    }
  }

  async function inspectWithGrant(grantId: string) {
    if (!tenantId) return;
    setError('');
    try {
      const res = await platformApiClient<any>(
        `/platform/support/tenants/${tenantId}/inspect?grantId=${grantId}`,
      );
      setInspection(res);
      setOwnerInspectionReason('');
    } catch (err: any) {
      setError(err?.message || 'Não foi possível inspecionar o tenant com esta concessão.');
    }
  }

  if (loading) return <LoadingState message="Carregando detalhes do tenant..." />;
  if (error && !detail) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!detail) return null;

  const { tenant, stores, metrics, subscription, invoices } = detail;

  return (
    <div className="space-y-6">
      <Link
        href="/tenants"
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        Voltar para tenants
      </Link>

      <PageHeader
        eyebrow={`Tenant · ${tenant.slug}`}
        title={tenant.name}
        description={`CNPJ: ${tenant.document || 'Não informado'} · Lojas: ${metrics.storesCount} · Usuários ativos: ${metrics.activeUsersCount} · Chamados abertos: ${metrics.openSupportTicketsCount}`}
        action={
          <div className="flex flex-wrap gap-2">
            {isPlatformOwner ? (
              <Button variant="outline" onClick={() => setOwnerInspectOpen(true)}>
                <Eye className="mr-2 h-4 w-4" />
                Inspecionar (Somente Leitura)
              </Button>
            ) : can(PlatformPermissions.SUPPORT_ACCESS_REQUEST) ? (
              <Button variant="outline" onClick={() => setGrantModalOpen(true)}>
                <Eye className="mr-2 h-4 w-4" />
                Solicitar Acesso Read-Only
              </Button>
            ) : null}
            {can(PlatformPermissions.SUBSCRIPTIONS_MANAGE) && (
              <Button onClick={() => setSubModalOpen(true)}>
                Gerenciar Assinatura
              </Button>
            )}
          </div>
        }
      />

      {notice && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm">
          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          <span>{notice}</span>
        </div>
      )}
      {error && <ErrorState message={error} />}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardContent className="space-y-4 p-6">
            <h2 className="text-base font-semibold">Lojas Vinculadas ({stores.length})</h2>
            <div className="divide-y divide-border">
              {stores.map((s: any) => (
                <div key={s.id} className="flex items-center justify-between py-2.5 text-sm">
                  <div className="flex items-center gap-2">
                    <Store className="h-4 w-4 text-muted-foreground" />
                    <div>
                      <p className="font-medium">{s.name}</p>
                      <p className="text-xs text-muted-foreground">slug: {s.slug}</p>
                    </div>
                  </div>
                  <Badge variant={s.status === 'active' ? 'success' : 'secondary'}>
                    {s.status}
                  </Badge>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="space-y-4 p-6">
            <h2 className="text-base font-semibold">Assinatura e Módulos</h2>
            {!subscription ? (
              <p className="text-sm text-muted-foreground">Sem assinatura vinculada.</p>
            ) : (
              <div className="space-y-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline">{subscription.plan?.name}</Badge>
                  <Badge variant={subscription.status === 'active' ? 'success' : 'destructive'}>
                    {subscription.status}
                  </Badge>
                  <Badge variant="secondary">Acesso: {subscription.accessLevel}</Badge>
                  {subscription.planVersion && (
                    <Badge variant="outline">v{subscription.planVersion.version}</Badge>
                  )}
                </div>
                <div>
                  <p className="mb-1.5 text-xs font-medium text-muted-foreground">
                    Módulos Habilitados
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {(subscription.planVersion?.moduleKeys ?? []).map((m: string) => (
                      <Badge key={m} variant="outline">
                        {m}
                      </Badge>
                    ))}
                  </div>
                </div>
                {subscription.activeAddOns?.length > 0 && (
                  <div>
                    <p className="mb-1.5 text-xs font-medium text-muted-foreground">Add-ons</p>
                    <div className="flex flex-wrap gap-1.5">
                      {subscription.activeAddOns.map((a: any) => (
                        <Badge key={a.id} variant="secondary">
                          {a.addonName}
                        </Badge>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {can(PlatformPermissions.BILLING_VIEW) && Array.isArray(invoices) && (
        <Card>
          <CardContent className="space-y-3 p-6">
            <h2 className="text-base font-semibold">Faturas SaaS do Tenant</h2>
            {invoices.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhuma fatura gerada.</p>
            ) : (
              <div className="divide-y divide-border">
                {invoices.map((inv: any) => (
                  <div key={inv.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                    <div>
                      <p className="font-medium">{inv.invoice_number}</p>
                      <p className="text-xs text-muted-foreground">
                        Competência {inv.competence} · Rev {inv.revision} · Vencimento {inv.due_date}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold">{formatCurrencyCentsBRL(inv.total_cents)}</span>
                      <Badge variant="outline">{inv.status}</Badge>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {grants.length > 0 && (
        <Card>
          <CardContent className="space-y-3 p-6">
            <h2 className="text-base font-semibold">Concessões de Acesso Temporário (Read-Only)</h2>
            <div className="divide-y divide-border">
              {grants.map((g: any) => (
                <div key={g.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                  <div>
                    <p className="font-medium">{g.reason}</p>
                    <p className="text-xs text-muted-foreground">
                      Status: {g.status} · Duração: {g.duration_minutes} min
                      {g.expires_at ? ` · Expira: ${new Date(g.expires_at).toLocaleString('pt-BR')}` : ''}
                    </p>
                  </div>
                  {g.status === 'approved' && (
                    <Button size="sm" variant="outline" onClick={() => void inspectWithGrant(g.id)}>
                      Inspecionar (Somente Leitura)
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {inspection && (
        <Card className="border-amber-500/40">
          <CardContent className="space-y-3 p-6">
            <div className="flex items-center gap-2 text-amber-600">
              <ShieldAlert className="h-4 w-4" />
              <h2 className="text-base font-semibold">
                {inspection.mode === 'owner_direct'
                  ? 'Inspeção Administrativa Auditada (Somente Leitura)'
                  : `Inspeção Temporária Somente-Leitura (Grant ${inspection.grant?.id?.slice(0, 8) ?? '—'})`}
              </h2>
            </div>
            <p className="text-xs text-muted-foreground">
              {inspection.mode === 'owner_direct'
                ? 'Acesso direto do proprietário com MFA AAL2 e auditoria obrigatória.'
                : `Expira em ${new Date(inspection.grant.expiresAt).toLocaleString('pt-BR')}`}
              {' · '}Lojas na inspeção: {(inspection.stores ?? []).length}
              {' · '}Pedidos recentes: {(inspection.recentOrders ?? []).length}
            </p>
            <div className="divide-y divide-border">
              {(inspection.stores ?? []).map((store: any) => (
                <div key={store.id} className="flex items-center justify-between py-2 text-xs">
                  <span>Loja: {store.name} ({store.slug})</span>
                  <Badge variant="outline">{store.status}</Badge>
                </div>
              ))}
            </div>
            <div className="divide-y divide-border">
              {inspection.recentOrders.map((o: any) => (
                <div key={o.id} className="flex items-center justify-between py-2 text-xs">
                  <span>Pedido #{o.order_number} ({o.source})</span>
                  <Badge variant="outline">{o.operational_status} · {o.payment_status}</Badge>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {inspection?.mode === 'owner_direct' && ownerInspectionReason && tenantId && (
        <OwnerInspectionWorkspace
          tenantId={tenantId}
          reason={ownerInspectionReason}
          stores={inspection.stores ?? []}
        />
      )}

      <ModalForm
        open={subModalOpen}
        onOpenChange={setSubModalOpen}
        title="Gerenciar Assinatura do Tenant"
        submitLabel="Aplicar Alteração"
        isLoading={subBusy}
        onSubmit={handleSubAction}
      >
        <div className="space-y-3">
          <div>
            <Label htmlFor="sub-action">Ação</Label>
            <select
              id="sub-action"
              value={subAction}
              onChange={(e) => setSubAction(e.target.value)}
              className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="change_plan">Alterar Plano</option>
              <option value="start_trial">Iniciar Trial</option>
              <option value="enter_grace">Colocar em Carência</option>
              <option value="mark_past_due">Marcar Inadimplente</option>
              <option value="suspend">Suspender Assinatura</option>
              <option value="reactivate">Reativar Assinatura</option>
              <option value="cancel">Cancelar Assinatura</option>
            </select>
          </div>

          {subAction === 'change_plan' && (
            <div>
              <Label htmlFor="sub-plan">Plano de Destino</Label>
              <select
                id="sub-plan"
                value={selectedPlanId}
                onChange={(e) => setSelectedPlanId(e.target.value)}
                required
                className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                <option value="">Selecione um plano...</option>
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.code})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <Label htmlFor="sub-reason" required>
              Motivo / Auditoria
            </Label>
            <Input
              id="sub-reason"
              required
              minLength={5}
              value={subReason}
              onChange={(e) => setSubReason(e.target.value)}
              placeholder="Descreva o motivo operacional ou comercial..."
            />
          </div>
        </div>
      </ModalForm>

      <ModalForm
        open={ownerInspectOpen}
        onOpenChange={setOwnerInspectOpen}
        title="Inspecionar Estabelecimento (Somente Leitura)"
        description="Exclusivo do proprietário da plataforma com MFA AAL2. Não abre o painel do lojista nem permite alterações. Cada inspeção fica registrada na auditoria."
        submitLabel="Registrar e Inspecionar"
        isLoading={ownerInspectBusy}
        onSubmit={inspectAsOwner}
      >
        <div>
          <Label htmlFor="owner-inspection-reason" required>Motivo da inspeção</Label>
          <Input
            id="owner-inspection-reason"
            value={ownerInspectReason}
            onChange={(e) => setOwnerInspectReason(e.target.value)}
            minLength={10}
            maxLength={500}
            required
            placeholder="Ex.: Investigar falha operacional reportada pelo tenant..."
          />
          <p className="mt-2 text-xs text-muted-foreground">
            A inspeção consulta apenas dados limitados de lojas e pedidos recentes, sem criar concessões temporárias nem alterar dados do tenant.
          </p>
        </div>
      </ModalForm>

      <ModalForm
        open={grantModalOpen}
        onOpenChange={setGrantModalOpen}
        title="Solicitar Acesso Temporário (Somente Leitura)"
        description="Exige aprovação de outro responsável (platform_owner) com MFA."
        submitLabel="Enviar Solicitação"
        isLoading={grantBusy}
        onSubmit={handleRequestGrant}
      >
        <div className="space-y-3">
          <div>
            <Label htmlFor="grant-duration">Duração (minutos, máx 240)</Label>
            <Input
              id="grant-duration"
              type="number"
              min={5}
              max={240}
              value={grantDuration}
              onChange={(e) => setGrantDuration(Number(e.target.value))}
              required
            />
          </div>
          <div>
            <Label htmlFor="grant-reason" required>
              Justificativa obrigatória
            </Label>
            <Input
              id="grant-reason"
              required
              minLength={10}
              value={grantReason}
              onChange={(e) => setGrantReason(e.target.value)}
              placeholder="Ex.: Investigar erro de checkout reportado no ticket #1002"
            />
          </div>
        </div>
      </ModalForm>
    </div>
  );
}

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
import { MODULE_CATALOG_LABELS, PlatformPermissions, ASSISTED_CATALOG_EDIT_ACTIONS, ASSISTED_CATALOG_ACTION_DETAILS, type AssistedCatalogEditAction } from '@saas/contracts';
import { PageHeader } from '@/components/page-header';
import { PlatformFood99FinancialSection } from '@/components/platform-food99-financial-section';
import { usePlatformAdmin } from '@/components/platform-shell';
import { platformApiClient } from '@/lib/api-client';
import { isEffectiveVersion, moduleChanges } from '@/lib/plan-management';
import { auditReasonError, friendlyAdminError } from '@/lib/admin-form-validation';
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
  const [selectedVersionId, setSelectedVersionId] = React.useState('');
  const [selectedAddOnCodes, setSelectedAddOnCodes] = React.useState<string[]>([]);
  const [subDays, setSubDays] = React.useState('');
  const [subReason, setSubReason] = React.useState('');
  const [subBusy, setSubBusy] = React.useState(false);
  const [subError, setSubError] = React.useState('');
  const [subReasonError, setSubReasonError] = React.useState('');
  const subReasonRef = React.useRef<HTMLTextAreaElement>(null);

  // Support access request modal
  const [grantModalOpen, setGrantModalOpen] = React.useState(false);
  const [grantReason, setGrantReason] = React.useState('');
  const [grantDuration, setGrantDuration] = React.useState(60);
  const [grantBusy, setGrantBusy] = React.useState(false);

  // Direct audited read-only inspection for the platform owner (not a support grant).
  const [ownerInspectOpen, setOwnerInspectOpen] = React.useState(false);
  const [ownerInspectReason, setOwnerInspectReason] = React.useState('');
  const [assistedStoreId, setAssistedStoreId] = React.useState('');
  const [ownerInspectionReason, setOwnerInspectionReason] = React.useState('');
  const [ownerInspectBusy, setOwnerInspectBusy] = React.useState(false);

  // Direct audited catalog edit session for platform owner (no tenant pre-approval wait).
  const [editConsentOpen, setEditConsentOpen] = React.useState(false);
  const [editConsentStoreId, setEditConsentStoreId] = React.useState('');
  const [editConsentReason, setEditConsentReason] = React.useState('');
  const [editConsentMinutes, setEditConsentMinutes] = React.useState(30);
  const [editConsentActions, setEditConsentActions] = React.useState<AssistedCatalogEditAction[]>([...ASSISTED_CATALOG_EDIT_ACTIONS]);
  const [editConsentBusy, setEditConsentBusy] = React.useState(false);
  const editConsentKey = React.useRef<string | null>(null);
  const [editConsentRequests, setEditConsentRequests] = React.useState<any[]>([]);
  const [editConsentAudit, setEditConsentAudit] = React.useState<Record<string, any[]>>({});
  const [openEditBusyId, setOpenEditBusyId] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    if (!tenantId) return;
    setLoading(true);
    setError('');
    try {
      const [det, plansRes, grantsRes, consentRes] = await Promise.all([
        platformApiClient<any>(`/platform/tenants/${tenantId}`),
        can(PlatformPermissions.PLANS_VIEW)
          ? platformApiClient<{ plans: any[] }>('/platform/plans')
          : Promise.resolve({ plans: [] }),
        can(PlatformPermissions.SUPPORT_TICKETS_VIEW)
          ? platformApiClient<any[]>(`/platform/support/access-grants?tenantId=${tenantId}`)
          : Promise.resolve([]),
        isPlatformOwner
          ? platformApiClient<{ items: any[] }>('/platform/assistance/catalog-consent/requests').catch(() => ({ items: [] }))
          : Promise.resolve({ items: [] }),
      ]);
      setDetail(det);
      setPlans(plansRes.plans ?? []);
      setGrants(grantsRes ?? []);
      setEditConsentRequests((consentRes.items ?? []).filter((r: any) => r.tenant_id === tenantId));
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar detalhes do tenant.');
    } finally {
      setLoading(false);
    }
  }, [tenantId, can]);

  React.useEffect(() => {
    void load();
  }, [load]);

  function openSubscription(action = 'change_plan') {
    setSubAction(action);
    setSelectedVersionId('');
    setSelectedAddOnCodes(detail?.subscription?.scheduledAddOnCodes ?? detail?.subscription?.activeAddOns?.map((item: any) => item.addonCode) ?? []);
    setSubDays('');
    setSubReason('');
    setSubError('');
    setSubReasonError('');
    setSubModalOpen(true);
  }

  async function handleSubAction(e: React.FormEvent) {
    e.preventDefault();
    if (!tenantId || subBusy || !can(PlatformPermissions.SUBSCRIPTIONS_MANAGE)) return;
    setSubError('');
    const invalidReason = auditReasonError(subReason, 5, 500);
    setSubReasonError(invalidReason);
    if (invalidReason) {
      subReasonRef.current?.focus();
      return;
    }
    setSubBusy(true);
    setError('');
    setNotice('');
    try {
      const isPlanChange = subAction === 'change_plan' || subAction === 'change_plan_now';
      if (isPlanChange && !plans.some((plan) => plan.is_active && plan.versions?.some((version: any) => version.id === selectedVersionId && version.billing_cycle === 'monthly' && isEffectiveVersion(version)))) {
        throw new Error('Selecione uma versão mensal publicada e em vigor.');
      }
      if (isPlanChange && !window.confirm(subAction === 'change_plan_now'
        ? 'Confirmar a troca imediata deste cliente? Os recursos e condições comerciais serão alterados agora.'
        : 'Confirmar o agendamento da troca de plano deste cliente?')) return;
      await platformApiClient(`/platform/tenants/${tenantId}/subscription`, {
        method: 'POST',
        body: JSON.stringify({
          action: isPlanChange ? 'change_plan' : subAction,
          ...(isPlanChange
            ? {
                planVersionId: selectedVersionId,
                effectiveMode: subAction === 'change_plan_now' ? 'immediate' : 'period_end',
              }
            : {}),
          ...(subAction === 'set_addons' ? { activeAddOnCodes: selectedAddOnCodes } : {}),
          ...(subAction === 'start_trial' && subDays ? { trialDays: Number(subDays) } : {}),
          ...(['enter_grace', 'mark_past_due'].includes(subAction) && subDays ? { graceDays: Number(subDays) } : {}),
          reason: subReason.trim(),
        }),
      });
      setSubModalOpen(false);
      setSubReason('');
      setSubDays('');
      setNotice(
        subAction === 'change_plan_now'
          ? 'Plano alterado imediatamente.'
          : ['change_plan', 'set_addons'].includes(subAction)
            ? 'Alteração agendada para a próxima competência.'
            : 'Operação de assinatura registrada.',
      );
      await load();
    } catch (err: any) {
      setSubError(friendlyAdminError(err, 'Não foi possível atualizar a assinatura.'));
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

  async function startDirectCatalogEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!tenantId || !isPlatformOwner || !detail) return;
    setEditConsentBusy(true); setError(''); setNotice('');
    try {
      if (profile?.aal !== 'aal2' || !profile.isMfaVerified) {
        throw new Error('Editar catálogo exige MFA AAL2.');
      }
      const store = (detail.stores ?? []).find((s: any) => s.id === editConsentStoreId && s.status === 'active');
      if (!store) throw new Error('Selecione uma loja ativa.');
      if (!editConsentActions.length) throw new Error('Selecione ao menos uma operação do catálogo.');
      const target = process.env.NEXT_PUBLIC_MERCHANT_WEB_URL;
      if (!target) throw new Error('Destino do painel do cliente não configurado.');
      const merchantUrl = new URL(target);
      if (merchantUrl.username || merchantUrl.password || merchantUrl.search || merchantUrl.hash ||
          merchantUrl.pathname !== '/' ||
          (merchantUrl.protocol !== 'https:' &&
            !(process.env.NODE_ENV === 'development' && merchantUrl.hostname === 'localhost'))) {
        throw new Error('Endereço do painel do cliente inválido.');
      }
      if (!editConsentKey.current) editConsentKey.current = crypto.randomUUID();
      const session = await platformApiClient<{ requestId: string; sessionId: string; handoffCode: string }>(
        '/platform/assistance/catalog-consent/direct-sessions', {
          method: 'POST',
          headers: { 'x-idempotency-key': editConsentKey.current },
          body: JSON.stringify({
            tenantId, storeId: store.id, impactScope: 'tenant_shared_catalog',
            reason: editConsentReason.trim(), actions: editConsentActions,
            durationMinutes: Number(editConsentMinutes),
          }),
        },
      );
      if (!session.handoffCode || !/^[A-Za-z0-9_-]{43}$/.test(session.handoffCode)) {
        throw new Error('Handoff de edição não confirmado pela API.');
      }
      editConsentKey.current = null;
      const form = document.createElement('form');
      form.action = new URL('/api/assistance/edit-handoff', merchantUrl.origin).href;
      form.method = 'POST';
      form.enctype = 'application/x-www-form-urlencoded';
      const code = document.createElement('input');
      code.type = 'hidden';
      code.name = 'handoffCode';
      code.value = session.handoffCode;
      form.appendChild(code);
      document.body.appendChild(form);
      form.submit();
    } catch (err: any) {
      setError(err?.message || 'Não foi possível abrir o painel em modo de edição.');
      setEditConsentBusy(false);
    }
  }

  async function openEditSession(requestId: string) {
    if (!isPlatformOwner) return;
    setOpenEditBusyId(requestId);
    setError('');
    setNotice('');
    try {
      if (!profile?.isMfaVerified || profile.aal !== 'aal2') {
        throw new Error('Verifique o MFA AAL2 antes de abrir a edição assistida.');
      }
      const target = process.env.NEXT_PUBLIC_MERCHANT_WEB_URL;
      if (!target) throw new Error('Destino do painel do cliente não configurado.');
      const merchantUrl = new URL(target);
      if (merchantUrl.username || merchantUrl.password || merchantUrl.search || merchantUrl.hash ||
          merchantUrl.pathname !== '/' ||
          (merchantUrl.protocol !== 'https:' &&
            !(process.env.NODE_ENV === 'development' && merchantUrl.hostname === 'localhost'))) {
        throw new Error('Endereço do painel do cliente inválido.');
      }
      const session = await platformApiClient<{ handoffCode: string; sessionId: string }>(
        `/platform/assistance/catalog-consent/requests/${requestId}/open`,
        { method: 'POST' },
      );
      if (!session.handoffCode || !/^[A-Za-z0-9_-]{43}$/.test(session.handoffCode)) {
        throw new Error('Handoff de edição não confirmado pela API.');
      }
      const form = document.createElement('form');
      form.action = new URL('/api/assistance/edit-handoff', merchantUrl.origin).href;
      form.method = 'POST';
      form.enctype = 'application/x-www-form-urlencoded';
      const code = document.createElement('input');
      code.type = 'hidden';
      code.name = 'handoffCode';
      code.value = session.handoffCode;
      form.appendChild(code);
      document.body.appendChild(form);
      form.submit();
    } catch (err: any) {
      setError(err?.message || 'Não foi possível abrir o painel em modo de edição.');
      setOpenEditBusyId(null);
    }
  }

  async function loadEditAudit(requestId: string) {
    try {
      const res = await platformApiClient<{ items: any[] }>(`/platform/assistance/catalog-consent/requests/${requestId}/audit`);
      setEditConsentAudit((prev) => ({ ...prev, [requestId]: res.items ?? [] }));
    } catch (err: any) {
      setError(err?.message || 'Não foi possível carregar auditoria de edição.');
    }
  }

  async function startAssistance(e: React.FormEvent) {
    e.preventDefault();
    if (!tenantId || !isPlatformOwner || !detail) return;
    setOwnerInspectBusy(true);
    setError('');
    setNotice('');
    try {
      if (!profile?.isMfaVerified || profile.aal !== 'aal2') {
        throw new Error('Verifique o MFA AAL2 antes de acessar o estabelecimento.');
      }
      const selectedStore = (detail.stores ?? []).find((s: any) => s.id === assistedStoreId && s.status === 'active');
      if (!selectedStore) throw new Error('Selecione uma loja ativa para o acesso assistido.');

      const target = process.env.NEXT_PUBLIC_MERCHANT_WEB_URL;
      if (!target) throw new Error('Destino do painel do cliente não configurado.');
      const merchantUrl = new URL(target);
      if (merchantUrl.username || merchantUrl.password || merchantUrl.search || merchantUrl.hash ||
          merchantUrl.pathname !== '/' ||
          (merchantUrl.protocol !== 'https:' &&
            !(process.env.NODE_ENV === 'development' && merchantUrl.hostname === 'localhost'))) {
        throw new Error('Endereço do painel do cliente inválido.');
      }

      const session = await platformApiClient<{ handoffCode: string; sessionId: string }>(
        '/platform/assistance/sessions', {
          method: 'POST',
          body: JSON.stringify({ tenantId, storeId: selectedStore.id, reason: ownerInspectReason.trim() }),
        },
      );
      if (!session.handoffCode || !/^[A-Za-z0-9_-]{43}$/.test(session.handoffCode)) {
        throw new Error('Handoff não confirmado pela API.');
      }
      // Cross-domain navigation POST: no token, JWT or code in URL, history or localStorage.
      const form = document.createElement('form');
      form.action = new URL('/api/assistance/handoff', merchantUrl.origin).href;
      form.method = 'POST';
      form.enctype = 'application/x-www-form-urlencoded';
      const code = document.createElement('input');
      code.type = 'hidden';
      code.name = 'handoffCode';
      code.value = session.handoffCode;
      form.appendChild(code);
      document.body.appendChild(form);
      form.submit();
    } catch (err: any) {
      setError(err?.message || 'Não foi possível abrir o painel do cliente.');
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
  const planOptions = plans.filter((plan) => plan.is_active).flatMap((plan) =>
    (plan.versions ?? []).filter((version: any) => version.billing_cycle === 'monthly' && isEffectiveVersion(version))
      .map((version: any) => ({ plan, version })));
  const target = planOptions.find(({ version }) => version.id === selectedVersionId);
  const targetChanges = target ? moduleChanges(subscription?.planVersion?.moduleKeys ?? [], target.version.module_keys ?? []) : undefined;
  const contractedVersion = plans.flatMap((plan) => plan.versions ?? []).find((version) => version.id === subscription?.planVersion?.id);
  const currentPrice = contractedVersion ? priceReference(contractedVersion) : subscription?.planVersion && priceReference(subscription.planVersion);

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
              <>
                <Button variant="outline" onClick={() => setOwnerInspectOpen(true)}>
                  <Eye className="mr-2 h-4 w-4" />
                  Acessar painel do cliente
                </Button>
                <Button variant="outline" onClick={() => setEditConsentOpen(true)}>
                  Editar cardápio do cliente
                </Button>
              </>
            ) : can(PlatformPermissions.SUPPORT_ACCESS_REQUEST) ? (
              <Button variant="outline" onClick={() => setGrantModalOpen(true)}>
                <Eye className="mr-2 h-4 w-4" />
                Solicitar Acesso Read-Only
              </Button>
            ) : null}
            {can(PlatformPermissions.SUBSCRIPTIONS_MANAGE) && (
              <Button onClick={() => openSubscription()}>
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
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold">Assinatura e módulos</h2>
              {subscription && can(PlatformPermissions.SUBSCRIPTIONS_MANAGE) && <Button size="sm" variant="outline" onClick={() => openSubscription()}>Alterar plano</Button>}
            </div>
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
                {currentPrice && <p className="text-sm"><span className="text-muted-foreground">Referência do plano: </span><span className="font-semibold">{currentPrice}</span></p>}
                <div>
                  <p className="mb-1.5 text-xs font-medium text-muted-foreground">
                    Módulos incluídos no plano contratado
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {(subscription.planVersion?.moduleKeys ?? []).map((m: string) => (
                      <Badge key={m} variant="outline">
                        {moduleLabel(m)}
                      </Badge>
                    ))}
                  </div>
                </div>
                {!subscription.planVersion?.moduleKeys?.includes('employees') && !subscription.activeAddOns?.some((addon: any) => addon.moduleKey === 'employees') && <p className="text-xs text-muted-foreground">Funcionários não está incluído na assinatura atual.</p>}
                {subscription.scheduledChangeEffectiveAt && <p className="text-xs text-muted-foreground">Troca de plano agendada: {new Date(subscription.scheduledChangeEffectiveAt).toLocaleString('pt-BR')}.</p>}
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

      {can(PlatformPermissions.SUBSCRIPTIONS_VIEW) && Array.isArray(detail.subscriptionEvents) && <Card>
        <CardContent className="space-y-3 p-4 sm:p-6">
          <details>
            <summary className="cursor-pointer font-semibold">Histórico de alterações da assinatura ({detail.subscriptionEvents.length})</summary>
            {detail.subscriptionEvents.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">Nenhuma alteração registrada.</p> : <div className="mt-3 divide-y divide-border">
              {detail.subscriptionEvents.map((event: any) => <div key={event.id} className="space-y-1 py-3 text-sm">
                <div className="flex flex-wrap justify-between gap-2"><span className="font-medium">{subscriptionEventLabel(event.event_type)}</span><span className="text-xs text-muted-foreground">{new Date(event.created_at).toLocaleString('pt-BR')}</span></div>
                {event.reason && <p className="break-words text-muted-foreground">{event.reason}</p>}
              </div>)}
            </div>}
          </details>
        </CardContent>
      </Card>}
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

      {isPlatformOwner && editConsentRequests.length > 0 && (
        <Card>
          <CardContent className="space-y-3 p-6">
            <h2 className="text-base font-semibold">Histórico de Edição Assistida de Catálogo</h2>
            <div className="divide-y divide-border">
              {editConsentRequests.map((reqItem: any) => {
                const isExpired = reqItem.expires_at ? Date.parse(reqItem.expires_at) <= Date.now() : false;
                const canOpen = reqItem.status === 'approved' && !isExpired && !reqItem.revoked_at;
                return (
                  <div key={reqItem.id} className="space-y-2 py-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="font-medium">{reqItem.reason}</p>
                        <p className="text-xs text-muted-foreground">
                          Modo: {reqItem.authorization_mode === 'platform_owner_direct' ? 'Direto (Super Admin)' : 'Consentido'}
                          {' · '}Status: {isExpired && reqItem.status === 'approved' ? 'expired' : reqItem.status}
                          {' · '}Ações: {(reqItem.approved_actions ?? reqItem.requested_actions ?? []).join(', ')}
                          {reqItem.expires_at ? ` · Expira: ${new Date(reqItem.expires_at).toLocaleString('pt-BR')}` : ''}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {canOpen && (
                          <Button size="sm" disabled={openEditBusyId === reqItem.id} onClick={() => void openEditSession(reqItem.id)}>
                            {openEditBusyId === reqItem.id ? 'Abrindo...' : 'Abrir painel em modo de edição'}
                          </Button>
                        )}
                        <Button size="sm" variant="outline" onClick={() => void loadEditAudit(reqItem.id)}>
                          Ver auditoria
                        </Button>
                      </div>
                    </div>
                    {(() => {
                      const auditRows = editConsentAudit[reqItem.id];
                      if (!auditRows) return null;
                      return (
                        <div className="rounded-md border border-border bg-muted/40 p-2.5 text-xs space-y-1">
                          {auditRows.length === 0 ? (
                            <p className="text-muted-foreground">Nenhuma alteração registrada.</p>
                          ) : auditRows.map((a: any) => (
                            <div key={a.id} className="flex flex-wrap justify-between gap-2">
                              <span className="font-medium">{a.action_code} · {a.resource_type} #{String(a.resource_id).slice(0, 8)}</span>
                              <span className="text-muted-foreground">{new Date(a.created_at).toLocaleString('pt-BR')}</span>
                            </div>
                          ))}
                        </div>
                      );
                    })()}
                  </div>
                );
              })}
            </div>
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
        title="Gerenciar assinatura"
        description="Selecione uma operação para este cliente. A alteração exige justificativa e fica registrada na auditoria."
        maxWidth="2xl"
        submitLabel="Aplicar alteração"
        isLoading={subBusy}
        onSubmit={handleSubAction}
      >
        <div className="space-y-3">
          {subError && <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">{subError}</p>}
          <div>
            <Label htmlFor="sub-action">Ação</Label>
            <select
              id="sub-action"
              value={subAction}
              onChange={(e) => {
                setSubAction(e.target.value);
                setSubError('');
                setSelectedVersionId('');
                setSubDays('');
                setSelectedAddOnCodes(subscription?.scheduledAddOnCodes ?? subscription?.activeAddOns?.map((item: { addonCode: string }) => item.addonCode) ?? []);
              }}
              className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
            >
              <option value="change_plan">Agendar troca de plano</option>
              <option value="change_plan_now">Trocar plano imediatamente</option>
              <option value="set_addons">Agendar adicionais</option>
              <option value="apply_scheduled_change">Efetivar alterações com vigência iniciada</option>
              <option value="start_trial">Iniciar período de teste</option>
              <option value="enter_grace">Colocar em Carência</option>
              <option value="mark_past_due">Marcar Inadimplente</option>
              <option value="suspend">Suspender Assinatura</option>
              <option value="reactivate">Reativar Assinatura</option>
              <option value="cancel">Cancelar Assinatura</option>
            </select>
          </div>

          {(subAction === 'change_plan' || subAction === 'change_plan_now') && (
            <div>
              <Label htmlFor="sub-plan">Plano e versão de destino</Label>
              <select
                id="sub-plan"
                value={selectedVersionId}
                onChange={(e) => setSelectedVersionId(e.target.value)}
                required
                className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm"
              >
                <option value="">Selecione um plano...</option>
                {planOptions.map(({ plan, version }) => <option key={version.id} value={version.id}>{plan.name} · v{version.version}{version.id === subscription?.planVersion?.id ? ' (atual)' : ''}</option>)}
              </select>
              {target && targetChanges && <section aria-label="Impacto da troca de plano" className="mt-3 space-y-2 rounded-lg border bg-muted/20 p-3 text-sm">
                <h3 className="font-semibold">Conferir alteração</h3>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div><p className="text-xs text-muted-foreground">Plano atual</p><p className="font-medium">{subscription?.plan?.name ?? 'Sem plano'} {subscription?.planVersion ? '· v' + subscription.planVersion.version : ''}</p>{currentPrice && <p>{currentPrice}</p>}</div>
                  <div><p className="text-xs text-muted-foreground">Plano de destino</p><p className="font-medium">{target.plan.name} · v{target.version.version}</p><p>{priceReference(target.version)}</p></div>
                </div>
                <p>Módulos incluídos: {targetChanges.added.length ? targetChanges.added.map(moduleLabel).join(', ') : 'Nenhum novo módulo'}</p>
                <p>Módulos removidos: {targetChanges.removed.length ? targetChanges.removed.map(moduleLabel).join(', ') : 'Nenhum'}</p>
                <p className="text-xs text-muted-foreground">Comparação dos módulos dos planos, sem adicionais. O valor exibido é a referência comercial, não uma fatura. A API valida a compatibilidade dos adicionais ativos e a vigência da troca.</p>
              </section>}
              {subAction === 'change_plan_now' && (
                <p className="mt-1.5 text-xs text-amber-600">
                  A troca entra em vigor imediatamente e libera os módulos do novo plano na hora.
                </p>
              )}
            </div>
          )}

          {subAction === 'set_addons' && <div className="space-y-2">
            <p className="text-sm">Selecione os adicionais para a próxima competência.</p>
            {(subscription?.planVersion?.addons ?? []).map((item: { code: string; name: string }) =>
              <label className="flex items-center gap-2 text-sm" key={item.code}>
                <input type="checkbox" checked={selectedAddOnCodes.includes(item.code)} onChange={(event) =>
                  setSelectedAddOnCodes((codes) => event.target.checked ? [...codes, item.code] : codes.filter((code) => code !== item.code))
                } />
                {item.name}
              </label>,
            )}
          </div>}
          {['start_trial', 'enter_grace', 'mark_past_due'].includes(subAction) && <label className="block text-sm">
            Dias da política aprovada
            <Input type="number" min={1} max={subAction === 'start_trial' ? 365 : 90} value={subDays}
              onChange={(event) => setSubDays(event.target.value)} />
          </label>}
          {subscription?.scheduledChangeEffectiveAt && <p className="text-sm">Troca de plano agendada para {new Date(subscription.scheduledChangeEffectiveAt).toLocaleString('pt-BR')}.</p>}
          {subscription?.scheduledAddOnsEffectiveAt && <p className="text-sm">Adicionais agendados para {new Date(subscription.scheduledAddOnsEffectiveAt).toLocaleString('pt-BR')}.</p>}
          <div>
            <Label htmlFor="sub-reason" required>Motivo da alteração</Label>
            <textarea
              id="sub-reason"
              ref={subReasonRef}
              aria-required="true"
              aria-invalid={!!subReasonError}
              aria-describedby="sub-reason-help"
              maxLength={500}
              value={subReason}
              onChange={(e) => { setSubReason(e.target.value); setSubReasonError(''); }}
              placeholder="Ex.: Liberar o módulo de funcionários para este cliente."
              className={'mt-1 min-h-20 w-full rounded-md border bg-background p-3 text-sm ' + (subReasonError ? 'border-destructive' : 'border-input')}
            />
            <div className="mt-1 flex flex-wrap justify-between gap-1 text-xs">
              <p id="sub-reason-help" role={subReasonError ? 'alert' : undefined} className={subReasonError ? 'text-destructive' : 'text-muted-foreground'}>
                {subReasonError || 'Obrigatório: mínimo de 5 caracteres. Registrado na auditoria.'}
              </p>
              <span className="text-muted-foreground">{subReason.length}/500</span>
            </div>
          </div>
        </div>
      </ModalForm>

      <PlatformFood99FinancialSection tenantIdFilter={tenantId} />

      <ModalForm
        open={editConsentOpen}
        onOpenChange={setEditConsentOpen}
        title="Editar cardápio do estabelecimento"
        description="Exclusivo do proprietário com MFA AAL2. Abre o painel do cliente diretamente em modo de edição assistida (5–30 minutos), com auditoria e histórico de todas as alterações."
        submitLabel="Abrir painel para editar cardápio"
        isLoading={editConsentBusy}
        onSubmit={startDirectCatalogEdit}
      >
        <div className="space-y-4">
          <div>
            <Label htmlFor="edit-consent-store" required>Unidade de referência</Label>
            <select id="edit-consent-store" required value={editConsentStoreId}
              onChange={e => setEditConsentStoreId(e.target.value)}
              className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm">
              <option value="">Selecione a loja</option>
              {(stores ?? []).filter((s: any) => s.status === 'active').map((s: any) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="edit-consent-reason" required>Justificativa (registrada na auditoria)</Label>
            <textarea id="edit-consent-reason" required minLength={10} maxLength={500}
              value={editConsentReason} onChange={e => setEditConsentReason(e.target.value)}
              className="mt-1 min-h-20 w-full rounded-md border border-input bg-background p-3 text-sm"
              placeholder="Descreva o trabalho que a equipe realizará no cardápio..." />
          </div>
          <div>
            <Label htmlFor="edit-consent-duration">Duração da sessão (5–30 minutos)</Label>
            <Input id="edit-consent-duration" type="number" min={5} max={30} required
              value={editConsentMinutes} onChange={e => setEditConsentMinutes(Number(e.target.value))} />
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Ações habilitadas nesta sessão</legend>
            {ASSISTED_CATALOG_EDIT_ACTIONS.map(action => {
              const detail = ASSISTED_CATALOG_ACTION_DETAILS[action];
              return (
                <label key={action} className="flex items-start gap-2 rounded-md border border-border/60 p-2 text-sm">
                  <input type="checkbox" className="mt-1" checked={editConsentActions.includes(action)}
                    onChange={e => setEditConsentActions(prev => e.target.checked
                      ? [...prev, action] : prev.filter(item => item !== action))} />
                  <span className="space-y-0.5">
                    <span className="block font-medium">
                      {detail.label} <span className="text-xs font-normal text-muted-foreground">({action})</span>
                    </span>
                    <span className={`block text-xs ${detail.commercialImpact === 'price' ? 'font-medium text-amber-700' : 'text-muted-foreground'}`}>
                      {detail.consequence}
                    </span>
                  </span>
                </label>
              );
            })}
          </fieldset>
          <p className="text-xs text-amber-700">
            ATENÇÃO: produtos, variantes, categorias e complementos são compartilhados pelo tenant.
            Todas as alterações feitas nesta sessão ficam gravadas na auditoria e no histórico de edições.
          </p>
        </div>
      </ModalForm>

      <ModalForm
        open={ownerInspectOpen}
        onOpenChange={setOwnerInspectOpen}
        title="Acessar painel real do estabelecimento"
        description="Exclusivo do proprietário com MFA AAL2. Abre o painel verdadeiro do lojista em uma sessão de até 15 minutos, somente leitura e auditada."
        submitLabel="Iniciar visualização"
        isLoading={ownerInspectBusy}
        onSubmit={startAssistance}
      >
        <div className="space-y-3">
          <div>
            <Label htmlFor="assisted-store" required>Loja para visualização</Label>
            <select id="assisted-store" required value={assistedStoreId}
              onChange={(event) => setAssistedStoreId(event.target.value)}
              className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm">
              <option value="">Selecione a loja...</option>
              {(stores ?? []).filter((store: any) => store.status === 'active').map((store: any) => (
                <option key={store.id} value={store.id}>{store.name}</option>
              ))}
            </select>
          </div>
          <Label htmlFor="owner-inspection-reason" required>Justificativa do acesso</Label>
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
            O modo assistido mostra as telas reais de dashboard, catálogo e pedidos com dados pessoais protegidos. Nenhuma ação de alteração será autorizada.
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


function moduleLabel(key: string): string {
  return MODULE_CATALOG_LABELS[key as keyof typeof MODULE_CATALOG_LABELS] ?? key.replaceAll('_', ' ');
}

function priceReference(version: any): string | undefined {
  if (version.model === 'free') return 'Base gratuita';
  if (!Array.isArray(version.tiers) || !version.tiers.length) return undefined;
  const min = Math.min(...version.tiers.map((tier: any) => Number(tier.monthlyFeeCents)));
  const base = version.model === 'hybrid_composed' ? Number(version.base_fee_cents ?? version.baseFeeCents ?? 0) : 0;
  if (!Number.isFinite(min + base)) return undefined;
  return (version.tiers.length > 1 ? 'A partir de ' : '') + formatCurrencyCentsBRL(min + base);
}

function subscriptionEventLabel(type: string): string {
  const labels: Record<string, string> = {
    plan_version_migrated: 'Versão do plano alterada', plan_changed: 'Plano alterado', plan_change_scheduled: 'Troca de plano agendada',
    addon_added: 'Adicionais atualizados', addons_changed: 'Adicionais alterados', addons_change_scheduled: 'Adicionais agendados',
    scheduled_change_applied: 'Alteração agendada efetivada',
  };
  return labels[type] ?? type.replaceAll('_', ' ');
}

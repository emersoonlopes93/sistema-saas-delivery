'use client';

import * as React from 'react';
import Link from 'next/link';
import { Check, History, Layers, Pencil, Plus, Users } from 'lucide-react';
import {
  ALL_MODULE_KEYS, DEFAULT_ELIGIBLE_REVENUE_RULE, MODULE_CATALOG_LABELS, PlatformPermissions,
  createPlatformPlanSchema, createPlatformPlanVersionSchema, planVersionSchema,
  orderOriginForRevenueEnum, orderStatusForRevenueEnum,
  type BillingModel, type EligibleRevenueRuleV2, type PlanVersion, type RevenueTier,
} from '@saas/contracts';
import { Badge, Button, Card, CardContent, ErrorState, Input, LoadingState, ModalForm } from '@saas/ui';
import { formatCurrencyCentsBRL, parseBrlReaisToCents } from '@saas/utils';
import { PageHeader } from '@/components/page-header';
import { usePlatformAdmin } from '@/components/platform-shell';
import { platformApiClient } from '@/lib/api-client';
import { isEffectiveVersion, MODULE_GROUPS, moduleChanges, selectPlanReference } from '@/lib/plan-management';
import { auditReasonError, friendlyAdminError, localPlanDate, planDateError, planValidationMessage } from '@/lib/admin-form-validation';

const models: Record<BillingModel, string> = {
  free: 'Gratuito', fixed: 'Preço fixo', revenue_tier_hybrid: 'Por faixa', hybrid_composed: 'Híbrido composto',
};
const states: Record<string, string> = {
  draft: 'Rascunho', scheduled: 'Agendada', active: 'Ativa', retired: 'Aposentada',
};
const channels = {
  storefront: 'Cardápio', pos: 'PDV', ifood: 'iFood', '99food': '99Food', marketplace: 'Outros marketplaces',
};
const statuses = {
  pending: 'Pendente', accepted: 'Aceito', preparing: 'Em preparo', ready: 'Pronto',
  dispatched: 'Despachado', delivered: 'Entregue', canceled: 'Cancelado',
};

type VersionRow = {
  id: string; version: number; status: string; model: BillingModel; billing_cycle: PlanVersion['billingCycle'];
  base_fee_cents: number; tiers: RevenueTier[]; addons: PlanVersion['addOns']; usage_rules: PlanVersion['usageRules'];
  module_keys: PlanVersion['moduleKeys']; limits: PlanVersion['limits'];
  eligible_revenue_rule?: EligibleRevenueRuleV2 | null; trial_days: number | null; grace_days: number | null;
  is_public: boolean; effective_from: string; effective_until?: string | null;
};
type PlanRow = { id: string; code: string; name: string; description: string | null; is_active: boolean; versions: VersionRow[] };
type TierInput = { upper: string; fee: string };
type AddOnInput = { code: string; name: string; fee: string; moduleKey: PlanVersion['moduleKeys'][number] | '' };
type UsageInput = { metric: PlanVersion['usageRules'][number]['metric']; quantity: string; fee: string; label: string };
type LimitInput = { resource: string; quantity: string };
const metrics = { orders: 'Pedidos elegíveis', stores: 'Lojas', users: 'Usuários', pix_charges: 'Cobranças Pix' };
type Draft = {
  code: string; name: string; description: string; model: BillingModel; base: string; tiers: TierInput[];
  modules: PlanVersion['moduleKeys']; limits: LimitInput[]; addOns: AddOnInput[]; usage: UsageInput[];
  cycle: PlanVersion['billingCycle']; trial: string; grace: string; public: boolean;
  rule: EligibleRevenueRuleV2 | undefined; activation: 'draft' | 'scheduled' | 'active'; startsAt: string; reason: string;
};
type Preview = {
  revenue: { eligibleCents: number; excludedCents: number; byOrigin: Record<string, number>; exclusionsSummary: Record<string, { count: number; amountCents: number }> };
  invoice: { subtotalCents: number; lines: Array<{ code: string; description: string; amountCents: number }> };
  nextTier: RevenueTier | null; remainingCents: number | null;
};

const inputClass = 'w-full rounded-md border border-input bg-background px-3 py-2 text-sm';
const money = formatCurrencyCentsBRL;

export default function PlatformPlansPage() {
  const { can } = usePlatformAdmin();
  const canManage = can(PlatformPermissions.PLANS_MANAGE);
  const [data, setData] = React.useState<{ plans: PlanRow[]; modules: { key: string; name: string }[] }>();
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState('');
  const [editor, setEditor] = React.useState<{ plan?: PlanRow; source?: VersionRow; draft: Draft }>();
  const [search, setSearch] = React.useState('');
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [reasonError, setReasonError] = React.useState('');
  const [dateError, setDateError] = React.useState('');
  const reasonRef = React.useRef<HTMLTextAreaElement>(null);
  const dateRef = React.useRef<HTMLInputElement>(null);
  const [busy, setBusy] = React.useState(false);
  const [sales, setSales] = React.useState<Partial<Record<keyof typeof channels, string>>>({});
  const [preview, setPreview] = React.useState<Preview>();
  const [simulatedAddOns, setSimulatedAddOns] = React.useState<string[]>([]);
  const [simulatedUsage, setSimulatedUsage] = React.useState<Partial<Record<UsageInput['metric'], string>>>({});

  const load = React.useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      setData(await platformApiClient('/platform/plans'));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Erro ao carregar planos.');
    } finally {
      setLoading(false);
    }
  }, []);
  React.useEffect(() => { void load(); }, [load]);

  function open(plan?: PlanRow, source?: VersionRow) {
    if (!canManage || busy) return;
    setError('');
    setReasonError('');
    setDateError('');
    setSales({});
    setSimulatedAddOns([]);
    setSimulatedUsage({});
    setPreview(undefined);
    setEditor({ plan, source, draft: {
      code: plan?.code ?? '', name: plan?.name ?? '', description: plan?.description ?? '',
      model: source?.model ?? 'fixed', base: source ? formatBrlInput(source.base_fee_cents) : '',
      tiers: source ? [...source.tiers].sort((a, b) => a.fromCents - b.fromCents).map((tier) => ({
        upper: tier.upToCents === null ? '' : formatBrlInput(tier.upToCents - 1), fee: formatBrlInput(tier.monthlyFeeCents),
      })) : [{ upper: '', fee: '' }],
      modules: source?.module_keys ?? ['core_saas', 'catalog', 'orders', 'storefront'],
      limits: Object.entries(source?.limits ?? { stores: null, users: null })
        .map(([resource, limit]) => ({ resource, quantity: limit == null ? '' : String(limit) })),
      addOns: (source?.addons ?? []).map((item) => ({
        code: item.code, name: item.name, fee: formatBrlInput(item.monthlyFeeCents), moduleKey: item.moduleKey ?? '',
      })),
      usage: (source?.usage_rules ?? []).map((item) => ({
        metric: item.metric, quantity: String(item.includedQuantity), fee: formatBrlInput(item.unitOverageCents), label: item.description ?? '',
      })),
      cycle: source?.billing_cycle ?? 'monthly',
      trial: source?.trial_days == null ? '' : String(source.trial_days),
      grace: source?.grace_days == null ? '' : String(source.grace_days),
      public: source?.is_public ?? true,
      rule: source ? source.eligible_revenue_rule ?? undefined : { ...DEFAULT_ELIGIBLE_REVENUE_RULE, originSemantics: 'independent', ruleVersion: 2 },
      activation: 'draft', startsAt: '', reason: '',
    } });
  }

  function patchDraft(values: Partial<Draft>) {
    setPreview(undefined);
    if (values.reason !== undefined) setReasonError('');
    if (values.startsAt !== undefined || values.activation !== undefined) setDateError('');
    setEditor((current) => current && ({ ...current, draft: { ...current.draft, ...values } }));
  }

  function buildDraft(draft: Draft, simulate: boolean) {
    const localDate = draft.activation === 'active' || !draft.startsAt ? null : localPlanDate(draft.startsAt);
    if (draft.activation !== 'active' && draft.startsAt && !localDate) throw new Error('Informe uma data e um horário válidos.');
    const startsAt = (localDate ?? new Date()).toISOString();
    let lower = 0;
    const tierInputs = draft.model === 'free' ? [] : draft.model === 'fixed' ? [draft.tiers[0] ?? { fee: '', upper: '' }] : draft.tiers;
    const tiers = tierInputs.map((input, index) => {
      const upper = index === tierInputs.length - 1 ? null : parseBrl(input.upper, 'Limite da faixa ' + (index + 1)) + 1;
      const tier = { fromCents: lower, upToCents: upper, monthlyFeeCents: parseBrl(input.fee, 'Preço da faixa ' + (index + 1)) };
      if (upper !== null) lower = upper;
      return tier;
    });
    const resources = draft.limits.map((limit) => limit.resource.trim());
    if (resources.some((resource) => !resource) || new Set(resources).size !== resources.length) {
      throw new Error('Informe um nome único para cada recurso com limite.');
    }
    const values = {
      model: draft.model, baseFeeCents: draft.model === 'hybrid_composed' ? parseBrl(draft.base || '0', 'Mensalidade base') : 0,
      tiers, moduleKeys: draft.modules,
      limits: Object.fromEntries(draft.limits.map((limit) => [
        limit.resource.trim(), limit.quantity === '' ? null : parseQuantity(limit.quantity, 'Limite'),
      ])),
      addOns: draft.addOns.map((item) => ({
        code: item.code.trim(), name: item.name.trim(), monthlyFeeCents: parseBrl(item.fee, 'Preço do adicional'),
        ...(item.moduleKey && { moduleKey: item.moduleKey }),
      })),
      usageRules: draft.usage.map((item) => ({
        metric: item.metric, includedQuantity: parseQuantity(item.quantity, 'Franquia'),
        unitOverageCents: parseBrl(item.fee, 'Preço por unidade'), ...(item.label.trim() && { description: item.label.trim() }),
      })),
      billingCycle: draft.cycle, trialDays: draft.trial === '' ? null : Number(draft.trial),
      graceDays: draft.grace === '' ? null : Number(draft.grace),
      isPublic: draft.public, eligibleRevenueRule: draft.rule, effectiveFrom: startsAt,
    };
    const planCheck = planVersionSchema.safeParse({
      ...values, planCode: draft.code || (simulate ? 'simulacao' : ''), version: (editor?.source?.version ?? 0) + 1,
    });
    if (!planCheck.success) throw new Error(planValidationMessage(planCheck.error.issues));
    return { values, plan: planCheck.data };
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!editor || !canManage || busy) return;
    setError('');
    setNotice('');
    const { draft, plan } = editor;
    const invalidDate = draft.activation === 'active' ? '' : planDateError(draft.startsAt, draft.activation === 'scheduled');
    const invalidReason = auditReasonError(draft.reason, plan ? 5 : 3, 400);
    setDateError(invalidDate);
    setReasonError(invalidReason);
    if (invalidDate || invalidReason) {
      (invalidDate ? dateRef.current : reasonRef.current)?.focus();
      return;
    }
    setBusy(true);
    try {
      const { values } = buildDraft(draft, false);
      const changes = { ...values, activationMode: draft.activation, changeReason: draft.reason.trim() };
      const validation = plan ? createPlatformPlanVersionSchema.safeParse(changes) : createPlatformPlanSchema.safeParse({
        ...changes, code: draft.code, name: draft.name, description: draft.description,
      });
      if (!validation.success) throw new Error(planValidationMessage(validation.error.issues));
      if (draft.activation !== 'draft' && !window.confirm('Confirmar a publicação desta versão para novas contratações?')) return;
      await platformApiClient(plan ? '/platform/plans/' + plan.id + '/versions' : '/platform/plans', {
        method: 'POST', body: JSON.stringify(validation.data),
      });
      setEditor(undefined);
      setNotice(draft.activation === 'draft' ? 'Nova versão salva como rascunho.' : draft.activation === 'scheduled' ? 'Nova versão agendada.' : 'Nova versão publicada. As assinaturas existentes não foram alteradas.');
      await load();
    } catch (err) {
      setError(friendlyAdminError(err, 'Não foi possível salvar a versão. Tente novamente.'));
    } finally {
      setBusy(false);
    }
  }

  async function simulate() {
    if (!editor) return;
    setError('');
    setPreview(undefined);
    setBusy(true);
    try {
      const { plan } = buildDraft(editor.draft, true);
      const amounts = orderOriginForRevenueEnum.options.flatMap((origin) =>
        sales[origin]?.trim() ? [{ origin, subtotalCents: parseBrl(sales[origin]!, channels[origin]) }] : []);
      const usageMetrics = Object.fromEntries(Object.entries(simulatedUsage)
        .filter(([metric, value]) => metric !== 'pix_charges' && value !== '')
        .map(([metric, value]) => [metric, parseQuantity(value, metrics[metric as UsageInput['metric']])]));
      setPreview(await platformApiClient('/platform/plans/simulate', {
        method: 'POST', body: JSON.stringify({
          plan, amounts, usageMetrics,
          activeAddOnCodes: simulatedAddOns.filter((code) => plan.addOns.some((addon) => addon.code === code)),
        }),
      }));
    } catch (err) {
      setError(friendlyAdminError(err, 'Não foi possível simular a mensalidade.'));
    } finally {
      setBusy(false);
    }
  }

  async function transition(plan: PlanRow, version: VersionRow, action: 'activate' | 'retire') {
    const reason = window.prompt('Informe o motivo para confirmar a alteração.');
    if (!reason) return;
    setError('');
    setBusy(true);
    try {
      await platformApiClient('/platform/plans/' + plan.id + '/versions/' + version.id + '/' + action, {
        method: 'POST', body: JSON.stringify({ reason }),
      });
      setNotice('Situação da versão atualizada.');
      await load();
    } catch (err) {
      setError(friendlyAdminError(err, 'Não foi possível alterar a versão.'));
    } finally {
      setBusy(false);
    }
  }

  const draft = editor?.draft;
  const rule = draft?.rule ?? DEFAULT_ELIGIBLE_REVENUE_RULE;
  const modules = new Map(data?.modules.map((module) => [module.key, module.name]));
  const label = (key: string) => MODULE_CATALOG_LABELS[key as keyof typeof MODULE_CATALOG_LABELS] ?? modules.get(key) ?? key.replaceAll('_', ' ');
  const filteredPlans = data?.plans.filter((plan) => [plan.name, plan.code, plan.description].some((value) => value?.toLocaleLowerCase('pt-BR').includes(search.trim().toLocaleLowerCase('pt-BR'))));
  const changes = draft ? moduleChanges(editor?.source?.module_keys ?? [], draft.modules) : undefined;
  const uncategorized = ALL_MODULE_KEYS.filter((key) => !MODULE_GROUPS.some((group) => group.keys.includes(key)));
  const moduleGroups = uncategorized.length ? [...MODULE_GROUPS, { title: 'Outros recursos', keys: uncategorized }] : MODULE_GROUPS;
  let candidatePrice: string | undefined;
  if (draft) {
    try {
      const { values } = buildDraft(draft, true);
      candidatePrice = referencePrice({ model: values.model, base_fee_cents: values.baseFeeCents, tiers: values.tiers });
    } catch { /* Incomplete drafts are validated at save; do not display a misleading price. */ }
  }
  return (
    <div className="space-y-6">
      <PageHeader title="Planos e versões" description="Gerencie os módulos, preços e versões comerciais dos planos."
        action={<>{can(PlatformPermissions.AUDIT_VIEW) && <Link className="inline-flex h-10 items-center gap-2 rounded-md border px-3 text-sm font-medium hover:bg-muted" href="/audit"><History className="h-4 w-4" />Auditoria</Link>}
          {canManage && <Button onClick={() => open()} disabled={busy}><Plus className="mr-2 h-4 w-4" />Novo plano</Button>}</>} />
      {!canManage && <div className="rounded-lg border bg-muted/30 p-3 text-sm">Você tem acesso somente para consulta. Para criar versões ou configurar módulos, é necessária a permissão de gerenciamento de planos.</div>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Input aria-label="Buscar planos" placeholder="Buscar por nome ou código" className="max-w-sm" value={search} onChange={(event) => setSearch(event.target.value)} />
        {can(PlatformPermissions.TENANTS_VIEW) && <Link href="/tenants" className="inline-flex items-center gap-2 text-sm font-medium text-primary hover:underline"><Users className="h-4 w-4" />Gerenciar assinaturas dos clientes</Link>}
      </div>
      {notice && <p role="status">{notice}</p>}
      {loadError && <ErrorState message={loadError} onRetry={() => void load()} />}
      {loading && <LoadingState message="Carregando planos…" />}
      {draft && <ModalForm open={!!editor} onOpenChange={(nextOpen) => { if (!nextOpen) setEditor(undefined); }}
        title={editor?.source ? 'Configurar plano — ' + editor.plan?.name : 'Novo plano'}
        description={editor?.source ? 'A partir da versão ' + editor.source.version + '. Será criada uma nova versão; nenhuma assinatura existente será alterada automaticamente.' : 'Defina módulos e condições comerciais antes de publicar.'}
        maxWidth="4xl" submitLabel="Salvar versão" isLoading={busy} onSubmit={save}>
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <fieldset disabled={busy || !canManage} className="space-y-4">
            <details open className="rounded-lg border p-3 sm:p-4"><summary className="cursor-pointer font-semibold">Recursos e limites</summary>
              <div className="my-3 space-y-4">
                <p className="text-sm text-muted-foreground">{draft.modules.length} módulos habilitados nesta versão. Funcionários é um recurso de ativação opcional.</p>
                {moduleGroups.map((group) => <div key={group.title} className="space-y-2">
                  <h3 className="text-sm font-semibold">{group.title}</h3>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {group.keys.map((key) => <label key={key} className={'flex cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-sm ' + (draft.modules.includes(key) ? 'border-primary/50 bg-primary/5' : 'hover:bg-muted/30')}>
                      <span className="min-w-0">{label(key)}<span className="block text-xs text-muted-foreground">{draft.modules.includes(key) ? 'Habilitado' : 'Desabilitado'}</span></span>
                      <input type="checkbox" checked={draft.modules.includes(key)} onChange={() => patchDraft({ modules: toggle(draft.modules, key) })} className="h-5 w-5 shrink-0 accent-primary" />
                    </label>)}
                  </div>
                </div>)}
              </div>
              <h3 className="mb-1 text-sm font-semibold">Limites de utilização</h3>
              <p className="mb-2 text-sm text-muted-foreground">Campo vazio significa ilimitado. Zero bloqueia o recurso.</p>
              <div className="space-y-2">
                {draft.limits.map((limit, index) => <div key={index} className="flex flex-wrap items-end gap-2 rounded-md border p-2">
                  <Field label="Recurso" value={limit.resource} change={(resource) => patchDraft({ limits: updateRow(draft.limits, index, { resource }) })} />
                  <Field label="Limite" value={limit.quantity} type="number" change={(quantity) => patchDraft({ limits: updateRow(draft.limits, index, { quantity }) })} />
                  <Button type="button" variant="outline" onClick={() => patchDraft({ limits: draft.limits.filter((_, i) => i !== index) })}>Remover limite</Button>
                </div>)}
                <Button type="button" variant="outline" onClick={() => patchDraft({ limits: [...draft.limits, { resource: '', quantity: '' }] })}>Adicionar limite</Button>
              </div>
            </details>
            <details open><summary className="cursor-pointer font-semibold">Identificação</summary>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <Field label="Código" value={draft.code} readOnly={!!editor?.plan} change={(code) => patchDraft({ code })} />
                <Field label="Nome" value={draft.name} readOnly={!!editor?.plan} change={(name) => patchDraft({ name })} />
                <Field label="Descrição" value={draft.description} readOnly={!!editor?.plan} change={(description) => patchDraft({ description })} />
              </div>
            </details>
            <details open><summary className="cursor-pointer font-semibold">Cobrança</summary>
              <div className="mt-3 space-y-3">
                <label className="block text-sm">Modelo
                  <select aria-label="Modelo" className={inputClass} value={draft.model} onChange={(event) => {
                    const model = event.target.value as BillingModel;
                    patchDraft({ model, tiers: (model === 'fixed' || model === 'revenue_tier_hybrid') && !draft.tiers.length ? [{ upper: '', fee: '' }] : draft.tiers });
                  }}>
                    {Object.entries(models).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                  </select>
                </label>
                {draft.model === 'hybrid_composed' && <Field label="Mensalidade base em reais" value={draft.base} change={(base) => patchDraft({ base })} />}
                {draft.model === 'free' && <p className="text-sm">Mensalidade base gratuita. Adicionais contratados podem gerar cobrança.</p>}
                {(draft.model === 'fixed' ? [draft.tiers[0] ?? { upper: '', fee: '' }] : draft.model === 'free' ? [] : draft.tiers).map((tier, index, visible) => (
                  <div key={index} className="space-y-2 rounded-md border p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <strong>{draft.model === 'fixed' ? 'Mensalidade' : 'Faixa ' + (index + 1)}</strong>
                      {draft.model !== 'fixed' && <div className="flex flex-wrap gap-1">
                        <Button type="button" size="sm" variant="outline" disabled={index === 0} onClick={() => {
                          const tiers = [...draft.tiers];
                          [tiers[index - 1], tiers[index]] = [tiers[index]!, tiers[index - 1]!];
                          patchDraft({ tiers });
                        }}>Subir</Button>
                        <Button type="button" size="sm" variant="outline" disabled={visible.length === 1 && draft.model === 'revenue_tier_hybrid'}
                          onClick={() => patchDraft({ tiers: draft.tiers.filter((_, row) => row !== index) })}>Remover</Button>
                      </div>}
                    </div>
                    {draft.model !== 'fixed' && <p className="text-sm">De {index === 0 ? money(0) : nextStart(visible[index - 1]!.upper)} {index === visible.length - 1 ? 'em diante' : ''}</p>}
                    <div className="grid gap-3 sm:grid-cols-2">
                      {index !== visible.length - 1 && <Field label="Até, inclusive, em reais" value={tier.upper}
                        change={(upper) => patchDraft({ tiers: visible.map((row, i) => i === index ? { ...row, upper } : row) })} />}
                      <Field label="Preço mensal em reais" value={tier.fee}
                        change={(fee) => patchDraft({ tiers: (draft.model === 'fixed' ? visible : draft.tiers).map((row, i) => i === index ? { ...row, fee } : row) })} />
                    </div>
                  </div>
                ))}
                {(draft.model === 'hybrid_composed' || draft.model === 'revenue_tier_hybrid') &&
                  <Button type="button" variant="outline" disabled={draft.tiers.length >= 50}
                    onClick={() => patchDraft({ tiers: [...draft.tiers, { upper: '', fee: '' }] })}>Adicionar faixa</Button>}
              </div>
            </details>
            <details><summary className="cursor-pointer font-semibold">Faturamento elegível</summary>
              <div className="mt-3 space-y-3">
                {!rule.originSemantics && <div className="space-y-2">
                  <p className="text-sm">Nesta regra histórica, a seleção de marketplace inclui também iFood e 99Food.</p>
                  <Button type="button" variant="outline" onClick={() => patchDraft({ rule: { ...rule, ruleVersion: rule.ruleVersion + 1, originSemantics: 'independent' } })}>Separar os canais nesta versão</Button>
                </div>}
                <div className="grid gap-2 sm:grid-cols-2">
                  {orderOriginForRevenueEnum.options.map((origin) => <Toggle key={origin} label={channels[origin]}
                    checked={rule.includedOrigins.includes(origin)} change={() => patchDraft({ rule: { ...rule, includedOrigins: toggle(rule.includedOrigins, origin) } })} />)}
                  {orderStatusForRevenueEnum.options.map((status) => <Toggle key={status} label={statuses[status]}
                    checked={rule.includedStatuses.includes(status)} change={() => patchDraft({ rule: { ...rule, includedStatuses: toggle(rule.includedStatuses, status) } })} />)}
                </div>
                <Field label="Fuso horário IANA da competência" value={rule.timezone} change={(timezone) => patchDraft({ rule: { ...rule, timezone } })} />
                <label className="block text-sm">Evento de competência
                  <select className={inputClass} value={rule.competenceEvent} onChange={(event) => patchDraft({ rule: { ...rule, competenceEvent: event.target.value as EligibleRevenueRuleV2['competenceEvent'] } })}>
                    <option value="order_created">Criação do pedido</option><option value="payment_confirmed">Confirmação do pagamento</option>
                  </select>
                </label>
                {rule.competenceEvent === 'payment_confirmed' && <label className="block text-sm">Confirmação sem data registrada
                  <select className={inputClass} value={rule.unconfirmedPaymentTimestampPolicy} onChange={(event) => patchDraft({ rule: { ...rule, unconfirmedPaymentTimestampPolicy: event.target.value as EligibleRevenueRuleV2['unconfirmedPaymentTimestampPolicy'] } })}>
                    <option value="exclude_for_reconciliation">Excluir para conciliação</option><option value="include_by_order_created_at_legacy">Usar a data do pedido (legado)</option>
                  </select>
                </label>}
                <label className="block text-sm">Composição
                  <select className={inputClass} value={rule.calculationMode} onChange={(event) => patchDraft({ rule: { ...rule, calculationMode: event.target.value as EligibleRevenueRuleV2['calculationMode'] } })}>
                    <option value="gross">Bruta</option><option value="net_eligible">Líquida elegível</option>
                  </select>
                </label>
                <label className="block text-sm">Política de estornos
                  <select className={inputClass} value={rule.refundPolicy} onChange={(event) => patchDraft({ rule: { ...rule, refundPolicy: event.target.value as EligibleRevenueRuleV2['refundPolicy'] } })}>
                    <option value="subtract_refunds">Considerar dedução</option><option value="exclude_canceled">Excluir cancelados e estornos integrais</option><option value="gross_only">Ignorar estornos</option>
                  </select>
                </label>
                <div className="grid gap-2 sm:grid-cols-2">
                  {([
                    ['includeDeliveryFee', 'Incluir frete', false], ['includeServiceFee', 'Incluir taxa de serviço', false],
                    ['subtractRefunds', 'Deduzir estornos', rule.refundPolicy === 'gross_only'],
                    ['subtractDiscounts', 'Deduzir descontos', rule.calculationMode === 'gross'],
                    ['deductPaymentFees', 'Deduzir taxas de pagamento', rule.calculationMode === 'gross'],
                  ] as const).map(([key, label, inactive]) => <Toggle key={key} label={label}
                    checked={!inactive && rule[key]} disabled={inactive} change={(checked) => patchDraft({ rule: { ...rule, [key]: checked } })} />)}
                </div>
                <p className="text-sm text-muted-foreground">A composição bruta ignora descontos e taxas de pagamento. A política de estornos continua aplicável.</p>
              </div>
            </details>

            <details><summary className="cursor-pointer font-semibold">Adicionais e excedentes</summary>
              <div className="mt-3 space-y-3">
                {draft.addOns.map((item, index) => <div key={index} className="grid gap-2 rounded-md border p-3 sm:grid-cols-2">
                  <Field label="Código do adicional" value={item.code} change={(code) => patchDraft({ addOns: updateRow(draft.addOns, index, { code }) })} />
                  <Field label="Nome do adicional" value={item.name} change={(name) => patchDraft({ addOns: updateRow(draft.addOns, index, { name }) })} />
                  <Field label="Preço mensal em reais" value={item.fee} change={(fee) => patchDraft({ addOns: updateRow(draft.addOns, index, { fee }) })} />
                  <label className="block text-sm">Módulo incluído
                    <select className={inputClass} value={item.moduleKey}
                      onChange={(event) => patchDraft({ addOns: updateRow(draft.addOns, index, { moduleKey: event.target.value as AddOnInput['moduleKey'] }) })}>
                      <option value="">Sem módulo adicional</option>
                      {ALL_MODULE_KEYS.map((key) => <option key={key} value={key}>{label(key)}</option>)}
                    </select>
                  </label>
                  <Button type="button" variant="outline" onClick={() => patchDraft({ addOns: draft.addOns.filter((_, i) => i !== index) })}>Remover adicional</Button>
                </div>)}
                <Button type="button" variant="outline" disabled={draft.addOns.length >= 50}
                  onClick={() => patchDraft({ addOns: [...draft.addOns, { code: '', name: '', fee: '', moduleKey: '' }] })}>Adicionar adicional</Button>
                <p className="text-sm text-muted-foreground">O excedente de pedidos considera os pedidos elegíveis. Lojas, usuários e cobranças Pix exigem apuração histórica antes de faturar.</p>
                {draft.usage.map((item, index) => <div key={index} className="grid gap-2 rounded-md border p-3 sm:grid-cols-2">
                  <label className="block text-sm">Métrica
                    <select className={inputClass} value={item.metric} onChange={(event) => patchDraft({ usage: updateRow(draft.usage, index, { metric: event.target.value as UsageInput['metric'] }) })}>
                      <option value="orders">{metrics.orders}</option>
                      {item.metric !== 'orders' && <option value={item.metric}>{metrics[item.metric]} (legado)</option>}
                    </select>
                  </label>
                  <Field label="Franquia" type="number" value={item.quantity} change={(quantity) => patchDraft({ usage: updateRow(draft.usage, index, { quantity }) })} />
                  <Field label="Preço por unidade em reais" value={item.fee} change={(fee) => patchDraft({ usage: updateRow(draft.usage, index, { fee }) })} />
                  <Field label="Descrição do excedente" value={item.label} change={(label) => patchDraft({ usage: updateRow(draft.usage, index, { label }) })} />
                  <Button type="button" variant="outline" onClick={() => patchDraft({ usage: draft.usage.filter((_, i) => i !== index) })}>Remover excedente</Button>
                </div>)}
                {draft.model !== 'free' && <Button type="button" variant="outline" disabled={draft.usage.some(({ metric }) => metric === 'orders')}
                  onClick={() => patchDraft({ usage: [...draft.usage, { metric: 'orders', quantity: '', fee: '', label: '' }] })}>Adicionar excedente de pedidos</Button>}
              </div>
            </details>
            <details open><summary className="cursor-pointer font-semibold">Condições de acesso e visibilidade</summary>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <Field label="Dias de teste" type="number" value={draft.trial} change={(trial) => patchDraft({ trial })} />
                <Field label="Dias de carência" type="number" value={draft.grace} change={(grace) => patchDraft({ grace })} />
                <Toggle label="Visível no catálogo" checked={draft.public} change={(value) => patchDraft({ public: value })} />
                {draft.cycle === 'yearly' && <p className="text-sm">Ciclo anual legado. A cobrança atual trabalha com competências mensais.</p>}
              </div>
            </details>
            <details><summary className="cursor-pointer font-semibold">Simulação</summary>
              <p className="my-3 text-sm">Informe subtotais brutos de pedidos entregues. Esta simulação simples não recebe frete, descontos, taxas ou estornos.</p>
              <div className="grid gap-3 sm:grid-cols-2">
                {orderOriginForRevenueEnum.options.map((origin) => <Field key={origin} label={channels[origin] + ' em reais'}
                  value={sales[origin] ?? ''} change={(value) => { setSales({ ...sales, [origin]: value }); setPreview(undefined); }} />)}
              </div>
              {draft.addOns.filter((addon) => addon.code && addon.name).map((addon) => <Toggle
                key={addon.code} label={'Incluir ' + addon.name} checked={simulatedAddOns.includes(addon.code)}
                change={() => { setSimulatedAddOns(toggle(simulatedAddOns, addon.code)); setPreview(undefined); }} />)}
              {draft.usage.filter(({ metric }) => metric !== 'pix_charges').map(({ metric }) => <Field key={metric}
                label={'Quantidade simulada de ' + metrics[metric].toLowerCase()} type="number" value={simulatedUsage[metric] ?? ''}
                change={(value) => { setSimulatedUsage({ ...simulatedUsage, [metric]: value }); setPreview(undefined); }} />)}
              <Button type="button" variant="outline" className="my-3" onClick={() => void simulate()}>Simular mensalidade</Button>
              {preview && <div aria-live="polite" className="space-y-1 text-sm">
                <p>Faturamento elegível {money(preview.revenue.eligibleCents)} · Exclusões {money(preview.revenue.excludedCents)}</p>
                {Object.entries(preview.revenue.byOrigin).map(([origin, cents]) => <p key={origin}>{channels[origin as keyof typeof channels]} {money(cents)}</p>)}
                {Object.entries(preview.revenue.exclusionsSummary).map(([reason, entry]) =>
                  <p key={reason}>{reason === 'origin_excluded' ? 'Canal fora da regra' : 'Pedido fora das condições'} · {entry.count} · {money(entry.amountCents)}</p>)}
                {preview.remainingCents !== null && <p>Faltam {money(preview.remainingCents)} para a próxima faixa.</p>}
                {preview.invoice.lines.map((line) => <p key={line.code}>{line.description} · {money(line.amountCents)}</p>)}
                <strong>Estimativa {money(preview.invoice.subtotalCents)}</strong>
              </div>}
            </details>
            <section aria-label="Impacto da nova versão" className="space-y-2 rounded-lg border bg-muted/20 p-4">
              <h3 className="font-semibold">Revisão antes de salvar</h3>
              <div className="grid gap-3 sm:grid-cols-2 text-sm">
                <div><p className="text-muted-foreground">Referência atual</p><p className="font-semibold">{editor?.source ? referencePrice(editor.source) : 'Novo plano'}</p></div>
                <div><p className="text-muted-foreground">Referência proposta</p><p className="font-semibold">{candidatePrice ?? 'Preencha as condições de cobrança'}</p></div>
              </div>
              {changes && <div className="space-y-1 text-sm">
                <p>Incluídos: {changes.added.length ? changes.added.map(label).join(', ') : 'Nenhum'}</p>
                <p>Removidos: {changes.removed.length ? changes.removed.map(label).join(', ') : 'Nenhum'}</p>
              </div>}
              <p className="text-xs text-muted-foreground">A referência não é uma fatura. Use a simulação para estimar cobrança por faturamento e adicionais. Clientes existentes mantêm a versão contratada até uma troca explícita.</p>
            </section>
            <section aria-label="Publicação e justificativa" className="space-y-3 rounded-lg border p-4">
              <h3 className="font-semibold">Publicação e justificativa</h3>
              <div>
                <label htmlFor="plan-publication" className="block text-sm font-medium">Publicação</label>
                <select id="plan-publication" className={inputClass + ' mt-1'} value={draft.activation} onChange={(event) => patchDraft({ activation: event.target.value as Draft['activation'] })}>
                  <option value="draft">Salvar rascunho</option>
                  <option value="scheduled" disabled={draft.cycle === 'yearly'}>Agendar</option>
                  <option value="active" disabled={draft.cycle === 'yearly'}>Publicar agora</option>
                </select>
              </div>
              <p className="text-sm text-muted-foreground">{draft.activation === 'draft' ? 'Salve sem disponibilizar a nova versão para contratação.' : draft.activation === 'scheduled' ? 'A nova versão entrará em vigor na data escolhida.' : 'A nova versão ficará disponível para novas contratações imediatamente.'}</p>
              {draft.activation !== 'active' && <div>
                <label htmlFor="plan-effective-from" className="block text-sm font-medium">Data e horário de início {draft.activation === 'scheduled' ? '(obrigatório)' : '(opcional)'}</label>
                <input id="plan-effective-from" ref={dateRef} type="datetime-local" value={draft.startsAt}
                  aria-required={draft.activation === 'scheduled'} aria-invalid={!!dateError} aria-describedby="plan-date-help"
                  className={inputClass + ' mt-1 min-w-0' + (dateError ? ' border-destructive' : '')}
                  onChange={(event) => patchDraft({ startsAt: event.target.value })} />
                <p id="plan-date-help" className={'mt-1 text-xs ' + (dateError ? 'text-destructive' : 'text-muted-foreground')} role={dateError ? 'alert' : undefined}>
                  {dateError || 'Será utilizado o horário local deste dispositivo.'}
                </p>
              </div>}
              <div>
                <label htmlFor="plan-change-reason" className="block text-sm font-medium">Motivo da alteração <span className="text-destructive" aria-hidden="true">*</span></label>
                <textarea id="plan-change-reason" ref={reasonRef} value={draft.reason} maxLength={400}
                  aria-required="true" aria-invalid={!!reasonError} aria-describedby="plan-reason-help"
                  className={inputClass + ' mt-1 min-h-20' + (reasonError ? ' border-destructive' : '')}
                  onChange={(event) => patchDraft({ reason: event.target.value })}
                  placeholder="Ex.: Habilitar o módulo de funcionários neste plano." />
                <div className="mt-1 flex flex-wrap justify-between gap-1 text-xs">
                  <p id="plan-reason-help" className={reasonError ? 'text-destructive' : 'text-muted-foreground'} role={reasonError ? 'alert' : undefined}>
                    {reasonError || `Obrigatório: mínimo de ${editor?.plan ? 5 : 3} caracteres. Registrado na auditoria.`}
                  </p>
                  <span className="text-muted-foreground">{draft.reason.length}/400</span>
                </div>
              </div>
            </section>
          </fieldset>
      </ModalForm>}
      {!draft && error && <p role="alert" className="text-destructive">{error}</p>}
      {filteredPlans?.map((plan) => {
        const reference = selectPlanReference(plan.versions);
        const effective = reference && isEffectiveVersion(reference);
        return <Card key={plan.id}><CardContent className="space-y-4 p-4 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold">{plan.name}</h2>
                <Badge variant={plan.is_active ? 'success' : 'secondary'}>{plan.is_active ? 'Disponível' : 'Indisponível'}</Badge>
              </div>
              <p className="text-xs text-muted-foreground">{plan.code}</p>
              {plan.description && <p className="text-sm text-muted-foreground">{plan.description}</p>}
            </div>
            {canManage && reference && <Button disabled={busy} onClick={() => open(plan, reference)} className="w-full sm:w-auto"><Pencil className="mr-2 h-4 w-4" />Configurar plano</Button>}
          </div>
          {reference ? <div className="space-y-3 rounded-lg border bg-muted/20 p-3 sm:p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div><p className="text-xs font-medium text-muted-foreground">{effective ? 'Versão em vigor' : 'Última versão (sem versão em vigor)'}</p>
                <p className="mt-1 text-sm font-semibold">v{reference.version} · {states[reference.status] ?? reference.status} · {models[reference.model]}</p>
                <p className="text-xs text-muted-foreground">Vigência: {new Date(reference.effective_from).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}{reference.effective_until ? ' até ' + new Date(reference.effective_until).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }) : ''}</p></div>
              <div><p className="text-xs text-muted-foreground">Referência comercial</p><p className="text-lg font-semibold">{referencePrice(reference)}</p></div>
            </div>
            <div className="space-y-2">
              <h3 className="flex items-center gap-2 text-sm font-medium"><Layers className="h-4 w-4" />Módulos incluídos ({reference.module_keys.length})</h3>
              <div className="flex flex-wrap gap-1.5">
                {reference.module_keys.map((key) => <Badge key={key} variant="outline"><Check className="mr-1 h-3 w-3" />{label(key)}</Badge>)}
              </div>
              {!reference.module_keys.includes('employees') && <div className="text-xs text-muted-foreground">Funcionários: desabilitado nesta versão.</div>}
            </div>
          </div> : <p className="text-sm text-muted-foreground">Nenhuma versão registrada.</p>}
          <details className="rounded-lg border p-3">
            <summary className="cursor-pointer text-sm font-medium">Histórico de versões ({plan.versions.length})</summary>
            <div className="mt-3 space-y-2">
              {[...plan.versions].sort((a,b) => b.version - a.version).map((version) => <details className="rounded-md border p-3" key={version.id}>
                <summary className="cursor-pointer text-sm font-medium">v{version.version} · {states[version.status]} · {models[version.model]} · {referencePrice(version)}</summary>
                <div className="mt-3 space-y-2 text-sm">
                  <p>Vigência {new Date(version.effective_from).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}</p>
                  {version.tiers.map((tier) => <p key={tier.fromCents}>{money(tier.fromCents)} {tier.upToCents === null ? 'em diante' : 'até ' + money(tier.upToCents - 1)} · {money(tier.monthlyFeeCents)}</p>)}
                  <div className="flex flex-wrap gap-1.5">{version.module_keys.map((key) => <Badge key={key} variant="outline">{label(key)}</Badge>)}</div>
                  {canManage && <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => open(plan, version)}>Clonar versão</Button>
                    {['draft', 'scheduled'].includes(version.status) && version.billing_cycle === 'monthly' &&
                      <Button size="sm" disabled={busy || Date.parse(version.effective_from) > Date.now()} onClick={() => void transition(plan, version, 'activate')}>Ativar</Button>}
                    {['active', 'scheduled'].includes(version.status) && <Button size="sm" variant="outline" disabled={busy} onClick={() => void transition(plan, version, 'retire')}>Aposentar</Button>}
                  </div>}
                </div>
              </details>)}
            </div>
          </details>
        </CardContent></Card>;
      })}
      {!loading && !!data?.plans.length && filteredPlans?.length === 0 && <p className="text-sm text-muted-foreground">Nenhum plano encontrado para a busca.</p>}
      {!loading && data?.plans.length === 0 && <p>Nenhum plano cadastrado.</p>}
    </div>
  );
}

function Field({ label, value, change, readOnly, type = 'text' }: {
  label: string; value: string; change: (value: string) => void; readOnly?: boolean; type?: 'text' | 'number';
}) {
  return <label className="block text-sm">{label}
    <Input type={type} value={value} readOnly={readOnly} onChange={(event) => change(event.target.value)} />
  </label>;
}

function Toggle({ label, checked, change, disabled }: {
  label: string; checked: boolean; change: (checked: boolean) => void; disabled?: boolean;
}) {
  return <label className="flex items-center gap-2 text-sm">
    <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => change(event.target.checked)} />{label}
  </label>;
}

function toggle<T>(items: T[], value: T): T[] {
  return items.includes(value) ? items.filter((item) => item !== value) : [...items, value];
}

function updateRow<T>(rows: T[], index: number, patch: Partial<T>) {
  return rows.map((row, i) => i === index ? { ...row, ...patch } : row);
}

function parseQuantity(value: string, field: string) {
  const digits = value.trim();
  if (!/^\d+$/.test(digits) || !Number.isSafeInteger(Number(digits))) throw new Error(field + ': informe um número inteiro não negativo.');
  return Number(digits);
}

function referencePrice(version: Pick<VersionRow, 'model' | 'base_fee_cents' | 'tiers'>): string {
  if (version.model === 'free') return 'Base gratuita';
  const minimum = version.tiers.length ? Math.min(...version.tiers.map((tier) => tier.monthlyFeeCents)) : 0;
  const base = version.model === 'hybrid_composed' ? version.base_fee_cents : 0;
  return (version.tiers.length > 1 ? 'A partir de ' : '') + money(base + minimum);
}

function nextStart(previousUpper: string): string {
  try { return money(parseBrl(previousUpper, 'Limite') + 1); } catch { return 'definir limite anterior'; }
}

function formatBrlInput(cents: number) {
  const digits = String(cents).padStart(3, '0');
  return digits.slice(0, -2) + ',' + digits.slice(-2);
}

function parseBrl(value: string, field: string) {
  const parsed = parseBrlReaisToCents(value, 100_000_000_000);
  if (!parsed.ok || parsed.cents === null) throw new Error(field + ': informe um valor válido em reais.');
  const cents = parsed.cents;
  return cents;
}

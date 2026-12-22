'use client';

import { useState } from 'react';
import { Check, ArrowRight, Calculator, Info } from 'lucide-react';
import { calculateMonthlyInvoice, computeDetailedEligibleRevenue, DEFAULT_ELIGIBLE_REVENUE_RULE, type PublicCommercialPlan, type OrderOriginForRevenue, type UsageMetric } from '@saas/contracts';

const brl = (cents: number) => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100);
const modules: Record<string, string> = {
  core_saas: 'Gestão da conta e equipe', catalog: 'Catálogo de produtos', orders: 'Gestor de pedidos',
  storefront: 'Cardápio digital', pos: 'PDV', kds: 'Monitor de cozinha', tables: 'Mesas e comandas',
  cash_control: 'Controle de caixa', delivery_fleet: 'Gestão de entregas', inventory: 'Estoque e fichas técnicas',
  finance: 'Financeiro', crm_loyalty: 'CRM e fidelidade', integrations: 'Integrações (conforme disponibilidade)',
  ai_agents: 'Agentes de IA (consulte disponibilidade)',
};
const channels: Record<OrderOriginForRevenue, string> = { storefront: 'Cardápio digital', pos: 'PDV / balcão', '99food': '99Food', ifood: 'iFood', marketplace: 'Outros marketplaces' };
const metrics: Record<UsageMetric, string> = { orders: 'Pedidos', stores: 'Lojas', users: 'Usuários', pix_charges: 'Cobranças Pix' };
const models = { free: 'Sem mensalidade base', fixed: 'Mensalidade fixa', revenue_tier_hybrid: 'Por faixa de faturamento', hybrid_composed: 'Mensalidade composta' };
const limitNames: Record<string, string> = { stores: 'Lojas', users: 'Usuários', ordersPerMonth: 'Pedidos por mês' };
const moneyFields = [
  ['subtotalCents', 'Venda de produtos'],
  ['deliveryFeeCents', 'Fretes cobrados'],
  ['discountCents', 'Descontos'],
  ['serviceFeeCents', 'Taxas de serviço'],
  ['paymentFeeCents', 'Taxas de pagamento'],
  ['refundedCents', 'Estornos'],
] as const;
type MoneyField = typeof moneyFields[number][0];

function cents(raw: string): number {
  const normalized = raw.trim().replace(',', '.');
  if (!normalized) return 0;
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(normalized)) throw new Error('Informe valores em reais, com até duas casas decimais.');
  const [whole, fraction = ''] = normalized.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

function estimate(plan: PublicCommercialPlan, eligibleRevenueCents: number, extras: string[] = [], usageMetrics: Partial<Record<UsageMetric, number>> = {}) {
  return calculateMonthlyInvoice({
    tenantId: 'simulacao-publica', competence: new Date().toISOString().slice(0, 7),
    plan: plan.terms, eligibleRevenueCents, activeAddOnCodes: extras, usageMetrics,
  });
}

function PlanCard({ plan, onSimulate }: { plan: PublicCommercialPlan; onSimulate: () => void }) {
  const { terms } = plan;
  const rule = terms.eligibleRevenueRule ?? DEFAULT_ELIGIBLE_REVENUE_RULE;
  const variable = terms.tiers.length > 1 || (terms.model !== 'free' && terms.usageRules.length > 0);
  // The engine, not legacy reference price or a duplicated expression, defines the initial charge.
  const initial = estimate(plan, 0).subtotalCents;
  return <article className="flex h-full flex-col rounded-3xl border border-stone-200 bg-white p-6 sm:p-8 shadow-sm">
    <p className="text-sm font-semibold text-orange-800">{models[terms.model]}</p>
    <h3 className="mt-2 text-2xl font-bold">{plan.name}</h3>
    {plan.description && <p className="mt-3 text-stone-600 leading-relaxed">{plan.description}</p>}
    <div className="mt-6"><span className="text-3xl font-extrabold tracking-tight">{brl(initial)}</span><span className="text-stone-500"> / mês</span></div>
    {variable && <p className="mt-1 text-sm text-stone-600">Referência com faturamento e uso zerados; simule seu cenário.</p>}
    {terms.trialDays !== null && terms.trialDays > 0 && <p className="mt-3 text-sm font-medium text-teal-800">{terms.trialDays} dias de avaliação conforme contratação.</p>}
    <button type="button" onClick={onSimulate} className="my-6 flex items-center justify-center gap-2 rounded-xl border border-orange-700 px-4 py-3 font-bold text-orange-800 hover:bg-orange-50">Simular plano <ArrowRight size={16} /></button>
    <ul className="space-y-3 text-sm text-stone-700">
      {terms.moduleKeys.map(key => <li key={key} className="flex items-start gap-2"><Check className="mt-0.5 shrink-0 text-teal-700" size={18}/>{modules[key]}</li>)}
    </ul>
    {Object.entries(terms.limits).length > 0 && <div className="mt-5 border-t pt-4 text-sm text-stone-600 space-y-1">
      {Object.entries(terms.limits).map(([key, value]) => <p key={key}>{limitNames[key] ?? key}: {value === null ? 'Ilimitado' : value.toLocaleString('pt-BR')}</p>)}
    </div>}
    <details className="mt-6 border-t pt-4 text-sm">
      <summary className="cursor-pointer font-semibold">Regras de cobrança e adicionais</summary>
      <div className="mt-3 space-y-3 text-stone-600">
        {terms.model === 'hybrid_composed' && terms.baseFeeCents > 0 && <p>Base mensal: {brl(terms.baseFeeCents)}</p>}
        {terms.tiers.length > 0 && <ul className="space-y-2">{[...terms.tiers].sort((a,b) => a.fromCents-b.fromCents).map(t => <li key={t.fromCents} className="flex flex-wrap justify-between gap-1"><span>{brl(t.fromCents)} {t.upToCents === null ? 'ou mais' : `até menos de ${brl(t.upToCents)}`}</span><strong>{brl(t.monthlyFeeCents)}</strong></li>)}</ul>}
        {terms.model !== 'fixed' && terms.tiers.length > 0 && <p>Canais elegíveis: {rule.includedOrigins.map(o=>channels[o]).join(', ')}{rule.originSemantics !== 'independent' && rule.includedOrigins.includes('marketplace') ? ' (inclui iFood e 99Food na regra legada)' : ''}.</p>}
        {terms.model !== 'free' && terms.usageRules.map(u => <p key={u.metric}>{metrics[u.metric]}: {u.includedQuantity} incluídos; {brl(u.unitOverageCents)} por unidade excedente.</p>)}
        {terms.addOns.map(a => <p key={a.code}>{a.name}: + {brl(a.monthlyFeeCents)}/mês</p>)}
        <p>Comissões de pagamento e outros serviços externos não fazem parte da simulação de mensalidade.</p>
      </div>
    </details>
  </article>;
}

function Simulator({ plan, signup }: { plan: PublicCommercialPlan; signup: string }) {
  const [sales, setSales] = useState<Partial<Record<OrderOriginForRevenue, Partial<Record<MoneyField, string>>>>>({});
  const [usage, setUsage] = useState<Partial<Record<UsageMetric, string>>>({});
  const [extras, setExtras] = useState<string[]>([]);
  const [result, setResult] = useState<{ total: number; eligible: number } | null>(null);
  const [error, setError] = useState('');
  const rule = plan.terms.eligibleRevenueRule ?? DEFAULT_ELIGIBLE_REVENUE_RULE;
  function calculate(e: React.FormEvent) {
    e.preventDefault(); setError(''); setResult(null);
    try {
      if (plan.terms.model !== 'free' && plan.terms.usageRules.some(u => u.metric === 'pix_charges')) throw new Error('Este plano exige conciliação das cobranças Pix. Consulte as condições comerciais antes de contratar.');
      const rows = (Object.keys(channels) as OrderOriginForRevenue[]).map(origin => {
        const amount = (key: MoneyField) => cents(sales[origin]?.[key] ?? '');
        const subtotalCents = amount('subtotalCents');
        const deliveryFeeCents = amount('deliveryFeeCents');
        const discountCents = amount('discountCents');
        const serviceFeeCents = amount('serviceFeeCents');
        const refundedCents = amount('refundedCents');
        const paymentFeeCents = amount('paymentFeeCents');
        const gross = subtotalCents + deliveryFeeCents + serviceFeeCents;
        if (discountCents > gross || refundedCents > gross - discountCents || paymentFeeCents > gross - discountCents) throw new Error('Verifique descontos, taxas e estornos: não podem superar as vendas do canal.');
        return { orderId: origin, storeId: 'simulacao', origin, status: 'delivered' as const, subtotalCents, deliveryFeeCents, discountCents, serviceFeeCents, refundedCents, paymentFeeCents, totalCents: gross - discountCents, hasAuthoritativePaymentTimestamp: true };
      }).filter(row => row.totalCents > 0 || row.subtotalCents > 0);
      const counts: Partial<Record<UsageMetric, number>> = {};
      for (const u of plan.terms.model === 'free' ? [] : plan.terms.usageRules) {
        const raw = usage[u.metric] ?? '';
        if (!/^\d{1,8}$/.test(raw) || Number(raw) > 10_000_000) throw new Error('Informe todas as quantidades de uso entre 0 e 10 milhões.');
        counts[u.metric] = Number(raw);
      }
      const eligible = computeDetailedEligibleRevenue(rows, rule).eligibleCents;
      setResult({ total: estimate(plan, eligible, extras, counts).subtotalCents, eligible });
    } catch (err) { setError(err instanceof Error ? err.message : 'Não foi possível simular.'); }
  }
  return <form onSubmit={calculate} className="grid gap-8 lg:grid-cols-[1.4fr_1fr]">
    <div className="space-y-5">
      {plan.terms.tiers.length > 1 && <>
        <p className="text-sm text-stone-600">Informe o faturamento mensal de produtos por canal, sem duplicar vendas. A simulação considera pedidos entregues e pagamentos confirmados; valores adicionais não informados são zero. Estornos e taxas são estimados por canal, não conciliados por pedido.</p>
        <div className="grid sm:grid-cols-2 gap-3">
          {(Object.keys(channels) as OrderOriginForRevenue[]).map(origin => <label className="text-sm font-medium" key={origin}>{channels[origin]} (R$)
            <input inputMode="decimal" placeholder="0,00" value={sales[origin]?.subtotalCents ?? ''} onChange={e => { setSales(s => ({...s, [origin]: {...s[origin], subtotalCents: e.target.value}})); setResult(null); }} className="commercial-input" />
          </label>)}
        </div>
        <details className="text-sm"><summary className="cursor-pointer font-semibold">Ajustar fretes, descontos, taxas e estornos por canal</summary>
          <div className="mt-3 space-y-4">{(Object.keys(channels) as OrderOriginForRevenue[]).map(origin => <fieldset key={origin} className="rounded-xl border p-3"><legend className="px-2 font-medium">{channels[origin]}</legend><div className="grid grid-cols-2 gap-3">{moneyFields.slice(1).map(([key,label]) => <label key={key}>{label} (R$)<input inputMode="decimal" placeholder="0,00" value={sales[origin]?.[key] ?? ''} onChange={e=>{setSales(s=>({...s,[origin]:{...s[origin],[key]:e.target.value}}));setResult(null);}} className="commercial-input"/></label>)}</div></fieldset>)}</div>
        </details>
      </>}
      {plan.terms.model !== 'free' && plan.terms.usageRules.map(rule => <label key={rule.metric} className="block text-sm font-medium">{metrics[rule.metric]} no mês (incluídos: {rule.includedQuantity})<input type="number" min="0" max="10000000" step="1" required value={usage[rule.metric] ?? ''} onChange={e=>{setUsage(s=>({...s,[rule.metric]:e.target.value}));setResult(null);}} className="commercial-input"/></label>)}
      {plan.terms.addOns.length > 0 && <fieldset className="space-y-2"><legend className="font-semibold mb-2">Adicionais opcionais</legend>{plan.terms.addOns.map(a=><label key={a.code} className="flex gap-2 items-center text-sm"><input type="checkbox" checked={extras.includes(a.code)} onChange={e=>{setExtras(s=>e.target.checked?[...s,a.code]:s.filter(x=>x!==a.code));setResult(null);}} />{a.name} · {brl(a.monthlyFeeCents)}/mês</label>)}</fieldset>}
      <button className="commercial-primary w-full sm:w-auto" type="submit">Calcular mensalidade</button>
      {error && <p role="alert" className="text-red-800 text-sm">{error}</p>}
    </div>
    <div className="rounded-2xl bg-stone-100 p-6 self-start" aria-live="polite">
      <p className="font-semibold">{plan.name}</p><p className="mt-4 text-sm text-stone-600">Mensalidade estimada</p>
      <p className="mt-1 font-extrabold text-4xl tracking-tight">{result ? brl(result.total) : '—'}</p>
      {result && plan.terms.tiers.length > 1 && <p className="mt-2 text-sm">Faturamento elegível: {brl(result.eligible)}</p>}
      <p className="mt-4 text-sm text-stone-600 leading-relaxed">Estimativa informativa, sem contratação ou cobrança. O valor final segue as condições vigentes e o uso real. Não inclui tarifas externas ou comissões de pagamento.</p>
      <a href={signup} className="commercial-primary mt-5 w-full">Criar minha conta <ArrowRight size={18}/></a>
    </div>
  </form>;
}

export function CommercialPlans({ plans, unavailable, signup }: { plans: PublicCommercialPlan[]; unavailable: boolean; signup: string }) {
  const [selected, setSelected] = useState(plans[0]?.terms.planCode ?? '');
  const plan = plans.find(p => p.terms.planCode === selected);
  return <section id="planos" className="commercial-section">
    <div className="commercial-center"><p className="commercial-kicker">Planos e preços</p><h2>Escolha como crescer com o PedeHub.</h2><p>Consulte as condições vigentes e entenda sua mensalidade antes de contratar.</p></div>
    {plans.length === 0 ? <div className="mx-auto max-w-xl rounded-2xl border p-7 text-center"><Info className="mx-auto mb-3 text-orange-800"/><h3 className="font-bold text-lg">{unavailable ? 'Não foi possível consultar os planos agora.' : 'Ainda não há planos públicos disponíveis.'}</h3><p className="mt-2 text-sm text-stone-600">Você pode conhecer a plataforma e criar sua conta. Consulte os preços novamente antes de contratar.</p>{unavailable && <button type="button" className="commercial-secondary mt-4" onClick={()=>window.location.reload()}>Consultar novamente</button>}</div> : <>
      <div className={plans.length === 1 ? "grid gap-5 lg:grid-cols-[minmax(260px,360px)_minmax(0,1fr)] lg:items-start" : ""}>
      <div className={plans.length === 1 ? "min-w-0" : "grid gap-5 sm:grid-cols-2 lg:grid-cols-3"}>{plans.map(p=><PlanCard key={p.terms.planCode} plan={p} onSimulate={()=>{setSelected(p.terms.planCode); document.getElementById('simulador')?.scrollIntoView({block:'start'}); document.getElementById('commercial-plan')?.focus({preventScroll:true});}}/>)}</div>
      <div id="simulador" className={`min-w-0 rounded-3xl border border-stone-200 bg-white p-5 sm:p-8 scroll-mt-24 ${plans.length === 1 ? "mt-5 lg:mt-0" : "mt-10"}`}>
        <h3 className="text-2xl font-bold flex items-center gap-2"><Calculator className="text-orange-800"/> Simule seu plano</h3>
        <label className="block max-w-md my-5 text-sm font-medium" htmlFor="commercial-plan">Plano<select id="commercial-plan" className="commercial-input" value={selected} onChange={e=>setSelected(e.target.value)}>{plans.map(p=><option key={p.terms.planCode} value={p.terms.planCode}>{p.name}</option>)}</select></label>
        {plan && <Simulator key={plan.terms.planCode} plan={plan} signup={signup}/>}
      </div>
      </div>
    </>}
  </section>;
}

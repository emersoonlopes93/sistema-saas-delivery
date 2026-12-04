'use client';

import * as React from 'react';
import { Info, Plus, TrendingUp } from 'lucide-react';
import type { ConversionOverviewResponse, ConversionRuleView } from '@saas/contracts';
import { formatCurrencyCentsBRL } from '@saas/utils';
import { Permissions } from '@saas/permissions';
import { Button, Input } from '@saas/ui';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { ConversionRuleModal } from '@/components/conversion/conversion-rule-modal';
import { apiClient } from '@/lib/api-client';

const KIND_LABEL: Record<string, string> = {
  upsell: 'Upsell',
  cross_sell: 'Cross-sell',
};
const PLACEMENT_LABEL: Record<string, string> = {
  product_detail: 'Detalhe do produto',
  post_add: 'Pós-adição',
  cart: 'Carrinho',
};

export default function ConversionPage() {
  const { storeId, stores, catalogEnabled, loading: contextLoading, error: contextError, can } = useMerchantAdmin();
  const activeStore = stores.find((s) => s.id === storeId);

  const [days, setDays] = React.useState(30);
  const [search, setSearch] = React.useState('');
  const [overview, setOverview] = React.useState<ConversionOverviewResponse | null>(null);
  const [rules, setRules] = React.useState<ConversionRuleView[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [loadedStoreId, setLoadedStoreId] = React.useState('');
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const reqSeq = React.useRef(0);

  const [ruleModal, setRuleModal] = React.useState<{ open: boolean; rule: ConversionRuleView | null }>({
    open: false,
    rule: null,
  });

  const canGlobal = can(Permissions.CATALOG_COMMERCIAL_MANAGE);
  const canStore = can(Permissions.CATALOG_STORE_COMMERCIAL_MANAGE);

  const load = React.useCallback(async () => {
    const seq = ++reqSeq.current;
    setError('');
    try {
      const [ovRes, rulesRes] = await Promise.all([
        apiClient<ConversionOverviewResponse>(`/conversion/overview?days=${days}`),
        apiClient<{ items: ConversionRuleView[] }>('/conversion/rules'),
      ]);
      if (seq !== reqSeq.current) return;
      setOverview(ovRes);
      setRules(rulesRes.items ?? []);
      setLoadedStoreId(storeId);
    } catch (err) {
      if (seq === reqSeq.current) setError(err instanceof Error ? err.message : 'Falha ao carregar indicadores de conversão.');
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, [storeId, days]);

  React.useEffect(() => {
    setLoading(true);
    setOverview(null);
    setRules([]);
  }, [storeId]);

  React.useEffect(() => {
    if (!contextLoading && catalogEnabled && can(Permissions.CATALOG_VIEW) && storeId) {
      void load();
    }
  }, [contextLoading, catalogEnabled, can, storeId, load]);

  async function setRuleStatus(rule: ConversionRuleView, status: 'active' | 'paused' | 'archived') {
    if (busyId) return;
    if (status === 'archived' && !window.confirm(`Arquivar a regra "${rule.name}"?`)) return;
    setBusyId(rule.id);
    setError('');
    try {
      await apiClient(`/conversion/rules/${rule.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ expectedRevision: rule.revision, status }),
      });
      setNotice('Regra atualizada.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao atualizar status da regra.');
    } finally {
      setBusyId(null);
    }
  }

  async function toggleStoreRule(rule: ConversionRuleView) {
    if (busyId) return;
    setBusyId(rule.id);
    setError('');
    try {
      await apiClient(`/conversion/rules/${rule.id}/store-applicability`, {
        method: 'PUT',
        body: JSON.stringify({ applies: !rule.appliesToStore }),
      });
      setNotice(!rule.appliesToStore ? 'Regra habilitada nesta loja.' : 'Regra removida desta loja.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao atualizar aplicabilidade na unidade.');
    } finally {
      setBusyId(null);
    }
  }

  const filteredRules = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rules;
    return rules.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        (r.targetProductName ?? '').toLowerCase().includes(q) ||
        (r.triggerProductName ?? '').toLowerCase().includes(q),
    );
  }, [rules, search]);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Conversão & Receita"
        title="Central de Conversão, Upsell e Cross-sell"
        description={`Indicadores reais da vitrine pública, funil e regras por contexto para ${activeStore?.name || 'a loja ativa'}.`}
        action={
          !contextLoading && catalogEnabled && storeId ? (
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Período de análise"
                className="h-10 rounded-lg border border-input bg-background px-3 text-sm text-foreground"
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
              >
                <option value={7}>Últimos 7 dias</option>
                <option value={14}>Últimos 14 dias</option>
                <option value={30}>Últimos 30 dias</option>
                <option value={60}>Últimos 60 dias</option>
                <option value={90}>Últimos 90 dias</option>
              </select>
              {canGlobal && (
                <Button onClick={() => setRuleModal({ open: true, rule: null })} className="gap-2">
                  <Plus className="h-4 w-4" /> Nova regra
                </Button>
              )}
            </div>
          ) : undefined
        }
      />

      {(error || contextError) && (
        <p role="alert" className="rounded-xl border border-destructive/20 bg-destructive/5 p-4 text-sm text-destructive">
          {error || contextError}
        </p>
      )}
      {notice && <p role="status" className="text-sm text-primary">{notice}</p>}

      {!contextLoading && catalogEnabled && can(Permissions.CATALOG_VIEW) && !!storeId && (
        loading || loadedStoreId !== storeId || !overview ? (
          <p className="py-10 text-center text-sm text-muted-foreground">Calculando indicadores de conversão...</p>
        ) : (
          <>
            <div className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/30 p-3.5 text-xs text-muted-foreground">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <span>
                {overview.revenueAttributionNotice} Janela de fechamento de abandono: {overview.period.inactivityWindowMinutes} min de inatividade.
              </span>
            </div>

            {/* KPIs principais */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
                <p className="text-xs text-muted-foreground">Conversão de sessões</p>
                <p className="mt-1 text-2xl font-bold">{overview.sessions.conversionRatePct.toFixed(2)}%</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {overview.sessions.sessionsWithConfirmedOrder} de {overview.sessions.eligibleSessions} sessões elegíveis
                </p>
              </div>
              <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
                <p className="text-xs text-muted-foreground">Pedidos por sessão</p>
                <p className="mt-1 text-2xl font-bold">{overview.sessions.ordersPerSession.toFixed(2)}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {overview.sessions.sessionConfirmedOrders} pedidos em sessão · {overview.orders.storefrontValidOrders} válidos na vitrine
                </p>
              </div>
              <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
                <p className="text-xs text-muted-foreground">Ticket médio (vitrine líquida)</p>
                <p className="mt-1 text-2xl font-bold">{formatCurrencyCentsBRL(overview.orders.averageTicketCents)}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Receita líquida: {formatCurrencyCentsBRL(overview.orders.storefrontNetRevenueCents)}
                </p>
              </div>
              <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
                <p className="text-xs text-muted-foreground">Receita atribuída líquida</p>
                <p className="mt-1 text-2xl font-bold">{formatCurrencyCentsBRL(overview.attribution.attributedNetCents)}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {overview.attribution.attributedItems} itens em {overview.attribution.attributedOrders} pedidos · Bruto{' '}
                  {formatCurrencyCentsBRL(overview.attribution.attributedGrossCents)}
                </p>
              </div>
              <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
                <p className="text-xs text-muted-foreground">Abandono de carrinho</p>
                <p className="mt-1 text-2xl font-bold">{overview.sessions.cartAbandonmentRatePct.toFixed(2)}%</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {overview.sessions.abandonedCartSessions}/{overview.sessions.closedCartSessions} fechadas ({overview.sessions.openCartSessions} em aberto)
                </p>
              </div>
              <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
                <p className="text-xs text-muted-foreground">Abandono de checkout</p>
                <p className="mt-1 text-2xl font-bold">{overview.sessions.checkoutAbandonmentRatePct.toFixed(2)}%</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {overview.sessions.abandonedCheckoutSessions}/{overview.sessions.closedCheckoutSessions} fechadas ({overview.sessions.openCheckoutSessions} em aberto)
                </p>
              </div>
              <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
                <p className="text-xs text-muted-foreground">Combos vendidos</p>
                <p className="mt-1 text-2xl font-bold">{overview.combos.unitsSold} un.</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Líquido {formatCurrencyCentsBRL(overview.combos.netRevenueCents)}
                </p>
              </div>
              <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
                <p className="text-xs text-muted-foreground">Origem das recomendações</p>
                <p className="mt-1 text-sm font-semibold">
                  Regras manuais: {formatCurrencyCentsBRL(overview.attribution.manualRuleNetCents)}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Co-compra real: {formatCurrencyCentsBRL(overview.attribution.coPurchaseNetCents)} · Cancel/estornados:{' '}
                  {overview.attribution.canceledOrRefundedItems}
                </p>
              </div>
            </div>

            {/* Funil */}
            <section className="rounded-2xl border border-border bg-card p-5 shadow-sm">
              <h2 className="mb-3 flex items-center gap-2 text-base font-semibold">
                <TrendingUp className="h-4 w-4 text-primary" /> Funil da vitrine pública
              </h2>
              <div className="grid grid-cols-2 gap-3 text-center sm:grid-cols-3 lg:grid-cols-9">
                {[
                  ['Vitrines', overview.funnel.showcaseViews],
                  ['Produtos', overview.funnel.productViews],
                  ['Impressões Rec.', overview.funnel.recommendationImpressions],
                  ['Cliques Rec.', overview.funnel.recommendationClicks],
                  ['Aceites Rec.', overview.funnel.recommendationAccepts],
                  ['Adições', overview.funnel.cartAdds],
                  ['Remoções', overview.funnel.cartRemoves],
                  ['Início Checkout', overview.funnel.checkoutStarts],
                  ['Confirmados', overview.funnel.confirmedOrders],
                ].map(([label, val]) => (
                  <div key={label as string} className="rounded-xl border border-border bg-muted/20 p-3">
                    <p className="text-xs text-muted-foreground">{label as string}</p>
                    <p className="mt-1 text-lg font-bold">{val as number}</p>
                  </div>
                ))}
              </div>
            </section>

            {/* Desempenho por regra */}
            <section className="rounded-2xl border border-border bg-card shadow-sm">
              <div className="border-b border-border px-5 py-4">
                <h2 className="text-base font-semibold">Desempenho por regra na loja</h2>
              </div>
              {overview.rulePerformance.length === 0 ? (
                <p className="p-6 text-sm text-muted-foreground">Sem eventos ou atribuições registradas para regras nesta loja no período.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-border bg-muted/30 text-xs text-muted-foreground">
                      <tr>
                        <th className="px-4 py-3">Regra</th>
                        <th className="px-4 py-3">Tipo</th>
                        <th className="px-4 py-3">Impr.</th>
                        <th className="px-4 py-3">Cliques (CTR)</th>
                        <th className="px-4 py-3">Aceites</th>
                        <th className="px-4 py-3">Itens / Pedidos</th>
                        <th className="px-4 py-3 text-right">Receita atribuída (líq.)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {overview.rulePerformance.map((rp) => (
                        <tr key={rp.ruleId}>
                          <td className="px-4 py-3 font-medium">{rp.ruleName}</td>
                          <td className="px-4 py-3 text-xs text-muted-foreground">
                            {KIND_LABEL[rp.kind]} · {PLACEMENT_LABEL[rp.placement]}
                          </td>
                          <td className="px-4 py-3">{rp.impressions}</td>
                          <td className="px-4 py-3">
                            {rp.clicks} ({rp.clickThroughRatePct.toFixed(1)}%)
                          </td>
                          <td className="px-4 py-3">
                            {rp.accepts} ({rp.acceptRatePct.toFixed(1)}%)
                          </td>
                          <td className="px-4 py-3">
                            {rp.attributedItems} / {rp.attributedOrders}
                          </td>
                          <td className="px-4 py-3 text-right font-semibold">
                            {formatCurrencyCentsBRL(rp.attributedNetCents)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Gestão de regras */}
            <section className="rounded-2xl border border-border bg-card shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4">
                <div>
                  <h2 className="text-base font-semibold">Regras configuradas</h2>
                  <p className="text-xs text-muted-foreground">Todas as ações de criação e edição abrem em modal.</p>
                </div>
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filtrar regras..."
                  className="h-9 max-w-xs"
                />
              </div>
              {filteredRules.length === 0 ? (
                <p className="p-6 text-sm text-muted-foreground">Nenhuma regra cadastrada.</p>
              ) : (
                <div className="divide-y divide-border">
                  {filteredRules.map((rule) => (
                    <div key={rule.id} className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold">{rule.name}</span>
                          <span className="rounded-full bg-muted px-2 py-0.5 text-xs">{KIND_LABEL[rule.kind]}</span>
                          <span className="rounded-full bg-muted px-2 py-0.5 text-xs">{PLACEMENT_LABEL[rule.placement]}</span>
                          <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-semibold text-primary">
                            {rule.status}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          Alvo: <strong>{rule.targetProductName || rule.targetProductId}</strong>
                          {rule.triggerProductName && ` · Gatilho: ${rule.triggerProductName}`}
                          {rule.triggerCategoryName && ` · Categoria: ${rule.triggerCategoryName}`}
                          {` · Modo: ${rule.actionMode === 'replace' ? 'Substituir (upgrade)' : 'Adicionar'}`}
                          {` · Unidade: ${rule.appliesToStore ? 'Ativa nesta loja' : 'Desvinculada'}`}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {canStore && rule.status !== 'archived' && (
                          <Button
                            size="sm"
                            variant={rule.appliesToStore ? 'outline' : 'secondary'}
                            disabled={busyId === rule.id}
                            onClick={() => void toggleStoreRule(rule)}
                          >
                            {rule.appliesToStore ? 'Remover da loja' : 'Aplicar na loja'}
                          </Button>
                        )}
                        {canGlobal && rule.status !== 'archived' && (
                          <>
                            <Button size="sm" variant="outline" onClick={() => setRuleModal({ open: true, rule })}>
                              Editar
                            </Button>
                            {rule.status === 'active' ? (
                              <Button size="sm" variant="outline" disabled={busyId === rule.id} onClick={() => void setRuleStatus(rule, 'paused')}>
                                Pausar
                              </Button>
                            ) : (
                              <Button size="sm" variant="outline" disabled={busyId === rule.id} onClick={() => void setRuleStatus(rule, 'active')}>
                                Ativar
                              </Button>
                            )}
                            <Button size="sm" variant="ghost" disabled={busyId === rule.id} onClick={() => void setRuleStatus(rule, 'archived')}>
                              Arquivar
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )
      )}

      {storeId && (
        <ConversionRuleModal
          open={ruleModal.open}
          onOpenChange={(next) => { if (!next) setRuleModal({ open: false, rule: null }); }}
          storeId={storeId}
          stores={stores}
          rule={ruleModal.rule}
          onSaved={load}
        />
      )}
    </div>
  );
}

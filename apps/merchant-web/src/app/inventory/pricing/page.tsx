'use client';

import * as React from 'react';
import {
  AlertTriangle,
  BarChart3,
  Calculator,
  Download,
  ExternalLink,
  GitCompare,
  Link2,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
  ModalForm,
} from '@saas/ui';
import { Permissions } from '@saas/permissions';
import type {
  PricingCatalogStatus,
  PricingChannel,
  PricingCostReferenceMode,
} from '@saas/contracts';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';
import {
  CHANNEL_LABELS,
  COST_REF_LABELS,
  STATUS_META,
  formatBpsPercent,
  formatMoneyCents,
  type ChannelProfileDto,
  type PricingCatalogItemDto,
  type PricingCatalogResponse,
  type PricingCompareResponse,
  type PricingMappingsCoverageResponse,
  type PricingOverviewResponse,
  type PricingSimulationRecord,
} from './pricing-types';
import { PricingProfilesTab } from './pricing-profiles-tab';
import { PricingSimulatorTab } from './pricing-simulator-tab';

type PricingTab = 'overview' | 'catalog' | 'simulator' | 'compare' | 'profiles' | 'mappings';

export default function InventoryPricingPage() {
  const { tenantId, storeId, inventoryEnabled, can } = useMerchantAdmin();
  const canView = inventoryEnabled && can(Permissions.INVENTORY_VIEW);
  const canManage = inventoryEnabled && can(Permissions.INVENTORY_MANAGE);
  const canApplyPrice = canView && can(Permissions.CATALOG_UPDATE);
  const canGlobalCommercial = can(Permissions.CATALOG_COMMERCIAL_MANAGE);

  const [tab, setTab] = React.useState<PricingTab>('overview');
  const [channel, setChannel] = React.useState<PricingChannel>('storefront');
  const [costRefMode, setCostRefMode] = React.useState<PricingCostReferenceMode>('store_average_cost');
  const [statusFilter, setStatusFilter] = React.useState<'all' | PricingCatalogStatus>('all');
  const [search, setSearch] = React.useState('');
  const [offset, setOffset] = React.useState(0);
  const limit = 25;

  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [feedback, setFeedback] = React.useState('');

  const [overview, setOverview] = React.useState<PricingOverviewResponse | null>(null);
  const [recentSimulations, setRecentSimulations] = React.useState<PricingSimulationRecord[]>([]);
  const [profiles, setProfiles] = React.useState<ChannelProfileDto[]>([]);
  const [catalog, setCatalog] = React.useState<PricingCatalogResponse | null>(null);
  const [mappings, setMappings] = React.useState<PricingMappingsCoverageResponse | null>(null);

  // Compare tab state
  const [compareProductId, setCompareProductId] = React.useState<string>('');
  const [compareVariantId, setCompareVariantId] = React.useState<string | null>(null);
  const [compareData, setCompareData] = React.useState<PricingCompareResponse | null>(null);
  const [compareLoading, setCompareLoading] = React.useState(false);

  // Simulator deep-link state
  const [simSeed, setSimSeed] = React.useState<{ productId: string; variantId: string | null } | null>(null);

  // Product extra settings modal
  const [settingsItem, setSettingsItem] = React.useState<PricingCatalogItemDto | null>(null);
  const [settingsSaving, setSettingsSaving] = React.useState(false);
  const [extraPackReais, setExtraPackReais] = React.useState('0');
  const [estLossPct, setEstLossPct] = React.useState('0');
  const [otherVarReais, setOtherVarReais] = React.useState('0');
  const [packInRecipe, setPackInRecipe] = React.useState(false);
  const [lossInYield, setLossInYield] = React.useState(false);
  const [targetOverridePct, setTargetOverridePct] = React.useState('');

  // Voluntary apply price modal
  const [applyTarget, setApplyTarget] = React.useState<{
    item: PricingCatalogItemDto;
    newPriceReais: string;
    scope: 'store_override' | 'tenant_global';
    confirmGlobal: boolean;
    reason: string;
  } | null>(null);
  const [applySaving, setApplySaving] = React.useState(false);

  const loadCore = React.useCallback(async () => {
    if (!tenantId || !storeId || !canView) return;
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({
        channel,
        costReferenceMode: costRefMode,
        limit: String(limit),
        offset: String(offset),
      });
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (search.trim()) qs.set('search', search.trim());

      const [ov, profRes, catRes, mapRes, simRes] = await Promise.all([
        apiClient<PricingOverviewResponse>(`/inventory/pricing/overview?channel=${channel}`, { tenantId, storeId }),
        apiClient<{ items: ChannelProfileDto[] }>('/inventory/pricing/profiles', { tenantId, storeId }),
        apiClient<PricingCatalogResponse>(`/inventory/pricing/catalog?${qs.toString()}`, { tenantId, storeId }),
        apiClient<PricingMappingsCoverageResponse>('/inventory/pricing/mappings', { tenantId, storeId }),
        apiClient<{ items: PricingSimulationRecord[] }>('/inventory/pricing/simulations?limit=10', { tenantId, storeId }),
      ]);
      setOverview(ov);
      setProfiles(profRes.items ?? []);
      setCatalog(catRes);
      setMappings(mapRes);
      setRecentSimulations(simRes.items ?? []);

      if (!compareProductId && catRes.items.length > 0) {
        const first = catRes.items[0]!;
        setCompareProductId(first.productId);
        setCompareVariantId(first.variantId);
      }
    } catch (err: any) {
      setError(err?.message || 'Erro ao carregar a Central de Precificação.');
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId, canView, channel, costRefMode, statusFilter, search, offset, compareProductId]);

  React.useEffect(() => {
    void loadCore();
  }, [loadCore]);

  const loadComparison = React.useCallback(async () => {
    if (!tenantId || !storeId || !compareProductId) return;
    setCompareLoading(true);
    try {
      const qs = new URLSearchParams({ costReferenceMode: costRefMode });
      if (compareVariantId) qs.set('variantId', compareVariantId);
      const res = await apiClient<PricingCompareResponse>(
        `/inventory/pricing/compare/${compareProductId}?${qs.toString()}`,
        { tenantId, storeId },
      );
      setCompareData(res);
    } catch (err: any) {
      setError(err?.message || 'Erro ao comparar canais.');
    } finally {
      setCompareLoading(false);
    }
  }, [tenantId, storeId, compareProductId, compareVariantId, costRefMode]);

  React.useEffect(() => {
    if (tab === 'compare' && compareProductId) {
      void loadComparison();
    }
  }, [tab, compareProductId, loadComparison]);

  const openExtraSettings = (item: PricingCatalogItemDto) => {
    setSettingsItem(item);
    setExtraPackReais(((item.productSettings?.extraPackagingCents ?? 0) / 100).toFixed(2));
    setEstLossPct(((item.productSettings?.estimatedLossBps ?? 0) / 100).toFixed(1));
    setOtherVarReais(((item.productSettings?.otherVariableUnitCents ?? 0) / 100).toFixed(2));
    setPackInRecipe(Boolean(item.productSettings?.packagingAlreadyInRecipe || item.hasPackagingInRecipe));
    setLossInYield(Boolean(item.productSettings?.lossAlreadyInYield));
    setTargetOverridePct(
      item.productSettings?.targetMarginOverrideBps !== null && item.productSettings?.targetMarginOverrideBps !== undefined
        ? String(item.productSettings.targetMarginOverrideBps / 100)
        : '',
    );
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settingsItem || !tenantId || !storeId) return;
    setSettingsSaving(true);
    setError('');
    try {
      await apiClient('/inventory/pricing/product-settings', {
        method: 'PUT',
        tenantId,
        storeId,
        body: JSON.stringify({
          productId: settingsItem.productId,
          variantId: settingsItem.variantId ?? null,
          extraPackagingCents: packInRecipe ? 0 : Math.max(0, Math.round(Number(extraPackReais.replace(',', '.')) * 100) || 0),
          estimatedLossBps: lossInYield ? 0 : Math.max(0, Math.round(Number(estLossPct.replace(',', '.')) * 100) || 0),
          otherVariableUnitCents: Math.max(0, Math.round(Number(otherVarReais.replace(',', '.')) * 100) || 0),
          packagingAlreadyInRecipe: packInRecipe,
          lossAlreadyInYield: lossInYield,
          targetMarginOverrideBps: targetOverridePct.trim()
            ? Math.round(Number(targetOverridePct.replace(',', '.')) * 100)
            : null,
        }),
      });
      setSettingsItem(null);
      setFeedback('Custos adicionais do item salvos para esta loja.');
      await loadCore();
    } catch (err: any) {
      setError(err?.message || 'Erro ao salvar custos adicionais.');
    } finally {
      setSettingsSaving(false);
    }
  };

  const openApplyModal = (item: PricingCatalogItemDto, suggestedPriceCents: number) => {
    setApplyTarget({
      item,
      newPriceReais: (suggestedPriceCents / 100).toFixed(2),
      scope: 'store_override',
      confirmGlobal: false,
      reason: 'Ajuste voluntário via Central de Precificação',
    });
  };

  const handleConfirmApplyPrice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!applyTarget || !tenantId || !storeId) return;
    const newCents = Math.round(Number(applyTarget.newPriceReais.replace(',', '.')) * 100);
    if (!Number.isFinite(newCents) || newCents <= 0) {
      setError('Informe um preço válido maior que zero.');
      return;
    }
    setApplySaving(true);
    setError('');
    try {
      await apiClient('/inventory/pricing/apply-price', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          productId: applyTarget.item.productId,
          variantId: applyTarget.item.variantId ?? undefined,
          channel: channel === 'ifood' || channel === '99food' ? 'storefront' : channel,
          scope: applyTarget.scope,
          newPriceCents: newCents,
          expectedCurrentPriceCents: applyTarget.item.currentPriceCents ?? undefined,
          expectedVariantUpdatedAt: applyTarget.item.variantUpdatedAt ?? undefined,
          confirmTenantWideScope: applyTarget.confirmGlobal,
          reason: applyTarget.reason.trim() || undefined,
        }),
      });
      setApplyTarget(null);
      setFeedback('Preço aplicado ao catálogo local com registro auditável.');
      await loadCore();
    } catch (err: any) {
      setError(err?.message || 'Não foi possível aplicar o preço.');
    } finally {
      setApplySaving(false);
    }
  };

  const exportCsv = () => {
    if (!catalog?.items.length) return;
    const header = [
      'Produto',
      'Variante',
      'Canal',
      'Status',
      'Preco Atual (R$)',
      'Custo Direto (R$)',
      'Equilibrio (R$)',
      'Sugerido (R$)',
      'Margem Atual (%)',
    ];
    const rows = catalog.items.map((it) => [
      `"${it.productName.replace(/"/g, '""')}"`,
      `"${(it.variantName ?? '').replace(/"/g, '""')}"`,
      CHANNEL_LABELS[channel],
      STATUS_META[it.status].label,
      it.currentPriceCents !== null ? (it.currentPriceCents / 100).toFixed(2) : '',
      it.directCostCents !== null ? (it.directCostCents / 100).toFixed(2) : '',
      it.breakEvenPriceCents !== null && it.breakEvenPriceCents !== undefined
        ? (it.breakEvenPriceCents / 100).toFixed(2)
        : '',
      it.suggestedPriceCents !== null && it.suggestedPriceCents !== undefined
        ? (it.suggestedPriceCents / 100).toFixed(2)
        : '',
      it.currentMarginPercent !== null && it.currentMarginPercent !== undefined
        ? it.currentMarginPercent.toFixed(2)
        : '',
    ]);
    const csv = [header.join(';'), ...rows.map((r) => r.join(';'))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `precificacao-${channel}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!canView) {
    return (
      <EmptyState
        title="Acesso restrito"
        description="Habilite o módulo de Estoque e a permissão de visualização de estoque para acessar a Central de Precificação Inteligente."
      />
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Central de Precificação Inteligente & CMV"
        description="Custos reais das fichas técnicas por loja, perfis de taxas por canal, preço de equilíbrio, simulação de margens e aplicação voluntária segura."
        action={
          <div className="flex flex-wrap gap-2">
            <a
              href="/finance/profitability"
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-medium text-foreground hover:bg-muted"
            >
              <BarChart3 className="h-3.5 w-3.5" /> CMV Histórico &amp; Rentabilidade
            </a>
            <Button variant="secondary" size="sm" onClick={() => void loadCore()}>
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" /> Atualizar
            </Button>
          </div>
        }
      />

      {error && <ErrorState message={error} onRetry={() => void loadCore()} />}
      {feedback && (
        <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-700 dark:text-emerald-300">
          {feedback}
        </div>
      )}

      {/* Barra de abas */}
      <div className="flex flex-wrap gap-2 border-b border-border pb-3">
        {(
          [
            { id: 'overview', label: 'Visão geral', icon: BarChart3 },
            { id: 'catalog', label: 'Rentabilidade estimada', icon: Sparkles },
            { id: 'simulator', label: 'Simulador', icon: Calculator },
            { id: 'compare', label: 'Comparação por canal', icon: GitCompare },
            { id: 'profiles', label: `Perfis de taxas (${profiles.length})`, icon: SlidersHorizontal },
            { id: 'mappings', label: 'Mapeamento externo', icon: Link2 },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              data-testid={`pricing-tab-${item.id}`}
              onClick={() => setTab(item.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors ${
                active
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              <Icon className="h-4 w-4" />
              {item.label}
            </button>
          );
        })}
      </div>

      {loading && !overview ? (
        <LoadingState message="Calculando custos das fichas técnicas da loja..." />
      ) : (
        <>
          {/* ABA 1: VISÃO GERAL */}
          {tab === 'overview' && overview && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-xs font-medium text-muted-foreground">Canal de referência:</span>
                <select
                  data-testid="overview-channel-select"
                  className="h-9 rounded-md border border-border bg-background px-2.5 text-sm"
                  value={channel}
                  onChange={(e) => {
                    setOffset(0);
                    setChannel(e.target.value as PricingChannel);
                  }}
                >
                  {Object.entries(CHANNEL_LABELS).map(([k, lbl]) => (
                    <option key={k} value={k}>
                      {lbl}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <Card className="p-4">
                  <span className="text-xs text-muted-foreground">Itens saudáveis ({CHANNEL_LABELS[channel]})</span>
                  <p className="mt-1 text-2xl font-bold text-emerald-600 dark:text-emerald-400" data-testid="kpi-healthy">
                    {overview.statusCounts.margin_ok ?? 0}
                  </p>
                  <span className="text-[11px] text-muted-foreground">de {overview.totalAnalyzedProducts} itens avaliados</span>
                </Card>
                <Card className="p-4">
                  <span className="text-xs text-muted-foreground">Abaixo da meta / Margem negativa</span>
                  <p className="mt-1 text-2xl font-bold text-rose-600 dark:text-rose-400" data-testid="kpi-attention">
                    {(overview.statusCounts.below_target ?? 0) + (overview.statusCounts.negative_contribution ?? 0)}
                  </p>
                  <span className="text-[11px] text-muted-foreground">
                    {overview.statusCounts.negative_contribution ?? 0} negativos · {overview.statusCounts.below_target ?? 0} abaixo da meta
                  </span>
                </Card>
                <Card className="p-4">
                  <span className="text-xs text-muted-foreground">Sem ficha ou custo incompleto</span>
                  <p className="mt-1 text-2xl font-bold text-amber-600 dark:text-amber-400" data-testid="kpi-incomplete">
                    {(overview.statusCounts.missing_recipe ?? 0) + (overview.statusCounts.incomplete_cost ?? 0)}
                  </p>
                  <span className="text-[11px] text-muted-foreground">
                    {overview.statusCounts.missing_recipe ?? 0} sem ficha · {overview.statusCounts.incomplete_cost ?? 0} custo parcial
                  </span>
                </Card>
                <Card className="p-4">
                  <span className="text-xs text-muted-foreground">Perfis ativos / Externos sem ficha</span>
                  <p className="mt-1 text-2xl font-bold text-foreground">
                    {overview.activeProfilesCount} / {overview.mappingsWithoutRecipeCount}
                  </p>
                  <span className="text-[11px] text-muted-foreground">Perfis configurados · Mapeamentos pendentes</span>
                </Card>
              </div>

              <Card className="space-y-3 p-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-foreground">Simulações recentes salvas na loja</h3>
                  <Button size="sm" variant="outline" onClick={() => setTab('simulator')}>
                    Abrir simulador
                  </Button>
                </div>
                {recentSimulations.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    Nenhuma simulação persistida ainda. Use a aba Simulador para testar cenários e salvar histórico.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-border text-muted-foreground">
                          <th className="py-2 pr-3">Data</th>
                          <th className="py-2 px-3">Canal</th>
                          <th className="py-2 px-3">Modo</th>
                          <th className="py-2 px-3">Referência de custo</th>
                          <th className="py-2 pl-3">Resumo</th>
                        </tr>
                      </thead>
                      <tbody>
                        {recentSimulations.map((sim) => {
                          const p = sim.result_snapshot?.pricing ?? sim.result_snapshot?.basketPricing;
                          return (
                            <tr key={sim.id} className="border-b border-border/60">
                              <td className="py-2 pr-3 whitespace-nowrap">
                                {new Date(sim.created_at).toLocaleString('pt-BR')}
                              </td>
                              <td className="py-2 px-3">{CHANNEL_LABELS[sim.channel] ?? sim.channel}</td>
                              <td className="py-2 px-3">{sim.simulation_kind === 'basket' ? 'Cesta' : 'Unitária'}</td>
                              <td className="py-2 px-3">{sim.cost_reference_mode}</td>
                              <td className="py-2 pl-3">
                                Sugerido: {formatMoneyCents(p?.suggestedPriceCents)} · Margem:{' '}
                                {formatBpsPercent(p?.currentEvaluation?.contributionMarginBps)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            </div>
          )}

          {/* ABA 2: RENTABILIDADE ESTIMADA DO CATÁLOGO */}
          {tab === 'catalog' && catalog && (
            <div className="space-y-4">
              <div className="grid gap-3 rounded-xl border border-border bg-card p-3 sm:grid-cols-2 lg:grid-cols-5">
                <select
                  data-testid="catalog-channel-select"
                  className="h-9 rounded-md border border-border bg-background px-2 text-sm"
                  value={channel}
                  onChange={(e) => {
                    setOffset(0);
                    setChannel(e.target.value as PricingChannel);
                  }}
                >
                  {Object.entries(CHANNEL_LABELS).map(([k, lbl]) => (
                    <option key={k} value={k}>
                      {lbl}
                    </option>
                  ))}
                </select>
                <select
                  className="h-9 rounded-md border border-border bg-background px-2 text-sm"
                  value={costRefMode}
                  onChange={(e) => {
                    setOffset(0);
                    setCostRefMode(e.target.value as PricingCostReferenceMode);
                  }}
                >
                  <option value="store_average_cost">{COST_REF_LABELS.store_average_cost}</option>
                  <option value="latest_purchase_replacement">{COST_REF_LABELS.latest_purchase_replacement}</option>
                </select>
                <select
                  className="h-9 rounded-md border border-border bg-background px-2 text-sm"
                  value={statusFilter}
                  onChange={(e) => {
                    setOffset(0);
                    setStatusFilter(e.target.value as any);
                  }}
                >
                  <option value="all">Todos os status</option>
                  {Object.entries(STATUS_META).map(([k, meta]) => (
                    <option key={k} value={k}>
                      {meta.label}
                    </option>
                  ))}
                </select>
                <Input
                  placeholder="Buscar produto ou variante..."
                  value={search}
                  onChange={(e) => {
                    setOffset(0);
                    setSearch(e.target.value);
                  }}
                />
                <Button type="button" variant="outline" size="sm" onClick={exportCsv}>
                  <Download className="mr-1.5 h-4 w-4" /> Exportar CSV
                </Button>
              </div>

              {catalog.items.length === 0 ? (
                <EmptyState
                  title="Nenhum produto encontrado"
                  description="Ajuste os filtros ou cadastre produtos no catálogo para visualizar a análise de rentabilidade."
                />
              ) : (
                <Card className="overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-border bg-muted/40 text-muted-foreground">
                          <th className="px-3 py-2.5">Produto</th>
                          <th className="px-3 py-2.5">Status</th>
                          <th className="px-3 py-2.5">Preço atual</th>
                          <th className="px-3 py-2.5">Custo ficha</th>
                          <th className="px-3 py-2.5">Equilíbrio</th>
                          <th className="px-3 py-2.5">Sugerido</th>
                          <th className="px-3 py-2.5">Margem atual</th>
                          <th className="px-3 py-2.5 text-right">Ações</th>
                        </tr>
                      </thead>
                      <tbody>
                        {catalog.items.map((it) => {
                          const meta = STATUS_META[it.status];
                          const suggested = it.suggestedPriceCents ?? null;
                          return (
                            <tr
                              key={`${it.productId}:${it.variantId ?? ''}`}
                              className="border-b border-border/60 hover:bg-muted/20"
                              data-testid={`pricing-row-${it.productId}`}
                            >
                              <td className="px-3 py-2.5">
                                <div className="font-medium text-foreground">
                                  {it.productName}
                                  {it.variantName ? ` — ${it.variantName}` : ''}
                                </div>
                                <div className="text-[11px] text-muted-foreground">
                                  {it.categoryName ?? 'Sem categoria'}
                                  {it.priceScope === 'store_override' && ' · Preço próprio da loja'}
                                  {it.configurableWarning && (
                                    <span className="ml-1 text-sky-600 dark:text-sky-400">· Configurável</span>
                                  )}
                                </div>
                              </td>
                              <td className="px-3 py-2.5">
                                <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${meta.badgeClass}`}>
                                  {meta.label}
                                </span>
                              </td>
                              <td className="px-3 py-2.5 font-medium">{formatMoneyCents(it.currentPriceCents)}</td>
                              <td className="px-3 py-2.5">
                                {it.directCostCents !== null ? formatMoneyCents(it.directCostCents) : 'Incompleto'}
                              </td>
                              <td className="px-3 py-2.5">{formatMoneyCents(it.breakEvenPriceCents)}</td>
                              <td className="px-3 py-2.5 font-semibold text-primary">{formatMoneyCents(suggested)}</td>
                              <td className="px-3 py-2.5">
                                {it.currentMarginPercent !== null && it.currentMarginPercent !== undefined
                                  ? `${it.currentMarginPercent.toFixed(1).replace('.', ',')}%`
                                  : '—'}
                              </td>
                              <td className="px-3 py-2.5 text-right">
                                <div className="inline-flex flex-wrap justify-end gap-1">
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => {
                                      setSimSeed({ productId: it.productId, variantId: it.variantId });
                                      setTab('simulator');
                                    }}
                                  >
                                    Simular
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => {
                                      setCompareProductId(it.productId);
                                      setCompareVariantId(it.variantId);
                                      setTab('compare');
                                    }}
                                  >
                                    Canais
                                  </Button>
                                  {canManage && (
                                    <Button size="sm" variant="ghost" onClick={() => openExtraSettings(it)}>
                                      Extras
                                    </Button>
                                  )}
                                  {canApplyPrice && suggested && channel !== 'ifood' && channel !== '99food' && (
                                    <Button size="sm" variant="outline" onClick={() => openApplyModal(it, suggested)}>
                                      Aplicar
                                    </Button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {catalog.total > limit && (
                    <div className="flex items-center justify-between border-t border-border px-4 py-2.5 text-xs">
                      <span className="text-muted-foreground">
                        Exibindo {offset + 1}–{Math.min(offset + limit, catalog.total)} de {catalog.total}
                      </span>
                      <div className="flex gap-2">
                        <Button size="sm" variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - limit))}>
                          Anterior
                        </Button>
                        <Button size="sm" variant="outline" disabled={offset + limit >= catalog.total} onClick={() => setOffset(offset + limit)}>
                          Próxima
                        </Button>
                      </div>
                    </div>
                  )}
                </Card>
              )}
            </div>
          )}

          {/* ABA 3: SIMULADOR */}
          {tab === 'simulator' && (
            <PricingSimulatorTab
              tenantId={tenantId}
              storeId={storeId}
              channel={channel}
              profiles={profiles}
              catalogItems={catalog?.items ?? []}
              initialProductId={simSeed?.productId ?? null}
              initialVariantId={simSeed?.variantId ?? null}
              canApplyPrice={canApplyPrice}
              onOpenApplyModal={openApplyModal}
              onSimulationSaved={loadCore}
              onFeedback={setFeedback}
              onError={setError}
            />
          )}

          {/* ABA 4: COMPARAÇÃO POR CANAL */}
          {tab === 'compare' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-3">
                <select
                  data-testid="compare-product-select"
                  className="h-9 min-w-[240px] rounded-md border border-border bg-background px-2.5 text-sm"
                  value={`${compareProductId}:${compareVariantId ?? ''}`}
                  onChange={(e) => {
                    const [pid, vid] = e.target.value.split(':');
                    setCompareProductId(pid ?? '');
                    setCompareVariantId(vid || null);
                  }}
                >
                  {(catalog?.items ?? []).map((i) => (
                    <option key={`${i.productId}:${i.variantId ?? ''}`} value={`${i.productId}:${i.variantId ?? ''}`}>
                      {i.productName}
                      {i.variantName ? ` — ${i.variantName}` : ''}
                    </option>
                  ))}
                </select>
                <Button size="sm" variant="outline" onClick={() => void loadComparison()} disabled={compareLoading}>
                  <RefreshCw className="mr-1.5 h-3.5 w-3.5" /> Recalcular comparação
                </Button>
              </div>

              {compareLoading ? (
                <LoadingState message="Comparando canais..." />
              ) : !compareData ? (
                <EmptyState title="Selecione um produto" description="Escolha um item do catálogo para comparar o preço sugerido e a margem entre canais." />
              ) : (
                <Card className="space-y-3 p-4" data-testid="compare-results-card">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="font-semibold text-foreground">{compareData.productName}</h3>
                      <p className="text-xs text-muted-foreground">
                        Custo direto: <strong>{formatMoneyCents(compareData.cost.directCostCents)}</strong> ({compareData.cost.referenceSourceLabel}) · Preço atual local:{' '}
                        <strong>{formatMoneyCents(compareData.localPriceCents)}</strong>
                      </p>
                    </div>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-border text-muted-foreground">
                          <th className="py-2 pr-3">Canal</th>
                          <th className="py-2 px-3">Perfil</th>
                          <th className="py-2 px-3">Equilíbrio</th>
                          <th className="py-2 px-3">Sugerido</th>
                          <th className="py-2 px-3">Margem no preço atual</th>
                          <th className="py-2 pl-3">Contribuição atual</th>
                        </tr>
                      </thead>
                      <tbody>
                        {compareData.comparisons.map((c) => (
                          <tr key={c.profile.id} className="border-b border-border/60" data-testid={`compare-row-${c.profile.channel}`}>
                            <td className="py-2.5 pr-3 font-medium text-foreground">{CHANNEL_LABELS[c.profile.channel]}</td>
                            <td className="py-2.5 px-3 text-muted-foreground">
                              {c.profile.name} (Rev. {c.profile.revision})
                            </td>
                            <td className="py-2.5 px-3">{formatMoneyCents(c.pricing?.breakEvenPriceCents)}</td>
                            <td className="py-2.5 px-3 font-semibold text-primary">
                              {formatMoneyCents(c.pricing?.suggestedPriceCents)}
                            </td>
                            <td className="py-2.5 px-3">{formatBpsPercent(c.pricing?.currentEvaluation?.contributionMarginBps)}</td>
                            <td className="py-2.5 pl-3">{formatMoneyCents(c.pricing?.currentEvaluation?.contributionCents)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Card>
              )}
            </div>
          )}

          {/* ABA 5: PERFIS DE TAXAS */}
          {tab === 'profiles' && (
            <PricingProfilesTab
              tenantId={tenantId}
              storeId={storeId}
              profiles={profiles}
              canManage={canManage}
              onChanged={loadCore}
              onFeedback={setFeedback}
              onError={setError}
            />
          )}

          {/* ABA 6: MAPEAMENTO EXTERNO */}
          {tab === 'mappings' && mappings && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-foreground">Cobertura de fichas técnicas em canais externos</h2>
                  <p className="text-xs text-muted-foreground">
                    Itens mapeados de iFood e 99Food herdam automaticamente a ficha técnica do produto local vinculado.
                  </p>
                </div>
                <div className="flex gap-2">
                  <a
                    href="/integrations"
                    className="inline-flex h-9 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-medium hover:bg-muted"
                  >
                    <ExternalLink className="h-3.5 w-3.5" /> Gerenciar mapeamentos
                  </a>
                  <a
                    href="/inventory?tab=recipes"
                    className="inline-flex h-9 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs font-medium hover:bg-muted"
                  >
                    <ExternalLink className="h-3.5 w-3.5" /> Fichas técnicas
                  </a>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <Card className="p-3">
                  <span className="text-xs text-muted-foreground">Mapeamentos externos</span>
                  <p className="text-xl font-bold">{mappings.totalMappings}</p>
                </Card>
                <Card className="p-3">
                  <span className="text-xs text-muted-foreground">Com ficha técnica ativa</span>
                  <p className="text-xl font-bold text-emerald-600 dark:text-emerald-400">{mappings.mappingsWithRecipeCount}</p>
                </Card>
                <Card className="p-3">
                  <span className="text-xs text-muted-foreground">Pendentes de ficha / custo</span>
                  <p className="text-xl font-bold text-amber-600 dark:text-amber-400">{mappings.mappingsWithoutRecipeCount}</p>
                </Card>
              </div>

              {mappings.items.length === 0 ? (
                <EmptyState
                  title="Nenhum produto externo mapeado nesta loja"
                  description="Quando houver produtos integrados do iFood ou 99Food, a cobertura de ficha técnica aparecerá aqui."
                />
              ) : (
                <Card className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-border bg-muted/40 text-muted-foreground">
                        <th className="px-3 py-2">Canal</th>
                        <th className="px-3 py-2">Item externo</th>
                        <th className="px-3 py-2">Produto local vinculado</th>
                        <th className="px-3 py-2">Ficha técnica</th>
                        <th className="px-3 py-2 text-right">Ação</th>
                      </tr>
                    </thead>
                    <tbody>
                      {mappings.items.map((m) => (
                        <tr key={m.id} className="border-b border-border/60">
                          <td className="px-3 py-2 uppercase">{m.provider}</td>
                          <td className="px-3 py-2">{m.externalProductName ?? m.externalProductId}</td>
                          <td className="px-3 py-2">{m.productName ?? 'Não vinculado'}</td>
                          <td className="px-3 py-2">
                            <Badge variant={m.hasLocalRecipe ? 'secondary' : 'outline'}>
                              {m.hasLocalRecipe ? 'Coberto' : 'Sem ficha'}
                            </Badge>
                          </td>
                          <td className="px-3 py-2 text-right">
                            <a
                              href={m.hasLocalRecipe ? '/integrations/mappings' : '/inventory?tab=recipes'}
                              className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-[11px] font-medium hover:bg-muted"
                            >
                              <ExternalLink className="h-3 w-3" />
                              {m.hasLocalRecipe ? 'Ver vínculo' : 'Vincular ficha'}
                            </a>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </Card>
              )}
            </div>
          )}
        </>
      )}

      {/* Modal: Custos adicionais do produto (anti-dupla contagem) */}
      <ModalForm
        open={Boolean(settingsItem)}
        onOpenChange={(o) => !o && setSettingsItem(null)}
        title={`Custos adicionais — ${settingsItem?.productName ?? ''}`}
        description="Configure embalagem extra ou perda estimada apenas se não estiverem na ficha técnica."
        onSubmit={handleSaveSettings}
        isLoading={settingsSaving}
        submitLabel="Salvar custos adicionais"
      >
        <div className="space-y-3">
          {settingsItem?.hasPackagingInRecipe && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>Esta ficha técnica já contém insumo do tipo embalagem. Marque a opção abaixo para evitar dupla contagem.</span>
            </div>
          )}
          <label className="flex cursor-pointer items-center gap-2 text-xs">
            <input type="checkbox" checked={packInRecipe} onChange={(e) => setPackInRecipe(e.target.checked)} />
            <span>Embalagem já incluída na ficha técnica (não somar novamente)</span>
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium">Embalagem extra (R$)</label>
              <Input
                type="number"
                step="0.01"
                min="0"
                disabled={packInRecipe}
                value={extraPackReais}
                onChange={(e) => setExtraPackReais(e.target.value)}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">Outros variáveis (R$)</label>
              <Input
                type="number"
                step="0.01"
                min="0"
                value={otherVarReais}
                onChange={(e) => setOtherVarReais(e.target.value)}
              />
            </div>
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-xs">
            <input type="checkbox" checked={lossInYield} onChange={(e) => setLossInYield(e.target.checked)} />
            <span>Perda de preparo já refletida no rendimento da ficha/produção</span>
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium">Acréscimo estimado de perda sobre custo (%)</label>
              <Input
                type="number"
                step="0.5"
                min="0"
                max="50"
                disabled={lossInYield}
                value={estLossPct}
                onChange={(e) => setEstLossPct(e.target.value)}
              />
              <span className="mt-1 block text-[10px] text-muted-foreground">
                Percentual adicional aplicado sobre o custo direto (não equivale à perda de rendimento físico).
              </span>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium">Meta de margem específica (%)</label>
              <Input
                type="number"
                step="0.5"
                min="0"
                max="95"
                placeholder="Padrão do canal"
                value={targetOverridePct}
                onChange={(e) => setTargetOverridePct(e.target.value)}
              />
            </div>
          </div>
        </div>
      </ModalForm>

      {/* Modal: Aplicação voluntária e segura de preço no catálogo local */}
      <ModalForm
        open={Boolean(applyTarget)}
        onOpenChange={(o) => !o && setApplyTarget(null)}
        title="Aplicar preço voluntariamente no catálogo local"
        description="Esta ação altera apenas o catálogo local (Cardápio próprio / PDV) e grava registro auditável imutável."
        onSubmit={handleConfirmApplyPrice}
        isLoading={applySaving}
        submitLabel="Confirmar aplicação de preço"
      >
        {applyTarget && (
          <div className="space-y-3">
            <div className="rounded-lg border border-border bg-muted/30 p-3 text-xs">
              <p className="font-semibold text-foreground">
                {applyTarget.item.productName}
                {applyTarget.item.variantName ? ` — ${applyTarget.item.variantName}` : ''}
              </p>
              <p className="mt-1 text-muted-foreground">
                Preço atual: <strong>{formatMoneyCents(applyTarget.item.currentPriceCents)}</strong> → Novo preço:{' '}
                <strong className="text-primary">R$ {applyTarget.newPriceReais}</strong>
              </p>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium">Novo preço de venda (R$) *</label>
              <Input
                data-testid="apply-price-input"
                type="number"
                step="0.01"
                min="0.01"
                value={applyTarget.newPriceReais}
                onChange={(e) => setApplyTarget((p) => (p ? { ...p, newPriceReais: e.target.value } : null))}
                required
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium">Escopo da alteração</label>
              <select
                data-testid="apply-price-scope-select"
                className="h-9 w-full rounded-md border border-border bg-background px-2 text-sm"
                value={applyTarget.scope}
                onChange={(e) =>
                  setApplyTarget((p) =>
                    p ? { ...p, scope: e.target.value as 'store_override' | 'tenant_global', confirmGlobal: false } : null,
                  )
                }
              >
                <option value="store_override">Apenas esta loja (sobrescrita local — recomendado)</option>
                {canGlobalCommercial && (
                  <option value="tenant_global">Preço base da empresa (afeta lojas sem preço próprio)</option>
                )}
              </select>
            </div>

            {applyTarget.scope === 'tenant_global' && (
              <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-200">
                <input
                  type="checkbox"
                  checked={applyTarget.confirmGlobal}
                  onChange={(e) => setApplyTarget((p) => (p ? { ...p, confirmGlobal: e.target.checked } : null))}
                  required
                />
                <span>Confirmo que desejo alterar o preço base global da empresa para todas as lojas sem preço próprio.</span>
              </label>
            )}

            <div>
              <label className="mb-1 block text-xs font-medium">Motivo (auditoria)</label>
              <Input
                value={applyTarget.reason}
                onChange={(e) => setApplyTarget((p) => (p ? { ...p, reason: e.target.value } : null))}
                placeholder="Ex.: Reajuste após alta de insumo"
              />
            </div>
          </div>
        )}
      </ModalForm>
    </div>
  );
}

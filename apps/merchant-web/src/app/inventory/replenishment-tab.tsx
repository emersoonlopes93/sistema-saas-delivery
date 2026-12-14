'use client';

import * as React from 'react';
import {
  AlertTriangle,
  Copy,
  Factory,
  RefreshCw,
  ShoppingCart,
  Sliders,
} from 'lucide-react';
import { Badge, Button, Card, EmptyState, Input, ModalForm } from '@saas/ui';
import {
  type InventoryUnit,
  type ReplenishmentItemDto,
} from '@saas/contracts';
import { formatCurrencyBRL } from '@saas/utils';
import { apiClient } from '@/lib/api-client';
import { StockStatusBadge } from './stock-status';
import type { PurchaseDraftSeed } from './purchases-tab';

type ReplenishmentResponse = {
  items: ReplenishmentItemDto[];
  summary: {
    needsActionCount: number;
    purchaseSuggestionsCount: number;
    productionSuggestionsCount: number;
    totalEstimatedCostCents: number;
    hasUnknownCostEstimates: boolean;
  };
};

export function ReplenishmentTab({
  tenantId,
  storeId,
  canAdjust,
  onStartPurchaseDraft,
  onOpenProduction,
  onThresholdsUpdated,
}: {
  tenantId: string;
  storeId: string;
  canAdjust: boolean;
  onStartPurchaseDraft: (seed: PurchaseDraftSeed) => void;
  onOpenProduction: () => void;
  onThresholdsUpdated: () => Promise<void>;
}) {
  const [data, setData] = React.useState<ReplenishmentResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [feedback, setFeedback] = React.useState('');
  const [onlyPending, setOnlyPending] = React.useState(true);
  const [search, setSearch] = React.useState('');
  const [roundToPacks, setRoundToPacks] = React.useState(true);

  const [selectedIds, setSelectedIds] = React.useState<Record<string, boolean>>({});
  const [customQtys, setCustomQtys] = React.useState<Record<string, string>>({});

  // Modal de edição de mínimo + estoque desejado
  const [threshItem, setThreshItem] = React.useState<ReplenishmentItemDto | null>(null);
  const [minInput, setMinInput] = React.useState('');
  const [desiredInput, setDesiredInput] = React.useState('');
  const [savingThresh, setSavingThresh] = React.useState(false);

  const scope = React.useMemo(() => ({ tenantId, storeId }), [tenantId, storeId]);

  const loadData = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiClient<ReplenishmentResponse>('/inventory/replenishment', scope);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar sugestões de reposição.');
    } finally {
      setLoading(false);
    }
  }, [scope]);

  React.useEffect(() => {
    setThreshItem(null);
    setSelectedIds({});
    setCustomQtys({});
    void loadData();
  }, [loadData]);

  function openThresholds(item: ReplenishmentItemDto) {
    setThreshItem(item);
    setMinInput(String(item.minQty));
    setDesiredInput(item.desiredQty != null ? String(item.desiredQty) : '');
  }

  async function saveThresholds(e: React.FormEvent) {
    e.preventDefault();
    if (!threshItem || savingThresh) return;
    setSavingThresh(true);
    setError('');
    setFeedback('');
    try {
      const minQty = Number(minInput.replace(',', '.'));
      const desiredQty = desiredInput.trim() ? Number(desiredInput.replace(',', '.')) : null;
      await apiClient(`/inventory/ingredients/${threshItem.ingredientId}/thresholds`, {
        method: 'PATCH',
        ...scope,
        body: JSON.stringify({ minQty, desiredQty }),
      });
      setThreshItem(null);
      setFeedback('Parâmetros de reposição da loja atualizados.');
      await loadData();
      await onThresholdsUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar parâmetros.');
    } finally {
      setSavingThresh(false);
    }
  }

  function resolveSuggestedOrderQty(item: ReplenishmentItemDto): {
    quantity: number;
    unit: InventoryUnit;
    presentationId: string | null;
    label: string;
  } {
    const manual = customQtys[item.ingredientId];
    if (manual != null && manual.trim()) {
      const n = Number(manual.replace(',', '.'));
      if (Number.isFinite(n) && n > 0) {
        return {
          quantity: n,
          unit: item.referenceUnit,
          presentationId: null,
          label: `${n} ${item.referenceUnit === 'unit' ? 'un' : item.referenceUnit}`,
        };
      }
    }
    if (roundToPacks && item.preferredPresentation && item.preferredPresentation.recommendedPacks) {
      return {
        quantity: item.preferredPresentation.recommendedPacks,
        unit: item.preferredPresentation.contentUnit,
        presentationId: item.preferredPresentation.id,
        label: `${item.preferredPresentation.recommendedPacks}× ${item.preferredPresentation.name}`,
      };
    }
    return {
      quantity: item.suggestedQty,
      unit: item.referenceUnit,
      presentationId: null,
      label: `${item.suggestedQty} ${item.referenceUnit === 'unit' ? 'un' : item.referenceUnit}`,
    };
  }

  const visibleItems = (data?.items ?? []).filter((item) => {
    if (onlyPending && !item.needsAction) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      item.ingredientName.toLowerCase().includes(q) ||
      (item.internalCode?.toLowerCase().includes(q) ?? false)
    );
  });

  const selectedPurchaseItems = visibleItems.filter(
    (item) => item.actionType === 'purchase' && selectedIds[item.ingredientId],
  );

  async function copyShoppingList() {
    const targetList =
      selectedPurchaseItems.length > 0
        ? selectedPurchaseItems
        : visibleItems.filter((i) => i.actionType === 'purchase' && i.suggestedQtyMilli > 0);
    if (targetList.length === 0) return;

    const lines = targetList.map((item) => {
      const resolved = resolveSuggestedOrderQty(item);
      const sup = item.habitualSupplierName ? ` — ${item.habitualSupplierName}` : '';
      return `• ${item.ingredientName}: ${resolved.label}${sup}`;
    });

    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setFeedback(`${targetList.length} item(ns) copiado(s) para a área de transferência.`);
    } catch {
      setFeedback('Lista preparada no console.');
    }
  }

  function handleCreateDraft() {
    const picked =
      selectedPurchaseItems.length > 0
        ? selectedPurchaseItems
        : visibleItems.filter((i) => i.actionType === 'purchase' && i.suggestedQtyMilli > 0);
    if (picked.length === 0) return;

    const firstSup = picked.find((i) => i.habitualSupplierId)?.habitualSupplierId ?? null;
    onStartPurchaseDraft({
      supplierId: firstSup,
      items: picked
        .map((item) => {
          const resolved = resolveSuggestedOrderQty(item);
          return {
            ingredientId: item.ingredientId,
            presentationId: resolved.presentationId,
            quantity: resolved.quantity > 0 ? resolved.quantity : 1,
            unit: resolved.unit,
            estimatedUnitCostCents: item.lastAcquisitionUnitCostCents,
          };
        })
        .filter((x) => x.quantity > 0),
    });
  }

  return (
    <div className="space-y-4">
      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}
      {feedback && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300">
          {feedback}
        </div>
      )}

      {data && (
        <div className="grid gap-4 sm:grid-cols-3">
          <Card className="p-4">
            <p className="text-xs uppercase text-muted-foreground">Itens com necessidade</p>
            <p className="mt-1 text-2xl font-bold">{data.summary.needsActionCount}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {data.summary.purchaseSuggestionsCount} compra(s) · {data.summary.productionSuggestionsCount} produção(ões)
            </p>
          </Card>
          <Card className="p-4">
            <p className="text-xs uppercase text-muted-foreground">Custo estimado de compras</p>
            <p className="mt-1 text-2xl font-bold">
              {formatCurrencyBRL(data.summary.totalEstimatedCostCents / 100)}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {data.summary.hasUnknownCostEstimates
                ? 'Há itens sem último custo conhecido (estimativa parcial)'
                : 'Baseado nas últimas aquisições / custo médio da loja'}
            </p>
          </Card>
          <Card className="p-4 flex flex-col justify-between gap-2">
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium">
              <input
                type="checkbox"
                checked={roundToPacks}
                onChange={(e) => setRoundToPacks(e.target.checked)}
                className="h-4 w-4 accent-primary"
              />
              <span>Arredondar para embalagens inteiras</span>
            </label>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => void copyShoppingList()}>
                <Copy className="mr-1.5 h-3.5 w-3.5" /> Copiar lista
              </Button>
              {canAdjust && (
                <Button
                  size="sm"
                  variant="primary"
                  data-testid="btn-replenish-to-draft"
                  onClick={handleCreateDraft}
                >
                  <ShoppingCart className="mr-1.5 h-3.5 w-3.5" /> Iniciar rascunho de compra
                </Button>
              )}
            </div>
          </Card>
        </div>
      )}

      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar insumo..."
              className="w-56"
            />
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium">
              <input
                type="checkbox"
                checked={onlyPending}
                onChange={(e) => setOnlyPending(e.target.checked)}
                className="h-4 w-4 accent-primary"
              />
              <span>Somente itens em atenção / reposição</span>
            </label>
          </div>
          <Button variant="secondary" onClick={() => void loadData()}>
            <RefreshCw className="mr-1.5 h-4 w-4" /> Recalcular
          </Button>
        </div>

        <p className="text-xs text-muted-foreground">
          Preparos virtuais não entram nesta lista; preparos em modo físico são encaminhados para a aba Produção. Rascunhos de compra em aberto são sinalizados sem somar no saldo disponível.
        </p>

        {loading ? (
          <p className="py-8 text-center text-sm text-muted-foreground">Calculando reposição...</p>
        ) : visibleItems.length === 0 ? (
          <EmptyState
            title="Nenhuma reposição pendente"
            description="Todos os itens estocáveis desta loja estão acima do estoque mínimo configurado."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border uppercase text-muted-foreground">
                  <th className="py-2.5 pr-2">Sel.</th>
                  <th className="py-2.5 pr-3">Insumo</th>
                  <th className="py-2.5 pr-3">Situação / Saldo</th>
                  <th className="py-2.5 pr-3">Mínimo / Desejado</th>
                  <th className="py-2.5 pr-3">Sugestão</th>
                  <th className="py-2.5 pr-3">Ajustar qtd</th>
                  <th className="py-2.5 pr-3">Fornecedor / Estimativa</th>
                  <th className="py-2.5 text-right">Ações</th>
                </tr>
              </thead>
              <tbody>
                {visibleItems.map((item) => {
                  const statusForBadge =
                    item.stockState === 'negative'
                      ? 'negative'
                      : item.stockState === 'zero'
                        ? 'zero'
                        : item.stockState === 'low'
                          ? 'low'
                          : 'normal';
                  const unitLabel = item.referenceUnit === 'unit' ? 'un' : item.referenceUnit;

                  return (
                    <tr key={item.ingredientId} className="border-b border-border/60">
                      <td className="py-3 pr-2">
                        {item.actionType === 'purchase' && (
                          <input
                            type="checkbox"
                            checked={Boolean(selectedIds[item.ingredientId])}
                            onChange={(e) =>
                              setSelectedIds((prev) => ({
                                ...prev,
                                [item.ingredientId]: e.target.checked,
                              }))
                            }
                            aria-label={`Selecionar ${item.ingredientName}`}
                          />
                        )}
                      </td>
                      <td className="py-3 pr-3">
                        <p className="font-semibold text-sm text-foreground">{item.ingredientName}</p>
                        {item.draftPurchaseCount > 0 && (
                          <p className="text-[11px] text-amber-600 dark:text-amber-400">
                            {item.draftPurchaseCount} rascunho(s) aberto(s)
                          </p>
                        )}
                      </td>
                      <td className="py-3 pr-3 space-y-1">
                        <StockStatusBadge status={statusForBadge} />
                        <p className="font-medium">
                          {item.currentQty} {unitLabel}
                        </p>
                      </td>
                      <td className="py-3 pr-3">
                        <p>Mín: {item.minQty} {unitLabel}</p>
                        <p className="text-muted-foreground">
                          {item.desiredQty != null ? `Desej: ${item.desiredQty} ${unitLabel}` : 'Sem desejado'}
                        </p>
                      </td>
                      <td className="py-3 pr-3 space-y-1">
                        {item.suggestionBasis === 'zero_without_target' ? (
                          <span className="text-muted-foreground">Defina meta/desejado</span>
                        ) : (
                          <>
                            <p className="font-semibold text-sm">
                              {item.suggestedQty} {unitLabel}
                            </p>
                            {item.preferredPresentation?.recommendedPacks != null && roundToPacks && (
                              <p className="text-primary font-medium">
                                {item.preferredPresentation.recommendedPacks}× {item.preferredPresentation.name}
                              </p>
                            )}
                            {item.isEstimatedSuggestion && (
                              <Badge variant="outline" className="text-[10px]">
                                Estimativa (2× mínimo)
                              </Badge>
                            )}
                          </>
                        )}
                      </td>
                      <td className="py-3 pr-3">
                        {item.actionType === 'purchase' && (
                          <Input
                            placeholder={String(item.suggestedQty)}
                            value={customQtys[item.ingredientId] ?? ''}
                            onChange={(e) =>
                              setCustomQtys((prev) => ({
                                ...prev,
                                [item.ingredientId]: e.target.value,
                              }))
                            }
                            className="h-8 w-20 text-xs"
                          />
                        )}
                      </td>
                      <td className="py-3 pr-3">
                        <p>{item.habitualSupplierName ?? 'Sem histórico'}</p>
                        {item.costUnknown ? (
                          <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                            <AlertTriangle className="h-3 w-3" /> Custo desconhecido
                          </span>
                        ) : (
                          <p className="font-medium">
                            {formatCurrencyBRL((item.estimatedReplenishmentCostCents ?? 0) / 100)}
                          </p>
                        )}
                      </td>
                      <td className="py-3 text-right">
                        <div className="flex flex-wrap justify-end gap-1.5">
                          {canAdjust && (
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => openThresholds(item)}
                            >
                              <Sliders className="mr-1 h-3.5 w-3.5" /> Metas
                            </Button>
                          )}
                          {item.actionType === 'production' && (
                            <Button size="sm" variant="primary" onClick={onOpenProduction}>
                              <Factory className="mr-1 h-3.5 w-3.5" /> Ir para Produção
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
        )}
      </Card>

      <ModalForm
        open={Boolean(threshItem)}
        onOpenChange={(open) => {
          if (!open) setThreshItem(null);
        }}
        title={`Parâmetros de reposição — ${threshItem?.ingredientName ?? ''}`}
        description="O estoque desejado desta loja é opcional e, quando informado, deve ser maior que o estoque mínimo."
        submitLabel="Salvar metas"
        isLoading={savingThresh}
        maxWidth="md"
        onSubmit={saveThresholds}
      >
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium">
              Estoque mínimo ({threshItem?.referenceUnit === 'unit' ? 'un' : threshItem?.referenceUnit})
            </label>
            <Input
              required
              data-testid="threshold-min-input"
              value={minInput}
              onChange={(e) => setMinInput(e.target.value)}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium">
              Estoque desejado (opcional, maior que o mínimo)
            </label>
            <Input
              data-testid="threshold-desired-input"
              placeholder="Deixe vazio para usar estimativa automática de 2× o mínimo"
              value={desiredInput}
              onChange={(e) => setDesiredInput(e.target.value)}
            />
          </div>
        </div>
      </ModalForm>
    </div>
  );
}

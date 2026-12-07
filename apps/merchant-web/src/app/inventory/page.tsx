'use client';

import * as React from 'react';
import {
  AlertTriangle,
  ArrowDownUp,
  Boxes,
  ClipboardList,
  Edit3,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { Permissions } from '@saas/permissions';
import {
  calculateRecipeItemCostCents,
  convertInventoryUnitToMilli,
  getInventoryUnitFamily,
  type InventoryMovementType,
  type InventoryUnit,
  type ManualInventoryMovementType,
} from '@saas/contracts';
import { formatCurrencyBRL } from '@saas/utils';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  LoadingState,
} from '@saas/ui';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { apiClient } from '@/lib/api-client';

type TabKey = 'overview' | 'ingredients' | 'stock' | 'recipes';

type IngredientRow = {
  id: string;
  name: string;
  internalCode: string | null;
  unit: InventoryUnit;
  unitFamily: 'mass' | 'volume' | 'unit';
  unitCostCents: number;
  active: boolean;
  currentQtyMilli: number;
  currentQty: number;
  minQtyMilli: number;
  minQty: number;
  isOutOfStock: boolean;
  isLowStock: boolean;
  stockValueCents: number;
};

type MovementRow = {
  id: string;
  ingredientId: string;
  ingredientName: string;
  unit: InventoryUnit;
  movementType: InventoryMovementType;
  qtyDeltaMilli: number;
  qtyDelta: number;
  balanceAfterMilli: number;
  balanceAfter: number;
  unitCostCents: number | null;
  totalCostCents: number | null;
  reason: string | null;
  orderId: string | null;
  createdAt: string;
};

type OverviewResponse = {
  blockOnInsufficientStock: boolean;
  summary: {
    totalIngredients: number;
    activeIngredients: number;
    lowStockCount: number;
    outOfStockCount: number;
    recipesCount: number;
    totalStockValueCents: number;
  };
  lowStockItems: IngredientRow[];
  recentMovements: MovementRow[];
};

type RecipeItemDetail = {
  id: string;
  ingredientId: string;
  ingredientName: string;
  ingredientUnit: InventoryUnit;
  unit: InventoryUnit;
  quantityMilli: number;
  quantity: number;
  unitCostCents: number;
  itemCostCents: number;
};

type RecipeTarget = {
  targetType: 'variant' | 'modifier_option';
  targetId: string;
  label: string;
  salePriceCents: number;
  priceFromComposition?: boolean;
  active: boolean;
  recipe: {
    id: string;
    notes: string | null;
    totalCostCents: number;
    items: RecipeItemDetail[];
  } | null;
  marginCents: number | null;
  marginPercent: number | null;
};

type RecipesResponse = {
  variants: RecipeTarget[];
  modifierOptions: RecipeTarget[];
};

const UNIT_LABELS: Record<InventoryUnit, string> = {
  g: 'Gramas (g)',
  kg: 'Quilogramas (kg)',
  ml: 'Mililitros (ml)',
  l: 'Litros (l)',
  unit: 'Unidade (un)',
};

const COMPATIBLE_UNITS: Record<'mass' | 'volume' | 'unit', InventoryUnit[]> = {
  mass: ['g', 'kg'],
  volume: ['ml', 'l'],
  unit: ['unit'],
};

const MOVEMENT_LABELS: Record<InventoryMovementType, { label: string; variant: 'success' | 'secondary' | 'destructive' | 'outline' }> = {
  entry: { label: 'Entrada', variant: 'success' },
  adjustment: { label: 'Ajuste', variant: 'outline' },
  loss: { label: 'Perda', variant: 'destructive' },
  manual_out: { label: 'Saída manual', variant: 'secondary' },
  order_consumption: { label: 'Baixa pedido', variant: 'secondary' },
  order_reversal: { label: 'Estorno pedido', variant: 'success' },
};

function formatQty(qty: number, unit: InventoryUnit): string {
  return `${qty.toLocaleString('pt-BR', { maximumFractionDigits: 3 })} ${unit === 'unit' ? 'un' : unit}`;
}

export default function InventoryPage() {
  const { tenantId, storeId, inventoryEnabled, loading: shellLoading, can } = useMerchantAdmin();
  const [tab, setTab] = React.useState<TabKey>('overview');
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [feedback, setFeedback] = React.useState('');

  const [overview, setOverview] = React.useState<OverviewResponse | null>(null);
  const [ingredients, setIngredients] = React.useState<IngredientRow[]>([]);
  const [blockOnInsufficient, setBlockOnInsufficient] = React.useState(false);
  const [movements, setMovements] = React.useState<MovementRow[]>([]);
  const [recipesData, setRecipesData] = React.useState<RecipesResponse>({ variants: [], modifierOptions: [] });

  const [search, setSearch] = React.useState('');
  const [movementFilterIng, setMovementFilterIng] = React.useState('');

  // Ingredient modal state
  const [ingFormOpen, setIngFormOpen] = React.useState(false);
  const [editingIng, setEditingIng] = React.useState<IngredientRow | null>(null);
  const [ingName, setIngName] = React.useState('');
  const [ingCode, setIngCode] = React.useState('');
  const [ingUnit, setIngUnit] = React.useState<InventoryUnit>('kg');
  const [ingUnitCostReais, setIngUnitCostReais] = React.useState('0');
  const [ingMinQty, setIngMinQty] = React.useState('0');
  const [ingSaving, setIngSaving] = React.useState(false);

  // Movement modal state
  const [movFormOpen, setMovFormOpen] = React.useState(false);
  const [movIngId, setMovIngId] = React.useState('');
  const [movType, setMovType] = React.useState<ManualInventoryMovementType>('entry');
  const [movQty, setMovQty] = React.useState('');
  const [movUnit, setMovUnit] = React.useState<InventoryUnit>('kg');
  const [movTotalCostReais, setMovTotalCostReais] = React.useState('');
  const [movReason, setMovReason] = React.useState('');
  const [movSaving, setMovSaving] = React.useState(false);

  // Recipe editor modal state
  const [editingTarget, setEditingTarget] = React.useState<RecipeTarget | null>(null);
  const [recipeNotes, setRecipeNotes] = React.useState('');
  const [recipeItems, setRecipeItems] = React.useState<Array<{ ingredientId: string; quantity: string; unit: InventoryUnit }>>([]);
  const [recipeSaving, setRecipeSaving] = React.useState(false);

  const canView = can(Permissions.INVENTORY_VIEW);
  const canManage = can(Permissions.INVENTORY_MANAGE);
  const canAdjust = can(Permissions.INVENTORY_ADJUST);

  const loadAll = React.useCallback(async () => {
    if (!tenantId || !storeId || !inventoryEnabled || !canView) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const [ov, ingRes, movRes, recRes] = await Promise.all([
        apiClient<OverviewResponse>('/inventory/overview', { tenantId, storeId }),
        apiClient<{ blockOnInsufficientStock: boolean; items: IngredientRow[] }>('/inventory/ingredients', {
          tenantId,
          storeId,
        }),
        apiClient<MovementRow[]>(
          `/inventory/movements?limit=60${movementFilterIng ? `&ingredientId=${movementFilterIng}` : ''}`,
          { tenantId, storeId },
        ),
        apiClient<RecipesResponse>('/inventory/recipes', { tenantId, storeId }),
      ]);
      setOverview(ov);
      setIngredients(ingRes.items);
      setBlockOnInsufficient(ingRes.blockOnInsufficientStock);
      setMovements(movRes);
      setRecipesData(recRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar módulo de estoque.');
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId, inventoryEnabled, canView, movementFilterIng]);

  React.useEffect(() => {
    if (!shellLoading) {
      void loadAll();
    }
  }, [shellLoading, loadAll]);

  function openNewIngredient() {
    setEditingIng(null);
    setIngName('');
    setIngCode('');
    setIngUnit('kg');
    setIngUnitCostReais('0');
    setIngMinQty('0');
    setIngFormOpen(true);
  }

  function openEditIngredient(ing: IngredientRow) {
    setEditingIng(ing);
    setIngName(ing.name);
    setIngCode(ing.internalCode ?? '');
    setIngUnit(ing.unit);
    setIngUnitCostReais((ing.unitCostCents / 100).toFixed(2));
    setIngMinQty(String(ing.minQty));
    setIngFormOpen(true);
  }

  async function saveIngredient(e: React.FormEvent) {
    e.preventDefault();
    setIngSaving(true);
    setError('');
    setFeedback('');
    try {
      const unitCostCents = Math.max(0, Math.round(Number(ingUnitCostReais.replace(',', '.') || 0) * 100));
      const minQty = Math.max(0, Number(ingMinQty.replace(',', '.') || 0));
      if (editingIng) {
        await apiClient(`/inventory/ingredients/${editingIng.id}`, {
          method: 'PATCH',
          tenantId,
          storeId,
          body: JSON.stringify({
            name: ingName.trim(),
            internalCode: ingCode.trim() || null,
            unit: ingUnit,
            unitCostCents,
            minQty,
          }),
        });
        setFeedback('Ingrediente atualizado com sucesso.');
      } else {
        await apiClient('/inventory/ingredients', {
          method: 'POST',
          tenantId,
          storeId,
          body: JSON.stringify({
            name: ingName.trim(),
            internalCode: ingCode.trim() || null,
            unit: ingUnit,
            unitCostCents,
            minQty,
            active: true,
          }),
        });
        setFeedback('Ingrediente cadastrado com sucesso.');
      }
      setIngFormOpen(false);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar ingrediente.');
    } finally {
      setIngSaving(false);
    }
  }

  async function toggleIngredientActive(ing: IngredientRow) {
    setError('');
    try {
      await apiClient(`/inventory/ingredients/${ing.id}`, {
        method: 'PATCH',
        tenantId,
        storeId,
        body: JSON.stringify({ active: !ing.active }),
      });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao alterar status do ingrediente.');
    }
  }

  function openMovementModal(preselectedIngId?: string, defaultType: ManualInventoryMovementType = 'entry') {
    const first = ingredients.find((i) => i.id === preselectedIngId) ?? ingredients[0];
    if (!first) return;
    setMovIngId(first.id);
    setMovType(defaultType);
    setMovUnit(first.unit);
    setMovQty('');
    setMovTotalCostReais('');
    setMovReason('');
    setMovFormOpen(true);
  }

  async function saveMovement(e: React.FormEvent) {
    e.preventDefault();
    setMovSaving(true);
    setError('');
    setFeedback('');
    try {
      const qty = Number(movQty.replace(',', '.'));
      const totalCostCents =
        movType === 'entry' && movTotalCostReais.trim()
          ? Math.round(Number(movTotalCostReais.replace(',', '.')) * 100)
          : null;
      await apiClient('/inventory/movements', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          ingredientId: movIngId,
          movementType: movType,
          quantity: qty,
          unit: movUnit,
          totalCostCents,
          reason: movReason.trim() || null,
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      setMovFormOpen(false);
      setFeedback('Movimentação registrada com sucesso.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao registrar movimentação.');
    } finally {
      setMovSaving(false);
    }
  }

  async function toggleBlockingPolicy(nextValue: boolean) {
    setError('');
    setFeedback('');
    try {
      const res = await apiClient<{ blockOnInsufficientStock: boolean }>('/inventory/settings', {
        method: 'PATCH',
        tenantId,
        storeId,
        body: JSON.stringify({ blockOnInsufficientStock: nextValue }),
      });
      setBlockOnInsufficient(res.blockOnInsufficientStock);
      setFeedback(
        res.blockOnInsufficientStock
          ? 'Bloqueio por estoque insuficiente ativado para esta loja.'
          : 'Bloqueio por estoque insuficiente desativado (apenas alerta e saldo negativo controlado).',
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar política da loja.');
    }
  }

  function openRecipeEditor(target: RecipeTarget) {
    setEditingTarget(target);
    setRecipeNotes(target.recipe?.notes ?? '');
    if (target.recipe && target.recipe.items.length > 0) {
      setRecipeItems(
        target.recipe.items.map((item) => ({
          ingredientId: item.ingredientId,
          quantity: String(item.quantity),
          unit: item.unit,
        })),
      );
    } else if (ingredients[0]) {
      const firstIng = ingredients[0];
      setRecipeItems([
        {
          ingredientId: firstIng.id,
          quantity: '1',
          unit: firstIng.unit,
        },
      ]);
    } else {
      setRecipeItems([]);
    }
  }

  function addRecipeLine() {
    const usedIds = new Set(recipeItems.map((i) => i.ingredientId));
    const candidate = ingredients.find((i) => !usedIds.has(i.id)) ?? ingredients[0];
    if (!candidate) return;
    setRecipeItems((prev) => [
      ...prev,
      { ingredientId: candidate.id, quantity: '1', unit: candidate.unit },
    ]);
  }

  async function saveRecipe(e: React.FormEvent) {
    e.preventDefault();
    if (!editingTarget) return;
    setRecipeSaving(true);
    setError('');
    setFeedback('');
    try {
      await apiClient('/inventory/recipes', {
        method: 'PUT',
        tenantId,
        storeId,
        body: JSON.stringify({
          targetType: editingTarget.targetType,
          variantId: editingTarget.targetType === 'variant' ? editingTarget.targetId : null,
          modifierOptionId:
            editingTarget.targetType === 'modifier_option' ? editingTarget.targetId : null,
          notes: recipeNotes.trim() || null,
          items: recipeItems.map((item) => ({
            ingredientId: item.ingredientId,
            quantity: Number(item.quantity.replace(',', '.')),
            unit: item.unit,
          })),
        }),
      });
      setEditingTarget(null);
      setFeedback('Ficha técnica salva com sucesso.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar ficha técnica.');
    } finally {
      setRecipeSaving(false);
    }
  }

  async function deleteRecipe(recipeId: string) {
    setError('');
    setFeedback('');
    try {
      await apiClient(`/inventory/recipes/${recipeId}`, {
        method: 'DELETE',
        tenantId,
        storeId,
      });
      setEditingTarget(null);
      setFeedback('Ficha técnica removida.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao remover ficha técnica.');
    }
  }

  if (shellLoading || loading) {
    return <LoadingState message="Carregando controle de estoque e fichas técnicas..." />;
  }

  if (!inventoryEnabled) {
    return (
      <Card className="p-6">
        <EmptyState
          title="Módulo de Estoque não habilitado no plano"
          description="Ative o módulo de Controle de Estoque e Ficha Técnica no plano da empresa para gerenciar insumos, baixas automáticas e custos."
        />
      </Card>
    );
  }

  if (!canView) {
    return (
      <Card className="p-6">
        <EmptyState
          title="Acesso restrito"
          description="Seu perfil não possui permissão para visualizar o controle de estoque."
        />
      </Card>
    );
  }

  const filteredIngredients = ingredients.filter((ing) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      ing.name.toLowerCase().includes(q) ||
      (ing.internalCode?.toLowerCase().includes(q) ?? false)
    );
  });

  const ingMap = new Map(ingredients.map((i) => [i.id, i]));
  const selectedMovIng = ingMap.get(movIngId);

  const liveRecipeCostCents = recipeItems.reduce((sum, item) => {
    const ing = ingMap.get(item.ingredientId);
    const qty = Number(item.quantity.replace(',', '.'));
    if (!ing || !Number.isFinite(qty) || qty <= 0) return sum;
    if (getInventoryUnitFamily(item.unit) !== ing.unitFamily) return sum;
    const milli = convertInventoryUnitToMilli(qty, item.unit);
    return sum + calculateRecipeItemCostCents(milli, ing.unit, ing.unitCostCents);
  }, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Estoque e Ficha Técnica</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Gerencie insumos, entradas, ajustes, fichas técnicas e baixa automática por pedido.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => void loadAll()}>
            <RefreshCw className="mr-2 h-4 w-4" /> Atualizar
          </Button>
          {canAdjust && ingredients.length > 0 && (
            <Button variant="secondary" onClick={() => openMovementModal(undefined, 'entry')}>
              <ArrowDownUp className="mr-2 h-4 w-4" /> Movimentar estoque
            </Button>
          )}
          {canManage && (
            <Button variant="primary" onClick={openNewIngredient}>
              <Plus className="mr-2 h-4 w-4" /> Novo ingrediente
            </Button>
          )}
        </div>
      </div>

      {error && <ErrorState message={error} onRetry={() => void loadAll()} />}
      {feedback && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300">
          {feedback}
        </div>
      )}

      {/* Abas */}
      <div className="flex flex-wrap gap-2 border-b border-border pb-3">
        {(
          [
            { key: 'overview', label: 'Visão geral', icon: Boxes },
            { key: 'ingredients', label: 'Ingredientes', icon: ClipboardList },
            { key: 'stock', label: 'Estoque & Movimentações', icon: ArrowDownUp },
            { key: 'recipes', label: 'Fichas técnicas', icon: Edit3 },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors ${
                active
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-card text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              <Icon className="h-4 w-4" />
              {item.label}
            </button>
          );
        })}
      </div>

      {/* ABA 1: VISÃO GERAL */}
      {tab === 'overview' && overview && (
        <div className="space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card className="p-5">
              <p className="text-xs font-medium uppercase text-muted-foreground">Ingredientes ativos</p>
              <p className="mt-2 text-2xl font-bold">{overview.summary.activeIngredients}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {overview.summary.recipesCount} fichas técnicas vinculadas
              </p>
            </Card>
            <Card className="p-5">
              <p className="text-xs font-medium uppercase text-muted-foreground">Abaixo do mínimo</p>
              <p className="mt-2 text-2xl font-bold text-amber-600">{overview.summary.lowStockCount}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {overview.summary.outOfStockCount} zerados ou negativos
              </p>
            </Card>
            <Card className="p-5">
              <p className="text-xs font-medium uppercase text-muted-foreground">Valor em estoque</p>
              <p className="mt-2 text-2xl font-bold">
                {formatCurrencyBRL(overview.summary.totalStockValueCents / 100)}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">Custo médio atual dos saldos positivos</p>
            </Card>
            <Card className="p-5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium uppercase text-muted-foreground">Política de venda</p>
                <ShieldCheck className="h-4 w-4 text-primary" />
              </div>
              <p className="mt-2 text-sm font-semibold">
                {blockOnInsufficient ? 'Bloqueia sem saldo' : 'Permite com alerta'}
              </p>
              {canManage && (
                <button
                  type="button"
                  onClick={() => void toggleBlockingPolicy(!blockOnInsufficient)}
                  className="mt-2 text-xs font-medium text-primary underline"
                >
                  {blockOnInsufficient ? 'Desativar bloqueio' : 'Ativar bloqueio rígido'}
                </button>
              )}
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card className="p-5">
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-base font-semibold">Alertas de estoque mínimo</h2>
                <AlertTriangle className="h-4 w-4 text-amber-500" />
              </div>
              {overview.lowStockItems.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nenhum insumo abaixo do mínimo configurado.</p>
              ) : (
                <div className="space-y-2">
                  {overview.lowStockItems.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-sm"
                    >
                      <div>
                        <p className="font-medium">{item.name}</p>
                        <p className="text-xs text-muted-foreground">
                          Mínimo: {formatQty(item.minQty, item.unit)}
                        </p>
                      </div>
                      <div className="flex items-center gap-3">
                        <Badge variant={item.isOutOfStock ? 'destructive' : 'secondary'}>
                          {formatQty(item.currentQty, item.unit)}
                        </Badge>
                        {canAdjust && (
                          <Button
                            variant="secondary"
                            onClick={() => openMovementModal(item.id, 'entry')}
                          >
                            Repor
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            <Card className="p-5">
              <h2 className="mb-4 text-base font-semibold">Últimas movimentações</h2>
              {overview.recentMovements.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nenhuma movimentação registrada ainda.</p>
              ) : (
                <div className="space-y-2">
                  {overview.recentMovements.map((mov) => {
                    const meta = MOVEMENT_LABELS[mov.movementType];
                    return (
                      <div
                        key={mov.id}
                        className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-sm"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-medium">{mov.ingredientName}</p>
                          <p className="truncate text-xs text-muted-foreground">
                            {mov.reason ?? meta.label}
                          </p>
                        </div>
                        <div className="text-right">
                          <Badge variant={meta.variant}>
                            {mov.qtyDelta > 0 ? '+' : ''}
                            {formatQty(mov.qtyDelta, mov.unit)}
                          </Badge>
                          <p className="mt-1 text-xs text-muted-foreground">
                            Saldo: {formatQty(mov.balanceAfter, mov.unit)}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>
          </div>
        </div>
      )}

      {/* ABA 2: INGREDIENTES */}
      {tab === 'ingredients' && (
        <Card className="p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Input
              placeholder="Buscar ingrediente ou código..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="max-w-xs"
            />
            {canManage && (
              <Button variant="primary" onClick={openNewIngredient}>
                <Plus className="mr-2 h-4 w-4" /> Cadastrar ingrediente
              </Button>
            )}
          </div>

          {filteredIngredients.length === 0 ? (
            <EmptyState
              title="Nenhum ingrediente cadastrado"
              description="Cadastre os insumos utilizados nos seus produtos para controlar saldo e custo."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-border text-xs uppercase text-muted-foreground">
                    <th className="py-3 pr-4">Ingrediente</th>
                    <th className="py-3 pr-4">Unidade</th>
                    <th className="py-3 pr-4">Custo unitário</th>
                    <th className="py-3 pr-4">Saldo atual</th>
                    <th className="py-3 pr-4">Mínimo</th>
                    <th className="py-3 pr-4">Status</th>
                    <th className="py-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredIngredients.map((ing) => (
                    <tr key={ing.id} className="border-b border-border/60">
                      <td className="py-3 pr-4">
                        <p className="font-medium">{ing.name}</p>
                        {ing.internalCode && (
                          <p className="text-xs text-muted-foreground">Cód: {ing.internalCode}</p>
                        )}
                      </td>
                      <td className="py-3 pr-4">{UNIT_LABELS[ing.unit]}</td>
                      <td className="py-3 pr-4">{formatCurrencyBRL(ing.unitCostCents / 100)}</td>
                      <td className="py-3 pr-4 font-semibold">{formatQty(ing.currentQty, ing.unit)}</td>
                      <td className="py-3 pr-4">{formatQty(ing.minQty, ing.unit)}</td>
                      <td className="py-3 pr-4">
                        {!ing.active ? (
                          <Badge variant="outline">Inativo</Badge>
                        ) : ing.isOutOfStock ? (
                          <Badge variant="destructive">Sem estoque</Badge>
                        ) : ing.isLowStock ? (
                          <Badge variant="secondary">Baixo</Badge>
                        ) : (
                          <Badge variant="success">OK</Badge>
                        )}
                      </td>
                      <td className="py-3 text-right">
                        <div className="inline-flex gap-2">
                          {canAdjust && (
                            <Button
                              variant="secondary"
                              onClick={() => openMovementModal(ing.id, 'entry')}
                            >
                              Entrada
                            </Button>
                          )}
                          {canManage && (
                            <>
                              <Button variant="secondary" onClick={() => openEditIngredient(ing)}>
                                Editar
                              </Button>
                              <Button
                                variant="secondary"
                                onClick={() => void toggleIngredientActive(ing)}
                              >
                                {ing.active ? 'Desativar' : 'Ativar'}
                              </Button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* ABA 3: ESTOQUE & MOVIMENTAÇÕES */}
      {tab === 'stock' && (
        <Card className="p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <select
              value={movementFilterIng}
              onChange={(e) => setMovementFilterIng(e.target.value)}
              className="rounded-lg border border-border bg-card px-3 py-2 text-sm"
            >
              <option value="">Todos os ingredientes</option>
              {ingredients.map((ing) => (
                <option key={ing.id} value={ing.id}>
                  {ing.name}
                </option>
              ))}
            </select>
            {canAdjust && ingredients.length > 0 && (
              <Button variant="primary" onClick={() => openMovementModal(movementFilterIng || undefined, 'entry')}>
                <Plus className="mr-2 h-4 w-4" /> Registrar movimentação
              </Button>
            )}
          </div>

          {movements.length === 0 ? (
            <EmptyState
              title="Sem movimentações registradas"
              description="Entradas, baixas automáticas de pedidos, perdas e ajustes aparecerão aqui."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-border text-xs uppercase text-muted-foreground">
                    <th className="py-3 pr-4">Data</th>
                    <th className="py-3 pr-4">Ingrediente</th>
                    <th className="py-3 pr-4">Tipo</th>
                    <th className="py-3 pr-4">Variação</th>
                    <th className="py-3 pr-4">Saldo após</th>
                    <th className="py-3 pr-4">Motivo / Pedido</th>
                  </tr>
                </thead>
                <tbody>
                  {movements.map((mov) => {
                    const meta = MOVEMENT_LABELS[mov.movementType];
                    return (
                      <tr key={mov.id} className="border-b border-border/60">
                        <td className="py-3 pr-4 text-xs text-muted-foreground">
                          {new Date(mov.createdAt).toLocaleString('pt-BR')}
                        </td>
                        <td className="py-3 pr-4 font-medium">{mov.ingredientName}</td>
                        <td className="py-3 pr-4">
                          <Badge variant={meta.variant}>{meta.label}</Badge>
                        </td>
                        <td className="py-3 pr-4 font-semibold">
                          {mov.qtyDelta > 0 ? '+' : ''}
                          {formatQty(mov.qtyDelta, mov.unit)}
                        </td>
                        <td className="py-3 pr-4">{formatQty(mov.balanceAfter, mov.unit)}</td>
                        <td className="py-3 pr-4 text-xs text-muted-foreground">
                          {mov.reason ?? '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* ABA 4: FICHAS TÉCNICAS */}
      {tab === 'recipes' && (
        <div className="space-y-6">
          <Card className="p-5 space-y-4">
            <h2 className="text-base font-semibold">Produtos e Variações</h2>
            {recipesData.variants.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhuma variação de produto cadastrada no catálogo.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-border text-xs uppercase text-muted-foreground">
                      <th className="py-3 pr-4">Produto / Variação</th>
                      <th className="py-3 pr-4">Preço de venda</th>
                      <th className="py-3 pr-4">Custo ficha</th>
                      <th className="py-3 pr-4">Margem</th>
                      <th className="py-3 pr-4">Composição</th>
                      <th className="py-3 text-right">Ação</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recipesData.variants.map((target) => (
                      <tr key={target.targetId} className="border-b border-border/60">
                        <td className="py-3 pr-4 font-medium">{target.label}</td>
                        <td className="py-3 pr-4">{target.priceFromComposition?'Conforme composição':formatCurrencyBRL(target.salePriceCents / 100)}</td>
                        <td className="py-3 pr-4">
                          {target.recipe
                            ? formatCurrencyBRL(target.recipe.totalCostCents / 100)
                            : '—'}
                        </td>
                        <td className="py-3 pr-4">
                          {target.recipe && target.marginCents != null ? (
                            <span>
                              {formatCurrencyBRL(target.marginCents / 100)} ({target.marginPercent}%)
                            </span>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="py-3 pr-4 text-xs text-muted-foreground">
                          {target.recipe
                            ? target.recipe.items
                                .map((i) => `${i.ingredientName} (${formatQty(i.quantity, i.unit)})`)
                                .join(', ')
                            : 'Sem ficha técnica'}
                        </td>
                        <td className="py-3 text-right">
                          {canManage && (
                            <Button variant="secondary" onClick={() => openRecipeEditor(target)}>
                              {target.recipe ? 'Editar ficha' : 'Criar ficha'}
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {recipesData.modifierOptions.length > 0 && (
            <Card className="p-5 space-y-4">
              <h2 className="text-base font-semibold">Opções de Adicionais</h2>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-border text-xs uppercase text-muted-foreground">
                      <th className="py-3 pr-4">Adicional</th>
                      <th className="py-3 pr-4">Preço adicional</th>
                      <th className="py-3 pr-4">Custo ficha</th>
                      <th className="py-3 pr-4">Composição</th>
                      <th className="py-3 text-right">Ação</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recipesData.modifierOptions.map((target) => (
                      <tr key={target.targetId} className="border-b border-border/60">
                        <td className="py-3 pr-4 font-medium">{target.label}</td>
                        <td className="py-3 pr-4">{formatCurrencyBRL(target.salePriceCents / 100)}</td>
                        <td className="py-3 pr-4">
                          {target.recipe
                            ? formatCurrencyBRL(target.recipe.totalCostCents / 100)
                            : '—'}
                        </td>
                        <td className="py-3 pr-4 text-xs text-muted-foreground">
                          {target.recipe
                            ? target.recipe.items
                                .map((i) => `${i.ingredientName} (${formatQty(i.quantity, i.unit)})`)
                                .join(', ')
                            : 'Sem ficha técnica'}
                        </td>
                        <td className="py-3 text-right">
                          {canManage && (
                            <Button variant="secondary" onClick={() => openRecipeEditor(target)}>
                              {target.recipe ? 'Editar ficha' : 'Criar ficha'}
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </div>
      )}

      {/* MODAL: CRIAR / EDITAR INGREDIENTE */}
      {ingFormOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <Card className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-2xl p-5 sm:rounded-2xl sm:p-6">
            <h2 className="text-lg font-semibold">
              {editingIng ? 'Editar ingrediente' : 'Novo ingrediente'}
            </h2>
            <form onSubmit={(e) => void saveIngredient(e)} className="mt-4 space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium">Nome do insumo</label>
                <Input
                  required
                  value={ingName}
                  onChange={(e) => setIngName(e.target.value)}
                  placeholder="Ex.: Carne bovina blend"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium">Código interno</label>
                  <Input
                    value={ingCode}
                    onChange={(e) => setIngCode(e.target.value)}
                    placeholder="Opcional"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium">Unidade padrão</label>
                  <select
                    value={ingUnit}
                    onChange={(e) => setIngUnit(e.target.value as InventoryUnit)}
                    className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm"
                  >
                    {Object.entries(UNIT_LABELS).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium">Custo médio (R$ / {ingUnit})</label>
                  <Input
                    value={ingUnitCostReais}
                    onChange={(e) => setIngUnitCostReais(e.target.value)}
                    placeholder="0.00"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium">Estoque mínimo ({ingUnit})</label>
                  <Input
                    value={ingMinQty}
                    onChange={(e) => setIngMinQty(e.target.value)}
                    placeholder="0"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="secondary" onClick={() => setIngFormOpen(false)}>
                  Cancelar
                </Button>
                <Button type="submit" variant="primary" disabled={ingSaving}>
                  {ingSaving ? 'Salvando...' : 'Salvar'}
                </Button>
              </div>
            </form>
          </Card>
        </div>
      )}

      {/* MODAL: MOVIMENTAÇÃO DE ESTOQUE */}
      {movFormOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <Card className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-2xl p-5 sm:rounded-2xl sm:p-6">
            <h2 className="text-lg font-semibold">Movimentar estoque</h2>
            <form onSubmit={(e) => void saveMovement(e)} className="mt-4 space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium">Ingrediente</label>
                <select
                  value={movIngId}
                  onChange={(e) => {
                    const next = ingMap.get(e.target.value);
                    setMovIngId(e.target.value);
                    if (next) setMovUnit(next.unit);
                  }}
                  className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm"
                >
                  {ingredients.map((ing) => (
                    <option key={ing.id} value={ing.id}>
                      {ing.name} (Saldo: {formatQty(ing.currentQty, ing.unit)})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium">Tipo de movimentação</label>
                <select
                  value={movType}
                  onChange={(e) => setMovType(e.target.value as ManualInventoryMovementType)}
                  className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm"
                >
                  <option value="entry">Entrada (compra / reposição)</option>
                  <option value="adjustment">Ajuste manual (+/-)</option>
                  <option value="loss">Perda / vencimento (-)</option>
                  <option value="manual_out">Saída manual (-)</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium">Quantidade</label>
                  <Input
                    required
                    value={movQty}
                    onChange={(e) => setMovQty(e.target.value)}
                    placeholder={movType === 'adjustment' ? 'Ex.: 2 ou -1.5' : 'Ex.: 5'}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium">Unidade</label>
                  <select
                    value={movUnit}
                    onChange={(e) => setMovUnit(e.target.value as InventoryUnit)}
                    className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm"
                  >
                    {(selectedMovIng ? COMPATIBLE_UNITS[selectedMovIng.unitFamily] : ['unit']).map(
                      (u) => (
                        <option key={u} value={u}>
                          {u === 'unit' ? 'un' : u}
                        </option>
                      ),
                    )}
                  </select>
                </div>
              </div>
              {movType === 'entry' && (
                <div>
                  <label className="mb-1 block text-xs font-medium">Custo total da entrada (R$, opcional)</label>
                  <Input
                    value={movTotalCostReais}
                    onChange={(e) => setMovTotalCostReais(e.target.value)}
                    placeholder="Ex.: 120.00"
                  />
                </div>
              )}
              <div>
                <label className="mb-1 block text-xs font-medium">
                  Motivo {movType === 'adjustment' || movType === 'loss' ? '(obrigatório)' : '(opcional)'}
                </label>
                <Input
                  required={movType === 'adjustment' || movType === 'loss'}
                  value={movReason}
                  onChange={(e) => setMovReason(e.target.value)}
                  placeholder="Ex.: Compra fornecedor / Contagem inventário"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="secondary" onClick={() => setMovFormOpen(false)}>
                  Cancelar
                </Button>
                <Button type="submit" variant="primary" disabled={movSaving}>
                  {movSaving ? 'Registrando...' : 'Confirmar'}
                </Button>
              </div>
            </form>
          </Card>
        </div>
      )}

      {/* MODAL: FICHA TÉCNICA */}
      {editingTarget && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <Card className="max-h-[92dvh] w-full max-w-2xl overflow-y-auto rounded-t-2xl p-5 sm:rounded-2xl sm:p-6">
            <h2 className="text-lg font-semibold">Ficha técnica — {editingTarget.label}</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Preço de venda: {editingTarget.priceFromComposition?'Conforme composição':formatCurrencyBRL(editingTarget.salePriceCents / 100)} · Custo estimado desta ficha:{' '}
              {formatCurrencyBRL(liveRecipeCostCents / 100)} · Margem:{' '}
              {editingTarget.priceFromComposition?'Calculada no pedido':formatCurrencyBRL((editingTarget.salePriceCents - liveRecipeCostCents) / 100)}
            </p>
            <form onSubmit={(e) => void saveRecipe(e)} className="mt-4 space-y-4">
              <div className="space-y-3">
                {recipeItems.map((item, idx) => {
                  const ing = ingMap.get(item.ingredientId);
                  const units = ing ? COMPATIBLE_UNITS[ing.unitFamily] : ['unit'];
                  return (
                    <div key={idx} className="grid grid-cols-12 items-center gap-2">
                      <select
                        value={item.ingredientId}
                        onChange={(e) => {
                          const nextIng = ingMap.get(e.target.value);
                          setRecipeItems((prev) =>
                            prev.map((row, i) =>
                              i === idx
                                ? {
                                    ...row,
                                    ingredientId: e.target.value,
                                    unit: nextIng?.unit ?? row.unit,
                                  }
                                : row,
                            ),
                          );
                        }}
                        className="col-span-6 rounded-lg border border-border bg-card px-2 py-2 text-sm"
                      >
                        {ingredients.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.name}
                          </option>
                        ))}
                      </select>
                      <Input
                        className="col-span-3"
                        required
                        value={item.quantity}
                        onChange={(e) =>
                          setRecipeItems((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, quantity: e.target.value } : row,
                            ),
                          )
                        }
                        placeholder="Qtd"
                      />
                      <select
                        value={item.unit}
                        onChange={(e) =>
                          setRecipeItems((prev) =>
                            prev.map((row, i) =>
                              i === idx ? { ...row, unit: e.target.value as InventoryUnit } : row,
                            ),
                          )
                        }
                        className="col-span-2 rounded-lg border border-border bg-card px-2 py-2 text-sm"
                      >
                        {units.map((u) => (
                          <option key={u} value={u}>
                            {u === 'unit' ? 'un' : u}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() =>
                          setRecipeItems((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="col-span-1 flex justify-center text-muted-foreground hover:text-destructive"
                        aria-label="Remover ingrediente"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  );
                })}
                <Button type="button" variant="secondary" onClick={addRecipeLine}>
                  <Plus className="mr-2 h-4 w-4" /> Adicionar ingrediente
                </Button>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium">Observações</label>
                <Input
                  value={recipeNotes}
                  onChange={(e) => setRecipeNotes(e.target.value)}
                  placeholder="Opcional"
                />
              </div>
              <div className="flex items-center justify-between pt-2">
                {editingTarget.recipe ? (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => void deleteRecipe(editingTarget.recipe!.id)}
                  >
                    Excluir ficha
                  </Button>
                ) : (
                  <span />
                )}
                <div className="flex gap-2">
                  <Button type="button" variant="secondary" onClick={() => setEditingTarget(null)}>
                    Cancelar
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={recipeSaving || recipeItems.length === 0}
                  >
                    {recipeSaving ? 'Salvando...' : 'Salvar ficha técnica'}
                  </Button>
                </div>
              </div>
            </form>
          </Card>
        </div>
      )}
    </div>
  );
}


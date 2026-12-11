'use client';

import * as React from 'react';
import {
  AlertTriangle,
  ArrowDownUp,
  Boxes,
  ClipboardCheck,
  ClipboardList,
  Edit3,
  Package,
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
  type InventoryCostStatus,
  type InventoryMovementType,
  type InventoryPresentationKind,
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

type TabKey = 'overview' | 'ingredients' | 'stock' | 'counts' | 'recipes';

type PresentationRow = {
  id: string;
  ingredientId: string;
  name: string;
  kind: InventoryPresentationKind;
  contentAmount: number;
  contentUnit: InventoryUnit;
  baseQtyMilli: number;
  active: boolean;
  archivedAt: string | null;
};

type IngredientRow = {
  id: string;
  name: string;
  internalCode: string | null;
  unit: InventoryUnit;
  unitFamily: 'mass' | 'volume' | 'unit';
  unitCostCents: number;
  avgUnitCostCents: number | null;
  costStatus: InventoryCostStatus;
  costCoveragePercent: number;
  knownCostQtyMilli: number;
  knownCostQty: number;
  knownValueCents: number;
  stockValueCents: number;
  balanceVersion: number;
  active: boolean;
  archivedAt: string | null;
  currentQtyMilli: number;
  currentQty: number;
  minQtyMilli: number;
  minQty: number;
  isOutOfStock: boolean;
  isLowStock: boolean;
  hasOpening: boolean;
  presentations: PresentationRow[];
};

type MovementRow = {
  id: string;
  ingredientId: string;
  ingredientName: string;
  unit: InventoryUnit;
  movementType: InventoryMovementType;
  qtyDeltaMilli: number;
  qtyDelta: number;
  qtyBeforeMilli?: number;
  qtyBefore?: number;
  balanceAfterMilli: number;
  balanceAfter: number;
  unitCostCents: number | null;
  totalCostCents: number | null;
  costStatus: InventoryCostStatus | null;
  source: string | null;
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
    unknownCostCount: number;
    partialCostCount: number;
    incompleteValuationCount: number;
    openCountSessionsCount: number;
    recipesCount: number;
    totalStockValueCents: number;
  };
  lowStockItems: IngredientRow[];
  recentMovements: MovementRow[];
};

type CountSessionSummary = {
  id: string;
  name: string | null;
  status: 'open' | 'closed' | 'canceled';
  notes: string | null;
  createdAt: string;
  closedAt: string | null;
  canceledAt: string | null;
  cancelReason: string | null;
  totalItems: number;
  countedItems: number;
  divergentItems: number;
};

type CountSessionDetail = {
  id: string;
  name: string | null;
  status: 'open' | 'closed' | 'canceled';
  notes: string | null;
  createdAt: string;
  closedAt: string | null;
  canceledAt: string | null;
  cancelReason: string | null;
  items: Array<{
    id: string;
    ingredientId: string;
    ingredientName: string;
    unit: InventoryUnit;
    unitFamily: 'mass' | 'volume' | 'unit';
    theoreticalQtyMilli: number;
    theoreticalQty: number;
    balanceVersion: number;
    countedQtyMilli: number | null;
    countedQty: number | null;
    diffMilli: number | null;
    diffQty: number | null;
    reason: string | null;
    notes: string | null;
    movementId: string | null;
  }>;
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
  costKnown?: boolean;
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
    hasUnknownCost?: boolean;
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

const PRESENTATION_KIND_LABELS: Record<InventoryPresentationKind, string> = {
  box: 'Caixa',
  package: 'Pacote',
  sack: 'Saco',
  bucket: 'Balde',
  bale: 'Fardo',
  bottle: 'Garrafa',
  can: 'Lata',
  jar: 'Pote',
  other: 'Outro',
};

const COMPATIBLE_UNITS: Record<'mass' | 'volume' | 'unit', InventoryUnit[]> = {
  mass: ['g', 'kg'],
  volume: ['ml', 'l'],
  unit: ['unit'],
};

const MOVEMENT_LABELS: Record<
  InventoryMovementType,
  { label: string; variant: 'success' | 'secondary' | 'destructive' | 'outline' }
> = {
  entry: { label: 'Entrada', variant: 'success' },
  adjustment: { label: 'Ajuste', variant: 'outline' },
  loss: { label: 'Perda', variant: 'destructive' },
  manual_out: { label: 'Saída manual', variant: 'secondary' },
  order_consumption: { label: 'Baixa pedido', variant: 'secondary' },
  order_reversal: { label: 'Estorno pedido', variant: 'success' },
  opening: { label: 'Abertura', variant: 'success' },
  physical_count: { label: 'Inventário físico', variant: 'outline' },
  valuation_correction: { label: 'Valorização', variant: 'outline' },
};

function formatQty(qty: number, unit: InventoryUnit): string {
  return `${qty.toLocaleString('pt-BR', { maximumFractionDigits: 3 })} ${unit === 'unit' ? 'un' : unit}`;
}

export default function InventoryPage() {
  const { tenantId, storeId, stores, inventoryEnabled, loading: shellLoading, can } = useMerchantAdmin();
  const selectedStore = stores.find((s) => s.id === storeId);
  const requestSeqRef = React.useRef(0);

  const [tab, setTab] = React.useState<TabKey>('overview');
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [feedback, setFeedback] = React.useState('');

  const [overview, setOverview] = React.useState<OverviewResponse | null>(null);
  const [ingredients, setIngredients] = React.useState<IngredientRow[]>([]);
  const [blockOnInsufficient, setBlockOnInsufficient] = React.useState(false);
  const [movements, setMovements] = React.useState<MovementRow[]>([]);
  const [recipesData, setRecipesData] = React.useState<RecipesResponse>({ variants: [], modifierOptions: [] });
  const [countSessions, setCountSessions] = React.useState<CountSessionSummary[]>([]);
  const [activeCountSession, setActiveCountSession] = React.useState<CountSessionDetail | null>(null);

  const [search, setSearch] = React.useState('');
  const [ingFilter, setIngFilter] = React.useState<'all' | 'active' | 'archived' | 'low' | 'unknown_cost'>('active');
  const [movementFilterIng, setMovementFilterIng] = React.useState('');

  // Ingredient create/edit modal state
  const [ingFormOpen, setIngFormOpen] = React.useState(false);
  const [editingIng, setEditingIng] = React.useState<IngredientRow | null>(null);
  const [ingName, setIngName] = React.useState('');
  const [ingCode, setIngCode] = React.useState('');
  const [ingUnit, setIngUnit] = React.useState<InventoryUnit>('kg');
  const [ingMinQty, setIngMinQty] = React.useState('0');
  const [ingPresDrafts, setIngPresDrafts] = React.useState<
    Array<{ name: string; kind: InventoryPresentationKind; contentAmount: string; contentUnit: InventoryUnit }>
  >([]);
  const [ingWithOpening, setIngWithOpening] = React.useState(false);
  const [ingOpenQty, setIngOpenQty] = React.useState('');
  const [ingOpenCostMode, setIngOpenCostMode] = React.useState<'known' | 'unknown' | 'zero'>('known');
  const [ingOpenTotalReais, setIngOpenTotalReais] = React.useState('');
  const [ingOpenNotes, setIngOpenNotes] = React.useState('');
  const [ingIdemKey, setIngIdemKey] = React.useState('');
  const [ingSaving, setIngSaving] = React.useState(false);

  // Presentations modal state
  const [presIng, setPresIng] = React.useState<IngredientRow | null>(null);
  const [presName, setPresName] = React.useState('');
  const [presKind, setPresKind] = React.useState<InventoryPresentationKind>('box');
  const [presAmount, setPresAmount] = React.useState('');
  const [presUnit, setPresUnit] = React.useState<InventoryUnit>('kg');
  const [presSaving, setPresSaving] = React.useState(false);

  // Opening stock modal state
  const [openingIng, setOpeningIng] = React.useState<IngredientRow | null>(null);
  const [openPresId, setOpenPresId] = React.useState('');
  const [openPresQty, setOpenPresQty] = React.useState('');
  const [openQty, setOpenQty] = React.useState('');
  const [openCostMode, setOpenCostMode] = React.useState<'known' | 'unknown' | 'zero'>('known');
  const [openTotalReais, setOpenTotalReais] = React.useState('');
  const [openAcqQty, setOpenAcqQty] = React.useState('');
  const [openAcqPaidReais, setOpenAcqPaidReais] = React.useState('');
  const [openNotes, setOpenNotes] = React.useState('');
  const [openIdemKey, setOpenIdemKey] = React.useState('');
  const [openSaving, setOpenSaving] = React.useState(false);

  // Valuation correction modal state
  const [valIng, setValIng] = React.useState<IngredientRow | null>(null);
  const [valTotalReais, setValTotalReais] = React.useState('');
  const [valReason, setValReason] = React.useState('');
  const [valIdemKey, setValIdemKey] = React.useState('');
  const [valSaving, setValSaving] = React.useState(false);

  // Movement modal state
  const [movFormOpen, setMovFormOpen] = React.useState(false);
  const [movIngId, setMovIngId] = React.useState('');
  const [movType, setMovType] = React.useState<ManualInventoryMovementType>('entry');
  const [movQty, setMovQty] = React.useState('');
  const [movUnit, setMovUnit] = React.useState<InventoryUnit>('kg');
  const [movTotalCostReais, setMovTotalCostReais] = React.useState('');
  const [movReason, setMovReason] = React.useState('');
  const [movIdemKey, setMovIdemKey] = React.useState('');
  const [movSaving, setMovSaving] = React.useState(false);

  // Physical count create modal & draft edits
  const [countModalOpen, setCountModalOpen] = React.useState(false);
  const [countName, setCountName] = React.useState('');
  const [countNotes, setCountNotes] = React.useState('');
  const [countSelectedIds, setCountSelectedIds] = React.useState<string[]>([]);
  const [countSaving, setCountSaving] = React.useState(false);
  const [countItemDrafts, setCountItemDrafts] = React.useState<
    Record<string, { qty: string; reason: string }>
  >({});
  const [countActionBusy, setCountActionBusy] = React.useState(false);

  // Recipe editor modal state
  const [editingTarget, setEditingTarget] = React.useState<RecipeTarget | null>(null);
  const [recipeNotes, setRecipeNotes] = React.useState('');
  const [recipeItems, setRecipeItems] = React.useState<
    Array<{ ingredientId: string; quantity: string; unit: InventoryUnit }>
  >([]);
  const [recipeSaving, setRecipeSaving] = React.useState(false);

  const canView = can(Permissions.INVENTORY_VIEW);
  const canManage = can(Permissions.INVENTORY_MANAGE);
  const canAdjust = can(Permissions.INVENTORY_ADJUST);

  // Clear store-scoped modals on store switch to avoid cross-store bleed
  React.useEffect(() => {
    setActiveCountSession(null);
    setOpeningIng(null);
    setValIng(null);
    setMovFormOpen(false);
    setCountModalOpen(false);
  }, [storeId]);

  const loadAll = React.useCallback(async () => {
    if (!tenantId || !storeId || !inventoryEnabled || !canView) {
      setLoading(false);
      return;
    }
    const seq = ++requestSeqRef.current;
    setError('');
    try {
      const [ov, ingRes, movRes, recRes, cntRes] = await Promise.all([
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
        apiClient<CountSessionSummary[]>('/inventory/counts', { tenantId, storeId }),
      ]);
      if (seq !== requestSeqRef.current) return;
      setOverview(ov);
      setIngredients(ingRes.items);
      setBlockOnInsufficient(ingRes.blockOnInsufficientStock);
      setMovements(movRes);
      setRecipesData(recRes);
      setCountSessions(cntRes);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      setError(err instanceof Error ? err.message : 'Erro ao carregar módulo de estoque.');
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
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
    setIngMinQty('0');
    setIngPresDrafts([]);
    setIngWithOpening(false);
    setIngOpenQty('');
    setIngOpenCostMode('known');
    setIngOpenTotalReais('');
    setIngOpenNotes('');
    setIngIdemKey(crypto.randomUUID());
    setIngFormOpen(true);
  }

  function openEditIngredient(ing: IngredientRow) {
    setEditingIng(ing);
    setIngName(ing.name);
    setIngCode(ing.internalCode ?? '');
    setIngUnit(ing.unit);
    setIngMinQty(String(ing.minQty));
    setIngPresDrafts([]);
    setIngWithOpening(false);
    setIngFormOpen(true);
  }

  async function saveIngredient(e: React.FormEvent) {
    e.preventDefault();
    if (ingSaving) return;
    setIngSaving(true);
    setError('');
    setFeedback('');
    try {
      const minQty = Math.max(0, Number(ingMinQty.replace(',', '.') || 0));
      if (editingIng) {
        await apiClient(`/inventory/ingredients/${editingIng.id}`, {
          method: 'PATCH',
          tenantId,
          storeId,
          body: JSON.stringify({
            name: ingName.trim(),
            internalCode: ingCode.trim() || null,
            minQty,
          }),
        });
        setFeedback('Ingrediente atualizado com sucesso.');
      } else {
        const presentations = ingPresDrafts
          .filter((p) => p.name.trim() && Number(p.contentAmount.replace(',', '.')) > 0)
          .map((p) => ({
            name: p.name.trim(),
            kind: p.kind,
            contentAmount: Number(p.contentAmount.replace(',', '.')),
            contentUnit: p.contentUnit,
          }));
        let opening: Record<string, unknown> | null = null;
        if (ingWithOpening) {
          const qty = ingOpenCostMode === 'zero' ? 0 : Number(ingOpenQty.replace(',', '.'));
          const costKnown = ingOpenCostMode !== 'unknown';
          const totalCostCents =
            ingOpenCostMode === 'known'
              ? Math.round(Number(ingOpenTotalReais.replace(',', '.') || 0) * 100)
              : ingOpenCostMode === 'zero'
                ? 0
                : null;
          opening = {
            quantity: qty,
            unit: ingUnit,
            costKnown,
            totalCostCents,
            notes: ingOpenNotes.trim() || null,
          };
        }
        const endpoint = opening ? '/inventory/ingredients/with-opening' : '/inventory/ingredients';
        await apiClient(endpoint, {
          method: 'POST',
          tenantId,
          storeId,
          body: JSON.stringify({
            name: ingName.trim(),
            internalCode: ingCode.trim() || null,
            unit: ingUnit,
            minQty,
            active: true,
            presentations,
            opening,
            idempotencyKey: ingIdemKey || crypto.randomUUID(),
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
      setFeedback(ing.active ? 'Insumo arquivado.' : 'Insumo reativado.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao alterar status do ingrediente.');
    }
  }

  function openPresentationsModal(ing: IngredientRow) {
    setPresIng(ing);
    setPresName('');
    setPresKind('box');
    setPresAmount('');
    setPresUnit(ing.unit);
  }

  async function addPresentation(e: React.FormEvent) {
    e.preventDefault();
    if (!presIng || presSaving) return;
    setPresSaving(true);
    setError('');
    try {
      await apiClient(`/inventory/ingredients/${presIng.id}/presentations`, {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          name: presName.trim(),
          kind: presKind,
          contentAmount: Number(presAmount.replace(',', '.')),
          contentUnit: presUnit,
        }),
      });
      setPresName('');
      setPresAmount('');
      setFeedback('Apresentação cadastrada.');
      await loadAll();
      setPresIng((prev) => ingredients.find((i) => i.id === prev?.id) ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao cadastrar apresentação.');
    } finally {
      setPresSaving(false);
    }
  }

  async function togglePresentationActive(ingId: string, pres: PresentationRow) {
    setError('');
    try {
      await apiClient(`/inventory/ingredients/${ingId}/presentations/${pres.id}/status`, {
        method: 'PATCH',
        tenantId,
        storeId,
        body: JSON.stringify({ active: !pres.active }),
      });
      await loadAll();
      setPresIng(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao alterar apresentação.');
    }
  }

  function openOpeningModal(ing: IngredientRow) {
    setOpeningIng(ing);
    setOpenPresId('');
    setOpenPresQty('');
    setOpenQty('');
    setOpenCostMode('known');
    setOpenTotalReais('');
    setOpenAcqQty('');
    setOpenAcqPaidReais('');
    setOpenNotes('');
    setOpenIdemKey(crypto.randomUUID());
  }

  // Proportional helper for opening stock (e.g., bought 10 kg for R$ 120, has 6.5 kg -> R$ 78)
  function applyProportionalOpeningHelper(nextRemainingQty: string, nextAcqQty: string, nextPaid: string) {
    const rem = Number(nextRemainingQty.replace(',', '.'));
    const acq = Number(nextAcqQty.replace(',', '.'));
    const paid = Number(nextPaid.replace(',', '.'));
    if (Number.isFinite(rem) && rem > 0 && Number.isFinite(acq) && acq > 0 && Number.isFinite(paid) && paid >= 0) {
      const proportional = (rem / acq) * paid;
      setOpenTotalReais(proportional.toFixed(2));
    }
  }

  async function saveOpeningStock(e: React.FormEvent) {
    e.preventDefault();
    if (!openingIng || openSaving) return;
    setOpenSaving(true);
    setError('');
    setFeedback('');
    try {
      const qty = openCostMode === 'zero' ? 0 : Number(openQty.replace(',', '.'));
      const costKnown = openCostMode !== 'unknown';
      const totalCostCents =
        openCostMode === 'known'
          ? Math.round(Number(openTotalReais.replace(',', '.') || 0) * 100)
          : openCostMode === 'zero'
            ? 0
            : null;
      await apiClient(`/inventory/ingredients/${openingIng.id}/opening`, {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          quantity: qty,
          unit: openingIng.unit,
          presentationId: openPresId || null,
          presentationQty: openPresId && openPresQty ? Number(openPresQty.replace(',', '.')) : null,
          costKnown,
          totalCostCents,
          notes: openNotes.trim() || null,
          idempotencyKey: openIdemKey,
        }),
      });
      setOpeningIng(null);
      setFeedback('Estoque inicial registrado com sucesso.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao registrar estoque inicial.');
    } finally {
      setOpenSaving(false);
    }
  }

  function openValuationModal(ing: IngredientRow) {
    setValIng(ing);
    setValTotalReais(ing.knownValueCents > 0 ? (ing.knownValueCents / 100).toFixed(2) : '');
    setValReason('');
    setValIdemKey(crypto.randomUUID());
  }

  async function saveValuation(e: React.FormEvent) {
    e.preventDefault();
    if (!valIng || valSaving) return;
    setValSaving(true);
    setError('');
    setFeedback('');
    try {
      const totalValueCents = Math.round(Number(valTotalReais.replace(',', '.') || 0) * 100);
      await apiClient(`/inventory/ingredients/${valIng.id}/valuation`, {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          totalValueCents,
          expectedVersion: valIng.balanceVersion,
          reason: valReason.trim(),
          idempotencyKey: valIdemKey,
        }),
      });
      setValIng(null);
      setFeedback('Valorização atualizada sem alteração física.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar valorização.');
    } finally {
      setValSaving(false);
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
    setMovIdemKey(crypto.randomUUID());
    setMovFormOpen(true);
  }

  async function saveMovement(e: React.FormEvent) {
    e.preventDefault();
    if (movSaving) return;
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
          idempotencyKey: movIdemKey || crypto.randomUUID(),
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

  async function openCountSessionDetail(sessionId: string) {
    setError('');
    try {
      const detail = await apiClient<CountSessionDetail>(`/inventory/counts/${sessionId}`, {
        tenantId,
        storeId,
      });
      setActiveCountSession(detail);
      const drafts: Record<string, { qty: string; reason: string }> = {};
      for (const item of detail.items) {
        drafts[item.ingredientId] = {
          qty: item.countedQty != null ? String(item.countedQty) : '',
          reason: item.reason ?? '',
        };
      }
      setCountItemDrafts(drafts);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao abrir sessão de inventário.');
    }
  }

  async function createCountSession(e: React.FormEvent) {
    e.preventDefault();
    if (countSaving || countSelectedIds.length === 0) return;
    setCountSaving(true);
    setError('');
    try {
      const created = await apiClient<CountSessionDetail>('/inventory/counts', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          ingredientIds: countSelectedIds,
          name: countName.trim() || null,
          notes: countNotes.trim() || null,
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      setCountModalOpen(false);
      setCountName('');
      setCountNotes('');
      await loadAll();
      await openCountSessionDetail(created.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar inventário físico.');
    } finally {
      setCountSaving(false);
    }
  }

  async function saveCountItem(ingredientId: string, unit: InventoryUnit) {
    if (!activeCountSession) return;
    const draft = countItemDrafts[ingredientId];
    const raw = draft?.qty.trim() ?? '';
    const countedQuantity = raw === '' ? null : Number(raw.replace(',', '.'));
    setError('');
    try {
      await apiClient(`/inventory/counts/${activeCountSession.id}/items/${ingredientId}`, {
        method: 'PUT',
        tenantId,
        storeId,
        body: JSON.stringify({
          countedQuantity,
          unit,
          reason: draft?.reason.trim() || null,
        }),
      });
      await openCountSessionDetail(activeCountSession.id);
      setFeedback('Contagem do item salva.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar contagem do item.');
    }
  }

  async function refreshCountSession() {
    if (!activeCountSession || countActionBusy) return;
    setCountActionBusy(true);
    setError('');
    try {
      const res = await apiClient<{ refreshedCount: number }>(
        `/inventory/counts/${activeCountSession.id}/refresh`,
        { method: 'POST', tenantId, storeId },
      );
      setFeedback(`${res.refreshedCount} item(ns) atualizado(s) com o saldo atual. Reconte os itens atualizados.`);
      await openCountSessionDetail(activeCountSession.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar saldos do inventário.');
    } finally {
      setCountActionBusy(false);
    }
  }

  async function closeCountSession() {
    if (!activeCountSession || countActionBusy) return;
    setCountActionBusy(true);
    setError('');
    try {
      await apiClient(`/inventory/counts/${activeCountSession.id}/close`, {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({ idempotencyKey: crypto.randomUUID() }),
      });
      setFeedback('Inventário físico encerrado e divergências ajustadas.');
      await loadAll();
      await openCountSessionDetail(activeCountSession.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao encerrar inventário.');
    } finally {
      setCountActionBusy(false);
    }
  }

  async function cancelCountSession() {
    if (!activeCountSession || countActionBusy) return;
    setCountActionBusy(true);
    setError('');
    try {
      await apiClient(`/inventory/counts/${activeCountSession.id}/cancel`, {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({ reason: 'Cancelado pelo operador' }),
      });
      setFeedback('Sessão de inventário cancelada.');
      await loadAll();
      await openCountSessionDetail(activeCountSession.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao cancelar inventário.');
    } finally {
      setCountActionBusy(false);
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
      setRecipeItems([{ ingredientId: firstIng.id, quantity: '1', unit: firstIng.unit }]);
    } else {
      setRecipeItems([]);
    }
  }

  function addRecipeLine() {
    const usedIds = new Set(recipeItems.map((i) => i.ingredientId));
    const candidate = ingredients.find((i) => !usedIds.has(i.id)) ?? ingredients[0];
    if (!candidate) return;
    setRecipeItems((prev) => [...prev, { ingredientId: candidate.id, quantity: '1', unit: candidate.unit }]);
  }

  async function saveRecipe(e: React.FormEvent) {
    e.preventDefault();
    if (!editingTarget || recipeSaving) return;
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
    if (ingFilter === 'active' && !ing.active) return false;
    if (ingFilter === 'archived' && ing.active) return false;
    if (ingFilter === 'low' && (!ing.active || !ing.isLowStock)) return false;
    if (ingFilter === 'unknown_cost' && (!ing.active || (ing.costStatus !== 'unknown' && ing.costStatus !== 'partial'))) {
      return false;
    }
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
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight">Estoque e Ficha Técnica</h1>
            {selectedStore && <Badge variant="outline">Loja: {selectedStore.name}</Badge>}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Cadastro de insumos, apresentações, estoque inicial, valorização por loja e inventários físicos.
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
              <Plus className="mr-2 h-4 w-4" /> Novo insumo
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
            { key: 'ingredients', label: 'Insumos', icon: ClipboardList },
            { key: 'stock', label: 'Movimentações', icon: ArrowDownUp },
            { key: 'counts', label: 'Inventários físicos', icon: ClipboardCheck },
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
              <p className="text-xs font-medium uppercase text-muted-foreground">Insumos ativos</p>
              <p className="mt-2 text-2xl font-bold">{overview.summary.activeIngredients}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {overview.summary.recipesCount} fichas técnicas · {overview.summary.openCountSessionsCount} inventário(s) aberto(s)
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
              <p className="text-xs font-medium uppercase text-muted-foreground">Valor conhecido (loja)</p>
              <p className="mt-2 text-2xl font-bold">
                {formatCurrencyBRL(overview.summary.totalStockValueCents / 100)}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                {overview.summary.incompleteValuationCount > 0
                  ? `${overview.summary.incompleteValuationCount} insumo(s) com custo desconhecido ou parcial`
                  : 'Cobertura de valorização completa'}
              </p>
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
                          <Button variant="secondary" onClick={() => openMovementModal(item.id, 'entry')}>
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
                          <p className="truncate text-xs text-muted-foreground">{mov.reason ?? meta.label}</p>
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

      {/* ABA 2: INSUMOS */}
      {tab === 'ingredients' && (
        <Card className="p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                placeholder="Buscar insumo ou código..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-64"
              />
              <select
                value={ingFilter}
                onChange={(e) => setIngFilter(e.target.value as any)}
                className="rounded-lg border border-border bg-card px-3 py-2 text-sm"
              >
                <option value="active">Ativos</option>
                <option value="low">Estoque baixo</option>
                <option value="unknown_cost">Custo desconhecido / parcial</option>
                <option value="archived">Arquivados</option>
                <option value="all">Todos</option>
              </select>
            </div>
            {canManage && (
              <Button variant="primary" onClick={openNewIngredient}>
                <Plus className="mr-2 h-4 w-4" /> Cadastrar insumo
              </Button>
            )}
          </div>

          {filteredIngredients.length === 0 ? (
            <EmptyState
              title="Nenhum insumo encontrado"
              description="Cadastre os insumos utilizados nos seus produtos para controlar saldo, apresentações e valorização."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-border text-xs uppercase text-muted-foreground">
                    <th className="py-3 pr-4">Insumo</th>
                    <th className="py-3 pr-4">Saldo físico</th>
                    <th className="py-3 pr-4">Custo médio</th>
                    <th className="py-3 pr-4">Valor conhecido</th>
                    <th className="py-3 pr-4">Apresentações</th>
                    <th className="py-3 pr-4">Status</th>
                    <th className="py-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredIngredients.map((ing) => (
                    <tr key={ing.id} className="border-b border-border/60">
                      <td className="py-3 pr-4">
                        <p className="font-medium">{ing.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {UNIT_LABELS[ing.unit]}
                          {ing.internalCode ? ` · Cód: ${ing.internalCode}` : ''}
                        </p>
                      </td>
                      <td className="py-3 pr-4">
                        <p className="font-semibold">{formatQty(ing.currentQty, ing.unit)}</p>
                        <p className="text-xs text-muted-foreground">
                          Mín: {formatQty(ing.minQty, ing.unit)}
                        </p>
                      </td>
                      <td className="py-3 pr-4">
                        {ing.avgUnitCostCents != null ? (
                          <span>{formatCurrencyBRL(ing.avgUnitCostCents / 100)} / {ing.unit === 'unit' ? 'un' : ing.unit}</span>
                        ) : ing.currentQtyMilli > 0 ? (
                          <Badge variant="outline">Desconhecido</Badge>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="py-3 pr-4">
                        {ing.costStatus === 'known' ? (
                          <span>{formatCurrencyBRL(ing.knownValueCents / 100)}</span>
                        ) : ing.costStatus === 'partial' ? (
                          <div>
                            <span>{formatCurrencyBRL(ing.knownValueCents / 100)}</span>
                            <p className="text-xs text-amber-600">Parcial ({ing.costCoveragePercent}%)</p>
                          </div>
                        ) : ing.costStatus === 'unknown' ? (
                          <Badge variant="outline">Sem valorização</Badge>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="py-3 pr-4 text-xs text-muted-foreground">
                        {ing.presentations.filter((p) => p.active).length > 0
                          ? ing.presentations
                              .filter((p) => p.active)
                              .map((p) => p.name)
                              .join(', ')
                          : 'Padrão'}
                      </td>
                      <td className="py-3 pr-4">
                        {!ing.active ? (
                          <Badge variant="outline">Arquivado</Badge>
                        ) : ing.isOutOfStock ? (
                          <Badge variant="destructive">Sem estoque</Badge>
                        ) : ing.isLowStock ? (
                          <Badge variant="secondary">Baixo</Badge>
                        ) : (
                          <Badge variant="success">OK</Badge>
                        )}
                      </td>
                      <td className="py-3 text-right">
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          {canAdjust && ing.active && !ing.hasOpening && ing.currentQtyMilli === 0 && (
                            <Button variant="primary" onClick={() => openOpeningModal(ing)}>
                              Abrir estoque
                            </Button>
                          )}
                          {canAdjust && ing.currentQtyMilli > 0 && (
                            <Button variant="secondary" onClick={() => openValuationModal(ing)}>
                              Valorizar
                            </Button>
                          )}
                          {canAdjust && ing.active && (
                            <Button variant="secondary" onClick={() => openMovementModal(ing.id, 'entry')}>
                              Movimentar
                            </Button>
                          )}
                          {canManage && (
                            <>
                              <Button variant="secondary" onClick={() => openPresentationsModal(ing)}>
                                <Package className="mr-1 h-3.5 w-3.5" /> Embalagens
                              </Button>
                              <Button variant="secondary" onClick={() => openEditIngredient(ing)}>
                                Editar
                              </Button>
                              <Button variant="secondary" onClick={() => void toggleIngredientActive(ing)}>
                                {ing.active ? 'Arquivar' : 'Reativar'}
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

      {/* ABA 3: MOVIMENTAÇÕES */}
      {tab === 'stock' && (
        <Card className="p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <select
              value={movementFilterIng}
              onChange={(e) => setMovementFilterIng(e.target.value)}
              className="rounded-lg border border-border bg-card px-3 py-2 text-sm"
            >
              <option value="">Todos os insumos</option>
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
              description="Aberturas, entradas, inventários físicos, baixas de pedidos e valorizações aparecerão aqui."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-border text-xs uppercase text-muted-foreground">
                    <th className="py-3 pr-4">Data</th>
                    <th className="py-3 pr-4">Insumo</th>
                    <th className="py-3 pr-4">Tipo</th>
                    <th className="py-3 pr-4">Variação</th>
                    <th className="py-3 pr-4">Saldo após</th>
                    <th className="py-3 pr-4">Valor / Custo</th>
                    <th className="py-3 pr-4">Motivo / Origem</th>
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
                        <td className="py-3 pr-4 text-xs">
                          {mov.totalCostCents != null ? (
                            <span>{formatCurrencyBRL(mov.totalCostCents / 100)}</span>
                          ) : mov.costStatus === 'unknown' ? (
                            <span className="text-muted-foreground">Desconhecido</span>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="py-3 pr-4 text-xs text-muted-foreground">{mov.reason ?? '—'}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* ABA 4: INVENTÁRIOS FÍSICOS */}
      {tab === 'counts' && (
        <div className="space-y-6">
          {!activeCountSession ? (
            <Card className="p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold">Sessões de inventário físico</h2>
                  <p className="text-xs text-muted-foreground">
                    Realize contagens por loja com detecção de movimentação concorrente.
                  </p>
                </div>
                {canAdjust && ingredients.some((i) => i.active) && (
                  <Button
                    variant="primary"
                    onClick={() => {
                      setCountSelectedIds(ingredients.filter((i) => i.active).map((i) => i.id));
                      setCountModalOpen(true);
                    }}
                  >
                    <Plus className="mr-2 h-4 w-4" /> Novo inventário
                  </Button>
                )}
              </div>

              {countSessions.length === 0 ? (
                <EmptyState
                  title="Nenhum inventário físico registrado"
                  description="Inicie uma contagem para comparar o saldo teórico com o físico da loja."
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-border text-xs uppercase text-muted-foreground">
                        <th className="py-3 pr-4">Sessão</th>
                        <th className="py-3 pr-4">Status</th>
                        <th className="py-3 pr-4">Progresso</th>
                        <th className="py-3 pr-4">Divergências</th>
                        <th className="py-3 text-right">Ação</th>
                      </tr>
                    </thead>
                    <tbody>
                      {countSessions.map((s) => (
                        <tr key={s.id} className="border-b border-border/60">
                          <td className="py-3 pr-4">
                            <p className="font-medium">{s.name ?? 'Contagem de estoque'}</p>
                            <p className="text-xs text-muted-foreground">
                              {new Date(s.createdAt).toLocaleString('pt-BR')}
                            </p>
                          </td>
                          <td className="py-3 pr-4">
                            <Badge
                              variant={
                                s.status === 'closed'
                                  ? 'success'
                                  : s.status === 'canceled'
                                    ? 'outline'
                                    : 'secondary'
                              }
                            >
                              {s.status === 'open' ? 'Aberto' : s.status === 'closed' ? 'Encerrado' : 'Cancelado'}
                            </Badge>
                          </td>
                          <td className="py-3 pr-4">
                            {s.countedItems}/{s.totalItems} contados
                          </td>
                          <td className="py-3 pr-4">{s.divergentItems}</td>
                          <td className="py-3 text-right">
                            <Button variant="secondary" onClick={() => void openCountSessionDetail(s.id)}>
                              {s.status === 'open' ? 'Continuar contagem' : 'Visualizar'}
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
          ) : (
            <Card className="p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-semibold">
                      {activeCountSession.name ?? 'Contagem de estoque'}
                    </h2>
                    <Badge variant={activeCountSession.status === 'open' ? 'secondary' : 'outline'}>
                      {activeCountSession.status === 'open'
                        ? 'Aberto'
                        : activeCountSession.status === 'closed'
                          ? 'Encerrado'
                          : 'Cancelado'}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Todos os itens devem ser contados explicitamente antes do encerramento.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" onClick={() => setActiveCountSession(null)}>
                    Voltar à lista
                  </Button>
                  {activeCountSession.status === 'open' && canAdjust && (
                    <>
                      <Button variant="secondary" disabled={countActionBusy} onClick={() => void refreshCountSession()}>
                        Atualizar saldos
                      </Button>
                      <Button variant="secondary" disabled={countActionBusy} onClick={() => void cancelCountSession()}>
                        Cancelar
                      </Button>
                      <Button variant="primary" disabled={countActionBusy} onClick={() => void closeCountSession()}>
                        Encerrar inventário
                      </Button>
                    </>
                  )}
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-border text-xs uppercase text-muted-foreground">
                      <th className="py-3 pr-4">Insumo</th>
                      <th className="py-3 pr-4">Saldo teórico</th>
                      <th className="py-3 pr-4">Qtd física</th>
                      <th className="py-3 pr-4">Diferença</th>
                      <th className="py-3 pr-4">Motivo (se divergente)</th>
                      <th className="py-3 text-right">Salvar item</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeCountSession.items.map((item) => {
                      const draft = countItemDrafts[item.ingredientId] ?? { qty: '', reason: '' };
                      const parsed = draft.qty.trim() === '' ? null : Number(draft.qty.replace(',', '.'));
                      const diff = parsed !== null && Number.isFinite(parsed) ? parsed - item.theoreticalQty : null;
                      return (
                        <tr key={item.id} className="border-b border-border/60">
                          <td className="py-3 pr-4 font-medium">{item.ingredientName}</td>
                          <td className="py-3 pr-4">{formatQty(item.theoreticalQty, item.unit)}</td>
                          <td className="py-3 pr-4">
                            <Input
                              disabled={activeCountSession.status !== 'open' || !canAdjust}
                              value={draft.qty}
                              onChange={(e) =>
                                setCountItemDrafts((prev) => ({
                                  ...prev,
                                  [item.ingredientId]: { ...draft, qty: e.target.value },
                                }))
                              }
                              placeholder={`Em ${item.unit === 'unit' ? 'un' : item.unit}`}
                              className="w-28"
                            />
                          </td>
                          <td className="py-3 pr-4">
                            {diff !== null ? (
                              <span className={diff === 0 ? 'text-muted-foreground' : 'font-semibold'}>
                                {diff > 0 ? '+' : ''}
                                {formatQty(diff, item.unit)}
                              </span>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="py-3 pr-4">
                            <Input
                              disabled={activeCountSession.status !== 'open' || !canAdjust}
                              value={draft.reason}
                              onChange={(e) =>
                                setCountItemDrafts((prev) => ({
                                  ...prev,
                                  [item.ingredientId]: { ...draft, reason: e.target.value },
                                }))
                              }
                              placeholder="Obrigatório se houver diferença"
                              className="w-56"
                            />
                          </td>
                          <td className="py-3 text-right">
                            {activeCountSession.status === 'open' && canAdjust && (
                              <Button
                                variant="secondary"
                                onClick={() => void saveCountItem(item.ingredientId, item.unit)}
                              >
                                Salvar
                              </Button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </div>
      )}

      {/* ABA 5: FICHAS TÉCNICAS */}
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
                        <td className="py-3 pr-4">
                          {target.priceFromComposition
                            ? 'Conforme composição'
                            : formatCurrencyBRL(target.salePriceCents / 100)}
                        </td>
                        <td className="py-3 pr-4">
                          {target.recipe ? (
                            target.recipe.hasUnknownCost ? (
                              <Badge variant="outline">Custo incompleto</Badge>
                            ) : (
                              formatCurrencyBRL(target.recipe.totalCostCents / 100)
                            )
                          ) : (
                            '—'
                          )}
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
                          {target.recipe ? (
                            target.recipe.hasUnknownCost ? (
                              <Badge variant="outline">Custo incompleto</Badge>
                            ) : (
                              formatCurrencyBRL(target.recipe.totalCostCents / 100)
                            )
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
            </Card>
          )}
        </div>
      )}

      {/* MODAL: CRIAR / EDITAR INSUMO */}
      {ingFormOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <Card className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-2xl p-5 sm:rounded-2xl sm:p-6">
            <h2 className="text-lg font-semibold">
              {editingIng ? 'Editar insumo' : 'Novo insumo'}
            </h2>
            <form onSubmit={(e) => void saveIngredient(e)} className="mt-4 space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium">Nome do insumo</label>
                <Input
                  required
                  value={ingName}
                  onChange={(e) => setIngName(e.target.value)}
                  placeholder="Ex.: Farinha de trigo"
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
                  <label className="mb-1 block text-xs font-medium">Unidade de referência</label>
                  <select
                    disabled={Boolean(editingIng)}
                    value={ingUnit}
                    onChange={(e) => setIngUnit(e.target.value as InventoryUnit)}
                    className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm disabled:opacity-60"
                  >
                    {Object.entries(UNIT_LABELS).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium">
                  Estoque mínimo na loja ({ingUnit === 'unit' ? 'un' : ingUnit})
                </label>
                <Input value={ingMinQty} onChange={(e) => setIngMinQty(e.target.value)} placeholder="0" />
              </div>

              {!editingIng && (
                <>
                  <div className="space-y-2 rounded-lg border border-border p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold uppercase text-muted-foreground">
                        Apresentações de compra (opcional)
                      </span>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() =>
                          setIngPresDrafts((prev) => [
                            ...prev,
                            { name: '', kind: 'box', contentAmount: '', contentUnit: ingUnit },
                          ])
                        }
                      >
                        + Embalagem
                      </Button>
                    </div>
                    {ingPresDrafts.map((p, idx) => (
                      <div key={idx} className="flex flex-col gap-2 sm:flex-row sm:items-center">
                        <div className="min-w-0 flex-1">
                          <Input
                            placeholder="Ex.: Balde 10 kg"
                            value={p.name}
                            onChange={(e) =>
                              setIngPresDrafts((prev) =>
                                prev.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row)),
                              )
                            }
                          />
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="w-24">
                            <Input
                              placeholder="Qtd"
                              value={p.contentAmount}
                              onChange={(e) =>
                                setIngPresDrafts((prev) =>
                                  prev.map((row, i) =>
                                    i === idx ? { ...row, contentAmount: e.target.value } : row,
                                  ),
                                )
                              }
                            />
                          </div>
                          <select
                            className="rounded-lg border border-border bg-card px-2 py-2 text-sm"
                            value={p.contentUnit}
                            onChange={(e) =>
                              setIngPresDrafts((prev) =>
                                prev.map((row, i) =>
                                  i === idx ? { ...row, contentUnit: e.target.value as InventoryUnit } : row,
                                ),
                              )
                            }
                          >
                            {COMPATIBLE_UNITS[getInventoryUnitFamily(ingUnit)].map((u) => (
                              <option key={u} value={u}>
                                {u === 'unit' ? 'un' : u}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => setIngPresDrafts((prev) => prev.filter((_, i) => i !== idx))}
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-destructive"
                            aria-label="Remover apresentação"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>

                  {canAdjust && (
                    <div className="space-y-3 rounded-lg border border-border p-3">
                      <label className="flex items-center gap-2 text-sm font-medium">
                        <input
                          type="checkbox"
                          checked={ingWithOpening}
                          onChange={(e) => setIngWithOpening(e.target.checked)}
                        />
                        Informar estoque inicial nesta loja agora
                      </label>
                      {ingWithOpening && (
                        <div className="space-y-3">
                          <div className="grid grid-cols-2 gap-3">
                            <div>
                              <label className="mb-1 block text-xs font-medium">Custo inicial</label>
                              <select
                                value={ingOpenCostMode}
                                onChange={(e) => setIngOpenCostMode(e.target.value as any)}
                                className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm"
                              >
                                <option value="known">Valor conhecido</option>
                                <option value="unknown">Custo desconhecido</option>
                                <option value="zero">Saldo zero conhecido</option>
                              </select>
                            </div>
                            {ingOpenCostMode !== 'zero' && (
                              <div>
                                <label className="mb-1 block text-xs font-medium">
                                  Qtd inicial ({ingUnit === 'unit' ? 'un' : ingUnit})
                                </label>
                                <Input
                                  required
                                  value={ingOpenQty}
                                  onChange={(e) => setIngOpenQty(e.target.value)}
                                  placeholder="Ex.: 6.5"
                                />
                              </div>
                            )}
                          </div>
                          {ingOpenCostMode === 'known' && (
                            <div>
                              <label className="mb-1 block text-xs font-medium">
                                Valor total da quantidade inicial (R$)
                              </label>
                              <Input
                                required
                                value={ingOpenTotalReais}
                                onChange={(e) => setIngOpenTotalReais(e.target.value)}
                                placeholder="Ex.: 78.00"
                              />
                            </div>
                          )}
                          <Input
                            value={ingOpenNotes}
                            onChange={(e) => setIngOpenNotes(e.target.value)}
                            placeholder="Observação da abertura (opcional)"
                          />
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}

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

      {/* MODAL: APRESENTAÇÕES */}
      {presIng && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <Card className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-2xl p-5 sm:rounded-2xl sm:p-6">
            <h2 className="text-lg font-semibold">Embalagens — {presIng.name}</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Unidade base: {UNIT_LABELS[presIng.unit]}.
            </p>
            <div className="mt-4 space-y-2">
              {presIng.presentations.length === 0 ? (
                <p className="text-sm text-muted-foreground">Nenhuma apresentação cadastrada.</p>
              ) : (
                presIng.presentations.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-sm"
                  >
                    <div>
                      <p className="font-medium">
                        {p.name} ({PRESENTATION_KIND_LABELS[p.kind]})
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Contém {p.contentAmount} {p.contentUnit === 'unit' ? 'un' : p.contentUnit}
                      </p>
                    </div>
                    <Button variant="secondary" onClick={() => void togglePresentationActive(presIng.id, p)}>
                      {p.active ? 'Arquivar' : 'Reativar'}
                    </Button>
                  </div>
                ))
              )}
            </div>
            <form onSubmit={(e) => void addPresentation(e)} className="mt-4 space-y-3 border-t border-border pt-4">
              <p className="text-xs font-semibold uppercase text-muted-foreground">Nova apresentação</p>
              <div className="grid grid-cols-2 gap-3">
                <Input
                  required
                  placeholder="Ex.: Balde 10 kg"
                  value={presName}
                  onChange={(e) => setPresName(e.target.value)}
                />
                <select
                  value={presKind}
                  onChange={(e) => setPresKind(e.target.value as InventoryPresentationKind)}
                  className="rounded-lg border border-border bg-card px-3 py-2 text-sm"
                >
                  {Object.entries(PRESENTATION_KIND_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Input
                  required
                  placeholder="Quantidade contida"
                  value={presAmount}
                  onChange={(e) => setPresAmount(e.target.value)}
                />
                <select
                  value={presUnit}
                  onChange={(e) => setPresUnit(e.target.value as InventoryUnit)}
                  className="rounded-lg border border-border bg-card px-3 py-2 text-sm"
                >
                  {COMPATIBLE_UNITS[presIng.unitFamily].map((u) => (
                    <option key={u} value={u}>
                      {u === 'unit' ? 'un' : u}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => setPresIng(null)}>
                  Fechar
                </Button>
                <Button type="submit" variant="primary" disabled={presSaving}>
                  {presSaving ? 'Salvando...' : 'Adicionar'}
                </Button>
              </div>
            </form>
          </Card>
        </div>
      )}

      {/* MODAL: ABERTURA DE ESTOQUE INICIAL */}
      {openingIng && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <Card className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-2xl p-5 sm:rounded-2xl sm:p-6">
            <h2 className="text-lg font-semibold">Abertura de estoque — {openingIng.name}</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Operação única na loja atual. Não gera compra, despesa ou movimentação financeira.
            </p>
            <form onSubmit={(e) => void saveOpeningStock(e)} className="mt-4 space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium">Modalidade</label>
                <select
                  value={openCostMode}
                  onChange={(e) => setOpenCostMode(e.target.value as any)}
                  className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm"
                >
                  <option value="known">Saldo inicial com valor conhecido</option>
                  <option value="unknown">Saldo inicial com custo desconhecido</option>
                  <option value="zero">Saldo inicial zero conhecido</option>
                </select>
              </div>

              {openCostMode !== 'zero' && (
                <>
                  {openingIng.presentations.filter((p) => p.active).length > 0 && (
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="mb-1 block text-xs font-medium">Apresentação (opcional)</label>
                        <select
                          value={openPresId}
                          onChange={(e) => setOpenPresId(e.target.value)}
                          className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm"
                        >
                          <option value="">Informar na unidade base</option>
                          {openingIng.presentations
                            .filter((p) => p.active)
                            .map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                        </select>
                      </div>
                      {openPresId && (
                        <div>
                          <label className="mb-1 block text-xs font-medium">Qtd embalagens</label>
                          <Input
                            value={openPresQty}
                            onChange={(e) => {
                              setOpenPresQty(e.target.value);
                              const pres = openingIng.presentations.find((p) => p.id === openPresId);
                              const n = Number(e.target.value.replace(',', '.'));
                              if (pres && Number.isFinite(n) && n > 0) {
                                const baseVal = (n * pres.baseQtyMilli) / (openingIng.unit === 'kg' || openingIng.unit === 'l' ? 1_000_000 : 1_000);
                                const str = String(baseVal);
                                setOpenQty(str);
                                applyProportionalOpeningHelper(str, openAcqQty, openAcqPaidReais);
                              }
                            }}
                            placeholder="Ex.: 0.65"
                          />
                        </div>
                      )}
                    </div>
                  )}

                  <div>
                    <label className="mb-1 block text-xs font-medium">
                      Quantidade inicial ({openingIng.unit === 'unit' ? 'un' : openingIng.unit})
                    </label>
                    <Input
                      required
                      value={openQty}
                      onChange={(e) => {
                        setOpenQty(e.target.value);
                        applyProportionalOpeningHelper(e.target.value, openAcqQty, openAcqPaidReais);
                      }}
                      placeholder="Ex.: 6.5"
                    />
                  </div>
                </>
              )}

              {openCostMode === 'known' && (
                <div className="space-y-3 rounded-lg border border-border p-3">
                  <p className="text-xs font-medium text-muted-foreground">
                    Cálculo proporcional assistido (opcional)
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <Input
                      placeholder={`Qtd adquirida (${openingIng.unit})`}
                      value={openAcqQty}
                      onChange={(e) => {
                        setOpenAcqQty(e.target.value);
                        applyProportionalOpeningHelper(openQty, e.target.value, openAcqPaidReais);
                      }}
                    />
                    <Input
                      placeholder="Valor pago (R$)"
                      value={openAcqPaidReais}
                      onChange={(e) => {
                        setOpenAcqPaidReais(e.target.value);
                        applyProportionalOpeningHelper(openQty, openAcqQty, e.target.value);
                      }}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium">
                      Valor total do saldo restante (R$)
                    </label>
                    <Input
                      required
                      value={openTotalReais}
                      onChange={(e) => setOpenTotalReais(e.target.value)}
                      placeholder="Ex.: 78.00"
                    />
                  </div>
                </div>
              )}

              <Input
                value={openNotes}
                onChange={(e) => setOpenNotes(e.target.value)}
                placeholder="Observações (opcional)"
              />
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="secondary" onClick={() => setOpeningIng(null)}>
                  Cancelar
                </Button>
                <Button type="submit" variant="primary" disabled={openSaving}>
                  {openSaving ? 'Registrando...' : 'Confirmar abertura'}
                </Button>
              </div>
            </form>
          </Card>
        </div>
      )}

      {/* MODAL: VALORIZAÇÃO POSTERIOR */}
      {valIng && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <Card className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-2xl p-5 sm:rounded-2xl sm:p-6">
            <h2 className="text-lg font-semibold">Valorizar saldo — {valIng.name}</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Saldo físico atual: {formatQty(valIng.currentQty, valIng.unit)} · Não altera a quantidade física nem gera lançamento financeiro.
            </p>
            <form onSubmit={(e) => void saveValuation(e)} className="mt-4 space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium">
                  Valor total atual do saldo físico (R$)
                </label>
                <Input
                  required
                  value={valTotalReais}
                  onChange={(e) => setValTotalReais(e.target.value)}
                  placeholder="Ex.: 78.00"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium">Motivo (obrigatório)</label>
                <Input
                  required
                  value={valReason}
                  onChange={(e) => setValReason(e.target.value)}
                  placeholder="Ex.: Nota fiscal anterior localizada"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="secondary" onClick={() => setValIng(null)}>
                  Cancelar
                </Button>
                <Button type="submit" variant="primary" disabled={valSaving}>
                  {valSaving ? 'Salvando...' : 'Confirmar valorização'}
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
                <label className="mb-1 block text-xs font-medium">Insumo</label>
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
                  <option value="entry">Entrada (+)</option>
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
                    {(selectedMovIng ? COMPATIBLE_UNITS[selectedMovIng.unitFamily] : ['unit']).map((u) => (
                      <option key={u} value={u}>
                        {u === 'unit' ? 'un' : u}
                      </option>
                    ))}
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
                  placeholder="Ex.: Reposição / Quebra"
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

      {/* MODAL: NOVO INVENTÁRIO FÍSICO */}
      {countModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <Card className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-2xl p-5 sm:rounded-2xl sm:p-6">
            <h2 className="text-lg font-semibold">Novo inventário físico</h2>
            <form onSubmit={(e) => void createCountSession(e)} className="mt-4 space-y-4">
              <Input
                value={countName}
                onChange={(e) => setCountName(e.target.value)}
                placeholder="Nome da contagem (opcional)"
              />
              <Input
                value={countNotes}
                onChange={(e) => setCountNotes(e.target.value)}
                placeholder="Observações (opcional)"
              />
              <div className="max-h-56 space-y-1.5 overflow-y-auto rounded-lg border border-border p-3">
                {ingredients
                  .filter((i) => i.active)
                  .map((ing) => (
                    <label key={ing.id} className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={countSelectedIds.includes(ing.id)}
                        onChange={(e) =>
                          setCountSelectedIds((prev) =>
                            e.target.checked ? [...prev, ing.id] : prev.filter((id) => id !== ing.id),
                          )
                        }
                      />
                      <span>{ing.name}</span>
                    </label>
                  ))}
              </div>
              <div className="flex justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => setCountModalOpen(false)}>
                  Cancelar
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  disabled={countSaving || countSelectedIds.length === 0}
                >
                  {countSaving ? 'Iniciando...' : `Iniciar (${countSelectedIds.length})`}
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
              Preço de venda:{' '}
              {editingTarget.priceFromComposition
                ? 'Conforme composição'
                : formatCurrencyBRL(editingTarget.salePriceCents / 100)}{' '}
              · Custo estimado na loja: {formatCurrencyBRL(liveRecipeCostCents / 100)}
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
                                ? { ...row, ingredientId: e.target.value, unit: nextIng?.unit ?? row.unit }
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
                            prev.map((row, i) => (i === idx ? { ...row, quantity: e.target.value } : row)),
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
                        onClick={() => setRecipeItems((prev) => prev.filter((_, i) => i !== idx))}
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

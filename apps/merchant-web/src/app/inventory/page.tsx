'use client';
import { PurchasesTab, type PurchaseDraftSeed } from './purchases-tab';
import { SuppliersTab } from './suppliers-tab';
import { ReplenishmentTab } from './replenishment-tab';
import { Production } from './production';

import * as React from 'react';
import { CostAssistant } from './cost-assistant';
import { AdvancedRecipes } from './advanced-recipes';
import { StockStatusBadge, stockStatus, type StockStatus } from './stock-status';
import { QuantityInput } from './quantity-input';
import { ContextHelp } from '@/components/context-help';
import { convertQuantity, decimal } from './cost-calculation';
import {
  AlertTriangle,
  ArrowDownUp,
  Boxes,
  Building2,
  ClipboardCheck,
  ClipboardList,
  Edit3,
  Package,
  Plus,
  Receipt,
  RefreshCw,
  ShieldCheck,
  ShoppingCart,
  Trash2,
} from 'lucide-react';
import { Permissions } from '@saas/permissions';
import {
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

type TabKey =
  | 'overview'
  | 'ingredients'
  | 'purchases'
  | 'suppliers'
  | 'replenishment'
  | 'stock'
  | 'counts'
  | 'recipes'
  | 'production';

type PresentationRow = {
  id: string;
  ingredientId: string;
  name: string;
  kind: InventoryPresentationKind;
  contentAmount: number;
  contentUnit: InventoryUnit;
  baseQtyMilli: number;
  packCount?: number | null;
  packUnitAmount?: number | null;
  packUnit?: InventoryUnit | null;
  active: boolean;
  archivedAt: string | null;
};

type IngredientRow = {
  itemKind?: 'raw' | 'packaging' | 'prepared';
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
  production_consumption: { label: 'Consumo de produção', variant: 'outline' },
  production_output: { label: 'Entrada de preparo', variant: 'success' },
  production_correction: { label: 'Correção de produção', variant: 'outline' },
  purchase_entry: { label: 'Entrada de compra', variant: 'success' },
  purchase_correction: { label: 'Correção de compra', variant: 'outline' },
  valuation_correction: { label: 'Valorização', variant: 'outline' },
};

function formatQty(qty: number, unit: InventoryUnit): string {
  return `${qty.toLocaleString('pt-BR', { maximumFractionDigits: 3 })} ${unit === 'unit' ? 'un' : unit}`;
}

export default function InventoryPage() {
  const { tenantId, storeId, stores, inventoryEnabled, financeEnabled, loading: shellLoading, can } = useMerchantAdmin();
  const selectedStore = stores.find((s) => s.id === storeId);
  const requestSeqRef = React.useRef(0);

  const [tab, setTab] = React.useState<TabKey>('overview');
  const [purchaseDraftSeed, setPurchaseDraftSeed] = React.useState<PurchaseDraftSeed | null>(null);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const qp = new URLSearchParams(window.location.search).get('tab');
    if (
      qp &&
      ['overview', 'ingredients', 'purchases', 'suppliers', 'replenishment', 'stock', 'counts', 'recipes', 'production'].includes(qp)
    ) {
      setTab(qp as TabKey);
    }
  }, []);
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
  const [ingFilter, setIngFilter] = React.useState<'all' | 'active' | 'unknown_cost' | StockStatus>('active');
  const [movementFilterIng, setMovementFilterIng] = React.useState('');

  const [guideOpen, setGuideOpen] = React.useState(false);
  // Ingredient create/edit modal state
  const [ingFormOpen, setIngFormOpen] = React.useState(false);
  const [editingIng, setEditingIng] = React.useState<IngredientRow | null>(null);
  const [ingKind, setIngKind] = React.useState<'raw' | 'packaging'>('raw');
  const [ingName, setIngName] = React.useState('');
  const [ingCode, setIngCode] = React.useState('');
  const [ingUnit, setIngUnit] = React.useState<InventoryUnit>('kg');
  const [ingMinQty, setIngMinQty] = React.useState('0');
  const [ingPresDrafts, setIngPresDrafts] = React.useState<
    Array<{ id: string; name: string; kind: InventoryPresentationKind; contentAmount: string; contentUnit: InventoryUnit | '' }>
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
  const [presNested, setPresNested] = React.useState(false);
  const [presPackCount, setPresPackCount] = React.useState('');
  const [presPackUnitAmount, setPresPackUnitAmount] = React.useState('');
  const [presPackUnit, setPresPackUnit] = React.useState<InventoryUnit>('g');
  const [presSaving, setPresSaving] = React.useState(false);

  // Opening stock modal state
  const [openingIng, setOpeningIng] = React.useState<IngredientRow | null>(null);
  const [openPresentation, setOpenPresentation] = React.useState<{ id: string; quantity: number } | null>(null);
  const [openQty, setOpenQty] = React.useState('');
  const [openCostMode, setOpenCostMode] = React.useState<'known' | 'unknown' | 'zero'>('known');
  const [openTotalReais, setOpenTotalReais] = React.useState('');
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

  const canView = can(Permissions.INVENTORY_VIEW);
  const canManage = can(Permissions.INVENTORY_MANAGE);
  const canAdjust = can(Permissions.INVENTORY_ADJUST);
  const canFinanceManage = can(Permissions.FINANCE_MANAGE);

  // Clear store-scoped modals on store switch to avoid cross-store bleed
  React.useEffect(() => {
    setActiveCountSession(null);
    setOpeningIng(null);
    setValIng(null);
    setMovFormOpen(false);
    setCountModalOpen(false);
    setIngFormOpen(false);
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
    setIngKind(ing.itemKind === 'packaging' ? 'packaging' : 'raw');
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
      const parsedMin = decimal(ingMinQty);
      if (parsedMin === null) throw new Error('Informe um estoque mínimo válido, maior ou igual a zero.');
      const minQty = Number(parsedMin) / 1000000;
      if (editingIng) {
        await apiClient(`/inventory/ingredients/${editingIng.id}`, {
          method: 'PATCH',
          tenantId,
          storeId,
          body: JSON.stringify({
            ...(editingIng && editingIng.itemKind !== 'prepared' ? { itemKind: ingKind } : {}),
            name: ingName.trim(),
            internalCode: ingCode.trim() || null,
            minQty,
          }),
        });
        setFeedback('Ingrediente atualizado com sucesso.');
      } else {
        if (ingPresDrafts.some(p => !p.name.trim() || decimal(p.contentAmount) === null || (decimal(p.contentAmount) ?? 0n) <= 0n || !p.contentUnit || getInventoryUnitFamily(p.contentUnit) !== getInventoryUnitFamily(ingUnit))) throw new Error('Informe nome, conteúdo positivo e uma unidade compatível para cada embalagem.');
        const presentations = ingPresDrafts
          .filter((p) => p.name.trim() && (decimal(p.contentAmount) ?? 0n) > 0n)
          .map((p) => ({
            name: p.name.trim(),
            kind: p.kind,
            contentAmount: Number(decimal(p.contentAmount)) / 1000000,
            contentUnit: p.contentUnit,
          }));
        let opening: Record<string, unknown> | null = null;
        if (ingWithOpening) {
          if (ingOpenCostMode === 'known' && !ingOpenTotalReais) throw new Error('Preencha o cálculo de custo.');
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
    setPresNested(false);
    setPresPackCount('');
    setPresPackUnitAmount('');
    setPresPackUnit(ing.unit);
  }

  async function addPresentation(e: React.FormEvent) {
    e.preventDefault();
    if (!presIng || presSaving) return;
    setPresSaving(true);
    setError('');
    try {
      const packCountNum = presNested ? Number(presPackCount.replace(',', '.')) : null;
      const packUnitAmtNum = presNested ? Number(presPackUnitAmount.replace(',', '.')) : null;
      const computedAmount =
        presNested && packCountNum && packUnitAmtNum
          ? packCountNum * packUnitAmtNum
          : Number(presAmount.replace(',', '.'));
      const effectiveUnit = presNested ? presPackUnit : presUnit;

      await apiClient(`/inventory/ingredients/${presIng.id}/presentations`, {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          name: presName.trim(),
          kind: presKind,
          contentAmount: computedAmount,
          contentUnit: effectiveUnit,
          ...(presNested
            ? {
                packCount: packCountNum,
                packUnitAmount: packUnitAmtNum,
                packUnit: presPackUnit,
              }
            : {}),
        }),
      });
      setPresName('');
      setPresAmount('');
      setPresPackCount('');
      setPresPackUnitAmount('');
      setPresNested(false);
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
    setOpenPresentation(null);
    setOpenQty('');
    setOpenCostMode('known');
    setOpenTotalReais('');
    setOpenNotes('');
    setOpenIdemKey(crypto.randomUUID());
  }

  async function saveOpeningStock(e: React.FormEvent) {
    e.preventDefault();
    if (!openingIng || openSaving) return;
    setOpenSaving(true);
    setError('');
    setFeedback('');
    try {
      if (openCostMode === 'known' && !openTotalReais) throw new Error('Preencha o cálculo de custo.');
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
          presentationId: openCostMode === 'zero' ? null : openPresentation?.id ?? null,
          presentationQty: openCostMode === 'zero' ? null : openPresentation?.quantity ?? null,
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
      if (!valTotalReais) throw new Error('Preencha o cálculo de custo.');
      const totalValueCents = Math.round(Number(valTotalReais.replace(',', '.')) * 100);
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
    setMovType(first.itemKind === 'prepared' && defaultType === 'entry' ? 'loss' : defaultType);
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
    if (['normal', 'low', 'zero', 'negative'].includes(ingFilter) && stockStatus(ing.active, ing.currentQtyMilli, ing.minQtyMilli) !== ingFilter) return false;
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
          <a
            href="/inventory/pricing"
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-border bg-background px-3.5 text-sm font-medium text-foreground hover:bg-muted"
          >
            Precificação &amp; CMV
          </a>
          <Button variant="secondary" onClick={() => setGuideOpen(!guideOpen)} aria-expanded={guideOpen}>Como funciona o estoque?</Button>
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

      {guideOpen && <Card className="space-y-2 p-4"><h2 className="font-semibold">Do insumo à venda</h2><ol className="list-decimal space-y-2 pl-5 text-sm"><li>Cadastre o insumo: farinha, queijo, açaí ou embalagens.</li><li>Escolha uma unidade de medida e cadastre embalagens de compra, como um balde de 10 kg.</li><li>Informe o estoque inicial uma única vez por insumo e loja. Isso não gera compra, despesa ou conta a pagar. Custo desconhecido não significa zero. Deixar para depois mantém a abertura pendente; declarar vazio registra uma abertura com quantidade zero.</li><li>Registre novas entradas com a quantidade recebida e o valor pago.</li><li>Vincule os insumos às fichas técnicas com a quantidade usada em cada produto.</li><li>As vendas geram baixas conforme as fichas técnicas e o fluxo operacional dos pedidos.</li><li>Conte o estoque em um inventário físico e revise diferenças antes de confirmar. A valorização corrige o custo sem alterar a quantidade.</li></ol></Card>}
      <div className="text-sm text-muted-foreground">Orientações desta seção <ContextHelp label="Orientações da seção">{({ overview: 'Os indicadores mostram somente a loja selecionada. O valor do estoque considera a parcela de custo conhecida; custos desconhecidos ou parciais podem tornar a rentabilidade provisória.', ingredients: 'Insumos são itens usados no preparo ou na entrega, como queijo, açaí e tampas. Defina a unidade de referência; embalagens apenas convertem quantidades. O estoque mínimo é um alerta para reposição, não uma compra automática.', purchases: 'Salve rascunhos sem movimentar o estoque. Confirmar recebimento registra a entrada física, rateia frete e despesas e, quando autorizado e selecionado, cria a obrigação financeira correspondente.', suppliers: 'Cadastro compartilhado pela empresa, com compras, preços históricos e gastos acumulados isolados pela loja selecionada.', replenishment: 'Sugestões calculadas pelo estoque mínimo e estoque desejado da loja. Na ausência de estoque desejado, utiliza-se estimativa editável de 2× o mínimo. Preparos virtuais não são exibidos.', stock: 'Entrada aumenta o saldo; perda e saída manual reduzem a quantidade. Ajuste registra uma diferença com justificativa. Confira unidade, quantidade e custo antes de confirmar. O histórico preserva as operações já realizadas.', counts: 'Conte o que existe fisicamente na loja, inclusive itens com quantidade zero. Revise diferenças e motivos antes de encerrar: a confirmação ajusta os saldos. Se houver movimentação durante a contagem, atualize a referência e confira novamente.', production: 'Produzir baixa os componentes e registra o rendimento real no estoque do preparo.', recipes: 'Informe quanto de cada insumo é usado em uma unidade vendida do produto ou adicional. Ex.: 150 g de queijo por pizza. As fichas permitem baixas automáticas conforme o fluxo dos pedidos; custos desconhecidos deixam o custo da receita incompleto.' })[tab]}</ContextHelp></div>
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
            { key: 'purchases', label: 'Compras', icon: Receipt },
            { key: 'suppliers', label: 'Fornecedores', icon: Building2 },
            { key: 'replenishment', label: 'Reposição', icon: ShoppingCart },
            { key: 'production', label: 'Produção', icon: Boxes },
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
              <p className="text-xs font-medium uppercase text-muted-foreground">Valor do estoque</p>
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

          <div className="flex flex-wrap gap-2" aria-label="Consultar estoque por situa??o">
            {(['normal', 'low', 'zero', 'negative', 'archived'] as const).map((status) => (
              <button key={status} type="button" className="rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary" onClick={() => { setSearch(''); setIngFilter(status); setTab('ingredients'); }}>
                <StockStatusBadge status={status} /> <span className="px-1 text-sm font-semibold">{ingredients.filter(i => stockStatus(i.active, i.currentQtyMilli, i.minQtyMilli) === status).length}</span>
              </button>
            ))}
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
                        <span>{formatQty(item.currentQty, item.unit)}</span><StockStatusBadge status={stockStatus(true, item.currentQty, item.minQty)} />
                        {canAdjust && (
                          <Button variant="secondary" onClick={() => item.itemKind === 'prepared' ? setTab('production') : openMovementModal(item.id, 'entry')}>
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
                <option value="normal">Normal</option>
                <option value="low">Estoque baixo</option>
                <option value="zero">Estoque zerado</option>
                <option value="negative">Saldo negativo</option>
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
                    <th className="py-3 pr-4">Valorização</th>
                    <th className="py-3 pr-4">Apresentações</th>
                    <th className="py-3 pr-4">Status</th>
                    <th className="py-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredIngredients.map((ing) => (
                    <tr key={ing.id} className="border-b border-border/60">
                      <td className="py-3 pr-4">
                        <p className="font-medium">{ing.name}</p><span className="text-xs text-muted-foreground">{ing.itemKind === 'prepared' ? 'Preparo produzido' : ing.itemKind === 'packaging' ? 'Embalagem' : 'Matéria-prima'}</span>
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
                        <StockStatusBadge status={stockStatus(ing.active, ing.currentQtyMilli, ing.minQtyMilli)} />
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
                              <Button variant="secondary" disabled={ing.itemKind === 'prepared'} onClick={() => void toggleIngredientActive(ing)}>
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

      {tab === 'purchases' && (
        <PurchasesTab
          key={`pur:${tenantId}:${storeId}`}
          tenantId={tenantId!}
          storeId={storeId!}
          ingredients={ingredients}
          canAdjust={canAdjust}
          canFinanceManage={canFinanceManage}
          financeEnabled={financeEnabled}
          seedDraft={purchaseDraftSeed}
          onClearSeed={() => setPurchaseDraftSeed(null)}
          onInventoryChanged={loadAll}
        />
      )}
      {tab === 'suppliers' && (
        <SuppliersTab
          key={`sup:${tenantId}:${storeId}`}
          tenantId={tenantId!}
          storeId={storeId!}
          canManage={canManage}
          onChanged={loadAll}
        />
      )}
      {tab === 'replenishment' && (
        <ReplenishmentTab
          key={`rep:${tenantId}:${storeId}`}
          tenantId={tenantId!}
          storeId={storeId!}
          canAdjust={canAdjust}
          onStartPurchaseDraft={(seed) => {
            setPurchaseDraftSeed(seed);
            setTab('purchases');
          }}
          onOpenProduction={() => setTab('production')}
          onThresholdsUpdated={loadAll}
        />
      )}
      {tab === 'production' && <Production key={tenantId + ':' + storeId} tenantId={tenantId!} storeId={storeId!} ingredients={ingredients} canManage={canManage} canAdjust={canAdjust} onSaved={loadAll} onStock={name => { setSearch(name); setIngFilter('all'); setTab('ingredients'); }} onOpening={id => { const item = ingredients.find(i => i.id === id); if (item) openOpeningModal(item); }} />}
      {tab === 'recipes' && <AdvancedRecipes key={tenantId + ':' + storeId} tenantId={tenantId!} storeId={storeId!} ingredients={ingredients} targets={[...recipesData.variants,...recipesData.modifierOptions]} canManage={canManage} onSaved={loadAll} />}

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
                <Input required value={ingName} onChange={(e) => setIngName(e.target.value)} placeholder="Ex.: Farinha de trigo" />
              </div>
              {editingIng && editingIng.itemKind !== 'prepared' && <label className="block text-sm">Tipo de item<select className="w-full rounded-lg border border-border bg-card p-2" value={ingKind} onChange={e => setIngKind(e.target.value as 'raw' | 'packaging')}><option value="raw">Matéria-prima</option><option value="packaging">Embalagem</option></select></label>}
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
                  <label htmlFor="ingredient-reference-unit" className="mb-1 flex items-center gap-1 text-xs font-medium">Unidade de referência <ContextHelp label="Unidade de referência">Escolha como deseja acompanhar o saldo: kg para farinha, l para óleo ou unidades para tampas. As embalagens de compra serão convertidas para esta unidade.</ContextHelp></label>
                  <select
                    id="ingredient-reference-unit"
                    disabled={Boolean(editingIng)}
                    value={ingUnit}
                    onChange={(e) => { const next = e.target.value as InventoryUnit; setIngMinQty(convertQuantity(ingMinQty, ingUnit, next, '1', true) || '0'); setIngUnit(next); setIngPresDrafts(prev => prev.map(p => p.contentUnit && getInventoryUnitFamily(p.contentUnit) !== getInventoryUnitFamily(next) ? { ...p, contentUnit: '' } : p)); setIngOpenQty(''); setIngOpenTotalReais(''); }}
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
              {!editingIng && (
                <>
                  <div className="space-y-2 rounded-lg border border-border p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold uppercase text-muted-foreground">
                        Apresentações de compra (opcional) <ContextHelp label="Embalagens de compra">Cadastre o conteúdo de cada embalagem: uma caixa com 1000 tampas ou um balde com 10 kg. Isso facilita os cálculos e não movimenta o estoque.</ContextHelp>
                      </span>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() =>
                          setIngPresDrafts((prev) => [
                            ...prev,
                            { id: crypto.randomUUID(), name: '', kind: 'box', contentAmount: '', contentUnit: ingUnit },
                          ])
                        }
                      >
                        + Embalagem
                      </Button>
                    </div>
                    {ingPresDrafts.map((p, idx) => (
                      <div key={p.id} className="flex flex-col gap-2 sm:flex-row sm:items-center">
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
                            aria-label={`Unidade da embalagem ${idx + 1}`}
                            required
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
                            <option value="" disabled>Selecione a unidade</option>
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

                  <QuantityInput key={`minimum-new-${ingUnit}`} label="Estoque mínimo na loja" unit={ingUnit} presentations={ingPresDrafts} allowZero initialAmount={ingMinQty} onChange={setIngMinQty} help={<ContextHelp label="Estoque mínimo">Define o alerta de reposição nesta loja. Informe zero para desativar o mínimo; a quantidade convertida é salva na unidade de referência, mesmo que a embalagem seja alterada depois.</ContextHelp>} />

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
                      <div className="text-xs">Sobre o estoque inicial <ContextHelp label="Estoque inicial">A abertura é única por insumo e loja e não gera compra, despesa ou conta a pagar. Desmarcado: você poderá abrir depois. Declarar vazio agora registra uma abertura com quantidade zero.</ContextHelp></div>
                      {ingWithOpening && (
                        <div className="space-y-3">
                          <p className="text-xs text-muted-foreground">{ingOpenCostMode === 'unknown' ? 'O saldo será registrado sem custo apurado. Isso não significa custo zero; você poderá informar o valor depois.' : ingOpenCostMode === 'zero' ? 'Registra uma abertura inicial vazia. Novas compras devem ser lançadas como entradas.' : 'Confira o valor correspondente apenas à quantidade que ainda está na loja.'}</p>
                          <div className="grid gap-3">
                            <div>
                              <label htmlFor="ingredient-opening-cost-mode" className="mb-1 block text-xs font-medium">Custo inicial</label>
                              <select
                                id="ingredient-opening-cost-mode"
                                value={ingOpenCostMode}
                                onChange={(e) => setIngOpenCostMode(e.target.value as any)}
                                className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm"
                              >
                                <option value="known">Tenho estoque e conheço o custo</option>
                                <option value="unknown">Tenho estoque, mas não sei quanto custou</option>
                                <option value="zero">Ainda não tenho estoque deste insumo</option>
                              </select>
                            </div>
                            {ingOpenCostMode !== 'zero' && <QuantityInput key={ingUnit} label="Quantidade disponível atualmente" unit={ingUnit} presentations={ingPresDrafts} onChange={setIngOpenQty} />}
                          </div>
                          {ingOpenCostMode === 'known' && <CostAssistant key={ingUnit} quantity={ingOpenQty} unit={ingUnit} presentations={ingPresDrafts} onChange={setIngOpenTotalReais} />}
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

              {editingIng && <QuantityInput key={`minimum-${editingIng.id}`} label="Estoque mínimo na loja" unit={ingUnit} presentations={editingIng.presentations} allowZero initialAmount={ingMinQty} onChange={setIngMinQty} help={<ContextHelp label="Estoque mínimo">Define o alerta de reposição nesta loja. Informe zero para desativar o mínimo; a quantidade convertida é salva na unidade de referência, mesmo que a embalagem seja alterada depois.</ContextHelp>} />}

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
              Unidade base: {UNIT_LABELS[presIng.unit]}. Uma embalagem descreve seu conteúdo: por exemplo, um balde com 10 kg ou uma caixa com 1.000 tampas. Cadastrar a embalagem não altera o saldo.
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
                        {p.packCount && p.packUnitAmount
                          ? ` (${p.packCount}× de ${p.packUnitAmount} ${p.packUnit === 'unit' ? 'un' : p.packUnit})`
                          : ''}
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
              <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                <input
                  type="checkbox"
                  checked={presNested}
                  onChange={(e) => setPresNested(e.target.checked)}
                />
                <span>Embalagem composta (ex.: caixa com 27 unidades de 395 g)</span>
              </label>

              {presNested ? (
                <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
                  <div className="grid grid-cols-3 gap-2">
                    <Input
                      required
                      placeholder="Qtd subunidades"
                      value={presPackCount}
                      onChange={(e) => setPresPackCount(e.target.value)}
                    />
                    <Input
                      required
                      placeholder="Conteúdo cada"
                      value={presPackUnitAmount}
                      onChange={(e) => setPresPackUnitAmount(e.target.value)}
                    />
                    <select
                      value={presPackUnit}
                      onChange={(e) => setPresPackUnit(e.target.value as InventoryUnit)}
                      className="rounded-lg border border-border bg-card px-3 py-2 text-sm"
                    >
                      {COMPATIBLE_UNITS[presIng.unitFamily].map((u) => (
                        <option key={u} value={u}>
                          {u === 'unit' ? 'un' : u}
                        </option>
                      ))}
                    </select>
                  </div>
                  {Number(presPackCount.replace(',', '.')) > 0 &&
                    Number(presPackUnitAmount.replace(',', '.')) > 0 && (
                      <p className="text-xs font-medium text-primary">
                        Equivalência física:{' '}
                        {(
                          Number(presPackCount.replace(',', '.')) *
                          Number(presPackUnitAmount.replace(',', '.'))
                        ).toLocaleString('pt-BR', { maximumFractionDigits: 3 })}{' '}
                        {presPackUnit === 'unit' ? 'un' : presPackUnit}
                      </p>
                    )}
                </div>
              ) : (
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
              )}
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
                  <option value="known">Tenho estoque e conheço o custo</option>
                  <option value="unknown">Tenho estoque, mas não sei quanto custou</option>
                  <option value="zero">Ainda não tenho estoque deste insumo</option>
                </select>
              </div>

              <p className="text-xs text-muted-foreground">{openCostMode === 'unknown' ? 'Custo desconhecido não significa zero. O saldo ficará sem custo apurado até uma valorização posterior.' : openCostMode === 'zero' ? 'Esta confirmação registra uma abertura vazia. Para compras futuras, utilize uma entrada.' : 'Informe o custo apenas do estoque disponível atualmente.'}</p>
              {openCostMode !== 'zero' && <QuantityInput key={openingIng.id} label="Quantidade disponível atualmente" unit={openingIng.unit} presentations={openingIng.presentations} onChange={setOpenQty} onPresentationChange={setOpenPresentation} />}

              {openCostMode === 'known' && <CostAssistant quantity={openQty} unit={openingIng.unit} presentations={openingIng.presentations} onChange={setOpenTotalReais} />}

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
            <h2 className="text-lg font-semibold">Valorizar saldo — {valIng.name} <ContextHelp label="Valorização">Informe o valor de todo o saldo físico atual. A confirmação substitui a valorização sem alterar a quantidade nem gerar lançamento financeiro.</ContextHelp></h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Saldo físico atual: {formatQty(valIng.currentQty, valIng.unit)}
            </p>
            <form onSubmit={(e) => void saveValuation(e)} className="mt-4 space-y-4">
              <CostAssistant quantity={String(valIng.currentQty)} unit={valIng.unit} presentations={valIng.presentations} onChange={setValTotalReais} />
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
            <h2 className="text-lg font-semibold">Movimentar estoque <ContextHelp label="Movimentações">Registre somente a quantidade recebida ou retirada agora. Uma entrada de 2 baldes de 10 kg corresponde a 20 kg. Custo em branco significa desconhecido, não gratuito.</ContextHelp></h2>
            <form onSubmit={(e) => void saveMovement(e)} className="mt-4 space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium">Insumo</label>
                <select
                  value={movIngId}
                  onChange={(e) => {
                    const next = ingMap.get(e.target.value);
                    setMovIngId(e.target.value);
                    if (next) { setMovUnit(next.unit); if (next.itemKind === 'prepared' && movType === 'entry') setMovType('loss'); }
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
                  {ingredients.find(i => i.id === movIngId)?.itemKind !== 'prepared' && <option value="entry">Entrada (+)</option>}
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
            <h2 className="text-lg font-semibold">Novo inventário físico <ContextHelp label="Inventário físico">Selecione os insumos que serão contados. Iniciar não altera o saldo; encerrar aplica as diferenças justificadas de uma só vez.</ContextHelp></h2>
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

    </div>
  );
}

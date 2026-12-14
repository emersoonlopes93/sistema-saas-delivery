'use client';

import * as React from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Eye,
  Plus,
  Receipt,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Trash2,
} from 'lucide-react';
import { Badge, Button, Card, EmptyState, Input } from '@saas/ui';
import {
  calculatePurchaseCostBreakdown,
  convertInventoryUnitToMilli,
  convertMilliToInventoryUnit,
  type InventoryUnit,
  type PurchaseDto,
  type PurchaseFinancialMode,
  type PurchasePricingMode,
  type SupplierSummary,
} from '@saas/contracts';
import { formatCurrencyBRL } from '@saas/utils';
import { apiClient } from '@/lib/api-client';

export type PurchaseDraftSeedItem = {
  ingredientId: string;
  presentationId?: string | null;
  quantity: number;
  unit: InventoryUnit;
  estimatedUnitCostCents?: number | null;
};

export type PurchaseDraftSeed = {
  supplierId?: string | null;
  items: PurchaseDraftSeedItem[];
};

type IngredientLite = {
  id: string;
  name: string;
  itemKind?: 'raw' | 'packaging' | 'prepared';
  unit: InventoryUnit;
  unitFamily: 'mass' | 'volume' | 'unit';
  active: boolean;
  presentations: Array<{
    id: string;
    name: string;
    kind: string;
    contentAmount: number;
    contentUnit: InventoryUnit;
    baseQtyMilli: number;
    packCount?: number | null;
    packUnitAmount?: number | null;
    packUnit?: InventoryUnit | null;
    active: boolean;
  }>;
};

type DraftLineState = {
  key: string;
  ingredientId: string;
  mode: 'unit' | 'presentation';
  presentationId: string;
  unit: InventoryUnit;
  quantity: string;
  pricingMode: PurchasePricingMode;
  amountReais: string;
  itemDiscountReais: string;
};

type PriceHistoryEntry = {
  purchaseItemId: string;
  purchaseId: string;
  purchaseDate: string;
  documentRef: string | null;
  supplierId: string | null;
  supplierName: string;
  ingredientId: string;
  ingredientName: string;
  referenceUnit: InventoryUnit;
  presentationId: string | null;
  presentationName: string | null;
  inputQuantity: number;
  inputUnit: InventoryUnit;
  baseQtyMilli: number;
  supplierPriceCents: number;
  supplierUnitCostCents: number;
  landedTotalCostCents: number;
  effectiveUnitCostCents: number;
};

type SupplierComparisonRow = {
  ingredientId: string;
  ingredientName: string;
  referenceUnit: InventoryUnit;
  supplierId: string | null;
  supplierName: string;
  lastPurchaseDate: string;
  lastEffectiveUnitCostCents: number;
  lastSupplierUnitCostCents: number;
  previousEffectiveUnitCostCents: number | null;
  variationPercent: number | null;
  minEffectiveUnitCostCents: number;
  maxEffectiveUnitCostCents: number;
  purchaseCount: number;
};

const COMPATIBLE_UNITS: Record<'mass' | 'volume' | 'unit', InventoryUnit[]> = {
  mass: ['g', 'kg'],
  volume: ['ml', 'l'],
  unit: ['unit'],
};

function parseReaisToCents(raw: string): number {
  const num = Number(raw.replace(/\./g, '').replace(',', '.').trim());
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num * 100);
}

function parseQty(raw: string): number {
  const num = Number(raw.replace(',', '.').trim());
  if (!Number.isFinite(num) || num <= 0) return 0;
  return num;
}

function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2).replace('.', ',');
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

const STATUS_META: Record<
  PurchaseDto['status'],
  { label: string; variant: 'success' | 'secondary' | 'outline' | 'destructive' }
> = {
  draft: { label: 'Rascunho', variant: 'secondary' },
  confirmed: { label: 'Confirmada', variant: 'success' },
  corrected: { label: 'Corrigida', variant: 'outline' },
  canceled: { label: 'Cancelada', variant: 'destructive' },
};

export function PurchasesTab({
  tenantId,
  storeId,
  ingredients,
  canAdjust,
  canFinanceManage,
  financeEnabled,
  seedDraft,
  onClearSeed,
  onInventoryChanged,
}: {
  tenantId: string;
  storeId: string;
  ingredients: IngredientLite[];
  canAdjust: boolean;
  canFinanceManage: boolean;
  financeEnabled: boolean;
  seedDraft: PurchaseDraftSeed | null;
  onClearSeed: () => void;
  onInventoryChanged: () => Promise<void>;
}) {
  const [subView, setSubView] = React.useState<'list' | 'prices'>('list');
  const [purchases, setPurchases] = React.useState<PurchaseDto[]>([]);
  const [suppliers, setSuppliers] = React.useState<SupplierSummary[]>([]);
  const [priceData, setPriceData] = React.useState<{
    entries: PriceHistoryEntry[];
    comparisons: SupplierComparisonRow[];
  }>({ entries: [], comparisons: [] });
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [feedback, setFeedback] = React.useState('');

  const [statusFilter, setStatusFilter] = React.useState<string>('');
  const [supplierFilter, setSupplierFilter] = React.useState<string>('');
  const [ingredientFilter, setIngredientFilter] = React.useState<string>('');
  const [search, setSearch] = React.useState('');

  // Form Modal
  const [formOpen, setFormOpen] = React.useState(false);
  const [editingPurchase, setEditingPurchase] = React.useState<PurchaseDto | null>(null);
  const [formBusy, setFormBusy] = React.useState(false);
  const [idemKey, setIdemKey] = React.useState('');
  const [supplierId, setSupplierId] = React.useState('');
  const [adHocSupplierName, setAdHocSupplierName] = React.useState('');
  const [purchaseDate, setPurchaseDate] = React.useState(todayIso());
  const [documentRef, setDocumentRef] = React.useState('');
  const [notes, setNotes] = React.useState('');
  const [generalDiscountReais, setGeneralDiscountReais] = React.useState('0,00');
  const [freightReais, setFreightReais] = React.useState('0,00');
  const [otherExpensesReais, setOtherExpensesReais] = React.useState('0,00');
  const [financialMode, setFinancialMode] = React.useState<PurchaseFinancialMode>('inventory_only');
  const [dueDate, setDueDate] = React.useState(todayIso());
  const [paymentMethod, setPaymentMethod] = React.useState<'pix' | 'cash' | 'card' | 'bank_transfer' | 'boleto' | 'other'>('pix');
  const [paymentProofRef, setPaymentProofRef] = React.useState('');
  const [lines, setLines] = React.useState<DraftLineState[]>([]);

  // Detail & Correction
  const [detailPurchase, setDetailPurchase] = React.useState<PurchaseDto | null>(null);
  const [correctionOpen, setCorrectionOpen] = React.useState(false);
  const [correctionReason, setCorrectionReason] = React.useState('');
  const [correctionBusy, setCorrectionBusy] = React.useState(false);

  const scope = React.useMemo(() => ({ tenantId, storeId }), [tenantId, storeId]);
  const purchasableIngredients = React.useMemo(
    () => ingredients.filter((i) => i.active && i.itemKind !== 'prepared'),
    [ingredients],
  );
  const financeAllowed = canFinanceManage && financeEnabled;

  const loadAll = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const pParams = new URLSearchParams({ limit: '50', offset: '0' });
      if (statusFilter) pParams.set('status', statusFilter);
      if (supplierFilter) pParams.set('supplierId', supplierFilter);
      if (ingredientFilter) pParams.set('ingredientId', ingredientFilter);
      if (search.trim()) pParams.set('search', search.trim());

      const hParams = new URLSearchParams({ limit: '100' });
      if (ingredientFilter) hParams.set('ingredientId', ingredientFilter);
      if (supplierFilter) hParams.set('supplierId', supplierFilter);

      const [purRes, supRes, priceRes] = await Promise.all([
        apiClient<{ items: PurchaseDto[] }>(`/inventory/purchases?${pParams.toString()}`, scope),
        apiClient<{ items: SupplierSummary[] }>('/inventory/suppliers?activeOnly=true', scope),
        apiClient<{ entries: PriceHistoryEntry[]; comparisons: SupplierComparisonRow[] }>(
          `/inventory/purchases/price-history?${hParams.toString()}`,
          scope,
        ),
      ]);
      setPurchases(purRes.items ?? []);
      setSuppliers(supRes.items ?? []);
      setPriceData({
        entries: priceRes.entries ?? [],
        comparisons: priceRes.comparisons ?? [],
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar compras.');
    } finally {
      setLoading(false);
    }
  }, [scope, statusFilter, supplierFilter, ingredientFilter, search]);

  React.useEffect(() => {
    setFormOpen(false);
    setDetailPurchase(null);
    setCorrectionOpen(false);
    void loadAll();
  }, [loadAll]);

  const makeEmptyLine = React.useCallback(
    (ingId?: string): DraftLineState => {
      const picked =
        purchasableIngredients.find((i) => i.id === ingId) ?? purchasableIngredients[0];
      return {
        key: crypto.randomUUID(),
        ingredientId: picked?.id ?? '',
        mode: 'unit',
        presentationId: picked?.presentations.find((p) => p.active)?.id ?? '',
        unit: picked?.unit ?? 'kg',
        quantity: '1',
        pricingMode: 'line_total',
        amountReais: '0,00',
        itemDiscountReais: '0,00',
      };
    },
    [purchasableIngredients],
  );

  // Receber rascunho pré-preenchido da aba Reposição
  React.useEffect(() => {
    if (!seedDraft || seedDraft.items.length === 0) return;
    setEditingPurchase(null);
    setIdemKey(crypto.randomUUID());
    setSupplierId(seedDraft.supplierId ?? '');
    setAdHocSupplierName('');
    setPurchaseDate(todayIso());
    setDocumentRef('');
    setNotes('Iniciada a partir da lista de reposição');
    setGeneralDiscountReais('0,00');
    setFreightReais('0,00');
    setOtherExpensesReais('0,00');
    setFinancialMode('inventory_only');
    setDueDate(todayIso());
    setPaymentProofRef('');
    setLines(
      seedDraft.items.map((item) => {
        const ing = purchasableIngredients.find((i) => i.id === item.ingredientId);
        const pres = item.presentationId
          ? ing?.presentations.find((p) => p.id === item.presentationId)
          : undefined;
        const unit = pres ? pres.contentUnit : item.unit;
        const estLineCents =
          item.estimatedUnitCostCents != null
            ? Math.round(
                (item.estimatedUnitCostCents *
                  (pres ? pres.baseQtyMilli * item.quantity : convertInventoryUnitToMilli(item.quantity, unit))) /
                  convertInventoryUnitToMilli(1, ing?.unit ?? unit),
              )
            : 0;
        return {
          key: crypto.randomUUID(),
          ingredientId: item.ingredientId,
          mode: pres ? 'presentation' : 'unit',
          presentationId: pres?.id ?? ing?.presentations.find((p) => p.active)?.id ?? '',
          unit,
          quantity: String(item.quantity),
          pricingMode: 'line_total',
          amountReais: centsToInput(estLineCents),
          itemDiscountReais: '0,00',
        };
      }),
    );
    setSubView('list');
    setFormOpen(true);
    onClearSeed();
  }, [seedDraft, purchasableIngredients, onClearSeed]);

  function openNewPurchase() {
    setEditingPurchase(null);
    setIdemKey(crypto.randomUUID());
    setSupplierId('');
    setAdHocSupplierName('');
    setPurchaseDate(todayIso());
    setDocumentRef('');
    setNotes('');
    setGeneralDiscountReais('0,00');
    setFreightReais('0,00');
    setOtherExpensesReais('0,00');
    setFinancialMode('inventory_only');
    setDueDate(todayIso());
    setPaymentProofRef('');
    setLines([makeEmptyLine()]);
    setFormOpen(true);
  }

  function openEditDraft(p: PurchaseDto) {
    setEditingPurchase(p);
    setIdemKey(crypto.randomUUID());
    setSupplierId(p.supplierId ?? '');
    setAdHocSupplierName(p.supplierId ? '' : (p.supplierName ?? ''));
    setPurchaseDate(p.purchaseDate);
    setDocumentRef(p.documentRef ?? '');
    setNotes(p.notes ?? '');
    setGeneralDiscountReais(centsToInput(p.generalDiscountCents));
    setFreightReais(centsToInput(p.freightCents));
    setOtherExpensesReais(centsToInput(p.otherExpensesCents));
    setFinancialMode(financeAllowed ? p.financialMode : 'inventory_only');
    setDueDate(p.dueDate ?? p.purchaseDate);
    setPaymentMethod((p.paymentMethod as any) ?? 'pix');
    setPaymentProofRef(p.paymentProofRef ?? '');
    setLines(
      p.items.map((it) => ({
        key: it.id,
        ingredientId: it.ingredientId,
        mode: it.presentationId ? 'presentation' : 'unit',
        presentationId: it.presentationId ?? '',
        unit: it.inputUnit,
        quantity: String(it.inputQuantity),
        pricingMode: it.pricingMode,
        amountReais:
          it.pricingMode === 'unit_price'
            ? centsToInput(it.enteredUnitPriceCents)
            : centsToInput(it.grossLineCents),
        itemDiscountReais: centsToInput(it.itemDiscountCents),
      })),
    );
    setDetailPurchase(null);
    setFormOpen(true);
  }

  // Cálculo em tempo real usando o mesmo algoritmo de rateio do backend
  const livePreview = React.useMemo(() => {
    const mapped = lines.map((line) => {
      const ing = purchasableIngredients.find((i) => i.id === line.ingredientId);
      const pres =
        line.mode === 'presentation'
          ? ing?.presentations.find((p) => p.id === line.presentationId)
          : undefined;
      const qty = parseQty(line.quantity);
      let baseQtyMilli = 0;
      if (qty > 0 && ing) {
        try {
          baseQtyMilli = pres
            ? Math.round(qty * pres.baseQtyMilli)
            : convertInventoryUnitToMilli(qty, line.unit);
        } catch {
          baseQtyMilli = 0;
        }
      }
      const amtCents = parseReaisToCents(line.amountReais);
      return {
        quantity: qty,
        baseQtyMilli,
        referenceUnit: ing?.unit ?? 'unit',
        pricingMode: line.pricingMode,
        unitPriceCents: line.pricingMode === 'unit_price' ? amtCents : null,
        totalCents: line.pricingMode === 'line_total' ? amtCents : null,
        itemDiscountCents: parseReaisToCents(line.itemDiscountReais),
      };
    });

    return calculatePurchaseCostBreakdown({
      items: mapped,
      generalDiscountCents: parseReaisToCents(generalDiscountReais),
      freightCents: parseReaisToCents(freightReais),
      otherExpensesCents: parseReaisToCents(otherExpensesReais),
    });
  }, [lines, purchasableIngredients, generalDiscountReais, freightReais, otherExpensesReais]);

  function buildPayload() {
    if (lines.length === 0) {
      throw new Error('Adicione pelo menos um insumo à compra.');
    }
    const items = lines.map((line) => {
      const qty = parseQty(line.quantity);
      if (!line.ingredientId || qty <= 0) {
        throw new Error('Verifique o insumo e a quantidade positiva de todos os itens.');
      }
      const amtCents = parseReaisToCents(line.amountReais);
      const itemDiscCents = parseReaisToCents(line.itemDiscountReais);
      return {
        ingredientId: line.ingredientId,
        presentationId: line.mode === 'presentation' && line.presentationId ? line.presentationId : null,
        quantity: qty,
        unit: line.mode === 'unit' ? line.unit : undefined,
        pricingMode: line.pricingMode,
        unitPriceCents: line.pricingMode === 'unit_price' ? amtCents : null,
        totalCents: line.pricingMode === 'line_total' ? amtCents : null,
        itemDiscountCents: itemDiscCents,
      };
    });

    const effectiveMode: PurchaseFinancialMode = financeAllowed ? financialMode : 'inventory_only';
    return {
      purchaseId: editingPurchase?.id ?? null,
      expectedRevision: editingPurchase?.revision ?? null,
      supplierId: supplierId || null,
      supplierName: supplierId ? null : (adHocSupplierName.trim() || null),
      purchaseDate,
      documentRef: documentRef.trim() || null,
      notes: notes.trim() || null,
      generalDiscountCents: parseReaisToCents(generalDiscountReais),
      freightCents: parseReaisToCents(freightReais),
      otherExpensesCents: parseReaisToCents(otherExpensesReais),
      financialMode: effectiveMode,
      dueDate: effectiveMode === 'payable_open' ? dueDate : null,
      paymentMethod: effectiveMode === 'payable_paid' ? paymentMethod : null,
      paymentProofRef: effectiveMode === 'payable_paid' ? (paymentProofRef.trim() || null) : null,
      items,
    };
  }

  async function handleSaveDraft(e: React.FormEvent) {
    e.preventDefault();
    if (formBusy) return;
    setFormBusy(true);
    setError('');
    setFeedback('');
    try {
      const payload = buildPayload();
      await apiClient('/inventory/purchases/draft', {
        method: 'POST',
        ...scope,
        body: JSON.stringify(payload),
      });
      setFormOpen(false);
      setFeedback('Rascunho salvo com sucesso. Estoque físico não foi alterado.');
      await loadAll();
      await onInventoryChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar rascunho da compra.');
    } finally {
      setFormBusy(false);
    }
  }

  async function handleConfirmPurchase() {
    if (formBusy) return;
    setFormBusy(true);
    setError('');
    setFeedback('');
    try {
      const payload = buildPayload();
      const endpoint = editingPurchase
        ? `/inventory/purchases/${editingPurchase.id}/confirm`
        : '/inventory/purchases/confirm';
      const confirmed = await apiClient<PurchaseDto>(endpoint, {
        method: 'POST',
        ...scope,
        body: JSON.stringify({
          idempotencyKey: idemKey || crypto.randomUUID(),
          expectedRevision: editingPurchase ? editingPurchase.revision : undefined,
          payload,
        }),
      });
      setFormOpen(false);
      setDetailPurchase(confirmed);
      setFeedback('Compra confirmada e entrada lançada no estoque.');
      await loadAll();
      await onInventoryChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao confirmar recebimento.');
    } finally {
      setFormBusy(false);
    }
  }

  async function handleConfirmExistingDraft(p: PurchaseDto) {
    if (formBusy) return;
    setFormBusy(true);
    setError('');
    setFeedback('');
    try {
      const confirmed = await apiClient<PurchaseDto>(`/inventory/purchases/${p.id}/confirm`, {
        method: 'POST',
        ...scope,
        body: JSON.stringify({
          idempotencyKey: crypto.randomUUID(),
          expectedRevision: p.revision,
        }),
      });
      setDetailPurchase(confirmed);
      setFeedback('Rascunho confirmado e estoque atualizado.');
      await loadAll();
      await onInventoryChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao confirmar rascunho.');
    } finally {
      setFormBusy(false);
    }
  }

  async function handleCancelDraft(p: PurchaseDto) {
    if (formBusy) return;
    setFormBusy(true);
    setError('');
    try {
      await apiClient(`/inventory/purchases/${p.id}/cancel`, {
        method: 'POST',
        ...scope,
        body: JSON.stringify({ reason: 'Rascunho cancelado pelo operador' }),
      });
      setDetailPurchase(null);
      setFeedback('Rascunho cancelado.');
      await loadAll();
      await onInventoryChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao cancelar rascunho.');
    } finally {
      setFormBusy(false);
    }
  }

  async function handleCorrectPurchase(e: React.FormEvent) {
    e.preventDefault();
    if (!detailPurchase || correctionBusy) return;
    setCorrectionBusy(true);
    setError('');
    setFeedback('');
    try {
      const updated = await apiClient<PurchaseDto>(`/inventory/purchases/${detailPurchase.id}/correct`, {
        method: 'POST',
        ...scope,
        body: JSON.stringify({
          reason: correctionReason.trim(),
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      setCorrectionOpen(false);
      setCorrectionReason('');
      setDetailPurchase(updated);
      setFeedback('Correção compensatória registrada e histórico preservado.');
      await loadAll();
      await onInventoryChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao corrigir compra.');
    } finally {
      setCorrectionBusy(false);
    }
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

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSubView('list')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold ${
              subView === 'list'
                ? 'bg-primary text-primary-foreground'
                : 'bg-card text-muted-foreground hover:text-foreground'
            }`}
          >
            <Receipt className="h-3.5 w-3.5" /> Compras e recebimentos
          </button>
          <button
            type="button"
            data-testid="tab-price-comparison"
            onClick={() => setSubView('prices')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold ${
              subView === 'prices'
                ? 'bg-primary text-primary-foreground'
                : 'bg-card text-muted-foreground hover:text-foreground'
            }`}
          >
            <ArrowRightLeft className="h-3.5 w-3.5" /> Comparação de preços
          </button>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="secondary" onClick={() => void loadAll()}>
            <RefreshCw className="mr-1.5 h-4 w-4" /> Atualizar
          </Button>
          {canAdjust && (
            <Button
              variant="primary"
              data-testid="btn-new-purchase"
              disabled={purchasableIngredients.length === 0}
              onClick={openNewPurchase}
            >
              <Plus className="mr-1.5 h-4 w-4" /> Registrar compra
            </Button>
          )}
        </div>
      </div>

      {/* Filtros compartilhados */}
      <Card className="p-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Documento / fornecedor..."
              className="pl-9"
            />
          </div>
          <select
            value={supplierFilter}
            onChange={(e) => setSupplierFilter(e.target.value)}
            className="rounded-lg border border-border bg-card px-3 py-2 text-sm"
          >
            <option value="">Todos os fornecedores</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.tradeName}
              </option>
            ))}
          </select>
          <select
            value={ingredientFilter}
            onChange={(e) => setIngredientFilter(e.target.value)}
            className="rounded-lg border border-border bg-card px-3 py-2 text-sm"
          >
            <option value="">Todos os insumos</option>
            {purchasableIngredients.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </select>
          {subView === 'list' && (
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-border bg-card px-3 py-2 text-sm"
            >
              <option value="">Todas as situações</option>
              <option value="draft">Rascunhos</option>
              <option value="confirmed">Confirmadas</option>
              <option value="corrected">Corrigidas</option>
              <option value="canceled">Canceladas</option>
            </select>
          )}
        </div>
      </Card>

      {subView === 'list' && (
        <Card className="p-5">
          {loading ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Carregando compras...</p>
          ) : purchases.length === 0 ? (
            <EmptyState
              icon={Receipt}
              title="Nenhuma compra registrada"
              description="Registre rascunhos ou confirme recebimentos para alimentar o estoque com custo médio por loja."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-border text-xs uppercase text-muted-foreground">
                    <th className="py-3 pr-4">Data / Ref.</th>
                    <th className="py-3 pr-4">Fornecedor</th>
                    <th className="py-3 pr-4">Itens</th>
                    <th className="py-3 pr-4">Total</th>
                    <th className="py-3 pr-4">Financeiro</th>
                    <th className="py-3 pr-4">Situação</th>
                    <th className="py-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {purchases.map((p) => {
                    const meta = STATUS_META[p.status];
                    const hasAbsorbed = p.items.some((i) => i.negativeAbsorbedQtyMilli > 0);
                    return (
                      <tr key={p.id} className="border-b border-border/60">
                        <td className="py-3 pr-4 text-xs">
                          <p className="font-semibold text-foreground">{p.purchaseDate}</p>
                          <p className="text-muted-foreground">{p.documentRef ?? 'Sem NF/ref.'}</p>
                        </td>
                        <td className="py-3 pr-4">
                          <p className="font-medium">{p.supplierName ?? 'Compra avulsa'}</p>
                        </td>
                        <td className="py-3 pr-4 text-xs">
                          <p>{p.items.length} item(ns)</p>
                          {hasAbsorbed && (
                            <span className="inline-block text-[11px] text-amber-600 dark:text-amber-400">
                              Absorveu saldo negativo
                            </span>
                          )}
                        </td>
                        <td className="py-3 pr-4 font-semibold">
                          {formatCurrencyBRL(p.totalCostCents / 100)}
                        </td>
                        <td className="py-3 pr-4 text-xs text-muted-foreground">
                          {p.financialMode === 'inventory_only'
                            ? 'Somente estoque'
                            : p.financialMode === 'payable_open'
                              ? `A pagar${p.payableStatus ? ` (${p.payableStatus})` : ''}`
                              : 'Quitada na entrega'}
                        </td>
                        <td className="py-3 pr-4">
                          <Badge variant={meta.variant}>{meta.label}</Badge>
                        </td>
                        <td className="py-3 text-right">
                          <div className="flex flex-wrap justify-end gap-1.5">
                            <Button size="sm" variant="secondary" onClick={() => setDetailPurchase(p)}>
                              <Eye className="mr-1 h-3.5 w-3.5" /> Detalhes
                            </Button>
                            {p.status === 'draft' && canAdjust && (
                              <Button size="sm" variant="secondary" onClick={() => openEditDraft(p)}>
                                Editar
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
      )}

      {subView === 'prices' && (
        <div className="space-y-4">
          <Card className="p-5 space-y-3">
            <div>
              <h3 className="text-base font-semibold">Comparação normalizada entre fornecedores</h3>
              <p className="text-xs text-muted-foreground">
                Preços históricos efetivados convertidos para a unidade de referência do insumo (excluindo compras corrigidas/canceladas). Não representa cotação comercial atual.
              </p>
            </div>
            {priceData.comparisons.length === 0 ? (
              <p className="py-4 text-sm text-muted-foreground">
                Confirme pelo menos uma compra nesta loja para comparar custos entre fornecedores.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-border uppercase text-muted-foreground">
                      <th className="py-2.5 pr-4">Insumo</th>
                      <th className="py-2.5 pr-4">Fornecedor</th>
                      <th className="py-2.5 pr-4">Última compra</th>
                      <th className="py-2.5 pr-4">Preço fornecedor / ref.</th>
                      <th className="py-2.5 pr-4">Custo efetivo (c/ frete/desc.)</th>
                      <th className="py-2.5 pr-4">Variação</th>
                      <th className="py-2.5">Mín / Máx</th>
                    </tr>
                  </thead>
                  <tbody>
                    {priceData.comparisons.map((c, idx) => (
                      <tr key={`${c.ingredientId}-${idx}`} className="border-b border-border/60">
                        <td className="py-2.5 pr-4 font-medium">{c.ingredientName}</td>
                        <td className="py-2.5 pr-4">{c.supplierName}</td>
                        <td className="py-2.5 pr-4">{c.lastPurchaseDate}</td>
                        <td className="py-2.5 pr-4">
                          {formatCurrencyBRL(c.lastSupplierUnitCostCents / 100)} /{' '}
                          {c.referenceUnit === 'unit' ? 'un' : c.referenceUnit}
                        </td>
                        <td className="py-2.5 pr-4 font-semibold">
                          {formatCurrencyBRL(c.lastEffectiveUnitCostCents / 100)} /{' '}
                          {c.referenceUnit === 'unit' ? 'un' : c.referenceUnit}
                        </td>
                        <td className="py-2.5 pr-4">
                          {c.variationPercent == null ? (
                            '—'
                          ) : (
                            <span
                              className={
                                c.variationPercent > 0
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : c.variationPercent < 0
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : ''
                              }
                            >
                              {c.variationPercent > 0 ? '+' : ''}
                              {c.variationPercent}%
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 text-muted-foreground">
                          {formatCurrencyBRL(c.minEffectiveUnitCostCents / 100)} –{' '}
                          {formatCurrencyBRL(c.maxEffectiveUnitCostCents / 100)} ({c.purchaseCount}x)
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card className="p-5 space-y-3">
            <h3 className="text-base font-semibold">Histórico detalhado de aquisições na loja</h3>
            {priceData.entries.length === 0 ? (
              <p className="text-sm text-muted-foreground">Sem histórico neste filtro.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-border uppercase text-muted-foreground">
                      <th className="py-2 pr-3">Data</th>
                      <th className="py-2 pr-3">Fornecedor</th>
                      <th className="py-2 pr-3">Insumo</th>
                      <th className="py-2 pr-3">Quantidade</th>
                      <th className="py-2 pr-3">Custo total alocado</th>
                      <th className="py-2">Custo efetivo / ref.</th>
                    </tr>
                  </thead>
                  <tbody>
                    {priceData.entries.map((e) => (
                      <tr key={e.purchaseItemId} className="border-b border-border/50">
                        <td className="py-2 pr-3">{e.purchaseDate}</td>
                        <td className="py-2 pr-3">{e.supplierName}</td>
                        <td className="py-2 pr-3 font-medium">{e.ingredientName}</td>
                        <td className="py-2 pr-3">
                          {e.presentationName
                            ? `${e.inputQuantity}× ${e.presentationName}`
                            : `${e.inputQuantity} ${e.inputUnit === 'unit' ? 'un' : e.inputUnit}`}
                        </td>
                        <td className="py-2 pr-3">{formatCurrencyBRL(e.landedTotalCostCents / 100)}</td>
                        <td className="py-2 font-semibold">
                          {formatCurrencyBRL(e.effectiveUnitCostCents / 100)} /{' '}
                          {e.referenceUnit === 'unit' ? 'un' : e.referenceUnit}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* MODAL: NOVA COMPRA / RASCUNHO */}
      {formOpen && (
        <div
          data-testid="purchase-form-modal"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4"
        >
          <Card className="max-h-[94dvh] w-full max-w-4xl overflow-y-auto rounded-t-2xl p-5 sm:rounded-2xl sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold">
                  {editingPurchase ? 'Editar rascunho de compra' : 'Nova compra de insumos'}
                </h2>
                <p className="text-xs text-muted-foreground">
                  Salvar rascunho não movimenta estoque nem cria lançamento financeiro.
                </p>
              </div>
              <Button variant="ghost" onClick={() => setFormOpen(false)}>
                Fechar
              </Button>
            </div>

            <form onSubmit={(e) => void handleSaveDraft(e)} className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label className="mb-1 block text-xs font-medium">Fornecedor cadastrado</label>
                  <select
                    data-testid="purchase-supplier-select"
                    value={supplierId}
                    onChange={(e) => setSupplierId(e.target.value)}
                    className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm"
                  >
                    <option value="">Avulso / não cadastrado</option>
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.tradeName}
                      </option>
                    ))}
                  </select>
                </div>
                {!supplierId && (
                  <div>
                    <label className="mb-1 block text-xs font-medium">Fornecedor avulso</label>
                    <Input
                      placeholder="Nome (opcional)"
                      value={adHocSupplierName}
                      onChange={(e) => setAdHocSupplierName(e.target.value)}
                    />
                  </div>
                )}
                <div>
                  <label className="mb-1 block text-xs font-medium">Data da compra *</label>
                  <Input
                    type="date"
                    required
                    value={purchaseDate}
                    onChange={(e) => setPurchaseDate(e.target.value)}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium">NF / Documento</label>
                  <Input
                    placeholder="Ex.: NF 4512"
                    value={documentRef}
                    onChange={(e) => setDocumentRef(e.target.value)}
                  />
                </div>
              </div>

              {/* Itens da compra */}
              <div className="space-y-3 rounded-xl border border-border p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase text-muted-foreground">
                    Itens adquiridos
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    data-testid="purchase-add-item"
                    onClick={() => setLines((prev) => [...prev, makeEmptyLine()])}
                  >
                    <Plus className="mr-1 h-3.5 w-3.5" /> Adicionar item
                  </Button>
                </div>

                {lines.map((line, idx) => {
                  const ing = purchasableIngredients.find((i) => i.id === line.ingredientId);
                  const activePres = (ing?.presentations ?? []).filter((p) => p.active);
                  const selectedPres =
                    line.mode === 'presentation'
                      ? activePres.find((p) => p.id === line.presentationId)
                      : undefined;
                  const linePreview = livePreview.lines[idx];
                  const qtyNum = parseQty(line.quantity);
                  const convertedDisplay =
                    ing && qtyNum > 0
                      ? selectedPres
                        ? `${convertMilliToInventoryUnit(qtyNum * selectedPres.baseQtyMilli, ing.unit)} ${ing.unit === 'unit' ? 'un' : ing.unit}`
                        : line.unit !== ing.unit
                          ? `${convertMilliToInventoryUnit(convertInventoryUnitToMilli(qtyNum, line.unit), ing.unit)} ${ing.unit === 'unit' ? 'un' : ing.unit}`
                          : null
                      : null;

                  return (
                    <div
                      key={line.key}
                      className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-3"
                    >
                      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-6">
                        <div className="lg:col-span-2">
                          <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
                            Insumo
                          </label>
                          <select
                            data-testid={`purchase-item-ing-${idx}`}
                            value={line.ingredientId}
                            onChange={(e) => {
                              const nextIng = purchasableIngredients.find((i) => i.id === e.target.value);
                              setLines((prev) =>
                                prev.map((l) =>
                                  l.key === line.key
                                    ? {
                                        ...l,
                                        ingredientId: e.target.value,
                                        mode: 'unit',
                                        presentationId: nextIng?.presentations.find((p) => p.active)?.id ?? '',
                                        unit: nextIng?.unit ?? 'kg',
                                      }
                                    : l,
                                ),
                              );
                            }}
                            className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-xs"
                          >
                            {purchasableIngredients.map((i) => (
                              <option key={i.id} value={i.id}>
                                {i.name} ({i.unit === 'unit' ? 'un' : i.unit})
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
                            Forma / Embalagem
                          </label>
                          <select
                            data-testid={`purchase-item-pack-${idx}`}
                            value={line.mode === 'presentation' ? `pres:${line.presentationId}` : `unit:${line.unit}`}
                            onChange={(e) => {
                              const val = e.target.value;
                              setLines((prev) =>
                                prev.map((l) => {
                                  if (l.key !== line.key) return l;
                                  if (val.startsWith('pres:')) {
                                    return { ...l, mode: 'presentation', presentationId: val.slice(5) };
                                  }
                                  return {
                                    ...l,
                                    mode: 'unit',
                                    unit: val.slice(5) as InventoryUnit,
                                  };
                                }),
                              );
                            }}
                            className="w-full rounded-lg border border-border bg-card px-2.5 py-2 text-xs"
                          >
                            {ing &&
                              COMPATIBLE_UNITS[ing.unitFamily].map((u) => (
                                <option key={u} value={`unit:${u}`}>
                                  Unidade ({u === 'unit' ? 'un' : u})
                                </option>
                              ))}
                            {activePres.map((p) => (
                              <option key={p.id} value={`pres:${p.id}`}>
                                {p.name} ({p.contentAmount} {p.contentUnit === 'unit' ? 'un' : p.contentUnit})
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
                            Quantidade
                          </label>
                          <Input
                            data-testid={`purchase-item-qty-${idx}`}
                            value={line.quantity}
                            onChange={(e) =>
                              setLines((prev) =>
                                prev.map((l) => (l.key === line.key ? { ...l, quantity: e.target.value } : l)),
                              )
                            }
                          />
                        </div>

                        <div>
                          <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
                            {line.pricingMode === 'unit_price' ? 'Preço unit. (R$)' : 'Total do item (R$)'}
                          </label>
                          <div className="flex gap-1">
                            <Input
                              data-testid={`purchase-item-price-${idx}`}
                              value={line.amountReais}
                              onChange={(e) =>
                                setLines((prev) =>
                                  prev.map((l) => (l.key === line.key ? { ...l, amountReais: e.target.value } : l)),
                                )
                              }
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setLines((prev) =>
                                  prev.map((l) =>
                                    l.key === line.key
                                      ? {
                                          ...l,
                                          pricingMode:
                                            l.pricingMode === 'line_total' ? 'unit_price' : 'line_total',
                                        }
                                      : l,
                                  ),
                                )
                              }
                              title="Alternar entre preço unitário e total da linha"
                              className="shrink-0 rounded-lg border border-border bg-card px-2 text-[11px]"
                            >
                              {line.pricingMode === 'line_total' ? 'Total' : 'Unit'}
                            </button>
                          </div>
                        </div>

                        <div className="flex items-end gap-1.5">
                          <div className="flex-1">
                            <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
                              Desc. item (R$)
                            </label>
                            <Input
                              value={line.itemDiscountReais}
                              onChange={(e) =>
                                setLines((prev) =>
                                  prev.map((l) =>
                                    l.key === line.key ? { ...l, itemDiscountReais: e.target.value } : l,
                                  ),
                                )
                              }
                            />
                          </div>
                          {lines.length > 1 && (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => setLines((prev) => prev.filter((l) => l.key !== line.key))}
                            >
                              <Trash2 className="h-4 w-4 text-rose-500" />
                            </Button>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                        <span>
                          {convertedDisplay
                            ? `Equivale a ${convertedDisplay} na unidade de referência`
                            : 'Entrada na unidade de referência'}
                          {selectedPres?.packCount && selectedPres?.packUnitAmount
                            ? ` (${selectedPres.packCount}× ${selectedPres.packUnitAmount} ${selectedPres.packUnit})`
                            : ''}
                        </span>
                        {linePreview && ing && (
                          <span className="font-medium text-foreground">
                            Custo alocado: {formatCurrencyBRL(linePreview.allocatedTotalCostCents / 100)} · Efetivo:{' '}
                            {formatCurrencyBRL(linePreview.effectiveUnitCostCents / 100)} /{' '}
                            {ing.unit === 'unit' ? 'un' : ing.unit}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Descontos gerais, frete e resumo */}
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-xs font-medium">Desconto geral (R$)</label>
                  <Input
                    data-testid="purchase-general-discount"
                    value={generalDiscountReais}
                    onChange={(e) => setGeneralDiscountReais(e.target.value)}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium">Frete (R$)</label>
                  <Input
                    data-testid="purchase-freight"
                    value={freightReais}
                    onChange={(e) => setFreightReais(e.target.value)}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium">Outras despesas (R$)</label>
                  <Input
                    data-testid="purchase-other-expenses"
                    value={otherExpensesReais}
                    onChange={(e) => setOtherExpensesReais(e.target.value)}
                  />
                </div>
              </div>

              {/* Condição financeira opcional */}
              <div className="rounded-xl border border-border bg-muted/20 p-3.5 space-y-3">
                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-xs font-medium">Integração financeira</label>
                    <select
                      data-testid="purchase-financial-mode"
                      disabled={!financeAllowed}
                      value={financeAllowed ? financialMode : 'inventory_only'}
                      onChange={(e) => setFinancialMode(e.target.value as PurchaseFinancialMode)}
                      className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm disabled:opacity-60"
                    >
                      <option value="inventory_only">Somente estoque (não lançar no Financeiro)</option>
                      {financeAllowed && (
                        <>
                          <option value="payable_open">Gerar conta a pagar em aberto</option>
                          <option value="payable_paid">Compra já paga (quitar automaticamente)</option>
                        </>
                      )}
                    </select>
                    {!financeAllowed && (
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        Seu perfil/plano registra apenas a entrada de estoque, sem lançamento financeiro.
                      </p>
                    )}
                  </div>

                  {financeAllowed && financialMode === 'payable_open' && (
                    <div>
                      <label className="mb-1 block text-xs font-medium">Vencimento da conta *</label>
                      <Input
                        type="date"
                        required
                        value={dueDate}
                        onChange={(e) => setDueDate(e.target.value)}
                      />
                    </div>
                  )}

                  {financeAllowed && financialMode === 'payable_paid' && (
                    <>
                      <div>
                        <label className="mb-1 block text-xs font-medium">Forma de pagamento *</label>
                        <select
                          value={paymentMethod}
                          onChange={(e) => setPaymentMethod(e.target.value as any)}
                          className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm"
                        >
                          <option value="pix">Pix</option>
                          <option value="cash">Dinheiro</option>
                          <option value="bank_transfer">Transferência</option>
                          <option value="card">Cartão</option>
                          <option value="boleto">Boleto</option>
                          <option value="other">Outro</option>
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium">Comprovante / Ref.</label>
                        <Input
                          placeholder="Opcional"
                          value={paymentProofRef}
                          onChange={(e) => setPaymentProofRef(e.target.value)}
                        />
                      </div>
                    </>
                  )}
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium">Observações da compra</label>
                  <Input
                    placeholder="Opcional"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                <div className="text-sm">
                  <span className="text-muted-foreground">Valor final da compra: </span>
                  <strong data-testid="purchase-preview-total" className="text-lg">
                    {formatCurrencyBRL(livePreview.totalCostCents / 100)}
                  </strong>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="secondary" onClick={() => setFormOpen(false)}>
                    Cancelar
                  </Button>
                  <Button type="submit" variant="secondary" data-testid="purchase-save-draft" disabled={formBusy}>
                    <Save className="mr-1.5 h-4 w-4" />
                    {formBusy ? 'Salvando...' : 'Salvar rascunho'}
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    data-testid="purchase-confirm-btn"
                    disabled={formBusy}
                    onClick={() => void handleConfirmPurchase()}
                  >
                    <CheckCircle2 className="mr-1.5 h-4 w-4" />
                    {formBusy ? 'Confirmando...' : 'Confirmar recebimento'}
                  </Button>
                </div>
              </div>
            </form>
          </Card>
        </div>
      )}

      {/* MODAL: DETALHE DA COMPRA */}
      {detailPurchase && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <Card className="max-h-[92dvh] w-full max-w-3xl overflow-y-auto rounded-t-2xl p-5 sm:rounded-2xl sm:p-6 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-lg font-semibold">
                    Compra {detailPurchase.documentRef ? `#${detailPurchase.documentRef}` : detailPurchase.purchaseDate}
                  </h3>
                  <Badge variant={STATUS_META[detailPurchase.status].variant}>
                    {STATUS_META[detailPurchase.status].label}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  {detailPurchase.supplierName ?? 'Compra avulsa'} · Data {detailPurchase.purchaseDate}
                </p>
              </div>
              <Button variant="secondary" onClick={() => setDetailPurchase(null)}>
                Fechar
              </Button>
            </div>

            <div className="grid gap-3 sm:grid-cols-4 text-xs">
              <div className="rounded-lg border border-border p-3">
                <p className="text-muted-foreground">Subtotal líquido</p>
                <p className="mt-1 font-bold">
                  {formatCurrencyBRL(
                    (detailPurchase.itemsSubtotalCents - detailPurchase.itemDiscountsCents) / 100,
                  )}
                </p>
              </div>
              <div className="rounded-lg border border-border p-3">
                <p className="text-muted-foreground">Desconto geral</p>
                <p className="mt-1 font-bold">
                  -{formatCurrencyBRL(detailPurchase.generalDiscountCents / 100)}
                </p>
              </div>
              <div className="rounded-lg border border-border p-3">
                <p className="text-muted-foreground">Frete + despesas</p>
                <p className="mt-1 font-bold">
                  +{formatCurrencyBRL((detailPurchase.freightCents + detailPurchase.otherExpensesCents) / 100)}
                </p>
              </div>
              <div className="rounded-lg border border-border p-3">
                <p className="text-muted-foreground">Custo final</p>
                <p className="mt-1 text-base font-bold">
                  {formatCurrencyBRL(detailPurchase.totalCostCents / 100)}
                </p>
              </div>
            </div>

            <div className="space-y-2">
              {detailPurchase.items.map((it) => (
                <div key={it.id} className="rounded-lg border border-border p-3 text-xs space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-sm">{it.ingredientName}</p>
                    <p className="font-semibold">
                      {formatCurrencyBRL(it.allocatedTotalCostCents / 100)} ·{' '}
                      {formatCurrencyBRL(it.effectiveUnitCostCents / 100)} /{' '}
                      {it.referenceUnit === 'unit' ? 'un' : it.referenceUnit}
                    </p>
                  </div>
                  <p className="text-muted-foreground">
                    Entrada:{' '}
                    {it.presentationSnapshot
                      ? `${it.inputQuantity}× ${String((it.presentationSnapshot as any).name)}`
                      : `${it.inputQuantity} ${it.inputUnit === 'unit' ? 'un' : it.inputUnit}`}{' '}
                    · Fornecedor: {formatCurrencyBRL(it.netSupplierCents / 100)} · Rateio frete/desp.:{' '}
                    {formatCurrencyBRL((it.allocatedFreightCents + it.allocatedOtherExpensesCents) / 100)}
                  </p>
                  {it.negativeAbsorbedQtyMilli > 0 && (
                    <p className="flex items-center gap-1.5 text-amber-700 dark:text-amber-300">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      Absorveu saldo negativo pré-existente (parcela de{' '}
                      {formatCurrencyBRL(it.negativeAbsorbedValueCents / 100)}), mantendo o custo líquido sobre o saldo positivo restante.
                    </p>
                  )}
                </div>
              ))}
            </div>

            {detailPurchase.status === 'corrected' && detailPurchase.correctionReason && (
              <div className="rounded-lg border border-border bg-muted/40 p-3 text-xs">
                <strong>Motivo da correção:</strong> {detailPurchase.correctionReason}
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
              {detailPurchase.status === 'draft' && canAdjust && (
                <>
                  <Button
                    variant="secondary"
                    disabled={formBusy}
                    onClick={() => void handleCancelDraft(detailPurchase)}
                  >
                    Cancelar rascunho
                  </Button>
                  <Button variant="secondary" onClick={() => openEditDraft(detailPurchase)}>
                    Editar rascunho
                  </Button>
                  <Button
                    variant="primary"
                    disabled={formBusy}
                    onClick={() => void handleConfirmExistingDraft(detailPurchase)}
                  >
                    Confirmar recebimento
                  </Button>
                </>
              )}
              {detailPurchase.status === 'confirmed' && canAdjust && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setCorrectionReason('');
                    setCorrectionOpen(true);
                  }}
                >
                  <RotateCcw className="mr-1.5 h-4 w-4" />
                  Corrigir compra
                </Button>
              )}
            </div>
          </Card>
        </div>
      )}

      {/* MODAL: CORREÇÃO COMPENSATÓRIA */}
      {correctionOpen && detailPurchase && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4">
          <Card className="w-full max-w-md rounded-t-2xl p-5 sm:rounded-2xl sm:p-6 space-y-4">
            <h3 className="text-lg font-semibold">Correção compensatória da compra</h3>
            <p className="text-xs text-muted-foreground">
              Gera movimentos compensatórios e cancela conta a pagar em aberto vinculada, apenas quando não houve consumo posterior nem quitação financeira.
            </p>
            <form onSubmit={(e) => void handleCorrectPurchase(e)} className="space-y-3">
              <Input
                required
                minLength={3}
                placeholder="Informe o motivo da correção (ex.: NF duplicada)"
                value={correctionReason}
                onChange={(e) => setCorrectionReason(e.target.value)}
              />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="secondary" onClick={() => setCorrectionOpen(false)}>
                  Cancelar
                </Button>
                <Button type="submit" variant="primary" disabled={correctionBusy}>
                  {correctionBusy ? 'Estornando...' : 'Confirmar correção'}
                </Button>
              </div>
            </form>
          </Card>
        </div>
      )}
    </div>
  );
}

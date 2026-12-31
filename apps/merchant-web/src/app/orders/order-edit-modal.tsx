'use client';

import * as React from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Loader2,
  Minus,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {
  Badge,
  Button,
  ComboConfiguratorDialog,
  Input,
  Label,
  PizzaConfiguratorDialog,
  type ComboConfiguratorDetail,
  type ComboConfiguratorPick,
  type ComboConfiguratorQuote,
  type PizzaConfiguration,
} from '@saas/ui';
import {
  addDraftLine,
  computeDraftSignature,
  draftFromOrderItems,
  draftToEditLines,
  estimateDraftSubtotalCents,
  isDraftChanged,
  isSameItemConfig,
  ORDER_EDIT_ERROR_MESSAGES,
  pizzaCompositionLines,
  removeDraftLine,
  replaceDraftLine,
  setDraftNotes,
  setDraftQuantity,
  type OrderEditDraftLine,
  type OrderEditPreview,
  type OrderEditSourceItem,
  type OrderOperationalStatus,
  type PizzaPublicDetail,
  type PizzaSnapshot,
} from '@saas/contracts';
import { apiClient } from '@/lib/api-client';
import { formatMoney, type OrderRecord } from './order-kanban';

interface CatalogProduct {
  id: string;
  name: string;
  product_kind?: 'simple' | 'combo' | 'pizza';
  minPriceCents?: number | null;
}

interface CatalogVariant {
  id: string;
  name: string;
  price_cents: number;
  active?: boolean;
  availability?: { available?: boolean };
}

interface ModifierOption {
  id: string;
  name: string;
  price_cents: number;
  active?: boolean;
}

interface ModifierGroup {
  id: string;
  name: string;
  required?: boolean;
  active?: boolean;
  link_active?: boolean;
  min_quantity?: number;
  max_quantity?: number;
  free_quantity?: number;
  max_per_option?: number;
  options?: ModifierOption[];
}

interface OrderEditModalProps {
  order: OrderRecord | null;
  /** Estado vivo vindo do polling da central para detectar mudança concorrente imediatamente. */
  liveOrder?: OrderRecord | null;
  tenantId: string;
  storeId: string;
  userId?: string;
  canPrint?: boolean;
  onClose: () => void;
  onSaved: (orderId: string) => Promise<void> | void;
}

type PendingEditAttempt = {
  idempotencyKey: string;
  expectedVersion: number;
  expectedStatus: OrderOperationalStatus;
  expectedTotalCents: number;
  reason: string;
  items: ReturnType<typeof draftToEditLines>;
  lastError: string;
};

function isUncertainEditError(err: unknown, isReconciling = false): boolean {
  const status = (err as { status?: number })?.status;
  if (typeof status !== 'number' || status === 0) return true;
  if (isReconciling && (status === 401 || status === 403)) return true;
  return status === 408 || status === 429 || status >= 500;
}

function pendingStorageKey(tenantId: string, storeId: string, userId: string, orderId: string): string {
  return `pedehub:order-edit-pending:${tenantId}:${storeId}:${userId || 'anon'}:${orderId}`;
}

function loadPendingAttempt(key: string): PendingEditAttempt | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingEditAttempt;
    if (
      !parsed ||
      typeof parsed.idempotencyKey !== 'string' ||
      typeof parsed.expectedVersion !== 'number' ||
      typeof parsed.expectedStatus !== 'string' ||
      typeof parsed.expectedTotalCents !== 'number' ||
      typeof parsed.reason !== 'string' ||
      !Array.isArray(parsed.items)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function savePendingAttempt(key: string, attempt: PendingEditAttempt): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(key, JSON.stringify(attempt));
    return true;
  } catch {
    return false;
  }
}

function clearPendingAttempt(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage removal errors.
  }
}

function makeUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    const v = ch === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function buildSourceItems(source: OrderRecord): OrderEditSourceItem[] {
  return (source.order_items ?? [])
    .filter((it): it is typeof it & { id: string } => Boolean(it.id))
    .map((it) => ({
      id: it.id,
      product_id: it.product_id ?? null,
      variant_id: it.variant_id ?? null,
      item_kind: it.item_kind ?? 'simple',
      product_name: it.product_name,
      variant_name: it.variant_name ?? null,
      quantity: it.quantity,
      unit_price_cents: it.unit_price_cents ?? null,
      extras_cents: it.extras_cents ?? null,
      total_cents: it.total_cents ?? null,
      notes: it.notes ?? null,
      combo_version: (it as { combo_version?: number | null }).combo_version ?? null,
      pizza_version: (it as { pizza_version?: number | null }).pizza_version ?? null,
      composition_snapshot: (it as { composition_snapshot?: unknown }).composition_snapshot ?? null,
      order_item_modifiers: (it.order_item_modifiers ?? []).map((m) => ({
        option_id: (m as { option_id?: string | null }).option_id ?? null,
        group_id: (m as { group_id?: string | null }).group_id ?? null,
        group_name: (m as { group_name?: string | null }).group_name ?? null,
        option_name: (m as { option_name?: string | null }).option_name ?? m.modifier_name ?? m.name ?? '',
        modifier_name: m.modifier_name ?? null,
        name: m.name ?? null,
        quantity: m.quantity ?? 1,
      })),
    }));
}

export function OrderEditModal({
  order,
  liveOrder = null,
  tenantId,
  storeId,
  userId = '',
  canPrint = false,
  onClose,
  onSaved,
}: OrderEditModalProps) {
  const [openedSnapshot, setOpenedSnapshot] = React.useState<{
    id: string;
    version: number;
    status: OrderOperationalStatus;
    deliveryFeeCents: number;
    discountCents: number;
    totalCents: number;
  } | null>(null);
  const [originalDraft, setOriginalDraft] = React.useState<OrderEditDraftLine[]>([]);
  const [draft, setDraft] = React.useState<OrderEditDraftLine[]>([]);
  const [reason, setReason] = React.useState('');
  const [previewEntry, setPreviewEntry] = React.useState<{
    signature: string;
    preview: OrderEditPreview;
  } | null>(null);
  const [previewLoading, setPreviewLoading] = React.useState(false);
  const [previewError, setPreviewError] = React.useState('');
  const [reloadingOrder, setReloadingOrder] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [submitError, setSubmitError] = React.useState('');
  const [pendingAttempt, setPendingAttempt] = React.useState<PendingEditAttempt | null>(null);
  const [savedResult, setSavedResult] = React.useState<{
    revisionNumber: number;
    previousTotalCents: number;
    newTotalCents: number;
    differenceCents: number;
    replayed?: boolean;
  } | null>(null);
  const [reprinting, setReprinting] = React.useState(false);
  const [reprintFeedback, setReprintFeedback] = React.useState('');
  const [confirmStep, setConfirmStep] = React.useState(false);

  const previewAbortRef = React.useRef<AbortController | null>(null);
  const idempotencyRef = React.useRef<{ intentKey: string; uuid: string }>({
    intentKey: '',
    uuid: makeUuid(),
  });

  // Catalog & configurator states (simple, combo, pizza)
  const [pickerMode, setPickerMode] = React.useState<{ type: 'add' } | { type: 'replace'; key: string } | null>(null);
  const [products, setProducts] = React.useState<CatalogProduct[]>([]);
  const [productsLoading, setProductsLoading] = React.useState(false);
  const [productQuery, setProductQuery] = React.useState('');
  const [selectedProduct, setSelectedProduct] = React.useState<CatalogProduct | null>(null);
  const [variants, setVariants] = React.useState<CatalogVariant[]>([]);
  const [selectedVariantId, setSelectedVariantId] = React.useState('');
  const [modifierGroups, setModifierGroups] = React.useState<ModifierGroup[]>([]);
  const [selectedMods, setSelectedMods] = React.useState<Record<string, number>>({});
  const [pickerQty, setPickerQty] = React.useState(1);
  const [pickerNotes, setPickerNotes] = React.useState('');
  const [pickerLoadingDetails, setPickerLoadingDetails] = React.useState(false);

  const [activePizza, setActivePizza] = React.useState<{
    mode: { type: 'add' } | { type: 'replace'; key: string };
    detail: PizzaPublicDetail;
    initial?: PizzaConfiguration;
    initialQty: number;
    initialNotes: string;
  } | null>(null);

  const [activeCombo, setActiveCombo] = React.useState<{
    mode: { type: 'add' } | { type: 'replace'; key: string };
    detail: ComboConfiguratorDetail;
    initialPicks?: ComboConfiguratorPick[];
    initialQty: number;
    initialNotes: string;
  } | null>(null);

  const initFromOrder = React.useCallback((source: OrderRecord) => {
    const initial = draftFromOrderItems(buildSourceItems(source));
    setOpenedSnapshot({
      id: source.id,
      version: Number(source.commercial_version ?? 1),
      status: source.operational_status,
      deliveryFeeCents: Number(source.delivery_fee_cents ?? 0),
      discountCents: Number(source.discount_cents ?? 0),
      totalCents: Number(source.total_cents ?? 0),
    });
    setOriginalDraft(initial);
    setDraft(initial);
    setPreviewEntry(null);
    setPreviewError('');
    setSubmitError('');
    const restored = tenantId && storeId ? loadPendingAttempt(pendingStorageKey(tenantId, storeId, userId, source.id)) : null;
    setPendingAttempt(restored);
    setReason(restored ? restored.reason : '');
    setSavedResult(null);
    setReprintFeedback('');
    setConfirmStep(false);
    setPickerMode(null);
    setSelectedProduct(null);
    setActivePizza(null);
    setActiveCombo(null);
  }, [tenantId, storeId, userId]);

  React.useEffect(() => {
    if (!order) {
      setOpenedSnapshot(null);
      return;
    }
    initFromOrder(order);
    return () => {
      previewAbortRef.current?.abort();
    };
  }, [order?.id, initFromOrder]);

  const currentSignature = React.useMemo(
    () =>
      openedSnapshot
        ? computeDraftSignature(draft, openedSnapshot.version, openedSnapshot.status)
        : '',
    [draft, openedSnapshot],
  );

  // Rotate idempotency key ONLY when draft signature or trimmed reason changes; preserve across uncertain retries.
  const intentKey = `${currentSignature}::${reason.trim()}`;
  if (idempotencyRef.current.intentKey !== intentKey) {
    idempotencyRef.current = { intentKey, uuid: makeUuid() };
  }

  React.useEffect(() => {
    setConfirmStep(false);
  }, [currentSignature, reason]);

  React.useEffect(() => {
    if (!order) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting && !reloadingOrder) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [order, submitting, reloadingOrder, onClose]);

  const externalConflict = React.useMemo(() => {
    if (!openedSnapshot) return false;
    if (
      liveOrder &&
      liveOrder.id === openedSnapshot.id &&
      ((liveOrder.commercial_version != null &&
        Number(liveOrder.commercial_version) !== openedSnapshot.version) ||
        liveOrder.operational_status !== openedSnapshot.status)
    ) {
      return true;
    }
    if (
      previewEntry?.signature === currentSignature &&
      previewEntry.preview.blockers.some((b) => b.code === 'stale_order_version')
    ) {
      return true;
    }
    return false;
  }, [openedSnapshot, liveOrder, previewEntry, currentSignature]);

  const handleReloadCurrentOrder = async () => {
    if (!order || !tenantId || !storeId || submitting) return;
    setReloadingOrder(true);
    setPreviewError('');
    setSubmitError('');
    try {
      const fresh = await apiClient<OrderRecord>(`/orders/${order.id}`, { tenantId, storeId });
      initFromOrder(fresh);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : 'Não foi possível recarregar o pedido.');
    } finally {
      setReloadingOrder(false);
    }
  };

  // Authoritative server preview bound to openedSnapshot + currentSignature
  React.useEffect(() => {
    previewAbortRef.current?.abort();
    if (!order || !openedSnapshot || !tenantId || !storeId || draft.length === 0 || savedResult || pendingAttempt) {
      setPreviewLoading(false);
      return;
    }
    const sig = currentSignature;
    const controller = new AbortController();
    previewAbortRef.current = controller;
    setPreviewLoading(true);
    setPreviewError('');
    const timer = setTimeout(async () => {
      try {
        const res = await apiClient<OrderEditPreview>(`/orders/${order.id}/edit/preview`, {
          method: 'POST',
          tenantId,
          storeId,
          signal: controller.signal,
          body: JSON.stringify({
            expectedVersion: openedSnapshot.version,
            expectedStatus: openedSnapshot.status,
            items: draftToEditLines(draft),
          }),
        });
        if (!controller.signal.aborted) {
          setPreviewEntry({ signature: sig, preview: res });
        }
      } catch (err) {
        if (controller.signal.aborted || (err as { name?: string })?.name === 'AbortError') return;
        setPreviewError(err instanceof Error ? err.message : 'Não foi possível calcular o novo total.');
      } finally {
        if (!controller.signal.aborted) {
          setPreviewLoading(false);
        }
      }
    }, 250);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [order?.id, openedSnapshot, tenantId, storeId, draft, currentSignature, savedResult, pendingAttempt]);

  // Load unified edit catalog (simple + combo + pizza)
  React.useEffect(() => {
    if (!pickerMode || !tenantId || !storeId || products.length > 0) return;
    let active = true;
    setProductsLoading(true);
    apiClient<{ items?: CatalogProduct[] } | CatalogProduct[]>('/orders/edit-catalog', {
      tenantId,
      storeId,
    })
      .then((res) => {
        if (!active) return;
        setProducts(Array.isArray(res) ? res : res?.items ?? []);
      })
      .catch(() => {
        if (active) setProducts([]);
      })
      .finally(() => {
        if (active) setProductsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [pickerMode, tenantId, storeId, products.length]);

  const openConfiguratorForProduct = async (
    product: CatalogProduct,
    mode: { type: 'add' } | { type: 'replace'; key: string },
    existingLine?: OrderEditDraftLine,
  ) => {
    if (submitting) return;
    if (mode.type === 'replace' && existingLine && !existingLine.isNew && existingLine.reconfigurable === false) {
      setSubmitError(
        existingLine.reconfigureBlockedReason ??
          'Não foi possível recuperar todas as opções originais deste item. Para alterar, substitua o produto explicitamente.',
      );
      return;
    }
    const seedItem = existingLine?.item ?? existingLine?.originalConfig ?? null;
    setSubmitError('');
    setPickerLoadingDetails(true);
    try {
      if (product.product_kind === 'pizza') {
        const detail = await apiClient<PizzaPublicDetail>(
          `/orders/edit-catalog/pizzas/${product.id}`,
          { tenantId, storeId },
        );
        const initialPizza =
          seedItem && 'itemKind' in seedItem && seedItem.itemKind === 'pizza'
            ? (seedItem.pizza as PizzaConfiguration)
            : undefined;
        if (mode.type === 'replace' && existingLine && !existingLine.isNew && initialPizza) {
          const sz = detail.sizes.find((s) => s.id === initialPizza.sizeId);
          const flSet = new Set((sz?.flavors ?? []).map((f) => f.id));
          const optSet = new Set((sz?.modifierGroups ?? []).flatMap((g) => g.options.map((o) => o.id)));
          const ok =
            Boolean(sz) &&
            sz!.divisions.includes(initialPizza.parts) &&
            initialPizza.flavorIds.every((fid) => flSet.has(fid)) &&
            initialPizza.selections.every((sel) => optSet.has(sel.optionId));
          if (!ok) {
            setSubmitError('O tamanho, sabor ou adicional original desta pizza mudou no catálogo atual. Para alterar, use Substituir produto.');
            return;
          }
        }
        setActivePizza({
          mode,
          detail,
          initial: initialPizza,
          initialQty: existingLine?.quantity ?? 1,
          initialNotes: existingLine?.notes ?? '',
        });
        setPickerMode(null);
        setSelectedProduct(null);
        return;
      }

      if (product.product_kind === 'combo') {
        const detail = await apiClient<ComboConfiguratorDetail>(
          `/orders/edit-catalog/combos/${product.id}`,
          { tenantId, storeId },
        );
        const initialPicks =
          seedItem && 'itemKind' in seedItem && seedItem.itemKind === 'combo'
            ? (seedItem.combo.picks as ComboConfiguratorPick[])
            : undefined;
        if (mode.type === 'replace' && existingLine && !existingLine.isNew && initialPicks) {
          const ok = initialPicks.every((p) => {
            const grp = detail.groups.find((g) => g.id === p.groupId);
            const it = grp?.items.find((x) => x.id === p.itemId);
            if (!it || it.available === false) return false;
            if (p.pizza) {
              const pz = it.pizzaDetail;
              if (!pz || pz.size.id !== p.pizza.sizeId || !pz.size.divisions.includes(p.pizza.parts)) return false;
              const flSet = new Set(pz.size.flavors.map((f) => f.id));
              const optSet = new Set(pz.size.modifierGroups.flatMap((mg) => mg.options.map((o) => o.id)));
              return p.pizza.flavorIds.every((fid) => flSet.has(fid)) && p.pizza.selections.every((sel) => optSet.has(sel.optionId));
            }
            const optSet = new Set(it.modifierGroups.flatMap((mg) => mg.options.map((o) => o.id)));
            return p.selections.every((sel) => optSet.has(sel.optionId));
          });
          if (!ok) {
            setSubmitError('A composição original deste combo mudou no catálogo atual. Para alterar, use Substituir produto.');
            return;
          }
        }
        setActiveCombo({
          mode,
          detail,
          initialPicks,
          initialQty: existingLine?.quantity ?? 1,
          initialNotes: existingLine?.notes ?? '',
        });
        setPickerMode(null);
        setSelectedProduct(null);
        return;
      }

      setPickerMode(mode);
      setSelectedProduct(product);
      setVariants([]);
      setSelectedVariantId('');
      setModifierGroups([]);
      setSelectedMods({});
      setPickerQty(existingLine?.quantity ?? 1);
      setPickerNotes(existingLine?.notes ?? '');

      const [varRes, modRes] = await Promise.all([
        apiClient<{ items?: CatalogVariant[] } | CatalogVariant[]>(
          `/catalog/products/${product.id}/variants?limit=100`,
          { tenantId, storeId },
        ),
        apiClient<{ groups?: ModifierGroup[] }>(
          `/catalog/products/${product.id}/complements`,
          { tenantId, storeId },
        ),
      ]);
      if (!modRes || !Array.isArray(modRes.groups)) {
        throw new Error('Não foi possível carregar os complementos deste produto.');
      }
      const vList = (Array.isArray(varRes) ? varRes : varRes?.items ?? []).filter(
        (v) => v.active !== false && v.availability?.available !== false,
      );
      const mList = modRes.groups
        .filter((g) => g.active !== false && g.link_active !== false)
        .map((g) => ({
          ...g,
          options: (g.options ?? []).filter((o) => o.active !== false),
        }))
        .filter((g) => (g.options?.length ?? 0) > 0);
      setVariants(vList);
      if (mode.type === 'replace' && existingLine && !existingLine.isNew) {
        const origVarOk = Boolean(existingLine.variantId && vList.some((v) => v.id === existingLine.variantId));
        const optSet = new Set(mList.flatMap((g) => (g.options ?? []).map((o) => o.id)));
        const origSels = seedItem && (!('itemKind' in seedItem) || seedItem.itemKind === 'simple' || seedItem.itemKind === undefined) && 'selections' in seedItem
          ? seedItem.selections
          : [];
        const origModsOk = origSels.every((s) => optSet.has(s.optionId));
        if (!origVarOk || !origModsOk) {
          setPickerMode(null);
          setSelectedProduct(null);
          setSubmitError('O tamanho ou adicional original deste produto não está mais disponível no catálogo atual. Para alterar, use Substituir produto.');
          return;
        }
      }
      const preferredVar =
        existingLine?.variantId && vList.some((v) => v.id === existingLine.variantId)
          ? existingLine.variantId
          : vList[0]?.id ?? '';
      setSelectedVariantId(preferredVar);
      setModifierGroups(mList);
      if (
        seedItem &&
        (!('itemKind' in seedItem) || seedItem.itemKind === 'simple' || seedItem.itemKind === undefined) &&
        'selections' in seedItem
      ) {
        const initMods: Record<string, number> = {};
        for (const s of seedItem.selections) initMods[s.optionId] = s.quantity;
        setSelectedMods(initMods);
      }
    } catch (err) {
      setPickerMode(null);
      setSelectedProduct(null);
      setSubmitError(err instanceof Error ? err.message : 'Não foi possível abrir as opções deste produto.');
    } finally {
      setPickerLoadingDetails(false);
    }
  };
  const handleConfirmSimplePicker = async () => {
    if (!pickerMode || !selectedProduct || !selectedVariantId || submitting) return;
    for (const g of modifierGroups) {
      const minQ = g.min_quantity ?? (g.required ? 1 : 0);
      const maxQ = g.max_quantity ?? 10;
      const picked = (g.options ?? []).reduce((sum, o) => sum + (selectedMods[o.id] ?? 0), 0);
      if (picked < minQ) {
        setSubmitError(`Selecione pelo menos ${minQ} opção(ões) em "${g.name}".`);
        return;
      }
      if (picked > maxQ) {
        setSubmitError(`Selecione no máximo ${maxQ} opção(ões) em "${g.name}".`);
        return;
      }
    }
    const variant = variants.find((v) => v.id === selectedVariantId);
    if (!variant) return;
    const selections = Object.entries(selectedMods)
      .filter(([, qty]) => qty > 0)
      .map(([optionId, quantity]) => ({ optionId, quantity }));
    const optionMap = new Map<string, ModifierOption>();
    for (const g of modifierGroups) {
      for (const o of g.options ?? []) optionMap.set(o.id, o);
    }
    let authoritativeUnitTotal = variant.price_cents;
    if (selections.length > 0) {
      setPickerLoadingDetails(true);
      try {
        const quoted = await apiClient<{ baseCents: number; extrasCents: number; totalCents: number }>(
          `/catalog/products/${selectedProduct.id}/price`,
          {
            method: 'POST',
            tenantId,
            storeId,
            body: JSON.stringify({ variantId: variant.id, selections }),
          },
        );
        if (!quoted || typeof quoted.totalCents !== 'number' || !Number.isFinite(quoted.totalCents)) {
          throw new Error('Não foi possível calcular o preço autoritativo deste produto.');
        }
        authoritativeUnitTotal = quoted.totalCents;
      } catch (err) {
        setSubmitError(err instanceof Error ? err.message : 'Não foi possível calcular o preço deste produto.');
        setPickerLoadingDetails(false);
        return;
      } finally {
        setPickerLoadingDetails(false);
      }
    }
    const extrasCents = Math.max(0, authoritativeUnitTotal - variant.price_cents);
    const modLabels = selections
      .map((sel) => {
        const opt = optionMap.get(sel.optionId);
        return opt ? `${sel.quantity > 1 ? `${sel.quantity}x ` : ''}${opt.name}` : '';
      })
      .filter(Boolean);

    const nextPayload = {
      orderItemId: null,
      productId: selectedProduct.id,
      variantId: variant.id,
      itemKind: 'simple' as const,
      productName: selectedProduct.name,
      variantName: variant.name,
      quantity: pickerQty,
      notes: pickerNotes.trim() || null,
      unitTotalCents: authoritativeUnitTotal,
      modifiers: modLabels,
      summaryLines: modLabels.map((l) => `+ ${l}`),
      reconfigurable: true,
      item: {
        itemKind: 'simple' as const,
        productId: selectedProduct.id,
        variantId: variant.id,
        quantity: pickerQty,
        selections,
      },
    };

    if (pickerMode.type === 'replace') {
      const targetKey = pickerMode.key;
      setDraft((prev) => {
        const cur = prev.find((l) => l.key === targetKey);
        if (cur && !cur.isNew && isSameItemConfig(cur, nextPayload.item, variant.id)) {
          return prev.map((l) =>
            l.key === targetKey ? { ...l, quantity: pickerQty, notes: nextPayload.notes } : l,
          );
        }
        return replaceDraftLine(prev, targetKey, nextPayload);
      });
    } else {
      setDraft((prev) => addDraftLine(prev, nextPayload, `new-${Date.now()}-${prev.length}`));
    }
    setPickerMode(null);
    setSelectedProduct(null);
    setProductQuery('');
  };

  const matchedPreview =
    previewEntry && previewEntry.signature === currentSignature ? previewEntry.preview : null;

  const executeEditRequest = async (attempt: PendingEditAttempt, isReconciling = false) => {
    if (!order || submitting) return;
    const storageKey = pendingStorageKey(tenantId, storeId, userId, order.id);
    // Persiste a tentativa ANTES do POST; falha closed se armazenamento estiver indisponível.
    if (!isReconciling && !savePendingAttempt(storageKey, attempt)) {
      setSubmitError('Armazenamento local indisponível. Não foi possível iniciar a alteração com segurança.');
      return;
    }
    setSubmitting(true);
    setSubmitError('');
    try {
      const res = await apiClient<{
        revisionNumber: number;
        previousTotalCents: number;
        newTotalCents: number;
        differenceCents: number;
        replayed?: boolean;
      }>(`/orders/${order.id}/edit`, {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          idempotencyKey: attempt.idempotencyKey,
          expectedVersion: attempt.expectedVersion,
          expectedStatus: attempt.expectedStatus,
          expectedTotalCents: attempt.expectedTotalCents,
          reason: attempt.reason,
          items: attempt.items,
        }),
      });
      clearPendingAttempt(storageKey);
      setPendingAttempt(null);
      setSavedResult(res);
      await onSaved(order.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Não foi possível salvar a alteração.';
      if (isUncertainEditError(err, isReconciling)) {
        const updated = { ...attempt, lastError: msg };
        savePendingAttempt(storageKey, updated);
        setPendingAttempt(updated);
        setSubmitError('');
      } else {
        clearPendingAttempt(storageKey);
        setPendingAttempt(null);
        setSubmitError(msg);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmSave = async () => {
    if (!order || !openedSnapshot || !matchedPreview || submitting || externalConflict || pendingAttempt) return;
    const trimmedReason = reason.trim();
    if (trimmedReason.length < 3) {
      setSubmitError('Informe o motivo da alteração (mínimo 3 caracteres).');
      return;
    }
    const attempt: PendingEditAttempt = {
      idempotencyKey: idempotencyRef.current.uuid,
      expectedVersion: openedSnapshot.version,
      expectedStatus: openedSnapshot.status,
      expectedTotalCents: matchedPreview.newTotalCents,
      reason: trimmedReason,
      items: draftToEditLines(draft),
      lastError: '',
    };
    await executeEditRequest(attempt);
  };

  const handleReconcilePendingAttempt = async () => {
    if (!pendingAttempt || submitting) return;
    await executeEditRequest(pendingAttempt, true);
  };

  const handleReprintEdit = async () => {
    if (!order || !savedResult) return;
    setReprinting(true);
    setReprintFeedback('');
    try {
      const res = await apiClient<{ queued: number }>(`/orders/${order.id}/reprint-edit`, {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({ revisionNumber: savedResult.revisionNumber }),
      });
      setReprintFeedback(
        res.queued > 0
          ? `Comanda de alteração enviada para ${res.queued} impressora(s).`
          : 'Nenhuma impressora ativa configurada para esta loja.',
      );
    } catch (err) {
      setReprintFeedback(err instanceof Error ? err.message : 'Não foi possível enfileirar a reimpressão.');
    } finally {
      setReprinting(false);
    }
  };

  if (!order || !openedSnapshot) return null;

  const changed = isDraftChanged(originalDraft, draft);
  const prevTotalCents = matchedPreview?.previousTotalCents ?? openedSnapshot.totalCents;
  const newTotalCents =
    matchedPreview?.newTotalCents ??
    estimateDraftSubtotalCents(draft) + openedSnapshot.deliveryFeeCents - openedSnapshot.discountCents;
  const diffCents = matchedPreview?.differenceCents ?? newTotalCents - prevTotalCents;
  const hasBlockers = (matchedPreview?.blockers.length ?? 0) > 0;
  const controlsLocked = submitting || reloadingOrder || Boolean(pendingAttempt);
  const canSubmit =
    changed &&
    draft.length > 0 &&
    !previewLoading &&
    !previewError &&
    Boolean(matchedPreview) &&
    !hasBlockers &&
    !externalConflict &&
    reason.trim().length >= 3 &&
    !controlsLocked;

  const filteredProducts = products.filter((p) =>
    p.name.toLowerCase().includes(productQuery.trim().toLowerCase()),
  );

  const kindLabel = (kind?: string) =>
    kind === 'combo' ? 'Combo' : kind === 'pizza' ? 'Pizza' : null;
  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
        role="presentation"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget && !submitting && !reloadingOrder) onClose();
        }}
      >
        <section
          role="dialog"
          aria-modal="true"
          aria-label={`Editar pedido #${order.order_number}`}
          className="flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-3xl border border-border bg-card text-foreground shadow-2xl sm:max-w-2xl sm:rounded-2xl"
        >
          <header className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-primary/15 text-primary">
                <Pencil className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <h2 className="truncate text-base font-bold">Editar pedido #{order.order_number}</h2>
                <p className="truncate text-xs text-muted-foreground">
                  {order.customer_name} · Versão #{openedSnapshot.version}
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={submitting || reloadingOrder}
              onClick={onClose}
              aria-label="Fechar editor"
              className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
            >
              <X className="h-5 w-5" />
            </button>
          </header>

          <div className="flex-1 space-y-4 overflow-y-auto p-5">
            {pendingAttempt && !savedResult && (
              <div
                role="alert"
                data-testid="order-edit-uncertain-banner"
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/50 bg-amber-500/10 p-3.5 text-xs text-amber-950 dark:text-amber-200"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div className="space-y-0.5">
                    <p className="font-semibold">
                      Resultado incerto: não foi possível confirmar se a alteração foi aplicada.
                    </p>
                    <p className="text-muted-foreground">
                      {pendingAttempt.lastError || 'Falha de conexão durante o envio.'} Esta tentativa está salva e será mantida mesmo se você fechar ou recarregar.
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={submitting}
                  onClick={() => void handleReconcilePendingAttempt()}
                >
                  {submitting && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                  Confirmar status da alteração
                </Button>
              </div>
            )}

            {externalConflict && !pendingAttempt && !savedResult && (
              <div
                role="alert"
                data-testid="order-edit-conflict-banner"
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/50 bg-destructive/10 p-3.5 text-xs text-destructive"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{ORDER_EDIT_ERROR_MESSAGES.stale_order_version}</span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={controlsLocked}
                  onClick={() => void handleReloadCurrentOrder()}
                >
                  {reloadingOrder ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
                  )}
                  Recarregar pedido atual
                </Button>
              </div>
            )}

            {savedResult ? (
              <div className="space-y-4 py-4">
                <div className="flex items-start gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4">
                  <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <div className="space-y-1 text-sm">
                    <p className="font-semibold text-emerald-900 dark:text-emerald-200">
                      Pedido alterado com sucesso (Revisão #{savedResult.revisionNumber}){savedResult.replayed ? ' · já aplicada anteriormente' : ''}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Total anterior: <b>{formatMoney(savedResult.previousTotalCents)}</b> · Novo total:{' '}
                      <b>{formatMoney(savedResult.newTotalCents)}</b> · Diferença:{' '}
                      <b>
                        {savedResult.differenceCents > 0
                          ? `+${formatMoney(savedResult.differenceCents)} (a cobrar)`
                          : savedResult.differenceCents < 0
                            ? `-${formatMoney(Math.abs(savedResult.differenceCents))} (a devolver)`
                            : 'R$ 0,00'}
                      </b>
                    </p>
                  </div>
                </div>

                {reprintFeedback && (
                  <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-foreground">
                    {reprintFeedback}
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-end gap-2">
                  {canPrint && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={reprinting}
                      onClick={() => void handleReprintEdit()}
                    >
                      {reprinting ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Printer className="mr-1.5 h-4 w-4" />}
                      Reimprimir na cozinha (Pedido alterado)
                    </Button>
                  )}
                  <Button type="button" onClick={onClose}>
                    Concluir
                  </Button>
                </div>
              </div>
            ) : pickerMode ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">
                    {pickerMode.type === 'replace'
                      ? 'Escolher produto, combo ou pizza'
                      : 'Adicionar produto, combo ou pizza'}
                  </h3>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={controlsLocked}
                    onClick={() => {
                      setPickerMode(null);
                      setSelectedProduct(null);
                    }}
                  >
                    Voltar aos itens
                  </Button>
                </div>

                {!selectedProduct ? (
                  <div className="space-y-3">
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                      <Input
                        value={productQuery}
                        onChange={(e) => setProductQuery(e.target.value)}
                        placeholder="Buscar produto, combo ou pizza..."
                        className="pl-9"
                        autoFocus
                      />
                    </div>
                    {productsLoading || pickerLoadingDetails ? (
                      <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
                        <Loader2 className="h-4 w-4 animate-spin" /> Carregando cardápio...
                      </div>
                    ) : filteredProducts.length === 0 ? (
                      <p className="py-6 text-center text-xs text-muted-foreground">Nenhum item encontrado.</p>
                    ) : (
                      <div className="max-h-72 divide-y divide-border overflow-y-auto rounded-xl border border-border">
                        {filteredProducts.map((prod) => (
                          <button
                            key={prod.id}
                            type="button"
                            disabled={controlsLocked}
                            onClick={() => void openConfiguratorForProduct(prod, pickerMode)}
                            className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-sm hover:bg-muted/50"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="truncate font-medium">{prod.name}</span>
                              {kindLabel(prod.product_kind) && (
                                <Badge variant="outline" className="text-[10px]">
                                  {kindLabel(prod.product_kind)}
                                </Badge>
                              )}
                            </div>
                            <span className="shrink-0 text-xs text-primary">Selecionar</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-4 rounded-xl border border-border bg-muted/20 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-semibold">{selectedProduct.name}</p>
                      <Button type="button" size="sm" variant="ghost" onClick={() => setSelectedProduct(null)}>
                        Trocar produto
                      </Button>
                    </div>

                    {pickerLoadingDetails ? (
                      <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
                        <Loader2 className="h-4 w-4 animate-spin" /> Carregando tamanhos e complementos...
                      </div>
                    ) : (
                      <>
                        <div className="space-y-1.5">
                          <Label htmlFor="edit-picker-variant">Tamanho / variação</Label>
                          <select
                            id="edit-picker-variant"
                            value={selectedVariantId}
                            onChange={(e) => setSelectedVariantId(e.target.value)}
                            className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm"
                          >
                            {variants.map((v) => (
                              <option key={v.id} value={v.id}>
                                {v.name} — {formatMoney(v.price_cents)}
                              </option>
                            ))}
                          </select>
                        </div>

                        {modifierGroups.map((group) => {
                          const groupTotal = (group.options ?? []).reduce((sum, o) => sum + (selectedMods[o.id] ?? 0), 0);
                          const maxTotal = group.max_quantity ?? 10;
                          const maxPerOpt = group.max_per_option ?? maxTotal;
                          const minTotal = group.min_quantity ?? (group.required ? 1 : 0);
                          const freeQty = group.free_quantity ?? 0;
                          return (
                            <div key={group.id} className="space-y-1.5">
                              <Label>
                                {group.name}
                                {minTotal > 0 ? ` (mín. ${minTotal})` : ''}
                                {maxTotal > 0 ? ` · até ${maxTotal}` : ''}
                                {freeQty > 0 ? ` · ${freeQty} grátis` : ''}
                              </Label>
                              <div className="space-y-1.5 rounded-lg border border-border bg-background p-2.5">
                                {(group.options ?? []).map((opt) => {
                                  const qty = selectedMods[opt.id] ?? 0;
                                  const canInc = groupTotal < maxTotal && qty < maxPerOpt;
                                  return (
                                    <div key={opt.id} className="flex items-center justify-between gap-2 text-xs">
                                      <span>
                                        {opt.name}
                                        {opt.price_cents > 0 ? ` (+${formatMoney(opt.price_cents)})` : ''}
                                      </span>
                                      <div className="flex items-center gap-1.5">
                                        <button
                                          type="button"
                                          aria-label={`Remover ${opt.name}`}
                                          onClick={() =>
                                            setSelectedMods((prev) => ({
                                              ...prev,
                                              [opt.id]: Math.max(0, (prev[opt.id] ?? 0) - 1),
                                            }))
                                          }
                                          className="grid h-6 w-6 place-items-center rounded border border-border hover:bg-muted"
                                        >
                                          <Minus className="h-3 w-3" />
                                        </button>
                                        <span className="w-5 text-center font-semibold">{qty}</span>
                                        <button
                                          type="button"
                                          aria-label={`Adicionar ${opt.name}`}
                                          disabled={!canInc}
                                          onClick={() =>
                                            setSelectedMods((prev) => {
                                              const curTotal = (group.options ?? []).reduce((s, o) => s + (prev[o.id] ?? 0), 0);
                                              const curQty = prev[opt.id] ?? 0;
                                              if (curTotal >= maxTotal || curQty >= maxPerOpt) return prev;
                                              return { ...prev, [opt.id]: curQty + 1 };
                                            })
                                          }
                                          className="grid h-6 w-6 place-items-center rounded border border-border hover:bg-muted disabled:opacity-40"
                                        >
                                          <Plus className="h-3 w-3" />
                                        </button>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                          <div className="space-y-1">
                            <Label>Quantidade</Label>
                            <div className="flex items-center gap-2">
                              <Button type="button" size="sm" variant="outline" onClick={() => setPickerQty((q) => Math.max(1, q - 1))}>
                                <Minus className="h-3.5 w-3.5" />
                              </Button>
                              <span className="w-8 text-center text-sm font-bold">{pickerQty}</span>
                              <Button type="button" size="sm" variant="outline" onClick={() => setPickerQty((q) => Math.min(50, q + 1))}>
                                <Plus className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          </div>
                          <div className="space-y-1 sm:col-span-2">
                            <Label htmlFor="edit-picker-notes">Observação do item</Label>
                            <Input
                              id="edit-picker-notes"
                              value={pickerNotes}
                              onChange={(e) => setPickerNotes(e.target.value)}
                              placeholder="Ex.: Sem cebola, bem gelada..."
                              maxLength={500}
                            />
                          </div>
                        </div>

                        <div className="flex justify-end gap-2 pt-2">
                          <Button type="button" variant="outline" onClick={() => setSelectedProduct(null)}>
                            Cancelar
                          </Button>
                          <Button type="button" disabled={!selectedVariantId} onClick={() => void handleConfirmSimplePicker()}>
                            {pickerMode.type === 'replace' ? 'Confirmar alteração' : 'Adicionar ao pedido'}
                          </Button>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>            ) : (
              <>
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">Itens do pedido ({draft.length})</h3>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={controlsLocked || externalConflict}
                      onClick={() => {
                        setPickerMode({ type: 'add' });
                        setSelectedProduct(null);
                      }}
                    >
                      <Plus className="mr-1.5 h-3.5 w-3.5" />
                      Adicionar produto
                    </Button>
                  </div>

                  {draft.length === 0 ? (
                    <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
                      {ORDER_EDIT_ERROR_MESSAGES.order_requires_items}
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {draft.map((line) => (
                        <div key={line.key} className="space-y-2 rounded-xl border border-border bg-muted/15 p-3">
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-sm font-semibold">{line.productName}</span>
                                {line.variantName && (
                                  <span className="text-xs text-muted-foreground">· {line.variantName}</span>
                                )}
                                {kindLabel(line.itemKind) && (
                                  <Badge variant="outline" className="text-[10px]">
                                    {kindLabel(line.itemKind)}
                                  </Badge>
                                )}
                                {line.isNew && (
                                  <Badge variant="secondary" className="text-[10px]">
                                    {line.replacesOrderItemId ? 'Substituído' : 'Novo'}
                                  </Badge>
                                )}
                              </div>
                              {(line.summaryLines?.length ?? 0) > 0 ? (
                                <div className="space-y-0.5 text-xs text-muted-foreground">
                                  {line.summaryLines!.map((sl, si) => (
                                    <p key={si} className={sl.startsWith('  ') ? 'pl-2.5' : ''}>{sl.trim()}</p>
                                  ))}
                                </div>
                              ) : line.modifiers.length > 0 ? (
                                <p className="text-xs text-muted-foreground">{line.modifiers.join(', ')}</p>
                              ) : null}
                              {!line.isNew && line.reconfigurable === false && line.reconfigureBlockedReason && (
                                <p className="text-[11px] text-amber-700 dark:text-amber-300">{line.reconfigureBlockedReason}</p>
                              )}
                              <p className="text-xs text-muted-foreground">
                                {formatMoney(line.unitTotalCents)} un. ·{' '}
                                <b className="text-foreground">{formatMoney(line.unitTotalCents * line.quantity)}</b>
                              </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                aria-label={`Diminuir quantidade de ${line.productName}`}
                                disabled={controlsLocked || externalConflict || line.quantity <= 1}
                                onClick={() => setDraft((prev) => setDraftQuantity(prev, line.key, line.quantity - 1))}
                              >
                                <Minus className="h-3.5 w-3.5" />
                              </Button>
                              <span className="w-7 text-center text-sm font-bold tabular-nums">{line.quantity}</span>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                aria-label={`Aumentar quantidade de ${line.productName}`}
                                disabled={controlsLocked || externalConflict || line.quantity >= 50}
                                onClick={() => setDraft((prev) => setDraftQuantity(prev, line.key, line.quantity + 1))}
                              >
                                <Plus className="h-3.5 w-3.5" />
                              </Button>
                              {line.productId && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={controlsLocked || externalConflict || pickerLoadingDetails}
                                  title="Alterar variação, sabores ou complementos"
                                  onClick={() =>
                                    void openConfiguratorForProduct(
                                      {
                                        id: line.productId!,
                                        name: line.productName,
                                        product_kind: line.itemKind ?? 'simple',
                                      },
                                      { type: 'replace', key: line.key },
                                      line,
                                    )
                                  }
                                >
                                  <SlidersHorizontal className="mr-1 h-3.5 w-3.5" />
                                  Opções
                                </Button>
                              )}
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={controlsLocked || externalConflict}
                                title="Substituir por outro item"
                                onClick={() => {
                                  setPickerMode({ type: 'replace', key: line.key });
                                  setSelectedProduct(null);
                                }}
                              >
                                <ArrowLeftRight className="mr-1 h-3.5 w-3.5" />
                                Substituir
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={controlsLocked || externalConflict}
                                aria-label={`Remover ${line.productName}`}
                                className="text-destructive hover:text-destructive"
                                onClick={() => setDraft((prev) => removeDraftLine(prev, line.key))}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          </div>

                          <Input
                            value={line.notes ?? ''}
                            disabled={controlsLocked || externalConflict}
                            onChange={(e) => setDraft((prev) => setDraftNotes(prev, line.key, e.target.value))}
                            placeholder="Observação do item (opcional)"
                            className="h-8 text-xs"
                            maxLength={500}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-2 rounded-xl border border-border bg-muted/30 p-4 text-sm">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>Total anterior</span>
                    <span className="font-medium text-foreground">{formatMoney(prevTotalCents)}</span>
                  </div>
                  <div className="flex items-center justify-between text-sm font-semibold">
                    <span>Novo total</span>
                    <span className="flex items-center gap-1.5">
                      {!matchedPreview && draft.length > 0 ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                          <span className="text-xs font-normal text-muted-foreground">Calculando...</span>
                        </>
                      ) : (
                        formatMoney(newTotalCents)
                      )}
                    </span>
                  </div>
                  <div className="flex items-center justify-between border-t border-border/70 pt-2 text-sm font-bold">
                    <span>
                      {!matchedPreview && draft.length > 0
                        ? 'Diferença'
                        : diffCents > 0
                          ? 'Diferença a cobrar'
                          : diffCents < 0
                            ? 'Diferença a devolver'
                            : 'Diferença'}
                    </span>
                    <span className={!matchedPreview && draft.length > 0 ? 'text-xs font-normal text-muted-foreground' : diffCents > 0 ? 'text-amber-700 dark:text-amber-300' : diffCents < 0 ? 'text-emerald-700 dark:text-emerald-300' : 'text-muted-foreground'}>
                      {!matchedPreview && draft.length > 0
                        ? 'Aguardando cotação'
                        : diffCents > 0
                          ? `+${formatMoney(diffCents)}`
                          : diffCents < 0
                            ? `-${formatMoney(Math.abs(diffCents))}`
                            : formatMoney(0)}
                    </span>
                  </div>
                </div>

                {matchedPreview?.blockers
                  .filter((b) => b.code !== 'stale_order_version')
                  .map((b) => (
                    <div key={b.code} role="alert" className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{b.message}</span>
                    </div>
                  ))}

                {matchedPreview?.warnings.map((w, idx) => (
                  <div key={idx} role="status" className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{w}</span>
                  </div>
                ))}

                {(previewError || submitError) && (
                  <div role="alert" className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{submitError || previewError}</span>
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label htmlFor="order-edit-reason">Motivo da alteração *</Label>
                  <Input
                    id="order-edit-reason"
                    disabled={controlsLocked || externalConflict}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Ex.: Cliente pediu para trocar Guaraná 2 L por Coca-Cola 2 L"
                    maxLength={500}
                  />
                </div>

                {confirmStep && matchedPreview && (
                  <div className="rounded-xl border border-primary/40 bg-primary/5 p-3 text-xs text-foreground">
                    Revise os itens e o novo total de <b>{formatMoney(matchedPreview.newTotalCents)}</b>. Ao confirmar, o pedido e o estoque serão atualizados e a alteração ficará registrada no histórico.
                  </div>
                )}
              </>
            )}
          </div>

          {!savedResult && !pickerMode && (
            <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-card px-5 py-3.5">
              <Button type="button" variant="outline" disabled={submitting || reloadingOrder} onClick={onClose}>
                Cancelar
              </Button>
              {!confirmStep ? (
                <Button type="button" disabled={!canSubmit} onClick={() => setConfirmStep(true)}>
                  Revisar alteração
                </Button>
              ) : (
                <Button type="button" disabled={!canSubmit} onClick={() => void handleConfirmSave()}>
                  {submitting && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                  Confirmar alteração
                </Button>
              )}
            </footer>
          )}
        </section>
      </div>

      {activePizza && (
        <PizzaConfiguratorDialog<PizzaSnapshot>
          detail={activePizza.detail}
          initial={activePizza.initial}
          initialQuantity={activePizza.initialQty}
          initialNotes={activePizza.initialNotes}
          isEditing={activePizza.mode.type === 'replace'}
          mode="pos"
          quote={(selection) =>
            apiClient<PizzaSnapshot>(`/orders/edit-catalog/pizzas/${activePizza.detail.id}/quote`, {
              method: 'POST',
              tenantId,
              storeId,
              body: JSON.stringify(selection),
            })
          }
          onClose={() => setActivePizza(null)}
          onConfirm={(pizza, priced, quantity, notes) => {
            const payload = {
              orderItemId: null,
              productId: activePizza.detail.id,
              variantId: priced.variantId,
              itemKind: 'pizza' as const,
              productName: activePizza.detail.name,
              variantName: pizzaCompositionLines(priced).join(' · '),
              quantity,
              notes: notes.trim() || null,
              unitTotalCents: priced.unitTotalCents,
              modifiers: [],
              summaryLines: pizzaCompositionLines(priced),
              reconfigurable: true,
              item: {
                itemKind: 'pizza' as const,
                productId: activePizza.detail.id,
                variantId: priced.variantId,
                quantity,
                ...(notes.trim() ? { notes: notes.trim() } : {}),
                pizza,
              },
            };
            const mode = activePizza.mode;
            if (mode.type === 'replace') {
              setDraft((prev) => {
                const cur = prev.find((l) => l.key === mode.key);
                if (cur && !cur.isNew && isSameItemConfig(cur, payload.item, priced.variantId)) {
                  return prev.map((l) =>
                    l.key === mode.key ? { ...l, quantity, notes: payload.notes } : l,
                  );
                }
                return replaceDraftLine(prev, mode.key, payload);
              });
            } else {
              setDraft((prev) => addDraftLine(prev, payload, `new-pz-${Date.now()}-${prev.length}`));
            }
            setActivePizza(null);
          }}
        />
      )}

      {activeCombo && (
        <ComboConfiguratorDialog
          detail={activeCombo.detail}
          initialPicks={activeCombo.initialPicks}
          initialQuantity={activeCombo.initialQty}
          initialNotes={activeCombo.initialNotes}
          isEditing={activeCombo.mode.type === 'replace'}
          quote={(comboPayload) =>
            apiClient<ComboConfiguratorQuote>(`/orders/edit-catalog/combos/${activeCombo.detail.id}/quote`, {
              method: 'POST',
              tenantId,
              storeId,
              body: JSON.stringify(comboPayload),
            })
          }
          onClose={() => setActiveCombo(null)}
          onConfirm={(picks, priced, quantity, notes, summary) => {
            const variantId = priced.comboVariantId ?? activeCombo.detail.comboVariantId;
            const payload = {
              orderItemId: null,
              productId: activeCombo.detail.id,
              variantId,
              itemKind: 'combo' as const,
              productName: activeCombo.detail.name,
              variantName: priced.comboVariantName ?? 'Combo',
              quantity,
              notes: notes.trim() || null,
              unitTotalCents: Number(priced.unitTotalCents),
              modifiers: summary,
              summaryLines: summary,
              reconfigurable: true,
              item: {
                itemKind: 'combo' as const,
                productId: activeCombo.detail.id,
                variantId,
                quantity,
                combo: { comboVersion: activeCombo.detail.version, picks },
              },
            };
            const mode = activeCombo.mode;
            if (mode.type === 'replace') {
              setDraft((prev) => {
                const cur = prev.find((l) => l.key === mode.key);
                if (cur && !cur.isNew && isSameItemConfig(cur, payload.item, variantId)) {
                  return prev.map((l) =>
                    l.key === mode.key ? { ...l, quantity, notes: payload.notes } : l,
                  );
                }
                return replaceDraftLine(prev, mode.key, payload);
              });
            } else {
              setDraft((prev) => addDraftLine(prev, payload, `new-cb-${Date.now()}-${prev.length}`));
            }
            setActiveCombo(null);
          }}
        />
      )}
    </>
  );
}
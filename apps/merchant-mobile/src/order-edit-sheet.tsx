import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import {
  ComboConfiguratorDialog,
  PizzaConfiguratorDialog,
  type ComboConfiguratorDetail,
  type ComboConfiguratorPick,
  type ComboConfiguratorQuote,
  type PizzaConfiguration,
} from "@saas/ui";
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
} from "@saas/contracts";
import { api } from "./client";
import { useSession } from "./session";
import type { Order } from "./order-types";
import { Button, Message, money } from "./ui/kit";

interface CatalogProduct {
  id: string;
  name: string;
  product_kind?: "simple" | "combo" | "pizza";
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
  if (typeof status !== "number" || status === 0) return true;
  if (isReconciling && (status === 401 || status === 403)) return true;
  return status === 408 || status === 429 || status >= 500;
}

function pendingStorageKey(tenantId: string, storeId: string, userId: string, orderId: string): string {
  return `pedehub:order-edit-pending:${tenantId}:${storeId}:${userId || "anon"}:${orderId}`;
}

function loadPendingAttempt(key: string): PendingEditAttempt | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingEditAttempt;
    if (
      !parsed ||
      typeof parsed.idempotencyKey !== "string" ||
      typeof parsed.expectedVersion !== "number" ||
      typeof parsed.expectedStatus !== "string" ||
      typeof parsed.expectedTotalCents !== "number" ||
      typeof parsed.reason !== "string" ||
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
  try {
    window.localStorage.setItem(key, JSON.stringify(attempt));
    return true;
  } catch {
    return false;
  }
}

function clearPendingAttempt(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore storage removal errors.
  }
}

function makeUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    const v = ch === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function buildSourceItems(source: Order): OrderEditSourceItem[] {
  return (source.order_items ?? []).map((it) => ({
    id: it.id,
    product_id: it.product_id ?? null,
    variant_id: it.variant_id ?? null,
    item_kind: it.item_kind ?? "simple",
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
      option_name: m.option_name ?? m.modifier_name ?? "",
      modifier_name: m.modifier_name ?? null,
      quantity: m.quantity ?? 1,
    })),
  }));
}

interface Props {
  open: boolean;
  order: Order | null;
  canPrint?: boolean;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}

export function OrderEditSheet({ open, order, canPrint = false, onClose, onSaved }: Props) {
  const { scope, session } = useSession();
  const tenantId = scope?.tenantId ?? "";
  const storeId = scope?.storeId ?? "";
  const userId = session?.user?.id ?? "";
  const [openedSnapshot, setOpenedSnapshot] = useState<{
    id: string;
    version: number;
    status: OrderOperationalStatus;
    deliveryFeeCents: number;
    discountCents: number;
    totalCents: number;
  } | null>(null);
  const [originalDraft, setOriginalDraft] = useState<OrderEditDraftLine[]>([]);
  const [draft, setDraft] = useState<OrderEditDraftLine[]>([]);
  const [reason, setReason] = useState("");
  const [previewEntry, setPreviewEntry] = useState<{ signature: string; preview: OrderEditPreview } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [reloadingOrder, setReloadingOrder] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [confirmStep, setConfirmStep] = useState(false);
  const [pendingAttempt, setPendingAttempt] = useState<PendingEditAttempt | null>(null);
  const [savedResult, setSavedResult] = useState<{
    revisionNumber: number;
    previousTotalCents: number;
    newTotalCents: number;
    differenceCents: number;
    replayed?: boolean;
  } | null>(null);
  const [reprinting, setReprinting] = useState(false);
  const [reprintFeedback, setReprintFeedback] = useState("");

  const previewAbortRef = useRef<AbortController | null>(null);
  const idempotencyRef = useRef<{ intentKey: string; uuid: string }>({ intentKey: "", uuid: makeUuid() });

  const [pickerMode, setPickerMode] = useState<{ type: "add" } | { type: "replace"; key: string } | null>(null);
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [productsLoading, setProductsLoading] = useState(false);
  const [productQuery, setProductQuery] = useState("");
  const [selectedProduct, setSelectedProduct] = useState<CatalogProduct | null>(null);
  const [variants, setVariants] = useState<CatalogVariant[]>([]);
  const [selectedVariantId, setSelectedVariantId] = useState("");
  const [modifierGroups, setModifierGroups] = useState<ModifierGroup[]>([]);
  const [selectedMods, setSelectedMods] = useState<Record<string, number>>({});
  const [pickerQty, setPickerQty] = useState(1);
  const [pickerNotes, setPickerNotes] = useState("");
  const [pickerLoading, setPickerLoading] = useState(false);

  const [activePizza, setActivePizza] = useState<{
    mode: { type: "add" } | { type: "replace"; key: string };
    detail: PizzaPublicDetail;
    initial?: PizzaConfiguration;
    initialQty: number;
    initialNotes: string;
  } | null>(null);

  const [activeCombo, setActiveCombo] = useState<{
    mode: { type: "add" } | { type: "replace"; key: string };
    detail: ComboConfiguratorDetail;
    initialPicks?: ComboConfiguratorPick[];
    initialQty: number;
    initialNotes: string;
  } | null>(null);

  const initFromOrder = useCallback((source: Order) => {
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
    setPreviewError("");
    setSubmitError("");
    const restored = tenantId && storeId ? loadPendingAttempt(pendingStorageKey(tenantId, storeId, userId, source.id)) : null;
    setPendingAttempt(restored);
    setReason(restored ? restored.reason : "");
    setSavedResult(null);
    setReprintFeedback("");
    setConfirmStep(false);
    setPickerMode(null);
    setSelectedProduct(null);
    setActivePizza(null);
    setActiveCombo(null);
  }, [tenantId, storeId, userId]);

  useEffect(() => {
    if (!open || !order) {
      setOpenedSnapshot(null);
      previewAbortRef.current?.abort();
      return;
    }
    initFromOrder(order);
    return () => {
      previewAbortRef.current?.abort();
    };
  }, [open, order?.id, initFromOrder]);

  const currentSignature = useMemo(
    () => (openedSnapshot ? computeDraftSignature(draft, openedSnapshot.version, openedSnapshot.status) : ""),
    [draft, openedSnapshot],
  );

  const intentKey = `${currentSignature}::${reason.trim()}`;
  if (idempotencyRef.current.intentKey !== intentKey) {
    idempotencyRef.current = { intentKey, uuid: makeUuid() };
  }

  useEffect(() => {
    setConfirmStep(false);
  }, [currentSignature, reason]);

  const externalConflict = useMemo(() => {
    if (!openedSnapshot) return false;
    if (
      order &&
      order.id === openedSnapshot.id &&
      ((order.commercial_version != null && Number(order.commercial_version) !== openedSnapshot.version) ||
        order.operational_status !== openedSnapshot.status)
    ) {
      return true;
    }
    if (
      previewEntry?.signature === currentSignature &&
      previewEntry.preview.blockers.some((b) => b.code === "stale_order_version")
    ) {
      return true;
    }
    return false;
  }, [openedSnapshot, order, previewEntry, currentSignature]);

  const handleReloadCurrentOrder = async () => {
    if (!order || submitting) return;
    setReloadingOrder(true);
    setPreviewError("");
    setSubmitError("");
    try {
      const fresh = await api<Order>(`/orders/${order.id}`);
      initFromOrder(fresh);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : "Não foi possível recarregar o pedido.");
    } finally {
      setReloadingOrder(false);
    }
  };

  useEffect(() => {
    previewAbortRef.current?.abort();
    if (!open || !order || !openedSnapshot || draft.length === 0 || savedResult || pendingAttempt) {
      setPreviewLoading(false);
      return;
    }
    const sig = currentSignature;
    const controller = new AbortController();
    previewAbortRef.current = controller;
    setPreviewLoading(true);
    setPreviewError("");
    const timer = setTimeout(async () => {
      try {
        const res = await api<OrderEditPreview>(`/orders/${order.id}/edit/preview`, {
          method: "POST",
          signal: controller.signal,
          body: {
            expectedVersion: openedSnapshot.version,
            expectedStatus: openedSnapshot.status,
            items: draftToEditLines(draft),
          },
        });
        if (!controller.signal.aborted) {
          setPreviewEntry({ signature: sig, preview: res });
        }
      } catch (err) {
        if (controller.signal.aborted || (err as { name?: string })?.name === "AbortError") return;
        setPreviewError(err instanceof Error ? err.message : "Erro ao calcular total.");
      } finally {
        if (!controller.signal.aborted) setPreviewLoading(false);
      }
    }, 250);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [open, order?.id, openedSnapshot, draft, currentSignature, savedResult, pendingAttempt]);

  useEffect(() => {
    if (!pickerMode || products.length > 0) return;
    let active = true;
    setProductsLoading(true);
    api<{ items?: CatalogProduct[] } | CatalogProduct[]>("/orders/edit-catalog")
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
  }, [pickerMode, products.length]);

  const openConfiguratorForProduct = async (
    product: CatalogProduct,
    mode: { type: "add" } | { type: "replace"; key: string },
    existingLine?: OrderEditDraftLine,
  ) => {
    if (submitting) return;
    if (mode.type === "replace" && existingLine && !existingLine.isNew && existingLine.reconfigurable === false) {
      setSubmitError(
        existingLine.reconfigureBlockedReason ??
          "Não foi possível recuperar todas as opções originais deste item. Para alterar, substitua o produto explicitamente.",
      );
      return;
    }
    const seedItem = existingLine?.item ?? existingLine?.originalConfig ?? null;
    setSubmitError("");
    setPickerLoading(true);
    try {
      if (product.product_kind === "pizza") {
        const detail = await api<PizzaPublicDetail>(`/orders/edit-catalog/pizzas/${product.id}`);
        const initialPizza =
          seedItem && "itemKind" in seedItem && seedItem.itemKind === "pizza"
            ? (seedItem.pizza as PizzaConfiguration)
            : undefined;
        if (mode.type === "replace" && existingLine && !existingLine.isNew && initialPizza) {
          const sz = detail.sizes.find((s) => s.id === initialPizza.sizeId);
          const flSet = new Set((sz?.flavors ?? []).map((f) => f.id));
          const optSet = new Set((sz?.modifierGroups ?? []).flatMap((g) => g.options.map((o) => o.id)));
          const ok =
            Boolean(sz) &&
            sz!.divisions.includes(initialPizza.parts) &&
            initialPizza.flavorIds.every((fid) => flSet.has(fid)) &&
            initialPizza.selections.every((sel) => optSet.has(sel.optionId));
          if (!ok) {
            setSubmitError("O tamanho, sabor ou adicional original desta pizza mudou no catálogo atual. Para alterar, use Substituir.");
            return;
          }
        }
        setActivePizza({
          mode,
          detail,
          initial: initialPizza,
          initialQty: existingLine?.quantity ?? 1,
          initialNotes: existingLine?.notes ?? "",
        });
        setPickerMode(null);
        setSelectedProduct(null);
        return;
      }
      if (product.product_kind === "combo") {
        const detail = await api<ComboConfiguratorDetail>(`/orders/edit-catalog/combos/${product.id}`);
        const initialPicks =
          seedItem && "itemKind" in seedItem && seedItem.itemKind === "combo"
            ? (seedItem.combo.picks as ComboConfiguratorPick[])
            : undefined;
        if (mode.type === "replace" && existingLine && !existingLine.isNew && initialPicks) {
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
            setSubmitError("A composição original deste combo mudou no catálogo atual. Para alterar, use Substituir.");
            return;
          }
        }
        setActiveCombo({
          mode,
          detail,
          initialPicks,
          initialQty: existingLine?.quantity ?? 1,
          initialNotes: existingLine?.notes ?? "",
        });
        setPickerMode(null);
        setSelectedProduct(null);
        return;
      }

      setPickerMode(mode);
      setSelectedProduct(product);
      setVariants([]);
      setSelectedVariantId("");
      setModifierGroups([]);
      setSelectedMods({});
      setPickerQty(existingLine?.quantity ?? 1);
      setPickerNotes(existingLine?.notes ?? "");

      const [vRes, mRes] = await Promise.all([
        api<{ items?: CatalogVariant[] } | CatalogVariant[]>(`/catalog/products/${product.id}/variants?limit=100`),
        api<{ groups?: ModifierGroup[] }>(`/catalog/products/${product.id}/complements`),
      ]);
      if (!mRes || !Array.isArray(mRes.groups)) {
        throw new Error("Não foi possível carregar os complementos deste produto.");
      }
      const vList = (Array.isArray(vRes) ? vRes : vRes?.items ?? []).filter(
        (v) => v.active !== false && v.availability?.available !== false,
      );
      setVariants(vList);
      const mList = mRes.groups
        .filter((g) => g.active !== false && g.link_active !== false)
        .map((g) => ({
          ...g,
          options: (g.options ?? []).filter((o) => o.active !== false),
        }))
        .filter((g) => (g.options?.length ?? 0) > 0);
      if (mode.type === "replace" && existingLine && !existingLine.isNew) {
        const origVarOk = Boolean(existingLine.variantId && vList.some((v) => v.id === existingLine.variantId));
        const optSet = new Set(mList.flatMap((g) => (g.options ?? []).map((o) => o.id)));
        const origSels = seedItem && (!("itemKind" in seedItem) || seedItem.itemKind === "simple" || seedItem.itemKind === undefined) && "selections" in seedItem
          ? seedItem.selections
          : [];
        const origModsOk = origSels.every((s) => optSet.has(s.optionId));
        if (!origVarOk || !origModsOk) {
          setPickerMode(null);
          setSelectedProduct(null);
          setSubmitError("O tamanho ou adicional original deste produto não está mais disponível no catálogo atual. Para alterar, use Substituir.");
          return;
        }
      }
      const preferredVar =
        existingLine?.variantId && vList.some((v) => v.id === existingLine.variantId)
          ? existingLine.variantId
          : vList[0]?.id ?? "";
      setSelectedVariantId(preferredVar);
      setModifierGroups(mList);
      if (
        seedItem &&
        (!("itemKind" in seedItem) || seedItem.itemKind === "simple" || seedItem.itemKind === undefined) &&
        "selections" in seedItem
      ) {
        const initMods: Record<string, number> = {};
        for (const s of seedItem.selections) initMods[s.optionId] = s.quantity;
        setSelectedMods(initMods);
      }
    } catch (err) {
      setPickerMode(null);
      setSelectedProduct(null);
      setSubmitError(err instanceof Error ? err.message : "Não foi possível abrir opções do item.");
    } finally {
      setPickerLoading(false);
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
      .filter(([, q]) => q > 0)
      .map(([optionId, quantity]) => ({ optionId, quantity }));
    const optMap = new Map<string, ModifierOption>();
    for (const g of modifierGroups) {
      for (const o of g.options ?? []) optMap.set(o.id, o);
    }
    let authoritativeUnitTotal = variant.price_cents;
    if (selections.length > 0) {
      setPickerLoading(true);
      try {
        const quoted = await api<{ baseCents: number; extrasCents: number; totalCents: number }>(
          `/catalog/products/${selectedProduct.id}/price`,
          {
            method: "POST",
            body: { variantId: variant.id, selections },
          },
        );
        if (!quoted || typeof quoted.totalCents !== "number" || !Number.isFinite(quoted.totalCents)) {
          throw new Error("Não foi possível calcular o preço autoritativo deste produto.");
        }
        authoritativeUnitTotal = quoted.totalCents;
      } catch (err) {
        setSubmitError(err instanceof Error ? err.message : "Não foi possível calcular o preço deste produto.");
        setPickerLoading(false);
        return;
      } finally {
        setPickerLoading(false);
      }
    }
    const modLabels = selections
      .map((sel) => {
        const opt = optMap.get(sel.optionId);
        return opt ? `${sel.quantity > 1 ? `${sel.quantity}x ` : ""}${opt.name}` : "";
      })
      .filter(Boolean);

    const payload = {
      orderItemId: null,
      productId: selectedProduct.id,
      variantId: variant.id,
      itemKind: "simple" as const,
      productName: selectedProduct.name,
      variantName: variant.name,
      quantity: pickerQty,
      notes: pickerNotes.trim() || null,
      unitTotalCents: authoritativeUnitTotal,
      modifiers: modLabels,
      summaryLines: modLabels.map((l) => `+ ${l}`),
      reconfigurable: true,
      item: {
        itemKind: "simple" as const,
        productId: selectedProduct.id,
        variantId: variant.id,
        quantity: pickerQty,
        selections,
      },
    };
    if (pickerMode.type === "replace") {
      setDraft((prev) => replaceDraftLine(prev, pickerMode.key, payload));
    } else {
      setDraft((prev) => addDraftLine(prev, payload, `new-${Date.now()}-${prev.length}`));
    }
    setPickerMode(null);
    setSelectedProduct(null);
    setProductQuery("");
  };

  const matchedPreview =
    previewEntry && previewEntry.signature === currentSignature ? previewEntry.preview : null;

  const executeEditRequest = async (attempt: PendingEditAttempt, isReconciling = false) => {
    if (!order || submitting) return;
    const storageKey = pendingStorageKey(tenantId, storeId, userId, order.id);
    if (!isReconciling && !savePendingAttempt(storageKey, attempt)) {
      setSubmitError("Armazenamento local indisponível. Não foi possível iniciar a alteração com segurança.");
      return;
    }
    setSubmitting(true);
    setSubmitError("");
    try {
      const res = await api<{
        revisionNumber: number;
        previousTotalCents: number;
        newTotalCents: number;
        differenceCents: number;
        replayed?: boolean;
      }>(`/orders/${order.id}/edit`, {
        method: "POST",
        body: {
          idempotencyKey: attempt.idempotencyKey,
          expectedVersion: attempt.expectedVersion,
          expectedStatus: attempt.expectedStatus,
          expectedTotalCents: attempt.expectedTotalCents,
          reason: attempt.reason,
          items: attempt.items,
        },
      });
      clearPendingAttempt(storageKey);
      setPendingAttempt(null);
      setSavedResult(res);
      await onSaved();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Não foi possível salvar a alteração.";
      if (isUncertainEditError(err, isReconciling)) {
        const updated = { ...attempt, lastError: msg };
        savePendingAttempt(storageKey, updated);
        setPendingAttempt(updated);
        setSubmitError("");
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
    const trimmed = reason.trim();
    if (trimmed.length < 3) {
      setSubmitError("Informe o motivo da alteração (mínimo 3 caracteres).");
      return;
    }
    const attempt: PendingEditAttempt = {
      idempotencyKey: idempotencyRef.current.uuid,
      expectedVersion: openedSnapshot.version,
      expectedStatus: openedSnapshot.status,
      expectedTotalCents: matchedPreview.newTotalCents,
      reason: trimmed,
      items: draftToEditLines(draft),
      lastError: "",
    };
    await executeEditRequest(attempt);
  };

  const handleReconcilePendingAttempt = async () => {
    if (!pendingAttempt || submitting) return;
    await executeEditRequest(pendingAttempt, true);
  };

  const handleReprint = async () => {
    if (!order || !savedResult) return;
    setReprinting(true);
    setReprintFeedback("");
    try {
      const res = await api<{ queued: number }>(`/orders/${order.id}/reprint-edit`, {
        method: "POST",
        body: { revisionNumber: savedResult.revisionNumber },
      });
      setReprintFeedback(
        res.queued > 0
          ? `Comanda de alteração enviada para ${res.queued} impressora(s).`
          : "Nenhuma impressora ativa configurada.",
      );
    } catch (err) {
      setReprintFeedback(err instanceof Error ? err.message : "Não foi possível reimprimir.");
    } finally {
      setReprinting(false);
    }
  };

  if (!open || !order || !openedSnapshot) return null;

  const changed = isDraftChanged(originalDraft, draft);
  const prevTotal = matchedPreview?.previousTotalCents ?? openedSnapshot.totalCents;
  const newTotal =
    matchedPreview?.newTotalCents ??
    estimateDraftSubtotalCents(draft) + openedSnapshot.deliveryFeeCents - openedSnapshot.discountCents;
  const diff = matchedPreview?.differenceCents ?? newTotal - prevTotal;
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
  const filtered = products.filter((p) => p.name.toLowerCase().includes(productQuery.trim().toLowerCase()));
  const kindLabel = (kind?: string) => (kind === "combo" ? "Combo" : kind === "pizza" ? "Pizza" : null);
  return (
    <>
      <div
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 70,
          background: "rgba(0,0,0,0.58)",
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "center",
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget && !submitting && !reloadingOrder) onClose();
        }}
      >
        <section
          role="dialog"
          aria-modal="true"
          aria-label={`Editar pedido #${order.order_number}`}
          style={{
            width: "100%",
            maxWidth: 560,
            maxHeight: "92dvh",
            overflowY: "auto",
            background: "var(--surface)",
            color: "var(--ink)",
            borderRadius: "20px 20px 0 0",
            padding: 16,
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Pencil size={17} />
              <div>
                <strong>Editar pedido #{order.order_number}</strong>
                <div className="muted" style={{ fontSize: 11.5 }}>
                  Versão #{openedSnapshot.version}
                </div>
              </div>
            </div>
            <button type="button" disabled={submitting || reloadingOrder} onClick={onClose} aria-label="Fechar" className="ds-icon-btn">
              <X size={18} />
            </button>
          </div>

          {pendingAttempt && !savedResult && (
            <Message>
              <div
                data-testid="order-edit-uncertain-banner"
                style={{ display: "flex", flexDirection: "column", gap: 8, width: "100%" }}
              >
                <span>
                  <AlertTriangle size={14} /> <strong>Resultado incerto:</strong> não foi possível confirmar se a alteração foi aplicada.{" "}
                  {pendingAttempt.lastError || "Falha de conexão durante o envio."} Esta tentativa está salva mesmo se você fechar ou recarregar.
                </span>
                <button
                  type="button"
                  className="compact-btn primary"
                  disabled={submitting}
                  onClick={() => void handleReconcilePendingAttempt()}
                >
                  {submitting ? "Verificando..." : "Confirmar status da alteração"}
                </button>
              </div>
            </Message>
          )}

          {externalConflict && !pendingAttempt && !savedResult && (
            <Message error>
              <div style={{ display: "flex", flexDirection: "column", gap: 8, width: "100%" }}>
                <span>
                  <AlertTriangle size={14} /> {ORDER_EDIT_ERROR_MESSAGES.stale_order_version}
                </span>
                <button
                  type="button"
                  className="compact-btn primary"
                  disabled={controlsLocked}
                  onClick={() => void handleReloadCurrentOrder()}
                >
                  <RefreshCw size={13} /> {reloadingOrder ? "Recarregando..." : "Recarregar pedido atual"}
                </button>
              </div>
            </Message>
          )}

          {savedResult ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <Message>
                <CheckCircle2 size={16} /> Pedido alterado (Revisão #{savedResult.revisionNumber}){savedResult.replayed ? " · já aplicada" : ""} · Anterior:{" "}
                {money(savedResult.previousTotalCents)} · Novo: {money(savedResult.newTotalCents)}
              </Message>
              {reprintFeedback && <Message>{reprintFeedback}</Message>}
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {canPrint && (
                  <Button type="button" variant="outline" disabled={reprinting} onClick={() => void handleReprint()}>
                    <Printer size={16} /> {reprinting ? "Enviando..." : "Reimprimir (Pedido alterado)"}
                  </Button>
                )}
                <Button type="button" onClick={onClose}>Concluir</Button>
              </div>
            </div>
          ) : pickerMode ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <strong>{pickerMode.type === "replace" ? "Escolher produto, combo ou pizza" : "Adicionar produto, combo ou pizza"}</strong>
                <button
                  type="button"
                  className="text-button"
                  disabled={controlsLocked}
                  onClick={() => {
                    setPickerMode(null);
                    setSelectedProduct(null);
                  }}
                >
                  Voltar
                </button>
              </div>

              {!selectedProduct ? (
                <>
                  <input
                    type="search"
                    className="ds-input"
                    value={productQuery}
                    onChange={(e) => setProductQuery(e.target.value)}
                    placeholder="Buscar produto, combo ou pizza..."
                  />
                  {productsLoading || pickerLoading ? (
                    <p className="muted">Carregando cardápio...</p>
                  ) : (
                    <div style={{ maxHeight: 260, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
                      {filtered.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          disabled={controlsLocked}
                          className="section-card"
                          style={{ padding: "10px 12px", textAlign: "left", display: "flex", justifyContent: "space-between", alignItems: "center" }}
                          onClick={() => void openConfiguratorForProduct(p, pickerMode)}
                        >
                          <span>
                            {p.name}
                            {kindLabel(p.product_kind) ? ` (${kindLabel(p.product_kind)})` : ""}
                          </span>
                          <span style={{ color: "var(--accent)", fontSize: 12 }}>Selecionar</span>
                        </button>
                      ))}
                    </div>
                  )}
                </>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  <strong>{selectedProduct.name}</strong>
                  {pickerLoading ? (
                    <p className="muted">Carregando opções...</p>
                  ) : (
                    <>
                      <select aria-label="Tamanho / variação" className="ds-input" value={selectedVariantId} onChange={(e) => setSelectedVariantId(e.target.value)}>
                        {variants.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.name} — {money(v.price_cents)}
                          </option>
                        ))}
                      </select>
                      {modifierGroups.map((g) => {
                        const groupTotal = (g.options ?? []).reduce((s, o) => s + (selectedMods[o.id] ?? 0), 0);
                        const maxTotal = g.max_quantity ?? 10;
                        const maxPerOpt = g.max_per_option ?? maxTotal;
                        const minTotal = g.min_quantity ?? (g.required ? 1 : 0);
                        const freeQty = g.free_quantity ?? 0;
                        return (
                          <div key={g.id} className="section-card" style={{ padding: 10 }}>
                            <strong style={{ fontSize: 12.5 }}>
                              {g.name}
                              {minTotal > 0 ? ` (mín. ${minTotal})` : ""}
                              {maxTotal > 0 ? ` · até ${maxTotal}` : ""}
                              {freeQty > 0 ? ` · ${freeQty} grátis` : ""}
                            </strong>
                            {(g.options ?? []).map((opt) => {
                              const q = selectedMods[opt.id] ?? 0;
                              const canInc = groupTotal < maxTotal && q < maxPerOpt;
                              return (
                                <div key={opt.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 6, fontSize: 12.5 }}>
                                  <span>{opt.name}{opt.price_cents > 0 ? ` (+${money(opt.price_cents)})` : ""}</span>
                                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                    <button type="button" className="compact-btn" aria-label={`Remover ${opt.name}`} onClick={() => setSelectedMods((p) => ({ ...p, [opt.id]: Math.max(0, (p[opt.id] ?? 0) - 1) }))}>-</button>
                                    <span>{q}</span>
                                    <button
                                      type="button"
                                      className="compact-btn"
                                      aria-label={`Adicionar ${opt.name}`}
                                      disabled={!canInc}
                                      onClick={() =>
                                        setSelectedMods((p) => {
                                          const curTotal = (g.options ?? []).reduce((s, o) => s + (p[o.id] ?? 0), 0);
                                          const curQty = p[opt.id] ?? 0;
                                          if (curTotal >= maxTotal || curQty >= maxPerOpt) return p;
                                          return { ...p, [opt.id]: curQty + 1 };
                                        })
                                      }
                                    >+</button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        );
                      })}
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <span style={{ fontSize: 13 }}>Qtd:</span>
                        <button type="button" className="compact-btn" onClick={() => setPickerQty((q) => Math.max(1, q - 1))}><Minus size={14} /></button>
                        <strong>{pickerQty}</strong>
                        <button type="button" className="compact-btn" onClick={() => setPickerQty((q) => Math.min(50, q + 1))}><Plus size={14} /></button>
                      </div>
                      <input
                        className="ds-input"
                        value={pickerNotes}
                        onChange={(e) => setPickerNotes(e.target.value)}
                        placeholder="Observação do item (opcional)"
                        maxLength={500}
                      />
                      <div style={{ display: "flex", gap: 8 }}>
                        <Button type="button" variant="outline" onClick={() => setSelectedProduct(null)}>Trocar</Button>
                        <Button type="button" disabled={!selectedVariantId} onClick={() => void handleConfirmSimplePicker()}>
                          {pickerMode.type === "replace" ? "Confirmar alteração" : "Adicionar"}
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          ) : (
            <>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>Itens ({draft.length})</span>
                <button
                  type="button"
                  className="compact-btn primary"
                  disabled={controlsLocked || externalConflict}
                  onClick={() => {
                    setPickerMode({ type: "add" });
                    setSelectedProduct(null);
                  }}
                >
                  <Plus size={14} /> Adicionar produto
                </button>
              </div>

              {draft.map((line) => (
                <div key={line.key} className="section-card" style={{ padding: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                    <div>
                      <strong style={{ fontSize: 13.5 }}>{line.productName}</strong>
                      {line.variantName && <span className="muted" style={{ fontSize: 12 }}> · {line.variantName}</span>}
                      {(line.summaryLines?.length ?? 0) > 0 ? (
                        <div className="muted" style={{ fontSize: 11.5, display: "flex", flexDirection: "column", gap: 2 }}>
                          {line.summaryLines!.map((sl, si) => (
                            <span key={si} style={{ paddingLeft: sl.startsWith("  ") ? 10 : 0 }}>{sl.trim()}</span>
                          ))}
                        </div>
                      ) : line.modifiers.length > 0 ? (
                        <div className="muted" style={{ fontSize: 11.5 }}>{line.modifiers.join(", ")}</div>
                      ) : null}
                      {!line.isNew && line.reconfigurable === false && line.reconfigureBlockedReason && (
                        <div style={{ fontSize: 11.5, color: "#b45309" }}>{line.reconfigureBlockedReason}</div>
                      )}
                      <div className="muted" style={{ fontSize: 12 }}>
                        {money(line.unitTotalCents)} un. · <strong style={{ color: "var(--ink)" }}>{money(line.unitTotalCents * line.quantity)}</strong>
                      </div>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                      <button
                        type="button"
                        className="compact-btn"
                        aria-label={`Diminuir quantidade de ${line.productName}`}
                        disabled={controlsLocked || externalConflict || line.quantity <= 1}
                        onClick={() => setDraft((p) => setDraftQuantity(p, line.key, line.quantity - 1))}
                      >
                        <Minus size={13} />
                      </button>
                      <strong style={{ minWidth: 20, textAlign: "center" }}>{line.quantity}</strong>
                      <button
                        type="button"
                        className="compact-btn"
                        aria-label={`Aumentar quantidade de ${line.productName}`}
                        disabled={controlsLocked || externalConflict || line.quantity >= 50}
                        onClick={() => setDraft((p) => setDraftQuantity(p, line.key, line.quantity + 1))}
                      >
                        <Plus size={13} />
                      </button>
                    </div>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {line.productId && (
                      <button
                        type="button"
                        className="compact-btn"
                        disabled={controlsLocked || externalConflict || pickerLoading}
                        onClick={() =>
                          void openConfiguratorForProduct(
                            {
                              id: line.productId!,
                              name: line.productName,
                              product_kind: line.itemKind ?? "simple",
                            },
                            { type: "replace", key: line.key },
                            line,
                          )
                        }
                      >
                        <SlidersHorizontal size={13} /> Opções
                      </button>
                    )}
                    <button
                      type="button"
                      className="compact-btn"
                      disabled={controlsLocked || externalConflict}
                      onClick={() => {
                        setPickerMode({ type: "replace", key: line.key });
                        setSelectedProduct(null);
                      }}
                    >
                      <ArrowLeftRight size={13} /> Substituir
                    </button>
                    <button
                      type="button"
                      className="compact-btn"
                      disabled={controlsLocked || externalConflict}
                      onClick={() => setDraft((p) => removeDraftLine(p, line.key))}
                    >
                      <Trash2 size={13} /> Remover
                    </button>
                  </div>
                  <input
                    className="ds-input"
                    style={{ fontSize: 12, padding: "6px 10px" }}
                    disabled={controlsLocked || externalConflict}
                    value={line.notes ?? ""}
                    onChange={(e) => setDraft((p) => setDraftNotes(p, line.key, e.target.value))}
                    placeholder="Observação do item"
                    maxLength={500}
                  />
                </div>
              ))}

              <div className="section-card" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <span className="muted">Total anterior</span>
                  <span>{money(prevTotal)}</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700 }}>
                  <span>Novo total</span>
                  <span>{!matchedPreview && draft.length > 0 ? <Loader2 size={14} className="spin" /> : money(newTotal)}</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, borderTop: "1px solid var(--line)", paddingTop: 6 }}>
                  <span>{!matchedPreview && draft.length > 0 ? "Diferença" : diff > 0 ? "Diferença a cobrar" : diff < 0 ? "Diferença a devolver" : "Diferença"}</span>
                  <span>{!matchedPreview && draft.length > 0 ? "Aguardando cotação" : diff > 0 ? `+${money(diff)}` : diff < 0 ? `-${money(Math.abs(diff))}` : money(0)}</span>
                </div>
              </div>

              {matchedPreview?.blockers
                .filter((b) => b.code !== "stale_order_version")
                .map((b) => (
                  <Message key={b.code} error>
                    <AlertTriangle size={14} /> {b.message}
                  </Message>
                ))}
              {matchedPreview?.warnings.map((w, i) => (
                <Message key={i}>{w}</Message>
              ))}
              {(previewError || submitError) && <Message error>{submitError || previewError}</Message>}

              <input
                className="ds-input"
                disabled={controlsLocked || externalConflict}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Motivo da alteração (obrigatório)"
                maxLength={500}
              />

              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                <Button type="button" variant="outline" disabled={controlsLocked} onClick={onClose}>Cancelar</Button>
                {!confirmStep ? (
                  <Button type="button" disabled={!canSubmit} onClick={() => setConfirmStep(true)}>Revisar alteração</Button>
                ) : (
                  <Button type="button" disabled={!canSubmit} onClick={() => void handleConfirmSave()}>
                    {submitting ? "Salvando..." : "Confirmar alteração"}
                  </Button>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      {activePizza && (
        <PizzaConfiguratorDialog<PizzaSnapshot>
          detail={activePizza.detail}
          initial={activePizza.initial}
          initialQuantity={activePizza.initialQty}
          initialNotes={activePizza.initialNotes}
          isEditing={activePizza.mode.type === "replace"}
          mode="pos"
          quote={(selection) =>
            api<PizzaSnapshot>(`/orders/edit-catalog/pizzas/${activePizza.detail.id}/quote`, {
              method: "POST",
              body: selection,
            })
          }
          onClose={() => setActivePizza(null)}
          onConfirm={(pizza, priced, quantity, notes) => {
            const payload = {
              orderItemId: null,
              productId: activePizza.detail.id,
              variantId: priced.variantId,
              itemKind: "pizza" as const,
              productName: activePizza.detail.name,
              variantName: pizzaCompositionLines(priced).join(" · "),
              quantity,
              notes: notes.trim() || null,
              unitTotalCents: priced.unitTotalCents,
              modifiers: [],
              summaryLines: pizzaCompositionLines(priced),
              reconfigurable: true,
              item: {
                itemKind: "pizza" as const,
                productId: activePizza.detail.id,
                variantId: priced.variantId,
                quantity,
                ...(notes.trim() ? { notes: notes.trim() } : {}),
                pizza,
              },
            };
            const mode = activePizza.mode;
            if (mode.type === "replace") {
              setDraft((prev) => {
                const cur = prev.find((l) => l.key === mode.key);
                if (cur && !cur.isNew && isSameItemConfig(cur, payload.item, priced.variantId)) {
                  return prev.map((l) => (l.key === mode.key ? { ...l, quantity, notes: payload.notes } : l));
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
          isEditing={activeCombo.mode.type === "replace"}
          quote={(comboPayload) =>
            api<ComboConfiguratorQuote>(`/orders/edit-catalog/combos/${activeCombo.detail.id}/quote`, {
              method: "POST",
              body: comboPayload,
            })
          }
          onClose={() => setActiveCombo(null)}
          onConfirm={(picks, priced, quantity, notes, summary) => {
            const variantId = priced.comboVariantId ?? activeCombo.detail.comboVariantId;
            const payload = {
              orderItemId: null,
              productId: activeCombo.detail.id,
              variantId,
              itemKind: "combo" as const,
              productName: activeCombo.detail.name,
              variantName: priced.comboVariantName ?? "Combo",
              quantity,
              notes: notes.trim() || null,
              unitTotalCents: Number(priced.unitTotalCents),
              modifiers: summary,
              summaryLines: summary,
              reconfigurable: true,
              item: {
                itemKind: "combo" as const,
                productId: activeCombo.detail.id,
                variantId,
                quantity,
                combo: { comboVersion: activeCombo.detail.version, picks },
              },
            };
            const mode = activeCombo.mode;
            if (mode.type === "replace") {
              setDraft((prev) => {
                const cur = prev.find((l) => l.key === mode.key);
                if (cur && !cur.isNew && isSameItemConfig(cur, payload.item, variantId)) {
                  return prev.map((l) => (l.key === mode.key ? { ...l, quantity, notes: payload.notes } : l));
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
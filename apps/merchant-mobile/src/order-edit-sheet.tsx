import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Loader2,
  Minus,
  Pencil,
  Plus,
  Printer,
  Trash2,
  X,
} from "lucide-react";
import {
  addDraftLine,
  draftFromOrderItems,
  draftToEditLines,
  estimateDraftSubtotalCents,
  isDraftChanged,
  removeDraftLine,
  replaceDraftLine,
  setDraftNotes,
  setDraftQuantity,
  type OrderEditDraftLine,
  type OrderEditPreview,
  type OrderEditSourceItem,
} from "@saas/contracts";
import { api } from "./client";
import type { Order } from "./order-types";
import { Button, Message, money } from "./ui/kit";

interface CatalogProduct {
  id: string;
  name: string;
  product_kind?: "simple" | "combo" | "pizza";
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
}
interface ModifierGroup {
  id: string;
  name: string;
  required?: boolean;
  max_quantity?: number;
  options?: ModifierOption[];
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

interface Props {
  open: boolean;
  order: Order | null;
  canPrint?: boolean;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}

export function OrderEditSheet({ open, order, canPrint = false, onClose, onSaved }: Props) {
  const [originalDraft, setOriginalDraft] = useState<OrderEditDraftLine[]>([]);
  const [draft, setDraft] = useState<OrderEditDraftLine[]>([]);
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<OrderEditPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [confirmStep, setConfirmStep] = useState(false);
  const [savedResult, setSavedResult] = useState<{
    revisionNumber: number;
    previousTotalCents: number;
    newTotalCents: number;
    differenceCents: number;
  } | null>(null);
  const [reprinting, setReprinting] = useState(false);
  const [reprintFeedback, setReprintFeedback] = useState("");
  const idempotencyKeyRef = useRef(makeUuid());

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

  useEffect(() => {
    if (!open || !order) return;
    const sourceItems: OrderEditSourceItem[] = (order.order_items ?? []).map((it) => ({
      id: it.id,
      product_name: it.product_name,
      variant_name: it.variant_name ?? null,
      quantity: it.quantity,
      unit_price_cents: it.unit_price_cents ?? null,
      extras_cents: it.extras_cents ?? null,
      total_cents: it.total_cents ?? null,
      notes: it.notes ?? null,
      order_item_modifiers: (it.order_item_modifiers ?? []).map((m) => ({
        option_name: m.modifier_name ?? m.option_name ?? "",
        quantity: m.quantity ?? 1,
      })),
    }));
    const initial = draftFromOrderItems(sourceItems);
    setOriginalDraft(initial);
    setDraft(initial);
    setReason("");
    setPreview(null);
    setPreviewError("");
    setSubmitError("");
    setSavedResult(null);
    setReprintFeedback("");
    setConfirmStep(false);
    setPickerMode(null);
    idempotencyKeyRef.current = makeUuid();
  }, [open, order?.id]);

  useEffect(() => {
    idempotencyKeyRef.current = makeUuid();
    setConfirmStep(false);
  }, [draft, reason]);

  useEffect(() => {
    if (!open || !order || draft.length === 0 || savedResult) return;
    let active = true;
    const timer = setTimeout(async () => {
      setPreviewLoading(true);
      setPreviewError("");
      try {
        const res = await api<OrderEditPreview>(`/orders/${order.id}/edit/preview`, {
          method: "POST",
          body: JSON.stringify({ items: draftToEditLines(draft) }),
        });
        if (active) setPreview(res);
      } catch (err) {
        if (active) setPreviewError(err instanceof Error ? err.message : "Erro ao calcular total.");
      } finally {
        if (active) setPreviewLoading(false);
      }
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, order?.id, draft, savedResult]);

  useEffect(() => {
    if (!pickerMode || products.length > 0) return;
    let active = true;
    setProductsLoading(true);
    api<{ items?: CatalogProduct[] } | CatalogProduct[]>("/catalog/products?status=active&limit=100")
      .then((res) => {
        if (!active) return;
        const list = Array.isArray(res) ? res : res?.items ?? [];
        setProducts(list.filter((p) => p.product_kind !== "combo" && p.product_kind !== "pizza"));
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

  const handleSelectProduct = async (product: CatalogProduct) => {
    setSelectedProduct(product);
    setVariants([]);
    setSelectedVariantId("");
    setModifierGroups([]);
    setSelectedMods({});
    setPickerQty(1);
    setPickerNotes("");
    setPickerLoading(true);
    try {
      const [vRes, mRes] = await Promise.all([
        api<{ items?: CatalogVariant[] } | CatalogVariant[]>(`/catalog/products/${product.id}/variants?limit=100`),
        api<{ items?: ModifierGroup[] } | ModifierGroup[]>(`/catalog/products/${product.id}/modifiers`).catch(() => []),
      ]);
      const vList = (Array.isArray(vRes) ? vRes : vRes?.items ?? []).filter(
        (v) => v.active !== false && v.availability?.available !== false,
      );
      setVariants(vList);
      setSelectedVariantId(vList[0]?.id ?? "");
      setModifierGroups(Array.isArray(mRes) ? mRes : mRes?.items ?? []);
    } finally {
      setPickerLoading(false);
    }
  };
  const handleConfirmPicker = () => {
    if (!pickerMode || !selectedProduct || !selectedVariantId) return;
    const variant = variants.find((v) => v.id === selectedVariantId);
    if (!variant) return;
    const selections = Object.entries(selectedMods)
      .filter(([, q]) => q > 0)
      .map(([optionId, quantity]) => ({ optionId, quantity }));
    const optMap = new Map<string, ModifierOption>();
    for (const g of modifierGroups) {
      for (const o of g.options ?? []) optMap.set(o.id, o);
    }
    const extrasCents = selections.reduce(
      (sum, sel) => sum + (optMap.get(sel.optionId)?.price_cents ?? 0) * sel.quantity,
      0,
    );
    const modLabels = selections
      .map((sel) => {
        const opt = optMap.get(sel.optionId);
        return opt ? `${sel.quantity > 1 ? `${sel.quantity}x ` : ""}${opt.name}` : "";
      })
      .filter(Boolean);

    const payload = {
      orderItemId: null,
      productName: selectedProduct.name,
      variantName: variant.name,
      quantity: pickerQty,
      notes: pickerNotes.trim() || null,
      unitTotalCents: variant.price_cents + extrasCents,
      modifiers: modLabels,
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

  const handleConfirmSave = async () => {
    if (!order || !preview) return;
    const trimmed = reason.trim();
    if (trimmed.length < 3) {
      setSubmitError("Informe o motivo da alteração (mínimo 3 caracteres).");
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
      }>(`/orders/${order.id}/edit`, {
        method: "POST",
        body: JSON.stringify({
          idempotencyKey: idempotencyKeyRef.current,
          expectedVersion: preview.version,
          expectedStatus: preview.operationalStatus,
          expectedTotalCents: preview.newTotalCents,
          reason: trimmed,
          items: draftToEditLines(draft),
        }),
      });
      setSavedResult(res);
      await onSaved();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Não foi possível salvar a alteração.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleReprint = async () => {
    if (!order || !savedResult) return;
    setReprinting(true);
    setReprintFeedback("");
    try {
      const res = await api<{ queued: number }>(`/orders/${order.id}/reprint-edit`, {
        method: "POST",
        body: JSON.stringify({ revisionNumber: savedResult.revisionNumber }),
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

  if (!open || !order) return null;

  const changed = isDraftChanged(originalDraft, draft);
  const prevTotal = preview?.previousTotalCents ?? order.total_cents;
  const newTotal =
    preview?.newTotalCents ??
    estimateDraftSubtotalCents(draft) + Number(order.delivery_fee_cents ?? 0) - Number(order.discount_cents ?? 0);
  const diff = preview?.differenceCents ?? newTotal - prevTotal;
  const hasBlockers = (preview?.blockers.length ?? 0) > 0;
  const canSubmit =
    changed && draft.length > 0 && !previewLoading && !previewError && Boolean(preview) && !hasBlockers && reason.trim().length >= 3 && !submitting;
  const filtered = products.filter((p) => p.name.toLowerCase().includes(productQuery.trim().toLowerCase()));

  return (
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
        if (e.target === e.currentTarget && !submitting) onClose();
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
            <strong>Editar pedido #{order.order_number}</strong>
          </div>
          <button type="button" disabled={submitting} onClick={onClose} aria-label="Fechar" className="ds-icon-btn">
            <X size={18} />
          </button>
        </div>

        {savedResult ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <Message>
              <CheckCircle2 size={16} /> Pedido alterado (Revisão #{savedResult.revisionNumber}) · Anterior:{" "}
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
              <strong>{pickerMode.type === "replace" ? "Substituir produto" : "Adicionar produto"}</strong>
              <button type="button" className="text-button" onClick={() => { setPickerMode(null); setSelectedProduct(null); }}>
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
                  placeholder="Buscar produto..."
                />
                {productsLoading ? (
                  <p className="muted">Carregando cardápio...</p>
                ) : (
                  <div style={{ maxHeight: 260, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
                    {filtered.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className="section-card"
                        style={{ padding: "10px 12px", textAlign: "left", display: "flex", justifyContent: "space-between" }}
                        onClick={() => void handleSelectProduct(p)}
                      >
                        <span>{p.name}</span>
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
                    <select className="ds-input" value={selectedVariantId} onChange={(e) => setSelectedVariantId(e.target.value)}>
                      {variants.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name} — {money(v.price_cents)}
                        </option>
                      ))}
                    </select>
                    {modifierGroups.map((g) => (
                      <div key={g.id} className="section-card" style={{ padding: 10 }}>
                        <strong style={{ fontSize: 12.5 }}>{g.name}</strong>
                        {(g.options ?? []).map((opt) => {
                          const q = selectedMods[opt.id] ?? 0;
                          return (
                            <div key={opt.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 6, fontSize: 12.5 }}>
                              <span>{opt.name}{opt.price_cents > 0 ? ` (+${money(opt.price_cents)})` : ""}</span>
                              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                <button type="button" className="compact-btn" onClick={() => setSelectedMods((p) => ({ ...p, [opt.id]: Math.max(0, (p[opt.id] ?? 0) - 1) }))}>-</button>
                                <span>{q}</span>
                                <button type="button" className="compact-btn" onClick={() => setSelectedMods((p) => ({ ...p, [opt.id]: Math.min(g.max_quantity ?? 10, (p[opt.id] ?? 0) + 1) }))}>+</button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ))}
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
                      <Button type="button" disabled={!selectedVariantId} onClick={handleConfirmPicker}>
                        {pickerMode.type === "replace" ? "Substituir" : "Adicionar"}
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
                onClick={() => { setPickerMode({ type: "add" }); setSelectedProduct(null); }}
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
                    <div className="muted" style={{ fontSize: 12 }}>
                      {money(line.unitTotalCents)} un. · <strong style={{ color: "var(--ink)" }}>{money(line.unitTotalCents * line.quantity)}</strong>
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    <button type="button" className="compact-btn" disabled={line.quantity <= 1} onClick={() => setDraft((p) => setDraftQuantity(p, line.key, line.quantity - 1))}><Minus size={13} /></button>
                    <strong style={{ minWidth: 20, textAlign: "center" }}>{line.quantity}</strong>
                    <button type="button" className="compact-btn" disabled={line.quantity >= 50} onClick={() => setDraft((p) => setDraftQuantity(p, line.key, line.quantity + 1))}><Plus size={13} /></button>
                  </div>
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    type="button"
                    className="compact-btn"
                    onClick={() => { setPickerMode({ type: "replace", key: line.key }); setSelectedProduct(null); }}
                  >
                    <ArrowLeftRight size={13} /> Substituir
                  </button>
                  <button
                    type="button"
                    className="compact-btn"
                    onClick={() => setDraft((p) => removeDraftLine(p, line.key))}
                  >
                    <Trash2 size={13} /> Remover
                  </button>
                </div>
                <input
                  className="ds-input"
                  style={{ fontSize: 12, padding: "6px 10px" }}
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
                <span>{previewLoading ? <Loader2 size={14} className="spin" /> : money(newTotal)}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, borderTop: "1px solid var(--line)", paddingTop: 6 }}>
                <span>{diff > 0 ? "Diferença a cobrar" : diff < 0 ? "Diferença a devolver" : "Diferença"}</span>
                <span>{diff > 0 ? `+${money(diff)}` : diff < 0 ? `-${money(Math.abs(diff))}` : money(0)}</span>
              </div>
            </div>

            {preview?.blockers.map((b) => (
              <Message key={b.code} error>
                <AlertTriangle size={14} /> {b.message}
              </Message>
            ))}
            {preview?.warnings.map((w, i) => (
              <Message key={i}>{w}</Message>
            ))}
            {(previewError || submitError) && <Message error>{submitError || previewError}</Message>}

            <input
              className="ds-input"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Motivo da alteração (obrigatório)"
              maxLength={500}
            />

            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>Cancelar</Button>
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
  );
}
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, X } from "lucide-react";
import type { UnmappedOrderItemRecord } from "@saas/contracts";
import { api } from "./client";
import { Button, Message, money } from "./ui/kit";

interface CatalogProductOpt {
  id: string;
  name: string;
}
interface CatalogVariantOpt {
  id: string;
  name: string;
  price_cents?: number;
  active?: boolean;
}

interface Props {
  open: boolean;
  orderId: string;
  onClose: () => void;
  onResolved: () => Promise<void> | void;
}

export function ResolveUnmappedSheet({ open, orderId, onClose, onResolved }: Props) {
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [items, setItems] = useState<UnmappedOrderItemRecord[]>([]);
  const [selectedItemId, setSelectedItemId] = useState("");
  const [products, setProducts] = useState<CatalogProductOpt[]>([]);
  const [selectedProductId, setSelectedProductId] = useState("");
  const [variants, setVariants] = useState<CatalogVariantOpt[]>([]);
  const [selectedVariantId, setSelectedVariantId] = useState("");
  const [variantsLoading, setVariantsLoading] = useState(false);
  const [saveMapping, setSaveMapping] = useState(true);

  const onCloseRef = useRef(onClose);
  const onResolvedRef = useRef(onResolved);
  const selectedProductRef = useRef("");
  const loadSeqRef = useRef(0);
  const variantsSeqRef = useRef(0);
  useEffect(() => {
    onCloseRef.current = onClose;
    onResolvedRef.current = onResolved;
  });
  useEffect(() => {
    selectedProductRef.current = selectedProductId;
  }, [selectedProductId]);

  const loadVariants = useCallback(async (productId: string) => {
    const seq = ++variantsSeqRef.current;
    if (!productId) {
      setVariants([]);
      setSelectedVariantId("");
      return;
    }
    setVariantsLoading(true);
    try {
      const res = await api<{ items?: CatalogVariantOpt[] } | CatalogVariantOpt[]>(
        `/catalog/products/${productId}/variants?limit=100`,
      );
      if (seq !== variantsSeqRef.current) return;
      const list = (Array.isArray(res) ? res : res?.items ?? []).filter((v) => v.active !== false);
      setVariants(list);
      setSelectedVariantId(list[0]?.id ?? "");
    } catch {
      if (seq !== variantsSeqRef.current) return;
      setVariants([]);
      setSelectedVariantId("");
    } finally {
      if (seq === variantsSeqRef.current) setVariantsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open || !orderId) return;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError("");
    setFeedback("");
    Promise.all([
      api<UnmappedOrderItemRecord[]>(`/integrations/unmapped-items?orderId=${encodeURIComponent(orderId)}`),
      api<{ items?: CatalogProductOpt[] } | CatalogProductOpt[]>("/catalog/products?status=active&limit=100"),
    ])
      .then(async ([itemsRes, productsRes]) => {
        if (seq !== loadSeqRef.current) return;
        const pending = Array.isArray(itemsRes) ? itemsRes : [];
        const activeProducts = Array.isArray(productsRes) ? productsRes : productsRes?.items ?? [];
        setItems(pending);
        setSelectedItemId((cur) => (pending.some((i) => i.orderItemId === cur) ? cur : pending[0]?.orderItemId ?? ""));
        setProducts(activeProducts);
        const keep = selectedProductRef.current;
        const nextProd = activeProducts.some((p) => p.id === keep) ? keep : activeProducts[0]?.id ?? "";
        setSelectedProductId(nextProd);
        setLoading(false);
        if (nextProd) await loadVariants(nextProd);
      })
      .catch((err) => {
        if (seq !== loadSeqRef.current) return;
        setLoading(false);
        setError(err instanceof Error ? err.message : "Não foi possível carregar itens sem vínculo.");
      });
  }, [open, orderId, loadVariants]);

  if (!open) return null;

  const activeItem = items.find((i) => i.orderItemId === selectedItemId) ?? items[0] ?? null;

  const handleSubmit = async () => {
    if (!activeItem || !selectedProductId || !selectedVariantId) return;
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      await api("/integrations/unmapped-items/resolve", {
        method: "POST",
        body: JSON.stringify({
          orderItemId: activeItem.orderItemId,
          productId: selectedProductId,
          variantId: selectedVariantId,
          saveMapping: Boolean(activeItem.externalItemId && saveMapping),
          updateVariantSku: false,
        }),
      });
      const remaining = items.filter((i) => i.orderItemId !== activeItem.orderItemId);
      setItems(remaining);
      setSelectedItemId(remaining[0]?.orderItemId ?? "");
      setFeedback("Item associado com sucesso.");
      await onResolvedRef.current();
      if (remaining.length === 0) onCloseRef.current();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível associar o item.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 70,
        background: "rgba(0,0,0,0.55)",
        display: "flex",
        alignItems: "flex-end",
        justifyContent: "center",
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Associar item ao cardápio"
        style={{
          width: "100%",
          maxWidth: 520,
          maxHeight: "88dvh",
          overflowY: "auto",
          background: "var(--surface)",
          color: "var(--ink)",
          borderRadius: "20px 20px 0 0",
          padding: 18,
          display: "flex",
          flexDirection: "column",
          gap: 14,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <AlertTriangle size={18} />
            <strong>Associar item ao cardápio</strong>
          </div>
          <button type="button" disabled={busy} onClick={onClose} aria-label="Fechar" className="ds-icon-btn">
            <X size={18} />
          </button>
        </div>

        {error && <Message error>{error}</Message>}
        {feedback && (
          <Message>
            <CheckCircle2 size={15} /> {feedback}
          </Message>
        )}

        {loading ? (
          <div style={{ display: "flex", justifyContent: "center", gap: 8, padding: 24 }}>
            <Loader2 size={18} className="spin" /> Carregando itens...
          </div>
        ) : !activeItem ? (
          <p className="muted">Todos os itens deste pedido já estão associados.</p>
        ) : (
          <>
            {items.length > 1 && (
              <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
                <span>Item pendente ({items.length})</span>
                <select
                  value={activeItem.orderItemId}
                  onChange={(e) => setSelectedItemId(e.target.value)}
                  className="ds-input"
                >
                  {items.map((it) => (
                    <option key={it.orderItemId} value={it.orderItemId}>
                      {it.quantity}× {it.productName}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="section-card" style={{ padding: 12 }}>
              <strong>
                {activeItem.quantity}× {activeItem.productName}
                {activeItem.variantName ? ` · ${activeItem.variantName}` : ""}
              </strong>
              <p className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                Código externo: {activeItem.externalItemId || "Não informado"} · {money(activeItem.totalCents)}
              </p>
            </div>

            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
              <span>Produto do cardápio</span>
              <select
                value={selectedProductId}
                disabled={busy}
                onChange={(e) => {
                  const id = e.target.value;
                  setSelectedProductId(id);
                  void loadVariants(id);
                }}
                className="ds-input"
              >
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>

            <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 13 }}>
              <span>Tamanho / variação</span>
              <select
                value={selectedVariantId}
                disabled={busy || variantsLoading || variants.length === 0}
                onChange={(e) => setSelectedVariantId(e.target.value)}
                className="ds-input"
              >
                {variants.length === 0 ? (
                  <option value="">{variantsLoading ? "Carregando..." : "Sem variações ativas"}</option>
                ) : (
                  variants.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                      {typeof v.price_cents === "number" ? ` (${money(v.price_cents)})` : ""}
                    </option>
                  ))
                )}
              </select>
            </label>

            {activeItem.externalItemId && (
              <label style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 12.5 }}>
                <input
                  type="checkbox"
                  checked={saveMapping}
                  onChange={(e) => setSaveMapping(e.target.checked)}
                />
                <span>Memorizar associação para próximos pedidos com código {activeItem.externalItemId}</span>
              </label>
            )}

            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
                Cancelar
              </Button>
              <Button
                type="button"
                disabled={busy || !selectedProductId || !selectedVariantId || variantsLoading}
                onClick={() => void handleSubmit()}
              >
                {busy ? "Vinculando..." : "Vincular item"}
              </Button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
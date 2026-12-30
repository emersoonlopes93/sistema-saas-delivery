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
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { Badge, Button, Input, Label } from '@saas/ui';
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
} from '@saas/contracts';
import { apiClient } from '@/lib/api-client';
import { formatMoney, type OrderRecord } from './order-kanban';

interface CatalogProduct {
  id: string;
  name: string;
  product_kind?: 'simple' | 'combo' | 'pizza';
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
  min_quantity?: number;
  max_quantity?: number;
  options?: ModifierOption[];
}

interface OrderEditModalProps {
  order: OrderRecord | null;
  tenantId: string;
  storeId: string;
  canPrint?: boolean;
  onClose: () => void;
  onSaved: (orderId: string) => Promise<void> | void;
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

export function OrderEditModal({
  order,
  tenantId,
  storeId,
  canPrint = false,
  onClose,
  onSaved,
}: OrderEditModalProps) {
  const [originalDraft, setOriginalDraft] = React.useState<OrderEditDraftLine[]>([]);
  const [draft, setDraft] = React.useState<OrderEditDraftLine[]>([]);
  const [reason, setReason] = React.useState('');
  const [preview, setPreview] = React.useState<OrderEditPreview | null>(null);
  const [previewLoading, setPreviewLoading] = React.useState(false);
  const [previewError, setPreviewError] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);
  const [submitError, setSubmitError] = React.useState('');
  const [savedResult, setSavedResult] = React.useState<{
    revisionNumber: number;
    previousTotalCents: number;
    newTotalCents: number;
    differenceCents: number;
  } | null>(null);
  const [reprinting, setReprinting] = React.useState(false);
  const [reprintFeedback, setReprintFeedback] = React.useState('');
  const [confirmStep, setConfirmStep] = React.useState(false);
  const idempotencyKeyRef = React.useRef<string>(makeUuid());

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

  React.useEffect(() => {
    if (!order) return;
    const sourceItems: OrderEditSourceItem[] = (order.order_items ?? [])
      .filter((it): it is typeof it & { id: string } => Boolean(it.id))
      .map((it) => ({
        id: it.id,
        product_name: it.product_name,
        variant_name: it.variant_name ?? null,
        quantity: it.quantity,
        unit_price_cents: it.unit_price_cents ?? null,
        extras_cents: it.extras_cents ?? null,
        total_cents: it.total_cents ?? null,
        notes: it.notes ?? null,
        order_item_modifiers: (it.order_item_modifiers ?? []).map((m) => ({
          option_name: m.modifier_name ?? m.name ?? '',
          quantity: m.quantity ?? 1,
        })),
      }));
    const initial = draftFromOrderItems(sourceItems);
    setOriginalDraft(initial);
    setDraft(initial);
    setReason('');
    setPreview(null);
    setPreviewError('');
    setSubmitError('');
    setSavedResult(null);
    setReprintFeedback('');
    setConfirmStep(false);
    setPickerMode(null);
    idempotencyKeyRef.current = makeUuid();
  }, [order?.id]);

  React.useEffect(() => {
    idempotencyKeyRef.current = makeUuid();
    setConfirmStep(false);
  }, [draft, reason]);

  React.useEffect(() => {
    if (!order || !tenantId || !storeId || draft.length === 0 || savedResult) return;
    let active = true;
    const timer = setTimeout(async () => {
      setPreviewLoading(true);
      setPreviewError('');
      try {
        const res = await apiClient<OrderEditPreview>(`/orders/${order.id}/edit/preview`, {
          method: 'POST',
          tenantId,
          storeId,
          body: JSON.stringify({ items: draftToEditLines(draft) }),
        });
        if (active) setPreview(res);
      } catch (err) {
        if (active) {
          setPreviewError(err instanceof Error ? err.message : 'Não foi possível calcular o novo total.');
        }
      } finally {
        if (active) setPreviewLoading(false);
      }
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [order?.id, tenantId, storeId, draft, savedResult]);

  React.useEffect(() => {
    if (!pickerMode || !tenantId || !storeId || products.length > 0) return;
    let active = true;
    setProductsLoading(true);
    apiClient<{ items?: CatalogProduct[] } | CatalogProduct[]>(
      '/catalog/products?status=active&limit=100',
      { tenantId, storeId },
    )
      .then((res) => {
        if (!active) return;
        const list = Array.isArray(res) ? res : res?.items ?? [];
        setProducts(list.filter((p) => p.product_kind !== 'combo' && p.product_kind !== 'pizza'));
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

  const handleSelectProduct = async (product: CatalogProduct) => {
    setSelectedProduct(product);
    setVariants([]);
    setSelectedVariantId('');
    setModifierGroups([]);
    setSelectedMods({});
    setPickerQty(1);
    setPickerNotes('');
    setPickerLoadingDetails(true);
    try {
      const [varRes, modRes] = await Promise.all([
        apiClient<{ items?: CatalogVariant[] } | CatalogVariant[]>(
          `/catalog/products/${product.id}/variants?limit=100`,
          { tenantId, storeId },
        ),
        apiClient<{ items?: ModifierGroup[] } | ModifierGroup[]>(
          `/catalog/products/${product.id}/modifiers`,
          { tenantId, storeId },
        ).catch(() => []),
      ]);
      const vList = (Array.isArray(varRes) ? varRes : varRes?.items ?? []).filter(
        (v) => v.active !== false && v.availability?.available !== false,
      );
      const mList = Array.isArray(modRes) ? modRes : modRes?.items ?? [];
      setVariants(vList);
      setSelectedVariantId(vList[0]?.id ?? '');
      setModifierGroups(mList);
    } finally {
      setPickerLoadingDetails(false);
    }
  };
  const handleConfirmPicker = () => {
    if (!pickerMode || !selectedProduct || !selectedVariantId) return;
    const variant = variants.find((v) => v.id === selectedVariantId);
    if (!variant) return;
    const selections = Object.entries(selectedMods)
      .filter(([, qty]) => qty > 0)
      .map(([optionId, quantity]) => ({ optionId, quantity }));
    const optionMap = new Map<string, ModifierOption>();
    for (const g of modifierGroups) {
      for (const o of g.options ?? []) optionMap.set(o.id, o);
    }
    const extrasCents = selections.reduce(
      (sum, sel) => sum + (optionMap.get(sel.optionId)?.price_cents ?? 0) * sel.quantity,
      0,
    );
    const modLabels = selections
      .map((sel) => {
        const opt = optionMap.get(sel.optionId);
        return opt ? `${sel.quantity > 1 ? `${sel.quantity}x ` : ''}${opt.name}` : '';
      })
      .filter(Boolean);

    const nextPayload = {
      orderItemId: null,
      productName: selectedProduct.name,
      variantName: variant.name,
      quantity: pickerQty,
      notes: pickerNotes.trim() || null,
      unitTotalCents: variant.price_cents + extrasCents,
      modifiers: modLabels,
      item: {
        itemKind: 'simple' as const,
        productId: selectedProduct.id,
        variantId: variant.id,
        quantity: pickerQty,
        selections,
      },
    };

    if (pickerMode.type === 'replace') {
      setDraft((prev) => replaceDraftLine(prev, pickerMode.key, nextPayload));
    } else {
      setDraft((prev) => addDraftLine(prev, nextPayload, `new-${Date.now()}-${prev.length}`));
    }
    setPickerMode(null);
    setSelectedProduct(null);
    setProductQuery('');
  };

  const handleConfirmSave = async () => {
    if (!order || !preview) return;
    const trimmedReason = reason.trim();
    if (trimmedReason.length < 3) {
      setSubmitError('Informe o motivo da alteração (mínimo 3 caracteres).');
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
      }>(`/orders/${order.id}/edit`, {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          idempotencyKey: idempotencyKeyRef.current,
          expectedVersion: preview.version,
          expectedStatus: preview.operationalStatus,
          expectedTotalCents: preview.newTotalCents,
          reason: trimmedReason,
          items: draftToEditLines(draft),
        }),
      });
      setSavedResult(res);
      await onSaved(order.id);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Não foi possível salvar a alteração.');
    } finally {
      setSubmitting(false);
    }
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

  if (!order) return null;

  const changed = isDraftChanged(originalDraft, draft);
  const prevTotalCents = preview?.previousTotalCents ?? order.total_cents;
  const newTotalCents =
    preview?.newTotalCents ??
    estimateDraftSubtotalCents(draft) + Number(order.delivery_fee_cents ?? 0) - Number(order.discount_cents ?? 0);
  const diffCents = preview?.differenceCents ?? newTotalCents - prevTotalCents;
  const hasBlockers = (preview?.blockers.length ?? 0) > 0;
  const canSubmit =
    changed &&
    draft.length > 0 &&
    !previewLoading &&
    !previewError &&
    Boolean(preview) &&
    !hasBlockers &&
    reason.trim().length >= 3 &&
    !submitting;

  const filteredProducts = products.filter((p) =>
    p.name.toLowerCase().includes(productQuery.trim().toLowerCase()),
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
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
              <p className="truncate text-xs text-muted-foreground">{order.customer_name}</p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Fechar editor"
            className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-5 w-5" />
          </button>
        </header>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {savedResult ? (
            <div className="space-y-4 py-4">
              <div className="flex items-start gap-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                <div className="space-y-1 text-sm">
                  <p className="font-semibold text-emerald-900 dark:text-emerald-200">
                    Pedido alterado com sucesso (Revisão #{savedResult.revisionNumber})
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
                  {pickerMode.type === 'replace' ? 'Substituir item por produto do cardápio' : 'Adicionar produto do cardápio'}
                </h3>
                <Button type="button" size="sm" variant="ghost" onClick={() => { setPickerMode(null); setSelectedProduct(null); }}>
                  Voltar aos itens
                </Button>
              </div>

              {!selectedProduct ? (
                <div className="space-y-3">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                    <Input value={productQuery} onChange={(e) => setProductQuery(e.target.value)} placeholder="Buscar produto pelo nome..." className="pl-9" autoFocus />
                  </div>
                  {productsLoading ? (
                    <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin" /> Carregando cardápio...
                    </div>
                  ) : filteredProducts.length === 0 ? (
                    <p className="py-6 text-center text-xs text-muted-foreground">Nenhum produto encontrado.</p>
                  ) : (
                    <div className="max-h-72 divide-y divide-border overflow-y-auto rounded-xl border border-border">
                      {filteredProducts.map((prod) => (
                        <button
                          key={prod.id}
                          type="button"
                          onClick={() => void handleSelectProduct(prod)}
                          className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-sm hover:bg-muted/50"
                        >
                          <span className="font-medium">{prod.name}</span>
                          <span className="text-xs text-primary">Selecionar</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-4 rounded-xl border border-border bg-muted/20 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-semibold">{selectedProduct.name}</p>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setSelectedProduct(null)}>Trocar produto</Button>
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

                      {modifierGroups.map((group) => (
                        <div key={group.id} className="space-y-1.5">
                          <Label>{group.name}{group.required ? ' (Obrigatório)' : ''}</Label>
                          <div className="space-y-1.5 rounded-lg border border-border bg-background p-2.5">
                            {(group.options ?? []).map((opt) => {
                              const qty = selectedMods[opt.id] ?? 0;
                              return (
                                <div key={opt.id} className="flex items-center justify-between gap-2 text-xs">
                                  <span>{opt.name}{opt.price_cents > 0 ? ` (+${formatMoney(opt.price_cents)})` : ''}</span>
                                  <div className="flex items-center gap-1.5">
                                    <button type="button" onClick={() => setSelectedMods((prev) => ({ ...prev, [opt.id]: Math.max(0, (prev[opt.id] ?? 0) - 1) }))} className="grid h-6 w-6 place-items-center rounded border border-border hover:bg-muted">
                                      <Minus className="h-3 w-3" />
                                    </button>
                                    <span className="w-5 text-center font-semibold">{qty}</span>
                                    <button type="button" onClick={() => setSelectedMods((prev) => ({ ...prev, [opt.id]: Math.min(group.max_quantity ?? 10, (prev[opt.id] ?? 0) + 1) }))} className="grid h-6 w-6 place-items-center rounded border border-border hover:bg-muted">
                                      <Plus className="h-3 w-3" />
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ))}

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <div className="space-y-1">
                          <Label>Quantidade</Label>
                          <div className="flex items-center gap-2">
                            <Button type="button" size="sm" variant="outline" onClick={() => setPickerQty((q) => Math.max(1, q - 1))}><Minus className="h-3.5 w-3.5" /></Button>
                            <span className="w-8 text-center text-sm font-bold">{pickerQty}</span>
                            <Button type="button" size="sm" variant="outline" onClick={() => setPickerQty((q) => Math.min(50, q + 1))}><Plus className="h-3.5 w-3.5" /></Button>
                          </div>
                        </div>
                        <div className="space-y-1 sm:col-span-2">
                          <Label htmlFor="edit-picker-notes">Observação do item</Label>
                          <Input id="edit-picker-notes" value={pickerNotes} onChange={(e) => setPickerNotes(e.target.value)} placeholder="Ex.: Sem cebola, bem gelada..." maxLength={500} />
                        </div>
                      </div>

                      <div className="flex justify-end gap-2 pt-2">
                        <Button type="button" variant="outline" onClick={() => setSelectedProduct(null)}>Cancelar</Button>
                        <Button type="button" disabled={!selectedVariantId} onClick={handleConfirmPicker}>
                          {pickerMode.type === 'replace' ? 'Confirmar substituição' : 'Adicionar ao pedido'}
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">Itens do pedido ({draft.length})</h3>
                  <Button type="button" size="sm" variant="outline" onClick={() => { setPickerMode({ type: 'add' }); setSelectedProduct(null); }}>
                    <Plus className="mr-1.5 h-3.5 w-3.5" />
                    Adicionar produto
                  </Button>
                </div>

                {draft.length === 0 ? (
                  <div className="rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
                    O pedido precisa ter pelo menos um item. Para desistir do pedido, use o cancelamento.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {draft.map((line) => (
                      <div key={line.key} className="space-y-2 rounded-xl border border-border bg-muted/15 p-3">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-semibold">{line.productName}</span>
                              {line.variantName && <span className="text-xs text-muted-foreground">· {line.variantName}</span>}
                              {line.isNew && (
                                <Badge variant="secondary" className="text-[10px]">
                                  {line.replacesOrderItemId ? 'Substituído' : 'Novo'}
                                </Badge>
                              )}
                            </div>
                            {line.modifiers.length > 0 && <p className="text-xs text-muted-foreground">{line.modifiers.join(', ')}</p>}
                            <p className="text-xs text-muted-foreground">
                              {formatMoney(line.unitTotalCents)} un. · <b className="text-foreground">{formatMoney(line.unitTotalCents * line.quantity)}</b>
                            </p>
                          </div>

                          <div className="flex items-center gap-1.5">
                            <Button type="button" size="sm" variant="outline" aria-label={`Diminuir quantidade de ${line.productName}`} disabled={line.quantity <= 1} onClick={() => setDraft((prev) => setDraftQuantity(prev, line.key, line.quantity - 1))}>
                              <Minus className="h-3.5 w-3.5" />
                            </Button>
                            <span className="w-7 text-center text-sm font-bold tabular-nums">{line.quantity}</span>
                            <Button type="button" size="sm" variant="outline" aria-label={`Aumentar quantidade de ${line.productName}`} disabled={line.quantity >= 50} onClick={() => setDraft((prev) => setDraftQuantity(prev, line.key, line.quantity + 1))}>
                              <Plus className="h-3.5 w-3.5" />
                            </Button>
                            <Button type="button" size="sm" variant="outline" title="Substituir produto" onClick={() => { setPickerMode({ type: 'replace', key: line.key }); setSelectedProduct(null); }}>
                              <ArrowLeftRight className="mr-1 h-3.5 w-3.5" />
                              Substituir
                            </Button>
                            <Button type="button" size="sm" variant="ghost" aria-label={`Remover ${line.productName}`} className="text-destructive hover:text-destructive" onClick={() => setDraft((prev) => removeDraftLine(prev, line.key))}>
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>

                        <Input value={line.notes ?? ''} onChange={(e) => setDraft((prev) => setDraftNotes(prev, line.key, e.target.value))} placeholder="Observação do item (opcional)" className="h-8 text-xs" maxLength={500} />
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
                    {previewLoading && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
                    {formatMoney(newTotalCents)}
                  </span>
                </div>
                <div className="flex items-center justify-between border-t border-border/70 pt-2 text-sm font-bold">
                  <span>{diffCents > 0 ? 'Diferença a cobrar' : diffCents < 0 ? 'Diferença a devolver' : 'Diferença'}</span>
                  <span className={diffCents > 0 ? 'text-amber-700 dark:text-amber-300' : diffCents < 0 ? 'text-emerald-700 dark:text-emerald-300' : 'text-muted-foreground'}>
                    {diffCents > 0 ? `+${formatMoney(diffCents)}` : diffCents < 0 ? `-${formatMoney(Math.abs(diffCents))}` : formatMoney(0)}
                  </span>
                </div>
              </div>

              {preview?.blockers.map((b) => (
                <div key={b.code} role="alert" className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{b.message}</span>
                </div>
              ))}

              {preview?.warnings.map((w, idx) => (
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
                <Input id="order-edit-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ex.: Cliente pediu para trocar Guaraná 2 L por Coca-Cola 2 L" maxLength={500} />
              </div>

              {confirmStep && (
                <div className="rounded-xl border border-primary/40 bg-primary/5 p-3 text-xs text-foreground">
                  Revise os itens e o novo total de <b>{formatMoney(newTotalCents)}</b>. Ao confirmar, o pedido e o estoque serão atualizados e a alteração ficará registrada no histórico.
                </div>
              )}
            </>
          )}
        </div>

        {!savedResult && !pickerMode && (
          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-card px-5 py-3.5">
            <Button type="button" variant="outline" disabled={submitting} onClick={onClose}>Cancelar</Button>
            {!confirmStep ? (
              <Button type="button" disabled={!canSubmit} onClick={() => setConfirmStep(true)}>Revisar alteração</Button>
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
  );
}
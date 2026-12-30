'use client';

import * as React from 'react';
import Link from 'next/link';
import { AlertTriangle, CheckCircle2, ExternalLink, Loader2, PackageCheck, X } from 'lucide-react';
import { Badge, Button, Label } from '@saas/ui';
import { formatCurrencyCentsBRL } from '@saas/utils';
import type { UnmappedOrderItemRecord } from '@saas/contracts';
import { apiClient } from '@/lib/api-client';

interface CatalogProductOption {
  id: string;
  name: string;
  internal_code?: string | null;
}

interface CatalogVariantOption {
  id: string;
  name: string;
  sku?: string | null;
  price_cents?: number;
  active?: boolean;
}

interface Props {
  open: boolean;
  onClose: () => void;
  tenantId: string;
  storeId: string;
  orderId?: string | null;
  canManage: boolean;
  onResolved: () => Promise<void> | void;
}

export function ResolveUnmappedProductModal({
  open,
  onClose,
  tenantId,
  storeId,
  orderId,
  canManage,
  onResolved,
}: Props) {
  const titleId = React.useId();
  const [loading, setLoading] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState('');
  const [feedback, setFeedback] = React.useState('');

  const [unmappedItems, setUnmappedItems] = React.useState<UnmappedOrderItemRecord[]>([]);
  const [selectedOrderItemId, setSelectedOrderItemId] = React.useState('');
  const [products, setProducts] = React.useState<CatalogProductOption[]>([]);
  const [selectedProductId, setSelectedProductId] = React.useState('');
  const [variants, setVariants] = React.useState<CatalogVariantOption[]>([]);
  const [selectedVariantId, setSelectedVariantId] = React.useState('');
  const [variantsLoading, setVariantsLoading] = React.useState(false);
  const [saveAsFutureMapping, setSaveAsFutureMapping] = React.useState(true);

  // Callbacks e estado de submissão ficam em refs: o pai usa callbacks inline e
  // recebe polling de pedidos, e nada disso pode reiniciar o carregamento ou as seleções.
  const onCloseRef = React.useRef(onClose);
  const onResolvedRef = React.useRef(onResolved);
  const busyRef = React.useRef(false);
  const selectedProductRef = React.useRef('');
  const loadSeqRef = React.useRef(0);
  const variantsAbortRef = React.useRef<AbortController | null>(null);
  React.useEffect(() => {
    onCloseRef.current = onClose;
    onResolvedRef.current = onResolved;
  });
  React.useEffect(() => {
    busyRef.current = busy;
  }, [busy]);
  React.useEffect(() => {
    selectedProductRef.current = selectedProductId;
  }, [selectedProductId]);

  const loadVariants = React.useCallback(
    async (targetProductId: string, preferredVariantId?: string) => {
      variantsAbortRef.current?.abort();
      if (!tenantId || !storeId || !targetProductId) {
        setVariants([]);
        setSelectedVariantId('');
        setVariantsLoading(false);
        return;
      }
      const controller = new AbortController();
      variantsAbortRef.current = controller;
      setVariantsLoading(true);
      try {
        const res = await apiClient<{ items?: CatalogVariantOption[] } | CatalogVariantOption[]>(
          `/catalog/products/${targetProductId}/variants?limit=100`,
          { tenantId, storeId, signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        const list = (Array.isArray(res) ? res : res?.items ?? []).filter(
          (v) => v.active !== false,
        );
        setVariants(list);
        setSelectedVariantId(
          preferredVariantId && list.some((v) => v.id === preferredVariantId)
            ? preferredVariantId
            : list[0]?.id ?? '',
        );
      } catch {
        if (controller.signal.aborted) return;
        setVariants([]);
        setSelectedVariantId('');
      } finally {
        if (variantsAbortRef.current === controller) {
          variantsAbortRef.current = null;
          setVariantsLoading(false);
        }
      }
    },
    [tenantId, storeId],
  );

  // Carrega dados apenas quando o modal abre ou o contexto (loja/pedido) muda.
  React.useEffect(() => {
    if (!open || !tenantId || !storeId) return;
    const seq = ++loadSeqRef.current;
    const controller = new AbortController();
    setFeedback('');
    setLoading(true);
    setErrorMsg('');
    (async () => {
      try {
        const qs = orderId ? `?orderId=${encodeURIComponent(orderId)}` : '';
        const [itemsRes, productsRes] = await Promise.all([
          apiClient<UnmappedOrderItemRecord[]>(`/integrations/unmapped-items${qs}`, {
            tenantId,
            storeId,
            signal: controller.signal,
          }),
          apiClient<{ items?: CatalogProductOption[] } | CatalogProductOption[]>(
            '/catalog/products?status=active&limit=100',
            { tenantId, storeId, signal: controller.signal },
          ),
        ]);
        if (controller.signal.aborted || seq !== loadSeqRef.current) return;
        const pendingList = Array.isArray(itemsRes) ? itemsRes : [];
        const activeProducts = Array.isArray(productsRes) ? productsRes : productsRes?.items ?? [];
        setUnmappedItems(pendingList);
        setSelectedOrderItemId((current) =>
          pendingList.some((item) => item.orderItemId === current)
            ? current
            : pendingList[0]?.orderItemId ?? '',
        );
        setProducts(activeProducts);
        const keep = selectedProductRef.current;
        const initialProductId = activeProducts.some((p) => p.id === keep)
          ? keep
          : activeProducts[0]?.id ?? '';
        setSelectedProductId(initialProductId);
        setLoading(false);
        await loadVariants(initialProductId);
      } catch (err) {
        if (controller.signal.aborted || seq !== loadSeqRef.current) return;
        setLoading(false);
        setErrorMsg(
          err instanceof Error ? err.message : 'Não foi possível carregar itens sem vínculo.',
        );
      }
    })();
    return () => {
      controller.abort();
      variantsAbortRef.current?.abort();
    };
  }, [open, tenantId, storeId, orderId, loadVariants]);

  // Listener de teclado independente do carregamento e do estado de submissão.
  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busyRef.current) {
        event.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);
  if (!open) return null;

  const activeItem =
    unmappedItems.find((item) => item.orderItemId === selectedOrderItemId) ??
    unmappedItems[0] ??
    null;

  const handleProductChange = async (nextProductId: string) => {
    setSelectedProductId(nextProductId);
    await loadVariants(nextProductId);
  };

  const handleResolveSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeItem || !selectedProductId || !selectedVariantId || !canManage) return;
    setBusy(true);
    setErrorMsg('');
    setFeedback('');
    try {
      await apiClient('/integrations/unmapped-items/resolve', {
        method: 'POST',
        tenantId,
        storeId,
        body: JSON.stringify({
          orderItemId: activeItem.orderItemId,
          productId: selectedProductId,
          variantId: selectedVariantId,
          saveMapping: Boolean(activeItem.externalItemId && saveAsFutureMapping),
          updateVariantSku: false,
        }),
      });

      const remaining = unmappedItems.filter(
        (item) => item.orderItemId !== activeItem.orderItemId,
      );
      setUnmappedItems(remaining);
      setSelectedOrderItemId(remaining[0]?.orderItemId ?? '');
      setFeedback('Item vinculado ao seu cardápio com sucesso.');
      await onResolvedRef.current();
      if (remaining.length === 0) {
        onCloseRef.current();
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Não foi possível resolver este item.',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="max-h-[90dvh] w-full overflow-y-auto rounded-t-3xl border border-border bg-card text-foreground shadow-2xl outline-none sm:max-w-lg sm:rounded-2xl"
      >
        <header className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-border bg-card px-6 py-4">
          <div className="flex items-center gap-3 min-w-0">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
              <AlertTriangle className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <h2 id={titleId} className="truncate text-lg font-bold text-foreground">
                Associar item ao cardápio
              </h2>
              <p className="text-xs text-muted-foreground">
                Vincule o item do pedido ao produto correspondente da loja (o preparo e a entrega não ficam bloqueados).
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Fechar janela"
            className="rounded-lg p-2 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
          >
            <X className="h-5 w-5" />
          </button>
        </header>

        <div className="space-y-4 p-6">
          {feedback && (
            <div
              role="status"
              className="flex items-start gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-emerald-700 dark:text-emerald-300"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{feedback}</span>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Carregando itens pendentes...
            </div>
          ) : unmappedItems.length === 0 || !activeItem ? (
            <div className="space-y-4 py-4 text-center">
              <PackageCheck className="mx-auto h-10 w-10 text-emerald-500" />
              <div className="space-y-1">
                <p className="font-semibold text-foreground">Nenhum item pendente</p>
                <p className="text-xs text-muted-foreground">
                  Todos os itens dos pedidos recebidos já estão associados ao cardápio.
                </p>
              </div>
              <Button type="button" variant="outline" onClick={onClose}>
                Fechar
              </Button>
            </div>
          ) : (
            <form onSubmit={(e) => void handleResolveSubmit(e)} className="space-y-4">
              {unmappedItems.length > 1 && (
                <div className="space-y-1.5">
                  <Label htmlFor="resolve-order-item">Item pendente ({unmappedItems.length})</Label>
                  <select
                    id="resolve-order-item"
                    value={activeItem.orderItemId}
                    onChange={(e) => setSelectedOrderItemId(e.target.value)}
                    className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm"
                  >
                    {unmappedItems.map((item) => (
                      <option key={item.orderItemId} value={item.orderItemId}>
                        Pedido #{item.orderNumber} · {item.quantity}x {item.productName}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wide text-amber-800 dark:text-amber-200">
                    Item aguardando associação no cardápio
                  </span>
                  <Badge variant="outline">
                    Pedido #{activeItem.orderNumber} · {activeItem.provider === 'ifood' ? 'iFood' : '99Food'}
                  </Badge>
                </div>
                <p className="text-sm font-semibold text-foreground">
                  {activeItem.quantity}× {activeItem.productName}
                  {activeItem.variantName ? ` · ${activeItem.variantName}` : ''}
                </p>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    Código externo:{' '}
                    <code className="rounded bg-background/80 px-1.5 py-0.5 font-mono text-foreground">
                      {activeItem.externalItemId || 'Não informado pela plataforma'}
                    </code>
                  </span>
                  <span className="font-semibold text-foreground">
                    {formatCurrencyCentsBRL(activeItem.totalCents)}
                  </span>
                </div>
              </div>

              {products.length === 0 ? (
                <div className="space-y-3 rounded-xl border border-border bg-muted/30 p-4 text-sm">
                  <p className="text-muted-foreground">
                    Não encontramos produtos ativos publicados no cardápio desta loja.
                  </p>
                  <Link
                    href="/catalog/products"
                    className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Abrir cardápio de produtos
                  </Link>
                </div>
              ) : (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="resolve-catalog-product">Produto do seu cardápio</Label>
                    <select
                      id="resolve-catalog-product"
                      value={selectedProductId}
                      onChange={(e) => void handleProductChange(e.target.value)}
                      disabled={busy || !canManage}
                      className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm"
                    >
                      {products.map((prod) => (
                        <option key={prod.id} value={prod.id}>
                          {prod.name}
                          {prod.internal_code ? ` (Código: ${prod.internal_code})` : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="resolve-catalog-variant">Tamanho / variação</Label>
                    <select
                      id="resolve-catalog-variant"
                      value={selectedVariantId}
                      onChange={(e) => setSelectedVariantId(e.target.value)}
                      disabled={busy || variantsLoading || !canManage || variants.length === 0}
                      className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm"
                    >
                      {variants.length === 0 ? (
                        <option value="">
                          {variantsLoading
                            ? 'Carregando variações...'
                            : 'Nenhuma variação ativa disponível'}
                        </option>
                      ) : (
                        variants.map((variant) => (
                          <option key={variant.id} value={variant.id}>
                            {variant.name}
                            {variant.sku ? ` · SKU: ${variant.sku}` : ''}
                            {typeof variant.price_cents === 'number'
                              ? ` (${formatCurrencyCentsBRL(variant.price_cents)})`
                              : ''}
                          </option>
                        ))
                      )}
                    </select>
                  </div>

                  {activeItem.externalItemId && (
                    <label className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/20 p-3 text-xs">
                      <input
                        type="checkbox"
                        checked={saveAsFutureMapping}
                        onChange={(e) => setSaveAsFutureMapping(e.target.checked)}
                        className="mt-0.5 h-4 w-4 rounded border-border accent-primary"
                      />
                      <span className="text-muted-foreground">
                        <strong className="block text-foreground">
                          Memorizar este código para próximos pedidos
                        </strong>
                        Os próximos pedidos recebidos com o código{' '}
                        <code>{activeItem.externalItemId}</code> serão vinculados automaticamente a
                        este produto.
                      </span>
                    </label>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
                    <Link
                      href="/catalog/products"
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Editar SKU no cardápio
                    </Link>

                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={onClose}
                      >
                        Cancelar
                      </Button>
                      <Button
                        type="submit"
                        size="sm"
                        disabled={
                          busy ||
                          !canManage ||
                          !selectedProductId ||
                          !selectedVariantId ||
                          variantsLoading
                        }
                      >
                        {busy && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                        Vincular item
                      </Button>
                    </div>
                  </div>
                </>
              )}
            </form>
          )}
        </div>
      </section>
    </div>
  );
}


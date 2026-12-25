'use client';

import * as React from 'react';
import { Check, Link2, Plus, Search, SlidersHorizontal, Trash2, X } from 'lucide-react';
import type { ModifierGroupOverviewItem, ProductComplementsResponse } from '@saas/contracts';
import { Button, Input } from '@saas/ui';
import { apiClient } from '@/lib/api-client';
import { ProductModifierRulesModal } from './product-modifier-rules-modal';

interface LinkedProduct {
  id: string;
  name: string;
  product_kind: 'simple' | 'pizza' | 'combo';
  status: string;
  pizza_sizes?: string[];
}

interface CatalogProductItem {
  id: string;
  name: string;
  product_kind?: 'simple' | 'pizza' | 'combo';
  status?: string;
  commercial_status?: string;
  category_name?: string;
}

export interface GroupProductsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  group: { id: string; name: string } | null;
  canManage: boolean;
  tenantId?: string;
  storeId?: string;
  onChanged?: () => void | Promise<void>;
}

const statusLabel: Record<string, string> = {
  draft: 'Rascunho',
  active: 'Ativo',
  inactive: 'Pausado',
  archived: 'Arquivado',
};

const kindLabel: Record<string, string> = {
  simple: 'Produto',
  pizza: 'Pizza',
  combo: 'Combo',
};

export function GroupProductsModal({
  open,
  onOpenChange,
  group,
  canManage,
  tenantId,
  storeId,
  onChanged,
}: GroupProductsModalProps) {
  const [linked, setLinked] = React.useState<LinkedProduct[]>([]);
  const [allProducts, setAllProducts] = React.useState<CatalogProductItem[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [search, setSearch] = React.useState('');
  const [busyProductId, setBusyProductId] = React.useState<string | null>(null);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');

  // Personalizar regras de um produto diretamente daqui
  const [rulesTarget, setRulesTarget] = React.useState<{
    productId: string;
    productName: string;
    group: ModifierGroupOverviewItem;
  } | null>(null);
  const [loadingRulesFor, setLoadingRulesFor] = React.useState<string | null>(null);

  const groupId = group?.id ?? null;

  const loadData = React.useCallback(
    async (silent = false) => {
      if (!groupId) return;
      if (!silent) setLoading(true);
      setError('');
      try {
        const [linkedRes, productsRes] = await Promise.all([
          apiClient<{ items: LinkedProduct[] }>(
            `/catalog/modifier-groups/${groupId}/products`,
            { tenantId, storeId },
          ),
          canManage
            ? apiClient<{ items: CatalogProductItem[] }>(
                '/catalog/unified?limit=100&offset=0',
                { tenantId, storeId },
              )
            : Promise.resolve({ items: [] }),
        ]);
        setLinked(linkedRes.items ?? []);
        setAllProducts(productsRes.items ?? []);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'Não foi possível carregar os produtos deste grupo.',
        );
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [groupId, canManage, tenantId, storeId],
  );

  React.useEffect(() => {
    if (!open || !groupId) return;
    setSearch('');
    setNotice('');
    setError('');
    void loadData(false);
  }, [open, groupId, loadData]);

  if (!open || !group) return null;

  const linkedIds = new Set(linked.map((p) => p.id));
  const query = search.trim().toLowerCase();

  const filteredLinked = linked.filter((p) =>
    query ? p.name.toLowerCase().includes(query) : true,
  );

  const availableToLink = allProducts
    .filter((p) => {
      if (linkedIds.has(p.id)) return false;
      if (p.product_kind === 'combo') return false;
      const st = p.commercial_status ?? p.status;
      if (st === 'archived') return false;
      return query ? p.name.toLowerCase().includes(query) : true;
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));

  async function handleLink(product: CatalogProductItem) {
    if (!group || busyProductId) return;
    setBusyProductId(product.id);
    setError('');
    setNotice('');
    try {
      if (product.product_kind === 'pizza') {
        await apiClient(`/catalog/modifier-groups/${group.id}/pizzas/${product.id}`, {
          method: 'POST',
          tenantId,
          storeId,
        });
      } else {
        await apiClient(`/catalog/products/${product.id}/modifier-groups/${group.id}`, {
          method: 'POST',
          tenantId,
          storeId,
        });
      }
      await loadData(true);
      await onChanged?.();
      setNotice(
        product.product_kind === 'pizza'
          ? `Pizza "${product.name}" vinculada a "${group.name}" (nos tamanhos ativos).`
          : `"${product.name}" vinculado a "${group.name}".`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível vincular o produto.');
    } finally {
      setBusyProductId(null);
    }
  }

  async function handleUnlink(product: LinkedProduct) {
    if (!group || busyProductId) return;
    setBusyProductId(product.id);
    setError('');
    setNotice('');
    try {
      if (product.product_kind === 'pizza') {
        await apiClient(`/catalog/modifier-groups/${group.id}/pizzas/${product.id}`, {
          method: 'DELETE',
          tenantId,
          storeId,
        });
      } else {
        await apiClient(`/catalog/products/${product.id}/modifier-groups/${group.id}`, {
          method: 'DELETE',
          tenantId,
          storeId,
        });
      }
      await loadData(true);
      await onChanged?.();
      setNotice(`"${product.name}" removido de "${group.name}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível remover o vínculo.');
    } finally {
      setBusyProductId(null);
    }
  }

  async function handleOpenRules(product: LinkedProduct) {
    if (!group || loadingRulesFor) return;
    setLoadingRulesFor(product.id);
    setError('');
    try {
      const res = await apiClient<ProductComplementsResponse>(
        `/catalog/products/${product.id}/complements`,
        { tenantId, storeId },
      );
      const found = (res.groups ?? []).find((g) => g.id === group.id);
      if (!found) {
        setError('Não foi possível abrir as regras deste produto. Recarregue e tente novamente.');
        return;
      }
      setRulesTarget({
        productId: product.id,
        productName: product.name,
        group: found,
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível carregar as regras deste produto.',
      );
    } finally {
      setLoadingRulesFor(null);
    }
  }

  return (
    <>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Produtos vinculados a ${group.name}`}
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      >
        <div className="flex max-h-[88vh] w-full max-w-xl flex-col rounded-2xl border border-border bg-card shadow-xl">
          {/* Header */}
          <div className="flex items-start justify-between gap-3 border-b border-border p-5">
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-foreground">
                Produtos que usam &ldquo;{group.name}&rdquo;
              </h3>
              <p className="text-xs text-muted-foreground">
                Vincule ou remova produtos aqui mesmo. Para mudar limites ou preços só em um produto, clique em <strong>Personalizar</strong> ao lado dele.
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 w-8 p-0 shrink-0"
              onClick={() => onOpenChange(false)}
              aria-label="Fechar"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>

          {/* Search & Feedback */}
          <div className="space-y-2.5 border-b border-border/70 px-5 py-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar produto pelo nome..."
                className="pl-9 text-sm"
              />
            </div>
            {error && (
              <p
                role="alert"
                className="rounded-lg bg-destructive/10 px-3 py-2 text-xs font-medium text-destructive"
              >
                {error}
              </p>
            )}
            {notice && (
              <p
                role="status"
                className="flex items-center gap-1.5 rounded-lg bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300"
              >
                <Check className="h-3.5 w-3.5 shrink-0" />
                {notice}
              </p>
            )}
          </div>

          {/* Body */}
          <div className="flex-1 space-y-5 overflow-y-auto p-5">
            {loading ? (
              <p className="py-6 text-center text-xs text-muted-foreground">
                Carregando produtos...
              </p>
            ) : (
              <>
                {/* Linked Products */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Já vinculados ({filteredLinked.length})
                    </h4>
                  </div>

                  {filteredLinked.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-border bg-muted/20 p-4 text-center text-xs text-muted-foreground">
                      {linked.length === 0
                        ? 'Nenhum produto vinculado ainda. Escolha produtos na lista abaixo para vincular.'
                        : 'Nenhum produto vinculado corresponde à busca.'}
                    </p>
                  ) : (
                    <div className="divide-y divide-border rounded-xl border border-border">
                      {filteredLinked.map((p) => (
                        <div
                          key={p.id}
                          className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-foreground">{p.name}</p>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                              <span>{kindLabel[p.product_kind] ?? 'Produto'}</span>
                              <span>·</span>
                              <span>{statusLabel[p.status] ?? p.status}</span>
                              {p.pizza_sizes && p.pizza_sizes.length > 0 && (
                                <>
                                  <span>·</span>
                                  <span>Tamanhos: {p.pizza_sizes.join(', ')}</span>
                                </>
                              )}
                            </div>
                          </div>

                          {canManage && (p.product_kind === 'simple' || p.product_kind === 'pizza') && (
                            <div className="flex items-center gap-1.5 shrink-0">
                              {p.product_kind === 'simple' && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={busyProductId !== null || loadingRulesFor !== null}
                                  onClick={() => void handleOpenRules(p)}
                                  className="h-7 gap-1 px-2.5 text-xs"
                                >
                                  <SlidersHorizontal className="h-3 w-3" />
                                  {loadingRulesFor === p.id ? 'Abrindo...' : 'Personalizar'}
                                </Button>
                              )}
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={busyProductId !== null}
                                onClick={() => void handleUnlink(p)}
                                className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                                aria-label={`Remover vínculo de ${p.name}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Available Products to Link */}
                {canManage && (
                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Adicionar outros produtos ({availableToLink.length})
                    </h4>

                    {availableToLink.length === 0 ? (
                      <p className="rounded-xl border border-dashed border-border bg-muted/20 p-4 text-center text-xs text-muted-foreground">
                        {query
                          ? 'Nenhum produto ou pizza encontrado com esse nome.'
                          : 'Todos os seus produtos e pizzas já estão vinculados a este grupo.'}
                      </p>
                    ) : (
                      <div className="divide-y divide-border rounded-xl border border-border">
                        {availableToLink.map((p) => (
                          <div
                            key={p.id}
                            className="flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <p className="truncate font-medium text-foreground">{p.name}</p>
                                {p.product_kind === 'pizza' && (
                                  <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary shrink-0">
                                    Pizza
                                  </span>
                                )}
                              </div>
                              <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                                {p.category_name ? `${p.category_name} · ` : ''}
                                {statusLabel[p.commercial_status ?? p.status ?? 'draft'] ?? (p.commercial_status ?? p.status)}
                              </p>
                            </div>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={busyProductId !== null}
                              onClick={() => void handleLink(p)}
                              className="h-7 gap-1 px-2.5 text-xs shrink-0"
                            >
                              {busyProductId === p.id ? (
                                'Vinculando...'
                              ) : (
                                <>
                                  <Plus className="h-3.5 w-3.5" />
                                  Vincular
                                </>
                              )}
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between border-t border-border px-5 py-3 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <Link2 className="h-3.5 w-3.5 text-primary" />
              Alterações salvas automaticamente
            </span>
            <Button type="button" size="sm" onClick={() => onOpenChange(false)}>
              Concluir
            </Button>
          </div>
        </div>
      </div>

      {/* Modal de personalização de regras por produto aberto diretamente daqui */}
      {rulesTarget && (
        <ProductModifierRulesModal
          open={Boolean(rulesTarget)}
          onOpenChange={(isOpen) => {
            if (!isOpen) setRulesTarget(null);
          }}
          productId={rulesTarget.productId}
          productName={rulesTarget.productName}
          group={rulesTarget.group}
          tenantId={tenantId}
          storeId={storeId}
          onSaved={async () => {
            await onChanged?.();
            setNotice(
              `Regras personalizadas salvas somente para "${rulesTarget.productName}".`,
            );
          }}
        />
      )}
    </>
  );
}

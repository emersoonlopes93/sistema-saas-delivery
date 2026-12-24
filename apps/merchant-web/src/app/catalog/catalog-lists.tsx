'use client';

import * as React from 'react';
import { ChevronDown, ChevronUp, Layers, MoreHorizontal, Package, Plus, Search, X } from 'lucide-react';
import { Button, Input } from '@saas/ui';
import { apiClient } from '@/lib/api-client';
import { PageHeader } from '@/components/page-header';
import { useMerchantQuery } from '@/components/merchant-query-provider';
import { RemoteSelector } from './remote-selector';

export type Category = { id: string; name: string; slug: string; active: boolean; position: number; description: string | null; updated_at?: string };
export type Product = { sales_mode?: 'single' | 'options'; id: string; name: string; category_id: string; category_name: string; min_price_cents: number | null; max_price_cents: number | null; available_in_store: boolean; status: 'draft' | 'active' | 'inactive' | 'archived'; position: number; description: string | null; updated_at?: string };
export type Group = {
  id: string;
  name: string;
  description: string | null;
  min_quantity: number;
  max_quantity: number;
  free_quantity: number;
  max_per_option: number;
  active: boolean;
  position: number;
  updated_at?: string;
  options_count?: number;
  active_options_count?: number;
  option_preview_names?: string[];
  linked_products_count?: number;
  linked_product_names?: string[];
  is_shared?: boolean;
  duplicate_name_count?: number;
};
type Action = { label: string; run: () => void };
const selectClass = 'h-10 rounded-lg border border-input bg-background px-3 text-sm text-foreground';
const formatPrice = (cents: number) => Number.isFinite(cents) ? new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(cents / 100) : 'Preço indisponível';
const statuses: Record<Product['status'], string> = { draft: 'Rascunho', active: 'Ativo', inactive: 'Inativo', archived: 'Arquivado' };

export function PageHeading({ eyebrow, title, description, action, actionLabel }: { eyebrow: string; title: string; description: string; action?: () => void; actionLabel?: string }) {
  return <PageHeader eyebrow={eyebrow} title={title} description={description} action={action ? <Button onClick={action} className="gap-2"><Plus className="h-4 w-4" />{actionLabel}</Button> : undefined} />;
}
function SearchField({ id, value, onChange, placeholder }: { id: string; value: string; onChange: (value: string) => void; placeholder: string }) {
  return <label className="relative block min-w-0 flex-1 sm:min-w-52"><span className="sr-only">{placeholder}</span><Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-muted-foreground" /><Input id={id} value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} className="h-10 pl-9" /></label>;
}
function Status({ active, children }: { active: boolean; children: React.ReactNode }) { return <span className={`inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${active ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'}`}><span className="h-1.5 w-1.5 rounded-full bg-current" />{children}</span>; }
function Actions({ label, actions }: { label: string; actions: Action[] }) {
  const ref = React.useRef<HTMLDetailsElement>(null);
  if (!actions.length) return null;
  return <details ref={ref} onKeyDown={event => { if (event.key === 'Escape' && ref.current?.open) { ref.current.open = false; ref.current.querySelector('summary')?.focus(); } }} className="relative shrink-0"><summary aria-label={`Ações de ${label}`} className="grid h-10 w-10 cursor-pointer list-none place-items-center rounded-lg text-muted-foreground hover:bg-muted [&::-webkit-details-marker]:hidden"><MoreHorizontal className="h-5 w-5" /></summary><div className="absolute right-0 z-20 mt-1 w-52 rounded-xl border border-border bg-popover p-1 shadow-xl">{actions.map(action => <button key={action.label} type="button" onClick={() => { if (ref.current) ref.current.open = false; action.run(); }} className="block w-full rounded-lg px-3 py-2.5 text-left text-sm hover:bg-muted">{action.label}</button>)}</div></details>;
}
function Count({ endpoint, suffix }: { endpoint: string; suffix: string; revision: number }) {
  const query = useMerchantQuery<{ total: number }>(endpoint);
  const count = query.data?.total ?? null;
  return <span>{count === null ? '—' : `${count} ${suffix}`}</span>;
}
function ProductImage({ id }: { id: string; storeId: string; revision: number }) {
  const query = useMerchantQuery<{ url: string | null }>(`/catalog/products/${id}/image`);
  const url = query.data?.url ?? '';
  return url ? <img src={url} alt="Imagem do produto" className="h-12 w-12 shrink-0 rounded-lg object-cover" /> : <span aria-label="Sem imagem" className="grid h-12 w-12 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground"><Package className="h-5 w-5" /></span>;
}
export function Pagination({ offset, total, onChange }: { offset: number; total: number; onChange: (offset: number) => void }) {
  return <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-4 text-sm text-muted-foreground"><span>{total ? offset + 1 : 0}–{Math.min(offset + 20, total)} de {total}</span><div className="flex gap-2"><Button size="sm" variant="outline" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - 20))}>Anterior</Button><Button size="sm" variant="outline" disabled={offset + 20 >= total} onClick={() => onChange(offset + 20)}>Próxima</Button></div></div>;
}
function Empty({ message }: { message: string }) { return <div className="px-6 py-14 text-center"><span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-muted text-muted-foreground"><Package className="h-5 w-5" /></span><p className="mt-4 text-sm font-medium">{message}</p><p className="mt-1 text-sm text-muted-foreground">Ajuste sua busca ou adicione um novo item.</p></div>; }

export function ProductsList(props: { items: Product[]; total: number; offset: number; onOffset: (n: number) => void; search: string; onSearch: (s: string) => void; status: string; onStatus: (s: string) => void; category: string; onCategory: (s: string) => void; availability: string; onAvailability: (s: string) => void; revision: number; storeId: string; imageRevision: number; actions: (p: Product) => Action[] }) {
  return <section className="rounded-2xl border border-border bg-card shadow-sm"><div className="flex flex-wrap items-end gap-3 border-b border-border p-4"><SearchField id="search" value={props.search} onChange={props.onSearch} placeholder="Buscar produto" /><label className="sr-only" htmlFor="filter-status">Situação</label><select id="filter-status" className={selectClass} value={props.status} onChange={e => props.onStatus(e.target.value)}><option value="">Todas as situações</option><option value="draft">Rascunho</option><option value="active">Ativo</option><option value="inactive">Inativo</option><option value="archived">Arquivado</option></select><label className="sr-only" htmlFor="filter-availability">Disponibilidade</label><select id="filter-availability" className={selectClass} value={props.availability} onChange={e => props.onAvailability(e.target.value)}><option value="">Todas as disponibilidades</option><option value="available">Disponível na loja</option><option value="unavailable">Indisponível na loja</option></select><details className="relative"><summary className="flex h-10 cursor-pointer list-none items-center rounded-lg border border-input px-3 text-sm hover:bg-muted [&::-webkit-details-marker]:hidden">Categoria{props.category ? ' •' : ''}</summary><div className="absolute right-0 z-20 mt-2 w-72 max-w-[80vw] rounded-xl border border-border bg-popover p-4 shadow-xl"><RemoteSelector id="filter-category" label="Categoria" endpoint="categories" value={props.category} onChange={props.onCategory} revision={props.revision} /></div></details></div>
    <div className="hidden grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_100px_40px] gap-4 border-b border-border bg-muted/35 px-5 py-3 text-xs font-medium text-muted-foreground md:grid"><span>Produto</span><span>Preço</span><span>Variações</span><span>Situação</span><span /></div>
    {props.items.length === 0 ? <Empty message="Nenhum produto encontrado" /> : <div className="divide-y divide-border">{props.items.map(product => <div key={product.id} className="grid grid-cols-[minmax(0,1fr)_40px] items-center gap-3 px-5 py-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_100px_40px] md:gap-4"><div className="flex min-w-0 items-center gap-3"><ProductImage id={product.id} storeId={props.storeId} revision={props.imageRevision} /><div className="min-w-0"><p className="truncate text-sm font-semibold">{product.name}</p><p className="mt-1 truncate text-xs text-muted-foreground">{product.category_name} · {typeof product.available_in_store !== 'boolean' ? 'Disponibilidade não informada' : product.available_in_store ? 'Disponível na loja' : 'Indisponível na loja'}</p><p className="mt-1 text-xs text-muted-foreground md:hidden">{product.min_price_cents === null ? 'Sem preço' : formatPrice(product.min_price_cents)} · {statuses[product.status]}</p></div></div><div className="hidden text-sm md:block">{product.min_price_cents === null ? 'Sem preço' : product.max_price_cents !== null && product.max_price_cents !== product.min_price_cents ? `${formatPrice(product.min_price_cents)} – ${formatPrice(product.max_price_cents)}` : formatPrice(product.min_price_cents)}</div><div className="hidden text-sm text-muted-foreground md:block"><Count endpoint={`/catalog/products/${product.id}/variants?limit=1`} suffix="opção(ões)" revision={props.revision} /></div><div className="hidden md:block"><Status active={product.status === 'active'}>{statuses[product.status]}</Status></div><Actions label={product.name} actions={props.actions(product)} /></div>)}</div>}
    <Pagination offset={props.offset} total={props.total} onChange={props.onOffset} />
  </section>;
}
export function CategoriesList(props: { items: Category[]; total: number; offset: number; onOffset: (n: number) => void; search: string; onSearch: (s: string) => void; active: string; onActive: (s: string) => void; actions: (c: Category) => Action[] }) {
  return <section className="rounded-2xl border border-border bg-card shadow-sm"><div className="flex flex-wrap gap-3 border-b border-border p-4"><SearchField id="category-search" value={props.search} onChange={props.onSearch} placeholder="Buscar categoria" /><label className="sr-only" htmlFor="category-active">Situação da categoria</label><select id="category-active" className={selectClass} value={props.active} onChange={e => props.onActive(e.target.value)}><option value="">Todas as situações</option><option value="true">Ativas</option><option value="false">Inativas</option></select></div><div className="hidden grid-cols-[minmax(0,2fr)_100px_120px_40px] gap-4 border-b border-border bg-muted/35 px-5 py-3 text-xs font-medium text-muted-foreground md:grid"><span>Categoria</span><span>Ordem</span><span>Situação</span><span /></div>{props.items.length === 0 ? <Empty message="Nenhuma categoria encontrada" /> : <div className="divide-y divide-border">{props.items.map(category => <div key={category.id} className="grid grid-cols-[minmax(0,1fr)_auto_40px] items-center gap-3 px-5 py-4 md:grid-cols-[minmax(0,2fr)_100px_120px_40px] md:gap-4"><div className="min-w-0"><p className="truncate text-sm font-semibold">{category.name}</p><p className="mt-1 truncate text-xs text-muted-foreground">{category.description || 'Organize os produtos desta categoria'}</p></div><span className="hidden text-sm text-muted-foreground md:block">{category.position}</span><Status active={category.active}>{category.active ? 'Ativa' : 'Inativa'}</Status><Actions label={category.name} actions={props.actions(category)} /></div>)}</div>}<Pagination offset={props.offset} total={props.total} onChange={props.onOffset} /></section>;
}
export function GroupsList(props: { items: Group[]; total: number; offset: number; onOffset: (n: number) => void; revision: number; actions: (g: Group) => Action[] }) {
  const [expandedGroupIds, setExpandedGroupIds] = React.useState<Record<string, boolean>>({});
  const [optionsCache, setOptionsCache] = React.useState<
    Record<string, Array<{ id: string; name: string; price_cents: number; active: boolean }>>
  >({});
  const [loadingOptionsId, setLoadingOptionsId] = React.useState<string | null>(null);

  const [usageModalGroup, setUsageModalGroup] = React.useState<Group | null>(null);
  const [usageProducts, setUsageProducts] = React.useState<
    Array<{ id: string; name: string; product_kind: 'simple' | 'pizza' | 'combo'; status: string }>
  >([]);
  const [loadingUsage, setLoadingUsage] = React.useState(false);

  React.useEffect(() => {
    setOptionsCache({});
  }, [props.revision]);

  async function toggleExpandOptions(group: Group) {
    const isExpanded = Boolean(expandedGroupIds[group.id]);
    setExpandedGroupIds((prev) => ({ ...prev, [group.id]: !isExpanded }));
    if (!isExpanded && !optionsCache[group.id]) {
      setLoadingOptionsId(group.id);
      try {
        const res = await apiClient<{
          items: Array<{ id: string; name: string; price_cents: number; active: boolean }>;
        }>(`/catalog/modifier-groups/${group.id}/options?limit=100&offset=0`);
        setOptionsCache((prev) => ({ ...prev, [group.id]: res.items ?? [] }));
      } catch {
        setOptionsCache((prev) => ({ ...prev, [group.id]: [] }));
      } finally {
        setLoadingOptionsId(null);
      }
    }
  }

  async function openUsageModal(group: Group) {
    setUsageModalGroup(group);
    setUsageProducts([]);
    setLoadingUsage(true);
    try {
      const res = await apiClient<{
        items: Array<{ id: string; name: string; product_kind: 'simple' | 'pizza' | 'combo'; status: string }>;
      }>(`/catalog/modifier-groups/${group.id}/products`);
      setUsageProducts(res.items ?? []);
    } catch {
      setUsageProducts([]);
    } finally {
      setLoadingUsage(false);
    }
  }

  const kindLabel: Record<'simple' | 'pizza' | 'combo', string> = {
    simple: 'Produto',
    pizza: 'Pizza',
    combo: 'Combo',
  };

  return (
    <section className="rounded-2xl border border-border bg-card shadow-sm">
      <div className="hidden grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1.2fr)_110px_40px] gap-4 border-b border-border bg-muted/35 px-5 py-3 text-xs font-medium text-muted-foreground md:grid">
        <span>Grupo e regras padrão</span>
        <span>Opções</span>
        <span>Onde é usado</span>
        <span>Situação</span>
        <span />
      </div>
      {props.items.length === 0 ? (
        <Empty message="Nenhum grupo de complementos cadastrado" />
      ) : (
        <div className="divide-y divide-border">
          {props.items.map((group) => {
            const isExpanded = Boolean(expandedGroupIds[group.id]);
            const cachedOpts = optionsCache[group.id];
            const linkedCount = group.linked_products_count ?? 0;

            return (
              <div key={group.id} className="transition hover:bg-muted/15">
                <div className="grid grid-cols-[minmax(0,1fr)_auto_40px] items-center gap-3 px-5 py-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,1.2fr)_110px_40px] md:gap-4">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="truncate text-sm font-semibold text-foreground">{group.name}</p>
                      {(group.duplicate_name_count ?? 0) > 1 && (
                        <span
                          title="Existem outros grupos com este mesmo nome na biblioteca"
                          className="rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground"
                        >
                          #{group.id.slice(0, 4)}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span
                        className={`rounded-full px-2 py-0.5 font-medium ${
                          group.min_quantity > 0
                            ? 'bg-primary/10 text-primary'
                            : 'bg-muted text-muted-foreground'
                        }`}
                      >
                        {group.min_quantity > 0
                          ? `Obrigatório (${group.min_quantity} a ${group.max_quantity})`
                          : `Opcional (até ${group.max_quantity})`}
                      </span>
                      {group.free_quantity > 0 && (
                        <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-700 dark:text-emerald-300">
                          {group.free_quantity} grátis
                        </span>
                      )}
                      {group.max_per_option > 1 && (
                        <span className="rounded-full bg-muted px-2 py-0.5 text-muted-foreground">
                          até {group.max_per_option}×/item
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="hidden min-w-0 text-xs text-muted-foreground md:block">
                    <button
                      type="button"
                      onClick={() => void toggleExpandOptions(group)}
                      className="inline-flex items-center gap-1 font-medium text-foreground hover:text-primary transition"
                    >
                      {typeof group.options_count === 'number' ? (
                        <span>
                          {group.active_options_count ?? group.options_count}/{group.options_count}{' '}
                          opção(ões)
                        </span>
                      ) : (
                        <Count
                          endpoint={`/catalog/modifier-groups/${group.id}/options?limit=1`}
                          suffix="opção(ões)"
                          revision={props.revision}
                        />
                      )}
                      {isExpanded ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </button>
                    {group.option_preview_names && group.option_preview_names.length > 0 && !isExpanded && (
                      <p className="mt-0.5 truncate">
                        {group.option_preview_names.join(', ')}
                        {(group.options_count ?? 0) > group.option_preview_names.length ? '…' : ''}
                      </p>
                    )}
                  </div>

                  <div className="hidden min-w-0 text-xs text-muted-foreground md:block">
                    {linkedCount > 0 ? (
                      <button
                        type="button"
                        onClick={() => void openUsageModal(group)}
                        className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground hover:border-primary hover:text-primary transition"
                      >
                        <Layers className="h-3.5 w-3.5 text-primary" />
                        {linkedCount === 1
                          ? 'Usado em 1 produto'
                          : `Usado em ${linkedCount} produtos`}
                      </button>
                    ) : (
                      <span>Ainda não vinculado</span>
                    )}
                  </div>

                  <Status active={group.active}>{group.active ? 'Ativo' : 'Inativo'}</Status>
                  <Actions label={group.name} actions={props.actions(group)} />
                </div>

                {/* Atalhos rápidos no celular */}
                <div className="flex flex-wrap items-center gap-2 px-5 pb-3 md:hidden">
                  <button
                    type="button"
                    onClick={() => void toggleExpandOptions(group)}
                    className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2.5 py-1 text-[11px] font-medium text-foreground"
                  >
                    {isExpanded ? 'Ocultar opções' : `Ver opções (${group.options_count ?? 0})`}
                    {isExpanded ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                  </button>
                  {linkedCount > 0 && (
                    <button
                      type="button"
                      onClick={() => void openUsageModal(group)}
                      className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2.5 py-1 text-[11px] font-medium text-foreground"
                    >
                      <Layers className="h-3 w-3 text-primary" />
                      {linkedCount === 1 ? '1 produto' : `${linkedCount} produtos`}
                    </button>
                  )}
                </div>

                {/* Prévia expansível de opções */}
                {isExpanded && (
                  <div className="border-t border-border/60 bg-muted/25 px-5 py-3">
                    {loadingOptionsId === group.id ? (
                      <p className="text-xs text-muted-foreground">Carregando opções...</p>
                    ) : !cachedOpts || cachedOpts.length === 0 ? (
                      <p className="text-xs text-muted-foreground">Nenhuma opção cadastrada neste grupo.</p>
                    ) : (
                      <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                        {cachedOpts.map((opt) => (
                          <div
                            key={opt.id}
                            className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-card px-3 py-1.5 text-xs"
                          >
                            <span
                              className={`truncate font-medium ${
                                opt.active ? 'text-foreground' : 'text-muted-foreground line-through'
                              }`}
                            >
                              {opt.name}
                            </span>
                            <span className="shrink-0 font-semibold text-foreground">
                              {opt.price_cents > 0 ? `+ ${formatPrice(opt.price_cents)}` : 'Grátis'}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      <Pagination offset={props.offset} total={props.total} onChange={props.onOffset} />

      {/* Modal "Onde este grupo é usado" */}
      {usageModalGroup && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Produtos que usam ${usageModalGroup.name}`}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-border bg-card p-5 shadow-xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  Produtos que usam &ldquo;{usageModalGroup.name}&rdquo;
                </h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Alterar os itens ou preços padrão deste grupo atualiza todos os produtos abaixo. Para mudar limites ou preços só em um item, abra o produto e clique em Personalizar.
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 w-7 p-0"
                onClick={() => setUsageModalGroup(null)}
                aria-label="Fechar"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>

            {loadingUsage ? (
              <p className="py-4 text-center text-xs text-muted-foreground">Carregando produtos...</p>
            ) : usageProducts.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                Nenhum produto vinculado no momento.
              </p>
            ) : (
              <div className="max-h-64 overflow-y-auto divide-y divide-border rounded-xl border border-border">
                {usageProducts.map((p) => (
                  <div key={p.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                    <span className="truncate font-medium text-foreground">{p.name}</span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                        {kindLabel[p.product_kind] ?? 'Produto'}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                          p.status === 'active'
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : 'bg-muted text-muted-foreground'
                        }`}
                      >
                        {statuses[p.status as Product['status']] ?? p.status}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="flex justify-end">
              <Button type="button" size="sm" variant="outline" onClick={() => setUsageModalGroup(null)}>
                Fechar
              </Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

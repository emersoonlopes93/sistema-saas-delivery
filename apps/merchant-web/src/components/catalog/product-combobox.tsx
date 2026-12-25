'use client';

import * as React from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronLeft, ChevronRight, ChevronsUpDown, Loader2, Package, Search } from 'lucide-react';
import { Button, Input, cn } from '@saas/ui';
import { formatCurrencyCentsBRL } from '@saas/utils';
import { apiClient } from '@/lib/api-client';

export interface ProductComboboxOption {
  id: string;
  name: string;
  product_kind?: 'simple' | 'pizza' | 'combo';
  status?: string;
  commercial_status?: string;
  sales_mode?: 'single' | 'options';
  min_price_cents?: number | null;
  price_from?: boolean | null;
  available_in_store?: boolean | null;
  category_name?: string | null;
}

interface ProductPage {
  items: ProductComboboxOption[];
  total: number;
}

export interface ProductComboboxProps {
  id: string;
  value: string;
  onChange: (productId: string, option?: ProductComboboxOption) => void;
  disabled?: boolean;
  placeholder?: string;
  includePizzas?: boolean;
}

const PAGE_SIZE = 20;

export function ProductCombobox({
  id,
  value,
  onChange,
  disabled = false,
  placeholder = 'Selecionar produto...',
  includePizzas = false,
}: ProductComboboxProps) {
  const [open, setOpen] = React.useState(false);
  const [search, setSearch] = React.useState('');
  const [offset, setOffset] = React.useState(0);
  const [page, setPage] = React.useState<ProductPage>({ items: [], total: 0 });
  const [selected, setSelected] = React.useState<ProductComboboxOption | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState('');
  const [retryTick, setRetryTick] = React.useState(0);
  const [activeIndex, setActiveIndex] = React.useState(0);
  const [thumbMap, setThumbMap] = React.useState<Record<string, string | null>>({});
  const [coords, setCoords] = React.useState<{
    position: 'fixed' | 'absolute';
    top?: number;
    bottom?: number;
    left: number;
    width: number;
  }>({
    position: 'fixed',
    top: 0,
    left: 0,
    width: 320,
  });

  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const searchInputRef = React.useRef<HTMLInputElement>(null);
  const fetchedThumbsRef = React.useRef<Set<string>>(new Set());
  const portalTarget = React.useMemo(() => {
    if (typeof document === 'undefined') return null;
    return (triggerRef.current?.closest('[role="dialog"]') as HTMLElement | null) ?? document.body;
  }, [open]);

  const loadThumb = React.useCallback((productId: string) => {
    if (!productId || fetchedThumbsRef.current.has(productId)) return;
    fetchedThumbsRef.current.add(productId);
    apiClient<{ url: string | null }>(`/catalog/products/${productId}/image`)
      .then((res) => {
        setThumbMap((prev) => ({ ...prev, [productId]: res.url ?? null }));
      })
      .catch(() => {
        setThumbMap((prev) => ({ ...prev, [productId]: null }));
      });
  }, []);

  // Carrega detalhes do produto selecionado mesmo fora da página atual
  React.useEffect(() => {
    if (!value) {
      setSelected(null);
      return;
    }
    loadThumb(value);
    const inPage = page.items.find((it) => it.id === value);
    if (inPage) {
      setSelected(inPage);
      return;
    }
    let active = true;
    apiClient<ProductComboboxOption>(`/catalog/products/${value}`)
      .then((item) => {
        if (active) setSelected(item);
      })
      .catch(() => {
        if (active) setSelected((prev) => (prev?.id === value ? prev : null));
      });
    return () => {
      active = false;
    };
  }, [value, page.items, loadThumb]);

  // Busca paginada com debounce quando o dropdown está aberto
  React.useEffect(() => {
    if (!open) return;
    let active = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError('');
      const query = new URLSearchParams({
        limit: String(PAGE_SIZE),
        offset: String(offset),
        ...(search.trim() ? { search: search.trim() } : {}),
      });
      const url = includePizzas ? `/catalog/unified?${query}` : `/catalog/products?${query}`;
      apiClient<ProductPage>(url)
        .then((res) => {
          if (!active) return;
          const items = includePizzas
            ? (res.items ?? []).filter((it) => it.product_kind !== 'combo')
            : (res.items ?? []);
          setPage({ items, total: res.total ?? items.length });
          setActiveIndex(0);
          for (const item of items.slice(0, 12)) {
            loadThumb(item.id);
          }
        })
        .catch((err) => {
          if (active) setError(err instanceof Error ? err.message : 'Falha ao buscar produtos.');
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [open, search, offset, retryTick, loadThumb, includePizzas]);

  const updatePosition = React.useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const dialogEl = el.closest('[role="dialog"]') as HTMLElement | null;
    if (dialogEl) {
      const dRect = dialogEl.getBoundingClientRect();
      const width = Math.min(Math.max(rect.width, 260), Math.max(240, dRect.width - 16));
      const spaceBelow = dRect.bottom - rect.bottom;
      const spaceAbove = rect.top - dRect.top;
      const openUp = spaceBelow < 260 && spaceAbove > spaceBelow;
      setCoords({
        position: 'absolute',
        top: openUp ? undefined : rect.bottom + 6 - dRect.top,
        bottom: openUp ? dRect.bottom - (rect.top - 6) : undefined,
        left: Math.max(8, Math.min(rect.left - dRect.left, dRect.width - width - 8)),
        width,
      });
      return;
    }
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < 290 && rect.top > spaceBelow;
    const width = Math.min(Math.max(rect.width, 280), window.innerWidth - 16);
    setCoords({
      position: 'fixed',
      top: openUp ? undefined : rect.bottom + 6,
      bottom: openUp ? window.innerHeight - rect.top + 6 : undefined,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
      width,
    });
  }, []);

  React.useEffect(() => {
    if (!open) return;
    updatePosition();
    const timer = window.setTimeout(() => searchInputRef.current?.focus(), 20);
    const onScrollOrResize = () => updatePosition();
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open, updatePosition]);

  const displayItems = React.useMemo(() => {
    if (selected && !search.trim() && offset === 0 && !page.items.some((i) => i.id === selected.id)) {
      return [selected, ...page.items];
    }
    return page.items;
  }, [page.items, selected, search, offset]);

  function selectItem(item: ProductComboboxOption) {
    setSelected(item);
    onChange(item.id, item);
    setOpen(false);
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (!disabled) setOpen(true);
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(Math.max(0, displayItems.length - 1), i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && !loading && !error && displayItems[activeIndex]) {
      e.preventDefault();
      selectItem(displayItems[activeIndex]);
    }
  }

  function renderCommercialMeta(item: ProductComboboxOption) {
    const parts: string[] = [];
    if (item.category_name) parts.push(item.category_name);
    if (item.min_price_cents != null && Number.isFinite(item.min_price_cents)) {
      parts.push(`${item.price_from ? 'A partir de ' : ''}${formatCurrencyCentsBRL(item.min_price_cents)}`);
    } else if (item.sales_mode === 'single') {
      parts.push('Preço único');
    }
    if (item.status && item.status !== 'active') {
      parts.push(item.status === 'draft' ? 'Rascunho' : 'Inativo');
    }
    return parts.join(' · ');
  }

  const selectedThumb = value ? thumbMap[value] : null;
  const listboxId = `${id}-listbox`;

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-haspopup="listbox"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={handleKeyDown}
        className={cn(
          'flex min-h-11 w-full items-center justify-between gap-2.5 rounded-lg border border-input bg-background px-3 py-1.5 text-left text-sm text-foreground transition-colors',
          'hover:bg-muted/40 focus:outline-none focus:ring-2 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
        )}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted/40">
            {selectedThumb ? (
              <img src={selectedThumb} alt="" className="h-full w-full object-contain" />
            ) : (
              <Package className="h-4 w-4 text-muted-foreground" />
            )}
          </span>
          <span className="min-w-0 flex-1">
            {selected ? (
              <>
                <span className="block truncate font-medium text-foreground">{selected.name}</span>
                {renderCommercialMeta(selected) && (
                  <span className="block truncate text-[11px] text-muted-foreground">
                    {renderCommercialMeta(selected)}
                  </span>
                )}
              </>
            ) : (
              <span className="block truncate text-muted-foreground">{value ? 'Carregando produto...' : placeholder}</span>
            )}
          </span>
        </span>
        <ChevronsUpDown className="h-4 w-4 shrink-0 text-muted-foreground" />
      </button>

      {open &&
        portalTarget &&
        createPortal(
          <div
            ref={panelRef}
            style={{
              position: coords.position,
              top: coords.top,
              bottom: coords.bottom,
              left: coords.left,
              width: coords.width,
              zIndex: 100,
            }}
            onKeyDown={handleKeyDown}
            className="flex max-h-72 flex-col overflow-hidden rounded-xl border border-border bg-card text-foreground shadow-2xl"
          >
            <div className="border-b border-border p-2">
              <div className="relative flex items-center">
                <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-muted-foreground" />
                <Input
                  ref={searchInputRef}
                  id={`${id}-search`}
                  value={search}
                  onChange={(e) => {
                    setOffset(0);
                    setSearch(e.target.value);
                  }}
                  placeholder="Buscar produto por nome..."
                  className="h-9 pl-8 text-sm"
                  maxLength={100}
                />
              </div>
            </div>

            <div id={listboxId} role="listbox" className="min-h-0 flex-1 overflow-y-auto p-1">
              {loading && (
                <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Buscando produtos...</span>
                </div>
              )}

              {!loading && error && (
                <div role="alert" className="space-y-2 p-3 text-center text-xs text-destructive">
                  <p>{error}</p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setRetryTick((t) => t + 1)}
                  >
                    Tentar novamente
                  </Button>
                </div>
              )}

              {!loading && !error && displayItems.length === 0 && (
                <p className="py-6 text-center text-xs text-muted-foreground">
                  Nenhum produto encontrado{search.trim() ? ` para “${search.trim()}”` : ''}.
                </p>
              )}

              {!loading &&
                !error &&
                displayItems.map((item, idx) => {
                  const isSelected = item.id === value;
                  const isActive = idx === activeIndex;
                  const thumb = thumbMap[item.id];
                  const meta = renderCommercialMeta(item);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => selectItem(item)}
                      className={cn(
                        'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors',
                        isActive ? 'bg-muted text-foreground' : 'hover:bg-muted/60',
                        isSelected && 'bg-primary/10',
                      )}
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted/40">
                        {thumb ? (
                          <img src={thumb} alt="" className="h-full w-full object-contain" />
                        ) : (
                          <Package className="h-4 w-4 text-muted-foreground" />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{item.name}</span>
                        {meta && <span className="block truncate text-[11px] text-muted-foreground">{meta}</span>}
                      </span>
                      {isSelected && <Check className="h-4 w-4 shrink-0 text-primary" />}
                    </button>
                  );
                })}
            </div>

            {page.total > PAGE_SIZE && (
              <div className="flex items-center justify-between border-t border-border bg-muted/30 px-2.5 py-1.5 text-[11px] text-muted-foreground">
                <span>
                  {offset + 1}–{Math.min(offset + PAGE_SIZE, page.total)} de {page.total}
                </span>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2"
                    disabled={loading || offset === 0}
                    onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                    aria-label="Página anterior"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2"
                    disabled={loading || offset + PAGE_SIZE >= page.total}
                    onClick={() => setOffset(offset + PAGE_SIZE)}
                    aria-label="Próxima página"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            )}
          </div>,
          portalTarget,
        )}
    </div>
  );
}

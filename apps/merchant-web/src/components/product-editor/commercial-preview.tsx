'use client';

import * as React from 'react';
import { Badge } from '@saas/ui';
import { Check, Clock, ShoppingBag, Store, Utensils } from 'lucide-react';
import { formatBrl } from './currency';

export interface CommercialPreviewProps {
  name: string;
  description?: string;
  categoryName?: string;
  imageUrl?: string | null;
  variants: {
    id: string;
    name: string;
    priceCents: number;
    active: boolean;
    availableInStore?: boolean;
    priceOverrideCents?: number | null;
  }[];
  modifierGroupsCount: number;
  storeName?: string;
  status: 'draft' | 'active' | 'inactive' | 'archived';
}

export function CommercialPreview({
  name,
  description,
  categoryName,
  imageUrl,
  variants,
  modifierGroupsCount,
  storeName,
  status,
}: CommercialPreviewProps) {
  const activeVariants = variants.filter(v => v.active);

  // Lowest price computation
  const lowestCents = React.useMemo(() => {
    if (activeVariants.length === 0) return null;
    let min = Infinity;
    for (const v of activeVariants) {
      const effectivePrice = v.priceOverrideCents != null ? v.priceOverrideCents : v.priceCents;
      if (effectivePrice < min) min = effectivePrice;
    }
    return min === Infinity ? null : min;
  }, [activeVariants]);

  const hasAnyAvailableInStore = React.useMemo(() => {
    if (activeVariants.length === 0) return false;
    return activeVariants.some(v => v.availableInStore !== false);
  }, [activeVariants]);

  return (
    <div className="rounded-2xl border border-border bg-card p-5 shadow-sm transition-all hover:shadow-md">
      {/* Header with Store info and status badge */}
      <div className="flex items-center justify-between pb-3 mb-3 border-b border-border/60 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5 font-medium">
          <Store className="h-3.5 w-3.5 text-primary" />
          {storeName || 'Loja Selecionada'}
        </span>
        <Badge
          variant={
            status === 'active'
              ? 'success'
              : status === 'draft'
              ? 'secondary'
              : 'destructive'
          }
        >
          {status === 'active'
            ? 'Ativo'
            : status === 'draft'
            ? 'Rascunho'
            : status === 'inactive'
            ? 'Inativo'
            : 'Arquivado'}
        </Badge>
      </div>

      {/* Card Content Container */}
      <div className="space-y-4">
        {/* Product Image or Gastronomy Fallback */}
        <div className="relative aspect-[16/9] w-full overflow-hidden rounded-xl bg-muted/60 flex items-center justify-center border border-border/40">
          {imageUrl ? (
            <img
              src={imageUrl}
              alt={name || 'Prévia do produto'}
              className="h-full w-full object-cover transition-transform duration-300 hover:scale-105"
            />
          ) : (
            <div className="flex flex-col items-center justify-center text-muted-foreground/60 gap-2">
              <div className="rounded-full bg-background/80 p-3 shadow-inner">
                <Utensils className="h-7 w-7 text-muted-foreground/50" />
              </div>
              <span className="text-xs font-medium tracking-wide">Sem foto cadastrada</span>
            </div>
          )}

          {categoryName && (
            <span className="absolute bottom-2.5 left-2.5 rounded-md bg-background/90 backdrop-blur-sm px-2.5 py-1 text-[11px] font-semibold text-foreground shadow-sm">
              {categoryName}
            </span>
          )}
        </div>

        {/* Product Info */}
        <div className="space-y-1.5">
          <h3 className="text-lg font-bold text-foreground leading-snug line-clamp-2">
            {name || 'Nome do produto'}
          </h3>
          <p className="text-xs text-muted-foreground line-clamp-3 leading-relaxed">
            {description || 'Adicione uma descrição atraente detalhando os ingredientes e diferenciais do prato.'}
          </p>
        </div>

        {/* Price & Variants Display */}
        <div className="pt-2 border-t border-border/40">
          <div className="flex items-baseline justify-between gap-2">
            <div>
              <span className="text-[11px] uppercase tracking-wider text-muted-foreground font-semibold block">
                {activeVariants.length > 1 ? 'A partir de' : 'Preço'}
              </span>
              <span className="text-xl font-extrabold text-foreground tracking-tight">
                {lowestCents != null ? formatBrl(lowestCents) : 'Preço a definir'}
              </span>
            </div>

            {/* Store availability badge */}
            <div className="text-right">
              {hasAnyAvailableInStore ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                  <Check className="h-3 w-3" /> Disponível nesta loja
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                  <Clock className="h-3 w-3" /> Indisponível nesta loja
                </span>
              )}
            </div>
          </div>

          {/* Sizes / Variants Pills */}
          {activeVariants.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {activeVariants.map(v => {
                const effectivePrice = v.priceOverrideCents != null ? v.priceOverrideCents : v.priceCents;
                return (
                  <span
                    key={v.id}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2 py-1 text-xs text-foreground font-medium"
                  >
                    <span>{v.name}</span>
                    <span className="text-muted-foreground font-semibold">
                      {formatBrl(effectivePrice)}
                    </span>
                  </span>
                );
              })}
            </div>
          )}

          {/* Modifier Groups info */}
          <div className="mt-3.5 flex items-center justify-between text-xs text-muted-foreground bg-muted/30 rounded-lg p-2.5">
            <span className="flex items-center gap-1.5 font-medium">
              <ShoppingBag className="h-3.5 w-3.5 text-primary" />
              Complementos
            </span>
            <span className="font-semibold text-foreground">
              {modifierGroupsCount > 0
                ? `${modifierGroupsCount} grupo(s) vinculado(s)`
                : 'Nenhum complemento'}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}


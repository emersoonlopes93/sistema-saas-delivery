'use client';

import * as React from 'react';
import { Input, Label } from '@saas/ui';
import { Store } from 'lucide-react';
import { formatBrl, formatBrlInput, parseBrlToCents } from './currency';
import { apiClient } from '@/lib/api-client';

export interface StoreVariantAvailability {
  variantId: string;
  available: boolean;
  priceOverrideCents: number | null;
}

export interface SectionAvailabilityProps {
  productId?: string;
  storeName: string;
  variants: {
    id: string;
    name: string;
    priceCents: number;
    active: boolean;
  }[];
  availability: Record<string, StoreVariantAvailability>;
  onAvailabilityChange: (updated: Record<string, StoreVariantAvailability>) => void;
  disabled?: boolean;
}

export function SectionAvailability({
  productId,
  storeName,
  variants,
  availability,
  onAvailabilityChange,
  disabled,
}: SectionAvailabilityProps) {
  const [singleStore, setSingleStore] = React.useState(false);
  React.useEffect(() => {
    let active = true;
    apiClient<{ singleStore: boolean }>('/catalog/creation-context').then(result => { if (active) setSingleStore(result.singleStore); }).catch(() => {});
    return () => { active = false; };
  }, []);
  const activeVariants = variants.filter(v => v.active);
  const [error, setError] = React.useState('');

  async function handleToggleAvailable(variantId: string) {
    const current = availability[variantId] ?? {
      variantId,
      available: true,
      priceOverrideCents: null,
    };
    const nextAvailable = !current.available;

    const prevState = { ...availability };
    const nextState = {
      ...availability,
      [variantId]: {
        ...current,
        available: nextAvailable,
      },
    };
    onAvailabilityChange(nextState);
    setError('');

    if (productId && !variantId.startsWith('temp-')) {
      try {
        await apiClient(`/catalog/products/${productId}/variants/${variantId}/availability`, {
          method: 'PUT',
          body: JSON.stringify({
            available: nextAvailable,
            price_override_cents: current.priceOverrideCents,
          }),
        });
      } catch (err) {
        onAvailabilityChange(prevState);
        setError(err instanceof Error ? err.message : 'Falha ao atualizar disponibilidade');
      }
    }
  }

  async function handlePriceOverrideBlur(variantId: string, rawValue: string) {
    const current = availability[variantId] ?? {
      variantId,
      available: true,
      priceOverrideCents: null,
    };

    const cents = rawValue.trim() ? parseBrlToCents(rawValue) : null;
    const prevState = { ...availability };
    const nextState = {
      ...availability,
      [variantId]: {
        ...current,
        priceOverrideCents: cents,
      },
    };
    onAvailabilityChange(nextState);
    setError('');

    if (productId && !variantId.startsWith('temp-')) {
      try {
        await apiClient(`/catalog/products/${productId}/variants/${variantId}/availability`, {
          method: 'PUT',
          body: JSON.stringify({
            available: current.available,
            price_override_cents: cents,
          }),
        });
      } catch (err) {
        onAvailabilityChange(prevState);
        setError(err instanceof Error ? err.message : 'Falha ao salvar sobreposição de preço');
      }
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h2 className="text-lg font-semibold text-foreground">Disponibilidade por Loja</h2>
        <p className="text-sm text-muted-foreground">
          Controle se este produto está disponível para venda na loja ativa e configure sobreposição de preços se necessário.
        </p>
      </div>

      {error && (
        <p role="alert" className="rounded-xl border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive font-medium">
          {error}
        </p>
      )}

      {/* Store Banner */}
      <div className="flex items-center gap-3 rounded-xl border border-border bg-card p-4 shadow-sm">
        <div className="rounded-lg bg-primary/10 p-2.5 text-primary">
          <Store className="h-5 w-5" />
        </div>
        <div>
          <p className="text-xs uppercase tracking-wider text-muted-foreground font-semibold">Loja Selecionada</p>
          <p className="text-base font-bold text-foreground">{storeName || 'Loja Principal'}</p>
        </div>
      </div>

      {/* Variants availability list */}
      {activeVariants.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground bg-muted/20">
          Nenhuma variação ativa encontrada. Cadastre e ative pelo menos um tamanho na seção anterior.
        </div>
      ) : (
        <div className="space-y-3">
          {activeVariants.map(variant => {
            const current = availability[variant.id] ?? {
              variantId: variant.id,
              available: true,
              priceOverrideCents: null,
            };

            return (
              <div
                key={variant.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-xl border border-border bg-card p-4 transition-colors"
              >
                <div className="flex items-center gap-3">
                  <input
                    id={`avail-${variant.id}`}
                    type="checkbox"
                    checked={current.available}
                    onChange={() => handleToggleAvailable(variant.id)}
                    disabled={disabled}
                    className="h-4 w-4 rounded border-input text-primary focus:ring-primary"
                  />
                  <div>
                    <Label htmlFor={`avail-${variant.id}`} className="font-semibold text-foreground text-sm cursor-pointer">
                      {variant.name}
                    </Label>
                    <p className="text-xs text-muted-foreground">
                      Preço padrão do catálogo: <strong className="text-foreground">{formatBrl(variant.priceCents)}</strong>
                    </p>
                  </div>
                </div>

                <details className="sm:w-64" open={singleStore ? undefined : true}>
                  <summary className="cursor-pointer text-xs text-muted-foreground">Preço específico da unidade (opcional)</summary>
                  <div className="flex items-center gap-2">
                  <Label htmlFor={`override-${variant.id}`} className="text-xs text-muted-foreground shrink-0">
                    Preço nesta loja:
                  </Label>
                  <Input
                    id={`override-${variant.id}`}
                    defaultValue={formatBrlInput(current.priceOverrideCents)}
                    onBlur={e => handlePriceOverrideBlur(variant.id, e.target.value)}
                    placeholder="Usar padrão"
                    disabled={disabled || !current.available}
                    className="h-8 text-xs"
                  />
                  </div>
                </details>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}


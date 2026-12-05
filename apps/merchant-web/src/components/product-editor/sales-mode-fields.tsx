'use client';

import * as React from 'react';
import { Button, Input, Label } from '@saas/ui';
import { parseBrlReaisToCents } from '@saas/utils';
import { apiClient } from '@/lib/api-client';
import { formatBrlInput } from './currency';
import type { VariantItem } from './section-variants';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';

export function SalesModeFields({ productId, variants, onSaved, onModeChange, disabled, onBusyChange, onDirtyChange, localMode, localSinglePrice, onLocalChange }: {
  productId?: string; variants: VariantItem[]; disabled?: boolean;
  onBusyChange?: (busy: boolean) => void; onDirtyChange?: (dirty: boolean) => void;
  onSaved: (updatedAt: string) => void; onModeChange: (single: boolean) => void;
  localMode?: 'single' | 'options'; localSinglePrice?: string; onLocalChange?: (mode: 'single' | 'options', price: string) => void;
}) {
  const { tenantId, storeId } = useMerchantAdmin();
  const context = React.useRef({ tenantId, storeId });
  const [mode, setMode] = React.useState<'single' | 'options'>(productId ? 'options' : (localMode ?? 'single'));
  const [storedMode, setStoredMode] = React.useState<'single' | 'options'>(productId ? 'options' : (localMode ?? 'single'));
  const [price, setPrice] = React.useState(productId ? '' : (localSinglePrice ?? ''));
  const [updatedAt, setUpdatedAt] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const inFlight = React.useRef(false);
  function hasChanges(nextMode: 'single' | 'options', nextPrice: string) {
    if (nextMode !== storedMode) return true;
    if (nextMode === 'options') return false;
    const parsed = parseBrlReaisToCents(nextPrice);
    return !parsed.ok || parsed.cents !== variants[0]?.priceCents;
  }
  React.useEffect(() => {
    let active = true;
    if (!productId) {
      const m = localMode ?? 'single';
      setMode(m);
      setStoredMode(m);
      setPrice(localSinglePrice ?? '');
      onModeChange(m === 'single');
      return;
    }
    apiClient<{ sales_mode: 'single' | 'options'; updated_at: string }>(`/catalog/products/${productId}`).then(p => {
      if (!active) return;
      const selected = variants.length === 0 ? 'single' : p.sales_mode;
      setMode(selected); setStoredMode(p.sales_mode); setUpdatedAt(p.updated_at);
      setPrice(variants.length === 1 ? formatBrlInput(variants[0]!.priceCents) : '');
      onModeChange(selected === 'single');
    }).catch(() => { if (active) setError('Não foi possível carregar o modo de venda.'); });
    return () => { active = false; };
  }, [productId]);
  async function save() {
    if (!productId || inFlight.current) return;
    const parsed = parseBrlReaisToCents(price);
    if (mode === 'single' && (!parsed.ok || parsed.cents == null)) { setError('Informe um preço válido. Zero é permitido.'); return; }
    if (storedMode !== mode && variants.length && !window.confirm(mode === 'single'
      ? 'Usar preço único? A opção existente manterá seu nome, ID e vínculos; o nome ficará oculto no cardápio.'
      : 'Usar tamanhos ou opções? A opção atual será mantida e poderá ser editada antes de adicionar outras.')) return;
    inFlight.current = true; setBusy(true); onBusyChange?.(true); setError('');
    try {
      const result = await apiClient<{ updated_at: string }>(`/catalog/products/${productId}/sales-mode`, {
        ...context.current, method: 'PUT', body: JSON.stringify({ mode, priceCents: mode === 'single' && parsed.ok ? parsed.cents : null, expectedUpdatedAt: updatedAt, expectedVariantUpdatedAt: variants[0]?.updatedAt ?? null }),
      });
      setUpdatedAt(result.updated_at); setStoredMode(mode); onDirtyChange?.(false); onSaved(result.updated_at);
    } catch (err) { setError(err instanceof Error ? err.message : 'Não foi possível salvar o preço.'); }
    finally { inFlight.current = false; setBusy(false); onBusyChange?.(false); }
  }
  return <div className="space-y-3 rounded-xl border border-border p-4">
    <Label htmlFor="product-sales-mode">Como este produto é vendido?</Label>
    <select id="product-sales-mode" className="h-10 w-full rounded-lg border border-input bg-background px-3" value={mode} disabled={busy || disabled} onChange={e => {
      const next = e.target.value as 'single' | 'options';
      setMode(next);
      onModeChange(next === 'single');
      if (!productId) {
        onLocalChange?.(next, price);
      } else {
        onDirtyChange?.(hasChanges(next, price));
      }
      setError('');
    }}>
      <option value="single">Preço único</option><option value="options">Vários tamanhos ou opções</option>
    </select>
    <p className="text-sm text-muted-foreground">{mode === 'single' ? 'Para produtos sem opções de tamanho ou versão. Basta informar o preço.' : 'Para opções como 330 ml, Chocolate ou Tradicional, com nome, preço e disponibilidade próprios.'}</p>
    {mode === 'single' && <><Label htmlFor="single-product-price">Preço (R$)</Label><Input id="single-product-price" inputMode="decimal" placeholder="0,00" value={price} disabled={busy || disabled} onChange={e => {
      const nextPrice = e.target.value;
      setPrice(nextPrice);
      if (!productId) {
        onLocalChange?.(mode, nextPrice);
      } else {
        onDirtyChange?.(hasChanges(mode, nextPrice));
      }
    }} /></>}
    {!productId && mode === 'single' && <p className="text-xs text-muted-foreground">O preço informado será salvo automaticamente ao concluir o cadastro do produto.</p>}
    {productId && (mode === 'single' || storedMode !== mode) && <Button type="button" disabled={busy || disabled} onClick={() => void save()}>{busy ? 'Salvando...' : mode === 'single' ? 'Salvar preço' : 'Confirmar tamanhos ou opções'}</Button>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </div>;
}

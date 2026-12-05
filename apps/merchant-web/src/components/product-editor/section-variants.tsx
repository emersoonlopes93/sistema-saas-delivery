'use client';

import * as React from 'react';
import { Button, Input, Label, ModalForm } from '@saas/ui';
import { Edit2, Plus } from 'lucide-react';
import { formatBrl, formatBrlInput, parseBrlToCents } from './currency';
import { SalesModeFields } from './sales-mode-fields';
import { apiClient } from '@/lib/api-client';

export interface VariantItem {
  id: string;
  name: string;
  sku?: string | null;
  priceCents: number;
  active: boolean;
  position: number;
  updatedAt?: string;
  isNew?: boolean;
  clientId?: string;
}

export interface SectionVariantsProps {
  productId?: string;
  variants: VariantItem[];
  onVariantsChange: (variants: VariantItem[]) => void;
  disabled?: boolean;
  isAssistedEdit?: boolean;
  onProductSaved?: (updatedAt: string) => void;
  onBusyChange?: (busy: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
  localMode?: 'single' | 'options';
  localSinglePrice?: string;
  onLocalSalesModeChange?: (mode: 'single' | 'options', price: string) => void;
}

export function SectionVariants({
  productId,
  variants,
  onVariantsChange,
  disabled,
  isAssistedEdit = false,
  onProductSaved,
  onBusyChange,
  onDirtyChange,
  localMode,
  localSinglePrice,
  onLocalSalesModeChange,
}: SectionVariantsProps) {
  const [singlePrice, setSinglePrice] = React.useState(!productId && (localMode ?? 'single') === 'single');
  const [modalOpen, setModalOpen] = React.useState(false);
  const [editingIndex, setEditingIndex] = React.useState<number | null>(null);

  const [formName, setFormName] = React.useState('');
  const [formSku, setFormSku] = React.useState('');
  const [formPrice, setFormPrice] = React.useState('');
  const [formActive, setFormActive] = React.useState(true);
  const [modalError, setModalError] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [pendingVariantId, setPendingVariantId] = React.useState('');

  function openAddModal() {
    if (!pendingVariantId) {
      setPendingVariantId(crypto.randomUUID());
      setFormName(variants.length === 0 ? 'Padrão' : '');
      setFormSku('');
      setFormPrice('');
      setFormActive(true);
    }
    setEditingIndex(null);
    setModalError('');
    setModalOpen(true);
  }

  function openEditModal(index: number) {
    const item = variants[index];
    if (!item) return;
    setEditingIndex(index);
    setFormName(item.name);
    setFormSku(item.sku || '');
    setFormPrice(formatBrlInput(item.priceCents));
    setFormActive(item.active);
    setModalError('');
    setModalOpen(true);
  }

  async function handleSaveVariant(e: React.FormEvent) {
    e.preventDefault();
    if (!formName.trim()) {
      setModalError('Informe o nome da variação.');
      return;
    }

    const priceCents = parseBrlToCents(formPrice);
    if (priceCents < 0) {
      setModalError('Informe um valor válido.');
      return;
    }

    setSaving(true);
    setModalError('');

    try {
      if (editingIndex !== null) {
        // Editing existing variant
        const current = variants[editingIndex];
        if (!current) return;

        // If product already exists on server and variant isn't newly created locally
        let nextUpdatedAt = current.updatedAt;
        if (productId && !current.isNew) {
          const updated = await apiClient<{ updated_at?: string }>(`/catalog/variants/${current.id}`, {
            method: 'PUT',
            body: JSON.stringify({
              name: formName.trim(),
              sku: formSku.trim() || null,
              price_cents: priceCents,
              active: formActive,
              position: current.position,
              ...(current.updatedAt ? { expectedUpdatedAt: current.updatedAt } : {}),
            }),
          });
          if (updated?.updated_at) nextUpdatedAt = updated.updated_at;
        }

        const nextVariants = [...variants];
        nextVariants[editingIndex] = {
          id: current.id,
          clientId: current.clientId,
          position: current.position,
          isNew: current.isNew,
          name: formName.trim(),
          sku: formSku.trim() || null,
          priceCents,
          active: formActive,
          updatedAt: nextUpdatedAt,
        };
        onVariantsChange(nextVariants);
      } else {
        // Adding new variant
        const clientId = pendingVariantId || crypto.randomUUID();
        let newId = `temp-${clientId}`;
        let isNew = true;
        let newUpdatedAt: string | undefined;

        if (productId) {
          const res = await apiClient<{ id: string; updated_at?: string }>(`/catalog/products/${productId}/variants`, {
            method: 'POST',
            headers: isAssistedEdit ? { 'x-idempotency-key': clientId } : undefined,
            body: JSON.stringify({
              ...(isAssistedEdit ? {} : { id: clientId }),
              name: formName.trim(),
              sku: formSku.trim() || null,
              price_cents: priceCents,
              active: formActive,
              position: variants.length,
            }),
          });
          newId = res.id;
          newUpdatedAt = res.updated_at;
          isNew = false;
        }

        onVariantsChange([
          ...variants,
          {
            id: newId,
            name: formName.trim(),
            sku: formSku.trim() || null,
            priceCents,
            active: formActive,
            position: variants.length,
            updatedAt: newUpdatedAt,
            isNew,
            clientId,
          },
        ]);
      }

      if (editingIndex === null) setPendingVariantId('');
      setModalOpen(false);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Falha ao salvar variação');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive(index: number) {
    const item = variants[index];
    if (!item) return;
    const newActive = !item.active;

    let nextUpdatedAt = item.updatedAt;
    if (productId && !item.isNew) {
      try {
        const updated = await apiClient<{ updated_at?: string }>(`/catalog/variants/${item.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: item.name,
            sku: item.sku,
            price_cents: item.priceCents,
            active: newActive,
            position: item.position,
            ...(item.updatedAt ? { expectedUpdatedAt: item.updatedAt } : {}),
          }),
        });
        if (updated?.updated_at) nextUpdatedAt = updated.updated_at;
      } catch (err) {
        alert(err instanceof Error ? err.message : 'Falha ao atualizar variação');
        return;
      }
    }

    const next = [...variants];
    next[index] = {
      id: item.id,
      clientId: item.clientId,
      name: item.name,
      sku: item.sku,
      priceCents: item.priceCents,
      position: item.position,
      updatedAt: nextUpdatedAt,
      isNew: item.isNew,
      active: newActive,
    };
    onVariantsChange(next);
  }

  const activeCount = variants.filter(v => v.active).length;

  return (
    <div className="space-y-6">
      {!isAssistedEdit && <SalesModeFields productId={productId} variants={variants} disabled={disabled} onBusyChange={onBusyChange} onDirtyChange={onDirtyChange}
        localMode={localMode} localSinglePrice={localSinglePrice} onLocalChange={onLocalSalesModeChange}
        onModeChange={setSinglePrice} onSaved={ts => { onProductSaved?.(ts); }} />}
      <div hidden={singlePrice} className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-foreground">Tamanhos ou opções e preços</h2>
          <p className="text-sm text-muted-foreground">
            Configure as porções, tamanhos (ex: Individual, Família) e seus respectivos valores em reais.
          </p>
        </div>
        <Button
          type="button"
          onClick={openAddModal}
          disabled={disabled}
          className="gap-1.5"
          size="sm"
        >
          <Plus className="h-4 w-4" />
          Adicionar opção
        </Button>
      </div>

      {/* Validation warning if no active variants */}
      {activeCount === 0 && (
        <div className="rounded-xl border border-destructive/20 bg-destructive/5 p-4 text-sm text-destructive font-medium">
          Atenção: O produto precisa de ao menos uma variação ativa com preço definido para poder ser vendido ou publicado.
        </div>
      )}

      {/* Variants list table / cards */}
      {variants.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-8 text-center bg-muted/20">
          <p className="text-sm font-medium text-foreground">Nenhum tamanho configurado</p>
          <p className="text-xs text-muted-foreground mt-1 mb-4">
            Escolha preço único acima para vender sem cadastrar um nome de opção.
          </p>
          <Button type="button" variant="outline" size="sm" onClick={openAddModal} className="gap-1.5">
            <Plus className="h-4 w-4" />
            Adicionar primeira opção
          </Button>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border">
          <table className="w-full text-left text-sm">
            <thead className="bg-muted/50 text-xs font-semibold uppercase tracking-wider text-muted-foreground border-b border-border">
              <tr>
                <th className="px-4 py-3">Tamanho ou opção</th>
                <th className="px-4 py-3">SKU</th>
                <th className="px-4 py-3">Preço</th>
                <th className="px-4 py-3">Situação</th>
                <th className="px-4 py-3 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {variants.map((v, idx) => (
                <tr key={v.id} className="hover:bg-muted/20 transition-colors">
                  <td className="px-4 py-3 font-semibold text-foreground">
                    {v.name}
                  </td>
                  <td className="px-4 py-3 text-muted-foreground text-xs">
                    {v.sku || '—'}
                  </td>
                  <td className="px-4 py-3 font-bold text-foreground">
                    {formatBrl(v.priceCents)}
                  </td>
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => handleToggleActive(idx)}
                      disabled={disabled || isAssistedEdit}
                      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold transition-colors ${
                        v.active
                          ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                          : 'bg-muted text-muted-foreground'
                      }`}
                    >
                      {v.active ? 'Ativo' : 'Inativo'}
                    </button>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="flex items-center justify-end gap-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => openEditModal(idx)}
                        disabled={disabled}
                        className="h-8 w-8 p-0"
                        aria-label={`Editar ${v.name}`}
                      >
                        <Edit2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      </div>
      {/* Modal for adding/editing variant */}
      <ModalForm
        open={modalOpen}
        onOpenChange={setModalOpen}
        title={editingIndex !== null ? 'Editar Tamanho ou opção' : 'Adicionar Tamanho ou opção'}
        description="Defina um nome comercial e o preço de venda em reais."
        maxWidth="md"
        isLoading={saving}
        onSubmit={handleSaveVariant}
      >
        {modalError && (
          <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive font-medium">
            {modalError}
          </p>
        )}

        <div className="space-y-4">
          <div>
            <Label htmlFor="variant-name" required>
              Nome do tamanho ou opção
            </Label>
            <Input
              id="variant-name"
              value={formName}
              onChange={e => setFormName(e.target.value)}
              placeholder="Ex: Individual, Médio, Família, 300ml, Padrão"
              required
              minLength={2}
              maxLength={120}
            />
          </div>

          <div>
            <Label htmlFor="variant-price" required>
              Preço de venda (R$)
            </Label>
            <Input
              id="variant-price"
              value={formPrice}
              onChange={e => setFormPrice(e.target.value)}
              placeholder="0,00"
              required
            />
            <p className="text-xs text-muted-foreground mt-1">
              Informe o valor em reais (ex: 35,90).
            </p>
          </div>

          <div>
            <Label htmlFor="variant-sku">SKU / Código da variação (opcional)</Label>
            <Input
              id="variant-sku"
              value={formSku}
              onChange={e => setFormSku(e.target.value)}
              placeholder="Ex: ACAI-330ML"
              maxLength={100}
            />
            <p className="mt-1 text-[11px] text-muted-foreground">
              Código único desta variação no cardápio. Usado para identificar automaticamente pedidos do PDV, 99Food e futuros marketplaces.
            </p>
          </div>

          <div className="flex items-center gap-2 pt-2">
            <input
              id="variant-active"
              type="checkbox"
              checked={formActive}
              disabled={isAssistedEdit && editingIndex !== null}
              onChange={e => setFormActive(e.target.checked)}
              className="h-4 w-4 rounded border-input text-primary focus:ring-primary"
            />
            <Label htmlFor="variant-active" className="cursor-pointer font-normal">
              Variação ativa para venda {isAssistedEdit && editingIndex !== null ? '(restrito ao lojista)' : ''}
            </Label>
          </div>
        </div>
      </ModalForm>
    </div>
  );
}


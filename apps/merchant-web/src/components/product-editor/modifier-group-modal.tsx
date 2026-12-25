'use client';

import * as React from 'react';
import { Badge, Button, Input, Label, ModalForm } from '@saas/ui';
import { Plus, Share2, Trash2 } from 'lucide-react';
import { apiClient } from '@/lib/api-client';
import { parseBrlToCents } from './currency';

export interface ModifierOptionInput {
  id?: string;
  name: string;
  price: string;
  active: boolean;
  position: number;
  updated_at?: string;
}

export interface EditableModifierGroupData {
  id: string;
  name: string;
  description?: string | null;
  min_quantity: number;
  max_quantity: number;
  free_quantity: number;
  max_per_option: number;
  position?: number;
  active: boolean;
  updated_at?: string;
  linked_products_count?: number;
  is_shared?: boolean;
}

export interface ModifierGroupModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  productId?: string;
  group?: EditableModifierGroupData | null;
  onCreated: (group: { id: string; name: string }) => void;
}

function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2).replace('.', ',');
}

export function ModifierGroupModal({
  open,
  onOpenChange,
  productId,
  group,
  onCreated,
}: ModifierGroupModalProps) {
  const isEditing = Boolean(group?.id);
  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [minQuantity, setMinQuantity] = React.useState('0');
  const [maxQuantity, setMaxQuantity] = React.useState('1');
  const [freeQuantity, setFreeQuantity] = React.useState('0');
  const [maxPerOption, setMaxPerOption] = React.useState('1');
  const [groupActive, setGroupActive] = React.useState(true);
  const [options, setOptions] = React.useState<ModifierOptionInput[]>([
    { name: '', price: '0,00', active: true, position: 0 },
  ]);
  const [loadingOptions, setLoadingOptions] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');

  React.useEffect(() => {
    if (!open) return;
    setError('');
    if (group) {
      setName(group.name);
      setDescription(group.description ?? '');
      setMinQuantity(String(group.min_quantity));
      setMaxQuantity(String(group.max_quantity));
      setFreeQuantity(String(group.free_quantity));
      setMaxPerOption(String(group.max_per_option));
      setGroupActive(group.active !== false);
      setLoadingOptions(true);
      void apiClient<{
        items: Array<{
          id: string;
          name: string;
          price_cents: number;
          active: boolean;
          position: number;
          updated_at?: string;
        }>;
      }>(`/catalog/modifier-groups/${group.id}/options?limit=100&offset=0`)
        .then((res) => {
          const loaded = (res.items ?? []).map((o, idx) => ({
            id: o.id,
            name: o.name,
            price: centsToInput(o.price_cents),
            active: o.active !== false,
            position: typeof o.position === 'number' ? o.position : idx,
            updated_at: o.updated_at,
          }));
          setOptions(
            loaded.length > 0
              ? loaded
              : [{ name: '', price: '0,00', active: true, position: 0 }],
          );
        })
        .catch(() => {
          setOptions([{ name: '', price: '0,00', active: true, position: 0 }]);
        })
        .finally(() => setLoadingOptions(false));
    } else {
      setName('');
      setDescription('');
      setMinQuantity('0');
      setMaxQuantity('1');
      setFreeQuantity('0');
      setMaxPerOption('1');
      setGroupActive(true);
      setOptions([{ name: '', price: '0,00', active: true, position: 0 }]);
    }
  }, [open, group]);

  const optionNameRefs = React.useRef<Array<HTMLInputElement | null>>([]);
  const [focusNextOption, setFocusNextOption] = React.useState(false);

  React.useEffect(() => {
    if (!focusNextOption) return;
    const lastIdx = options.length - 1;
    optionNameRefs.current[lastIdx]?.focus();
    setFocusNextOption(false);
  }, [focusNextOption, options.length]);

  function handleAddOption(focusNew = false) {
    setOptions((prev) => [
      ...prev,
      { name: '', price: '0,00', active: true, position: prev.length },
    ]);
    if (focusNew) setFocusNextOption(true);
  }

  function handleRemoveOption(index: number) {
    setOptions((prev) => {
      const target = prev[index];
      if (!target || target.id) return prev; // opções já salvas são pausadas em vez de apagadas
      if (prev.length <= 1) return prev;
      return prev.filter((_, i) => i !== index);
    });
  }

  function handleOptionChange(
    index: number,
    field: 'name' | 'price' | 'active',
    value: string | boolean,
  ) {
    setOptions((prev) => {
      const copy = [...prev];
      const item = copy[index];
      if (!item) return prev;
      copy[index] = { ...item, [field]: value };
      return copy;
    });
  }

  const filledOptionsCount = options.filter((o) => o.name.trim().length > 0).length;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || saving) return;

    const min = parseInt(minQuantity, 10) || 0;
    const max = parseInt(maxQuantity, 10) || 1;
    const free = parseInt(freeQuantity, 10) || 0;
    const perOption = parseInt(maxPerOption, 10) || 1;

    if (min > max) {
      setError('A quantidade mínima não pode ser maior que a máxima.');
      return;
    }
    if (free > max) {
      setError('A quantidade grátis não pode ser maior que a máxima.');
      return;
    }
    if (perOption > max) {
      setError('A repetição por item não pode ser maior que a quantidade máxima.');
      return;
    }

    const validOptions = options.filter((o) => o.name.trim().length > 0);
    if (min > 0 && validOptions.filter((o) => o.active).length === 0) {
      setError('Grupos obrigatórios precisam de pelo menos uma opção ativa cadastrada.');
      return;
    }

    setSaving(true);
    setError('');

    try {
      let savedGroup: { id: string; name: string };
      if (group?.id) {
        savedGroup = await apiClient<{ id: string; name: string }>(
          `/catalog/modifier-groups/${group.id}`,
          {
            method: 'PUT',
            body: JSON.stringify({
              name: name.trim(),
              description: description.trim() || null,
              min_quantity: min,
              max_quantity: max,
              free_quantity: free,
              max_per_option: perOption,
              active: groupActive,
              position: group.position ?? 0,
              ...(group.updated_at ? { expectedUpdatedAt: group.updated_at } : {}),
            }),
          },
        );
      } else {
        savedGroup = await apiClient<{ id: string; name: string }>('/catalog/modifier-groups', {
          method: 'POST',
          body: JSON.stringify({
            name: name.trim(),
            description: description.trim() || null,
            min_quantity: min,
            max_quantity: max,
            free_quantity: free,
            max_per_option: perOption,
            active: groupActive,
            position: 0,
          }),
        });
      }

      for (let i = 0; i < validOptions.length; i++) {
        const opt = validOptions[i];
        if (!opt) continue;
        const payload = {
          name: opt.name.trim(),
          price_cents: parseBrlToCents(opt.price),
          position: i,
          active: opt.active,
        };
        if (opt.id) {
          await apiClient(`/catalog/modifier-options/${opt.id}`, {
            method: 'PUT',
            body: JSON.stringify({
              ...payload,
              ...(opt.updated_at ? { expectedUpdatedAt: opt.updated_at } : {}),
            }),
          });
        } else {
          await apiClient(`/catalog/modifier-groups/${savedGroup.id}/options`, {
            method: 'POST',
            body: JSON.stringify(payload),
          });
        }
      }

      if (productId && !group?.id) {
        try {
          await apiClient(`/catalog/products/${productId}/modifier-groups/${savedGroup.id}`, {
            method: 'POST',
          });
        } catch {
          // associação pode já existir
        }
      }

      onCreated(savedGroup);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar grupo de complementos');
    } finally {
      setSaving(false);
    }
  }

  const submitLabel =
    filledOptionsCount > 0
      ? `Salvar grupo e ${filledOptionsCount} ${filledOptionsCount === 1 ? 'opção' : 'opções'}`
      : 'Salvar grupo';

  return (
    <ModalForm
      open={open}
      onOpenChange={onOpenChange}
      title={isEditing ? `Editar grupo — ${group?.name}` : 'Novo grupo de complementos'}
      description="Crie ou edite a lista compartilhada e gerencie todas as opções no mesmo lugar."
      maxWidth="lg"
      isLoading={saving}
      submitLabel={submitLabel}
      onSubmit={handleSubmit}
    >
      {error && (
        <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive font-medium">
          {error}
        </p>
      )}

      {isEditing && group?.is_shared && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200">
          <Share2 className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Esta lista está vinculada a <strong>{group.linked_products_count}</strong> produtos.
            Alterar opções aqui atualiza todos eles. Para mudar limites ou preços de apenas um produto, use{' '}
            <strong>Regras neste produto</strong>.
          </span>
        </div>
      )}

      <div className="space-y-4">
        <div>
          <Label htmlFor="group-name" required>
            Nome do grupo
          </Label>
          <Input
            id="group-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ex: Complementos para açaí, Molhos especiais, Adicionais"
            required
            minLength={2}
            maxLength={120}
          />
        </div>

        <div>
          <Label htmlFor="group-desc">Descrição (opcional)</Label>
          <Input
            id="group-desc"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Ex: Escolha os acompanhamentos do seu copo"
          />
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div>
            <Label htmlFor="group-min">Mínimo</Label>
            <Input
              id="group-min"
              type="number"
              min="0"
              max="100"
              value={minQuantity}
              onChange={(e) => setMinQuantity(e.target.value)}
              required
            />
          </div>
          <div>
            <Label htmlFor="group-max">Máximo</Label>
            <Input
              id="group-max"
              type="number"
              min="1"
              max="100"
              value={maxQuantity}
              onChange={(e) => setMaxQuantity(e.target.value)}
              required
            />
          </div>
          <div>
            <Label htmlFor="group-free">Grátis</Label>
            <Input
              id="group-free"
              type="number"
              min="0"
              max="100"
              value={freeQuantity}
              onChange={(e) => setFreeQuantity(e.target.value)}
              required
            />
          </div>
          <div>
            <Label htmlFor="group-per-option">Repetição/item</Label>
            <Input
              id="group-per-option"
              type="number"
              min="1"
              max="100"
              value={maxPerOption}
              onChange={(e) => setMaxPerOption(e.target.value)}
              required
            />
          </div>
        </div>

        <div className="rounded-xl border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
          <strong className="text-foreground">Resumo padrão desta lista:</strong>{' '}
          {(parseInt(minQuantity, 10) || 0) > 0
            ? `Obrigatório (de ${parseInt(minQuantity, 10) || 0} até ${parseInt(maxQuantity, 10) || 1})`
            : `Opcional (até ${parseInt(maxQuantity, 10) || 1})`}
          {(parseInt(freeQuantity, 10) || 0) > 0 ? ` · ${parseInt(freeQuantity, 10)} grátis` : ''}
          {(parseInt(maxPerOption, 10) || 1) > 1
            ? ` · pode repetir até ${parseInt(maxPerOption, 10)}× o mesmo item`
            : ' · cada item 1 vez'}
          . Você pode ajustar essas regras de forma diferente em cada produto depois.
        </div>

        <label className="flex items-center gap-2 text-sm text-foreground cursor-pointer">
          <input
            type="checkbox"
            checked={groupActive}
            onChange={(e) => setGroupActive(e.target.checked)}
            className="h-4 w-4 rounded border-input"
          />
          Grupo ativo no catálogo
        </label>

        {/* Opções do Grupo no mesmo modal */}
        <div className="border-t border-border pt-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-sm font-semibold text-foreground">
                Opções do grupo ({filledOptionsCount})
              </p>
              <p className="text-xs text-muted-foreground">
                Adicione todos os itens desta lista aqui mesmo antes de salvar.
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => handleAddOption(true)}
              className="gap-1.5 shrink-0"
            >
              <Plus className="h-4 w-4" />
              Adicionar opção
            </Button>
          </div>

          {loadingOptions ? (
            <p className="text-xs text-muted-foreground py-2">Carregando opções do grupo...</p>
          ) : (
            <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
              {options.map((opt, idx) => (
                <div
                  key={opt.id ?? `new-${idx}`}
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/20 p-2 sm:flex-nowrap"
                >
                  <Input
                    ref={(el) => {
                      optionNameRefs.current[idx] = el;
                    }}
                    aria-label={`Nome da opção ${idx + 1}`}
                    placeholder="Nome do item (Ex: Leite em pó)"
                    value={opt.name}
                    onChange={(e) => handleOptionChange(idx, 'name', e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        if (opt.name.trim()) handleAddOption(true);
                      }
                    }}
                    className="min-w-[140px] flex-1 bg-background"
                  />
                  <div className="w-28 shrink-0">
                    <Input
                      aria-label={`Preço da opção ${idx + 1}`}
                      placeholder="0,00"
                      value={opt.price}
                      onChange={(e) => handleOptionChange(idx, 'price', e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          if (opt.name.trim()) handleAddOption(true);
                        }
                      }}
                      className="bg-background"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => handleOptionChange(idx, 'active', !opt.active)}
                    className="shrink-0"
                    title={opt.active ? 'Clique para pausar' : 'Clique para ativar'}
                  >
                    <Badge variant={opt.active ? 'success' : 'secondary'}>
                      {opt.active ? 'Ativo' : 'Pausado'}
                    </Badge>
                  </button>
                  {!opt.id && options.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => handleRemoveOption(idx)}
                      className="text-muted-foreground hover:text-destructive p-2 h-9 w-9 shrink-0"
                      aria-label={`Remover opção ${idx + 1}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}

          <p className="text-[11px] text-muted-foreground">
            Você poderá definir limites e preços diferentes por produto depois, ao vincular este grupo.
          </p>
        </div>
      </div>
    </ModalForm>
  );
}

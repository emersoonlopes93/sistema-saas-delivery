'use client';

import * as React from 'react';
import { Button, Input, Label, ModalForm } from '@saas/ui';
import { Plus, Trash2 } from 'lucide-react';
import { apiClient } from '@/lib/api-client';
import { parseBrlToCents } from './currency';

export interface ModifierOptionInput {
  name: string;
  price: string;
}

export interface ModifierGroupModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  productId?: string;
  onCreated: (group: { id: string; name: string }) => void;
}

export function ModifierGroupModal({ open, onOpenChange, productId, onCreated }: ModifierGroupModalProps) {
  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [minQuantity, setMinQuantity] = React.useState('0');
  const [maxQuantity, setMaxQuantity] = React.useState('1');
  const [freeQuantity, setFreeQuantity] = React.useState('0');
  const [maxPerOption, setMaxPerOption] = React.useState('1');
  const [options, setOptions] = React.useState<ModifierOptionInput[]>([
    { name: '', price: '0,00' },
  ]);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');

  React.useEffect(() => {
    if (open) {
      setName('');
      setDescription('');
      setMinQuantity('0');
      setMaxQuantity('1');
      setFreeQuantity('0');
      setMaxPerOption('1');
      setOptions([{ name: '', price: '0,00' }]);
      setError('');
    }
  }, [open]);

  function handleAddOption() {
    setOptions(prev => [...prev, { name: '', price: '0,00' }]);
  }

  function handleRemoveOption(index: number) {
    if (options.length <= 1) return;
    setOptions(prev => prev.filter((_, i) => i !== index));
  }

  function handleOptionChange(index: number, field: keyof ModifierOptionInput, value: string) {
    setOptions(prev => {
      const copy = [...prev];
      const item = copy[index];
      if (!item) return prev;
      copy[index] = { ...item, [field]: value };
      return copy;
    });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;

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
      setError('O limite por opção não pode ser maior que a quantidade máxima.');
      return;
    }

    // Filter valid options
    const validOptions = options.filter(o => o.name.trim().length > 0);
    if (min > 0 && validOptions.length === 0) {
      setError('Grupos obrigatórios precisam de pelo menos uma opção cadastrada.');
      return;
    }

    setSaving(true);
    setError('');

    try {
      // 1. Create group
      const createdGroup = await apiClient<{ id: string; name: string }>('/catalog/modifier-groups', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim() || null,
          min_quantity: min,
          max_quantity: max,
          free_quantity: free,
          max_per_option: perOption,
          active: true,
          position: 0,
        }),
      });

      // 2. Create options
      for (let i = 0; i < validOptions.length; i++) {
        const opt = validOptions[i];
        if (!opt) continue;
        await apiClient(`/catalog/modifier-groups/${createdGroup.id}/options`, {
          method: 'POST',
          body: JSON.stringify({
            name: opt.name.trim(),
            price_cents: parseBrlToCents(opt.price),
            position: i,
            active: true,
          }),
        });
      }

      // 3. Associate with product if productId exists
      if (productId) {
        try {
          await apiClient(`/catalog/products/${productId}/modifier-groups/${createdGroup.id}`, {
            method: 'POST',
          });
        } catch {
          // association might already exist or ignore
        }
      }

      onCreated(createdGroup);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao salvar grupo de complementos');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalForm
      open={open}
      onOpenChange={onOpenChange}
      title="Novo Grupo de Complementos"
      description="Configure escolhas, adicionais ou opções de personalização para este produto."
      maxWidth="lg"
      isLoading={saving}
      onSubmit={handleSubmit}
    >
      {error && (
        <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive font-medium">
          {error}
        </p>
      )}

      <div className="space-y-4">
        <div>
          <Label htmlFor="group-name" required>
            Nome do grupo
          </Label>
          <Input
            id="group-name"
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder="Ex: Ponto da carne, Molhos especiais, Adicionais"
            required
            minLength={2}
            maxLength={120}
          />
        </div>

        <div>
          <Label htmlFor="group-desc">Descrição / instrução (opcional)</Label>
          <Input
            id="group-desc"
            value={description}
            onChange={e => setDescription(e.target.value)}
            placeholder="Ex: Escolha até 2 opções de molho"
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
              onChange={e => setMinQuantity(e.target.value)}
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
              onChange={e => setMaxQuantity(e.target.value)}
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
              onChange={e => setFreeQuantity(e.target.value)}
              required
            />
          </div>
          <div>
            <Label htmlFor="group-per-option">Máx p/ opção</Label>
            <Input
              id="group-per-option"
              type="number"
              min="1"
              max="100"
              value={maxPerOption}
              onChange={e => setMaxPerOption(e.target.value)}
              required
            />
          </div>
        </div>

        {/* Options List */}
        <div className="border-t border-border pt-4">
          <div className="flex items-center justify-between mb-2">
            <div>
              <p className="text-sm font-semibold">Opções do Grupo</p>
              <p className="text-xs text-muted-foreground">Cadastre os itens selecionáveis e valores adicionais.</p>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={handleAddOption} className="gap-1.5">
              <Plus className="h-4 w-4" />
              Opção
            </Button>
          </div>

          <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
            {options.map((opt, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <Input
                  placeholder="Nome da opção (Ex: Bacon extra)"
                  value={opt.name}
                  onChange={e => handleOptionChange(idx, 'name', e.target.value)}
                  className="flex-1"
                />
                <div className="w-32">
                  <Input
                    placeholder="R$ 0,00"
                    value={opt.price}
                    onChange={e => handleOptionChange(idx, 'price', e.target.value)}
                  />
                </div>
                {options.length > 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => handleRemoveOption(idx)}
                    className="text-muted-foreground hover:text-destructive p-2 h-9 w-9 shrink-0"
                    aria-label="Remover opção"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </ModalForm>
  );
}


'use client';

import * as React from 'react';
import { Input, Label, ModalForm } from '@saas/ui';
import { apiClient } from '@/lib/api-client';
import { slugify } from '@saas/utils';

export interface CategoryModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (category: { id: string; name: string }) => void;
}

export function CategoryModal({ open, onOpenChange, onCreated }: CategoryModalProps) {
  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');

  React.useEffect(() => {
    if (open) {
      setName('');
      setDescription('');
      setError('');
    }
  }, [open]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;

    setSaving(true);
    setError('');

    try {
      const created = await apiClient<{ id: string; name: string }>('/catalog/categories', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          slug: slugify(name),
          description: description.trim() || null,
          position: 0,
          active: true,
        }),
      });

      onCreated(created);
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao criar categoria');
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalForm
      open={open}
      onOpenChange={onOpenChange}
      title="Nova Categoria"
      description="Crie uma categoria para organizar seus produtos no cardápio."
      maxWidth="md"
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
          <Label htmlFor="category-modal-name" required>
            Nome da categoria
          </Label>
          <Input
            id="category-modal-name"
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder="Ex: Hambúrgueres Artesanais, Bebidas, Sobremesas"
            required
            minLength={2}
            maxLength={120}
          />
        </div>

        <div>
          <Label htmlFor="category-modal-desc">Descrição (opcional)</Label>
          <Input
            id="category-modal-desc"
            value={description}
            onChange={e => setDescription(e.target.value)}
            placeholder="Ex: Opções preparadas no fogo com carne 100% bovina"
            maxLength={1000}
          />
        </div>
      </div>
    </ModalForm>
  );
}


'use client';

import * as React from 'react';
import { Layers, Package, Sparkles, Utensils } from 'lucide-react';
import { Input, Label, ModalForm } from '@saas/ui';
import type { CatalogCategoryOverviewItem, CategoryDefaultProductKind } from '@saas/contracts';
import { slugify } from '@saas/utils';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { apiClient } from '@/lib/api-client';

const KIND_OPTIONS: Array<{
  value: CategoryDefaultProductKind;
  title: string;
  subtitle: string;
  icon: typeof Package;
}> = [
  {
    value: 'simple',
    title: 'Produto tradicional',
    subtitle: 'Lanches, pratos, porções, bebidas e sobremesas',
    icon: Package,
  },
  {
    value: 'pizza',
    title: 'Pizza (inteira ou fracionada)',
    subtitle: 'Abre o configurador de tamanhos, divisões e matriz de sabores',
    icon: Utensils,
  },
  {
    value: 'combo',
    title: 'Combo promocional',
    subtitle: 'Abre o editor de combos com grupos fixos ou de escolha',
    icon: Layers,
  },
  {
    value: 'mixed',
    title: 'Categoria mista',
    subtitle: 'Pergunta qual tipo de item criar a cada novo cadastro',
    icon: Sparkles,
  },
];

export function CategoryEditorModal({
  open,
  onOpenChange,
  category,
  nextPosition = 0,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  category?: CatalogCategoryOverviewItem | null;
  nextPosition?: number;
  onSaved: (message?: string, savedId?: string) => void | Promise<void>;
}) {
  const { tenantId, storeId, assistedEdit } = useMerchantAdmin();
  const isAssistedEdit = Boolean(assistedEdit && assistedEdit.approvedByTenantUserId != null);

  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [position, setPosition] = React.useState(0);
  const [active, setActive] = React.useState(true);
  const [defaultKind, setDefaultKind] = React.useState<CategoryDefaultProductKind>('simple');
  const [saving, setSaving] = React.useState(false);
  const savingRef = React.useRef(false);
  const [error, setError] = React.useState('');
  const [dirty, setDirty] = React.useState(false);
  const submitKeyRef = React.useRef('');

  React.useEffect(() => {
    if (!open) {
      setDirty(false);
      setError('');
      savingRef.current = false;
      setSaving(false);
      return;
    }
    submitKeyRef.current =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : '';
    if (category) {
      setName(category.name);
      setDescription(category.description ?? '');
      setPosition(category.position);
      setActive(category.active);
      setDefaultKind(category.default_product_kind ?? 'simple');
    } else {
      setName('');
      setDescription('');
      setPosition(nextPosition);
      setActive(true);
      setDefaultKind('simple');
    }
    setDirty(false);
    setError('');
  }, [open, category, nextPosition]);

  const canClose = React.useCallback(() => {
    if (savingRef.current || saving) return false;
    if (dirty && !window.confirm('Descartar as alterações não salvas desta categoria?')) {
      return false;
    }
    return true;
  }, [saving, dirty]);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (savingRef.current) return;
    const trimmed = name.trim();
    if (trimmed.length < 2) {
      setError('Informe um nome de categoria com pelo menos 2 caracteres.');
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      const endpoint = category ? `/catalog/categories/${category.id}` : '/catalog/categories';
      const method = category ? 'PUT' : 'POST';
      const res = await apiClient<{ id?: string }>(endpoint, {
        tenantId,
        storeId,
        method,
        headers: submitKeyRef.current ? { 'x-idempotency-key': submitKeyRef.current } : undefined,
        body: JSON.stringify({
          name: trimmed,
          slug: slugify(trimmed),
          description: description.trim() ? description.trim() : null,
          position: Number(position) || 0,
          active,
          default_product_kind: defaultKind,
          ...(category?.updated_at ? { expectedUpdatedAt: category.updated_at } : {}),
        }),
      });
      submitKeyRef.current = '';
      setDirty(false);
      await onSaved(
        category ? `Categoria "${trimmed}" atualizada.` : `Categoria "${trimmed}" criada.`,
        res?.id ?? category?.id,
      );
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível salvar a categoria.');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <ModalForm
      open={open}
      onOpenChange={onOpenChange}
      title={category ? `Editar categoria: ${category.name}` : 'Nova categoria do cardápio'}
      description="Organize seus produtos e defina qual editor abrir por padrão nesta categoria."
      maxWidth="xl"
      isLoading={saving}
      disableDirtyGuard
      onBeforeClose={canClose}
      onSubmit={handleSubmit}
    >
      <div className="space-y-4">
        {error && (
          <p
            role="alert"
            className="rounded-xl border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
          >
            {error}
          </p>
        )}

        <div className="space-y-1.5">
          <Label htmlFor="cat-modal-name" required>
            Nome da categoria
          </Label>
          <Input
            id="cat-modal-name"
            placeholder="Ex.: Pizzas Artesanais, Hambúrgueres, Combos Família, Bebidas..."
            value={name}
            required
            minLength={2}
            maxLength={120}
            disabled={saving}
            onChange={(e) => {
              setName(e.target.value);
              setDirty(true);
            }}
          />
        </div>

        <div className="space-y-2">
          <Label>Tipo padrão de produto ao adicionar nesta categoria</Label>
          <div
            role="radiogroup"
            aria-label="Tipo padrão de produto da categoria"
            className="grid gap-2 sm:grid-cols-2"
          >
            {KIND_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const selected = defaultKind === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  disabled={saving}
                  onClick={() => {
                    setDefaultKind(opt.value);
                    setDirty(true);
                  }}
                  className={`flex items-start gap-2.5 rounded-xl border p-3 text-left transition-colors ${
                    selected
                      ? 'border-primary bg-primary/10 ring-1 ring-primary'
                      : 'border-border bg-background hover:bg-muted/40'
                  }`}
                >
                  <Icon
                    className={`mt-0.5 h-4 w-4 shrink-0 ${
                      selected ? 'text-primary' : 'text-muted-foreground'
                    }`}
                  />
                  <span className="min-w-0">
                    <strong className="block text-xs font-semibold text-foreground">
                      {opt.title}
                    </strong>
                    <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
                      {opt.subtitle}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
          <p className="text-[11px] text-muted-foreground">
            Esta configuração facilita novos cadastros e nunca altera o motor ou histórico de
            produtos já existentes.
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_130px]">
          <div className="space-y-1.5">
            <Label htmlFor="cat-modal-desc">Descrição opcional</Label>
            <Input
              id="cat-modal-desc"
              placeholder="Subtítulo exibido no cardápio digital"
              value={description}
              disabled={saving}
              onChange={(e) => {
                setDescription(e.target.value);
                setDirty(true);
              }}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="cat-modal-position">Ordem</Label>
            <Input
              id="cat-modal-position"
              type="number"
              min={0}
              max={1000000}
              value={position}
              disabled={saving}
              onChange={(e) => {
                setPosition(Number(e.target.value));
                setDirty(true);
              }}
            />
          </div>
        </div>

        <label className="flex items-center gap-2.5 rounded-xl border border-border bg-muted/20 px-3 py-2.5 text-sm">
          <input
            type="checkbox"
            checked={active}
            disabled={saving || (isAssistedEdit && Boolean(category))}
            onChange={(e) => {
              setActive(e.target.checked);
              setDirty(true);
            }}
          />
          <span>
            <strong className="font-medium text-foreground">Categoria ativa no cardápio</strong>
            {isAssistedEdit && category && (
              <span className="ml-1 text-xs text-muted-foreground">
                (alteração restrita ao lojista)
              </span>
            )}
          </span>
        </label>
      </div>
    </ModalForm>
  );
}

'use client';

import * as React from 'react';
import { CheckCircle2, Edit3, PauseCircle, PlayCircle, Plus, Search, Utensils } from 'lucide-react';
import { Badge, Button, Input, Label, ModalForm } from '@saas/ui';
import { Permissions } from '@saas/permissions';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { apiClient } from '@/lib/api-client';

export interface PizzaFlavorItem {
  id: string;
  name: string;
  description: string | null;
  active: boolean;
  position?: number;
  updated_at?: string;
  linked_pizzas_count?: number;
  linked_pizza_names?: string[];
}

function newUuid(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `00000000-0000-4000-8000-${Math.random().toString(16).slice(2, 14).padEnd(12, '0')}`;
}

export function PizzaFlavorsModal({
  open,
  onOpenChange,
  initialCreateMode = false,
  onChanged,
  onFlavorCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialCreateMode?: boolean;
  onChanged?: () => void | Promise<void>;
  onFlavorCreated?: (flavor: PizzaFlavorItem) => void;
}) {
  const { tenantId, storeId, can, assistedEdit } = useMerchantAdmin();
  const canManage = can(Permissions.CATALOG_COMMERCIAL_MANAGE) && !assistedEdit;

  const [flavors, setFlavors] = React.useState<PizzaFlavorItem[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const busyRef = React.useRef(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');

  const [search, setSearch] = React.useState('');
  const [statusFilter, setStatusFilter] = React.useState<'all' | 'active' | 'paused'>('all');

  // Form state (create or edit)
  const [formOpen, setFormOpen] = React.useState(false);
  const [editingFlavor, setEditingFlavor] = React.useState<PizzaFlavorItem | null>(null);
  const [draftId, setDraftId] = React.useState('');
  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [active, setActive] = React.useState(true);
  const [formDirty, setFormDirty] = React.useState(false);

  const loadFlavors = React.useCallback(async () => {
    if (!tenantId || !storeId) return;
    setLoading(true);
    setError('');
    try {
      const res = await apiClient<{ items: PizzaFlavorItem[] }>('/catalog/pizzas/flavors', {
        tenantId,
        storeId,
      });
      setFlavors(res.items ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível carregar os sabores.');
    } finally {
      setLoading(false);
    }
  }, [tenantId, storeId]);

  React.useEffect(() => {
    if (!open) {
      setFormOpen(false);
      setEditingFlavor(null);
      setFormDirty(false);
      setError('');
      setNotice('');
      return;
    }
    void loadFlavors();
    if (initialCreateMode && canManage) {
      setEditingFlavor(null);
      setDraftId(newUuid());
      setName('');
      setDescription('');
      setActive(true);
      setFormDirty(false);
      setFormOpen(true);
    }
  }, [open, initialCreateMode, canManage, loadFlavors]);

  function openCreateForm() {
    setEditingFlavor(null);
    setDraftId(newUuid());
    setName('');
    setDescription('');
    setActive(true);
    setFormDirty(false);
    setError('');
    setNotice('');
    setFormOpen(true);
  }

  function openEditForm(flavor: PizzaFlavorItem) {
    setEditingFlavor(flavor);
    setDraftId(flavor.id);
    setName(flavor.name);
    setDescription(flavor.description ?? '');
    setActive(flavor.active);
    setFormDirty(false);
    setError('');
    setNotice('');
    setFormOpen(true);
  }

  function closeForm() {
    if (busy) return;
    if (formDirty && !window.confirm('Descartar as alterações não salvas deste sabor?')) return;
    setFormOpen(false);
    setEditingFlavor(null);
    setFormDirty(false);
    setError('');
  }

  async function handleSaveFlavor(event?: React.FormEvent) {
    event?.preventDefault();
    if (busyRef.current || !canManage) return;
    const trimmed = name.trim();
    if (trimmed.length < 2) {
      setError('Informe um nome de sabor com pelo menos 2 caracteres.');
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const targetId = editingFlavor?.id ?? draftId;
      const saved = await apiClient<PizzaFlavorItem>(`/catalog/pizzas/flavors/${targetId}`, {
        tenantId,
        storeId,
        method: 'PUT',
        body: JSON.stringify({
          name: trimmed,
          description: description.trim() ? description.trim() : null,
          active,
          ...(editingFlavor?.updated_at ? { expectedUpdatedAt: editingFlavor.updated_at } : {}),
        }),
      });
      await loadFlavors();
      await onChanged?.();
      if (!editingFlavor) {
        onFlavorCreated?.(saved);
      }
      setFormDirty(false);
      setFormOpen(false);
      setEditingFlavor(null);
      setNotice(
        editingFlavor
          ? `Sabor "${trimmed}" atualizado.`
          : `Sabor "${trimmed}" criado na biblioteca.`,
      );
      if (initialCreateMode && !editingFlavor) {
        onOpenChange(false);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível salvar o sabor.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function handleToggleActive(flavor: PizzaFlavorItem) {
    if (busyRef.current || !canManage) return;
    const nextActive = !flavor.active;
    if (
      !nextActive &&
      (flavor.linked_pizzas_count ?? 0) > 0 &&
      !window.confirm(
        `Pausar "${flavor.name}" em todas as unidades? Ele deixará de aparecer para novas vendas nas ${flavor.linked_pizzas_count} pizza(s) vinculadas, mas continuará salvo nos tamanhos e preços.`,
      )
    ) {
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await apiClient(`/catalog/pizzas/flavors/${flavor.id}`, {
        tenantId,
        storeId,
        method: 'PUT',
        body: JSON.stringify({
          name: flavor.name,
          description: flavor.description,
          active: nextActive,
          ...(flavor.updated_at ? { expectedUpdatedAt: flavor.updated_at } : {}),
        }),
      });
      await loadFlavors();
      await onChanged?.();
      setNotice(
        nextActive
          ? `Sabor "${flavor.name}" reativado para venda.`
          : `Sabor "${flavor.name}" pausado globalmente. Seus preços e vínculos foram preservados.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível alterar a situação do sabor.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const activeCount = flavors.filter((f) => f.active).length;
  const pausedCount = flavors.length - activeCount;
  const normalizedSearch = search.trim().toLowerCase();

  const filteredFlavors = React.useMemo(() => {
    return flavors.filter((f) => {
      if (statusFilter === 'active' && !f.active) return false;
      if (statusFilter === 'paused' && f.active) return false;
      if (normalizedSearch) {
        const hay = `${f.name} ${f.description ?? ''} ${(f.linked_pizza_names ?? []).join(' ')}`.toLowerCase();
        if (!hay.includes(normalizedSearch)) return false;
      }
      return true;
    });
  }, [flavors, statusFilter, normalizedSearch]);

  const canCloseModal = React.useCallback(() => {
    if (busy) return false;
    if (formOpen && formDirty && !window.confirm('Descartar as alterações não salvas deste sabor?')) {
      return false;
    }
    return true;
  }, [busy, formOpen, formDirty]);

  return (
    <ModalForm
      open={open}
      onOpenChange={onOpenChange}
      title="Biblioteca de sabores de pizza"
      description="Cadastre sabores reutilizáveis com seus ingredientes. Pausar um sabor preserva preços e vínculos nas pizzas."
      maxWidth="4xl"
      hideFooter
      disableDirtyGuard
      onBeforeClose={canCloseModal}
      onSubmit={handleSaveFlavor}
    >
      <div className="min-w-0 space-y-4">
        <div className="rounded-xl border border-border bg-muted/30 px-3.5 py-2.5 text-xs text-muted-foreground">
          <strong className="text-foreground">Escopo global da empresa:</strong> os sabores desta
          biblioteca podem ser usados em várias pizzas. Pausar um sabor aqui retira-o de novas
          vendas em todas as unidades; para pausar apenas na loja atual, use a aba{' '}
          <strong className="text-foreground">Disponibilidade e preços</strong> dentro da pizza.
        </div>

        {error && (
          <p
            role="alert"
            className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm font-medium text-destructive"
          >
            {error}
          </p>
        )}
        {notice && (
          <p
            role="status"
            className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm font-medium text-emerald-700 dark:text-emerald-300"
          >
            {notice}
          </p>
        )}

        {formOpen ? (
          <div
            className="space-y-4 rounded-2xl border border-primary/30 bg-card p-4 shadow-sm"
          >
            <div className="flex items-center justify-between gap-2 border-b border-border pb-3">
              <div>
                <h3 className="text-base font-semibold text-foreground">
                  {editingFlavor ? `Editar sabor: ${editingFlavor.name}` : 'Novo sabor de pizza'}
                </h3>
                <p className="text-xs text-muted-foreground">
                  Informe o nome comercial e os ingredientes que aparecerão para o cliente no cardápio.
                </p>
              </div>
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={closeForm}>
                Cancelar
              </Button>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="pizza-flavor-name" required>
                Nome do sabor
              </Label>
              <Input
                id="pizza-flavor-name"
                aria-label="Nome do sabor"
                placeholder="Ex.: Frango com Catupiry, Calabresa Artesanal, Marguerita..."
                value={name}
                disabled={busy}
                required
                minLength={2}
                maxLength={120}
                onChange={(e) => {
                  setName(e.target.value);
                  setFormDirty(true);
                }}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="pizza-flavor-description">
                Descrição e ingredientes
              </Label>
              <textarea
                id="pizza-flavor-description"
                className="min-h-[84px] w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                placeholder="Ex.: Molho de tomate pelati, mussarela, frango desfiado temperado, requeijão tipo Catupiry original e orégano."
                maxLength={2000}
                disabled={busy}
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                  setFormDirty(true);
                }}
              />
              <p className="text-xs text-muted-foreground">
                Aparece nos cards de escolha de sabores do cardápio digital e ajuda na busca por ingredientes.
              </p>
            </div>

            <label className="flex items-center gap-2.5 rounded-lg border border-border bg-muted/20 px-3 py-2.5 text-sm">
              <input
                type="checkbox"
                checked={active}
                disabled={busy}
                onChange={(e) => {
                  setActive(e.target.checked);
                  setFormDirty(true);
                }}
              />
              <span>
                <strong className="font-medium text-foreground">Disponível para venda</strong>
                <span className="block text-xs text-muted-foreground">
                  Desmarque para cadastrar ou manter o sabor pausado sem apagar seus preços nas pizzas.
                </span>
              </span>
            </label>

            <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
              <Button type="button" variant="outline" disabled={busy} onClick={closeForm}>
                Cancelar
              </Button>
              <Button type="button" disabled={busy} onClick={() => void handleSaveFlavor()}>
                {busy ? 'Salvando...' : editingFlavor ? 'Salvar alterações' : 'Criar sabor'}
              </Button>
            </div>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative min-w-[200px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  aria-label="Buscar sabor na biblioteca"
                  placeholder="Buscar sabor, ingrediente ou pizza vinculada..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="h-9 pl-9 text-sm"
                />
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ['all', `Todos (${flavors.length})`],
                    ['active', `Ativos (${activeCount})`],
                    ['paused', `Pausados (${pausedCount})`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setStatusFilter(key)}
                    className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                      statusFilter === key
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-background text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {canManage && (
                <Button type="button" size="sm" onClick={openCreateForm} className="gap-1.5">
                  <Plus className="h-4 w-4" />
                  Novo sabor
                </Button>
              )}
            </div>

            {loading ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                Carregando biblioteca de sabores...
              </p>
            ) : filteredFlavors.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-border px-6 py-10 text-center">
                <Utensils className="mx-auto h-8 w-8 text-muted-foreground" />
                <p className="mt-2 text-sm font-semibold text-foreground">
                  {flavors.length === 0
                    ? 'Nenhum sabor cadastrado ainda'
                    : 'Nenhum sabor corresponde aos filtros'}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {flavors.length === 0
                    ? 'Crie seus sabores tradicionais, especiais e doces para vinculá-los rapidamente às suas pizzas.'
                    : 'Limpe a busca ou altere o filtro de situação.'}
                </p>
                {flavors.length === 0 && canManage && (
                  <Button type="button" size="sm" className="mt-4 gap-1.5" onClick={openCreateForm}>
                    <Plus className="h-4 w-4" />
                    Criar primeiro sabor
                  </Button>
                )}
              </div>
            ) : (
              <div className="max-h-[55dvh] divide-y divide-border overflow-y-auto rounded-2xl border border-border bg-card">
                {filteredFlavors.map((flavor) => {
                  const linkedCount = flavor.linked_pizzas_count ?? 0;
                  const linkedNames = flavor.linked_pizza_names ?? [];
                  return (
                    <div
                      key={flavor.id}
                      className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-foreground">
                            {flavor.name}
                          </span>
                          {flavor.active ? (
                            <Badge variant="default" className="gap-1 text-[11px]">
                              <CheckCircle2 className="h-3 w-3" />
                              Ativo
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="gap-1 border-amber-500/40 bg-amber-500/10 text-[11px] text-amber-700 dark:text-amber-300">
                              <PauseCircle className="h-3 w-3" />
                              Pausado
                            </Badge>
                          )}
                          <span className="text-xs text-muted-foreground">
                            {linkedCount === 0
                              ? 'Não vinculado a pizzas'
                              : `Em ${linkedCount} ${linkedCount === 1 ? 'pizza' : 'pizzas'}${
                                  linkedNames.length > 0
                                    ? ` (${linkedNames.slice(0, 2).join(', ')}${
                                        linkedNames.length > 2 ? '…' : ''
                                      })`
                                    : ''
                                }`}
                          </span>
                        </div>
                        {flavor.description ? (
                          <p className="line-clamp-2 text-xs text-muted-foreground">
                            {flavor.description}
                          </p>
                        ) : (
                          <p className="text-xs italic text-muted-foreground/75">
                            Sem ingredientes descritos
                          </p>
                        )}
                      </div>

                      {canManage && (
                        <div className="flex shrink-0 items-center gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={busy}
                            aria-label={`Editar sabor ${flavor.name}`}
                            onClick={() => openEditForm(flavor)}
                            className="gap-1.5"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                            Editar
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={busy}
                            aria-label={`${flavor.active ? 'Pausar' : 'Reativar'} sabor ${flavor.name}`}
                            onClick={() => void handleToggleActive(flavor)}
                            className="gap-1.5"
                          >
                            {flavor.active ? (
                              <>
                                <PauseCircle className="h-3.5 w-3.5 text-amber-600" />
                                Pausar
                              </>
                            ) : (
                              <>
                                <PlayCircle className="h-3.5 w-3.5 text-emerald-600" />
                                Reativar
                              </>
                            )}
                          </Button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex justify-end border-t border-border pt-3">
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => onOpenChange(false)}
              >
                Fechar
              </Button>
            </div>
          </>
        )}
      </div>
    </ModalForm>
  );
}

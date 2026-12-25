'use client';

import * as React from 'react';
import { Badge, Button, Input, Label, ModalForm } from '@saas/ui';
import type { ModifierGroupOverviewItem } from '@saas/contracts';
import {
  ArrowDown,
  ArrowUp,
  Plus,
  ShoppingBag,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { ModifierGroupModal } from './modifier-group-modal';
import { ProductModifierRulesModal } from '../catalog/product-modifier-rules-modal';
import { apiClient } from '@/lib/api-client';

export interface ModifierGroupSummary {
  id: string;
  name: string;
  min_quantity: number;
  max_quantity: number;
  free_quantity: number;
  max_per_option: number;
  active: boolean;
  optionsCount?: number;
  /** Campos enriquecidos quando o produto já existe no servidor */
  overview?: ModifierGroupOverviewItem;
}

export interface SectionModifiersProps {
  productId?: string;
  productName?: string;
  tenantId?: string;
  storeId?: string;
  associatedGroups: ModifierGroupSummary[];
  allTenantGroups: ModifierGroupSummary[];
  onAssociatedChange: (groups: ModifierGroupSummary[]) => void;
  onGroupCreated: (group: ModifierGroupSummary) => void;
  onRefreshAssociated?: () => void | Promise<void>;
  disabled?: boolean;
}

export function SectionModifiers({
  productId,
  productName,
  tenantId,
  storeId,
  associatedGroups,
  allTenantGroups,
  onAssociatedChange,
  onGroupCreated,
  onRefreshAssociated,
  disabled,
}: SectionModifiersProps) {
  const [showCreateModal, setShowCreateModal] = React.useState(false);
  const [showAttachModal, setShowAttachModal] = React.useState(false);
  const [selectedGroupId, setSelectedGroupId] = React.useState('');
  const [customizeOnAttach, setCustomizeOnAttach] = React.useState(false);
  const [attachDisplayName, setAttachDisplayName] = React.useState('');
  const [attachMin, setAttachMin] = React.useState('');
  const [attachMax, setAttachMax] = React.useState('');
  const [attachFree, setAttachFree] = React.useState('');
  const [attachMaxPerOpt, setAttachMaxPerOpt] = React.useState('');
  const [attaching, setAttaching] = React.useState(false);
  const [reordering, setReordering] = React.useState(false);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [rulesModalGroup, setRulesModalGroup] =
    React.useState<ModifierGroupOverviewItem | null>(null);

  const availableToAttach = allTenantGroups.filter(
    (tg) => !associatedGroups.some((ag) => ag.id === tg.id),
  );
  const selectedAttachGroup = availableToAttach.find((g) => g.id === selectedGroupId) ?? null;

  function resetAttachForm(nextGroupId: string) {
    setSelectedGroupId(nextGroupId);
    setCustomizeOnAttach(false);
    setAttachDisplayName('');
    setAttachMin('');
    setAttachMax('');
    setAttachFree('');
    setAttachMaxPerOpt('');
    setError('');
  }

  async function handleAttachGroup(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedGroupId) return;

    const groupToAttach = allTenantGroups.find((g) => g.id === selectedGroupId);
    if (!groupToAttach) return;

    let initialRules: Record<string, unknown> | undefined;
    if (customizeOnAttach) {
      const parseOpt = (raw: string) => {
        const t = raw.trim();
        if (!t) return null;
        const n = Number(t);
        return Number.isInteger(n) ? n : NaN;
      };
      const pMin = parseOpt(attachMin);
      const pMax = parseOpt(attachMax);
      const pFree = parseOpt(attachFree);
      const pPerOpt = parseOpt(attachMaxPerOpt);
      if (
        Number.isNaN(pMin) ||
        Number.isNaN(pMax) ||
        Number.isNaN(pFree) ||
        Number.isNaN(pPerOpt)
      ) {
        setError('Informe apenas números inteiros válidos nos limites.');
        return;
      }
      const effMin = pMin ?? groupToAttach.min_quantity;
      const effMax = pMax ?? groupToAttach.max_quantity;
      const effFree = pFree ?? groupToAttach.free_quantity;
      const effPerOpt = pPerOpt ?? groupToAttach.max_per_option;
      if (effMax < 1 || effMin < 0 || effFree < 0 || effPerOpt < 1) {
        setError('Os limites devem ser válidos (máximo e repetição a partir de 1).');
        return;
      }
      if (effMin > effMax || effFree > effMax || effPerOpt > effMax) {
        setError(
          'Mínimo, grátis e repetição por item não podem ser maiores que o máximo de escolhas.',
        );
        return;
      }
      const trimmedTitle = attachDisplayName.trim();
      if (trimmedTitle.length === 1) {
        setError('O título personalizado precisa ter pelo menos 2 caracteres.');
        return;
      }
      initialRules = {
        ...(trimmedTitle.length >= 2 ? { display_name: trimmedTitle } : {}),
        ...(pMin !== null ? { min_quantity: pMin } : {}),
        ...(pMax !== null ? { max_quantity: pMax } : {}),
        ...(pFree !== null ? { free_quantity: pFree } : {}),
        ...(pPerOpt !== null ? { max_per_option: pPerOpt } : {}),
      };
      if (Object.keys(initialRules).length === 0) {
        initialRules = undefined;
      }
    }

    setAttaching(true);
    setError('');
    setNotice('');

    try {
      if (productId) {
        await apiClient(`/catalog/products/${productId}/modifier-groups/${selectedGroupId}`, {
          method: 'POST',
          tenantId,
          storeId,
          ...(initialRules ? { body: JSON.stringify(initialRules) } : {}),
        });
        if (onRefreshAssociated) {
          await onRefreshAssociated();
        } else {
          onAssociatedChange([...associatedGroups, groupToAttach]);
        }
      } else {
        onAssociatedChange([...associatedGroups, groupToAttach]);
      }

      setNotice(
        initialRules
          ? `Grupo "${groupToAttach.name}" associado com regras personalizadas para este produto.`
          : `Grupo "${groupToAttach.name}" associado usando o padrão da lista.`,
      );
      setShowAttachModal(false);
      resetAttachForm('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao associar grupo');
    } finally {
      setAttaching(false);
    }
  }

  async function handleDetachGroup(groupId: string) {
    if (!confirm('Desvincular este grupo de complementos do produto?')) return;
    setNotice('');
    try {
      if (productId) {
        await apiClient(`/catalog/products/${productId}/modifier-groups/${groupId}`, {
          method: 'DELETE',
          tenantId,
          storeId,
        });
      }
      onAssociatedChange(associatedGroups.filter((g) => g.id !== groupId));
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Falha ao desvincular grupo');
    }
  }

  async function handleMoveGroup(index: number, direction: -1 | 1) {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= associatedGroups.length || reordering) return;
    const reordered = [...associatedGroups];
    const [moved] = reordered.splice(index, 1);
    if (!moved) return;
    reordered.splice(targetIndex, 0, moved);
    onAssociatedChange(reordered);

    if (!productId) return;
    setReordering(true);
    try {
      await apiClient(`/catalog/products/${productId}/modifier-groups/reorder`, {
        method: 'PUT',
        tenantId,
        storeId,
        body: JSON.stringify({ groupIds: reordered.map((g) => g.id) }),
      });
      setNotice('Ordem dos grupos atualizada para este produto.');
    } catch {
      if (onRefreshAssociated) await onRefreshAssociated();
    } finally {
      setReordering(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-foreground">Complementos e Opcionais</h2>
          <p className="text-sm text-muted-foreground">
            Reaproveite suas listas de complementos e personalize limites, grátis ou preços somente para este produto.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {availableToAttach.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                resetAttachForm(availableToAttach[0]?.id || '');
                setShowAttachModal(true);
              }}
              disabled={disabled}
              className="gap-1.5"
            >
              <ShoppingBag className="h-4 w-4" />
              Associar existente
            </Button>
          )}

          <Button
            type="button"
            size="sm"
            onClick={() => setShowCreateModal(true)}
            disabled={disabled}
            className="gap-1.5"
          >
            <Plus className="h-4 w-4" />
            Novo grupo
          </Button>
        </div>
      </div>

      {notice && (
        <p
          role="status"
          className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300"
        >
          {notice}
        </p>
      )}

      {/* Associated Groups List */}
      {associatedGroups.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-8 text-center bg-muted/20">
          <p className="text-sm font-medium text-foreground">Nenhum complemento associado</p>
          <p className="text-xs text-muted-foreground mt-1 mb-4">
            Complementos são opcionais. Se este produto tiver acompanhamentos, bordas, molhos ou adicionais, associe um grupo existente ou crie um novo.
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            {availableToAttach.length > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  resetAttachForm(availableToAttach[0]?.id || '');
                  setShowAttachModal(true);
                }}
                className="gap-1.5"
              >
                <ShoppingBag className="h-4 w-4" />
                Associar lista existente
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShowCreateModal(true)}
              className="gap-1.5"
            >
              <Plus className="h-4 w-4" />
              Criar grupo de complementos
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {!productId && (
            <p className="rounded-xl border border-border bg-muted/30 px-3.5 py-2 text-xs text-muted-foreground">
              Salve o rascunho do produto para liberar a personalização individual de limites, grátis e preços por item.
            </p>
          )}
          <div className="grid gap-3">
            {associatedGroups.map((group, idx) => {
              const ov = group.overview;
              const isCustom = Boolean(ov?.has_custom_rules);
              const originalName = ov?.default_name && ov.default_name !== group.name ? ov.default_name : null;
              const isLinkPaused = ov?.link_active === false;

              return (
                <div
                  key={group.id}
                  className={`flex flex-col gap-3 rounded-xl border p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between ${
                    isCustom
                      ? 'border-primary/40 bg-primary/[0.03]'
                      : 'border-border bg-card'
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-foreground text-sm">
                        {group.name}
                      </span>
                      {group.min_quantity > 0 ? (
                        <Badge variant="default" className="text-[10px]">
                          Obrigatório ({group.min_quantity} a {group.max_quantity})
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-[10px]">
                          Opcional (até {group.max_quantity})
                        </Badge>
                      )}
                      {isCustom ? (
                        <Badge variant="default" className="bg-primary/90 text-[10px]">
                          Personalizado neste produto
                        </Badge>
                      ) : (
                        <Badge variant="secondary" className="text-[10px]">
                          Padrão da lista
                        </Badge>
                      )}
                      {isLinkPaused && (
                        <Badge
                          variant="outline"
                          className="border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-700 dark:text-amber-300"
                        >
                          Oculto neste produto
                        </Badge>
                      )}
                    </div>

                    {originalName && (
                      <p className="text-[11px] text-muted-foreground">
                        Lista original: <strong className="text-foreground">{originalName}</strong>
                      </p>
                    )}

                    <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                      {group.free_quantity > 0 && (
                        <span className="font-medium text-emerald-700 dark:text-emerald-400">
                          {group.free_quantity} grátis
                        </span>
                      )}
                      <span>
                        {group.max_per_option > 1
                          ? `Pode repetir até ${group.max_per_option}× o mesmo item`
                          : 'Cada item 1 vez'}
                      </span>
                      {typeof ov?.options_count === 'number' && (
                        <span>
                          {ov.active_options_count}/{ov.options_count} opções ativas
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {productId && ov && (
                      <Button
                        type="button"
                        variant={isCustom ? 'primary' : 'outline'}
                        size="sm"
                        disabled={disabled}
                        onClick={() => setRulesModalGroup(ov)}
                        className="h-8 gap-1.5 text-xs"
                      >
                        <SlidersHorizontal className="h-3.5 w-3.5" />
                        Personalizar neste produto
                      </Button>
                    )}

                    {associatedGroups.length > 1 && (
                      <div className="flex items-center rounded-md border border-border bg-background">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={disabled || reordering || idx === 0}
                          onClick={() => void handleMoveGroup(idx, -1)}
                          className="h-8 w-7 p-0 text-muted-foreground hover:text-foreground"
                          aria-label={`Subir ${group.name}`}
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={disabled || reordering || idx === associatedGroups.length - 1}
                          onClick={() => void handleMoveGroup(idx, 1)}
                          className="h-8 w-7 p-0 text-muted-foreground hover:text-foreground"
                          aria-label={`Descer ${group.name}`}
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    )}

                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => void handleDetachGroup(group.id)}
                      disabled={disabled}
                      className="text-muted-foreground hover:text-destructive h-8 w-8 p-0"
                      aria-label={`Desvincular ${group.name}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Modal to attach an existing group (with optional per-product rules right away) */}
      <ModalForm
        open={showAttachModal}
        onOpenChange={setShowAttachModal}
        title="Associar lista de complementos"
        description="Escolha uma lista já cadastrada e decida se este produto usa o padrão ou regras próprias."
        maxWidth="md"
        isLoading={attaching}
        submitLabel="Associar a este produto"
        onSubmit={handleAttachGroup}
      >
        {error && (
          <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive font-medium">
            {error}
          </p>
        )}

        <div className="space-y-4">
          <div>
            <Label htmlFor="attach-group-select" required>
              Lista de complementos
            </Label>
            <select
              id="attach-group-select"
              value={selectedGroupId}
              onChange={(e) => setSelectedGroupId(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              required
            >
              {availableToAttach.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name} ({g.min_quantity > 0 ? `Obrigatório ${g.min_quantity}–${g.max_quantity}` : `Opcional até ${g.max_quantity}`})
                </option>
              ))}
            </select>
          </div>

          {productId && selectedAttachGroup && (
            <div className="space-y-3 rounded-xl border border-border bg-muted/20 p-3.5">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setCustomizeOnAttach(false)}
                  className={`flex-1 rounded-lg border px-3 py-2 text-left text-xs transition ${
                    !customizeOnAttach
                      ? 'border-primary bg-primary/10 font-semibold text-foreground'
                      : 'border-border bg-background text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <div>Usar padrão da lista</div>
                  <div className="mt-0.5 text-[11px] font-normal text-muted-foreground">
                    {selectedAttachGroup.min_quantity > 0
                      ? `Obrigatório (${selectedAttachGroup.min_quantity} a ${selectedAttachGroup.max_quantity})`
                      : `Opcional (até ${selectedAttachGroup.max_quantity})`}
                    {selectedAttachGroup.free_quantity > 0
                      ? ` · ${selectedAttachGroup.free_quantity} grátis`
                      : ''}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setCustomizeOnAttach(true)}
                  className={`flex-1 rounded-lg border px-3 py-2 text-left text-xs transition ${
                    customizeOnAttach
                      ? 'border-primary bg-primary/10 font-semibold text-foreground'
                      : 'border-border bg-background text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <div>Personalizar só neste produto</div>
                  <div className="mt-0.5 text-[11px] font-normal text-muted-foreground">
                    Definir título, limite ou grátis diferentes aqui
                  </div>
                </button>
              </div>

              {customizeOnAttach && (
                <div className="space-y-3 pt-1">
                  <div>
                    <Label htmlFor="attach-display-name" className="text-xs">
                      Título exibido neste produto (opcional)
                    </Label>
                    <Input
                      id="attach-display-name"
                      placeholder={`Padrão: ${selectedAttachGroup.name}`}
                      value={attachDisplayName}
                      onChange={(e) => setAttachDisplayName(e.target.value)}
                      maxLength={120}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    <div>
                      <Label htmlFor="attach-min" className="text-xs">Mínimo</Label>
                      <Input
                        id="attach-min"
                        type="number"
                        min={0}
                        max={100}
                        placeholder={String(selectedAttachGroup.min_quantity)}
                        value={attachMin}
                        onChange={(e) => setAttachMin(e.target.value)}
                      />
                    </div>
                    <div>
                      <Label htmlFor="attach-max" className="text-xs">Máximo</Label>
                      <Input
                        id="attach-max"
                        type="number"
                        min={1}
                        max={100}
                        placeholder={String(selectedAttachGroup.max_quantity)}
                        value={attachMax}
                        onChange={(e) => setAttachMax(e.target.value)}
                      />
                    </div>
                    <div>
                      <Label htmlFor="attach-free" className="text-xs">Grátis</Label>
                      <Input
                        id="attach-free"
                        type="number"
                        min={0}
                        max={100}
                        placeholder={String(selectedAttachGroup.free_quantity)}
                        value={attachFree}
                        onChange={(e) => setAttachFree(e.target.value)}
                      />
                    </div>
                    <div>
                      <Label htmlFor="attach-per-opt" className="text-xs">Repetição</Label>
                      <Input
                        id="attach-per-opt"
                        type="number"
                        min={1}
                        max={100}
                        placeholder={String(selectedAttachGroup.max_per_option)}
                        value={attachMaxPerOpt}
                        onChange={(e) => setAttachMaxPerOpt(e.target.value)}
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </ModalForm>

      {/* Modal to create a new group in context */}
      <ModifierGroupModal
        open={showCreateModal}
        onOpenChange={setShowCreateModal}
        productId={productId}
        onCreated={async (created) => {
          const newSummary: ModifierGroupSummary = {
            id: created.id,
            name: created.name,
            min_quantity: 0,
            max_quantity: 1,
            free_quantity: 0,
            max_per_option: 1,
            active: true,
          };
          onGroupCreated(newSummary);
          if (productId && onRefreshAssociated) {
            await onRefreshAssociated();
          } else {
            onAssociatedChange([...associatedGroups, newSummary]);
          }
        }}
      />

      {/* Modal to customize rules for this product */}
      {productId && (
        <ProductModifierRulesModal
          open={Boolean(rulesModalGroup)}
          onOpenChange={(open) => {
            if (!open) setRulesModalGroup(null);
          }}
          productId={productId}
          productName={productName || 'este produto'}
          group={rulesModalGroup}
          tenantId={tenantId}
          storeId={storeId}
          onSaved={async () => {
            if (onRefreshAssociated) await onRefreshAssociated();
            setNotice(
              `Regras atualizadas somente para "${productName || 'este produto'}". A lista compartilhada não foi alterada.`,
            );
          }}
        />
      )}
    </div>
  );
}

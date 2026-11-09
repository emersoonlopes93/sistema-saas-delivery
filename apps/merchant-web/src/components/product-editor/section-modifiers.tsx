'use client';

import * as React from 'react';
import { Button, Label, ModalForm } from '@saas/ui';
import { Plus, ShoppingBag, Trash2 } from 'lucide-react';
import { ModifierGroupModal } from './modifier-group-modal';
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
}

export interface SectionModifiersProps {
  productId?: string;
  associatedGroups: ModifierGroupSummary[];
  allTenantGroups: ModifierGroupSummary[];
  onAssociatedChange: (groups: ModifierGroupSummary[]) => void;
  onGroupCreated: (group: ModifierGroupSummary) => void;
  disabled?: boolean;
}

export function SectionModifiers({
  productId,
  associatedGroups,
  allTenantGroups,
  onAssociatedChange,
  onGroupCreated,
  disabled,
}: SectionModifiersProps) {
  const [showCreateModal, setShowCreateModal] = React.useState(false);
  const [showAttachModal, setShowAttachModal] = React.useState(false);
  const [selectedGroupId, setSelectedGroupId] = React.useState('');
  const [attaching, setAttaching] = React.useState(false);
  const [error, setError] = React.useState('');

  const availableToAttach = allTenantGroups.filter(
    tg => !associatedGroups.some(ag => ag.id === tg.id)
  );

  async function handleAttachGroup(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedGroupId) return;

    const groupToAttach = allTenantGroups.find(g => g.id === selectedGroupId);
    if (!groupToAttach) return;

    setAttaching(true);
    setError('');

    try {
      if (productId) {
        await apiClient(`/catalog/products/${productId}/modifier-groups/${selectedGroupId}`, {
          method: 'POST',
        });
      }

      onAssociatedChange([...associatedGroups, groupToAttach]);
      setShowAttachModal(false);
      setSelectedGroupId('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao associar grupo');
    } finally {
      setAttaching(false);
    }
  }

  async function handleDetachGroup(groupId: string) {
    if (!confirm('Desvincular este grupo de complementos do produto?')) return;

    try {
      if (productId) {
        await apiClient(`/catalog/products/${productId}/modifier-groups/${groupId}`, {
          method: 'DELETE',
        });
      }

      onAssociatedChange(associatedGroups.filter(g => g.id !== groupId));
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Falha ao desvincular grupo');
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-foreground">Complementos e Opcionais</h2>
          <p className="text-sm text-muted-foreground">
            Adicione etapas de personalização, como escolha de ponto da carne, molhos, bordas ou adicionais pagos.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {availableToAttach.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setSelectedGroupId(availableToAttach[0]?.id || '');
                setError('');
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

      {/* Associated Groups List */}
      {associatedGroups.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-8 text-center bg-muted/20">
          <p className="text-sm font-medium text-foreground">Nenhum complemento associado</p>
          <p className="text-xs text-muted-foreground mt-1 mb-4">
            Complementos são opcionais. Se este produto não tiver escolhas ou adicionais, você pode avançar para a próxima etapa.
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShowCreateModal(true)}
              className="gap-1.5"
            >
              <Plus className="h-4 w-4" />
              Criar grupo de adicionais
            </Button>
          </div>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {associatedGroups.map(group => (
            <div
              key={group.id}
              className="flex items-start justify-between rounded-xl border border-border bg-card p-4 shadow-sm"
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-foreground text-sm">{group.name}</span>
                  {group.min_quantity > 0 ? (
                    <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-bold text-primary uppercase tracking-wide">
                      Obrigatório
                    </span>
                  ) : (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground uppercase tracking-wide">
                      Opcional
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                  <span>Mín: {group.min_quantity}</span>
                  <span>Máx: {group.max_quantity}</span>
                  {group.free_quantity > 0 && <span>Grátis: {group.free_quantity}</span>}
                  <span>Limite por item: {group.max_per_option}</span>
                </div>
              </div>

              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => handleDetachGroup(group.id)}
                disabled={disabled}
                className="text-muted-foreground hover:text-destructive h-8 w-8 p-0"
                aria-label={`Desvincular ${group.name}`}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
        </div>
      )}

      {/* Modal to attach an existing group */}
      <ModalForm
        open={showAttachModal}
        onOpenChange={setShowAttachModal}
        title="Associar Grupo de Complementos"
        description="Selecione um grupo de complementos já cadastrado no catálogo desta empresa."
        maxWidth="md"
        isLoading={attaching}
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
              Grupo de complementos
            </Label>
            <select
              id="attach-group-select"
              value={selectedGroupId}
              onChange={e => setSelectedGroupId(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              required
            >
              {availableToAttach.map(g => (
                <option key={g.id} value={g.id}>
                  {g.name} (Mín: {g.min_quantity}, Máx: {g.max_quantity})
                </option>
              ))}
            </select>
          </div>
        </div>
      </ModalForm>

      {/* Modal to create a new group in context */}
      <ModifierGroupModal
        open={showCreateModal}
        onOpenChange={setShowCreateModal}
        productId={productId}
        onCreated={created => {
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
          onAssociatedChange([...associatedGroups, newSummary]);
        }}
      />
    </div>
  );
}


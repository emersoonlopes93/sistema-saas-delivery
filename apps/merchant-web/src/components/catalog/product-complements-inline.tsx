'use client';

import * as React from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Check,
  ExternalLink,
  PauseCircle,
  PlayCircle,
  Plus,
  Share2,
  SlidersHorizontal,
} from 'lucide-react';
import { Badge, Button, Input } from '@saas/ui';
import { Permissions } from '@saas/permissions';
import type { ModifierGroupOverviewItem, ProductComplementsResponse } from '@saas/contracts';
import { formatCurrencyCentsBRL, parseBrlReaisToCents } from '@saas/utils';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { apiClient } from '@/lib/api-client';
import { ProductModifierRulesModal } from './product-modifier-rules-modal';

function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2).replace('.', ',');
}

export function ProductComplementsInline({
  productId,
  productName,
  onOpenAdvancedComplements,
  onChanged,
}: {
  productId: string;
  productName: string;
  onOpenAdvancedComplements?: () => void;
  onChanged?: () => void | Promise<void>;
}) {
  const { tenantId, storeId, can, assistedEdit } = useMerchantAdmin();
  const canEditModifiers = can(Permissions.CATALOG_MANAGE_MODIFIERS);
  const isAssistedEdit = Boolean(assistedEdit && assistedEdit.approvedByTenantUserId != null);

  const [data, setData] = React.useState<ProductComplementsResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [notice, setNotice] = React.useState('');
  const [busyKey, setBusyKey] = React.useState<string | null>(null);

  // Price drafts per option id
  const [priceDrafts, setPriceDrafts] = React.useState<Record<string, string>>({});
  // Quick add option per group id
  const [addingToGroupId, setAddingToGroupId] = React.useState<string | null>(null);
  const [newOptionName, setNewOptionName] = React.useState('');
  const [newOptionPrice, setNewOptionPrice] = React.useState('0,00');
  // Confirmation modal for global edits on shared groups
  const [confirmGlobalAction, setConfirmGlobalAction] = React.useState<{
    group: ProductComplementsResponse['groups'][number];
    option: NonNullable<ProductComplementsResponse['groups'][number]['options']>[number];
    action: 'toggle' | 'price';
  } | null>(null);

  const loadComplements = React.useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await apiClient<ProductComplementsResponse>(
        `/catalog/products/${productId}/complements`,
        { tenantId, storeId },
      );
      setData(res);
      const drafts: Record<string, string> = {};
      for (const g of res.groups) {
        for (const opt of g.options ?? []) {
          drafts[opt.id] = centsToInput(opt.price_cents);
        }
      }
      setPriceDrafts(drafts);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível carregar os complementos deste produto.',
      );
    } finally {
      setLoading(false);
    }
  }, [productId, tenantId, storeId]);

  React.useEffect(() => {
    void loadComplements();
  }, [loadComplements]);

  const [rulesModalGroup, setRulesModalGroup] = React.useState<ModifierGroupOverviewItem | null>(null);

  async function executeSaveOptionPrice(
    group: ProductComplementsResponse['groups'][number],
    option: NonNullable<ProductComplementsResponse['groups'][number]['options']>[number],
  ) {
    if (busyKey || !canEditModifiers) return;
    const raw = priceDrafts[option.id] ?? centsToInput(option.price_cents);
    const parsed = parseBrlReaisToCents(raw);
    if (!parsed.ok || parsed.cents == null) {
      setError(`Informe um preço válido em reais para "${option.name}".`);
      return;
    }
    setBusyKey(`price:${option.id}`);
    setError('');
    setNotice('');
    try {
      await apiClient(`/catalog/modifier-options/${option.id}`, {
        tenantId,
        storeId,
        method: 'PUT',
        body: JSON.stringify({
          name: option.name,
          description: option.description,
          price_cents: parsed.cents,
          max_quantity: option.max_quantity,
          position: option.position,
          active: option.active,
          ...(option.updated_at ? { expectedUpdatedAt: option.updated_at } : {}),
        }),
      });
      await loadComplements();
      await onChanged?.();
      setNotice(
        group.is_shared
          ? `Preço de "${option.name}" atualizado para ${formatCurrencyCentsBRL(parsed.cents)} em todos os ${group.linked_products_count} produtos que usam o grupo "${group.name}".`
          : `Preço de "${option.name}" atualizado para ${formatCurrencyCentsBRL(parsed.cents)}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível salvar o preço da opção.');
    } finally {
      setBusyKey(null);
    }
  }

  function handleSaveOptionPrice(
    group: ProductComplementsResponse['groups'][number],
    option: NonNullable<ProductComplementsResponse['groups'][number]['options']>[number],
  ) {
    if (group.is_shared && data?.productKind === 'simple') {
      setConfirmGlobalAction({ group, option, action: 'price' });
      return;
    }
    void executeSaveOptionPrice(group, option);
  }

  async function executeToggleOptionActive(
    group: ProductComplementsResponse['groups'][number],
    option: NonNullable<ProductComplementsResponse['groups'][number]['options']>[number],
  ) {
    if (busyKey || !canEditModifiers || isAssistedEdit) return;
    const nextActive = !option.active;
    setBusyKey(`toggle:${option.id}`);
    setError('');
    setNotice('');
    try {
      await apiClient(`/catalog/modifier-options/${option.id}`, {
        tenantId,
        storeId,
        method: 'PUT',
        body: JSON.stringify({
          name: option.name,
          description: option.description,
          price_cents: option.price_cents,
          max_quantity: option.max_quantity,
          position: option.position,
          active: nextActive,
          ...(option.updated_at ? { expectedUpdatedAt: option.updated_at } : {}),
        }),
      });
      await loadComplements();
      await onChanged?.();
      setNotice(
        nextActive
          ? `Complemento "${option.name}" ativado.`
          : `Complemento "${option.name}" pausado${
              group.is_shared
                ? ` nos ${group.linked_products_count} produtos vinculados a "${group.name}"`
                : ''
            }.`,
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Não foi possível alterar a situação do complemento.',
      );
    } finally {
      setBusyKey(null);
    }
  }

  function handleToggleOptionActive(
    group: ProductComplementsResponse['groups'][number],
    option: NonNullable<ProductComplementsResponse['groups'][number]['options']>[number],
  ) {
    if (group.is_shared && data?.productKind === 'simple') {
      setConfirmGlobalAction({ group, option, action: 'toggle' });
      return;
    }
    void executeToggleOptionActive(group, option);
  }

  async function handleCreateOption(groupId: string) {
    if (busyKey || !canEditModifiers) return;
    const trimmed = newOptionName.trim();
    if (trimmed.length < 2) {
      setError('Informe o nome da nova opção (mínimo 2 caracteres).');
      return;
    }
    const parsed = parseBrlReaisToCents(newOptionPrice);
    if (!parsed.ok || parsed.cents == null) {
      setError('Informe um preço válido para a nova opção.');
      return;
    }
    setBusyKey(`create:${groupId}`);
    setError('');
    setNotice('');
    try {
      await apiClient(`/catalog/modifier-groups/${groupId}/options`, {
        tenantId,
        storeId,
        method: 'POST',
        body: JSON.stringify({
          name: trimmed,
          price_cents: parsed.cents,
          active: true,
          position: 0,
        }),
      });
      setAddingToGroupId(null);
      setNewOptionName('');
      setNewOptionPrice('0,00');
      await loadComplements();
      await onChanged?.();
      setNotice(`Opção "${trimmed}" adicionada ao grupo.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível adicionar a opção.');
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div
      className="border-t border-border/80 bg-muted/25 px-4 py-3.5 sm:px-5"
      aria-label={`Complementos de ${productName}`}
    >
      {error && (
        <p
          role="alert"
          className="mb-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs font-medium text-destructive"
        >
          {error}
        </p>
      )}
      {notice && (
        <p
          role="status"
          className="mb-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300"
        >
          {notice}
        </p>
      )}

      {loading ? (
        <p className="py-3 text-xs text-muted-foreground">Carregando complementos vinculados...</p>
      ) : data?.productKind === 'combo' ? (
        <p className="text-xs text-muted-foreground">{data.scopeNotice}</p>
      ) : !data || data.groups.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 py-1">
          <p className="text-xs text-muted-foreground">
            Nenhum grupo de complementos vinculado a este item.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {onOpenAdvancedComplements && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                onClick={onOpenAdvancedComplements}
              >
                Vincular grupos
              </Button>
            )}
            <Link
              href="/catalog/modifiers"
              className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
            >
              Biblioteca de complementos
              <ExternalLink className="h-3 w-3" />
            </Link>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              Edição rápida de preços e disponibilidade das opções (alcance global na empresa).
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {onOpenAdvancedComplements && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={onOpenAdvancedComplements}
                >
                  Gerenciar vínculos e regras
                </Button>
              )}
              <Link
                href="/catalog/modifiers"
                className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
              >
                Abrir biblioteca de complementos
                <ExternalLink className="h-3 w-3" />
              </Link>
            </div>
          </div>

          <div className="grid gap-3">
            {data.groups.map((group) => {
              const ruleLabel =
                group.min_quantity > 0
                  ? `Obrigatório (${group.min_quantity} a ${group.max_quantity})`
                  : `Opcional (até ${group.max_quantity})`;

              return (
                <div
                  key={group.id}
                  className="rounded-xl border border-border bg-card p-3 shadow-sm"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border/80 pb-2.5">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <strong className="text-xs font-bold text-foreground sm:text-sm">
                          {group.name}
                        </strong>
                        {group.duplicate_name_count > 1 && (
                          <Badge
                            variant="outline"
                            className="text-[10px]"
                            title="Existem outros grupos com este mesmo nome na biblioteca"
                          >
                            #{group.id.slice(0, 4)}
                          </Badge>
                        )}
                        <Badge variant="outline" className="text-[10px]">
                          {ruleLabel}
                          {group.free_quantity > 0 ? ` · ${group.free_quantity} grátis` : ''}
                          {group.max_per_option > 1 ? ` · até ${group.max_per_option}×/item` : ''}
                        </Badge>
                        {group.has_custom_rules ? (
                          <Badge variant="default" className="text-[10px]">
                            Regras deste produto
                          </Badge>
                        ) : (
                          <Badge variant="secondary" className="text-[10px]">
                            Padrão da lista
                          </Badge>
                        )}
                        {!group.active && (
                          <Badge
                            variant="outline"
                            className="border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-700 dark:text-amber-300"
                          >
                            Grupo pausado
                          </Badge>
                        )}
                        {group.pizza_sizes && group.pizza_sizes.length > 0 && (
                          <Badge variant="outline" className="text-[10px]">
                            Tamanhos: {group.pizza_sizes.join(', ')}
                          </Badge>
                        )}
                        {group.inherited_from_product_name && (
                          <Badge variant="outline" className="text-[10px]">
                            Herdado de {group.inherited_from_product_name}
                          </Badge>
                        )}
                      </div>

                      {group.is_shared && (
                        <p className="flex items-center gap-1.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                          <Share2 className="h-3 w-3 shrink-0" />
                          <span>
                            Grupo compartilhado com {group.linked_products_count} produtos (
                            {group.linked_product_names.join(', ')}
                            {group.linked_products_count > group.linked_product_names.length
                              ? '…'
                              : ''}
                            ) — editar opções aqui atualiza todos eles.
                          </span>
                        </p>
                      )}
                      {!group.active && group.min_quantity > 0 && (
                        <p className="flex items-center gap-1 text-[11px] font-medium text-destructive">
                          <AlertTriangle className="h-3 w-3 shrink-0" />
                          Grupo obrigatório pausado: impede a venda até ser reativado ou tornado
                          opcional.
                        </p>
                      )}
                    </div>

                    {canEditModifiers && !isAssistedEdit && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {data.productKind === 'simple' && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 gap-1 px-2 text-xs"
                            onClick={() => setRulesModalGroup(group)}
                          >
                            <SlidersHorizontal className="h-3.5 w-3.5" />
                            Regras neste produto
                          </Button>
                        )}
                        {addingToGroupId !== group.id && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 gap-1 px-2 text-xs"
                            onClick={() => {
                              setAddingToGroupId(group.id);
                              setNewOptionName('');
                              setNewOptionPrice('0,00');
                            }}
                          >
                            <Plus className="h-3.5 w-3.5" />
                            Nova opção
                          </Button>
                        )}
                      </div>
                    )}
                  </div>

                  {(group.options ?? []).length === 0 ? (
                    <p className="pt-2.5 text-xs text-muted-foreground">
                      Nenhuma opção cadastrada neste grupo.
                    </p>
                  ) : (
                    <div className="mt-2 divide-y divide-border/60">
                      {(group.options ?? []).map((opt) => {
                        const draft = priceDrafts[opt.id] ?? centsToInput(opt.price_cents);
                        const parsed = parseBrlReaisToCents(draft);
                        const priceChanged =
                          parsed.ok && parsed.cents !== null && parsed.cents !== opt.price_cents;

                        return (
                          <div
                            key={opt.id}
                            className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <span
                                className={`h-2 w-2 shrink-0 rounded-full ${
                                  opt.active ? 'bg-emerald-500' : 'bg-amber-500'
                                }`}
                                aria-hidden="true"
                              />
                              <span
                                className={`truncate font-medium ${
                                  opt.active
                                    ? 'text-foreground'
                                    : 'text-muted-foreground line-through'
                                }`}
                              >
                                {opt.name}
                              </span>
                              {!opt.active && (
                                <span className="text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                                  Pausado
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5">
                              {canEditModifiers ? (
                                <>
                                  <div className="relative w-24">
                                    <span className="pointer-events-none absolute left-2 top-1.5 text-[11px] text-muted-foreground">
                                      R$
                                    </span>
                                    <Input
                                      aria-label={`Preço da opção ${opt.name}`}
                                      inputMode="decimal"
                                      value={draft}
                                      disabled={busyKey !== null}
                                      onChange={(e) =>
                                        setPriceDrafts((prev) => ({
                                          ...prev,
                                          [opt.id]: e.target.value,
                                        }))
                                      }
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          void handleSaveOptionPrice(group, opt);
                                        }
                                      }}
                                      className="h-7 pl-7 pr-1.5 text-xs font-semibold"
                                    />
                                  </div>
                                  {priceChanged && (
                                    <Button
                                      type="button"
                                      size="sm"
                                      disabled={busyKey !== null}
                                      aria-label={`Salvar preço de ${opt.name}`}
                                      onClick={() => void handleSaveOptionPrice(group, opt)}
                                      className="h-7 gap-1 px-2 text-[11px]"
                                    >
                                      <Check className="h-3 w-3" />
                                      Salvar
                                    </Button>
                                  )}
                                  {!isAssistedEdit && (
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      disabled={busyKey !== null}
                                      aria-label={`${
                                        opt.active ? 'Pausar' : 'Ativar'
                                      } opção ${opt.name}`}
                                      onClick={() => void handleToggleOptionActive(group, opt)}
                                      className="h-7 gap-1 px-2 text-[11px]"
                                    >
                                      {opt.active ? (
                                        <>
                                          <PauseCircle className="h-3 w-3 text-amber-600" />
                                          Pausar
                                        </>
                                      ) : (
                                        <>
                                          <PlayCircle className="h-3 w-3 text-emerald-600" />
                                          Ativar
                                        </>
                                      )}
                                    </Button>
                                  )}
                                </>
                              ) : (
                                <span className="font-semibold text-foreground">
                                  {formatCurrencyCentsBRL(opt.price_cents)}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {addingToGroupId === group.id && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-border pt-2.5">
                      <Input
                        aria-label={`Nome da nova opção em ${group.name}`}
                        placeholder="Nome da opção (ex.: Borda Catupiry)"
                        value={newOptionName}
                        onChange={(e) => setNewOptionName(e.target.value)}
                        className="h-8 min-w-[160px] flex-1 text-xs"
                      />
                      <div className="relative w-24">
                        <span className="pointer-events-none absolute left-2 top-2 text-xs text-muted-foreground">
                          R$
                        </span>
                        <Input
                          aria-label={`Preço da nova opção em ${group.name}`}
                          inputMode="decimal"
                          value={newOptionPrice}
                          onChange={(e) => setNewOptionPrice(e.target.value)}
                          className="h-8 pl-7 text-xs"
                        />
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        disabled={busyKey !== null}
                        onClick={() => void handleCreateOption(group.id)}
                        className="h-8 text-xs"
                      >
                        Adicionar
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={busyKey !== null}
                        onClick={() => setAddingToGroupId(null)}
                        className="h-8 text-xs"
                      >
                        Cancelar
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
      {confirmGlobalAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirmar alteração na lista compartilhada"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-border bg-card p-5 shadow-xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="rounded-xl bg-amber-500/15 p-2 text-amber-700 dark:text-amber-300 shrink-0">
                <Share2 className="h-5 w-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-foreground">
                  Esta alteração afeta {confirmGlobalAction.group.linked_products_count} produtos
                </h3>
                <p className="text-xs text-muted-foreground">
                  O grupo <strong>{confirmGlobalAction.group.default_name ?? confirmGlobalAction.group.name}</strong> é compartilhado com outros produtos ({confirmGlobalAction.group.linked_product_names.join(', ')}).
                </p>
                <p className="text-xs text-muted-foreground">
                  Se você quiser {confirmGlobalAction.action === 'toggle' ? (confirmGlobalAction.option.active ? 'pausar' : 'ativar') : 'mudar o preço de'}{' '}
                  <strong>{confirmGlobalAction.option.name}</strong> somente em <strong>{productName}</strong>, use a opção abaixo.
                </p>
              </div>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setConfirmGlobalAction(null)}
              >
                Cancelar
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  const targetGroup = confirmGlobalAction.group;
                  setConfirmGlobalAction(null);
                  setRulesModalGroup(targetGroup);
                }}
              >
                Personalizar só neste produto
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  const { group, option, action } = confirmGlobalAction;
                  setConfirmGlobalAction(null);
                  if (action === 'toggle') {
                    void executeToggleOptionActive(group, option);
                  } else {
                    void executeSaveOptionPrice(group, option);
                  }
                }}
              >
                Aplicar nos {confirmGlobalAction.group.linked_products_count} produtos
              </Button>
            </div>
          </div>
        </div>
      )}
      <ProductModifierRulesModal
        open={Boolean(rulesModalGroup)}
        onOpenChange={(open) => {
          if (!open) setRulesModalGroup(null);
        }}
        productId={productId}
        productName={productName}
        group={rulesModalGroup}
        tenantId={tenantId}
        storeId={storeId}
        onSaved={async () => {
          await loadComplements();
          await onChanged?.();
          setNotice(
            `Regras atualizadas somente para "${productName}". A lista compartilhada e os demais produtos foram preservados.`,
          );
        }}
      />
    </div>
  );
}

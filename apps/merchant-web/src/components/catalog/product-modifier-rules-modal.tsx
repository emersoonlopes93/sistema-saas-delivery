'use client';

import * as React from 'react';
import { Eye, RotateCcw, SlidersHorizontal } from 'lucide-react';
import type { ModifierGroupOverviewItem } from '@saas/contracts';
import { Badge, Button, Input, Label, ModalForm } from '@saas/ui';
import { formatCurrencyCentsBRL, parseBrlReaisToCents } from '@saas/utils';
import { apiClient } from '@/lib/api-client';

function centsToInput(cents: number | null | undefined): string {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) return '';
  return (cents / 100).toFixed(2).replace('.', ',');
}

interface OptionOverrideDraft {
  option_id: string;
  name: string;
  defaultPriceCents: number;
  defaultActive: boolean;
  defaultPosition: number;
  priceInput: string;
  activeOverride: boolean | null;
  positionInput: string;
}

export interface ProductModifierRulesModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  productId: string;
  productName: string;
  group: ModifierGroupOverviewItem | null;
  tenantId?: string;
  storeId?: string;
  onSaved: () => void | Promise<void>;
}

export function ProductModifierRulesModal({
  open,
  onOpenChange,
  productId,
  productName,
  group,
  tenantId,
  storeId,
  onSaved,
}: ProductModifierRulesModalProps) {
  const [displayName, setDisplayName] = React.useState('');
  const [displayDescription, setDisplayDescription] = React.useState('');
  const [minQty, setMinQty] = React.useState('');
  const [maxQty, setMaxQty] = React.useState('');
  const [freeQty, setFreeQty] = React.useState('');
  const [maxPerOpt, setMaxPerOpt] = React.useState('');
  const [position, setPosition] = React.useState('0');
  const [linkActive, setLinkActive] = React.useState(true);
  const [optionDrafts, setOptionDrafts] = React.useState<OptionOverrideDraft[]>([]);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState('');

  React.useEffect(() => {
    if (!open || !group) return;
    setError('');
    setDisplayName(group.custom_rules?.display_name ?? group.display_name ?? '');
    setDisplayDescription(
      group.custom_rules?.display_description ?? group.display_description ?? '',
    );
    setMinQty(
      group.custom_rules?.min_quantity != null ? String(group.custom_rules.min_quantity) : '',
    );
    setMaxQty(
      group.custom_rules?.max_quantity != null ? String(group.custom_rules.max_quantity) : '',
    );
    setFreeQty(
      group.custom_rules?.free_quantity != null ? String(group.custom_rules.free_quantity) : '',
    );
    setMaxPerOpt(
      group.custom_rules?.max_per_option != null ? String(group.custom_rules.max_per_option) : '',
    );
    setPosition(String(group.link_position ?? group.position ?? 0));
    setLinkActive(group.link_active !== false);
    setOptionDrafts(
      (group.options ?? []).map((opt) => ({
        option_id: opt.id,
        name: opt.name,
        defaultPriceCents: opt.default_price_cents ?? opt.price_cents,
        defaultActive: opt.default_active ?? opt.active,
        defaultPosition: opt.default_position ?? opt.position,
        priceInput: centsToInput(opt.override_price_cents),
        activeOverride: opt.override_active ?? null,
        positionInput: opt.override_position != null ? String(opt.override_position) : '',
      })),
    );
  }, [open, group]);

  if (!group) return null;

  const baseGroupName = group.default_name ?? group.name;
  const baseGroupDesc = group.default_description ?? group.description ?? '';
  const defMin = group.default_rules?.min_quantity ?? group.min_quantity;
  const defMax = group.default_rules?.max_quantity ?? group.max_quantity;
  const defFree = group.default_rules?.free_quantity ?? group.free_quantity;
  const defMaxPerOpt = group.default_rules?.max_per_option ?? group.max_per_option;

  const parseOptionalInt = (raw: string): number | null => {
    const t = raw.trim();
    if (!t) return null;
    const n = Number(t);
    return Number.isInteger(n) ? n : NaN;
  };

  const previewMin = (() => {
    const p = parseOptionalInt(minQty);
    return p !== null && !Number.isNaN(p) ? p : defMin;
  })();
  const previewMax = (() => {
    const p = parseOptionalInt(maxQty);
    return p !== null && !Number.isNaN(p) ? p : defMax;
  })();
  const previewFree = (() => {
    const p = parseOptionalInt(freeQty);
    return p !== null && !Number.isNaN(p) ? p : defFree;
  })();
  const previewTitle = displayName.trim() || baseGroupName;
  const previewRuleText =
    previewMin > 0
      ? `Obrigatório (de ${previewMin} até ${previewMax})`
      : `Opcional (até ${previewMax})`;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!group || saving) return;
    setError('');

    const trimmedTitle = displayName.trim();
    if (trimmedTitle.length === 1) {
      setError('O título personalizado precisa ter pelo menos 2 caracteres (ou fique em branco para usar o padrão).');
      return;
    }

    const parsedMin = parseOptionalInt(minQty);
    const parsedMax = parseOptionalInt(maxQty);
    const parsedFree = parseOptionalInt(freeQty);
    const parsedMaxPerOpt = parseOptionalInt(maxPerOpt);
    const parsedPos = Number(position.trim() || '0');

    if (
      Number.isNaN(parsedMin) ||
      Number.isNaN(parsedMax) ||
      Number.isNaN(parsedFree) ||
      Number.isNaN(parsedMaxPerOpt) ||
      !Number.isInteger(parsedPos) ||
      parsedPos < 0
    ) {
      setError('Informe apenas números inteiros válidos nos limites e na ordem.');
      return;
    }

    const effMin = parsedMin ?? defMin;
    const effMax = parsedMax ?? defMax;
    const effFree = parsedFree ?? defFree;
    const effMaxPerOpt = parsedMaxPerOpt ?? defMaxPerOpt;

    if (effMax < 1 || effMin < 0 || effFree < 0 || effMaxPerOpt < 1) {
      setError('Os limites devem ser válidos (máximo e repetição por item a partir de 1).');
      return;
    }
    if (effMin > effMax || effFree > effMax || effMaxPerOpt > effMax) {
      setError(
        'Mínimo, quantidade grátis e repetição por item não podem ser maiores que o máximo de escolhas.',
      );
      return;
    }

    const optionsPayload: Array<{
      option_id: string;
      price_cents: number | null;
      active: boolean | null;
      position: number | null;
    }> = [];

    for (const draft of optionDrafts) {
      let overridePrice: number | null = null;
      if (draft.priceInput.trim()) {
        const parsedPrice = parseBrlReaisToCents(draft.priceInput);
        if (!parsedPrice.ok || parsedPrice.cents == null) {
          setError(`Preço inválido para o item "${draft.name}". Use um valor como 2,50.`);
          return;
        }
        overridePrice = parsedPrice.cents;
      }
      const overridePos = parseOptionalInt(draft.positionInput);
      if (Number.isNaN(overridePos) || (overridePos !== null && overridePos < 0)) {
        setError(`Ordem inválida para o item "${draft.name}".`);
        return;
      }
      optionsPayload.push({
        option_id: draft.option_id,
        price_cents: overridePrice,
        active: draft.activeOverride,
        position: overridePos,
      });
    }

    setSaving(true);
    try {
      await apiClient(`/catalog/products/${productId}/modifier-groups/${group.id}/rules`, {
        method: 'PUT',
        tenantId,
        storeId,
        body: JSON.stringify({
          display_name: trimmedTitle.length >= 2 ? trimmedTitle : null,
          display_description: displayDescription.trim() || null,
          min_quantity: parsedMin,
          max_quantity: parsedMax,
          free_quantity: parsedFree,
          max_per_option: parsedMaxPerOpt,
          active: linkActive,
          position: parsedPos,
          options: optionsPayload,
        }),
      });
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Não foi possível salvar as regras deste produto.',
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleResetToDefault() {
    if (!group || saving) return;
    setSaving(true);
    setError('');
    try {
      await apiClient(`/catalog/products/${productId}/modifier-groups/${group.id}/rules`, {
        method: 'PUT',
        tenantId,
        storeId,
        body: JSON.stringify({ resetToDefault: true }),
      });
      await onSaved();
      onOpenChange(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Não foi possível restaurar o padrão da lista.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalForm
      open={open}
      onOpenChange={onOpenChange}
      title={`Personalizar em "${productName}"`}
      description={`Ajuste como a lista "${baseGroupName}" funciona somente neste produto. Os demais produtos não serão alterados.`}
      maxWidth="lg"
      isLoading={saving}
      submitLabel="Salvar regras deste produto"
      onSubmit={handleSubmit}
    >
      <div className="space-y-4">
        {/* Prévia amigável de como o cliente vai ver */}
        <div className="rounded-xl border border-primary/25 bg-primary/5 p-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-start gap-2 text-foreground">
              <Eye className="mt-0.5 h-4 w-4 text-primary shrink-0" />
              <div>
                <p className="font-semibold text-foreground">
                  Como aparece para o cliente neste produto:
                </p>
                <p className="mt-0.5 text-muted-foreground">
                  <strong className="text-foreground">{previewTitle}</strong> · {previewRuleText}
                  {previewFree > 0 ? ` · ${previewFree} grátis` : ''}
                  {!linkActive ? ' · (Oculto neste produto)' : ''}
                </p>
              </div>
            </div>
            {group.has_custom_rules && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={saving}
                onClick={handleResetToDefault}
                className="h-7 gap-1 text-xs"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Voltar ao padrão da lista
              </Button>
            )}
          </div>
        </div>

        {error && (
          <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-xs font-medium text-destructive">
            {error}
          </p>
        )}

        {/* Título e instrução personalizados */}
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="rule-display-name">Título exibido neste produto (opcional)</Label>
            <Input
              id="rule-display-name"
              placeholder={`Padrão: ${baseGroupName}`}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              maxLength={120}
            />
            <p className="mt-1 text-[11px] text-muted-foreground">
              Ex.: &ldquo;Escolha até 3 grátis&rdquo;. Deixe vazio para usar &ldquo;{baseGroupName}&rdquo;.
            </p>
          </div>
          <div>
            <Label htmlFor="rule-display-desc">Orientação para o cliente (opcional)</Label>
            <Input
              id="rule-display-desc"
              placeholder={baseGroupDesc || 'Ex.: Os extras serão cobrados à parte'}
              value={displayDescription}
              onChange={(e) => setDisplayDescription(e.target.value)}
              maxLength={1000}
            />
          </div>
        </div>

        {/* Limites numéricos */}
        <div className="space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <SlidersHorizontal className="h-3.5 w-3.5 text-primary" />
            <span>Regras de escolha somente para &ldquo;{productName}&rdquo;</span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <Label htmlFor="rule-min">Mínimo de escolhas</Label>
              <Input
                id="rule-min"
                type="number"
                min={0}
                max={100}
                placeholder={`Padrão: ${defMin}`}
                value={minQty}
                onChange={(e) => setMinQty(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="rule-max">Máximo de escolhas</Label>
              <Input
                id="rule-max"
                type="number"
                min={1}
                max={100}
                placeholder={`Padrão: ${defMax}`}
                value={maxQty}
                onChange={(e) => setMaxQty(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="rule-free">Quantos grátis</Label>
              <Input
                id="rule-free"
                type="number"
                min={0}
                max={100}
                placeholder={`Padrão: ${defFree}`}
                value={freeQty}
                onChange={(e) => setFreeQty(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="rule-max-per-opt">Repetição do mesmo item</Label>
              <Input
                id="rule-max-per-opt"
                type="number"
                min={1}
                max={100}
                placeholder={`Padrão: ${defMaxPerOpt}`}
                value={maxPerOpt}
                onChange={(e) => setMaxPerOpt(e.target.value)}
              />
            </div>
          </div>
          <p className="text-[11px] text-muted-foreground">
            Deixe em branco qualquer campo que deva continuar usando o padrão da lista compartilhada.
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-3 text-xs">
          <label className="flex items-center gap-2 font-medium text-foreground cursor-pointer">
            <input
              type="checkbox"
              checked={linkActive}
              onChange={(e) => setLinkActive(e.target.checked)}
              className="h-4 w-4 rounded border-input"
            />
            Exibir este grupo em &ldquo;{productName}&rdquo;
          </label>
          <div className="flex items-center gap-2">
            <Label htmlFor="rule-pos" className="text-xs mb-0">
              Ordem no produto
            </Label>
            <Input
              id="rule-pos"
              type="number"
              min={0}
              value={position}
              onChange={(e) => setPosition(e.target.value)}
              className="h-8 w-20 text-xs"
            />
          </div>
        </div>

        {optionDrafts.length > 0 && (
          <div className="space-y-2">
            <div>
              <h4 className="text-xs font-semibold text-foreground">
                Ajustes opcionais por item (somente neste produto)
              </h4>
              <p className="text-[11px] text-muted-foreground">
                Mude o preço, pause ou altere a ordem de itens específicos só para &ldquo;{productName}&rdquo;. Deixe vazio para usar o padrão.
              </p>
            </div>
            <div className="max-h-60 overflow-y-auto divide-y divide-border rounded-xl border border-border">
              {optionDrafts.map((opt, idx) => (
                <div
                  key={opt.option_id}
                  className="flex flex-col gap-2 p-2.5 text-xs sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-foreground">{opt.name}</span>
                      <Badge variant="outline" className="text-[10px]">
                        Padrão: {formatCurrencyCentsBRL(opt.defaultPriceCents)}
                      </Badge>
                      {!opt.defaultActive && (
                        <Badge
                          variant="outline"
                          className="border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-700 dark:text-amber-300"
                        >
                          Pausado na lista
                        </Badge>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <Input
                      aria-label={`Preço de ${opt.name} neste produto`}
                      placeholder={centsToInput(opt.defaultPriceCents)}
                      value={opt.priceInput}
                      onChange={(e) =>
                        setOptionDrafts((prev) =>
                          prev.map((d, i) =>
                            i === idx ? { ...d, priceInput: e.target.value } : d,
                          ),
                        )
                      }
                      className="h-8 w-24 text-xs"
                    />
                    <select
                      aria-label={`Disponibilidade de ${opt.name} neste produto`}
                      value={opt.activeOverride === false ? 'paused' : 'inherit'}
                      onChange={(e) =>
                        setOptionDrafts((prev) =>
                          prev.map((d, i) =>
                            i === idx
                              ? { ...d, activeOverride: e.target.value === 'paused' ? false : null }
                              : d,
                          ),
                        )
                      }
                      className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground"
                    >
                      <option value="inherit">Usar padrão</option>
                      <option value="paused">Pausar só aqui</option>
                    </select>
                    <Input
                      aria-label={`Ordem de ${opt.name} neste produto`}
                      type="number"
                      min={0}
                      placeholder={`#${opt.defaultPosition}`}
                      value={opt.positionInput}
                      onChange={(e) =>
                        setOptionDrafts((prev) =>
                          prev.map((d, i) =>
                            i === idx ? { ...d, positionInput: e.target.value } : d,
                          ),
                        )
                      }
                      className="h-8 w-16 text-xs"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </ModalForm>
  );
}

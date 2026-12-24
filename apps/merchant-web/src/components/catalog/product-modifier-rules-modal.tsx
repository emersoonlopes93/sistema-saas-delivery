'use client';

import * as React from 'react';
import { RotateCcw, SlidersHorizontal } from 'lucide-react';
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
  activeOverride: boolean | null; // null = herda, false = pausado só neste produto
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
        positionInput:
          opt.override_position != null ? String(opt.override_position) : '',
      })),
    );
  }, [open, group]);

  if (!group) return null;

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

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!group || saving) return;
    setError('');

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
      setError('Os limites devem ser positivos (máximo e repetição por item >= 1).');
      return;
    }
    if (effMin > effMax || effFree > effMax || effMaxPerOpt > effMax) {
      setError(
        'Mínimo, quantidade gratuita e repetição por item não podem ser maiores que o máximo de escolhas.',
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
      title={`Regras neste produto — ${group.name}`}
      description={`Somente para "${productName}". A lista compartilhada "${group.name}" e os demais produtos não serão alterados.`}
      maxWidth="lg"
      isLoading={saving}
      submitLabel="Salvar regras deste produto"
      onSubmit={handleSubmit}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/25 bg-primary/5 px-3.5 py-2.5 text-xs">
          <div className="flex items-center gap-2 text-foreground">
            <SlidersHorizontal className="h-4 w-4 text-primary shrink-0" />
            <span>
              Deixe um campo em branco para herdar o padrão da lista compartilhada.
            </span>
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

        {error && (
          <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-xs font-medium text-destructive">
            {error}
          </p>
        )}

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
            <Label htmlFor="rule-free">Quantidade gratuita</Label>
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
                Ajuste preço, pausa ou ordem apenas para &ldquo;{productName}&rdquo;. Deixe vazio para usar o padrão da lista.
              </p>
            </div>
            <div className="max-h-64 overflow-y-auto divide-y divide-border rounded-xl border border-border">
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
                          Pausado na lista global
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

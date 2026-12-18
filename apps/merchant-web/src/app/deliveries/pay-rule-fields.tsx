'use client';

import * as React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  DRIVER_PAY_MODES,
  DRIVER_PAY_MODE_LABELS,
  type DriverPayMode,
  type DriverPayRateTier,
} from '@saas/contracts';
import { Button } from '@saas/ui';

export interface PayRuleFormState {
  payMode: DriverPayMode;
  dailyRateCents: number;
  fixedAmountCents: number;
  percentageBps: number;
  rateTable: DriverPayRateTier[];
}

export const EMPTY_PAY_RULE_STATE: PayRuleFormState = {
  payMode: 'none',
  dailyRateCents: 0,
  fixedAmountCents: 0,
  percentageBps: 0,
  rateTable: [{ upToKm: null, amountCents: 0 }],
};

export function centsToInputValue(cents: number): string {
  return ((cents || 0) / 100).toFixed(2);
}

export function parseCurrencyToCents(raw: string): number {
  const normalized = raw.replace(',', '.').trim();
  const n = Number(normalized);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(100_000_000, Math.round(n * 100));
}

export function bpsToPercentValue(bps: number): string {
  return ((bps || 0) / 100).toString();
}

export function parsePercentToBps(raw: string): number {
  const n = Number(raw.replace(',', '.').trim());
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(10000, Math.round(n * 100));
}

export function validatePayRuleForm(state: PayRuleFormState): string | null {
  if (state.dailyRateCents < 0 || state.fixedAmountCents < 0) {
    return 'Informe valores iguais ou maiores que zero.';
  }
  if (state.percentageBps < 0 || state.percentageBps > 10000) {
    return 'O percentual deve estar entre 0% e 100%.';
  }
  if (state.payMode === 'distance_table') {
    if (state.rateTable.length === 0) return 'Adicione ao menos uma faixa de distância.';
    if (state.rateTable[state.rateTable.length - 1]?.upToKm !== null) {
      return 'A última faixa deve ficar em aberto (demais distâncias).';
    }
    let prev: number | null = null;
    for (let i = 0; i < state.rateTable.length; i++) {
      const t = state.rateTable[i]!;
      if (t.amountCents < 0) return 'Informe valores válidos nas faixas.';
      if (t.upToKm === null) {
        if (i !== state.rateTable.length - 1) return 'Somente a última faixa pode ficar em aberto.';
        continue;
      }
      if (!Number.isFinite(t.upToKm) || t.upToKm <= 0) {
        return 'As distâncias devem ser maiores que zero.';
      }
      if (prev !== null && t.upToKm <= prev) {
        return 'Organize as distâncias em ordem crescente e sem sobreposição.';
      }
      prev = t.upToKm;
    }
  }
  return null;
}

const inputCls =
  'w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-primary';

export function PayRuleFields({
  value,
  onChange,
  disabled,
  idPrefix,
}: {
  value: PayRuleFormState;
  onChange: (next: PayRuleFormState) => void;
  disabled?: boolean;
  idPrefix: string;
}) {
  const updateTier = (idx: number, patch: Partial<DriverPayRateTier>) => {
    onChange({
      ...value,
      rateTable: value.rateTable.map((t, i) => (i === idx ? { ...t, ...patch } : t)),
    });
  };

  const addTier = () => {
    const tiers = value.rateTable.length
      ? value.rateTable
      : [{ upToKm: null as number | null, amountCents: 0 }];
    const terminal = tiers[tiers.length - 1] ?? { upToKm: null, amountCents: 0 };
    const prev = tiers[tiers.length - 2]?.upToKm ?? 0;
    onChange({
      ...value,
      rateTable: [...tiers.slice(0, -1), { upToKm: prev + 3, amountCents: 0 }, terminal],
    });
  };

  const removeTier = (idx: number) => {
    if (value.rateTable.length <= 1) return;
    const next = value.rateTable.filter((_, i) => i !== idx);
    next[next.length - 1] = { ...next[next.length - 1]!, upToKm: null };
    onChange({ ...value, rateTable: next });
  };

  return (
    <div className="space-y-4">
      <div className="max-w-xs space-y-1">
        <label htmlFor={`${idPrefix}-daily`} className="block text-sm font-medium text-foreground">
          Diária por turno (R$)
        </label>
        <input
          id={`${idPrefix}-daily`}
          type="number"
          min="0"
          step="0.01"
          disabled={disabled}
          value={centsToInputValue(value.dailyRateCents)}
          onChange={(e) => onChange({ ...value, dailyRateCents: parseCurrencyToCents(e.target.value) })}
          className={inputCls}
        />
        <p className="text-xs text-muted-foreground">Consolidada ao encerrar o turno remunerado.</p>
      </div>

      <fieldset disabled={disabled} className="space-y-2">
        <legend className="text-sm font-medium text-foreground">Modalidade variável por entrega concluída</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {DRIVER_PAY_MODES.map((mode) => (
            <label
              key={mode}
              className={`flex cursor-pointer items-start gap-2 rounded-lg border p-3 text-sm ${
                value.payMode === mode ? 'border-primary bg-primary/5' : 'border-border bg-card'
              }`}
            >
              <input
                type="radio"
                name={`${idPrefix}-mode`}
                value={mode}
                checked={value.payMode === mode}
                onChange={() =>
                  onChange({
                    ...value,
                    payMode: mode,
                    rateTable:
                      mode === 'distance_table' && value.rateTable.length === 0
                        ? [{ upToKm: 3, amountCents: 600 }, { upToKm: null, amountCents: 900 }]
                        : value.rateTable,
                  })
                }
                className="mt-1 accent-primary"
              />
              <span className="font-medium text-foreground">{DRIVER_PAY_MODE_LABELS[mode]}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {value.payMode === 'fixed' && (
        <div className="max-w-xs space-y-1">
          <label htmlFor={`${idPrefix}-fixed`} className="block text-sm font-medium text-foreground">
            Valor fixo por entrega (R$)
          </label>
          <input
            id={`${idPrefix}-fixed`}
            type="number"
            min="0"
            step="0.01"
            disabled={disabled}
            value={centsToInputValue(value.fixedAmountCents)}
            onChange={(e) => onChange({ ...value, fixedAmountCents: parseCurrencyToCents(e.target.value) })}
            className={inputCls}
          />
        </div>
      )}

      {value.payMode === 'percentage_normal_fee' && (
        <div className="max-w-xs space-y-1">
          <label htmlFor={`${idPrefix}-pct`} className="block text-sm font-medium text-foreground">
            Percentual sobre a taxa normal (%)
          </label>
          <input
            id={`${idPrefix}-pct`}
            type="number"
            min="0"
            max="100"
            step="0.01"
            disabled={disabled}
            value={bpsToPercentValue(value.percentageBps)}
            onChange={(e) => onChange({ ...value, percentageBps: parsePercentToBps(e.target.value) })}
            className={inputCls}
          />
          <p className="text-xs text-muted-foreground">Calculado sobre a taxa normal antes de frete grátis ou cupom.</p>
        </div>
      )}

      {value.payMode === 'normal_fee' && (
        <p className="rounded-lg border border-border bg-muted/40 p-3 text-xs text-muted-foreground">
          Repassa integralmente a taxa normal de entrega registrada antes de descontos ou frete grátis promocional.
        </p>
      )}

      {value.payMode === 'distance_table' && (
        <div className="space-y-2 rounded-lg border border-border p-3">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-foreground">Faixas de distância viária (loja → cliente)</span>
            <Button type="button" size="sm" variant="outline" onClick={addTier} disabled={disabled}>
              <Plus className="mr-1 h-3.5 w-3.5" />
              Adicionar faixa
            </Button>
          </div>
          <div className="space-y-2">
            {value.rateTable.map((tier, idx) => {
              const isLast = idx === value.rateTable.length - 1;
              return (
                <div key={idx} className="grid grid-cols-[1fr_1fr_auto] items-center gap-2">
                  <div>
                    <label className="text-xs text-muted-foreground">
                      {isLast ? 'Demais distâncias (km)' : 'Até (km)'}
                    </label>
                    <input
                      type="number"
                      min="0.1"
                      step="0.1"
                      disabled={disabled || isLast}
                      placeholder={isLast ? 'Demais km' : 'Ex.: 5'}
                      value={tier.upToKm === null ? '' : tier.upToKm}
                      onChange={(e) => {
                        const v = e.target.valueAsNumber;
                        updateTier(idx, { upToKm: Number.isFinite(v) ? v : 1 });
                      }}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className="text-xs text-muted-foreground">Valor (R$)</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      disabled={disabled}
                      value={centsToInputValue(tier.amountCents)}
                      onChange={(e) =>
                        updateTier(idx, { amountCents: parseCurrencyToCents(e.target.value) })
                      }
                      className={inputCls}
                    />
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={disabled || isLast || value.rateTable.length <= 1}
                    onClick={() => removeTier(idx)}
                    aria-label="Remover faixa"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

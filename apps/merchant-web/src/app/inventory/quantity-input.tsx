'use client';
import * as React from 'react';
import { Input } from '@saas/ui';
import { convertQuantity, decimal, type QuantityUnit } from './cost-calculation';

export type PurchasePresentation = { id?: string; name: string; contentAmount: string | number; contentUnit: QuantityUnit | ''; active?: boolean };
export function QuantityInput({ label, unit, presentations = [], onChange, onPresentationChange, allowZero = false, initialAmount = '', help }: {
  label: string; unit: QuantityUnit; presentations?: PurchasePresentation[]; onChange: (value: string) => void;
  onPresentationChange?: (value: { id: string; quantity: number } | null) => void;
  allowZero?: boolean; initialAmount?: string; help?: React.ReactNode;
}) {
  const [selection, setSelection] = React.useState(unit as string);
  const [amount, setAmount] = React.useState(initialAmount);
  const units: QuantityUnit[] = unit === 'unit' ? ['unit'] : ['kg', 'g'].includes(unit) ? ['kg', 'g'] : ['l', 'ml'];
  const options = presentations.filter(p => p.active !== false && p.contentUnit && units.includes(p.contentUnit) && (decimal(String(p.contentAmount)) ?? 0n) > 0n).map(p => ({ ...p, contentUnit: p.contentUnit as QuantityUnit, key: `presentation-${p.id}` }));
  const presentation = options.find(p => p.key === selection);
  const converted = convertQuantity(amount, presentation?.contentUnit ?? (units.includes(selection as QuantityUnit) ? selection as QuantityUnit : unit), unit, presentation ? String(presentation.contentAmount) : '1', allowZero);
  const validSelection = units.includes(selection as QuantityUnit) || Boolean(presentation);
  const result = validSelection ? converted : '';
  const inputRef = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => { onChange(result); inputRef.current?.setCustomValidity(result ? '' : `Informe uma quantidade ${allowZero ? 'maior ou igual a zero' : 'positiva'} e compatível com a unidade do insumo.`); }, [result, onChange, allowZero]);
  React.useEffect(() => { onPresentationChange?.(result && presentation?.id ? { id: presentation.id, quantity: Number(decimal(amount)) / 1000000 } : null); }, [result, presentation?.id, amount, onPresentationChange]);
  return <fieldset className="space-y-2"><legend className="text-sm font-medium">{label} {help}</legend>
    <div className="grid gap-2 sm:grid-cols-2"><label className="block text-xs">Unidade ou embalagem<select className="mt-1 w-full rounded-lg border border-border bg-card p-2 text-sm" value={validSelection ? selection : ''} onChange={e => setSelection(e.target.value)}>
      {!validSelection && <option value="" disabled>Selecione unidade ou embalagem</option>}
      {units.map(u => <option key={u} value={u}>{u === 'unit' ? 'Unidades' : u}</option>)}
      {options.map(p => <option key={p.key} value={p.key}>{p.name || 'Embalagem'} ({p.contentAmount} {p.contentUnit})</option>)}
    </select></label>
    <label className="block text-xs">Quantidade<Input aria-label={label} ref={inputRef} required inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} placeholder="Ex.: 6,5" /></label></div>
    <p aria-live="polite" className="text-xs text-muted-foreground">{result ? `Quantidade: ${Number(result).toLocaleString('pt-BR', { maximumFractionDigits: 6 })} ${unit === 'unit' ? 'un' : unit}` : 'Informe uma quantidade válida. Embalagens são convertidas automaticamente.'}</p>
  </fieldset>;
}

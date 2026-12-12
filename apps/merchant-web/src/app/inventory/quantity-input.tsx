'use client';
import * as React from 'react';
import { Input } from '@saas/ui';
import { convertQuantity, decimal, type QuantityUnit } from './cost-calculation';

export type PurchasePresentation = { id?: string; name: string; contentAmount: string | number; contentUnit: QuantityUnit; active?: boolean };
export function QuantityInput({ label, unit, presentations = [], onChange, onPresentationChange }: {
  label: string; unit: QuantityUnit; presentations?: PurchasePresentation[]; onChange: (value: string) => void;
  onPresentationChange?: (value: { id: string; quantity: number } | null) => void;
}) {
  const [selection, setSelection] = React.useState(unit as string);
  const [amount, setAmount] = React.useState('');
  const units: QuantityUnit[] = unit === 'unit' ? ['unit'] : ['kg', 'g'].includes(unit) ? ['kg', 'g'] : ['l', 'ml'];
  const options = presentations.map((p, index) => ({ ...p, key: `presentation-${index}` })).filter(p => p.active !== false);
  const presentation = options.find(p => p.key === selection);
  const converted = convertQuantity(amount, presentation?.contentUnit ?? (units.includes(selection as QuantityUnit) ? selection as QuantityUnit : unit), unit, presentation ? String(presentation.contentAmount) : '1');
  const validSelection = units.includes(selection as QuantityUnit) || Boolean(presentation);
  const result = validSelection ? converted : '';
  const inputRef = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => { onChange(result); inputRef.current?.setCustomValidity(result ? '' : 'Informe uma quantidade positiva e compatível com a unidade do insumo.'); }, [result, onChange]);
  React.useEffect(() => { onPresentationChange?.(result && presentation?.id ? { id: presentation.id, quantity: Number(decimal(amount)) / 1000000 } : null); }, [result, presentation?.id, amount, onPresentationChange]);
  return <fieldset className="space-y-2"><legend className="text-sm font-medium">{label}</legend>
    <label className="block text-xs">Unidade ou embalagem<select className="mt-1 w-full rounded-lg border border-border bg-card p-2 text-sm" value={selection} onChange={e => setSelection(e.target.value)}>
      {units.map(u => <option key={u} value={u}>{u === 'unit' ? 'Unidades' : u}</option>)}
      {options.map(p => <option key={p.key} value={p.key}>{p.name || 'Embalagem'} ({p.contentAmount} {p.contentUnit})</option>)}
    </select></label>
    <label className="block text-xs">{label}<Input ref={inputRef} required inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} placeholder="Ex.: 6,5" /></label>
    <p aria-live="polite" className="text-xs text-muted-foreground">{result ? `Quantidade: ${Number(result).toLocaleString('pt-BR', { maximumFractionDigits: 6 })} ${unit === 'unit' ? 'un' : unit}` : 'Informe uma quantidade válida. Embalagens são convertidas automaticamente.'}</p>
  </fieldset>;
}

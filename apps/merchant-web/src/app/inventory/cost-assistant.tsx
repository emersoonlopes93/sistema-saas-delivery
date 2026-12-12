'use client';
import * as React from 'react';
import { Input } from '@saas/ui';
import { calculateCost, decimal, type QuantityUnit } from './cost-calculation';
import { QuantityInput, type PurchasePresentation } from './quantity-input';

export function CostAssistant({ quantity, unit, presentations = [], onChange }: {
  quantity: string; unit: QuantityUnit; presentations?: PurchasePresentation[]; onChange: (value: string) => void;
}) {
  const [method, setMethod] = React.useState('total');
  const [amount, setAmount] = React.useState('');
  const [purchased, setPurchased] = React.useState('');
  const amountRef = React.useRef<HTMLInputElement>(null);
  const qty = decimal(quantity), money = decimal(amount);
  const cents = qty === null || qty <= 0n ? null : method === 'total'
    ? money === null || money > 100000000000000000n ? null : Number((money + 5000n) / 10000n)
    : calculateCost(quantity, amount, method === 'purchase' ? purchased : undefined);
  React.useEffect(() => {
    onChange(cents === null ? '' : (cents / 100).toFixed(2));
    amountRef.current?.setCustomValidity(cents === null ? 'Revise a quantidade e os valores do cálculo.' : '');
  }, [cents, onChange]);
  const quantityNumber = Number(qty ?? 0n) / 1000000;
  const moneyNumber = Number(money ?? 0n) / 1000000;
  const originalNumber = Number(decimal(purchased) ?? 0n) / 1000000;
  const unitCost = method === 'total' ? moneyNumber / quantityNumber : method === 'unit' ? moneyNumber : moneyNumber / originalNumber;
  const unitLabel = unit === 'unit' ? 'unidade' : unit;
  return <fieldset className="space-y-3 rounded-lg border border-border p-3">
    <legend className="px-1 text-sm font-medium">Como deseja informar o custo?</legend>
    <label className="block text-sm">Método de cálculo
      <select className="mt-1 w-full rounded-lg border border-border bg-card p-2" value={method} onChange={e => { setMethod(e.target.value); setAmount(''); }}>
        <option value="total">Valor total do estoque restante</option>
        <option value="purchase">Valor da compra original</option>
        <option value="unit">Custo por unidade de medida</option>
      </select>
    </label>
    {method === 'purchase' && <QuantityInput label="Quantidade originalmente comprada" unit={unit} presentations={presentations} onChange={setPurchased} />}
    <label className="block text-sm">{method === 'purchase' ? 'Valor pago pela compra original (R$)' : method === 'unit' ? `Custo por ${unitLabel} (R$)` : 'Valor total do estoque restante (R$)'}
      <Input ref={amountRef} required inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} placeholder="Ex.: 120,00" />
    </label>
    {method === 'purchase' && <p className="text-xs text-muted-foreground">O cálculo pressupõe o mesmo custo unitário da compra original. Ex.: 1.000 tampas por R$ 120,00; restam 450: R$ 0,12 por tampa e R$ 54,00 em estoque.</p>}
    <div aria-live="polite" className="space-y-1 text-sm">
      {cents === null ? <p>Preencha valores válidos. A quantidade restante não pode superar a compra original.</p> : <>
        <p>Valor a registrar: {(cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}</p>
        <p className="text-xs text-muted-foreground">Custo por {unitLabel}: R$ {unitCost.toLocaleString('pt-BR', { maximumFractionDigits: 6 })}{method === 'purchase' ? ` · Quantidade já utilizada: ${(originalNumber - quantityNumber).toLocaleString('pt-BR', { maximumFractionDigits: 6 })} ${unitLabel}` : ''}</p>
      </>}
    </div>
  </fieldset>;
}

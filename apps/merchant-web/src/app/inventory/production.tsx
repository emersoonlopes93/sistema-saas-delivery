'use client';
import * as React from 'react';
import { Button, Card, Input } from '@saas/ui';
import { convertMilliToInventoryUnit, type InventoryUnit, type PreparationRecord, type ProductionQuote, type ProductionInput, type ProductionRecord, type ProductionOverview } from '@saas/contracts';
import { apiClient } from '@/lib/api-client';
import { ContextHelp } from '@/components/context-help';
import { decimal } from './cost-calculation';
import { StockStatusBadge, stockStatus } from './stock-status';

type StockItem = { presentations?: {id: string;name: string;active:boolean;baseQtyMilli:number}[]; id: string; name: string; active: boolean; unit: InventoryUnit; currentQtyMilli: number; minQtyMilli: number; avgUnitCostCents: number | null; hasOpening: boolean; knownValueCents: number; knownCostQtyMilli: number };
type History = ProductionRecord;
type ProductionData = ProductionOverview;
const money = (n: number) => (n / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const unitMoney = (n: number) => (n / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 6 });
const number = (s: string) => { const value = decimal(s); return value === null ? NaN : Number(value) / 1_000_000; };
const qty = (n: number, unit: InventoryUnit) => `${convertMilliToInventoryUnit(n, unit).toLocaleString('pt-BR', { maximumFractionDigits: 6 })} ${unit === 'unit' ? 'un.' : unit}`;

export function Production({ tenantId, storeId, ingredients, canManage, canAdjust, onSaved, onOpening, onStock }: {
  tenantId: string; storeId: string; ingredients: StockItem[]; canManage: boolean; canAdjust: boolean;
  onSaved: () => Promise<void>; onStock: (name: string) => void; onOpening: (id: string) => void;
}) {
  const [data, setData] = React.useState<ProductionData>({ history: [], modes: [], links: [], corrections: [] });
  const [recipes, setRecipes] = React.useState<PreparationRecord[]>([]);
  const [error, setError] = React.useState(''), [message, setMessage] = React.useState(''), [busy, setBusy] = React.useState(false);
  const [selected, setSelected] = React.useState(''), [batches, setBatches] = React.useState('1'), [yieldValue, setYieldValue] = React.useState('');
  const [notes, setNotes] = React.useState(''), [reason, setReason] = React.useState('');
  const [preview, setPreview] = React.useState<ProductionQuote | null>(null);
  const [factors, setFactors] = React.useState<Record<string, number>>({});
  const [quantities, setQuantities] = React.useState<Record<string, string>>({});
  const [reviewed, setReviewed] = React.useState<ProductionInput | null>(null);
  const [correction, setCorrection] = React.useState<History | null>(null);
  const dialog = React.useRef<HTMLDialogElement>(null);
  const key = React.useRef('');
  const scope = React.useMemo(() => ({ tenantId, storeId }), [tenantId, storeId]);
  const load = React.useCallback(async () => {
    const [next, library] = await Promise.all([
      apiClient<ProductionData>('/inventory/production', scope),
      apiClient<PreparationRecord[]>('/inventory/preparations', scope),
    ]);
    setData(next); setRecipes(library);
  }, [scope]);
  React.useEffect(() => { let active = true;
    Promise.all([apiClient<ProductionData>('/inventory/production', scope), apiClient<PreparationRecord[]>('/inventory/preparations', scope)])
      .then(([next, library]) => { if (active) { setData(next); setRecipes(library); } })
      .catch(e => { if (active) setError(e instanceof Error ? e.message : 'Erro ao carregar produções.'); });
    return () => { active = false; };
  }, [scope]);
  const recipe = recipes.find(p => p.id === selected);
  function invalidate() { setReviewed(null); key.current = ''; }
  async function action(fn: () => Promise<void>) { setBusy(true); setError(''); try { await fn(); } catch(e) { setError(e instanceof Error ? e.message : 'Não foi possível concluir.'); } finally { setBusy(false); } }
  function open() { setPreview(null); setReviewed(null); setQuantities({}); setFactors({}); setCorrection(null); setNotes(''); setReason(''); setMessage(''); key.current = ''; dialog.current?.showModal(); }
  function input(withConsumption: boolean): ProductionInput {
    if (!recipe) throw new Error('Selecione uma receita.');
    return { preparationId: recipe.id, expectedVersion: recipe.revision, batches: number(batches), actualYield: number(yieldValue), notes, justification: reason,
      ...(withConsumption && preview ? { consumption: preview.components.map(c => ({ ingredientId: c.ingredientId, quantityMilli: Math.round(number(quantities[c.ingredientId] ?? '') * (factors[c.ingredientId] ?? 1000)) })) } : {}) };
  }
  async function review(withConsumption: boolean) {
    const payload = input(withConsumption);
    const quote = await apiClient<ProductionQuote>('/inventory/production/quote', { ...scope, method: 'POST', body: JSON.stringify(payload) });
    setPreview(quote); setReviewed(payload); key.current = crypto.randomUUID();
    if (!withConsumption) { setFactors({}); setQuantities(Object.fromEntries(quote.components.map(c => [c.ingredientId, String(c.quantityMilli / 1000).replace('.', ',')]))); }
  }
  return <div className="space-y-4">
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-lg font-semibold">Produção de preparos</h2>{canAdjust && <Button onClick={open}>Nova produção</Button>}</div>
      <p className="text-sm text-muted-foreground">Cadastrar uma receita não significa produzir. Confirmar uma produção baixa os componentes e acrescenta o rendimento real ao estoque do preparo.</p>
      <p className="text-sm">Preparo já produzido antes de usar o sistema? Ative o modo físico e use <strong>Abrir estoque inicial</strong>, sem descontar ingredientes novamente.</p>
      <ContextHelp label="Custos de produção">O custo previsto da receita pode diferir do custo real consumido. O custo médio do estoque pronto considera todas as entradas desta loja. Custos desconhecidos ou parciais precisam ser valorizados antes da produção.</ContextHelp>
    </Card>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {message && <p role="status" className="text-sm text-emerald-700 dark:text-emerald-300">{message}</p>}
    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{recipes.filter(p => p.active || data.links.some(l => l.preparation_id === p.id)).map(p => {
      const physical = data.modes.some(m => m.preparation_id === p.id && m.mode === 'physical');
      const item = ingredients.find(i => i.id === data.links.find(l => l.preparation_id === p.id)?.ingredient_id);
      return <Card key={p.id} className="space-y-3 p-4"><h3 className="font-semibold">{p.name}</h3><p className="text-sm">{physical ? 'Produzido antecipadamente · estoque físico' : 'Sob demanda · expande ingredientes'}</p>
        {physical && item && <><StockStatusBadge status={stockStatus(p.active, item.currentQtyMilli, item.minQtyMilli)} /><p className="text-sm">Saldo: {qty(item.currentQtyMilli, item.unit)} · Mínimo: {qty(item.minQtyMilli, item.unit)}</p><p className="text-sm">Custo médio: {item.avgUnitCostCents === null ? 'Pendente de valorização' : unitMoney(item.knownCostQtyMilli > 0 ? item.knownValueCents * (item.unit === 'kg' || item.unit === 'l' ? 1000000 : 1000) / item.knownCostQtyMilli : 0)} / {item.unit}</p>
          {item.knownCostQtyMilli < item.currentQtyMilli && <p className="text-sm text-amber-700 dark:text-amber-300">Há custo pendente de valorização neste saldo.</p>}<Button variant="secondary" onClick={() => onStock(item.name)}>Consultar saldo e mínimo</Button>
          {canAdjust && !item.hasOpening && item.currentQtyMilli === 0 && <Button variant="secondary" onClick={() => onOpening(item.id)}>Abrir estoque inicial</Button>}</>}
        {canManage && <p className="text-xs text-muted-foreground">Configure o modo desta loja na biblioteca de receitas.</p>}
      </Card>;
    })}</div>
    <Card className="space-y-3 p-4"><h3 className="font-semibold">Produções realizadas</h3><p className="text-xs text-muted-foreground">Últimas 200 produções da loja selecionada.</p>
      {!data.history.length && <p className="text-sm">Nenhuma produção registrada nesta loja.</p>}
      {data.history.map(h => { const corrected = data.corrections.find(c => c.production_id === h.id); return <details key={h.id} className="rounded-lg border border-border p-3"><summary className="cursor-pointer text-sm font-medium">{h.snapshot.name} · {new Date(h.created_at).toLocaleString('pt-BR')} · {corrected ? 'Corrigida' : 'Confirmada'} · {money(h.snapshot.totalCostCents)}</summary>
        <div className="mt-3 space-y-2 text-sm"><p>Receita versão {h.snapshot.revision} · Previsto: {qty(h.snapshot.plannedYieldMilli, h.snapshot.yieldUnit as InventoryUnit)} · Real: {qty(h.snapshot.actualYieldMilli, h.snapshot.yieldUnit as InventoryUnit)}</p><p>Custo real por {h.snapshot.yieldUnit}: {unitMoney(h.snapshot.unitCostCents)}</p><p>Operador: {h.actor_user_id ?? 'Operação de sistema'}</p>
          {h.snapshot.components.map(c => <p key={c.ingredientId}>{c.name}: previsto {qty(c.expectedMilli, c.unit)} · utilizado {qty(c.quantityMilli, c.unit)} · {money(c.valueCents)}</p>)}
          {h.snapshot.notes && <p>Observações: {h.snapshot.notes}</p>}{h.snapshot.justification && <p>Justificativa: {h.snapshot.justification}</p>}
          <details><summary>Movimentações vinculadas</summary>{h.movements.map(m => <p key={m.movementId} className="break-all text-xs">{m.movementId}</p>)}</details>
          {corrected ? <p>Correção: {corrected.reason}</p> : canAdjust && <Button variant="secondary" onClick={() => { setCorrection(h); setReason(''); dialog.current?.showModal(); }}>Corrigir registro feito por engano</Button>}
        </div></details>; })}
    </Card>
    <dialog ref={dialog} aria-labelledby="production-title" className="max-h-[90dvh] w-[calc(100%-2rem)] max-w-3xl overflow-y-auto rounded-xl border border-border bg-card p-5 text-foreground shadow-xl backdrop:bg-black/60" onCancel={e => { if (busy) e.preventDefault(); }}>
      <div className="space-y-4"><h2 id="production-title" className="text-lg font-semibold">{correction ? 'Corrigir registro de produção' : 'Nova produção'}</h2>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {correction ? <><p className="text-sm">Use apenas para registro feito por engano. Ingredientes de uma preparação realizada não são recuperados fisicamente. Para desperdício, registre perda do preparo. A correção exige ausência de saldo anterior do preparo e de movimentos posteriores em todos os itens.</p><label className="block text-sm">Motivo<Input value={reason} onChange={e => setReason(e.target.value)} /></label><Button disabled={busy || reason.trim().length < 5} onClick={() => void action(async () => { await apiClient('/inventory/production/correct', { ...scope, method: 'POST', body: JSON.stringify({ productionId: correction.id, reason }) }); await Promise.all([load(), onSaved()]); dialog.current?.close(); setMessage('Registro corrigido com movimentos compensatórios.'); })}>Confirmar correção</Button></> : <>
          <label htmlFor="production-recipe" className="block text-sm">Receita<select id="production-recipe" aria-label="Receita" className="mt-1 w-full rounded-lg border border-border bg-card p-2" value={selected} onChange={e => { setSelected(e.target.value); const p = recipes.find(r => r.id === e.target.value); setBatches('1'); setYieldValue(String(p?.yieldQuantity ?? '')); setPreview(null); invalidate(); }}><option value="">Selecione</option>{recipes.filter(p => p.active && data.modes.some(m => m.preparation_id === p.id && m.mode === 'physical')).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          <div className="grid gap-3 sm:grid-cols-2"><label className="text-sm">Quantidade de receitas<Input inputMode="decimal" value={batches} onChange={e => { setBatches(e.target.value); if (recipe) setYieldValue(String(number(e.target.value) * recipe.yieldQuantity).replace('.', ',')); setPreview(null); invalidate(); }} /></label><label className="text-sm">Rendimento real ({recipe?.yieldUnit ?? 'unidade da receita'})<Input inputMode="decimal" value={yieldValue} onChange={e => { setYieldValue(e.target.value); invalidate(); }} /></label></div>
          {recipe && <label className="block text-sm">Rendimento desejado ({recipe.yieldUnit})<Input inputMode="decimal" value={String(number(batches) * recipe.yieldQuantity).replace('.', ',')} onChange={e => { const desired = number(e.target.value); setBatches(String(desired / recipe.yieldQuantity)); setYieldValue(e.target.value); setPreview(null); invalidate(); }} /></label>}
          {recipe && <p className="text-sm">Custo previsto da receita: {recipe.cost.totalCostCents === null ? 'Incompleto' : money(recipe.cost.totalCostCents * number(batches))}</p>}
          {recipe && <p className="text-sm">Rendimento previsto: {(number(batches) * recipe.yieldQuantity).toLocaleString('pt-BR')} {recipe.yieldUnit}</p>}
          <label className="block text-sm">Observações<Input value={notes} onChange={e => { setNotes(e.target.value); invalidate(); }} /></label><label htmlFor="production-reason" className="block text-sm">Justificativa das divergências <ContextHelp label="Divergências">Explique alterações nas quantidades consumidas ou no rendimento. O sistema exige ao menos cinco caracteres.</ContextHelp><Input id="production-reason" aria-label="Justificativa das divergências" value={reason} onChange={e => { setReason(e.target.value); invalidate(); }} /></label>
          <Button variant="secondary" disabled={busy || !recipe} onClick={() => void action(() => review(false))}>Calcular componentes previstos</Button>
          {preview && <><div className="overflow-x-auto"><table className="w-full min-w-[560px] text-sm"><thead><tr><th scope="col" className="pr-3 text-left">Componente</th><th scope="col" className="px-2">Previsto</th><th scope="col" className="px-2">Disponível</th><th scope="col" className="pl-2">Utilizado</th></tr></thead><tbody>{preview.components.map(c => { const item = ingredients.find(i => i.id === c.ingredientId); const baseUnit = item?.unit === 'unit' ? 'un.' : item?.unit === 'ml' || item?.unit === 'l' ? 'ml' : 'g'; return <tr key={c.ingredientId}><td className="py-2 pr-2">{item?.name ?? 'Componente'}<label className="block text-xs text-muted-foreground">Unidade ou embalagem<select aria-label={`Unidade de ${item?.name ?? 'componente'}`} className="mt-1 max-w-40 rounded border border-border bg-card p-1" value={factors[c.ingredientId] ?? 1000} onChange={e => { const next = Number(e.target.value); const previous = factors[c.ingredientId] ?? 1000; setQuantities(q => ({...q,[c.ingredientId]:String(number(q[c.ingredientId] ?? '') * previous / next).replace('.', ',')})); setFactors(f => ({...f,[c.ingredientId]:next})); invalidate(); }}><option value={1000}>{baseUnit}</option>{baseUnit !== 'un.' && <option value={1000000}>{baseUnit === 'g' ? 'kg' : 'l'}</option>}{item?.presentations?.filter(p => p.active).map(p => <option key={p.id} value={p.baseQtyMilli}>{p.name}</option>)}</select></label></td><td className="px-2 text-right">{c.expectedMilli / (factors[c.ingredientId] ?? 1000)}</td><td className="px-2 text-right">{c.availableMilli / (factors[c.ingredientId] ?? 1000)}</td><td className="min-w-24"><Input aria-label={`Quantidade utilizada de ${item?.name ?? 'componente'}`} inputMode="decimal" value={quantities[c.ingredientId] ?? ''} onChange={e => { setQuantities(v => ({ ...v, [c.ingredientId]: e.target.value })); invalidate(); }} /></td></tr>; })}</tbody></table></div>
            <Button variant="secondary" disabled={busy} onClick={() => void action(() => review(true))}>Recalcular consumo real</Button>
            <p className="text-sm">Custo real estimado: {money(preview.totalCostCents)} · Por {preview.yieldUnit}: {unitMoney(preview.unitCostCents)}</p>
            {!preview.available && <p role="alert" className="text-sm text-destructive">Há componentes insuficientes. Reponha o estoque antes de produzir.</p>}
            {!preview.completeCost && <p role="alert" className="text-sm text-destructive">Valorize integralmente os componentes pendentes antes de confirmar. Custo desconhecido ou parcial não é zero.</p>}
            <Button disabled={busy || !reviewed || !preview.available || !preview.completeCost} onClick={() => void action(async () => { if (!reviewed) return; await apiClient('/inventory/production/confirm', { ...scope, method: 'POST', body: JSON.stringify({ idempotencyKey: key.current, production: reviewed }) }); await Promise.all([load(), onSaved()]); dialog.current?.close(); setMessage('Produção registrada. Componentes baixados e preparo adicionado ao estoque.'); })}>Confirmar produção e movimentar estoque</Button>
          </>}
        </>}
        <Button variant="secondary" disabled={busy} onClick={() => dialog.current?.close()}>Fechar</Button>
      </div>
    </dialog>
  </div>;
}

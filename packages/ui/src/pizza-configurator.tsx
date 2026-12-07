'use client';
import * as React from 'react';

export interface PizzaConfiguratorDetail {
  id:string; name:string; description:string|null; version:number;
  imageUrl?:string|null;
  sizes:Array<{id:string;variantId:string;name:string;divisions:number[];
    flavors:Array<{id:string;name:string;priceCents:number}>;
    modifierGroups:Array<{id:string;name:string;min:number;max:number;free:number;maxPerOption:number;
      options:Array<{id:string;name:string;priceCents:number;max:number|null}>}>}>;
}
export interface PizzaConfiguration {
  pizzaVersion:number;sizeId:string;parts:1|2|3|4;flavorIds:string[];
  selections:Array<{optionId:string;quantity:number}>;
}
export function PizzaConfigurator<Q extends {unitTotalCents:number}>({detail,initial,initialQuantity=1,initialNotes='',quote,onConfirm}:{
  detail:PizzaConfiguratorDetail; initial?:PizzaConfiguration;
  initialQuantity?:number;initialNotes?:string;
  quote:(selection:PizzaConfiguration)=>Promise<Q>;
  onConfirm:(selection:PizzaConfiguration,quote:Q,quantity:number,notes:string)=>void;
}) {
  const [sizeId,setSizeId]=React.useState(initial?.sizeId??detail.sizes[0]?.id??'');
  const [parts,setParts]=React.useState<1|2|3|4>(initial?.parts??(detail.sizes[0]?.divisions[0]??1) as 1|2|3|4);
  const [flavorIds,setFlavorIds]=React.useState<string[]>(initial?.flavorIds??[]);
  const [selections,setSelections]=React.useState(initial?.selections??[]);
  const [notes,setNotes]=React.useState(initialNotes); const [quantity,setQuantity]=React.useState(initialQuantity);
  const [error,setError]=React.useState(''); const [busy,setBusy]=React.useState(false);
  const [priced,setPriced]=React.useState<{key:string;value:Q}|null>(null);
  const size=detail.sizes.find((s)=>s.id===sizeId);
  const selection:PizzaConfiguration={pizzaVersion:detail.version,sizeId,parts,flavorIds,selections};
  const key=JSON.stringify(selection);
  const ready=flavorIds.length===parts&&flavorIds.every(Boolean);
  React.useEffect(()=>{
    setPriced(null); setError(''); setBusy(false); if(!ready) return;
    let active=true;
    const timer=setTimeout(()=>{
      setBusy(true);
      void quote(JSON.parse(key)).then((value)=>{if(active)setPriced({key,value});})
        .catch((err:unknown)=>{if(active)setError(err instanceof Error?err.message:'Não foi possível calcular a pizza.');})
        .finally(()=>{if(active)setBusy(false);});
    },200);
    return()=>{active=false;clearTimeout(timer);};
  },[key,ready,quote]);
  const money=(n:number)=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(n/100);
  return <form className="pizza-configurator" onSubmit={(event)=>{event.preventDefault();if(priced?.key===key&&!busy)onConfirm(selection,priced.value,quantity,notes);}} style={{display:'grid',gap:16}}>
    {detail.imageUrl&&<img src={detail.imageUrl} alt={detail.name} style={{width:'100%',maxHeight:180,objectFit:'contain',borderRadius:12}}/>}
    <p>{detail.description}</p>
    <label>Tamanho <select aria-label="Tamanho" value={sizeId} onChange={(event)=>{
      const next=detail.sizes.find((s)=>s.id===event.target.value);setSizeId(event.target.value);
      setParts((next?.divisions[0]??1) as 1|2|3|4);setFlavorIds([]);setSelections([]);setPriced(null);
    }}>{detail.sizes.map((s)=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
    <label>Divisão <select aria-label="Divisão" value={parts} onChange={(event)=>{setParts(Number(event.target.value) as 1|2|3|4);setFlavorIds([]);setPriced(null);}}>
      {size?.divisions.map((d)=><option key={d} value={d}>{d===1?'Inteira':`${d} partes`}</option>)}
    </select></label>
    <p aria-live="polite">{Math.max(0,parts-flavorIds.filter(Boolean).length)} parte(s) para escolher</p>
    {Array.from({length:parts},(_,index)=><label key={index}>Sabor {index+1} — 1/{parts}
      <select aria-label={`Sabor ${index+1} — 1/${parts}`} required value={flavorIds[index]??''} onChange={(event)=>{setFlavorIds((current)=>{const next=Array.from({length:parts},(_,i)=>current[i]??'');next[index]=event.target.value;return next;});setPriced(null);}}>
        <option value="">Escolha o sabor</option>{size?.flavors.map((f)=><option key={f.id} value={f.id}>{f.name} · inteira {money(f.priceCents)}</option>)}
      </select>
    </label>)}
    {size?.modifierGroups.map((group)=><fieldset key={group.id}><legend>{group.name} — {group.min>0?'Obrigatório':'Opcional'} (até {group.max}; {group.free} grátis)</legend>
      {group.options.map((option)=><label key={option.id} style={{display:'flex',gap:8,alignItems:'center',justifyContent:'space-between',marginBottom:8}}>
        {option.name} · {money(option.priceCents)}
        <input type="number" min={0} max={Math.min(group.maxPerOption,option.max??group.maxPerOption)} value={selections.find((s)=>s.optionId===option.id)?.quantity??0} onChange={(event)=>{
          const n=Number(event.target.value);setSelections((current)=>[...current.filter((s)=>s.optionId!==option.id),...(n>0?[{optionId:option.id,quantity:n}]:[])]);setPriced(null);
        }} aria-label={`Quantidade de ${option.name}`} style={{width:65}}/>
      </label>)}
    </fieldset>)}
    <label>Observações <textarea aria-label="Observações" maxLength={300} value={notes} onChange={(event)=>setNotes(event.target.value)}/></label>
    <label>Quantidade <input type="number" min={1} max={50} required value={quantity} onChange={(event)=>setQuantity(Math.min(50,Math.max(1,Number(event.target.value))))}/></label>
    {error&&<p role="alert">{error}</p>}
    <button type="submit" disabled={busy||!priced||priced.key!==key}>{busy?'Calculando…':priced?.key===key?`Adicionar · ${money(priced.value.unitTotalCents*quantity)}`:'Complete a pizza'}</button>
  </form>;
}

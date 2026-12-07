'use client';
import * as React from 'react';
import { PizzaConfigurator, type PizzaConfiguration, type PizzaConfiguratorDetail } from './pizza-configurator.js';

export function PizzaConfiguratorDialog<Q extends {unitTotalCents:number}>({detail,initial,initialQuantity,initialNotes,quote,onConfirm,onClose}:{
  detail:PizzaConfiguratorDetail;initial?:PizzaConfiguration;quote:(s:PizzaConfiguration)=>Promise<Q>;
  initialQuantity?:number;initialNotes?:string;
  onConfirm:(s:PizzaConfiguration,q:Q,quantity:number,notes:string)=>void;onClose:()=>void;
}) {
  const ref=React.useRef<HTMLDialogElement>(null);
  React.useEffect(()=>{ref.current?.showModal();return()=>ref.current?.close();},[]);
  return <dialog className="pizza-dialog bg-card text-card-foreground" ref={ref} onCancel={(e)=>{e.preventDefault();onClose();}} aria-label={`Configurar ${detail.name}`} style={{maxWidth:640,width:'calc(100% - 24px)',maxHeight:'90dvh',overflow:'auto',borderRadius:16,padding:24}}>
    <div style={{display:'flex',justifyContent:'space-between',gap:12}}><h2>{detail.name}</h2><button type="button" aria-label="Fechar configuração de pizza" onClick={onClose}>×</button></div>
    <PizzaConfigurator key={`${detail.id}:${initial?.sizeId??''}`} detail={detail} initial={initial} initialQuantity={initialQuantity} initialNotes={initialNotes} quote={quote} onConfirm={onConfirm}/>
  </dialog>;
}

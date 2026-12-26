'use client';

import { useEffect, useState } from 'react';
import { orderWhatsappUrl, type WhatsappOrderSummary } from './order-whatsapp';

const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api';

/** Resolve a persisted order snapshot after confirmation, independently from checkout/cart state. */
export function ConfirmedOrderWhatsapp({ token, orderNumber, storePhone }: {
  token: string; orderNumber: number; storePhone?: string | null;
}) {
  const [result,setResult]=useState<{token:string;url:string|null;failed:boolean}|null>(null);
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setResult(null);
    void fetch(`${base}/public/orders/${encodeURIComponent(token)}`,{cache:'no-store',signal:controller.signal})
      .then(async response=>{
        if(!response.ok) throw new Error('Resumo indisponível');
        const data=await response.json() as WhatsappOrderSummary & {publicToken:string;storePhone?:string|null};
        if(data.publicToken!==token || data.orderNumber!==orderNumber) throw new Error('Pedido divergente');
        const phone=data.storePhone ?? storePhone;
        const url=orderWhatsappUrl(phone,data);
        if(phone && !url) throw new Error('Resumo indisponível');
        if(!controller.signal.aborted)setResult({token,url,failed:false});
      }).catch(()=>{
        if(!controller.signal.aborted)setResult({token,url:null,failed:true});
      });
    return ()=>controller.abort();
  },[token,orderNumber,storePhone,attempt]);
  if(result?.token!==token) return storePhone ? <p role="status">Preparando resumo do pedido para o WhatsApp…</p> : null;
  if(result.url) return <a className="secondary full" target="_blank" rel="noopener noreferrer" href={result.url}>Enviar pedido pelo WhatsApp</a>;
  if(result.failed && storePhone) return <button type="button" className="secondary full" onClick={()=>setAttempt(v=>v+1)}>Tentar carregar resumo para WhatsApp</button>;
  return null;
}

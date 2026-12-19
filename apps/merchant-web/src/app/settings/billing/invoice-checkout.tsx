'use client';
import * as React from 'react';
import { Button } from '@saas/ui';
import { apiClient } from '@/lib/api-client';

export function InvoiceCheckout({tenantId,invoiceId,environment,onRefresh}:{tenantId:string;invoiceId:string;environment:string;onRefresh:()=>void}) {
  const [busy,setBusy]=React.useState(false);
  const [message,setMessage]=React.useState('');
  async function pay(){
    setBusy(true);setMessage('');
    try{
      const result=await apiClient<{state:string;checkoutUrl:string|null}>(`/billing/checkout/${invoiceId}`,{method:'POST',tenantId});
      if(result.checkoutUrl){window.location.assign(result.checkoutUrl);return;}
      setMessage(result.state==='paid'?'Pagamento confirmado.':result.state==='closed'?'Cobrança anterior encerrada. Clique novamente para gerar outra.':'Cobrança em conciliação. Consulte o suporte.');
      if(result.state==='paid')onRefresh();
    }catch(error){setMessage(error instanceof Error?error.message:'Não foi possível abrir o checkout.');}
    finally{setBusy(false);}
  }
  return <div className="my-3 rounded-md border p-3 space-y-2">
    <p className="font-medium">Pagamento online com Mercado Pago</p>
    <p className="text-xs text-muted-foreground">Escolha Pix, boleto ou cartão conforme disponibilidade no checkout seguro. A confirmação atualiza a fatura automaticamente.</p>
    {environment==='sandbox' && <p className="text-xs text-amber-600">Ambiente de teste — não utilize pagamento real.</p>}
    <Button disabled={busy} onClick={()=>void pay()}>{busy?'Consultando…':'Pagar fatura / consultar pagamento'}</Button>
    {message && <p role="status" className="text-sm">{message}</p>}
  </div>;
}

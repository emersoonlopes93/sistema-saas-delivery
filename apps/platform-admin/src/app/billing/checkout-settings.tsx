'use client';
import * as React from 'react';
import { Button, Card, CardContent } from '@saas/ui';
import { platformApiClient } from '@/lib/api-client';
type Settings = {configured:boolean;environment:string;runtimeEnabled:boolean;enabled:boolean;available:boolean};
type Attempt = {id:string;state:string;provider_order_id:string|null;provider_status:string|null;provider_detail:string|null;created_at:string};

export function CheckoutSettings(){
  const [config,setConfig]=React.useState<Settings|null>(null);
  const [error,setError]=React.useState('');
  const [busy,setBusy]=React.useState(false);
  React.useEffect(()=>{void platformApiClient<Settings>('/platform/billing/checkout/settings').then(setConfig).catch(e=>setError(e.message));},[]);
  async function toggle(){
    if(!config)return;
    if(!config.enabled && !window.confirm('Ativar pagamento online das faturas SaaS neste ambiente?'))return;
    setBusy(true);setError('');
    try{setConfig(await platformApiClient<Settings>('/platform/billing/checkout/settings',{method:'POST',body:JSON.stringify({enabled:!config.enabled})}));}
    catch(e){setError(e instanceof Error?e.message:'Não foi possível salvar.');}finally{setBusy(false);}
  }
  return <Card><CardContent className="space-y-3 p-4">
    <h2 className="font-semibold">Pagamento das faturas SaaS · Mercado Pago</h2>
    {config && <><p className="text-sm">Ambiente: {config.environment} · {config.configured?'Credenciais configuradas':'Configuração incompleta'} · {config.available?'Checkout disponível':'Checkout indisponível'}</p>
      <Button variant="outline" disabled={busy||(!config.enabled&&(!config.configured||!config.runtimeEnabled))} onClick={()=>void toggle()}>{config.enabled?'Desabilitar novas cobranças':'Habilitar pagamento online'}</Button></>}
    <p className="text-xs text-muted-foreground">Configure as credenciais exclusivas da plataforma no backend (SAAS_BILLING_MP_*). O checkout permanece separado de pagamentos e split dos pedidos. Desabilitar não impede a conciliação de cobranças existentes.</p>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </CardContent></Card>;
}
export function CheckoutAttempts({invoiceId,onUpdate}:{invoiceId:string;onUpdate:()=>void}){
  const [items,setItems]=React.useState<Attempt[]>([]);
  const [error,setError]=React.useState('');
  const [busy,setBusy]=React.useState(false);
  const load=React.useCallback(async ()=>{
    try{setItems(await platformApiClient<Attempt[]>(`/platform/billing/checkout/invoices/${invoiceId}`));}
    catch(e){setError(e instanceof Error?e.message:'Falha na consulta.');}
  },[invoiceId]);
  React.useEffect(()=>{void load();},[load]);
  async function sync(id:string, orderId?:string){
    setBusy(true);setError('');
    try{await platformApiClient(`/platform/billing/checkout/attempts/${id}/sync`,{method:'POST',body:JSON.stringify({orderId})});await load();onUpdate();}
    catch(e){setError(e instanceof Error?e.message:'Falha na conciliação.');}finally{setBusy(false);}
  }
  return <div className="space-y-2 rounded-md border p-3">
    <h3 className="font-medium">Cobranças Mercado Pago</h3>
    {!items.length&&<p className="text-xs text-muted-foreground">Nenhuma tentativa registrada.</p>}
    {items.map(a=><div key={a.id} className="border-t py-2 text-sm space-y-1">
      <p>{({reserved:'Em criação',open:'Aberta',paid:'Paga',closed:'Encerrada',review:'Requer conciliação'} as Record<string,string>)[a.state]??a.state} · {a.provider_status??'Sem resposta externa'} {a.provider_detail??''}</p>
      <p className="break-all text-xs">{a.provider_order_id??a.id}</p>
      {!a.provider_order_id&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>{const orderId=window.prompt('ID da order localizada na conta Mercado Pago da plataforma');if(orderId)void sync(a.id,orderId.trim());}}>Recuperar identificação externa</Button>}
      {a.provider_order_id&&<Button size="sm" variant="outline" disabled={busy} onClick={()=>void sync(a.id)}>Consultar Mercado Pago</Button>}
    </div>)}
    <p className="text-xs text-muted-foreground">Cobranças abertas ou incertas bloqueiam anulação, revisão e baixa manual para evitar pagamento duplicado. O pagamento confirmado só muda após consulta autenticada ao provedor.</p>
    {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
  </div>;
}

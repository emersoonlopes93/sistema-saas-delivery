'use client';
import * as React from 'react';
import {Button} from './button.js';
import {ModalForm} from './modal-form.js';
type Order={id:string;orderNumber:number;customerName:string;assignmentVersion:number;operationalStatus:string;deliveryAddress:Record<string,unknown>|null};
type Point={latitude:number;longitude:number};
type Driver={userId:string;fullName:string;presence:string;activeRuns:number;location?: (Point&{stale:boolean})|null};
type Snapshot<O extends Order=Order>={orders:O[];drivers:Driver[];storeOrigin?:Point|null};
function point(raw:Record<string,unknown>|Point|null|undefined):Point|null {
  if(!raw)return null;
  const r=raw as Record<string,unknown>,lat=r.latitude??r.lat,lng=r.longitude??r.lng;
  if(lat==null||lng==null||lat===''||lng==='')return null;
  const latitude=Number(lat),longitude=Number(lng);
  return Number.isFinite(latitude)&&Number.isFinite(longitude)&&Math.abs(latitude)<=90&&Math.abs(longitude)<=180&&(latitude!==0||longitude!==0)?{latitude,longitude}:null;
}
function distance(a:Point,b:Point) {
 const t=Math.PI/180,dlat=(b.latitude-a.latitude)*t,dlng=(b.longitude-a.longitude)*t;
 const x=Math.sin(dlat/2)**2+Math.cos(a.latitude*t)*Math.cos(b.latitude*t)*Math.sin(dlng/2)**2;
 return 6371*2*Math.asin(Math.sqrt(Math.min(1,x)));
}
function suggest(s:Snapshot) {
  const origin=point(s.storeOrigin);
  const km=(d:Driver)=>origin&&d.location&&!d.location.stale&&point(d.location)?distance(origin,d.location):Infinity;
  return s.drivers.filter(d=>d.presence==='available').sort((a,b)=>a.activeRuns-b.activeRuns||(km(a)-km(b)||0))[0];
}
type Payload={driverId:string;items:{orderId:string;expectedAssignmentVersion:number}[];allowOffline:boolean;reason?:string};
const labels:Record<string,string>={available:'Disponível',on_route:'Em entrega',paused:'Pausado',offline:'Offline',no_signal:'Sem sinal'};
export function DispatchDialog<S extends Snapshot>({open,onClose,load,submit,onDone,renderPreview}:{open:boolean;onClose:()=>void;load:(signal:AbortSignal)=>Promise<S>;submit:(payload:Payload)=>Promise<unknown>;onDone:()=>void;renderPreview?:(snapshot:S, selected:S["orders"])=>React.ReactNode}) {
  const [snapshot,setSnapshot]=React.useState<S|null>(null),[selected,setSelected]=React.useState<string[]>([]),[driverId,setDriverId]=React.useState(''),[reason,setReason]=React.useState(''),[offline,setOffline]=React.useState(false),[busy,setBusy]=React.useState(false),[error,setError]=React.useState(''),[retry,setRetry]=React.useState(0);
  const requestRef=React.useRef(0);
  const [preview,setPreview]=React.useState(false);
  React.useEffect(()=>{
    if(!open)return;
    const controller=new AbortController();const version=++requestRef.current;
    setSnapshot(null);setSelected([]);setPreview(false);setDriverId('');setOffline(false);setReason('');setError('');setBusy(false);
    void load(controller.signal).then(s=>{if(controller.signal.aborted||version!==requestRef.current)return;setSnapshot(s);const suggested=suggest(s);setDriverId(suggested?.userId??'')}).catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Não foi possível carregar as entregas.')});
    return()=>{controller.abort();requestRef.current++};
  },[open,load,retry]);
  const orders=snapshot?.orders.filter(o=>o.operationalStatus==='ready')??[];
  const drivers=snapshot?.drivers??[];
  const current=drivers.find(d=>d.userId===driverId);
  const needsOffline=Boolean(current&&!['available','on_route'].includes(current.presence));
  const suggested=snapshot?suggest(snapshot):undefined;
  const canSubmit=Boolean(snapshot&&current&&selected.length&&(!needsOffline||(offline&&reason.trim()))&&!busy);
  const confirm=async()=>{
    if(!canSubmit||!current)return;
    const version=requestRef.current;
    setBusy(true);setError('');
    try{
      await submit({driverId:current.userId,items:selected.map(id=>({orderId:id,expectedAssignmentVersion:orders.find(o=>o.id===id)!.assignmentVersion})),allowOffline:needsOffline&&offline,...(reason.trim()?{reason:reason.trim()}: {})});
      if(version===requestRef.current){onClose();onDone()}
    }catch(e){if(version===requestRef.current)setError(e instanceof Error?e.message:'Não foi possível atribuir a rota. Atualize e tente novamente.')}
    finally{if(version===requestRef.current)setBusy(false)}
  };
  const suggestSequence=()=>{
    if(!snapshot)return;
    let anchor=point(snapshot.storeOrigin);
    if(!anchor)return;
    const pool=selected.filter(id=>point(orders.find(o=>o.id===id)?.deliveryAddress));
    const result:string[]=[];
    while(pool.length&&anchor){
      const from=anchor;
      pool.sort((a,b)=>distance(from,point(orders.find(o=>o.id===a)?.deliveryAddress)!)-distance(from,point(orders.find(o=>o.id===b)?.deliveryAddress)!));
      const next=pool.shift()!;result.push(next);anchor=point(orders.find(o=>o.id===next)?.deliveryAddress);
    }
    setSelected([...result,...selected.filter(id=>!result.includes(id))]);
  };
  const move=(id:string,delta:number)=>setSelected(prev=>{const next=[...prev],i=next.indexOf(id),j=i+delta;if(j>=0&&j<next.length){[next[i],next[j]]=[next[j]!,next[i]!]}return next});
  return <ModalForm open={open} onOpenChange={v=>{if(!v&&!busy)onClose()}} title="Montar rota" description="Selecione pedidos prontos e o entregador. A saída é registrada separadamente." submitLabel={'Atribuir '+selected.length+' pedido(s)'} isLoading={busy} footer={<><Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancelar</Button><Button type="submit" disabled={!canSubmit} isLoading={busy}>Atribuir {selected.length} pedido(s)</Button></>} onSubmit={e=>{e.preventDefault();void confirm()}}>
    {error&&<div role="alert" className="rounded-md border border-destructive p-3 text-sm">{error} <button type="button" className="underline" onClick={()=>setRetry(n=>n+1)} disabled={busy}>Atualizar</button></div>}
    {!snapshot&&!error&&<p role="status">Carregando pedidos e entregadores…</p>}
    {snapshot&&<div className="space-y-4">
      <fieldset disabled={busy} className="space-y-2"><legend className="font-semibold">Pedidos prontos ({orders.length})</legend>
        {!orders.length&&<p>Nenhum pedido próprio aguardando atribuição.</p>}
        <div className="max-h-48 overflow-auto space-y-2">{orders.map(o=><label key={o.id} className="flex min-h-11 items-center gap-3 rounded-lg border p-2"><input type="checkbox" checked={selected.includes(o.id)} disabled={!selected.includes(o.id)&&selected.length>=10} onChange={e=>setSelected(prev=>e.target.checked?[...prev,o.id]:prev.filter(id=>id!==o.id))}/><span><strong>#{o.orderNumber} · {o.customerName}</strong><small className="block text-muted-foreground">{String(o.deliveryAddress?.street??o.deliveryAddress?.neighborhood??'Endereço do pedido')}</small></span></label>)}</div>
      </fieldset>
      {selected.length>0&&<section className="space-y-2"><h3 className="font-semibold">Sequência de paradas</h3>{selected.length>1&&point(snapshot.storeOrigin)&&<><Button type="button" variant="outline" size="sm" onClick={suggestSequence} disabled={busy}>Sugerir ordem por proximidade</Button><p className="text-xs text-muted-foreground">Estimativa em linha reta; ajuste a ordem se necessário.</p></>}{selected.map((id,i)=><div key={id} className="flex items-center justify-between gap-2"><span>{i+1}. Pedido #{orders.find(o=>o.id===id)?.orderNumber}</span><span><Button type="button" size="sm" variant="outline" disabled={i===0||busy} onClick={()=>move(id,-1)} aria-label="Antecipar parada">↑</Button> <Button type="button" size="sm" variant="outline" disabled={i===selected.length-1||busy} onClick={()=>move(id,1)} aria-label="Adiar parada">↓</Button></span></div>)}</section>}
      {renderPreview&&selected.length>0&&<><Button type="button" variant="outline" onClick={()=>setPreview(p=>!p)}>{preview?'Ocultar mapa':'Ver destinos no mapa'}</Button>{preview&&renderPreview(snapshot,selected.map(id=>orders.find(o=>o.id===id)!).filter(Boolean) as S["orders"])}</>}
      <fieldset className="space-y-2" disabled={busy}><legend className="font-semibold">Entregador</legend>
        {!drivers.length&&<p>Nenhum entregador vinculado a esta loja.</p>}
        <div className="max-h-48 overflow-auto space-y-2">{drivers.map(d=><label key={d.userId} className="flex min-h-11 items-center gap-3 rounded-lg border p-2"><input type="radio" name="dispatch-driver" checked={driverId===d.userId} onChange={()=>{setDriverId(d.userId);setOffline(false);setReason('')}}/><span><strong>{d.fullName}</strong><small className="block text-muted-foreground">{labels[d.presence]??d.presence} · {d.activeRuns} entrega(s){suggested?.userId===d.userId?' · Sugerido por disponibilidade, carga e proximidade':''}</small></span></label>)}</div>
        {needsOffline&&<div className="space-y-2"><label className="flex gap-2"><input type="checkbox" checked={offline} onChange={e=>setOffline(e.target.checked)}/> Confirmar atribuição manual sem sinal</label><label>Justificativa<input className="block w-full rounded border bg-background p-2" value={reason} onChange={e=>setReason(e.target.value)} maxLength={500}/></label></div>}
      </fieldset>
      {!canSubmit&&<p className="text-sm text-muted-foreground">Selecione ao menos um pedido e um entregador elegível.</p>}
    </div>}
  </ModalForm>;
}

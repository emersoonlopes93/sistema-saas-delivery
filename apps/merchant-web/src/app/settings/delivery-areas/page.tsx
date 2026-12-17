'use client';

import * as React from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { Badge, Button, Card, CardContent, Input, Label, LoadingState } from '@saas/ui';
import { Permissions } from '@saas/permissions';
import { createDeliveryAreaInputSchema, deliveryAreaResponseSchema, deliveryCoverageDecisionSchema, deliveryAreaShapeSchema, deliveryAreaDraftBundleSchema, type DeliveryAreaInput, type DeliveryAreaShape, type DeliveryAreaResponse } from '@saas/contracts';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';

const AreaMap = dynamic(() => import('./area-map'), { ssr: false, loading: () => <p>Preparando editor de mapa…</p> });
const selectClass = 'min-h-11 w-full rounded-md border border-input bg-background px-3 py-2';

export default function DeliveryAreasPage() {
  const { userId,tenantId,storeId,stores,loading,can,catalogEnabled } = useMerchantAdmin();
  if (loading) return <LoadingState message="Carregando unidade…" />;
  if (!catalogEnabled || !can(Permissions.STORE_SETTINGS_MANAGE) || !storeId) return <p role="alert">Selecione uma unidade autorizada para gerenciar entregas.</p>;
  return <Editor key={`${userId}:${tenantId}:${storeId}`} userId={userId} tenantId={tenantId} storeId={storeId} storeName={stores.find(s => s.id===storeId)?.name || 'Unidade ativa'} />;
}

function Editor({ storeName,userId,tenantId,storeId }: { storeName: string;userId:string;tenantId:string;storeId:string }) {
  const [kind,setKind] = React.useState<DeliveryAreaShape['kind']>('radius');
  const [name,setName] = React.useState(''), [description,setDescription] = React.useState(''), [effect,setEffect] = React.useState<'allow'|'exclude'>('allow');
  const [longitude,setLongitude] = React.useState(''), [latitude,setLatitude] = React.useState('');
  const [radius,setRadius] = React.useState('1000'), [min,setMin] = React.useState('0'), [max,setMax] = React.useState('3000');
  const [coordinates,setCoordinates] = React.useState(''), [fee,setFee] = React.useState('0,00'), [priority,setPriority] = React.useState('0');
  const [active,setActive] = React.useState(false), [confirmed,setConfirmed] = React.useState(false);
  const [drafts,setDrafts] = React.useState<DeliveryAreaInput[]>([]), [editing,setEditing] = React.useState<number|null>(null);
  const [error,setError] = React.useState(''), [notice,setNotice] = React.useState(''), [dirty,setDirty] = React.useState(false);
  const [saved,setSaved]=React.useState<DeliveryAreaResponse[]>([]),[selected,setSelected]=React.useState<DeliveryAreaResponse|null>(null);
  const [mode,setMode]=React.useState<'LEGACY'|'SHADOW'>('LEGACY'),[offset,setOffset]=React.useState(0),[total,setTotal]=React.useState(0);
  const [available,setAvailable]=React.useState(false),[loading,setLoading]=React.useState(true),[busy,setBusy]=React.useState(false),[refresh,setRefresh]=React.useState(0);
  const [pointLng,setPointLng]=React.useState(''),[pointLat,setPointLat]=React.useState(''),[pickPoint,setPickPoint]=React.useState(false);
  const [decision,setDecision]=React.useState<ReturnType<typeof deliveryCoverageDecisionSchema.parse>|null>(null);
  const [storeCenter,setStoreCenter]=React.useState<[number,number]|null>(null);
  const creationKey=`delivery-area-intents-v1:${userId}:${tenantId}:${storeId}`;
  const legacyKey=`delivery-area-pending:${userId}:${tenantId}:${storeId}`;
  type CreateIntent={key:string;area:DeliveryAreaInput};
  const [intents,setIntents]=React.useState<CreateIntent[]>([]);
  const [legacyPending,setLegacyPending]=React.useState(false);
  const currentIntent=React.useRef<string|null>(null);
  const draftIntentKeys=React.useRef<Record<number,string>>({});
  function readIntents():CreateIntent[]{try{const parsed=JSON.parse(localStorage.getItem(creationKey)||'[]');return Array.isArray(parsed)?parsed.filter((x:any)=>typeof x?.key==='string'&&createDeliveryAreaInputSchema.safeParse(x?.area).success):[];}catch{return [];}}
  function writeIntents(next:CreateIntent[]){localStorage.setItem(creationKey,JSON.stringify(next));setIntents(next);}
  function removeDraft(index:number){setDrafts(items=>items.filter((_,i)=>i!==index));draftIntentKeys.current=Object.fromEntries(Object.entries(draftIntentKeys.current).flatMap(([i,value])=>Number(i)===index?[]:[[Number(i)>index?Number(i)-1:Number(i),value]]));}
  React.useEffect(()=>{setIntents(readIntents());setLegacyPending(localStorage.getItem(legacyKey)==='pending');},[creationKey,legacyKey]);
  const revision=React.useRef(0);
  function changed(){revision.current++;setDirty(true);setNotice('');}
  const alive=React.useRef(true);const pending=React.useRef(new Set<AbortController>());
  React.useEffect(()=>{alive.current=true;const requests=pending.current;return()=>{alive.current=false;requests.forEach(c=>c.abort());requests.clear();};},[]);
  React.useEffect(()=>{const c=new AbortController();setLoading(true);setAvailable(false);Promise.all([
    apiClient<{items:unknown[];total:number}>(`/delivery-areas?limit=20&offset=${offset}`,{tenantId,storeId,signal:c.signal}),
    apiClient<{mode:'LEGACY'|'SHADOW'}>('/delivery-areas/mode',{tenantId,storeId,signal:c.signal})
  ]).then(([list,current])=>{if(c.signal.aborted)return;setSaved(list.items.map(item=>deliveryAreaResponseSchema.parse(item)));setTotal(list.total);setMode(current.mode);setAvailable(true);setError('');})
    .catch(()=>{if(!c.signal.aborted){setSaved([]);setError('Não foi possível carregar as áreas da unidade. Tente novamente.');}}).finally(()=>{if(!c.signal.aborted)setLoading(false);});return()=>c.abort();},[tenantId,storeId,offset,refresh]);
  React.useEffect(()=>{
    const c=new AbortController();
    const num=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v:typeof v==='string'&&v.trim()&&Number.isFinite(Number(v))?Number(v):null;
    const coords=(obj:Record<string,unknown>|null|undefined):[number,number]|null=>{
      if(!obj)return null;
      const lng=num(obj.longitude??obj.lng),lat=num(obj.latitude??obj.lat);
      return lng!==null&&lat!==null&&lng>=-180&&lng<=180&&lat>=-90&&lat<=90?[lng,lat]:null;
    };
    apiClient<{address?:Record<string,unknown>|null;settings?:Record<string,unknown>|null}>(`/stores/${storeId}`,{tenantId,storeId,signal:c.signal})
      .then(async store=>{
        if(c.signal.aborted||!store)return;
        const direct=coords(store.address)||coords(store.settings);
        if(direct){setStoreCenter(direct);return;}
        const addr=store.address;
        const parts=[addr?.street,addr?.number,addr?.neighborhood,addr?.city,addr?.state,addr?.zipCode,'Brasil'].filter((x):x is string=>typeof x==='string'&&x.trim().length>0);
        if(!parts.length)return;
        const res=await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(parts.join(', '))}`,{signal:c.signal});
        if(!res.ok||c.signal.aborted)return;
        const items=await res.json().catch(()=>[]);
        const first=Array.isArray(items)?items[0]:null;
        const lng=num(first?.lon),lat=num(first?.lat);
        if(!c.signal.aborted&&lng!==null&&lat!==null)setStoreCenter([lng,lat]);
      })
      .catch(()=>{});
    return()=>c.abort();
  },[tenantId,storeId]);
  React.useEffect(() => { const warn = (e: BeforeUnloadEvent) => { if (dirty || drafts.length) e.preventDefault(); }; window.addEventListener('beforeunload',warn); return () => window.removeEventListener('beforeunload',warn); }, [dirty,drafts.length]);
  React.useEffect(()=>{const guard=(e:Event)=>{if((dirty||drafts.length||busy)&&!window.confirm(busy?'Há uma operação em andamento. Ela pode ser concluída na unidade anterior mesmo após a troca. Deseja continuar?':'Há rascunhos nesta unidade. Exporte-os antes de trocar. Deseja continuar?'))e.preventDefault();};window.addEventListener('saas:before-context-change',guard);return()=>window.removeEventListener('saas:before-context-change',guard);},[dirty,drafts.length,busy]);
  React.useEffect(() => {
    const leave = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if ((dirty || drafts.length) && link && !window.confirm('Os rascunhos desta sessão serão descartados. Exporte antes de sair. Deseja continuar?')) {
        event.preventDefault();event.stopImmediatePropagation();
      }
    };
    document.addEventListener('click',leave,true);
    return () => document.removeEventListener('click',leave,true);
  }, [dirty,drafts.length]);
  function shape(): DeliveryAreaShape {
    if (kind==='polygon' || kind==='multipolygon') return deliveryAreaShapeSchema.parse({ kind, geometry: JSON.parse(coordinates) });
    return deliveryAreaShapeSchema.parse({ kind, center: { longitude: longitude.trim() ? Number(longitude) : NaN, latitude: latitude.trim() ? Number(latitude) : NaN }, ...(kind==='radius' ? { radiusMeters: Number(radius) } : { minDistanceMeters: Number(min), maxDistanceMeters: Number(max) }) });
  }
  const preview = React.useMemo(() => { try { return shape(); } catch { return null; } }, [kind,longitude,latitude,radius,min,max,coordinates]);
  const testPointCoordinates=React.useMemo<[number,number]|null>(()=>pointLng.trim()&&pointLat.trim()&&Number.isFinite(Number(pointLng))&&Number.isFinite(Number(pointLat))?[Number(pointLng),Number(pointLat)]:null,[pointLng,pointLat]);
  function buildArea() {
      if (!/^\d+(?:[,.]\d{1,2})?$/.test(fee)) throw new Error('Informe a taxa em reais com até duas casas decimais.');
      const [whole,decimal=''] = fee.replace(',','.').split('.');
      return createDeliveryAreaInputSchema.parse({ name,description:description.trim()||null,effect,shape:shape(),feeCents: effect==='exclude' ? 0 : Number(whole)*100+Number(decimal.padEnd(2,'0')),priority:Number(priority),active,exclusionConfirmed:confirmed });
  }
  function message(e: unknown) { return e instanceof Error && 'issues' in e ? (e as {issues:{message:string}[]}).issues.map(i=>i.message).join(' ') : e instanceof Error ? e.message : 'Revise os dados.'; }
  function validate() {
    try {
      const area=buildArea();
      setDrafts(items => editing===null ? [...items,area] : items.map((item,index) => index===editing ? area : item));
      if (editing===null) { if(currentIntent.current)draftIntentKeys.current[drafts.length]=currentIntent.current;setEditing(drafts.length); }
      setDirty(false); setError(''); setNotice('Rascunho validado nesta sessão. O banco valida a geometria ao salvar.');
    } catch (e) { setNotice(''); setError(message(e)); }
  }
  function restoreShape(previous: DeliveryAreaShape | null) {
    if (!previous) {
      setKind('radius');
      setCoordinates('');
      setLongitude('');
      setLatitude('');
      setRadius('1000');
      setMin('0');
      setMax('3000');
      return;
    }
    setKind(previous.kind);
    if ('geometry' in previous) {
      setCoordinates(JSON.stringify(previous.geometry, null, 2));
    } else {
      setCoordinates('');
      setLongitude(String(previous.center.longitude));
      setLatitude(String(previous.center.latitude));
      if (previous.kind === 'radius') setRadius(String(previous.radiusMeters));
      else {
        setMin(String(previous.minDistanceMeters));
        setMax(String(previous.maxDistanceMeters));
      }
    }
  }
  function loadDraft(area: DeliveryAreaInput,index: number|null,persisted:DeliveryAreaResponse|null=null) {
    if (dirty && !window.confirm('Descartar as alterações do formulário?')) return false;
    currentIntent.current=index===null?null:draftIntentKeys.current[index]||null;setEditing(index);setSelected(persisted); setName(area.name);setDescription(area.description??'');setEffect(area.effect);setKind(area.shape.kind);setFee((area.feeCents/100).toFixed(2));setPriority(String(area.priority));setActive(area.active);setConfirmed(false);
    if ('geometry' in area.shape) setCoordinates(JSON.stringify(area.shape.geometry,null,2));
    else { setLongitude(String(area.shape.center.longitude));setLatitude(String(area.shape.center.latitude));if(area.shape.kind==='radius')setRadius(String(area.shape.radiusMeters));else{setMin(String(area.shape.minDistanceMeters));setMax(String(area.shape.maxDistanceMeters));} }
    setError('');setDirty(false);return true;
  }
  function exportDrafts() {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ format:'03c4-local-drafts-v1',drafts },null,2)],{type:'application/json'}));
    const link=document.createElement('a');link.href=url;link.download='areas-rascunhos.json';link.click();URL.revokeObjectURL(url);
  }
  function newDraft() {
    if (dirty && !window.confirm('Descartar as alterações do formulário?')) return;
    currentIntent.current=null;setEditing(null);setSelected(null);setName('');setDescription('');setEffect('allow');setKind('radius');setCoordinates('');setLongitude('');setLatitude('');setRadius('1000');setMin('0');setMax('3000');setFee('0,00');setPriority('0');setActive(false);setConfirmed(false);setError('');setNotice('');setDirty(false);
  }
  async function importDrafts(file: File | undefined) {
    if (!file) return;
    try {
      if (file.size>512000) throw new Error('O arquivo excede 500 KB.');
      const imported=deliveryAreaDraftBundleSchema.parse(JSON.parse(await file.text())).drafts;
      if ((dirty || drafts.length) && !window.confirm('Substituir os rascunhos desta sessão pelo arquivo?')) return;
      setDrafts(imported);draftIntentKeys.current={};currentIntent.current=null;setEditing(null);setSelected(null);setActive(false);setConfirmed(false);setDirty(false);setError('');setNotice('Rascunhos importados nesta sessão. Exclusões foram desativadas e exigem nova confirmação para ativação.');
    } catch { setError('Não foi possível importar. Verifique o formato e os limites das áreas.'); }
  }
  const inFlight=React.useRef(false);
  async function action(fn:(signal:AbortSignal)=>Promise<void>) {
    if(inFlight.current)return;inFlight.current=true;setBusy(true);setError('');const c=new AbortController();pending.current.add(c);
    try { await fn(c.signal); } catch(e) { if(alive.current&&!c.signal.aborted)setError(message(e)); }
    finally { pending.current.delete(c);inFlight.current=false;if(alive.current)setBusy(false); }
  }
  async function saveArea() { await action(async signal=>{
    const area=structuredClone(buildArea());const submittedRevision=revision.current;const existing=selected;
    let key:string|null=null;
    if(!existing){const stored=readIntents();const previous=stored.find(x=>x.key===currentIntent.current);if(previous&&JSON.stringify(previous.area)!==JSON.stringify(area))throw new Error('Recupere a criação pendente antes de salvar alterações posteriores.');key=previous?.key||crypto.randomUUID();currentIntent.current=key;if(editing!==null)draftIntentKeys.current[editing]=key;if(!previous)writeIntents([...stored,{key,area}]);}
    let result:unknown;
    try {result=await apiClient<unknown>(existing?`/delivery-areas/${existing.id}`:'/delivery-areas',{method:existing?'PATCH':'POST',tenantId,storeId,signal,headers:key?{'Idempotency-Key':key}:undefined,body:JSON.stringify(existing?{expectedVersion:existing.version,area}:area)});}
    catch(e){const status=typeof e==='object'&&e!==null&&'status' in e?Number(e.status):0;if(key&&[400,401,403,404,422].includes(status)){writeIntents(readIntents().filter(x=>x.key!==key));currentIntent.current=null;}throw e;}
    const savedArea=deliveryAreaResponseSchema.parse(result);if(!alive.current||signal.aborted)return;
    if(key){writeIntents(readIntents().filter(x=>x.key!==key));currentIntent.current=null;}
    setSelected(savedArea);if(editing!==null)removeDraft(editing);setEditing(null);const changedSince=revision.current!==submittedRevision;setDirty(changedSince);setNotice(changedSince?`Versão ${savedArea.version} salva. As alterações posteriores continuam pendentes.`:`Área salva na unidade. Versão ${savedArea.version}.`);setRefresh(x=>x+1);
  }); }
  async function recoverIntent(intent:CreateIntent){await action(async signal=>{
    const savedArea=deliveryAreaResponseSchema.parse(await apiClient<unknown>('/delivery-areas',{method:'POST',tenantId,storeId,signal,headers:{'Idempotency-Key':intent.key},body:JSON.stringify(intent.area)}));
    if(!alive.current||signal.aborted)return;writeIntents(readIntents().filter(x=>x.key!==intent.key));
    const draftIndex=Object.entries(draftIntentKeys.current).find(([,key])=>key===intent.key)?.[0];
    if(draftIndex!==undefined){const index=Number(draftIndex);removeDraft(index);if(editing!==null&&editing>index)setEditing(editing-1);else if(editing===index)setEditing(null);}
    if(currentIntent.current===intent.key){currentIntent.current=null;setSelected(savedArea);}
    setNotice(`Criação recuperada: ${savedArea.area.name}. As edições atuais foram preservadas.`);setRefresh(x=>x+1);
  });}
  async function reloadSelected() { if(!selected)return;await action(async signal=>{
    const result=deliveryAreaResponseSchema.parse(await apiClient<unknown>(`/delivery-areas/${selected.id}`,{tenantId,storeId,signal}));
    if(alive.current&&!signal.aborted&&loadDraft(result.area,null,result))setNotice('Versão salva recarregada.');
  }); }
  async function switchMode() { const next=mode==='LEGACY'?'SHADOW':'LEGACY';
    if(!window.confirm(next==='SHADOW'?'Ativar simulação administrativa? O checkout continuará usando zonas nominais.':'Voltar ao modo LEGACY?'))return;
    await action(async signal=>{const result=await apiClient<{mode:'LEGACY'|'SHADOW'}>('/delivery-areas/mode',{method:'PUT',tenantId,storeId,signal,body:JSON.stringify({mode:next,confirmed:true})});if(alive.current&&!signal.aborted){setMode(result.mode);setDecision(null);setNotice('Modo atualizado. O checkout continua usando zonas nominais.');}});
  }
  async function testPoint() { await action(async signal=>{
    if(!pointLng.trim()||!pointLat.trim())throw new Error('Informe longitude e latitude para o teste.');
    const data=await apiClient<unknown>('/delivery-areas/test-point',{method:'POST',tenantId,storeId,signal,body:JSON.stringify({longitude:Number(pointLng),latitude:Number(pointLat)})});
    if(alive.current&&!signal.aborted)setDecision(deliveryCoverageDecisionSchema.parse(data));
  }); }
  return <div className="space-y-6">
    <PageHeader eyebrow={`Configurações · ${storeName}`} title="Áreas de entrega" description="Prepare limites, taxas e regiões bloqueadas da unidade ativa." />
    <div className="flex flex-wrap gap-3"><Link className="text-primary underline" href="/settings/orders">Atendimento e zonas atuais</Link><Badge variant="outline">Modo administrativo: {mode}</Badge><Button type="button" variant="outline" disabled={!available||busy} onClick={()=>void switchMode()}>{mode==='LEGACY'?'Ativar simulação SHADOW':'Voltar para LEGACY'}</Button></div>
    <p role="status" className="rounded-xl border border-border bg-muted p-4 text-sm">A simulação é administrativa. O checkout continua usando as zonas nominais da unidade.</p>
    {legacyPending&&<div role="alert" className="rounded-xl border border-border p-4 text-sm"><p>Há uma criação anterior sem chave de recuperação. Confira as áreas salvas antes de recriá-la.</p><Button type="button" variant="outline" onClick={()=>{if(window.confirm('Você conferiu o resultado da criação anterior?')){localStorage.removeItem(legacyKey);setLegacyPending(false);}}}>Já conferi a criação anterior</Button></div>}
    {intents.length>0&&<div role="alert" className="rounded-xl border border-border p-4 text-sm"><p>Criações aguardando confirmação: recupere com a mesma chave para evitar duplicação.</p>{intents.map(intent=><div key={intent.key} className="flex flex-wrap items-center gap-2"><span>{intent.area.name} · {intent.key}</span><Button type="button" variant="outline" disabled={busy} onClick={()=>void recoverIntent(intent)}>Recuperar criação</Button></div>)}</div>}
    <div className="grid min-w-0 gap-5 xl:grid-cols-[240px_minmax(0,1fr)]">
      <Card><CardContent className="space-y-3 p-4"><h2 className="font-semibold">Áreas salvas na unidade</h2>{loading&&<p>Carregando áreas…</p>}{available&&!saved.length&&<p className="text-sm text-muted-foreground">Nenhuma área salva nesta unidade.</p>}{saved.map(item=><Button key={item.id} variant="outline" disabled={busy} className="h-auto w-full justify-start whitespace-normal text-left" onClick={()=>loadDraft(item.area,null,item)}>{item.area.name} · {item.area.shape.kind} · {item.area.active?'Ativa':'Inativa'} · R$ {(item.area.feeCents/100).toFixed(2).replace('.',',')} · prioridade {item.area.priority} · v{item.version}</Button>)}<div className="flex gap-2"><Button variant="outline" disabled={offset===0||loading} onClick={()=>setOffset(Math.max(0,offset-20))}>Anterior</Button><Button variant="outline" disabled={offset+20>=total||loading} onClick={()=>setOffset(offset+20)}>Próxima</Button></div><Button variant="outline" onClick={()=>setRefresh(x=>x+1)}>Atualizar lista</Button><h2 className="font-semibold">Rascunhos desta sessão</h2><Button variant="outline" disabled={busy} onClick={newDraft}>Nova área</Button>{!drafts.length && <p className="text-sm text-muted-foreground">Nenhum rascunho validado. Comece pelas propriedades da área.</p>}{drafts.map((area,i)=><Button key={i} variant="outline" disabled={busy} className="h-auto w-full justify-start whitespace-normal text-left" onClick={()=>loadDraft(area,i)}>{area.effect==='exclude'?'Bloqueio':'Entrega'} · {area.name} · {area.active?'Ativa proposta':'Inativa'} · prioridade {area.priority}</Button>)}<Button variant="outline" disabled={!drafts.length} onClick={exportDrafts}>Exportar rascunhos</Button><Label htmlFor="draft-import">Recuperar arquivo de rascunhos</Label><Input id="draft-import" disabled={busy} type="file" accept="application/json" onChange={e=>void importDrafts(e.target.files?.[0])} /><p className="text-xs text-muted-foreground">Trocar de unidade descarta rascunhos em memória. Exporte antes de trocar.</p></CardContent></Card>
      <div className="min-w-0 space-y-5">
        <AreaMap geometry={preview} areas={drafts} saved={saved} selectedId={selected?.id} previewEffect={effect} previewActive={active} picking={pickPoint} point={testPointCoordinates} storeCenter={storeCenter} onPoint={(lng,lat)=>{if(pickPoint){setPointLng(String(lng));setPointLat(String(lat));setDecision(null);setPickPoint(false);}else{setLongitude(String(lng));setLatitude(String(lat));changed();}}} onPolygon={geometry=>{setKind('polygon');setCoordinates(JSON.stringify(geometry,null,2));changed();}} onRestoreShape={restoreShape} />
        <Card><CardContent className="space-y-3 p-4"><h2 className="font-semibold">Teste administrativo de cobertura</h2><p className="text-sm text-muted-foreground">Este teste não altera o checkout nem o valor dos pedidos.</p><div className="grid gap-3 sm:grid-cols-2"><div><Label htmlFor="test-lng">Longitude do teste</Label><Input id="test-lng" value={pointLng} onChange={e=>{setPointLng(e.target.value);setDecision(null);}} /></div><div><Label htmlFor="test-lat">Latitude do teste</Label><Input id="test-lat" value={pointLat} onChange={e=>{setPointLat(e.target.value);setDecision(null);}} /></div></div><Button type="button" variant="outline" onClick={()=>{setPickPoint(true);setDecision(null);}}>Selecionar ponto no mapa</Button>{pickPoint&&<><p role="status">Clique no mapa para selecionar o ponto de teste.</p><Button type="button" variant="outline" onClick={()=>setPickPoint(false)}>Cancelar seleção</Button></>}<Button type="button" disabled={!available||busy||mode!=='SHADOW'} onClick={()=>void testPoint()}>Testar cobertura</Button>{mode==='LEGACY'&&<p className="text-sm text-muted-foreground">Ative SHADOW para testar cobertura.</p>}{decision&&<p role="status">{decision.decision==='allowed'?`Coberta: ${decision.areaName} · ${decision.ruleKind} · R$ ${(decision.feeCents/100).toFixed(2).replace('.',',')} · prioridade ${decision.priority} · versão ${decision.ruleVersion}`:decision.decision==='excluded'?`Região bloqueada · versão ${decision.ruleVersion}`:decision.decision==='outside'?'Fora da cobertura':decision.decision==='disabled'?'Simulação desabilitada no modo LEGACY.':'Teste indisponível.'}</p>}</CardContent></Card>
        <Card><CardContent className="p-4 sm:p-6"><form className="space-y-4" onChange={changed} onSubmit={e=>{e.preventDefault();validate();}}>
          <h2 className="font-semibold">Propriedades e alternativa sem mapa</h2>
          {error && <p role="alert" className="text-destructive">{error}</p>}{notice && <p role="status">{notice}</p>}
          <div className="grid gap-4 sm:grid-cols-2">
            <div><Label htmlFor="area-name">Nome da área</Label><Input id="area-name" value={name} onChange={e=>setName(e.target.value)} required maxLength={100} /></div>
            <div><Label htmlFor="area-description">Descrição (opcional)</Label><Input id="area-description" value={description} onChange={e=>setDescription(e.target.value)} maxLength={500} /></div>
            <div><Label htmlFor="area-effect">Finalidade</Label><select id="area-effect" className={selectClass} value={effect} onChange={e=>{setEffect(e.target.value as 'allow'|'exclude');setConfirmed(false);}}><option value="allow">Área de entrega</option><option value="exclude">Região bloqueada da unidade</option></select></div>
            <div><Label htmlFor="area-kind">Formato</Label><select id="area-kind" className={selectClass} value={kind} onChange={e=>setKind(e.target.value as DeliveryAreaShape['kind'])}><option value="radius">Centro e raio</option><option value="polygon">Polígono</option><option value="multipolygon">Múltiplos polígonos</option><option value="distance_band">Faixa de distância em linha reta</option></select></div>
            <div><Label htmlFor="area-fee">Taxa de entrega (R$)</Label><Input id="area-fee" inputMode="decimal" value={effect==='exclude'?'0,00':fee} disabled={effect==='exclude'} onChange={e=>setFee(e.target.value)} /></div>
          </div>
          {kind==='polygon'||kind==='multipolygon' ? <div><Label htmlFor="area-coordinates">Vértices GeoJSON [longitude, latitude]</Label><textarea id="area-coordinates" className={`${selectClass} min-h-40 font-mono text-sm`} value={coordinates} onChange={e=>setCoordinates(e.target.value)} placeholder='{"type":"Polygon","coordinates":[[[longitude,latitude], ...]]}' /><p className="text-xs text-muted-foreground">Anéis fechados; máximo 500 vértices. Edite, insira ou remova os pontos ordenados aqui.</p></div> : <div className="grid gap-4 sm:grid-cols-2">
            <div><Label htmlFor="area-lng">Longitude do centro</Label><Input id="area-lng" value={longitude} inputMode="decimal" onChange={e=>setLongitude(e.target.value)} required /></div>
            <div><Label htmlFor="area-lat">Latitude do centro</Label><Input id="area-lat" value={latitude} inputMode="decimal" onChange={e=>setLatitude(e.target.value)} required /></div>
            {kind==='radius'?<div><Label htmlFor="area-radius">Raio em metros</Label><Input id="area-radius" value={radius} type="number" min={1} max={100000} onChange={e=>setRadius(e.target.value)} /></div>:<><div><Label htmlFor="area-min">Distância mínima (m)</Label><Input id="area-min" value={min} type="number" min={0} onChange={e=>setMin(e.target.value)} /></div><div><Label htmlFor="area-max">Distância máxima (m)</Label><Input id="area-max" value={max} type="number" max={100000} onChange={e=>setMax(e.target.value)} /></div></>}
          </div>}
          <div><Label htmlFor="area-priority">Prioridade (maior valor vence)</Label><Input id="area-priority" type="number" min={-10000} max={10000} value={priority} onChange={e=>setPriority(e.target.value)} /></div>
          <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={active} onChange={e=>{setActive(e.target.checked);setConfirmed(false);}} />Propor área ativa</label>
          {effect==='exclude' && active && <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} />Confirmo que esta região deve bloquear qualquer entrega da unidade.</label>}
          <div className="flex flex-wrap gap-3"><Button type="submit" disabled={busy}>Validar rascunho local</Button><Button type="button" variant="outline" disabled={!available||busy||!name.trim()} onClick={()=>void saveArea()}>{busy?'Salvando…':'Salvar na unidade'}</Button>{selected&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void reloadSelected()}>Recarregar versão salva</Button>}</div>
        </form></CardContent></Card>
      </div>
    </div>
  </div>;
}

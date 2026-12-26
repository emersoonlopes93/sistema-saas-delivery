'use client';

import * as React from 'react';
import { Archive, CheckSquare, Pause, Play, RotateCcw, X } from 'lucide-react';
import { Button } from './button.js';
import { ModalForm } from './modal-form.js';
import type { OrganizationItem } from './catalog-organization.js';

type Request = <T>(path:string,body:unknown|undefined,signal:AbortSignal)=>Promise<T>;
type Status = OrganizationItem['status'];
type Kind = 'simple'|'combo'|'pizza';
type VisibleItem = {id:string;name:string;category_id:string;product_kind:Kind;commercial_status:Status;updated_at?:string};
type Selection = {id:string;name:string;status:Status;kind:string;updated_at:string;categoryId:string};
type Snapshot = {items:OrganizationItem[];complete:boolean;canManage:boolean;canCommercial:boolean;canReorder:boolean};
type Action = 'pause'|'activate'|'archive'|'restore';
const labels:Record<Action,string> = {pause:'Pausar',activate:'Ativar / publicar',archive:'Arquivar',restore:'Restaurar'};
const eligible = (item:Selection,action:Action) => action==='pause'?item.status==='active':action==='activate'?['paused','draft'].includes(item.status):action==='archive'?item.status!=='archived':item.status==='archived';
const errorMessage = (e:unknown) => e instanceof Error?e.message:'Não foi possível concluir a alteração.';
const snapshotPath = (categoryId:string) => '/catalog/organization?'+new URLSearchParams({section:'products',parentId:categoryId});
const fromSnapshot = (row:OrganizationItem,categoryId:string):Selection => ({id:row.id,name:row.name,status:row.status,kind:row.kind,updated_at:row.updated_at,categoryId});

export function useCatalogProductBulk({request,enabled,scopeKey,onChanged}:{request:Request;enabled:boolean;scopeKey:string;onChanged:()=>void|Promise<void>}) {
  const [permissions,setPermissions]=React.useState<Snapshot|null>(null);
  const [active,setActive]=React.useState(false);
  const [selected,setSelected]=React.useState<Map<string,Selection>>(new Map());
  const [busy,setBusy]=React.useState(false);
  const [notice,setNotice]=React.useState('');
  const [error,setError]=React.useState('');
  const [failures,setFailures]=React.useState<string[]>([]);
  const [confirmation,setConfirmation]=React.useState<Action|null>(null);
  const life=React.useRef<AbortController|null>(null);
  const lock=React.useRef(false);
  const refreshRef=React.useRef(onChanged);
  refreshRef.current=onChanged;

  React.useEffect(()=>{
    const controller=new AbortController();life.current=controller;
    lock.current=false;setPermissions(null);setActive(false);setSelected(new Map());setBusy(false);setNotice('');setError('');setFailures([]);setConfirmation(null);
    if(enabled)void request<Snapshot>('/catalog/organization?section=categories',undefined,controller.signal).then(result=>{
      if(!controller.signal.aborted)setPermissions(result);
    }).catch(()=>{/* Normal product editing remains usable when organization is unavailable. */});
    return ()=>controller.abort();
  },[request,enabled,scopeKey]);

  const canManage=Boolean(enabled&&permissions?.canManage);
  const canOrder=Boolean(enabled&&permissions?.canReorder&&permissions.complete);
  const canSelect=(item:VisibleItem)=>canManage&&(item.product_kind==='simple'||Boolean(permissions?.canCommercial));
  const count=selected.size;
  const actionCount=(action:Action)=>Array.from(selected.values()).filter(row=>eligible(row,action)).length;

  function toggleMode(){if(!canManage||lock.current)return;setActive(value=>!value);setSelected(new Map());setConfirmation(null);setNotice('');setError('');setFailures([]);}
  function clear(){if(!lock.current){setSelected(new Map());setError('');setFailures([]);setNotice('');}}
  async function selectVisible(items:VisibleItem[]) {
    if(!canManage||!active||lock.current||!life.current)return;
    const candidates=items.filter(canSelect);
    if(candidates.length===0)return;
    if(candidates.every(row=>selected.has(row.id))){
      setSelected(prev=>{const next=new Map(prev);for(const row of candidates)next.delete(row.id);return next;});return;
    }
    const signal=life.current.signal;
    lock.current=true;setBusy(true);setError('');setNotice('');setFailures([]);
    try{
      const next=new Map(selected);
      const missing=candidates.filter(row=>!selected.has(row.id));
      // The displayed item may not have a revision on older API responses. Use
      // an authoritative scoped snapshot in that case, never an unversioned write.
      const snapshots=new Map<string,Snapshot>();
      for(const item of missing){
        if(signal.aborted)return;
        let version=item.updated_at;
        if(!version){
          let snapshot=snapshots.get(item.category_id);
          if(!snapshot){snapshot=await request<Snapshot>(snapshotPath(item.category_id),undefined,signal);snapshots.set(item.category_id,snapshot);}
          const row=snapshot.items.find(row=>row.id===item.id);
          if(!snapshot.canManage||!row||row.status!==item.commercial_status||row.kind!==item.product_kind)throw new Error('O cardápio mudou. Confira a lista antes de selecionar novamente.');
          version=row.updated_at;
        }
        if(!version)throw new Error('Não foi possível confirmar a situação deste produto.');
        next.set(item.id,{id:item.id,name:item.name,status:item.commercial_status,kind:item.product_kind,updated_at:version,categoryId:item.category_id});
      }
      if(!signal.aborted)setSelected(next);
    }catch(e){if(!signal.aborted)setError(errorMessage(e));}
    finally{if(!signal.aborted){lock.current=false;setBusy(false);}}
  }
  async function selectCategory(categoryId:string,categoryName:string,archivedOnly=false,fixedKind?:Kind){
    if(!canManage||!active||lock.current||!life.current)return;
    const signal=life.current.signal;
    lock.current=true;setBusy(true);setError('');setNotice('');setFailures([]);
    try{
      const snapshot=await request<Snapshot>(snapshotPath(categoryId),undefined,signal);
      if(signal.aborted)return;
      if(!snapshot.complete)throw new Error('Esta categoria contém mais de 1.000 itens. Selecione os produtos por página para não deixar itens de fora.');
      if(!snapshot.canManage)throw new Error('Seu perfil não pode alterar os produtos desta categoria.');
      const targets=snapshot.items.filter(row=>(!fixedKind||row.kind===fixedKind)&&(row.kind==='simple'||snapshot.canCommercial)&&(archivedOnly?row.status==='archived':row.status!=='archived'));
      if(!targets.length){setNotice('Nenhum produto elegível nesta categoria.');return;}
      setSelected(prev=>{const next=new Map(prev);for(const row of targets)if(!next.has(row.id))next.set(row.id,fromSnapshot(row,categoryId));return next;});
      setNotice(`${targets.length} itens de ${categoryName} selecionados, incluindo outras páginas.`);
    }catch(e){if(!signal.aborted)setError(errorMessage(e));}
    finally{if(!signal.aborted){lock.current=false;setBusy(false);}}
  }
  function deselectCategory(categoryId:string){
    if(lock.current)return;
    setSelected(prev=>new Map(Array.from(prev).filter(([,item])=>item.categoryId!==categoryId)));
    setNotice('');setError('');
  }
  async function apply(event:React.FormEvent){
    event.preventDefault();const action=confirmation;
    if(!action||!canManage||lock.current||!life.current)return;
    const targets=Array.from(selected.values()).filter(row=>eligible(row,action));
    if(!targets.length)return;
    const signal=life.current.signal;
    lock.current=true;setBusy(true);setConfirmation(null);setError('');setNotice('');setFailures([]);
    const failed:string[]=[];const completed=new Set<string>();
    try{
      for(let i=0;i<targets.length;i+=10){
        if(signal.aborted)return;
        const chunk=targets.slice(i,i+10);
        try{
          const result=await request<{results:Array<{id:string;ok:boolean;message?:string}>}>('/catalog/organization/actions',{items:chunk.map(item=>({section:'products',id:item.id,action,expectedStatus:item.status,expectedUpdatedAt:item.updated_at}))},signal);
          for(const item of chunk){const outcome=result.results.find(row=>row.id===item.id);
            if(outcome?.ok)completed.add(item.id);else failed.push(item.name+': '+(outcome?.message??'Confira a situação atual.'));}
        }catch(e){if(signal.aborted)return;for(const item of chunk)failed.push(item.name+': '+errorMessage(e));}
        if(!signal.aborted)setNotice(`${Math.min(i+10,targets.length)} de ${targets.length} processados…`);
      }
      if(signal.aborted)return;
      setSelected(new Map());setFailures(failed);
      setNotice(`${completed.size} de ${targets.length} itens alterados.`);
      await refreshRef.current();
    }catch(e){if(!signal.aborted)setError(errorMessage(e));}
    finally{if(!signal.aborted){lock.current=false;setBusy(false);}}
  }

  return {active,canManage,canOrder,canSelect,selected,count,busy,notice,error,failures,confirmation,setConfirmation,actionCount,toggleMode,clear,selectVisible,selectCategory,deselectCategory,apply};
}

type Bulk = ReturnType<typeof useCatalogProductBulk>;
export function ProductBulkToolbar({bulk,visible}:{bulk:Bulk;visible:VisibleItem[]}) {
  if(!bulk.active)return null;
  const candidates=visible.filter(bulk.canSelect);
  const all=candidates.length>0&&candidates.every(row=>bulk.selected.has(row.id));
  const actions:Action[]=['pause','activate','archive','restore'];
  const icons={pause:Pause,activate:Play,archive:Archive,restore:RotateCcw};
  const confirmation=bulk.confirmation;
  return <section aria-label="Ações em lote de produtos" className="catalog-org catalog-org-actions min-w-0 space-y-2 rounded-xl border border-border bg-card p-2 sm:p-3">
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <label className="flex min-h-11 min-w-0 items-center gap-2 text-sm"><input type="checkbox" aria-label="Selecionar itens desta página" checked={all} disabled={bulk.busy||!candidates.length} onChange={()=>void bulk.selectVisible(candidates)}/> Selecionar página ({candidates.length})</label>
      <strong className="text-sm">{bulk.count} selecionados</strong>
      <Button type="button" variant="ghost" size="sm" disabled={bulk.busy} onClick={bulk.clear}><X size={16}/> Limpar</Button>
    </div>
    {bulk.count>0&&<div className="flex flex-wrap gap-2">
      {actions.map(action=>{const count=bulk.actionCount(action),Icon=icons[action];return count>0&&<Button key={action} type="button" variant="outline" className="min-h-11 max-w-full gap-1.5 whitespace-normal px-2.5 sm:px-4" disabled={bulk.busy} onClick={()=>bulk.setConfirmation(action)}><Icon size={16}/> {labels[action]} ({count})</Button>;})}
    </div>}
    <p className="text-xs text-muted-foreground">A seleção permanece ao mudar de página. A seleção de categoria inclui todos os itens elegíveis, mesmo fora da busca atual.</p>
    {bulk.busy&&<p role="status" className="text-sm">Processando…</p>}
    {bulk.error&&<p role="alert" className="text-sm text-destructive">{bulk.error}</p>}
    {bulk.notice&&<p role="status" className="text-sm">{bulk.notice}</p>}
    {bulk.failures.length>0&&<div role="alert" className="space-y-1 text-sm"><strong>Itens não alterados</strong><ul className="list-disc pl-5">{bulk.failures.map((failure,index)=><li key={index}>{failure}</li>)}</ul><p>Confira os itens e selecione-os novamente para tentar outra vez.</p></div>}
    <ModalForm open={confirmation!==null} onOpenChange={open=>{if(!open)bulk.setConfirmation(null);}} title={confirmation?`${labels[confirmation]} ${bulk.actionCount(confirmation)} itens?`:''} onSubmit={bulk.apply} submitLabel="Confirmar" isLoading={bulk.busy} disableDirtyGuard contentClassName="catalog-org-dialog">
      <p className="text-sm">{confirmation==='pause'?'Os itens ativos ficarão indisponíveis em todas as lojas.':confirmation==='activate'?'Os itens pausados serão reativados e rascunhos válidos serão publicados em todas as lojas.':confirmation==='archive'?'Os produtos sairão do catálogo ativo em todas as lojas. Os pedidos anteriores serão preservados; combos que usam esses itens poderão ser afetados.':'Os itens arquivados serão restaurados sem publicação automática.'}</p>
      {confirmation&&bulk.count>bulk.actionCount(confirmation)&&<p className="mt-2 text-sm">{bulk.count-bulk.actionCount(confirmation)} {bulk.count-bulk.actionCount(confirmation)===1?'item não elegível para esta ação será ignorado.':'itens não elegíveis para esta ação serão ignorados.'}</p>}
    </ModalForm>
  </section>;
}

export function ProductBulkCheckbox({bulk,item}:{bulk:Bulk;item:VisibleItem}){
  if(!bulk.active||!bulk.canSelect(item))return null;
  return <label className="catalog-org flex min-h-11 w-11 shrink-0 items-center justify-center" style={{background:'transparent',border:0,padding:0}}>
    <input type="checkbox" aria-label={'Selecionar '+item.name} checked={bulk.selected.has(item.id)} disabled={bulk.busy} onChange={()=>void bulk.selectVisible([item])}/>
  </label>;
}

export function ProductCategorySelection({bulk,id,name,archivedOnly=false,fixedKind}:{bulk:Bulk;id:string;name:string;archivedOnly?:boolean;fixedKind?:Kind}){
  if(!bulk.active)return null;
  const selectedCount=Array.from(bulk.selected.values()).filter(item=>item.categoryId===id).length;
  return <div className="flex min-w-0 flex-wrap items-center gap-1">
    <Button variant="outline" size="sm" className="min-h-11 max-w-full gap-1.5 whitespace-normal" type="button" disabled={bulk.busy} aria-label={'Selecionar todos os itens de '+name} onClick={()=>void bulk.selectCategory(id,name,archivedOnly,fixedKind)}><CheckSquare size={15}/> Selecionar categoria{selectedCount>0?` (${selectedCount})`:''}</Button>
    {selectedCount>0&&<Button variant="ghost" size="sm" type="button" disabled={bulk.busy} aria-label={'Limpar seleção de '+name} onClick={()=>bulk.deselectCategory(id)}><X size={15}/></Button>}
  </div>;
}

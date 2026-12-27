'use client';

import * as React from 'react';
import { ArrowDown, ArrowUp, Archive, GripVertical, Layers, Search, X } from 'lucide-react';
import { Button } from './button.js';
import { ModalForm } from './modal-form.js';

export type OrganizationSection = 'categories' | 'products' | 'groups' | 'options';
type ItemStatus = 'active' | 'draft' | 'paused' | 'archived';
export type OrganizationItem = { id:string; name:string; position:number; status:ItemStatus; kind:string; updated_at:string; item_count:number; category_name:string|null };
type Snapshot = {items:OrganizationItem[];complete:boolean;canReorder:boolean;canManage:boolean;canCommercial:boolean};
type Action = 'archive'|'restore'|'activate'|'pause'|'move';
type Request = <T>(path:string,body:unknown|undefined,signal:AbortSignal)=>Promise<T>;
const labels:Record<ItemStatus,string>={active:'Disponível',draft:'Rascunho',paused:'Pausado',archived:'Arquivado'};
const actionLabels:Record<Action,string>={archive:'Arquivar',restore:'Restaurar',activate:'Publicar / reativar',pause:'Pausar vendas',move:'Mudar categoria'};
const kindLabels:Record<string,string>={simple:'Produto',combo:'Combo',pizza:'Pizza'};
const endpoint=(section:OrganizationSection,parent='')=>'/catalog/organization?'+new URLSearchParams({section,...(parent?{parentId:parent}:{})});
const message=(error:unknown)=>error instanceof Error?error.message:'Não foi possível concluir a alteração.';
const ids=(items:OrganizationItem[])=>items.map(x=>x.id);
export function moveOrganizationItem(order:string[],source:string,target:string):string[] {
  const from=order.indexOf(source),to=order.indexOf(target);
  if(from<0||to<0||from===to)return order;
  const changed=order.slice();changed.splice(from,1);changed.splice(to,0,source);return changed;
}

export function CatalogOrganizationPanel({request,initialSection='categories',initialKind='',fixedCategories=false,reorderOnly=false,onEditCategory,onCreateCategory,onChanged,revision=0,readOnly=false}:{
  request:Request;initialSection?:OrganizationSection;initialKind?:string;fixedCategories?:boolean;reorderOnly?:boolean;
  onEditCategory?:(id:string)=>void;onCreateCategory?:()=>void;onChanged?:()=>void|Promise<void>;revision?:number;readOnly?:boolean;
}) {
  const [section,setSection]=React.useState<OrganizationSection>(initialSection);
  const [parent,setParent]=React.useState('');
  const [kind,setKind]=React.useState(initialKind);
  const [status,setStatus]=React.useState<'all'|'current'|'archived'|'draft'|'paused'|'active'>('all');
  const [search,setSearch]=React.useState('');
  const [snapshot,setSnapshot]=React.useState<Snapshot|null>(null);
  const [categories,setCategories]=React.useState<OrganizationItem[]>([]);
  const [groups,setGroups]=React.useState<OrganizationItem[]>([]);
  const [selected,setSelected]=React.useState<Set<string>>(new Set());
  const [busy,setBusy]=React.useState(false);
  const [loading,setLoading]=React.useState(true);
  const [error,setError]=React.useState('');
  const [notice,setNotice]=React.useState('');
  const [failures,setFailures]=React.useState<string[]>([]);
  const [confirmation,setConfirmation]=React.useState<Action|null>(null);
  const [moveTarget,setMoveTarget]=React.useState('');
  const [refresh,setRefresh]=React.useState(0);
  const [dragTarget,setDragTarget]=React.useState('');
  const [dragSource,setDragSource]=React.useState('');
  const drag=React.useRef<{source:string;target:string;pointer:number}|null>(null);
  const life=React.useRef<AbortController|null>(null);
  const operation=React.useRef(false);
  React.useEffect(()=>{const c=new AbortController();life.current=c;return()=>c.abort();},[]);
  React.useEffect(()=>{
    const c=new AbortController();
    setLoading(true);setSnapshot(null);setError('');setSelected(new Set());
    if(section==='options'&&!parent){setLoading(false);return()=>c.abort();}
    void request<Snapshot>(endpoint(section,parent),undefined,c.signal).then(data=>{
      if(!c.signal.aborted)setSnapshot(data);
    }).catch(e=>{if(!c.signal.aborted)setError(message(e));}).finally(()=>{if(!c.signal.aborted)setLoading(false);});
    return()=>c.abort();
  },[request,section,parent,refresh,revision]);
  React.useEffect(()=>{
    const c=new AbortController();
    void request<Snapshot>(endpoint('categories'),undefined,c.signal).then(v=>{if(!c.signal.aborted)setCategories(v.items);}).catch(()=>{});
    if(section==='options')void request<Snapshot>(endpoint('groups'),undefined,c.signal).then(v=>{if(!c.signal.aborted)setGroups(v.items);}).catch(e=>{if(!c.signal.aborted)setError(message(e));});
    return()=>c.abort();
  },[request,section,refresh,revision]);
  React.useEffect(()=>{setSelected(new Set());},[kind,status,search]);

  const items=snapshot?.items??[];
  const isProducts=section==='products',isCategories=section==='categories';
  const visible=items.filter(x=>(!kind||!isProducts||kind===x.kind)&&(!search.trim()||x.name.toLocaleLowerCase('pt-BR').includes(search.trim().toLocaleLowerCase('pt-BR')))&&(status==='all'||(status==='current'?x.status!=='archived':x.status===status)));
  const reorderAllowed=Boolean(snapshot?.canReorder&&snapshot.complete&&!readOnly&&visible.length===items.length&&!search.trim()&&status==='all'&&(!isProducts||!kind));
  const canManage=(x:OrganizationItem)=>!reorderOnly&&!readOnly&&Boolean(snapshot?.canManage)&&(isCategories||isProducts&&(x.kind==='simple'||Boolean(snapshot?.canCommercial)));
  const selectedItems=visible.filter(x=>selected.has(x.id)&&canManage(x));
  const selectable=visible.filter(canManage);
  const allSelected=selectable.length>0&&selectable.every(x=>selected.has(x.id));
  const availableActions:Action[]=selectedItems.length===0?[]:isCategories?
    [...(selectedItems.every(x=>x.status!=='archived')?['archive' as const]:[]),...(selectedItems.every(x=>x.status==='archived')?['restore' as const]:[])]:
    [...(selectedItems.every(x=>x.status!=='archived')?['archive' as const]:[]),...(selectedItems.every(x=>x.status==='archived')?['restore' as const]:[]),
      ...(selectedItems.every(x=>x.status==='active')?['pause' as const]:[]),
      ...(selectedItems.every(x=>x.status==='draft'||x.status==='paused')?['activate' as const]:[]),
      ...(selectedItems.every(x=>x.status!=='archived'&&x.kind!=='pizza')?['move' as const]:[])];

  function changeSection(next:OrganizationSection) {setSection(next);setParent('');setKind('');setStatus('all');setSearch('');setNotice('');setFailures([]);}
  async function reorder(source:string,target:string){
    if(!reorderAllowed||operation.current||!life.current)return;
    const next=moveOrganizationItem(ids(items),source,target);
    if(next.every((id,i)=>id===items[i]?.id))return;
    operation.current=true;setBusy(true);setError('');setNotice('');
    const previous=snapshot!;
    setSnapshot({...previous,items:next.map(id=>items.find(x=>x.id===id)!)});
    const signal=life.current.signal;
    try{
      await request('/catalog/organization/reorder',{section,...(parent?{parentId:parent}:{}),expected:ids(items),order:next},signal);
      if(!signal.aborted){setNotice('Ordem salva no cardápio.');await onChanged?.();}
    }catch(e){if(!signal.aborted){setSnapshot(previous);setError(message(e));}}
    finally{operation.current=false;if(!signal.aborted){setBusy(false);setRefresh(v=>v+1);}}
  }
  function finishDrag(event:React.PointerEvent,commit:boolean){
    const current=drag.current;
    if(!current||event.pointerId!==current.pointer)return;
    drag.current=null;setDragSource('');setDragTarget('');
    if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);
    if(commit&&current.target)void reorder(current.source,current.target);
  }
  async function applyAction(event:React.FormEvent){
    event.preventDefault();
    const action=confirmation;
    if(!action||operation.current||!life.current||!availableActions.includes(action)||action==='move'&&!moveTarget)return;
    const signal=life.current.signal;
    const targets=selectedItems.slice();
    setConfirmation(null);setBusy(true);operation.current=true;setError('');setNotice('');setFailures([]);
    const failed:string[]=[];let succeeded=0;
    try{
      for(let i=0;i<targets.length;i+=10){
        if(signal.aborted)break;
        const chunk=targets.slice(i,i+10);
        try{
          const result=await request<{results:Array<{id:string;ok:boolean;message?:string}>}>('/catalog/organization/actions',{items:chunk.map(item=>({section,id:item.id,action,expectedStatus:item.status,expectedUpdatedAt:item.updated_at,...(action==='move'?{categoryId:moveTarget}:{})}))},signal);
          for(const item of chunk){
            const outcome=result.results.find(x=>x.id===item.id);
            if(outcome?.ok)succeeded++;
            else failed.push(item.name+': '+(outcome?.message??'Confira a situação atual antes de tentar novamente.'));
          }
        }catch(e){if(signal.aborted)break;for(const item of chunk)failed.push(item.name+': '+message(e));}
        if(!signal.aborted)setNotice(`${Math.min(i+10,targets.length)} de ${targets.length} processados…`);
      }
      if(!signal.aborted){setNotice(succeeded+' de '+targets.length+' itens alterados.');setFailures(failed);await onChanged?.();}
    }catch(e){if(!signal.aborted)setError(message(e));}
    finally{operation.current=false;if(!signal.aborted){setBusy(false);setRefresh(v=>v+1);}}
  }
  const statusLabel=(x:OrganizationItem)=>isCategories?(x.status==='active'?'Ativa':'Arquivada'):labels[x.status];
  const selectClass='catalog-org-input min-h-11 w-full rounded-lg border border-input bg-background px-3 text-sm';
  return <section className="catalog-org space-y-4 rounded-2xl border border-border bg-card p-3 sm:p-5">
    {!fixedCategories&&<nav aria-label="O que organizar" className="flex flex-wrap gap-2">
      {([['categories','Categorias'],['products','Produtos e combos'],['groups','Complementos'],['options','Itens de complemento']] as const).map(([key,label])=>
        <Button key={key} type="button" variant={section===key?'primary':'outline'} disabled={busy} aria-pressed={section===key} onClick={()=>changeSection(key)}>{label}</Button>)}
    </nav>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div><h2 className="text-base font-semibold">{isCategories?'Categorias':isProducts?'Produtos e combos':section==='groups'?'Grupos de complementos':'Itens de complemento'}</h2>
      <p className="text-sm text-muted-foreground">{isCategories?'A ordem também será exibida no cardápio.':isProducts?'Escolha uma categoria para reorganizar os produtos.':'A ordem da biblioteca é compartilhada; as regras específicas de cada produto são preservadas.'}</p></div>
      {isCategories&&onCreateCategory&&!readOnly&&<Button type="button" disabled={busy} onClick={onCreateCategory}>Nova categoria</Button>}
    </div>
    {isProducts&&<div className="grid gap-2 sm:grid-cols-2"><label className="text-sm">Categoria<select className={selectClass} disabled={busy} value={parent} onChange={e=>{setParent(e.target.value);setNotice('');setFailures([]);}}><option value="">Todas as categorias</option>{categories.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <label className="text-sm">Tipo<select className={selectClass} disabled={busy} value={kind} onChange={e=>setKind(e.target.value)}><option value="">Todos os tipos</option><option value="simple">Produtos</option><option value="combo">Combos</option><option value="pizza">Pizzas</option></select></label></div>}
    {section==='options'&&<label className="block text-sm">Grupo de complementos<select className={selectClass} disabled={busy} value={parent} onChange={e=>setParent(e.target.value)}><option value="">Selecione um grupo</option>{groups.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
    {!reorderOnly&&<div className="grid gap-2 sm:grid-cols-2">
      <label className="relative block"><span className="sr-only">Buscar itens</span><Search className="pointer-events-none absolute left-3 top-3 h-4 w-4"/><input className={selectClass+' pl-9'} placeholder="Buscar pelo nome" value={search} disabled={busy} onChange={e=>setSearch(e.target.value)}/></label>
      {(isCategories||isProducts)&&<label><span className="sr-only">Situação</span><select className={selectClass} value={status} disabled={busy} onChange={e=>setStatus(e.target.value as typeof status)}><option value="all">Todas as situações</option><option value="current">Não arquivados</option><option value="archived">Arquivados</option>{isProducts&&<><option value="active">Disponíveis</option><option value="draft">Rascunhos</option><option value="paused">Pausados</option></>}</select></label>}
    </div>}
    {snapshot&&!snapshot.complete&&<p role="alert" className="text-sm">Há mais de 1.000 itens. Escolha uma categoria para trabalhar com uma lista menor. A reorganização da lista parcial está bloqueada.</p>}
    {reorderAllowed&&items.length>1&&<p className="flex items-center gap-2 text-sm text-muted-foreground"><GripVertical size={18}/> Arraste pela alça ou use as setas. A ordem é salva automaticamente.</p>}
    {!reorderAllowed&&snapshot?.canReorder&&items.length>1&&<p className="text-xs text-muted-foreground">Limpe os filtros para reorganizar a lista completa.</p>}
    {error&&<p role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm text-destructive">{error}</p>}
    {notice&&<p role="status" className="text-sm font-medium">{notice}</p>}
    {failures.length>0&&<div role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm"><strong>Itens que precisam de revisão</strong><ul className="list-disc pl-5">{failures.map((x,i)=><li key={i}>{x}</li>)}</ul></div>}
    {busy&&<p role="status" className="text-sm">Salvando alterações…</p>}
    {loading&&<p role="status" className="text-sm">Carregando…</p>}
    {selectable.length>0&&<div className="flex flex-wrap items-center gap-3 border-b border-border pb-2">
      <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={allSelected} disabled={busy} onChange={()=>setSelected(allSelected?new Set():new Set(selectable.map(x=>x.id)))}/> Selecionar {selectable.length} exibidos</label>
      {selectedItems.length>0&&<><strong className="text-sm">{selectedItems.length} selecionados</strong><Button type="button" variant="ghost" size="sm" disabled={busy} onClick={()=>setSelected(new Set())}><X size={16}/> Limpar</Button></>}
    </div>}
    {selectedItems.length>0&&<div className="catalog-org-actions flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/50 p-2">
      {availableActions.map(action=><Button key={action} type="button" variant="outline" disabled={busy} onClick={()=>{setMoveTarget('');setConfirmation(action);}}>{action==='archive'&&<Archive size={16}/>} {actionLabels[action]}</Button>)}
      {availableActions.length===0&&<p className="text-sm">Selecione itens com a mesma situação para aplicar uma ação.</p>}
    </div>}
    <div className="space-y-2">
      {visible.map((item,index)=><div key={item.id} data-org-item={item.id} className={'catalog-org-row flex min-w-0 items-center gap-2 rounded-xl border p-2 sm:gap-3 '+(dragTarget===item.id?'border-primary bg-primary/10':'border-border bg-background')+(dragSource===item.id?' opacity-70':'')}>
        {canManage(item)&&<label className="flex min-h-11 w-8 shrink-0 items-center justify-center"><span className="sr-only">Selecionar {item.name}</span><input type="checkbox" checked={selected.has(item.id)} disabled={busy} onChange={()=>setSelected(old=>{const next=new Set(old);if(next.has(item.id))next.delete(item.id);else next.add(item.id);return next;})}/></label>}
        {reorderAllowed&&<button type="button" style={{touchAction:'none'}} className="catalog-org-handle grid h-11 w-8 shrink-0 cursor-grab place-items-center rounded-lg text-muted-foreground active:cursor-grabbing" aria-label={'Arrastar '+item.name} disabled={busy} tabIndex={-1}
          onPointerDown={e=>{if(e.button!==0||busy||!e.isPrimary)return;e.currentTarget.setPointerCapture(e.pointerId);drag.current={source:item.id,target:item.id,pointer:e.pointerId};setDragSource(item.id);setDragTarget(item.id);}}
          onPointerMove={e=>{const current=drag.current;if(!current||current.pointer!==e.pointerId)return;const target=document.elementFromPoint(e.clientX,e.clientY)?.closest<HTMLElement>('[data-org-item]')?.dataset.orgItem;if(target&&items.some(x=>x.id===target)){current.target=target;setDragTarget(target);}if(e.clientY<80)window.scrollBy(0,-20);else if(e.clientY>window.innerHeight-100)window.scrollBy(0,20);}}
          onPointerUp={e=>finishDrag(e,true)} onPointerCancel={e=>finishDrag(e,false)} onLostPointerCapture={e=>finishDrag(e,false)}><GripVertical size={20}/></button>}
        <div className="min-w-0 flex-1"><p className="break-words text-sm font-semibold">{item.name}</p>
          <p className="break-words text-xs text-muted-foreground">{isProducts?[kindLabels[item.kind],item.category_name,statusLabel(item)].filter(Boolean).join(' · '):isCategories?`${item.item_count} itens · ${statusLabel(item)}`:section==='groups'?`${item.item_count} opções`:statusLabel(item)}</p></div>
        {isCategories&&onEditCategory&&!readOnly&&snapshot?.canManage&&<Button type="button" variant="ghost" size="sm" disabled={busy} onClick={()=>onEditCategory(item.id)}>Editar</Button>}
        {reorderAllowed&&<div className="flex shrink-0 flex-col sm:flex-row">
          <button type="button" className="catalog-org-handle grid h-10 w-9 place-items-center rounded-lg hover:bg-muted disabled:opacity-30" aria-label={'Mover '+item.name+' para cima'} disabled={busy||index===0} onClick={()=>void reorder(item.id,visible[index-1]!.id)}><ArrowUp size={17}/></button>
          <button type="button" className="catalog-org-handle grid h-10 w-9 place-items-center rounded-lg hover:bg-muted disabled:opacity-30" aria-label={'Mover '+item.name+' para baixo'} disabled={busy||index===visible.length-1} onClick={()=>void reorder(item.id,visible[index+1]!.id)}><ArrowDown size={17}/></button>
        </div>}
      </div>)}
      {!loading&&!error&&visible.length===0&&<div className="flex items-center gap-2 p-3 text-sm text-muted-foreground"><Layers size={18}/> {section==='options'&&!parent?'Escolha o grupo para ver os itens.':'Nenhum item encontrado.'}</div>}
    </div>
    <ModalForm open={confirmation!==null} onOpenChange={open=>{if(!open)setConfirmation(null);}} title={confirmation? actionLabels[confirmation]+' '+selectedItems.length+' itens':''} onSubmit={applyAction} submitLabel="Confirmar" isLoading={busy} disableDirtyGuard contentClassName="catalog-org-dialog">
      {confirmation==='archive'&&<p className="text-sm">{isCategories?'As categorias ficarão ocultas para venda, inclusive seus produtos. Os produtos não serão arquivados individualmente.':'Os itens sairão do catálogo ativo e poderão afetar combos que os utilizam.'} Os pedidos anteriores serão preservados.</p>}
      {confirmation==='restore'&&<p className="text-sm">{isCategories?'As categorias voltarão a aparecer conforme a situação de seus produtos.':'Os itens serão restaurados como rascunho ou pausados, sem publicar automaticamente.'}</p>}
      {confirmation==='activate'&&<p className="text-sm">Os itens que passarem pela validação serão publicados ou reativados em todas as lojas. A disponibilidade de cada unidade permanece configurada no editor.</p>}
      {confirmation==='pause'&&<p className="text-sm">Os itens ficarão indisponíveis para venda em todas as lojas.</p>}
      {confirmation==='move'&&<label className="block text-sm">Nova categoria<select required className={selectClass} value={moveTarget} onChange={e=>setMoveTarget(e.target.value)}><option value="">Escolha uma categoria</option>{categories.filter(c=>c.status==='active').map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
      <p className="mt-2 text-xs text-muted-foreground">Esta alteração afeta o catálogo compartilhado da empresa.</p>
    </ModalForm>
  </section>;
}

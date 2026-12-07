'use client';
import * as React from 'react';
import { Button, Input, ModalForm } from '@saas/ui';
import { Permissions } from '@saas/permissions';
import type { PizzaDefinitionInput, PizzaStoreInput } from '@saas/contracts';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { useMerchantQuery } from '@/components/merchant-query-provider';
import { apiClient } from '@/lib/api-client';
import { PageHeader } from '@/components/page-header';

type Size=PizzaDefinitionInput['sizes'][number];
type Flavor={id:string;name:string;active:boolean;description:string|null;updated_at?:string};
type PizzaRow={product_id:string;revision:number;published_version:number;status:string;draft:{sizes:Size[];name?:string;description?:string|null;categoryId?:string};published_snapshot:{sizes:Size[]}|null;product:{name:string;description:string|null;category_id:string};store:{revision:number;available:boolean;pricing_policy:'highest'|'proportional';config:Partial<PizzaStoreInput>}|null};
function editableRow(row:PizzaRow):PizzaRow {
  return {...row,product:{...row.product,name:row.draft.name??row.product.name,description:row.draft.description===undefined?row.product.description:row.draft.description,category_id:row.draft.categoryId??row.product.category_id}};
}
function storeInput(row:PizzaRow):PizzaStoreInput {
  return {expectedRevision:row.store?.revision??0,available:row.store?.available??false,pricingPolicy:row.store?.pricing_policy??'highest',unavailableSizeIds:row.store?.config.unavailableSizeIds??[],unavailableFlavorIds:row.store?.config.unavailableFlavorIds??[],prices:row.store?.config.prices??[]};
}
const selectClass='w-full min-w-0 rounded-lg border border-input bg-background text-foreground px-3 py-2';
const statusLabels:Record<string,string>={draft:'Rascunho',published:'Publicado',paused:'Pausado',archived:'Arquivado'};
export default function PizzasPage() {
  const {tenantId,storeId,catalogEnabled,loading,can}=useMerchantAdmin();
  const scope=`${tenantId}:${storeId}`;
  const query=useMerchantQuery<{items:PizzaRow[]}>('/catalog/pizzas',!loading&&catalogEnabled&&!!storeId&&can(Permissions.CATALOG_VIEW));
  const flavors=useMerchantQuery<{items:Flavor[]}>('/catalog/pizzas/flavors',!loading&&catalogEnabled&&!!storeId&&can(Permissions.CATALOG_VIEW));
  const categories=useMerchantQuery<{items:Array<{id:string;name:string}>}>('/catalog/categories?limit=100',!loading&&catalogEnabled&&!!storeId);
  const products=useMerchantQuery<{items:Array<{id:string;name:string}>}>('/catalog/products?limit=100',!loading&&catalogEnabled&&!!storeId);
  const [editor,setEditor]=React.useState<{scope:string;row:PizzaRow;sizes:Size[]}|null>(null);
  const modifierGroups=useMerchantQuery<{items:Array<{id:string;name:string;active:boolean}>}>('/catalog/modifier-groups?limit=100',!loading&&catalogEnabled&&!!storeId&&!!editor);
  const recipes=useMerchantQuery<{variants:Array<{targetId:string;label:string}>}>('/inventory/recipes',!loading&&catalogEnabled&&!!storeId&&!!editor&&can(Permissions.INVENTORY_VIEW));
  const [create,setCreate]=React.useState(false);const [flavorOpen,setFlavorOpen]=React.useState(false);
  const [editingFlavor,setEditingFlavor]=React.useState<Flavor|null>(null);
  const [flavorDescription,setFlavorDescription]=React.useState('');
  const creationRequest=React.useRef('');
  const [name,setName]=React.useState('');const [category,setCategory]=React.useState('');
  const [busy,setBusy]=React.useState(false);const busyRef=React.useRef(false);const [error,setError]=React.useState('');const [notice,setNotice]=React.useState('');
  const [storeConfig,setStoreConfig]=React.useState<{scope:string;row:PizzaRow;value:PizzaStoreInput}|null>(null);
  const selected=editor?.scope===scope?editor:null;
  const image=useMerchantQuery<{url:string|null}>(`/catalog/products/${selected?.row.product_id??'none'}/image`,!!selected);
  const selectedStore=storeConfig?.scope===scope?storeConfig:null;
  React.useEffect(()=>{setEditor(null);setStoreConfig(null);setCreate(false);setFlavorOpen(false);setError('');setNotice('');},[scope]);
  const request=async(path:string,method:string,body:unknown)=>apiClient<any>(path,{tenantId,storeId,method,body:JSON.stringify(body)});
  async function mutate(action:()=>Promise<void>) {
    if(busyRef.current)return;busyRef.current=true;setBusy(true);setError('');setNotice('');
    try{await action();await Promise.all([query.refetch(),flavors.refetch()]);}
    catch(err){setError(err instanceof Error?err.message:'Não foi possível salvar. Seu rascunho foi preservado.');}
    finally{busyRef.current=false;setBusy(false);}
  }
  const updateSize=(index:number,patch:Partial<Size>)=>setEditor((current)=>current?{...current,sizes:current.sizes.map((s,i)=>i===index?{...s,...patch}:s)}:null);
  const save=(publish:boolean)=>void mutate(async()=>{
    if(!selected)return;
    const res=await request(`/catalog/pizzas/${selected.row.product_id}/${publish?'publish':'definition'}`,publish?'POST':'PUT',{expectedRevision:selected.row.revision,name:selected.row.product.name,description:selected.row.product.description,categoryId:selected.row.product.category_id,sizes:selected.sizes});
    setEditor((current)=>current?{...current,row:{...current.row,revision:res.revision,published_version:res.published_version}}:null);
    setNotice(publish?'Pizza publicada. Confira a disponibilidade da unidade.':'Rascunho salvo.');
    if(publish)setEditor(null);
  });
  if(!catalogEnabled||!can(Permissions.CATALOG_VIEW))return <p>Acesso ao catálogo indisponível.</p>;
  return <div className="min-w-0 space-y-6"><PageHeader title="Pizzas" description="Tamanhos, sabores e preços de pizzas inteiras e fracionadas."/>
    {(error||query.error)&&<p role="alert">{error||query.error?.message}</p>}{notice&&<p role="status">{notice}</p>}
    {can(Permissions.CATALOG_COMMERCIAL_MANAGE)&&<div className="flex gap-3"><Button disabled={busy} onClick={()=>{creationRequest.current=crypto.randomUUID();setName('');setCreate(true);}}>Nova pizza</Button><Button disabled={busy} variant="outline" onClick={()=>{creationRequest.current=crypto.randomUUID();setName('');setFlavorDescription('');setEditingFlavor(null);setFlavorOpen(true);}}>Novo sabor</Button></div>}
    <div className="grid gap-3">{query.data?.items.map((row)=><article key={row.product_id} className="rounded-xl border bg-card p-4 flex flex-wrap gap-4 items-center justify-between">
      <div><strong>{row.product.name}</strong><p>{statusLabels[row.status]} · {row.draft.sizes.length?'Configuração cadastrada':'Configuração incompleta'} · {row.store?.available?'Disponível na unidade':'Indisponível na unidade'}</p></div>
      {can(Permissions.CATALOG_COMMERCIAL_MANAGE)&&<Button variant="outline" disabled={busy} onClick={()=>{setError('');setEditor({scope,row:editableRow(row),sizes:structuredClone(row.draft.sizes)});}}>Configurar</Button>}
      {can(Permissions.CATALOG_STORE_COMMERCIAL_MANAGE)&&<Button variant="outline" disabled={busy} onClick={()=>{setError('');setStoreConfig({scope,row,value:storeInput(row)});}}>Unidade e preços</Button>}
      {can(Permissions.CATALOG_COMMERCIAL_MANAGE)&&['published','paused'].includes(row.status)&&<Button variant="outline" disabled={busy} onClick={()=>void mutate(async()=>{await request(`/catalog/pizzas/${row.product_id}/status`,'PUT',{expectedRevision:row.revision,status:row.status==='published'?'paused':'published'});})}>{row.status==='published'?'Pausar':'Retomar'}</Button>}
      {can(Permissions.CATALOG_COMMERCIAL_MANAGE)&&row.status!=='archived'&&<Button variant="outline" disabled={busy} onClick={()=>{if(window.confirm('Arquivar esta pizza? Os pedidos anteriores serão preservados.'))void mutate(async()=>{await request(`/catalog/pizzas/${row.product_id}/status`,'PUT',{expectedRevision:row.revision,status:'archived'});});}}>Arquivar</Button>}
    </article>)}</div>
    <section><h2 className="font-semibold">Sabores reutilizáveis</h2><div className="flex flex-wrap gap-3">{flavors.data?.items.map((flavor)=><div key={flavor.id} className="flex gap-1"><Button variant="outline" disabled={busy||!can(Permissions.CATALOG_COMMERCIAL_MANAGE)} onClick={()=>void mutate(async()=>{await request(`/catalog/pizzas/flavors/${flavor.id}`,'PUT',{name:flavor.name,description:flavor.description,active:!flavor.active,expectedUpdatedAt:flavor.updated_at});})}>{flavor.name} · {flavor.active?'Ativo':'Pausado'}</Button><Button variant="outline" disabled={busy||!can(Permissions.CATALOG_COMMERCIAL_MANAGE)} aria-label={`Editar sabor ${flavor.name}`} onClick={()=>{setEditingFlavor(flavor);setName(flavor.name);setFlavorDescription(flavor.description??'');setFlavorOpen(true);}}>Editar</Button></div>)}</div></section>
    <ModalForm open={create||flavorOpen} onOpenChange={()=>{setCreate(false);setFlavorOpen(false);}} title={flavorOpen?(editingFlavor?'Editar sabor':'Novo sabor'):'Nova pizza'} isLoading={busy} onSubmit={()=>mutate(async()=>{
      if(flavorOpen)await request(`/catalog/pizzas/flavors/${editingFlavor?.id??creationRequest.current}`,'PUT',{name,description:flavorDescription||null,active:editingFlavor?.active??true,expectedUpdatedAt:editingFlavor?.updated_at});
      else await request('/catalog/pizzas','POST',{requestId:creationRequest.current,name,categoryId:category,description:null});
      setCreate(false);setFlavorOpen(false);
    })}>
      {error&&<p role="alert">{error}</p>}
      <label>Nome<Input disabled={busy} required minLength={2} maxLength={120} value={name} onChange={(e)=>setName(e.target.value)}/></label>
      {flavorOpen&&<label>Descrição do sabor<textarea disabled={busy} className="w-full rounded-lg border bg-background p-2" maxLength={2000} value={flavorDescription} onChange={(e)=>setFlavorDescription(e.target.value)}/></label>}
      {!flavorOpen&&<label>Categoria<select className={selectClass} disabled={busy} aria-label="Categoria" required value={category} onChange={(e)=>setCategory(e.target.value)}><option value="">Selecione</option>{categories.data?.items.map((c)=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
    </ModalForm>
    <ModalForm open={!!selected} onOpenChange={(open)=>{if(!open)setEditor(null);}} title={selected?.row.product.name??'Configurar pizza'} maxWidth="5xl" isLoading={busy} hideFooter>
      <fieldset disabled={busy} className="min-w-0 space-y-6">
      {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
      <label>Nome da pizza<Input value={selected?.row.product.name??''} onChange={(e)=>setEditor((c)=>c?{...c,row:{...c.row,product:{...c.row.product,name:e.target.value}}}:null)}/></label>
      <label>Descrição<textarea aria-label="Descrição" className="w-full rounded-lg border bg-background p-2" maxLength={4000} value={selected?.row.product.description??''} onChange={(e)=>setEditor((c)=>c?{...c,row:{...c.row,product:{...c.row.product,description:e.target.value}}}:null)}/></label>
      <label>Categoria da pizza<select aria-label="Categoria da pizza" className={selectClass} value={selected?.row.product.category_id??''} onChange={(e)=>setEditor((c)=>c?{...c,row:{...c.row,product:{...c.row.product,category_id:e.target.value}}}:null)}>{categories.data?.items.map((c)=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      {image.data?.url&&<img src={image.data.url} alt="Imagem da pizza" className="h-32 w-32 object-contain rounded-xl"/>}
      <label>Imagem da pizza<Input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={(e)=>{const file=e.target.files?.[0];if(file&&selected)void mutate(async()=>{const form=new FormData();form.append('image',file);await apiClient(`/catalog/pizzas/${selected.row.product_id}/image`,{tenantId,storeId,method:'POST',body:form});await image.refetch();setNotice('Imagem atualizada.');});}}/></label>
      {image.data?.url&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void mutate(async()=>{if(!selected)return;await apiClient(`/catalog/pizzas/${selected.row.product_id}/image`,{tenantId,storeId,method:'DELETE'});await image.refetch();})}>Remover imagem</Button>}
      {selected?.sizes.map((size,index)=><fieldset key={size.id} className="min-w-0 border rounded-xl p-4 space-y-4"><legend>Tamanho {index+1}</legend>
        <label>Nome<Input value={size.name} onChange={(e)=>updateSize(index,{name:e.target.value})}/></label>
        <div className="flex flex-wrap gap-4"><label>Diâmetro (cm)<Input type="number" min={1} max={200} value={size.diameterCm??''} onChange={(e)=>updateSize(index,{diameterCm:e.target.value?Number(e.target.value):null})}/></label>
        <label>Fatias físicas<Input type="number" min={1} max={100} value={size.slices??''} onChange={(e)=>updateSize(index,{slices:e.target.value?Number(e.target.value):null})}/></label></div>
        <div className="flex gap-4">{[1,2,3,4].map((parts)=><label key={parts}><input type="checkbox" checked={size.divisions.includes(parts as 1|2|3|4)} onChange={(e)=>updateSize(index,{divisions:(e.target.checked?[...size.divisions,parts]:size.divisions.filter((d)=>d!==parts)).sort() as Size['divisions']})}/> {parts===1?'Inteira':`${parts} partes`}</label>)}</div>
        <div className="space-y-2"><p>Massas, bordas e adicionais compatíveis com este tamanho</p>{modifierGroups.data?.items.filter((g)=>g.active).map((g)=><label key={g.id} className="block"><input type="checkbox" checked={(size.modifierGroupIds??[]).includes(g.id)} onChange={(e)=>updateSize(index,{modifierProductId:null,modifierGroupIds:e.target.checked?[...(size.modifierGroupIds??[]),g.id]:(size.modifierGroupIds??[]).filter((id)=>id!==g.id)})}/> {g.name}</label>)}</div>
        <details><summary>Reutilizar todos os complementos de outro produto</summary><select className={selectClass} aria-label={`Reutilizar complementos em ${size.name}`} value={size.modifierProductId??''} onChange={(e)=>updateSize(index,{modifierProductId:e.target.value||null,modifierGroupIds:[]})}><option value="">Usar somente os grupos selecionados acima</option>{products.data?.items.map((p)=><option key={p.id} value={p.id}>{p.name}</option>)}</select></details>
        <div className="overflow-x-auto"><table className="w-full"><thead><tr><th>Sabor</th><th>Habilitado</th><th>Preço integral (R$)</th><th>Ficha técnica do sabor</th></tr></thead><tbody>{flavors.data?.items.map((flavor)=>{
          const price=size.flavors.find((f)=>f.flavorId===flavor.id);
          return <tr key={flavor.id}><td>{flavor.name}{!flavor.active?' (pausado)':''}</td><td><input type="checkbox" aria-label={`Habilitar ${flavor.name} em ${size.name}`} checked={!!price} onChange={(e)=>updateSize(index,{flavors:e.target.checked?[...size.flavors,{flavorId:flavor.id,priceCents:0,recipeVariantId:null}]:size.flavors.filter((f)=>f.flavorId!==flavor.id)})}/></td><td>{price&&<Input aria-label={`Preço ${flavor.name} ${size.name}`} type="number" min={0} step="0.01" value={price.priceCents/100} onChange={(e)=>updateSize(index,{flavors:size.flavors.map((f)=>f.flavorId===flavor.id?{...f,priceCents:Math.round(Number(e.target.value)*100)}:f)})}/>}</td><td>{price&&recipes.data&&<select className={selectClass} aria-label={`Ficha de ${flavor.name} ${size.name}`} value={price.recipeVariantId??''} onChange={(e)=>updateSize(index,{flavors:size.flavors.map((f)=>f.flavorId===flavor.id?{...f,recipeVariantId:e.target.value||null}:f)})}><option value="">Sem ficha de sabor</option>{recipes.data.variants.filter((v)=>!selected.sizes.some((s)=>s.variantId===v.targetId)).map((v)=><option key={v.targetId} value={v.targetId}>{v.label}</option>)}</select>}</td></tr>;
        })}</tbody></table></div>
        <Button type="button" variant="outline" onClick={()=>setEditor((current)=>current?{...current,sizes:current.sizes.filter((s)=>s.id!==size.id)}:null)}>Remover tamanho</Button>
      </fieldset>)}
      <Button type="button" variant="outline" onClick={()=>setEditor((current)=>current?{...current,sizes:[...current.sizes,{id:crypto.randomUUID(),variantId:crypto.randomUUID(),name:'',description:null,diameterCm:null,slices:null,divisions:[1,2],flavors:[],modifierProductId:null,modifierGroupIds:[]}]}:null)}>Adicionar tamanho</Button>
      <div className="flex gap-3"><Button type="button" disabled={busy} onClick={()=>save(false)}>Salvar rascunho</Button><Button type="button" disabled={busy} onClick={()=>save(true)}>Publicar configuração</Button></div></fieldset>
    </ModalForm>
    <ModalForm open={!!selectedStore} onOpenChange={(open)=>{if(!open)setStoreConfig(null);}} title="Disponibilidade e precificação da unidade" isLoading={busy} onSubmit={()=>mutate(async()=>{
      if(!selectedStore)return;await request(`/catalog/pizzas/${selectedStore.row.product_id}/store`,'PUT',selectedStore.value);setStoreConfig(null);
    })}>
      {error&&<p role="alert">{error}</p>}
      {error&&selectedStore&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void mutate(async()=>{
        const latest=await apiClient<{items:PizzaRow[]}>('/catalog/pizzas',{tenantId,storeId});
        const row=latest.items.find((r)=>r.product_id===selectedStore.row.product_id);
        if(!row)throw new Error('Pizza indisponível. Feche o formulário e atualize o catálogo.');
        setStoreConfig({scope,row,value:storeInput(row)});setNotice('Configuração atual carregada. Revise os valores antes de salvar.');
      })}>Carregar configuração atual</Button>}
      {selectedStore&&notice&&<p role="status">{notice}</p>}
      <fieldset disabled={busy} className="space-y-4">
      <label className="block"><input type="checkbox" checked={selectedStore?.value.available??false} onChange={(e)=>setStoreConfig((c)=>c?{...c,value:{...c.value,available:e.target.checked}}:null)}/> Disponível nesta unidade</label>
      <label className="block">Política de preços<select className={selectClass} aria-label="Política de preços" value={selectedStore?.value.pricingPolicy??'highest'} onChange={(e)=>setStoreConfig((c)=>c?{...c,value:{...c.value,pricingPolicy:e.target.value as 'highest'|'proportional'}}:null)}><option value="highest">Maior preço</option><option value="proportional">Média proporcional</option></select></label>
      {(selectedStore?.row.published_snapshot?.sizes??selectedStore?.row.draft.sizes??[]).map((size)=><fieldset key={size.id} className="border rounded-lg p-3 space-y-3"><legend>{size.name}</legend>
        <label><input type="checkbox" checked={!selectedStore?.value.unavailableSizeIds.includes(size.id)} onChange={(e)=>setStoreConfig((c)=>c?{...c,value:{...c.value,unavailableSizeIds:e.target.checked?c.value.unavailableSizeIds.filter((id)=>id!==size.id):[...c.value.unavailableSizeIds,size.id]}}:null)}/> Tamanho disponível</label>
        {size.flavors.map((flavor)=>{const override=selectedStore?.value.prices.find((p)=>p.sizeId===size.id&&p.flavorId===flavor.flavorId);const name=flavors.data?.items.find((f)=>f.id===flavor.flavorId)?.name??'Sabor';return <label key={flavor.flavorId} className="block">{name} — preço nesta unidade (R$)<Input type="number" min={0} step="0.01" placeholder={String(flavor.priceCents/100)} value={override?override.priceCents/100:''} onChange={(e)=>setStoreConfig((c)=>c?{...c,value:{...c.value,prices:[...c.value.prices.filter((p)=>p.sizeId!==size.id||p.flavorId!==flavor.flavorId),...(e.target.value===''?[]:[{sizeId:size.id,flavorId:flavor.flavorId,priceCents:Math.round(Number(e.target.value)*100)}])]}}:null)}/></label>;})}
      </fieldset>)}
      {flavors.data?.items.filter((flavor)=>(selectedStore?.row.published_snapshot?.sizes??selectedStore?.row.draft.sizes??[]).some((size)=>size.flavors.some((f)=>f.flavorId===flavor.id))).map((flavor)=><label key={flavor.id} className="block"><input type="checkbox" checked={!selectedStore?.value.unavailableFlavorIds.includes(flavor.id)} onChange={(e)=>setStoreConfig((c)=>c?{...c,value:{...c.value,unavailableFlavorIds:e.target.checked?c.value.unavailableFlavorIds.filter((id)=>id!==flavor.id):[...c.value.unavailableFlavorIds,flavor.id]}}:null)}/> {flavor.name} disponível nesta unidade</label>)}
      </fieldset>
    </ModalForm>
  </div>;
}

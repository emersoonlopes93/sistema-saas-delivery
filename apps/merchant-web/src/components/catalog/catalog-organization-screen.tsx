'use client';

import * as React from 'react';
import Link from 'next/link';
import { CatalogOrganizationPanel, type OrganizationSection } from '@saas/ui';
import { Permissions } from '@saas/permissions';
import type { CatalogCategoriesOverviewResponse, CatalogCategoryOverviewItem } from '@saas/contracts';
import { useMerchantAdmin } from '@/components/merchant-admin-shell';
import { useMerchantQuery } from '@/components/merchant-query-provider';
import { PageHeader } from '@/components/page-header';
import { apiClient } from '@/lib/api-client';
import { sessionContextVersion } from '@/lib/session-context';
import { CategoryEditorModal } from './category-editor-modal';

export function CatalogOrganizationScreen({categoriesOnly=false,initialSection='categories',initialKind=''}:{
  categoriesOnly?:boolean;initialSection?:OrganizationSection;initialKind?:string;
}) {
  const {tenantId,storeId,can,catalogEnabled,assisted,assistedEdit,loading}=useMerchantAdmin();
  const enabled=Boolean(!loading&&storeId&&catalogEnabled&&can(Permissions.CATALOG_VIEW)&&!assisted&&!assistedEdit);
  const categories=useMerchantQuery<CatalogCategoriesOverviewResponse>('/catalog/categories/overview',enabled);
  const [modal,setModal]=React.useState<{category:CatalogCategoryOverviewItem|null}|null>(null);
  const [revision,setRevision]=React.useState(0);
  const [error,setError]=React.useState('');
  const contextVersion=sessionContextVersion();
  const request=React.useCallback(async <T,>(path:string,body:unknown|undefined,signal:AbortSignal)=>{
    if(contextVersion!==sessionContextVersion()||signal.aborted)throw new DOMException('Contexto alterado','AbortError');
    return apiClient<T>(path,{tenantId,storeId,signal,...(body===undefined?{}:{method:'POST',body:JSON.stringify(body)})});
  },[tenantId,storeId,contextVersion]);
  React.useEffect(()=>{setModal(null);setError('');},[tenantId,storeId]);
  if(loading)return <p role="status">Carregando cardápio…</p>;
  if(!enabled)return <div role="status" className="space-y-2"><p>Esta área está disponível para a equipe autorizada da loja.</p><Link href="/catalog/products">Voltar aos produtos</Link></div>;
  const all=categories.data?.items??[];
  return <div className="space-y-4">
    <PageHeader eyebrow="Cardápio" title={categoriesOnly?'Categorias':'Organizar cardápio'} description={categoriesOnly?'Ordene, edite e arquive suas categorias.':'Organize a ordem e altere vários itens de uma vez.'}/>
    {error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
    <CatalogOrganizationPanel key={tenantId+':'+storeId} request={request} fixedCategories={categoriesOnly} initialSection={initialSection} initialKind={initialKind} revision={revision}
      onCreateCategory={can(Permissions.CATALOG_CREATE)&&categories.data?()=>setModal({category:null}):undefined}
      onEditCategory={can(Permissions.CATALOG_UPDATE)&&categories.data?id=>{const category=all.find(x=>x.id===id);if(category)setModal({category});else setError('A categoria foi alterada. Volte à lista e tente novamente.');}:undefined}
      onChanged={async()=>{await categories.refetch();}}/>
    <CategoryEditorModal open={Boolean(modal)} category={modal?.category??null} nextPosition={Math.max(-1,...all.map(x=>x.position))+1}
      onOpenChange={open=>{if(!open)setModal(null);}} onSaved={async()=>{setModal(null);await categories.refetch();setRevision(v=>v+1);}}/>
  </div>;
}

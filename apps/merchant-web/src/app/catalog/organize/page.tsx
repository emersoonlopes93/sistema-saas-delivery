'use client';
import * as React from 'react';
import { useSearchParams } from 'next/navigation';
import { CatalogOrganizationScreen } from '@/components/catalog/catalog-organization-screen';
function Content(){
  const params=useSearchParams();
  const section=params?.get('section');
  const kind=params?.get('kind')??'';
  return <CatalogOrganizationScreen key={section+':'+kind} initialSection={section==='products'||section==='groups'||section==='options'?section:'categories'} initialKind={kind==='combo'||kind==='pizza'||kind==='simple'?kind:''}/>;
}
export default function OrganizePage(){return <React.Suspense fallback={<p>Carregando…</p>}><Content/></React.Suspense>;}

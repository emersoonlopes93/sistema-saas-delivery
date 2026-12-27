import { useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import { CatalogOrganizationPanel } from "@saas/ui";
import { api, epoch, queries } from "../client";
import { useSession } from "../session";
import { CatalogHeader } from "./components";

export function useOrganizationRequest() {
  const generation=epoch.generation;
  return useCallback(async <T,>(path:string,body:unknown|undefined,signal:AbortSignal)=>{
    epoch.assert(generation);
    if(signal.aborted)throw new DOMException("Contexto alterado","AbortError");
    return api<T>(path,{signal,...(body===undefined?{}:{method:"POST",body})});
  },[generation]);
}

export function OrganizationScreen() {
  const {scope}=useSession();
  const [params]=useSearchParams();
  const request=useOrganizationRequest();
  const section=params.get("section");
  const kind=params.get("kind");
  return <div className="stack" style={{paddingBottom:"4rem"}}>
    <CatalogHeader title="Organizar cardápio"/>
    <CatalogOrganizationPanel key={`${scope?.tenantId}:${scope?.storeId}:${section}:${kind}`} request={request}
      initialSection={section==="products"||section==="groups"||section==="options"?section:"categories"}
      initialKind={kind==="combo"||kind==="simple"||kind==="pizza"?kind:""}
      onChanged={async()=>{await queries.invalidateQueries();}}/>
  </div>;
}

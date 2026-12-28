import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { EntitlementsService } from '../../core/guards/entitlements.service.js';
import { connectionConfig } from './connection.js';

export function sendConfig(storeId:string) {
  if (process.env.CENTRAL_AUTH_WHATSAPP_ROUTING_MODE?.trim()==='central_only') return null;
  if (process.env.WHATSAPP_SEND_ENABLED!=='true'||process.env.WHATSAPP_WORKER_ENABLED!=='true') return null;
  const connection=connectionConfig(storeId);
  if(!connection)return null;
  try {
    const url=new URL(process.env.STOREFRONT_URL??'');
    if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)return null;
    return {...connection,storefrontOrigin:url.origin};
  } catch {return null;}
}

export async function whatsappEntitled(supabase:SupabaseService,tenantId:string):Promise<boolean>{
  try{return (await new EntitlementsService(supabase).checkTenantModules(tenantId,['orders','storefront'])).ok;}
  catch{return false;}
}

// This check never calls the provider from checkout and never blocks an order.
export async function whatsappCheckoutAvailable(supabase:SupabaseService,tenantId:string,storeId:string):Promise<boolean>{
  if(!sendConfig(storeId))return false;
  try{
    const db=supabase.getAdminClient();
    const [pref,connection,entitled]=await Promise.all([
      db.from('store_whatsapp_preferences').select('enabled,events').eq('tenant_id',tenantId).eq('store_id',storeId).maybeSingle(),
      db.from('store_whatsapp_connections').select('provision_state,operation_lease').eq('tenant_id',tenantId).eq('store_id',storeId).maybeSingle(),
      whatsappEntitled(supabase,tenantId),
    ]);
    return !pref.error&&!connection.error&&entitled&&pref.data?.enabled===true&&
      Array.isArray(pref.data.events)&&pref.data.events.length>0&&
      connection.data?.provision_state==='ready'&&connection.data.operation_lease===null;
  }catch{return false;}
}

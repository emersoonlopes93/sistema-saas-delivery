import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { EntitlementsService } from '../../core/guards/entitlements.service.js';
import {
  parseWhatsappRoutingMode,
  resolveAllowedSenderForPurpose,
  resolveEffectiveWhatsappRoutingMode,
  type RoutingConfigDbLike,
} from '../central-auth-whatsapp/channel-routing.policy.js';
import { connectionConfig } from './connection.js';

export function sendConfig(storeId:string,env:NodeJS.ProcessEnv=process.env) {
  if (!parseWhatsappRoutingMode(env.CENTRAL_AUTH_WHATSAPP_ROUTING_MODE)) return null;
  if (env.WHATSAPP_SEND_ENABLED!=='true'||env.WHATSAPP_WORKER_ENABLED!=='true') return null;
  const connection=connectionConfig(storeId,env);
  if(!connection)return null;
  try {
    const url=new URL(env.STOREFRONT_URL??'');
    if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)return null;
    return {...connection,storefrontOrigin:url.origin};
  } catch {return null;}
}

export async function transactionalSendAllowed(
  db: RoutingConfigDbLike,
  storeId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  if (!sendConfig(storeId, env)) return false;
  const effectiveMode = await resolveEffectiveWhatsappRoutingMode(db, env);
  return Boolean(
    effectiveMode && resolveAllowedSenderForPurpose(effectiveMode, 'store_order_transactional') === 'store',
  );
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
    const [effectiveMode,pref,connection,entitled]=await Promise.all([
      resolveEffectiveWhatsappRoutingMode(db,process.env),
      db.from('store_whatsapp_preferences').select('enabled,events').eq('tenant_id',tenantId).eq('store_id',storeId).maybeSingle(),
      db.from('store_whatsapp_connections').select('provision_state,operation_lease').eq('tenant_id',tenantId).eq('store_id',storeId).maybeSingle(),
      whatsappEntitled(supabase,tenantId),
    ]);
    if (!effectiveMode || resolveAllowedSenderForPurpose(effectiveMode, 'store_order_transactional') !== 'store') {
      return false;
    }
    return !pref.error&&!connection.error&&entitled&&pref.data?.enabled===true&&
      Array.isArray(pref.data.events)&&pref.data.events.length>0&&
      connection.data?.provision_state==='ready'&&connection.data.operation_lease===null;
  }catch{return false;}
}

import { randomBytes, randomUUID } from 'node:crypto';
import type { WhatsappConnectionView } from '@saas/contracts';
import { EvolutionGoAdapter, EvolutionGoError } from './evolution-go.adapter.js';
import { decryptIntegrationSecret, encryptIntegrationSecret } from '../integrations/integration-secrets.crypto.js';

export type ConnectionScope = {tenantId:string;storeId:string};
export type ConnectionRow = {instance_id:string;token_enc:string;provision_state:'reserved'|'ready'|'uncertain'};
export type ConnectionClaim = ConnectionRow & {should_create:boolean};
export type ConnectionOperation = 'connect'|'qr'|'logout';
export interface ConnectionRepository {
  read(scope:ConnectionScope):Promise<ConnectionRow|null>;
  claim(scope:ConnectionScope, operation:ConnectionOperation, lease:string, proposed:{instanceId:string;tokenEnc:string}):Promise<ConnectionClaim|null>;
  finish(scope:ConnectionScope,lease:string,state:'ready'|'uncertain'):Promise<boolean>;
}
export type ConnectionConfig = {baseUrl:string;globalKey:string};
/** Maps the runtime environment to its own, independent pilot allowlist.
 * DEV never reads the PROD list and PROD never reads the DEV list. Any other APP_ENV is closed. */
export function pilotStoreIdsFor(env:NodeJS.ProcessEnv=process.env):string[] {
  const key=env.APP_ENV==='dev'?'WHATSAPP_DEV_PILOT_STORE_IDS':env.APP_ENV==='production'?'WHATSAPP_PROD_PILOT_STORE_IDS':null;
  if(!key)return [];
  return [...new Set((env[key]??'').split(',').map(x=>x.trim()).filter(Boolean))];
}
export function connectionConfig(storeId:string,env:NodeJS.ProcessEnv=process.env):ConnectionConfig|null {
  // Explicit pilot gate, not a tenant-entered setting and not yet a commercial entitlement.
  if (env.WHATSAPP_CONNECTIONS_ENABLED !== 'true' || (env.APP_ENV !== 'dev' && env.APP_ENV !== 'production') || env.MAINTENANCE_MODE === 'true') return null;
  if (!storeId || !pilotStoreIdsFor(env).includes(storeId)) return null;
  if (!env.WHATSAPP_EVOLUTION_GO_URL || !env.WHATSAPP_EVOLUTION_GO_GLOBAL_KEY || !env.INTEGRATIONS_ENCRYPTION_KEY) return null;
  try {
    // Validate URL and existing encryption material without contacting any service.
    new EvolutionGoAdapter(env.WHATSAPP_EVOLUTION_GO_URL,async()=>null);
    encryptIntegrationSecret('configuration-check',{tenantId:'check',storeId:'check',provider:'evolution-go',field:'whatsapp_instance_token_enc'});
    return {baseUrl:env.WHATSAPP_EVOLUTION_GO_URL,globalKey:env.WHATSAPP_EVOLUTION_GO_GLOBAL_KEY};
  } catch { return null; }
}
const context=(scope:ConnectionScope,instanceId:string)=>({...scope,provider:'evolution-go:'+instanceId,field:'whatsapp_instance_token_enc' as const});
export function sealConnectionToken(scope:ConnectionScope,instanceId:string,token:string):string {
  const sealed=encryptIntegrationSecret(token,context(scope,instanceId));
  if (!sealed) throw new Error('Missing connection credential');
  return sealed;
}
export function openConnectionToken(scope:ConnectionScope,row:ConnectionRow):string {
  const value=decryptIntegrationSecret(row.token_enc,context(scope,row.instance_id));
  if (!value) throw new Error('Missing connection credential');
  return value;
}

/** No provider call occurs without an allowed pilot configuration and scoped store.
 * First creation is reserved before external I/O. An ambiguous creation is reconciled
 * only with the same existing credential; never create another provider instance.
 */
export class WhatsappConnectionCoordinator {
  constructor(private readonly repository:ConnectionRepository,
    private readonly config:(storeId:string)=>ConnectionConfig|null=connectionConfig,
    private readonly request:typeof fetch=fetch) {}

  private adapter(scope:ConnectionScope,row:ConnectionRow,config:ConnectionConfig) {
    const token=openConnectionToken(scope,row);
    return new EvolutionGoAdapter(config.baseUrl,async storeId=>storeId===scope.storeId?token:null,this.request);
  }

  async read(scope:ConnectionScope):Promise<WhatsappConnectionView> {
    const config=this.config(scope.storeId);
    if (!config) return {connection:'unavailable'};
    try {
      const row=await this.repository.read(scope);
      if (!row) return {connection:'disconnected'};
      if (row.provision_state!=='ready') return {connection:'needs_attention'};
      return {connection:await this.adapter(scope,row,config).status(scope.storeId)};
    } catch { return {connection:'unavailable'}; }
  }

  async perform(scope:ConnectionScope,operation:ConnectionOperation, phone?:string):Promise<WhatsappConnectionView> {
    const config=this.config(scope.storeId);
    if (!config) return {connection:'unavailable'};
    const lease=randomUUID(), instanceId=randomUUID();
    let row:ConnectionClaim|null;
    try {
      row=await this.repository.claim(scope,operation,lease,{instanceId,tokenEnc:sealConnectionToken(scope,instanceId,randomBytes(32).toString('hex'))});
    } catch { return {connection:'unavailable'}; }
    if (!row) return {connection:'needs_attention'};
    let provisionState:'ready'|'uncertain'=row.provision_state==='ready'?'ready':'uncertain';
    let result:WhatsappConnectionView={connection:'needs_attention'};
    try {
      const adapter=this.adapter(scope,row,config);
      if (operation==='connect') {
        if (row.should_create) {
          await adapter.createInstance(config.globalKey,{instanceId:row.instance_id,name:'pedehub-'+row.instance_id,token:openConnectionToken(scope,row)});
        }
        // Existing reservation/ambiguous create: only use the same token to
        // prove that its instance exists. A 401 or timeout is not proof of absence.
        const status=await adapter.status(scope.storeId);
        if (status==='unavailable') throw new Error('Instance not confirmed');
        provisionState='ready';
        if (status==='connected') result={connection:'connected'};
        else {
          await adapter.connect(scope.storeId);
          const current=await adapter.status(scope.storeId);
          if (current==='connected' || current==='unavailable') result={connection:current};
          else if (phone) result={connection:"connecting",pairingCode:await adapter.pair(scope.storeId,phone)};
          else {
            const qr=await adapter.qr(scope.storeId);
            result={connection:'connecting',...(qr?{qrDataUrl:qr}:{})};
          }
        }
      } else if (operation==='qr') {
        const current=await adapter.status(scope.storeId);
        if (current==='connected'||current==='unavailable') result={connection:current};
        else {
          const qr=await adapter.qr(scope.storeId);
          result={connection:'connecting',...(qr?{qrDataUrl:qr}:{})};
        }
      } else {
        await adapter.logout(scope.storeId);
        const current=await adapter.status(scope.storeId);
        result={connection:current==='disconnected'?'disconnected':'needs_attention'};
      }
    } catch(err) {
      result={connection:err instanceof EvolutionGoError&&err.kind==='pairing_requires_passkey'?'passkey_required':'needs_attention'};
    }
    // 90-second DB lease exceeds this bounded path's maximum HTTP time.
    // If finalization loses its fence, do not return QR or claim success.
    try {
      if (!await this.repository.finish(scope,lease,provisionState)) return {connection:'needs_attention'};
      return result;
    } catch { return {connection:'needs_attention'}; }
  }
}

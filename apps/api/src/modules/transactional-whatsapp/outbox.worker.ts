import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { whatsappEventSchema, type WhatsappEvent } from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import {
  resolveAllowedSenderForPurpose,
  resolveEffectiveWhatsappRoutingMode,
} from '../central-auth-whatsapp/channel-routing.policy.js';
import { sendConfig, whatsappEntitled } from './activation.js';
import { openConnectionToken, pilotStoreIdsFor } from './connection.js';
import { EvolutionGoAdapter } from './evolution-go.adapter.js';
import { renderWhatsappMessage } from './policy.js';
import type { TransportResult } from './transport.js';

type DispatchRow={id:string;tenant_id:string;store_id:string;instance_id:string;token_enc:string;
  event:WhatsappEvent;phone:string;order_number:number;public_token:string;store_name:string};

export function pilotStoreIds():string[]{
  return [...new Set(pilotStoreIdsFor()
    .filter(x=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x) && !!sendConfig(x)))];
}

@Injectable()
export class WhatsappOutboxWorker implements OnModuleInit,OnModuleDestroy {
  private readonly logger=new Logger(WhatsappOutboxWorker.name);
  private timer?:ReturnType<typeof setInterval>;
  private busy=false;
  private stopped=false;
  constructor(private readonly supabase:SupabaseService){}
  onModuleInit(){
    if(process.env.NODE_ENV==='test'||!pilotStoreIds().length)return;
    this.timer=setInterval(()=>void this.tick(),5000);
    this.timer.unref();
  }
  onModuleDestroy(){this.stopped=true;if(this.timer)clearInterval(this.timer);}
  async tick(){
    if(this.busy||this.stopped)return;
    const ids=pilotStoreIds();if(!ids.length)return;
    this.busy=true;
    try{await this.runOne(ids);}
    catch{this.logger.warn('Não foi possível processar uma atualização de WhatsApp.');}
    finally{this.busy=false;}
  }
  private async runOne(ids:string[]){
    const db=this.supabase.getAdminClient(),lease=randomUUID();
    const preMode=await resolveEffectiveWhatsappRoutingMode(db,process.env);
    if (!preMode || resolveAllowedSenderForPurpose(preMode,'store_order_transactional')!=='store') return;
    const claim=await db.rpc('whatsapp_claim_next',{p_store_ids:ids,p_lease:lease});
    if(claim.error)throw new Error('Claim failed');
    if(!claim.data)return;
    const row=claim.data as DispatchRow;
    const allowed=async()=>{
      if(this.stopped||!ids.includes(row.store_id)||!sendConfig(row.store_id)||!await whatsappEntitled(this.supabase,row.tenant_id))return false;
      const mode=await resolveEffectiveWhatsappRoutingMode(db,process.env);
      if(!mode||resolveAllowedSenderForPurpose(mode,'store_order_transactional')!=='store')return false;
      const check=await db.rpc('whatsapp_dispatch_allowed',{p_id:row.id,p_lease:lease,p_store_id:row.store_id,p_instance_id:row.instance_id});
      return !check.error&&check.data===true;
    };
    let result:TransportResult={state:'suppressed'};
    // Pre-dispatch failures are suppressed. The adapter handles ambiguity after the HTTP attempt.
    try{
      const config=sendConfig(row.store_id);
      if(config&&await allowed()){
        const event=whatsappEventSchema.parse(row.event);
        const token=openConnectionToken({tenantId:row.tenant_id,storeId:row.store_id},
          {instance_id:row.instance_id,token_enc:row.token_enc,provision_state:'ready'});
        const adapter=new EvolutionGoAdapter(config.baseUrl,async storeId=>storeId===row.store_id?token:null);
        const message=renderWhatsappMessage(event,row.order_number,row.store_name,config.storefrontOrigin+'/order/'+row.public_token);
        result={state:'uncertain'};
        result=await adapter.sendText({storeId:row.store_id,phone:row.phone,text:message,beforeDispatch:allowed});
      }
    }catch{ /* No raw provider payload, phone or tracking token in logs. */ }
    const finish=await db.rpc('whatsapp_finish_message',{p_id:row.id,p_lease:lease,p_state:result.state,
      p_provider_id:result.state==='accepted'?result.providerMessageId:null});
    if(finish.error||finish.data!==true)throw new Error('Finish not confirmed');
  }
}

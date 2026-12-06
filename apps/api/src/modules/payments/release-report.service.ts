import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit, Optional, ServiceUnavailableException } from '@nestjs/common';
import { releaseReportDayRange } from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { createHash } from 'node:crypto';
import { PaymentProviderRegistry } from './payment-provider.registry.js';
import { PixPaymentsService } from './pix-payments.service.js';
import { PixReconciliationService, parseMercadoPagoReleaseReportCsv } from './pix-reconciliation.service.js';
import { MercadoPagoFinanceBridgeService } from './mercado-pago-finance-bridge.service.js';
import { matchesReleaseIdentity, releaseConfigAssessment, releaseConfigProposal, reportFailure } from './mercado-pago-report.policy.js';

class ReportError extends Error { constructor(readonly detail:any){super('report_operation_failed');} }
function resultValue<T>(result:{ok:true;value:T}|{ok:false;error:any}):T {
  if(!result.ok)throw new ReportError(result.error);return result.value;
}

@Injectable()
export class ReleaseReportService implements OnModuleInit, OnModuleDestroy {
  private timer?:ReturnType<typeof setInterval>;
  private running=false;
  private ticking=false;
  constructor(private readonly supabase:SupabaseService,private readonly registry:PaymentProviderRegistry,
    private readonly payments:PixPaymentsService,private readonly reconciliation:PixReconciliationService,
    @Optional() private readonly financeBridge?:MercadoPagoFinanceBridgeService){}
  private get db(){return this.supabase.getAdminClient();}
  private enabled(){return process.env.MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED==='true';}
  onModuleInit(){if(process.env.MAINTENANCE_MODE==='true')return;this.timer=setInterval(()=>{void this.tick().catch(()=>undefined);},15000);this.timer.unref();}
  onModuleDestroy(){if(this.timer)clearInterval(this.timer);}
  private async tick(){
    if(this.ticking)return;this.ticking=true;
    try{await this.recover();if(process.env.FINANCE_LEDGER_POSTING_ENABLED==='true')await this.financeBridge?.processAllPendingFinancialTasks(5);}
    finally{this.ticking=false;}
  }
  private async timezone(tenant:string,store:string){
    const {data,error}=await this.db.from('stores').select('settings').eq('tenant_id',tenant).eq('id',store).single();
    if(error||!data)throw new BadRequestException('Loja indisponível.');
    const zone=data.settings?.timezone||'America/Sao_Paulo';
    try{new Intl.DateTimeFormat('en',{timeZone:zone}).format();}catch{throw new BadRequestException('Fuso da loja inválido.');}
    return String(zone);
  }
  private async account(tenant:string,store:string){
    const {data:a,error}=await this.db.from('payment_provider_accounts').select('*').eq('tenant_id',tenant).eq('store_id',store).eq('provider_code','mercado_pago')
      .eq('environment',process.env.ONLINE_PIX_ENVIRONMENT??'production').eq('auth_status','authorized').maybeSingle();
    if(error||!a?.external_account_id||a.emergency_blocked||a.verified_live_mode!==(a.environment==='production'))throw new BadRequestException('Conta Mercado Pago autorizada indisponível.');
    return a;
  }
  private async configuration(token:string){
    const response=await this.registry.getMercadoPagoProvider().getReleaseReportConfig(token);
    if(!response.ok&&response.error.httpStatus===404)return null;
    return resultValue(response);
  }
  async inspectConfiguration(tenant:string,store:string){
    const timezone=await this.timezone(tenant,store),a=await this.account(tenant,store),mp=this.registry.getMercadoPagoProvider();
    try{
      const token=await this.payments.getValidAccessToken(a);
      if(!resultValue(await mp.verifyReleaseReportAccount(token,a.external_account_id,a.environment)))throw new ReportError({code:'identity_mismatch'});
      return {...releaseConfigAssessment(await this.configuration(token),timezone),enabled:this.enabled()};
    }catch(error){
      const diagnostic=reportFailure('configuration',error instanceof ReportError?error.detail:null,'not_submitted');
      return {status:diagnostic.category==='authorization'?'permission_denied':'unavailable',timezone,diagnostic,enabled:this.enabled(),canPrepare:false};
    }
  }
  async prepareConfiguration(tenant:string,store:string,version:string){
    if(!this.enabled())throw new ForbiddenException('Sincronização oficial desativada.');
    const timezone=await this.timezone(tenant,store),a=await this.account(tenant,store),mp=this.registry.getMercadoPagoProvider(),token=await this.payments.getValidAccessToken(a);
    if(!resultValue(await mp.verifyReleaseReportAccount(token,a.external_account_id,a.environment)))throw new BadRequestException('Identidade da conta não comprovada.');
    const raw=await this.configuration(token),assessment=releaseConfigAssessment(raw,timezone);
    if(assessment.version!==version)throw new ConflictException('A configuração mudou. Consulte novamente antes de autorizar.');
    if(!assessment.canPrepare)throw new BadRequestException('Configuração compartilhada com campos externos. Revisão manual necessária para preservar integrações.');
    if(assessment.status==='configured')return assessment;
    const saved=await mp.saveReleaseReportConfig(token,releaseConfigProposal(raw,timezone),raw!==null);
    if(!saved.ok)throw new BadRequestException({message:'Não foi possível preparar o relatório. Consulte a configuração antes de tentar novamente.',diagnostic:reportFailure('configuration_write',saved.error,'not_submitted')});
    return releaseConfigAssessment(await this.configuration(token),timezone);
  }
  async list(tenant:string,store:string){
    const {data,error}=await this.db.from('payment_release_report_jobs').select('id,status,period_start,period_end,period_timezone,attempts,last_error,report_id,provider_task_id,provider_report_id,provider_report_status,creation_outcome,diagnostic,created_at,updated_at')
      .eq('tenant_id',tenant).eq('store_id',store).order('created_at',{ascending:false}).limit(50);
    if(error)throw new ServiceUnavailableException('Histórico H6 indisponível. Verifique o gate de migrations da API.');
    const {data:events,error:eventError}=await this.db.from('payment_release_report_job_events').select('id,job_id,status,attempt,error_code,diagnostic,created_at')
      .eq('tenant_id',tenant).eq('store_id',store).order('created_at',{ascending:false}).limit(50);
    if(eventError)throw new ServiceUnavailableException('Histórico de relatórios indisponível.');
    return {enabled:this.enabled(),timezone:await this.timezone(tenant,store),jobs:data??[],events:events??[]};
  }
  async request(tenant:string,store:string,from:string,to:string,calendarDays=false){
    if(!this.enabled())throw new ForbiddenException('Sincronização oficial de relatórios desativada.');
    const timezone=await this.timezone(tenant,store);
    if(calendarDays){try{({from,to}=releaseReportDayRange(from,to,timezone));}catch{throw new BadRequestException('Período inválido para o fuso da loja.');}}
    const start=Date.parse(from),end=Date.parse(to);
    if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||end-start>31*86400000||end>Date.now())throw new BadRequestException('Selecione um período passado de até 31 dias.');
    const a=await this.account(tenant,store),config=await this.inspectConfiguration(tenant,store);
    if(config.status!=='configured')throw new BadRequestException('Prepare uma configuração compatível do Release Report antes de solicitar.');
    const {data:job,error}=await this.db.from('payment_release_report_jobs').upsert({tenant_id:tenant,store_id:store,provider_account_id:a.id,receiving_account_id:a.external_account_id,
      period_start:new Date(start).toISOString(),period_end:new Date(end).toISOString(),period_timezone:timezone,creation_outcome:'not_submitted'},
      {onConflict:'tenant_id,store_id,provider_account_id,period_start,period_end',ignoreDuplicates:true}).select('id').maybeSingle();
    if(error)throw new ServiceUnavailableException('Não foi possível agendar o relatório.');return {queued:Boolean(job),jobId:job?.id??null};
  }
  async retry(tenant:string,store:string,id:string,authorizeGeneration=false){
    if(!this.enabled())throw new ForbiddenException('Sincronização oficial desativada.');
    const {data,error}=await this.db.from('payment_release_report_jobs').select('id,status,provider_task_id,provider_report_id,creation_outcome').eq('tenant_id',tenant).eq('store_id',store).eq('id',id).maybeSingle();
    if(error||!data)throw new NotFoundException('Relatório não encontrado.');
    if(authorizeGeneration){
      const {error:retryError}=await this.db.rpc('retry_rejected_release_report_job',{p_id:id,p_tenant:tenant,p_store:store});
      if(retryError)throw new BadRequestException('Não há prova de rejeição anterior. Nova geração bloqueada.');return {queued:true};
    }
    if(data.creation_outcome==='rejected' && !data.provider_task_id && !data.provider_report_id)return {queued:false,rejected:true};
    const status=data.status==='failed'?(data.provider_task_id?'processing':data.provider_report_id?'ready':'unknown'):data.status;
    const {data:updated,error:updateError}=await this.db.from('payment_release_report_jobs').update({next_attempt_at:new Date().toISOString(),attempts:0,status}).eq('id',id).eq('tenant_id',tenant).eq('store_id',store).eq('status',data.status).eq('creation_outcome',data.creation_outcome).is('lease_token',null).select('id').maybeSingle();
    if(updateError)throw new ServiceUnavailableException('Falha ao retomar consulta.');if(!updated)throw new ConflictException('O relatório está sendo processado ou mudou. Atualize e tente novamente.');return {queued:true};
  }
  async recover(){
    if(!this.enabled()||this.running)return;this.running=true;
    try{
      const {data,error}=await this.db.from('payment_release_report_jobs').select('id,tenant_id,store_id').in('status',['queued','submitting','unknown','processing','ready']).lt('attempts',12)
        .lte('next_attempt_at',new Date().toISOString()).order('next_attempt_at').limit(5);
      if(error)return;for(const row of data??[])await this.process(row.id,row.tenant_id,row.store_id).catch(()=>undefined);
    }finally{this.running=false;}
  }
  async process(id:string,tenant:string,store:string){
    if(!this.enabled())return;
    const {data:j,error}=await this.db.rpc('claim_release_report_job',{p_id:id,p_tenant:tenant,p_store:store});if(error||!j)return;
    let stage='account',outcome=j.status==='queued'?'not_submitted':j.creation_outcome??'unknown';const details:Record<string,unknown>={};
    let providerFrom=j.period_start,providerTo=j.period_end,coverageFrom=j.period_start,coverageTo=j.period_end,reportTimezone:string|undefined;
    const rememberPeriod=(from:string,to:string)=>{
      providerFrom=from;providerTo=to;
      let canonicalFrom=j.period_start,canonicalTo=j.period_end;
      if(!j.period_timezone&&reportTimezone&&Math.abs(Date.parse(from)-Date.parse(j.period_start))>=1000){
        const range=releaseReportDayRange(new Date(j.period_start).toISOString().slice(0,10),new Date(j.period_end).toISOString().slice(0,10),reportTimezone);
        canonicalFrom=range.from;canonicalTo=range.to;
      }
      // A provider's exclusive midnight must never ingest the following day's release.
      coverageFrom=new Date(Math.max(Date.parse(from),Date.parse(canonicalFrom))).toISOString();
      coverageTo=new Date(Math.min(Date.parse(to),Date.parse(canonicalTo))).toISOString();
    };
    const finish=async(status:string,extra:Record<string,unknown>={},diagnostic?:unknown)=>{
      const result=await this.db.rpc('finish_release_report_job_v2',{p_id:id,p_token:j.lease_token,p_status:status,...extra,p_details:{...details,creationOutcome:outcome,diagnostic:{...(diagnostic??reportFailure(stage,{code:'progress'},outcome)) as object,providerPeriod:{from:providerFrom,to:providerTo},periodNormalized:Math.abs(Date.parse(providerFrom)-Date.parse(j.period_start))>=1000||Math.abs(Date.parse(providerTo)-Date.parse(j.period_end))>1000}}});
      if(result.error)throw new Error('stale_report_lease');
    };
    try{
      const {data:a,error:ae}=await this.db.from('payment_provider_accounts').select('*').eq('id',j.provider_account_id).eq('tenant_id',tenant).eq('store_id',store).single();
      if(ae||!a||a.provider_code!=='mercado_pago'||a.external_account_id!==j.receiving_account_id||a.auth_status!=='authorized'||a.emergency_blocked||a.verified_live_mode!==(a.environment==='production'))throw new ReportError({code:'identity_mismatch'});
      const token=await this.payments.getValidAccessToken(a),mp=this.registry.getMercadoPagoProvider();
      if(!resultValue(await mp.verifyReleaseReportAccount(token,a.external_account_id,a.environment)))throw new ReportError({code:'identity_mismatch'});
      const timezone=j.period_timezone||await this.timezone(tenant,store);
      reportTimezone=timezone;
      const identity={accountId:j.receiving_account_id,beginDate:j.period_start,endDate:j.period_end,test:a.environment==='sandbox',...(!j.period_timezone?{legacyTimezone:timezone}:{})};
      stage='configuration';const config=await this.configuration(token);
      if(!this.enabled()){await finish(j.status);return;}
      if(j.status!=='queued' && outcome==='rejected' && !j.provider_task_id && !j.provider_report_id){await finish('failed',{p_error:j.last_error??'report_create_failed'},j.diagnostic??reportFailure('create',{code:'integrity'},outcome));return;}
      if(j.status==='queued'){
        if(releaseConfigAssessment(config,timezone).status!=='configured')throw new ReportError({code:'configuration_required'});
        stage='create';outcome='unknown';await finish('submitting');
        const created=await mp.createSettlementReport({reportType:'release_report',beginDate:j.period_start,endDate:j.period_end},{sellerAccessToken:token});
        if(!created.ok){outcome=[400,401,403,422].includes((created.error as any).httpStatus)?'rejected':'unknown';
          await finish(outcome==='rejected'?'failed':'unknown',{p_error:'report_create_failed'},reportFailure(stage,created.error,outcome));return;}
        outcome='accepted';if(created.value.reportId)details.reportId=created.value.reportId;
        await finish('processing',{p_task:created.value.taskId},reportFailure(stage,{code:'accepted'},outcome));return;
      }
      let fileName:string|null=null,reportId:string|null=j.provider_report_id??null,linkedAccount:string|undefined,taskFile:string|null=null,isReserve=false;
      if(j.provider_task_id){
        stage='task';const task=resultValue(await mp.getSettlementReportTask(j.provider_task_id,{sellerAccessToken:token,reportIdentity:identity}));
        outcome='accepted';
        if(reportId&&task.reportId&&reportId!==task.reportId)throw new ReportError({code:'identity_mismatch'});
        if(task.beginDate&&task.endDate)rememberPeriod(task.beginDate,task.endDate);
        linkedAccount=task.reportAccountId;isReserve=task.isReserve===true;taskFile=task.fileName??null;
        if(task.reportId)reportId=task.reportId;details.reportStatus=task.providerStatus??task.status;if(reportId)details.reportId=reportId;
        if(task.status==='failed'){await finish('failed',{p_error:'provider_generation_failed'},reportFailure(stage,{code:'generation_failed'},outcome));return;}
        if(task.status!=='ready'){await finish('processing');return;}
        if(!linkedAccount || !reportId)throw new ReportError({code:'task_metadata_incomplete'});
      }
      if(!fileName){
        stage='search';const rows=resultValue(await mp.searchReleaseReports(j.period_start,j.period_end,token));
        const matches=[...new Map(rows.filter((r:any)=>matchesReleaseIdentity(r,identity,'report',linkedAccount,isReserve)&&r.status==='enabled'&&r.file_name&&(!reportId||String(r.id)===reportId)&&(!taskFile||r.file_name===taskFile)).map((r:any)=>[`${r.id}:${r.file_name}`,r])).values()] as any[];
        if(matches.length>1)throw new ReportError({code:'ambiguous_report'});
        if(matches.length===1){outcome='accepted';rememberPeriod(matches[0].begin_date,matches[0].end_date);fileName=String(matches[0].file_name);details.reportId=String(matches[0].id);details.reportStatus=matches[0].status;}
        else{
          if(j.provider_task_id)throw new ReportError({code:'linked_report_not_found'});
          stage='task_list';const tasks=resultValue(await mp.listReleaseReportTasks(token));
          if(!Array.isArray(tasks)||tasks.length>10000)throw new ReportError({code:'invalid_task_list'});
          const candidates=tasks.filter(r=>matchesReleaseIdentity(r,identity,'task'));
          if(candidates.length>1)throw new ReportError({code:'ambiguous_report'});
          if(candidates.length===1){outcome='accepted';const task=candidates[0];rememberPeriod(task.begin_date,task.end_date);if(task.report_id!=null)details.reportId=String(task.report_id);
            await finish('processing',{p_task:String(task.id)},reportFailure(stage,{code:'task_recovered'},outcome));return;}
          await finish('unknown',{p_error:'no_verified_report_found'},reportFailure(stage,{code:'no_report_found'},outcome));return;
        }
      }
      stage='download';if(!this.enabled()){await finish('ready',{p_file:fileName});return;}
      const download=resultValue(await mp.downloadSettlementReport(fileName!,{sellerAccessToken:token}));
      stage='parse';const lines=parseMercadoPagoReleaseReportCsv(download.rawContent,config?.display_timezone),chargeIds=lines.map(l=>l.providerChargeId).filter((v):v is string=>Boolean(v)),local=new Map<string,any>();
      for(let offset=0;offset<chargeIds.length;offset+=100){
        const {data:charges,error:ce}=await this.db.from('payment_charges').select('provider_charge_id,order_id,gateway_fee_cents,settled_merchant_net_cents,financial_observed_at')
          .eq('tenant_id',tenant).eq('store_id',store).eq('provider_account_id',a.id).eq('receiving_account_id',j.receiving_account_id).in('provider_charge_id',chargeIds.slice(offset,offset+100));
        if(ce)throw new ReportError({code:'correlation_failed'});for(const c of charges??[])local.set(c.provider_charge_id,c);
      }
      const safeLines=lines.map(line=>{
        const charge=local.get(line.providerChargeId??''),instant=Date.parse(line.settledAt??'');
        const owned=charge&&(!line.rawLine.USER_ID||String(line.rawLine.USER_ID)===j.receiving_account_id)&&instant>=Date.parse(coverageFrom)&&instant<=Date.parse(coverageTo);
        if(!owned)return {...line,lineKey:`unlinked:${createHash('sha256').update(line.lineKey).digest('hex')}`,providerChargeId:null,externalReference:null,grossCents:null,gatewayFeeCents:null,settledPlatformCommissionCents:null,settledMerchantNetCents:null,refundedCents:null,rawLine:{reason:'not_linked_to_this_store_or_period'}};
        const older=charge.financial_observed_at&&instant<=Date.parse(charge.financial_observed_at);
        const conflict=older&&((charge.gateway_fee_cents!=null&&line.gatewayFeeCents!=null&&charge.gateway_fee_cents!==line.gatewayFeeCents)||(charge.settled_merchant_net_cents!=null&&line.settledMerchantNetCents!=null&&charge.settled_merchant_net_cents!==line.settledMerchantNetCents));
        return {...line,...(isReserve?{lineKey:`reserve:${createHash('sha256').update(line.lineKey).digest('hex')}`}:{ }),settledPlatformCommissionCents:null,...(isReserve?{recordType:'financial_adjustment',rawLine:{...line.rawLine,reason:'reserve_report_requires_review'}}:conflict?{recordType:'financial_adjustment',rawLine:{...line.rawLine,reason:'conflicts_with_newer_payment_api'}}:{})};
      });
      stage='ingest';
      const result=await this.reconciliation.ingestSettlementReport(tenant,store,{providerCode:'mercado_pago',reportType:'release_report',sourceOrigin:'provider_api_async_task',
        externalReportId:`release:${store}:${createHash('sha256').update(`${j.receiving_account_id}|${fileName}`).digest('hex')}`,providerAccountId:a.id,receivingAccountId:j.receiving_account_id,
        periodStart:coverageFrom,periodEnd:coverageTo,lines:safeLines,sourceChecksum:createHash('sha256').update(download.rawContent,'utf8').digest('hex'),jobLease:{id,token:j.lease_token}});
      await this.financeBridge?.processPendingSyncTasks(tenant,store);
      await finish('completed',{p_file:fileName,p_report:result.reportId??null},reportFailure('completed',{code:'completed'},outcome));
    }catch(error){
      const diagnostic=reportFailure(stage,error instanceof ReportError?error.detail:{code:'integrity'},outcome);
      const status=outcome==='not_submitted'||outcome==='rejected'?'failed':j.attempts>=12?'failed':j.provider_task_id?'processing':details.reportId?'ready':'unknown';
      await finish(status,{p_error:`${stage}_${diagnostic.category}`},diagnostic);
    }
  }
}

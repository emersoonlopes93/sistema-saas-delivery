import { BadRequestException, ForbiddenException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit, Optional, ServiceUnavailableException } from '@nestjs/common';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { createHash } from 'node:crypto';
import { PaymentProviderRegistry } from './payment-provider.registry.js';
import { PixPaymentsService } from './pix-payments.service.js';
import { PixReconciliationService, parseMercadoPagoReleaseReportCsv } from './pix-reconciliation.service.js';
import { MercadoPagoFinanceBridgeService } from './mercado-pago-finance-bridge.service.js';

/** Database owns progress and leases. The timer merely wakes a bounded recovery pass. */
@Injectable()
export class ReleaseReportService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running = false;
  private ticking=false;
  constructor(private readonly supabase: SupabaseService, private readonly registry: PaymentProviderRegistry,
    private readonly payments: PixPaymentsService, private readonly reconciliation: PixReconciliationService,
    @Optional() private readonly financeBridge?:MercadoPagoFinanceBridgeService) {}
  private get db() { return this.supabase.getAdminClient(); }
  private enabled() { return process.env.MERCADO_PAGO_RELEASE_REPORT_SYNC_ENABLED === 'true'; }
  onModuleInit() {
    this.timer = setInterval(() => { void this.tick().catch(() => undefined); }, 15000);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
  private async tick() {
    if(this.ticking)return;
    this.ticking=true;
    try {
      await this.recover();
      if(process.env.FINANCE_LEDGER_POSTING_ENABLED==='true') await this.financeBridge?.processAllPendingFinancialTasks(5);
    }finally{this.ticking=false;}
  }
  async list(tenant: string, store: string) {
    const { data, error } = await this.db.from('payment_release_report_jobs')
      .select('id,status,period_start,period_end,attempts,last_error,report_id,created_at,updated_at')
      .eq('tenant_id', tenant).eq('store_id', store).order('created_at', { ascending: false }).limit(50);
    if (error) throw new ServiceUnavailableException('Não foi possível consultar os relatórios.');
    const {data:events,error:eventError}=await this.db.from('payment_release_report_job_events')
      .select('id,job_id,status,attempt,error_code,created_at').eq('tenant_id',tenant).eq('store_id',store).order('created_at',{ascending:false}).limit(50);
    if(eventError) throw new ServiceUnavailableException('Histórico de relatórios indisponível.');
    return { enabled: this.enabled(), jobs: data ?? [],events:events??[] };
  }
  async request(tenant: string, store: string, from: string, to: string) {
    if (!this.enabled()) throw new ForbiddenException('Sincronização oficial de relatórios desativada.');
    const start = Date.parse(from), end = Date.parse(to);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end-start > 31*86400000 || end>Date.now()) {
      throw new BadRequestException('Selecione um período passado de até 31 dias.');
    }
    const { data: account, error } = await this.db.from('payment_provider_accounts').select('*')
      .eq('tenant_id',tenant).eq('store_id',store).eq('provider_code','mercado_pago')
      .eq('environment',process.env.ONLINE_PIX_ENVIRONMENT ?? 'production').eq('auth_status','authorized').maybeSingle();
    if (error || !account?.external_account_id || account.emergency_blocked) throw new BadRequestException('Conta Mercado Pago autorizada indisponível.');
    const { data: job, error: insertError } = await this.db.from('payment_release_report_jobs').upsert({
      tenant_id:tenant,store_id:store,provider_account_id:account.id,receiving_account_id:account.external_account_id,
      period_start:new Date(start).toISOString(),period_end:new Date(end).toISOString(),
    }, { onConflict:'tenant_id,store_id,provider_account_id,period_start,period_end',ignoreDuplicates:true }).select('id').maybeSingle();
    if (insertError) throw new ServiceUnavailableException('Não foi possível agendar o relatório.');
    return { queued:true, jobId:job?.id ?? null };
  }
  async retry(tenant:string,store:string,id:string) {
    if (!this.enabled()) throw new ForbiddenException('Sincronização oficial desativada.');
    const { data, error } = await this.db.from('payment_release_report_jobs').select('id,status,provider_task_id')
      .eq('tenant_id',tenant).eq('store_id',store).eq('id',id).maybeSingle();
    if (error || !data) throw new NotFoundException('Relatório não encontrado.');
    // A failed POST cannot be replayed. Unknown creation is recovered by search only.
    if (data.status==='failed' && !data.provider_task_id) throw new BadRequestException('Solicitação sem resultado confirmado; verifique a conta do provedor.');
    const { error: updateError } = await this.db.from('payment_release_report_jobs').update({
      next_attempt_at:new Date().toISOString(), attempts:0,
      ...(data.status==='failed' ? {status:'processing'} : {}),
    }).eq('id',id).eq('tenant_id',tenant).eq('store_id',store).is('lease_token',null);
    if (updateError) throw new ServiceUnavailableException('Falha ao retomar relatório.');
    return { queued:true };
  }
  async recover() {
    if (!this.enabled() || this.running) return;
    this.running=true;
    try {
      const {data,error}=await this.db.from('payment_release_report_jobs').select('id,tenant_id,store_id')
        .in('status',['queued','submitting','unknown','processing','ready']).lt('attempts',12).lte('next_attempt_at',new Date().toISOString())
        .order('next_attempt_at').limit(5);
      if(error) return;
      for(const row of data ?? []) await this.process(row.id,row.tenant_id,row.store_id).catch(()=>undefined);
    } finally {this.running=false;}
  }
  async process(id:string,tenant:string,store:string) {
    if(!this.enabled()) return;
    const {data:j,error}=await this.db.rpc('claim_release_report_job',{p_id:id,p_tenant:tenant,p_store:store});
    if(error || !j) return;
    const finish=async(status:string,extra:Record<string,unknown>={})=>{
      const result=await this.db.rpc('finish_release_report_job',{p_id:id,p_token:j.lease_token,p_status:status,...extra});
      if(result.error) throw new Error('stale_report_lease');
    };
    let submitting=false;
    try {
      const {data:a,error:ae}=await this.db.from('payment_provider_accounts').select('*')
        .eq('id',j.provider_account_id).eq('tenant_id',tenant).eq('store_id',store).single();
      if(ae || !a || a.provider_code!=='mercado_pago' || a.external_account_id!==j.receiving_account_id
        || a.auth_status!=='authorized' || a.emergency_blocked || a.verified_live_mode!==(a.environment==='production')) throw new Error('account_identity_unavailable');
      const token=await this.payments.getValidAccessToken(a), mp=this.registry.getMercadoPagoProvider();
      if(!this.enabled()) {await finish(j.status);return;}
      if(j.status==='queued') {
        await finish('submitting'); submitting=true;
        const created=await mp.createSettlementReport({reportType:'release_report',beginDate:j.period_start,endDate:j.period_end},{sellerAccessToken:token});
        if(!created.ok) {await finish('unknown',{p_error:'creation_outcome_unknown'});return;}
        await finish('processing',{p_task:created.value.taskId});return;
      }
      if(j.status==='unknown') {
        const search=await mp.searchReleaseReports(j.period_start,j.period_end,token);
        if(!search.ok) throw new Error('report_search_unavailable');
        const rows=Array.isArray(search.value)?search.value:search.value?.results;
        const matches=(rows ?? []).filter((r:any)=>String(r.account_id)===j.receiving_account_id
          && Date.parse(r.begin_date)===Date.parse(j.period_start) && Date.parse(r.end_date)===Date.parse(j.period_end)
          && r.currency_id==='BRL' && r.is_test===(a.environment==='sandbox') && String(r.format).toUpperCase()==='CSV');
        if(matches.length!==1) {await finish('unknown',{p_error:'creation_requires_provider_confirmation'});return;}
        await finish('processing',{p_task:String(matches[0].id)});return;
      }
      const task=await mp.getSettlementReportTask(j.provider_task_id,{sellerAccessToken:token,reportIdentity:{accountId:j.receiving_account_id,beginDate:j.period_start,endDate:j.period_end,test:a.environment==='sandbox'}});
      if(!task.ok) throw new Error('report_task_unavailable');
      if(task.value.status==='failed') {await finish('failed',{p_error:'provider_generation_failed'});return;}
      if(task.value.status!=='ready' || !task.value.fileName) {await finish('processing');return;}
      if(!this.enabled()) {await finish('processing');return;}
      const download=await mp.downloadSettlementReport(task.value.fileName,{sellerAccessToken:token});
      if(!download.ok) throw new Error('report_download_unavailable');
      const lines=parseMercadoPagoReleaseReportCsv(download.value.rawContent);
      const chargeIds=lines.map(l=>l.providerChargeId).filter((v):v is string=>Boolean(v));
      const local=new Map<string,string>();
      for(let offset=0;offset<chargeIds.length;offset+=100) {
        const {data:charges,error:ce}=await this.db.from('payment_charges').select('provider_charge_id,order_id')
          .eq('tenant_id',tenant).eq('store_id',store).eq('provider_account_id',a.id)
          .eq('receiving_account_id',j.receiving_account_id).in('provider_charge_id',chargeIds.slice(offset,offset+100));
        if(ce) throw new Error('charge_correlation_unavailable');
        for(const c of charges ?? []) local.set(c.provider_charge_id,c.order_id);
      }
      const safeLines=lines.map((line,index)=>local.has(line.providerChargeId ?? '') ? line : {
        ...line,lineKey:`unlinked:${createHash('sha256').update(line.lineKey).digest('hex')}`,providerChargeId:null,externalReference:null,grossCents:null,gatewayFeeCents:null,
        settledPlatformCommissionCents:null,settledMerchantNetCents:null,refundedCents:null,rawLine:{reason:'not_linked_to_this_store'},
      });
      // Report may span several shops of this seller. Existing ingestion quarantines
      // every row whose original charge/store/account/reference does not match.
      const result=await this.reconciliation.ingestSettlementReport(tenant,store,{
        providerCode:'mercado_pago',reportType:'release_report',sourceOrigin:'provider_api_async_task',
        externalReportId:`release:${store}:${createHash('sha256').update(`${j.receiving_account_id}|${task.value.fileName}`).digest('hex')}`,
        providerAccountId:a.id,receivingAccountId:j.receiving_account_id,periodStart:j.period_start,periodEnd:j.period_end,
        lines:safeLines, sourceChecksum:createHash('sha256').update(download.value.rawContent,'utf8').digest('hex'),jobLease:{id,token:j.lease_token},
      });
      await this.financeBridge?.processPendingSyncTasks(tenant,store);
      await finish('completed',{p_file:task.value.fileName,p_report:result.reportId ?? null});
    } catch {
      await finish(submitting?'unknown':j.attempts>=12?'failed':j.status,{p_error:submitting?'creation_outcome_unknown':'report_sync_failed'});
    }
  }
}

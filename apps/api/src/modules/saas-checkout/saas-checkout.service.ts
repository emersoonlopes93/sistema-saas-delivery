import { ConflictException, Injectable, InternalServerErrorException, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import type { PlatformAuthenticatedUser } from '../../core/guards/platform-auth.guard.js';
import { amountToCents, centsToAmount, checkoutUrl, validOrderId, validSignature } from './mercado-pago-orders.js';

type Attempt = { id: string; invoice_id: string; tenant_id: string; amount_cents: number; receiver_id: string; environment: string;
  provider_order_id: string | null; checkout_url: string | null; state: string; created_at: string; provider_status: string | null };

@Injectable()
export class SaasCheckoutService {
  constructor(private readonly supabase: SupabaseService) {}
  private get db() { return this.supabase.getAdminClient(); }

  private config() {
    const token = process.env.SAAS_BILLING_MP_ACCESS_TOKEN ?? '';
    const secret = process.env.SAAS_BILLING_MP_WEBHOOK_SECRET ?? '';
    const receiver = process.env.SAAS_BILLING_MP_RECEIVER_ID ?? '';
    const environment = process.env.SAAS_BILLING_MP_ENVIRONMENT ?? 'sandbox';
    const returnUrl = process.env.SAAS_BILLING_MP_RETURN_URL ?? '';
    let validReturn = false;
    try { const url = new URL(returnUrl); validReturn = url.protocol === 'https:' && !url.username && !url.password; } catch { /* not configured */ }
    const valid = Boolean(token && secret && /^\d+$/.test(receiver) && validReturn &&
      ((environment === 'sandbox' && token.startsWith('TEST-')) || (environment === 'production' && token.startsWith('APP_USR-'))));
    return { token, secret, receiver, environment, returnUrl, valid, runtimeEnabled: process.env.SAAS_BILLING_MP_ENABLED === 'true' };
  }
  async settings() {
    const cfg = this.config();
    const {data,error} = await this.db.from('platform_settings').select('external_billing_enabled').eq('id','default').single();
    if (error) throw new InternalServerErrorException('Não foi possível consultar configuração de cobrança.');
    return { configured: cfg.valid, environment: cfg.environment, runtimeEnabled: cfg.runtimeEnabled,
      enabled: Boolean(data?.external_billing_enabled), available: cfg.valid && cfg.runtimeEnabled && Boolean(data?.external_billing_enabled) };
  }
  async setEnabled(actor: PlatformAuthenticatedUser, enabled: boolean) {
    const cfg = this.config();
    if (enabled && (!cfg.valid || !cfg.runtimeEnabled)) throw new ConflictException('Configure e autorize o gateway no backend primeiro.');
    const {error} = await this.db.rpc('set_saas_checkout_enabled',{p_enabled:enabled,p_actor:actor.platformUserId,p_user:actor.userId,p_role:actor.role});
    if (error) throw new InternalServerErrorException('Não foi possível atualizar a cobrança.');
    return this.settings();
  }
  private async provider(path: string, method='GET', body?: object, key?: string) {
    const cfg = this.config();
    if (!cfg.valid) throw new ServiceUnavailableException('Gateway não configurado.');
    try {
      const response = await fetch('https://api.mercadopago.com/v1/orders'+path,{
        method, headers:{Authorization:'Bearer '+cfg.token,'Content-Type':'application/json',...(key?{'X-Idempotency-Key':key}:{})},
        ...(body?{body:JSON.stringify(body)}:{}), signal:AbortSignal.timeout(12000), redirect:'error'
      });
      if (!response.ok) throw new Error('provider unavailable');
      const payload: unknown = await response.json();
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('invalid provider response');
      return payload as Record<string, unknown>;
    } catch { throw new ServiceUnavailableException('Mercado Pago indisponível. Consulte novamente; não efetue outro pagamento.'); }
  }
  private async attempt(id: string): Promise<Attempt | null> {
    const {data,error} = await this.db.from('saas_invoice_checkouts').select('*').eq('id',id).maybeSingle();
    if (error) throw new InternalServerErrorException('Não foi possível consultar cobrança.');
    return data as Attempt | null;
  }
  private async observe(a: Attempt, order: Record<string, unknown>, url?: string) {
    const cfg = this.config();
    const amount = amountToCents(order.total_amount);
    const paid = amountToCents(order.total_paid_amount);
    if (!validOrderId(order.id) || order.external_reference !== 'saas-'+a.id ||
        String(order.user_id) !== a.receiver_id || cfg.receiver !== a.receiver_id ||
        cfg.environment !== a.environment || order.currency !== 'BRL' || amount !== Number(a.amount_cents) ||
        order.type !== 'online' || order.processing_mode !== 'manual' ||
        (a.environment === 'sandbox') !== order.id.toUpperCase().startsWith('ORDTST')) {
      throw new ConflictException('Identidade ou valor da cobrança divergente. Conciliação necessária.');
    }
    const {data,error} = await this.db.rpc('observe_saas_invoice_checkout',{
      p_attempt:a.id,p_order:order.id,p_receiver:String(order.user_id),p_environment:cfg.environment,p_currency:order.currency,
      p_amount:amount,p_paid:paid,p_status:String(order.status),p_detail:String(order.status_detail??''),p_url:url??null
    });
    if (error) throw new ConflictException('Não foi possível conciliar a cobrança.');
    return data as {state:string};
  }
  async create(tenant: string, user: string, invoice: string) {
    if (!(await this.settings()).available) throw new ConflictException('Pagamento online ainda não está disponível.');
    const cfg = this.config();
    const {data,error} = await this.db.rpc('reserve_saas_invoice_checkout',{
      p_invoice:invoice,p_tenant:tenant,p_user:user,p_receiver:cfg.receiver,p_environment:cfg.environment
    });
    if (error) {
      if (error.code==='PT404') throw new NotFoundException('Fatura não encontrada.');
      throw new ConflictException('Fatura indisponível para pagamento online.');
    }
    const a = data as Attempt;
    if (a.provider_order_id) {
      const observed = await this.observe(a,await this.provider('/'+encodeURIComponent(a.provider_order_id)));
      if (observed.state !== 'open' || !checkoutUrl(a.checkout_url)) return {state:observed.state,checkoutUrl:null};
      return {state:observed.state,checkoutUrl:a.checkout_url};
    }
    // Avoid retries beyond the short conservative idempotency window after an uncertain request.
    if (Date.now()-Date.parse(a.created_at)>30*60*1000) throw new ConflictException('Criação anterior precisa de conciliação administrativa.');
    const amount = centsToAmount(Number(a.amount_cents));
    const order = await this.provider('','POST',{
      type:'online',processing_mode:'manual',total_amount:amount,external_reference:'saas-'+a.id,
      description:'Mensalidade PedeHub',expiration_time:'P1D',
      items:[{title:'Mensalidade PedeHub',quantity:1,unit_price:amount}],
      config:{online:{callback_url:cfg.returnUrl,success_url:cfg.returnUrl,failure_url:cfg.returnUrl,pending_url:cfg.returnUrl,auto_return:'all'},
        payment_method:{max_installments:1}}
    },a.id);
    const url = checkoutUrl(order.checkout_url);
    // Confirm the external resource through GET even when creation returned a status.
    if (!validOrderId(order.id)) throw new ConflictException('Mercado Pago não retornou uma order válida.');
    const observed = await this.observe(a,await this.provider('/'+encodeURIComponent(order.id)),url??undefined);
    if (observed.state==='open' && !url) throw new ConflictException('Checkout não retornou um endereço válido. Consulte o suporte.');
    return {state:observed.state,checkoutUrl:observed.state==='open'?url:null};
  }
  async listForAdmin(invoice: string) {
    const {data,error} = await this.db.from('saas_invoice_checkouts')
      .select('id,state,provider_order_id,provider_status,provider_detail,created_at,updated_at,amount_cents')
      .eq('invoice_id',invoice).order('created_at',{ascending:false});
    if (error) throw new InternalServerErrorException('Não foi possível consultar cobranças.');
    return data;
  }
  async sync(id: string, recoveredOrderId?: unknown) {
    const a = await this.attempt(id);
    if (!a) throw new NotFoundException('Cobrança não encontrada.');
    const externalId = a.provider_order_id ?? recoveredOrderId;
    if (!validOrderId(externalId)) throw new ConflictException('Informe o ID externo localizado na conta da plataforma.');
    const order = await this.provider('/'+encodeURIComponent(externalId));
    if (order.id !== externalId) throw new ConflictException('Identificador externo divergente.');
    return this.observe(a,order);
  }
  async webhook(id: string, requestId: string | undefined, signature: string | undefined) {
    const cfg = this.config();
    if (!validSignature(cfg.secret,id,requestId,signature)) throw new UnauthorizedException('Assinatura inválida.');
    const order = await this.provider('/'+encodeURIComponent(id));
    if (order.id !== id) throw new ConflictException('Identificador externo divergente.');
    const ref = typeof order.external_reference==='string' ? /^saas-([0-9a-f-]{36})$/i.exec(order.external_reference) : null;
    if (!ref) return {ignored:true};
    const a = await this.attempt(ref[1]);
    if (!a) return {ignored:true};
    return this.observe(a,order);
  }
}

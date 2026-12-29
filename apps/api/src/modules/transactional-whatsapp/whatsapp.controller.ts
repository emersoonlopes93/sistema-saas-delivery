import { normalizeBrazilianWhatsappPhone } from './policy.js';
import { transactionalSendAllowed } from './activation.js';
import { BadRequestException, Body, Controller, Get, Header, Injectable, Param, ParseUUIDPipe, Post, Put, Req, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { defaultWhatsappPreferences, whatsappPreferencesSchema, type WhatsappSettingsView } from '@saas/contracts';
import { Permissions } from '@saas/permissions';
import { AuthGuard } from '../../core/guards/auth.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { PermissionsGuard, RequirePermissions } from '../../core/guards/permissions.guard.js';
import { EntitlementsGuard, RequireModule } from '../../core/guards/entitlements.guard.js';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { WhatsappConnectionCoordinator, type ConnectionRepository } from './connection.js';
import { PublicRateGuard } from '../catalog/public-catalog.controller.js';

@Injectable()
export class TransactionalWhatsappService {
  constructor(private readonly supabase: SupabaseService) {}
  private get connections(): WhatsappConnectionCoordinator {
    const repository: ConnectionRepository = {
      read: async scope => {
        const result = await this.db.from('store_whatsapp_connections').select('instance_id,token_enc,provision_state')
          .eq('tenant_id',scope.tenantId).eq('store_id',scope.storeId).maybeSingle();
        if (result.error) throw new Error('Connection unavailable');
        return result.data as Awaited<ReturnType<ConnectionRepository['read']>>;
      },
      claim: async (scope,operation,lease,proposed) => {
        const result = await this.db.rpc('whatsapp_claim_connection',{p_tenant_id:scope.tenantId,p_store_id:scope.storeId,
          p_operation:operation,p_instance_id:proposed.instanceId,p_token_enc:proposed.tokenEnc,p_lease:lease});
        if (result.error) throw new Error('Connection unavailable');
        return result.data as Awaited<ReturnType<ConnectionRepository['claim']>>;
      },
      finish: async (scope,lease,state) => {
        const result = await this.db.rpc('whatsapp_finish_connection',{p_tenant_id:scope.tenantId,p_store_id:scope.storeId,p_lease:lease,p_provision_state:state});
        return !result.error && result.data===true;
      },
    };
    return new WhatsappConnectionCoordinator(repository);
  }
  connection(tenantId:string, storeId:string) { return this.connections.read({tenantId,storeId}); }
  connect(tenantId:string, storeId:string) { return this.connections.perform({tenantId,storeId},'connect'); }
  pair(tenantId:string,storeId:string,phone:string) { return this.connections.perform({tenantId,storeId},'connect',phone); }
  qr(tenantId:string, storeId:string) { return this.connections.perform({tenantId,storeId},'qr'); }
  logout(tenantId:string, storeId:string) { return this.connections.perform({tenantId,storeId},'logout'); }

  private get db() { return this.supabase.getAdminClient(); }

  async settings(tenantId: string, storeId: string): Promise<WhatsappSettingsView> {
    const result = await this.db.from('store_whatsapp_preferences').select('enabled,events')
      .eq('tenant_id', tenantId).eq('store_id', storeId).maybeSingle();
    if (result.error) throw new ServiceUnavailableException('Não foi possível carregar as mensagens automáticas.');
    const historyResult = await this.db.rpc('whatsapp_store_history', { p_tenant_id: tenantId, p_store_id: storeId });
    if (historyResult.error) throw new ServiceUnavailableException('Não foi possível carregar o histórico.');
    const prefs = result.data ? whatsappPreferencesSchema.parse(result.data) : defaultWhatsappPreferences;
    // Connection pilot is independent of automated message activation.
    const [connection, sendAllowed] = await Promise.all([
      this.connection(tenantId, storeId),
      transactionalSendAllowed(this.db, storeId),
    ]);
    return { ...prefs, activationAvailable: sendAllowed && connection.connection==='connected', connection: connection.connection, history: (historyResult.data ?? []).map((item: any) => ({
      id: item.id, event: item.event, state: item.state, createdAt: item.created_at,
      orderNumber: item.order_number,
    })) };
  }

  async save(tenantId: string, storeId: string, body: unknown) {
    const parsed = whatsappPreferencesSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Revise as opções de mensagens.');
    if (parsed.data.enabled && (!(await transactionalSendAllowed(this.db, storeId)) || !parsed.data.events.length ||
      (await this.connection(tenantId,storeId)).connection!=='connected')) {
      throw new BadRequestException('Conecte seu WhatsApp e escolha pelo menos um aviso antes de ativar.');
    }
    const result = await this.db.rpc('whatsapp_set_preferences',{
      p_tenant_id:tenantId,p_store_id:storeId,p_enabled:parsed.data.enabled,p_events:parsed.data.events,
    });
    if (result.error || result.data!==true) throw new ServiceUnavailableException('Não foi possível salvar suas preferências.');
    return this.settings(tenantId, storeId);
  }

  async consentActive(token: string) {
    const result = await this.db.rpc('whatsapp_order_consent_active', { p_public_token: token });
    if (result.error) throw new ServiceUnavailableException('Não foi possível consultar sua preferência.');
    return { active: result.data === true };
  }

  async revoke(token: string) {
    const result = await this.db.rpc('whatsapp_revoke_order_consent', { p_public_token: token });
    if (result.error) throw new ServiceUnavailableException('Não foi possível salvar sua preferência agora.');
    return { revoked: result.data === true };
  }
}

@Controller('whatsapp')
@UseGuards(AuthGuard, TenantGuard, StoreGuard, PermissionsGuard, EntitlementsGuard)
@RequirePermissions(Permissions.STORE_SETTINGS_MANAGE)
@RequireModule('orders', 'storefront')
export class TransactionalWhatsappController {
  constructor(private readonly whatsapp: TransactionalWhatsappService) {}
  @Get() @Header('Cache-Control', 'no-store')
  settings(@Req() req: any) { return this.whatsapp.settings(req.tenant.id, req.store.id); }
  @Get('connection') @Header('Cache-Control', 'no-store')
  connection(@Req() req:any) { return this.whatsapp.connection(req.tenant.id,req.store.id); }
  @Post('connection/start') @Header('Cache-Control', 'no-store')
  connect(@Req() req:any) { return this.whatsapp.connect(req.tenant.id,req.store.id); }
  @Post('connection/pair') @Header('Cache-Control', 'no-store')
  pair(@Req() req:any,@Body() body:unknown) {
    const raw=(body as {phone?:unknown}|null)?.phone;
    const phone=typeof raw==='string' && raw.length<=40 ? normalizeBrazilianWhatsappPhone(raw) : null;
    if(!phone) throw new BadRequestException('Informe um número de WhatsApp válido com DDD.');
    return this.whatsapp.pair(req.tenant.id,req.store.id,phone);
  }
  @Post('connection/qr') @Header('Cache-Control', 'no-store')
  qr(@Req() req:any) { return this.whatsapp.qr(req.tenant.id,req.store.id); }
  @Post('connection/logout') @Header('Cache-Control', 'no-store')
  logout(@Req() req:any) { return this.whatsapp.logout(req.tenant.id,req.store.id); }
  @Put()
  save(@Req() req: any, @Body() body: unknown) { return this.whatsapp.save(req.tenant.id, req.store.id, body); }
}

@Controller('public/orders/:token/whatsapp')
@UseGuards(PublicRateGuard)
export class PublicWhatsappController {
  constructor(private readonly whatsapp: TransactionalWhatsappService) {}
  @Get() @Header('Cache-Control', 'no-store')
  status(@Param('token', ParseUUIDPipe) token: string) { return this.whatsapp.consentActive(token); }
  @Post('stop') @Header('Cache-Control', 'no-store')
  stop(@Param('token', ParseUUIDPipe) token: string) { return this.whatsapp.revoke(token); }
}

import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { PrintAgentType, PrinterConnectionType } from '@saas/contracts';
import { hasPermission, Permissions } from '@saas/permissions';
import { EntitlementsService } from '../../core/guards/entitlements.service.js';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

export type AuthenticatedPrintAgent = {
  id: string;
  tenantId: string;
  storeId: string;
  name: string;
  agentType: PrintAgentType;
  allowedTransports: PrinterConnectionType[];
  ownerUserId: string | null;
  deviceInstallationId: string | null;
};

export function hashPrintAgentToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

@Injectable()
export class PrintAgentGuard implements CanActivate {
  private readonly entitlementsService: EntitlementsService;

  constructor(private readonly supabaseService: SupabaseService) {
    this.entitlementsService = new EntitlementsService(supabaseService);
  }

  async verifyAndroidOperatorAccess(
    tenantId: string,
    storeId: string,
    userId: string,
    requiredPermission = Permissions.PRINTING_PRINT,
  ): Promise<void> {
    const admin = this.supabaseService.getAdminClient();

    const [storeRes, membershipRes] = await Promise.all([
      admin
        .from('stores')
        .select('id, status, tenants!inner(status)')
        .eq('tenant_id', tenantId)
        .eq('id', storeId)
        .maybeSingle(),
      admin
        .from('tenant_memberships')
        .select('status, roles!inner(code)')
        .eq('tenant_id', tenantId)
        .eq('user_id', userId)
        .eq('status', 'active')
        .maybeSingle(),
    ]);

    const tenantStatus = (storeRes.data as any)?.tenants?.status;
    if (storeRes.error || !storeRes.data || storeRes.data.status !== 'active' || tenantStatus !== 'active') {
      throw new UnauthorizedException('Unidade ou empresa do agente Android inativa');
    }

    const roleCode = (membershipRes.data as any)?.roles?.code as string | undefined;
    if (membershipRes.error || !membershipRes.data || !roleCode) {
      throw new UnauthorizedException('Vínculo do usuário do agente Android revogado');
    }

    if (!['owner', 'admin'].includes(roleCode)) {
      const { data: storeMem, error: storeMemErr } = await admin
        .from('store_memberships')
        .select('id')
        .eq('store_id', storeId)
        .eq('user_id', userId)
        .eq('status', 'active')
        .maybeSingle();

      if (storeMemErr || !storeMem) {
        throw new UnauthorizedException('Acesso à unidade revogado para o operador do agente Android');
      }
    }

    if (!hasPermission(roleCode as any, requiredPermission)) {
      throw new UnauthorizedException('Permissão de impressão revogada para o operador do agente Android');
    }

    const entitlement = await this.entitlementsService.checkTenantModules(tenantId, ['orders']);
    if (!entitlement.ok) {
      throw new UnauthorizedException('Módulo de pedidos/impressão indisponível para esta empresa');
    }
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const authHeader = request.headers?.authorization;
    if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException('Token do agente de impressão ausente ou inválido');
    }

    const token = authHeader.slice(7).trim();
    if (!token.startsWith('phpa_') || token.length < 24 || token.length > 200) {
      throw new UnauthorizedException('Formato de token do agente de impressão inválido');
    }

    const tokenHash = hashPrintAgentToken(token);
    const admin = this.supabaseService.getAdminClient();
    const { data, error } = await admin
      .from('print_agents')
      .select('id, tenant_id, store_id, name, status, agent_type, allowed_transports, owner_user_id, device_installation_id')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (error || !data || data.status !== 'active') {
      throw new UnauthorizedException('Agente de impressão não autorizado ou revogado');
    }

    const agentType: PrintAgentType =
      data.agent_type === 'android_mobile' ? 'android_mobile' : 'windows_desktop';
    const allowedTransports = Array.isArray(data.allowed_transports)
      ? (data.allowed_transports as PrinterConnectionType[])
      : (['tcp_raw', 'windows_spooler', 'simulator'] as PrinterConnectionType[]);

    if (agentType === 'android_mobile') {
      if (!data.owner_user_id) {
        throw new UnauthorizedException('Agente Android sem vínculo de usuário autorizado');
      }
      await this.verifyAndroidOperatorAccess(
        String(data.tenant_id),
        String(data.store_id),
        String(data.owner_user_id),
        Permissions.PRINTING_PRINT,
      );
    }

    const agent: AuthenticatedPrintAgent = {
      id: String(data.id),
      tenantId: String(data.tenant_id),
      storeId: String(data.store_id),
      name: String(data.name),
      agentType,
      allowedTransports,
      ownerUserId: data.owner_user_id ? String(data.owner_user_id) : null,
      deviceInstallationId: data.device_installation_id ? String(data.device_installation_id) : null,
    };

    // O escopo vem exclusivamente do registro autenticado no banco, ignorando headers do cliente.
    request.printAgent = agent;
    return true;
  }
}

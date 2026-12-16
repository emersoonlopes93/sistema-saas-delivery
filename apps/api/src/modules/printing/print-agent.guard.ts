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

      const { data: membership, error: memErr } = await admin
        .from('tenant_memberships')
        .select('status, roles!inner(code), tenants!inner(status)')
        .eq('tenant_id', data.tenant_id)
        .eq('user_id', data.owner_user_id)
        .eq('status', 'active')
        .maybeSingle();

      const tenantStatus = (membership as any)?.tenants?.status;
      const roleCode = (membership as any)?.roles?.code;
      if (memErr || !membership || tenantStatus !== 'active' || !roleCode) {
        throw new UnauthorizedException('Vínculo do usuário ou empresa do agente Android revogado');
      }

      if (!hasPermission(roleCode, Permissions.PRINTING_PRINT)) {
        throw new UnauthorizedException('Permissão de impressão revogada para o operador do agente Android');
      }

      const entitlement = await this.entitlementsService.checkTenantModules(
        String(data.tenant_id),
        ['orders'],
      );
      if (!entitlement.ok) {
        throw new UnauthorizedException('Módulo de pedidos/impressão indisponível para esta empresa');
      }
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

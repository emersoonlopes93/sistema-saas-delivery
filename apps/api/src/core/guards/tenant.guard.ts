import { measure } from '../observability/server-timing.js';
import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service.js';
import type { RoleCode } from '@saas/contracts';

@Injectable()
export class TenantGuard implements CanActivate {
  constructor(private readonly supabaseService: SupabaseService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    return measure('guard.tenant', async () => {
      const request = context.switchToHttp().getRequest();
      const user = request.user;

      if (!user) {
        throw new ForbiddenException('Usuário não autenticado');
      }

      // Identifica o tenant pelo header ou pelo parâmetro de rota
      const tenantId =
        request.headers['x-tenant-id'] ||
        request.params.tenantId ||
        request.params.id;

      if (!tenantId) {
        throw new BadRequestException('Identificador de Tenant não fornecido (header x-tenant-id requerido)');
      }

      const admin = this.supabaseService.getAdminClient();

      // Consulta membership ativo do usuário no tenant
      const { data: membership, error } = await admin
        .from('tenant_memberships')
        .select(`
          tenant_id,
          status,
          roles!inner(code),
          tenants!inner(id, name, slug, status)
        `)
        .eq('tenant_id', tenantId)
        .eq('user_id', user.id)
        .eq('status', 'active')
        .single();

      if (error || !membership) {
        throw new ForbiddenException('Você não possui acesso a esta empresa/tenant ou o vínculo está inativo');
      }

      const tenant = (membership as any).tenants;
      if (tenant.status !== 'active') {
        throw new ForbiddenException('Esta empresa/tenant está suspensa ou inativa');
      }

      const role = (membership as any).roles?.code as RoleCode;

      // Injeta o contexto validado do tenant na requisição
      request.tenant = {
        id: tenant.id,
        name: tenant.name,
        slug: tenant.slug,
        role: role || 'attendant',
      };

      return true;
    });
  }
}

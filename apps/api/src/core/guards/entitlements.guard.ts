import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ModuleKey } from '@saas/contracts';
import { SupabaseService } from '../supabase/supabase.service.js';

export const MODULE_KEY = 'required_module';
export const RequireModule = (moduleKey: ModuleKey) =>
  SetMetadata(MODULE_KEY, moduleKey);

const MODULE_DEPENDENCIES: Partial<Record<ModuleKey, readonly ModuleKey[]>> = {
  pos: ['orders'],
  kds: ['orders'],
  inventory: ['catalog'],
  finance: ['orders'],
  crm_loyalty: ['orders'],
  integrations: ['orders'],
};

@Injectable()
export class EntitlementsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly supabaseService: SupabaseService
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredModule = this.reflector.getAllAndOverride<ModuleKey>(
      MODULE_KEY,
      [context.getHandler(), context.getClass()]
    );

    if (!requiredModule) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const tenant = request.tenant;

    if (!tenant) {
      throw new ForbiddenException('Contexto de Tenant ausente para validação de módulo');
    }

    const admin = this.supabaseService.getAdminClient();

    // Consulta assinatura e módulos do plano ativo
    const { data: sub, error } = await admin
      .from('subscriptions')
      .select(`
        id,
        status,
        plans!inner(
          code,
          plan_entitlements!inner(
            modules!inner(key)
          )
        )
      `)
      .eq('tenant_id', tenant.id)
      .eq('status', 'active')
      .single();

    if (error || !sub) {
      throw new ForbiddenException('Tenant não possui assinatura ativa');
    }

    const plan = (sub as any).plans;
    const activeModuleKeys: string[] =
      plan?.plan_entitlements?.map((pe: any) => pe.modules?.key) || [];

    if (!activeModuleKeys.includes(requiredModule)) {
      throw new ForbiddenException(
        `O módulo '${requiredModule}' não está habilitado no plano do seu estabelecimento`
      );
    }

    const dependencies = MODULE_DEPENDENCIES[requiredModule] ?? [];
    const missingDependency = dependencies.find(
      (dep) => !activeModuleKeys.includes(dep),
    );
    if (missingDependency) {
      throw new ForbiddenException(
        `O módulo '${requiredModule}' requer o módulo '${missingDependency}' habilitado no plano do seu estabelecimento`
      );
    }

    return true;
  }
}

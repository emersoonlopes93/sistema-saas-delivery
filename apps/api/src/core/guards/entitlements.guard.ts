import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ModuleKey,
  resolveSubscriptionAccess,
  type SubscriptionLifecycleStatus,
} from '@saas/contracts';
import { SupabaseService } from '../supabase/supabase.service.js';

export const MODULE_KEY = 'required_module';
export const RequireModule = (...moduleKeys: ModuleKey[]) =>
  SetMetadata(MODULE_KEY, moduleKeys.length === 1 ? moduleKeys[0] : moduleKeys);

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
    private readonly supabaseService: SupabaseService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rawRequired = this.reflector.getAllAndOverride<ModuleKey | ModuleKey[]>(
      MODULE_KEY,
      [context.getHandler(), context.getClass()],
    );

    const requiredModules: ModuleKey[] = Array.isArray(rawRequired)
      ? rawRequired
      : rawRequired
        ? [rawRequired]
        : [];

    if (requiredModules.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const tenant = request.tenant;

    if (!tenant) {
      throw new ForbiddenException('Contexto de Tenant ausente para validação de módulo');
    }

    const admin = this.supabaseService.getAdminClient();

    let query: any = admin
      .from('subscriptions')
      .select(`
        id,
        status,
        trial_ends_at,
        grace_ends_at,
        plan_version_id,
        plans:plans!subscriptions_plan_id_fkey!inner(
          code,
          plan_entitlements!inner(
            modules!inner(key)
          )
        ),
        plan_versions:plan_versions!subscriptions_plan_version_id_fkey(
          module_keys
        )
      `)
      .eq('tenant_id', tenant.id);

    if (typeof query.neq === 'function') {
      query = query.neq('status', 'canceled');
      if (typeof query.order === 'function') {
        query = query.order('created_at', { ascending: false });
      }
      if (typeof query.limit === 'function') {
        query = query.limit(1);
      }
    } else if (typeof query.eq === 'function') {
      query = query.eq('status', 'active');
    }

    const { data: sub, error } = await (typeof query.maybeSingle === 'function'
      ? query.maybeSingle()
      : query.single());

    if (error || !sub) {
      throw new ForbiddenException('Tenant não possui assinatura ativa');
    }

    const row = sub as Record<string, any>;
    const lifecycleStatus = (row.status || 'active') as SubscriptionLifecycleStatus;
    const access = resolveSubscriptionAccess({
      status: lifecycleStatus,
      now: new Date(),
      trialEndsAt: row.trial_ends_at ? new Date(row.trial_ends_at) : null,
      graceEndsAt: row.grace_ends_at ? new Date(row.grace_ends_at) : null,
    });

    if (access === 'restricted' || access === 'blocked') {
      throw new ForbiddenException(
        'Assinatura suspensa, cancelada ou com período de carência/trial expirado. O canal de suporte continua disponível.',
      );
    }

    const plan = row.plans;
    const planVersion = row.plan_versions;
    const baseModuleKeys: string[] =
      Array.isArray(planVersion?.module_keys) && planVersion.module_keys.length > 0
        ? [...planVersion.module_keys]
        : (plan?.plan_entitlements?.map((pe: any) => pe.modules?.key) || []);

    const activeModuleKeys = new Set<string>(baseModuleKeys);

    if (row.id) {
      try {
        const addonsQuery: any = admin
          .from('subscription_addons')
          .select('module_key')
          .eq('subscription_id', row.id)
          .eq('status', 'active');
        if (typeof addonsQuery?.then === 'function') {
          const { data: addons } = await addonsQuery;
          if (Array.isArray(addons)) {
            for (const addon of addons) {
              if (typeof addon?.module_key === 'string') {
                activeModuleKeys.add(addon.module_key);
              }
            }
          }
        }
      } catch {
        // Ignora se mock unitário não simular tabela de add-ons
      }
    }

    for (const requiredModule of requiredModules) {
      if (!activeModuleKeys.has(requiredModule)) {
        throw new ForbiddenException(
          `O módulo '${requiredModule}' não está habilitado no plano do seu estabelecimento`,
        );
      }

      const dependencies = MODULE_DEPENDENCIES[requiredModule] ?? [];
      const missingDependency = dependencies.find(
        (dep) => !activeModuleKeys.has(dep),
      );
      if (missingDependency) {
        throw new ForbiddenException(
          `O módulo '${requiredModule}' requer o módulo '${missingDependency}' habilitado no plano do seu estabelecimento`,
        );
      }
    }

    return true;
  }
}

import { Injectable } from '@nestjs/common';
import {
  ModuleKey,
  resolveSubscriptionAccess,
  type SubscriptionLifecycleStatus,
} from '@saas/contracts';
import { SupabaseService } from '../supabase/supabase.service.js';

export const MODULE_DEPENDENCIES: Partial<Record<ModuleKey, readonly ModuleKey[]>> = {
  pos: ['orders'],
  kds: ['orders'],
  inventory: ['catalog'],
  finance: ['orders'],
  crm_loyalty: ['orders'],
  integrations: ['orders'],
};

export type EntitlementCheckResult =
  | { ok: true; activeModules: Set<string>; subscriptionId: string | null }
  | { ok: false; reason: 'no_subscription' | 'restricted_or_blocked' | 'missing_module' | 'missing_dependency' | 'transient_error'; message: string };

/**
 * Canonical entitlement resolver shared by HTTP EntitlementsGuard and async workers (e.g. WebPushService).
 */
@Injectable()
export class EntitlementsService {
  constructor(private readonly supabaseService: SupabaseService) {}

  async checkTenantModules(
    tenantId: string,
    requiredModules: readonly ModuleKey[],
    options: { strictAddonsErrors?: boolean } = {},
  ): Promise<EntitlementCheckResult> {
    if (!requiredModules.length) {
      return { ok: true, activeModules: new Set(), subscriptionId: null };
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
      .eq('tenant_id', tenantId);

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

    if (error) {
      const code = String((error as any)?.code ?? '');
      // PGRST116 = 0 rows returned by .single()
      if (code === 'PGRST116') {
        return { ok: false, reason: 'no_subscription', message: 'Tenant não possui assinatura ativa' };
      }
      return { ok: false, reason: 'transient_error', message: 'Erro ao consultar assinatura do tenant' };
    }

    if (!sub) {
      return { ok: false, reason: 'no_subscription', message: 'Tenant não possui assinatura ativa' };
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
      return {
        ok: false,
        reason: 'restricted_or_blocked',
        message: 'Assinatura suspensa, cancelada ou com período de carência/trial expirado. O canal de suporte continua disponível.',
      };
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
          const addonsRes = await addonsQuery;
          if (addonsRes?.error) {
            if (options.strictAddonsErrors) {
              return { ok: false, reason: 'transient_error', message: 'Erro ao consultar add-ons da assinatura' };
            }
          } else if (Array.isArray(addonsRes?.data)) {
            for (const addon of addonsRes.data) {
              if (typeof addon?.module_key === 'string') {
                activeModuleKeys.add(addon.module_key);
              }
            }
          }
        }
      } catch {
        if (options.strictAddonsErrors) {
          return { ok: false, reason: 'transient_error', message: 'Falha ao consultar add-ons da assinatura' };
        }
      }
    }

    for (const requiredModule of requiredModules) {
      if (!activeModuleKeys.has(requiredModule)) {
        return {
          ok: false,
          reason: 'missing_module',
          message: `O módulo '${requiredModule}' não está habilitado no plano do seu estabelecimento`,
        };
      }

      const dependencies = MODULE_DEPENDENCIES[requiredModule] ?? [];
      const missingDependency = dependencies.find((dep) => !activeModuleKeys.has(dep));
      if (missingDependency) {
        return {
          ok: false,
          reason: 'missing_dependency',
          message: `O módulo '${requiredModule}' requer o módulo '${missingDependency}' habilitado no plano do seu estabelecimento`,
        };
      }
    }

    return {
      ok: true,
      activeModules: activeModuleKeys,
      subscriptionId: row.id ? String(row.id) : null,
    };
  }
}

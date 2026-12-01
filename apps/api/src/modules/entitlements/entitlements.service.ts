import { ForbiddenException, Injectable, InternalServerErrorException } from '@nestjs/common';
import {
  ALL_MODULE_KEYS,
  resolveSubscriptionAccess,
  type EntitlementStatus,
  type ModuleKey,
  type SubscriptionLifecycleStatus,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

const MODULE_SET = new Set<string>(ALL_MODULE_KEYS);

function toModuleKeys(raw: unknown): ModuleKey[] {
  if (!Array.isArray(raw)) return ['core_saas'];
  const filtered = raw.filter((k): k is ModuleKey => typeof k === 'string' && MODULE_SET.has(k));
  return filtered.length > 0 ? Array.from(new Set(filtered)) : ['core_saas'];
}

@Injectable()
export class EntitlementsService {
  constructor(private readonly supabaseService: SupabaseService) {}

  async getEntitlements(tenantId: string): Promise<EntitlementStatus> {
    const admin = this.supabaseService.getAdminClient();

    const { data: sub, error: subscriptionError } = await admin
      .from('subscriptions')
      .select(`
        id,
        status,
        plan_id,
        plan_version_id,
        trial_ends_at,
        grace_ends_at,
        current_period_end,
        custom_limits,
        plans:plans!subscriptions_plan_id_fkey!inner(
          code,
          name,
          plan_entitlements(
            modules(key)
          )
        ),
        plan_versions:plan_versions!subscriptions_plan_version_id_fkey(
          id,
          version,
          module_keys,
          limits
        )
      `)
      .eq('tenant_id', tenantId)
      .neq('status', 'canceled')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (subscriptionError) {
      throw new InternalServerErrorException('Não foi possível consultar os recursos da assinatura.');
    }

    if (!sub) {
      return {
        tenantId,
        planCode: 'starter',
        activeModules: ['core_saas'],
        subscriptionStatus: 'canceled',
        accessLevel: 'blocked',
        limits: {},
      };
    }

    const row = sub as Record<string, any>;
    const plan = row.plans;
    const planVersion = row.plan_versions;
    const status = (row.status || 'active') as SubscriptionLifecycleStatus;
    const accessLevel = resolveSubscriptionAccess({
      status,
      now: new Date(),
      trialEndsAt: row.trial_ends_at ? new Date(row.trial_ends_at) : null,
      graceEndsAt: row.grace_ends_at ? new Date(row.grace_ends_at) : null,
    });

    const baseModules = Array.isArray(planVersion?.module_keys) && planVersion.module_keys.length > 0
      ? toModuleKeys(planVersion.module_keys)
      : toModuleKeys((plan?.plan_entitlements || []).map((pe: any) => pe.modules?.key));

    let activeModules: ModuleKey[] = accessLevel === 'full' || accessLevel === 'grace' ? [...baseModules] : ['core_saas'];

    if (accessLevel === 'full' || accessLevel === 'grace') {
      const { data: addons, error: addonsError } = await admin
        .from('subscription_addons')
        .select('module_key')
        .eq('subscription_id', row.id)
        .eq('status', 'active');

      if (addonsError) {
        throw new InternalServerErrorException('Não foi possível consultar os add-ons da assinatura.');
      }

      for (const addon of addons || []) {
        if (typeof addon.module_key === 'string' && MODULE_SET.has(addon.module_key)) {
          const key = addon.module_key as ModuleKey;
          if (!activeModules.includes(key)) {
            activeModules.push(key);
          }
        }
      }
    }

    const baseLimits =
      planVersion?.limits && typeof planVersion.limits === 'object' ? planVersion.limits : {};
    const customLimits =
      row.custom_limits && typeof row.custom_limits === 'object' ? row.custom_limits : {};
    const mergedLimits: Record<string, number | null> = { ...baseLimits, ...customLimits };

    const [{ count: storeCount }, { count: userCount }] = await Promise.all([
      admin
        .from('stores')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId)
        .eq('status', 'active'),
      admin
        .from('tenant_memberships')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId)
        .eq('status', 'active'),
    ]);

    return {
      tenantId,
      planCode: plan?.code || 'starter',
      planName: plan?.name || undefined,
      planVersionId: row.plan_version_id ?? null,
      planVersion: typeof planVersion?.version === 'number' ? planVersion.version : undefined,
      subscriptionStatus: status,
      accessLevel,
      activeModules,
      limits: mergedLimits,
      usage: {
        stores: storeCount ?? 0,
        users: userCount ?? 0,
      },
      trialEndsAt: row.trial_ends_at ?? null,
      graceEndsAt: row.grace_ends_at ?? null,
      currentPeriodEnd: row.current_period_end ?? null,
    };
  }

  async assertWithinLimit(
    tenantId: string,
    resource: 'stores' | 'users',
    projectedCount?: number,
  ): Promise<void> {
    const status = await this.getEntitlements(tenantId);
    if (status.accessLevel === 'restricted' || status.accessLevel === 'blocked') {
      throw new ForbiddenException(
        'Assinatura com acesso restrito ou bloqueado. Regularize o plano ou contate o suporte.',
      );
    }

    const limit = status.limits?.[resource];
    if (typeof limit !== 'number') {
      return;
    }

    const currentUsage = resource === 'stores' ? (status.usage?.stores ?? 0) : (status.usage?.users ?? 0);
    const nextUsage = projectedCount ?? currentUsage + 1;
    if (nextUsage > limit) {
      const label = resource === 'stores' ? 'lojas' : 'usuários';
      throw new ForbiddenException(
        `Limite do plano atingido: máximo de ${limit} ${label} para o plano atual (${status.planCode}).`,
      );
    }
  }
}

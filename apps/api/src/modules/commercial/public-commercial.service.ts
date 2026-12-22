import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { publicCommercialPlanSchema, type PublicCommercialCatalog } from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

/** A second visibility check and explicit output mapping protect against accidental disclosure. */
export function projectPublicPlans(rows: Record<string, any>[], now: number): PublicCommercialCatalog {
  const plans = [];
  for (const row of rows) {
    const parent = row.plans;
    if (!parent || parent.is_active !== true || row.is_public !== true || row.status !== 'active' ||
        row.billing_cycle !== 'monthly' || row.currency !== 'BRL' ||
        !Number.isFinite(Date.parse(row.effective_from)) || Date.parse(row.effective_from) > now ||
        (row.effective_until != null && !(Date.parse(row.effective_until) > now))) continue;
    const moduleKeys = Array.isArray(row.module_keys) && row.module_keys.length > 0
      ? row.module_keys : (parent.plan_entitlements ?? []).map((e: any) => e.modules?.key).filter(Boolean);
    const parsed = publicCommercialPlanSchema.safeParse({
      name: parent.name,
      description: parent.description ?? null,
      terms: {
        planCode: row.plan_code, version: row.version, model: row.model, currency: row.currency,
        billingCycle: row.billing_cycle, effectiveFrom: new Date(row.effective_from).toISOString(),
        baseFeeCents: Number(row.base_fee_cents), tiers: row.tiers, addOns: row.addons,
        usageRules: row.usage_rules, moduleKeys: moduleKeys.length ? moduleKeys : ['core_saas'],
        limits: row.limits, eligibleRevenueRule: row.eligible_revenue_rule,
        trialDays: row.trial_days, graceDays: row.grace_days, isPublic: true,
      },
    });
    // Do not publish incomplete or malformed pricing terms.
    if (!parsed.success) throw new ServiceUnavailableException('Planos temporariamente indisponíveis.');
    plans.push(parsed.data);
  }
  return { plans: plans.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')) };
}

@Injectable()
export class PublicCommercialService {
  constructor(private readonly supabase: SupabaseService) {}

  async list(): Promise<PublicCommercialCatalog> {
    const now = new Date();
    const { data, error } = await this.supabase.getAdminClient().from('plan_versions')
      .select('plan_code,version,model,currency,billing_cycle,base_fee_cents,tiers,addons,usage_rules,module_keys,limits,eligible_revenue_rule,trial_days,grace_days,is_public,status,effective_from,effective_until,plans!inner(name,description,is_active,plan_entitlements(modules(key)))')
      .eq('is_public', true).eq('status', 'active').eq('billing_cycle', 'monthly')
      .eq('plans.is_active', true).lte('effective_from', now.toISOString())
      .or(`effective_until.is.null,effective_until.gt.${now.toISOString()}`);
    if (error || !data) throw new ServiceUnavailableException('Planos temporariamente indisponíveis.');
    return projectPublicPlans(data, now.getTime());
  }
}

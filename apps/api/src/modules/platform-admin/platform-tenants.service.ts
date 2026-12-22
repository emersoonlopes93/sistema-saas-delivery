import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import {
  hasPlatformPermission,
  PlatformPermissions,
  resolveSubscriptionAccess,
  type SubscriptionLifecycleStatus,
} from '@saas/contracts';
import type { PlatformAuthenticatedUser } from '../../core/guards/platform-auth.guard.js';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

@Injectable()
export class PlatformTenantsService {
  constructor(private readonly supabaseService: SupabaseService) {}

  private get db() {
    return this.supabaseService.getAdminClient();
  }

  async listSignupLeads(rawOffset?: string) {
    const offset = Number(rawOffset ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000) throw new BadRequestException('Página inválida.');
    const { data, error } = await this.db.rpc('list_merchant_signup_leads', { p_offset: offset });
    if (error) throw new InternalServerErrorException('Não foi possível consultar os cadastros.');
    const rows = data ?? [];
    return { items: rows.slice(0, 20), hasMore: rows.length > 20 };
  }

  async listTenants(
    actor: PlatformAuthenticatedUser,
    query: {
      search?: string;
      status?: string;
      subscriptionStatus?: string;
      planCode?: string;
      limit?: number;
      offset?: number;
    },
  ) {
    const limit = Math.min(Math.max(Number(query.limit) || 20, 1), 100);
    const offset = Math.max(Number(query.offset) || 0, 0);

    let req = this.db
      .from('tenants')
      .select(
        `
        id,
        name,
        slug,
        document,
        status,
        created_at,
        updated_at,
        stores(id, status),
        subscriptions(
          id,
          status,
          current_period_start,
          current_period_end,
          trial_ends_at,
          grace_ends_at,
          plans:plans!subscriptions_plan_id_fkey(id, code, name),
          plan_versions:plan_versions!subscriptions_plan_version_id_fkey(id, version, model)
        )
      `,
        { count: 'exact' },
      )
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (query.status && query.status !== 'all') {
      req = req.eq('status', query.status);
    }
    if (query.search && query.search.trim().length > 0) {
      const term = query.search.trim().replace(/[,%]/g, '');
      req = req.or(`name.ilike.%${term}%,slug.ilike.%${term}%,document.ilike.%${term}%`);
    }

    const { data, error, count } = await req;
    if (error) {
      throw new InternalServerErrorException('Não foi possível listar tenants da plataforma.');
    }

    const canViewBilling = hasPlatformPermission(actor.role, PlatformPermissions.BILLING_VIEW);

    const items = (data ?? [])
      .map((tenant: any) => {
        const subs = Array.isArray(tenant.subscriptions) ? tenant.subscriptions : [];
        const currentSub =
          subs.find((s: any) => s.status !== 'canceled') ?? subs[0] ?? null;
        const stores = Array.isArray(tenant.stores) ? tenant.stores : [];
        const activeStoresCount = stores.filter((s: any) => s.status === 'active').length;

        return {
          id: tenant.id,
          name: tenant.name,
          slug: tenant.slug,
          document: tenant.document,
          status: tenant.status,
          createdAt: tenant.created_at,
          storesCount: stores.length,
          activeStoresCount,
          subscription: currentSub
            ? {
                id: currentSub.id,
                status: currentSub.status,
                accessLevel: resolveSubscriptionAccess({
                  status: currentSub.status as SubscriptionLifecycleStatus,
                  now: new Date(),
                  trialEndsAt: currentSub.trial_ends_at ? new Date(currentSub.trial_ends_at) : null,
                  graceEndsAt: currentSub.grace_ends_at ? new Date(currentSub.grace_ends_at) : null,
                }),
                planCode: currentSub.plans?.code ?? null,
                planName: currentSub.plans?.name ?? null,
                planVersion: currentSub.plan_versions?.version ?? null,
                model: currentSub.plan_versions?.model ?? null,
                currentPeriodEnd: canViewBilling ? currentSub.current_period_end : null,
              }
            : null,
        };
      })
      .filter((item) => {
        if (query.subscriptionStatus && query.subscriptionStatus !== 'all') {
          if (item.subscription?.status !== query.subscriptionStatus) return false;
        }
        if (query.planCode && query.planCode !== 'all') {
          if (item.subscription?.planCode !== query.planCode) return false;
        }
        return true;
      });

    return {
      items,
      total: count ?? items.length,
      limit,
      offset,
    };
  }

  /**
   * Paginated-by-query tenant autocomplete for high-volume billing.
   * No embedded subscriptions/stores, exact counts or unbounded fetches.
   */
  async findBillingTenantOptions(search?: string, requestedLimit?: number) {
    const raw = typeof search === 'string' ? search.trim() : '';
    if (raw.length < 2) return { items: [] };
    if (raw.length > 100) {
      throw new BadRequestException('Busca de tenants deve ter no máximo 100 caracteres.');
    }
    // Whitelist prevents injecting PostgREST .or() filter grammar.
    const term = raw.replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s+/g, ' ').trim();
    if (term.length < 2) return { items: [] };
    const limit = Math.min(Math.max(Number(requestedLimit) || 20, 1), 20);
    let req = this.db
      .from('tenants')
      .select('id, name, slug, document, status')
      .order('name', { ascending: true })
      .limit(limit);

    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) {
      req = req.eq('id', raw);
    } else {
      req = req.or('name.ilike.%' + term + '%,slug.ilike.%' + term + '%,document.ilike.%' + term + '%');
    }
    const { data, error } = await req;
    if (error) {
      throw new InternalServerErrorException('Não foi possível pesquisar tenants para faturamento.');
    }
    return { items: data ?? [] };
  }

  async getTenantDetail(actor: PlatformAuthenticatedUser, tenantId: string) {
    const { data: tenant, error } = await this.db
      .from('tenants')
      .select('id, name, slug, document, status, created_at, updated_at')
      .eq('id', tenantId)
      .maybeSingle();

    if (error || !tenant) {
      throw new NotFoundException('Tenant não encontrado.');
    }

    const canViewBilling = hasPlatformPermission(actor.role, PlatformPermissions.BILLING_VIEW);
    const canViewSubscriptions = hasPlatformPermission(
      actor.role,
      PlatformPermissions.SUBSCRIPTIONS_VIEW,
    );

    const [
      { data: stores },
      { data: sub },
      { count: activeMembersCount },
      { count: openTicketsCount },
      { data: invoices },
      { data: statements },
      { data: subEvents },
    ] = await Promise.all([
      this.db
        .from('stores')
        .select('id, name, slug, phone, status, created_at, updated_at')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: true }),
      this.db
        .from('subscriptions')
        .select(`
          id,
          status,
          current_period_start,
          current_period_end,
          trial_ends_at,
          grace_ends_at,
          suspended_at,
          canceled_at,
          cancel_reason,
          scheduled_change_effective_at,
          scheduled_addon_codes,
          scheduled_addons_effective_at,
          custom_limits,
          plans:plans!subscriptions_plan_id_fkey(id, code, name, billing_cycle),
          plan_versions:plan_versions!subscriptions_plan_version_id_fkey(id, plan_code, version, model, base_fee_cents, tiers, addons, usage_rules, module_keys, limits)
        `)
        .eq('tenant_id', tenantId)
        .neq('status', 'canceled')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      this.db
        .from('tenant_memberships')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId)
        .eq('status', 'active'),
      this.db
        .from('support_tickets')
        .select('id', { count: 'exact', head: true })
        .eq('tenant_id', tenantId)
        .in('status', ['open', 'in_progress', 'waiting_customer']),
      canViewBilling
        ? this.db
            .from('saas_invoices')
            .select(
              'id, invoice_number, competence, revision, total_cents, subtotal_cents, status, due_date, issued_at, paid_at',
            )
            .eq('tenant_id', tenantId)
            .order('competence', { ascending: false })
            .order('revision', { ascending: false })
            .limit(12)
        : Promise.resolve({ data: null }),
      canViewBilling
        ? this.db
            .from('saas_revenue_statements')
            .select(
              'id, competence, revision, is_current, eligible_revenue_cents, excluded_revenue_cents, included_order_count, created_at',
            )
            .eq('tenant_id', tenantId)
            .order('competence', { ascending: false })
            .order('revision', { ascending: false })
            .limit(12)
        : Promise.resolve({ data: null }),
      canViewSubscriptions
        ? this.db
            .from('subscription_events')
            .select('id, event_type, from_status, to_status, actor_type, reason, created_at')
            .eq('tenant_id', tenantId)
            .order('created_at', { ascending: false })
            .limit(20)
        : Promise.resolve({ data: null }),
    ]);

    const subRow = sub as Record<string, any> | null;
    let addons: any[] = [];
    if (subRow?.id) {
      const { data: addonRows } = await this.db
        .from('subscription_addons')
        .select('id, addon_code, addon_name, module_key, monthly_fee_cents, status, activated_at')
        .eq('subscription_id', subRow.id)
        .eq('status', 'active');
      addons = addonRows ?? [];
    }

    // Remove dados comerciais/financeiros se o papel (ex: support) não tiver permissão financeira
    const sanitizedPlanVersion = subRow?.plan_versions
      ? {
          id: subRow.plan_versions.id,
          planCode: subRow.plan_versions.plan_code,
          version: subRow.plan_versions.version,
          model: subRow.plan_versions.model,
          moduleKeys: subRow.plan_versions.module_keys,
          limits: subRow.plan_versions.limits,
          ...(canViewBilling
            ? {
                baseFeeCents: subRow.plan_versions.base_fee_cents,
                tiers: subRow.plan_versions.tiers,
                addons: subRow.plan_versions.addons,
                usageRules: subRow.plan_versions.usage_rules,
              }
            : {}),
        }
      : null;

    return {
      tenant,
      stores: stores ?? [],
      metrics: {
        storesCount: (stores ?? []).length,
        activeUsersCount: activeMembersCount ?? 0,
        openSupportTicketsCount: openTicketsCount ?? 0,
      },
      subscription: subRow
        ? {
            id: subRow.id,
            status: subRow.status,
            accessLevel: resolveSubscriptionAccess({
              status: subRow.status as SubscriptionLifecycleStatus,
              now: new Date(),
              trialEndsAt: subRow.trial_ends_at ? new Date(subRow.trial_ends_at) : null,
              graceEndsAt: subRow.grace_ends_at ? new Date(subRow.grace_ends_at) : null,
            }),
            currentPeriodStart: subRow.current_period_start,
            currentPeriodEnd: subRow.current_period_end,
            trialEndsAt: subRow.trial_ends_at,
            graceEndsAt: subRow.grace_ends_at,
            suspendedAt: subRow.suspended_at,
            canceledAt: subRow.canceled_at,
            scheduledChangeEffectiveAt: subRow.scheduled_change_effective_at,
            scheduledAddOnCodes: canViewSubscriptions ? subRow.scheduled_addon_codes : null,
            scheduledAddOnsEffectiveAt: subRow.scheduled_addons_effective_at,
            plan: subRow.plans,
            planVersion: sanitizedPlanVersion,
            activeAddOns: addons.map((a) => ({
              id: a.id,
              addonCode: a.addon_code,
              addonName: a.addon_name,
              moduleKey: a.module_key,
              status: a.status,
              ...(canViewBilling ? { monthlyFeeCents: a.monthly_fee_cents } : {}),
            })),
          }
        : null,
      ...(canViewBilling ? { invoices: invoices ?? [], revenueStatements: statements ?? [] } : {}),
      ...(canViewSubscriptions ? { subscriptionEvents: subEvents ?? [] } : {}),
    };
  }
}

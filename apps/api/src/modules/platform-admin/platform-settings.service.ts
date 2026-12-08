import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import {
  hasPlatformPermission,
  PlatformPermissions,
  updatePlatformSettingsSchema,
} from '@saas/contracts';
import type { PlatformAuthenticatedUser } from '../../core/guards/platform-auth.guard.js';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { PlatformAuditService } from './platform-audit.service.js';

@Injectable()
export class PlatformSettingsService {
  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly audit: PlatformAuditService,
  ) {}

  private get db() {
    return this.supabaseService.getAdminClient();
  }

  async getSettings() {
    const { data, error } = await this.db
      .from('platform_settings')
      .select('*')
      .eq('id', 'default')
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar configurações da plataforma.');
    }
    return data;
  }

  async updateSettings(actor: PlatformAuthenticatedUser, rawBody: unknown, correlationId?: string) {
    const parsed = updatePlatformSettingsSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Configurações inválidas',
        errors: parsed.error.flatten().fieldErrors,
      });
    }

    const current = await this.getSettings();
    const patch: Record<string, unknown> = {
      updated_by_platform_user_id: actor.platformUserId,
    };
    if (parsed.data.platformName !== undefined) patch.platform_name = parsed.data.platformName;
    if (parsed.data.defaultTimezone !== undefined) patch.default_timezone = parsed.data.defaultTimezone;
    if (parsed.data.supportSlaHoursUrgent !== undefined) patch.support_sla_hours_urgent = parsed.data.supportSlaHoursUrgent;
    if (parsed.data.supportSlaHoursHigh !== undefined) patch.support_sla_hours_high = parsed.data.supportSlaHoursHigh;
    if (parsed.data.supportSlaHoursNormal !== undefined) patch.support_sla_hours_normal = parsed.data.supportSlaHoursNormal;
    if (parsed.data.supportSlaHoursLow !== undefined) patch.support_sla_hours_low = parsed.data.supportSlaHoursLow;
    if (parsed.data.printAgentApiBaseUrl !== undefined) {
      patch.print_agent_api_base_url = new URL(parsed.data.printAgentApiBaseUrl).toString().replace(/\/+$/, '');
    }
    if (parsed.data.defaultEligibleRevenueRule !== undefined) {
      patch.default_eligible_revenue_rule = parsed.data.defaultEligibleRevenueRule;
    }

    const { data: updated, error } = await this.db
      .from('platform_settings')
      .update(patch)
      .eq('id', 'default')
      .select('*')
      .single();

    if (error || !updated) {
      throw new InternalServerErrorException('Não foi possível atualizar configurações da plataforma.');
    }

    await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'PLATFORM_SETTINGS_UPDATED',
      entityType: 'platform_settings',
      entityId: 'default',
      correlationId,
      reason: parsed.data.reason,
      beforeState: current,
      afterState: updated,
    });

    return updated;
  }

  async getDashboardSummary(actor: PlatformAuthenticatedUser) {
    const canViewRevenue = hasPlatformPermission(actor.role, PlatformPermissions.REVENUE_VIEW);
    const canViewAudit = hasPlatformPermission(actor.role, PlatformPermissions.AUDIT_VIEW);

    const [
      { count: tenantsCount },
      { count: activeTenantsCount },
      { count: storesCount },
      { data: subscriptions },
      { count: openTicketsCount },
      { count: urgentTicketsCount },
      { count: pendingGrantsCount },
      { data: invoices },
      { data: recentAudit },
    ] = await Promise.all([
      this.db.from('tenants').select('id', { count: 'exact', head: true }),
      this.db.from('tenants').select('id', { count: 'exact', head: true }).eq('status', 'active'),
      this.db.from('stores').select('id', { count: 'exact', head: true }).eq('status', 'active'),
      this.db.from('subscriptions').select('status'),
      this.db
        .from('support_tickets')
        .select('id', { count: 'exact', head: true })
        .in('status', ['open', 'in_progress', 'waiting_customer']),
      this.db
        .from('support_tickets')
        .select('id', { count: 'exact', head: true })
        .in('status', ['open', 'in_progress'])
        .eq('priority', 'urgent'),
      this.db
        .from('support_access_grants')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'pending'),
      canViewRevenue
        ? this.db
            .from('saas_invoices')
            .select('status, total_cents')
            .eq('is_current', true)
            .neq('status', 'voided')
        : Promise.resolve({ data: null }),
      canViewAudit
        ? this.db
            .from('platform_audit_logs')
            .select('id, action, entity_type, actor_role, tenant_id, correlation_id, created_at')
            .order('created_at', { ascending: false })
            .limit(8)
        : Promise.resolve({ data: null }),
    ]);

    const subBreakdown: Record<string, number> = {
      active: 0,
      trialing: 0,
      grace: 0,
      past_due: 0,
      suspended: 0,
      canceled: 0,
    };
    for (const s of subscriptions ?? []) {
      const k = String(s.status);
      subBreakdown[k] = (subBreakdown[k] ?? 0) + 1;
    }

    let invoicedTotalCents = 0;
    let paidTotalCents = 0;
    if (canViewRevenue && Array.isArray(invoices)) {
      for (const inv of invoices) {
        invoicedTotalCents += Number(inv.total_cents ?? 0);
        if (inv.status === 'paid') paidTotalCents += Number(inv.total_cents ?? 0);
      }
    }

    return {
      tenants: { total: tenantsCount ?? 0, active: activeTenantsCount ?? 0 },
      stores: { active: storesCount ?? 0 },
      subscriptions: subBreakdown,
      support: {
        openTickets: openTicketsCount ?? 0,
        urgentTickets: urgentTicketsCount ?? 0,
        pendingAccessGrants: pendingGrantsCount ?? 0,
      },
      ...(canViewRevenue
        ? {
            platformFinance: {
              invoicedTotalCents,
              paidTotalCents,
              externalBillingEnabled: false,
            },
          }
        : {}),
      ...(canViewAudit ? { recentAudit: recentAudit ?? [] } : {}),
    };
  }

  async listAuditLogs(query: {
    action?: string;
    entityType?: string;
    tenantId?: string;
    correlationId?: string;
    limit?: number;
    offset?: number;
  }) {
    const limit = Math.min(Math.max(Number(query.limit) || 40, 1), 100);
    const offset = Math.max(Number(query.offset) || 0, 0);

    let req = this.db
      .from('platform_audit_logs')
      .select(
        `
        *,
        platform_users(id, full_name, email, role)
      `,
        { count: 'exact' },
      )
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (query.action) req = req.ilike('action', `%${query.action.trim()}%`);
    if (query.entityType) req = req.eq('entity_type', query.entityType);
    if (query.tenantId) req = req.eq('tenant_id', query.tenantId);
    if (query.correlationId) req = req.eq('correlation_id', query.correlationId);

    const { data, error, count } = await req;
    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar trilha de auditoria.');
    }

    return {
      items: data ?? [],
      total: count ?? 0,
      limit,
      offset,
    };
  }
}

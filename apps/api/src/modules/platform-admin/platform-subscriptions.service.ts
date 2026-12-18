import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import {
  getCompetenceBoundsUtc,
  manageTenantSubscriptionSchema,
  toCompetence,
} from '@saas/contracts';
import type { PlatformAuthenticatedUser } from '../../core/guards/platform-auth.guard.js';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { PlatformAuditService } from './platform-audit.service.js';

@Injectable()
export class PlatformSubscriptionsService {
  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly audit: PlatformAuditService,
  ) {}

  private get db() {
    return this.supabaseService.getAdminClient();
  }

  async manageSubscription(
    actor: PlatformAuthenticatedUser,
    tenantId: string,
    rawBody: unknown,
    correlationId?: string,
  ) {
    const parsed = manageTenantSubscriptionSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Ação de assinatura inválida',
        errors: parsed.error.flatten().fieldErrors,
      });
    }

    const { data: sub, error } = await this.db
      .from('subscriptions')
      .select('*, plan_versions:plan_versions!subscriptions_plan_version_id_fkey(*)')
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error || !sub) {
      throw new NotFoundException('Assinatura do tenant não encontrada.');
    }

    const now = new Date();
    const input = parsed.data;
    const beforeState = {
      status: sub.status,
      planId: sub.plan_id,
      planVersionId: sub.plan_version_id,
      trialEndsAt: sub.trial_ends_at,
      graceEndsAt: sub.grace_ends_at,
    };

    if (input.action === 'change_plan' || input.action === 'set_addons' || input.action === 'apply_scheduled_change') {
      const timezone = sub.plan_versions?.eligible_revenue_rule?.timezone ?? 'America/Sao_Paulo';
      const cycle = getCompetenceBoundsUtc(toCompetence(now, timezone), timezone);
      let versionId = input.planVersionId ?? null;
      if (input.action === 'change_plan' && !versionId) {
        if (!input.planId) throw new BadRequestException('Selecione o plano e a versão de destino.');
        const { data: version, error: versionError } = await this.db.from('plan_versions').select('id')
          .eq('plan_id', input.planId).eq('status', 'active').lte('effective_from', now.toISOString()).maybeSingle();
        if (versionError || !version) throw new NotFoundException('O plano precisa de uma versão mensal publicada e vigente.');
        versionId = version.id;
      }
      const action = input.action === 'set_addons' ? 'schedule_addons'
        : input.action === 'apply_scheduled_change' ? 'apply_scheduled'
        : input.effectiveMode === 'immediate' ? 'change_plan_now' : 'schedule_plan';
      const { data, error: operationError } = await this.db.rpc('manage_saas_subscription_commercial', {
        p_subscription_id: sub.id, p_tenant_id: tenantId, p_action: action, p_version_id: versionId,
        p_addon_codes: input.activeAddOnCodes ?? null, p_effective_at: cycle.endExclusiveUtc.toISOString(),
        p_actor_platform_user_id: actor.platformUserId, p_actor_user_id: actor.userId,
        p_actor_role: actor.role, p_reason: input.reason, p_correlation_id: correlationId ?? null,
      });
      if (operationError?.code === 'PT409') throw new ConflictException(
        operationError.message === 'subscription_incompatible_addons'
          ? 'Confira a compatibilidade dos adicionais com a versão de destino.'
          : 'A vigência, a publicação da versão ou a situação da assinatura impede a operação.',
      );
      if (operationError || !data) throw new InternalServerErrorException('Falha ao atualizar e auditar a assinatura.');
      return data;
    }

    // Transições de ciclo de vida
    const patch: Record<string, unknown> = {};
    let eventType: string = 'activated';
    switch (input.action) {
      case 'start_trial': {
        const days = input.trialDays ?? sub.plan_versions?.trial_days;
        if (!days) throw new BadRequestException('Informe o período de teste aprovado para a assinatura.');
        patch.status = 'trialing';
        patch.trial_ends_at = new Date(now.getTime() + days * 86_400_000).toISOString();
        patch.suspended_at = null;
        eventType = 'trial_started';
        break;
      }
      case 'enter_grace': {
        const days = input.graceDays ?? sub.plan_versions?.grace_days ?? 7;
        patch.status = 'grace';
        patch.grace_ends_at = new Date(now.getTime() + days * 86_400_000).toISOString();
        eventType = 'grace_entered';
        break;
      }
      case 'mark_past_due': {
        const days = input.graceDays ?? sub.plan_versions?.grace_days ?? 7;
        patch.status = 'past_due';
        patch.grace_ends_at = new Date(now.getTime() + days * 86_400_000).toISOString();
        eventType = 'past_due';
        break;
      }
      case 'suspend': {
        patch.status = 'suspended';
        patch.suspended_at = now.toISOString();
        eventType = 'suspended';
        break;
      }
      case 'reactivate': {
        patch.status = 'active';
        patch.suspended_at = null;
        patch.canceled_at = null;
        patch.grace_ends_at = null;
        patch.current_period_start = now.toISOString();
        const timezone = sub.plan_versions?.eligible_revenue_rule?.timezone ?? 'America/Sao_Paulo';
        patch.current_period_end = getCompetenceBoundsUtc(toCompetence(now, timezone), timezone).endExclusiveUtc.toISOString();
        eventType = 'reactivated';
        break;
      }
      case 'cancel': {
        patch.status = 'canceled';
        patch.canceled_at = now.toISOString();
        patch.cancel_reason = input.reason;
        eventType = 'canceled';
        break;
      }
    }

    const { data: updated, error: updErr } = await this.db
      .from('subscriptions')
      .update(patch)
      .eq('id', sub.id)
      .select('*')
      .single();

    if (updErr || !updated) {
      throw new InternalServerErrorException('Não foi possível atualizar o ciclo da assinatura.');
    }

    await this.recordSubEvent(sub.id, tenantId, {
      eventType,
      fromStatus: sub.status,
      toStatus: updated.status,
      actorId: actor.platformUserId,
      reason: input.reason,
    });

    await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: `SUBSCRIPTION_${input.action.toUpperCase()}`,
      entityType: 'subscriptions',
      entityId: sub.id,
      tenantId,
      correlationId,
      reason: input.reason,
      beforeState,
      afterState: {
        status: updated.status,
        trialEndsAt: updated.trial_ends_at,
        graceEndsAt: updated.grace_ends_at,
        suspendedAt: updated.suspended_at,
        canceledAt: updated.canceled_at,
      },
    });

    return updated;
  }

  private async recordSubEvent(
    subscriptionId: string,
    tenantId: string,
    params: {
      eventType: string;
      fromStatus: string | null;
      toStatus: string | null;
      fromPlanVersionId?: string | null;
      toPlanVersionId?: string | null;
      actorId: string;
      reason: string;
      metadata?: Record<string, unknown>;
    },
  ) {
    await this.db.from('subscription_events').insert({
      subscription_id: subscriptionId,
      tenant_id: tenantId,
      event_type: params.eventType,
      from_status: params.fromStatus,
      to_status: params.toStatus,
      from_plan_version_id: params.fromPlanVersionId ?? null,
      to_plan_version_id: params.toPlanVersionId ?? null,
      actor_type: 'platform_user',
      actor_id: params.actorId,
      reason: params.reason,
      metadata: params.metadata ?? {},
    });
  }
}

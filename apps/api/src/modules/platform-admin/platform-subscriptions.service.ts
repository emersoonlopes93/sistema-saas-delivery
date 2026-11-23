import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import {
  manageTenantSubscriptionSchema,
  resolvePlanChange,
} from '@saas/contracts';
import type { PlatformAuthenticatedUser } from '../../core/guards/platform-auth.guard.js';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { PlatformAuditService } from './platform-audit.service.js';

function estimateVersionMonthlyFeeCents(pv: Record<string, any> | null | undefined): number {
  if (!pv || pv.model === 'free') return 0;
  const base = Number(pv.base_fee_cents ?? 0);
  const firstTier = Array.isArray(pv.tiers) && pv.tiers[0] ? Number(pv.tiers[0].monthlyFeeCents ?? 0) : 0;
  return base + firstTier;
}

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

    if (input.action === 'change_plan') {
      if (!input.planId && !input.planVersionId) {
        throw new BadRequestException('Informe planId ou planVersionId para alterar o plano.');
      }

      let targetVersion: any = null;
      if (input.planVersionId) {
        const { data: pv } = await this.db
          .from('plan_versions')
          .select('*')
          .eq('id', input.planVersionId)
          .maybeSingle();
        targetVersion = pv;
      } else if (input.planId) {
        const { data: pv } = await this.db
          .from('plan_versions')
          .select('*')
          .eq('plan_id', input.planId)
          .eq('status', 'active')
          .order('version', { ascending: false })
          .limit(1)
          .maybeSingle();
        targetVersion = pv;
      }

      if (!targetVersion) {
        throw new NotFoundException('Versão de plano de destino não encontrada ou sem versão ativa.');
      }

      const currentFee = estimateVersionMonthlyFeeCents(sub.plan_versions);
      const nextFee = estimateVersionMonthlyFeeCents(targetVersion);
      const periodEnd = new Date(sub.current_period_end || now.toISOString());
      const decision = resolvePlanChange({
        currentMonthlyFeeCents: currentFee,
        nextMonthlyFeeCents: nextFee,
        periodEnd,
        now,
      });

      const applyImmediate =
        input.effectiveMode === 'immediate'
        || (input.effectiveMode === 'auto' && decision.direction !== 'downgrade');

      if (applyImmediate) {
        const { data: updated, error: updErr } = await this.db
          .from('subscriptions')
          .update({
            plan_id: targetVersion.plan_id,
            plan_version_id: targetVersion.id,
            scheduled_plan_id: null,
            scheduled_plan_version_id: null,
            scheduled_change_effective_at: null,
          })
          .eq('id', sub.id)
          .select('*')
          .single();

        if (updErr || !updated) {
          throw new InternalServerErrorException('Erro ao aplicar mudança de plano.');
        }

        await this.recordSubEvent(sub.id, tenantId, {
          eventType: decision.direction === 'upgrade' ? 'upgraded' : 'plan_version_migrated',
          fromStatus: sub.status,
          toStatus: updated.status,
          fromPlanVersionId: sub.plan_version_id,
          toPlanVersionId: targetVersion.id,
          actorId: actor.platformUserId,
          reason: input.reason,
        });

        await this.audit.record({
          actorPlatformUserId: actor.platformUserId,
          actorUserId: actor.userId,
          actorRole: actor.role,
          action: 'SUBSCRIPTION_PLAN_CHANGED',
          entityType: 'subscriptions',
          entityId: sub.id,
          tenantId,
          correlationId,
          reason: input.reason,
          beforeState,
          afterState: { planId: updated.plan_id, planVersionId: updated.plan_version_id, mode: 'immediate' },
        });

        return updated;
      }

      const effectiveAt = decision.effectiveAt.toISOString();
      const { data: scheduled, error: schErr } = await this.db
        .from('subscriptions')
        .update({
          scheduled_plan_id: targetVersion.plan_id,
          scheduled_plan_version_id: targetVersion.id,
          scheduled_change_effective_at: effectiveAt,
        })
        .eq('id', sub.id)
        .select('*')
        .single();

      if (schErr || !scheduled) {
        throw new InternalServerErrorException('Erro ao agendar mudança de plano.');
      }

      await this.recordSubEvent(sub.id, tenantId, {
        eventType: 'downgrade_scheduled',
        fromStatus: sub.status,
        toStatus: sub.status,
        fromPlanVersionId: sub.plan_version_id,
        toPlanVersionId: targetVersion.id,
        actorId: actor.platformUserId,
        reason: input.reason,
        metadata: { effectiveAt },
      });

      await this.audit.record({
        actorPlatformUserId: actor.platformUserId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action: 'SUBSCRIPTION_PLAN_CHANGE_SCHEDULED',
        entityType: 'subscriptions',
        entityId: sub.id,
        tenantId,
        correlationId,
        reason: input.reason,
        beforeState,
        afterState: { scheduledPlanVersionId: targetVersion.id, effectiveAt },
      });

      return scheduled;
    }

    if (input.action === 'apply_scheduled_change') {
      if (!sub.scheduled_plan_id || !sub.scheduled_plan_version_id) {
        throw new ConflictException('Não há mudança de plano agendada nesta assinatura.');
      }
      const { data: updated, error: updErr } = await this.db
        .from('subscriptions')
        .update({
          plan_id: sub.scheduled_plan_id,
          plan_version_id: sub.scheduled_plan_version_id,
          scheduled_plan_id: null,
          scheduled_plan_version_id: null,
          scheduled_change_effective_at: null,
        })
        .eq('id', sub.id)
        .select('*')
        .single();
      if (updErr || !updated) throw new InternalServerErrorException('Erro ao efetivar mudança agendada.');

      await this.recordSubEvent(sub.id, tenantId, {
        eventType: 'downgrade_applied',
        fromStatus: sub.status,
        toStatus: updated.status,
        fromPlanVersionId: sub.plan_version_id,
        toPlanVersionId: updated.plan_version_id,
        actorId: actor.platformUserId,
        reason: input.reason,
      });

      await this.audit.record({
        actorPlatformUserId: actor.platformUserId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action: 'SUBSCRIPTION_SCHEDULED_CHANGE_APPLIED',
        entityType: 'subscriptions',
        entityId: sub.id,
        tenantId,
        correlationId,
        reason: input.reason,
        beforeState,
        afterState: { planId: updated.plan_id, planVersionId: updated.plan_version_id },
      });
      return updated;
    }

    if (input.action === 'set_addons') {
      const codes = [...new Set(input.activeAddOnCodes ?? [])];
      const availableAddons: any[] = Array.isArray(sub.plan_versions?.addons)
        ? sub.plan_versions.addons
        : [];

      for (const code of codes) {
        if (!availableAddons.some((a) => a.code === code)) {
          throw new BadRequestException(`Add-on '${code}' não está configurado na versão do plano atual.`);
        }
      }

      await this.db
        .from('subscription_addons')
        .update({ status: 'canceled', canceled_at: now.toISOString() })
        .eq('subscription_id', sub.id)
        .eq('status', 'active');

      for (const code of codes) {
        const def = availableAddons.find((a) => a.code === code);
        await this.db.from('subscription_addons').upsert(
          {
            subscription_id: sub.id,
            tenant_id: tenantId,
            addon_code: def.code,
            addon_name: def.name,
            module_key: def.moduleKey ?? null,
            monthly_fee_cents: Number(def.monthlyFeeCents ?? 0),
            status: 'active',
            activated_at: now.toISOString(),
            canceled_at: null,
          },
          { onConflict: 'subscription_id,addon_code' },
        );
      }

      await this.recordSubEvent(sub.id, tenantId, {
        eventType: 'addon_added',
        fromStatus: sub.status,
        toStatus: sub.status,
        actorId: actor.platformUserId,
        reason: input.reason,
        metadata: { activeAddOnCodes: codes },
      });

      await this.audit.record({
        actorPlatformUserId: actor.platformUserId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action: 'SUBSCRIPTION_ADDONS_UPDATED',
        entityType: 'subscriptions',
        entityId: sub.id,
        tenantId,
        correlationId,
        reason: input.reason,
        afterState: { activeAddOnCodes: codes },
      });

      return { ok: true, activeAddOnCodes: codes };
    }

    // Transições de ciclo de vida
    const patch: Record<string, unknown> = {};
    let eventType: string = 'activated';
    switch (input.action) {
      case 'start_trial': {
        const days = input.trialDays ?? sub.plan_versions?.trial_days ?? 14;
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
        patch.current_period_end = new Date(now.getTime() + 30 * 86_400_000).toISOString();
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

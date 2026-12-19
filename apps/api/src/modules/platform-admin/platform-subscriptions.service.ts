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

@Injectable()
export class PlatformSubscriptionsService {
  constructor(
    private readonly supabaseService: SupabaseService,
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

    const { data, error: operationError } = await this.db.rpc('change_saas_subscription_lifecycle', {
      p_subscription: sub.id, p_tenant: tenantId, p_action: input.action,
      p_trial_days: input.trialDays ?? null, p_grace_days: input.graceDays ?? null,
      p_actor: actor.platformUserId, p_user: actor.userId, p_role: actor.role,
      p_reason: input.reason, p_correlation: correlationId ?? null,
    });
    if (operationError?.code === 'PT409') throw new ConflictException('A situação da assinatura impede a operação.');
    if (operationError || !data) throw new InternalServerErrorException('Falha ao atualizar e auditar o ciclo da assinatura.');
    return data;
  }
}

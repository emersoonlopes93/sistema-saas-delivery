import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import {
  createPlatformPlanSchema,
  createPlatformPlanVersionSchema,
  DEFAULT_ELIGIBLE_REVENUE_RULE,
  planVersionSchema,
} from '@saas/contracts';
import type { PlatformAuthenticatedUser } from '../../core/guards/platform-auth.guard.js';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { PlatformAuditService } from './platform-audit.service.js';

@Injectable()
export class PlatformPlansService {
  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly audit: PlatformAuditService,
  ) {}

  private get db() {
    return this.supabaseService.getAdminClient();
  }

  async listPlans() {
    const [{ data: plans, error: plansErr }, { data: versions, error: verErr }, { data: modules }] =
      await Promise.all([
        this.db.from('plans').select('*').order('code', { ascending: true }),
        this.db
          .from('plan_versions')
          .select('*')
          .order('plan_code', { ascending: true })
          .order('version', { ascending: false }),
        this.db.from('modules').select('id, key, name, description, is_active').order('key'),
      ]);

    if (plansErr || verErr) {
      throw new InternalServerErrorException('Não foi possível carregar planos e versões.');
    }

    const versionsByPlan = new Map<string, any[]>();
    for (const v of versions ?? []) {
      const list = versionsByPlan.get(v.plan_id) ?? [];
      list.push(v);
      versionsByPlan.set(v.plan_id, list);
    }

    return {
      plans: (plans ?? []).map((p: any) => ({
        ...p,
        versions: versionsByPlan.get(p.id) ?? [],
      })),
      modules: modules ?? [],
    };
  }

  private async syncLegacyPlanEntitlements(planId: string, moduleKeys: readonly string[], priceCents: number) {
    const { data: modules } = await this.db
      .from('modules')
      .select('id, key')
      .in('key', [...moduleKeys]);

    await this.db.from('plan_entitlements').delete().eq('plan_id', planId);
    if (modules && modules.length > 0) {
      await this.db.from('plan_entitlements').insert(
        modules.map((m: any) => ({
          plan_id: planId,
          module_id: m.id,
        })),
      );
    }

    await this.db
      .from('plans')
      .update({ price: Number((priceCents / 100).toFixed(2)) })
      .eq('id', planId);
  }

  async createPlan(actor: PlatformAuthenticatedUser, rawBody: unknown, correlationId?: string) {
    const parsed = createPlatformPlanSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Dados do plano inválidos',
        errors: parsed.error.flatten().fieldErrors,
        formErrors: parsed.error.flatten().formErrors,
      });
    }

    const effectiveFrom = parsed.data.effectiveFrom ?? new Date().toISOString();
    const versionCheck = planVersionSchema.safeParse({
      planCode: parsed.data.code,
      version: 1,
      model: parsed.data.model,
      currency: 'BRL',
      billingCycle: parsed.data.billingCycle,
      baseFeeCents: parsed.data.baseFeeCents,
      tiers: parsed.data.tiers,
      addOns: parsed.data.addOns,
      usageRules: parsed.data.usageRules,
      moduleKeys: parsed.data.moduleKeys,
      limits: parsed.data.limits,
      eligibleRevenueRule: parsed.data.eligibleRevenueRule,
      trialDays: parsed.data.trialDays,
      graceDays: parsed.data.graceDays,
      isPublic: parsed.data.isPublic,
      effectiveFrom,
    });

    if (!versionCheck.success) {
      throw new BadRequestException({
        message: versionCheck.error.issues[0]?.message || 'Configuração comercial do plano inválida',
        errors: versionCheck.error.flatten().fieldErrors,
        formErrors: versionCheck.error.flatten().formErrors,
      });
    }

    const referencePriceCents =
      parsed.data.model === 'free'
        ? 0
        : parsed.data.tiers[0]?.monthlyFeeCents ?? parsed.data.baseFeeCents;

    const { data: plan, error: planErr } = await this.db
      .from('plans')
      .insert({
        code: parsed.data.code,
        name: parsed.data.name,
        description: parsed.data.description ?? null,
        price: Number((referencePriceCents / 100).toFixed(2)),
        billing_cycle: parsed.data.billingCycle,
        is_active: parsed.data.activateImmediately,
      })
      .select('*')
      .single();

    if (planErr || !plan) {
      if (planErr?.code === '23505') {
        throw new ConflictException(`Já existe um plano com código '${parsed.data.code}'.`);
      }
      throw new InternalServerErrorException('Falha ao criar plano.');
    }

    const { data: version, error: verErr } = await this.db
      .from('plan_versions')
      .insert({
        plan_id: plan.id,
        plan_code: plan.code,
        version: 1,
        model: parsed.data.model,
        currency: 'BRL',
        billing_cycle: parsed.data.billingCycle,
        base_fee_cents: parsed.data.baseFeeCents,
        tiers: parsed.data.tiers,
        addons: parsed.data.addOns,
        usage_rules: parsed.data.usageRules,
        limits: parsed.data.limits,
        module_keys: parsed.data.moduleKeys,
        eligible_revenue_rule: parsed.data.eligibleRevenueRule ?? DEFAULT_ELIGIBLE_REVENUE_RULE,
        trial_days: parsed.data.trialDays,
        grace_days: parsed.data.graceDays,
        status: parsed.data.activateImmediately ? 'active' : 'draft',
        effective_from: effectiveFrom,
        is_public: parsed.data.isPublic,
        created_by_platform_user_id: actor.platformUserId,
        change_reason: parsed.data.changeReason,
      })
      .select('*')
      .single();

    if (verErr || !version) {
      await this.db.from('plans').delete().eq('id', plan.id);
      throw new InternalServerErrorException('Falha ao criar versão inicial do plano.');
    }

    await this.syncLegacyPlanEntitlements(plan.id, parsed.data.moduleKeys, referencePriceCents);

    await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'PLATFORM_PLAN_CREATED',
      entityType: 'plan_versions',
      entityId: version.id,
      correlationId,
      reason: parsed.data.changeReason,
      afterState: { planCode: plan.code, version: 1, model: version.model, status: version.status },
    });

    return { plan, version };
  }

  async createPlanVersion(
    actor: PlatformAuthenticatedUser,
    planId: string,
    rawBody: unknown,
    correlationId?: string,
  ) {
    const parsed = createPlatformPlanVersionSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Dados da nova versão inválidos',
        errors: parsed.error.flatten().fieldErrors,
        formErrors: parsed.error.flatten().formErrors,
      });
    }

    const { data: plan, error: planErr } = await this.db
      .from('plans')
      .select('*')
      .eq('id', planId)
      .maybeSingle();

    if (planErr || !plan) {
      throw new NotFoundException('Plano não encontrado.');
    }

    const { data: existingVersions } = await this.db
      .from('plan_versions')
      .select('id, version, status')
      .eq('plan_id', planId)
      .order('version', { ascending: false });

    const nextVersion = ((existingVersions ?? [])[0]?.version ?? 0) + 1;

    const validated = planVersionSchema.safeParse({
      planCode: plan.code,
      version: nextVersion,
      model: parsed.data.model,
      currency: 'BRL',
      billingCycle: parsed.data.billingCycle,
      baseFeeCents: parsed.data.baseFeeCents,
      tiers: parsed.data.tiers,
      addOns: parsed.data.addOns,
      usageRules: parsed.data.usageRules,
      moduleKeys: parsed.data.moduleKeys,
      limits: parsed.data.limits,
      eligibleRevenueRule: parsed.data.eligibleRevenueRule,
      trialDays: parsed.data.trialDays,
      graceDays: parsed.data.graceDays,
      isPublic: parsed.data.isPublic,
      effectiveFrom: parsed.data.effectiveFrom,
    });

    if (!validated.success) {
      throw new BadRequestException({
        message: validated.error.issues[0]?.message || 'Configuração da versão inválida',
        errors: validated.error.flatten().fieldErrors,
        formErrors: validated.error.flatten().formErrors,
      });
    }

    if (parsed.data.activationMode === 'active') {
      await this.db
        .from('plan_versions')
        .update({ status: 'retired', effective_until: new Date().toISOString() })
        .eq('plan_id', planId)
        .eq('status', 'active');
    }

    const { data: version, error: insErr } = await this.db
      .from('plan_versions')
      .insert({
        plan_id: plan.id,
        plan_code: plan.code,
        version: nextVersion,
        model: parsed.data.model,
        currency: 'BRL',
        billing_cycle: parsed.data.billingCycle,
        base_fee_cents: parsed.data.baseFeeCents,
        tiers: parsed.data.tiers,
        addons: parsed.data.addOns,
        usage_rules: parsed.data.usageRules,
        limits: parsed.data.limits,
        module_keys: parsed.data.moduleKeys,
        eligible_revenue_rule: parsed.data.eligibleRevenueRule ?? DEFAULT_ELIGIBLE_REVENUE_RULE,
        trial_days: parsed.data.trialDays,
        grace_days: parsed.data.graceDays,
        status: parsed.data.activationMode,
        effective_from: parsed.data.effectiveFrom,
        is_public: parsed.data.isPublic,
        created_by_platform_user_id: actor.platformUserId,
        change_reason: parsed.data.changeReason,
      })
      .select('*')
      .single();

    if (insErr || !version) {
      throw new InternalServerErrorException('Não foi possível criar nova versão do plano.');
    }

    if (parsed.data.activationMode === 'active') {
      const refPrice =
        parsed.data.model === 'free'
          ? 0
          : parsed.data.tiers[0]?.monthlyFeeCents ?? parsed.data.baseFeeCents;
      await this.syncLegacyPlanEntitlements(plan.id, parsed.data.moduleKeys, refPrice);
    }

    await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'PLATFORM_PLAN_VERSION_CREATED',
      entityType: 'plan_versions',
      entityId: version.id,
      correlationId,
      reason: parsed.data.changeReason,
      afterState: {
        planCode: plan.code,
        version: nextVersion,
        status: version.status,
        note: 'Contratos vigentes em assinaturas existentes preservados sem retroatividade.',
      },
    });

    return version;
  }

  async transitionPlanVersion(
    actor: PlatformAuthenticatedUser,
    planId: string,
    versionId: string,
    nextStatus: 'active' | 'retired',
    reason: string,
    correlationId?: string,
  ) {
    if (!reason || reason.trim().length < 5) {
      throw new BadRequestException('Informe um motivo de ao menos 5 caracteres.');
    }

    const { data: version, error } = await this.db
      .from('plan_versions')
      .select('*')
      .eq('id', versionId)
      .eq('plan_id', planId)
      .maybeSingle();

    if (error || !version) {
      throw new NotFoundException('Versão do plano não encontrada.');
    }

    if (nextStatus === 'active') {
      await this.db
        .from('plan_versions')
        .update({ status: 'retired', effective_until: new Date().toISOString() })
        .eq('plan_id', planId)
        .eq('status', 'active')
        .neq('id', versionId);
    }

    const { data: updated, error: updErr } = await this.db
      .from('plan_versions')
      .update({
        status: nextStatus,
        ...(nextStatus === 'retired' ? { effective_until: new Date().toISOString() } : {}),
      })
      .eq('id', versionId)
      .select('*')
      .single();

    if (updErr || !updated) {
      throw new InternalServerErrorException('Falha ao atualizar status da versão.');
    }

    if (nextStatus === 'active') {
      const refPrice =
        updated.model === 'free'
          ? 0
          : Number(updated.tiers?.[0]?.monthlyFeeCents ?? updated.base_fee_cents ?? 0);
      await this.syncLegacyPlanEntitlements(planId, updated.module_keys ?? ['core_saas'], refPrice);
    }

    await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: nextStatus === 'active' ? 'PLATFORM_PLAN_VERSION_ACTIVATED' : 'PLATFORM_PLAN_VERSION_RETIRED',
      entityType: 'plan_versions',
      entityId: versionId,
      correlationId,
      reason,
      beforeState: { status: version.status },
      afterState: { status: updated.status },
    });

    return updated;
  }

  async setPlanCommercialStatus(
    actor: PlatformAuthenticatedUser,
    planId: string,
    isActive: boolean,
    reason: string,
    correlationId?: string,
  ) {
    if (!reason || reason.trim().length < 5) {
      throw new BadRequestException('Informe um motivo de ao menos 5 caracteres.');
    }
    const { data: current } = await this.db
      .from('plans')
      .select('id, code, is_active')
      .eq('id', planId)
      .maybeSingle();
    if (!current) throw new NotFoundException('Plano não encontrado.');

    const { data: updated, error } = await this.db
      .from('plans')
      .update({ is_active: isActive })
      .eq('id', planId)
      .select('*')
      .single();

    if (error || !updated) {
      throw new InternalServerErrorException('Falha ao atualizar estado comercial do plano.');
    }

    await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: isActive ? 'PLATFORM_PLAN_ACTIVATED' : 'PLATFORM_PLAN_DEACTIVATED',
      entityType: 'plans',
      entityId: planId,
      correlationId,
      reason,
      beforeState: { isActive: current.is_active },
      afterState: { isActive: updated.is_active },
    });

    return updated;
  }
}

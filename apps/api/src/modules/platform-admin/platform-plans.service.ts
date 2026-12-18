import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import {
  calculateMonthlyInvoice,
  computeDetailedEligibleRevenue,
  createPlatformPlanSchema,
  createPlatformPlanVersionSchema,
  DEFAULT_ELIGIBLE_REVENUE_RULE,
  planVersionSchema,
  orderOriginForRevenueEnum,
  toCompetence,
} from '@saas/contracts';
import { z } from 'zod';
import type { PlatformAuthenticatedUser } from '../../core/guards/platform-auth.guard.js';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { PlatformAuditService } from './platform-audit.service.js';

const simulationSchema = z.object({
  plan: planVersionSchema,
  amounts: z.array(z.object({
    origin: orderOriginForRevenueEnum,
    subtotalCents: z.number().int().min(0).max(100_000_000_000),
    deliveryFeeCents: z.number().int().min(0).max(100_000_000_000).default(0),
    discountCents: z.number().int().min(0).max(100_000_000_000).default(0),
    serviceFeeCents: z.number().int().min(0).max(100_000_000_000).default(0),
    paymentFeeCents: z.number().int().min(0).max(100_000_000_000).optional(),
    refundedCents: z.number().int().min(0).max(100_000_000_000).default(0),
  }).strict()).max(5),
  activeAddOnCodes: z.array(z.string().min(1).max(60)).max(50).default([]),
  usageMetrics: z.object({
    orders: z.number().int().min(0).max(10_000_000).optional(),
    stores: z.number().int().min(0).max(10_000_000).optional(),
    users: z.number().int().min(0).max(10_000_000).optional(),
  }).strict().default({}),
}).strict();

function validatePublication(mode: 'draft' | 'scheduled' | 'active', effectiveFrom: string, cycle: string) {
  const future = Date.parse(effectiveFrom) > Date.now();
  if (mode === 'draft') return;
  if (cycle !== 'monthly') throw new BadRequestException('O ciclo anual legado está disponível somente para consulta e rascunho.');
  if (mode === 'active' && future) throw new BadRequestException('A vigência futura exige agendamento.');
  if (mode === 'scheduled' && !future) throw new BadRequestException('O agendamento exige uma vigência futura.');
}

@Injectable()
export class PlatformPlansService {
  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly audit: PlatformAuditService,
  ) {}

  private get db() {
    return this.supabaseService.getAdminClient();
  }

  simulate(raw: unknown) {
    const parsed = simulationSchema.safeParse(raw);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Dados de simulação inválidos.');
    const { plan, amounts, activeAddOnCodes, usageMetrics } = parsed.data;
    const rule = plan.eligibleRevenueRule ?? DEFAULT_ELIGIBLE_REVENUE_RULE;
    if (plan.billingCycle !== 'monthly') throw new BadRequestException('Somente o ciclo mensal está disponível para simulação.');
    if (plan.model !== 'free' && plan.usageRules.some(({ metric }) => metric === 'pix_charges' || usageMetrics[metric] === undefined)) {
      throw new BadRequestException('Informe a quantidade de todas as métricas de excedente simuladas.');
    }
    if (activeAddOnCodes.some((code) => !plan.addOns.some((addon) => addon.code === code))) {
      throw new BadRequestException('Selecione adicionais configurados neste plano.');
    }
    if (rule.calculationMode === 'net_eligible' && rule.deductPaymentFees &&
        amounts.some((row) => row.paymentFeeCents === undefined)) {
      throw new BadRequestException('Informe a taxa de pagamento para cada canal da simulação.');
    }
    if (new Set(amounts.map((row) => row.origin)).size !== amounts.length) {
      throw new BadRequestException('Informe um subtotal por canal.');
    }
    const rows = amounts.map((row) => ({
      orderId: row.origin, storeId: 'simulacao', ...row, status: 'delivered' as const,
      totalCents: Math.max(0, row.subtotalCents + row.deliveryFeeCents + row.serviceFeeCents - row.discountCents),
      hasAuthoritativePaymentTimestamp: true,
    }));
    const revenue = computeDetailedEligibleRevenue(rows, rule);
    const invoice = calculateMonthlyInvoice({
      tenantId: 'simulacao', competence: toCompetence(new Date(), rule.timezone), plan,
      eligibleRevenueCents: revenue.eligibleCents,
      activeAddOnCodes, usageMetrics,
    });
    const edge = invoice.memo.selectedTier?.upToCents ?? null;
    return {
      revenue, invoice,
      nextTier: plan.tiers.find((tier) => tier.fromCents === edge) ?? null,
      remainingCents: edge === null ? null : edge - revenue.eligibleCents,
    };
  }

  private async publishVersion(planId: string, versionId: string) {
    const { data, error } = await this.db.rpc('publish_saas_plan_version', { p_plan_id: planId, p_version_id: versionId });
    if (error?.code === 'PT409') throw new ConflictException('A situação, a vigência ou o ciclo impedem a ativação.');
    if (!data || error) throw new InternalServerErrorException('Falha ao publicar a versão do plano.');
    return data;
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
    const activation = parsed.data.activationMode ?? (parsed.data.activateImmediately ? 'active' : 'draft');
    validatePublication(activation, effectiveFrom, parsed.data.billingCycle);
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
        is_active: activation === 'active',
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
        status: activation,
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

    validatePublication(parsed.data.activationMode, parsed.data.effectiveFrom, parsed.data.billingCycle);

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
        status: parsed.data.activationMode === 'active' ? 'draft' : parsed.data.activationMode,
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

    const savedVersion = parsed.data.activationMode === 'active'
      ? await this.publishVersion(planId, version.id)
      : version;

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

    return savedVersion;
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

    if (version.status === nextStatus) return version;
    let updated;
    if (nextStatus === 'active') {
      updated = await this.publishVersion(planId, versionId);
    } else {
      const result = await this.db.from('plan_versions')
        .update({ status: 'retired', effective_until: Date.parse(version.effective_from) < Date.now() ? new Date().toISOString() : null })
        .eq('id', versionId).eq('status', version.status).select('*').maybeSingle();
      if (result.error || !result.data) throw new ConflictException('A situação da versão mudou. Atualize a página.');
      updated = result.data;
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

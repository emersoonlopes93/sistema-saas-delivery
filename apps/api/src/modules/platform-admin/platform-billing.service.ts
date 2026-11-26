import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  calculateMonthlyInvoice,
  computeDetailedEligibleRevenue,
  createCommissionRuleVersionSchema,
  DEFAULT_ELIGIBLE_REVENUE_RULE,
  eligibleRevenueRuleV2Schema,
  generateSaasBillingSchema,
  getCompetenceBoundsUtc,
  planVersionSchema,
  PREFERRED_PAYMENT_PROVIDER_CODE,
  reviewSaasInvoiceSchema,
  toCompetence,
  type DetailedRevenueOrderRow,
} from '@saas/contracts';
import { z } from 'zod';
import type { PlatformAuthenticatedUser } from '../../core/guards/platform-auth.guard.js';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import {
  isStoreEligibleForOnlinePixPilot,
  resolveConfiguredOnlinePixEnvironment,
  resolveOnlinePixPilotEnvironment,
} from '../payments/online-pix-pilot.policy.js';
import { PlatformAuditService } from './platform-audit.service.js';
import {
  fetchAllPaginated,
  loadCompetenceOrdersAndRefunds,
} from './platform-billing.helpers.js';

const mercadoPagoPilotActivationSchema = z.object({
  providerEnabled: z.boolean(),
  tenantEnabled: z.boolean(),
  reason: z.string().trim().min(3).max(500),
}).strict();

@Injectable()
export class PlatformBillingService {
  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly audit: PlatformAuditService,
  ) { }

  private get db() {
    return this.supabaseService.getAdminClient();
  }

  async listInvoices(query: {
    competence?: string;
    status?: string;
    tenantId?: string;
    limit?: number;
    offset?: number;
  }) {
    const limit = Math.min(Math.max(Number(query.limit) || 25, 1), 100);
    const offset = Math.max(Number(query.offset) || 0, 0);

    let req = this.db
      .from('saas_invoices')
      .select(
        `
        id,
        invoice_number,
        tenant_id,
        subscription_id,
        plan_version_id,
        revenue_statement_id,
        competence,
        revision,
        is_current,
        currency,
        subtotal_cents,
        discount_cents,
        adjustment_cents,
        total_cents,
        status,
        external_charge_enabled,
        due_date,
        issued_at,
        paid_at,
        created_at,
        tenants(id, name, slug),
        plan_versions(plan_code, version, model)
      `,
        { count: 'exact' },
      )
      .order('competence', { ascending: false })
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (query.competence && /^\d{4}-\d{2}$/.test(query.competence)) {
      req = req.eq('competence', query.competence);
    }
    if (query.status && query.status !== 'all') {
      req = req.eq('status', query.status);
    }
    if (query.tenantId) {
      req = req.eq('tenant_id', query.tenantId);
    }

    const { data, error, count } = await req;
    if (error) {
      throw new InternalServerErrorException('Não foi possível listar faturas SaaS.');
    }

    return {
      items: data ?? [],
      total: count ?? 0,
      limit,
      offset,
    };
  }

  async getInvoiceDetail(invoiceId: string) {
    const { data: invoice, error } = await this.db
      .from('saas_invoices')
      .select(
        `
        *,
        tenants(id, name, slug, document),
        plan_versions(id, plan_code, version, model, base_fee_cents, tiers, addons, usage_rules),
        saas_revenue_statements(*),
        saas_invoice_lines(*)
      `,
      )
      .eq('id', invoiceId)
      .maybeSingle();

    if (error || !invoice) {
      throw new NotFoundException('Fatura SaaS não encontrada.');
    }

    return invoice;
  }

  async generateOrRecalculateInvoice(
    actor: PlatformAuthenticatedUser,
    rawBody: unknown,
    correlationId?: string,
  ) {
    const parsed = generateSaasBillingSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Parâmetros de faturamento inválidos',
        errors: parsed.error.flatten().fieldErrors,
      });
    }

    const input = parsed.data;
    if (input.recalculate && (!input.reason || input.reason.trim().length < 5)) {
      throw new BadRequestException('Recálculo exige motivo com ao menos 5 caracteres.');
    }

    const { data: sub, error: subErr } = await this.db
      .from('subscriptions')
      .select('*, plan_versions:plan_versions!subscriptions_plan_version_id_fkey(*), plans:plans!subscriptions_plan_id_fkey(*)')
      .eq('tenant_id', input.tenantId)
      .neq('status', 'canceled')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (subErr || !sub || !sub.plan_versions) {
      throw new NotFoundException('Tenant não possui assinatura com versão de plano vinculada.');
    }

    const pv = sub.plan_versions;
    const rule = eligibleRevenueRuleV2Schema.parse(
      pv.eligible_revenue_rule ?? DEFAULT_ELIGIBLE_REVENUE_RULE,
    );
    const bounds = getCompetenceBoundsUtc(input.competence, rule.timezone);

    const [ordersResult, { data: addons }, { count: storeCount }, { count: userCount }, pixEntriesRes] =
      await Promise.all([
        loadCompetenceOrdersAndRefunds(this.db, input.tenantId, bounds, rule),
        this.db
          .from('subscription_addons')
          .select('addon_code')
          .eq('subscription_id', sub.id)
          .eq('status', 'active'),
        this.db
          .from('stores')
          .select('id', { count: 'exact', head: true })
          .eq('tenant_id', input.tenantId)
          .eq('status', 'active'),
        this.db
          .from('tenant_memberships')
          .select('id', { count: 'exact', head: true })
          .eq('tenant_id', input.tenantId)
          .eq('status', 'active'),
        fetchAllPaginated<any>(
          (from, to) =>
            this.db
              .from('platform_commission_entries')
              .select('entry_type, amount_cents, created_at', { count: 'exact' })
              .eq('tenant_id', input.tenantId)
              .gte('created_at', bounds.startUtc.toISOString())
              .lt('created_at', bounds.endExclusiveUtc.toISOString())
              .order('created_at', { ascending: true })
              .order('id', { ascending: true })
              .range(from, to),
          { label: 'platform_commission_entries' },
        ),
      ]);

    const revenueRows: DetailedRevenueOrderRow[] = ordersResult.rows;
    const revenue = computeDetailedEligibleRevenue(revenueRows, rule);

    let pixAccruedCents = 0;
    let pixReversedCents = 0;
    for (const entry of pixEntriesRes.rows) {
      if (entry.entry_type === 'accrued') pixAccruedCents += Number(entry.amount_cents ?? 0);
      if (entry.entry_type === 'reversed') pixReversedCents += Number(entry.amount_cents ?? 0);
    }
    const netPixCommissionCents = Math.max(0, pixAccruedCents - pixReversedCents);

    const parsedPlan = planVersionSchema.parse({
      planCode: pv.plan_code,
      version: pv.version,
      model: pv.model,
      currency: pv.currency ?? 'BRL',
      billingCycle: pv.billing_cycle ?? 'monthly',
      baseFeeCents: Number(pv.base_fee_cents ?? 0),
      tiers: pv.tiers ?? [],
      addOns: pv.addons ?? [],
      usageRules: pv.usage_rules ?? [],
      moduleKeys: pv.module_keys ?? ['core_saas'],
      limits: pv.limits ?? {},
      eligibleRevenueRule: rule,
      effectiveFrom: new Date(pv.effective_from).toISOString(),
    });

    const calculated = calculateMonthlyInvoice({
      tenantId: input.tenantId,
      competence: input.competence,
      plan: parsedPlan,
      eligibleRevenueCents: revenue.eligibleCents,
      activeAddOnCodes: (addons ?? []).map((a: any) => a.addon_code),
      usageMetrics: {
        orders: revenue.includedOrderCount,
        stores: storeCount ?? 0,
        users: userCount ?? 0,
      },
      pixCommissionCents: netPixCommissionCents > 0 ? netPixCommissionCents : undefined,
    });

    const totalCents = Math.max(
      0,
      calculated.subtotalCents - input.discountCents + input.adjustmentCents,
    );

    const [y, m] = input.competence.split('-').map(Number);
    const defaultDue = new Date(Date.UTC(y!, m!, 5)).toISOString().slice(0, 10);

    const rpcLines = calculated.lines.map((l) => ({
      revenueKind: l.kind,
      lineCategory: l.lineCategory ?? (l.kind === 'addon_fee' ? 'addon_fee' : l.kind === 'pix_commission' ? 'pix_commission' : 'tier_fee'),
      code: l.code,
      description: l.description ?? l.code,
      quantity: l.quantity ?? 1,
      unitAmountCents: l.unitAmountCents ?? l.amountCents,
      amountCents: l.amountCents,
    }));

    if (input.adjustmentCents !== 0) {
      rpcLines.push({
        revenueKind: 'subscription_fee',
        lineCategory: 'adjustment',
        code: 'manual_adjustment',
        description: input.reason || 'Ajuste administrativo de competência',
        quantity: 1,
        unitAmountCents: input.adjustmentCents,
        amountCents: input.adjustmentCents,
      });
    }

    const { data: rpcResult, error: rpcErr } = await this.db.rpc('generate_saas_invoice_atomic', {
      p_tenant_id: input.tenantId,
      p_subscription_id: sub.id,
      p_plan_version_id: pv.id,
      p_competence: input.competence,
      p_timezone: rule.timezone,
      p_period_start_utc: bounds.startUtc.toISOString(),
      p_period_end_exclusive_utc: bounds.endExclusiveUtc.toISOString(),
      p_rule_snapshot: rule,
      p_gross_orders_cents: revenue.grossOrdersCents,
      p_delivery_fee_cents: revenue.deliveryFeeCents,
      p_discounts_cents: revenue.discountsCents,
      p_refunds_cents: revenue.refundsCents,
      p_fees_cents: revenue.feesCents,
      p_eligible_revenue_cents: revenue.eligibleCents,
      p_excluded_revenue_cents: revenue.excludedCents,
      p_included_order_count: revenue.includedOrderCount,
      p_excluded_order_count: revenue.excludedOrderCount,
      p_deduplicated_order_count: revenue.deduplicatedCount,
      p_by_store: revenue.byStore,
      p_by_origin: revenue.byOrigin,
      p_exclusions_summary: revenue.exclusionsSummary,
      p_statement_memo: {
        ...revenue.memo,
        completeness: ordersResult.auditMeta,
      },
      p_invoice_memo: calculated.memo,
      p_lines: rpcLines,
      p_subtotal_cents: calculated.subtotalCents,
      p_discount_cents: input.discountCents,
      p_adjustment_cents: input.adjustmentCents,
      p_total_cents: totalCents,
      p_due_date: input.dueDate ?? defaultDue,
      p_status: 'issued',
      p_recalculate: input.recalculate,
      p_reason: input.reason ?? null,
      p_actor_platform_user_id: actor.platformUserId,
    });

    if (rpcErr) {
      if (rpcErr.message?.includes('cannot_recalculate_paid_invoice')) {
        throw new ConflictException(
          'Fatura já paga nesta competência não pode ser recalculada diretamente; utilize revisão/ajuste.',
        );
      }
      throw new InternalServerErrorException('Falha ao gerar fatura SaaS atomicamente.');
    }

    await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: input.recalculate ? 'SAAS_INVOICE_RECALCULATED' : 'SAAS_INVOICE_GENERATED',
      entityType: 'saas_invoices',
      entityId: (rpcResult as any)?.invoiceId ?? null,
      tenantId: input.tenantId,
      correlationId,
      reason: input.reason ?? 'Apuração mensal de competência',
      afterState: rpcResult,
    });

    return rpcResult;
  }

  async reviewInvoice(
    actor: PlatformAuthenticatedUser,
    invoiceId: string,
    rawBody: unknown,
    correlationId?: string,
  ) {
    const parsed = reviewSaasInvoiceSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Ação de revisão de fatura inválida.',
        errors: parsed.error.flatten().fieldErrors,
        formErrors: parsed.error.flatten().formErrors,
      });
    }

    const { data: invoice, error } = await this.db
      .from('saas_invoices')
      .select('*')
      .eq('id', invoiceId)
      .maybeSingle();

    if (error || !invoice) {
      throw new NotFoundException('Fatura não encontrada.');
    }

    const statusMap: Record<string, string> = {
      issue: 'issued',
      mark_pending_payment: 'pending_payment',
      mark_paid: 'paid',
      mark_overdue: 'overdue',
      void: 'voided',
    };

    const nextStatus = statusMap[parsed.data.action]!;
    if (invoice.status === 'voided' && nextStatus !== 'voided') {
      throw new ConflictException('Fatura anulada não pode ser reativada.');
    }

    const now = new Date().toISOString();
    const isManualPaid = parsed.data.action === 'mark_paid';
    const existingMemo =
      invoice.calculation_memo && typeof invoice.calculation_memo === 'object'
        ? (invoice.calculation_memo as Record<string, unknown>)
        : {};

    const updatedMemo = isManualPaid
      ? {
        ...existingMemo,
        manualPaymentConfirmation: {
          confirmationType: 'manual_platform_review',
          bankSettlementVerified: false,
          confirmedAt: now,
          confirmedByPlatformUserId: actor.platformUserId,
          evidenceRef: parsed.data.manualEvidenceRef,
          reason: parsed.data.reason,
          notice:
            'Baixa registrada manualmente pelo Control Plane; NÃO representa liquidação bancária automática nem split confirmado.',
        },
      }
      : undefined;

    const recordedNotes = isManualPaid
      ? `[CONFIRMAÇÃO MANUAL — SEM LIQUIDAÇÃO BANCÁRIA VERIFICADA | Ref: ${parsed.data.manualEvidenceRef}] ${parsed.data.reason}`
      : parsed.data.reason;

    const { data: updated, error: updErr } = await this.db
      .from('saas_invoices')
      .update({
        status: nextStatus,
        ...(nextStatus === 'issued' && !invoice.issued_at ? { issued_at: now } : {}),
        ...(nextStatus === 'paid' ? { paid_at: now } : {}),
        ...(nextStatus === 'voided' ? { voided_at: now } : {}),
        ...(updatedMemo ? { calculation_memo: updatedMemo } : {}),
        notes: recordedNotes,
      })
      .eq('id', invoiceId)
      .select('*')
      .single();

    if (updErr || !updated) {
      throw new InternalServerErrorException('Falha ao atualizar status da fatura.');
    }

    await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: `SAAS_INVOICE_${parsed.data.action.toUpperCase()}`,
      entityType: 'saas_invoices',
      entityId: invoiceId,
      tenantId: invoice.tenant_id,
      correlationId,
      reason: parsed.data.reason,
      beforeState: { status: invoice.status },
      afterState: {
        status: updated.status,
        ...(isManualPaid
          ? {
            confirmationType: 'manual_platform_review',
            bankSettlementVerified: false,
            manualEvidenceRef: parsed.data.manualEvidenceRef,
          }
          : {}),
      },
    });

    return updated;
  }

  async getPlatformFinanceOverview(competence?: string) {
    const targetCompetence = competence && /^\d{4}-\d{2}$/.test(competence)
      ? competence
      : toCompetence(new Date(), 'America/Sao_Paulo');

    const [
      invoicesRes,
      { data: commissionRules },
      commissionEntriesRes,
      { data: settings },
    ] = await Promise.all([
      fetchAllPaginated<any>(
        (from, to) =>
          this.db
            .from('saas_invoices')
            .select(
              'id, competence, status, total_cents, subtotal_cents, is_current, created_at, saas_invoice_lines(revenue_kind, amount_cents)',
              { count: 'exact' },
            )
            .eq('is_current', true)
            .neq('status', 'voided')
            .order('created_at', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to),
        { label: 'saas_invoices (finance overview)' },
      ),
      this.db
        .from('platform_commission_rules')
        .select('*, platform_commission_rule_versions(*)')
        .order('created_at', { ascending: true }),
      fetchAllPaginated<any>(
        (from, to) =>
          this.db
            .from('platform_commission_entries')
            .select('entry_type, amount_cents, provider_code, created_at', { count: 'exact' })
            .order('created_at', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to),
        { label: 'platform_commission_entries (finance overview)' },
      ),
      this.db
        .from('platform_settings')
        .select('external_billing_enabled, auto_charge_enabled, pix_split_enabled')
        .eq('id', 'default')
        .maybeSingle(),
    ]);

    const invoices = invoicesRes.rows;
    const commissionEntries = commissionEntriesRes.rows;

    const revenueByKind = {
      subscription_fee: 0,
      addon_fee: 0,
      pix_commission: 0,
    };
    let competenceTotalCents = 0;
    let totalPaidCents = 0;
    let totalPendingCents = 0;
    let overdueCount = 0;

    for (const inv of invoices ?? []) {
      const amount = Number(inv.total_cents ?? 0);
      if (inv.competence === targetCompetence) {
        competenceTotalCents += amount;
      }
      if (inv.status === 'paid') totalPaidCents += amount;
      else if (inv.status === 'overdue') {
        totalPendingCents += amount;
        overdueCount += 1;
      } else if (inv.status === 'issued' || inv.status === 'pending_payment') {
        totalPendingCents += amount;
      }
      for (const line of (inv as any).saas_invoice_lines ?? []) {
        const kind = line.revenue_kind as keyof typeof revenueByKind;
        if (kind in revenueByKind) {
          revenueByKind[kind] += Number(line.amount_cents ?? 0);
        }
      }
    }

    const pixLedger = { accruedCents: 0, processedCents: 0, settledCents: 0, reversedCents: 0 };
    for (const e of commissionEntries ?? []) {
      const amt = Number(e.amount_cents ?? 0);
      if (e.entry_type === 'accrued') pixLedger.accruedCents += amt;
      if (e.entry_type === 'processed') pixLedger.processedCents += amt;
      if (e.entry_type === 'settled') pixLedger.settledCents += amt;
      if (e.entry_type === 'reversed') pixLedger.reversedCents += amt;
    }

    return {
      competence: targetCompetence,
      platformRevenue: {
        ...revenueByKind,
        competenceTotalCents,
        totalPaidCents,
        totalPendingCents,
        overdueInvoicesCount: overdueCount,
      },
      pixCommissionLedger: pixLedger,
      commissionRules: commissionRules ?? [],
      gatewayReadiness: {
        preferredProvider: 'mercado_pago',
        nativeSplitStatus: 'unknown',
        externalBillingEnabled: Boolean(settings?.external_billing_enabled ?? false),
        autoChargeEnabled: Boolean(settings?.auto_charge_enabled ?? false),
        pixSplitEnabled: Boolean(settings?.pix_split_enabled ?? false),
      },
    };
  }

  async createCommissionRuleVersion(
    actor: PlatformAuthenticatedUser,
    rawBody: unknown,
    correlationId?: string,
  ) {
    const parsed = createCommissionRuleVersionSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Regra de comissão Pix inválida',
        errors: parsed.error.flatten().fieldErrors,
        formErrors: parsed.error.flatten().formErrors,
      });
    }

    const input = parsed.data;
    const { data: existingRule } = await this.db
      .from('platform_commission_rules')
      .select('id, scope, plan_code, tenant_id')
      .eq('rule_code', input.ruleCode)
      .maybeSingle();

    let ruleId = existingRule?.id;
    if (!ruleId) {
      const { data: createdRule, error: ruleErr } = await this.db
        .from('platform_commission_rules')
        .insert({
          rule_code: input.ruleCode,
          scope: input.scope,
          plan_code: input.planCode,
          tenant_id: input.tenantId,
          is_active: input.isActive,
        })
        .select('id')
        .single();
      if (ruleErr || !createdRule) {
        throw new InternalServerErrorException('Falha ao criar regra de comissão.');
      }
      ruleId = createdRule.id;
    } else {
      await this.db
        .from('platform_commission_rules')
        .update({ is_active: input.isActive })
        .eq('id', ruleId);
    }

    const { data: latestVersions } = await this.db
      .from('platform_commission_rule_versions')
      .select('version')
      .eq('rule_id', ruleId)
      .order('version', { ascending: false })
      .limit(1);

    const nextVersion = ((latestVersions ?? [])[0]?.version ?? 0) + 1;

    const { data: version, error: verErr } = await this.db
      .from('platform_commission_rule_versions')
      .insert({
        rule_id: ruleId,
        version: nextVersion,
        rule_type: input.ruleType,
        fixed_cents: input.fixedCents,
        bps: input.bps,
        currency: 'BRL',
        effective_from: input.effectiveFrom,
      })
      .select('*')
      .single();

    if (verErr || !version) {
      throw new InternalServerErrorException('Falha ao versionar regra de comissão Pix.');
    }

    await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'PIX_COMMISSION_RULE_VERSION_CREATED',
      entityType: 'platform_commission_rule_versions',
      entityId: version.id,
      tenantId: input.tenantId,
      correlationId,
      reason: input.reason,
      afterState: {
        ruleCode: input.ruleCode,
        scope: input.scope,
        version: nextVersion,
        ruleType: input.ruleType,
        fixedCents: input.fixedCents,
        bps: input.bps,
        isActive: input.isActive,
      },
    });

    return version;
  }

  async listMercadoPagoProviderAccounts(environment?: string) {
    let query = this.db
      .from('payment_provider_accounts')
      .select('id, tenant_id, store_id, provider_code, environment, auth_status, refresh_state, external_account_id, verified_live_mode, provider_enabled, tenant_enabled, pix_enabled, split_enabled, emergency_blocked, emergency_blocked_at, emergency_blocked_reason, authorized_at, revoked_at, updated_at, tenants(name), stores(name)')
      .eq('provider_code', 'mercado_pago')
      .order('updated_at', { ascending: false })
      .limit(200);

    if (environment === 'sandbox' || environment === 'production') {
      query = query.eq('environment', environment);
    }

    const { data, error } = await query;
    if (error) {
      throw new InternalServerErrorException('Falha ao listar contas Mercado Pago: ' + error.message);
    }
    return { accounts: data ?? [] };
  }

  async setMercadoPagoEmergencyBlock(
    actor: PlatformAuthenticatedUser,
    accountId: string,
    input: { blocked: boolean; reason: string },
    correlationId?: string,
  ) {
    const cleanReason = input.reason.trim();
    if (input.blocked && cleanReason.length < 3) {
      throw new BadRequestException('Informe um motivo válido (mínimo 3 caracteres) para bloqueio emergencial.');
    }

    const { data, error } = await this.db.rpc('admin_set_payment_provider_emergency_block', {
      p_account_id: accountId,
      p_blocked: input.blocked,
      p_reason: cleanReason || null,
      p_platform_user_id: actor.platformUserId,
    });

    if (error) {
      if (error.message?.includes('payment_provider_account_not_found')) {
        throw new NotFoundException('Conta Mercado Pago não encontrada.');
      }
      throw new InternalServerErrorException('Falha ao atualizar bloqueio emergencial: ' + error.message);
    }

    await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'MERCADO_PAGO_EMERGENCY_BLOCK_UPDATED',
      entityType: 'payment_provider_accounts',
      entityId: accountId,
      tenantId: (data as any)?.tenantId ?? null,
      correlationId,
      reason: cleanReason || (input.blocked ? 'Bloqueio emergencial' : 'Desbloqueio emergencial'),
      afterState: data,
    });

    return data;
  }

  async setMercadoPagoPilotActivation(
    actor: PlatformAuthenticatedUser,
    accountId: string,
    input: unknown,
    correlationId?: string,
  ) {
    const parsed = mercadoPagoPilotActivationSchema.safeParse(input);
    if (!parsed.success) {
      throw new BadRequestException('Informe os dois indicadores booleanos e um motivo com 3 a 500 caracteres.');
    }
    const { providerEnabled, tenantEnabled, reason } = parsed.data;
    const enabling = providerEnabled || tenantEnabled;
    const environment = resolveConfiguredOnlinePixEnvironment();
    if (!environment) {
      throw new ForbiddenException('Configure o ambiente do piloto Mercado Pago.');
    }
    const { data: account, error: accErr } = await this.db
      .from('payment_provider_accounts')
      .select('id, tenant_id, store_id, auth_status, verified_live_mode, emergency_blocked, provider_enabled, tenant_enabled, pix_enabled, refresh_state, external_account_id, oauth_access_token_enc, updated_at')
      .eq('id', accountId)
      .eq('provider_code', PREFERRED_PAYMENT_PROVIDER_CODE)
      .eq('environment', environment)
      .maybeSingle();

    if (accErr) {
      throw new InternalServerErrorException('Falha ao consultar conta Mercado Pago.');
    }
    if (!account?.store_id || !isStoreEligibleForOnlinePixPilot(account.tenant_id, account.store_id)) {
      throw new NotFoundException('Conta Mercado Pago do piloto não encontrada.');
    }

    if (enabling) {
      if (resolveOnlinePixPilotEnvironment(account.tenant_id, account.store_id) !== environment) {
        throw new ForbiddenException('A chave global do Pix online precisa estar habilitada para ativar o piloto.');
      }
      if (account.emergency_blocked) {
        throw new BadRequestException('Conta bloqueada emergencialmente não pode ser habilitada no piloto.');
      }
      if (account.auth_status !== 'authorized' || !account.external_account_id
        || !account.oauth_access_token_enc || account.refresh_state === 'reauthorization_required') {
        throw new BadRequestException('Conta precisa estar autorizada via OAuth antes da habilitação de piloto.');
      }
      if (account.verified_live_mode !== (environment === 'production')) {
        throw new BadRequestException('Ambiente da conta incompatível com a verificação do provedor.');
      }
    }

    const auditContext = {
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      entityType: 'payment_provider_accounts',
      entityId: account.id,
      tenantId: account.tenant_id,
      storeId: account.store_id,
      reason,
      beforeState: {
        providerEnabled: account.provider_enabled,
        tenantEnabled: account.tenant_enabled,
        pixEnabled: account.pix_enabled,
      },
    };
    const forcePixOff = !providerEnabled || !tenantEnabled;
    if (enabling) {
      const auditIntent = await this.audit.record({
        ...auditContext,
        correlationId,
        action: 'MERCADO_PAGO_PILOT_ACTIVATION_REQUESTED',
        afterState: { providerEnabled, tenantEnabled, pixEnabled: !forcePixOff && account.pix_enabled, environment },
      });
      if (!auditIntent.recorded) {
        throw new ServiceUnavailableException('Ativação do piloto indisponível enquanto a auditoria estiver inacessível.');
      }
      correlationId = auditIntent.correlationId;
    }

    const updatedAt = new Date(Math.max(Date.now(), Date.parse(account.updated_at) + 1)).toISOString();
    let update = this.db
      .from('payment_provider_accounts')
      .update({
        provider_enabled: providerEnabled,
        tenant_enabled: tenantEnabled,
        ...(forcePixOff ? { pix_enabled: false } : {}),
        updated_at: updatedAt,
      })
      .eq('id', account.id)
      .eq('tenant_id', account.tenant_id)
      .eq('store_id', account.store_id)
      .eq('provider_code', PREFERRED_PAYMENT_PROVIDER_CODE)
      .eq('environment', environment);
    if (enabling) {
      update = update.eq('updated_at', account.updated_at)
        .eq('auth_status', 'authorized')
        .eq('verified_live_mode', environment === 'production')
        .eq('emergency_blocked', false)
        .neq('refresh_state', 'reauthorization_required')
        .not('oauth_access_token_enc', 'is', null)
        .eq('external_account_id', account.external_account_id);
    }
    const { data: updated, error: updErr } = await update
      .select('id, tenant_id, store_id, environment, provider_enabled, tenant_enabled, pix_enabled, split_enabled')
      .maybeSingle();

    if (updErr) {
      throw new InternalServerErrorException('Falha ao atualizar política de piloto Mercado Pago.');
    }
    if (!updated) {
      throw new ConflictException('A conta do piloto mudou. Consulte o estado atual antes de reenviar.');
    }

    const audit = await this.audit.record({
      ...auditContext,
      action: 'MERCADO_PAGO_PILOT_ACTIVATION_UPDATED',
      correlationId,
      afterState: updated,
    });

    return { ...updated, auditRecorded: audit.recorded };
  }
}

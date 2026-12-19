import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import {
  approveSaasRefundCreditSchema,
  calculateMonthlyInvoice,
  historicalBillingSnapshotSchema,
  resolveBillingReconciliationSchema,
  computeDetailedEligibleRevenue,
  createCommissionRuleVersionSchema,
  DEFAULT_ELIGIBLE_REVENUE_RULE,
  eligibleRevenueRuleV2Schema,
  generateSaasBillingSchema,
  getCompetenceBoundsUtc,
  planVersionSchema,
  reviewSaasInvoiceSchema,
  toCompetence,
  type DetailedRevenueOrderRow,
} from '@saas/contracts';
import type { PlatformAuthenticatedUser } from '../../core/guards/platform-auth.guard.js';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { PlatformAuditService } from './platform-audit.service.js';
import {
  BillingReconciliationRequired,
  fetchAllPaginated,
  loadCompetenceOrdersAndRefunds,
  resolveBillingCoverage,
  type BillingLifecycleEvent,
} from './platform-billing.helpers.js';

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

  private operator(actor: PlatformAuthenticatedUser, correlationId?: string) {
    return { p_actor: actor.platformUserId, p_user: actor.userId, p_role: actor.role, p_correlation: correlationId ?? null };
  }

  async listReconciliation() {
    const { data, error } = await this.db.from('saas_billing_reconciliation')
      .select('id,tenant_id,competence,status,cause,evidence_ref,decision_reason,updated_at')
      .in('status', ['blocked', 'retry']).order('updated_at', { ascending: false }).order('id').limit(100);
    if (error) throw new InternalServerErrorException('Não foi possível consultar pendências de faturamento.');
    return { items: data ?? [] };
  }

  async resolveReconciliation(actor: PlatformAuthenticatedUser, id: string, rawBody: unknown, correlationId?: string) {
    const parsed = resolveBillingReconciliationSchema.safeParse(rawBody);
    if (!parsed.success) throw new BadRequestException('Informe a decisão, a justificativa e a referência da evidência.');
    const { data: item, error: lookupError } = await this.db.from('saas_billing_reconciliation')
      .select('tenant_id,competence').eq('id', id).maybeSingle();
    if (lookupError) throw new InternalServerErrorException('Não foi possível consultar a pendência.');
    if (!item) throw new NotFoundException('Pendência de faturamento não encontrada.');
    const input = parsed.data;
    const { data, error } = await this.db.rpc('saas_reconcile_competence', {
      p_tenant: item.tenant_id, p_competence: item.competence, p_action: input.action, p_reason: input.reason,
      p_evidence: input.evidenceRef, p_snapshot: input.action === 'attest' ? input.snapshot : null,
      ...this.operator(actor, correlationId),
    });
    if (error?.code === 'PT409') throw new ConflictException('A decisão ou a vinculação histórica não é compatível com esta pendência.');
    if (error) throw new InternalServerErrorException('Não foi possível registrar a decisão de conciliação.');
    return data;
  }

  async approveRefundCredit(actor: PlatformAuthenticatedUser, invoiceId: string, rawBody: unknown, correlationId?: string) {
    const parsed = approveSaasRefundCreditSchema.safeParse(rawBody);
    if (!parsed.success) throw new BadRequestException('Informe o estorno, o impacto comercial em centavos e a evidência da apuração.');
    const input = parsed.data;
    const { data, error } = await this.db.rpc('saas_approve_refund_credit', {
      p_invoice: invoiceId, p_event: input.refundEventId, p_amount: input.creditCents, p_evidence: input.evidenceRef,
      p_reason: input.reason, ...this.operator(actor, correlationId),
    });
    if (error?.code === 'PT409') {
      const messages: Record<string, string> = {
        refund_order_not_invoiced: 'O pedido não contribuiu para o faturamento elegível da fatura original.',
        refund_already_in_statement: 'O estorno já foi considerado na apuração histórica.',
        credit_exceeds_commercial_impact: 'O crédito excede a diferença comercial comprovada para o estorno.',
      };
      throw new ConflictException(messages[error.message] ?? 'Fatura, estorno ou saldo incompatível com este crédito.');
    }
    if (data?.reconciliationRequired) {
      throw new ConflictException({
        message: `A memória não comprova o impacto comercial. Encaminhe o estorno à conciliação com a referência ${data.auditId}.`,
        code: 'REFUND_CREDIT_RECONCILIATION_REQUIRED', auditId: data.auditId,
      });
    }
    if (error) throw new InternalServerErrorException('Não foi possível registrar o crédito.');
    return data;
  }

  async generateOrRecalculateInvoice(actor: PlatformAuthenticatedUser, rawBody: unknown, correlationId?: string) {
    try {
      return await this.generate(actor, rawBody, correlationId);
    } catch (error) {
      if (!(error instanceof BillingReconciliationRequired)) throw error;
      const input = generateSaasBillingSchema.parse(rawBody);
      const { data, error: auditError } = await this.db.rpc('saas_reconcile_competence', {
        p_tenant: input.tenantId, p_competence: input.competence, p_action: 'block', p_reason: error.message,
        p_evidence: null, p_snapshot: null, ...this.operator(actor, correlationId),
      });
      if (auditError) {
        if (auditError.code === 'PT409') throw new ConflictException('A competência já possui uma fatura corrente. Consulte o histórico.');
        throw new InternalServerErrorException('A emissão foi bloqueada. Não foi possível registrar a pendência.');
      }
      throw new ConflictException({ message: error.message, code: 'BILLING_RECONCILIATION_REQUIRED', reconciliationId: data?.id });
    }
  }

  private async generate(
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
    if ((input.recalculate || input.replaceVoidedInvoiceId) && (!input.reason || input.reason.trim().length < 5)) {
      throw new BadRequestException('Recálculo exige motivo com ao menos 5 caracteres.');
    }

    if (input.dueDate) {
      const due = new Date(input.dueDate + 'T00:00:00Z');
      if (!Number.isFinite(due.getTime()) || due.toISOString().slice(0, 10) !== input.dueDate
          || input.dueDate.slice(0, 7) <= input.competence) {
        throw new BadRequestException('Informe uma data de vencimento válida após a competência.');
      }
    }
    if (input.recalculate || input.replaceVoidedInvoiceId) {
      const { data, error } = await this.db.rpc('revise_saas_invoice_from_snapshot', {
        p_tenant_id: input.tenantId, p_competence: input.competence, p_due_date: input.dueDate ?? null,
        p_discount_cents: input.discountCents, p_adjustment_cents: input.adjustmentCents,
        p_actor_platform_user_id: actor.platformUserId, p_actor_user_id: actor.userId, p_actor_role: actor.role,
        p_reason: input.reason, p_correlation_id: correlationId ?? null,
        p_replace_voided_invoice_id: input.replaceVoidedInvoiceId ?? null,
      });
      if (error?.code === 'PT409') {
        throw new ConflictException('A situação ou a memória da fatura exige conciliação antes de emitir uma revisão.');
      }
      if (error || !data) throw new InternalServerErrorException('Falha ao emitir revisão com a memória original.');
      return this.confirmIssuedTotals(data);
    }

    const { data: decision, error: decisionError } = await this.db.from('saas_billing_reconciliation')
      .select('id,status,historical_snapshot').eq('tenant_id', input.tenantId).eq('competence', input.competence).maybeSingle();
    if (decisionError) throw new InternalServerErrorException('Não foi possível verificar a conciliação da competência.');
    if (decision?.status === 'blocked' || decision?.status === 'waived') {
      throw new ConflictException({
        message: decision.status === 'waived' ? 'Competência encerrada sem cobrança por decisão auditada.' : 'Resolva a pendência antes de tentar emitir a fatura.',
        code: 'BILLING_RECONCILIATION_REQUIRED', reconciliationId: decision.id,
      });
    }
    const snapshot = decision?.historical_snapshot ? historicalBillingSnapshotSchema.parse(decision.historical_snapshot) : null;
    const subscriptionQuery = this.db
      .from('subscriptions')
      .select('*, plan_versions:plan_versions!subscriptions_plan_version_id_fkey(*), plans:plans!subscriptions_plan_id_fkey(*)')
      .eq('tenant_id', input.tenantId);
    const { data: sub, error: subErr } = await (snapshot
      ? subscriptionQuery.eq('id', snapshot.subscriptionId)
      : subscriptionQuery.lt('created_at', getCompetenceBoundsUtc(input.competence, 'Etc/GMT+12').endExclusiveUtc.toISOString())
        .order('created_at', { ascending: false }).limit(1)).maybeSingle();
    if (subErr) throw new InternalServerErrorException('Falha ao consultar o histórico da assinatura.');
    if (!sub || (!sub.plan_versions && !snapshot)) {
      const { data: tenant, error: tenantError } = await this.db.from('tenants').select('id').eq('id', input.tenantId).maybeSingle();
      if (tenantError) throw new InternalServerErrorException('Falha ao consultar a empresa.');
      if (!tenant) throw new NotFoundException('Empresa não encontrada.');
      throw new BillingReconciliationRequired('A competência não tem assinatura histórica comprovada.');
    }

    let pv = sub.plan_versions;
    if (snapshot) {
      const { data: version, error: versionError } = await this.db.from('plan_versions').select('*').eq('id', snapshot.planVersionId).maybeSingle();
      if (versionError) throw new InternalServerErrorException('Falha ao consultar a versão atestada.');
      if (!version) throw new BillingReconciliationRequired('A versão mencionada na evidência não está disponível.');
      pv = version;
    }
    let rule = eligibleRevenueRuleV2Schema.parse(pv.eligible_revenue_rule ?? DEFAULT_ELIGIBLE_REVENUE_RULE);
    let bounds = getCompetenceBoundsUtc(input.competence, rule.timezone);
    let historicalAddOns: { addon_code: string; monthly_fee_cents: number; activated_at: string }[] | undefined;
    if (!snapshot) {
      const [events, previous] = await Promise.all([
        this.db.from('subscription_events')
          .select('from_plan_version_id, created_at, metadata').eq('subscription_id', sub.id)
          .eq('tenant_id', input.tenantId)
          .in('event_type', ['upgraded', 'downgrade_applied', 'plan_version_migrated', 'addon_added', 'addon_removed'])
          .gte('created_at', bounds.startUtc.toISOString())
          .order('created_at').order('id').limit(1).maybeSingle(),
        rule.originSemantics === 'independent' ? this.db.from('saas_invoices')
          .select('id, status, revision, revenue_statement_id, invoice_number, total_cents')
          .eq('tenant_id', input.tenantId).eq('competence', input.competence).eq('is_current', true).maybeSingle()
          : Promise.resolve({ data: null, error: null }),
      ]);
      if (events.error || previous.error) throw new InternalServerErrorException('Não foi possível confirmar o histórico da competência.');
      if (previous.data) {
        const invoice = previous.data;
        return {
          ok: true, idempotentReplay: true, invoiceId: invoice.id, statementId: invoice.revenue_statement_id,
          revision: invoice.revision, invoiceNumber: invoice.invoice_number, totalCents: invoice.total_cents, status: invoice.status,
        };
      }
      if (events.data) {
        const change = events.data;
        if (!change.from_plan_version_id || Date.parse(change.created_at) < bounds.endExclusiveUtc.getTime()
            || !Array.isArray(change.metadata?.previousAddOns)) {
          throw new BillingReconciliationRequired('O histórico da competência exige conciliação antes da emissão.');
        }
        const { data: oldVersion, error: oldError } = await this.db.from('plan_versions').select('*')
          .eq('id', change.from_plan_version_id).maybeSingle();
        if (oldError || !oldVersion) throw new InternalServerErrorException('Não foi possível recuperar a versão histórica.');
        const oldRule = eligibleRevenueRuleV2Schema.parse(oldVersion.eligible_revenue_rule ?? DEFAULT_ELIGIBLE_REVENUE_RULE);
        if (oldRule.timezone !== rule.timezone) throw new BillingReconciliationRequired('Mudança de fuso exige conciliação da competência.');
        pv = oldVersion;
        rule = oldRule;
        bounds = getCompetenceBoundsUtc(input.competence, rule.timezone);
        historicalAddOns = change.metadata.previousAddOns;
      }
    }

    if (bounds.endExclusiveUtc.getTime() > Date.now()) throw new ConflictException('A competência em aberto está disponível somente para estimativa.');
    const start = bounds.startUtc.getTime();
    const end = bounds.endExclusiveUtc.getTime();
    const lifecycle = await fetchAllPaginated<BillingLifecycleEvent>(
      (from, to) => this.db.from('subscription_events')
        .select('created_at,from_status,to_status', { count: 'exact' })
        .eq('subscription_id', sub.id).eq('tenant_id', input.tenantId)
        .in('event_type', ['created', 'trial_started', 'activated', 'grace_entered', 'past_due', 'suspended', 'reactivated', 'canceled'])
        .order('created_at').order('id').range(from, to),
      { label: 'subscription_events (lifecycle)' },
    );
    const coverage = resolveBillingCoverage(sub, lifecycle.rows, start, end);
    if (coverage === 'canceled') {
      throw new BillingReconciliationRequired('A assinatura permaneceu cancelada durante toda a competência. Encerre sem cobrança.');
    }
    if (coverage !== 'covered' || pv.billing_cycle === 'yearly' || Date.parse(pv.effective_from) > start) {
      throw new BillingReconciliationRequired('O histórico não comprova cobertura integral da competência. Encaminhe para conciliação.');
    }
    if (pv.usage_rules?.some(({ metric }: { metric: string }) =>
      (metric === 'stores' && snapshot?.stores == null) || (metric === 'users' && snapshot?.users == null))) {
      throw new BillingReconciliationRequired('Os excedentes de lojas e usuários exigem um snapshot de uso no fechamento.');
    }

    if (snapshot) {
      historicalAddOns = snapshot.addOnCodes.map((code) => ({
        addon_code: code, activated_at: bounds.startUtc.toISOString(),
        monthly_fee_cents: pv.addons?.find((addon: { code: string }) => addon.code === code)?.monthlyFeeCents,
      }));
    }
    const [ordersResult, addonResult] =
      await Promise.all([
        loadCompetenceOrdersAndRefunds(this.db, input.tenantId, bounds, rule),
        historicalAddOns ? Promise.resolve({ data: historicalAddOns, error: null, count: historicalAddOns.length }) : this.db
          .from('subscription_addons')
          .select('addon_code, monthly_fee_cents, activated_at, canceled_at, status', { count: 'exact' })
          .eq('subscription_id', sub.id)
          .eq('tenant_id', input.tenantId),
      ]);
    const { data: addonRecords, error: addonsError } = addonResult;
    if (addonsError || !Array.isArray(addonRecords)
        || addonResult.count !== addonRecords.length) {
      throw new InternalServerErrorException('Apuração incompleta de adicionais.');
    }
    if (!historicalAddOns && addonRecords.some((addon: any) =>
      addon.status === 'canceled' && Date.parse(addon.activated_at) < end
        && (!addon.canceled_at || Date.parse(addon.canceled_at) > start)
    )) throw new BillingReconciliationRequired('Há adicionais cancelados com vigência histórica a conciliar.');
    const addons = historicalAddOns ?? addonRecords.filter((addon: any) => addon.status === 'active');

    const revenueRows: DetailedRevenueOrderRow[] = ordersResult.rows;
    let revenue: ReturnType<typeof computeDetailedEligibleRevenue>;
    const eligibleOrderEvidence: Record<string, {
      eligibleCents: number; totalCents: number; refundedCents: number;
      countedRefundEventIds: string[]; ambiguousRefunds: boolean;
    }> = Object.create(null);
    try {
      revenue = computeDetailedEligibleRevenue(revenueRows, rule, (order, eligibleCents) => {
        eligibleOrderEvidence[order.orderId] = {
          eligibleCents, totalCents: order.totalCents, refundedCents: order.refundedCents,
          countedRefundEventIds: ordersResult.countedRefundEvents.get(order.orderId) ?? [],
          ambiguousRefunds: ordersResult.ambiguousRefundOrders.has(order.orderId),
        };
      });
    } catch (error) {
      if (error instanceof RangeError) throw new BillingReconciliationRequired(error.message);
      throw error;
    }

    if (rule.originSemantics === 'independent' && (
      revenue.exclusionsSummary.unknown_origin || revenue.exclusionsSummary.missing_payment_confirmation_timestamp
    )) throw new BillingReconciliationRequired('Há pedidos cuja origem ou confirmação precisa ser conciliada antes da emissão.');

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

    if ((addons ?? []).some((addon: any) =>
      !addon.activated_at || Date.parse(addon.activated_at) > bounds.startUtc.getTime()
      || parsedPlan.addOns.find((item) => item.code === addon.addon_code)?.monthlyFeeCents !== Number(addon.monthly_fee_cents)
    )) throw new BillingReconciliationRequired('Os adicionais exigem conciliação do preço e da vigência.');
    if (parsedPlan.usageRules.some(({ metric }) => metric === 'pix_charges')) {
      throw new BillingReconciliationRequired('A métrica de cobranças Pix exige conciliação antes da emissão.');
    }

    const calculated = calculateMonthlyInvoice({
      tenantId: input.tenantId,
      competence: input.competence,
      plan: parsedPlan,
      eligibleRevenueCents: revenue.eligibleCents,
      activeAddOnCodes: (addons ?? []).map((a: any) => a.addon_code),
      usageMetrics: {
        orders: revenue.includedOrderCount,
        ...(snapshot?.stores !== undefined ? { stores: snapshot.stores } : {}),
        ...(snapshot?.users !== undefined ? { users: snapshot.users } : {}),
      },
    });

    const totalCents = Math.max(
      0,
      calculated.subtotalCents - input.discountCents + input.adjustmentCents,
    );

    if (!Number.isSafeInteger(totalCents)) throw new BadRequestException('Total da fatura supera o limite de segurança.');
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
        totalSalesCents: revenue.totalSalesCents,
        salesByOrigin: revenue.salesByOrigin,
        completeness: ordersResult.auditMeta,
        eligibleOrderEvidence,
      },
      p_invoice_memo: {
        ...calculated.memo,
        planSnapshot: parsedPlan,
        activeAddOnSnapshot: addons ?? [],
        ...(sub.updated_at ? { observedSubscriptionUpdatedAt: sub.updated_at } : {}),
        ...(snapshot ? { historicalReconciliationId: decision?.id, historicalSnapshot: snapshot } : {}),
      },
      p_lines: rpcLines,
      p_subtotal_cents: calculated.subtotalCents,
      p_discount_cents: input.discountCents,
      p_adjustment_cents: input.adjustmentCents,
      p_total_cents: totalCents,
      p_due_date: input.dueDate ?? defaultDue,
      p_status: 'issued',
      p_recalculate: false,
      p_reason: input.reason ?? null,
      p_actor_platform_user_id: actor.platformUserId,
    });

    if (rpcErr) {
      if (rpcErr.code === 'PT409') throw new ConflictException('A situação da competência ou do crédito impede a emissão.');
      if (rpcErr.message?.includes('cannot_recalculate_paid_invoice')) {
        throw new ConflictException(
          'Fatura já paga nesta competência não pode ser recalculada diretamente; utilize revisão/ajuste.',
        );
      }
      throw new InternalServerErrorException('Falha ao gerar fatura SaaS atomicamente.');
    }

    const result = await this.confirmIssuedTotals(rpcResult);
    if ((rpcResult as { idempotentReplay?: boolean } | null)?.idempotentReplay) return result;
    await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'SAAS_INVOICE_GENERATED',
      entityType: 'saas_invoices',
      entityId: (rpcResult as any)?.invoiceId ?? null,
      tenantId: input.tenantId,
      correlationId,
      reason: input.reason ?? 'Apuração mensal de competência',
      afterState: result,
    });

    return result;
  }

  private async confirmIssuedTotals(result: any) {
    if (!result?.invoiceId) return result;
    const { data, error } = await this.db.from('saas_invoices').select('total_cents,calculation_memo')
      .eq('id', result.invoiceId).maybeSingle();
    if (error) throw new InternalServerErrorException('Não foi possível confirmar o total da fatura.');
    return data ? { ...result, totalCents: data.total_cents, refundCreditCents: data.calculation_memo?.refundCreditCents ?? 0 } : result;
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

    const input = parsed.data;
    const { data, error } = await this.db.rpc('review_saas_invoice_controlled', {
      p_invoice_id: invoiceId, p_action: input.action, p_reason: input.reason,
      p_actor_platform_user_id: actor.platformUserId, p_actor_user_id: actor.userId,
      p_actor_role: actor.role, p_correlation_id: correlationId ?? null,
      p_evidence: input.manualEvidenceRef ?? null, p_received_cents: input.manualReceivedCents ?? null,
      p_payment_instructions: input.paymentInstructions ?? null,
    });
    if (error?.code === 'PT404') throw new NotFoundException('Fatura não encontrada.');
    if (error?.code === 'PT409') throw new ConflictException(
      error.message === 'manual_payment_amount_or_evidence_mismatch'
        ? 'O valor recebido precisa coincidir com o valor integral da fatura. Encaminhe divergências para conciliação.'
        : 'A situação, o vencimento ou o saldo da fatura impedem esta operação.',
    );
    if (error || !data) throw new InternalServerErrorException('Falha ao atualizar e auditar a fatura.');
    return data;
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
}

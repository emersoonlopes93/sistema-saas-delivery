import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import * as crypto from 'node:crypto';
import {
  calculateMonthlyInvoice,
  computeDetailedEligibleRevenue,
  createSupportTicketInputSchema,
  createSupportTicketMessageInputSchema,
  DEFAULT_ELIGIBLE_REVENUE_RULE,
  eligibleRevenueRuleV2Schema,
  getCompetenceBoundsUtc,
  planVersionSchema,
  reopenSupportTicketInputSchema,
  resolveSubscriptionAccess,
  toCompetence,
  uploadSupportAttachmentSchema,
  type SubscriptionLifecycleStatus,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { PlatformAuditService } from '../platform-admin/platform-audit.service.js';
import { loadCompetenceOrdersAndRefunds } from '../platform-admin/platform-billing.helpers.js';
import { validateAndDecodeSupportAttachment } from './support-attachment.validator.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class SupportService {
  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly platformAuditService: PlatformAuditService,
  ) { }

  private get db() {
    return this.supabaseService.getAdminClient();
  }

  async listTenantTickets(
    tenantId: string,
    query: { status?: string; search?: string; limit?: number; offset?: number },
  ) {
    const limit = Math.min(Math.max(Number(query.limit) || 20, 1), 100);
    const offset = Math.max(Number(query.offset) || 0, 0);

    let req = this.db
      .from('support_tickets')
      .select(
        'id, ticket_number, tenant_id, store_id, subject, category, priority, status, sla_due_at, reopened_count, created_at, updated_at, resolved_at, closed_at',
        { count: 'exact' },
      )
      .eq('tenant_id', tenantId)
      .order('updated_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (query.status && query.status !== 'all') {
      req = req.eq('status', query.status);
    }
    if (query.search && query.search.trim().length > 0) {
      const term = query.search.trim().replace(/[,%]/g, '');
      req = req.ilike('subject', `%${term}%`);
    }

    const { data, error, count } = await req;
    if (error) {
      throw new InternalServerErrorException('Não foi possível listar chamados de suporte.');
    }

    return {
      items: data ?? [],
      total: count ?? 0,
      limit,
      offset,
    };
  }

  async createTenantTicket(
    tenantId: string,
    headerStoreId: string | undefined,
    userId: string,
    rawBody: unknown,
    tenantRole?: string,
  ) {
    const parsed = createSupportTicketInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Dados de chamado inválidos',
        errors: parsed.error.flatten().fieldErrors,
        formErrors: parsed.error.flatten().formErrors,
      });
    }

    let resolvedStoreId: string | null = null;
    if (headerStoreId && headerStoreId.trim().length > 0) {
      const storeId = headerStoreId.trim();
      if (!UUID_RE.test(storeId)) {
        throw new BadRequestException('Identificador de loja inválido no cabeçalho x-store-id.');
      }
      const { data: store, error: storeErr } = await this.db
        .from('stores')
        .select('id, status')
        .eq('id', storeId)
        .eq('tenant_id', tenantId)
        .maybeSingle();
      if (storeErr || !store) {
        throw new BadRequestException('A loja selecionada não pertence à empresa autenticada.');
      }
      if (store.status && store.status !== 'active') {
        throw new ForbiddenException('A loja selecionada não está ativa.');
      }

      const hasTenantWideStoreAccess = Boolean(tenantRole && ['owner', 'admin'].includes(tenantRole));
      if (!hasTenantWideStoreAccess) {
        const { data: storeMembership, error: membershipErr } = await this.db
          .from('store_memberships')
          .select('id, status')
          .eq('store_id', storeId)
          .eq('user_id', userId)
          .eq('status', 'active')
          .maybeSingle();
        if (membershipErr || !storeMembership) {
          throw new ForbiddenException('Usuário sem permissão de acesso à loja informada no cabeçalho x-store-id.');
        }
      }

      resolvedStoreId = store.id;
    }

    const { data: settings } = await this.db
      .from('platform_settings')
      .select(
        'support_sla_hours_urgent, support_sla_hours_high, support_sla_hours_normal, support_sla_hours_low',
      )
      .eq('id', 'default')
      .maybeSingle();

    const slaHoursByPriority: Record<string, number> = {
      urgent: settings?.support_sla_hours_urgent ?? 2,
      high: settings?.support_sla_hours_high ?? 8,
      normal: settings?.support_sla_hours_normal ?? 24,
      low: settings?.support_sla_hours_low ?? 48,
    };
    const slaHours = slaHoursByPriority[parsed.data.priority] ?? 24;
    const slaDueAt = new Date(Date.now() + slaHours * 3_600_000).toISOString();

    const { data: ticket, error } = await this.db
      .from('support_tickets')
      .insert({
        tenant_id: tenantId,
        store_id: resolvedStoreId,
        created_by_user_id: userId,
        subject: parsed.data.subject,
        description: parsed.data.description,
        category: parsed.data.category,
        priority: parsed.data.priority,
        status: 'open',
        sla_due_at: slaDueAt,
      })
      .select('*')
      .single();

    if (error || !ticket) {
      throw new InternalServerErrorException('Não foi possível abrir o chamado de suporte.');
    }

    await this.db.from('support_ticket_messages').insert({
      ticket_id: ticket.id,
      tenant_id: tenantId,
      author_type: 'tenant_user',
      author_user_id: userId,
      visibility: 'public',
      body: parsed.data.description,
    });

    await this.platformAuditService.record({
      actorUserId: userId,
      actorRole: 'tenant_user',
      action: 'SUPPORT_TICKET_CREATED',
      entityType: 'support_tickets',
      entityId: ticket.id,
      tenantId,
      storeId: resolvedStoreId,
      afterState: {
        ticketNumber: ticket.ticket_number,
        category: ticket.category,
        priority: ticket.priority,
      },
    });

    return ticket;
  }

  async getTenantTicketDetail(tenantId: string, ticketId: string) {
    const { data: ticket, error } = await this.db
      .from('support_tickets')
      .select('*')
      .eq('id', ticketId)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (error || !ticket) {
      throw new NotFoundException('Chamado de suporte não encontrado.');
    }

    // Nunca retornar notas internas ou anexos vinculados a notas internas ao cliente
    const [{ data: messages }, { data: attachments }] = await Promise.all([
      this.db
        .from('support_ticket_messages')
        .select('id, author_type, author_user_id, body, created_at, visibility')
        .eq('ticket_id', ticketId)
        .eq('tenant_id', tenantId)
        .eq('visibility', 'public')
        .order('created_at', { ascending: true }),
      this.db
        .from('support_ticket_attachments')
        .select('id, message_id, file_name, content_type, size_bytes, uploaded_by_type, created_at')
        .eq('ticket_id', ticketId)
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: true }),
    ]);

    const publicMessageIds = new Set((messages ?? []).map((m: any) => m.id));
    const visibleAttachments = (attachments ?? []).filter((att: any) => {
      if (att.message_id) {
        return publicMessageIds.has(att.message_id);
      }
      return att.uploaded_by_type === 'tenant_user';
    });

    return {
      ticket,
      messages: messages ?? [],
      attachments: visibleAttachments,
    };
  }

  async addTenantTicketMessage(tenantId: string, ticketId: string, userId: string, rawBody: unknown) {
    const parsed = createSupportTicketMessageInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException('Mensagem inválida.');
    }

    const { data: ticket, error: ticketErr } = await this.db
      .from('support_tickets')
      .select('id, status')
      .eq('id', ticketId)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (ticketErr || !ticket) {
      throw new NotFoundException('Chamado não encontrado.');
    }

    if (ticket.status === 'closed') {
      throw new ConflictException('Chamado encerrado. Reabra o chamado para enviar novas mensagens.');
    }

    const { data: msg, error } = await this.db
      .from('support_ticket_messages')
      .insert({
        ticket_id: ticketId,
        tenant_id: tenantId,
        author_type: 'tenant_user',
        author_user_id: userId,
        visibility: 'public',
        body: parsed.data.body,
      })
      .select('id, author_type, author_user_id, body, created_at, visibility')
      .single();

    if (error || !msg) {
      throw new InternalServerErrorException('Não foi possível registrar a mensagem.');
    }

    if (ticket.status === 'waiting_customer') {
      await this.db
        .from('support_tickets')
        .update({ status: 'open' })
        .eq('id', ticketId)
        .eq('tenant_id', tenantId);
    }

    return msg;
  }

  async reopenTenantTicket(tenantId: string, ticketId: string, userId: string, rawBody: unknown) {
    const parsed = reopenSupportTicketInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException('Informe o motivo da reabertura (mínimo 5 caracteres).');
    }

    const { data: ticket, error } = await this.db
      .from('support_tickets')
      .select('id, status, reopened_count')
      .eq('id', ticketId)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (error || !ticket) {
      throw new NotFoundException('Chamado não encontrado.');
    }

    if (!['resolved', 'closed'].includes(ticket.status)) {
      throw new ConflictException('Apenas chamados resolvidos ou encerrados podem ser reabertos.');
    }

    const { data: updated, error: updErr } = await this.db
      .from('support_tickets')
      .update({
        status: 'open',
        reopened_count: (ticket.reopened_count ?? 0) + 1,
        resolved_at: null,
        closed_at: null,
      })
      .eq('id', ticketId)
      .eq('tenant_id', tenantId)
      .select('*')
      .single();

    if (updErr || !updated) {
      throw new InternalServerErrorException('Falha ao reabrir chamado.');
    }

    await this.db.from('support_ticket_messages').insert({
      ticket_id: ticketId,
      tenant_id: tenantId,
      author_type: 'tenant_user',
      author_user_id: userId,
      visibility: 'public',
      body: `Chamado reaberto pelo cliente: ${parsed.data.reason}`,
    });

    await this.platformAuditService.record({
      actorUserId: userId,
      actorRole: 'tenant_user',
      action: 'SUPPORT_TICKET_REOPENED',
      entityType: 'support_tickets',
      entityId: ticketId,
      tenantId,
      reason: parsed.data.reason,
      beforeState: { status: ticket.status },
      afterState: { status: 'open', reopenedCount: updated.reopened_count },
    });

    return updated;
  }

  async uploadTenantAttachment(tenantId: string, ticketId: string, userId: string, rawBody: unknown) {
    const parsed = uploadSupportAttachmentSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException('Dados do anexo inválidos ou fora do padrão permitido.');
    }

    const { data: ticket } = await this.db
      .from('support_tickets')
      .select('id, status')
      .eq('id', ticketId)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (!ticket) {
      throw new NotFoundException('Chamado não encontrado.');
    }

    const decoded = validateAndDecodeSupportAttachment(parsed.data);
    const storagePath = `${tenantId}/${ticketId}/${crypto.randomUUID()}.${decoded.extension}`;

    const { error: uploadErr } = await this.db.storage
      .from('support-attachments')
      .upload(storagePath, decoded.buffer, {
        contentType: decoded.contentType,
        upsert: false,
      });

    if (uploadErr) {
      throw new InternalServerErrorException('Falha ao armazenar anexo de suporte.');
    }

    const { data: record, error: dbErr } = await this.db
      .from('support_ticket_attachments')
      .insert({
        ticket_id: ticketId,
        tenant_id: tenantId,
        message_id: parsed.data.messageId ?? null,
        uploaded_by_type: 'tenant_user',
        uploaded_by_user_id: userId,
        file_name: decoded.safeFileName,
        content_type: decoded.contentType,
        size_bytes: decoded.sizeBytes,
        storage_path: storagePath,
        sha256: decoded.sha256,
      })
      .select('id, message_id, file_name, content_type, size_bytes, uploaded_by_type, created_at')
      .single();

    if (dbErr || !record) {
      await this.db.storage.from('support-attachments').remove([storagePath]).catch(() => undefined);
      throw new InternalServerErrorException('Falha ao registrar metadados do anexo.');
    }

    return record;
  }

  async getTenantAttachmentDownloadUrl(tenantId: string, ticketId: string, attachmentId: string) {
    const { data: attachment, error } = await this.db
      .from('support_ticket_attachments')
      .select('id, message_id, uploaded_by_type, storage_path, file_name, content_type, size_bytes')
      .eq('id', attachmentId)
      .eq('ticket_id', ticketId)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (error || !attachment) {
      throw new NotFoundException('Anexo não encontrado.');
    }

    if (attachment.message_id) {
      const { data: linkedMessage } = await this.db
        .from('support_ticket_messages')
        .select('id, visibility')
        .eq('id', attachment.message_id)
        .eq('ticket_id', ticketId)
        .eq('tenant_id', tenantId)
        .maybeSingle();
      if (!linkedMessage || linkedMessage.visibility !== 'public') {
        throw new NotFoundException('Anexo não encontrado.');
      }
    } else if (attachment.uploaded_by_type !== 'tenant_user') {
      throw new NotFoundException('Anexo não encontrado.');
    }

    const { data, error: signErr } = await this.db.storage
      .from('support-attachments')
      .createSignedUrl(attachment.storage_path, 300);

    if (signErr || !data?.signedUrl) {
      throw new InternalServerErrorException('Não foi possível gerar URL temporária do anexo.');
    }

    return {
      url: data.signedUrl,
      expiresInSeconds: 300,
      fileName: attachment.file_name,
      contentType: attachment.content_type,
      sizeBytes: attachment.size_bytes,
    };
  }

  async getTenantSubscriptionOverview(tenantId: string) {
    const { data: sub, error } = await this.db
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
        scheduled_change_effective_at,
        custom_limits,
        plans:plans!subscriptions_plan_id_fkey!inner(id, code, name, description, billing_cycle),
        plan_versions:plan_versions!subscriptions_plan_version_id_fkey(
          id,
          plan_code,
          version,
          model,
          currency,
          billing_cycle,
          base_fee_cents,
          tiers,
          addons,
          usage_rules,
          module_keys,
          limits,
          eligible_revenue_rule,
          effective_from
        )
      `)
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      throw new InternalServerErrorException('Não foi possível consultar a assinatura.');
    }

    const [addonResult, invoiceResult, stores, users] =
      await Promise.all([
        sub
          ? this.db
            .from('subscription_addons')
            .select('id, addon_code, addon_name, module_key, monthly_fee_cents, status, activated_at')
            .eq('subscription_id', (sub as any).id)
            .eq('status', 'active')
          : Promise.resolve({ data: [] as any[], error: null }),
        this.db
          .from('saas_invoices')
          .select(
            'id, invoice_number, competence, revision, total_cents, status, due_date, paid_at, payment_instructions, saas_invoice_lines(id,code,line_category,amount_cents)',
          )
          .eq('tenant_id', tenantId)
          .neq('status', 'draft')
          .order('competence', { ascending: false })
          .order('revision', { ascending: false })
          .limit(12),
        this.db
          .from('stores')
          .select('id', { count: 'exact', head: true })
          .eq('tenant_id', tenantId)
          .eq('status', 'active'),
        this.db
          .from('tenant_memberships')
          .select('id', { count: 'exact', head: true })
          .eq('tenant_id', tenantId)
          .eq('status', 'active'),
      ]);

    if (invoiceResult.error) throw new InternalServerErrorException('Não foi possível consultar faturas.');
    const addons = addonResult.data;
    const storeCount = stores.error ? null : stores.count;
    const userCount = users.error ? null : users.count;
    const row = sub as Record<string, any> | null;
    const pv = row?.plan_versions;
    const rule = eligibleRevenueRuleV2Schema.parse(
      pv?.eligible_revenue_rule ?? DEFAULT_ELIGIBLE_REVENUE_RULE,
    );
    const competence = toCompetence(new Date(), rule.timezone);
    const bounds = getCompetenceBoundsUtc(competence, rule.timezone);

    const revenuePreview = await loadCompetenceOrdersAndRefunds(this.db, tenantId, bounds, rule)
      .then(({ rows }) => computeDetailedEligibleRevenue(rows, rule))
      .catch(() => null);
    const reconciliationRequired = !revenuePreview || Boolean(
      revenuePreview.exclusionsSummary.unknown_origin ||
      revenuePreview.exclusionsSummary.missing_payment_confirmation_timestamp,
    );

    let invoicePreview: ReturnType<typeof calculateMonthlyInvoice> | null = null;
    if (pv && revenuePreview && !reconciliationRequired && !addonResult.error) {
      const parsedPlan = planVersionSchema.safeParse({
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
      if (parsedPlan.success && parsedPlan.data.billingCycle === 'monthly'
          && !parsedPlan.data.usageRules.some(({ metric }) =>
            metric === 'pix_charges' || (metric === 'stores' && storeCount == null) || (metric === 'users' && userCount == null))) {
        try {
          invoicePreview = calculateMonthlyInvoice({
          tenantId,
          competence,
          plan: parsedPlan.data,
          eligibleRevenueCents: revenuePreview.eligibleCents,
          activeAddOnCodes: (addons ?? []).map((a: any) => a.addon_code),
          usageMetrics: {
            orders: revenuePreview.includedOrderCount,
            stores: storeCount ?? 0,
            users: userCount ?? 0,
          },
          });
        } catch {
          invoicePreview = null;
        }
      }
    }

    const status = (row?.status || 'canceled') as SubscriptionLifecycleStatus;
    const accessLevel = row
      ? resolveSubscriptionAccess({
        status,
        now: new Date(),
        trialEndsAt: row.trial_ends_at ? new Date(row.trial_ends_at) : null,
        graceEndsAt: row.grace_ends_at ? new Date(row.grace_ends_at) : null,
      })
      : 'blocked';

    return {
      subscription: row
        ? {
          id: row.id,
          status,
          accessLevel,
          currentPeriodStart: row.current_period_start,
          currentPeriodEnd: row.current_period_end,
          trialEndsAt: row.trial_ends_at,
          graceEndsAt: row.grace_ends_at,
          suspendedAt: row.suspended_at,
          plan: row.plans,
          planVersion: pv ? { version: pv.version, moduleKeys: pv.module_keys ?? [] } : null,
          scheduledChangeEffectiveAt: row.scheduled_change_effective_at,
          activeAddOns: (addons ?? []).map((addon: any) => ({
            code: addon.addon_code, name: addon.addon_name, monthlyFeeCents: Number(addon.monthly_fee_cents),
          })),
          limits: { ...(pv?.limits ?? {}), ...(row.custom_limits ?? {}) },
          usage: {
            stores: storeCount ?? null,
            users: userCount ?? null,
            ordersCurrentMonth: revenuePreview?.includedOrderCount ?? null,
          },
        }
        : null,
      currentCompetence: {
        competence,
        timezone: rule.timezone,
        totalSalesCents: revenuePreview?.totalSalesCents ?? null,
        eligibleRevenueCents: revenuePreview?.eligibleCents ?? null,
        includedOrderCount: revenuePreview?.includedOrderCount ?? null,
        salesByOrigin: revenuePreview?.salesByOrigin ?? {},
        eligibleByOrigin: revenuePreview?.byOrigin ?? {},
        exclusions: revenuePreview?.exclusionsSummary ?? {},
        reconciliationRequired,
        selectedTier: invoicePreview?.memo.selectedTier ?? null,
        estimatedTotalCents: invoicePreview?.subtotalCents ?? null,
        estimatedLines: invoicePreview?.lines ?? [],
      },
      invoices: (invoiceResult.data ?? []).map((invoice) => ({
        ...invoice,
        payment_instructions: invoice.total_cents > 0 && ['issued', 'pending_payment', 'overdue'].includes(invoice.status)
          ? invoice.payment_instructions : null,
      })),
    };
  }
}

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import {
  canApproveSupportAccess,
  decideSupportAccessSchema,
  isSupportGrantActive,
  platformSupportReplyInputSchema,
  platformSupportUpdateSchema,
  requestSupportAccessSchema,
  type SupportAccessGrant,
} from '@saas/contracts';
import type { PlatformAuthenticatedUser } from '../../core/guards/platform-auth.guard.js';
import { z } from 'zod';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { PlatformAuditService } from './platform-audit.service.js';

@Injectable()
export class PlatformSupportService {
  constructor(
    private readonly supabaseService: SupabaseService,
    private readonly audit: PlatformAuditService,
  ) { }

  private get db() {
    return this.supabaseService.getAdminClient();
  }

  async listTickets(
    actor: PlatformAuthenticatedUser,
    query: {
      status?: string;
      priority?: string;
      tenantId?: string;
      assignedToMe?: boolean;
      search?: string;
      limit?: number;
      offset?: number;
    },
  ) {
    const limit = Math.min(Math.max(Number(query.limit) || 25, 1), 100);
    const offset = Math.max(Number(query.offset) || 0, 0);

    let req = this.db
      .from('support_tickets')
      .select(
        `
        id,
        ticket_number,
        tenant_id,
        store_id,
        assigned_platform_user_id,
        subject,
        category,
        priority,
        status,
        sla_due_at,
        first_responded_at,
        reopened_count,
        created_at,
        updated_at,
        tenants(id, name, slug),
        stores(id, name),
        platform_users!support_tickets_assigned_platform_user_id_fkey(id, full_name, email)
      `,
        { count: 'exact' },
      )
      .order('sla_due_at', { ascending: true })
      .range(offset, offset + limit - 1);

    if (query.status && query.status !== 'all') req = req.eq('status', query.status);
    if (query.priority && query.priority !== 'all') req = req.eq('priority', query.priority);
    if (query.tenantId) req = req.eq('tenant_id', query.tenantId);
    if (query.assignedToMe) req = req.eq('assigned_platform_user_id', actor.platformUserId);
    if (query.search && query.search.trim().length > 0) {
      const term = query.search.trim().replace(/[,%]/g, '');
      req = req.ilike('subject', `%${term}%`);
    }

    const { data, error, count } = await req;
    if (error) {
      throw new InternalServerErrorException('Não foi possível carregar fila de chamados.');
    }

    const nowMs = Date.now();
    const items = (data ?? []).map((t: any) => ({
      ...t,
      isSlaBreached:
        !['resolved', 'closed'].includes(t.status) && Date.parse(t.sla_due_at) < nowMs,
    }));

    return { items, total: count ?? 0, limit, offset };
  }

  async getTicketDetail(ticketId: string) {
    const { data: ticket, error } = await this.db
      .from('support_tickets')
      .select(
        `
        *,
        tenants(id, name, slug),
        stores(id, name),
        platform_users!support_tickets_assigned_platform_user_id_fkey(id, full_name, email, role)
      `,
      )
      .eq('id', ticketId)
      .maybeSingle();

    if (error || !ticket) {
      throw new NotFoundException('Chamado não encontrado.');
    }

    const [{ data: messages }, { data: attachments }, { data: grants }] = await Promise.all([
      this.db
        .from('support_ticket_messages')
        .select('*, platform_users(id, full_name, role)')
        .eq('ticket_id', ticketId)
        .order('created_at', { ascending: true }),
      this.db
        .from('support_ticket_attachments')
        .select('id, message_id, file_name, content_type, size_bytes, uploaded_by_type, created_at')
        .eq('ticket_id', ticketId)
        .order('created_at', { ascending: true }),
      this.db
        .from('support_access_grants')
        .select('*')
        .eq('ticket_id', ticketId)
        .order('created_at', { ascending: false }),
    ]);

    return {
      ticket,
      messages: messages ?? [],
      attachments: attachments ?? [],
      accessGrants: grants ?? [],
    };
  }

  async replyTicket(
    actor: PlatformAuthenticatedUser,
    ticketId: string,
    rawBody: unknown,
    correlationId?: string,
  ) {
    const parsed = platformSupportReplyInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException('Resposta inválida.');
    }

    const { data: ticket, error } = await this.db
      .from('support_tickets')
      .select('id, tenant_id, status, first_responded_at')
      .eq('id', ticketId)
      .maybeSingle();

    if (error || !ticket) {
      throw new NotFoundException('Chamado não encontrado.');
    }

    const { data: msg, error: msgErr } = await this.db
      .from('support_ticket_messages')
      .insert({
        ticket_id: ticket.id,
        tenant_id: ticket.tenant_id,
        author_type: 'platform_user',
        author_user_id: actor.userId,
        author_platform_user_id: actor.platformUserId,
        visibility: parsed.data.visibility,
        body: parsed.data.body,
      })
      .select('*')
      .single();

    if (msgErr || !msg) {
      throw new InternalServerErrorException('Falha ao registrar resposta no chamado.');
    }

    const patch: Record<string, unknown> = {};
    if (parsed.data.visibility === 'public' && !ticket.first_responded_at) {
      patch.first_responded_at = new Date().toISOString();
    }
    if (parsed.data.nextStatus) {
      patch.status = parsed.data.nextStatus;
      if (parsed.data.nextStatus === 'resolved') patch.resolved_at = new Date().toISOString();
      if (parsed.data.nextStatus === 'closed') patch.closed_at = new Date().toISOString();
    } else if (parsed.data.visibility === 'public' && ticket.status === 'open') {
      patch.status = 'waiting_customer';
    }

    if (Object.keys(patch).length > 0) {
      await this.db.from('support_tickets').update(patch).eq('id', ticket.id);
    }

    await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action:
        parsed.data.visibility === 'internal_note'
          ? 'SUPPORT_TICKET_INTERNAL_NOTE_ADDED'
          : 'SUPPORT_TICKET_REPLIED',
      entityType: 'support_tickets',
      entityId: ticket.id,
      tenantId: ticket.tenant_id,
      correlationId,
      afterState: { visibility: parsed.data.visibility, nextStatus: patch.status ?? ticket.status },
    });

    return msg;
  }

  async updateTicket(
    actor: PlatformAuthenticatedUser,
    ticketId: string,
    rawBody: unknown,
    correlationId?: string,
  ) {
    const parsed = platformSupportUpdateSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException('Atualização de chamado inválida.');
    }

    const { data: ticket } = await this.db
      .from('support_tickets')
      .select('*')
      .eq('id', ticketId)
      .maybeSingle();

    if (!ticket) {
      throw new NotFoundException('Chamado não encontrado.');
    }

    const patch: Record<string, unknown> = {};
    if (parsed.data.status !== undefined) {
      patch.status = parsed.data.status;
      if (parsed.data.status === 'resolved') patch.resolved_at = new Date().toISOString();
      if (parsed.data.status === 'closed') patch.closed_at = new Date().toISOString();
    }
    if (parsed.data.priority !== undefined) patch.priority = parsed.data.priority;
    if (parsed.data.assignedPlatformUserId !== undefined) {
      patch.assigned_platform_user_id = parsed.data.assignedPlatformUserId;
    }

    const { data: updated, error } = await this.db
      .from('support_tickets')
      .update(patch)
      .eq('id', ticketId)
      .select('*')
      .single();

    if (error || !updated) {
      throw new InternalServerErrorException('Falha ao atualizar chamado.');
    }

    await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'SUPPORT_TICKET_UPDATED',
      entityType: 'support_tickets',
      entityId: ticketId,
      tenantId: ticket.tenant_id,
      correlationId,
      reason: parsed.data.reason ?? null,
      beforeState: {
        status: ticket.status,
        priority: ticket.priority,
        assignedPlatformUserId: ticket.assigned_platform_user_id,
      },
      afterState: {
        status: updated.status,
        priority: updated.priority,
        assignedPlatformUserId: updated.assigned_platform_user_id,
      },
    });

    return updated;
  }

  async getAttachmentDownloadUrl(ticketId: string, attachmentId: string) {
    const { data: attachment, error } = await this.db
      .from('support_ticket_attachments')
      .select('id, storage_path, file_name, content_type, size_bytes')
      .eq('id', attachmentId)
      .eq('ticket_id', ticketId)
      .maybeSingle();

    if (error || !attachment) {
      throw new NotFoundException('Anexo não encontrado.');
    }

    const { data, error: signErr } = await this.db.storage
      .from('support-attachments')
      .createSignedUrl(attachment.storage_path, 300);

    if (signErr || !data?.signedUrl) {
      throw new InternalServerErrorException('Não foi possível gerar URL do anexo.');
    }

    return {
      url: data.signedUrl,
      expiresInSeconds: 300,
      fileName: attachment.file_name,
      contentType: attachment.content_type,
      sizeBytes: attachment.size_bytes,
    };
  }

  /* ------------------------------------------------------------------------ */
  /* Acesso Temporário Excepcional a Tenant (Read-Only + Aprovação Dual)      */
  /* ------------------------------------------------------------------------ */

  async requestSupportAccess(
    actor: PlatformAuthenticatedUser,
    rawBody: unknown,
    correlationId?: string,
  ) {
    const parsed = requestSupportAccessSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Solicitação de acesso temporário inválida',
        errors: parsed.error.flatten().fieldErrors,
      });
    }

    const { data: tenant } = await this.db
      .from('tenants')
      .select('id')
      .eq('id', parsed.data.tenantId)
      .maybeSingle();
    if (!tenant) {
      throw new NotFoundException('Tenant não encontrado.');
    }

    if (parsed.data.storeId) {
      const { data: store } = await this.db
        .from('stores')
        .select('id')
        .eq('id', parsed.data.storeId)
        .eq('tenant_id', parsed.data.tenantId)
        .maybeSingle();
      if (!store) {
        throw new BadRequestException('Loja informada não pertence ao tenant.');
      }
    }

    const { data: grant, error } = await this.db
      .from('support_access_grants')
      .insert({
        tenant_id: parsed.data.tenantId,
        store_id: parsed.data.storeId ?? null,
        ticket_id: parsed.data.ticketId ?? null,
        requested_by_platform_user_id: actor.platformUserId,
        scope: 'read_only',
        reason: parsed.data.reason,
        duration_minutes: parsed.data.durationMinutes,
        status: 'pending',
      })
      .select('*')
      .single();

    if (error || !grant) {
      throw new InternalServerErrorException('Falha ao registrar solicitação de acesso temporário.');
    }

    await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'SUPPORT_ACCESS_REQUESTED',
      entityType: 'support_access_grants',
      entityId: grant.id,
      tenantId: grant.tenant_id,
      storeId: grant.store_id,
      correlationId,
      reason: grant.reason,
      afterState: { scope: grant.scope, durationMinutes: grant.duration_minutes, status: 'pending' },
    });

    return grant;
  }

  async listSupportAccessGrants(query: { status?: string; tenantId?: string }) {
    let req = this.db
      .from('support_access_grants')
      .select(
        `
        *,
        tenants(id, name, slug),
        requester:platform_users!support_access_grants_requested_by_platform_user_id_fkey(id, full_name, email, role),
        approver:platform_users!support_access_grants_approved_by_platform_user_id_fkey(id, full_name, email, role)
      `,
      )
      .order('created_at', { ascending: false })
      .limit(100);

    if (query.status && query.status !== 'all') req = req.eq('status', query.status);
    if (query.tenantId) req = req.eq('tenant_id', query.tenantId);

    const { data, error } = await req;
    if (error) {
      throw new InternalServerErrorException('Falha ao listar solicitações de acesso temporário.');
    }

    return data ?? [];
  }

  async decideSupportAccess(
    actor: PlatformAuthenticatedUser,
    grantId: string,
    rawBody: unknown,
    correlationId?: string,
  ) {
    const parsed = decideSupportAccessSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'Decisão de acesso inválida',
        errors: parsed.error.flatten().fieldErrors,
      });
    }

    const { data: grant, error } = await this.db
      .from('support_access_grants')
      .select('*')
      .eq('id', grantId)
      .maybeSingle();

    if (error || !grant) {
      throw new NotFoundException('Solicitação de acesso temporário não encontrada.');
    }

    if (
      !canApproveSupportAccess({
        approverRole: actor.role,
        approverUserId: actor.platformUserId,
        requesterUserId: grant.requested_by_platform_user_id,
      })
    ) {
      throw new ForbiddenException(
        'Segregação de funções: quem solicita não pode aprovar e apenas platform_owner pode decidir.',
      );
    }

    if (parsed.data.decision === 'reject') {
      if (grant.status !== 'pending') {
        throw new ConflictException('Apenas solicitações pendentes podem ser rejeitadas.');
      }
      const { data: rejected, error: rejErr } = await this.db
        .from('support_access_grants')
        .update({
          status: 'rejected',
          rejected_by_platform_user_id: actor.platformUserId,
          rejected_at: new Date().toISOString(),
          rejection_reason: parsed.data.rejectionReason,
        })
        .eq('id', grantId)
        .select('*')
        .single();
      if (rejErr || !rejected) throw new InternalServerErrorException('Falha ao rejeitar acesso.');

      await this.audit.record({
        actorPlatformUserId: actor.platformUserId,
        actorUserId: actor.userId,
        actorRole: actor.role,
        action: 'SUPPORT_ACCESS_REJECTED',
        entityType: 'support_access_grants',
        entityId: grantId,
        tenantId: grant.tenant_id,
        correlationId,
        reason: parsed.data.rejectionReason,
      });
      return rejected;
    }

    const { data: approved, error: appErr } = await this.db.rpc(
      'approve_support_access_grant_atomic',
      {
        p_grant_id: grantId,
        p_approver_platform_user_id: actor.platformUserId,
        p_duration_minutes: parsed.data.durationMinutes ?? null,
      },
    );

    if (appErr) {
      if (appErr.message?.includes('support_access_self_approval_forbidden')) {
        throw new ForbiddenException('Autoaprovação de acesso temporário é proibida.');
      }
      if (appErr.message?.includes('support_access_grant_not_pending')) {
        throw new ConflictException('Esta solicitação não está mais pendente.');
      }
      throw new InternalServerErrorException('Falha ao aprovar acesso temporário.');
    }

    await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'SUPPORT_ACCESS_APPROVED',
      entityType: 'support_access_grants',
      entityId: grantId,
      tenantId: grant.tenant_id,
      storeId: grant.store_id,
      correlationId,
      reason: grant.reason,
      afterState: approved,
    });

    return approved;
  }

  async revokeSupportAccess(
    actor: PlatformAuthenticatedUser,
    grantId: string,
    reason: string,
    correlationId?: string,
  ) {
    const { data: grant } = await this.db
      .from('support_access_grants')
      .select('*')
      .eq('id', grantId)
      .maybeSingle();

    if (!grant) throw new NotFoundException('Concessão não encontrada.');

    const { data: updated, error } = await this.db
      .from('support_access_grants')
      .update({
        status: 'revoked',
        revoked_at: new Date().toISOString(),
        revoked_by_platform_user_id: actor.platformUserId,
      })
      .eq('id', grantId)
      .select('*')
      .single();

    if (error || !updated) throw new InternalServerErrorException('Falha ao revogar concessão.');

    await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'SUPPORT_ACCESS_REVOKED',
      entityType: 'support_access_grants',
      entityId: grantId,
      tenantId: grant.tenant_id,
      correlationId,
      reason: reason || 'Revogação manual de acesso temporário',
    });

    return updated;
  }

  /**
   * Explicit owner inspection: no grant, tenant impersonation, session elevation,
   * or writes to tenant-owned data. Every read requires AAL2 and durable audit.
   */
  async inspectTenantAsOwner(
    actor: PlatformAuthenticatedUser,
    tenantId: string,
    rawBody: unknown,
    correlationId?: string,
  ) {
    if (actor.role !== 'platform_owner' || actor.aal !== 'aal2') {
      throw new ForbiddenException('Inspeção direta exige platform_owner com MFA AAL2.');
    }

    const payload = rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody)
      ? rawBody as Record<string, unknown>
      : {};
    const reason = typeof payload.reason === 'string' ? payload.reason.trim() : '';
    if (reason.length < 10 || reason.length > 500) {
      throw new BadRequestException('Inspeção direta exige justificativa de 10 a 500 caracteres.');
    }

    const { data: tenant, error: tenantError } = await this.db
      .from('tenants')
      .select('id')
      .eq('id', tenantId)
      .maybeSingle();
    if (tenantError) throw new InternalServerErrorException('Falha ao validar tenant.');
    if (!tenant) throw new NotFoundException('Tenant não encontrado.');

    const [storesResult, ordersResult] = await Promise.all([
      this.db.from('stores')
        .select('id, name, slug, status')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: true })
        .limit(100),
      this.db.from('orders')
        .select('id, store_id, order_number, source, operational_status, payment_status, created_at')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .limit(20),
    ]);
    if (storesResult.error || ordersResult.error) {
      throw new InternalServerErrorException('Falha ao consultar dados escopados do tenant.');
    }
    const stores = storesResult.data ?? [];
    const recentOrders = ordersResult.data ?? [];

    const audit = await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'PLATFORM_OWNER_TENANT_READ_INSPECTED',
      entityType: 'tenants',
      entityId: tenantId,
      tenantId,
      correlationId,
      reason,
      afterState: {
        scope: 'read_only',
        mode: 'owner_direct',
        storesReturned: stores.length,
        ordersReturned: recentOrders.length,
      },
    });
    if (!audit.recorded) {
      throw new InternalServerErrorException('Falha ao registrar auditoria da inspeção.');
    }
    return {
      mode: 'owner_direct' as const,
      scope: 'read_only' as const,
      tenantId,
      stores,
      recentOrders,
    };
  }


  /**
   * Per-view, tenant-scoped diagnostics for the platform owner.
   * This deliberately does not issue a tenant session, membership, or write grant.
   * Each page of data is separately audited; audit failures block the response.
   */
  async inspectOwnerWorkspace(
    actor: PlatformAuthenticatedUser,
    tenantId: string,
    rawBody: unknown,
    correlationId?: string,
  ) {
    if (actor.role !== 'platform_owner' || actor.aal !== 'aal2') {
      throw new ForbiddenException('Inspeção aprofundada exige platform_owner com MFA AAL2.');
    }

    const payload = z.object({
      reason: z.string().trim().min(10).max(500),
      view: z.enum(['products', 'categories', 'modifiers', 'coupons', 'orders']),
      storeId: z.string().uuid().optional(),
      offset: z.number().int().min(0).max(10_000).default(0),
      limit: z.number().int().min(1).max(50).default(20),
      search: z.string().trim().max(100).default(''),
    }).strict().safeParse(rawBody);

    if (!payload.success) {
      throw new BadRequestException('Parâmetros de inspeção inválidos.');
    }
    const input = payload.data;
    const { data: tenant, error: tenantErr } = await this.db
      .from('tenants')
      .select('id')
      .eq('id', tenantId)
      .maybeSingle();
    if (tenantErr) throw new InternalServerErrorException('Falha ao validar tenant.');
    if (!tenant) throw new NotFoundException('Tenant não encontrado.');

    if (input.storeId) {
      const { data: store, error: storeErr } = await this.db
        .from('stores')
        .select('id')
        .eq('tenant_id', tenantId)
        .eq('id', input.storeId)
        .maybeSingle();
      if (storeErr) throw new InternalServerErrorException('Falha ao validar loja.');
      if (!store) throw new BadRequestException('Loja não pertence ao tenant inspecionado.');
    }

    // Explicit allowlist: never return customer name/phone/address, payment secrets,
    // internal notes, authentication data, or arbitrary tenant-owned columns.
    const views = {
      products: { table: 'catalog_products', columns: 'id,name,category_id,status,position,updated_at' },
      categories: { table: 'catalog_categories', columns: 'id,name,slug,active,position,updated_at' },
      modifiers: { table: 'catalog_modifier_groups', columns: 'id,name,active,min_quantity,max_quantity,free_quantity,updated_at' },
      coupons: { table: 'coupons', columns: 'id,store_id,code,name,discount_type,discount_value,active,updated_at' },
      orders: { table: 'orders', columns: 'id,store_id,order_number,source,operational_status,payment_status,created_at' },
    } as const;
    const definition = views[input.view];
    let request: any = this.db
      .from(definition.table)
      .select(definition.columns)
      .eq('tenant_id', tenantId);

    // Products and categories are tenant-wide; only coupons and orders are store-scoped.
    if (input.storeId && input.view === 'orders') {
      request = request.eq('store_id', input.storeId);
    }
    if (input.storeId && input.view === 'coupons') {
      request = request.or('store_id.eq.' + input.storeId + ',store_id.is.null');
    }
    if (input.view !== 'orders' && input.search) {
      const cleanSearch = input.search.replace(/[\\%_]/g, '');
      if (cleanSearch) {
        request = request.ilike('name', '%' + cleanSearch + '%');
      }
    }

    const sortColumn = input.view === 'orders' ? 'created_at' : 'updated_at';
    const { data: rows, error: rowsErr } = await request
      .order(sortColumn, { ascending: false })
      .range(input.offset, input.offset + input.limit);
    if (rowsErr) {
      throw new InternalServerErrorException('Falha ao consultar área de inspeção.');
    }

    const items = (rows ?? []).slice(0, input.limit);
    const audit = await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'PLATFORM_OWNER_WORKSPACE_READ_INSPECTED',
      entityType: 'tenants',
      entityId: tenantId,
      tenantId,
      storeId: input.storeId ?? null,
      correlationId,
      reason: input.reason,
      afterState: {
        scope: 'read_only',
        view: input.view,
        offset: input.offset,
        limit: input.limit,
        itemsReturned: items.length,
      },
    });
    if (!audit.recorded) {
      throw new InternalServerErrorException('Falha ao registrar auditoria da inspeção.');
    }

    return {
      mode: 'owner_direct' as const,
      scope: 'read_only' as const,
      view: input.view,
      tenantId,
      storeId: input.storeId ?? null,
      items,
      limit: input.limit,
      offset: input.offset,
      hasMore: (rows ?? []).length > input.limit,
    };
  }

  async inspectTenantWithGrant(
    actor: PlatformAuthenticatedUser,
    tenantId: string,
    grantId: string,
    correlationId?: string,
  ) {
    const { data: grant, error } = await this.db
      .from('support_access_grants')
      .select('*')
      .eq('id', grantId)
      .eq('tenant_id', tenantId)
      .eq('requested_by_platform_user_id', actor.platformUserId)
      .maybeSingle();

    if (error || !grant) {
      throw new ForbiddenException('Concessão de acesso temporário inválida para este tenant.');
    }

    const normalized: SupportAccessGrant = {
      id: grant.id,
      tenantId: grant.tenant_id,
      storeId: grant.store_id,
      requestedByPlatformUserId: grant.requested_by_platform_user_id,
      approvedByPlatformUserId: grant.approved_by_platform_user_id,
      scope: 'read_only',
      reason: grant.reason,
      ticketId: grant.ticket_id,
      approvedAt: grant.approved_at ? new Date(grant.approved_at).toISOString() : null,
      expiresAt: grant.expires_at ? new Date(grant.expires_at).toISOString() : new Date(0).toISOString(),
      revokedAt: grant.revoked_at ? new Date(grant.revoked_at).toISOString() : null,
    };

    if (grant.status !== 'approved' || !isSupportGrantActive(normalized, new Date())) {
      throw new ForbiddenException('Acesso temporário expirado, revogado ou não aprovado.');
    }

    let ordersReq = this.db
      .from('orders')
      .select('id, store_id, order_number, source, operational_status, payment_status, created_at')
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false })
      .limit(20);

    if (grant.store_id) {
      ordersReq = ordersReq.eq('store_id', grant.store_id);
    }

    let storesReq = this.db
      .from('stores')
      .select('id, name, slug, status')
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: true });

    if (grant.store_id) {
      storesReq = storesReq.eq('id', grant.store_id);
    }

    const [{ data: stores, error: storesErr }, { data: recentOrders, error: ordersErr }] =
      await Promise.all([storesReq, ordersReq]);

    if (storesErr || ordersErr) {
      throw new InternalServerErrorException('Falha ao consultar dados escopados do tenant.');
    }

    await this.audit.record({
      actorPlatformUserId: actor.platformUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'SUPPORT_ACCESS_READ_INSPECTED',
      entityType: 'tenants',
      entityId: tenantId,
      tenantId,
      storeId: grant.store_id,
      correlationId,
      reason: grant.reason,
      afterState: { grantId: grant.id, scope: 'read_only', ordersReturned: (recentOrders ?? []).length },
    });

    return {
      grant: {
        id: grant.id,
        scope: 'read_only',
        expiresAt: grant.expires_at,
        storeId: grant.store_id,
      },
      stores: stores ?? [],
      recentOrders: recentOrders ?? [],
    };
  }
}

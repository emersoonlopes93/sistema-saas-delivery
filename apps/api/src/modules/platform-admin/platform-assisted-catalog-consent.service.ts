import {
  BadRequestException, ConflictException, ForbiddenException, Injectable,
  InternalServerErrorException, ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  requestAssistedCatalogEditSchema, decideAssistedCatalogEditSchema,
  revokeAssistedCatalogEditSchema,
} from '@saas/contracts';
import type { PlatformAuthenticatedUser } from '../../core/guards/platform-auth.guard.js';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

/**
 * B-stage consent workflow. NO handoff, login impersonation, session token,
 * customer write gateway or catalog mutations are enabled here.
 *
 * Database RPCs must atomically re-validate active approver membership,
 * consent subset, scope and audit. Server checks are only defence in depth.
 */
@Injectable()
export class PlatformAssistedCatalogConsentService {
  constructor(private readonly supabase: SupabaseService) {}
  private get db() { return this.supabase.getAdminClient(); }

  private platformOwner(actor: PlatformAuthenticatedUser): void {
    if (actor.role !== 'platform_owner' || actor.aal !== 'aal2' || !actor.isMfaVerified) {
      throw new ForbiddenException('Solicitação requer platform_owner com MFA AAL2.');
    }
  }

  private tenantApprover(role: string): void {
    if (!['owner', 'admin'].includes(role)) {
      throw new ForbiddenException('Aprovação restrita ao proprietário/administrador do tenant.');
    }
  }

  private correlation(raw: string | undefined): string {
    return raw?.trim().slice(0, 120) || randomUUID();
  }

  private row(value: unknown): Record<string, any> {
    const row = Array.isArray(value) ? value[0] : value;
    if (!row || typeof row !== 'object' || typeof (row as any).request_id !== 'string') {
      throw new InternalServerErrorException('Operação sem confirmação transacional.');
    }
    return row as Record<string, any>;
  }

  private failure(error: any): never {
    if (error?.code === '42501') throw new ForbiddenException('Solicitação não autorizada ou indisponível.');
    if (error?.code === '23505') throw new ConflictException('Chave idempotente já utilizada com dados diferentes.');
    if (error?.code === '22023') throw new BadRequestException('Ações, consentimento ou duração inválidos.');
    if (error?.code === 'PGRST202' || error?.code === '42P01' || error?.code === '42883') {
      throw new ServiceUnavailableException('MVP-15B.3-B ainda não habilitado neste banco.');
    }
    throw new InternalServerErrorException('Falha transacional da assistência. Nenhuma permissão concedida.');
  }

  async request(
    actor: PlatformAuthenticatedUser, rawBody: unknown,
    idempotencyHeader: unknown, correlationId?: string,
  ) {
    this.platformOwner(actor);
    const input = requestAssistedCatalogEditSchema.safeParse(rawBody);
    if (!input.success) throw new BadRequestException('Solicitação assistida inválida.');
    if (typeof idempotencyHeader !== 'string' ||
        !/^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$/.test(idempotencyHeader)) {
      throw new BadRequestException('Header x-idempotency-key (UUID) obrigatório.');
    }
    const data = input.data;
    const { data: result, error } = await this.db.rpc('request_assisted_catalog_edit_atomic', {
      p_actor_platform_user_id: actor.platformUserId,
      p_tenant_id: data.tenantId, p_store_id: data.storeId,
      p_ticket_id: data.ticketId ?? null, p_reason: data.reason,
      p_actions: data.actions, p_duration_minutes: data.durationMinutes,
      p_client_request_id: idempotencyHeader,
      p_correlation_id: this.correlation(correlationId),
    });
    if (error) this.failure(error);
    const row = this.row(result);
    return { id: row.request_id, status: row.request_state, createdAt: row.request_created_at };
  }

  async listForPlatform(actor: PlatformAuthenticatedUser, rawStatus?: string) {
    this.platformOwner(actor);
    const status = this.parseStatus(rawStatus);
    let q = this.db.from('support_assistance_edit_requests')
      .select('id,tenant_id,store_id,ticket_id,impact_scope,requested_actions,requested_duration_minutes,reason,status,approved_actions,approved_duration_minutes,tenant_shared_catalog_impact_acknowledged,created_at,approved_at,expires_at,revoked_at')
      .eq('requested_by_platform_user_id', actor.platformUserId)
      .order('created_at', { ascending: false }).limit(50);
    if (status) q = q.eq('status', status);
    const { data, error } = await q;
    if (error) this.failure(error);
    return { items: data ?? [] };
  }

  private parseStatus(raw?: string) {
    if (!raw) return undefined;
    if (!['pending','approved','rejected','revoked','expired'].includes(raw)) {
      throw new BadRequestException('Filtro de status inválido.');
    }
    return raw;
  }

  async listForTenant(tenantId: string, role: string, rawStatus?: string) {
    this.tenantApprover(role);
    const status = this.parseStatus(rawStatus);
    let q = this.db.from('support_assistance_edit_requests')
      .select('id,tenant_id,store_id,ticket_id,impact_scope,requested_actions,requested_duration_minutes,reason,status,approved_actions,approved_duration_minutes,tenant_shared_catalog_impact_acknowledged,created_at,approved_at,expires_at,revoked_at')
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false }).limit(50);
    if (status) q = q.eq('status', status);
    const { data, error } = await q;
    if (error) this.failure(error);
    return { items: data ?? [] };
  }

  async decide(
    tenantId: string, tenantUserId: string, role: string, requestId: string,
    rawBody: unknown, correlationId?: string,
  ) {
    this.tenantApprover(role);
    const parsed = decideAssistedCatalogEditSchema.safeParse(rawBody);
    if (!parsed.success) throw new BadRequestException('Decisão de assistência inválida.');
    const decision = parsed.data;
    const { data, error } = await this.db.rpc('decide_assisted_catalog_edit_atomic', {
      p_request_id: requestId,
      p_tenant_id: tenantId, p_actor_user_id: tenantUserId,
      p_decision: decision.decision,
      p_approved_actions: decision.decision === 'approve' ? decision.approvedActions : null,
      p_duration_minutes: decision.decision === 'approve'
        ? (decision.durationMinutes ?? null) : null,
      p_acknowledged: decision.decision === 'approve' ? true : null,
      p_reason: decision.reason ?? null,
      p_correlation_id: this.correlation(correlationId),
    });
    if (error) this.failure(error);
    const row = this.row(data);
    return { id: row.request_id, status: row.request_state, decidedAt: row.decision_timestamp, expiresAt: row.grant_expires_at };
  }

  async revoke(
    tenantId: string, tenantUserId: string, role: string, requestId: string,
    rawBody: unknown, correlationId?: string,
  ) {
    this.tenantApprover(role);
    const parsed = revokeAssistedCatalogEditSchema.safeParse(rawBody);
    if (!parsed.success) throw new BadRequestException('Justificativa de revogação inválida.');
    const { data, error } = await this.db.rpc('revoke_assisted_catalog_edit_atomic', {
      p_request_id: requestId, p_tenant_id: tenantId,
      p_actor_user_id: tenantUserId, p_reason: parsed.data.reason,
      p_correlation_id: this.correlation(correlationId),
    });
    if (error) this.failure(error);
    if (data !== true) throw new InternalServerErrorException('Revogação não confirmada.');
    return { revoked: true };
  }
}

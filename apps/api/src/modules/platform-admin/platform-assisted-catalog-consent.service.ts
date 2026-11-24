import {
  BadRequestException, ConflictException, ForbiddenException, Injectable,
  InternalServerErrorException, ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  requestAssistedCatalogEditSchema, decideAssistedCatalogEditSchema,
  revokeAssistedCatalogEditSchema, type AssistedCatalogEditAction,
} from '@saas/contracts';
import type { PlatformAuthenticatedUser } from '../../core/guards/platform-auth.guard.js';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

const EDIT_SECRET_FORMAT = /^[A-Za-z0-9_-]{43}$/;
function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}
function generateOpaqueSecret(): string {
  return randomBytes(32).toString('base64url');
}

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

  private assertEditEnabled(): void {
    if (process.env.ASSISTED_CATALOG_EDIT_ENABLED !== 'true') {
      throw new ForbiddenException('Edição assistida de catálogo desabilitada neste ambiente.');
    }
  }

  async openSession(actor: PlatformAuthenticatedUser, requestId: string, correlationId?: string) {
    this.assertEditEnabled();
    this.platformOwner(actor);
    const handoffCode = generateOpaqueSecret();
    const { data, error } = await this.db.rpc('open_assisted_catalog_edit_session_atomic', {
      p_request_id: requestId,
      p_actor_platform_user_id: actor.platformUserId,
      p_handoff_hash: sha256Hex(handoffCode),
      p_correlation_id: this.correlation(correlationId),
    });
    if (error) this.failure(error);
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row.session_id !== 'string') {
      throw new InternalServerErrorException('Sessão de edição não confirmada.');
    }
    return {
      sessionId: row.session_id,
      handoffCode,
      handoffExpiresAt: row.handoff_expires_at,
      expiresAt: row.session_expires_at,
      grantedActions: row.granted_actions ?? [],
    };
  }

  async revokeSessionByOwner(
    actor: PlatformAuthenticatedUser, sessionId: string, rawBody: unknown, correlationId?: string,
  ) {
    this.platformOwner(actor);
    const parsed = revokeAssistedCatalogEditSchema.safeParse(rawBody);
    if (!parsed.success) throw new BadRequestException('Justificativa de encerramento inválida.');
    const { data, error } = await this.db.rpc('revoke_assisted_catalog_edit_session_atomic', {
      p_session_id: sessionId,
      p_session_token_hash: null,
      p_actor_platform_user_id: actor.platformUserId,
      p_reason: parsed.data.reason,
      p_correlation_id: this.correlation(correlationId),
    });
    if (error) this.failure(error);
    if (data !== true) throw new InternalServerErrorException('Encerramento de sessão não confirmado.');
    return { revoked: true };
  }

  async listAuditForPlatform(actor: PlatformAuthenticatedUser, requestId: string) {
    this.platformOwner(actor);
    const { data: reqRow, error: reqErr } = await this.db
      .from('support_assistance_edit_requests')
      .select('id')
      .eq('id', requestId)
      .eq('requested_by_platform_user_id', actor.platformUserId)
      .maybeSingle();
    if (reqErr) this.failure(reqErr);
    if (!reqRow) throw new ForbiddenException('Solicitação não pertence ao operador.');
    const { data, error } = await this.db
      .from('support_assistance_edit_audit')
      .select('id,session_id,request_id,tenant_id,store_id,actor_platform_user_id,approved_by_tenant_user_id,action_code,resource_type,resource_id,before_state,after_state,correlation_id,created_at')
      .eq('request_id', requestId)
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) this.failure(error);
    return { items: data ?? [] };
  }

  async listAuditForTenant(tenantId: string, role: string, requestId: string) {
    this.tenantApprover(role);
    const { data: reqRow, error: reqErr } = await this.db
      .from('support_assistance_edit_requests')
      .select('id')
      .eq('id', requestId)
      .eq('tenant_id', tenantId)
      .maybeSingle();
    if (reqErr) this.failure(reqErr);
    if (!reqRow) throw new ForbiddenException('Solicitação não pertence ao estabelecimento.');
    const { data, error } = await this.db
      .from('support_assistance_edit_audit')
      .select('id,session_id,request_id,tenant_id,store_id,actor_platform_user_id,approved_by_tenant_user_id,action_code,resource_type,resource_id,before_state,after_state,correlation_id,created_at')
      .eq('request_id', requestId)
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) this.failure(error);
    return { items: data ?? [] };
  }

  async exchangeEditHandoff(handoffCode: string, correlationId?: string) {
    this.assertEditEnabled();
    if (typeof handoffCode !== 'string' || !EDIT_SECRET_FORMAT.test(handoffCode)) {
      throw new BadRequestException('Código de handoff inválido.');
    }
    const sessionToken = generateOpaqueSecret();
    const { data, error } = await this.db.rpc('exchange_assisted_catalog_edit_handoff_atomic', {
      p_handoff_hash: sha256Hex(handoffCode),
      p_session_token_hash: sha256Hex(sessionToken),
      p_correlation_id: this.correlation(correlationId),
    });
    if (error) this.failure(error);
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row.session_id !== 'string') {
      throw new UnauthorizedException('Handoff de edição expirado ou já consumido.');
    }
    return {
      sessionToken,
      sessionId: row.session_id,
      requestId: row.request_id,
      tenantId: row.tenant_id,
      storeId: row.store_id,
      grantedActions: row.granted_actions ?? [],
      expiresAt: row.expires_at,
    };
  }

  async authorizeEditSession(
    sessionToken: string,
    requiredAction: AssistedCatalogEditAction | null,
    correlationId?: string,
  ) {
    this.assertEditEnabled();
    if (typeof sessionToken !== 'string' || !EDIT_SECRET_FORMAT.test(sessionToken)) {
      throw new UnauthorizedException('Credencial de edição assistida inválida.');
    }
    const { data, error } = await this.db.rpc('authorize_assisted_catalog_edit_atomic', {
      p_session_token_hash: sha256Hex(sessionToken),
      p_required_action: requiredAction,
      p_correlation_id: this.correlation(correlationId),
    });
    if (error) {
      if (error.code === '42501') {
        const msg = String(error.message || '');
        if (msg.includes('assisted_edit_action_not_consented')) {
          throw new ForbiddenException('Operação fora do consentimento aprovado pelo lojista.');
        }
        throw new UnauthorizedException('Sessão de edição assistida expirada, revogada ou não autorizada.');
      }
      this.failure(error);
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row.session_id !== 'string') {
      throw new UnauthorizedException('Sessão de edição assistida indisponível.');
    }
    return {
      sessionId: row.session_id as string,
      requestId: row.request_id as string,
      tenantId: row.tenant_id as string,
      tenantName: row.tenant_name as string,
      tenantSlug: row.tenant_slug as string,
      storeId: row.store_id as string,
      actorPlatformUserId: row.actor_platform_user_id as string,
      approvedByTenantUserId: row.approved_by_tenant_user_id as string,
      grantedActions: (row.granted_actions ?? []) as AssistedCatalogEditAction[],
      expiresAt: row.expires_at as string,
    };
  }

  async exitEditSession(sessionToken: string, correlationId?: string) {
    if (typeof sessionToken !== 'string' || !EDIT_SECRET_FORMAT.test(sessionToken)) {
      throw new UnauthorizedException('Credencial de edição assistida inválida.');
    }
    const { data, error } = await this.db.rpc('revoke_assisted_catalog_edit_session_atomic', {
      p_session_id: null,
      p_session_token_hash: sha256Hex(sessionToken),
      p_actor_platform_user_id: null,
      p_reason: 'Sessão de edição encerrada pelo painel',
      p_correlation_id: this.correlation(correlationId),
    });
    if (error) {
      if (error.code === '42501') throw new UnauthorizedException('Sessão de edição assistida já encerrada.');
      this.failure(error);
    }
    if (data !== true) throw new InternalServerErrorException('Falha ao encerrar sessão de edição.');
    return { revoked: true };
  }

  async recordEditAudit(
    sessionId: string,
    actionCode: AssistedCatalogEditAction,
    resourceType: string,
    resourceId: string,
    beforeState: Record<string, unknown> | null,
    afterState: Record<string, unknown> | null,
    correlationId?: string,
  ): Promise<string> {
    const { data, error } = await this.db.rpc('record_assisted_catalog_edit_audit_atomic', {
      p_session_id: sessionId,
      p_action_code: actionCode,
      p_resource_type: resourceType,
      p_resource_id: resourceId,
      p_before_state: beforeState,
      p_after_state: afterState,
      p_correlation_id: this.correlation(correlationId),
    });
    if (error || typeof data !== 'string') {
      throw new InternalServerErrorException('Falha na auditoria transacional da edição assistida.');
    }
    return data;
  }
}

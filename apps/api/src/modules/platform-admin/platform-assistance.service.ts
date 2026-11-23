import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import * as crypto from 'node:crypto';
import { z } from 'zod';
import type { PlatformAuthenticatedUser } from '../../core/guards/platform-auth.guard.js';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

const SECRET_FORMAT = /^[A-Za-z0-9_-]{43}$/;
const sessionCreationSchema = z.object({
  tenantId: z.string().uuid(),
  storeId: z.string().uuid().optional(),
  reason: z.string().trim().min(10).max(500),
}).strict();
const handoffExchangeSchema = z.object({
  handoffCode: z.string().regex(SECRET_FORMAT),
}).strict();
const revokeSchema = z.object({
  reason: z.string().trim().min(5).max(500),
}).strict();

function hashSecret(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function newSecret(): string {
  return crypto.randomBytes(32).toString('base64url');
}

function getRpcRow(data: unknown): Record<string, any> | null {
  if (Array.isArray(data)) {
    const item = data[0];
    return item && typeof item === 'object' ? item : null;
  }
  return data && typeof data === 'object' ? data as Record<string, any> : null;
}

@Injectable()
export class PlatformAssistanceService {
  constructor(private readonly supabaseService: SupabaseService) {}

  private get db() {
    return this.supabaseService.getAdminClient();
  }

  /**
   * Gateway-only endpoints require a separate server-side credential.
   * Never pass this value to a browser, NEXT_PUBLIC_* variable, cookie or URL.
   * If the gateway is not configured, the endpoints remain unavailable.
   */
  verifyGatewaySecret(headerValue: unknown): void {
    const expected = process.env.ASSISTANCE_GATEWAY_SECRET;
    if (!expected || expected.length < 32) {
      throw new ServiceUnavailableException('Gateway de assistência não configurado.');
    }
    if (typeof headerValue !== 'string') {
      throw new ForbiddenException('Acesso reservado ao gateway autenticado.');
    }
    const submitted = Buffer.from(headerValue, 'utf8');
    const configured = Buffer.from(expected, 'utf8');
    if (submitted.length !== configured.length ||
        !crypto.timingSafeEqual(submitted, configured)) {
      throw new ForbiddenException('Acesso reservado ao gateway autenticado.');
    }
  }

  private correlationId(value?: string): string {
    return value?.trim().slice(0, 120) || crypto.randomUUID();
  }

  async startOwnerReadOnly(
    actor: PlatformAuthenticatedUser,
    rawInput: unknown,
    correlationId?: string,
  ) {
    if (actor.role !== 'platform_owner' || actor.aal !== 'aal2') {
      throw new ForbiddenException('Abertura exige platform_owner com MFA AAL2.');
    }
    const parsed = sessionCreationSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new BadRequestException('Dados de acesso assistido inválidos.');
    }

    const handoffCode = newSecret();
    const { data, error } = await this.db.rpc('start_platform_assisted_session_atomic', {
      p_actor_platform_user_id: actor.platformUserId,
      p_tenant_id: parsed.data.tenantId,
      p_store_id: parsed.data.storeId ?? null,
      p_reason: parsed.data.reason,
      p_handoff_hash: hashSecret(handoffCode),
      p_correlation_id: this.correlationId(correlationId),
    });
    if (error) {
      if (error.code === '42501') {
        throw new ForbiddenException('Estabelecimento ou operador não autorizado para assistência.');
      }
      throw new InternalServerErrorException('Falha ao registrar sessão assistida auditada.');
    }

    const row = getRpcRow(data);
    if (!row?.session_id || !row?.handoff_expires_at || !row?.session_expires_at) {
      throw new InternalServerErrorException('Sessão assistida sem confirmação transacional.');
    }
    return {
      sessionId: row.session_id as string,
      handoffCode,
      handoffExpiresAt: row.handoff_expires_at as string,
      expiresAt: row.session_expires_at as string,
      scope: 'read_only' as const,
      tenantId: parsed.data.tenantId,
      storeId: parsed.data.storeId ?? null,
    };
  }

  /** Called by merchant-web's server (never browser JavaScript) using one-time handoff. */
  async exchangeFromGateway(rawInput: unknown, correlationId?: string) {
    const parsed = handoffExchangeSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new BadRequestException('Código de acesso inválido.');
    }

    const sessionToken = newSecret();
    const { data, error } = await this.db.rpc('exchange_platform_assisted_handoff_atomic', {
      p_handoff_hash: hashSecret(parsed.data.handoffCode),
      p_session_token_hash: hashSecret(sessionToken),
      p_correlation_id: this.correlationId(correlationId),
    });
    if (error) {
      if (error.code === '42501') {
        throw new ForbiddenException('Código expirado, revogado ou já utilizado.');
      }
      throw new InternalServerErrorException('Falha na ativação auditada do acesso.');
    }
    const row = getRpcRow(data);
    if (!row?.session_id || !row?.expires_at) {
      throw new InternalServerErrorException('Ativação sem confirmação transacional.');
    }
    return {
      sessionToken,
      sessionId: row.session_id as string,
      tenantId: row.tenant_id as string,
      storeId: (row.store_id as string | null) ?? null,
      expiresAt: row.expires_at as string,
      scope: 'read_only' as const,
    };
  }

  /** Introspection only: this does NOT authorize direct tenant API requests. */
  async contextFromGateway(sessionToken: string, correlationId?: string) {
    if (!SECRET_FORMAT.test(sessionToken)) {
      throw new UnauthorizedException('Sessão assistida inválida.');
    }
    const { data, error } = await this.db.rpc('validate_platform_assisted_session_atomic', {
      p_session_token_hash: hashSecret(sessionToken),
      p_correlation_id: this.correlationId(correlationId),
    });
    if (error) {
      if (error.code === '42501') {
        throw new UnauthorizedException('Sessão assistida expirada ou revogada.');
      }
      throw new InternalServerErrorException('Falha ao validar sessão assistida.');
    }
    const row = getRpcRow(data);
    if (!row?.session_id || !row?.tenant_id || !row?.actor_platform_user_id) {
      throw new UnauthorizedException('Sessão assistida não encontrada.');
    }
    return {
      sessionId: row.session_id as string,
      tenantId: row.tenant_id as string,
      tenantName: row.tenant_name as string,
      tenantSlug: row.tenant_slug as string,
      storeId: (row.store_id as string | null) ?? null,
      actorPlatformUserId: row.actor_platform_user_id as string,
      scope: 'read_only' as const,
      expiresAt: row.expires_at as string,
    };
  }

  async revokeByOwner(
    actor: PlatformAuthenticatedUser,
    sessionId: string,
    rawBody: unknown,
    correlationId?: string,
  ) {
    if (actor.role !== 'platform_owner' || actor.aal !== 'aal2') {
      throw new ForbiddenException('Revogação exige platform_owner com MFA AAL2.');
    }
    const parsed = revokeSchema.safeParse(rawBody);
    if (!parsed.success) throw new BadRequestException('Justificativa de encerramento inválida.');

    const { data, error } = await this.db.rpc(
      'revoke_platform_assisted_session_by_owner_atomic',
      {
        p_session_id: sessionId,
        p_actor_platform_user_id: actor.platformUserId,
        p_reason: parsed.data.reason,
        p_correlation_id: this.correlationId(correlationId),
      },
    );
    if (error) {
      if (error.code === '42501') {
        throw new ForbiddenException('Sessão não encontrada para este operador.');
      }
      throw new InternalServerErrorException('Falha ao revogar acesso auditado.');
    }
    if (data !== true) throw new InternalServerErrorException('Revogação não confirmada.');
    return { revoked: true };
  }

  async exitFromGateway(sessionToken: string, correlationId?: string) {
    if (!SECRET_FORMAT.test(sessionToken)) {
      throw new UnauthorizedException('Sessão assistida inválida.');
    }
    const { data, error } = await this.db.rpc('revoke_platform_assisted_session_by_token_atomic', {
      p_session_token_hash: hashSecret(sessionToken),
      p_correlation_id: this.correlationId(correlationId),
    });
    if (error) {
      if (error.code === '42501') {
        throw new UnauthorizedException('Sessão assistida expirada ou já encerrada.');
      }
      throw new InternalServerErrorException('Falha ao encerrar sessão assistida.');
    }
    if (data !== true) throw new InternalServerErrorException('Encerramento não confirmado.');
    return { revoked: true };
  }
}

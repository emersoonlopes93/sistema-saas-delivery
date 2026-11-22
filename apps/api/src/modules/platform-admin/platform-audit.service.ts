import { Injectable, Logger } from '@nestjs/common';
import * as crypto from 'node:crypto';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

const SENSITIVE_KEYS = new Set([
  'password',
  'token',
  'access_token',
  'refresh_token',
  'secret',
  'authorization',
  'cookie',
  'api_key',
  'client_secret',
  'webhook_secret',
  'token_hash',
  'oauth_access_token_enc',
  'oauth_refresh_token_enc',
]);

export function sanitizeAuditState(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return null;
  if (depth > 5) return '[TRUNCATED]';
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeAuditState(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeAuditState(v, depth + 1);
      }
    }
    return out;
  }
  if (typeof value === 'string' && value.length > 1000) {
    return `${value.slice(0, 1000)}…`;
  }
  return value;
}

@Injectable()
export class PlatformAuditService {
  private readonly logger = new Logger(PlatformAuditService.name);

  constructor(private readonly supabaseService: SupabaseService) {}

  async record(input: {
    actorPlatformUserId?: string | null;
    actorUserId?: string | null;
    actorRole?: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    tenantId?: string | null;
    storeId?: string | null;
    correlationId?: string | null;
    reason?: string | null;
    beforeState?: unknown;
    afterState?: unknown;
    ipAddress?: string | null;
  }): Promise<{ recorded: boolean; correlationId: string }> {
    const correlationId = input.correlationId?.trim() || crypto.randomUUID();
    try {
      const admin = this.supabaseService.getAdminClient();
      const { error } = await admin.from('platform_audit_logs').insert({
        actor_platform_user_id: input.actorPlatformUserId ?? null,
        actor_user_id: input.actorUserId ?? null,
        actor_role: input.actorRole ?? null,
        action: input.action,
        entity_type: input.entityType,
        entity_id: input.entityId ?? null,
        tenant_id: input.tenantId ?? null,
        store_id: input.storeId ?? null,
        correlation_id: correlationId,
        reason: input.reason ?? null,
        before_state: input.beforeState !== undefined ? sanitizeAuditState(input.beforeState) : null,
        after_state: input.afterState !== undefined ? sanitizeAuditState(input.afterState) : null,
        ip_address: input.ipAddress ?? null,
      });

      if (error) {
        this.logger.error(`Falha ao gravar auditoria ${input.action}: ${error.code ?? error.message}`);
        return { recorded: false, correlationId };
      }
      return { recorded: true, correlationId };
    } catch (err) {
      this.logger.error(`Exceção ao gravar auditoria ${input.action}: ${(err as Error).message}`);
      return { recorded: false, correlationId };
    }
  }
}

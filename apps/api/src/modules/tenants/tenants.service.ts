import {
  ConflictException,
  Injectable,
  NotFoundException,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import type { UpdateTenantInput } from '@saas/contracts';
import { buildAuditDiff, versionMatches, type AuditResult } from '../settings-audit.js';

const TENANT_COLUMNS = 'id, name, slug, document, status, created_at, updated_at';
export const TENANT_CONFLICT_MESSAGE =
  'A empresa foi alterada por outro operador. Atualize e tente novamente.';

@Injectable()
export class TenantsService {
  private readonly logger = new Logger(TenantsService.name);

  constructor(private readonly supabaseService: SupabaseService) {}

  async getDetails(tenantId: string) {
    const admin = this.supabaseService.getAdminClient();

    const { data: tenant, error } = await admin
      .from('tenants')
      .select(`
        id,
        name,
        slug,
        document,
        status,
        created_at,
        updated_at,
        subscriptions(
          id,
          status,
          current_period_start,
          current_period_end,
          plans(code, name, price)
        )
      `)
      .eq('id', tenantId)
      .single();

    if (error || !tenant) {
      throw new NotFoundException('Empresa/Tenant não encontrado');
    }

    return tenant;
  }

  /**
   * Atualização parcial da empresa com concorrência otimista obrigatória.
   *
   * - Somente campos presentes no payload são gravados (ausente = preservado).
   * - O UPDATE é condicional e atômico: `WHERE id = :tenantId AND updated_at = :expectedUpdatedAt`.
   *   Duas gravações baseadas na mesma versão: a primeira vence, a segunda afeta 0 linhas -> 409.
   * - `updated_at` é mantido pelo trigger `handle_updated_at` do PostgreSQL.
   * - A auditoria é gravada após o UPDATE (sem transação compartilhada). Se falhar, a
   *   alteração permanece persistida e a resposta informa `audit.recorded = false`.
   */
  async updateTenant(tenantId: string, userId: string, input: UpdateTenantInput) {
    const admin = this.supabaseService.getAdminClient();

    const { data: current, error: fetchError } = await admin
      .from('tenants')
      .select(TENANT_COLUMNS)
      .eq('id', tenantId)
      .maybeSingle();

    if (fetchError) {
      throw new InternalServerErrorException('Erro ao consultar empresa');
    }
    if (!current) {
      throw new NotFoundException('Empresa/Tenant não encontrado');
    }

    if (!versionMatches(current.updated_at, input.expectedUpdatedAt)) {
      throw new ConflictException(TENANT_CONFLICT_MESSAGE);
    }

    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.document !== undefined) patch.document = input.document;

    const { data: updated, error: updateError } = await admin
      .from('tenants')
      .update(patch)
      .eq('id', tenantId)
      .eq('updated_at', input.expectedUpdatedAt)
      .select(TENANT_COLUMNS)
      .maybeSingle();

    if (updateError) {
      throw new InternalServerErrorException('Erro ao atualizar empresa');
    }

    if (!updated) {
      throw new ConflictException(TENANT_CONFLICT_MESSAGE);
    }

    const audit = await this.recordAudit(tenantId, userId, current, updated);
    return { ...updated, audit };
  }

  private async recordAudit(
    tenantId: string,
    userId: string,
    before: Record<string, unknown>,
    after: Record<string, unknown>
  ): Promise<AuditResult> {
    const diff = buildAuditDiff(before, after, { name: 'plain', document: 'masked' });
    try {
      const { error } = await this.supabaseService
        .getAdminClient()
        .from('audit_logs')
        .insert({
          tenant_id: tenantId,
          user_id: userId,
          action: 'TENANT_UPDATED',
          entity_type: 'tenants',
          entity_id: tenantId,
          old_values: diff.oldValues,
          new_values: { ...diff.newValues, changed_fields: diff.changedFields },
        });
      if (error) {
        this.logger.error(`Falha ao registrar auditoria TENANT_UPDATED (tenant ${tenantId}): ${error.code ?? 'sem código'}`);
        return { recorded: false };
      }
      return { recorded: true };
    } catch (err) {
      this.logger.error(`Falha ao registrar auditoria TENANT_UPDATED (tenant ${tenantId}): ${(err as Error).message}`);
      return { recorded: false };
    }
  }
}

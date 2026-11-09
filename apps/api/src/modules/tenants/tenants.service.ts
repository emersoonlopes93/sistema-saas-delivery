import {
  ConflictException,
  Injectable,
  NotFoundException,
  InternalServerErrorException,
} from '@nestjs/common';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import type { UpdateTenantInput } from '@saas/contracts';

@Injectable()
export class TenantsService {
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

  async updateTenant(tenantId: string, userId: string, input: UpdateTenantInput) {
    const admin = this.supabaseService.getAdminClient();

    const { data: current, error: fetchError } = await admin
      .from('tenants')
      .select('id, name, slug, document, status, created_at, updated_at')
      .eq('id', tenantId)
      .maybeSingle();

    if (fetchError || !current) {
      throw new NotFoundException('Empresa/Tenant não encontrado');
    }

    if (input.expectedUpdatedAt && current.updated_at !== input.expectedUpdatedAt) {
      throw new ConflictException('A empresa foi alterada por outro operador. Atualize e tente novamente.');
    }

    const updatePayload = {
      name: input.name,
      document: input.document ?? null,
      updated_at: new Date().toISOString(),
    };

    let query = admin
      .from('tenants')
      .update(updatePayload)
      .eq('id', tenantId);

    if (input.expectedUpdatedAt) {
      query = query.eq('updated_at', input.expectedUpdatedAt);
    }

    const { data: updated, error: updateError } = await query
      .select(`
        id,
        name,
        slug,
        document,
        status,
        created_at,
        updated_at
      `)
      .maybeSingle();

    if (updateError) {
      throw new InternalServerErrorException('Erro ao atualizar empresa');
    }

    if (!updated) {
      throw new ConflictException('Conflito de concorrência: a empresa foi alterada por outro operador.');
    }

    // Registra auditoria
    await admin.from('audit_logs').insert({
      tenant_id: tenantId,
      user_id: userId,
      action: 'TENANT_UPDATED',
      entity_type: 'tenants',
      entity_id: tenantId,
      old_values: { name: current.name, document: current.document },
      new_values: { name: updated.name, document: updated.document },
    });

    return updated;
  }
}

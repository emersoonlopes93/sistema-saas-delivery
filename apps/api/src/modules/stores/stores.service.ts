import {
  Injectable,
  ConflictException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import type { CreateStoreInput, UpdateStoreInput } from '@saas/contracts';

@Injectable()
export class StoresService {
  constructor(private readonly supabaseService: SupabaseService) {}

  async listByTenant(tenantId: string, accessToken: string) {
    const admin = this.supabaseService.getClientForUser(accessToken);

    const { data: stores, error } = await admin
      .from('stores')
      .select('*')
      .eq('tenant_id', tenantId)
      .order('created_at', { ascending: true });

    if (error) {
      throw new InternalServerErrorException('Erro ao listar lojas');
    }

    return stores || [];
  }

  async findById(tenantId: string, storeId: string, accessToken: string) {
    const admin = this.supabaseService.getClientForUser(accessToken);

    const { data: store, error } = await admin
      .from('stores')
      .select('*')
      .eq('id', storeId)
      .eq('tenant_id', tenantId)
      .single();

    if (error || !store) {
      throw new NotFoundException('Loja não encontrada');
    }

    return store;
  }

  async create(tenantId: string, userId: string, input: CreateStoreInput) {
    const admin = this.supabaseService.getAdminClient();

    // Verifica slug único dentro do tenant
    const { data: existing } = await admin
      .from('stores')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('slug', input.slug)
      .maybeSingle();

    if (existing) {
      throw new ConflictException('Já existe uma loja com este identificador nesta empresa');
    }

    const { data: store, error } = await admin
      .from('stores')
      .insert({
        tenant_id: tenantId,
        name: input.name,
        slug: input.slug,
        phone: input.phone,
        document: input.document || null,
        address: input.address || null,
        settings: input.settings || {
          currency: 'BRL',
          timezone: 'America/Sao_Paulo',
          allowDelivery: true,
          allowTakeout: true,
        },
        status: 'active',
      })
      .select()
      .single();

    if (error || !store) {
      throw new InternalServerErrorException('Erro ao cadastrar loja');
    }

    // Registra auditoria
    await admin.from('audit_logs').insert({
      tenant_id: tenantId,
      user_id: userId,
      action: 'STORE_CREATED',
      entity_type: 'stores',
      entity_id: store.id,
      new_values: { name: store.name, slug: store.slug },
    });

    return store;
  }

  async update(tenantId: string, storeId: string, userId: string, input: UpdateStoreInput) {
    const admin = this.supabaseService.getAdminClient();

    const { data: current, error: fetchError } = await admin
      .from('stores')
      .select('id, tenant_id, name, slug, phone, document, address, settings, status, created_at, updated_at')
      .eq('id', storeId)
      .eq('tenant_id', tenantId)
      .maybeSingle();

    if (fetchError || !current) {
      throw new NotFoundException('Loja não encontrada');
    }

    if (input.expectedUpdatedAt && current.updated_at !== input.expectedUpdatedAt) {
      throw new ConflictException('A loja foi alterada por outro operador. Atualize e tente novamente.');
    }

    const updatePayload: Record<string, any> = {
      name: input.name,
      phone: input.phone,
      document: input.document ?? null,
      address: input.address ?? null,
      updated_at: new Date().toISOString(),
    };

    let query = admin
      .from('stores')
      .update(updatePayload)
      .eq('id', storeId)
      .eq('tenant_id', tenantId);

    if (input.expectedUpdatedAt) {
      query = query.eq('updated_at', input.expectedUpdatedAt);
    }

    const { data: updated, error: updateError } = await query
      .select('*')
      .maybeSingle();

    if (updateError) {
      throw new InternalServerErrorException('Erro ao atualizar loja');
    }

    if (!updated) {
      throw new ConflictException('Conflito de concorrência: a loja foi alterada por outro operador.');
    }

    // Registra auditoria
    await admin.from('audit_logs').insert({
      tenant_id: tenantId,
      user_id: userId,
      action: 'STORE_UPDATED',
      entity_type: 'stores',
      entity_id: storeId,
      old_values: { name: current.name, phone: current.phone, document: current.document, address: current.address },
      new_values: { name: updated.name, phone: updated.phone, document: updated.document, address: updated.address },
    });

    return updated;
  }
}

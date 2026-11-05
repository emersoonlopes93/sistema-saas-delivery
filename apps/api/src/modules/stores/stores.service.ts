import {
  Injectable,
  ConflictException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { CreateStoreInput } from '@saas/contracts';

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
}

import {
  Injectable,
  NotFoundException,
  InternalServerErrorException,
} from '@nestjs/common';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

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
}

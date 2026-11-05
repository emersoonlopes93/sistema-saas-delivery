import {
  Injectable,
  ConflictException,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { OnboardingInput, OnboardingResponse } from '@saas/contracts';

@Injectable()
export class OnboardingService {
  private readonly logger = new Logger(OnboardingService.name);

  constructor(private readonly supabaseService: SupabaseService) {}

  async executeOnboarding(
    accessToken: string,
    input: OnboardingInput
  ): Promise<OnboardingResponse> {
    const client = this.supabaseService.getClientForUser(accessToken);

    const { data, error } = await client.rpc('complete_onboarding', { payload: input });
    if (error || !data) {
      this.logger.error(`Onboarding RPC failed: ${error?.code ?? 'unknown'}`);
      if (error?.code === '23505') throw new ConflictException('Este identificador de empresa já está em uso');
      throw new InternalServerErrorException('Falha ao concluir a configuração inicial');
    }
    return data as OnboardingResponse;
  }

  async getUserTenants(userId: string, accessToken: string) {
    const admin = this.supabaseService.getClientForUser(accessToken);

    const { data: memberships, error } = await admin
      .from('tenant_memberships')
      .select(`
        tenant_id,
        status,
        roles!inner(code, name),
        tenants!inner(
          id,
          name,
          slug,
          status,
          stores(id, name, slug, status)
        )
      `)
      .eq('user_id', userId)
      .eq('status', 'active');

    if (error) {
      this.logger.error('Erro ao buscar tenants do usuário', error);
      throw new InternalServerErrorException('Falha ao listar empresas do usuário');
    }

    return (memberships || []).map((m: any) => ({
      tenantId: m.tenants.id,
      tenantName: m.tenants.name,
      tenantSlug: m.tenants.slug,
      tenantStatus: m.tenants.status,
      role: m.roles.code,
      stores: (m.tenants.stores || [])
        .filter((s: any) => s.status === 'active')
        .map((s: any) => ({
          storeId: s.id,
          storeName: s.name,
          storeSlug: s.slug,
        })),
    }));
  }
}

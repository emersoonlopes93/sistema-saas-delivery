import {
  Injectable,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { OnboardingInput, OnboardingResponse } from '@saas/contracts';

@Injectable()
export class OnboardingService {
  private readonly logger = new Logger(OnboardingService.name);

  constructor(private readonly supabaseService: SupabaseService) {}

  private async ensureOperationalOnboardingEligible(userId: string) {
    const admin = this.supabaseService.getAdminClient();
    const [eligRes, platRes] = await Promise.all([
      admin.rpc('is_operational_user_eligible', { p_auth_user_id: userId }),
      admin
        .from('platform_users')
        .select('user_id')
        .eq('user_id', userId)
        .neq('status', 'revoked')
        .maybeSingle(),
    ]);

    if (eligRes.error || platRes.error) {
      throw new InternalServerErrorException('Não foi possível validar elegibilidade para onboarding');
    }
    if (eligRes.data !== true || platRes.data) {
      throw new ForbiddenException('Esta conta não está autorizada para onboarding operacional');
    }
  }

  async executeOnboarding(
    accessToken: string,
    input: OnboardingInput & { setup?: unknown },
    userId?: string,
  ): Promise<OnboardingResponse> {
    if (userId) {
      await this.ensureOperationalOnboardingEligible(userId);
    }

    const client = this.supabaseService.getClientForUser(accessToken);

    const { data, error } = await client.rpc('complete_onboarding', { payload: input });
    if (error || !data) {
      this.logger.error(`Onboarding RPC failed: ${error?.code ?? 'unknown'}`);
      if (error?.code === '23505') throw new ConflictException('Este identificador de empresa já está em uso');
      if (
        error?.code === '42501' ||
        error?.message?.includes('consumer_cannot_onboard') ||
        error?.message?.includes('platform_user_cannot_onboard')
      ) {
        throw new ForbiddenException('Esta conta não está autorizada para onboarding operacional');
      }
      throw new InternalServerErrorException('Falha ao concluir a configuração inicial');
    }
    if (userId) {
      try {
        const { error: cleanupError } = await this.supabaseService.getAdminClient()
          .from('merchant_onboarding_drafts').delete().eq('user_id', userId);
        if (cleanupError) this.logger.warn('Não foi possível remover o rascunho de onboarding concluído.');
      } catch {
        this.logger.warn('Não foi possível remover o rascunho de onboarding concluído.');
      }
    }
    return data as OnboardingResponse;
  }

  async getDraft(userId: string) {
    await this.ensureOperationalOnboardingEligible(userId);
    const { data, error } = await this.supabaseService.getAdminClient()
      .from('merchant_onboarding_drafts').select('draft,updated_at').eq('user_id', userId).maybeSingle();
    if (error) throw new InternalServerErrorException('Não foi possível recuperar sua configuração.');
    return { draft: data?.draft ?? null, updatedAt: data?.updated_at ?? null };
  }

  async saveDraft(userId: string, draft: Record<string, unknown>, expectedUpdatedAt: string | null = null) {
    await this.ensureOperationalOnboardingEligible(userId);
    const { data, error } = await this.supabaseService.getAdminClient().rpc('save_merchant_onboarding_draft', {
      p_user_id: userId, p_draft: draft, p_expected: expectedUpdatedAt,
    });
    if (error?.code === '40001') throw new ConflictException('A configuração mudou em outro dispositivo. Recarregue para recuperar a versão salva.');
    if (error?.code === '42501') throw new ForbiddenException('Esta configuração não está mais disponível.');
    if (error || !data) throw new InternalServerErrorException('Não foi possível salvar sua configuração.');
    return { saved: true, updatedAt: data as string };
  }

  async getUserTenants(userId: string, accessToken: string) {
    await this.ensureOperationalOnboardingEligible(userId);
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

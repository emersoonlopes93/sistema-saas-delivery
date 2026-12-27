import {
  Injectable,
  Inject,
  Optional,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
  ServiceUnavailableException,
  Logger,
} from '@nestjs/common';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { OnboardingInput, OnboardingResponse, validateStorePublicSlug } from '@saas/contracts';
import { GEOCODING_PROVIDER, type GeocodingProvider } from '../orders/geocoding.provider.js';
import { checkPublicSlugAvailability } from '../stores/public-link.helper.js';

@Injectable()
export class OnboardingService {
  private readonly logger = new Logger(OnboardingService.name);

  constructor(
    private readonly supabaseService: SupabaseService,
    @Optional() @Inject(GEOCODING_PROVIDER) private readonly geocoding?: GeocodingProvider,
  ) {}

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

  async checkPublicLinkAvailability(userId: string, rawSlug: string) {
    await this.ensureOperationalOnboardingEligible(userId);
    try {
      return await checkPublicSlugAvailability(this.supabaseService.getAdminClient(), rawSlug);
    } catch {
      throw new InternalServerErrorException('Não foi possível verificar a disponibilidade do endereço.');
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

    const requestedPublicSlug =
      typeof input.store?.publicSlug === 'string' && input.store.publicSlug.trim()
        ? input.store.publicSlug.trim().toLowerCase()
        : null;

    if (requestedPublicSlug) {
      const valid = validateStorePublicSlug(requestedPublicSlug);
      if (!valid.valid) {
        throw new BadRequestException(valid.message);
      }
      const availability = await checkPublicSlugAvailability(
        this.supabaseService.getAdminClient(),
        valid.slug,
      );
      if (!availability.available) {
        throw new ConflictException(availability.message);
      }
    }

    const client = this.supabaseService.getClientForUser(accessToken);

    const { data, error } = await client.rpc('complete_onboarding', { payload: input });
    if (error || !data) {
      this.logger.error(`Onboarding RPC failed: ${error?.code ?? 'unknown'}`);
      if (error?.code === '23505') throw new ConflictException('Este identificador de empresa já está em uso');
      if (error?.code === '23P01') throw new BadRequestException('Os turnos informados não podem se sobrepor.');
      if (error?.code === '22023') throw new BadRequestException('Revise horários, modalidades, entrega e pagamentos.');
      if (error?.code === 'PT409') {
        throw new ServiceUnavailableException('Nenhum plano comercial ativo disponível para concluir o cadastro no momento.');
      }
      if (
        error?.code === '42501' ||
        error?.message?.includes('consumer_cannot_onboard') ||
        error?.message?.includes('platform_user_cannot_onboard')
      ) {
        throw new ForbiddenException('Esta conta não está autorizada para onboarding operacional');
      }
      throw new InternalServerErrorException('Falha ao concluir a configuração inicial');
    }

    const response = data as OnboardingResponse;
    if (requestedPublicSlug && response?.tenant?.id && response?.store?.id) {
      const { error: claimErr } = await this.supabaseService
        .getAdminClient()
        .rpc('claim_store_public_slug', {
          p_tenant_id: response.tenant.id,
          p_store_id: response.store.id,
          p_new_slug: requestedPublicSlug,
          p_actor_user_id: userId ?? null,
        });
      if (claimErr) {
        this.logger.warn(
          `Não foi possível reservar o link curto '${requestedPublicSlug}' no onboarding (${claimErr.code ?? 'unknown'})`,
        );
      }
    }

    return response;
  }

  async lookupCep(rawCep: string) {
    const cep = String(rawCep ?? '').replace(/\D/g, '');
    if (!/^\d{8}$/.test(cep)) {
      throw new BadRequestException('CEP inválido. Informe 8 dígitos.');
    }

    const fetchJson = async (url: string) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      try {
        const res = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
        if (!res.ok) return null;
        return (await res.json()) as Record<string, unknown>;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    };

    const via = await fetchJson(`https://viacep.com.br/ws/${cep}/json/`);
    if (via && via.erro !== true && typeof via.localidade === 'string' && typeof via.uf === 'string') {
      return {
        cep,
        street: typeof via.logradouro === 'string' ? via.logradouro : '',
        neighborhood: typeof via.bairro === 'string' ? via.bairro : '',
        city: via.localidade,
        state: via.uf.toUpperCase().slice(0, 2),
      };
    }

    const br = await fetchJson(`https://brasilapi.com.br/api/cep/v1/${cep}`);
    if (br && typeof br.city === 'string' && typeof br.state === 'string') {
      return {
        cep,
        street: typeof br.street === 'string' ? br.street : '',
        neighborhood: typeof br.neighborhood === 'string' ? br.neighborhood : '',
        city: br.city,
        state: br.state.toUpperCase().slice(0, 2),
      };
    }

    throw new NotFoundException('CEP não encontrado.');
  }

  async autocompleteAddress(
    userId: string,
    query: { q: string; city?: string; state?: string },
  ) {
    if (!this.geocoding?.isAvailable() || !this.geocoding.autocompleteAddress) {
      return { status: 'unavailable' as const, suggestions: [], attribution: '' };
    }
    const result = await this.geocoding.autocompleteAddress(
      { text: query.q, city: query.city, state: query.state },
      { tenantId: `onboarding:${userId}`, storeId: `onboarding:${userId}`, cityHint: query.city, stateHint: query.state },
    );
    if (result.status !== 'ok') {
      return { status: 'unavailable' as const, suggestions: [], attribution: '' };
    }
    return result;
  }

  async geocodeAddress(
    userId: string,
    address: { street?: string; number?: string; neighborhood?: string; city?: string; state?: string; zipCode?: string },
  ) {
    if (!this.geocoding?.isAvailable()) {
      return { status: 'unavailable' as const, coordinates: null };
    }
    const scope = { tenantId: `onboarding:${userId}`, storeId: `onboarding:${userId}` };
    const cleanZip = address.zipCode?.replace(/\D/g, '') || undefined;
    if (address.street && address.number && address.neighborhood && address.city && address.state && cleanZip?.length === 8) {
      const exact = await this.geocoding.resolveAddress(
        {
          street: address.street,
          number: address.number,
          neighborhood: address.neighborhood,
          city: address.city,
          state: address.state.toUpperCase().slice(0, 2),
          zipCode: cleanZip,
        },
        scope,
      );
      if (exact.status === 'resolved') {
        return { status: 'resolved' as const, coordinates: exact.coordinates, precision: exact.precision };
      }
    }
    if (this.geocoding.resolveApproximateLocation) {
      const approx = await this.geocoding.resolveApproximateLocation(
        {
          street: address.street,
          number: address.number,
          neighborhood: address.neighborhood,
          city: address.city,
          state: address.state?.toUpperCase().slice(0, 2),
          zipCode: cleanZip,
        },
        scope,
      );
      if (approx.status === 'resolved') {
        return { status: 'resolved' as const, coordinates: approx.coordinates, precision: approx.precision };
      }
    }
    return { status: 'not_found' as const, coordinates: null };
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
          stores(id, name, slug, public_slug, status)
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

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  ConsumerForgotPasswordInput,
  ConsumerLoginInput,
  ConsumerLogoutInput,
  ConsumerRefreshInput,
  ConsumerRegisterInput,
  ConsumerUpdatePasswordInput,
  ConsumerVerifyCallbackInput,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

function normalizeSafePath(pathname: string): string | null {
  if (!pathname || !pathname.startsWith('/') || pathname.startsWith('//')) return null;
  if (pathname.includes('\\') || pathname.includes('@') || pathname.includes('..')) return null;
  if (!pathname.startsWith('/menu/')) return null;
  return pathname;
}

@Injectable()
export class ConsumerAuthService {
  constructor(
    private readonly supabase: SupabaseService,
    private readonly config: ConfigService,
  ) {}

  private get admin() {
    return this.supabase.getAdminClient();
  }

  private getStatelessAnon() {
    return typeof (this.supabase as any).createStatelessAnonClient === 'function'
      ? (this.supabase as any).createStatelessAnonClient()
      : this.supabase.getAnonClient();
  }

  private isProductionEnv(): boolean {
    return (
      this.config.get<string>('NODE_ENV') === 'production' ||
      this.config.get<string>('APP_ENV') === 'production'
    );
  }

  private allowedStorefrontOrigins(): Set<string> {
    const origins = new Set<string>();
    const rawStorefront = this.config.get<string>('STOREFRONT_URL')?.trim();
    if (rawStorefront) {
      try {
        origins.add(new URL(rawStorefront).origin);
      } catch {
        // Invalid STOREFRONT_URL is ignored and fails closed in production
      }
    }
    if (!this.isProductionEnv()) {
      origins.add('http://localhost:3002');
      origins.add('http://127.0.0.1:3002');
    }
    return origins;
  }

  validateSafeRedirectTo(raw?: string): string | undefined {
    if (!raw || !raw.trim()) return undefined;
    const trimmed = raw.trim();
    const allowed = this.allowedStorefrontOrigins();
    const configuredBase = this.config.get<string>('STOREFRONT_URL')?.trim();
    const isProd = this.isProductionEnv();

    if (trimmed.startsWith('/')) {
      const safePath = normalizeSafePath(trimmed);
      if (!safePath) {
        throw new BadRequestException('Redirecionamento inválido para o portal do consumidor.');
      }
      if (isProd && !configuredBase) {
        throw new BadRequestException('URL do storefront não configurada para redirecionamento.');
      }
      const base = configuredBase || 'http://localhost:3002';
      let baseOrigin: string;
      try {
        baseOrigin = new URL(base).origin;
      } catch {
        throw new BadRequestException('URL do storefront configurada de forma inválida.');
      }
      return `${baseOrigin}${safePath}`;
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new BadRequestException('URL de redirecionamento inválida.');
    }

    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new BadRequestException('Protocolo de redirecionamento inválido.');
    }
    const safePath = normalizeSafePath(parsed.pathname);
    if (!allowed.has(parsed.origin) || !safePath) {
      throw new BadRequestException('Origem de redirecionamento não autorizada.');
    }
    return `${parsed.origin}${safePath}${parsed.search}`;
  }

  private async hasOperationalOrPlatformConflict(authUserId: string): Promise<boolean> {
    const [platRes, tmRes, smRes] = await Promise.all([
      this.admin
        .from('platform_users')
        .select('user_id')
        .eq('user_id', authUserId)
        .neq('status', 'revoked')
        .maybeSingle(),
      this.admin
        .from('tenant_memberships')
        .select('user_id')
        .eq('user_id', authUserId)
        .limit(1)
        .maybeSingle(),
      this.admin
        .from('store_memberships')
        .select('user_id')
        .eq('user_id', authUserId)
        .limit(1)
        .maybeSingle(),
    ]);

    if (platRes.error || tmRes.error || smRes.error) {
      // Fail-closed em erro de verificação de fronteira operacional
      return true;
    }

    return Boolean(platRes.data || tmRes.data || smRes.data);
  }

  private mapConsumerRow(row: Record<string, any>) {
    return {
      id: String(row.id),
      fullName: String(row.full_name),
      email: String(row.email),
      phone: row.phone ? String(row.phone) : null,
      phoneVerified: Boolean(row.phone_verified),
      emailVerified: Boolean(row.email_verified),
      marketingOptIn: Boolean(row.marketing_opt_in),
      whatsappOptIn: Boolean(row.whatsapp_opt_in),
      pushOptIn: Boolean(row.push_opt_in),
      privacyAcceptedAt: row.privacy_accepted_at ? String(row.privacy_accepted_at) : null,
      createdAt: String(row.created_at),
    };
  }

  private neutralRegisterPendingResponse() {
    return {
      requiresEmailVerification: true,
      accessToken: null,
      refreshToken: null,
      expiresAt: null,
      consumer: null,
      message:
        'Se o e-mail for elegível e ainda não estiver ativo, enviamos as instruções para confirmar o cadastro.',
    };
  }

  async register(input: ConsumerRegisterInput) {
    const emailRedirectTo = this.validateSafeRedirectTo(input.redirectTo);
    const anon = this.getStatelessAnon();

    const { data, error } = await anon.auth.signUp({
      email: input.email,
      password: input.password,
      options: {
        data: {
          full_name: input.fullName,
        },
        ...(emailRedirectTo ? { emailRedirectTo } : {}),
      },
    });

    if (
      error ||
      !data?.user ||
      (Array.isArray(data.user.identities) && data.user.identities.length === 0)
    ) {
      // Resposta neutra uniforme impede enumeração de e-mails existentes (consumidores, lojistas ou plataforma).
      return this.neutralRegisterPendingResponse();
    }

    if (await this.hasOperationalOrPlatformConflict(data.user.id)) {
      return this.neutralRegisterPendingResponse();
    }

    const { data: existingConsumer } = await this.admin
      .from('consumer_accounts')
      .select('id')
      .eq('auth_user_id', data.user.id)
      .maybeSingle();

    if (existingConsumer) {
      return this.neutralRegisterPendingResponse();
    }

    const nowIso = new Date().toISOString();
    const { data: consumer, error: insertErr } = await this.admin
      .from('consumer_accounts')
      .insert({
        auth_user_id: data.user.id,
        full_name: input.fullName,
        email: input.email,
        phone: input.phone ?? null,
        email_verified: Boolean(data.user.email_confirmed_at),
        marketing_opt_in: Boolean(input.marketingOptIn),
        whatsapp_opt_in: Boolean(input.whatsappOptIn),
        push_opt_in: Boolean(input.pushOptIn),
        privacy_accepted_at: nowIso,
        status: 'active',
      })
      .select('*')
      .single();

    if (insertErr || !consumer) {
      // Compensação de falha parcial entre auth.users e consumer_accounts para evitar conta órfã bloqueada.
      try {
        await this.admin.auth.admin.deleteUser(data.user.id);
      } catch {
        // Ignora erro de limpeza caso deleteUser não esteja disponível no stub
      }
      throw new InternalServerErrorException('Não foi possível concluir o cadastro no momento.');
    }

    return {
      requiresEmailVerification: !data.session,
      accessToken: data.session?.access_token ?? null,
      refreshToken: data.session?.refresh_token ?? null,
      expiresAt: data.session?.expires_at ?? null,
      consumer: this.mapConsumerRow(consumer),
      message: data.session
        ? 'Cadastro concluído com sucesso.'
        : 'Se o e-mail for elegível e ainda não estiver ativo, enviamos as instruções para confirmar o cadastro.',
    };
  }

  async login(input: ConsumerLoginInput) {
    const anon = this.getStatelessAnon();
    const { data, error } = await anon.auth.signInWithPassword({
      email: input.email,
      password: input.password,
    });

    if (error || !data?.user || !data?.session) {
      throw new UnauthorizedException('E-mail ou senha inválidos, ou confirmação pendente.');
    }

    if (await this.hasOperationalOrPlatformConflict(data.user.id)) {
      throw new ForbiddenException('Conta não habilitada para o portal do consumidor.');
    }

    const { data: consumer, error: consumerErr } = await this.admin
      .from('consumer_accounts')
      .select('*')
      .eq('auth_user_id', data.user.id)
      .eq('status', 'active')
      .is('anonymized_at', null)
      .maybeSingle();

    if (consumerErr || !consumer) {
      throw new ForbiddenException('Conta não habilitada para o portal do consumidor.');
    }

    if (data.user.email_confirmed_at && !consumer.email_verified) {
      await this.admin
        .from('consumer_accounts')
        .update({ email_verified: true })
        .eq('id', consumer.id);
      consumer.email_verified = true;
    }

    return {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      expiresAt: data.session.expires_at ?? null,
      consumer: this.mapConsumerRow(consumer),
    };
  }

  async refresh(input: ConsumerRefreshInput) {
    const anon = this.getStatelessAnon();
    const { data, error } = await anon.auth.refreshSession({
      refresh_token: input.refreshToken,
    });

    if (error || !data?.user || !data?.session) {
      throw new UnauthorizedException('Sessão expirada. Entre novamente.');
    }

    if (await this.hasOperationalOrPlatformConflict(data.user.id)) {
      throw new ForbiddenException('Conta não autorizada para o portal do consumidor.');
    }

    const { data: consumer, error: consumerErr } = await this.admin
      .from('consumer_accounts')
      .select('*')
      .eq('auth_user_id', data.user.id)
      .eq('status', 'active')
      .is('anonymized_at', null)
      .maybeSingle();

    if (consumerErr || !consumer) {
      throw new UnauthorizedException('Conta de consumidor inativa.');
    }

    if (data.user.email_confirmed_at && !consumer.email_verified) {
      await this.admin
        .from('consumer_accounts')
        .update({ email_verified: true })
        .eq('id', consumer.id);
      consumer.email_verified = true;
    }

    return {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      expiresAt: data.session.expires_at ?? null,
      consumer: this.mapConsumerRow(consumer),
    };
  }

  async verifyCallback(input: ConsumerVerifyCallbackInput) {
    const anon = this.getStatelessAnon();
    let user: any = null;
    let session: { access_token: string; refresh_token?: string; expires_at?: number } | null = null;

    if (input.code) {
      const { data, error } = await anon.auth.exchangeCodeForSession(input.code);
      if (error || !data?.user || !data?.session) {
        throw new UnauthorizedException('Link de confirmação ou recuperação inválido ou expirado.');
      }
      user = data.user;
      session = data.session;
    } else if (input.tokenHash) {
      const otpType = input.type || 'email';
      const { data, error } = await anon.auth.verifyOtp({
        token_hash: input.tokenHash,
        type: otpType,
      });
      if (error || !data?.user || !data?.session) {
        throw new UnauthorizedException('Token de verificação inválido ou expirado.');
      }
      user = data.user;
      session = data.session;
    } else if (input.accessToken) {
      const verifiedUser = await this.supabase.validateUserToken(input.accessToken);
      if (!verifiedUser) {
        throw new UnauthorizedException('Token de recuperação inválido ou expirado.');
      }
      user = verifiedUser;
      session = {
        access_token: input.accessToken,
        refresh_token: input.refreshToken,
      };
    }

    if (!user || !session) {
      throw new UnauthorizedException('Não foi possível validar o link.');
    }

    if (await this.hasOperationalOrPlatformConflict(user.id)) {
      throw new ForbiddenException('Conta não autorizada para o portal do consumidor.');
    }

    const { data: consumer, error: consumerErr } = await this.admin
      .from('consumer_accounts')
      .select('*')
      .eq('auth_user_id', user.id)
      .eq('status', 'active')
      .is('anonymized_at', null)
      .maybeSingle();

    if (consumerErr || !consumer) {
      throw new ForbiddenException('Conta de consumidor não encontrada ou inativa.');
    }

    if (!consumer.email_verified) {
      await this.admin
        .from('consumer_accounts')
        .update({ email_verified: true })
        .eq('id', consumer.id);
      consumer.email_verified = true;
    }

    return {
      ok: true,
      type: input.type || 'email',
      accessToken: session.access_token,
      refreshToken: session.refresh_token ?? null,
      expiresAt: session.expires_at ?? null,
      consumer: this.mapConsumerRow(consumer),
    };
  }

  async updatePassword(authUserId: string, input: ConsumerUpdatePasswordInput) {
    const { data, error } = await this.admin.auth.admin.updateUserById(authUserId, {
      password: input.password,
    });
    if (error || !data?.user) {
      throw new InternalServerErrorException('Não foi possível atualizar a senha.');
    }
    return { ok: true };
  }

  async forgotPassword(input: ConsumerForgotPasswordInput) {
    const redirectTo = this.validateSafeRedirectTo(input.redirectTo);
    const anon = this.getStatelessAnon();
    try {
      await anon.auth.resetPasswordForEmail(
        input.email,
        redirectTo ? { redirectTo } : undefined,
      );
    } catch {
      // Resposta neutra uniforme impede enumeração de contas
    }
    return {
      ok: true,
      message: 'Se o e-mail estiver cadastrado, enviaremos as instruções para redefinir sua senha.',
    };
  }

  async logout(
    consumerId: string,
    accessToken: string,
    input?: ConsumerLogoutInput,
  ) {
    const scope = input?.scope === 'global' ? 'global' : 'local';
    if (scope === 'global') {
      await this.admin
        .from('consumer_accounts')
        .update({ session_revoked_after: new Date().toISOString() })
        .eq('id', consumerId);
    }
    try {
      await this.admin.auth.admin.signOut(accessToken, scope);
    } catch {
      // Fallback via session_revoked_after e limpeza do cookie no BFF
    }
    return { ok: true, scope };
  }
}

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  ConsumerForgotPasswordInput,
  ConsumerLoginInput,
  ConsumerRefreshInput,
  ConsumerRegisterInput,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';

@Injectable()
export class ConsumerAuthService {
  constructor(
    private readonly supabase: SupabaseService,
    private readonly config: ConfigService,
  ) {}

  private get admin() {
    return this.supabase.getAdminClient();
  }

  private get anon() {
    return this.supabase.getAnonClient();
  }

  private allowedOrigins(): Set<string> {
    const origins = new Set<string>();
    const candidates = [
      this.config.get<string>('STOREFRONT_URL'),
      ...(this.config.get<string>('CORS_ORIGINS') || '').split(','),
    ];
    for (const raw of candidates) {
      const trimmed = raw?.trim();
      if (!trimmed) continue;
      try {
        origins.add(new URL(trimmed).origin);
      } catch {
        // ignore invalid configured origin
      }
    }
    const isProd =
      this.config.get<string>('NODE_ENV') === 'production' ||
      this.config.get<string>('APP_ENV') === 'production';
    if (!isProd) {
      origins.add('http://localhost:3002');
      origins.add('http://127.0.0.1:3002');
    }
    return origins;
  }

  validateSafeRedirectTo(raw?: string): string | undefined {
    if (!raw || !raw.trim()) return undefined;
    const trimmed = raw.trim();
    const allowed = this.allowedOrigins();
    const baseStorefront = this.config.get<string>('STOREFRONT_URL')?.trim() || 'http://localhost:3002';

    if (trimmed.startsWith('/')) {
      if (!trimmed.startsWith('/menu/')) {
        throw new BadRequestException('Redirecionamento inválido para o portal do consumidor.');
      }
      return `${baseStorefront.replace(/\/$/, '')}${trimmed}`;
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
    if (!allowed.has(parsed.origin) || !parsed.pathname.startsWith('/menu/')) {
      throw new BadRequestException('Origem de redirecionamento não autorizada.');
    }
    return parsed.toString();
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

  async register(input: ConsumerRegisterInput) {
    const emailRedirectTo = this.validateSafeRedirectTo(input.redirectTo);

    const { data, error } = await this.anon.auth.signUp({
      email: input.email,
      password: input.password,
      options: {
        data: {
          account_type: 'consumer',
          full_name: input.fullName,
        },
        ...(emailRedirectTo ? { emailRedirectTo } : {}),
      },
    });

    if (
      error ||
      !data.user ||
      (Array.isArray(data.user.identities) && data.user.identities.length === 0)
    ) {
      throw new ConflictException(
        'Não foi possível concluir o cadastro com este e-mail. Tente entrar ou recuperar sua senha.',
      );
    }

    const { data: platformUser } = await this.admin
      .from('platform_users')
      .select('user_id')
      .eq('user_id', data.user.id)
      .eq('status', 'active')
      .maybeSingle();

    if (platformUser) {
      throw new ForbiddenException('Conta administrativa não autorizada no portal do consumidor.');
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
      throw new InternalServerErrorException('Não foi possível criar o perfil do consumidor.');
    }

    return {
      requiresEmailVerification: !data.session,
      accessToken: data.session?.access_token ?? null,
      refreshToken: data.session?.refresh_token ?? null,
      expiresAt: data.session?.expires_at ?? null,
      consumer: this.mapConsumerRow(consumer),
    };
  }

  async login(input: ConsumerLoginInput) {
    const { data, error } = await this.anon.auth.signInWithPassword({
      email: input.email,
      password: input.password,
    });

    if (error || !data.user || !data.session) {
      throw new UnauthorizedException('E-mail ou senha inválidos.');
    }

    const { data: platformUser } = await this.admin
      .from('platform_users')
      .select('user_id')
      .eq('user_id', data.user.id)
      .eq('status', 'active')
      .maybeSingle();

    if (platformUser) {
      throw new ForbiddenException('Contas administrativas devem acessar o painel administrativo.');
    }

    const { data: consumer, error: consumerErr } = await this.admin
      .from('consumer_accounts')
      .select('*')
      .eq('auth_user_id', data.user.id)
      .eq('status', 'active')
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
    const { data, error } = await this.anon.auth.refreshSession({
      refresh_token: input.refreshToken,
    });

    if (error || !data.user || !data.session) {
      throw new UnauthorizedException('Sessão expirada. Entre novamente.');
    }

    const { data: platformUser } = await this.admin
      .from('platform_users')
      .select('user_id')
      .eq('user_id', data.user.id)
      .eq('status', 'active')
      .maybeSingle();

    if (platformUser) {
      throw new ForbiddenException('Conta administrativa não autorizada.');
    }

    const { data: consumer, error: consumerErr } = await this.admin
      .from('consumer_accounts')
      .select('*')
      .eq('auth_user_id', data.user.id)
      .eq('status', 'active')
      .maybeSingle();

    if (consumerErr || !consumer) {
      throw new UnauthorizedException('Conta de consumidor inativa.');
    }

    return {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      expiresAt: data.session.expires_at ?? null,
      consumer: this.mapConsumerRow(consumer),
    };
  }

  async forgotPassword(input: ConsumerForgotPasswordInput) {
    const redirectTo = this.validateSafeRedirectTo(input.redirectTo);
    try {
      await this.anon.auth.resetPasswordForEmail(
        input.email,
        redirectTo ? { redirectTo } : undefined,
      );
    } catch {
      // Uniform neutral response prevents account enumeration
    }
    return {
      ok: true,
      message: 'Se o e-mail estiver cadastrado, enviaremos as instruções para redefinir sua senha.',
    };
  }

  async logout(accessToken: string) {
    try {
      await this.admin.auth.admin.signOut(accessToken, 'local');
    } catch {
      // Best-effort revocation; client also clears local session
    }
    return { ok: true };
  }
}

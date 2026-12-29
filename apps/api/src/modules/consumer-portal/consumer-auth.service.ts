import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  ConsumerForgotPasswordInput,
  ConsumerLinkPhoneSendInput,
  ConsumerLinkPhoneVerifyInput,
  ConsumerLoginInput,
  ConsumerLogoutInput,
  ConsumerPhoneOtpSendInput,
  ConsumerPhoneOtpVerifyInput,
  ConsumerRefreshInput,
  ConsumerRegisterInput,
  ConsumerUpdatePasswordInput,
  ConsumerVerifyCallbackInput,
} from '@saas/contracts';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { normalizeBrazilianMobileDigits } from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { CentralAuthWhatsappService } from '../central-auth-whatsapp/central-auth-whatsapp.service.js';
import type { AuthenticatedConsumerContext } from './consumer-auth.guard.js';

import { isReservedStorePublicSlug, STORE_PUBLIC_SLUG_REGEX } from '@saas/contracts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeSafePath(pathname: string): string | null {
  if (!pathname || !pathname.startsWith('/') || pathname.startsWith('//')) return null;
  if (pathname.includes('\\') || pathname.includes('@') || pathname.includes('..')) return null;
  if (pathname.startsWith('/menu/')) return pathname;
  const single = pathname.slice(1).split('?')[0]?.split('#')[0] ?? '';
  if (
    single &&
    !single.includes('/') &&
    single.length >= 3 &&
    single.length <= 40 &&
    STORE_PUBLIC_SLUG_REGEX.test(single) &&
    !isReservedStorePublicSlug(single)
  ) {
    return pathname;
  }
  return null;
}

function extractJwtClaims(token?: string | null): {
  sub: string | null;
  sessionId: string | null;
  amrMethods: string[];
  otpTimestamp: number | null;
  iat: number | null;
} {
  if (!token || typeof token !== 'string') {
    return { sub: null, sessionId: null, amrMethods: [], otpTimestamp: null, iat: null };
  }
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[1]) {
      return { sub: null, sessionId: null, amrMethods: [], otpTimestamp: null, iat: null };
    }
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      sub?: unknown;
      session_id?: unknown;
      amr?: unknown;
      iat?: unknown;
    };
    const sub = typeof payload.sub === 'string' && UUID_RE.test(payload.sub) ? payload.sub : null;
    const sessionId =
      typeof payload.session_id === 'string' && UUID_RE.test(payload.session_id)
        ? payload.session_id
        : null;
    const amrEntries = Array.isArray(payload.amr) ? payload.amr : [];
    const amrMethods = amrEntries
      .map((entry: any) => (typeof entry?.method === 'string' ? entry.method.toLowerCase() : null))
      .filter((m): m is string => Boolean(m));
    const otpTimestamps = amrEntries
      .filter((entry: any) => {
        const m = typeof entry?.method === 'string' ? entry.method.toLowerCase() : '';
        return m === 'otp' || m === 'recovery';
      })
      .map((entry: any) => (typeof entry?.timestamp === 'number' && Number.isFinite(entry.timestamp) ? entry.timestamp : null))
      .filter((ts): ts is number => ts !== null);
    const otpTimestamp = otpTimestamps.length > 0 ? Math.max(...otpTimestamps) : null;
    const iat = typeof payload.iat === 'number' && Number.isFinite(payload.iat) ? payload.iat : null;
    return { sub, sessionId, amrMethods, otpTimestamp, iat };
  } catch {
    return { sub: null, sessionId: null, amrMethods: [], otpTimestamp: null, iat: null };
  }
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const GOTRUE_REFRESH_TIMEOUT_MS = 5000;

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, timeoutMessage: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ServiceUnavailableException(timeoutMessage)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

@Injectable()
export class ConsumerAuthService {
  private readonly logger = new Logger(ConsumerAuthService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly config: ConfigService,
    @Optional() private readonly centralAuthWhatsapp?: CentralAuthWhatsappService,
  ) { }

  private get admin() {
    return this.supabase.getAdminClient();
  }

  private deriveRefreshCacheKey(): Buffer {
    const rawKey =
      this.config.get<string>('SUPABASE_SECRET_KEY')?.trim() ||
      this.config.get<string>('SUPABASE_SERVICE_ROLE_KEY')?.trim() ||
      '';
    if (!rawKey) {
      throw new InternalServerErrorException('Configuração de segurança do servidor incompleta.');
    }
    return createHash('sha256').update(`pedehub-consumer-refresh-v1:${rawKey}`, 'utf8').digest();
  }

  private encryptRefreshPayload(payload: {
    accessToken: string;
    refreshToken: string | null;
    expiresAt: number | null;
  }): string {
    const key = this.deriveRefreshCacheKey();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('base64url')}.${tag.toString('base64url')}.${ciphertext.toString('base64url')}`;
  }

  private decryptRefreshPayload(encoded: string): {
    accessToken: string;
    refreshToken: string | null;
    expiresAt: number | null;
  } | null {
    try {
      const [ivB64, tagB64, dataB64] = encoded.split('.');
      if (!ivB64 || !tagB64 || !dataB64) return null;
      const key = this.deriveRefreshCacheKey();
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
      decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
      const plain = Buffer.concat([
        decipher.update(Buffer.from(dataB64, 'base64url')),
        decipher.final(),
      ]).toString('utf8');
      const parsed = JSON.parse(plain) as {
        accessToken?: unknown;
        refreshToken?: unknown;
        expiresAt?: unknown;
      };
      if (typeof parsed.accessToken !== 'string' || !parsed.accessToken) return null;
      return {
        accessToken: parsed.accessToken,
        refreshToken: typeof parsed.refreshToken === 'string' && parsed.refreshToken ? parsed.refreshToken : null,
        expiresAt: typeof parsed.expiresAt === 'number' ? parsed.expiresAt : null,
      };
    } catch {
      return null;
    }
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
    const [platRes, tmRes, smRes, clsRes] = await Promise.all([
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
      this.admin
        .from('identity_classifications')
        .select('identity_kind, status')
        .eq('auth_user_id', authUserId)
        .maybeSingle(),
    ]);

    if (platRes.error || tmRes.error || smRes.error || clsRes.error) {
      // Fail-closed em erro de verificação de fronteira operacional
      return true;
    }

    if (clsRes.data) {
      if (clsRes.data.identity_kind !== 'consumer' || clsRes.data.status !== 'active') {
        return true;
      }
    }

    return Boolean(platRes.data || tmRes.data || smRes.data);
  }

  private async assertConsumerSessionActive(authUserId: string, accessToken: string): Promise<string> {
    const claims = extractJwtClaims(accessToken);
    if (!claims.sessionId || (claims.sub && claims.sub !== authUserId)) {
      throw new UnauthorizedException('Sessão de consumidor sem identificador válido.');
    }
    const { data: active, error } = await this.admin.rpc('is_consumer_session_active', {
      p_auth_user_id: authUserId,
      p_auth_session_id: claims.sessionId,
    });
    if (error || active !== true) {
      throw new UnauthorizedException('Sessão revogada ou conta não habilitada para o portal.');
    }
    return claims.sessionId;
  }

  async bumpJarFence(
    jarId?: string | null,
    consumerId?: string | null,
    sessionId?: string | null,
  ): Promise<{ jarId: string; jarGen: number } | null> {
    try {
      const { data, error } = await this.admin.rpc('bump_consumer_jar_fence', {
        p_jar_id: jarId && UUID_RE.test(jarId) ? jarId : null,
        p_consumer_id: consumerId && UUID_RE.test(consumerId) ? consumerId : null,
        p_session_id: sessionId && UUID_RE.test(sessionId) ? sessionId : null,
      });
      if (error || !data || typeof data !== 'object' || typeof (data as any).jarId !== 'string') {
        return null;
      }
      return {
        jarId: String((data as any).jarId),
        jarGen: Number((data as any).jarGen) || 1,
      };
    } catch {
      return null;
    }
  }

  private async requireJarFence(
    jarId: string | null | undefined,
    consumerId: string,
    sessionId: string,
  ): Promise<{ jarId: string; jarGen: number }> {
    const jar = await this.bumpJarFence(jarId ?? null, consumerId, sessionId);
    if (!jar) {
      throw new ServiceUnavailableException('Não foi possível registrar o vínculo seguro da sessão.');
    }
    return jar;
  }

  private async verifyJarFenceForIdentity(
    jarId: string,
    jarGen: number,
    consumerId: string,
    sessionId: string,
  ): Promise<{ valid: boolean; reason?: string }> {
    if (!UUID_RE.test(jarId) || !Number.isInteger(jarGen) || jarGen < 1 || !UUID_RE.test(consumerId) || !UUID_RE.test(sessionId)) {
      return { valid: false, reason: 'invalid_jar' };
    }
    const { data, error } = await this.admin.rpc('verify_consumer_jar_fence', {
      p_jar_id: jarId,
      p_expected_generation: jarGen,
      p_consumer_id: consumerId,
      p_session_id: sessionId,
    });
    if (error || !data || typeof data !== 'object') {
      return { valid: false, reason: 'jar_check_unavailable' };
    }
    return {
      valid: (data as any).valid === true,
      ...(typeof (data as any).reason === 'string' ? { reason: (data as any).reason } : {}),
    };
  }

  async verifyJarFence(
    jarId: string,
    jarGen: number,
    accessToken: string,
  ): Promise<{ valid: boolean; consumerId?: string; sessionId?: string; reason?: string }> {
    if (!UUID_RE.test(jarId) || !Number.isInteger(jarGen) || jarGen < 1 || !accessToken) {
      return { valid: false, reason: 'invalid_jar' };
    }
    const verifiedUser = await this.supabase.validateUserToken(accessToken).catch(() => null);
    const claims = extractJwtClaims(accessToken);
    if (!verifiedUser?.id || !claims.sessionId || (claims.sub && claims.sub !== verifiedUser.id)) {
      return { valid: false, reason: 'invalid_token' };
    }
    try {
      const consumer = await this.loadVerifiedActiveConsumer(verifiedUser.id, accessToken, verifiedUser.email_confirmed_at);
      const check = await this.verifyJarFenceForIdentity(jarId, jarGen, String(consumer.id), claims.sessionId);
      return {
        ...check,
        consumerId: String(consumer.id),
        sessionId: claims.sessionId,
      };
    } catch {
      return { valid: false, reason: 'session_inactive' };
    }
  }

  private async recoverPartialConsumerAccount(authUserId: string, emailVerified: boolean) {
    if (!authUserId || !UUID_RE.test(authUserId)) {
      return null;
    }
    const { data: recData, error: recErr } = await this.admin.rpc('recover_consumer_from_signup_intent', {
      p_auth_user_id: authUserId,
      p_email_verified: Boolean(emailVerified),
    });
    if (recErr || !recData || typeof recData !== 'object') {
      return null;
    }
    const outcome = (recData as any).outcome;
    if (outcome === 'conflict_operational') {
      throw new ForbiddenException('Conta não autorizada para o portal do consumidor.');
    }
    if (outcome !== 'recovered' && outcome !== 'existing') {
      return null;
    }
    return (recData as any).consumer ?? null;
  }

  private mapConsumerRow(row: Record<string, any>) {
    return {
      id: String(row.id),
      fullName: row.full_name ? String(row.full_name) : null,
      email: row.email ? String(row.email) : null,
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

    const { data: intentData, error: intentErr } = await this.admin.rpc('record_consumer_signup_intent', {
      p_auth_user_id: data.user.id,
      p_full_name: input.fullName,
      p_email: input.email,
      p_phone: input.phone ?? null,
      p_marketing_opt_in: Boolean(input.marketingOptIn),
      p_whatsapp_opt_in: Boolean(input.whatsappOptIn),
      p_push_opt_in: Boolean(input.pushOptIn),
    });

    if (intentErr || !intentData || typeof intentData !== 'object') {
      throw new ServiceUnavailableException('Não foi possível registrar o cadastro no momento. Tente novamente em instantes.');
    }
    if ((intentData as any).outcome === 'conflict_operational') {
      return this.neutralRegisterPendingResponse();
    }

    const { data: regData, error: regErr } = await this.admin.rpc('register_consumer_account_atomic', {
      p_auth_user_id: data.user.id,
      p_full_name: input.fullName,
      p_email: input.email,
      p_phone: input.phone ?? null,
      p_email_verified: Boolean(data.user.email_confirmed_at),
      p_marketing_opt_in: Boolean(input.marketingOptIn),
      p_whatsapp_opt_in: Boolean(input.whatsappOptIn),
      p_push_opt_in: Boolean(input.pushOptIn),
    });

    if (regErr || !regData || typeof regData !== 'object') {
      // Intenção durável permanece registrada para recuperação idempotente na confirmação/retry, sem exclusão destrutiva.
      throw new ServiceUnavailableException('Não foi possível concluir o cadastro no momento. Tente novamente em instantes.');
    }

    const outcome = (regData as any).outcome;
    if (outcome === 'conflict_operational') {
      return this.neutralRegisterPendingResponse();
    }

    const consumer = (regData as any).consumer;
    if (!consumer) {
      throw new InternalServerErrorException('Não foi possível concluir o cadastro no momento.');
    }

    if (outcome === 'existing' && !data.session) {
      return this.neutralRegisterPendingResponse();
    }

    let jar: { jarId: string; jarGen: number } | undefined;
    if (data.session?.access_token) {
      const sessionId = await this.assertConsumerSessionActive(data.user.id, data.session.access_token);
      jar = await this.requireJarFence(input.jarId ?? null, String(consumer.id), sessionId);
    }

    return {
      requiresEmailVerification: !data.session,
      accessToken: data.session?.access_token ?? null,
      refreshToken: data.session?.refresh_token ?? null,
      expiresAt: data.session?.expires_at ?? null,
      consumer: this.mapConsumerRow(consumer),
      ...(jar ? { jar } : {}),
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

    if (error || !data?.user || !data?.session?.access_token || !data?.session?.refresh_token) {
      throw new UnauthorizedException('E-mail ou senha inválidos, ou confirmação pendente.');
    }

    if (await this.hasOperationalOrPlatformConflict(data.user.id)) {
      throw new ForbiddenException('Conta não habilitada para o portal do consumidor.');
    }

    let { data: consumer, error: consumerErr } = await this.admin
      .from('consumer_accounts')
      .select('*')
      .eq('auth_user_id', data.user.id)
      .eq('status', 'active')
      .is('anonymized_at', null)
      .maybeSingle();

    if (!consumerErr && !consumer && data.user.email_confirmed_at) {
      consumer = await this.recoverPartialConsumerAccount(data.user.id, true);
    }

    if (consumerErr || !consumer) {
      throw new ForbiddenException('Conta não habilitada para o portal do consumidor.');
    }

    if (data.user.email_confirmed_at && !consumer.email_verified) {
      const { error: verErr } = await this.admin
        .from('consumer_accounts')
        .update({ email_verified: true })
        .eq('id', consumer.id);
      if (verErr) {
        throw new InternalServerErrorException('Não foi possível atualizar a verificação da conta.');
      }
      consumer.email_verified = true;
    }

    const sessionId = await this.assertConsumerSessionActive(data.user.id, data.session.access_token);
    const jar = await this.requireJarFence(input.jarId ?? null, String(consumer.id), sessionId);

    return {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      expiresAt: data.session.expires_at ?? null,
      consumer: this.mapConsumerRow(consumer),
      jar,
    };
  }

  private async loadVerifiedActiveConsumer(
    authUserId: string,
    accessToken: string,
    emailConfirmedAt?: string | null,
  ) {
    if (await this.hasOperationalOrPlatformConflict(authUserId)) {
      throw new ForbiddenException('Conta não autorizada para o portal do consumidor.');
    }

    await this.assertConsumerSessionActive(authUserId, accessToken);

    const { data: consumer, error: consumerErr } = await this.admin
      .from('consumer_accounts')
      .select('*')
      .eq('auth_user_id', authUserId)
      .eq('status', 'active')
      .is('anonymized_at', null)
      .maybeSingle();

    if (consumerErr || !consumer) {
      throw new UnauthorizedException('Conta de consumidor inativa.');
    }

    if (emailConfirmedAt && !consumer.email_verified) {
      const { error: verErr } = await this.admin
        .from('consumer_accounts')
        .update({ email_verified: true })
        .eq('id', consumer.id);
      if (!verErr) {
        consumer.email_verified = true;
      }
    }

    return consumer;
  }

  async refresh(input: ConsumerRefreshInput) {
    if (input.jarId && input.jarGen) {
      const { data: preFence, error: preFenceErr } = await this.admin.rpc('verify_consumer_jar_fence', {
        p_jar_id: input.jarId,
        p_expected_generation: input.jarGen,
        p_consumer_id: null,
        p_session_id: null,
      });
      if (!preFenceErr && preFence && typeof preFence === 'object') {
        const reason = String((preFence as any).reason || '');
        if (reason === 'stale_generation') {
          throw new ConflictException('Sessão substituída ou encerrada em outra aba.');
        }
        if (reason === 'jar_logged_out') {
          throw new UnauthorizedException('Sessão encerrada. Entre novamente.');
        }
      }
    }

    const tokenHash = createHash('sha256').update(input.refreshToken, 'utf8').digest('hex');
    const ownerId = randomUUID();

    for (let attempt = 0; attempt < 40; attempt += 1) {
      const { data: slotData, error: slotErr } = await this.admin.rpc('claim_consumer_refresh_slot', {
        p_token_hash: tokenHash,
        p_owner_id: ownerId,
      });

      if (slotErr || !slotData || typeof slotData !== 'object') {
        throw new ServiceUnavailableException('Não foi possível coordenar a renovação de sessão.');
      }

      const action = (slotData as any).action;
      if (action === 'revoked' || action === 'ambiguous') {
        throw new UnauthorizedException('Sessão revogada ou expirada. Entre novamente.');
      }

      if (action === 'hit') {
        const decrypted = this.decryptRefreshPayload(String((slotData as any).encryptedPayload || ''));
        const cachedUserId = String((slotData as any).authUserId || '');
        if (!decrypted || !cachedUserId) {
          throw new UnauthorizedException('Sessão expirada. Entre novamente.');
        }
        const consumer = await this.loadVerifiedActiveConsumer(cachedUserId, decrypted.accessToken);
        const hitSessionId = extractJwtClaims(decrypted.accessToken).sessionId;
        if (input.jarId && input.jarGen) {
          const postFence = await this.verifyJarFenceForIdentity(
            input.jarId,
            input.jarGen,
            String(consumer.id),
            hitSessionId || '',
          );
          if (!postFence.valid) {
            throw new ConflictException('Sessão substituída ou encerrada durante a renovação.');
          }
        }
        return {
          accessToken: decrypted.accessToken,
          refreshToken: decrypted.refreshToken,
          expiresAt: decrypted.expiresAt,
          consumer: this.mapConsumerRow(consumer),
        };
      }

      if (action === 'wait') {
        await sleepMs(75);
        continue;
      }

      if (action === 'acquired') {
        const generation = Number((slotData as any).generation) || 1;
        const anon = this.getStatelessAnon();
        try {
          const { data, error } = await withTimeout<any>(
            anon.auth.refreshSession({
              refresh_token: input.refreshToken,
            }),
            GOTRUE_REFRESH_TIMEOUT_MS,
            'Tempo limite excedido ao renovar sessão no provedor de autenticação.',
          );

          if (error || !data?.user || !data?.session?.access_token) {
            await this.admin.rpc('complete_consumer_refresh_slot', {
              p_token_hash: tokenHash,
              p_owner_id: ownerId,
              p_generation: generation,
              p_success: false,
            });
            throw new UnauthorizedException('Sessão expirada. Entre novamente.');
          }

          const sessionId = await this.assertConsumerSessionActive(
            data.user.id,
            data.session.access_token,
          );
          const consumer = await this.loadVerifiedActiveConsumer(
            data.user.id,
            data.session.access_token,
            data.user.email_confirmed_at,
          );

          const nextPayload = {
            accessToken: data.session.access_token,
            refreshToken: data.session.refresh_token ?? null,
            expiresAt: data.session.expires_at ?? null,
          };
          const encryptedPayload = this.encryptRefreshPayload(nextPayload);
          const { data: compData, error: compErr } = await this.admin.rpc('complete_consumer_refresh_slot', {
            p_token_hash: tokenHash,
            p_owner_id: ownerId,
            p_generation: generation,
            p_auth_user_id: data.user.id,
            p_auth_session_id: sessionId,
            p_encrypted_payload: encryptedPayload,
            p_success: true,
          });
          if (
            compErr ||
            !compData ||
            typeof compData !== 'object' ||
            (compData as any).updated !== true ||
            (compData as any).revoked === true
          ) {
            throw new UnauthorizedException('Sessão revogada ou lease de renovação expirado. Entre novamente.');
          }

          if (input.jarId && input.jarGen) {
            const postFence = await this.verifyJarFenceForIdentity(
              input.jarId,
              input.jarGen,
              String(consumer.id),
              sessionId,
            );
            if (!postFence.valid) {
              throw new ConflictException('Sessão substituída ou encerrada durante a renovação.');
            }
          }

          return {
            accessToken: nextPayload.accessToken,
            refreshToken: nextPayload.refreshToken,
            expiresAt: nextPayload.expiresAt,
            consumer: this.mapConsumerRow(consumer),
          };
        } catch (err) {
          try {
            await this.admin.rpc('complete_consumer_refresh_slot', {
              p_token_hash: tokenHash,
              p_owner_id: ownerId,
              p_generation: generation,
              p_success: false,
            });
          } catch {
            // Ignore cleanup failure when propagating original refresh failure
          }
          throw err;
        }
      }
    }

    throw new ServiceUnavailableException('Tempo limite excedido ao renovar sessão concorrente.');
  }

  async verifyCallback(input: ConsumerVerifyCallbackInput) {
    const anon = this.getStatelessAnon();
    let user: any = null;
    let session: { access_token: string; refresh_token?: string; expires_at?: number } | null = null;
    let serverVerifiedRecovery = false;

    if (input.code) {
      const { data, error } = await anon.auth.exchangeCodeForSession(input.code);
      if (error || !data?.user || !data?.session?.access_token) {
        throw new UnauthorizedException('Link de confirmação ou recuperação inválido ou expirado.');
      }
      user = data.user;
      session = data.session;
      const claims = extractJwtClaims(data.session.access_token);
      serverVerifiedRecovery = claims.amrMethods.includes('recovery');
    } else if (input.tokenHash) {
      const otpType = input.type || 'email';
      const { data, error } = await anon.auth.verifyOtp({
        token_hash: input.tokenHash,
        type: otpType,
      });
      if (error || !data?.user || !data?.session?.access_token) {
        throw new UnauthorizedException('Token de verificação inválido ou expirado.');
      }
      user = data.user;
      session = data.session;
      const claims = extractJwtClaims(data.session.access_token);
      serverVerifiedRecovery = otpType === 'recovery' || claims.amrMethods.includes('recovery');
    } else if (input.accessToken) {
      if (!input.refreshToken) {
        throw new UnauthorizedException('Par de sessão incompleto no retorno de verificação.');
      }
      const verifiedUser = await this.supabase.validateUserToken(input.accessToken);
      const accessClaims = extractJwtClaims(input.accessToken);
      if (!verifiedUser || !accessClaims.sessionId) {
        throw new UnauthorizedException('Token de verificação inválido ou expirado.');
      }

      const { data: rotatedData, error: rotatedErr } = await anon.auth.refreshSession({
        refresh_token: input.refreshToken,
      });
      if (rotatedErr || !rotatedData?.user || !rotatedData?.session?.access_token) {
        throw new UnauthorizedException('Sessão de verificação inválida, expirada ou inconsistente.');
      }
      const rotatedClaims = extractJwtClaims(rotatedData.session.access_token);
      if (
        rotatedData.user.id !== verifiedUser.id ||
        !rotatedClaims.sessionId ||
        rotatedClaims.sessionId !== accessClaims.sessionId
      ) {
        throw new UnauthorizedException('Tokens de confirmação pertencem a sessões divergentes.');
      }

      // Somente AMR explícito "recovery" do GoTrue (nunca OTP genérico com recovery_sent_at + type=recovery do cliente).
      serverVerifiedRecovery =
        accessClaims.amrMethods.includes('recovery') || rotatedClaims.amrMethods.includes('recovery');
      user = { ...verifiedUser, ...rotatedData.user };
      session = rotatedData.session;
    }

    if (!user || !session?.access_token) {
      throw new UnauthorizedException('Não foi possível validar o link.');
    }

    if (await this.hasOperationalOrPlatformConflict(user.id)) {
      throw new ForbiddenException('Conta não autorizada para o portal do consumidor.');
    }

    let { data: consumer, error: consumerErr } = await this.admin
      .from('consumer_accounts')
      .select('*')
      .eq('auth_user_id', user.id)
      .eq('status', 'active')
      .is('anonymized_at', null)
      .maybeSingle();

    if (!consumerErr && !consumer) {
      consumer = await this.recoverPartialConsumerAccount(user.id, true);
    }

    if (consumerErr || !consumer) {
      throw new ForbiddenException('Conta de consumidor não encontrada ou inativa.');
    }

    if (!consumer.email_verified) {
      const { error: verErr } = await this.admin
        .from('consumer_accounts')
        .update({ email_verified: true })
        .eq('id', consumer.id);
      if (verErr) {
        throw new InternalServerErrorException('Não foi possível registrar a confirmação do e-mail.');
      }
      consumer.email_verified = true;
    }

    const activeSessionId = await this.assertConsumerSessionActive(user.id, session.access_token);

    if (serverVerifiedRecovery) {
      const { error: recAuthErr } = await this.admin.rpc('record_consumer_recovery_authorization', {
        p_auth_user_id: user.id,
        p_session_id: activeSessionId,
        p_ttl_seconds: 900,
      });
      if (recAuthErr) {
        throw new InternalServerErrorException('Não foi possível autorizar a sessão de recuperação.');
      }
    }

    const jar = await this.requireJarFence(input.jarId ?? null, String(consumer.id), activeSessionId);

    return {
      ok: true,
      type: serverVerifiedRecovery ? 'recovery' : input.type === 'recovery' ? 'email' : (input.type || 'email'),
      isRecovery: serverVerifiedRecovery,
      accessToken: session.access_token,
      refreshToken: session.refresh_token ?? null,
      expiresAt: session.expires_at ?? null,
      consumer: this.mapConsumerRow(consumer),
      jar,
    };
  }

  async updatePassword(consumerCtx: AuthenticatedConsumerContext, input: ConsumerUpdatePasswordInput) {
    const claims = extractJwtClaims(consumerCtx.accessToken);
    if (!consumerCtx.sessionId || claims.sessionId !== consumerCtx.sessionId) {
      throw new UnauthorizedException('Sessão inválida para alteração de senha.');
    }

    const { data: accountRow, error: accErr } = await this.admin
      .from('consumer_accounts')
      .select('id, email, recovery_session_id, recovery_authorized_until, status, anonymized_at')
      .eq('id', consumerCtx.id)
      .eq('auth_user_id', consumerCtx.authUserId)
      .maybeSingle();

    if (accErr || !accountRow || accountRow.status !== 'active' || accountRow.anonymized_at) {
      throw new ForbiddenException('Conta não autorizada para alterar a senha.');
    }

    const hasJwtRecoveryAmr = claims.amrMethods.includes('recovery');
    const hasServerRecordedRecovery =
      Boolean(accountRow.recovery_session_id) &&
      accountRow.recovery_session_id === consumerCtx.sessionId &&
      Boolean(accountRow.recovery_authorized_until) &&
      new Date(String(accountRow.recovery_authorized_until)).getTime() > Date.now();

    const useRecoveryAuth = !input.currentPassword && (hasJwtRecoveryAmr || hasServerRecordedRecovery);

    if (!useRecoveryAuth) {
      if (!input.currentPassword) {
        throw new ForbiddenException(
          'Confirme sua senha atual ou acesse por um link de recuperação válido para alterar a senha.',
        );
      }
      const anon = this.getStatelessAnon();
      const { data: reauthData, error: reauthErr } = await anon.auth.signInWithPassword({
        email: String(accountRow.email || consumerCtx.email),
        password: input.currentPassword,
      });
      if (reauthErr || !reauthData?.user || reauthData.user.id !== consumerCtx.authUserId) {
        throw new UnauthorizedException('Senha atual incorreta.');
      }
    }

    // Consome recuperação em uso único e estabelece revogação global durável ANTES da chamada externa ao GoTrue.
    const { data: prepData, error: prepErr } = await this.admin.rpc('prepare_consumer_password_change', {
      p_auth_user_id: consumerCtx.authUserId,
      p_session_id: consumerCtx.sessionId,
      p_use_recovery: useRecoveryAuth,
    });
    if (prepErr || !prepData || typeof prepData !== 'object' || (prepData as any).authorized !== true) {
      throw new ForbiddenException('Autorização de troca de senha expirada, já utilizada ou sessão encerrada.');
    }

    const jar = await this.bumpJarFence(input.jarId ?? null, null);

    const { data, error } = await this.admin.auth.admin.updateUserById(consumerCtx.authUserId, {
      password: input.password,
    });
    if (error || !data?.user) {
      throw new BadGatewayException(
        'Não foi possível concluir a alteração de senha no provedor. Por segurança, suas sessões anteriores foram encerradas.',
      );
    }

    let remoteSignOutConfirmed = false;
    try {
      const { error: signOutErr } = await this.admin.auth.admin.signOut(consumerCtx.accessToken, 'global');
      if (!signOutErr) {
        remoteSignOutConfirmed = true;
      } else {
        this.logger.warn(`signOut global pós-updatePassword falhou no GoTrue: ${signOutErr.message}`);
      }
    } catch (err) {
      this.logger.warn(
        `signOut global pós-updatePassword lançou erro: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return {
      ok: true,
      sessionsRevoked: true,
      remoteSignOutConfirmed,
      reauthRequired: true,
      ...(jar ? { jar } : {}),
    };
  }

  async forgotPassword(input: ConsumerForgotPasswordInput) {
    const redirectTo = this.validateSafeRedirectTo(input.redirectTo);
    const anon = this.getStatelessAnon();
    try {
      const { error } = await anon.auth.resetPasswordForEmail(
        input.email,
        redirectTo ? { redirectTo } : undefined,
      );
      if (error) {
        this.logger.debug(`resetPasswordForEmail não enviado: ${error.message}`);
      }
    } catch {
      // Resposta neutra uniforme impede enumeração de contas
    }
    return {
      ok: true,
      message: 'Se o e-mail estiver cadastrado, enviaremos as instruções para redefinir sua senha.',
    };
  }

  async logout(
    consumerCtx: AuthenticatedConsumerContext,
    input?: ConsumerLogoutInput,
  ) {
    const scope = input?.scope === 'global' ? 'global' : 'local';

    const { error: revErr } = await this.admin.rpc('revoke_consumer_sessions_atomic', {
      p_auth_user_id: consumerCtx.authUserId,
      p_session_id: consumerCtx.sessionId,
      p_scope: scope,
      p_reason: `logout_${scope}`,
    });
    if (revErr) {
      throw new ServiceUnavailableException('Não foi possível registrar o encerramento da sessão.');
    }

    let remoteError: string | null = null;
    try {
      const { error: signOutErr } = await this.admin.auth.admin.signOut(consumerCtx.accessToken, scope);
      if (signOutErr) {
        remoteError = signOutErr.message || 'signout_failed';
      }
    } catch (err) {
      remoteError = err instanceof Error ? err.message : 'signout_exception';
    }

    const jar = await this.bumpJarFence(input?.jarId ?? null, null);

    if (remoteError) {
      throw new BadGatewayException({
        ok: false,
        localRevoked: true,
        remoteRevoked: false,
        scope,
        ...(jar ? { jar } : {}),
        message: 'Sessão encerrada no banco, mas falhou a confirmação remota no provedor de autenticação.',
      });
    }

    return {
      ok: true,
      localRevoked: true,
      remoteRevoked: true,
      scope,
      ...(jar ? { jar } : {}),
    };
  }

  private deriveClaimProofKey(): Buffer {
    const rawKey =
      this.config.get<string>('CONSUMER_CLAIM_PROOF_SECRET')?.trim() ||
      this.config.get<string>('SUPABASE_SECRET_KEY')?.trim() ||
      this.config.get<string>('SUPABASE_SERVICE_ROLE_KEY')?.trim() ||
      '';
    if (!rawKey) {
      throw new InternalServerErrorException('Configuração de segurança do servidor incompleta.');
    }
    return createHash('sha256').update(`pedehub-guest-claim-v1:${rawKey}`, 'utf8').digest();
  }

  issueGuestClaimProof(params: {
    orderId: string;
    publicToken: string;
    tenantId: string;
    storeId: string;
    phone: string;
    ttlSeconds?: number;
  }): string {
    const phoneDigits = normalizeBrazilianMobileDigits(params.phone);
    if (!phoneDigits) {
      throw new BadRequestException('Telefone inválido para prova de titularidade.');
    }
    const exp = Math.floor(Date.now() / 1000) + (params.ttlSeconds ?? 7200);
    const payload = Buffer.from(
      JSON.stringify({
        v: 1,
        o: params.orderId,
        t: params.publicToken,
        tn: params.tenantId,
        s: params.storeId,
        p: phoneDigits,
        exp,
      }),
      'utf8',
    ).toString('base64url');
    const sig = createHmac('sha256', this.deriveClaimProofKey()).update(payload, 'utf8').digest('base64url');
    return `${payload}.${sig}`;
  }

  verifyGuestClaimProof(
    proof: string,
    expected: { publicToken: string; tenantId: string; storeId: string },
  ): { orderId: string; publicToken: string; phone: string } | null {
    try {
      const [payload, sig] = proof.split('.');
      if (!payload || !sig) return null;
      const expectedSig = createHmac('sha256', this.deriveClaimProofKey()).update(payload, 'utf8').digest('base64url');
      const sigBuf = Buffer.from(sig, 'utf8');
      const expBuf = Buffer.from(expectedSig, 'utf8');
      if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) return null;
      const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
        v?: number;
        o?: string;
        t?: string;
        tn?: string;
        s?: string;
        p?: string;
        exp?: number;
      };
      if (
        parsed.v !== 1 ||
        !parsed.o ||
        !UUID_RE.test(parsed.o) ||
        parsed.t !== expected.publicToken ||
        parsed.tn !== expected.tenantId ||
        parsed.s !== expected.storeId ||
        !parsed.p ||
        typeof parsed.exp !== 'number' ||
        parsed.exp < Math.floor(Date.now() / 1000)
      ) {
        return null;
      }
      const canonicalPhone = normalizeBrazilianMobileDigits(parsed.p);
      if (!canonicalPhone) return null;
      return { orderId: parsed.o, publicToken: parsed.t, phone: canonicalPhone };
    } catch {
      return null;
    }
  }

  private hashOtpIp(clientIp: string): string {
    return createHash('sha256').update(`pedehub-otp-ip-v1:${clientIp || 'unknown'}`, 'utf8').digest('hex');
  }

  private async resolveActiveStore(
    tenantSlug?: string,
    storeSlug?: string,
  ): Promise<{ id: string; tenantId: string } | null> {
    if (!tenantSlug || !storeSlug) return null;
    const { data, error } = await this.admin
      .from('stores')
      .select('id, tenant_id, status, tenants!inner(slug, status)')
      .eq('slug', storeSlug)
      .eq('status', 'active')
      .eq('tenants.slug', tenantSlug)
      .eq('tenants.status', 'active')
      .maybeSingle();
    if (error || !data?.id || !data?.tenant_id) return null;
    return { id: String(data.id), tenantId: String(data.tenant_id) };
  }

  async getPhoneAuthStatus(tenantSlug?: string, storeSlug?: string) {
    if (!this.centralAuthWhatsapp) {
      return { phoneAuthAvailable: false, routingMode: null };
    }
    const store = await this.resolveActiveStore(tenantSlug, storeSlug);
    if (!store) {
      return { phoneAuthAvailable: false, routingMode: null };
    }
    const resolved = await this.centralAuthWhatsapp.resolveConfigForStore(store.id);
    return {
      phoneAuthAvailable: resolved.available,
      routingMode: resolved.routingMode,
    };
  }

  async sendPhoneOtp(input: ConsumerPhoneOtpSendInput, clientIp: string) {
    const store = await this.resolveActiveStore(input.tenantSlug, input.storeSlug);
    if (!store || !this.centralAuthWhatsapp) {
      throw new ServiceUnavailableException(
        'A verificação por WhatsApp não está disponível nesta loja no momento. Você pode finalizar seu pedido normalmente como visitante.',
      );
    }

    const available = await this.centralAuthWhatsapp.isAvailableForStore(store.id);
    if (!available) {
      throw new ServiceUnavailableException(
        'A verificação por WhatsApp não está disponível nesta loja no momento. Você pode finalizar seu pedido normalmente como visitante.',
      );
    }

    const { data: authz, error: authzErr } = await this.admin.rpc('create_consumer_phone_otp_authorization', {
      p_purpose: 'login',
      p_store_id: store.id,
      p_phone: input.phone,
      p_ip_hash: this.hashOtpIp(clientIp),
      p_auth_user_id: null,
      p_consumer_account_id: null,
      p_privacy_accepted: input.acceptPrivacy === true,
    });

    if (authzErr || !authz || typeof authz !== 'object') {
      throw new ServiceUnavailableException(
        'Não foi possível iniciar a verificação por WhatsApp agora. Você pode finalizar seu pedido como visitante.',
      );
    }

    const outcome = (authz as any).outcome;
    if (outcome === 'cooldown') {
      const wait = Number((authz as any).retryAfterSeconds) || 60;
      throw new BadRequestException(`Aguarde ${wait}s antes de solicitar um novo código.`);
    }
    if (outcome === 'rate_limited') {
      throw new HttpException(
        'Muitas solicitações de código. Aguarde alguns minutos ou continue como visitante.',
        429,
      );
    }
    if (outcome === 'conflict_operational') {
      throw new BadRequestException(
        'Não foi possível enviar o código para este número. Você pode finalizar seu pedido como visitante.',
      );
    }
    if (outcome !== 'created' || typeof (authz as any).id !== 'string') {
      throw new ServiceUnavailableException(
        'Não foi possível iniciar a verificação por WhatsApp agora. Você pode finalizar seu pedido como visitante.',
      );
    }

    const authzId = String((authz as any).id);
    const e164Phone = `+${input.phone}`;
    const anon = this.getStatelessAnon();

    try {
      const { error } = await withTimeout<{ error: any }>(
        anon.auth.signInWithOtp({
          phone: e164Phone,
          options: {
            shouldCreateUser: true,
          },
        }),
        7500,
        'Serviço de verificação temporariamente indisponível. Você pode continuar como visitante.',
      );
      if (error) {
        await this.admin.rpc('fail_consumer_phone_otp_authorization', { p_id: authzId }).then(() => null, () => null);
        const msg = String(error.message || '').toLowerCase();
        if (msg.includes('rate') || msg.includes('limit') || msg.includes('too many') || error.status === 429) {
          throw new HttpException(
            'Muitas tentativas. Aguarde alguns instantes antes de pedir outro código.',
            429,
          );
        }
        throw new ServiceUnavailableException(
          'Não foi possível enviar o código no WhatsApp agora. Tente novamente em instantes ou finalize seu pedido como visitante.',
        );
      }
    } catch (err) {
      if (err instanceof ServiceUnavailableException) {
        await this.admin
          .rpc('finish_consumer_phone_otp_dispatch', { p_id: authzId, p_state: 'uncertain' })
          .then(() => null, () => null);
      } else {
        await this.admin.rpc('fail_consumer_phone_otp_authorization', { p_id: authzId }).then(() => null, () => null);
      }
      if (err instanceof BadRequestException || err instanceof ServiceUnavailableException || err instanceof HttpException) {
        throw err;
      }
      throw new ServiceUnavailableException(
        'Não foi possível enviar o código no WhatsApp agora. Tente novamente em instantes ou finalize seu pedido como visitante.',
      );
    }

    // Confirm the hook actually finished with state = 'sent' before telling the client it was sent.
    const { data: finalRow } = await this.admin
      .from('consumer_phone_otp_authorizations')
      .select('state')
      .eq('id', authzId)
      .maybeSingle();
    if (finalRow?.state !== 'sent') {
      throw new ServiceUnavailableException(
        'Não foi possível confirmar o envio do código no WhatsApp agora. Tente novamente em instantes ou continue como visitante.',
      );
    }

    return {
      sent: true,
      retryAfterSeconds: 60,
      message: 'Código de 6 dígitos enviado para o seu WhatsApp.',
    };
  }

  async verifyPhoneOtp(input: ConsumerPhoneOtpVerifyInput) {
    const store = await this.resolveActiveStore(input.tenantSlug, input.storeSlug);
    if (!store || !this.centralAuthWhatsapp) {
      throw new ServiceUnavailableException(
        'A verificação por WhatsApp não está disponível nesta loja no momento.',
      );
    }
    if (!(await this.centralAuthWhatsapp.isAvailableForStore(store.id))) {
      throw new ServiceUnavailableException(
        'A verificação por WhatsApp não está disponível nesta loja no momento.',
      );
    }

    const { data: beginData, error: beginErr } = await this.admin.rpc('begin_consumer_phone_otp_verification', {
      p_phone: input.phone,
      p_store_id: store.id,
      p_purpose: 'login',
      p_auth_user_id: null,
    });
    if (beginErr || !beginData || typeof beginData !== 'object') {
      throw new ServiceUnavailableException('Não foi possível validar o código agora. Tente novamente.');
    }
    const beginOutcome = (beginData as any).outcome;
    if (beginOutcome === 'expired') {
      throw new UnauthorizedException('Código expirado. Solicite um novo código.');
    }
    if (beginOutcome === 'locked') {
      throw new UnauthorizedException('Número excessivo de tentativas. Solicite um novo código.');
    }
    if (beginOutcome !== 'ok' || typeof (beginData as any).id !== 'string') {
      throw new UnauthorizedException('Código inválido ou expirado. Solicite um novo código.');
    }
    const authzId = String((beginData as any).id);

    const e164Phone = `+${input.phone}`;
    const anon = this.getStatelessAnon();

    let data: any;
    let error: any;
    try {
      const res = await withTimeout<{ data: any; error: any }>(
        anon.auth.verifyOtp({
          phone: e164Phone,
          token: input.code,
          type: 'sms',
        }),
        8000,
        'Não foi possível validar o código agora. Tente novamente em instantes.',
      );
      data = res.data;
      error = res.error;
    } catch (err) {
      if (err instanceof ServiceUnavailableException) throw err;
      throw new ServiceUnavailableException('Serviço de autenticação temporariamente indisponível.');
    }

    if (error || !data?.user || !data?.session?.access_token || !data?.session?.refresh_token) {
      throw new UnauthorizedException('Código inválido ou expirado. Solicite um novo código e tente novamente.');
    }

    if (await this.hasOperationalOrPlatformConflict(data.user.id)) {
      throw new ForbiddenException('Conta não habilitada para o portal do consumidor.');
    }

    const { data: syncData, error: syncErr } = await this.admin.rpc('register_or_sync_phone_consumer_atomic', {
      p_auth_user_id: data.user.id,
      p_phone: input.phone,
      p_full_name: input.fullName ?? null,
      p_authorization_id: authzId,
      p_marketing_opt_in: Boolean(input.marketingOptIn),
      p_whatsapp_opt_in: Boolean(input.whatsappOptIn),
      p_push_opt_in: Boolean(input.pushOptIn),
    });

    if (syncErr || !syncData || typeof syncData !== 'object') {
      throw new ServiceUnavailableException('Não foi possível concluir a verificação da conta.');
    }

    const outcome = (syncData as any).outcome;
    if (outcome === 'conflict_operational' || outcome === 'phone_conflict' || outcome === 'identity_mismatch') {
      throw new ForbiddenException('Este número não pôde ser vinculado a esta sessão.');
    }
    if (outcome === 'expired') {
      throw new UnauthorizedException('Código expirado. Solicite um novo código.');
    }
    if (outcome === 'replay') {
      throw new UnauthorizedException('Este código já foi utilizado. Solicite um novo código.');
    }

    const consumer = (syncData as any).consumer;
    if (!consumer) {
      throw new InternalServerErrorException('Não foi possível carregar o perfil do consumidor.');
    }

    const sessionId = await this.assertConsumerSessionActive(data.user.id, data.session.access_token);
    const jar = await this.requireJarFence(input.jarId ?? null, String(consumer.id), sessionId);

    let claimedOrder: Record<string, unknown> | null = null;
    let claimOrderError: string | null = null;
    if (input.claimOrder) {
      try {
        const verifiedProof = this.verifyGuestClaimProof(input.claimOrder.claimProof, {
          publicToken: input.claimOrder.publicToken,
          tenantId: store.tenantId,
          storeId: store.id,
        });
        if (!verifiedProof || verifiedProof.phone !== input.phone) {
          claimOrderError = 'Não foi possível confirmar a titularidade deste pedido.';
        } else {
          const { data: claimRes, error: claimErr } = await this.admin.rpc('claim_guest_order_verified_phone_atomic', {
            p_consumer_account_id: consumer.id,
            p_tenant_id: store.tenantId,
            p_store_id: store.id,
            p_public_token: input.claimOrder.publicToken,
            p_order_id: verifiedProof.orderId,
          });
          if (!claimErr && claimRes) {
            claimedOrder = claimRes as Record<string, unknown>;
          } else {
            claimOrderError = 'Não foi possível vincular o pedido automaticamente.';
          }
        }
      } catch {
        claimOrderError = 'Não foi possível vincular o pedido automaticamente.';
      }
    }

    return {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      expiresAt: data.session.expires_at ?? null,
      consumer: this.mapConsumerRow(consumer),
      jar,
      ...(claimedOrder ? { claimedOrder } : {}),
      ...(claimOrderError ? { claimOrderError } : {}),
    };
  }

  async sendLinkPhoneOtp(
    consumerCtx: AuthenticatedConsumerContext,
    input: ConsumerLinkPhoneSendInput,
    clientIp: string,
  ) {
    const store = await this.resolveActiveStore(input.tenantSlug, input.storeSlug);
    if (!store || !this.centralAuthWhatsapp) {
      throw new ServiceUnavailableException('A verificação por WhatsApp não está disponível nesta loja no momento.');
    }
    if (!(await this.centralAuthWhatsapp.isAvailableForStore(store.id))) {
      throw new ServiceUnavailableException('A verificação por WhatsApp não está disponível nesta loja no momento.');
    }

    const { data: authz, error: authzErr } = await this.admin.rpc('create_consumer_phone_otp_authorization', {
      p_purpose: 'link',
      p_store_id: store.id,
      p_phone: input.phone,
      p_ip_hash: this.hashOtpIp(clientIp),
      p_auth_user_id: consumerCtx.authUserId,
      p_consumer_account_id: consumerCtx.id,
      p_privacy_accepted: true,
    });
    if (authzErr || !authz || typeof authz !== 'object') {
      throw new ServiceUnavailableException('Não foi possível iniciar a verificação do celular agora.');
    }
    const outcome = (authz as any).outcome;
    if (outcome === 'cooldown') {
      const wait = Number((authz as any).retryAfterSeconds) || 60;
      throw new BadRequestException(`Aguarde ${wait}s antes de solicitar um novo código.`);
    }
    if (outcome === 'rate_limited') {
      throw new HttpException('Muitas solicitações de código. Aguarde alguns minutos.', 429);
    }
    if (outcome === 'conflict_operational') {
      throw new BadRequestException('Não foi possível iniciar a verificação deste número.');
    }
    if (outcome !== 'created' || typeof (authz as any).id !== 'string') {
      throw new ServiceUnavailableException('Não foi possível iniciar a verificação do celular agora.');
    }
    const authzId = String((authz as any).id);

    const e164Phone = `+${input.phone}`;
    const supabaseUrl = this.config.get<string>('SUPABASE_URL')?.trim()?.replace(/\/$/, '');
    const anonKey =
      this.config.get<string>('SUPABASE_PUBLISHABLE_KEY')?.trim() ||
      this.config.get<string>('SUPABASE_ANON_KEY')?.trim();
    if (!supabaseUrl || !anonKey) {
      await this.admin.rpc('fail_consumer_phone_otp_authorization', { p_id: authzId }).then(() => null, () => null);
      throw new ServiceUnavailableException('Configuração do servidor de autenticação incompleta.');
    }

    try {
      const res = await fetch(`${supabaseUrl}/auth/v1/user`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          apikey: anonKey,
          Authorization: `Bearer ${consumerCtx.accessToken}`,
        },
        body: JSON.stringify({ phone: e164Phone }),
        signal: AbortSignal.timeout(7500),
      });
      if (!res.ok) {
        await this.admin.rpc('fail_consumer_phone_otp_authorization', { p_id: authzId }).then(() => null, () => null);
        throw new BadRequestException('Não foi possível iniciar a verificação deste número. Verifique se já não está em uso.');
      }
    } catch (err) {
      if (err instanceof BadRequestException) {
        throw err;
      }
      await this.admin
        .rpc('finish_consumer_phone_otp_dispatch', { p_id: authzId, p_state: 'uncertain' })
        .then(() => null, () => null);
      throw new ServiceUnavailableException('Não foi possível enviar o código no WhatsApp agora. Tente novamente.');
    }

    const { data: finalRow } = await this.admin
      .from('consumer_phone_otp_authorizations')
      .select('state')
      .eq('id', authzId)
      .maybeSingle();
    if (finalRow?.state !== 'sent') {
      throw new ServiceUnavailableException('Não foi possível confirmar o envio do código no WhatsApp agora.');
    }

    return {
      sent: true,
      retryAfterSeconds: 60,
      message: 'Código de 6 dígitos enviado para o seu WhatsApp.',
    };
  }

  async verifyLinkPhoneOtp(
    consumerCtx: AuthenticatedConsumerContext,
    input: ConsumerLinkPhoneVerifyInput,
    jarId?: string | null,
  ) {
    const store = await this.resolveActiveStore(input.tenantSlug, input.storeSlug);
    if (!store || !this.centralAuthWhatsapp) {
      throw new ServiceUnavailableException('A verificação por WhatsApp não está disponível nesta loja no momento.');
    }
    if (!(await this.centralAuthWhatsapp.isAvailableForStore(store.id))) {
      throw new ServiceUnavailableException('A verificação por WhatsApp não está disponível nesta loja no momento.');
    }

    const { data: beginData, error: beginErr } = await this.admin.rpc('begin_consumer_phone_otp_verification', {
      p_phone: input.phone,
      p_store_id: store.id,
      p_purpose: 'link',
      p_auth_user_id: consumerCtx.authUserId,
    });
    if (beginErr || !beginData || typeof beginData !== 'object') {
      throw new ServiceUnavailableException('Não foi possível validar o código agora.');
    }
    const beginOutcome = (beginData as any).outcome;
    if (beginOutcome === 'expired') {
      throw new BadRequestException({
        code: 'OTP_EXPIRED',
        message: 'Código expirado. Solicite um novo código.',
      });
    }
    if (beginOutcome === 'locked') {
      throw new BadRequestException({
        code: 'OTP_LOCKED',
        message: 'Número excessivo de tentativas. Solicite um novo código.',
      });
    }
    if (beginOutcome !== 'ok' || typeof (beginData as any).id !== 'string') {
      throw new BadRequestException({
        code: 'OTP_INVALID',
        message: 'Código inválido ou expirado.',
      });
    }
    const authzId = String((beginData as any).id);

    const supabaseUrl = this.config.get<string>('SUPABASE_URL')?.trim()?.replace(/\/$/, '');
    const anonKey =
      this.config.get<string>('SUPABASE_PUBLISHABLE_KEY')?.trim() ||
      this.config.get<string>('SUPABASE_ANON_KEY')?.trim();
    if (!supabaseUrl || !anonKey) {
      throw new ServiceUnavailableException('Configuração do servidor de autenticação incompleta.');
    }

    const e164Phone = `+${input.phone}`;
    let res: Response;
    try {
      res = await fetch(`${supabaseUrl}/auth/v1/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: anonKey,
          Authorization: `Bearer ${consumerCtx.accessToken}`,
        },
        body: JSON.stringify({
          type: 'phone_change',
          phone: e164Phone,
          token: input.code,
        }),
        signal: AbortSignal.timeout(7500),
      });
    } catch {
      throw new ServiceUnavailableException('Serviço de autenticação temporariamente indisponível.');
    }
    const payload = (await res.json().catch(() => null)) as any;
    if (res.status === 401 && String(payload?.error_code || payload?.code || '').includes('session')) {
      throw new UnauthorizedException('Sessão expirada ou inválida. Entre novamente.');
    }
    const verifiedUser = payload?.user ?? payload;
    if (!res.ok || !verifiedUser?.id || verifiedUser.id !== consumerCtx.authUserId) {
      throw new BadRequestException({
        code: 'OTP_INVALID',
        message: 'Código inválido ou expirado.',
      });
    }

    const { data: linkRes, error: linkErr } = await this.admin.rpc('link_verified_phone_to_consumer_atomic', {
      p_consumer_account_id: consumerCtx.id,
      p_auth_user_id: consumerCtx.authUserId,
      p_phone: input.phone,
      p_authorization_id: authzId,
    });
    if (linkErr || !linkRes || typeof linkRes !== 'object') {
      throw new ServiceUnavailableException('Não foi possível vincular o número verificado.');
    }
    if ((linkRes as any).outcome === 'expired') {
      throw new BadRequestException({
        code: 'OTP_EXPIRED',
        message: 'Código expirado. Solicite um novo código.',
      });
    }
    if ((linkRes as any).outcome === 'phone_conflict') {
      throw new ConflictException('Este número de celular já está associado a outra conta.');
    }
    if ((linkRes as any).outcome !== 'linked' || !(linkRes as any).consumer) {
      throw new BadRequestException('Não foi possível atualizar seu número de celular.');
    }

    let sessionUpdate: {
      accessToken: string;
      refreshToken: string | null;
      expiresAt: number | null;
      jar: { jarId: string; jarGen: number };
    } | null = null;
    if (typeof payload?.access_token === 'string' && payload.access_token) {
      const sessionId = await this.assertConsumerSessionActive(consumerCtx.authUserId, payload.access_token);
      const jar = await this.requireJarFence(jarId ?? null, consumerCtx.id, sessionId);
      sessionUpdate = {
        accessToken: payload.access_token,
        refreshToken: typeof payload.refresh_token === 'string' ? payload.refresh_token : null,
        expiresAt: typeof payload.expires_at === 'number' ? payload.expires_at : null,
        jar,
      };
    }

    return {
      linked: true,
      consumer: this.mapConsumerRow((linkRes as any).consumer),
      ...(sessionUpdate ? sessionUpdate : {}),
    };
  }

  async handleGotrueSendSmsHook(
    headers: Record<string, string | string[] | undefined>,
    rawBody: string,
  ) {
    if (!this.centralAuthWhatsapp) {
      throw new ServiceUnavailableException('Serviço de WhatsApp central não inicializado.');
    }
    if (!this.centralAuthWhatsapp.verifyGotrueHookSignature(headers, rawBody)) {
      throw new UnauthorizedException('Assinatura do webhook inválida.');
    }

    let parsed: {
      user?: { id?: string; phone?: string; new_phone?: string; phone_change?: string };
      sms?: { otp?: string; phone?: string };
    };
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      throw new BadRequestException('Payload JSON inválido.');
    }

    const rawId = headers['webhook-id'] ?? headers['Webhook-Id'];
    const webhookId = (Array.isArray(rawId) ? rawId[0] : rawId)?.trim() ?? '';
    const gotrueUserId = typeof parsed?.user?.id === 'string' ? parsed.user.id.trim() : '';
    const userPhone = typeof parsed?.user?.phone === 'string' ? parsed.user.phone.trim() : '';
    const userNewPhone =
      typeof parsed?.user?.new_phone === 'string' && parsed.user.new_phone.trim()
        ? parsed.user.new_phone.trim()
        : typeof parsed?.user?.phone_change === 'string'
          ? parsed.user.phone_change.trim()
          : '';
    const smsPhone = typeof parsed?.sms?.phone === 'string' ? parsed.sms.phone.trim() : '';
    const otp = typeof parsed?.sms?.otp === 'string' ? parsed.sms.otp.trim() : '';

    if (!webhookId || !UUID_RE.test(gotrueUserId) || !/^\d{6}$/.test(otp) || (!userPhone && !userNewPhone)) {
      throw new BadRequestException('Payload de verificação incompleto.');
    }

    const { data: claim, error: claimErr } = await this.admin.rpc('claim_consumer_phone_otp_dispatch', {
      p_webhook_id: webhookId,
      p_user_phone: userPhone || null,
      p_user_new_phone: userNewPhone || null,
      p_sms_phone: smsPhone || null,
      p_gotrue_user_id: gotrueUserId,
    });

    if (claimErr || !claim || typeof claim !== 'object') {
      throw new ServiceUnavailableException('Não foi possível validar autorização de envio.');
    }

    if ((claim as any).outcome !== 'authorized' || typeof (claim as any).id !== 'string') {
      throw new ForbiddenException('Envio de código não autorizado.');
    }

    const authzId = String((claim as any).id);
    const storeId = String((claim as any).storeId);
    const destinationPhone = String((claim as any).phone);

    const result = await this.centralAuthWhatsapp.dispatchOtp({
      storeId,
      phone: destinationPhone,
      otpCode: otp,
    });

    if (result.state === 'accepted') {
      const { data: finished, error: finishErr } = await this.admin.rpc('finish_consumer_phone_otp_dispatch', {
        p_id: authzId,
        p_state: 'sent',
      });
      if (finishErr || finished !== true) {
        await this.admin
          .rpc('finish_consumer_phone_otp_dispatch', { p_id: authzId, p_state: 'uncertain' })
          .then(() => null, () => null);
        throw new ServiceUnavailableException('Não foi possível confirmar a persistência do envio do código.');
      }
      return {};
    }

    if (result.state === 'uncertain') {
      await this.admin
        .rpc('finish_consumer_phone_otp_dispatch', { p_id: authzId, p_state: 'uncertain' })
        .then(() => null, () => null);
      throw new ServiceUnavailableException('Não foi possível confirmar o envio do código no provedor.');
    }

    await this.admin
      .rpc('finish_consumer_phone_otp_dispatch', { p_id: authzId, p_state: 'failed' })
      .then(() => null, () => null);
    throw new ServiceUnavailableException('Canal de verificação indisponível no momento.');
  }
}

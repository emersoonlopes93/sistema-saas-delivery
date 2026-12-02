import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  ServiceUnavailableException,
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
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import type { AuthenticatedConsumerContext } from './consumer-auth.guard.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeSafePath(pathname: string): string | null {
  if (!pathname || !pathname.startsWith('/') || pathname.startsWith('//')) return null;
  if (pathname.includes('\\') || pathname.includes('@') || pathname.includes('..')) return null;
  if (!pathname.startsWith('/menu/')) return null;
  return pathname;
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

@Injectable()
export class ConsumerAuthService {
  private readonly logger = new Logger(ConsumerAuthService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly config: ConfigService,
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

  private async safeCompensatingDeleteNewUser(authUserId: string, userCreatedAt?: string): Promise<void> {
    const createdMs = userCreatedAt ? Date.parse(userCreatedAt) : NaN;
    if (!Number.isFinite(createdMs) || Date.now() - createdMs > 60_000) {
      return;
    }
    // Verifica explicitamente que não existe nenhuma identidade/associação persistida antes de compensar.
    const [platRes, tmRes, smRes, profRes, clsRes, caRes] = await Promise.all([
      this.admin.from('platform_users').select('user_id').eq('user_id', authUserId).maybeSingle(),
      this.admin.from('tenant_memberships').select('user_id').eq('user_id', authUserId).limit(1).maybeSingle(),
      this.admin.from('store_memberships').select('user_id').eq('user_id', authUserId).limit(1).maybeSingle(),
      this.admin.from('profiles').select('id').eq('id', authUserId).maybeSingle(),
      this.admin.from('identity_classifications').select('auth_user_id').eq('auth_user_id', authUserId).maybeSingle(),
      this.admin.from('consumer_accounts').select('id').eq('auth_user_id', authUserId).maybeSingle(),
    ]);
    if (
      platRes.error || tmRes.error || smRes.error || profRes.error || clsRes.error || caRes.error ||
      platRes.data || tmRes.data || smRes.data || profRes.data || clsRes.data || caRes.data
    ) {
      return;
    }
    try {
      const { error } = await this.admin.auth.admin.deleteUser(authUserId);
      if (error) {
        this.logger.warn(`Compensação de usuário Auth ${authUserId} falhou: ${error.message}`);
      }
    } catch (err) {
      this.logger.warn(`Compensação de usuário Auth ${authUserId} lançou erro: ${err instanceof Error ? err.message : String(err)}`);
    }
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
      await this.safeCompensatingDeleteNewUser(data.user.id, data.user.created_at);
      throw new InternalServerErrorException('Não foi possível concluir o cadastro no momento.');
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

    if (data.session?.access_token) {
      await this.assertConsumerSessionActive(data.user.id, data.session.access_token);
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

    if (error || !data?.user || !data?.session?.access_token || !data?.session?.refresh_token) {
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
      const { error: verErr } = await this.admin
        .from('consumer_accounts')
        .update({ email_verified: true })
        .eq('id', consumer.id);
      if (verErr) {
        throw new InternalServerErrorException('Não foi possível atualizar a verificação da conta.');
      }
      consumer.email_verified = true;
    }

    await this.assertConsumerSessionActive(data.user.id, data.session.access_token);

    return {
      accessToken: data.session.access_token,
      refreshToken: data.session.refresh_token,
      expiresAt: data.session.expires_at ?? null,
      consumer: this.mapConsumerRow(consumer),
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
      if (action === 'revoked') {
        throw new UnauthorizedException('Sessão revogada. Entre novamente.');
      }

      if (action === 'hit') {
        const decrypted = this.decryptRefreshPayload(String((slotData as any).encryptedPayload || ''));
        const cachedUserId = String((slotData as any).authUserId || '');
        if (!decrypted || !cachedUserId) {
          throw new UnauthorizedException('Sessão expirada. Entre novamente.');
        }
        const consumer = await this.loadVerifiedActiveConsumer(cachedUserId, decrypted.accessToken);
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
        const anon = this.getStatelessAnon();
        try {
          const { data, error } = await anon.auth.refreshSession({
            refresh_token: input.refreshToken,
          });

          if (error || !data?.user || !data?.session?.access_token) {
            await this.admin.rpc('complete_consumer_refresh_slot', {
              p_token_hash: tokenHash,
              p_owner_id: ownerId,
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
            p_auth_user_id: data.user.id,
            p_auth_session_id: sessionId,
            p_encrypted_payload: encryptedPayload,
            p_success: true,
          });
          if (compErr || (compData as any)?.revoked === true) {
            throw new UnauthorizedException('Sessão revogada. Entre novamente.');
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
    let directRecoveryAmr = false;
    let callbackOtpClaims: { amrMethods: string[]; otpTimestamp: number | null } = {
      amrMethods: [],
      otpTimestamp: null,
    };

    if (input.code) {
      const { data, error } = await anon.auth.exchangeCodeForSession(input.code);
      if (error || !data?.user || !data?.session?.access_token) {
        throw new UnauthorizedException('Link de confirmação ou recuperação inválido ou expirado.');
      }
      user = data.user;
      session = data.session;
      const claims = extractJwtClaims(data.session.access_token);
      directRecoveryAmr = claims.amrMethods.includes('recovery');
      callbackOtpClaims = { amrMethods: claims.amrMethods, otpTimestamp: claims.otpTimestamp };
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
      directRecoveryAmr = otpType === 'recovery' || claims.amrMethods.includes('recovery');
      callbackOtpClaims = { amrMethods: claims.amrMethods, otpTimestamp: claims.otpTimestamp };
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

      directRecoveryAmr =
        accessClaims.amrMethods.includes('recovery') || rotatedClaims.amrMethods.includes('recovery');
      callbackOtpClaims = {
        amrMethods: Array.from(new Set([...accessClaims.amrMethods, ...rotatedClaims.amrMethods])),
        otpTimestamp: accessClaims.otpTimestamp ?? rotatedClaims.otpTimestamp,
      };
      user = { ...verifiedUser, ...rotatedData.user, recovery_sent_at: verifiedUser.recovery_sent_at ?? rotatedData.user.recovery_sent_at };
      session = rotatedData.session;
    }

    if (!user || !session?.access_token) {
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

    const wasAlreadyEmailVerified = Boolean(consumer.email_verified);
    if (!wasAlreadyEmailVerified) {
      const { error: verErr } = await this.admin
        .from('consumer_accounts')
        .update({ email_verified: true })
        .eq('id', consumer.id);
      if (verErr) {
        throw new InternalServerErrorException('Não foi possível registrar a confirmação do e-mail.');
      }
      consumer.email_verified = true;
    }

    // GoTrue v2 emite amr=[{method:"otp",timestamp}] em /verify?type=recovery: correlaciona OTP real + e-mail já verificado + recovery_sent_at recente
    let serverVerifiedRecovery = directRecoveryAmr;
    if (
      !serverVerifiedRecovery &&
      input.type === 'recovery' &&
      wasAlreadyEmailVerified &&
      callbackOtpClaims.amrMethods.includes('otp') &&
      callbackOtpClaims.otpTimestamp !== null
    ) {
      let recoverySentAt = (user as any).recovery_sent_at as string | undefined;
      if (!recoverySentAt) {
        try {
          const { data: adminUserData } = await this.admin.auth.admin.getUserById(user.id);
          recoverySentAt = (adminUserData?.user as any)?.recovery_sent_at;
        } catch {
          recoverySentAt = undefined;
        }
      }
      const recoverySentSec = recoverySentAt ? Math.floor(Date.parse(recoverySentAt) / 1000) : NaN;
      if (
        Number.isFinite(recoverySentSec) &&
        callbackOtpClaims.otpTimestamp >= recoverySentSec - 2 &&
        callbackOtpClaims.otpTimestamp <= recoverySentSec + 86400
      ) {
        serverVerifiedRecovery = true;
      }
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

    return {
      ok: true,
      type: serverVerifiedRecovery ? 'recovery' : input.type === 'recovery' ? 'email' : (input.type || 'email'),
      isRecovery: serverVerifiedRecovery,
      accessToken: session.access_token,
      refreshToken: session.refresh_token ?? null,
      expiresAt: session.expires_at ?? null,
      consumer: this.mapConsumerRow(consumer),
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

    if (!hasJwtRecoveryAmr && !hasServerRecordedRecovery) {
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

    const { data, error } = await this.admin.auth.admin.updateUserById(consumerCtx.authUserId, {
      password: input.password,
    });
    if (error || !data?.user) {
      throw new InternalServerErrorException('Não foi possível atualizar a senha.');
    }

    const { error: revErr } = await this.admin.rpc('revoke_consumer_sessions_atomic', {
      p_auth_user_id: consumerCtx.authUserId,
      p_session_id: consumerCtx.sessionId,
      p_scope: 'global',
      p_reason: 'password_changed',
    });
    if (revErr) {
      throw new InternalServerErrorException('Senha alterada, mas falhou ao revogar as sessões anteriores.');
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

    if (remoteError) {
      throw new BadGatewayException({
        ok: false,
        localRevoked: true,
        remoteRevoked: false,
        scope,
        message: 'Sessão encerrada no banco, mas falhou a confirmação remota no provedor de autenticação.',
      });
    }

    return {
      ok: true,
      localRevoked: true,
      remoteRevoked: true,
      scope,
    };
  }
}

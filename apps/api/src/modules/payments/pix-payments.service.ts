import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { hasPermission, Permissions } from '@saas/permissions';
import { EntitlementsGuard } from '../../core/guards/entitlements.guard.js';
import { StoreGuard } from '../../core/guards/store.guard.js';
import { TenantGuard } from '../../core/guards/tenant.guard.js';
import type {
  AppliedCommissionSnapshot,
  CommissionRuleVersion,
  PaymentActivation,
  ProviderCapabilities,
} from '@saas/contracts';
import {
  computePixSplit,
  createChargeCommissionSnapshot,
  evaluateCommissionEligibility,
  MERCADO_PAGO_DEFAULT_CAPABILITIES,
  PREFERRED_PAYMENT_PROVIDER_CODE,
  resolveChargeProviderCode,
  resolveEffectiveCommissionRule,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import {
  generatePkcePair,
  mercadoPagoPixExpiresAt,
  normalizeMercadoPagoDeviceSessionId,
  isMercadoPagoPaymentNotification,
  MercadoPagoPixProvider,
  MercadoPagoWebhookInput,
} from './mercado-pago.pix.provider.js';
import { PaymentProviderRegistry } from './payment-provider.registry.js';
import { MercadoPagoFinanceBridgeService } from './mercado-pago-finance-bridge.service.js';
import {
  decryptPaymentSecret,
  encryptPaymentSecret,
} from './payment-secrets.crypto.js';
import { pixRecoveryTestBarrier } from './pix-recovery-test-hook.js';
import { extractMercadoPagoSettlementEvidence, PixReconciliationService } from './pix-reconciliation.service.js';
import { resolvePixHomologationSplit } from './pix-split-homologation.policy.js';
import {
  activeOnlinePixAccountQuery,
  resolveOnlinePixCheckoutEnvironment,
} from './online-pix-checkout.policy.js';

export interface StartMercadoPagoOAuthInput {
  environment?: 'sandbox' | 'production';
  actorUserId?: string;
}

export interface CompleteMercadoPagoOAuthInput {
  code: string;
  state: string;
  environment?: 'sandbox' | 'production';
}

export type OAuthErrorCategory =
  | 'credentials'
  | 'pkce'
  | 'redirect_uri'
  | 'token_exchange'
  | 'identity'
  | 'environment'
  | 'persistence'
  | 'replay'
  | 'expired'
  | 'blocked'
  | 'revoked'
  | 'superseded';

function sanitizeOAuthErrorMessage(msg: string): string {
  return String(msg || 'Falha OAuth Mercado Pago')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/\b(APP_USR|TEST|TG)-[A-Za-z0-9\-_]+/gi, '[REDACTED]')
    .replace(/(access_token|refresh_token|client_secret|code|state|code_verifier)=([^\s&]+)/gi, '$1=[REDACTED]')
    .slice(0, 400);
}

function classifyOAuthTokenError(code: string, message: string): OAuthErrorCategory {
  const lower = `${code} ${message}`.toLowerCase();
  if (lower.includes('provider_disabled') || lower.includes('invalid_client') || lower.includes('client_id') || lower.includes('client_secret')) {
    return 'credentials';
  }
  if (lower.includes('redirect_uri')) {
    return 'redirect_uri';
  }
  if (lower.includes('code_verifier') || lower.includes('code_challenge') || lower.includes('pkce')) {
    return 'pkce';
  }
  return 'token_exchange';
}

export interface CreateOnlinePixChargeInput {
  orderId: string;
  idempotencyKey?: string;
  description?: string;
  payerEmail?: string;
  deviceSessionId?: unknown;
  expiresInSeconds?: number;
  environment?: 'sandbox' | 'production';
}

const PIX_REJECTION_MESSAGE = 'O Mercado Pago recusou a cobrança Pix. O pedido continua com pagamento pendente.';

function isRejectedPixCharge(charge: { status: string; last_provider_status?: string | null }): boolean {
  return charge.status === 'failed' || (
    ['pending', 'expired'].includes(charge.status) && charge.last_provider_status?.toLowerCase() === 'rejected'
  );
}

const pixPayerEmailSchema = z.string().trim().max(254).email()
  .refine((email) => !email.toLowerCase().endsWith('@clientes.pedehub.local'));

export interface RefundOnlinePixChargeInput {
  amountCents?: number;
  reason?: string;
  idempotencyKey?: string;
}

@Injectable()
export class PixPaymentsService {
  private readonly logger = new Logger(PixPaymentsService.name);
  private readonly refreshInFlight = new Map<string, Promise<string>>();

  constructor(
    private readonly supabase: SupabaseService,
    private readonly registry: PaymentProviderRegistry,
    @Optional() @Inject(MercadoPagoFinanceBridgeService) private readonly financeBridge?: MercadoPagoFinanceBridgeService,
  ) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  private isExpectedLiveMode(account: Record<string, any>, liveMode: boolean | null | undefined): boolean {
    if (account.environment === 'sandbox') {
      return liveMode === false;
    }
    if (account.environment === 'production') {
      return liveMode === true;
    }
    return false;
  }

  private isEmergencyBlocked(account: Record<string, any> | null | undefined): boolean {
    return Boolean(account?.emergency_blocked);
  }

  private hasVerifiedProviderAuthorization(account: Record<string, any>): boolean {
    return account.auth_status === 'authorized'
      && Boolean(account.oauth_access_token_enc && account.external_account_id)
      && this.isExpectedLiveMode(account, account.verified_live_mode);
  }

  private extractActivation(account: Record<string, any> | null): PaymentActivation {
    if (!account) {
      return {
        providerEnabled: false,
        tenantEnabled: false,
        pixEnabled: false,
        splitEnabled: false,
        requireNativeSplit: false,
        allowLedgerReceivable: false,
        marketplaceContractEnabled: false,
      };
    }
    return {
      providerEnabled: Boolean(account.provider_enabled),
      tenantEnabled: Boolean(account.tenant_enabled),
      pixEnabled: Boolean(account.pix_enabled),
      splitEnabled: Boolean(account.split_enabled),
      requireNativeSplit: Boolean(account.require_native_split),
      allowLedgerReceivable: Boolean(account.allow_ledger_receivable),
      marketplaceContractEnabled: Boolean(account.marketplace_contract_enabled),
    };
  }

  private extractCapabilities(account: Record<string, any> | null): ProviderCapabilities {
    const raw = account?.verified_capabilities;
    if (!raw || typeof raw !== 'object') {
      return MERCADO_PAGO_DEFAULT_CAPABILITIES;
    }
    return {
      ...MERCADO_PAGO_DEFAULT_CAPABILITIES,
      ...raw,
    };
  }

  async getProviderAccountStatus(
    tenantId: string,
    storeId: string,
    providerCode: string = PREFERRED_PAYMENT_PROVIDER_CODE,
    environment: 'sandbox' | 'production' = 'production',
  ) {
    const account = await this.findExactProviderAccount(tenantId, storeId, providerCode, environment);
    const { data: latestAttempt } = await this.db
      .from('payment_oauth_attempts')
      .select('id, status, error_category, error_code, error_message, created_at, completed_at')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('provider_code', providerCode)
      .eq('environment', environment)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    const latestOAuthAttempt = latestAttempt
      ? {
          diagnosticId: String(latestAttempt.id),
          status: String(latestAttempt.status),
          errorCategory: latestAttempt.error_category ? String(latestAttempt.error_category) : null,
          errorCode: latestAttempt.error_code ? String(latestAttempt.error_code) : null,
          errorMessage: latestAttempt.error_message ? String(latestAttempt.error_message) : null,
          createdAt: String(latestAttempt.created_at),
          completedAt: latestAttempt.completed_at ? String(latestAttempt.completed_at) : null,
        }
      : null;

    if (!account) {
      return {
        configured: false,
        providerCode,
        environment,
        authStatus: 'disconnected',
        canEnablePix: false,
        externalAccountId: null,
        lastErrorCode: latestOAuthAttempt?.errorCode ?? null,
        lastErrorMessage: latestOAuthAttempt?.errorMessage ?? null,
        latestOAuthAttempt,
        activation: this.extractActivation(null),
        capabilities: MERCADO_PAGO_DEFAULT_CAPABILITIES,
      };
    }

    return {
      configured: true,
      id: account.id,
      providerCode: account.provider_code,
      environment: account.environment,
      authStatus: account.auth_status,
      canEnablePix: account.provider_code === PREFERRED_PAYMENT_PROVIDER_CODE
        && resolveOnlinePixCheckoutEnvironment() === environment
        && !this.isEmergencyBlocked(account)
        && account.refresh_state !== 'reauthorization_required'
        && this.hasVerifiedProviderAuthorization(account),
      refreshState: account.refresh_state ?? 'idle',
      emergencyBlocked: Boolean(account.emergency_blocked),
      emergencyBlockedAt: account.emergency_blocked_at ?? null,
      emergencyBlockedReason: account.emergency_blocked_reason ?? null,
      externalAccountId: account.external_account_id,
      externalPublicKey: account.external_public_key,
      tokenExpiresAt: account.token_expires_at,
      authorizedAt: account.authorized_at,
      lastErrorCode: account.last_error_code ?? latestOAuthAttempt?.errorCode ?? null,
      lastErrorMessage: account.last_error_message ?? latestOAuthAttempt?.errorMessage ?? null,
      latestOAuthAttempt,
      activation: this.extractActivation(account),
      capabilities: this.extractCapabilities(account),
    };
  }

  async configureSelfServicePix(
    tenantId: string,
    storeId: string,
    providerCode: string = PREFERRED_PAYMENT_PROVIDER_CODE,
    input: { environment?: 'sandbox' | 'production'; pixEnabled: boolean },
  ) {
    const environment = input.environment ?? 'production';
    if (input.pixEnabled && (
      providerCode !== PREFERRED_PAYMENT_PROVIDER_CODE
      || resolveOnlinePixCheckoutEnvironment() !== environment
    )) {
      throw new ForbiddenException('Pix online indisponível no ambiente selecionado.');
    }
    const account = await this.findExactProviderAccount(tenantId, storeId, providerCode, environment);
    if (!account) {
      throw new NotFoundException('Conta de provedor de pagamento não encontrada para esta unidade.');
    }
    if (input.pixEnabled) {
      if (this.isEmergencyBlocked(account)) {
        throw new ForbiddenException('Conta bloqueada emergencialmente pela plataforma.');
      }
      if (!this.hasVerifiedProviderAuthorization(account)) {
        throw new ConflictException('Conecte e autorize a conta Mercado Pago via OAuth antes de habilitar Pix online.');
      }
      if (account.refresh_state === 'reauthorization_required') {
        throw new ConflictException('Reautorização OAuth necessária antes de habilitar Pix online.');
      }
    }

    let update = this.db
      .from('payment_provider_accounts')
      .update({
        ...(input.pixEnabled ? { provider_enabled: true } : {}),
        tenant_enabled: input.pixEnabled,
        pix_enabled: input.pixEnabled,
        updated_at: new Date(Math.max(Date.now(), Date.parse(account.updated_at) + 1)).toISOString(),
      })
      .eq('id', account.id)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('provider_code', providerCode)
      .eq('environment', environment);
    if (input.pixEnabled) {
      update = update.eq('updated_at', account.updated_at)
        .eq('emergency_blocked', false)
        .eq('auth_status', 'authorized')
        .eq('verified_live_mode', environment === 'production')
        .neq('refresh_state', 'reauthorization_required')
        .not('oauth_access_token_enc', 'is', null)
        .eq('external_account_id', account.external_account_id);
    }
    const { data: updated, error } = await update.select('id').maybeSingle();

    if (error) {
      throw new InternalServerErrorException('Falha ao atualizar configuração Pix online.');
    }
    if (!updated) {
      throw new ConflictException('A configuração da conta mudou. Consulte o estado atual antes de reenviar.');
    }

    return this.getProviderAccountStatus(tenantId, storeId, providerCode, environment);
  }

  async startMercadoPagoAuthorization(
    tenantId: string,
    storeId: string,
    input: StartMercadoPagoOAuthInput = {},
  ) {
    const environment = input.environment ?? 'production';
    const mp = this.registry.getMercadoPagoProvider();
    const state = randomBytes(24).toString('base64url');
    const stateHash = createHash('sha256').update(state, 'utf8').digest('hex');
    const { codeVerifier, codeChallenge } = generatePkcePair();

    const encryptedVerifier = encryptPaymentSecret(codeVerifier, {
      tenantId,
      storeId,
      providerCode: mp.code,
      field: 'oauth_code_verifier_enc',
    });

    const urlResult = mp.buildAuthorizationUrl({ state, codeChallenge });
    if (!urlResult.ok) {
      throw new BadRequestException(urlResult.error.message);
    }

    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    let diagnosticId: string | null = null;

    if (input.actorUserId) {
      const { data: startRes, error: startErr } = await this.db.rpc('start_mercado_pago_oauth_attempt', {
        p_tenant_id: tenantId,
        p_store_id: storeId,
        p_actor_user_id: input.actorUserId,
        p_provider_code: mp.code,
        p_environment: environment,
        p_state_hash: stateHash,
        p_code_verifier_enc: encryptedVerifier.ciphertext,
        p_encryption_key_id: encryptedVerifier.keyId,
        p_expires_at: expiresAt,
      });
      if (startErr) {
        if (String(startErr.message || '').includes('emergency_blocked')) {
          throw new ForbiddenException('Conta bloqueada emergencialmente pela plataforma.');
        }
        throw new InternalServerErrorException('Falha ao iniciar fluxo OAuth Mercado Pago: ' + startErr.message);
      }
      diagnosticId = startRes?.attemptId ? String(startRes.attemptId) : null;
    } else {
      const nowIso = new Date().toISOString();
      const existing = await this.findExactProviderAccount(tenantId, storeId, mp.code, environment);
      if (existing) {
        if (this.isEmergencyBlocked(existing)) {
          throw new ForbiddenException('Conta bloqueada emergencialmente pela plataforma.');
        }
        const { error } = await this.db
          .from('payment_provider_accounts')
          .update({
            auth_status: existing.auth_status === 'authorized' ? 'authorized' : 'pending',
            oauth_state_hash: stateHash,
            oauth_code_verifier_enc: encryptedVerifier.ciphertext,
            oauth_state_expires_at: expiresAt,
            encryption_key_id: encryptedVerifier.keyId,
            updated_at: nowIso,
          })
          .eq('id', existing.id)
          .eq('tenant_id', tenantId);
        if (error) {
          throw new InternalServerErrorException('Falha ao iniciar fluxo OAuth Mercado Pago: ' + error.message);
        }
      } else {
        const { error } = await this.db.from('payment_provider_accounts').insert({
          tenant_id: tenantId,
          store_id: storeId,
          provider_code: mp.code,
          environment,
          auth_status: 'pending',
          oauth_state_hash: stateHash,
          oauth_code_verifier_enc: encryptedVerifier.ciphertext,
          oauth_state_expires_at: expiresAt,
          encryption_key_id: encryptedVerifier.keyId,
        });
        if (error) {
          throw new InternalServerErrorException('Falha ao registrar conta OAuth Mercado Pago: ' + error.message);
        }
      }
    }

    return {
      providerCode: mp.code,
      environment,
      authorizationUrl: urlResult.value,
      state,
      expiresAt,
      diagnosticId,
    };
  }

  private async assertUserCanManageStoreIntegrations(
    actorUserId: string,
    tenantId: string,
    storeId: string,
    diagnosticId: string,
  ): Promise<void> {
    if (!actorUserId) {
      throw new ForbiddenException({
        message: 'Usuário autenticado obrigatório para concluir autorização OAuth.',
        errorCategory: 'identity',
        errorCode: 'oauth_actor_missing',
        diagnosticId,
      });
    }

    const syntheticRequest: Record<string, any> = {
      user: { id: actorUserId },
      headers: {
        'x-tenant-id': tenantId,
        'x-store-id': storeId,
      },
      params: {},
    };
    const syntheticContext: any = {
      switchToHttp: () => ({ getRequest: () => syntheticRequest }),
      getHandler: () => (() => undefined),
      getClass: () => PixPaymentsService,
    };

    try {
      await new TenantGuard(this.supabase).canActivate(syntheticContext);
      await new StoreGuard(this.supabase).canActivate(syntheticContext);
      const role = syntheticRequest.tenant?.role;
      if (!role || !hasPermission(role, Permissions.INTEGRATIONS_MANAGE)) {
        throw new ForbiddenException('Permissão insuficiente para gerenciar integrações desta loja.');
      }
      await new EntitlementsGuard(
        { getAllAndOverride: () => 'catalog' } as any,
        this.supabase,
      ).canActivate(syntheticContext);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Acesso negado para concluir autorização OAuth.';
      throw new ForbiddenException({
        message: msg,
        errorCategory: 'identity',
        errorCode: 'oauth_authorization_forbidden',
        diagnosticId,
      });
    }
  }

  async completeMercadoPagoAuthorizationFromCallback(
    actorUserId: string,
    input: CompleteMercadoPagoOAuthInput,
  ) {
    const incomingStateHash = createHash('sha256').update(input.state, 'utf8').digest('hex');
    const { data: attempt, error: attemptErr } = await this.db
      .from('payment_oauth_attempts')
      .select('*')
      .eq('state_hash', incomingStateHash)
      .maybeSingle();

    if (attemptErr) {
      throw new InternalServerErrorException('Falha ao consultar tentativa OAuth Mercado Pago.');
    }
    if (!attempt) {
      throw new BadRequestException({
        message: 'Nenhuma autorização OAuth pendente encontrada para este state. Inicie uma nova conexão.',
        errorCategory: 'replay',
        errorCode: 'oauth_attempt_not_found',
        diagnosticId: null,
      });
    }

    if (String(attempt.actor_user_id) !== actorUserId) {
      throw new ForbiddenException({
        message: 'Esta tentativa OAuth foi iniciada por outro usuário.',
        errorCategory: 'identity',
        errorCode: 'oauth_actor_mismatch',
        diagnosticId: String(attempt.id),
      });
    }

    await this.assertUserCanManageStoreIntegrations(
      actorUserId,
      String(attempt.tenant_id),
      String(attempt.store_id),
      String(attempt.id),
    );

    return this.executeAttemptCompletion(attempt, input.code);
  }

  async completeMercadoPagoAuthorization(
    tenantId: string,
    storeId: string,
    input: CompleteMercadoPagoOAuthInput,
    actorUserId?: string,
  ) {
    const incomingStateHash = createHash('sha256').update(input.state, 'utf8').digest('hex');
    const { data: attempt, error: attemptErr } = await this.db
      .from('payment_oauth_attempts')
      .select('*')
      .eq('state_hash', incomingStateHash)
      .maybeSingle();

    if (attemptErr) {
      throw new InternalServerErrorException('Falha ao consultar tentativa OAuth Mercado Pago.');
    }
    if (!attempt) {
      throw new BadRequestException({
        message: 'Nenhuma autorização OAuth pendente para esta loja',
        errorCategory: 'replay',
        errorCode: 'oauth_attempt_not_found',
        diagnosticId: null,
      });
    }

    if (String(attempt.tenant_id) !== tenantId || String(attempt.store_id) !== storeId) {
      throw new ForbiddenException({
        message: 'Tentativa OAuth pertence a outra empresa ou loja.',
        errorCategory: 'identity',
        errorCode: 'oauth_scope_mismatch',
        diagnosticId: String(attempt.id),
      });
    }

    if (actorUserId && String(attempt.actor_user_id) !== actorUserId) {
      throw new ForbiddenException({
        message: 'Esta tentativa OAuth foi iniciada por outro usuário.',
        errorCategory: 'identity',
        errorCode: 'oauth_actor_mismatch',
        diagnosticId: String(attempt.id),
      });
    }

    return this.executeAttemptCompletion(attempt, input.code);
  }

  private async failOAuthAttempt(
    attempt: Record<string, any>,
    category: OAuthErrorCategory,
    code: string,
    rawMessage: string,
  ): Promise<{ diagnosticId: string; errorCategory: OAuthErrorCategory; errorCode: string; message: string }> {
    const diagnosticId = String(attempt.id);
    const sanitized = sanitizeOAuthErrorMessage(rawMessage);

    const { error: failErr } = await this.db.rpc('fail_mercado_pago_oauth_attempt', {
      p_attempt_id: diagnosticId,
      p_error_category: category,
      p_error_code: code,
      p_error_message: sanitized,
    });
    if (failErr) {
      this.logger.error(`Falha ao persistir diagnóstico da tentativa OAuth ${diagnosticId}: ${failErr.message}`);
      throw new InternalServerErrorException('Falha ao registrar diagnóstico OAuth.');
    }

    return { diagnosticId, errorCategory: category, errorCode: code, message: sanitized };
  }

  private async executeAttemptCompletion(
    attempt: Record<string, any>,
    code: string,
  ): Promise<{
    ok: true;
    idempotentReplay: boolean;
    diagnosticId: string;
    tenantId: string;
    storeId: string;
    providerCode: string;
    environment: 'sandbox' | 'production';
    authStatus: string;
    externalAccountId: string | null;
    tokenExpiresAt: string | null;
  }> {
    const diagnosticId = String(attempt.id);
    const tenantId = String(attempt.tenant_id);
    const storeId = String(attempt.store_id);
    const environment = attempt.environment as 'sandbox' | 'production';
    const mp = this.registry.getMercadoPagoProvider();

    if (attempt.status === 'succeeded') {
      return {
        ok: true,
        idempotentReplay: true,
        diagnosticId,
        tenantId,
        storeId,
        providerCode: mp.code,
        environment,
        authStatus: 'authorized',
        externalAccountId: attempt.external_account_id ? String(attempt.external_account_id) : null,
        tokenExpiresAt: null,
      };
    }

    if (attempt.status === 'failed') {
      throw new BadRequestException({
        message: String(attempt.error_message || 'A tentativa OAuth anterior falhou. Inicie uma nova conexão.'),
        errorCategory: attempt.error_category ?? 'token_exchange',
        errorCode: attempt.error_code ?? 'oauth_attempt_failed',
        diagnosticId,
        environment,
      });
    }

    if (attempt.status === 'superseded') {
      throw new BadRequestException({
        message: 'Esta tentativa OAuth foi substituída por uma autorização mais recente.',
        errorCategory: 'superseded',
        errorCode: attempt.error_code ?? 'oauth_attempt_superseded',
        diagnosticId,
        environment,
      });
    }

    if (attempt.status === 'expired') {
      throw new BadRequestException({
        message: 'Estado OAuth expirado. Inicie a autorização novamente.',
        errorCategory: 'expired',
        errorCode: 'oauth_state_expired',
        diagnosticId,
        environment,
      });
    }

    if (attempt.status === 'processing') {
      const consumedMs = attempt.consumed_at ? new Date(attempt.consumed_at).getTime() : 0;
      if (consumedMs > 0 && Date.now() - consumedMs > 5 * 60 * 1000) {
        const info = await this.failOAuthAttempt(
          attempt,
          'token_exchange',
          'oauth_attempt_abandoned',
          'Tentativa OAuth interrompida durante o processamento. Inicie uma nova conexão.',
        );
        throw new BadRequestException({ ...info, environment });
      }
      throw new ConflictException({
        message: 'Autorização OAuth já está em processamento. Aguarde ou recarregue em instantes.',
        errorCategory: 'replay',
        errorCode: 'oauth_attempt_processing',
        diagnosticId,
        environment,
      });
    }

    if (new Date(attempt.expires_at).getTime() < Date.now()) {
      const { error: expErr } = await this.db.rpc('expire_mercado_pago_oauth_attempt', {
        p_attempt_id: diagnosticId,
      });
      if (expErr) {
        throw new InternalServerErrorException('Falha ao registrar expiração OAuth.');
      }

      throw new BadRequestException({
        message: 'Estado OAuth expirado. Inicie a autorização novamente.',
        errorCategory: 'expired',
        errorCode: 'oauth_state_expired',
        diagnosticId,
        environment,
      });
    }

    const existingBeforeClaim = await this.findExactProviderAccount(tenantId, storeId, mp.code, environment);
    if (existingBeforeClaim && this.isEmergencyBlocked(existingBeforeClaim)) {
      const info = await this.failOAuthAttempt(
        attempt,
        'blocked',
        'emergency_blocked',
        'Conta bloqueada emergencialmente pela plataforma.',
      );
      throw new ForbiddenException(info);
    }

    const nowIso = new Date().toISOString();
    const { data: claimed, error: claimErr } = await this.db
      .from('payment_oauth_attempts')
      .update({
        status: 'processing',
        consumed_at: nowIso,
        updated_at: nowIso,
      })
      .eq('id', diagnosticId)
      .eq('status', 'pending')
      .select('*')
      .maybeSingle();

    if (claimErr) {
      throw new InternalServerErrorException('Falha ao validar consumo único de state OAuth');
    }

    if (!claimed) {
      const { data: current } = await this.db
        .from('payment_oauth_attempts')
        .select('*')
        .eq('id', diagnosticId)
        .maybeSingle();
      if (current && current.status !== 'pending') {
        return this.executeAttemptCompletion(current, code);
      }
      throw new ConflictException({
        message: 'Autorização OAuth já consumida ou invalidada.',
        errorCategory: 'replay',
        errorCode: 'oauth_state_already_consumed',
        diagnosticId,
        environment,
      });
    }

    let codeVerifier: string | undefined;
    try {
      codeVerifier = attempt.code_verifier_enc
        ? decryptPaymentSecret(attempt.code_verifier_enc, {
            tenantId,
            storeId,
            providerCode: mp.code,
            field: 'oauth_code_verifier_enc',
          })
        : undefined;
    } catch (err) {
      const info = await this.failOAuthAttempt(
        attempt,
        'pkce',
        'pkce_decrypt_failed',
        'Falha ao descriptografar verificador PKCE da tentativa OAuth.',
      );
      throw new InternalServerErrorException(info);
    }

    const tokenResult = await mp.exchangeAuthorizationCode({
      code,
      codeVerifier,
      environment,
    });
    if (!tokenResult.ok) {
      const category = classifyOAuthTokenError(tokenResult.error.code, tokenResult.error.message);
      const info = await this.failOAuthAttempt(
        attempt,
        category,
        tokenResult.error.code,
        tokenResult.error.message,
      );
      throw new BadRequestException(info);
    }

    const expectedLive = environment === 'production';
    if (tokenResult.value.liveMode !== expectedLive) {
      const msg =
        environment === 'sandbox'
          ? 'Ambiente OAuth não comprovado como sandbox (live_mode divergente).'
          : 'Ambiente OAuth não comprovado como produção (live_mode divergente).';
      const info = await this.failOAuthAttempt(attempt, 'environment', 'oauth_live_mode_mismatch', msg);
      throw new ForbiddenException(info);
    }

    if (
      !tokenResult.value.userId ||
      !(await mp.verifyAccountIdentity(tokenResult.value.accessToken, tokenResult.value.userId, environment))
    ) {
      const msg =
        environment === 'sandbox'
          ? 'Identidade da conta sandbox (/users/me) não comprovada como usuário de teste.'
          : 'Identidade da conta de produção (/users/me) não comprovada para o vendedor autorizado.';
      const info = await this.failOAuthAttempt(attempt, 'identity', 'oauth_identity_mismatch', msg);
      throw new ForbiddenException(info);
    }

    let encAccess: { ciphertext: string; keyId: string };
    let encRefresh: { ciphertext: string; keyId: string } | null;
    try {
      encAccess = encryptPaymentSecret(tokenResult.value.accessToken, {
        tenantId,
        storeId,
        providerCode: mp.code,
        field: 'oauth_access_token_enc',
      });
      encRefresh = tokenResult.value.refreshToken
        ? encryptPaymentSecret(tokenResult.value.refreshToken, {
            tenantId,
            storeId,
            providerCode: mp.code,
            field: 'oauth_refresh_token_enc',
          })
        : null;
    } catch {
      const info = await this.failOAuthAttempt(
        attempt,
        'persistence',
        'oauth_secret_encryption_failed',
        'Falha ao criptografar credenciais OAuth no servidor.',
      );
      throw new InternalServerErrorException(info);
    }

    const now = Date.now();
    const tokenExpiresAt = new Date(now + tokenResult.value.expiresInSeconds * 1000).toISOString();
    const refreshExpiresAt = tokenResult.value.refreshToken
      ? new Date(now + 180 * 24 * 60 * 60 * 1000).toISOString()
      : null;

    if (attempt.actor_user_id) {
      try {
        await this.assertUserCanManageStoreIntegrations(
          String(attempt.actor_user_id),
          tenantId,
          storeId,
          diagnosticId,
        );
      } catch (authErr) {
        const msg = authErr instanceof Error ? authErr.message : 'Autorização do usuário/loja revogada durante OAuth.';
        const info = await this.failOAuthAttempt(attempt, 'identity', 'oauth_authorization_revoked', msg);
        throw new ForbiddenException(info);
      }
    }

    const { data: rpcRes, error: rpcErr } = await this.db.rpc('complete_mercado_pago_oauth_attempt', {
      p_attempt_id: diagnosticId,
      p_external_account_id: tokenResult.value.userId,
      p_verified_live_mode: tokenResult.value.liveMode,
      p_external_public_key: tokenResult.value.publicKey,
      p_oauth_access_token_enc: encAccess.ciphertext,
      p_oauth_refresh_token_enc: encRefresh ? encRefresh.ciphertext : null,
      p_encryption_key_id: encAccess.keyId,
      p_token_expires_at: tokenExpiresAt,
      p_refresh_token_expires_at: refreshExpiresAt,
      p_oauth_scopes: tokenResult.value.scope,
    });

    if (rpcErr) {
      const info = await this.failOAuthAttempt(
        attempt,
        'persistence',
        'oauth_account_persist_failed',
        'Falha ao persistir credenciais OAuth: ' + rpcErr.message,
      );
      throw new InternalServerErrorException(info);
    }

    if (!rpcRes || rpcRes.ok !== true) {
      const reason = String(rpcRes?.reason ?? 'persistence');
      if (reason === 'superseded') {
        throw new BadRequestException({
          message: 'Tentativa OAuth substituída por uma autorização mais recente.',
          errorCategory: 'superseded',
          errorCode: 'oauth_attempt_superseded',
          diagnosticId,
          environment,
        });
      }
      if (reason === 'blocked') {
        throw new ForbiddenException({
          message: 'Conta bloqueada emergencialmente pela plataforma.',
          errorCategory: 'blocked',
          errorCode: 'emergency_blocked',
          diagnosticId,
          environment,
        });
      }
      if (reason === 'revoked') {
        throw new ForbiddenException({
          message: 'Conta desconectada/revogada durante o processamento OAuth.',
          errorCategory: 'revoked',
          errorCode: 'account_revoked_during_oauth',
          diagnosticId,
          environment,
        });
      }
      throw new InternalServerErrorException({
        message: 'Persistência OAuth não concluída.',
        errorCategory: 'persistence',
        errorCode: 'oauth_account_persist_incomplete',
        diagnosticId,
        environment,
      });
    }

    return {
      ok: true,
      idempotentReplay: false,
      diagnosticId,
      tenantId,
      storeId,
      providerCode: mp.code,
      environment,
      authStatus: 'authorized',
      externalAccountId: tokenResult.value.userId,
      tokenExpiresAt,
    };
  }

  async revokeProviderAccount(
    tenantId: string,
    storeId: string,
    providerCode: string = PREFERRED_PAYMENT_PROVIDER_CODE,
    environment: 'sandbox' | 'production' = 'production',
  ) {
    const account = await this.findExactProviderAccount(tenantId, storeId, providerCode, environment);
    if (!account) {
      throw new NotFoundException('Conta de provedor de pagamento não encontrada para esta loja');
    }

    const { error } = await this.db
      .from('payment_provider_accounts')
      .update({
        auth_status: 'revoked',
        refresh_state: 'reauthorization_required', refresh_lease_token: null, refresh_lease_until: null,
        oauth_access_token_enc: null,
        oauth_refresh_token_enc: null,
        oauth_state_hash: null,
        oauth_code_verifier_enc: null,
        oauth_state_expires_at: null,
        tenant_enabled: false,
        pix_enabled: false,
        split_enabled: false,
        revoked_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', account.id)
      .eq('tenant_id', tenantId);

    if (error) {
      throw new InternalServerErrorException('Falha ao revogar conta de pagamento: ' + error.message);
    }

    const nowIso = new Date().toISOString();
    await this.db
      .from('payment_oauth_attempts')
      .update({
        status: 'failed',
        code_verifier_enc: null,
        error_category: 'revoked',
        error_code: 'account_revoked',
        error_message: 'Conta desconectada/revogada pelo estabelecimento.',
        completed_at: nowIso,
        updated_at: nowIso,
      })
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('provider_code', providerCode)
      .eq('environment', environment)
      .eq('status', 'pending');

    return { ok: true, authStatus: 'revoked' };
  }

  async resolveEffectiveCommissionSnapshot(
    tenantId: string,
    atDate: string = new Date().toISOString(),
  ): Promise<AppliedCommissionSnapshot> {
    const { data: rules, error: rulesError } = await this.db
      .from('platform_commission_rules')
      .select(`
        id,
        rule_code,
        scope,
        plan_code,
        tenant_id,
        is_active,
        platform_commission_rule_versions (
          version,
          rule_type,
          fixed_cents,
          bps,
          currency,
          tiers,
          effective_from,
          effective_to
        )
      `)
      .eq('is_active', true);

    if (rulesError || !rules) throw new ServiceUnavailableException('Configuração de comissão indisponível');

    const mappedRules: CommissionRuleVersion[] = [];
    for (const row of rules || []) {
      if (row.scope === 'tenant' && row.tenant_id !== tenantId) continue;
      if (row.scope === 'plan') continue;
      const versions = Array.isArray(row.platform_commission_rule_versions)
        ? row.platform_commission_rule_versions
        : [];
      for (const v of versions) {
      if (!Number.isFinite(Date.parse(v.effective_from)) || !Number.isFinite(Date.parse(atDate))) throw new ServiceUnavailableException('Vigência de comissão inválida');
        if (Date.parse(v.effective_from) > Date.parse(atDate)
          || (v.effective_to && Date.parse(v.effective_to) <= Date.parse(atDate))) continue;
        if (!['fixed', 'percentage', 'hybrid', 'exempt'].includes(v.rule_type) || v.currency !== 'BRL'
          || !Number.isInteger(Number(v.version)) || Number(v.version) < 1
          || !Number.isInteger(Number(v.fixed_cents ?? 0)) || Number(v.fixed_cents ?? 0) < 0
          || ((v.rule_type === 'percentage' || v.rule_type === 'hybrid')
            && (!Number.isInteger(Number(v.bps)) || Number(v.bps) <= 0 || Number(v.bps) > 10000))) {
          throw new ServiceUnavailableException('Regra de comissão vigente não suportada');
        }
        const feeType =
          v.rule_type === 'percentage'
            ? 'percentage'
            : v.rule_type === 'hybrid'
              ? 'hybrid'
              : 'fixed';
        mappedRules.push({
          ruleId: row.rule_code,
          version: Number(v.version),
          scope: row.scope === 'tenant' ? 'tenant' : 'global',
          tenantId: row.scope === 'tenant' ? row.tenant_id : null,
          enabled: Boolean(row.is_active),
          feeType,
          feeCents: v.rule_type === 'exempt' || v.rule_type === 'percentage' ? 0 : Number(v.fixed_cents ?? 0),
          feeBps: v.rule_type === 'exempt' || v.rule_type === 'fixed' ? 0 : Number(v.bps ?? 0),
          currency: 'BRL',
          effectiveFrom: new Date(v.effective_from).toISOString(),
          reason: 'Regra de comissão configurada no banco',
          createdByPlatformUserId: 'system',
        });
      }
    }

    if (!mappedRules.length) throw new ServiceUnavailableException('Nenhuma regra de comissão vigente');
    const candidates = mappedRules;
    const resolved = resolveEffectiveCommissionRule({
      rules: candidates,
      tenantId,
      at: atDate,
    });

    return createChargeCommissionSnapshot({
      rule: resolved,
      tenantId,
      capturedAt: atDate,
    });
  }

  private async claimLeaseWithOrNull(
    table: 'payment_charges' | 'payment_provider_events' | 'payment_refund_operations',
    leaseCol: 'creation_lease_until' | 'lease_until',
    updateValues: Record<string, unknown>,
    baseFilter: (q: any) => any,
  ): Promise<{ id: string } | null> {
    const nowIso = new Date().toISOString();
    const first = await baseFilter(this.db.from(table).update(updateValues))
      .is(leaseCol, null)
      .select('id')
      .maybeSingle();
    if (first.error) {
      throw new ServiceUnavailableException('Falha ao adquirir lease de processamento');
    }
    if (first.data) {
      return first.data as { id: string };
    }

    const second = await baseFilter(this.db.from(table).update(updateValues))
      .lt(leaseCol, nowIso)
      .select('id')
      .maybeSingle();
    if (second.error) {
      throw new ServiceUnavailableException('Falha ao adquirir lease de processamento');
    }
    return (second.data as { id: string } | null) ?? null;
  }

  async createOnlinePixCharge(
    tenantId: string,
    storeId: string,
    input: CreateOnlinePixChargeInput,
  ) {
    const configuredEnv = resolveOnlinePixCheckoutEnvironment();
    if (!configuredEnv) {
      throw new ForbiddenException('Pagamento Pix online indisponível para esta loja e ambiente.');
    }
    if (input.environment && input.environment !== configuredEnv) {
      throw new ForbiddenException('Ambiente solicitado diverge do ambiente configurado para Pix online.');
    }
    const providerCode = PREFERRED_PAYMENT_PROVIDER_CODE;
    const [accountResult, storeSettings] = await Promise.all([
      activeOnlinePixAccountQuery(this.db, tenantId, storeId, configuredEnv, '*').maybeSingle(),
      this.db.from('store_order_settings').select('pix_enabled')
        .eq('tenant_id', tenantId).eq('store_id', storeId).maybeSingle(),
    ]);
    if (accountResult.error || storeSettings.error) {
      throw new ServiceUnavailableException('Não foi possível verificar a disponibilidade do Pix online.');
    }
    const account = accountResult.data;
    if (!account || storeSettings.data?.pix_enabled !== true) {
      throw new ForbiddenException('Pagamento Pix online está desativado para esta loja.');
    }
    const activation = this.extractActivation(account);
    const capabilities = this.extractCapabilities(account);

    const { strategy: splitStrategy, experimental: splitHomologation } = resolvePixHomologationSplit(
      activation, capabilities, process.env.MERCADO_PAGO_SPLIT_HOMOLOGATION_ENABLED,
    );
    if (splitStrategy === 'disabled') {
      throw new ForbiddenException('Estratégia de split/pagamento bloqueada para o provedor.');
    }

    const eligibility = evaluateCommissionEligibility({
      method: 'pix',
      collection: 'gateway',
      origin: 'storefront',
      activation,
      strategy: splitStrategy,
    });
    if (activation.splitEnabled && !eligibility.eligible) {
      throw new ForbiddenException(
        `Comissão/split bloqueado: ${eligibility.reason || 'capacidade não verificada'}`,
      );
    }

    const { data: order, error: orderErr } = await this.db
      .from('orders')
      .select('id, order_number, commercial_version, total_cents, payment_method, payment_status, operational_status, source, external_provider, order_items(id, product_id, product_name, quantity, unit_price_cents, extras_cents)')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', input.orderId)
      .single();

    if (orderErr || !order) {
      throw new NotFoundException('Pedido não encontrado nesta loja');
    }

    if (order.external_provider || order.source === '99food' || order.source === 'ifood') {
      throw new BadRequestException('Pagamentos de pedidos de marketplace são tratados no canal de origem.');
    }
    if (order.payment_method !== 'pix') {
      throw new BadRequestException('Pedido não utiliza forma de pagamento Pix');
    }
    if (order.operational_status === 'canceled' || order.payment_status === 'canceled') {
      throw new ConflictException('Pedido cancelado não pode gerar cobrança Pix');
    }
    if (order.payment_status === 'paid' || order.payment_status === 'refunded') {
      throw new ConflictException('Pedido já possui pagamento finalizado');
    }

    const parsedEmail = pixPayerEmailSchema.safeParse(input.payerEmail);
    const payerEmail = parsedEmail.success ? parsedEmail.data : null;
    const invalidEmailMessage = 'Informe um e-mail válido do pagador para gerar o Pix.';
    const deviceSessionId = normalizeMercadoPagoDeviceSessionId(input.deviceSessionId);
    let { data: payrec, error: paymentRecordError } = await this.db
      .from('payment_records')
      .select('id, amount_cents, status, method')
      .eq('tenant_id', tenantId)
      .eq('order_id', order.id)
      .maybeSingle();

    if (paymentRecordError) {
      throw new ServiceUnavailableException('Não foi possível consultar o registro de pagamento.');
    }
    if (!payrec) {
      if (!payerEmail) throw new BadRequestException(invalidEmailMessage);
      const { data: createdPayrec, error: createPayrecErr } = await this.db
        .from('payment_records')
        .insert({
          tenant_id: tenantId,
          order_id: order.id,
          method: 'pix',
          status: 'pending',
          amount_cents: Number(order.total_cents),
        })
        .select('id, amount_cents, status, method')
        .single();
      if (createPayrecErr || !createdPayrec) {
        throw new NotFoundException('Registro de pagamento do pedido não encontrado');
      }
      payrec = createdPayrec;
    }

    const idempotencyKey =
      input.idempotencyKey?.trim() || `pix:${tenantId}:${order.id}:${payrec.id}`;

    // Preserve the historical namespace: it must never be supplied by a client.
    if (idempotencyKey.startsWith('split-pilot:')) throw new ForbiddenException('Chave de homologação reservada.');

    // Replay idempotente se a chave já existe
    const { data: existingCharge, error: chargeLookupError } = await this.db
      .from('payment_charges')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('provider_code', providerCode)
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();

    if (chargeLookupError) {
      throw new ServiceUnavailableException('Não foi possível consultar a tentativa de cobrança Pix.');
    }
    if (existingCharge) {
      if (existingCharge.order_id !== order.id) throw new ConflictException('Chave vinculada a outro pedido');
      if (isRejectedPixCharge(existingCharge)) throw new ConflictException('Cobrança recusada pelo provedor');
      if (!['created', 'unknown'].includes(existingCharge.status)) return existingCharge;
      if (existingCharge.provider_account_id !== account.id
        || existingCharge.receiving_account_id !== account.external_account_id) {
        throw new ConflictException('A cobrança em processamento está vinculada à conta original do provedor.');
      }
    } else if (!payerEmail) {
      throw new BadRequestException(invalidEmailMessage);
    }

    if (existingCharge && Number(existingCharge.gross_cents) !== Number(order.total_cents)) {
      throw new ConflictException('O valor do pedido foi alterado. Gere uma nova cobrança Pix.');
    }
    if (!existingCharge && Number(payrec.amount_cents) !== Number(order.total_cents)) {
      throw new ConflictException('O valor do pedido mudou durante a geração do Pix. Atualize e tente novamente.');
    }
    const grossCents = Number(existingCharge?.gross_cents ?? order.total_cents);
    const fullSnapshot = existingCharge?.commission_snapshot ?? await this.resolveEffectiveCommissionSnapshot(tenantId);

    const splitBreakdown = computePixSplit({
      grossCents,
      gatewayFeeCents: 0,
      eligible: eligibility.eligible,
      tenantId,
      commissionSnapshot: fullSnapshot,
    });

    const dbSplitStrategy = existingCharge?.split_strategy
      ?? (splitStrategy === 'pix_no_commission' ? 'none' : splitStrategy);
    if (dbSplitStrategy === 'native_split' && splitStrategy !== 'native_split') {
      throw new ForbiddenException('Split da cobrança original não está disponível.');
    }

    const { data: insertedCharge, error: insertErr } = existingCharge ? { data: existingCharge, error: null } : await this.db
      .from('payment_charges')
      .insert({
        tenant_id: tenantId,
        store_id: storeId,
        order_id: order.id,
        payment_record_id: payrec.id,
        provider_account_id: account.id,
        provider_code: providerCode,
        idempotency_key: idempotencyKey,
        gross_cents: grossCents,
        currency: 'BRL',
        status: 'created',
        split_strategy: dbSplitStrategy,
        commission_cents: splitBreakdown.platformCommissionCents,
        merchant_net_cents: splitBreakdown.restaurantNetCents,
        commission_snapshot: fullSnapshot,
        receiving_account_id: account.external_account_id,
        provider_request: {
          ...(order.commercial_version != null ? { expectedOrderVersion: Number(order.commercial_version) } : {}),
          payerEmail,
          ...(splitHomologation && dbSplitStrategy === 'native_split' ? { splitHomologation: true } : {}),
          ...(deviceSessionId ? { deviceSessionId } : {}),
          description: input.description || `Pedido #${order.order_number}`,
          expiresAt: mercadoPagoPixExpiresAt(input.expiresInSeconds),
          idempotencyKey: randomUUID(),
          // Reenvios usam os mesmos itens e preços associados à chave do provedor.
          orderItems: (order.order_items ?? []).map((item) => ({
            id: item.product_id ?? item.id,
            title: item.product_name,
            quantity: item.quantity,
            unitPriceCents: item.unit_price_cents + item.extras_cents,
          })),
        },
      })
      .select('*')
      .single();

    if (insertErr || !insertedCharge) {
      throw new ConflictException(
        'Não foi possível iniciar cobrança Pix para este pedido: ' + (insertErr?.message || ''),
      );
    }
    const creationLease = randomBytes(24).toString('hex');
    const creationClaim = await this.claimLeaseWithOrNull(
      'payment_charges',
      'creation_lease_until',
      { status: 'unknown', creation_lease: creationLease, creation_lease_until: new Date(Date.now() + 120000).toISOString() },
      (q) => q.eq('id', insertedCharge.id).in('status', ['created', 'unknown']),
    );
    if (!creationClaim) throw new ServiceUnavailableException('Cobrança em processamento');

    const sellerToken = await this.getValidAccessToken(account);
    const mp = this.registry.getMercadoPagoProvider();
    await this.assertSandboxIdentity(account, sellerToken);
    const needsNativeSplit = insertedCharge.split_strategy === 'native_split' && Number(insertedCharge.commission_cents) > 0;
    const currentAccount = await activeOnlinePixAccountQuery(this.db, tenantId, storeId, configuredEnv, needsNativeSplit ? '*' : 'id')
      .eq('id', account.id)
      .eq('external_account_id', account.external_account_id)
      .maybeSingle();
    if (currentAccount.error) {
      throw new ServiceUnavailableException('Não foi possível revalidar a disponibilidade do Pix online.');
    }
    if (!currentAccount.data || resolveOnlinePixCheckoutEnvironment() !== configuredEnv) {
      throw new ForbiddenException('Pagamento Pix online foi desativado antes do envio da cobrança.');
    }
    // Revalidate native split before the external write; never silently omit a stored fee.
    const currentCapabilities = needsNativeSplit ? this.extractCapabilities(currentAccount.data) : capabilities;
    const currentSplit = needsNativeSplit ? resolvePixHomologationSplit(
      this.extractActivation(currentAccount.data), currentCapabilities, process.env.MERCADO_PAGO_SPLIT_HOMOLOGATION_ENABLED,
    ) : null;
    if (needsNativeSplit && currentSplit?.strategy !== 'native_split') {
      throw new ForbiddenException('Split da cobrança original não está disponível.');
    }
    const providerResult = await mp.createPixChargeDetailed(
      {
        providerCode,
        tenantId,
        storeId,
        orderId: order.id,
        paymentRecordId: payrec.id,
        amountCents: grossCents,
        expiresInSeconds: input.expiresInSeconds ?? 1800,
        idempotencyKey: insertedCharge.provider_request.idempotencyKey ?? idempotencyKey,
        description: insertedCharge.provider_request.description,
        commissionSnapshot: fullSnapshot,
        ...(insertedCharge.split_strategy === 'native_split' && insertedCharge.commission_cents > 0
          ? { nativeSplit: { platformCommissionCents: Number(insertedCharge.commission_cents) } }
          : {}),
      },
      {
        sellerAccessToken: sellerToken,
        nativeSplitVerified: currentCapabilities.nativeSplit === 'verified',
        splitHomologationAuthorized: currentSplit?.experimental === true,
        payerEmail: insertedCharge.provider_request.payerEmail,
        deviceSessionId: insertedCharge.provider_request.deviceSessionId,
        expiresAt: insertedCharge.provider_request.expiresAt,
        orderItems: insertedCharge.provider_request.orderItems,
      },
    );

    if (!providerResult.ok) {
      const { code, httpStatus, causeCodes = [], retryable } = providerResult.error;
      const canRetry = retryable || httpStatus === 408 || httpStatus === 409;
      const reason = [code, ...(httpStatus ? [httpStatus] : []), ...causeCodes].join(':');
      const { data: failedCharge, error: failureError } = await this.db.rpc('finish_online_pix_creation', {
        p_charge_id: insertedCharge.id, p_tenant_id: tenantId, p_token: creationLease,
        p_status: canRetry ? 'unknown' : 'failed', p_payload: { reason },
      });
      if (failureError || !failedCharge) throw new ServiceUnavailableException('Falha de criação não persistida ou tentativa obsoleta');

      if (canRetry) {
        throw new ServiceUnavailableException('Não foi possível concluir a geração do Pix. Tente novamente neste pedido.');
      }
      throw new BadRequestException(PIX_REJECTION_MESSAGE);
    }

    if (!this.isExpectedLiveMode(account, providerResult.value.liveMode)
      || providerResult.value.receivingAccountId !== account.external_account_id
      || providerResult.value.currency !== 'BRL' || providerResult.value.paymentMethod !== 'pix'
      || providerResult.value.externalReference !== order.id || providerResult.value.charge.amountCents !== grossCents) {
      throw new ServiceUnavailableException('Resposta de cobrança incompatível; tentativa permanece desconhecida');
    }
    const rawStatus = providerResult.value.rawStatus.toLowerCase();
    const rejected = rawStatus === 'rejected';
    // Bind the provider ID and any early webhook under the creation lease.
    const { data: updatedCharge, error: updErr } = await this.db.rpc('finish_online_pix_creation', {
      p_charge_id: insertedCharge.id, p_tenant_id: tenantId, p_token: creationLease, p_status: 'pending',
      p_payload: {
        providerChargeId: providerResult.value.charge.providerChargeId,
        qrCode: rejected ? null : providerResult.value.charge.qrCodePayload,
        qrCodeBase64: rejected ? null : providerResult.value.qrCodeBase64,
        ticketUrl: rejected ? null : providerResult.value.ticketUrl,
        expiresAt: providerResult.value.charge.expiresAt,
        rawStatus,
      },
    });

    if (updErr || !updatedCharge) {
      throw new InternalServerErrorException('Falha ao atualizar cobrança Pix.');
    }
    if (rejected) {
      await this.recordPixProviderRejection(updatedCharge, providerResult.value.rawStatusDetail);
      throw new BadRequestException(PIX_REJECTION_MESSAGE);
    }

    if (rawStatus === 'approved') {
      const confirmedAt = new Date().toISOString();
      const { error: confirmErr } = await this.db.rpc('confirm_online_pix_charge_with_outbox', {
        p_tenant_id: tenantId,
        p_store_id: storeId,
        p_charge_id: insertedCharge.id,
        p_provider_charge_id: providerResult.value.charge.providerChargeId,
        p_paid_cents: grossCents,
        p_provider_status_detail: providerResult.value.rawStatusDetail,
        p_confirmed_at: confirmedAt,
        p_allow_late_confirmation: false,
      });
      if (confirmErr) {
        throw new ServiceUnavailableException('Falha ao confirmar cobrança já aprovada: ' + confirmErr.message);
      }
      if (this.financeBridge) {
        await this.financeBridge.processPendingSyncTasks(tenantId, storeId, insertedCharge.id);
      }
    }

    return updatedCharge;
  }

  private async recordPixProviderRejection(
    charge: { id: string; tenant_id: string; store_id: string; provider_charge_id: string },
    statusDetail: string | null,
  ): Promise<void> {
    const { error } = await this.db.from('payment_charges')
      .update({
        status: 'failed',
        last_provider_status: 'rejected',
        last_provider_status_detail: statusDetail,
        qr_code: null,
        qr_code_base64: null,
        ticket_url: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', charge.id)
      .eq('tenant_id', charge.tenant_id)
      .eq('store_id', charge.store_id)
      .eq('provider_code', 'mercado_pago')
      .eq('provider_charge_id', charge.provider_charge_id)
      .in('status', ['pending', 'failed', 'expired']);

    if (error) {
      throw new ServiceUnavailableException('Não foi possível registrar a recusa da cobrança Pix.');
    }
  }

  async ingestMercadoPagoWebhook(input: MercadoPagoWebhookInput) {
    const mp = this.registry.getMercadoPagoProvider();

    if (!mp.verifyWebhookSignature(input)) {
      throw new UnauthorizedException('Assinatura x-signature do webhook Mercado Pago inválida');
    }

    const parsedResult = mp.parseWebhook(input);
    if (!parsedResult.ok) {
      throw new BadRequestException(parsedResult.error.message);
    }

    let rawJson: Record<string, any> = {};
    try {
      rawJson = input.rawBody ? JSON.parse(input.rawBody) : {};
    } catch {
      rawJson = {};
    }

    if (!isMercadoPagoPaymentNotification(rawJson, input.query)) {
      return { ok: true, status: 'ignored', reason: 'unsupported_notification_topic' };
    }

    const contentHash = createHash('sha256').update(input.rawBody || '').digest('hex');
    const providerChargeId = mp.extractWebhookDataId(input);
    const firstEvent = parsedResult.value[0];
    const providerEventId =
      firstEvent?.providerEventId ||
      String(rawJson.id || '').trim() ||
      input.headers['x-request-id'] ||
      contentHash;

    const eventTypeMap: Record<string, string> = {
      paid: 'charge.confirmed',
      canceled: 'charge.canceled',
      expired: 'charge.expired',
      refunded: 'charge.refunded',
    };
    const dbEventType = firstEvent ? (eventTypeMap[firstEvent.type] || 'unknown') : 'unknown';

    // The RPC records immutable evidence and serializes a divergent payload
    // with any worker that could otherwise finish the canonical event.
    const { data: observed, error: observationError } = await this.db.rpc('record_online_pix_event_observation', {
      p_provider_code: mp.code, p_provider_event_id: providerEventId, p_content_hash: contentHash,
      p_provider_charge_id: providerChargeId, p_event_type: dbEventType,
      p_signature_evidence: { xRequestId: input.headers['x-request-id'] ?? null, hasXSignature: Boolean(input.headers['x-signature']) },
      p_raw_payload: rawJson,
    });
    if (observationError || !observed?.eventId) {
      throw new InternalServerErrorException('Falha ao registrar evidência imutável de webhook');
    }
    if (observed.conflict) return { ok: true, status: 'conflicting_duplicate', quarantined: true, providerEventId };
    if (!observed.new && ['processed', 'ignored_duplicate'].includes(observed.status)) {
      return { ok: true, status: 'ignored_duplicate', providerEventId };
    }

    // Identity is resolved by a fenced DB operation.  Tenant/order values in a
    // webhook payload never participate in the lookup.
    const { data: identity, error: identityError } = providerChargeId
      ? await this.db.rpc('resolve_online_pix_event_identity', { p_event_id: observed.eventId, p_provider_charge_id: providerChargeId })
      : { data: null, error: null };
    if (identityError) throw new ServiceUnavailableException('Falha ao resolver identidade de webhook');
    const { data: charge, error: chargeLookupError } = identity?.resolved && !identity.blocked
      ? await this.db.from('payment_charges').select('*').eq('id', identity.chargeId).eq('tenant_id', identity.tenantId).eq('store_id', identity.storeId).single()
      : { data: null, error: null };
    if (chargeLookupError) throw new ServiceUnavailableException('Consulta de cobrança temporariamente indisponível');
    const eventRow = { id: observed.eventId };

    if (!charge || !providerChargeId) {
      return {
        ok: true,
        status: identity?.blocked ? 'conflicting_duplicate' : 'quarantined',
        reason: identity?.blocked ? 'conflicting_payload_same_event_id' : 'unknown_provider_charge_id',
        eventId: eventRow.id,
      };
    }

    const leaseToken = randomBytes(24).toString('hex');
    const leased = await this.claimLeaseWithOrNull(
      'payment_provider_events',
      'lease_until',
      {
        processing_status: 'processing',
        lease_token: leaseToken,
        lease_until: new Date(Date.now() + 120000).toISOString(),
      },
      (q) => q.eq('id', eventRow.id).in('processing_status', ['received', 'failed', 'processing']),
    );
    if (!leased) throw new ServiceUnavailableException('Evento aguardando processamento recuperável');

    // 3. Consulta direta no provedor (source of truth) usando conta do tenant
    const { data: account, error: accountLookupError } = await this.db
      .from('payment_provider_accounts')
      .select('*')
      .eq('id', charge.provider_account_id)
      .eq('tenant_id', charge.tenant_id)
      .single();
    if (accountLookupError) throw new ServiceUnavailableException('Consulta de conta temporariamente indisponível');

    if (!account) {
      await this.quarantineEvent(eventRow.id, leaseToken, 'provider_account_not_found');
      return { ok: true, status: 'quarantined', reason: 'provider_account_not_found' };
    }
    if (!this.isExpectedLiveMode(account, account.verified_live_mode)) {
      await this.quarantineEvent(eventRow.id, leaseToken, 'unverified_provider_environment');
      return { ok: true, status: 'quarantined' };
    }

    const sellerToken = await this.getValidAccessToken(account);
    await this.assertSandboxIdentity(account, sellerToken);
    const lookup = await mp.getPixChargeDetailed(providerChargeId, {
      sellerAccessToken: sellerToken,
    });

    if (!lookup.ok) {
      const { error: failUpdErr } = await this.db.rpc('apply_online_pix_event', {
        p_event_id: eventRow.id, p_token: leaseToken, p_action: 'failed', p_payload: { reason: lookup.error.code },
      });
      if (failUpdErr) {
        throw new InternalServerErrorException('Falha ao persistir erro de consulta no webhook');
      }
      if (lookup.error.retryable) {
        throw new ServiceUnavailableException(
          `Consulta autoritativa ao provedor indisponível (${lookup.error.code})`,
        );
      }
      return { ok: false, status: 'failed', reason: lookup.error.code };
    }

    // 4. Validação estrita de valor e integridade
    if (lookup.value.charge.amountCents !== Number(charge.gross_cents)
      || lookup.value.charge.providerChargeId !== providerChargeId
      || lookup.value.currency !== 'BRL' || lookup.value.paymentMethod !== 'pix'
      || lookup.value.externalReference !== charge.order_id
      || !account.external_account_id
      || lookup.value.receivingAccountId !== account.external_account_id
      || lookup.value.receivingAccountId !== charge.receiving_account_id
      || !this.isExpectedLiveMode(account, lookup.value.liveMode)) {
      await this.quarantineEvent(eventRow.id, leaseToken, 'amount_mismatch');
      return { ok: true, status: 'quarantined', reason: 'amount_mismatch' };
    }

    const rawStatus = lookup.value.rawStatus.toLowerCase();
    if (rawStatus === 'rejected') {
      await this.recordPixProviderRejection(charge, lookup.value.rawStatusDetail);
    }

    const { error: finishError } = await this.db.rpc('apply_online_pix_event_with_outbox', {
      p_event_id: eventRow.id, p_token: leaseToken, p_action: 'processed',
      p_payload: { status: rawStatus, amountCents: lookup.value.charge.amountCents, refunds: lookup.value.refunds },
    });
    if (finishError) throw new ServiceUnavailableException('Conclusão financeira não persistida ou tentativa obsoleta');

    if (this.financeBridge) {
      if (rawStatus === 'approved') {
        await this.financeBridge.onPixChargeConfirmed({
          tenantId: charge.tenant_id,
          storeId: charge.store_id,
          chargeId: charge.id,
          orderId: charge.order_id,
          grossCents: Number(charge.gross_cents),
          commissionCents: Number(charge.commission_cents ?? 0),
          providerCode: charge.provider_code,
          confirmedAt: new Date().toISOString(),
        });
      }
      for (const ref of lookup.value.refunds) {
        if (ref.status.toLowerCase() === 'approved' && ref.amountCents > 0) {
          await this.financeBridge.onPixChargeRefunded({
            tenantId: charge.tenant_id,
            storeId: charge.store_id,
            chargeId: charge.id,
            providerRefundId: ref.id,
            refundDeltaCents: ref.amountCents,
            refundedAt: new Date().toISOString(),
            providerCode: charge.provider_code,
          });
        }
      }
    }

    return {
      ok: true,
      status: 'processed',
      chargeId: charge.id,
      providerStatus: rawStatus,
    };
  }

  /** Finite, scheduler-safe reconciliation pass.  It opens no HTTP listener. */
  async runMercadoPagoWebhookRecovery(limit = 25): Promise<{ claimed: number; processed: number; failed: number; quarantined: number }> {
    const safeLimit = Math.min(Math.max(Math.trunc(limit) || 25, 1), 100);
    const { data: claims, error } = await this.db.rpc('claim_online_pix_event_recovery', {
      p_provider_code: 'mercado_pago', p_limit: safeLimit,
    });
    if (error) throw new ServiceUnavailableException('Claim durável de webhooks indisponível');
    const results = { claimed: Array.isArray(claims) ? claims.length : 0, processed: 0, failed: 0, quarantined: 0 };
    for (const claim of Array.isArray(claims) ? claims : []) {
      try {
        await pixRecoveryTestBarrier('after-claim');
        const { data: charge, error: chargeError } = await this.db.from('payment_charges').select('*')
          .eq('id', claim.chargeId).eq('tenant_id', claim.tenantId).eq('store_id', claim.storeId).single();
        if (chargeError || !charge || charge.provider_code !== 'mercado_pago' || charge.provider_charge_id !== claim.providerChargeId) {
          await this.quarantineEvent(claim.eventId, claim.leaseToken, 'recovery_charge_identity_mismatch'); results.quarantined++; continue;
        }
        const { data: account, error: accountError } = await this.db.from('payment_provider_accounts').select('*')
          .eq('id', charge.provider_account_id).eq('tenant_id', charge.tenant_id).eq('store_id', charge.store_id).single();
        if (accountError || !account || !this.isExpectedLiveMode(account, account.verified_live_mode)) {
          await this.quarantineEvent(claim.eventId, claim.leaseToken, 'recovery_provider_account_invalid'); results.quarantined++; continue;
        }
        const mp = this.registry.getMercadoPagoProvider();
        const token = await this.getValidAccessToken(account);
        await this.assertSandboxIdentity(account, token);
        await pixRecoveryTestBarrier('before-lookup');
        const lookup = await mp.getPixChargeDetailed(claim.providerChargeId, { sellerAccessToken: token });
        if (!lookup.ok) {
          await this.db.rpc('apply_online_pix_event', { p_event_id: claim.eventId, p_token: claim.leaseToken, p_action: lookup.error.retryable ? 'failed' : 'quarantined', p_payload: { reason: lookup.error.code } });
          if (lookup.error.retryable) results.failed++; else results.quarantined++;
          continue;
        }
        if (lookup.value.charge.amountCents !== Number(charge.gross_cents) || lookup.value.charge.providerChargeId !== claim.providerChargeId
          || lookup.value.currency !== 'BRL' || lookup.value.paymentMethod !== 'pix' || lookup.value.externalReference !== charge.order_id
          || lookup.value.receivingAccountId !== account.external_account_id || lookup.value.receivingAccountId !== charge.receiving_account_id || !this.isExpectedLiveMode(account, lookup.value.liveMode)) {
          await this.quarantineEvent(claim.eventId, claim.leaseToken, 'recovery_authoritative_identity_mismatch'); results.quarantined++; continue;
        }
        await pixRecoveryTestBarrier('before-financial-rpc');
        const recStatus = lookup.value.rawStatus.toLowerCase();
        if (recStatus === 'rejected') {
          await this.recordPixProviderRejection(charge, lookup.value.rawStatusDetail);
        }
        const { error: finishError } = await this.db.rpc('apply_online_pix_event_with_outbox', { p_event_id: claim.eventId, p_token: claim.leaseToken, p_action: 'processed',
          p_payload: { status: recStatus, amountCents: lookup.value.charge.amountCents, refunds: lookup.value.refunds } });
        if (finishError) throw new Error('recovery_financial_persist_failed');
        if (this.financeBridge) {
          if (recStatus === 'approved') {
            await this.financeBridge.onPixChargeConfirmed({
              tenantId: charge.tenant_id,
              storeId: charge.store_id,
              chargeId: charge.id,
              orderId: charge.order_id,
              grossCents: Number(charge.gross_cents),
              commissionCents: Number(charge.commission_cents ?? 0),
              providerCode: charge.provider_code,
              confirmedAt: new Date().toISOString(),
            });
          }
          for (const ref of lookup.value.refunds) {
            if (ref.status.toLowerCase() === 'approved' && ref.amountCents > 0) {
              await this.financeBridge.onPixChargeRefunded({
                tenantId: charge.tenant_id,
                storeId: charge.store_id,
                chargeId: charge.id,
                providerRefundId: ref.id,
                refundDeltaCents: ref.amountCents,
                refundedAt: new Date().toISOString(),
                providerCode: charge.provider_code,
              });
            }
          }
        }
        await pixRecoveryTestBarrier('after-financial-rpc');
        results.processed++;
      } catch (cause) {
        try { await this.db.rpc('apply_online_pix_event', { p_event_id: claim.eventId, p_token: claim.leaseToken, p_action: 'failed', p_payload: { reason: cause instanceof Error ? cause.message : 'recovery_error' } }); } catch { /* stale workers are fenced by the database */ }
        results.failed++;
      }
    }
    return results;
  }

  async refundOnlinePixCharge(
    tenantId: string,
    storeId: string,
    chargeId: string,
    actorId: string,
    input: RefundOnlinePixChargeInput,
  ) {
    const { data: charge, error: chargeErr } = await this.db
      .from('payment_charges')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', chargeId)
      .single();

    if (chargeErr || !charge) {
      throw new NotFoundException('Cobrança Pix online não encontrada');
    }

    // Vínculo imutável: usa sempre o provedor gravado na criação da cobrança
    const originalProviderCode = resolveChargeProviderCode(
      { providerCode: charge.provider_code },
      PREFERRED_PAYMENT_PROVIDER_CODE,
    );

    if (!charge.provider_charge_id) {
      throw new ConflictException('Cobrança ainda não possui identificador no provedor');
    }

    if (isRejectedPixCharge(charge)) {
      throw new ConflictException('Uma cobrança Pix recusada não pode ser estornada.');
    }

    // Provider operation amount is a delta; the financial RPC accepts a cumulative total.
    let refundCents = input.amountCents ?? Number(charge.gross_cents) - Number(charge.refunded_cents);
    const idempotencyKey =
      input.idempotencyKey?.trim() || `refund:${charge.id}:default`;
    const { data: priorRefund, error: priorRefundError } = await this.db.from('payment_refund_operations')
      .select('*').eq('tenant_id', tenantId).eq('charge_id', charge.id).eq('idempotency_key', idempotencyKey).maybeSingle();
    if (priorRefundError) throw new ServiceUnavailableException('Consulta de estorno indisponível');
    if (priorRefund && input.amountCents === undefined) refundCents = Number(priorRefund.amount_cents);
    if (priorRefund && priorRefund.amount_cents !== refundCents) throw new ConflictException('Chave de estorno reutilizada com outro valor');
    if (priorRefund?.status === 'confirmed') return { ok: true, idempotentReplay: true, providerRefundId: priorRefund.provider_refund_id };
    if (!['confirmed', 'partially_refunded'].includes(charge.status)) {
      throw new ConflictException('Somente cobranças Pix confirmadas podem ser estornadas.');
    }
    if (!Number.isInteger(refundCents) || refundCents <= 0
      || (!priorRefund && refundCents + Number(charge.refunded_cents) > Number(charge.gross_cents))) {
      throw new ConflictException('Valor de estorno inválido');
    }
    const mp = this.registry.getMercadoPagoProvider();
    if (originalProviderCode !== mp.code) {
      throw new BadRequestException(`Provedor ${originalProviderCode} não suportado para estorno neste runtime`);
    }
    const { data: account } = await this.db
      .from('payment_provider_accounts')
      .select('*')
      .eq('id', charge.provider_account_id)
      .eq('tenant_id', tenantId)
      .single();
    if (!account || account.provider_code !== originalProviderCode
      || (account.store_id !== null && account.store_id !== storeId)
      || !charge.receiving_account_id || charge.receiving_account_id !== account.external_account_id) {
      throw new ConflictException('A conta recebedora original da cobrança não está disponível para estorno.');
    }
    if (this.isEmergencyBlocked(account)) {
      throw new ForbiddenException('Conta bloqueada emergencialmente pela plataforma.');
    }
    if (!this.isExpectedLiveMode(account, account.verified_live_mode)) throw new ForbiddenException('Ambiente do provedor não verificado');

    const operationResult = priorRefund ? { data: priorRefund, error: null } : await this.db
      .from('payment_refund_operations').insert({ tenant_id: tenantId, charge_id: charge.id,
        idempotency_key: idempotencyKey, amount_cents: refundCents }).select('*').single();
    if (operationResult.error || !operationResult.data) throw new ConflictException('Existe estorno pendente de reconciliação');
    const refundToken = randomBytes(24).toString('hex');
    const refundClaim = await this.claimLeaseWithOrNull(
      'payment_refund_operations',
      'lease_until',
      { lease_token: refundToken, lease_until: new Date(Date.now() + 120000).toISOString() },
      (q) => q.eq('id', operationResult.data.id).eq('tenant_id', tenantId).in('status', ['pending', 'unknown']),
    );
    if (!refundClaim) throw new ServiceUnavailableException('Estorno em processamento');

    const sellerToken = await this.getValidAccessToken(account);
    await this.assertSandboxIdentity(account, sellerToken);

    const refundRes = await mp.refundPixCharge(
      {
        providerChargeId: charge.provider_charge_id,
        amountCents: refundCents,
        idempotencyKey,
        reason: input.reason,
      },
      { sellerAccessToken: sellerToken },
    );

    if (!refundRes.ok) {
      const { data: failed, error: failureError } = await this.db.rpc('fail_online_pix_refund', {
        p_operation_id: operationResult.data.id, p_tenant_id: tenantId, p_token: refundToken,
        p_status: refundRes.error.retryable ? 'unknown' : 'failed',
      });
      if (failureError || !failed) throw new ServiceUnavailableException('Falha de estorno não persistida ou tentativa obsoleta');
      throw new ServiceUnavailableException(refundRes.error.message);
    }

    const { data: rpcData, error: rpcErr } = await this.db.rpc('complete_online_pix_refund_with_outbox', {
      p_operation_id: operationResult.data.id,
      p_tenant_id: tenantId,
      p_provider_refund_id: refundRes.value.providerRefundId,
      p_amount_cents: refundRes.value.amountCents,
      p_token: refundToken,
    });

    if (rpcErr) {
      throw new ConflictException('Falha ao registrar estorno local: ' + rpcErr.message);
    }

    if (this.financeBridge) {
      await this.financeBridge.onPixChargeRefunded({
        tenantId,
        storeId,
        chargeId: charge.id,
        providerRefundId: refundRes.value.providerRefundId,
        refundDeltaCents: refundRes.value.amountCents,
        refundedAt: new Date().toISOString(),
        providerCode: originalProviderCode,
      });
    }

    return rpcData;
  }

  private async quarantineEvent(eventId: string, token: string, reason: string) {
    const { error } = await this.db.rpc('apply_online_pix_event', {
      p_event_id: eventId, p_token: token, p_action: 'quarantined', p_payload: { reason },
    });
    if (error) throw new ServiceUnavailableException('Quarentena não persistida');
  }

  async getValidAccessToken(account: Record<string, any>): Promise<string> {
    if (account.refresh_state === 'reauthorization_required') throw new UnauthorizedException('Nova autorização OAuth necessária');
    if (!account.oauth_access_token_enc) {
      throw new UnauthorizedException('Token OAuth ausente na conta de pagamento');
    }

    const contextBase = {
      tenantId: account.tenant_id,
      storeId: account.store_id,
      providerCode: account.provider_code,
    };

    const accessToken = decryptPaymentSecret(account.oauth_access_token_enc, {
      ...contextBase,
      field: 'oauth_access_token_enc',
    });

    const expiresAtMs = account.token_expires_at
      ? new Date(account.token_expires_at).getTime()
      : null;
    if (!expiresAtMs || !Number.isFinite(expiresAtMs)
      || (expiresAtMs <= Date.now() && !account.oauth_refresh_token_enc)) {
      throw new UnauthorizedException('Credencial expirada ou sem validade comprovada');
    }

    // Renova proativamente se expirar em menos de 5 minutos (single-flight + concorrência otimista)
    if (expiresAtMs && expiresAtMs - Date.now() < 5 * 60 * 1000 && account.oauth_refresh_token_enc) {
      const existingFlight = this.refreshInFlight.get(account.id);
      if (existingFlight) {
        return existingFlight;
      }

      const refreshPromise = (async () => {
        const refreshLeaseToken = randomBytes(24).toString('hex');
        const { data: refreshClaim, error: refreshClaimError } = await this.db.rpc('payment_oauth_attempt', {
          p_account_id: account.id, p_tenant_id: account.tenant_id, p_token: refreshLeaseToken, p_action: 'claim',
        });
        if (refreshClaimError || refreshClaim?.state !== 'claimed') throw new ServiceUnavailableException('OAuth em renovação ou exigindo reautorização');
        const refreshToken = decryptPaymentSecret(refreshClaim.refreshToken, {
          ...contextBase,
          field: 'oauth_refresh_token_enc',
        });
        const mp = this.registry.getMercadoPagoProvider();
        const envMode: 'sandbox' | 'production' = account.environment === 'production' ? 'production' : 'sandbox';
        const refreshed = await mp.refreshAccessToken({ refreshToken, environment: envMode });
        if (!refreshed.ok) {
          const { error: failureError } = await this.db.rpc('payment_oauth_attempt', { p_account_id: account.id, p_tenant_id: account.tenant_id,
            p_token: refreshLeaseToken, p_action: 'fail' });
          if (failureError) throw new ServiceUnavailableException('Renovação incerta; reautorização será exigida após expiração do lease');
          throw new ServiceUnavailableException('Renovação OAuth indisponível');
        }

        const encAccess = encryptPaymentSecret(refreshed.value.accessToken, {
          ...contextBase,
          field: 'oauth_access_token_enc',
        });
        const encRefresh = refreshed.value.refreshToken
          ? encryptPaymentSecret(refreshed.value.refreshToken, {
              ...contextBase,
              field: 'oauth_refresh_token_enc',
            })
          : null;

        if (!this.isExpectedLiveMode(account, refreshed.value.liveMode) || !encRefresh
          || refreshed.value.userId !== account.external_account_id) throw new ForbiddenException('Identidade OAuth incompatível; reautorize após o lease');
        await this.assertSandboxIdentity(account, refreshed.value.accessToken);
        const { data: persisted, error: persistError } = await this.db.rpc('payment_oauth_attempt', {
          p_account_id: account.id, p_tenant_id: account.tenant_id, p_token: refreshLeaseToken, p_action: 'complete',
          p_payload: { access: encAccess.ciphertext, refresh: encRefresh.ciphertext,
            sellerId: refreshed.value.userId, expiresAt: new Date(Date.now() + refreshed.value.expiresInSeconds * 1000).toISOString() },
        });
        if (persistError || !persisted) throw new ServiceUnavailableException('Novas credenciais OAuth não persistidas');

        return refreshed.value.accessToken;
      })();

      this.refreshInFlight.set(account.id, refreshPromise);
      try {
        return await refreshPromise;
      } finally {
        this.refreshInFlight.delete(account.id);
      }
    }

    return accessToken;
  }

  private async assertSandboxIdentity(account: Record<string, any>, token: string) {
    const envMode: 'sandbox' | 'production' = account.environment === 'production' ? 'production' : 'sandbox';
    if (!this.isExpectedLiveMode(account, account.verified_live_mode)
      || !account.external_account_id || account.auth_status !== 'authorized'
      || !await this.registry.getMercadoPagoProvider().verifyAccountIdentity(token, account.external_account_id, envMode)) {
      throw new ForbiddenException(
        envMode === 'sandbox'
          ? 'Identidade de conta de teste não comprovada pelo provedor'
          : 'Identidade de conta Mercado Pago não comprovada pelo provedor',
      );
    }
  }

  async getPublicOnlinePixCharge(publicToken: string) {
    const { data: order, error: orderErr } = await this.db
      .from('orders')
      .select('id, tenant_id, store_id, order_number, total_cents, payment_method, payment_status, operational_status')
      .eq('public_token', publicToken)
      .maybeSingle();

    if (orderErr || !order) {
      throw new NotFoundException('Pedido não encontrado.');
    }
    if (order.payment_method !== 'pix') {
      throw new BadRequestException('Este pedido não utiliza pagamento Pix.');
    }

    const { data: charges } = await this.db
      .from('payment_charges')
      .select('id, status, last_provider_status, gross_cents, qr_code, qr_code_base64, ticket_url, expires_at, created_at')
      .eq('tenant_id', order.tenant_id)
      .eq('store_id', order.store_id)
      .eq('order_id', order.id)
      .order('created_at', { ascending: false })
      .limit(1);

    const latest = charges?.[0] ?? null;
    if (!latest) {
      return {
        hasCharge: false,
        orderNumber: Number(order.order_number),
        paymentStatus: order.payment_status,
        operationalStatus: order.operational_status,
        amountCents: Number(order.total_cents),
        charge: null,
      };
    }

    const isExpired =
      latest.status === 'pending' &&
      latest.expires_at &&
      new Date(latest.expires_at).getTime() <= Date.now();
    const status = isRejectedPixCharge(latest) ? 'failed' : isExpired ? 'expired' : latest.status;
    const payable = status === 'pending';

    return {
      hasCharge: true,
      orderNumber: Number(order.order_number),
      paymentStatus: order.payment_status,
      operationalStatus: order.operational_status,
      amountCents: Number(order.total_cents),
      charge: {
        chargeId: latest.id,
        status,
        amountCents: Number(latest.gross_cents),
        qrCodePayload: payable ? latest.qr_code ?? null : null,
        qrCodeBase64: payable ? latest.qr_code_base64 ?? null : null,
        ticketUrl: payable ? latest.ticket_url ?? null : null,
        expiresAt: latest.expires_at ?? null,
      },
    };
  }

  async createPublicOnlinePixCharge(
    publicToken: string,
    input: { payerEmail?: string; deviceSessionId?: unknown } = {},
  ) {
    if (!resolveOnlinePixCheckoutEnvironment()) {
      throw new ForbiddenException('Checkout Pix online indisponível no ambiente atual.');
    }

    const { data: order, error: orderErr } = await this.db
      .from('orders')
      .select('id, tenant_id, store_id, order_number, total_cents, payment_method, payment_status, operational_status')
      .eq('public_token', publicToken)
      .maybeSingle();

    if (orderErr || !order) {
      throw new NotFoundException('Pedido não encontrado.');
    }
    if (order.payment_method !== 'pix') {
      throw new BadRequestException('Pedido não utiliza forma de pagamento Pix.');
    }
    const existing = await this.getPublicOnlinePixCharge(publicToken);
    if (existing.charge?.status === 'failed') {
      throw new ConflictException(PIX_REJECTION_MESSAGE);
    }
    if (existing.charge && ['pending', 'confirmed'].includes(existing.charge.status)) {
      return existing;
    }

    await this.createOnlinePixCharge(order.tenant_id, order.store_id, {
      orderId: order.id,
      payerEmail: input?.payerEmail,
      deviceSessionId: input?.deviceSessionId,
      description: `Pedido #${order.order_number}`,
    });

    return this.getPublicOnlinePixCharge(publicToken);
  }

  async syncChargeWithProvider(tenantId: string, storeId: string, chargeId: string) {
    const { data: charge, error: chargeErr } = await this.db
      .from('payment_charges')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', chargeId)
      .single();

    if (chargeErr || !charge) {
      throw new NotFoundException('Cobrança Pix online não encontrada nesta loja.');
    }
    if (!charge.provider_charge_id) {
      throw new ConflictException('Cobrança ainda não possui identificador no provedor.');
    }

    const { data: account, error: accErr } = await this.db
      .from('payment_provider_accounts')
      .select('*')
      .eq('id', charge.provider_account_id)
      .eq('tenant_id', tenantId)
      .single();

    if (accErr || !account) {
      throw new NotFoundException('Conta do provedor não encontrada.');
    }

    if (!this.isExpectedLiveMode(account, account.verified_live_mode)) {
      throw new ConflictException('Ambiente da conta Mercado Pago incompatível com o configurado para esta loja.');
    }

    const token = await this.getValidAccessToken(account);
    await this.assertSandboxIdentity(account, token);
    const mp = this.registry.getMercadoPagoProvider();
    const lookup = await mp.getPixChargeDetailed(charge.provider_charge_id, { sellerAccessToken: token });
    if (!lookup.ok) {
      throw new ServiceUnavailableException(lookup.error.message);
    }

    if (
      lookup.value.charge.amountCents !== Number(charge.gross_cents)
      || lookup.value.charge.providerChargeId !== charge.provider_charge_id
      || lookup.value.currency !== 'BRL'
      || lookup.value.paymentMethod !== 'pix'
      || lookup.value.externalReference !== charge.order_id
      || !account.external_account_id
      || lookup.value.receivingAccountId !== account.external_account_id
      || lookup.value.receivingAccountId !== charge.receiving_account_id
      || !this.isExpectedLiveMode(account, lookup.value.liveMode)
    ) {
      throw new ConflictException(
        'Divergência autoritativa entre cobrança local e consulta no provedor (valor, moeda, método, referência, conta recebedora ou ambiente).',
      );
    }

    const rawStatus = lookup.value.rawStatus.toLowerCase();
    if (['approved','refunded'].includes(rawStatus) && ['created', 'pending', 'unknown', 'expired'].includes(charge.status)) {
      const confirmedAt = new Date().toISOString();
      const { error: confErr } = await this.db.rpc('confirm_online_pix_charge_with_outbox', {
        p_tenant_id: tenantId,
        p_store_id: storeId,
        p_charge_id: charge.id,
        p_provider_charge_id: charge.provider_charge_id,
        p_paid_cents: Number(charge.gross_cents),
        p_provider_status_detail: lookup.value.rawStatusDetail,
        p_confirmed_at: confirmedAt,
        p_allow_late_confirmation: charge.status === 'expired',
      });
      if (confErr) {
        throw new ServiceUnavailableException('Falha ao confirmar cobrança na sincronização: ' + confErr.message);
      }
    }
    if (['approved','refunded'].includes(rawStatus) && typeof this.financeBridge?.onPixChargeConfirmed==='function') {
      await this.financeBridge.onPixChargeConfirmed({tenantId,storeId,chargeId:charge.id,orderId:charge.order_id,
        grossCents:Number(charge.gross_cents),commissionCents:Number(charge.commission_cents??0),providerCode:charge.provider_code,
        confirmedAt:charge.confirmed_at ?? String(lookup.value.financialEvidence?.date_approved ?? new Date().toISOString())});
    }

    let financialEvidenceRecorded = false;
    let settlementStatus='pending_settlement';
    if (['approved','refunded'].includes(rawStatus) && lookup.value.financialEvidence) {
      const evidence = extractMercadoPagoSettlementEvidence(lookup.value.financialEvidence);
      const payload = {...evidence,observedAt:lookup.value.financialEvidence.date_last_updated??null};
      const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
      const reconciled=await new PixReconciliationService(this.supabase, this.financeBridge).reconcileChargeWithEvidence(tenantId, storeId, {
        chargeId: charge.id,
        settlementReference: `payment-api:${charge.provider_charge_id}:${digest}`,
        evidenceSource: 'provider_api_fee_details',
        grossCents: evidence.grossCents,
        gatewayFeeCents: evidence.gatewayFeeCents,
        settledPlatformCommissionCents: null,
        settledMerchantNetCents: evidence.settledMerchantNetCents,
        settledAt: evidence.settledAt,
        rawEvidence: { ...lookup.value.financialEvidence, merchantGatewayFeeCents: evidence.merchantGatewayFeeCents, allocatedPlatformCommissionCents:evidence.allocatedPlatformCommissionCents },
      });
      settlementStatus=reconciled?.reconciliationStatus ?? 'pending_settlement';
      financialEvidenceRecorded = true;
    }
    if (lookup.value.refunds.length>0 && ['approved','refunded'].includes(rawStatus)) {
      const {error}=await this.db.rpc('sync_online_pix_refunds',{p_tenant:tenantId,p_store:storeId,p_charge:charge.id,p_refunds:lookup.value.refunds});
      if(error) throw new ServiceUnavailableException('Não foi possível persistir as evidências de reembolso.');
    }
    if (rawStatus === 'rejected') {
      await this.recordPixProviderRejection(charge, lookup.value.rawStatusDetail);
    } else if (this.financeBridge) {
      await this.financeBridge.processPendingSyncTasks(tenantId, storeId, charge.id);
    }
    return {
      ok: true,
      chargeId: charge.id,
      providerChargeId: charge.provider_charge_id,
      providerStatus: lookup.value.rawStatus,
      refundsCount: lookup.value.refunds.length,
      financialEvidenceRecorded,
      settlementStatus,
    };
  }

  private async findExactProviderAccount(
    tenantId: string,
    storeId: string | null,
    providerCode: string,
    environment: 'sandbox' | 'production',
  ) {
    let q = this.db
      .from('payment_provider_accounts')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('provider_code', providerCode)
      .eq('environment', environment);

    q = storeId ? q.eq('store_id', storeId) : q.is('store_id', null);
    const { data } = await q.maybeSingle();
    return data;
  }

}

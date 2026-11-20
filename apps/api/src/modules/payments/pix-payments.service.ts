import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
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
  INITIAL_GLOBAL_PIX_COMMISSION_RULE,
  MERCADO_PAGO_DEFAULT_CAPABILITIES,
  PREFERRED_PAYMENT_PROVIDER_CODE,
  resolveChargeProviderCode,
  resolveEffectiveCommissionRule,
  resolveSplitStrategy,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import {
  generatePkcePair,
  MercadoPagoPixProvider,
  MercadoPagoWebhookInput,
} from './mercado-pago.pix.provider.js';
import { PaymentProviderRegistry } from './payment-provider.registry.js';
import {
  decryptPaymentSecret,
  encryptPaymentSecret,
} from './payment-secrets.crypto.js';

export interface StartMercadoPagoOAuthInput {
  environment?: 'sandbox' | 'production';
}

export interface CompleteMercadoPagoOAuthInput {
  code: string;
  state: string;
  environment?: 'sandbox' | 'production';
}

export interface CreateOnlinePixChargeInput {
  orderId: string;
  idempotencyKey?: string;
  description?: string;
  payerEmail?: string;
  expiresInSeconds?: number;
}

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
  ) {}

  private get db() {
    return this.supabase.getAdminClient();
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
    environment: 'sandbox' | 'production' = 'sandbox',
  ) {
    const account = await this.findProviderAccount(tenantId, storeId, providerCode, environment);
    if (!account) {
      return {
        configured: false,
        providerCode,
        environment,
        authStatus: 'disconnected',
        externalAccountId: null,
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
      externalAccountId: account.external_account_id,
      externalPublicKey: account.external_public_key,
      tokenExpiresAt: account.token_expires_at,
      authorizedAt: account.authorized_at,
      activation: this.extractActivation(account),
      capabilities: this.extractCapabilities(account),
    };
  }

  async startMercadoPagoAuthorization(
    tenantId: string,
    storeId: string,
    input: StartMercadoPagoOAuthInput = {},
  ) {
    const environment = input.environment ?? 'sandbox';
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
    const existing = await this.findExactProviderAccount(tenantId, storeId, mp.code, environment);

    if (existing) {
      const { error } = await this.db
        .from('payment_provider_accounts')
        .update({
          auth_status: existing.auth_status === 'authorized' ? 'authorized' : 'pending',
          oauth_state_hash: stateHash,
          oauth_code_verifier_enc: encryptedVerifier.ciphertext,
          oauth_state_expires_at: expiresAt,
          encryption_key_id: encryptedVerifier.keyId,
          updated_at: new Date().toISOString(),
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

    return {
      providerCode: mp.code,
      environment,
      authorizationUrl: urlResult.value,
      state,
      expiresAt,
    };
  }

  async completeMercadoPagoAuthorization(
    tenantId: string,
    storeId: string,
    input: CompleteMercadoPagoOAuthInput,
  ) {
    const environment = input.environment ?? 'sandbox';
    const mp = this.registry.getMercadoPagoProvider();
    const account = await this.findExactProviderAccount(tenantId, storeId, mp.code, environment);

    if (!account || !account.oauth_state_hash || !account.oauth_state_expires_at) {
      throw new BadRequestException('Nenhuma autorização OAuth pendente para esta loja');
    }

    if (new Date(account.oauth_state_expires_at).getTime() < Date.now()) {
      throw new BadRequestException('Estado OAuth expirado. Inicie a autorização novamente.');
    }

    const incomingStateHash = createHash('sha256').update(input.state, 'utf8').digest('hex');
    if (incomingStateHash !== account.oauth_state_hash) {
      throw new UnauthorizedException('Parâmetro state OAuth inválido');
    }

    // Consumo único atômico do state OAuth para impedir replay concorrente
    const { data: claimedAccount, error: claimErr } = await this.db
      .from('payment_provider_accounts')
      .update({
        oauth_state_hash: null,
        oauth_code_verifier_enc: null,
        oauth_state_expires_at: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', account.id)
      .eq('tenant_id', tenantId)
      .eq('oauth_state_hash', incomingStateHash)
      .select('id')
      .maybeSingle();

    if (claimErr) {
      throw new InternalServerErrorException('Falha ao validar consumo único de state OAuth');
    }
    if (!claimedAccount) {
      throw new ConflictException('Autorização OAuth já consumida ou invalidada');
    }

    const codeVerifier = account.oauth_code_verifier_enc
      ? decryptPaymentSecret(account.oauth_code_verifier_enc, {
          tenantId,
          storeId,
          providerCode: mp.code,
          field: 'oauth_code_verifier_enc',
        })
      : undefined;

    const tokenResult = await mp.exchangeAuthorizationCode({
      code: input.code,
      codeVerifier,
    });
    if (!tokenResult.ok) {
      throw new BadRequestException(tokenResult.error.message);
    }

    const encAccess = encryptPaymentSecret(tokenResult.value.accessToken, {
      tenantId,
      storeId,
      providerCode: mp.code,
      field: 'oauth_access_token_enc',
    });

    const encRefresh = tokenResult.value.refreshToken
      ? encryptPaymentSecret(tokenResult.value.refreshToken, {
          tenantId,
          storeId,
          providerCode: mp.code,
          field: 'oauth_refresh_token_enc',
        })
      : null;

    const now = Date.now();
    const tokenExpiresAt = new Date(now + tokenResult.value.expiresInSeconds * 1000).toISOString();
    const refreshExpiresAt = tokenResult.value.refreshToken
      ? new Date(now + 180 * 24 * 60 * 60 * 1000).toISOString()
      : null;

    const { error } = await this.db
      .from('payment_provider_accounts')
      .update({
        auth_status: 'authorized',
        external_account_id: tokenResult.value.userId,
        external_public_key: tokenResult.value.publicKey,
        oauth_access_token_enc: encAccess.ciphertext,
        oauth_refresh_token_enc: encRefresh ? encRefresh.ciphertext : null,
        encryption_key_id: encAccess.keyId,
        token_expires_at: tokenExpiresAt,
        refresh_token_expires_at: refreshExpiresAt,
        oauth_scopes: tokenResult.value.scope,
        oauth_state_hash: null,
        oauth_code_verifier_enc: null,
        oauth_state_expires_at: null,
        authorized_at: new Date().toISOString(),
        revoked_at: null,
        last_error_code: null,
        last_error_message: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', account.id)
      .eq('tenant_id', tenantId);

    if (error) {
      throw new InternalServerErrorException('Falha ao persistir credenciais OAuth: ' + error.message);
    }

    return {
      ok: true,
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
    environment: 'sandbox' | 'production' = 'sandbox',
  ) {
    const account = await this.findExactProviderAccount(tenantId, storeId, providerCode, environment);
    if (!account) {
      throw new NotFoundException('Conta de provedor de pagamento não encontrada para esta loja');
    }

    const { error } = await this.db
      .from('payment_provider_accounts')
      .update({
        auth_status: 'revoked',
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

    return { ok: true, authStatus: 'revoked' };
  }

  async resolveEffectiveCommissionSnapshot(
    tenantId: string,
    atDate: string = new Date().toISOString(),
  ): Promise<AppliedCommissionSnapshot> {
    const { data: rules } = await this.db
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

    const mappedRules: CommissionRuleVersion[] = [];
    for (const row of rules || []) {
      if (row.scope === 'tenant' && row.tenant_id !== tenantId) continue;
      if (row.scope === 'plan') continue;
      const versions = Array.isArray(row.platform_commission_rule_versions)
        ? row.platform_commission_rule_versions
        : [];
      for (const v of versions) {
        mappedRules.push({
          ruleId: row.rule_code,
          version: Number(v.version),
          scope: row.scope === 'tenant' ? 'tenant' : 'global',
          tenantId: row.scope === 'tenant' ? row.tenant_id : null,
          enabled: Boolean(row.is_active),
          feeType: 'fixed',
          feeCents: Number(v.fixed_cents ?? 0),
          currency: 'BRL',
          effectiveFrom: new Date(v.effective_from).toISOString(),
          reason: 'Regra de comissão configurada no banco',
          createdByPlatformUserId: 'system',
        });
      }
    }

    const candidates =
      mappedRules.length > 0 ? mappedRules : [INITIAL_GLOBAL_PIX_COMMISSION_RULE];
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

  async createOnlinePixCharge(
    tenantId: string,
    storeId: string,
    input: CreateOnlinePixChargeInput,
  ) {
    const providerCode = PREFERRED_PAYMENT_PROVIDER_CODE;
    const account = await this.findProviderAccount(tenantId, storeId, providerCode, 'sandbox');
    const activation = this.extractActivation(account);
    const capabilities = this.extractCapabilities(account);

    if (!account || !activation.providerEnabled || !activation.tenantEnabled || !activation.pixEnabled) {
      throw new ForbiddenException(
        'Pagamento Pix online está desativado por política de ativação (fail-closed).',
      );
    }

    if (account.auth_status !== 'authorized' || !account.oauth_access_token_enc) {
      throw new ConflictException('Conta do provedor Pix não está autorizada para esta unidade.');
    }

    const splitStrategy = resolveSplitStrategy({ activation, capabilities });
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
      .select('id, order_number, total_cents, payment_method, payment_status, operational_status')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', input.orderId)
      .single();

    if (orderErr || !order) {
      throw new NotFoundException('Pedido não encontrado nesta loja');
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

    const { data: payrec, error: payrecErr } = await this.db
      .from('payment_records')
      .select('id, amount_cents, status, method')
      .eq('tenant_id', tenantId)
      .eq('order_id', order.id)
      .single();

    if (payrecErr || !payrec) {
      throw new NotFoundException('Registro de pagamento do pedido não encontrado');
    }

    const idempotencyKey =
      input.idempotencyKey?.trim() || `pix:${tenantId}:${order.id}:${payrec.id}`;

    // Replay idempotente se a chave já existe
    const { data: existingCharge } = await this.db
      .from('payment_charges')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('provider_code', providerCode)
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();

    if (existingCharge) {
      return existingCharge;
    }

    const grossCents = Number(payrec.amount_cents);
    const fullSnapshot = await this.resolveEffectiveCommissionSnapshot(tenantId);

    const splitBreakdown = computePixSplit({
      grossCents,
      gatewayFeeCents: 0,
      eligible: eligibility.eligible,
      tenantId,
      commissionSnapshot: fullSnapshot,
    });

    const dbSplitStrategy =
      splitStrategy === 'native_split'
        ? 'native_split'
        : splitStrategy === 'ledger_receivable'
          ? 'ledger_receivable'
          : 'none';

    const { data: insertedCharge, error: insertErr } = await this.db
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
      })
      .select('*')
      .single();

    if (insertErr || !insertedCharge) {
      throw new ConflictException(
        'Não foi possível iniciar cobrança Pix para este pedido: ' + (insertErr?.message || ''),
      );
    }

    const sellerToken = await this.getValidAccessToken(account);
    const mp = this.registry.getMercadoPagoProvider();
    const providerResult = await mp.createPixChargeDetailed(
      {
        providerCode,
        tenantId,
        storeId,
        orderId: order.id,
        paymentRecordId: payrec.id,
        amountCents: grossCents,
        expiresInSeconds: input.expiresInSeconds ?? 1800,
        idempotencyKey,
        description: input.description || `Pedido #${order.order_number}`,
        commissionSnapshot: fullSnapshot,
        ...(dbSplitStrategy === 'native_split' && splitBreakdown.platformCommissionCents > 0
          ? { nativeSplit: { platformCommissionCents: splitBreakdown.platformCommissionCents } }
          : {}),
      },
      {
        sellerAccessToken: sellerToken,
        nativeSplitVerified: capabilities.nativeSplit === 'verified',
        payerEmail: input.payerEmail,
      },
    );

    if (!providerResult.ok) {
      await this.db
        .from('payment_charges')
        .update({
          status: 'failed',
          last_provider_status_detail: providerResult.error.code,
          updated_at: new Date().toISOString(),
        })
        .eq('id', insertedCharge.id);

      throw new BadRequestException(providerResult.error.message);
    }

    const { data: updatedCharge, error: updErr } = await this.db
      .from('payment_charges')
      .update({
        provider_charge_id: providerResult.value.charge.providerChargeId,
        status: 'pending',
        qr_code: providerResult.value.charge.qrCodePayload,
        qr_code_base64: providerResult.value.qrCodeBase64,
        ticket_url: providerResult.value.ticketUrl,
        expires_at: providerResult.value.charge.expiresAt,
        receiving_account_id:
          providerResult.value.receivingAccountId ?? account.external_account_id,
        last_provider_status: providerResult.value.rawStatus,
        last_provider_status_detail: providerResult.value.rawStatusDetail,
        updated_at: new Date().toISOString(),
      })
      .eq('id', insertedCharge.id)
      .select('*')
      .single();

    if (updErr) {
      throw new InternalServerErrorException('Falha ao atualizar cobrança Pix: ' + updErr.message);
    }

    return updatedCharge;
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

    const contentHash = createHash('sha256').update(input.rawBody || '').digest('hex');
    const providerChargeId = mp.extractWebhookDataId(input);
    const firstEvent = parsedResult.value[0];
    const providerEventId =
      firstEvent?.providerEventId ||
      String(rawJson.id || '').trim() ||
      input.headers['x-request-id'] ||
      contentHash;

    // 1. Deduplicação + detecção de duplicidade conflitante (fail-closed)
    const { data: existingEvent, error: lookupEventErr } = await this.db
      .from('payment_provider_events')
      .select('id, content_hash, processing_status')
      .eq('provider_code', mp.code)
      .eq('provider_event_id', providerEventId)
      .maybeSingle();

    if (lookupEventErr) {
      throw new InternalServerErrorException('Falha ao consultar idempotência de webhook');
    }

    let retryEventId: string | null = null;
    if (existingEvent) {
      if (existingEvent.content_hash === contentHash) {
        if (existingEvent.processing_status === 'failed') {
          retryEventId = existingEvent.id;
        } else {
          return {
            ok: true,
            status: 'ignored_duplicate',
            providerEventId,
          };
        }
      } else {
        const { error: conflictUpdErr } = await this.db
          .from('payment_provider_events')
          .update({
            processing_status: 'conflicting_duplicate',
            quarantine_reason: 'conflicting_payload_same_event_id',
          })
          .eq('id', existingEvent.id);

        if (conflictUpdErr) {
          throw new InternalServerErrorException('Falha ao registrar quarentena de webhook conflitante');
        }

        return {
          ok: true,
          status: 'conflicting_duplicate',
          quarantined: true,
          providerEventId,
        };
      }
    }

    // 2. Resolução de identidade pelo backend (NUNCA confiar em tenant/order do payload)
    const { data: charge } = providerChargeId
      ? await this.db
          .from('payment_charges')
          .select('*')
          .eq('provider_code', mp.code)
          .eq('provider_charge_id', providerChargeId)
          .maybeSingle()
      : { data: null };

    const eventTypeMap: Record<string, string> = {
      paid: 'charge.confirmed',
      canceled: 'charge.canceled',
      expired: 'charge.expired',
      refunded: 'charge.refunded',
    };
    const dbEventType = firstEvent ? (eventTypeMap[firstEvent.type] || 'unknown') : 'unknown';

    const { data: eventRow, error: insEventErr } = retryEventId
      ? await this.db
          .from('payment_provider_events')
          .update({
            processing_status: charge ? 'received' : 'quarantined',
            quarantine_reason: charge ? null : 'unknown_provider_charge_id',
          })
          .eq('id', retryEventId)
          .select('id')
          .single()
      : await this.db
          .from('payment_provider_events')
          .insert({
            provider_code: mp.code,
            provider_event_id: providerEventId,
            tenant_id: charge?.tenant_id ?? null,
            store_id: charge?.store_id ?? null,
            charge_id: charge?.id ?? null,
            provider_charge_id: providerChargeId,
            event_type: dbEventType,
            content_hash: contentHash,
            signature_verified: true,
            signature_evidence: {
              xRequestId: input.headers['x-request-id'] ?? null,
              hasXSignature: Boolean(input.headers['x-signature']),
            },
            processing_status: charge ? 'received' : 'quarantined',
            quarantine_reason: charge ? null : 'unknown_provider_charge_id',
            raw_payload: rawJson,
          })
          .select('id')
          .single();

    if (insEventErr) {
      throw new InternalServerErrorException('Erro ao persistir evento do provedor: ' + insEventErr.message);
    }

    if (!charge || !providerChargeId) {
      return {
        ok: true,
        status: 'quarantined',
        reason: 'unknown_provider_charge_id',
        eventId: eventRow?.id,
      };
    }

    // 3. Consulta direta no provedor (source of truth) usando conta do tenant
    const { data: account } = await this.db
      .from('payment_provider_accounts')
      .select('*')
      .eq('id', charge.provider_account_id)
      .eq('tenant_id', charge.tenant_id)
      .single();

    if (!account) {
      await this.quarantineEvent(eventRow.id, 'provider_account_not_found');
      return { ok: true, status: 'quarantined', reason: 'provider_account_not_found' };
    }

    const sellerToken = await this.getValidAccessToken(account);
    const lookup = await mp.getPixChargeDetailed(providerChargeId, {
      sellerAccessToken: sellerToken,
    });

    if (!lookup.ok) {
      const { error: failUpdErr } = await this.db
        .from('payment_provider_events')
        .update({ processing_status: 'failed', quarantine_reason: lookup.error.code })
        .eq('id', eventRow.id);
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
    if (lookup.value.charge.amountCents !== Number(charge.gross_cents)) {
      await this.quarantineEvent(eventRow.id, 'amount_mismatch');
      return { ok: true, status: 'quarantined', reason: 'amount_mismatch' };
    }

    const rawStatus = lookup.value.rawStatus.toLowerCase();

    if (rawStatus === 'approved') {
      const { error: rpcErr } = await this.db.rpc('confirm_online_pix_charge', {
        p_tenant_id: charge.tenant_id,
        p_store_id: charge.store_id,
        p_charge_id: charge.id,
        p_provider_charge_id: providerChargeId,
        p_paid_cents: lookup.value.charge.amountCents,
        p_provider_status: lookup.value.rawStatus,
        p_provider_status_detail: lookup.value.rawStatusDetail,
        p_confirmed_at: new Date().toISOString(),
        p_record_commission: charge.split_strategy !== 'none',
        p_commission_entry_type:
          charge.split_strategy === 'native_split' ? 'processed' : 'accrued',
      });

      if (rpcErr) {
        await this.quarantineEvent(eventRow.id, rpcErr.message);
        return { ok: true, status: 'quarantined', reason: rpcErr.message };
      }
    } else if (rawStatus === 'refunded') {
      const { error: rpcErr } = await this.db.rpc('refund_online_pix_charge', {
        p_tenant_id: charge.tenant_id,
        p_store_id: charge.store_id,
        p_charge_id: charge.id,
        p_refunded_cents: Number(charge.gross_cents),
        p_reason: 'Estorno confirmado via webhook Mercado Pago',
        p_provider_status: lookup.value.rawStatus,
        p_provider_status_detail: lookup.value.rawStatusDetail,
        p_record_commission_reversal: charge.split_strategy !== 'none',
      });

      if (rpcErr) {
        await this.quarantineEvent(eventRow.id, rpcErr.message);
        return { ok: true, status: 'quarantined', reason: rpcErr.message };
      }
    } else if (rawStatus === 'cancelled' || rawStatus === 'expired') {
      if (charge.status === 'created' || charge.status === 'pending') {
        await this.db
          .from('payment_charges')
          .update({
            status: rawStatus === 'cancelled' ? 'canceled' : 'expired',
            canceled_at: rawStatus === 'cancelled' ? new Date().toISOString() : null,
            last_provider_status: lookup.value.rawStatus,
            last_provider_status_detail: lookup.value.rawStatusDetail,
            updated_at: new Date().toISOString(),
          })
          .eq('id', charge.id);
      }
    }

    await this.db
      .from('payment_provider_events')
      .update({
        processing_status: 'processed',
        provider_lookup_payload: lookup.value,
        processed_at: new Date().toISOString(),
      })
      .eq('id', eventRow.id);

    return {
      ok: true,
      status: 'processed',
      chargeId: charge.id,
      providerStatus: rawStatus,
    };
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

    const refundCents = input.amountCents ?? Number(charge.gross_cents);
    const idempotencyKey =
      input.idempotencyKey?.trim() || `refund:${charge.id}:${refundCents}`;

    const { data: account } = await this.db
      .from('payment_provider_accounts')
      .select('*')
      .eq('id', charge.provider_account_id)
      .eq('tenant_id', tenantId)
      .single();

    if (!account) {
      throw new ConflictException('Conta do provedor não encontrada para estorno');
    }

    const sellerToken = await this.getValidAccessToken(account);
    const mp = this.registry.getMercadoPagoProvider();
    if (originalProviderCode !== mp.code) {
      throw new BadRequestException(`Provedor ${originalProviderCode} não suportado para estorno neste runtime`);
    }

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
      throw new BadRequestException(refundRes.error.message);
    }

    const { data: rpcData, error: rpcErr } = await this.db.rpc('refund_online_pix_charge', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_charge_id: charge.id,
      p_refunded_cents: refundCents,
      p_reason: input.reason || 'Estorno via painel Pix online',
      p_provider_status: 'refunded',
      p_actor_id: actorId,
      p_record_commission_reversal: charge.split_strategy !== 'none',
    });

    if (rpcErr) {
      throw new ConflictException('Falha ao registrar estorno local: ' + rpcErr.message);
    }

    return rpcData;
  }

  private async quarantineEvent(eventId: string, reason: string) {
    await this.db
      .from('payment_provider_events')
      .update({
        processing_status: 'quarantined',
        quarantine_reason: reason,
        processed_at: new Date().toISOString(),
      })
      .eq('id', eventId);
  }

  private async getValidAccessToken(account: Record<string, any>): Promise<string> {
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

    // Renova proativamente se expirar em menos de 5 minutos (single-flight + concorrência otimista)
    if (expiresAtMs && expiresAtMs - Date.now() < 5 * 60 * 1000 && account.oauth_refresh_token_enc) {
      const existingFlight = this.refreshInFlight.get(account.id);
      if (existingFlight) {
        return existingFlight;
      }

      const refreshPromise = (async () => {
        const refreshToken = decryptPaymentSecret(account.oauth_refresh_token_enc, {
          ...contextBase,
          field: 'oauth_refresh_token_enc',
        });
        const mp = this.registry.getMercadoPagoProvider();
        const refreshed = await mp.refreshAccessToken({ refreshToken });
        if (!refreshed.ok) {
          // Outra instância pode ter acabado de rotacionar o refresh_token no banco
          const { data: reloaded } = await this.db
            .from('payment_provider_accounts')
            .select('oauth_access_token_enc, updated_at')
            .eq('id', account.id)
            .maybeSingle();

          if (reloaded && reloaded.updated_at !== account.updated_at && reloaded.oauth_access_token_enc) {
            return decryptPaymentSecret(reloaded.oauth_access_token_enc, {
              ...contextBase,
              field: 'oauth_access_token_enc',
            });
          }

          this.logger.warn(`Falha ao renovar token OAuth para conta ${account.id}`);
          return accessToken;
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

        await this.db
          .from('payment_provider_accounts')
          .update({
            oauth_access_token_enc: encAccess.ciphertext,
            oauth_refresh_token_enc: encRefresh ? encRefresh.ciphertext : account.oauth_refresh_token_enc,
            token_expires_at: new Date(Date.now() + refreshed.value.expiresInSeconds * 1000).toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq('id', account.id);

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

  private async findProviderAccount(
    tenantId: string,
    storeId: string,
    providerCode: string,
    environment: 'sandbox' | 'production',
  ) {
    const storeAccount = await this.findExactProviderAccount(
      tenantId,
      storeId,
      providerCode,
      environment,
    );
    if (storeAccount) return storeAccount;
    return this.findExactProviderAccount(tenantId, null, providerCode, environment);
  }
}

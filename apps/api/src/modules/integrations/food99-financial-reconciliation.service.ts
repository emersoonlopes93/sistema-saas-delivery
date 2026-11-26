import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import {
  type ConfirmNine9FoodSettlementBankInput,
  type CreateNine9FoodBankAccountInput,
  NINE9FOOD_FINANCIAL_ORDER_TYPES,
  NINE9FOOD_FINANCIAL_ORDER_TYPE_LABELS,
  type Nine9FoodApiVsXlsxComparisonQuery,
  type Nine9FoodApiVsXlsxComparisonResponse,
  type Nine9FoodBankAccountDto,
  Nine9FoodFinancialBillEntryDto,
  type Nine9FoodFinancialBillRevisionDto,
  Nine9FoodFinancialListQuery,
  Nine9FoodFinancialOrderType,
  Nine9FoodFinancialPreferenceRequest,
  Nine9FoodFinancialReconciliationResponse,
  type Nine9FoodFinancialSettlementConfirmationDto,
  Nine9FoodFinancialSettlementDetailDto,
  Nine9FoodFinancialSettlementDto,
  type Nine9FoodFinancialSettlementRevisionDto,
  Nine9FoodFinancialStatusResponse,
  Nine9FoodFinancialSyncRequest,
  Nine9FoodFinancialSyncRunDto,
  type SelfAuthorizeNine9FoodFinancialInput,
  type UpdateNine9FoodAutoSyncConfigInput,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { resolveStoreTimezone } from '../../core/utils/timezone.js';
import {
  getNine9FoodFinancialRuntimeConfig,
  planFinancialSync,
} from './financial-sync-policy.js';
import {
  Food99FinancialApiError,
  Food99FinancialClientService,
  computePayloadSha256,
  parseFood99FinancialCents,
  resolveTrustedFinancialBaseUrl,
  sanitizeFood99ErrorMessage,
  sanitizeFood99FinancialPayload,
  splitFood99FinancialBackfill,
} from './food99-financial-client.service.js';
import { Food99FinancialAuthError } from './food99-financial-token.service.js';
import { Nine9FoodAdapter } from './nine9food.adapter.js';

function optionalNum(v: unknown): number | null {
  return v !== null && v !== undefined ? Number(v) : null;
}

function getTimeZoneOffsetMs(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const hour = map.hour === '24' ? '00' : map.hour;
  const asUtc = Date.UTC(
    Number(map.year),
    Number(map.month) - 1,
    Number(map.day),
    Number(hour),
    Number(map.minute),
    Number(map.second),
  );
  return asUtc - date.getTime();
}

function localBoundaryToUtcIso(dateStr: string, endOfDay: boolean, timeZone: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const targetUtcGuess = endOfDay
    ? Date.UTC(y, m - 1, d, 23, 59, 59, 999)
    : Date.UTC(y, m - 1, d, 0, 0, 0, 0);
  try {
    const offset = getTimeZoneOffsetMs(new Date(targetUtcGuess), timeZone);
    return new Date(targetUtcGuess - offset).toISOString();
  } catch {
    return new Date(targetUtcGuess).toISOString();
  }
}

interface ClaimedFinancialSyncRun {
  id: string;
  tenantId: string;
  storeId: string;
  connectionId: string;
  externalStoreId: string;
  authorizedAppShopId?: string | null;
  triggerSource: 'manual' | 'order_activity' | 'scheduled';
  startDate: string;
  endDate: string;
  attemptCount: number;
  maxAttempts: number;
  leaseToken: string;
  currentWindowIndex: number;
  currentEndpoint: 'bill_detail' | 'settlements' | 'refresh_composition' | 'done';
  currentPageNo: number;
}

export class Food99LeaseLostError extends Error {
  constructor(message = 'Lease de execução financeira expirado ou assumido por outro worker.') {
    super(message);
    this.name = 'Food99LeaseLostError';
  }
}

function toBillEntryDto(row: any): Nine9FoodFinancialBillEntryDto {
  const orderTypeNum = Number(row.order_type) as Nine9FoodFinancialOrderType;
  return {
    id: String(row.id),
    connectionId: String(row.connection_id),
    externalStoreId: String(row.external_store_id),
    orderId: row.order_id ? String(row.order_id) : null,
    externalOrderId: String(row.external_order_id),
    orderType: orderTypeNum,
    orderTypeLabel: NINE9FOOD_FINANCIAL_ORDER_TYPE_LABELS[orderTypeNum] ?? `Tipo ${orderTypeNum}`,
    orderIndex: row.order_index ? String(row.order_index) : null,
    deliveryType:
      row.delivery_type !== null && row.delivery_type !== undefined
        ? Number(row.delivery_type)
        : null,
    businessTs: String(row.business_ts),
    businessAt: row.business_at ? String(row.business_at) : null,
    dayPaymentId: String(row.day_payment_id),
    expectSettleDate: row.expect_settle_date ? String(row.expect_settle_date) : null,
    currency: String(row.currency ?? 'BRL'),
    orderAmountCents: Number(row.order_amount_cents),
    settlementAmountCents: Number(row.settlement_amount_cents),
    commissionAmountCents: Number(row.commission_amount_cents),
    mealOriginalAmountCents: optionalNum(row.meal_original_amount_cents),
    shopDeliveryAmountCents: optionalNum(row.shop_delivery_amount_cents),
    shopPreTipsCents: optionalNum(row.shop_pre_tips_cents),
    freeDeliveryOutcomeCents: optionalNum(row.free_delivery_outcome_cents),
    freeDeliverySubsidyCents: optionalNum(row.free_delivery_subsidy_cents),
    commissionBaseAmountCents: optionalNum(row.commission_base_amount_cents),
    commissionSubsidyAmountCents: optionalNum(row.commission_subsidy_amount_cents),
    b2pDeliveryAmountCents: optionalNum(row.b2p_delivery_amount_cents),
    payCommissionAmountCents: optionalNum(row.pay_commission_amount_cents),
    minValueDifferenceAmountCents: optionalNum(row.min_value_difference_amount_cents),
    shopActivityOutcomeCents: Number(row.shop_activity_outcome_cents ?? 0),
    shopActivitySubsidyCents: Number(row.shop_activity_subsidy_cents ?? 0),
    mealLossDeductAmountCents: optionalNum(row.meal_loss_deduct_amount_cents),
    vatAmountCents: optionalNum(row.vat_amount_cents),
    merchantAppealAmountCents: optionalNum(row.merchant_appeal_amount_cents),
    monthlyServicePriceCents: optionalNum(row.monthly_service_price_cents),
    gmvCents: optionalNum(row.gmv_cents),
    monthlyServiceBasePriceCents: optionalNum(row.monthly_service_base_price_cents),
    revision: Number(row.revision ?? 1),
    source: 'official_financial_api',
    syncedAt: String(row.synced_at),
  };
}

function toSettlementDto(
  row: any,
  dayPaymentIds: string[],
  bankConfirmation: Nine9FoodFinancialSettlementConfirmationDto | null = null,
): Nine9FoodFinancialSettlementDto {
  return {
    id: String(row.id),
    connectionId: String(row.connection_id),
    externalStoreId: String(row.external_store_id),
    weekPaymentId: String(row.week_payment_id),
    shopId: String(row.shop_id),
    withdrawAmountCents: Number(row.withdraw_amount_cents),
    withdrawDate: String(row.withdraw_date),
    settleStartDate: String(row.settle_start_date),
    settleEndDate: String(row.settle_end_date),
    currency: String(row.currency ?? 'BRL'),
    liabilityParty: String(row.liability_party ?? ''),
    payeeCnpj: row.payee_cnpj ? String(row.payee_cnpj) : null,
    payerCnpj: row.payer_cnpj ? String(row.payer_cnpj) : null,
    cnpjWithdrawAmountCents:
      row.cnpj_withdraw_amount_cents !== null && row.cnpj_withdraw_amount_cents !== undefined
        ? Number(row.cnpj_withdraw_amount_cents)
        : null,
    cercAmountCents:
      row.cerc_amount_cents !== null && row.cerc_amount_cents !== undefined
        ? Number(row.cerc_amount_cents)
        : null,
    linkedBillEntryCount: Number(row.linked_bill_entry_count ?? 0),
    linkedSettlementAmountCents: Number(row.linked_settlement_amount_cents ?? 0),
    compositionDifferenceCents: Number(row.composition_difference_cents ?? 0),
    hasCompositionDiscrepancy: Boolean(row.has_composition_discrepancy),
    providerStatus:
      row.provider_status === 'reconciliation_discrepancy'
        ? 'reconciliation_discrepancy'
        : 'processed_unconfirmed',
    discrepancyDetails:
      row.discrepancy_details && typeof row.discrepancy_details === 'object'
        ? (row.discrepancy_details as Record<string, unknown>)
        : null,
    bankConfirmed: Boolean(bankConfirmation),
    bankConfirmation,
    revision: Number(row.revision ?? 1),
    dayPaymentIds,
    syncedAt: String(row.synced_at),
  };
}

function toSyncRunDto(row: any): Nine9FoodFinancialSyncRunDto {
  return {
    id: String(row.id),
    connectionId: String(row.connection_id),
    externalStoreId: String(row.external_store_id),
    triggerSource: row.trigger_source,
    coalescingKey: String(row.coalescing_key),
    startDate: String(row.start_date),
    endDate: String(row.end_date),
    status: row.status,
    attemptCount: Number(row.attempt_count ?? 0),
    maxAttempts: Number(row.max_attempts ?? 3),
    currentWindowIndex: Number(row.current_window_index ?? 0),
    currentEndpoint: String(row.current_endpoint ?? 'bill_detail'),
    currentPageNo: Number(row.current_page_no ?? 1),
    billEntriesReceived: Number(row.bill_entries_received ?? 0),
    billEntriesUpserted: Number(row.bill_entries_upserted ?? 0),
    settlementsReceived: Number(row.settlements_received ?? 0),
    settlementsUpserted: Number(row.settlements_upserted ?? 0),
    discrepanciesDetected: Number(row.discrepancies_detected ?? 0),
    lateOrdersAssociated: Number(row.late_orders_associated ?? 0),
    lastErrorCode: row.last_error_code ? String(row.last_error_code) : null,
    lastErrorMessage: row.last_error_message ? String(row.last_error_message) : null,
    startedAt: row.started_at ? String(row.started_at) : null,
    completedAt: row.completed_at ? String(row.completed_at) : null,
    createdAt: String(row.created_at),
  };
}

function parseBusinessTimestamp(raw: unknown): { tsString: string; isoAt: string | null } {
  const tsString = String(raw ?? '').trim();
  if (!tsString) {
    throw new Food99FinancialApiError(
      'FINANCIAL_MISSING_BUSINESS_TIME',
      'Registro de Bill Data sem businessTime.',
      false,
    );
  }
  const num = Number(tsString);
  if (Number.isFinite(num) && num > 0) {
    const ms = tsString.length <= 10 ? num * 1000 : num;
    const d = new Date(ms);
    return { tsString, isoAt: Number.isFinite(d.getTime()) ? d.toISOString() : null };
  }
  const d = new Date(tsString);
  return { tsString, isoAt: Number.isFinite(d.getTime()) ? d.toISOString() : null };
}

function normalizeIsoDate(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(`${s}T00:00:00.000Z`);
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : null;
  }
  if (/^\d{8}$/.test(s)) {
    const iso = `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
    const d = new Date(`${iso}T00:00:00.000Z`);
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
  }
  const d = new Date(s);
  return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : null;
}

function mapRpcError(error: { message?: string; code?: string }): never {
  const msg = String(error?.message ?? '');
  if (msg.includes('sync_run_lease_mismatch') || msg.includes('sync_run_lease_expired')) {
    throw new Food99LeaseLostError(
      'Lease de execução financeira expirado ou assumido por outro worker.',
    );
  }
  if (msg.includes('financial_authorization_revoked')) {
    throw new Food99LeaseLostError(
      'Autorização financeira 99Food revogada durante a execução.',
    );
  }
  if (
    msg.includes('financial_entitlement_denied') ||
    msg.includes('financial_tenant_or_store_inactive') ||
    msg.includes('financial_connection_emergency_blocked') ||
    msg.includes('merchant_financial_self_auth_forbidden')
  ) {
    throw new ForbiddenException(
      'Assinatura/entitlement financeiro, bloqueio de emergência ou permissão insuficiente para ativar/sincronizar.',
    );
  }
  if (msg.includes('integration_connection_not_found')) {
    throw new NotFoundException('Conexão 99Food não encontrada para esta loja.');
  }
  if (msg.includes('financial_sync_in_progress')) {
    throw new ConflictException('Já existe uma sincronização financeira da 99Food em processamento.');
  }
  if (
    msg.includes('financial_authorization_required') ||
    msg.includes('authorization_not_ready') ||
    msg.includes('app_shop_id_required')
  ) {
    throw new ConflictException(
      'A conexão 99Food não possui autorização financeira externa comprovada ou identificador da loja (appShopId).',
    );
  }
  if (msg.includes('sync_run_not_found')) {
    throw new NotFoundException('Execução de sincronização financeira não encontrada.');
  }
  throw new ServiceUnavailableException(
    `Erro ao persistir sincronização financeira 99Food: ${msg.slice(0, 200)}`,
  );
}

@Injectable()
export class Food99FinancialReconciliationService {
  private readonly logger = new Logger(Food99FinancialReconciliationService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly nine9Food: Nine9FoodAdapter,
    private readonly client: Food99FinancialClientService,
  ) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  private getFinancialBaseUrl(environment: 'sandbox' | 'production'): string {
    try {
      return resolveTrustedFinancialBaseUrl(environment, 'https://openapi.99food.com');
    } catch (err) {
      if (err instanceof Food99FinancialAuthError) {
        throw new Food99FinancialApiError(err.code, err.message, err.retryable);
      }
      throw err;
    }
  }

  private async resolveConnection(tenantId: string, storeId: string, connectionId?: string) {
    let query = this.db
      .from('integration_connections')
      .select(
        'id,tenant_id,store_id,provider,environment,mode,status,enabled,external_store_id,client_id,financial_provider_shop_id,financial_authorized_environment,financial_authorized_external_store_id,financial_authorized_app_id,financial_authorized_app_shop_id,financial_api_enabled,financial_api_authorized,financial_auth_state,merchant_self_enabled,financial_emergency_blocked,financial_contract_version,financial_api_authorized_at,financial_api_authorization_evidence_ref,financial_api_revoked_at,financial_api_revocation_reason,financial_last_sync_at,financial_last_success_at,financial_last_error,financial_last_error_at',
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('provider', '99food');

    if (connectionId) {
      query = query.eq('id', connectionId);
    }

    const { data, error } = await query.limit(1).maybeSingle();
    if (error) {
      throw new ServiceUnavailableException(`Erro ao consultar conexão 99Food: ${error.message}`);
    }
    return data ?? null;
  }

  private async getStoreTimezone(tenantId: string, storeId: string): Promise<string> {
    const { data } = await this.db
      .from('stores')
      .select('settings')
      .eq('tenant_id', tenantId)
      .eq('id', storeId)
      .maybeSingle();
    const rawSettings =
      data?.settings && typeof data.settings === 'object'
        ? (data.settings as Record<string, unknown>)
        : null;
    const rawTz =
      typeof rawSettings?.timezone === 'string' && rawSettings.timezone.trim()
        ? rawSettings.timezone.trim()
        : typeof (data as any)?.timezone === 'string' && String((data as any).timezone).trim()
          ? String((data as any).timezone).trim()
          : undefined;
    return resolveStoreTimezone(rawTz).timezone;
  }

  async getStatus(
    tenantId: string,
    storeId: string,
    connectionId?: string,
  ): Promise<Nine9FoodFinancialStatusResponse> {
    const runtime = getNine9FoodFinancialRuntimeConfig();
    const conn = await this.resolveConnection(tenantId, storeId, connectionId);
    const applicationAuthorized = this.nine9Food.hasPlatformCredentials();
    const operationalStoreAuthorized = Boolean(
      conn && conn.status === 'connected' && conn.enabled && conn.external_store_id,
    );
    const storeFinancialAuthorized = Boolean(conn?.financial_api_authorized);

    const authorizationState: Nine9FoodFinancialStatusResponse['authorizationState'] =
      !runtime.featureEnabled
        ? 'disabled'
        : applicationAuthorized &&
            operationalStoreAuthorized &&
            storeFinancialAuthorized &&
            Boolean(conn?.financial_api_enabled)
          ? 'ready'
          : 'authorization_required';

    const { data: runs } = await this.db
      .from('marketplace_financial_sync_runs')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('provider', '99food')
      .order('created_at', { ascending: false })
      .limit(10);

    const runRows = Array.isArray(runs) ? runs : [];
    const activeRow = runRows.find((r) => r.status === 'pending' || r.status === 'processing');
    const latestRow = runRows[0] ?? null;

    return {
      featureEnabled: runtime.featureEnabled,
      autoSyncEnabled: runtime.autoSyncEnabled,
      workerEnabled: runtime.workerEnabled,
      authorizationState,
      applicationAuthorized,
      operationalStoreAuthorized,
      storeFinancialAuthorized,
      bankConfirmationPolicy: 'requires_bank_evidence_never_api_confirmed',
      connection: conn
        ? {
            connectionId: String(conn.id),
            externalStoreId: conn.external_store_id ? String(conn.external_store_id) : null,
            financialProviderShopId: conn.financial_provider_shop_id
              ? String(conn.financial_provider_shop_id)
              : null,
            operationalStatus: String(conn.status),
            operationalEnabled: Boolean(conn.enabled),
            financialApiEnabled: Boolean(conn.financial_api_enabled),
            financialApiAuthorized: Boolean(conn.financial_api_authorized),
            financialAuthState: (conn.financial_auth_state ?? (conn.financial_api_authorized ? 'authorized' : 'not_enabled')) as any,
            merchantSelfEnabled: Boolean(conn.merchant_self_enabled),
            financialEmergencyBlocked: Boolean(conn.financial_emergency_blocked),
            financialContractVersion: conn.financial_contract_version
              ? String(conn.financial_contract_version)
              : null,
            financialApiAuthorizedAt: conn.financial_api_authorized_at
              ? String(conn.financial_api_authorized_at)
              : null,
            financialApiAuthorizationEvidenceRef: conn.financial_api_authorization_evidence_ref
              ? String(conn.financial_api_authorization_evidence_ref)
              : null,
            financialApiRevokedAt: conn.financial_api_revoked_at
              ? String(conn.financial_api_revoked_at)
              : null,
            financialApiRevocationReason: conn.financial_api_revocation_reason
              ? String(conn.financial_api_revocation_reason)
              : null,
            financialLastSyncAt: conn.financial_last_sync_at
              ? String(conn.financial_last_sync_at)
              : null,
            financialLastSuccessAt: conn.financial_last_success_at
              ? String(conn.financial_last_success_at)
              : null,
            financialLastError: conn.financial_last_error
              ? String(conn.financial_last_error)
              : null,
            financialLastErrorAt: conn.financial_last_error_at
              ? String(conn.financial_last_error_at)
              : null,
          }
        : null,
      activeRun: activeRow ? toSyncRunDto(activeRow) : null,
      latestRun: latestRow ? toSyncRunDto(latestRow) : null,
    };
  }

  /**
   * Permite ao tenant apenas registrar sua preferência de habilitação (`financial_api_enabled`).
   * Nunca concede `financial_api_authorized=true`, que depende exclusivamente de comprovação
   * externa verificável do provider ou aprovação administrativa privilegiada.
   */
  async updateFinancialPreference(
    tenantId: string,
    storeId: string,
    connectionId: string,
    input: Nine9FoodFinancialPreferenceRequest,
    actorUserId: string,
  ) {
    const conn = await this.resolveConnection(tenantId, storeId, connectionId);
    if (!conn) {
      throw new NotFoundException('Conexão 99Food não encontrada para esta loja.');
    }

    const { data: updated, error } = await this.db
      .from('integration_connections')
      .update({
        financial_api_enabled: input.financialApiEnabled,
      })
      .eq('id', conn.id)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .select('id,financial_api_enabled,financial_api_authorized,financial_contract_version')
      .single();

    if (error || !updated) {
      throw new ServiceUnavailableException(
        `Falha ao atualizar preferência financeira da 99Food: ${error?.message ?? 'erro desconhecido'}`,
      );
    }

    await this.db.from('integration_audit_logs').insert({
      tenant_id: tenantId,
      store_id: storeId,
      provider: '99food',
      actor_user_id: actorUserId,
      action: 'financial_preference_updated',
      details: {
        connectionId: conn.id,
        financialApiEnabled: input.financialApiEnabled,
        financialApiAuthorized: Boolean(updated.financial_api_authorized),
        financialContractVersion: updated.financial_contract_version ?? null,
      },
    });

    return {
      connectionId: String(updated.id),
      financialApiEnabled: Boolean(updated.financial_api_enabled),
      financialApiAuthorized: Boolean(updated.financial_api_authorized),
      financialContractVersion: updated.financial_contract_version
        ? String(updated.financial_contract_version)
        : null,
    };
  }

  async selfAuthorizeConnection(
    tenantId: string,
    storeId: string,
    connectionId: string,
    actorUserId: string,
    _input: SelfAuthorizeNine9FoodFinancialInput,
  ) {
    const runtime = getNine9FoodFinancialRuntimeConfig();
    if (!runtime.featureEnabled) {
      throw new ConflictException(
        'Financial API automática da 99Food está desabilitada por configuração (NINE9FOOD_FINANCIAL_API_ENABLED=false).',
      );
    }

    const conn = await this.resolveConnection(tenantId, storeId, connectionId);
    if (!conn) {
      throw new NotFoundException('Conexão 99Food não encontrada para esta loja.');
    }
    if (conn.financial_emergency_blocked) {
      throw new ForbiddenException(
        'A sincronização financeira desta conexão está temporariamente bloqueada pela governança da plataforma.',
      );
    }

    const { appId, appSecret } = this.nine9Food.getPlatformCredentials();
    if (!appId || !appSecret) {
      throw new ConflictException(
        'Credenciais da plataforma 99Food (NINE9FOOD_APP_ID/NINE9FOOD_CLIENT_SECRET) não configuradas no backend.',
      );
    }

    // 1. Transição transacional para 'verifying' com validação de vínculo e entitlements
    const { data: beginData, error: beginErr } = await this.db.rpc(
      'begin_99food_financial_self_verification',
      {
        p_tenant_id: tenantId,
        p_store_id: storeId,
        p_connection_id: connectionId,
        p_actor_user_id: actorUserId,
      },
    );
    if (beginErr) mapRpcError(beginErr);

    const beginRes = (beginData ?? {}) as {
      environment: 'sandbox' | 'production';
      externalStoreId: string;
      effectiveAppShopId: string;
      attemptId?: string;
    };
    const env = beginRes.environment === 'production' ? 'production' : 'sandbox';
    const baseUrl = this.getFinancialBaseUrl(env);

    // 2. Verificação financeira externa controlada em janela mínima [ontem..hoje], pageSize=1
    const now = new Date();
    const todayStr = now.toISOString().slice(0, 10);
    const yesterdayStr = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);

    let verified = false;
    let failureCode: string | null = null;
    let failureMessage: string | null = null;
    let checkedItemsCount = 0;

    try {
      const probe = await this.client.fetchBillDetailPage({
        credentials: {
          appId,
          appSecret,
          baseUrl,
          environment: env,
        },
        acceptorCode: beginRes.effectiveAppShopId,
        startDate: yesterdayStr,
        endDate: todayStr,
        pageNo: 1,
        pageSize: 1,
        timeoutMs: 10_000,
      });
      // Resposta HTTP 200 estruturada e sem erro de protocolo (mesmo vazia) comprova acesso financeiro
      verified = true;
      checkedItemsCount = probe.items.length;
    } catch (err: any) {
      verified = false;
      failureCode = err?.code ? String(err.code) : 'EXTERNAL_VERIFICATION_FAILED';
      failureMessage = err?.message
        ? String(err.message).slice(0, 300)
        : 'Falha ao validar acesso na Financial API 99Food.';
    }

    const evidence = {
      method: 'merchant_self_service_external_verified',
      mode: conn.mode,
      environment: env,
      externalStoreId: beginRes.externalStoreId,
      effectiveAppShopId: beginRes.effectiveAppShopId,
      appId,
      contractVersion: 'v3',
      externalVerified: verified,
      checkedWindow: `${yesterdayStr}..${todayStr}`,
      checkedItemsCount,
      failureCode,
      verifiedAt: new Date().toISOString(),
    };

    // 3. Revalidação pós-chamada externa + commit atômico ('authorized' ou 'rejected')
    const { data: completeData, error: completeErr } = await this.db.rpc(
      'complete_99food_financial_self_verification',
      {
        p_tenant_id: tenantId,
        p_store_id: storeId,
        p_connection_id: connectionId,
        p_actor_user_id: actorUserId,
        p_expected_environment: beginRes.environment,
        p_expected_external_store_id: beginRes.externalStoreId,
        p_expected_app_shop_id: beginRes.effectiveAppShopId,
        p_app_id: appId,
        p_verified: verified,
        p_failure_code: failureCode,
        p_failure_message: failureMessage,
        p_verified_evidence: { ...evidence, attemptId: beginRes.attemptId ?? null },
        p_correlation_id: null,
        p_attempt_id: beginRes.attemptId ?? null,
      },
    );

    if (completeErr) {
      mapRpcError(completeErr);
    }

    const completeRes = (completeData ?? {}) as Record<string, any>;
    if (completeRes.financialAuthState === 'blocked') {
      throw new ForbiddenException(
        'A sincronização financeira desta conexão está temporariamente bloqueada pela governança da plataforma.',
      );
    }
    if (
      completeRes.failureCode === 'verification_attempt_superseded' ||
      completeRes.failureCode === 'verification_attempt_expired' ||
      completeRes.failureCode === 'identity_changed_during_verification'
    ) {
      throw new ConflictException(
        completeRes.failureMessage ||
          'A tentativa de verificação externa expirou ou foi substituída. Refaça a verificação.',
      );
    }

    if (!verified) {
      throw new ConflictException(
        failureMessage ||
          'A 99Food não confirmou autorização financeira para esta loja. A conexão permanece rejeitada/não autorizada.',
      );
    }

    return completeData;
  }

  async updateAutoSyncConfig(
    tenantId: string,
    storeId: string,
    connectionId: string,
    actorUserId: string,
    input: UpdateNine9FoodAutoSyncConfigInput,
  ) {
    const conn = await this.resolveConnection(tenantId, storeId, connectionId);
    if (!conn) {
      throw new NotFoundException('Conexão 99Food não encontrada para esta loja.');
    }

    const { data, error } = await this.db
      .from('integration_connections')
      .update({
        financial_auto_sync_interval_minutes: input.periodicIntervalMinutes,
        financial_auto_sync_lookback_days: input.lookbackDays,
      })
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('id', connectionId)
      .select('id,financial_auto_sync_interval_minutes,financial_auto_sync_lookback_days')
      .single();

    if (error || !data) {
      throw new ServiceUnavailableException('Falha ao atualizar configuração de sincronização automática.');
    }

    await this.db.from('integration_audit_logs').insert({
      tenant_id: tenantId,
      store_id: storeId,
      provider: '99food',
      actor_user_id: actorUserId,
      action: 'financial_autosync_config_updated',
      details: input,
    });

    return {
      connectionId: String(data.id),
      periodicIntervalMinutes: Number(data.financial_auto_sync_interval_minutes),
      lookbackDays: Number(data.financial_auto_sync_lookback_days),
    };
  }

  async enqueueManualSync(
    tenantId: string,
    storeId: string,
    input: Nine9FoodFinancialSyncRequest,
    actorUserId: string,
  ) {
    const runtime = getNine9FoodFinancialRuntimeConfig();
    if (!runtime.featureEnabled) {
      throw new ConflictException(
        'Financial API automática da 99Food está desabilitada por configuração (NINE9FOOD_FINANCIAL_API_ENABLED=false).',
      );
    }

    try {
      splitFood99FinancialBackfill(input.startDate, input.endDate);
    } catch (err) {
      if (err instanceof Food99FinancialApiError) {
        throw new BadRequestException(err.message);
      }
      throw err;
    }

    const conn = await this.resolveConnection(tenantId, storeId, input.connectionId);
    if (!conn) {
      throw new NotFoundException('Conexão 99Food não encontrada para esta loja.');
    }

    const coalescingKey = `manual:${input.startDate}:${input.endDate}`;
    const { data, error } = await this.db.rpc('enqueue_99food_financial_sync', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_connection_id: conn.id,
      p_trigger_source: 'manual',
      p_coalescing_key: coalescingKey,
      p_start_date: input.startDate,
      p_end_date: input.endDate,
      p_actor_user_id: actorUserId,
    });

    if (error) mapRpcError(error);
    const enqueued = data as { coalesced: boolean; runId: string; status: string };

    // Se o worker em background estiver desabilitado, executa imediatamente sob o mesmo
    // mecanismo de lease/fencing para que a solicitação manual não fique presa em 'pending'.
    if (!runtime.workerEnabled && enqueued?.runId && enqueued.status === 'pending') {
      const inlineRes = await this.processNextSyncRun('manual-inline', enqueued.runId);
      return {
        coalesced: Boolean(enqueued.coalesced),
        runId: enqueued.runId,
        status: inlineRes.claimed && inlineRes.status ? inlineRes.status : enqueued.status,
        executedInline: true,
      };
    }

    return {
      ...enqueued,
      executedInline: false,
    };
  }

  async enqueueOrderActivityAutoSync(
    tenantId: string,
    storeId: string,
    connectionId: string,
  ): Promise<void> {
    const runtime = getNine9FoodFinancialRuntimeConfig();
    if (!runtime.autoSyncEnabled) return;

    try {
      const conn = await this.resolveConnection(tenantId, storeId, connectionId);
      if (
        !conn ||
        conn.status !== 'connected' ||
        !conn.enabled ||
        !conn.financial_api_enabled ||
        !conn.financial_api_authorized
      ) {
        return;
      }

      const plan = planFinancialSync(
        {
          tenantId,
          storeId,
          connectionId: String(conn.id),
          trigger: 'order_activity',
          nowMs: Date.now(),
          lookbackDays: runtime.hotLookbackDays,
          cadenceMs: runtime.hotCadenceMs,
        },
        {
          enabled: true,
          contractVersion: String(conn.financial_contract_version || runtime.contractVersion),
          applicationAuthorized: this.nine9Food.hasPlatformCredentials(),
          storeAuthorized: Boolean(conn.financial_api_authorized),
          maxWindowDays: 31,
        },
      );

      if (plan.status !== 'planned') return;

      await this.db.rpc('enqueue_99food_financial_sync', {
        p_tenant_id: tenantId,
        p_store_id: storeId,
        p_connection_id: conn.id,
        p_trigger_source: 'order_activity',
        p_coalescing_key: plan.coalescingKey,
        p_start_date: plan.startDate,
        p_end_date: plan.endDate,
        p_actor_user_id: null,
      });
    } catch (err) {
      this.logger.warn(
        `Falha não bloqueante ao agendar sync financeiro por atividade de pedido: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async enqueueScheduledReconciliationAutoSync(): Promise<number> {
    const runtime = getNine9FoodFinancialRuntimeConfig();
    if (!runtime.autoSyncEnabled || !this.nine9Food.hasPlatformCredentials()) {
      return 0;
    }

    const { data: conns, error } = await this.db
      .from('integration_connections')
      .select('id,tenant_id,store_id,financial_contract_version,financial_api_authorized')
      .eq('provider', '99food')
      .eq('status', 'connected')
      .eq('enabled', true)
      .eq('financial_api_enabled', true)
      .eq('financial_api_authorized', true)
      .not('external_store_id', 'is', null);

    if (error || !Array.isArray(conns)) return 0;

    let enqueued = 0;
    const nowMs = Date.now();
    for (const conn of conns) {
      try {
        const plan = planFinancialSync(
          {
            tenantId: String(conn.tenant_id),
            storeId: String(conn.store_id),
            connectionId: String(conn.id),
            trigger: 'scheduled',
            nowMs,
            lookbackDays: runtime.reconLookbackDays,
            cadenceMs: runtime.reconCadenceMs,
          },
          {
            enabled: true,
            contractVersion: String(conn.financial_contract_version || runtime.contractVersion),
            applicationAuthorized: true,
            storeAuthorized: Boolean(conn.financial_api_authorized),
            maxWindowDays: 31,
          },
        );
        if (plan.status !== 'planned') continue;

        const { data } = await this.db.rpc('enqueue_99food_financial_sync', {
          p_tenant_id: conn.tenant_id,
          p_store_id: conn.store_id,
          p_connection_id: conn.id,
          p_trigger_source: 'scheduled',
          p_coalescing_key: plan.coalescingKey,
          p_start_date: plan.startDate,
          p_end_date: plan.endDate,
          p_actor_user_id: null,
        });
        if (data && !data.coalesced) {
          enqueued += 1;
        }
      } catch (err) {
        this.logger.warn(
          `Erro ao enfileirar reconciliação periódica 99Food (${conn.id}): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return enqueued;
  }

  async processNextSyncRun(
    workerId = 'api-worker',
    specificRunId?: string,
  ): Promise<{ claimed: boolean; runId?: string; status?: string }> {
    const runtime = getNine9FoodFinancialRuntimeConfig();
    if (!runtime.featureEnabled) {
      return { claimed: false };
    }

    const { data: claimData, error: claimErr } = await this.db.rpc(
      'claim_99food_financial_sync_run',
      {
        p_worker_id: workerId,
        p_lease_seconds: runtime.leaseSeconds,
        p_run_id: specificRunId ?? null,
      },
    );

    if (claimErr) {
      this.logger.error(`Erro no claim_99food_financial_sync_run: ${claimErr.message}`);
      return { claimed: false };
    }

    if (!claimData?.claimed || !claimData.run) {
      return { claimed: false };
    }

    const run = claimData.run as ClaimedFinancialSyncRun;
    return this.executeClaimedRun(run, runtime);
  }

  private async resolveEffectiveAppShopId(conn: any): Promise<string> {
    const storeId = String(conn.store_id ?? '').trim();
    const connId = String(conn.id ?? '').trim();
    const externalStoreId = String(conn.external_store_id ?? '').trim();

    if (!storeId || !connId || !externalStoreId) {
      throw new Food99FinancialApiError(
        'FINANCIAL_APP_SHOP_ID_MISSING',
        'Identidade operacional (store_id/external_store_id) ausente para consulta financeira 99Food.',
        false,
      );
    }

    let auditAppShopId: string | null = null;
    try {
      const { data: auditRows, error: auditErr } = await this.db
        .from('integration_audit_logs')
        .select('action,details,created_at')
        .eq('tenant_id', conn.tenant_id)
        .eq('store_id', conn.store_id)
        .eq('provider', '99food')
        .eq('action', 'self_service_shop_bound')
        .order('created_at', { ascending: false })
        .limit(20);

      if (!auditErr && Array.isArray(auditRows)) {
        const matched = auditRows.find((row: any) => {
          const d = row?.details && typeof row.details === 'object' ? row.details : null;
          return d && String(d.externalStoreId ?? '').trim() === externalStoreId;
        });
        const rawCandidate = matched?.details?.appShopId;
        if (typeof rawCandidate === 'string' && rawCandidate.trim()) {
          auditAppShopId = rawCandidate.trim();
        }
      }
    } catch {
      // Se o log de auditoria não estiver disponível no mock de teste, segue identidade canônica store_id.
    }

    if (auditAppShopId !== null) {
      if (auditAppShopId === storeId || auditAppShopId === connId) {
        return auditAppShopId;
      }
      throw new Food99FinancialApiError(
        'FINANCIAL_APP_SHOP_ID_MISMATCH',
        'Identidade app_shop_id vinculada não pertence à loja ou conexão autorizada.',
        false,
      );
    }

    return storeId;
  }

  private async assertRunAuthorizedForHttp(
    run: ClaimedFinancialSyncRun,
    environment: 'sandbox' | 'production',
    appId: string,
    contractVersion: string | null,
    expectedAppShopId: string | null,
  ): Promise<void> {
    const { data, error } = await this.db.rpc('assert_99food_financial_run_active', {
      p_run_id: run.id,
      p_lease_token: run.leaseToken,
      p_expected_environment: environment,
      p_expected_external_store_id: run.externalStoreId,
      p_expected_app_id: appId,
      p_expected_contract_version: contractVersion,
      p_expected_app_shop_id: expectedAppShopId,
    });
    if (error) {
      mapRpcError(error);
    }
    if (!data?.active) {
      throw new Food99LeaseLostError(
        'Execução financeira bloqueada antes de chamar o provedor (revogada ou expirada).',
      );
    }
  }

  private async executeClaimedRun(
    run: ClaimedFinancialSyncRun,
    runtime: ReturnType<typeof getNine9FoodFinancialRuntimeConfig>,
  ): Promise<{ claimed: boolean; runId: string; status: string }> {
    let billReceived = 0;
    let billUpserted = 0;
    let settlementsReceived = 0;
    let settlementsUpserted = 0;
    let discrepancies = 0;
    let lateOrders = 0;

    try {
      const { appId, appSecret } = this.nine9Food.getPlatformCredentials();
      if (!appId || !appSecret) {
        throw new Food99FinancialAuthError(
          'FINANCIAL_APP_CREDENTIALS_MISSING',
          'Credenciais da plataforma 99Food (NINE9FOOD_APP_ID/NINE9FOOD_CLIENT_SECRET) ausentes.',
          false,
        );
      }

      const conn = await this.resolveConnection(run.tenantId, run.storeId, run.connectionId);
      if (!conn) {
        throw new Food99FinancialApiError(
          'CONNECTION_NOT_FOUND',
          'Conexão 99Food não encontrada.',
          false,
        );
      }

      if (conn.financial_authorized_app_id && String(conn.financial_authorized_app_id) !== appId) {
        throw new Food99FinancialAuthError(
          'FINANCIAL_APP_IDENTITY_MISMATCH',
          'Identificador do aplicativo 99Food diverge da autorização registrada no Control Plane.',
          false,
        );
      }

      const effectiveAppShopId = await this.resolveEffectiveAppShopId(conn);
      const expectedAuthorizedAppShopId = conn.financial_authorized_app_shop_id
        ? String(conn.financial_authorized_app_shop_id).trim()
        : null;
      if (expectedAuthorizedAppShopId && expectedAuthorizedAppShopId !== effectiveAppShopId) {
        throw new Food99FinancialAuthError(
          'FINANCIAL_AUTHORIZATION_REVOKED',
          'Identidade app_shop_id da loja diverge da autorização financeira registrada.',
          false,
        );
      }
      if (run.authorizedAppShopId && String(run.authorizedAppShopId).trim() !== effectiveAppShopId) {
        throw new Food99FinancialAuthError(
          'FINANCIAL_AUTHORIZATION_REVOKED',
          'Identidade app_shop_id do job diverge da identidade efetiva da loja.',
          false,
        );
      }

      const environment: 'production' | 'sandbox' = conn.environment === 'sandbox' ? 'sandbox' : 'production';
      const expectedContractVersion = conn.financial_contract_version
        ? String(conn.financial_contract_version)
        : null;
      const credentials = {
        appId,
        appSecret,
        baseUrl: this.getFinancialBaseUrl(environment),
        environment,
      };

      const windows = splitFood99FinancialBackfill(run.startDate, run.endDate);
      let windowIdx = Math.max(0, run.currentWindowIndex);
      let endpoint = run.currentEndpoint;
      let pageNo = Math.max(1, run.currentPageNo);
      const allowedShopIds = new Set<string>([run.externalStoreId]);
      if (conn.financial_provider_shop_id) {
        allowedShopIds.add(String(conn.financial_provider_shop_id).trim());
      }
      let savedBillReceived = 0;
      let savedBillUpserted = 0;
      let savedSetReceived = 0;
      let savedSetUpserted = 0;
      let savedDisc = 0;
      let savedLateOrders = 0;

      for (; windowIdx < windows.length; windowIdx++) {
        const win = windows[windowIdx];

        if (endpoint === 'bill_detail') {
          let hasMore = true;
          while (hasMore) {
            await this.assertRunAuthorizedForHttp(
              run,
              environment,
              appId,
              expectedContractVersion,
              expectedAuthorizedAppShopId,
            );
            const fetchedPageNo = pageNo;
            const page = await this.client.fetchBillDetailPage({
              credentials,
              acceptorCode: effectiveAppShopId,
              startDate: win.startDate,
              endDate: win.endDate,
              pageNo: fetchedPageNo,
              pageSize: runtime.pageSize,
              timeoutMs: runtime.httpTimeoutMs,
            });

            for (const rawItem of page.items) {
              billReceived += 1;
              const normalized = this.normalizeBillItem(rawItem, run.externalStoreId, allowedShopIds);
              if (!normalized) continue;
              const { data: upRes, error: upErr } = await this.db.rpc(
                'upsert_99food_financial_bill_entry',
                {
                  p_tenant_id: run.tenantId,
                  p_store_id: run.storeId,
                  p_connection_id: run.connectionId,
                  p_external_store_id: run.externalStoreId,
                  p_entry: normalized,
                  p_run_id: run.id,
                  p_lease_token: run.leaseToken,
                },
              );
              if (upErr) mapRpcError(upErr);
              if (upRes?.created || upRes?.revised) billUpserted += 1;
            }

            hasMore = page.hasMore;
            pageNo = page.nextPageNo;
            await this.checkpointRun(
              run.id,
              run.leaseToken,
              windowIdx,
              hasMore ? 'bill_detail' : 'settlements',
              hasMore ? pageNo : 1,
              runtime.leaseSeconds,
              {
                window: `${win.startDate}:${win.endDate}`,
                pageKey: `bill_detail:${windowIdx}:${fetchedPageNo}`,
                pageReceivedCount: page.items.length,
                deltaBillReceived: billReceived - savedBillReceived,
                deltaBillUpserted: billUpserted - savedBillUpserted,
              },
            );
            savedBillReceived = billReceived;
            savedBillUpserted = billUpserted;
          }
          endpoint = 'settlements';
          pageNo = 1;
        }

        if (endpoint === 'settlements') {
          let hasMore = true;
          while (hasMore) {
            await this.assertRunAuthorizedForHttp(
              run,
              environment,
              appId,
              expectedContractVersion,
              expectedAuthorizedAppShopId,
            );
            const fetchedPageNo = pageNo;
            const page = await this.client.fetchSettlementPage({
              credentials,
              acceptorCode: effectiveAppShopId,
              startDate: win.startDate,
              endDate: win.endDate,
              pageNo: fetchedPageNo,
              pageSize: runtime.pageSize,
              timeoutMs: runtime.httpTimeoutMs,
            });

            for (const rawItem of page.items) {
              settlementsReceived += 1;
              const normalized = this.normalizeSettlementItem(
                rawItem,
                run.externalStoreId,
                allowedShopIds,
              );
              const { data: upRes, error: upErr } = await this.db.rpc(
                'upsert_99food_financial_settlement',
                {
                  p_tenant_id: run.tenantId,
                  p_store_id: run.storeId,
                  p_connection_id: run.connectionId,
                  p_external_store_id: run.externalStoreId,
                  p_settlement: normalized,
                  p_run_id: run.id,
                  p_lease_token: run.leaseToken,
                },
              );
              if (upErr) mapRpcError(upErr);
              if (upRes?.created || upRes?.updated) settlementsUpserted += 1;
              if (upRes?.discrepancy) discrepancies += 1;
            }

            hasMore = page.hasMore;
            pageNo = page.nextPageNo;
            await this.checkpointRun(
              run.id,
              run.leaseToken,
              windowIdx + (hasMore ? 0 : 1),
              hasMore
                ? 'settlements'
                : windowIdx + 1 < windows.length
                  ? 'bill_detail'
                  : 'refresh_composition',
              hasMore ? pageNo : 1,
              runtime.leaseSeconds,
              {
                window: `${win.startDate}:${win.endDate}`,
                pageKey: `settlements:${windowIdx}:${fetchedPageNo}`,
                pageReceivedCount: page.items.length,
                deltaSettlementsReceived: settlementsReceived - savedSetReceived,
                deltaSettlementsUpserted: settlementsUpserted - savedSetUpserted,
                deltaDiscrepancies: discrepancies - savedDisc,
              },
            );
            savedSetReceived = settlementsReceived;
            savedSetUpserted = settlementsUpserted;
            savedDisc = discrepancies;
          }
          endpoint = 'bill_detail';
          pageNo = 1;
        }
      }

      const { data: compRes, error: compErr } = await this.db.rpc(
        'refresh_99food_settlement_compositions',
        {
          p_tenant_id: run.tenantId,
          p_store_id: run.storeId,
          p_connection_id: run.connectionId,
          p_run_id: run.id,
          p_lease_token: run.leaseToken,
        },
      );
      if (compErr) mapRpcError(compErr);
      discrepancies += Number(compRes?.discrepanciesDetected ?? 0);

      const { data: assocCount, error: assocErr } = await this.db.rpc(
        'associate_99food_financial_bill_orders',
        {
          p_tenant_id: run.tenantId,
          p_store_id: run.storeId,
          p_connection_id: run.connectionId,
          p_run_id: run.id,
          p_lease_token: run.leaseToken,
        },
      );
      if (assocErr) mapRpcError(assocErr);
      lateOrders = Number(assocCount ?? 0);

      const { data: completeRes, error: completeErr } = await this.db.rpc(
        'complete_99food_financial_sync_run',
        {
          p_run_id: run.id,
          p_lease_token: run.leaseToken,
          p_bill_received: Math.max(0, billReceived - savedBillReceived),
          p_bill_upserted: Math.max(0, billUpserted - savedBillUpserted),
          p_settlements_received: Math.max(0, settlementsReceived - savedSetReceived),
          p_settlements_upserted: Math.max(0, settlementsUpserted - savedSetUpserted),
          p_discrepancies: Math.max(0, discrepancies - savedDisc),
          p_late_orders: Math.max(0, lateOrders - savedLateOrders),
        },
      );

      if (completeErr) mapRpcError(completeErr);
      if (!completeRes?.ok || completeRes.status !== 'completed') {
        throw new ServiceUnavailableException(
          'Falha ao confirmar conclusão da sincronização financeira 99Food.',
        );
      }

      return { claimed: true, runId: run.id, status: 'completed' };
    } catch (error) {
      if (error instanceof Food99LeaseLostError) {
        this.logger.warn(`Execução ${run.id} interrompida por perda de lease: ${error.message}`);
        return { claimed: true, runId: run.id, status: 'lease_lost' };
      }

      const code =
        error instanceof Food99FinancialApiError || error instanceof Food99FinancialAuthError
          ? error.code
          : 'FINANCIAL_SYNC_FAILED';
      const retryable =
        error instanceof Food99FinancialApiError || error instanceof Food99FinancialAuthError
          ? error.retryable
          : true;
      const message = sanitizeFood99ErrorMessage(
        error instanceof Error
          ? error.message
          : 'Erro desconhecido na sincronização financeira 99Food.',
      );

      const retryDelaySeconds =
        error instanceof Food99FinancialApiError && error.retryAfterMs
          ? Math.max(10, Math.ceil(error.retryAfterMs / 1000))
          : Math.min(900, 30 * 2 ** Math.max(0, run.attemptCount - 1));

      this.logger.error({
        event: 'food99_financial_sync_run_failed',
        runId: run.id,
        connectionId: run.connectionId,
        storeId: run.storeId,
        triggerSource: run.triggerSource,
        attemptCount: run.attemptCount,
        maxAttempts: run.maxAttempts,
        errorCode: code,
        retryable,
        httpStatus:
          error instanceof Food99FinancialApiError
            ? error.statusCode ?? null
            : null,
        message,
      });

      const { data: failRes, error: failErr } = await this.db.rpc(
        'fail_99food_financial_sync_run',
        {
          p_run_id: run.id,
          p_lease_token: run.leaseToken,
          p_error_code: code,
          p_error_message: message,
          p_retryable: retryable,
          p_retry_delay_seconds: retryDelaySeconds,
          p_retry_target_status: runtime.workerEnabled ? 'pending' : 'failed',
        },
      );

      if (failErr) {
        if (
          String(failErr.message ?? '').includes('sync_run_lease_mismatch') ||
          String(failErr.message ?? '').includes('sync_run_lease_expired') ||
          String(failErr.message ?? '').includes('financial_authorization_revoked')
        ) {
          return { claimed: true, runId: run.id, status: 'lease_lost' };
        }
        throw new ServiceUnavailableException(
          `Falha ao registrar erro da sincronização financeira (${run.id}): ${failErr.message}`,
        );
      }
      if (!failRes?.ok) {
        throw new ServiceUnavailableException(
          `Resposta inválida de fail_99food_financial_sync_run para execução ${run.id}.`,
        );
      }

      return {
        claimed: true,
        runId: run.id,
        status: String(failRes.status),
      };
    }
  }

  private async checkpointRun(
    runId: string,
    leaseToken: string,
    windowIndex: number,
    endpoint: string,
    pageNo: number,
    leaseSeconds: number,
    checkpointState: Record<string, unknown> | null = null,
  ): Promise<void> {
    const { data, error } = await this.db.rpc('checkpoint_99food_financial_sync_run', {
      p_run_id: runId,
      p_lease_token: leaseToken,
      p_window_index: windowIndex,
      p_endpoint: endpoint,
      p_page_no: pageNo,
      p_lease_seconds: leaseSeconds,
      p_checkpoint_state: checkpointState,
    });
    if (error) mapRpcError(error);
    if (!data?.ok) {
      throw new ServiceUnavailableException('Falha ao gravar checkpoint financeiro 99Food.');
    }
  }

  private normalizeBillItem(
    raw: Record<string, unknown>,
    authorizedExternalStoreId: string,
    allowedShopIds: ReadonlySet<string> = new Set([authorizedExternalStoreId]),
  ): Record<string, unknown> | null {
    const orderType = Number(raw.orderType);
    if (!(NINE9FOOD_FINANCIAL_ORDER_TYPES as readonly number[]).includes(orderType)) {
      this.logger.warn(
        `Ignorando orderType desconhecido da 99Food Bill API: ${String(raw.orderType)}`,
      );
      return null;
    }

    const receivedShopId = String(raw.shopId ?? raw.shopID ?? '').trim();
    if (receivedShopId && !allowedShopIds.has(receivedShopId)) {
      throw new Food99FinancialApiError(
        'FINANCIAL_SHOP_IDENTITY_MISMATCH',
        `Bill Data recebido para loja divergente (${receivedShopId} != ${authorizedExternalStoreId}).`,
        false,
      );
    }

    const externalOrderId = String(raw.orderId ?? '').trim();
    const dayPaymentId = String(raw.dayPaymentID ?? raw.dayPaymentId ?? '').trim();
    if (!externalOrderId || !dayPaymentId) {
      throw new Food99FinancialApiError(
        'FINANCIAL_BILL_MISSING_KEYS',
        'Registro de Bill Data sem orderId ou dayPaymentID.',
        false,
      );
    }

    const orderAmountCents = parseFood99FinancialCents(raw.orderAmount);
    const settlementAmountCents = parseFood99FinancialCents(raw.settlementAmount);
    const commissionAmountCents = parseFood99FinancialCents(raw.commissionAmount);
    if (
      orderAmountCents === null ||
      settlementAmountCents === null ||
      commissionAmountCents === null
    ) {
      throw new Food99FinancialApiError(
        'FINANCIAL_BILL_MISSING_AMOUNTS',
        'Registro de Bill Data sem orderAmount, settlementAmount ou commissionAmount explícito.',
        false,
      );
    }

    const currency = String(raw.currency ?? 'BRL').trim().toUpperCase() || 'BRL';
    if (currency !== 'BRL') {
      throw new Food99FinancialApiError(
        'FINANCIAL_UNSUPPORTED_CURRENCY',
        `Moeda não suportada em Bill Data 99Food: ${currency}.`,
        false,
      );
    }

    const { tsString, isoAt } = parseBusinessTimestamp(raw.businessTime ?? raw.businessTs);
    const sanitized = sanitizeFood99FinancialPayload(raw) as Record<string, unknown>;
    return {
      externalOrderId,
      orderType,
      orderIndex:
        raw.orderIndex !== undefined && raw.orderIndex !== null ? String(raw.orderIndex) : null,
      deliveryType:
        raw.deliveryType !== undefined && raw.deliveryType !== null
          ? Number(raw.deliveryType)
          : null,
      businessTs: tsString,
      businessAt: isoAt,
      dayPaymentId,
      expectSettleDate: normalizeIsoDate(raw.expectSettleDate),
      currency,
      orderAmountCents,
      settlementAmountCents,
      commissionAmountCents,
      mealOriginalAmountCents: parseFood99FinancialCents(raw.mealOriginalAmount),
      shopDeliveryAmountCents: parseFood99FinancialCents(raw.shopDeliveryAmount),
      shopPreTipsCents: parseFood99FinancialCents(raw.shopPreTips),
      freeDeliveryOutcomeCents: parseFood99FinancialCents(raw.freeDeliveryOutcome),
      freeDeliverySubsidyCents: parseFood99FinancialCents(raw.freeDeliverySubsidy),
      commissionBaseAmountCents: parseFood99FinancialCents(raw.commissionBaseAmount),
      commissionSubsidyAmountCents: parseFood99FinancialCents(raw.commissionSubsidyAmount),
      b2pDeliveryAmountCents: parseFood99FinancialCents(raw.b2pDeliveryAmount),
      payCommissionAmountCents: parseFood99FinancialCents(raw.payCommissionAmount),
      minValueDifferenceAmountCents: parseFood99FinancialCents(raw.minValueDifferenceAmount),
      shopActivityOutcomeCents: parseFood99FinancialCents(raw.shopActivityOutcome) ?? 0,
      shopActivitySubsidyCents: parseFood99FinancialCents(raw.shopActivitySubsidy) ?? 0,
      mealLossDeductAmountCents: parseFood99FinancialCents(raw.mealLossDeductAmount),
      vatAmountCents: parseFood99FinancialCents(raw.vatAmount),
      merchantAppealAmountCents: parseFood99FinancialCents(raw.merchantAppealAmount),
      monthlyServicePriceCents: parseFood99FinancialCents(raw.monthlyServicePrice),
      gmvCents: parseFood99FinancialCents(raw.gmv),
      monthlyServiceBasePriceCents: parseFood99FinancialCents(raw.monthlyServiceBasePrice),
      externalStoreId: authorizedExternalStoreId,
      payloadSha256: computePayloadSha256(sanitized),
      rawPayloadSanitized: sanitized,
    };
  }

  private normalizeSettlementItem(
    raw: Record<string, unknown>,
    authorizedExternalStoreId: string,
    allowedShopIds: ReadonlySet<string> = new Set([authorizedExternalStoreId]),
  ): Record<string, unknown> {
    const weekPaymentId = String(raw.weekPaymentId ?? raw.weekPaymentID ?? '').trim();
    const shopId = String(raw.shopId ?? raw.shopID ?? '').trim();
    if (!weekPaymentId || !shopId) {
      throw new Food99FinancialApiError(
        'FINANCIAL_SETTLEMENT_MISSING_KEYS',
        'Registro de Settlement sem weekPaymentId ou shopId.',
        false,
      );
    }

    if (!allowedShopIds.has(shopId)) {
      throw new Food99FinancialApiError(
        'FINANCIAL_SHOP_IDENTITY_MISMATCH',
        `Settlement recebido para loja divergente (${shopId} != ${authorizedExternalStoreId}).`,
        false,
      );
    }

    const withdrawAmountCents = parseFood99FinancialCents(raw.withdrawAmount);
    if (withdrawAmountCents === null) {
      throw new Food99FinancialApiError(
        'FINANCIAL_SETTLEMENT_MISSING_AMOUNT',
        'Registro de Settlement sem withdrawAmount explícito.',
        false,
      );
    }

    const withdrawDate = normalizeIsoDate(raw.withdrawDate);
    const settleStartDate = normalizeIsoDate(raw.settleStartDate);
    const settleEndDate = normalizeIsoDate(raw.settleEndDate);
    if (!withdrawDate || !settleStartDate || !settleEndDate) {
      throw new Food99FinancialApiError(
        'FINANCIAL_SETTLEMENT_MISSING_DATES',
        'Registro de Settlement sem withdrawDate, settleStartDate ou settleEndDate válido.',
        false,
      );
    }

    const currency = String(raw.currency ?? 'BRL').trim().toUpperCase() || 'BRL';
    if (currency !== 'BRL') {
      throw new Food99FinancialApiError(
        'FINANCIAL_UNSUPPORTED_CURRENCY',
        `Moeda não suportada em Settlement 99Food: ${currency}.`,
        false,
      );
    }

    const dayPaymentIds = Array.isArray(raw.dayPaymentIDList)
      ? Array.from(new Set(raw.dayPaymentIDList.map((d) => String(d).trim()).filter(Boolean)))
      : [];

    const sanitized = sanitizeFood99FinancialPayload(raw) as Record<string, unknown>;
    return {
      weekPaymentId,
      shopId,
      withdrawAmountCents,
      withdrawDate,
      settleStartDate,
      settleEndDate,
      currency,
      liabilityParty: String(raw.liability ?? raw.liabilityParty ?? '99Food'),
      payeeCnpj: raw.payeeCnpj ? String(raw.payeeCnpj) : null,
      payerCnpj: raw.payerCnpj ? String(raw.payerCnpj) : raw.payerCNpj ? String(raw.payerCNpj) : null,
      cnpjWithdrawAmountCents: parseFood99FinancialCents(raw.cnpjWithdrawAmount),
      cercAmountCents: parseFood99FinancialCents(raw.cercAmount),
      dayPaymentIds,
      payloadSha256: computePayloadSha256(sanitized),
      rawPayloadSanitized: sanitized,
    };
  }

  async getReconciliation(
    tenantId: string,
    storeId: string,
    query: Nine9FoodFinancialListQuery,
  ): Promise<Nine9FoodFinancialReconciliationResponse> {
    const runtime = getNine9FoodFinancialRuntimeConfig();
    const limit = query.limit ?? 50;
    const offset = query.offset ?? 0;
    const settlementLimit = query.settlementLimit ?? 50;
    const settlementOffset = query.settlementOffset ?? 0;
    const storeTimezone = await this.getStoreTimezone(tenantId, storeId);
    const startTs = query.startDate ? localBoundaryToUtcIso(query.startDate, false, storeTimezone) : null;
    const endTs = query.endDate ? localBoundaryToUtcIso(query.endDate, true, storeTimezone) : null;

    let settleQuery = this.db
      .from('marketplace_financial_settlements')
      .select('*', { count: 'exact' })
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('provider', '99food')
      .order('withdraw_date', { ascending: false })
      .range(settlementOffset, settlementOffset + settlementLimit - 1);

    if (query.connectionId) {
      settleQuery = settleQuery.eq('connection_id', query.connectionId);
    }
    if (query.discrepancyOnly) {
      settleQuery = settleQuery.or(
        'has_composition_discrepancy.eq.true,provider_status.eq.reconciliation_discrepancy',
      );
    }
    const settlementScope = query.settlementDateScope ?? 'either';
    if (query.startDate || query.endDate) {
      if (settlementScope === 'withdraw_date') {
        if (query.startDate) settleQuery = settleQuery.gte('withdraw_date', query.startDate);
        if (query.endDate) settleQuery = settleQuery.lte('withdraw_date', query.endDate);
      } else if (settlementScope === 'settlement_window') {
        if (query.startDate) settleQuery = settleQuery.gte('settle_end_date', query.startDate);
        if (query.endDate) settleQuery = settleQuery.lte('settle_start_date', query.endDate);
      } else {
        const wParts: string[] = [];
        const sParts: string[] = [];
        if (query.startDate) {
          wParts.push(`withdraw_date.gte.${query.startDate}`);
          sParts.push(`settle_end_date.gte.${query.startDate}`);
        }
        if (query.endDate) {
          wParts.push(`withdraw_date.lte.${query.endDate}`);
          sParts.push(`settle_start_date.lte.${query.endDate}`);
        }
        const wExpr = wParts.length > 1 ? `and(${wParts.join(',')})` : wParts[0];
        const sExpr = sParts.length > 1 ? `and(${sParts.join(',')})` : sParts[0];
        settleQuery = settleQuery.or(`${wExpr},${sExpr}`);
      }
    }

    const { data: settleRows, count: settleTotalCount, error: settleErr } = await settleQuery;
    if (settleErr) {
      throw new ServiceUnavailableException(`Erro ao consultar repasses 99Food: ${settleErr.message}`);
    }

    const settlementsRaw = Array.isArray(settleRows) ? settleRows : [];
    const settlementIds = settlementsRaw.map((s) => String(s.id));
    const dayIdsBySettlement = new Map<string, string[]>();
    const confirmationBySettlement = new Map<string, Nine9FoodFinancialSettlementConfirmationDto>();

    if (settlementIds.length > 0) {
      const [{ data: dayRows }, { data: confRows }] = await Promise.all([
        this.db
          .from('marketplace_financial_settlement_day_payments')
          .select('settlement_id,day_payment_id')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .in('settlement_id', settlementIds),
        this.db
          .from('marketplace_financial_settlement_confirmations')
          .select('id,settlement_id,bank_account_id,confirmed_amount_cents,confirmed_date,currency,bank_reference,notes,status,provider_amount_at_confirm_cents,provider_date_at_confirm,divergence_details,confirmed_at,finance_bank_accounts(name)')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .in('settlement_id', settlementIds),
      ]);

      for (const row of dayRows ?? []) {
        const sid = String(row.settlement_id);
        const list = dayIdsBySettlement.get(sid) ?? [];
        list.push(String(row.day_payment_id));
        dayIdsBySettlement.set(sid, list);
      }

      for (const c of confRows ?? []) {
        const bankAcc: any = Array.isArray((c as any).finance_bank_accounts)
          ? (c as any).finance_bank_accounts[0]
          : (c as any).finance_bank_accounts;
        confirmationBySettlement.set(String(c.settlement_id), {
          id: String(c.id),
          settlementId: String(c.settlement_id),
          bankAccountId: String(c.bank_account_id),
          bankAccountName: String(bankAcc?.name ?? 'Conta bancária'),
          confirmedAmountCents: Number(c.confirmed_amount_cents),
          confirmedDate: String(c.confirmed_date),
          currency: String(c.currency ?? 'BRL'),
          bankReference: String(c.bank_reference),
          notes: c.notes ? String(c.notes) : null,
          status: c.status === 'post_confirm_divergence' ? 'post_confirm_divergence' : 'confirmed',
          providerAmountAtConfirmCents: Number(c.provider_amount_at_confirm_cents),
          providerDateAtConfirm: String(c.provider_date_at_confirm),
          divergenceDetails:
            c.divergence_details && typeof c.divergence_details === 'object'
              ? (c.divergence_details as Record<string, unknown>)
              : null,
          confirmedAt: String(c.confirmed_at),
        });
      }
    }

    let billQuery = this.db
      .from('marketplace_financial_bill_entries')
      .select('*', { count: 'exact' })
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('provider', '99food')
      .order('business_at', { ascending: false, nullsFirst: false })
      .range(offset, offset + limit - 1);

    if (query.connectionId) {
      billQuery = billQuery.eq('connection_id', query.connectionId);
    }
    if (query.orderType !== undefined) {
      billQuery = billQuery.eq('order_type', query.orderType);
    }
    if (query.linkedOnly) {
      billQuery = billQuery.not('order_id', 'is', null);
    } else if (query.unlinkedOnly) {
      billQuery = billQuery.is('order_id', null);
    }
    if (startTs) {
      billQuery = billQuery.gte('business_at', startTs);
    }
    if (endTs) {
      billQuery = billQuery.lte('business_at', endTs);
    }

    const { data: billRows, count: billTotalCount, error: billErr } = await billQuery;
    if (billErr) {
      throw new ServiceUnavailableException(
        `Erro ao consultar lançamentos 99Food: ${billErr.message}`,
      );
    }

    const bills = Array.isArray(billRows) ? billRows : [];
    const settlements = settlementsRaw.map((row) =>
      toSettlementDto(
        row,
        dayIdsBySettlement.get(String(row.id)) ?? [],
        confirmationBySettlement.get(String(row.id)) ?? null,
      ),
    );

    const linkStatusFilter = query.linkedOnly
      ? 'linked'
      : query.unlinkedOnly
        ? 'unlinked'
        : 'all';

    let rpcSummary: Record<string, unknown> | null = null;
    try {
      const { data: sumData, error: sumErr } = await this.db.rpc(
        'get_99food_financial_reconciliation_summary',
        {
          p_tenant_id: tenantId,
          p_store_id: storeId,
          p_connection_id: query.connectionId ?? null,
          p_start_ts: startTs,
          p_end_ts: endTs,
          p_order_type: query.orderType ?? null,
          p_link_status: linkStatusFilter,
          p_start_date: query.startDate ?? null,
          p_end_date: query.endDate ?? null,
          p_discrepancy_only: Boolean(query.discrepancyOnly),
          p_settlement_date_scope: settlementScope,
        },
      );
      if (!sumErr && sumData && typeof sumData === 'object') {
        rpcSummary = sumData as Record<string, unknown>;
      }
    } catch {
      rpcSummary = null;
    }

    const confirmedBankCents = rpcSummary
      ? Number(rpcSummary.confirmedBankAmountCents ?? 0)
      : settlements.reduce((acc, s) => acc + Number(s.bankConfirmation?.confirmedAmountCents ?? 0), 0);
    const confirmedSettlementCount = rpcSummary
      ? Number(rpcSummary.confirmedSettlementCount ?? 0)
      : settlements.filter((s) => s.bankConfirmed).length;

    return {
      featureEnabled: runtime.featureEnabled,
      autoSyncEnabled: runtime.autoSyncEnabled,
      storeTimezone,
      bankConfirmed: confirmedSettlementCount > 0,
      bankEvidenceRequired: true,
      summary: {
        billEntryCount: rpcSummary
          ? Number(rpcSummary.totalBillsCount ?? billTotalCount ?? bills.length)
          : Number(billTotalCount ?? bills.length),
        linkedOrderCount: rpcSummary
          ? Number(rpcSummary.linkedOrderCount ?? 0)
          : bills.filter((b) => Boolean(b.order_id)).length,
        unlinkedOrderCount: rpcSummary
          ? Number(rpcSummary.unlinkedOrderCount ?? 0)
          : bills.filter((b) => !b.order_id).length,
        nonOrderExpenseCount: rpcSummary
          ? Number(rpcSummary.nonOrderExpenseCount ?? 0)
          : bills.filter((b) => Number(b.order_type) === 5).length,
        grossSalesCents: rpcSummary
          ? Number(rpcSummary.grossSalesCents ?? 0)
          : bills
              .filter((b) => Number(b.order_type) === 1)
              .reduce((acc, b) => acc + Number(b.gmv_cents ?? b.order_amount_cents ?? 0), 0),
        grossOrderAmountCents: rpcSummary
          ? Number(rpcSummary.grossOrderAmountCents ?? 0)
          : bills.reduce((acc, b) => acc + Number(b.order_amount_cents ?? 0), 0),
        discountsAndSubsidiesCents: rpcSummary
          ? Number(rpcSummary.discountsAndSubsidiesCents ?? 0)
          : bills.reduce(
              (acc, b) =>
                acc +
                Number(b.shop_activity_outcome_cents ?? 0) +
                Number(b.shop_activity_subsidy_cents ?? 0) +
                Number(b.free_delivery_outcome_cents ?? 0) +
                Number(b.free_delivery_subsidy_cents ?? 0) +
                Number(b.commission_subsidy_amount_cents ?? 0),
              0,
            ),
        refundsAndAdjustmentsCents: rpcSummary
          ? Number(rpcSummary.refundsAndAdjustmentsCents ?? 0)
          : bills
              .filter((b) => [2, 3, 4, 8, 9].includes(Number(b.order_type)))
              .reduce((acc, b) => acc + Number(b.settlement_amount_cents ?? 0), 0),
        apiReceivablesCents: rpcSummary
          ? Number(rpcSummary.apiReceivablesCents ?? 0)
          : bills.reduce((acc, b) => acc + Number(b.settlement_amount_cents ?? 0), 0),
        apiSettlementNetCents: rpcSummary
          ? Number(rpcSummary.apiSettlementNetCents ?? 0)
          : bills.reduce((acc, b) => acc + Number(b.settlement_amount_cents ?? 0), 0),
        apiCommissionCents: rpcSummary
          ? Number(rpcSummary.apiCommissionCents ?? 0)
          : bills.reduce((acc, b) => acc + Number(b.commission_amount_cents ?? 0), 0),
        settlementCount: rpcSummary
          ? Number(rpcSummary.settlementsTotalCount ?? settleTotalCount ?? settlements.length)
          : Number(settleTotalCount ?? settlements.length),
        processedByProviderCents: rpcSummary
          ? Number(rpcSummary.settlementsTotalWithdrawCents ?? 0)
          : settlements.reduce((acc, s) => acc + s.withdrawAmountCents, 0),
        confirmedSettlementCount,
        confirmedBankCents,
        pendingConfirmationWithdrawCents: rpcSummary
          ? Number(rpcSummary.pendingConfirmationWithdrawCents ?? 0)
          : settlements
              .filter((s) => !s.bankConfirmed)
              .reduce((acc, s) => acc + s.withdrawAmountCents, 0),
        discrepancyCount: rpcSummary
          ? Number(rpcSummary.settlementsDiscrepancyCount ?? 0)
          : settlements.filter(
              (s) => s.hasCompositionDiscrepancy || s.providerStatus === 'reconciliation_discrepancy',
            ).length,
      },
      settlements,
      totalSettlements: rpcSummary
        ? Number(rpcSummary.settlementsTotalCount ?? settleTotalCount ?? settlements.length)
        : Number(settleTotalCount ?? settlements.length),
      settlementLimit,
      settlementOffset,
      billEntries: bills.map(toBillEntryDto),
      totalBillEntries: Number(billTotalCount ?? bills.length),
      limit,
      offset,
    };
  }

  async getBillRevisions(
    tenantId: string,
    storeId: string,
    billId: string,
  ): Promise<Nine9FoodFinancialBillRevisionDto[]> {
    const { data: bill, error: billErr } = await this.db
      .from('marketplace_financial_bill_entries')
      .select('id')
      .eq('id', billId)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .maybeSingle();

    if (billErr) {
      throw new ServiceUnavailableException(`Erro ao consultar lançamento 99Food: ${billErr.message}`);
    }
    if (!bill) {
      throw new NotFoundException('Lançamento financeiro 99Food não encontrado para esta loja.');
    }

    const { data, error } = await this.db
      .from('marketplace_financial_bill_revisions')
      .select(
        'id,bill_entry_id,revision,previous_settlement_amount_cents,new_settlement_amount_cents,previous_payload_sha256,new_payload_sha256,previous_snapshot,next_snapshot,sync_run_id,recorded_at',
      )
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('bill_entry_id', billId)
      .order('revision', { ascending: false });

    if (error) {
      throw new ServiceUnavailableException(`Erro ao consultar histórico de revisões: ${error.message}`);
    }

    return (data ?? []).map((row: any) => ({
      id: String(row.id),
      billEntryId: String(row.bill_entry_id),
      revision: Number(row.revision),
      previousSettlementAmountCents:
        row.previous_settlement_amount_cents !== null && row.previous_settlement_amount_cents !== undefined
          ? Number(row.previous_settlement_amount_cents)
          : null,
      newSettlementAmountCents: Number(row.new_settlement_amount_cents),
      previousPayloadSha256: row.previous_payload_sha256 ? String(row.previous_payload_sha256) : null,
      newPayloadSha256: String(row.new_payload_sha256),
      previousSnapshot: (row.previous_snapshot as Record<string, unknown> | null) ?? null,
      nextSnapshot: (row.next_snapshot as Record<string, unknown> | null) ?? null,
      syncRunId: row.sync_run_id ? String(row.sync_run_id) : null,
      recordedAt: String(row.recorded_at),
    }));
  }

  async getSettlementDetail(
    tenantId: string,
    storeId: string,
    settlementId: string,
  ): Promise<Nine9FoodFinancialSettlementDetailDto> {
    const { data: settleRow, error } = await this.db
      .from('marketplace_financial_settlements')
      .select('*')
      .eq('id', settlementId)
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('provider', '99food')
      .maybeSingle();

    if (error) {
      throw new ServiceUnavailableException(
        `Erro ao consultar detalhe do repasse 99Food: ${error.message}`,
      );
    }
    if (!settleRow) {
      throw new NotFoundException('Repasse financeiro 99Food não encontrado para esta loja.');
    }

    const [{ data: dayRows }, { data: revRows }, { data: confRow }, { data: auditRows }] =
      await Promise.all([
        this.db
          .from('marketplace_financial_settlement_day_payments')
          .select('day_payment_id')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .eq('settlement_id', settlementId),
        this.db
          .from('marketplace_financial_settlement_revisions')
          .select(
            'id,settlement_id,revision,previous_withdraw_amount_cents,new_withdraw_amount_cents,previous_withdraw_date,new_withdraw_date,previous_currency,new_currency,previous_payload_sha256,new_payload_sha256,previous_snapshot,next_snapshot,sync_run_id,recorded_at',
          )
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .eq('settlement_id', settlementId)
          .order('revision', { ascending: false }),
        this.db
          .from('marketplace_financial_settlement_confirmations')
          .select('id,settlement_id,bank_account_id,confirmed_amount_cents,confirmed_date,currency,bank_reference,notes,status,provider_amount_at_confirm_cents,provider_date_at_confirm,divergence_details,confirmed_at,finance_bank_accounts(name)')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .eq('settlement_id', settlementId)
          .maybeSingle(),
        this.db
          .from('marketplace_financial_settlement_confirmation_audits')
          .select('id,action,actor_user_id,payload_json,created_at')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .eq('settlement_id', settlementId)
          .order('created_at', { ascending: false }),
      ]);

    const dayPaymentIds = (dayRows ?? []).map((d) => String(d.day_payment_id));
    let billEntries: Nine9FoodFinancialBillEntryDto[] = [];

    if (dayPaymentIds.length > 0) {
      const { data: billRows } = await this.db
        .from('marketplace_financial_bill_entries')
        .select('*')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('connection_id', settleRow.connection_id)
        .eq('provider', '99food')
        .in('day_payment_id', dayPaymentIds)
        .order('business_at', { ascending: false, nullsFirst: false });

      billEntries = (billRows ?? []).map(toBillEntryDto);
    }

    const confBankAcc: any = confRow
      ? Array.isArray((confRow as any).finance_bank_accounts)
        ? (confRow as any).finance_bank_accounts[0]
        : (confRow as any).finance_bank_accounts
      : null;

    const bankConfirmation: Nine9FoodFinancialSettlementConfirmationDto | null = confRow
      ? {
          id: String(confRow.id),
          settlementId: String(confRow.settlement_id),
          bankAccountId: String(confRow.bank_account_id),
          bankAccountName: String(confBankAcc?.name ?? 'Conta bancária'),
          confirmedAmountCents: Number(confRow.confirmed_amount_cents),
          confirmedDate: String(confRow.confirmed_date),
          currency: String(confRow.currency ?? 'BRL'),
          bankReference: String(confRow.bank_reference),
          notes: confRow.notes ? String(confRow.notes) : null,
          status: confRow.status === 'post_confirm_divergence' ? 'post_confirm_divergence' : 'confirmed',
          providerAmountAtConfirmCents: Number(confRow.provider_amount_at_confirm_cents),
          providerDateAtConfirm: String(confRow.provider_date_at_confirm),
          divergenceDetails:
            confRow.divergence_details && typeof confRow.divergence_details === 'object'
              ? (confRow.divergence_details as Record<string, unknown>)
              : null,
          confirmedAt: String(confRow.confirmed_at),
        }
      : null;

    const revisions: Nine9FoodFinancialSettlementRevisionDto[] = (revRows ?? []).map((r: any) => ({
      id: String(r.id),
      settlementId: String(r.settlement_id),
      revision: Number(r.revision),
      previousWithdrawAmountCents: optionalNum(r.previous_withdraw_amount_cents),
      newWithdrawAmountCents: Number(r.new_withdraw_amount_cents),
      previousWithdrawDate: r.previous_withdraw_date ? String(r.previous_withdraw_date) : null,
      newWithdrawDate: String(r.new_withdraw_date),
      previousCurrency: r.previous_currency ? String(r.previous_currency) : null,
      newCurrency: String(r.new_currency),
      previousPayloadSha256: r.previous_payload_sha256 ? String(r.previous_payload_sha256) : null,
      newPayloadSha256: String(r.new_payload_sha256),
      previousSnapshot: (r.previous_snapshot as Record<string, unknown> | null) ?? null,
      nextSnapshot: (r.next_snapshot as Record<string, unknown>) ?? {},
      syncRunId: r.sync_run_id ? String(r.sync_run_id) : null,
      recordedAt: String(r.recorded_at),
    }));

    return {
      settlement: toSettlementDto(settleRow, dayPaymentIds, bankConfirmation),
      dayPaymentIds,
      billEntries,
      revisions,
      confirmationAudits: (auditRows ?? []).map((a: any) => ({
        id: String(a.id),
        action: String(a.action),
        actorUserId: a.actor_user_id ? String(a.actor_user_id) : null,
        payloadJson: (a.payload_json as Record<string, unknown>) ?? {},
        createdAt: String(a.created_at),
      })),
      bankEvidenceRequired: true,
    };
  }

  async listBankAccounts(tenantId: string, storeId: string): Promise<Nine9FoodBankAccountDto[]> {
    const { data, error } = await this.db
      .from('finance_bank_accounts')
      .select('id,tenant_id,store_id,name,bank_code,branch_masked,account_masked,account_type,active,created_at')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .order('active', { ascending: false })
      .order('name', { ascending: true });

    if (error) {
      throw new ServiceUnavailableException(`Erro ao listar contas bancárias: ${error.message}`);
    }

    return (data ?? []).map((row: any) => ({
      id: String(row.id),
      tenantId: String(row.tenant_id),
      storeId: String(row.store_id),
      name: String(row.name),
      bankCode: row.bank_code ? String(row.bank_code) : null,
      branchMasked: row.branch_masked ? String(row.branch_masked) : null,
      accountMasked: String(row.account_masked),
      accountType: row.account_type,
      active: Boolean(row.active),
      createdAt: String(row.created_at),
    }));
  }

  async createBankAccount(
    tenantId: string,
    storeId: string,
    actorId: string,
    input: CreateNine9FoodBankAccountInput,
  ): Promise<Nine9FoodBankAccountDto> {
    const { data, error } = await this.db
      .from('finance_bank_accounts')
      .insert({
        tenant_id: tenantId,
        store_id: storeId,
        name: input.name.trim(),
        bank_code: input.bankCode?.trim() || null,
        branch_masked: input.branchMasked?.trim() || null,
        account_masked: input.accountMasked.trim(),
        account_type: input.accountType,
        active: true,
        created_by_user_id: actorId,
      })
      .select('id,tenant_id,store_id,name,bank_code,branch_masked,account_masked,account_type,active,created_at')
      .single();

    if (error) {
      if (String(error.code) === '23505') {
        throw new ConflictException('Já existe uma conta bancária cadastrada com este nome nesta loja.');
      }
      throw new ServiceUnavailableException(`Erro ao cadastrar conta bancária: ${error.message}`);
    }

    return {
      id: String(data.id),
      tenantId: String(data.tenant_id),
      storeId: String(data.store_id),
      name: String(data.name),
      bankCode: data.bank_code ? String(data.bank_code) : null,
      branchMasked: data.branch_masked ? String(data.branch_masked) : null,
      accountMasked: String(data.account_masked),
      accountType: data.account_type,
      active: Boolean(data.active),
      createdAt: String(data.created_at),
    };
  }

  async confirmSettlementBankReceipt(
    tenantId: string,
    storeId: string,
    settlementId: string,
    actorId: string,
    input: ConfirmNine9FoodSettlementBankInput,
    headerIdempotencyKey?: string,
  ) {
    const idempotencyKey = headerIdempotencyKey?.trim() || input.idempotencyKey;
    if (!idempotencyKey || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
      throw new BadRequestException(
        'Chave de idempotência UUID obrigatória (header x-idempotency-key ou campo idempotencyKey).',
      );
    }

    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          settlementId,
          bankAccountId: input.bankAccountId,
          confirmedAmountCents: input.confirmedAmountCents,
          confirmedDate: input.confirmedDate,
          bankReference: input.bankReference.trim(),
          notes: input.notes?.trim() || null,
        }),
      )
      .digest('hex');

    const { data, error } = await this.db.rpc('confirm_99food_settlement_bank_receipt', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_settlement_id: settlementId,
      p_bank_account_id: input.bankAccountId,
      p_confirmed_amount_cents: input.confirmedAmountCents,
      p_confirmed_date: input.confirmedDate,
      p_bank_reference: input.bankReference.trim(),
      p_notes: input.notes?.trim() || null,
      p_actor_user_id: actorId,
      p_idempotency_key: idempotencyKey,
      p_request_hash: requestHash,
    });

    if (error) {
      const msg = String(error.message ?? '');
      if (msg.includes('settlement_not_found') || error.code === 'P0002') {
        throw new NotFoundException('Repasse financeiro 99Food não encontrado para esta loja.');
      }
      if (msg.includes('bank_account_not_found_or_inactive')) {
        throw new BadRequestException('Conta bancária selecionada não encontrada ou inativa nesta loja.');
      }
      if (msg.includes('settlement_already_confirmed')) {
        throw new ConflictException('Este repasse já possui confirmação bancária registrada.');
      }
      if (msg.includes('settlement_has_provider_discrepancy')) {
        throw new ConflictException('Repasse com divergência do provedor exige revisão antes da confirmação bancária.');
      }
      if (msg.includes('idempotency_key_mismatch')) {
        throw new BadRequestException('Chave de idempotência reutilizada com dados divergentes.');
      }
      if (msg.includes('bank_reference_required') || error.code === '22023') {
        throw new BadRequestException('Dados obrigatórios de confirmação bancária inválidos.');
      }
      throw new ServiceUnavailableException(`Erro ao confirmar repasse no banco: ${msg}`);
    }

    // Fail-closed: liquida recebível apenas se flag global E política da loja estiverem explicitamente habilitadas
    if (process.env.FINANCE_LEDGER_POSTING_ENABLED === 'true' && input.confirmedAmountCents > 0) {
      const { data: policyRow, error: policyErr } = await this.db
        .from('finance_ledger_rollout_policies')
        .select('ledger_posting_enabled')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .maybeSingle();

      if (policyErr) {
        throw new ServiceUnavailableException(
          `Falha ao verificar política de rollout do ledger: ${policyErr.message}`,
        );
      }

      if (policyRow?.ledger_posting_enabled === true) {
        const { data: settlementRow } = await this.db
          .from('marketplace_financial_settlements')
          .select('id, connection_id, provider')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .eq('id', settlementId)
          .maybeSingle();

        const { data: rules } = await this.db
          .from('finance_receipt_routing_rules')
          .select('*, finance_bank_accounts!inner(id, canonical_type, provider_code, active)')
          .eq('tenant_id', tenantId)
          .eq('store_id', storeId)
          .eq('active', true)
          .order('priority', { ascending: true });

        const matchedRule = (rules ?? []).find((r: any) => {
          const acc = Array.isArray(r.finance_bank_accounts)
            ? r.finance_bank_accounts[0]
            : r.finance_bank_accounts;
          if (!acc || acc.active !== true || acc.canonical_type !== 'marketplace_receivable') {
            return false;
          }
          if (acc.provider_code && acc.provider_code !== '99food') {
            return false;
          }
          const chOk = r.sales_channel === '99food' || r.sales_channel === 'all';
          const provOk = !r.provider_code || r.provider_code === '99food';
          const connOk =
            !r.connection_id ||
            (settlementRow?.connection_id && r.connection_id === settlementRow.connection_id);
          const respOk = r.collection_responsibility === 'marketplace' || r.collection_responsibility === 'all';
          const modOk = r.receipt_modality === 'settlement' || r.receipt_modality === 'all';
          return chOk && provOk && connOk && respOk && modOk;
        });

        const matchedAcc = matchedRule
          ? Array.isArray(matchedRule.finance_bank_accounts)
            ? matchedRule.finance_bank_accounts[0]
            : matchedRule.finance_bank_accounts
          : null;

        const semanticKey = `mkt_confirm:${settlementId}`;
        if (!matchedAcc?.id) {
          const { error: issueErr } = await this.db.from('finance_routing_issues').upsert(
            {
              tenant_id: tenantId,
              store_id: storeId,
              origin_domain: 'marketplace_settlement_confirmation',
              origin_entity_id: settlementId,
              sales_channel: '99food',
              payment_method: 'bank_transfer',
              provider_code: '99food',
              amount_cents: input.confirmedAmountCents,
              reason_code: 'NO_ROUTING_RULE',
              reason_message:
                'Nenhuma regra ativa de roteamento aponta para uma conta de recebíveis 99Food válida para liquidar este repasse.',
              status: 'open',
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'tenant_id,store_id,origin_domain,origin_entity_id' },
          );
          if (issueErr) {
            throw new ServiceUnavailableException(
              `Falha ao registrar pendência de roteamento da outbox: ${issueErr.message}`,
            );
          }
          const { error: outboxBlockedErr } = await this.db.from('finance_ledger_outbox').upsert(
            {
              tenant_id: tenantId,
              store_id: storeId,
              semantic_key: semanticKey,
              idempotency_key: idempotencyKey,
              entry_kind: 'settlement_liquidation',
              origin_domain: 'marketplace_settlement_confirmation',
              origin_entity_id: settlementId,
              status: 'failed_blocked',
              last_error: 'NO_ROUTING_RULE: conta de recebíveis 99Food não roteada.',
              payload_json: {
                settlementId,
                bankAccountId: input.bankAccountId,
                confirmedAmountCents: input.confirmedAmountCents,
                confirmedDate: input.confirmedDate,
              },
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'tenant_id,store_id,semantic_key' },
          );
          if (outboxBlockedErr) {
            throw new ServiceUnavailableException(
              `Falha ao registrar bloqueio na outbox durável: ${outboxBlockedErr.message}`,
            );
          }
        } else {
          const outboxPayload = {
            p_tenant_id: tenantId,
            p_store_id: storeId,
            p_entry_kind: 'settlement_liquidation',
            p_origin_domain: 'marketplace_settlement_confirmation',
            p_origin_entity_id: settlementId,
            p_from_account_id: matchedAcc.id,
            p_to_account_id: input.bankAccountId,
            p_amount_cents: input.confirmedAmountCents,
            p_competence_date: input.confirmedDate,
            p_effective_date: input.confirmedDate,
            p_reason: `Liquidação bancária repasse 99Food (${input.bankReference.trim()})`,
            p_reference: input.bankReference.trim(),
            p_idempotency_key: idempotencyKey,
            p_request_hash: requestHash,
            p_actor_user_id: actorId,
            p_entries: [
              {
                accountId: matchedAcc.id,
                entrySide: 'credit',
                amountCents: input.confirmedAmountCents,
                balanceBucket: 'projected',
                isRevenueImpact: false,
                isExpenseImpact: false,
              },
              {
                accountId: input.bankAccountId,
                entrySide: 'debit',
                amountCents: input.confirmedAmountCents,
                balanceBucket: 'available',
                isRevenueImpact: false,
                isExpenseImpact: false,
              },
            ],
            p_reversal_of_id: null,
            p_semantic_key: semanticKey,
            p_allow_negative_balance: false,
          };

          const { error: outboxUpsertErr } = await this.db.from('finance_ledger_outbox').upsert(
            {
              tenant_id: tenantId,
              store_id: storeId,
              semantic_key: semanticKey,
              idempotency_key: idempotencyKey,
              entry_kind: 'settlement_liquidation',
              origin_domain: 'marketplace_settlement_confirmation',
              origin_entity_id: settlementId,
              status: 'pending',
              payload_json: outboxPayload,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'tenant_id,store_id,semantic_key' },
          );
          if (outboxUpsertErr) {
            throw new ServiceUnavailableException(
              `Falha ao persistir outbox durável de liquidação: ${outboxUpsertErr.message}`,
            );
          }

          const { data: ledRes, error: ledErr } = await this.db.rpc(
            'post_finance_ledger_transaction',
            outboxPayload,
          );
          if (ledErr) {
            const { error: outboxFailUpdErr } = await this.db
              .from('finance_ledger_outbox')
              .update({
                status: 'pending',
                attempts: 1,
                last_error: String(ledErr.message ?? '').slice(0, 500),
                updated_at: new Date().toISOString(),
              })
              .eq('tenant_id', tenantId)
              .eq('store_id', storeId)
              .eq('semantic_key', semanticKey);

            if (outboxFailUpdErr) {
              throw new ServiceUnavailableException(
                `Falha ao liquidar recebível e atualizar erro na outbox: ${ledErr.message} / ${outboxFailUpdErr.message}`,
              );
            }

            throw new ServiceUnavailableException(
              `Confirmação bancária registrada na outbox durável, mas falha ao liquidar recebível no ledger: ${ledErr.message}`,
            );
          }

          const { error: outboxPostedErr } = await this.db
            .from('finance_ledger_outbox')
            .update({
              status: 'posted',
              ledger_transaction_id: (ledRes as any)?.transactionId ?? null,
              last_error: null,
              updated_at: new Date().toISOString(),
            })
            .eq('tenant_id', tenantId)
            .eq('store_id', storeId)
            .eq('semantic_key', semanticKey);
          if (outboxPostedErr) {
            throw new ServiceUnavailableException(
              `Liquidação postada no ledger, mas falha ao marcar outbox como posted: ${outboxPostedErr.message}`,
            );
          }
        }
      }
    }

    return data;
  }

  async getApiVsXlsxComparison(
    tenantId: string,
    storeId: string,
    query: Nine9FoodApiVsXlsxComparisonQuery,
  ): Promise<Nine9FoodApiVsXlsxComparisonResponse> {
    const storeTimezone = await this.getStoreTimezone(tenantId, storeId);
    const startTs = query.startDate ? localBoundaryToUtcIso(query.startDate, false, storeTimezone) : null;
    const endTs = query.endDate ? localBoundaryToUtcIso(query.endDate, true, storeTimezone) : null;
    const limit = query.limit ?? 50;
    const offset = query.offset ?? 0;

    const { data, error } = await this.db.rpc('get_99food_api_vs_xlsx_comparison', {
      p_tenant_id: tenantId,
      p_store_id: storeId,
      p_connection_id: query.connectionId ?? null,
      p_start_ts: startTs,
      p_end_ts: endTs,
      p_start_date: query.startDate ?? null,
      p_end_date: query.endDate ?? null,
      p_limit: limit,
      p_offset: offset,
    });

    if (error) {
      throw new ServiceUnavailableException(`Erro ao gerar comparativo API × Planilha XLSX: ${error.message}`);
    }

    return {
      storeTimezone,
      summary: (data?.summary as any) ?? {
        totalCount: 0,
        matchedCount: 0,
        monetaryDivergenceCount: 0,
        apiOnlyCount: 0,
        xlsxOnlyCount: 0,
        unlinkedOrderCount: 0,
        revisedApiOrdersCount: 0,
        totalApiNetCents: 0,
        totalXlsxNetCents: 0,
        totalDeltaCents: 0,
        xlsxStatementsCount: 0,
        incompleteXlsxPeriod: true,
      },
      items: Array.isArray(data?.items) ? (data.items as any) : [],
      limit: Number(data?.limit ?? limit),
      offset: Number(data?.offset ?? offset),
    };
  }

  async listSyncRuns(
    tenantId: string,
    storeId: string,
    limit = 20,
  ): Promise<Nine9FoodFinancialSyncRunDto[]> {
    const bounded = Math.min(Math.max(limit, 1), 100);
    const { data, error } = await this.db
      .from('marketplace_financial_sync_runs')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('provider', '99food')
      .order('created_at', { ascending: false })
      .limit(bounded);

    if (error) {
      throw new ServiceUnavailableException(
        `Erro ao listar execuções financeiras 99Food: ${error.message}`,
      );
    }
    return (data ?? []).map(toSyncRunDto);
  }
}

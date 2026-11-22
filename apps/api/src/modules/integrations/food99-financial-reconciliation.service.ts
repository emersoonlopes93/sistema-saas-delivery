import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  NINE9FOOD_FINANCIAL_ORDER_TYPES,
  NINE9FOOD_FINANCIAL_ORDER_TYPE_LABELS,
  Nine9FoodFinancialBillEntryDto,
  Nine9FoodFinancialListQuery,
  Nine9FoodFinancialOrderType,
  Nine9FoodFinancialPreferenceRequest,
  Nine9FoodFinancialReconciliationResponse,
  Nine9FoodFinancialSettlementDetailDto,
  Nine9FoodFinancialSettlementDto,
  Nine9FoodFinancialStatusResponse,
  Nine9FoodFinancialSyncRequest,
  Nine9FoodFinancialSyncRunDto,
} from '@saas/contracts';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import {
  getNine9FoodFinancialRuntimeConfig,
  planFinancialSync,
} from './financial-sync-policy.js';
import {
  Food99FinancialApiError,
  Food99FinancialClientService,
  computePayloadSha256,
  parseSignedDecimalToCents,
  sanitizeFood99ErrorMessage,
  splitFood99FinancialBackfill,
} from './food99-financial-client.service.js';
import { Food99FinancialAuthError } from './food99-financial-token.service.js';
import { Nine9FoodAdapter } from './nine9food.adapter.js';

interface ClaimedFinancialSyncRun {
  id: string;
  tenantId: string;
  storeId: string;
  connectionId: string;
  externalStoreId: string;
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
    shopActivityOutcomeCents: Number(row.shop_activity_outcome_cents ?? 0),
    shopActivitySubsidyCents: Number(row.shop_activity_subsidy_cents ?? 0),
    revision: Number(row.revision ?? 1),
    source: 'official_financial_api',
    syncedAt: String(row.synced_at),
  };
}

function toSettlementDto(row: any, dayPaymentIds: string[]): Nine9FoodFinancialSettlementDto {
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
    bankConfirmed: false,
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
    const override = process.env.NINE9FOOD_FINANCIAL_API_BASE_URL?.trim();
    if (override) return override.replace(/\/$/, '');
    return this.nine9Food.getBaseUrl(environment);
  }

  private async resolveConnection(tenantId: string, storeId: string, connectionId?: string) {
    let query = this.db
      .from('integration_connections')
      .select(
        'id,tenant_id,store_id,provider,environment,status,enabled,external_store_id,financial_api_enabled,financial_api_authorized,financial_contract_version,financial_last_sync_at,financial_last_success_at,financial_last_error,financial_last_error_at',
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
      authorizationState,
      applicationAuthorized,
      operationalStoreAuthorized,
      storeFinancialAuthorized,
      bankConfirmationPolicy: 'requires_bank_evidence_never_api_confirmed',
      connection: conn
        ? {
            connectionId: String(conn.id),
            externalStoreId: conn.external_store_id ? String(conn.external_store_id) : null,
            operationalStatus: String(conn.status),
            operationalEnabled: Boolean(conn.enabled),
            financialApiEnabled: Boolean(conn.financial_api_enabled),
            financialApiAuthorized: Boolean(conn.financial_api_authorized),
            financialContractVersion: conn.financial_contract_version
              ? String(conn.financial_contract_version)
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
        financial_contract_version: input.financialContractVersion ?? conn.financial_contract_version ?? null,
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
    return data as { coalesced: boolean; runId: string; status: string };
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

      const environment = conn.environment === 'sandbox' ? 'sandbox' : 'production';
      const credentials = {
        appId,
        appSecret,
        baseUrl: this.getFinancialBaseUrl(environment),
      };

      const windows = splitFood99FinancialBackfill(run.startDate, run.endDate);
      let windowIdx = Math.max(0, run.currentWindowIndex);
      let endpoint = run.currentEndpoint;
      let pageNo = Math.max(1, run.currentPageNo);

      for (; windowIdx < windows.length; windowIdx++) {
        const win = windows[windowIdx];

        if (endpoint === 'bill_detail') {
          let hasMore = true;
          while (hasMore) {
            const page = await this.client.fetchBillDetailPage({
              credentials,
              acceptorCode: run.externalStoreId,
              startDate: win.startDate,
              endDate: win.endDate,
              pageNo,
              pageSize: runtime.pageSize,
              timeoutMs: runtime.httpTimeoutMs,
            });

            for (const rawItem of page.items) {
              billReceived += 1;
              const normalized = this.normalizeBillItem(rawItem, run.externalStoreId);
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
            );
          }
          endpoint = 'settlements';
          pageNo = 1;
        }

        if (endpoint === 'settlements') {
          let hasMore = true;
          while (hasMore) {
            const page = await this.client.fetchSettlementPage({
              credentials,
              acceptorCode: run.externalStoreId,
              startDate: win.startDate,
              endDate: win.endDate,
              pageNo,
              pageSize: runtime.pageSize,
              timeoutMs: runtime.httpTimeoutMs,
            });

            for (const rawItem of page.items) {
              settlementsReceived += 1;
              const normalized = this.normalizeSettlementItem(rawItem, run.externalStoreId);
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
            );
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
      discrepancies = Number(compRes?.discrepanciesDetected ?? 0);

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
          p_bill_received: billReceived,
          p_bill_upserted: billUpserted,
          p_settlements_received: settlementsReceived,
          p_settlements_upserted: settlementsUpserted,
          p_discrepancies: discrepancies,
          p_late_orders: lateOrders,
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

      const { data: failRes, error: failErr } = await this.db.rpc(
        'fail_99food_financial_sync_run',
        {
          p_run_id: run.id,
          p_lease_token: run.leaseToken,
          p_error_code: code,
          p_error_message: message,
          p_retryable: retryable,
          p_retry_delay_seconds: Math.min(300, 30 * Math.max(1, run.attemptCount)),
        },
      );

      if (failErr) {
        if (
          String(failErr.message ?? '').includes('sync_run_lease_mismatch') ||
          String(failErr.message ?? '').includes('sync_run_lease_expired')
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
  ): Promise<void> {
    const { data, error } = await this.db.rpc('checkpoint_99food_financial_sync_run', {
      p_run_id: runId,
      p_lease_token: leaseToken,
      p_window_index: windowIndex,
      p_endpoint: endpoint,
      p_page_no: pageNo,
      p_lease_seconds: leaseSeconds,
      p_checkpoint_state: null,
    });
    if (error) mapRpcError(error);
    if (!data?.ok) {
      throw new ServiceUnavailableException('Falha ao gravar checkpoint financeiro 99Food.');
    }
  }

  private normalizeBillItem(
    raw: Record<string, unknown>,
    authorizedExternalStoreId: string,
  ): Record<string, unknown> | null {
    const orderType = Number(raw.orderType);
    if (!(NINE9FOOD_FINANCIAL_ORDER_TYPES as readonly number[]).includes(orderType)) {
      this.logger.warn(
        `Ignorando orderType desconhecido da 99Food Bill API: ${String(raw.orderType)}`,
      );
      return null;
    }

    const receivedShopId = String(raw.shopId ?? raw.shopID ?? '').trim();
    if (receivedShopId && receivedShopId !== authorizedExternalStoreId) {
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

    const orderAmountCents = parseSignedDecimalToCents(raw.orderAmount);
    const settlementAmountCents = parseSignedDecimalToCents(raw.settlementAmount);
    const commissionAmountCents = parseSignedDecimalToCents(raw.commissionAmount);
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

    const { tsString, isoAt } = parseBusinessTimestamp(raw.businessTime);
    const sanitized = { ...raw };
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
      currency: String(raw.currency ?? 'BRL').trim().toUpperCase() || 'BRL',
      orderAmountCents,
      settlementAmountCents,
      commissionAmountCents,
      mealOriginalAmountCents: parseSignedDecimalToCents(raw.mealOriginalAmount),
      shopDeliveryAmountCents: parseSignedDecimalToCents(raw.shopDeliveryAmount),
      shopPreTipsCents: parseSignedDecimalToCents(raw.shopPreTips),
      freeDeliveryOutcomeCents: parseSignedDecimalToCents(raw.freeDeliveryOutcome),
      freeDeliverySubsidyCents: parseSignedDecimalToCents(raw.freeDeliverySubsidy),
      commissionBaseAmountCents: parseSignedDecimalToCents(raw.commissionBaseAmount),
      commissionSubsidyAmountCents: parseSignedDecimalToCents(raw.commissionSubsidyAmount),
      b2pDeliveryAmountCents: parseSignedDecimalToCents(raw.b2pDeliveryAmount),
      payCommissionAmountCents: parseSignedDecimalToCents(raw.payCommissionAmount),
      minValueDifferenceAmountCents: parseSignedDecimalToCents(raw.minValueDifferenceAmount),
      shopActivityOutcomeCents: parseSignedDecimalToCents(raw.shopActivityOutcome) ?? 0,
      shopActivitySubsidyCents: parseSignedDecimalToCents(raw.shopActivitySubsidy) ?? 0,
      mealLossDeductAmountCents: parseSignedDecimalToCents(raw.mealLossDeductAmount),
      vatAmountCents: parseSignedDecimalToCents(raw.vatAmount),
      merchantAppealAmountCents: parseSignedDecimalToCents(raw.merchantAppealAmount),
      monthlyServicePriceCents: parseSignedDecimalToCents(raw.monthlyServicePrice),
      gmvCents: parseSignedDecimalToCents(raw.gmv),
      monthlyServiceBasePriceCents: parseSignedDecimalToCents(raw.monthlyServiceBasePrice),
      externalStoreId: receivedShopId || authorizedExternalStoreId,
      payloadSha256: computePayloadSha256(sanitized),
      rawPayloadSanitized: sanitized,
    };
  }

  private normalizeSettlementItem(
    raw: Record<string, unknown>,
    authorizedExternalStoreId: string,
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

    if (shopId !== authorizedExternalStoreId) {
      throw new Food99FinancialApiError(
        'FINANCIAL_SHOP_IDENTITY_MISMATCH',
        `Settlement recebido para loja divergente (${shopId} != ${authorizedExternalStoreId}).`,
        false,
      );
    }

    const withdrawAmountCents = parseSignedDecimalToCents(raw.withdrawAmount);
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

    const dayPaymentIds = Array.isArray(raw.dayPaymentIDList)
      ? raw.dayPaymentIDList.map((d) => String(d).trim()).filter(Boolean)
      : [];

    const sanitized = { ...raw };
    return {
      weekPaymentId,
      shopId,
      withdrawAmountCents,
      withdrawDate,
      settleStartDate,
      settleEndDate,
      currency: String(raw.currency ?? 'BRL').trim().toUpperCase() || 'BRL',
      liabilityParty: String(raw.liability ?? raw.liabilityParty ?? '99Food'),
      payeeCnpj: raw.payeeCnpj ? String(raw.payeeCnpj) : null,
      payerCnpj: raw.payerCnpj ? String(raw.payerCnpj) : raw.payerCNpj ? String(raw.payerCNpj) : null,
      cnpjWithdrawAmountCents: parseSignedDecimalToCents(raw.cnpjWithdrawAmount),
      cercAmountCents: parseSignedDecimalToCents(raw.cercAmount),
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

    let settleQuery = this.db
      .from('marketplace_financial_settlements')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('provider', '99food')
      .order('withdraw_date', { ascending: false })
      .limit(100);

    if (query.discrepancyOnly) {
      settleQuery = settleQuery.or(
        'has_composition_discrepancy.eq.true,provider_status.eq.reconciliation_discrepancy',
      );
    }
    if (query.startDate) {
      settleQuery = settleQuery.gte('withdraw_date', query.startDate);
    }
    if (query.endDate) {
      settleQuery = settleQuery.lte('withdraw_date', query.endDate);
    }

    const { data: settleRows, error: settleErr } = await settleQuery;
    if (settleErr) {
      throw new ServiceUnavailableException(`Erro ao consultar repasses 99Food: ${settleErr.message}`);
    }

    const settlementsRaw = Array.isArray(settleRows) ? settleRows : [];
    const settlementIds = settlementsRaw.map((s) => String(s.id));
    const dayIdsBySettlement = new Map<string, string[]>();

    if (settlementIds.length > 0) {
      const { data: dayRows } = await this.db
        .from('marketplace_financial_settlement_day_payments')
        .select('settlement_id,day_payment_id')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .in('settlement_id', settlementIds);

      for (const row of dayRows ?? []) {
        const sid = String(row.settlement_id);
        const list = dayIdsBySettlement.get(sid) ?? [];
        list.push(String(row.day_payment_id));
        dayIdsBySettlement.set(sid, list);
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

    if (query.orderType !== undefined) {
      billQuery = billQuery.eq('order_type', query.orderType);
    }
    if (query.linkedOnly) {
      billQuery = billQuery.not('order_id', 'is', null);
    } else if (query.unlinkedOnly) {
      billQuery = billQuery.is('order_id', null);
    }
    if (query.startDate) {
      billQuery = billQuery.gte('business_at', `${query.startDate}T00:00:00.000Z`);
    }
    if (query.endDate) {
      billQuery = billQuery.lte('business_at', `${query.endDate}T23:59:59.999Z`);
    }

    const { data: billRows, count: billTotalCount, error: billErr } = await billQuery;
    if (billErr) {
      throw new ServiceUnavailableException(
        `Erro ao consultar lançamentos 99Food: ${billErr.message}`,
      );
    }

    const bills = Array.isArray(billRows) ? billRows : [];
    const settlements = settlementsRaw.map((row) =>
      toSettlementDto(row, dayIdsBySettlement.get(String(row.id)) ?? []),
    );

    return {
      featureEnabled: runtime.featureEnabled,
      autoSyncEnabled: runtime.autoSyncEnabled,
      bankConfirmed: false,
      bankEvidenceRequired: true,
      summary: {
        billEntryCount: Number(billTotalCount ?? bills.length),
        linkedOrderCount: bills.filter((b) => Boolean(b.order_id)).length,
        unlinkedOrderCount: bills.filter((b) => !b.order_id).length,
        grossOrderAmountCents: bills.reduce((acc, b) => acc + Number(b.order_amount_cents ?? 0), 0),
        apiSettlementNetCents: bills.reduce(
          (acc, b) => acc + Number(b.settlement_amount_cents ?? 0),
          0,
        ),
        apiCommissionCents: bills.reduce(
          (acc, b) => acc + Number(b.commission_amount_cents ?? 0),
          0,
        ),
        settlementCount: settlements.length,
        processedByProviderCents: settlements.reduce((acc, s) => acc + s.withdrawAmountCents, 0),
        confirmedBankCents: 0,
        discrepancyCount: settlements.filter(
          (s) => s.hasCompositionDiscrepancy || s.providerStatus === 'reconciliation_discrepancy',
        ).length,
      },
      settlements,
      billEntries: bills.map(toBillEntryDto),
      totalBillEntries: Number(billTotalCount ?? bills.length),
      limit,
      offset,
    };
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

    const { data: dayRows } = await this.db
      .from('marketplace_financial_settlement_day_payments')
      .select('day_payment_id')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .eq('settlement_id', settlementId);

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

    return {
      settlement: toSettlementDto(settleRow, dayPaymentIds),
      dayPaymentIds,
      billEntries,
      bankEvidenceRequired: true,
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

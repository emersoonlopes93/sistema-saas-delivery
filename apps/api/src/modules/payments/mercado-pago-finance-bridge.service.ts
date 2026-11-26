import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { SupabaseService } from '../../core/supabase/supabase.service.js';
import { FinanceLedgerService } from '../finance/finance-ledger.service.js';
import { FinanceRoutingService } from '../finance/finance-routing.service.js';

function deterministicUuid(seed: string): string {
  const hex = createHash('sha256').update(seed, 'utf8').digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

@Injectable()
export class MercadoPagoFinanceBridgeService {
  private readonly logger = new Logger(MercadoPagoFinanceBridgeService.name);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly financeLedger: FinanceLedgerService,
    private readonly financeRouting: FinanceRoutingService,
  ) {}

  private get db() {
    return this.supabase.getAdminClient();
  }

  private async updateSyncTask(
    tenantId: string,
    storeId: string,
    semanticKey: string,
    status: 'pending' | 'pending_routing' | 'completed' | 'skipped_shadow',
    lastError: string | null = null,
  ) {
    try {
      await this.db
        .from('payment_financial_sync_tasks')
        .update({
          status,
          last_error: lastError,
          updated_at: new Date().toISOString(),
        })
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('semantic_key', semanticKey);
    } catch {
      // Best-effort task status update; semantic_key in outbox remains idempotent
    }
  }

  private async hasOrderRevenueAlreadyRecognized(
    tenantId: string,
    storeId: string,
    orderId: string,
  ): Promise<boolean> {
    try {
      const { data } = await this.db
        .from('finance_ledger_transactions')
        .select('id')
        .eq('tenant_id', tenantId)
        .eq('store_id', storeId)
        .eq('origin_domain', 'order_payment_allocation')
        .like('origin_entity_id', `${orderId}:%`)
        .limit(1);
      return Array.isArray(data) && data.length > 0;
    } catch {
      return false;
    }
  }

  /**
   * Reconhece recebível líquido estimado de Pix online confirmado na conta gateway_receivable (projected),
   * usando contrapartidas nominais canônicas (REVENUE_SALES ou RECEIVABLE_RECOGNITION + EXPENSE_OPERATIONAL).
   * Persiste `receivable_account_id` histórico em `payment_charges`.
   */
  async onPixChargeConfirmed(input: {
    tenantId: string;
    storeId: string;
    chargeId: string;
    orderId: string;
    grossCents: number;
    commissionCents?: number;
    providerCode: string;
    confirmedAt: string;
  }): Promise<{ enqueued: boolean; reason?: string }> {
    const taskKey = `pix_confirm:${input.chargeId}`;
    const enabled = await this.financeLedger.isStorePostingEnabled(input.tenantId, input.storeId);
    if (!enabled) {
      await this.updateSyncTask(input.tenantId, input.storeId, taskKey, 'skipped_shadow', null);
      return { enqueued: false, reason: 'ledger_posting_disabled' };
    }
    if (!Number.isInteger(input.grossCents) || input.grossCents <= 0) {
      return { enqueued: false, reason: 'invalid_amount' };
    }

    const { data: existingCharge } = await this.db
      .from('payment_charges')
      .select('receivable_account_id, commission_cents')
      .eq('tenant_id', input.tenantId)
      .eq('store_id', input.storeId)
      .eq('id', input.chargeId)
      .maybeSingle();

    let receivableAccountId: string | null = existingCharge?.receivable_account_id ?? null;

    if (!receivableAccountId) {
      const resolved = await this.financeRouting.resolveDestinationForContext({
        tenantId: input.tenantId,
        storeId: input.storeId,
        originDomain: 'pix_charge_confirmation',
        originEntityId: input.chargeId,
        salesChannel: 'storefront',
        paymentMethod: 'pix',
        providerCode: input.providerCode,
        collectionResponsibility: 'gateway',
        receiptModality: 'deferred',
        amountCents: input.grossCents,
      });

      if (!resolved.matched || !resolved.rule || resolved.rule.destinationAccountType !== 'gateway_receivable') {
        const errMsg = !resolved.matched || !resolved.rule
          ? 'NO_ROUTING_RULE: conta gateway_receivable não configurada para Pix online.'
          : `INVALID_ACCOUNT_TYPE: conta destino (${resolved.rule.destinationAccountType}) deve ser gateway_receivable.`;
        await this.updateSyncTask(input.tenantId, input.storeId, taskKey, 'pending_routing', errMsg);
        await this.db
          .from('payment_charges')
          .update({ financial_sync_status: 'routing_issue' })
          .eq('id', input.chargeId)
          .eq('tenant_id', input.tenantId);
        return { enqueued: false, reason: !resolved.matched ? 'no_routing_rule' : 'invalid_account_type' };
      }

      receivableAccountId = resolved.rule.destinationAccountId;
      await this.db
        .from('payment_charges')
        .update({ receivable_account_id: receivableAccountId })
        .eq('id', input.chargeId)
        .eq('tenant_id', input.tenantId);
    }

    const commissionCents = Math.max(
      0,
      Math.trunc(input.commissionCents ?? Number(existingCharge?.commission_cents ?? 0)),
    );
    const netReceivableBeforeFee = Math.max(0, input.grossCents - commissionCents);
    const alreadyRecognized = await this.hasOrderRevenueAlreadyRecognized(
      input.tenantId,
      input.storeId,
      input.orderId,
    );
    const creditNominal = alreadyRecognized ? 'RECEIVABLE_RECOGNITION' : 'REVENUE_SALES';

    const entries: Array<Record<string, unknown>> = [];
    if (netReceivableBeforeFee > 0) {
      entries.push({
        accountId: receivableAccountId,
        entrySide: 'debit',
        amountCents: netReceivableBeforeFee,
        balanceBucket: 'projected',
        isRevenueImpact: false,
        isExpenseImpact: false,
      });
    }
    if (commissionCents > 0) {
      entries.push({
        nominalCode: 'EXPENSE_OPERATIONAL',
        entrySide: 'debit',
        amountCents: commissionCents,
        balanceBucket: 'projected',
        isRevenueImpact: false,
        isExpenseImpact: true,
      });
    }
    entries.push({
      nominalCode: creditNominal,
      entrySide: 'credit',
      amountCents: input.grossCents,
      balanceBucket: 'projected',
      isRevenueImpact: !alreadyRecognized,
      isExpenseImpact: false,
    });

    const semanticKey = `mp_pix_confirm:${input.chargeId}`;
    const idempotencyKey = deterministicUuid(semanticKey);
    const competenceDate = input.confirmedAt.slice(0, 10);

    const outboxPayload = {
      p_tenant_id: input.tenantId,
      p_store_id: input.storeId,
      p_entry_kind: 'receivable_recognition',
      p_origin_domain: 'pix_charge_confirmation',
      p_origin_entity_id: input.chargeId,
      p_from_account_id: null,
      p_to_account_id: receivableAccountId,
      p_amount_cents: input.grossCents,
      p_competence_date: competenceDate,
      p_effective_date: competenceDate,
      p_reason: `Recebível Pix Online (${input.providerCode}) pedido ${input.orderId.slice(0, 8)}`,
      p_reference: input.chargeId,
      p_idempotency_key: idempotencyKey,
      p_request_hash: createHash('sha256').update(JSON.stringify(outboxSignature(semanticKey, input.grossCents, commissionCents))).digest('hex'),
      p_actor_user_id: null,
      p_entries: entries,
      p_reversal_of_id: null,
      p_semantic_key: semanticKey,
      p_allow_negative_balance: false,
    };

    const { error } = await this.db.from('finance_ledger_outbox').upsert(
      {
        tenant_id: input.tenantId,
        store_id: input.storeId,
        semantic_key: semanticKey,
        idempotency_key: idempotencyKey,
        entry_kind: 'receivable_recognition',
        origin_domain: 'pix_charge_confirmation',
        origin_entity_id: input.chargeId,
        status: 'pending',
        payload_json: outboxPayload,
      },
      { onConflict: 'tenant_id,store_id,semantic_key', ignoreDuplicates: true },
    );

    if (error) {
      this.logger.warn(`Falha ao enfileirar outbox Pix confirm (${input.chargeId}): ${error.message}`);
      return { enqueued: false, reason: 'outbox_insert_failed' };
    }

    await this.db
      .from('payment_charges')
      .update({ financial_sync_status: 'outbox_queued' })
      .eq('id', input.chargeId)
      .eq('tenant_id', input.tenantId);
    await this.updateSyncTask(input.tenantId, input.storeId, taskKey, 'completed', null);

    return { enqueued: true };
  }

  /**
   * Contabiliza tarifa do gateway (reduzindo o recebível projetado) e movimenta o recebível líquido
   * liberado da conta histórica `receivable_account_id` (`projected`) para `digital_wallet` (`available`).
   * Nunca gera nova receita e nunca credita conta bancária diretamente.
   */
  async onPixChargeReleased(input: {
    tenantId: string;
    storeId: string;
    chargeId: string;
    settledMerchantNetCents: number;
    gatewayFeeCents?: number | null;
    settledPlatformCommissionCents?: number | null;
    settlementReference?: string;
    evidenceHash?: string;
    settledAt: string;
    providerCode: string;
  }): Promise<{ enqueued: boolean; reason?: string }> {
    const settlementRef = input.settlementReference || input.settledAt;
    const taskKey = `pix_release:${input.chargeId}:${settlementRef}`;
    const enabled = await this.financeLedger.isStorePostingEnabled(input.tenantId, input.storeId);
    if (!enabled) {
      await this.updateSyncTask(input.tenantId, input.storeId, taskKey, 'skipped_shadow', null);
      return { enqueued: false, reason: 'ledger_posting_disabled' };
    }
    if (!Number.isInteger(input.settledMerchantNetCents) || input.settledMerchantNetCents <= 0) {
      return { enqueued: false, reason: 'invalid_amount' };
    }

    const { data: charge } = await this.db
      .from('payment_charges')
      .select('receivable_account_id, wallet_account_id, gross_cents, commission_cents')
      .eq('tenant_id', input.tenantId)
      .eq('store_id', input.storeId)
      .eq('id', input.chargeId)
      .maybeSingle();

    let receivableAccountId: string | null = charge?.receivable_account_id ?? null;
    if (!receivableAccountId) {
      const recRoute = await this.financeRouting.resolveDestinationForContext({
        tenantId: input.tenantId,
        storeId: input.storeId,
        originDomain: 'pix_charge_release_source',
        originEntityId: input.chargeId,
        salesChannel: 'storefront',
        paymentMethod: 'pix',
        providerCode: input.providerCode,
        collectionResponsibility: 'gateway',
        receiptModality: 'deferred',
        amountCents: input.settledMerchantNetCents,
      });
      if (!recRoute.matched || !recRoute.rule || recRoute.rule.destinationAccountType !== 'gateway_receivable') {
        await this.updateSyncTask(input.tenantId, input.storeId, taskKey, 'pending_routing', 'Conta gateway_receivable de origem ausente ou inválida.');
        return { enqueued: false, reason: 'no_receivable_account' };
      }
      receivableAccountId = recRoute.rule.destinationAccountId;
    }

    let walletAccountId: string | null = charge?.wallet_account_id ?? null;
    if (!walletAccountId) {
      const walletRoute = await this.financeRouting.resolveDestinationForContext({
        tenantId: input.tenantId,
        storeId: input.storeId,
        originDomain: 'pix_charge_release_wallet',
        originEntityId: input.chargeId,
        salesChannel: 'storefront',
        paymentMethod: 'pix',
        providerCode: input.providerCode,
        collectionResponsibility: 'gateway',
        receiptModality: 'settlement',
        amountCents: input.settledMerchantNetCents,
      });
      if (!walletRoute.matched || !walletRoute.rule || walletRoute.rule.destinationAccountType !== 'digital_wallet') {
        await this.updateSyncTask(input.tenantId, input.storeId, taskKey, 'pending_routing', 'Conta digital_wallet de destino ausente ou inválida.');
        return { enqueued: false, reason: 'no_wallet_account' };
      }
      walletAccountId = walletRoute.rule.destinationAccountId;
      await this.db
        .from('payment_charges')
        .update({ wallet_account_id: walletAccountId })
        .eq('id', input.chargeId)
        .eq('tenant_id', input.tenantId);
    }

    const effectiveDate = input.settledAt.slice(0, 10);
    const gatewayFeeCents = Math.max(0, Math.trunc(input.gatewayFeeCents ?? 0));
    const initialComm = Math.max(0, Math.trunc(Number(charge?.commission_cents ?? 0)));
    const settledComm = input.settledPlatformCommissionCents ?? initialComm;
    const commDiff = Math.trunc(settledComm - initialComm);
    const totalFeeDelta = gatewayFeeCents + commDiff;

    if (totalFeeDelta > 0) {
      const feeSemKey = `mp_pix_fee:${input.chargeId}:${input.evidenceHash || settlementRef}`;
      const feeIdemp = deterministicUuid(feeSemKey);
      const feePayload = {
        p_tenant_id: input.tenantId,
        p_store_id: input.storeId,
        p_entry_kind: 'expense_payment',
        p_origin_domain: 'pix_charge_fee',
        p_origin_entity_id: `${input.chargeId}:${settlementRef}`,
        p_from_account_id: receivableAccountId,
        p_to_account_id: null,
        p_amount_cents: totalFeeDelta,
        p_competence_date: effectiveDate,
        p_effective_date: effectiveDate,
        p_reason: `Tarifa efetiva gateway/comissão ${input.providerCode} (${input.chargeId.slice(0, 8)})`,
        p_reference: settlementRef,
        p_idempotency_key: feeIdemp,
        p_request_hash: createHash('sha256').update(feeSemKey).digest('hex'),
        p_actor_user_id: null,
        p_entries: [
          {
            nominalCode: 'EXPENSE_OPERATIONAL',
            entrySide: 'debit',
            amountCents: totalFeeDelta,
            balanceBucket: 'projected',
            isRevenueImpact: false,
            isExpenseImpact: true,
          },
          {
            accountId: receivableAccountId,
            entrySide: 'credit',
            amountCents: totalFeeDelta,
            balanceBucket: 'projected',
            isRevenueImpact: false,
            isExpenseImpact: false,
          },
        ],
        p_reversal_of_id: null,
        p_semantic_key: feeSemKey,
        p_allow_negative_balance: false,
      };
      await this.db.from('finance_ledger_outbox').upsert(
        {
          tenant_id: input.tenantId,
          store_id: input.storeId,
          semantic_key: feeSemKey,
          idempotency_key: feeIdemp,
          entry_kind: 'expense_payment',
          origin_domain: 'pix_charge_fee',
          origin_entity_id: `${input.chargeId}:${settlementRef}`,
          status: 'pending',
          payload_json: feePayload,
        },
        { onConflict: 'tenant_id,store_id,semantic_key', ignoreDuplicates: true },
      );
    }

    const semanticKey = `mp_pix_release:${input.chargeId}:${settlementRef}`;
    const idempotencyKey = deterministicUuid(semanticKey);
    const outboxPayload = {
      p_tenant_id: input.tenantId,
      p_store_id: input.storeId,
      p_entry_kind: 'settlement_liquidation',
      p_origin_domain: 'pix_charge_release',
      p_origin_entity_id: `${input.chargeId}:${settlementRef}`,
      p_from_account_id: receivableAccountId,
      p_to_account_id: walletAccountId,
      p_amount_cents: input.settledMerchantNetCents,
      p_competence_date: effectiveDate,
      p_effective_date: effectiveDate,
      p_reason: `Liberação na carteira ${input.providerCode} (${input.chargeId.slice(0, 8)})`,
      p_reference: settlementRef,
      p_idempotency_key: idempotencyKey,
      p_request_hash: createHash('sha256').update(semanticKey).digest('hex'),
      p_actor_user_id: null,
      p_entries: [
        {
          accountId: receivableAccountId,
          entrySide: 'credit',
          amountCents: input.settledMerchantNetCents,
          balanceBucket: 'projected',
          isRevenueImpact: false,
          isExpenseImpact: false,
        },
        {
          accountId: walletAccountId,
          entrySide: 'debit',
          amountCents: input.settledMerchantNetCents,
          balanceBucket: 'available',
          isRevenueImpact: false,
          isExpenseImpact: false,
        },
      ],
      p_reversal_of_id: null,
      p_semantic_key: semanticKey,
      p_allow_negative_balance: false,
    };

    const { error } = await this.db.from('finance_ledger_outbox').upsert(
      {
        tenant_id: input.tenantId,
        store_id: input.storeId,
        semantic_key: semanticKey,
        idempotency_key: idempotencyKey,
        entry_kind: 'settlement_liquidation',
        origin_domain: 'pix_charge_release',
        origin_entity_id: `${input.chargeId}:${settlementRef}`,
        status: 'pending',
        payload_json: outboxPayload,
      },
      { onConflict: 'tenant_id,store_id,semantic_key', ignoreDuplicates: true },
    );

    if (error) {
      this.logger.warn(`Falha ao enfileirar outbox Pix release (${input.chargeId}): ${error.message}`);
      return { enqueued: false, reason: 'outbox_insert_failed' };
    }

    await this.updateSyncTask(input.tenantId, input.storeId, taskKey, 'completed', null);
    return { enqueued: true };
  }

  /**
   * Reverte fato financeiro de estorno total ou parcial preservando tarifas não devolvidas e CMV irrecuperável.
   */
  async onPixChargeRefunded(input: {
    tenantId: string;
    storeId: string;
    chargeId: string;
    providerRefundId: string;
    refundDeltaCents: number;
    refundedAt: string;
    providerCode: string;
  }): Promise<{ enqueued: boolean; reason?: string }> {
    const taskKey = `pix_refund:${input.chargeId}:${input.providerRefundId}`;
    const enabled = await this.financeLedger.isStorePostingEnabled(input.tenantId, input.storeId);
    if (!enabled) {
      await this.updateSyncTask(input.tenantId, input.storeId, taskKey, 'skipped_shadow', null);
      return { enqueued: false, reason: 'ledger_posting_disabled' };
    }
    if (!Number.isInteger(input.refundDeltaCents) || input.refundDeltaCents <= 0) {
      return { enqueued: false, reason: 'invalid_amount' };
    }

    const { data: charge } = await this.db
      .from('payment_charges')
      .select('receivable_account_id, wallet_account_id, settled_at')
      .eq('tenant_id', input.tenantId)
      .eq('store_id', input.storeId)
      .eq('id', input.chargeId)
      .maybeSingle();

    const useWallet = Boolean(charge?.settled_at && charge?.wallet_account_id);
    const sourceAccountId = useWallet ? charge?.wallet_account_id : charge?.receivable_account_id;
    const bucket = useWallet ? 'available' : 'projected';

    if (!sourceAccountId) {
      await this.updateSyncTask(
        input.tenantId,
        input.storeId,
        taskKey,
        'pending_routing',
        'Conta histórica de origem para estorno não encontrada.',
      );
      return { enqueued: false, reason: 'no_source_account' };
    }

    const semanticKey = `mp_pix_refund:${input.chargeId}:${input.providerRefundId}`;
    const idempotencyKey = deterministicUuid(semanticKey);
    const effectiveDate = input.refundedAt.slice(0, 10);

    const outboxPayload = {
      p_tenant_id: input.tenantId,
      p_store_id: input.storeId,
      p_entry_kind: 'refund_reversal',
      p_origin_domain: 'pix_charge_refund',
      p_origin_entity_id: `${input.chargeId}:${input.providerRefundId}`,
      p_from_account_id: sourceAccountId,
      p_to_account_id: null,
      p_amount_cents: input.refundDeltaCents,
      p_competence_date: effectiveDate,
      p_effective_date: effectiveDate,
      p_reason: `Estorno Pix ${input.providerCode} (${input.providerRefundId})`,
      p_reference: input.providerRefundId,
      p_idempotency_key: idempotencyKey,
      p_request_hash: createHash('sha256').update(semanticKey).digest('hex'),
      p_actor_user_id: null,
      p_entries: [
        {
          nominalCode: 'REFUND_DEDUCTION',
          entrySide: 'debit',
          amountCents: input.refundDeltaCents,
          balanceBucket: bucket,
          isRevenueImpact: true,
          isExpenseImpact: false,
        },
        {
          accountId: sourceAccountId,
          entrySide: 'credit',
          amountCents: input.refundDeltaCents,
          balanceBucket: bucket,
          isRevenueImpact: false,
          isExpenseImpact: false,
        },
      ],
      p_reversal_of_id: null,
      p_semantic_key: semanticKey,
      p_allow_negative_balance: true,
    };

    const { error } = await this.db.from('finance_ledger_outbox').upsert(
      {
        tenant_id: input.tenantId,
        store_id: input.storeId,
        semantic_key: semanticKey,
        idempotency_key: idempotencyKey,
        entry_kind: 'refund_reversal',
        origin_domain: 'pix_charge_refund',
        origin_entity_id: `${input.chargeId}:${input.providerRefundId}`,
        status: 'pending',
        payload_json: outboxPayload,
      },
      { onConflict: 'tenant_id,store_id,semantic_key', ignoreDuplicates: true },
    );

    if (error) {
      return { enqueued: false, reason: 'outbox_insert_failed' };
    }

    await this.updateSyncTask(input.tenantId, input.storeId, taskKey, 'completed', null);
    return { enqueued: true };
  }

  /**
   * Reprocessa tarefas duráveis pendentes/em modo sombra quando o ledger estiver habilitado.
   */
  async processPendingSyncTasks(tenantId: string, storeId: string): Promise<{ processed: number; enqueued: number }> {
    const enabled = await this.financeLedger.isStorePostingEnabled(tenantId, storeId);
    if (!enabled) {
      return { processed: 0, enqueued: 0 };
    }

    const { data: tasks } = await this.db
      .from('payment_financial_sync_tasks')
      .select('*')
      .eq('tenant_id', tenantId)
      .eq('store_id', storeId)
      .in('status', ['pending', 'pending_routing', 'skipped_shadow'])
      .order('created_at', { ascending: true })
      .limit(100);

    let processed = 0;
    let enqueued = 0;
    for (const task of tasks ?? []) {
      processed += 1;
      const p = (task.payload_json ?? {}) as Record<string, any>;
      if (task.event_kind === 'confirmed') {
        const res = await this.onPixChargeConfirmed({
          tenantId,
          storeId,
          chargeId: String(task.charge_id),
          orderId: String(p.orderId ?? ''),
          grossCents: Number(p.grossCents ?? 0),
          commissionCents: Number(p.commissionCents ?? 0),
          providerCode: String(p.providerCode ?? 'mercado_pago'),
          confirmedAt: String(p.confirmedAt ?? new Date().toISOString()),
        });
        if (res.enqueued) enqueued += 1;
      } else if (task.event_kind === 'released') {
        const res = await this.onPixChargeReleased({
          tenantId,
          storeId,
          chargeId: String(task.charge_id),
          settledMerchantNetCents: Number(p.settledMerchantNetCents ?? 0),
          gatewayFeeCents: p.gatewayFeeCents !== undefined && p.gatewayFeeCents !== null ? Number(p.gatewayFeeCents) : null,
          settledPlatformCommissionCents: p.settledPlatformCommissionCents !== undefined && p.settledPlatformCommissionCents !== null ? Number(p.settledPlatformCommissionCents) : null,
          settlementReference: String(p.settlementReference ?? ''),
          evidenceHash: p.evidenceHash ? String(p.evidenceHash) : undefined,
          settledAt: String(p.settledAt ?? new Date().toISOString()),
          providerCode: String(p.providerCode ?? 'mercado_pago'),
        });
        if (res.enqueued) enqueued += 1;
      } else if (task.event_kind === 'refunded') {
        const res = await this.onPixChargeRefunded({
          tenantId,
          storeId,
          chargeId: String(task.charge_id),
          providerRefundId: String(p.providerRefundId ?? ''),
          refundDeltaCents: Number(p.refundDeltaCents ?? 0),
          refundedAt: String(p.refundedAt ?? new Date().toISOString()),
          providerCode: String(p.providerCode ?? 'mercado_pago'),
        });
        if (res.enqueued) enqueued += 1;
      }
    }

    return { processed, enqueued };
  }
}

function outboxSignature(semanticKey: string, grossCents: number, commissionCents: number) {
  return { semanticKey, grossCents, commissionCents };
}
